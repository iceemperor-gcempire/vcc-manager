/**
 * 작업 삭제가 워커와 겹칠 때 (#1333) — 라우트부터 실제 삭제 코드까지.
 *
 * 대기열(Redis)과 작업 기록(DB)은 함께 바뀌지 않는다. 그래서 "지워도 되는가"는 대기열 상태가 아니라
 * 작업 기록의 조건부 갱신(대기 중일 때만 취소로 바꾼다)이 정한다.
 * 휴지통이 없으므로 여기서는 **지워지면 안 되는 경우에 아무 부수 효과도 없는지**를 본다:
 * 작업 기록, 결과 콘텐츠의 연결, 파일, 참조 이미지의 사용 표시, 그리고 남의 작업을 멈추지 않는지.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  userHasWorkboardAccess: jest.fn().mockResolvedValue(true),
}));
jest.mock('../services/queueService', () => ({ addImageGenerationJob: jest.fn(), getQueueStats: jest.fn(), cancelQueueJob: jest.fn(), abortActiveJob: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn(), find: jest.fn(), countDocuments: jest.fn(), updateOne: jest.fn(), findByIdAndDelete: jest.fn(), transitionStatus: jest.fn() }));
const mockContentModel = () => ({ updateMany: jest.fn().mockResolvedValue({}), findOneAndDelete: jest.fn().mockResolvedValue({ path: '/app/uploads/generated/new.png' }) });
jest.mock('../models/GeneratedImage', () => mockContentModel());
jest.mock('../models/GeneratedVideo', () => mockContentModel());
jest.mock('../models/GeneratedAudio', () => mockContentModel());
jest.mock('../models/UploadedImage', () => ({ findByIdAndUpdate: jest.fn().mockResolvedValue({}), findById: jest.fn().mockResolvedValue(null) }));
jest.mock('../utils/fileUpload', () => ({ ...jest.requireActual('../utils/fileUpload'), deleteFile: jest.fn().mockResolvedValue() }));

const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const UploadedImage = require('../models/UploadedImage');
const { deleteFile } = require('../utils/fileUpload');
const { cancelQueueJob, abortActiveJob } = require('../services/queueService');

function chainable(result) {
  const chain = {}; chain.populate = () => chain; chain.select = () => chain; chain.lean = () => chain;
  chain.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject); return chain;
}

const ID = { racing: 'a'.repeat(23) + '1', quiet: 'a'.repeat(23) + '2', third: 'a'.repeat(23) + '3' };
const QUEUE = { [ID.racing]: '11', [ID.quiet]: '12', [ID.third]: '13' };
const makeJob = (id) => ({
  _id: id, userId: 'user-1', status: 'pending', queueJobId: QUEUE[id],
  inputData: { referenceImages: [{ imageId: 'ref-1' }] },
  resultImages: [], resultVideos: [], resultAudios: [],
});

/** 지우는 쪽이 일으킬 수 있는 모든 쓰기 */
const sideEffects = () => ({
  jobDeleted: ImageGenerationJob.findByIdAndDelete.mock.calls.map(([id]) => id),
  contentWrites: [GeneratedImage, GeneratedVideo, GeneratedAudio].reduce((n, M) => n + M.updateMany.mock.calls.length + M.findOneAndDelete.mock.calls.length, 0),
  refWrites: UploadedImage.findByIdAndUpdate.mock.calls.length,
  files: deleteFile.mock.calls.length,
});
const NOTHING = { jobDeleted: [], contentWrites: 0, refWrites: 0, files: 0 };

/** 가짜 작업 기록 저장소 — "대기 중일 때만 취소" 조건을 지킨다 */
let db;
const claimCalls = () => ImageGenerationJob.transitionStatus.mock.calls.filter(([, to]) => to === 'cancelled');

let app;
let queueResult;
beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/jobs', require('../routes/jobs')); });
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = { _id: 'user-1', isAdmin: false };
  queueResult = {};
  db = Object.fromEntries(Object.keys(QUEUE).map((id) => [id, makeJob(id)]));
  ImageGenerationJob.findById.mockImplementation((id) => chainable(db[id] ? { ...db[id] } : null));
  ImageGenerationJob.transitionStatus.mockImplementation(async (id, to, data, opts) => {
    const doc = db[id];
    const from = opts?.from || ['pending', 'processing'];
    if (!doc || !from.includes(doc.status)) return null;
    doc.status = to;
    return { ...doc };
  });
  ImageGenerationJob.findByIdAndDelete.mockImplementation(async (id) => { delete db[id]; });
  cancelQueueJob.mockImplementation(async (queueJobId) => queueResult[queueJobId] || { removed: true, state: 'waiting' });
  abortActiveJob.mockReturnValue(false);
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => console.log.mockRestore());

/** 조회와 잡기 사이에 다른 쪽(워커)이 작업 기록을 바꾼 것을 흉내 낸다 */
const changeAfterRead = (id, change) => {
  const stale = { ...db[id] };
  Object.assign(db[id], change);
  ImageGenerationJob.findById.mockImplementationOnce(() => chainable(stale));
};

describe('DELETE /api/jobs/:id — 대기 중으로 읽은 작업', () => {
  test('아직 대기 중이면 취소로 잡고 지운다', async () => {
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(200);
    expect(claimCalls()).toEqual([[ID.racing, 'cancelled', {}, { from: ['pending'] }]]);
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
    expect(db[ID.racing]).toBeUndefined();
  });

  test.each([
    ['빼기 실패 (워커가 막 가져감)', { removed: false, state: 'error' }],
    ['워커가 이미 가져감', { removed: false, state: 'active' }],
    ['대기열에 없음 (아직 넣는 중일 수 있음)', { removed: false, state: null }],
    ['대기열에서 방금 끝남', { removed: false, state: 'completed' }],
    ['처음 보는 대기열 상태', { removed: false, state: 'stuck' }],
  ])('잡았으면 대기열이 "%s" 이어도 지운다 — 작업은 이미 취소돼 워커가 멈춘다', async (_n, result) => {
    queueResult[QUEUE[ID.racing]] = result;
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(200);
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
    expect(abortActiveJob).toHaveBeenCalledWith(ID.racing);
  });

  test('대기열 호출이 던져도 잡은 작업은 지운다', async () => {
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(200);
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
  });

  test('읽은 뒤 워커가 처리 중으로 바꿨으면 거절하고 아무것도 하지 않는다 — 지우지도, 멈추지도 않는다', async () => {
    changeAfterRead(ID.racing, { status: 'processing' });
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Cannot delete job that is currently processing');
    expect(sideEffects()).toEqual(NOTHING);
    expect(db[ID.racing].status).toBe('processing');
    expect(abortActiveJob).not.toHaveBeenCalled();
    expect(cancelQueueJob).not.toHaveBeenCalled();
  });

  test('콘텐츠까지 지우라는 요청 · 관리자 요청이어도 처리 중이 된 작업은 거절한다', async () => {
    changeAfterRead(ID.racing, { status: 'processing' });
    expect((await request(app).delete(`/api/jobs/${ID.racing}?deleteContent=true`)).status).toBe(400);
    mockCurrentUser = { _id: 'admin', isAdmin: true };
    changeAfterRead(ID.racing, { status: 'processing' });
    expect((await request(app).delete(`/api/jobs/${ID.racing}`)).status).toBe(400);
    expect(sideEffects()).toEqual(NOTHING);
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('읽은 뒤 완료됐으면, 다시 읽은 기록의 결과로 정리한다 — 먼저 읽은 빈 목록으로 지우지 않는다', async () => {
    changeAfterRead(ID.racing, { status: 'completed', resultImages: [{ _id: 'img-new', path: '/app/uploads/generated/new.png' }] });
    const res = await request(app).delete(`/api/jobs/${ID.racing}?deleteContent=true`);
    expect(res.status).toBe(200);
    expect(GeneratedImage.findOneAndDelete).toHaveBeenCalledWith({ _id: 'img-new', userId: 'user-1', jobId: ID.racing });
    expect(deleteFile).toHaveBeenCalledWith('/app/uploads/generated/new.png');
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('읽은 뒤 완료됐고 콘텐츠는 남기라는 요청이면, 다시 읽은 결과의 연결만 끊는다', async () => {
    changeAfterRead(ID.racing, { status: 'completed', resultImages: [{ _id: 'img-new', path: '/app/uploads/generated/new.png' }] });
    await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(GeneratedImage.updateMany).toHaveBeenCalledWith({ userId: 'user-1', jobId: ID.racing, _id: { $in: ['img-new'] } }, { $unset: { jobId: 1 } });
    expect(deleteFile).not.toHaveBeenCalled();
  });

  test('읽은 뒤 다른 요청이 먼저 지웠으면 404 이고 아무것도 하지 않는다', async () => {
    const stale = { ...db[ID.racing] };
    delete db[ID.racing];
    ImageGenerationJob.findById.mockImplementationOnce(() => chainable(stale));
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(404);
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('잡기가 던지면 500 이고 아무것도 지우지도 멈추지도 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).delete(`/api/jobs/${ID.racing}`)).status).toBe(500);
    expect(sideEffects()).toEqual(NOTHING);
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('잡은 뒤 지우다 실패하면 작업은 취소로 남고, 다시 지울 수 있다', async () => {
    ImageGenerationJob.findByIdAndDelete.mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).delete(`/api/jobs/${ID.racing}`)).status).toBe(500);
    expect(db[ID.racing].status).toBe('cancelled');
    const again = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(again.status).toBe(200);
    expect(db[ID.racing]).toBeUndefined();
    expect(claimCalls()).toHaveLength(1);   // 두 번째는 이미 cancelled 라 잡지 않는다
  });

  test.each([
    ['남의 대기 작업', () => { db[ID.racing].userId = 'user-2'; }, 403],
    ['형식이 틀린 플래그', () => {}, 400, '?deleteContent=yes'],
    ['없는 작업', () => { delete db[ID.racing]; }, 404],
  ])('%s: 잡지도, 멈추지도, 대기열을 건드리지도 않는다', async (_n, arrange, status, query = '') => {
    arrange();
    const res = await request(app).delete(`/api/jobs/${ID.racing}${query}`);
    expect(res.status).toBe(status);
    expect(claimCalls()).toHaveLength(0);
    expect(abortActiveJob).not.toHaveBeenCalled();
    expect(cancelQueueJob).not.toHaveBeenCalled();
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('본문에 잘못 넣은 플래그도 잡기 전에 거절한다', async () => {
    const res = await request(app).delete(`/api/jobs/${ID.racing}`).send({ deleteContent: true });
    expect(res.status).toBe(400);
    expect(claimCalls()).toHaveLength(0);
    expect(db[ID.racing].status).toBe('pending');
  });
});

describe('POST /api/jobs/bulk-delete — 대기 중으로 읽은 작업이 섞여 있을 때', () => {
  test('처리 중이 된 작업만 사유와 함께 건너뛰고, 나머지는 지운다', async () => {
    db[ID.racing].status = 'processing';
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.quiet, ID.racing, ID.third] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: 2, skipped: 1 });
    expect(res.body.results.find((r) => r.id === ID.racing)).toMatchObject({ status: 'skipped', reason: 'Cannot delete job that is currently processing' });
    expect(sideEffects().jobDeleted).toEqual([ID.quiet, ID.third]);
    expect(db[ID.racing].status).toBe('processing');
  });

  test('작업마다 자기 것만 잡고, 자기 번호로만 대기열에 묻고, 자기 것만 멈춘다', async () => {
    await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing, ID.quiet] });
    expect(claimCalls().map(([id]) => id)).toEqual([ID.racing, ID.quiet]);
    expect(cancelQueueJob.mock.calls).toEqual([
      [QUEUE[ID.racing], { expectedJobId: ID.racing }],
      [QUEUE[ID.quiet], { expectedJobId: ID.quiet }],
    ]);
    expect(abortActiveJob.mock.calls).toEqual([[ID.racing], [ID.quiet]]);
  });

  test('요청에 없는 작업은 잡히지 않는다', async () => {
    await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing] });
    expect(db[ID.quiet].status).toBe('pending');
    expect(db[ID.third].status).toBe('pending');
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
  });

  test('남의 작업이 섞여 있으면 그것은 잡지도 멈추지도 않는다', async () => {
    db[ID.quiet].userId = 'user-2';
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.quiet, ID.racing] });
    expect(res.body).toMatchObject({ deleted: 1, skipped: 1 });
    expect(claimCalls().map(([id]) => id)).toEqual([ID.racing]);
    expect(abortActiveJob.mock.calls).toEqual([[ID.racing]]);
    expect(db[ID.quiet].status).toBe('pending');
  });

  test('한 작업의 대기열 호출이 던져도 나머지는 그대로 진행한다', async () => {
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing, ID.quiet] });
    expect(res.body).toMatchObject({ deleted: 2, skipped: 0 });
  });

  test('형식이 틀린 플래그면 아무것도 잡지 않는다', async () => {
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing], deleteContent: 'true' });
    expect(res.status).toBe(400);
    expect(claimCalls()).toHaveLength(0);
    expect(db[ID.racing].status).toBe('pending');
  });
});

describe('POST /api/jobs/:id/cancel — 상태가 바뀌었을 때만 대기열 · 중단 신호를 건드린다 (#1328)', () => {
  const processing = { _id: ID.racing, userId: 'user-1', status: 'processing', queueJobId: '11' };
  beforeEach(() => {
    ImageGenerationJob.findById.mockResolvedValue(processing);
    cancelQueueJob.mockResolvedValue({ removed: false, state: 'active' });
    abortActiveJob.mockReturnValue(true);
  });

  test('전이에 성공하면 대기열에서 빼고 중단 신호를 보낸다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce({ ...processing, status: 'cancelled' });
    const res = await request(app).post(`/api/jobs/${ID.racing}/cancel`);
    expect(res.status).toBe(200);
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith(ID.racing, 'cancelled');
    expect(cancelQueueJob).toHaveBeenCalledWith('11', { expectedJobId: ID.racing });
    expect(abortActiveJob).toHaveBeenCalledWith(ID.racing);
  });

  test('중단 신호를 대기열 조회보다 먼저 보낸다 — 대기열이 느려도 중단이 늦지 않다', async () => {
    const order = [];
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce({ ...processing, status: 'cancelled' });
    abortActiveJob.mockImplementationOnce(() => { order.push('abort'); return true; });
    cancelQueueJob.mockImplementationOnce(async () => { order.push('queue'); return { removed: false, state: 'active' }; });
    await request(app).post(`/api/jobs/${ID.racing}/cancel`);
    expect(order).toEqual(['abort', 'queue']);
  });

  test('대기열 번호는 전이 결과에서 읽는다 — 처음 읽은 기록에 없었어도', async () => {
    ImageGenerationJob.findById.mockResolvedValue({ ...processing, queueJobId: undefined });
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce({ ...processing, status: 'cancelled', queueJobId: '77' });
    await request(app).post(`/api/jobs/${ID.racing}/cancel`);
    expect(cancelQueueJob).toHaveBeenCalledWith('77', { expectedJobId: ID.racing });
  });

  test('읽은 뒤 그 사이 끝났으면(전이 거절) 400 이고 대기열 · 중단 신호를 건드리지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    const res = await request(app).post(`/api/jobs/${ID.racing}/cancel`);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('Job cannot be cancelled');
    expect(cancelQueueJob).not.toHaveBeenCalled();
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test.each(['completed', 'failed', 'cancelled'])('이미 %s 인 작업은 전이를 시도하지도 않는다', async (status) => {
    ImageGenerationJob.findById.mockResolvedValue({ ...processing, status });
    expect((await request(app).post(`/api/jobs/${ID.racing}/cancel`)).status).toBe(400);
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('남의 작업은 403 이고 아무것도 건드리지 않는다', async () => {
    ImageGenerationJob.findById.mockResolvedValue({ ...processing, userId: 'user-2' });
    expect((await request(app).post(`/api/jobs/${ID.racing}/cancel`)).status).toBe(403);
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(cancelQueueJob).not.toHaveBeenCalled();
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test('전이가 던지면 500 이고 중단 신호를 보내지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    expect((await request(app).post(`/api/jobs/${ID.racing}/cancel`)).status).toBe(500);
    expect(abortActiveJob).not.toHaveBeenCalled();
  });
});
