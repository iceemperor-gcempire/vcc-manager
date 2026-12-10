// 채팅 화면의 대화 한 턴 (#1284, 에픽 #1267).
//
// 사용자 메시지 하나를 받아 LLM 과 도구를 오가고(services/llmToolLoop), 생긴 메시지를 대화 기록
// (ConversationJob, kind: 'chat')에 저장한다. 생성 작업은 도구(services/chatTools)가 등록하고 이 턴은
// 완료를 기다리지 않는다.
//
// 저장 단위: 도구 라운드(assistant 의 호출 + 그 결과 전부)를 한 묶음으로, 마지막 답을 따로. 중간에 모델
// 호출이 실패해도 기록에는 짝이 맞는 메시지만 남는다 — 짝이 깨진 기록은 다음 턴을 LLM 서버가 거절한다.

const { isTurnInProgress, STALE_TURN_MS } = require('../utils/conversationView'); // 판정은 대화 기록 쪽과 한 곳에 둔다
const ConversationJob = require('../models/ConversationJob');
const openAIChatService = require('./openAIChatService');
const openAIResponsesService = require('./openAIResponsesService');
const { runToolLoop } = require('./llmToolLoop');
const { createChatTools } = require('./chatTools');
const { loadVisionImages } = require('../utils/visionImages');
const { serverApiKey } = require('../utils/serverSecrets');
const { computeOpenAITextCost } = require('../utils/pricing');
const { getFieldByRole } = require('../utils/customFieldHelpers');
const { FIELD_ROLES, WELL_KNOWN_FIELD_NAME_TO_ROLE } = require('../constants/fieldRoles');
const { errorMessage, val } = require('../utils/logError');
const { loadWorkboardForOwner } = require('./workboardUse');

/**
 * 채팅 상대가 될 수 있는 서버 종류. Gemini 는 응답 형식이 달라 보류.
 */
const CHAT_SERVER_TYPES = Object.freeze(['OpenAI', 'OpenAI Compatible']);
/**
 * 서버 종류별 호출 경로 (#1293). 둘 다 같은 내부 형식을 주고받는다.
 * - OpenAI 공식 서버는 Responses API — 일부 모델(gpt-6.2-sol 등)이 Chat Completions 에서 function tools 를 거부한다
 * - 호환 서버는 Chat Completions — 가장 널리 지원되는 방식이다 (#769)
 */
const chatModelService = (server) => (server.serverType === 'OpenAI' ? openAIResponsesService : openAIChatService);
/** 한 턴의 도구 라운드 상한 — 찾기·보기·생성·마무리에 넉넉한 수 */
const CHAT_MAX_ROUNDS = 6;
/**
 * 도구 결과 한 건의 글자 상한. 결과는 대화가 이어지는 내내 문맥에 남는다. 칸이 많은 영상 판의 get_workboard 가
 * 8천 자를 넘어 잘린 적이 있다 (실호출) — 잘리면 뒤쪽 칸을 모델이 못 본다.
 */
const CHAT_MAX_RESULT_CHARS = 16000;
const TITLE_CHARS = 40;

const CHAT_SYSTEM_PROMPT = [
  'You are the assistant inside VCC Manager, a tool that generates images and videos through preconfigured "workboards".',
  'Talk with the user normally. When they ask you to make or edit an image, video or audio, do it with the tools:',
  '1. find_workboards for the output they want. If they attached an image that must be used, pass needsImageInput=true.',
  '2. Pick the first workboard that fits (the list is ordered by usage). Call get_workboard when you need its fields — always when an attachment must go into a field.',
  '3. Call generate with a well-written prompt. Leave fields you were not asked about at their defaults.',
  'generate returns immediately with a job id; the job runs in the background and the user sees progress and results in a side panel. Do not wait for it or poll it. Tell the user briefly what you started and with which workboard.',
  'Attached images appear in the user message as "[attached image ids: ...]". Use those ids as attachment field values. Never invent ids.',
  'If a tool returns an error, fix the arguments and try again, or explain the problem to the user. If no workboard fits, say so — do not pretend something was generated.',
  'Reply in the language the user writes in.',
].join('\n');

const extractOpt = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);

const isChatCapableServer = (server) => !!server && server.isActive !== false && CHAT_SERVER_TYPES.includes(server.serverType);

/** 대화 상대로 쓸 수 있는 텍스트 판인가 — 판·서버가 살아 있고 서버가 도구 호출을 받는 종류 */
const isChatCapableWorkboard = (workboard) => !!workboard && workboard.isActive !== false
  && workboard.outputFormat === 'text' && isChatCapableServer(workboard.serverId);

/**
 * 판의 칸 기본값을 역할로 읽는다. 채팅에는 판의 입력 화면이 없어 사용자가 고른 값이 없다 — 기본값이 곧 값이다.
 * 칸은 실행 경로와 같은 규칙으로 찾는다: 특수 type(baseModel 등), 없으면 well-known 이름(system_prompt 등).
 */
function fieldDefaultByRole(workboard, role) {
  const field = getFieldByRole(workboard, role)
    || (workboard.additionalInputFields || []).find((f) => f && WELL_KNOWN_FIELD_NAME_TO_ROLE[f.name] === role);
  return field ? extractOpt(field.defaultValue) : undefined;
}

/** 새 대화의 시스템 메시지 — 채팅 안내 뒤에 판의 시스템 프롬프트 기본값을 붙인다 */
function buildSystemPrompt(workboard) {
  const boardPrompt = fieldDefaultByRole(workboard, FIELD_ROLES.SYSTEM_PROMPT);
  return boardPrompt && String(boardPrompt).trim()
    ? `${CHAT_SYSTEM_PROMPT}\n\n[Workboard instructions]\n${String(boardPrompt).trim()}`
    : CHAT_SYSTEM_PROMPT;
}

/** 판의 기본 모델 */
const defaultModelOf = (workboard) => fieldDefaultByRole(workboard, FIELD_ROLES.MODEL) || '';

const titleFrom = (text) => {
  const line = String(text || '').trim().split('\n')[0];
  return line.length > TITLE_CHARS ? `${line.slice(0, TITLE_CHARS)}…` : line;
};

/** 판이 이미지 칸을 가지면 비전 입력을 보낸다 — 텍스트 판의 기존 규칙과 같다 (#519) */
const sendsVision = (workboard) => (workboard.additionalInputFields || []).some((f) => f && f.type === 'image');

/** 지난 턴의 도구 결과를 줄여 보낼 도구 — 결과가 크고(판 목록·칸 설명), 그 턴이 끝나면 다시 볼 일이 없다 */
const COMPACTED_TOOLS = new Set(['find_workboards', 'get_workboard']);
const COMPACTED_RESULT = '{"note":"earlier result omitted to save context — call the tool again if you need it"}';

/**
 * 저장된 대화를 LLM 호출용 내부 형식으로.
 * - 첨부가 있는 사용자 메시지에는 id 안내를 붙인다 — 모델이 그 id 를 생성 도구의 첨부 칸 값으로 쓴다.
 *   안내는 저장하지 않고 매번 첨부에서 만든다.
 * - 지난 턴(마지막 사용자 메시지 이전)의 판 찾기·판 보기 결과는 짧은 안내로 바꿔 보낸다. 생성 요청 한 번에
 *   1만 토큰 가까이 쌓여 (실호출), 그대로 두면 대화가 길어질수록 문맥이 차서 턴이 실패한다. 메시지 자체는
 *   남기므로 호출과 결과의 짝은 그대로이고, 저장된 기록도 바꾸지 않는다.
 */
async function toModelMessages(conversation, { vision }) {
  let lastUserIndex = -1;
  conversation.messages.forEach((m, i) => { if (m.role === 'user') lastUserIndex = i; });
  return Promise.all(conversation.messages.map(async (m, i) => {
    const out = { role: m.role, content: m.content || '' };
    if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      out.toolCalls = m.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments }));
    }
    if (m.role === 'tool') {
      out.toolCallId = m.toolCallId;
      out.name = m.name;
      if (i < lastUserIndex && COMPACTED_TOOLS.has(m.name) && out.content.length > COMPACTED_RESULT.length) out.content = COMPACTED_RESULT;
    }
    const ids = (m.attachments || []).map((a) => a.imageId).filter(Boolean);
    if (m.role === 'user' && ids.length > 0) {
      out.content = `${out.content}\n\n[attached image ids: ${ids.map(String).join(', ')}]`;
      // 비전 입력은 이번 턴의 첨부만 — 지난 턴의 이미지를 매번 다시 싣지 않는다 (id 안내는 남는다)
      if (vision && i === lastUserIndex) {
        const images = await loadVisionImages(ids, conversation.userId);
        if (images.length > 0) out.images = images.map((v) => ({ base64: v.base64, mimeType: v.mimeType }));
      }
    }
    return out;
  }));
}

/**
 * 턴 도중 대화 상대가 막혔을 때 대화에 남기는 말 (#1480). 고정된 글이다 — 판의 이름을 싣지 않는다. 막힌 이유 · 조회 오류의
 * 글은 로그에만 남긴다. 아래 표에 없는 이유(없다 · 접근 · 꺼짐 · 서버 · 채팅 상대가 못 됨)는 모두 PARTNER_GONE_MESSAGE 다.
 */
const PARTNER_GONE_MESSAGE = '대화 상대 작업판을 더는 쓸 수 없어 응답을 멈췄습니다.';
const TURN_STOP_TEXT = Object.freeze({
  // 판이 다른 서버로 옮겨졌거나 서버의 종류가 바뀌었다 — 이 턴은 시작한 서버의 모델 · 문맥 · 호출 방식으로 돌았으니 이어 보내지 않는다.
  // 다시 보내면 되는지는 말하지 않는다 — 새 연결에서 이 대화의 모델을 쓸 수 있는지는 메시지를 받는 자리가 정한다
  other_server: '대화 상대 작업판의 서버 연결이 바뀌어 응답을 멈췄습니다.',
  // 판정 조회가 실패했다
  check_failed: '대화 상대 작업판을 지금 확인할 수 없어 응답을 멈췄습니다. 잠시 뒤 다시 보내 주세요.',
});
const turnStopText = (block) => (Object.prototype.hasOwnProperty.call(TURN_STOP_TEXT, block) ? TURN_STOP_TEXT[block] : PARTNER_GONE_MESSAGE);

/**
 * 대화 상대를 지금 판정한다 (#1480) — 모델을 부르기 직전마다, 그리고 도구를 부를 때마다 (services/chatTools 가 받아 쓴다).
 * 한 턴은 모델을 여러 번 부르고(도구를 부를 때마다 한 번 더) 길게는 수십 분 돈다. 그사이 주인이 접근 그룹에서 빠지거나,
 * 판 · 서버가 꺼지거나, 계정의 승인이 풀리거나, 판이 다른 서버로 옮겨질 수 있다 — 턴을 시작할 때 읽은 판과 서버로 계속 부르지
 * 않는다. 판정은 재시도 · 대기열 · 실행의 단계와 같은 함수다 (저장된 주인을 지금 읽는다, #1452). 판이 턴을 시작한 서버에 그대로
 * 연결돼 있는지도 함께 묻는다 (onServer — 대기열의 워커와 같다). 그 서버 문서의 종류가 바뀌었으면 호출 방식 · 요금이 달라지므로
 * 같은 서버로 보지 않는다. 조회가 실패하면 던지지 않고 막힌 것으로 돌려준다.
 * @param {Object|null} turnServer 턴을 시작할 때 판정한 판의 서버 문서. 식별자가 없으면 어느 서버의 판도 아닌 것으로 막힌다
 * @returns {Promise<{ workboard: Object|null, block: string|null, owner: Object|null, checkFailed?: boolean }>}
 *   block 이 null 이면 workboard 는 서버 문서를 붙여 읽은 판이다. owner 는 판정에 쓴 바로 그 사용자 값이다 (계정을 쓸 수 없으면 null)
 */
async function partnerNow(conversation, turnServer, log) {
  let judged;
  try {
    judged = await loadWorkboardForOwner(conversation.userId, conversation.workboardId, 'run', { onServer: (turnServer && turnServer._id) || null });
  } catch (e) {
    log(`[chat] partner check failed conversation=${val(conversation._id)}: ${errorMessage(e)}`);
    return { workboard: null, block: 'check_failed', owner: null, checkFailed: true };
  }
  const { workboard, block, owner } = judged;
  if (block) return { workboard: null, block, owner };
  // 판정이 보는 것(있음 · 접근 · 켜짐 · 서버) 밖의 조건 — 텍스트 판이고 서버가 채팅을 받는 종류인가
  if (!isChatCapableWorkboard(workboard)) return { workboard: null, block: 'not_chat_capable', owner };
  // 같은 서버 문서라도 종류가 바뀌었으면 호출 방식 · 요금이 다르다 — 시작한 서버와 같은 연결로 보지 않는다
  if (!turnServer || workboard.serverId.serverType !== turnServer.serverType) return { workboard: null, block: 'other_server', owner };
  return { workboard, block: null, owner };
}

/** 턴 도중 대화 상대가 막혔다 — 루프가 모델 호출의 실패로 받아 턴을 끝낸다 */
class ChatTurnStoppedError extends Error {
  constructor(block) {
    super(turnStopText(block));
    this.name = 'ChatTurnStoppedError';
    this.block = block;
  }
}

/** 턴이 도는 동안 대화의 갱신 시각을 찍는 간격 — STALE_TURN_MS 보다 훨씬 짧아야 한다 */
const TURN_HEARTBEAT_MS = 60 * 1000;
/** 갱신 시각을 찍어 주는 최대 시간 — 이보다 긴 턴은 죽은 턴과 구분하지 않는다 */
const TURN_HEARTBEAT_MAX_MS = 30 * 60 * 1000;

const stamp = (messages) => messages.map((m) => ({ ...m, createdAt: new Date() }));

/**
 * 한 턴을 돌린다. 사용자 메시지는 호출 전에 대화에 저장돼 있어야 한다 (status: 'processing').
 * throw 하지 않는다 — 실패는 대화에 기록하고 결과로 돌려준다.
 *
 * @param {Object} args
 * @param {Object} args.user
 * @param {Object} args.conversation ConversationJob 문서 (kind: 'chat')
 * @param {Object} args.workboard 대화 상대 텍스트 판 (serverId populate). 모델을 부를 때는 이 문서가 아니라 그때 판정한 판 · 서버를 쓴다
 * @param {Function} [args.emit] (event, data) => void — 화면으로 보내는 진행 이벤트
 * @returns {Promise<{ ok: boolean, content?: string, error?: string, usage: Object, jobIds: string[], rounds: number, limitReached: boolean }>}
 */
async function runChatTurn({ user, conversation, workboard, emit = () => {}, log = console.log }) {
  const model = conversation.model || defaultModelOf(workboard);
  // 이 턴은 시작할 때 판정한 판의 서버로 돈다 — 판이 다른 서버로 옮겨지거나 그 서버의 종류가 바뀌면 다음 호출에서 막힌다
  const turnServer = workboard.serverId || null;
  // 한 번 막힌 판정은 그 턴이 끝날 때까지 막힌 채로 둔다 — 같은 라운드의 다음 도구도, 다음 모델 호출도 다시 묻지 않는다.
  // 잠깐의 조회 실패나 그사이 되돌린 설정이 막힌 뒤의 도구 · 호출을 통과시키지 않게 한다
  let stopped = null;
  const judgePartner = async () => {
    if (stopped) return stopped;
    const judged = await partnerNow(conversation, turnServer, log);
    if (judged.block) stopped = judged;
    return judged;
  };
  const { tools, handlers, state } = createChatTools({
    user,
    conversation,
    partnerNow: judgePartner, // 도구도 부를 때마다 같은 판정을 지난다 (#1480)
    deadlineAt: Date.now() + TURN_HEARTBEAT_MAX_MS, // 갱신 시각을 더는 안 찍는 때부터는 생성도 받지 않는다
    onJob: (job, wb) => emit('job', { jobId: String(job._id), status: job.status, workboard: { id: String(wb._id), name: wb.name, output: wb.outputFormat } }),
    log,
  });

  let savedRounds = 0;
  const fail = async (message) => {
    conversation.status = 'failed';
    conversation.error = { message };
    conversation.completedAt = new Date();
    await conversation.save();
    await require('./historyService').refresh('ConversationJob', conversation._id); // 히스토리에서의 자리 = 마지막으로 쓴 시각 (#1348)
    log(`[chat] turn failed conversation=${val(conversation._id)} savedRounds=${val(savedRounds)} jobs=${val(state.jobIds.length)} error=${val(message)}`);
    emit('error', { message, jobIds: state.jobIds });
    return { ok: false, error: message, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, jobIds: state.jobIds, rounds: savedRounds, limitReached: false };
  };

  // 도구 없이 길게 이어지는 응답은 중간 저장이 없다. 도는 동안 갱신 시각을 찍어 죽은 턴으로 보이지 않게 한다 —
  // 안 찍으면 STALE_TURN_MS 뒤에 다른 탭의 삭제·재전송이 통과한다 (#1331). 문서 인스턴스는 건드리지 않는다
  const turnStarted = Date.now();
  const heartbeat = setInterval(() => {
    // 끝나지 않는 응답(서버가 연결만 붙들고 있는 경우)까지 살려 두지는 않는다 — 상한을 넘기면 찍지 않아,
    // STALE_TURN_MS 뒤에는 예전처럼 삭제·재전송을 받는다
    if (Date.now() - turnStarted > TURN_HEARTBEAT_MAX_MS) return;
    ConversationJob.updateOne({ _id: conversation._id, status: 'processing' }, { $set: { updatedAt: new Date() } })
      .catch((e) => log(`[chat] heartbeat 실패 conversation=${val(conversation._id)}: ${errorMessage(e)}`));
  }, TURN_HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let result;
  try {
    const messages = await toModelMessages(conversation, { vision: sendsVision(workboard) });
    result = await runToolLoop({
      messages,
      tools,
      handlers,
      maxRounds: CHAT_MAX_ROUNDS,
      maxResultChars: CHAT_MAX_RESULT_CHARS,
      log,
      // 부르기 직전마다 대화 상대를 판정하고, 서버의 주소 · 키는 그 판정이 읽은 문서에서 읽는다 (#1480).
      // 막히면 던진다 — 루프는 모델 호출의 실패로 받아 멈추고, 그때까지 저장한 라운드는 남는다
      callModel: async (msgs, offered) => {
        const now = await judgePartner();
        if (now.block) {
          log(`[chat] partner blocked conversation=${val(conversation._id)} block=${val(now.block)} savedRounds=${val(savedRounds)}`);
          throw new ChatTurnStoppedError(now.block);
        }
        const server = now.workboard.serverId;
        return chatModelService(server).completeStream(
          server.serverUrl,
          serverApiKey(server),
          msgs,
          { model, tools: offered, timeout: server.configuration?.timeout || 60000, extraParams: now.workboard.llmExtraParams },
          (delta) => emit('token', { delta }),
        );
      },
      onToolCall: (call) => emit('tool_call', { id: call.id, name: call.name, arguments: call.arguments }),
      // outcome 'ok' 는 도구가 돌았다는 뜻일 뿐이다 — 도구가 오류를 돌려줬는지는 failed 로 알린다 (화면의 실시간 표시용)
      onToolResult: (call, r) => emit('tool_result', { id: call.id, name: call.name, outcome: r.outcome, failed: r.outcome !== 'ok' || /^\s*\{\s*"error"/.test(r.content || '') }),
      onRound: async (roundMessages) => {
        conversation.messages.push(...stamp(roundMessages));
        await conversation.save();
        savedRounds += 1;
        // 화면은 여기서 흘러온 글(도구 호출 전의 말)을 한 덩어리로 닫는다
        emit('round', { round: savedRounds });
      },
    });
  } catch (e) {
    return fail(e.message || 'LLM 호출에 실패했습니다.');
  } finally {
    clearInterval(heartbeat);
  }

  if (!result.content || !String(result.content).trim()) {
    return fail('LLM 서버에서 빈 응답을 반환했습니다.');
  }

  conversation.messages.push(...stamp([{ role: 'assistant', content: result.content }]));
  const prev = conversation.usage || {};
  conversation.usage = {
    promptTokens: (prev.promptTokens || 0) + (result.usage.promptTokens || 0),
    completionTokens: (prev.completionTokens || 0) + (result.usage.completionTokens || 0),
    totalTokens: (prev.totalTokens || 0) + (result.usage.totalTokens || 0),
  };
  const cost = computeOpenAITextCost(model, result.usage);
  if (cost) {
    conversation.costEstimate = {
      amount: +((conversation.costEstimate?.amount || 0) + cost.amount).toFixed(6),
      currency: cost.currency,
      pricingVersion: cost.pricingVersion,
    };
  }
  conversation.status = 'completed';
  conversation.error = undefined;
  conversation.completedAt = new Date();
  await conversation.save();
  await require('./historyService').refresh('ConversationJob', conversation._id); // 히스토리에서의 자리 = 마지막으로 쓴 시각 (#1348)
  if (typeof workboard.incrementUsage === 'function') await workboard.incrementUsage();

  log(`[chat] turn done conversation=${val(conversation._id)} rounds=${val(result.rounds)} toolCalls=${val(result.toolCalls)} jobs=${val(state.jobIds.length)} limitReached=${val(result.limitReached)}`);
  emit('done', { conversationId: String(conversation._id), content: result.content, usage: result.usage, jobIds: state.jobIds, limitReached: result.limitReached });
  return { ok: true, content: result.content, usage: result.usage, jobIds: state.jobIds, rounds: result.rounds, limitReached: result.limitReached };
}

module.exports = {
  runChatTurn,
  toModelMessages,
  buildSystemPrompt,
  defaultModelOf,
  titleFrom,
  isChatCapableServer,
  isChatCapableWorkboard,
  isTurnInProgress,
  CHAT_SERVER_TYPES,
  CHAT_SYSTEM_PROMPT,
  PARTNER_GONE_MESSAGE,
  TURN_STOP_TEXT,
  CHAT_MAX_ROUNDS,
  STALE_TURN_MS,
  TURN_HEARTBEAT_MS,
  TURN_HEARTBEAT_MAX_MS,
};
