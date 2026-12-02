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
const geminiInteractionsService = require('./geminiInteractionsService');
const { runToolLoop } = require('./llmToolLoop');
const { createChatTools } = require('./chatTools');
const { loadVisionImages } = require('../utils/visionImages');
const { decryptSecret } = require('../utils/secretCrypto');
const { textCostFor } = require('../utils/pricing');
const { getFieldByRole } = require('../utils/customFieldHelpers');
const { FIELD_ROLES, WELL_KNOWN_FIELD_NAME_TO_ROLE } = require('../constants/fieldRoles');
const { hideAddresses } = require('../utils/hideAddresses');

/**
 * 서버 종류별 호출 경로 (#1293). 모두 같은 내부 형식을 주고받는다 — 여기 있는 종류가 곧 채팅 상대가 될 수 있는 서버 종류다.
 * - OpenAI 공식 서버는 Responses API — 일부 모델(gpt-6.2-sol 등)이 Chat Completions 에서 function tools 를 거부한다
 * - 호환 서버는 Chat Completions — 가장 널리 지원되는 방식이다 (#769)
 * - Gemini 는 Interactions API (#1406) — 모델의 생각 단계를 대화에 저장했다가 돌려보낸다
 */
const CHAT_MODEL_SERVICES = Object.freeze({
  'OpenAI': { service: openAIResponsesService, computeCost: textCostFor('OpenAI') },
  'OpenAI Compatible': { service: openAIChatService, computeCost: textCostFor('OpenAI Compatible') },
  'Gemini': { service: geminiInteractionsService, computeCost: textCostFor('Gemini') },
});
const CHAT_SERVER_TYPES = Object.freeze(Object.keys(CHAT_MODEL_SERVICES));
const chatModelService = (server) => CHAT_MODEL_SERVICES[server.serverType].service;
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
    // 모델의 생각 단계 (#1406) — 받은 그대로 돌려보낸다. 쓰는 것은 Gemini 경로뿐이고 다른 서버 경로는 이 칸을 읽지 않는다
    if (m.role === 'assistant' && Array.isArray(m.thoughts) && m.thoughts.length > 0) out.thoughts = m.thoughts;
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

/** 턴이 도는 동안 대화의 갱신 시각을 찍는 간격 — STALE_TURN_MS 보다 훨씬 짧아야 한다 */
const TURN_HEARTBEAT_MS = 60 * 1000;
/** 한 턴의 기한 — 이보다 길게 도는 턴은 모델 호출을 끊는다. 갱신 시각도 이때까지(여유 포함) 찍는다 */
const TURN_HEARTBEAT_MAX_MS = 30 * 60 * 1000;
/** 턴의 기한을 넘기고도 도는 실행에 갱신 시각을 더 찍어 주는 여유 */
const TURN_HEARTBEAT_GRACE_MS = 5 * 60 * 1000;

const stamp = (messages) => messages.map((m) => ({ ...m, createdAt: new Date() }));

/**
 * 한 턴을 돌린다. 사용자 메시지는 호출 전에 대화에 저장돼 있어야 한다 (status: 'processing').
 * throw 하지 않는다 — 실패는 대화에 기록하고 결과로 돌려준다.
 *
 * @param {Object} args
 * @param {Object} args.user
 * @param {Object} args.conversation ConversationJob 문서 (kind: 'chat')
 * @param {Object} args.workboard 대화 상대 텍스트 판 (serverId populate)
 * @param {Function} [args.emit] (event, data) => void — 화면으로 보내는 진행 이벤트
 * @returns {Promise<{ ok: boolean, content?: string, error?: string, usage: Object, jobIds: string[], rounds: number, limitReached: boolean }>}
 */
async function runChatTurn({ user, conversation, workboard, turnToken, emit = () => {}, log = console.log }) {
  const turnStarted = Date.now();
  // 턴 전체의 기한 — 모델 호출 하나하나가 아니라 턴에 건다. 호출마다 기한을 주면 턴은 그 몇 배를 돌 수 있다 (#1397)
  const turnDeadline = turnStarted + TURN_HEARTBEAT_MAX_MS;
  // 이 실행이 아직 이 대화의 턴을 쥐고 있는가 — 죽은 턴으로 보여 다른 요청이 넘겨받았으면 표가 바뀌어 있다.
  // 넘겨받기 당한 실행은 대화에 아무것도 쓰지 않는다 (넘겨받은 쪽의 기록을 덮지 않게)
  let lost = false;
  const owns = async () => {
    if (lost) return false;
    if (!turnToken) return true; // 표 없이 부른 호출(테스트 · 옛 경로)은 따지지 않는다
    if (!(await ConversationJob.exists({ _id: conversation._id, status: 'processing', turnToken }))) lost = true;
    return !lost;
  };
  // 저장도 표가 맞을 때만 한다 — 위 확인과 저장 사이에 넘겨받기가 끼어들어도 옛 실행의 저장이 새 턴을 덮지 않는다
  const save = () => saveOwned(conversation, turnToken);
  const lostResult = () => {
    log(`[chat] turn lost — 다른 요청이 넘겨받았다 conversation=${conversation._id} jobs=${state.jobIds.length}`);
    emit('error', { message: '이 요청은 너무 오래 걸려 다른 요청이 이어받았습니다. 대화를 다시 열어 확인하세요.', jobIds: state.jobIds });
    return { ok: false, error: 'turn lost', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, jobIds: state.jobIds, rounds: 0, limitReached: false };
  };
  const server = workboard.serverId;
  const model = conversation.model || defaultModelOf(workboard);
  const { tools, handlers, state } = createChatTools({
    user,
    conversation,
    deadlineAt: turnDeadline, // 턴의 기한이 지나면 생성도 받지 않는다
    turnToken,
    onJob: (job, wb) => emit('job', { jobId: String(job._id), status: job.status, workboard: { id: String(wb._id), name: wb.name, output: wb.outputFormat } }),
    log,
  });

  let savedRounds = 0;
  const fail = async (rawMessage, spent = null) => {
    // 대화에 남기고 화면에 보내는 문구에서는 서버 주소를 가린다 (#1342). 원문은 아래 로그에만 남는다
    const message = hideAddresses(rawMessage);
    if (!(await owns())) return lostResult();
    // 실패하기 전에 끝난 모델 호출의 토큰 · 비용은 이미 쓴 것이다 — 기록한다 (#1397)
    if (spent) addTurnUsage(conversation, server, model, spent.usage, spent.usages);
    conversation.status = 'failed';
    conversation.error = { message };
    conversation.completedAt = new Date();
    try { await save(); } catch (e) { if (e instanceof TurnLostError) return lostResult(); throw e; }
    await require('./historyService').refresh('ConversationJob', conversation._id); // 히스토리에서의 자리 = 마지막으로 쓴 시각 (#1348)
    log(`[chat] turn failed conversation=${conversation._id} savedRounds=${savedRounds} jobs=${state.jobIds.length} error=${rawMessage}`);
    emit('error', { message, jobIds: state.jobIds });
    return { ok: false, error: message, usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, jobIds: state.jobIds, rounds: savedRounds, limitReached: false };
  };

  // 도구 없이 길게 이어지는 응답은 중간 저장이 없다. 도는 동안 갱신 시각을 찍어 죽은 턴으로 보이지 않게 한다 —
  // 안 찍으면 STALE_TURN_MS 뒤에 다른 탭의 삭제·재전송이 통과한다 (#1331). 문서 인스턴스는 건드리지 않는다
  const heartbeat = setInterval(() => {
    // 턴이 도는 동안은 계속 찍는다 — 턴 자체에 기한이 있어(아래 callModel) 끝나지 않는 응답을 영영 살려 두지 않는다.
    // 기한을 한참 넘기고도 돌고 있으면(도구 처리가 멈춘 경우 등) 그만 찍는다 — STALE_TURN_MS 뒤에 삭제·재전송을 받는다
    if (Date.now() > turnDeadline + TURN_HEARTBEAT_GRACE_MS) return;
    ConversationJob.updateOne({ _id: conversation._id, status: 'processing', ...(turnToken ? { turnToken } : {}) }, { $set: { updatedAt: new Date() } })
      // 맞는 문서가 없다 — 대화가 지워졌거나 다른 요청이 넘겨받았다
      .then((r) => { if (turnToken && r && r.matchedCount === 0) lost = true; })
      .catch((e) => log(`[chat] heartbeat 실패 conversation=${conversation._id}: ${e.message}`));
  }, TURN_HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  let result;
  try {
    const messages = await toModelMessages(conversation, { vision: sendsVision(workboard) });
    const apiKey = decryptSecret(server.configuration?.apiKey);
    result = await runToolLoop({
      messages,
      tools,
      handlers,
      maxRounds: CHAT_MAX_ROUNDS,
      maxResultChars: CHAT_MAX_RESULT_CHARS,
      // 도구가 던진 오류(대기열 · 생성 서버 연결 실패 등)의 문구는 대화에 저장되고 LLM 에게도 간다 — 주소는 가린다
      describeError: (e) => {
        log(`[chat] tool handler error conversation=${conversation._id}: ${e?.message || e}`);
        return hideAddresses(e?.message || e);
      },
      log,
      callModel: (msgs, offered) => {
        const remaining = turnDeadline - Date.now();
        if (remaining <= 0) throw new Error(`응답이 ${Math.round(TURN_HEARTBEAT_MAX_MS / 60000)}분 넘게 이어져 중단했습니다.`);
        return chatModelService(server).completeStream(
          server.serverUrl,
          apiKey,
          msgs,
          // 응답 머리를 기다리는 시간도 턴의 남은 시간을 넘지 않는다
          { model, tools: offered, timeout: Math.min(server.configuration?.timeout || 60000, remaining), extraParams: workboard.llmExtraParams, streamTotalTimeout: remaining },
          (delta) => emit('token', { delta }),
        );
      },
      onToolCall: (call) => emit('tool_call', { id: call.id, name: call.name, arguments: call.arguments }),
      // outcome 'ok' 는 도구가 돌았다는 뜻일 뿐이다 — 도구가 오류를 돌려줬는지는 failed 로 알린다 (화면의 실시간 표시용)
      onToolResult: (call, r) => emit('tool_result', { id: call.id, name: call.name, outcome: r.outcome, failed: r.outcome !== 'ok' || /^\s*\{\s*"error"/.test(r.content || '') }),
      onRound: async (roundMessages) => {
        if (!(await owns())) throw new TurnLostError();
        conversation.messages.push(...stamp(roundMessages));
        await save();
        savedRounds += 1;
        // 라운드를 저장할 때마다 히스토리에서의 자리도 맞춘다 — 턴이 끝나기 전에 서버가 내려가도 어긋나지 않게 (#1397).
        // 히스토리 때문에 턴이 실패하면 안 된다
        await require('./historyService').refresh('ConversationJob', conversation._id)
          .catch((e) => log(`[chat] history refresh 실패 conversation=${conversation._id}: ${e.message}`));
        // 화면은 여기서 흘러온 글(도구 호출 전의 말)을 한 덩어리로 닫는다
        emit('round', { round: savedRounds });
      },
    });
  } catch (e) {
    if (e instanceof TurnLostError) return lostResult();
    return fail(e.message || 'LLM 호출에 실패했습니다.', { usage: e.usage, usages: e.usages });
  } finally {
    clearInterval(heartbeat);
  }

  if (!result.content || !String(result.content).trim()) {
    return fail('LLM 서버에서 빈 응답을 반환했습니다.', { usage: result.usage, usages: result.usages });
  }
  if (!(await owns())) return lostResult();

  conversation.messages.push(...stamp([{ role: 'assistant', content: result.content, ...(Array.isArray(result.thoughts) && result.thoughts.length > 0 ? { thoughts: result.thoughts } : {}) }]));
  addTurnUsage(conversation, server, model, result.usage, result.usages);
  conversation.status = 'completed';
  conversation.error = undefined;
  conversation.completedAt = new Date();
  try { await save(); } catch (e) { if (e instanceof TurnLostError) return lostResult(); throw e; }
  await require('./historyService').refresh('ConversationJob', conversation._id); // 히스토리에서의 자리 = 마지막으로 쓴 시각 (#1348)
  if (typeof workboard.incrementUsage === 'function') await workboard.incrementUsage();

  log(`[chat] turn done conversation=${conversation._id} rounds=${result.rounds} toolCalls=${result.toolCalls} jobs=${state.jobIds.length} limitReached=${result.limitReached}`);
  emit('done', { conversationId: String(conversation._id), content: result.content, usage: result.usage, jobIds: state.jobIds, limitReached: result.limitReached });
  return { ok: true, content: result.content, usage: result.usage, jobIds: state.jobIds, rounds: result.rounds, limitReached: result.limitReached };
}

/** 넘겨받기 당한 실행이 저장을 그만두는 표시 */
class TurnLostError extends Error {
  constructor() { super('turn lost'); this.name = 'TurnLostError'; }
}

/**
 * 턴 표가 아직 맞을 때만 저장한다 (mongoose 의 $where — 저장 조건에 덧붙는다). 표가 바뀌었으면(다른 요청이 넘겨받았다)
 * 맞는 문서가 없어 저장되지 않는다 → TurnLostError. 표 없이 부른 호출은 그냥 저장한다
 */
async function saveOwned(conversation, turnToken) {
  if (!turnToken) return conversation.save();
  conversation.$where = { ...(conversation.$where || {}), status: 'processing', turnToken };
  try {
    return await conversation.save();
  } catch (e) {
    // 맞는 문서가 없다 — 표가 바뀌었다. 배열을 바꾼 저장은 같은 일을 버전 오류로 알린다 (조건에 버전이 함께 실린다)
    if (e && (e.name === 'DocumentNotFoundError' || e.name === 'VersionError')) throw new TurnLostError();
    throw e;
  }
}

/**
 * 한 턴이 쓴 토큰과 비용을 대화에 더한다. 비용은 호출마다 계산해 더한다 — 입력이 길면 단가가 오르는 모델이 있어,
 * 한 턴의 합계로 계산하면 단가 구간이 틀린다
 */
function addTurnUsage(conversation, server, model, usage, usages) {
  const u = usage || {};
  const prev = conversation.usage || {};
  conversation.usage = {
    promptTokens: (prev.promptTokens || 0) + (u.promptTokens || 0),
    completionTokens: (prev.completionTokens || 0) + (u.completionTokens || 0),
    totalTokens: (prev.totalTokens || 0) + (u.totalTokens || 0),
    ...((prev.cachedTokens || 0) + (u.cachedTokens || 0) > 0 ? { cachedTokens: (prev.cachedTokens || 0) + (u.cachedTokens || 0) } : {}),
  };
  const { computeCost } = CHAT_MODEL_SERVICES[server.serverType];
  const costs = (Array.isArray(usages) && usages.length > 0 ? usages : [u]).map((one) => computeCost(model, one)).filter(Boolean);
  if (costs.length === 0) return;
  conversation.costEstimate = {
    amount: +((conversation.costEstimate?.amount || 0) + costs.reduce((sum, c) => sum + c.amount, 0)).toFixed(6),
    currency: costs[0].currency,
    pricingVersion: costs[costs.length - 1].pricingVersion,
  };
}

/** 끊긴 턴을 넘겨받았는데 그 턴이 이미 작업을 등록해 둔 경우의 답 */
const interruptedTurnReply = (count) => `앞선 요청을 처리하던 중 서버가 중단됐습니다. 그때 이미 등록된 생성 작업 ${count}건이 있어 다시 만들지 않았습니다. `
  + '진행과 결과는 작업 패널에서 확인하세요. 더 필요한 것이 있으면 다시 요청해 주세요.';

/**
 * 끊긴 턴을 LLM 을 다시 부르지 않고 끝낸다 (#1342).
 *
 * 작업을 등록한 직후, 그 라운드를 대화에 저장하기 전에 서버가 내려간 턴이다. 대화 기록에는 등록한 흔적이 없어서
 * 턴을 처음부터 다시 돌리면 모델이 같은 생성을 한 번 더 등록한다 — ComfyUI 는 두 번 돌고 유료 API 는 두 번 과금된다.
 * 하다 만 것은 다시 돌리지 않는다 (작업 쪽 #1338 과 같은 결정). 이미 등록된 작업을 알리고 턴을 닫는다.
 *
 * @param {Object} args.conversation 넘겨받은 대화 (status: 'processing')
 * @param {Array} args.jobs 그 턴이 등록해 둔 작업 (workboardId populate)
 */
async function finishInterruptedTurn({ conversation, jobs, registered, turnToken, emit = () => {}, log = console.log }) {
  const jobIds = jobs.map((j) => String(j._id));
  // registered — 그 턴이 등록한 작업 수. 그 뒤 사용자가 지운 작업은 jobs 에 없어도 센다
  const content = interruptedTurnReply(Math.max(jobs.length, Number(registered) || 0));
  for (const job of jobs) {
    const wb = job.workboardId && job.workboardId._id ? job.workboardId : null;
    emit('job', { jobId: String(job._id), status: job.status, workboard: wb ? { id: String(wb._id), name: wb.name, output: wb.outputFormat } : null });
  }
  conversation.messages.push(...stamp([{ role: 'assistant', content }]));
  conversation.status = 'completed';
  conversation.error = undefined;
  conversation.completedAt = new Date();
  try {
    await saveOwned(conversation, turnToken);
  } catch (e) {
    if (!(e instanceof TurnLostError)) throw e;
    // 그사이 다른 요청이 이 턴을 넘겨받았다 — 쓰지 않는다
    log(`[chat] interrupted turn close skipped — 다른 요청이 넘겨받았다 conversation=${conversation._id}`);
    emit('error', { message: '이 요청은 다른 요청이 이어받았습니다. 대화를 다시 열어 확인하세요.', jobIds });
    return { ok: false, error: 'turn lost', usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }, jobIds, rounds: 0, limitReached: false };
  }
  await require('./historyService').refresh('ConversationJob', conversation._id); // 히스토리에서의 자리 = 마지막으로 쓴 시각 (#1348)
  log(`[chat] interrupted turn closed without rerun conversation=${conversation._id} jobs=${jobIds.length}`);
  const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  emit('token', { delta: content });
  emit('done', { conversationId: String(conversation._id), content, usage, jobIds, limitReached: false });
  return { ok: true, content, usage, jobIds, rounds: 0, limitReached: false };
}

/** 넘겨받은 턴을 LLM 을 부르지 않고 실패로 닫는다 — 이어 돌릴 수 없게 된 턴 (판이 옮겨져 모델을 못 쓰는 경우 등) */
async function failTakenOverTurn({ conversation, message, turnToken, emit = () => {}, log = console.log }) {
  conversation.status = 'failed';
  conversation.error = { message };
  conversation.completedAt = new Date();
  try {
    await saveOwned(conversation, turnToken);
  } catch (e) {
    if (!(e instanceof TurnLostError)) throw e;
    log(`[chat] taken-over turn fail skipped — 다른 요청이 넘겨받았다 conversation=${conversation._id}`);
    return { ok: false, error: 'turn lost' };
  }
  await require('./historyService').refresh('ConversationJob', conversation._id);
  log(`[chat] taken-over turn closed as failed conversation=${conversation._id}`);
  emit('error', { message, jobIds: [] });
  return { ok: false, error: message };
}

module.exports = {
  runChatTurn,
  finishInterruptedTurn,
  failTakenOverTurn,
  toModelMessages,
  buildSystemPrompt,
  defaultModelOf,
  titleFrom,
  isChatCapableServer,
  isChatCapableWorkboard,
  isTurnInProgress,
  CHAT_SERVER_TYPES,
  CHAT_SYSTEM_PROMPT,
  CHAT_MAX_ROUNDS,
  STALE_TURN_MS,
  TURN_HEARTBEAT_MS,
  TURN_HEARTBEAT_MAX_MS,
  TURN_HEARTBEAT_GRACE_MS,
};
