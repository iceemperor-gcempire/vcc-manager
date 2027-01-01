// 히스토리에 나오는 것을 지우는 법 (#1348).
//
// 종류마다 지우는 규칙을 **한 번만** 적는다. 종류별 삭제 라우트(/conversations/:id · /chat/sessions/:id ·
// /sequence-runs/:runId · /projects/:id/pipeline-runs/:runId)와 통합 일괄 삭제(/history/bulk-delete)가 같은 함수를 쓴다.
// 생성 작업의 세부 규칙(대기 중 잡기 · 결과물 처리)은 jobDeletionService 에 있고, 여기서는 그것을 차례로 부른다.
//
// 함수는 던지지 않고 결과를 돌려준다: { ok: true, ... } 또는 { ok: false, status, reason }.
// 휴지통이 없다 — 지우는 조건에는 언제나 id 와 주인이 들어간다.

const mongoose = require('mongoose');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const historyService = require('./historyService');
const jobDeletion = require('./jobDeletionService');
const { isChatConversation, isTurnInProgress, idleTurnFilter } = require('../utils/conversationView');
const { errorMessage, val } = require('../utils/logError');

const BULK_DELETE_MAX = 200;
const ID = /^[0-9a-fA-F]{24}$/;
const isId = (v) => typeof v === 'string' && ID.test(v);
const sameId = (a, b) => String(a) === String(b);
const ACTIVE_RUN_STATUSES = ['pending', 'running'];

/**
 * 작업 하나를 id 로 지운다 — 단건 · 선택 삭제 · 히스토리 일괄 삭제가 같은 규칙을 쓴다.
 * 처리 중이면 건너뛰고, 대기 중이면 먼저 취소로 잡은 뒤 지운다. 던지지 않고 결과를 돌려준다.
 *
 * @param {string} id
 * @param {object} user 요청한 사용자
 * @param {{ deleteContent?: boolean, ownerOnly?: boolean }} [options]
 *   ownerOnly: 관리자여도 남의 작업은 못 지운다 (없는 것으로 본다)
 * @returns {Promise<{ status: 'deleted'|'skipped', reason?: string, deletedImagesCount?, deletedVideosCount?, deletedAudiosCount? }>}
 */
async function deleteJobById(id, user, { deleteContent = false, ownerOnly = false } = {}) {
  let job = null;
  try {
    job = await ImageGenerationJob.findById(id).populate('resultImages').populate('resultVideos').populate('resultAudios');
  } catch (e) {
    return { status: 'skipped', reason: 'invalid id' };
  }
  if (job && ownerOnly && job.userId.toString() !== user._id.toString()) return { status: 'skipped', reason: 'Job not found' };
  const check = jobDeletion.checkDeletable(job, user);
  if (!check.ok) return { status: 'skipped', reason: check.reason };
  const claim = await jobDeletion.claimPendingForDeletion(job);
  if (!claim.ok) return { status: 'skipped', reason: claim.reason };
  const counts = await jobDeletion.deleteJobRecord(claim.job, { deleteContent: deleteContent === true });
  return { status: 'deleted', ...counts };
}

const NO_CONVERSATION = { ok: false, status: 404, reason: '대화를 찾을 수 없습니다.' };
const TURN_BUSY = { ok: false, status: 409, reason: '응답을 받는 중인 대화는 지울 수 없습니다. 잠시 뒤 다시 시도하세요.' };

/**
 * 대화 하나를 지운다 (채팅 · 그 밖 모두).
 * - 응답을 받는 중인 채팅은 지우지 않는다 — 지우면 도는 턴이 답을 저장할 곳이 없어진다
 * - 채팅에서 만든 작업은 남기고 연결만 끊는다
 *
 * @param {string} id
 * @param {object} user 요청한 사용자
 * @param {{ ownerOnly?: boolean, chatOnly?: boolean, promptOnly?: boolean }} [options]
 *   ownerOnly: 관리자여도 남의 것은 못 지운다 (없는 것과 같은 404). chatOnly: 채팅 대화가 아니면 404.
 *   promptOnly: 채팅 대화이면 404 (히스토리의 일괄 삭제가 '대화'로 고른 것)
 */
async function deleteConversationById(id, user, { ownerOnly = false, chatOnly = false, promptOnly = false } = {}) {
  // 채팅 화면의 삭제는 형식이 틀린 id 를 없는 대화로 본다 (조회가 던져 500 이 되지 않게)
  if (chatOnly && !isId(String(id))) return NO_CONVERSATION;
  const item = await ConversationJob.findById(id);
  if (!item) return NO_CONVERSATION;
  const mine = sameId(item.userId, user._id);
  if (!mine && (ownerOnly || !user.isAdmin)) return ownerOnly ? NO_CONVERSATION : { ok: false, status: 403, reason: '삭제 권한이 없습니다.' };
  const chat = isChatConversation(item);
  if (chatOnly && !chat) return NO_CONVERSATION;
  if (promptOnly && chat) return NO_CONVERSATION;

  // 응답을 받는 중이면 지우지 않는다 — 채팅이든 프롬프트 대화든. 지우면 도는 턴이 답을 저장할 곳이 없어진다
  if (isTurnInProgress(item)) return TURN_BUSY;
  // 판정과 삭제를 한 번에 — 위 검사 뒤에 다른 요청이 턴을 잡았으면 지우지 않는다
  // 주인과 종류도 조건에 넣는다 — 검사한 뒤 같은 id 가 다른 주인의 대화나 다른 종류(채팅 ↔ 프롬프트 대화)로
  // 바뀌었으면(복원) 지우지 않는다 (#1388). 검사 때 본 값으로 고정한다
  const checked = { _id: item._id, userId: item.userId, kind: chat ? 'chat' : { $ne: 'chat' } };
  const removed = await ConversationJob.deleteOne({ ...checked, ...idleTurnFilter() });
  if (!removed.deletedCount) {
    // 0건 — 다른 요청이 그 사이 지웠거나 주인 · 종류가 바뀌었으면 없는 대화, 그대로 있으면 턴을 잡힌 것이다
    const still = await ConversationJob.countDocuments(checked);
    return still ? TURN_BUSY : NO_CONVERSATION;
  }
  await historyService.forget('ConversationJob', [item._id]);
  if (!chat) return { ok: true, kind: 'conversation' };

  // 채팅 대화에서 만든 작업은 남긴다 — 연결만 끊는다 (#1284). 대화는 이미 지워졌으므로 실패해도 삭제는 성공이다.
  // 그 대화 주인의 작업만 건드린다
  let unlinkedJobs = 0;
  try {
    const unlinked = await ImageGenerationJob.updateMany({ conversationId: item._id, userId: item.userId }, { $unset: { conversationId: 1 } });
    unlinkedJobs = unlinked.modifiedCount || 0;
  } catch (e) {
    console.error(`대화 삭제 — 작업 연결 끊기 실패 conversation=${val(item._id)}: ${errorMessage(e)}`);
  }
  return { ok: true, kind: 'chat', unlinkedJobs };
}

const NO_RUN = { ok: false, status: 404, reason: '실행 기록을 찾을 수 없습니다' };

/**
 * 작업 절차 실행을 지운다 — 본인 것만. 단계 작업 기록과 단계 대화를 함께 지우고 **콘텐츠는 남긴다**.
 * 진행 중이거나, 실행은 끝났어도 아직 도는 단계 작업이 있으면 지우지 않는다.
 */
async function deleteSequenceRunById(id, user) {
  if (!isId(String(id))) return NO_RUN;
  const run = await SequenceRun.findOne({ _id: id, userId: user._id });
  if (!run) return NO_RUN;
  const BUSY_RUN = { ok: false, status: 400, reason: '진행 중인 실행은 삭제할 수 없습니다' };
  if (ACTIVE_RUN_STATUSES.includes(run.status)) return BUSY_RUN;

  const marker = { sequenceRunId: run._id, userId: user._id };
  const imageJobs = await ImageGenerationJob.find(marker).select('userId status inputData resultImages resultVideos resultAudios');
  // 실행은 끝났어도(예: 10분 대기 초과) 생성 큐에서 아직 도는 작업이 있을 수 있다
  if (imageJobs.some((j) => j.status === 'pending' || j.status === 'processing')) {
    return { ok: false, status: 400, reason: '아직 처리 중인 단계 작업이 있습니다 — 끝난 뒤 삭제하세요' };
  }
  // **실행 기록을 먼저, 조건부로 지워 확보한다.** 위 확인 뒤에 다른 탭이 다시 실행을 눌렀으면(상태가 대기 · 진행으로 바뀜)
  // 여기서 0건이 되어 아무것도 지우지 않는다. 확보한 뒤에는 그 실행을 다시 돌릴 수 없으므로(없는 실행이다)
  // 단계 기록을 지우는 동안 새 단계 작업 · 대화가 생기지 않는다
  const claimed = await SequenceRun.deleteOne({ _id: run._id, userId: user._id, status: { $nin: ACTIVE_RUN_STATUSES } });
  if (!claimed.deletedCount) return (await SequenceRun.countDocuments({ _id: run._id, userId: user._id })) ? BUSY_RUN : NO_RUN;
  await historyService.forget('SequenceRun', [run._id]);

  // 딸린 단계 기록. 여기서 실패하면 실행은 이미 지워졌고 단계 기록 일부가 남는다 — 숨김 기록이라 히스토리에는 나오지 않는다
  let deletedConversations = 0;
  try {
    for (const job of imageJobs) await jobDeletion.deleteJobRecord(job, { deleteContent: false });
    // 지우려는 단계 대화의 id 를 먼저 읽어 둔다 — 지운 뒤에 그 기록을 거둔다
    const conversationIds = await historyService.idsOf(ConversationJob, marker);
    const conversations = await ConversationJob.deleteMany(marker);
    deletedConversations = conversations.deletedCount || 0;
    await historyService.forget('ConversationJob', conversationIds);
  } catch (error) {
    console.error(`⚠️ 작업 절차 실행 ${val(run._id)} 은 지웠지만 단계 기록 정리가 끝나지 않았다: ${errorMessage(error)}`);
    return { ok: true, partial: true, deletedImageJobs: imageJobs.length, deletedConversations };
  }
  return { ok: true, deletedImageJobs: imageJobs.length, deletedConversations };
}

/**
 * 파이프라인 실행을 지운다 — 본인 것만, 실행 기록만. 단계가 만든 작업 · 대화는 히스토리에 따로 남는다.
 * 진행 중이면 지우지 않는다 (판정과 삭제를 한 번에 — 그 사이 다시 돌기 시작한 실행을 지우지 않는다).
 *
 * @param {{ projectId?: * }} [options] 그 프로젝트의 실행일 때만 (프로젝트 화면의 삭제)
 */
async function deletePipelineRunById(id, user, { projectId } = {}) {
  if (!isId(String(id))) return NO_RUN;
  const scope = { _id: id, userId: user._id, ...(projectId ? { projectId } : {}) };
  const removed = await PipelineRun.deleteOne({ ...scope, status: { $nin: ACTIVE_RUN_STATUSES } });
  if (!removed.deletedCount) {
    const still = await PipelineRun.countDocuments(scope);
    return still ? { ok: false, status: 400, reason: '진행 중인 실행은 삭제할 수 없습니다' } : NO_RUN;
  }
  await historyService.forget('PipelineRun', [id]);
  return { ok: true };
}

class HistoryDeleteError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

/**
 * 일괄 삭제 요청을 읽는다. 형식이 틀리면 던진다 — 일부만 걸러 내고 나머지를 지우지 않는다.
 * @returns {{ items: Array<{ kind: string, id: string }>, deleteContent: boolean }}
 */
function parseBulkDelete(body, kinds) {
  const raw = body && body.items;
  if (!Array.isArray(raw) || raw.length === 0) throw new HistoryDeleteError('items 가 비어 있습니다.');
  if (raw.length > BULK_DELETE_MAX) throw new HistoryDeleteError(`한 번에 ${BULK_DELETE_MAX}개까지 삭제할 수 있습니다. (요청 ${raw.length}개)`);
  const seen = new Set();
  const items = [];
  for (const entry of raw) {
    const ok = entry && typeof entry === 'object' && !Array.isArray(entry)
      && typeof entry.kind === 'string' && kinds.includes(entry.kind) && isId(entry.id);
    if (!ok) throw new HistoryDeleteError('items 에 형식이 틀린 항목이 있습니다 (kind · id).');
    const id = entry.id.toLowerCase();
    const key = `${entry.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ kind: entry.kind, id });
  }
  const flag = body.deleteContent;
  if (flag !== undefined && typeof flag !== 'boolean') throw new HistoryDeleteError('deleteContent 는 true 또는 false 여야 합니다');
  return { items, deleteContent: flag === true };
}

/**
 * 히스토리에서 고른 것을 지운다. 종류마다 등록된 삭제(historyKinds 의 remove)를 부른다 — 건별로 단건과 같은 규칙이고,
 * 못 지운 항목은 사유와 함께 돌려준다 (하나가 막혔다고 전체를 거부하지 않는다).
 * **본인 것만** 지운다 — 관리자여도 남의 것은 없는 것으로 본다.
 */
async function bulkDelete(user, { items, deleteContent }) {
  const { KINDS } = require('./historyKinds');
  const totals = { deleted: 0, skipped: 0, deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 };
  const results = [];
  for (const { kind, id } of items) {
    let outcome;
    try {
      outcome = await KINDS.find((k) => k.kind === kind).remove(id, user, { deleteContent });
    } catch (error) {
      console.error(`히스토리 삭제 실패 ${val(kind)}:${val(id)}: ${errorMessage(error)}`);
      outcome = { ok: false, reason: '삭제하지 못했습니다' };
    }
    if (!outcome.ok) {
      totals.skipped += 1;
      results.push({ kind, id, status: 'skipped', reason: outcome.reason });
      continue;
    }
    totals.deleted += 1;
    for (const key of ['deletedImagesCount', 'deletedVideosCount', 'deletedAudiosCount']) totals[key] += outcome[key] || 0;
    results.push({ kind, id, status: 'deleted' });
  }
  console.log(`🗑️  히스토리 일괄 삭제: 요청 ${val(items.length)} → 삭제 ${val(totals.deleted)} · 건너뜀 ${val(totals.skipped)}${val(deleteContent ? ` · 콘텐츠 ${totals.deletedImagesCount}/${totals.deletedVideosCount}/${totals.deletedAudiosCount}` : '')}`);
  return { ...totals, results };
}

/** 생성 작업 — 히스토리에서는 본인 것만 */
const removeGeneration = async (id, user, { deleteContent } = {}) => {
  const out = await deleteJobById(id, user, { deleteContent: deleteContent === true, ownerOnly: true });
  return out.status === 'deleted' ? { ok: true, ...out } : { ok: false, reason: out.reason };
};

/** 대화 — 종류(채팅인지)가 요청과 맞을 때만 */
const removeConversationOfKind = (wantChat) => async (id, user) => {
  const item = isId(String(id)) && mongoose.isValidObjectId(id) ? await ConversationJob.findById(id).select('kind userId').lean() : null;
  if (!item || !sameId(item.userId, user._id) || isChatConversation(item) !== wantChat) return NO_CONVERSATION;
  // 종류를 삭제 쪽에도 넘긴다 — 위 조회와 삭제의 조회 사이에 같은 id 가 다른 종류로 바뀌었으면 지우지 않는다 (#1388)
  return deleteConversationById(id, user, { ownerOnly: true, chatOnly: wantChat, promptOnly: !wantChat });
};

module.exports = {
  deleteJobById, deleteConversationById, deleteSequenceRunById, deletePipelineRunById,
  parseBulkDelete, bulkDelete, HistoryDeleteError, BULK_DELETE_MAX,
  removers: {
    generation: removeGeneration,
    conversation: removeConversationOfKind(false),
    chat: removeConversationOfKind(true),
    pipelineRun: (id, user) => deletePipelineRunById(id, user),
    sequenceRun: (id, user) => deleteSequenceRunById(id, user),
  },
};
