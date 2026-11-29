// 히스토리의 일괄 삭제 (#1378). 휴지통이 없다 — "지워지면 안 되는 것"을 경우마다 고정한다.
jest.unmock('../services/historyService');

jest.mock('../models/HistoryEntry', () => {
  const M = require('./setup/memoryModel').mockModel('HistoryEntry', { uniqueKey: (d) => `${d.kind}:${d.refId}` });
  M.HISTORY_KINDS = ['generation', 'conversation', 'chat', 'pipelineRun', 'sequenceRun'];
  M.HISTORY_MEDIA_TYPES = ['image', 'video', 'audio', 'text', 'pipeline'];
  return M;
});
jest.mock('../models/ImageGenerationJob', () => require('./setup/memoryModel').mockModel('ImageGenerationJob'));
jest.mock('../models/ConversationJob', () => require('./setup/memoryModel').mockModel('ConversationJob'));
jest.mock('../models/PipelineRun', () => require('./setup/memoryModel').mockModel('PipelineRun'));
jest.mock('../models/SequenceRun', () => require('./setup/memoryModel').mockModel('SequenceRun'));
jest.mock('../models/Workboard', () => require('./setup/memoryModel').mockModel('Workboard'));
jest.mock('../models/Pipeline', () => require('./setup/memoryModel').mockModel('Pipeline'));
// 생성 작업의 세부 삭제(결과물 · 파일)는 jobDeletionService 의 테스트가 본다. 여기서는 "불렸는가 · 무엇으로"와 기록의 삭제만 본다
jest.mock('../services/jobDeletionService', () => ({
  checkDeletable: (job, user) => {
    if (!job) return { ok: false, status: 404, reason: 'Job not found' };
    if (String(job.userId) !== String(user._id) && !user.isAdmin) return { ok: false, status: 403, reason: 'Access denied' };
    if (job.status === 'processing') return { ok: false, status: 400, reason: 'Cannot delete job that is currently processing' };
    return { ok: true };
  },
  claimPendingForDeletion: jest.fn(async (job) => ({ ok: true, job })),
  deleteJobRecord: jest.fn(async (job, { deleteContent }) => {
    const Job = require('../models/ImageGenerationJob');
    Job.docs = Job.docs.filter((d) => String(d._id) !== String(job._id));
    await require('../services/historyService').forget('ImageGenerationJob', [job._id]);
    const n = deleteContent ? (job.resultImages || []).length : 0;
    return { deletedImagesCount: n, deletedVideosCount: 0, deletedAudiosCount: 0 };
  }),
}));
let mockUser;
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => (mockUser ? ((req.user = mockUser), next()) : res.status(401).json({ message: 'Unauthorized' })),
}));
jest.mock('../services/historyList', () => ({ listHistory: jest.fn(), countHistory: jest.fn(), parseListQuery: jest.fn(), HistoryQueryError: class extends Error {} }));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const HistoryEntry = require('../models/HistoryEntry');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const historyService = require('../services/historyService');
const jobDeletion = require('../services/jobDeletionService');
const { bulkDelete, parseBulkDelete, BULK_DELETE_MAX, deleteConversationById, deletePipelineRunById, deleteSequenceRunById } = require('../services/historyDeletion');

const oid = () => String(new mongoose.Types.ObjectId());
const me = { _id: oid(), isAdmin: false };
const other = { _id: oid(), isAdmin: false };
const admin = { _id: oid(), isAdmin: true };
const KINDS = ['generation', 'conversation', 'chat', 'pipelineRun', 'sequenceRun'];
const MODELS = [HistoryEntry, ImageGenerationJob, ConversationJob, PipelineRun, SequenceRun];
const OLD = new Date('2026-01-01T00:00:00Z');

/** 원본과 그 히스토리 기록을 만든다 */
const make = {
  job: (owner, fields = {}) => historyService.create(ImageGenerationJob, { userId: owner._id, status: 'completed', inputData: {}, resultImages: ['i1', 'i2'], ...fields }, { outputFormat: 'image', workboardName: '판' }),
  conv: async (owner, fields = {}) => {
    return historyService.create(ConversationJob, { userId: owner._id, status: 'completed', messages: [], updatedAt: OLD, ...fields }, { workboardName: '판', outputFormat: 'text' });
  },
  chat: (owner, fields = {}) => make.conv(owner, { kind: 'chat', title: 't', ...fields }),
  prun: (owner, fields = {}) => historyService.create(PipelineRun, { userId: owner._id, projectId: oid(), pipelineId: oid(), status: 'completed', ...fields }, { pipelineName: '파이프' }),
  srun: (owner, fields = {}) => historyService.create(SequenceRun, { userId: owner._id, sequenceName: '절차', status: 'completed', ...fields }),
};
const has = (Model, doc) => Model.docs.some((d) => String(d._id) === String(doc._id));
const hasRow = (doc) => HistoryEntry.docs.some((d) => String(d.refId) === String(doc._id));
const expectKept = (Model, doc) => expect({ source: has(Model, doc), row: hasRow(doc) }).toEqual({ source: true, row: true });
const expectGone = (Model, doc) => expect({ source: has(Model, doc), row: hasRow(doc) }).toEqual({ source: false, row: false });
const snapshot = () => JSON.stringify(MODELS.map((M) => M.docs.map((d) => String(d._id)).sort()));
const item = (kind, doc) => ({ kind, id: String(doc._id) });
const run = (user, items, extra = {}) => bulkDelete(user, parseBulkDelete({ items, ...extra }, KINDS));

beforeEach(() => {
  MODELS.forEach((M) => { M.reset(); });
  jobDeletion.deleteJobRecord.mockClear(); jobDeletion.claimPendingForDeletion.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('고른 것만, 내 것만 지운다', () => {
  test('종류가 섞인 선택을 한 번에 지운다 — 원본과 히스토리 기록 둘 다', async () => {
    const mine = { job: await make.job(me), conv: await make.conv(me), chat: await make.chat(me), prun: await make.prun(me), srun: await make.srun(me) };
    const out = await run(me, [item('generation', mine.job), item('conversation', mine.conv), item('chat', mine.chat), item('pipelineRun', mine.prun), item('sequenceRun', mine.srun)]);
    expect(out).toMatchObject({ deleted: 5, skipped: 0 });
    expect(out.results.map((r) => r.status)).toEqual(['deleted', 'deleted', 'deleted', 'deleted', 'deleted']);
    expectGone(ImageGenerationJob, mine.job); expectGone(ConversationJob, mine.conv); expectGone(ConversationJob, mine.chat);
    expectGone(PipelineRun, mine.prun); expectGone(SequenceRun, mine.srun);
  });

  test('고르지 않은 내 것은 남는다 — 같은 종류의 다른 것, 다른 종류', async () => {
    const picked = await make.job(me);
    const keep = { job: await make.job(me), conv: await make.conv(me), chat: await make.chat(me), prun: await make.prun(me), srun: await make.srun(me) };
    await run(me, [item('generation', picked)]);
    expectGone(ImageGenerationJob, picked);
    expectKept(ImageGenerationJob, keep.job); expectKept(ConversationJob, keep.conv); expectKept(ConversationJob, keep.chat);
    expectKept(PipelineRun, keep.prun); expectKept(SequenceRun, keep.srun);
  });

  test.each([['보통 사용자', me], ['관리자', admin]])('%s: 남의 것은 id 를 넣어도 지워지지 않는다 (다섯 종류 모두)', async (_label, user) => {
    const theirs = { job: await make.job(other), conv: await make.conv(other), chat: await make.chat(other), prun: await make.prun(other), srun: await make.srun(other) };
    const before = snapshot();
    const out = await run(user, [item('generation', theirs.job), item('conversation', theirs.conv), item('chat', theirs.chat), item('pipelineRun', theirs.prun), item('sequenceRun', theirs.srun)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 5 });
    expect(snapshot()).toBe(before);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
  });

  test('내 것과 남의 것이 섞여 있으면 내 것만 지운다', async () => {
    const mine = await make.job(me); const theirs = await make.job(other);
    const out = await run(me, [item('generation', theirs), item('generation', mine)]);
    expect(out).toMatchObject({ deleted: 1, skipped: 1 });
    expectGone(ImageGenerationJob, mine); expectKept(ImageGenerationJob, theirs);
  });

  test('종류와 id 가 어긋나면 지우지 않는다 — 다른 종류의 내 것이어도', async () => {
    const job = await make.job(me); const conv = await make.conv(me); const chat = await make.chat(me); const prun = await make.prun(me); const srun = await make.srun(me);
    const before = snapshot();
    const out = await run(me, [
      item('chat', conv), item('conversation', chat), // 채팅인지가 어긋남
      item('pipelineRun', job), item('sequenceRun', prun), item('generation', conv), item('conversation', srun), item('pipelineRun', srun),
    ]);
    expect(out).toMatchObject({ deleted: 0, skipped: 7 });
    expect(snapshot()).toBe(before);
  });

  test('없는 id 는 건너뛴다. 같은 것을 두 번 넣어도 한 번만 지운다', async () => {
    const job = await make.job(me);
    const out = await run(me, [item('generation', job), { kind: 'generation', id: oid() }, item('generation', job), { kind: 'generation', id: String(job._id).toUpperCase() }]);
    expect(out).toMatchObject({ deleted: 1, skipped: 1 });
    expect(jobDeletion.deleteJobRecord).toHaveBeenCalledTimes(1);
  });
});

describe('진행 중인 것은 지우지 않는다', () => {
  test('처리 중인 작업 · 응답 중인 채팅 · 도는 실행은 건너뛰고, 끝난 것만 지운다', async () => {
    const busy = {
      job: await make.job(me, { status: 'processing' }),
      chat: await make.chat(me, { status: 'processing', updatedAt: new Date() }),
      prunRunning: await make.prun(me, { status: 'running' }),
      prunPending: await make.prun(me, { status: 'pending' }),
      srunRunning: await make.srun(me, { status: 'running' }),
      srunPending: await make.srun(me, { status: 'pending' }),
    };
    const done = await make.job(me);
    const out = await run(me, [
      item('generation', busy.job), item('chat', busy.chat), item('pipelineRun', busy.prunRunning), item('pipelineRun', busy.prunPending),
      item('sequenceRun', busy.srunRunning), item('sequenceRun', busy.srunPending), item('generation', done),
    ]);
    expect(out).toMatchObject({ deleted: 1, skipped: 6 });
    expectKept(ImageGenerationJob, busy.job); expectKept(ConversationJob, busy.chat);
    expectKept(PipelineRun, busy.prunRunning); expectKept(PipelineRun, busy.prunPending);
    expectKept(SequenceRun, busy.srunRunning); expectKept(SequenceRun, busy.srunPending);
    expectGone(ImageGenerationJob, done);
    expect(out.results.filter((r) => r.status === 'skipped').every((r) => typeof r.reason === 'string' && r.reason)).toBe(true);
  });

  test('응답을 받는 중인 보통 대화(프롬프트 생성을 이어 가는 중)도 지우지 않는다', async () => {
    const busyConv = await make.conv(me, { status: 'processing', updatedAt: new Date() });
    const out = await run(me, [item('conversation', busyConv)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expectKept(ConversationJob, busyConv);
  });

  test('확인한 뒤에 다시 실행된 작업 절차 실행은 지우지 않는다 — 단계 작업 · 대화도 그대로', async () => {
    const srun = await make.srun(me);
    const step = await make.job(me, { sequenceRunId: srun._id }); const stepConv = await make.conv(me, { sequenceRunId: srun._id });
    // 단계 작업을 읽은 직후, 다른 탭이 다시 실행을 눌렀다
    const realFind = ImageGenerationJob.find.getMockImplementation();
    ImageGenerationJob.find.mockImplementationOnce((filter) => { SequenceRun.docs.find((d) => d._id === srun._id).status = 'pending'; return realFind(filter); });
    const before = snapshot();
    const out = await run(me, [item('sequenceRun', srun)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expect(snapshot()).toBe(before);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
    for (const [M, d] of [[SequenceRun, srun], [ImageGenerationJob, step], [ConversationJob, stepConv]]) expectKept(M, d);
  });

  test('오래 멈춘 채팅 턴(죽은 턴)은 지울 수 있다', async () => {
    const dead = await make.chat(me, { status: 'processing', updatedAt: new Date(Date.now() - 3600e3) });
    const out = await run(me, [item('chat', dead)]);
    expect(out.deleted).toBe(1);
    expectGone(ConversationJob, dead);
  });

  test('확인한 뒤에 채팅 턴이 잡혔으면(조건 삭제가 0건) 지우지 않는다', async () => {
    const chat = await make.chat(me);
    ConversationJob.deleteOne.mockImplementationOnce(async () => ({ deletedCount: 0 }));
    const out = await run(me, [item('chat', chat)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expectKept(ConversationJob, chat);
  });

  // 위 테스트는 삭제가 0건이라고 정해 두고 본다. 아래 둘은 실제 삭제 조건이 걸러 내는지를 본다 (#1388)
  const changeBeforeDelete = (change) => {
    const real = ConversationJob.deleteOne.getMockImplementation();
    ConversationJob.deleteOne.mockImplementationOnce(async (filter) => { change(); return real(filter); });
  };

  test('확인한 뒤에 턴이 돌기 시작했으면 삭제 조건이 걸러 낸다 — 대화가 남는다', async () => {
    const chat = await make.chat(me);
    changeBeforeDelete(() => Object.assign(ConversationJob.docs.find((d) => String(d._id) === String(chat._id)), { status: 'processing', updatedAt: new Date() }));
    const out = await run(me, [item('chat', chat)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expectKept(ConversationJob, chat);
  });

  // 복원은 문서를 새로 넣는다 — 조회해 둔 객체가 함께 바뀌지 않게 새 객체로 갈아 끼운다
  const replaceDoc = (doc, fields) => { ConversationJob.docs = ConversationJob.docs.map((d) => (String(d._id) === String(doc._id) ? { ...d, ...fields } : d)); };

  test('확인한 뒤에 같은 id 가 남의 대화로 바뀌었으면(복원) 지우지 않는다 — 남의 대화와 그 작업 연결이 남는다', async () => {
    const chat = await make.chat(me);
    const theirJob = await make.job(other, { conversationId: chat._id });
    changeBeforeDelete(() => replaceDoc(chat, { userId: other._id }));
    expect(await deleteConversationById(chat._id, me, { ownerOnly: true })).toMatchObject({ ok: false, status: 404 });
    expect(has(ConversationJob, chat)).toBe(true);
    expect(String(ConversationJob.docs.find((d) => String(d._id) === String(chat._id)).userId)).toBe(String(other._id));
    expect(String(ImageGenerationJob.docs.find((d) => String(d._id) === String(theirJob._id)).conversationId)).toBe(String(chat._id));
  });

  test('확인한 뒤에 같은 id 가 다른 종류의 대화로 바뀌었으면(복원) 지우지 않는다 — 프롬프트 대화 → 채팅, 채팅 → 프롬프트 대화', async () => {
    const conv = await make.conv(me);
    changeBeforeDelete(() => replaceDoc(conv, { kind: 'chat' }));
    expect(await deleteConversationById(conv._id, me, { ownerOnly: true })).toMatchObject({ ok: false, status: 404 });
    expect(has(ConversationJob, conv)).toBe(true);

    const chat = await make.chat(me);
    const myJob = await make.job(me, { conversationId: chat._id });
    changeBeforeDelete(() => replaceDoc(chat, { kind: 'prompt' }));
    expect(await deleteConversationById(chat._id, me, { ownerOnly: true, chatOnly: true })).toMatchObject({ ok: false, status: 404 });
    expect(has(ConversationJob, chat)).toBe(true);
    // 지우지 않았으니 작업의 연결도 끊지 않는다
    expect(String(ImageGenerationJob.docs.find((d) => String(d._id) === String(myJob._id)).conversationId)).toBe(String(chat._id));
  });

  test('일괄 삭제: 종류를 확인한 조회와 삭제의 조회 사이에 다른 종류로 바뀌었으면 지우지 않는다 — 양방향', async () => {
    // 일괄 삭제는 먼저 종류를 확인하고(첫 조회), 삭제 함수가 다시 읽는다(둘째 조회). 그 사이에 복원이 갈아 끼운다
    const swapAfterFirstRead = (doc, fields) => {
      const real = ConversationJob.findById.getMockImplementation();
      ConversationJob.findById.mockImplementationOnce((id) => { const q = real(id); const exec = q.exec; q.exec = async () => { const got = await exec(); replaceDoc(doc, fields); return got; }; return q; });
    };
    const conv = await make.conv(me);
    swapAfterFirstRead(conv, { kind: 'chat', title: '복원된 채팅' });
    expect(await run(me, [item('conversation', conv)])).toMatchObject({ deleted: 0, skipped: 1 });
    expect(has(ConversationJob, conv)).toBe(true);

    const chat = await make.chat(me);
    const myJob = await make.job(me, { conversationId: chat._id });
    swapAfterFirstRead(chat, { kind: 'prompt' });
    expect(await run(me, [item('chat', chat)])).toMatchObject({ deleted: 0, skipped: 1 });
    expect(has(ConversationJob, chat)).toBe(true);
    expect(String(ImageGenerationJob.docs.find((d) => String(d._id) === String(myJob._id)).conversationId)).toBe(String(chat._id));
  });

  test('대기 중인 작업은 먼저 취소로 잡고, 잡지 못하면 지우지 않는다', async () => {
    const pending = await make.job(me, { status: 'pending' });
    jobDeletion.claimPendingForDeletion.mockResolvedValueOnce({ ok: false, status: 400, reason: 'Cannot delete job that is currently processing' });
    const out = await run(me, [item('generation', pending)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
    expectKept(ImageGenerationJob, pending);
  });

  test('실행은 끝났어도 아직 도는 단계 작업이 있으면 작업 절차 실행을 지우지 않는다 — 단계 작업 · 대화도 그대로', async () => {
    const srun = await make.srun(me);
    const stepDone = await make.job(me, { sequenceRunId: srun._id });
    const stepBusy = await make.job(me, { sequenceRunId: srun._id, status: 'processing' });
    const stepConv = await make.conv(me, { sequenceRunId: srun._id });
    const before = snapshot();
    const out = await run(me, [item('sequenceRun', srun)]);
    expect(out).toMatchObject({ deleted: 0, skipped: 1 });
    expect(snapshot()).toBe(before);
    for (const [M, d] of [[SequenceRun, srun], [ImageGenerationJob, stepDone], [ImageGenerationJob, stepBusy], [ConversationJob, stepConv]]) expect(has(M, d)).toBe(true);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
  });
});

describe('딸린 것', () => {
  test('작업 절차 실행: 그 실행의 단계 작업 기록 · 단계 대화를 함께 지우고, 콘텐츠는 남긴다 — 요청이 콘텐츠 삭제여도', async () => {
    const srun = await make.srun(me); const otherRun = await make.srun(me);
    const step1 = await make.job(me, { sequenceRunId: srun._id }); const step2 = await make.job(me, { sequenceRunId: srun._id });
    const stepConv = await make.conv(me, { sequenceRunId: srun._id });
    const otherStep = await make.job(me, { sequenceRunId: otherRun._id }); const otherConv = await make.conv(me, { sequenceRunId: otherRun._id });
    const loose = await make.job(me);

    const out = await run(me, [item('sequenceRun', srun)], { deleteContent: true });

    expect(out).toMatchObject({ deleted: 1, skipped: 0, deletedImagesCount: 0 });
    expectGone(SequenceRun, srun); expectGone(ImageGenerationJob, step1); expectGone(ImageGenerationJob, step2); expectGone(ConversationJob, stepConv);
    // 단계 작업은 콘텐츠를 남기고 지운다
    expect(jobDeletion.deleteJobRecord.mock.calls.map(([, opts]) => opts)).toEqual([{ deleteContent: false }, { deleteContent: false }]);
    // 다른 실행의 단계 · 실행에 딸리지 않은 작업은 남는다
    expectKept(SequenceRun, otherRun); expectKept(ImageGenerationJob, otherStep); expectKept(ConversationJob, otherConv); expectKept(ImageGenerationJob, loose);
  });

  test('남이 같은 실행 id 를 단 작업은 지우지 않는다 (조건에 주인이 들어간다)', async () => {
    const srun = await make.srun(me);
    const foreign = await make.job(other, { sequenceRunId: srun._id });
    const foreignConv = await make.conv(other, { sequenceRunId: srun._id });
    await run(me, [item('sequenceRun', srun)]);
    expectGone(SequenceRun, srun);
    expectKept(ImageGenerationJob, foreign); expectKept(ConversationJob, foreignConv);
  });

  test('파이프라인 실행: 실행 기록만 지운다 — 작업 · 대화는 건드리지 않는다', async () => {
    const prun = await make.prun(me);
    const job = await make.job(me); const conv = await make.conv(me, { projectId: prun.projectId });
    const out = await run(me, [item('pipelineRun', prun)]);
    expect(out.deleted).toBe(1);
    expectGone(PipelineRun, prun); expectKept(ImageGenerationJob, job); expectKept(ConversationJob, conv);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
  });

  test('채팅: 남의 작업이 그 대화 id 를 달고 있어도 건드리지 않는다 (연결 끊기에 주인 조건)', async () => {
    const chat = await make.chat(me);
    const foreign = await make.job(other, { conversationId: chat._id });
    await run(me, [item('chat', chat)]);
    expect(String(ImageGenerationJob.docs.find((d) => d._id === foreign._id).conversationId)).toBe(String(chat._id));
  });

  test('작업 절차 실행: 단계 기록을 지우다 실패해도 실행은 지워진 것으로 알린다 (이미 지워졌다)', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const srun = await make.srun(me);
    await make.job(me, { sequenceRunId: srun._id });
    jobDeletion.deleteJobRecord.mockRejectedValueOnce(new Error('db down'));
    const out = await run(me, [item('sequenceRun', srun)]);
    expect(out).toMatchObject({ deleted: 1, skipped: 0 });
    expect(has(SequenceRun, srun)).toBe(false);
  });

  test('채팅: 그 대화에서 만든 작업은 남기고 연결만 끊는다. 다른 대화의 작업은 그대로다', async () => {
    const chat = await make.chat(me); const otherChat = await make.chat(me);
    const made = await make.job(me, { conversationId: chat._id }); const madeElsewhere = await make.job(me, { conversationId: otherChat._id });
    await run(me, [item('chat', chat)]);
    expectGone(ConversationJob, chat); expectKept(ImageGenerationJob, made); expectKept(ImageGenerationJob, madeElsewhere);
    expect(ImageGenerationJob.docs.find((d) => d._id === made._id).conversationId).toBeUndefined();
    expect(String(ImageGenerationJob.docs.find((d) => d._id === madeElsewhere._id).conversationId)).toBe(String(otherChat._id));
  });

  test('콘텐츠 함께 삭제는 켰을 때만, 생성 작업에만 전해진다', async () => {
    const a = await make.job(me); const b = await make.job(me);
    const off = await run(me, [item('generation', a)]);
    const on = await run(me, [item('generation', b)], { deleteContent: true });
    expect(jobDeletion.deleteJobRecord.mock.calls.map(([, opts]) => opts)).toEqual([{ deleteContent: false }, { deleteContent: true }]);
    expect([off.deletedImagesCount, on.deletedImagesCount]).toEqual([0, 2]);
  });
});

describe('중간 실패', () => {
  test('하나가 오류를 내도 나머지는 지우고, 그 하나는 사유와 함께 건너뛴다', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    const a = await make.job(me); const b = await make.prun(me); const c = await make.job(me);
    PipelineRun.deleteOne.mockRejectedValueOnce(new Error('db down'));
    const out = await run(me, [item('generation', a), item('pipelineRun', b), item('generation', c)]);
    expect(out).toMatchObject({ deleted: 2, skipped: 1 });
    expect(out.results[1]).toMatchObject({ status: 'skipped', reason: '삭제하지 못했습니다' });
    expectGone(ImageGenerationJob, a); expectKept(PipelineRun, b); expectGone(ImageGenerationJob, c);
  });
});

describe('요청 형식 — 틀리면 아무것도 지우지 않는다', () => {
  const id = oid();
  test.each([
    ['items 없음', {}],
    ['items 가 배열이 아님', { items: { kind: 'generation', id } }],
    ['items 가 문자열', { items: 'all' }],
    ['빈 배열', { items: [] }],
    ['상한 초과', { items: Array.from({ length: BULK_DELETE_MAX + 1 }, () => ({ kind: 'generation', id: oid() })) }],
    ['항목이 문자열', { items: [id] }],
    ['항목이 null', { items: [null] }],
    ['항목이 배열', { items: [['generation', id]] }],
    ['모르는 종류', { items: [{ kind: 'everything', id }] }],
    ['종류 없음', { items: [{ id }] }],
    ['종류가 배열', { items: [{ kind: ['generation'], id }] }],
    ['id 없음', { items: [{ kind: 'generation' }] }],
    ['id 가 짧음', { items: [{ kind: 'generation', id: 'abc' }] }],
    ['id 가 객체(연산자)', { items: [{ kind: 'generation', id: { $ne: null } }] }],
    ['id 가 배열', { items: [{ kind: 'generation', id: [id] }] }],
    ['올바른 항목 사이에 틀린 항목 하나', { items: [{ kind: 'generation', id }, { kind: 'generation', id: 'x' }] }],
    ['deleteContent 가 문자열', { items: [{ kind: 'generation', id }], deleteContent: 'true' }],
    ['deleteContent 가 숫자', { items: [{ kind: 'generation', id }], deleteContent: 1 }],
    ['본문 없음', undefined],
  ])('%s → 400', (_label, body) => {
    expect(() => parseBulkDelete(body, KINDS)).toThrow();
    try { parseBulkDelete(body, KINDS); } catch (e) { expect(e.status).toBe(400); }
  });

  test('올바른 요청: 대문자 id 는 같은 것, deleteContent 는 켰을 때만 참', () => {
    expect(parseBulkDelete({ items: [{ kind: 'chat', id: id.toUpperCase() }, { kind: 'chat', id }] }, KINDS)).toEqual({ items: [{ kind: 'chat', id }], deleteContent: false });
    expect(parseBulkDelete({ items: [{ kind: 'chat', id }], deleteContent: true }, KINDS).deleteContent).toBe(true);
    expect(parseBulkDelete({ items: [{ kind: 'chat', id }], deleteContent: false }, KINDS).deleteContent).toBe(false);
    // 같은 id 라도 종류가 다르면 다른 항목이다
    expect(parseBulkDelete({ items: [{ kind: 'chat', id }, { kind: 'generation', id }] }, KINDS).items).toHaveLength(2);
  });
});

describe('POST /api/history/bulk-delete', () => {
  let app;
  beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/history', require('../routes/history')); });
  beforeEach(() => { mockUser = me; });

  test('로그인하지 않으면 401 이고 아무것도 지우지 않는다', async () => {
    const job = await make.job(me);
    mockUser = null;
    const res = await request(app).post('/api/history/bulk-delete').send({ items: [item('generation', job)] });
    expect(res.status).toBe(401);
    expectKept(ImageGenerationJob, job);
  });

  test('deleteContent 를 쿼리에 보내면 무시하지 않고 400 — 아무것도 지우지 않는다', async () => {
    const job = await make.job(me);
    for (const qs of ['deleteContent=true', 'deleteContent=false']) {
      const res = await request(app).post(`/api/history/bulk-delete?${qs}`).send({ items: [item('generation', job)], deleteContent: true });
      expect(res.status).toBe(400);
    }
    expectKept(ImageGenerationJob, job);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
  });

  test('주인은 로그인한 사용자다 — 본문의 userId 로 남의 것을 지울 수 없다', async () => {
    const theirs = await make.job(other);
    const res = await request(app).post('/api/history/bulk-delete').send({ items: [item('generation', theirs)], userId: other._id });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ deleted: 0, skipped: 1 });
    expectKept(ImageGenerationJob, theirs);
  });

  test('형식이 틀리면 400 이고, 함께 온 올바른 항목도 지우지 않는다', async () => {
    const job = await make.job(me);
    const before = snapshot();
    for (const body of [{ items: [item('generation', job), { kind: 'generation', id: 'x' }] }, { items: [item('generation', job)], deleteContent: 'false' }, { items: 'all' }, {}]) {
      const res = await request(app).post('/api/history/bulk-delete').send(body);
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }
    expect(snapshot()).toBe(before);
    expect(jobDeletion.deleteJobRecord).not.toHaveBeenCalled();
  });

  test('지운 것과 건너뛴 것을 항목마다 돌려준다', async () => {
    const mine = await make.job(me); const busy = await make.prun(me, { status: 'running' });
    const res = await request(app).post('/api/history/bulk-delete').send({ items: [item('generation', mine), item('pipelineRun', busy)] });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ deleted: 1, skipped: 1 });
    expect(res.body.data.results).toEqual([
      { kind: 'generation', id: String(mine._id), status: 'deleted' },
      { kind: 'pipelineRun', id: String(busy._id), status: 'skipped', reason: '진행 중인 실행은 삭제할 수 없습니다' },
    ]);
  });
});

describe('종류별 삭제 함수 — 라우트가 쓰는 것', () => {
  test('대화: 관리자는 남의 대화를 지울 수 있다 (대화 삭제 라우트). 히스토리 일괄 삭제는 그렇지 않다', async () => {
    const theirs = await make.conv(other); const theirs2 = await make.conv(other);
    expect(await deleteConversationById(theirs._id, admin)).toMatchObject({ ok: true });
    expect(await deleteConversationById(theirs2._id, me)).toMatchObject({ ok: false, status: 403 });
    expect(await deleteConversationById(theirs2._id, admin, { ownerOnly: true })).toMatchObject({ ok: false, status: 404 });
    expectGone(ConversationJob, theirs); expectKept(ConversationJob, theirs2);
  });

  test('채팅 화면의 삭제: 채팅이 아닌 대화는 없는 것으로 본다', async () => {
    const conv = await make.conv(me);
    expect(await deleteConversationById(conv._id, me, { ownerOnly: true, chatOnly: true })).toMatchObject({ ok: false, status: 404 });
    expectKept(ConversationJob, conv);
  });

  test('파이프라인 실행: 프로젝트를 주면 그 프로젝트의 실행만 지운다', async () => {
    const prun = await make.prun(me);
    expect(await deletePipelineRunById(String(prun._id), me, { projectId: oid() })).toMatchObject({ ok: false, status: 404 });
    expectKept(PipelineRun, prun);
    expect(await deletePipelineRunById(String(prun._id), me, { projectId: prun.projectId })).toEqual({ ok: true });
    expectGone(PipelineRun, prun);
  });

  test('형식이 틀린 id 는 없는 것으로 본다', async () => {
    for (const bad of ['abc', '', '{"$ne":null}']) {
      expect(await deletePipelineRunById(bad, me)).toMatchObject({ ok: false, status: 404 });
      expect(await deleteSequenceRunById(bad, me)).toMatchObject({ ok: false, status: 404 });
    }
  });
});
