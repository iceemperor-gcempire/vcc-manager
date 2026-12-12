const crypto = require('crypto');
const express = require('express');
const mongoose = require('mongoose');
const { requireAuth } = require('../middleware/auth');
const { loadWorkboard, openableWorkboardFilter } = require('../services/workboardUse');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const Workboard = require('../models/Workboard');
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { MAX_IMAGES } = require('../utils/visionImages');
const { isChatConversation, idleTurnFilter } = require('../utils/conversationView');
const { hideAddresses } = require('../utils/hideAddresses');
const { resolveChatModel, hasModelPicker } = require('../services/chatModelChoice');
const { logError, val } = require('../utils/logError');
const {
  runChatTurn, finishInterruptedTurn, failTakenOverTurn, buildSystemPrompt, defaultModelOf, titleFrom,
  isChatCapableWorkboard, isTurnInProgress,
} = require('../services/chatService');
const historyService = require('../services/historyService');
const { deleteConversationById } = require('../services/historyDeletion');
const { attachBoards } = require('../services/attachedBoards');

const router = express.Router();

// 채팅 화면 (#1284, 에픽 #1267).
//
// 대화는 ConversationJob(kind: 'chat')이고, 대화에서 만든 생성 작업은 보통 작업(ImageGenerationJob)에
// conversationId 로 이어진다. 둘 다 작업 히스토리에 그대로 보인다.

const MAX_MESSAGE_CHARS = 20000;
const isId = (v) => typeof v === 'string' && v.length === 24 && mongoose.isValidObjectId(v);

/** 내 채팅 대화 하나. 없거나 남의 것이면 같은 404 */
async function loadMyChat(req, res, id = req.params.id) {
  if (!isId(id)) { res.status(404).json({ message: '대화를 찾을 수 없습니다.' }); return null; }
  const conversation = await ConversationJob.findById(id);
  if (!conversation || !isChatConversation(conversation) || String(conversation.userId) !== String(req.user._id)) {
    res.status(404).json({ message: '대화를 찾을 수 없습니다.' });
    return null;
  }
  return conversation;
}

/** 내 이미지(올린 것·만든 것)를 받은 순서대로. 내 것이 아닌 id 는 빠진다 */
async function findMyImages(imageIds, userId) {
  const [uploaded, generated] = await Promise.all([
    UploadedImage.find({ _id: { $in: imageIds }, userId }).select('url').lean(),
    GeneratedImage.find({ _id: { $in: imageIds }, userId }).select('url').lean(),
  ]);
  const byId = new Map([...uploaded, ...generated].map((d) => [String(d._id), d]));
  return imageIds.filter((id) => byId.has(String(id))).map((id) => ({ imageId: id, url: byId.get(String(id)).url }));
}

// GET /workboards — 대화 상대로 고를 수 있는 텍스트 판 (사용량 순). 비어 있으면 화면이 만들라고 안내한다
router.get('/workboards', requireAuth, async (req, res) => {
  try {
    // 열 수 있는 판의 조건은 판정 파일의 것을 쓴다 — 켜짐 칸이 비어 있는 판을 다른 목록 · 판정과 같게 읽는다 (#1480)
    const all = await Workboard.find({ ...openableWorkboardFilter(req.user), outputFormat: 'text' })
      .sort({ usageCount: -1, name: 1 })
      .populate('serverId', 'name serverType isActive');
    // 기본 모델이 있거나, 새 대화에서 모델을 고를 수 있는 판(서버 모델 목록에서 고르는 칸이 있는 판)이어야 한다 (#1385)
    const capable = all.filter(isChatCapableWorkboard);
    const usable = capable.filter((wb) => defaultModelOf(wb) || hasModelPicker(wb));
    console.log(`[chat] workboards accessibleText=${val(all.length)} chatCapable=${val(capable.length)} usable=${val(usable.length)}`);
    res.json({
      success: true,
      data: {
        workboards: usable.map((wb) => ({
          _id: wb._id,
          name: wb.name,
          description: wb.description || '',
          usageCount: wb.usageCount || 0,
          model: defaultModelOf(wb),
          // 새 대화에서 모델을 고를 수 있는가 — 선택 목록은 GET /servers/:id/models?detailed=true&workboardId=… (#1385)
          canChooseModel: hasModelPicker(wb),
          server: { _id: wb.serverId._id, name: wb.serverId.name, serverType: wb.serverId.serverType },
          acceptsImages: (wb.additionalInputFields || []).some((f) => f && f.type === 'image'),
        })),
        // 텍스트 판은 있는데 대화 상대로 못 쓰는 경우를 화면이 구분해 안내한다
        textWorkboards: all.length,
      },
    });
  } catch (error) {
    logError(`Chat workboards error:`, error);
    res.status(500).json({ message: error.message });
  }
});

// GET /sessions — 내 채팅 대화 목록 (최근에 쓴 순). 메시지는 싣지 않는다.
//   이어 읽기는 before(앞서 받은 마지막 항목의 updatedAt) + beforeId(그 항목의 id)로 한다 (#1342) —
//   page 로 건너뛰면 읽는 사이 대화가 갱신돼 순서가 밀릴 때 항목이 빠지거나 두 번 나온다
router.get('/sessions', requireAuth, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const mine = { userId: req.user._id, kind: 'chat' };
    let filter = mine;
    let cursor = false;
    if (req.query.before !== undefined) {
      const before = new Date(String(req.query.before));
      if (Number.isNaN(before.getTime())) return res.status(400).json({ message: 'before 는 시각(ISO 8601)이어야 합니다.' });
      const { beforeId } = req.query;
      if (beforeId !== undefined && !isId(beforeId)) return res.status(400).json({ message: 'beforeId 가 올바르지 않습니다.' });
      cursor = true;
      // 같은 시각의 항목은 id 로 가른다 — beforeId 가 없으면 그 시각의 항목은 모두 이미 받은 것으로 친다
      filter = {
        ...mine,
        $or: [{ updatedAt: { $lt: before } }, ...(beforeId ? [{ updatedAt: before, _id: { $lt: new mongoose.Types.ObjectId(beforeId) } }] : [])],
      };
    }
    const [items, total] = await Promise.all([
      ConversationJob.find(filter)
        .select('title status model workboardId createdAt updatedAt')
        .sort({ updatedAt: -1, _id: -1 })
        .skip(cursor ? 0 : (page - 1) * limit)
        .limit(limit)
        .lean(),
      ConversationJob.countDocuments(mine),
    ]);
    // turnInProgress — 응답을 받는 중인지는 서버가 판정해 준다 (죽은 턴 기준이 여기 한 곳에만 있게)
    const sessions = items.map((s) => ({ ...s, turnInProgress: isTurnInProgress(s) }));
    console.log(`[chat] sessions mode=${val(cursor ? 'cursor' : 'page')} page=${val(cursor ? null : page)} limit=${val(limit)} returned=${val(sessions.length)} total=${val(total)}`);
    // 대화 상대 작업판은 조회에서 붙여 읽지 않는다 — 싣는 줄에서 요청한 사용자의 판정으로 붙인다 (#1444, docs/CODE_INVARIANTS.md 12절).
    // 지금 접근할 수 없는 판은 식별자만, 지워진 판은 null 로 실린다
    res.json({ success: true, data: { sessions: await attachBoards(req.user, sessions, 'label', ['workboardId']), pagination: { current: cursor ? null : page, pages: Math.ceil(total / limit), total } } });
  } catch (error) {
    logError(`Chat sessions error:`, error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * 이 대화에서 만든 내 작업 (만든 순, 결과 미디어 포함) — 대화 상세와 작업만 읽는 조회가 같은 꼴을 쓴다.
 * 작업 오류 문구의 서버 주소는 가려서 보낸다 (#1342) — 채팅 화면이 그 문구를 그대로 보인다. 작업 기록은 고치지 않는다.
 * 작업판은 여기서 붙여 읽지 않는다 — 응답을 싣는 줄에서 요청한 사용자의 판정으로 붙인다 (#1444)
 */
async function findChatJobs(conversationId, userId) {
  const jobs = await ImageGenerationJob.find({ conversationId, userId })
    .sort({ createdAt: 1 })
    .select('-workflowData -resolvedWorkflowData')
    .populate('resultImages')
    .populate('resultVideos')
    .populate('resultAudios');
  for (const job of jobs) {
    if (job.error && job.error.message) job.error.message = hideAddresses(job.error.message);
  }
  return jobs;
}

// GET /sessions/:id — 대화 전체 + 이 대화에서 만든 작업 (작업 패널용, 결과 미디어 포함)
router.get('/sessions/:id', requireAuth, async (req, res) => {
  try {
    const conversation = await loadMyChat(req, res);
    if (!conversation) return;
    const jobs = await findChatJobs(conversation._id, req.user._id);
    // 대화의 작업판과 그 대화에서 만든 작업의 작업판 — 둘 다 싣는 줄에서 붙인다 (#1444). 내 대화 · 내 작업이어도
    // 지금 접근할 수 없는 판의 이름은 싣지 않는다
    res.json({
      success: true,
      data: {
        session: await attachBoards(req.user, conversation, 'label', ['workboardId']),
        jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']),
        turnInProgress: isTurnInProgress(conversation),
      },
    });
  } catch (error) {
    logError(`Chat session get error:`, error);
    res.status(500).json({ message: error.message });
  }
});

// GET /sessions/:id/jobs — 이 대화에서 만든 작업만 (#1342). 화면이 응답을 스트림으로 받는 동안에는 대화 전체를
// 다시 읽지 않는다 (저장본과 스트림이 같은 메시지를 두 번 그린다) — 그동안 작업 패널은 이 조회로 갱신한다
router.get('/sessions/:id/jobs', requireAuth, async (req, res) => {
  try {
    const conversation = await loadMyChat(req, res);
    if (!conversation) return;
    const jobs = await findChatJobs(conversation._id, req.user._id);
    res.json({ success: true, data: { jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']) } });
  } catch (error) {
    logError('Chat session jobs error:', error);
    res.status(500).json({ message: error.message });
  }
});

// PATCH /sessions/:id — 제목 변경
router.patch('/sessions/:id', requireAuth, async (req, res) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title || title.length > 200) return res.status(400).json({ message: '제목은 1~200자여야 합니다.' });
    const conversation = await loadMyChat(req, res);
    if (!conversation) return;
    // updateOne 으로 제목만 — 도는 턴이 있으면 문서 전체 저장이 그 턴의 메시지를 덮을 수 있다
    await ConversationJob.updateOne({ _id: conversation._id }, { $set: { title } }, { timestamps: false });
    // 제목은 히스토리 검색 대상이다 (#1348)
    await historyService.refresh('ConversationJob', conversation._id);
    res.json({ success: true, data: { _id: conversation._id, title } });
  } catch (error) {
    logError(`Chat session rename error:`, error);
    res.status(500).json({ message: error.message });
  }
});

// DELETE /sessions/:id — 대화 삭제. 만든 작업과 생성물은 남긴다 (사용자 것) — 연결만 끊는다
router.delete('/sessions/:id', requireAuth, async (req, res) => {
  try {
    // 내 채팅 대화만 — 규칙은 services/historyDeletion 에 있다 (대화 삭제 · 히스토리 일괄 삭제와 같다)
    const out = await deleteConversationById(req.params.id, req.user, { ownerOnly: true, chatOnly: true });
    if (!out.ok) return res.status(out.status).json({ message: out.reason });
    console.log(`[chat] session deleted conversation=${val(req.params.id)} unlinkedJobs=${val(out.unlinkedJobs || 0)}`);
    res.json({ success: true });
  } catch (error) {
    logError(`Chat session delete error:`, error);
    res.status(500).json({ message: error.message });
  }
});

// POST /messages — 메시지 보내기 (SSE). sessionId 가 없으면 새 대화를 연다
//   body: { sessionId?, workboardId? (새 대화에 필수), text, imageIds? }
//   events: session { sessionId, title } → token { delta } / tool_call / tool_result / round / job → done | error
/** 전송 요청 id — 화면은 UUID 를 보낸다. 길이와 글자만 본다 */
const REQUEST_ID = /^[A-Za-z0-9_-]{8,64}$/;
const hasRequest = (conversation, requestId) => (conversation.messages || []).some((m) => m.requestId === requestId);
/**
 * 그 요청의 턴이 답 없이 열려 있으면 그 사용자 메시지의 자리, 아니면 -1.
 * 사용자 메시지 뒤에 저장된 도구 라운드(도구를 부른 assistant · tool)는 건너뛴다 — 라운드를 몇 개 저장한 뒤 죽은 턴도 열린 턴이다.
 * 최종 답(도구 호출 없는 assistant)이나 다른 사용자 메시지가 뒤에 있으면 그 요청의 턴은 끝난 것이다
 */
const openTurnStart = (conversation, requestId) => {
  const msgs = conversation.messages || [];
  let i = msgs.length - 1;
  while (i >= 0 && (msgs[i].role === 'tool' || (msgs[i].role === 'assistant' && (msgs[i].toolCalls || []).length > 0))) i -= 1;
  // requestId 를 안 주면 어느 요청의 턴이든 본다 (새 요청이 죽은 턴 뒤에 붙는 경우)
  return i >= 0 && msgs[i].role === 'user' && (requestId === undefined || msgs[i].requestId === requestId) ? i : -1;
};
// 메시지는 올라갔는데 턴이 죽었다 (저장 직후 · 도구 라운드 사이에 서버가 내려간 경우 등) — 그 요청의 턴이 답 없이 열린 채
// 오래 processing 에 머문 대화. 같은 요청의 재시도가 여기에 "이미 받았다" 만 들으면 답을 받을 길이 없다
const isUnansweredDeadTurn = (conversation, requestId) => conversation.status === 'processing' && !isTurnInProgress(conversation)
  && openTurnStart(conversation, requestId) >= 0;

/**
 * 죽은 턴이 등록해 둔 작업 — 그 턴의 사용자 메시지보다 나중에 이 대화에서 만들어진 작업.
 * 대화에 이미 적힌 것(저장된 도구 라운드의 작업)도 센다: 하나라도 있으면 그 턴은 다시 돌리지 않는다 — 기록을 본 모델이
 * 같은 생성을 다시 부를 수 있고, 이어 돌리는 턴은 생성 횟수 상한을 처음부터 다시 센다.
 * 작업의 대화 연결은 등록과 함께 적히므로 (services/chatTools), 등록 직후 서버가 내려갔어도 여기서 찾는다
 */
async function jobsOfInterruptedTurn(conversation, requestId) {
  const start = openTurnStart(conversation, requestId);
  const first = start >= 0 ? conversation.messages[start] : null;
  const since = first && first.createdAt ? new Date(first.createdAt) : null;
  // 대화에 적힌 생성 결과의 작업 id — 그 작업을 사용자가 그 뒤 지웠어도 그 턴은 생성을 한 것이다 (다시 돌리면 또 만든다)
  const ids = new Set();
  for (const m of start >= 0 ? conversation.messages.slice(start + 1) : []) {
    if (m.role !== 'tool' || m.name !== 'generate') continue;
    try {
      const result = JSON.parse(m.content);
      if (result && typeof result.jobId === 'string' && result.jobId) ids.add(result.jobId);
    } catch (_) { /* 잘린 결과 등 — 아래의 작업 조회가 남은 근거다 */ }
  }
  const jobs = !since || Number.isNaN(since.getTime()) ? [] : await ImageGenerationJob.find({ conversationId: conversation._id, userId: conversation.userId, createdAt: { $gte: since } })
    .sort({ createdAt: 1 })
    .select('status createdAt');
  for (const j of jobs) ids.add(String(j._id));
  return { jobs, registered: ids.size };
}

/** 답 없이 죽은 앞 턴을 닫는 말 — 새 요청이 그 뒤에 붙을 때 대화에 남긴다. 모델도 이 말을 읽는다 */
const abandonedTurnNote = ({ jobs, registered }) => (registered > 0
  ? `앞선 요청은 서버가 중단되어 끝까지 처리하지 못했습니다. 그때 생성 작업 ${registered}건이 이미 등록됐습니다`
    + `${jobs.length > 0 ? ` (작업 id: ${jobs.map((j) => String(j._id)).join(', ')})` : ''}. 진행과 결과는 작업 패널에서 볼 수 있습니다.`
  : '앞선 요청은 서버가 중단되어 답하지 못했습니다.');

// 이미 받은 전송 요청 (#1297) — 메시지를 다시 붙이지도, 턴을 다시 돌리지도 않는다. 화면이 평소처럼 읽도록 SSE 로
// 어느 대화인지만 알려 주고 닫는다. 화면은 그 대화의 저장본(응답 중이면 turnInProgress)을 읽어 이어 본다
function answerDuplicate(res, conversation, requestId) {
  console.log(`[chat] duplicate request conversation=${val(conversation._id)} requestId=${val(requestId)}`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  res.write(`event: session\ndata: ${JSON.stringify({ sessionId: String(conversation._id), title: conversation.title || '' })}\n\n`);
  res.write(`event: duplicate\ndata: ${JSON.stringify({ sessionId: String(conversation._id) })}\n\n`);
  return res.end();
}

router.post('/messages', requireAuth, async (req, res) => {
  let heartbeat = null;
  try {
    const { sessionId, workboardId } = req.body || {};
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const imageIds = Array.isArray(req.body?.imageIds) ? req.body.imageIds : [];
    if (!text) return res.status(400).json({ message: '메시지를 입력하세요.' });
    if (text.length > MAX_MESSAGE_CHARS) return res.status(400).json({ message: `메시지는 ${MAX_MESSAGE_CHARS}자까지 보낼 수 있습니다.` });
    if (imageIds.length > MAX_IMAGES || !imageIds.every(isId)) {
      return res.status(400).json({ message: `이미지는 ${MAX_IMAGES}장까지 붙일 수 있습니다.` });
    }

    // 전송 요청 id (#1297) — 화면이 메시지마다 만들어 보낸다. 응답을 못 받아 다시 보낸 같은 요청은 한 번만 받는다.
    // 안 보내면 예전처럼 매번 새 요청이다
    const requestId = req.body?.requestId;
    if (requestId !== undefined && !(typeof requestId === 'string' && REQUEST_ID.test(requestId))) {
      return res.status(400).json({ message: 'requestId 형식이 올바르지 않습니다.' });
    }

    let conversation = null;
    let createdNow = false; // 이번 요청이 대화를 새로 만들었는가
    let resume = false; // 이미 올라간 메시지의 죽은 턴을 다시 돌린다 — 메시지를 또 붙이지 않는다
    // 이 요청이 잡는 턴의 표 — 넘겨받기 당한 옛 실행이 대화에 쓰거나 작업을 등록하지 못하게 한다 (#1397)
    const turnToken = crypto.randomUUID();
    if (sessionId !== undefined && sessionId !== null) {
      conversation = await loadMyChat(req, res, String(sessionId));
      if (!conversation) return;
      // 턴이 아직 돌고 있어도 같은 요청이면 409 가 아니라 "이미 받았다" 로 답한다.
      // 다만 메시지만 올라가고 턴이 죽은 요청이면 그 턴을 다시 돌린다 (아래 resume)
      if (requestId && hasRequest(conversation, requestId)) {
        if (!isUnansweredDeadTurn(conversation, requestId)) return answerDuplicate(res, conversation, requestId);
        resume = true;
      } else if (isTurnInProgress(conversation)) return res.status(409).json({ message: '이 대화는 아직 응답을 받는 중입니다.' });
    } else if (!isId(workboardId)) {
      return res.status(400).json({ message: '대화 상대로 쓸 작업판을 고르세요.' });
    } else if (requestId) {
      // 유일 색인이 다 만들어진 뒤에 받는다 — 배포 직후 색인 없이 동시에 온 같은 요청이 대화를 둘 만들지 않게.
      // mongoose 가 한 번만 만들고 그 뒤로는 바로 돌아온다
      await ConversationJob.init();
      const made = await ConversationJob.findOne({ userId: req.user._id, kind: 'chat', chatRequestId: requestId });
      if (made) {
        if (!isUnansweredDeadTurn(made, requestId)) return answerDuplicate(res, made, requestId);
        conversation = made;
        resume = true;
      }
    }

    // 대화 상대 판 — 이어가기는 대화에 저장된 판. 판이 그 뒤 꺼졌거나 권한이 빠졌으면 여기서 막는다.
    // 판정은 판정 파일의 실행 판정이다 — 턴 안에서 모델을 부르기 직전마다 하는 판정과 같다 (#1480, services/chatService)
    const { workboard, block } = await loadWorkboard(req.user, conversation ? conversation.workboardId : workboardId, 'run');
    if (block === 'missing' || block === 'no_access') {
      return res.status(conversation ? 400 : 404).json({ message: '대화 상대 작업판을 쓸 수 없습니다.' });
    }
    if (block || !isChatCapableWorkboard(workboard)) {
      return res.status(400).json({ message: '이 작업판은 채팅 상대로 쓸 수 없습니다 (꺼져 있거나, 텍스트 작업판이 아니거나, 서버 종류가 지원되지 않습니다).' });
    }
    // 대화를 시작한 뒤 판이 다른 서버로 옮겨졌으면, 이 대화의 모델을 새 서버에서 다시 확인한다 (#1397) — 새 대화와 같은 기준이다.
    // 시작할 때의 서버를 적어 두지 않은 옛 대화는 따지지 않는다
    let movedMessage = null;
    if (conversation && conversation.chatServerId && String(conversation.chatServerId) !== String(workboard.serverId._id)) {
      const still = await resolveChatModel(workboard, conversation.model, defaultModelOf(workboard));
      console.log(`[chat] workboard moved to another server conversation=${val(conversation._id)} modelOk=${val(!still.error)}`);
      if (still.error) movedMessage = '이 대화의 작업판이 다른 서버로 옮겨져, 이 대화의 모델을 그 서버에서 쓸 수 없습니다. 새 대화를 시작해 주세요.';
    }
    // 죽은 턴을 넘겨받는 요청은 여기서 돌려보내지 않는다 — 돌려보내면 그 대화가 응답 중에 갇힌다. 넘겨받은 뒤에 닫는다 (아래)
    if (movedMessage && !resume) return res.status(400).json({ message: movedMessage });

    // 첨부 — 내 이미지(올린 것·만든 것)만. 하나라도 내 것이 아니면 조용히 빼지 않고 알린다.
    // 소유는 DB 로만 본다. 파일을 읽어 비전 입력으로 바꾸는 일은 턴 안에서 한다 (services/chatService)
    let attachments = [];
    if (imageIds.length > 0 && !resume) {
      attachments = await findMyImages(imageIds, req.user._id);
      if (attachments.length !== imageIds.length) {
        console.log(`[chat] attachments rejected asked=${val(imageIds.length)} mine=${val(attachments.length)}`);
        return res.status(400).json({ message: '붙인 이미지 중 쓸 수 없는 것이 있습니다 — 내가 올리거나 만든 이미지만 붙일 수 있습니다.' });
      }
    }

    const userMessage = { role: 'user', content: text, attachments, createdAt: new Date(), ...(requestId ? { requestId } : {}) };
    if (resume) {
      // 죽은 턴을 넘겨받는다. 조건(아직 죽은 턴)에 맞는 요청 하나만 문서를 받고, 받는 순간 갱신 시각이 새로 찍혀
      // 같이 온 다른 재시도는 못 잡는다 — 그쪽은 "이미 받았다" 로 답한다
      const dead = conversation;
      conversation = await ConversationJob.findOneAndUpdate(
        { _id: dead._id, userId: req.user._id, status: 'processing', ...idleTurnFilter() },
        { $set: { status: 'processing', updatedAt: new Date(), turnToken }, $unset: { error: 1 } },
        { new: true },
      );
      if (!conversation) return answerDuplicate(res, dead, requestId);
      console.log(`[chat] resuming dead turn conversation=${val(conversation._id)} requestId=${val(requestId)}`);
    } else if (conversation) {
      // 턴을 잡는 것과 메시지를 붙이는 것을 한 번의 갱신으로 한다 — 위의 isTurnInProgress 검사만으로는 동시에 온
      // 두 요청이 모두 통과한다 (실호출에서 확인). 조건에 맞는 요청 하나만 문서를 받는다.
      // 앞의 턴이 답 없이 죽어 있으면 (새 요청 id 로 다시 보낸 경우 등) 그 턴을 닫는 말을 같은 갱신에서 먼저 붙인다 (#1397).
      // 그 턴이 등록해 둔 작업을 대화에 적어, 모델이 같은 생성을 모르고 또 등록하지 않게 한다
      let closing = null;
      if (conversation.status === 'processing' && openTurnStart(conversation) >= 0) {
        const left = await jobsOfInterruptedTurn(conversation);
        console.log(`[chat] closing dead turn before new message conversation=${val(conversation._id)} registered=${val(left.registered)} found=${val(left.jobs.length)}`);
        closing = { role: 'assistant', content: abandonedTurnNote(left), createdAt: new Date() };
      }
      const base = conversation;
      const push = (extra, messages) => ConversationJob.findOneAndUpdate(
        // 같은 요청 id 의 메시지가 이미 있으면 붙이지 않는다 — 동시에 온 같은 요청 둘 중 하나만 통과한다 (#1297).
        // 주인도 조건에 넣는다 — 턴 안의 판정은 이 갱신이 돌려준 문서의 주인으로 한다 (#1480)
        { _id: base._id, userId: req.user._id, ...idleTurnFilter(), ...(requestId ? { 'messages.requestId': { $ne: requestId } } : {}), ...extra },
        { $push: { messages }, $set: { status: 'processing', turnToken }, $unset: { error: 1 } },
        { new: true },
      );
      // 닫는 말은 그 턴이 지금도 답 없이 죽어 있을 때만 붙인다 (읽은 뒤로 메시지가 늘지 않았고 여전히 processing).
      // 그사이 그 턴이 끝났으면 닫는 말 없이 메시지만 붙인다 — 정상 답 뒤에 "중단됐다"가 붙지 않게
      conversation = closing ? await push({ status: 'processing', messages: { $size: base.messages.length } }, { $each: [closing, userMessage] }) : null;
      if (!conversation) conversation = await push({}, userMessage);
      if (!conversation) {
        const existing = requestId ? await ConversationJob.findOne({ _id: sessionId, userId: req.user._id, 'messages.requestId': requestId }) : null;
        if (existing) return answerDuplicate(res, existing, requestId);
        return res.status(409).json({ message: '이 대화는 아직 응답을 받는 중입니다.' });
      }
    } else {
      // 모델 — 고르지 않으면 판의 기본 모델. 고른 모델은 그 판의 선택 목록에 있는 것만 받는다 (#1385).
      // 대화가 시작된 뒤에는 바뀌지 않는다 — 이어가기 · 재전송은 여기로 오지 않고 저장된 모델을 쓴다
      const chosen = await resolveChatModel(workboard, req.body?.model, defaultModelOf(workboard));
      // code — 화면이 기억해 둔 낡은 선택을 지우는 데 쓴다
      if (chosen.error) return res.status(400).json({ message: chosen.error, code: 'CHAT_MODEL_REJECTED' });
      const { model } = chosen;
      const systemPrompt = buildSystemPrompt(workboard);
      try {
        conversation = await historyService.create(ConversationJob, {
          userId: req.user._id,
          workboardId: workboard._id,
          kind: 'chat',
          title: titleFrom(text),
          serverType: workboard.serverId.serverType,
          chatServerId: workboard.serverId._id,
          turnToken,
          model,
          workboardSystemPrompt: systemPrompt,
          messages: [{ role: 'system', content: systemPrompt, createdAt: new Date() }, userMessage],
          status: 'processing',
          ...(requestId ? { chatRequestId: requestId } : {}),
        }, { workboardName: workboard.name, outputFormat: workboard.outputFormat });
        createdNow = true;
      } catch (e) {
        // 같은 요청이 동시에 와서 다른 쪽이 먼저 만들었다 (색인이 막는다) — 그 대화를 돌려준다
        if (!(requestId && e && e.code === 11000)) throw e;
        const made = await ConversationJob.findOne({ userId: req.user._id, chatRequestId: requestId });
        if (!made) throw e;
        return answerDuplicate(res, made, requestId);
      }
    }

    // 이어 가는 대화는 히스토리에서 맨 위로 올린다 — 자리는 마지막으로 쓴 시각이다 (#1348). 새 대화는 방금 만든 줄이 이미 그 시각이다.
    // 죽은 턴을 넘겨받은 경우도 이어 가는 것이다 (sessionId 없이 같은 요청 id 로 다시 온 경우 포함)
    if (!createdNow) await historyService.refresh('ConversationJob', conversation._id);

    // ── 여기서부터 SSE (routes/jobs.js generate-prompt 와 같은 방식, #490) ──
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    res.write(': open\n\n');

    // 화면이 중간에 나가도 턴은 끝까지 돌려 저장한다 — 이미 등록한 생성 작업이 기록 없이 남지 않게
    let clientGone = false;
    let finished = false;
    res.on('close', () => { if (!finished) clientGone = true; });
    const emit = (event, data) => {
      if (clientGone || res.writableEnded) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) { /* socket 닫힘 */ }
    };
    heartbeat = setInterval(() => {
      if (clientGone || res.writableEnded) return;
      try { res.write(': ping\n\n'); } catch (_) {}
    }, 15000);

    emit('session', { sessionId: String(conversation._id), title: conversation.title || '' });
    // 넘겨받은 죽은 턴이 이미 작업을 등록해 뒀으면 다시 돌리지 않는다 — 같은 생성이 한 번 더 등록된다 (#1342)
    const leftover = resume ? await jobsOfInterruptedTurn(conversation, requestId) : { jobs: [], registered: 0 };
    if (resume) console.log(`[chat] dead turn leftover jobs conversation=${val(conversation._id)} registered=${val(leftover.registered)} found=${val(leftover.jobs.length)}`);
    if (leftover.registered > 0) await finishInterruptedTurn({ conversation, jobs: leftover.jobs, registered: leftover.registered, turnToken, emit });
    // 넘겨받은 턴인데 판이 옮겨져 이 대화의 모델을 못 쓴다 — 모델을 부르지 않고 실패로 닫는다 (응답 중에 갇히지 않게)
    else if (movedMessage) await failTakenOverTurn({ conversation, message: movedMessage, turnToken, emit });
    else await runChatTurn({ user: req.user, conversation, workboard, turnToken, emit });

    clearInterval(heartbeat);
    finished = true;
    res.end();
  } catch (error) {
    logError(`Chat message error:`, error);
    if (heartbeat) clearInterval(heartbeat);
    if (res.headersSent) {
      // 스트림 안에서는 문구가 그대로 화면에 뜬다 — 서버 주소는 가린다 (원문은 위 로그에)
      try { res.write(`event: error\ndata: ${JSON.stringify({ message: hideAddresses(error.message) })}\n\n`); } catch (_) {}
      return res.end();
    }
    res.status(500).json({ message: hideAddresses(error.message) });
  }
});

module.exports = router;
