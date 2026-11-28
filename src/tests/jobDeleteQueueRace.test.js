/**
 * 작업 삭제가 워커와 겹칠 때 (#1333) — 라우트부터 실제 삭제 코드까지.
 *
 * 대기 중으로 읽은 작업을 대기열에서 빼려는 순간 워커가 가져가면 Bull 은 빼지 못하고 실패한다.
 * 예전에는 그 실패를 "지워도 된다"로 읽어 기록을 지웠고, 생성은 계속 돌았다.
 * 휴지통이 없으므로 여기서는 **지워지면 안 되는 경우에 아무 부수 효과도 없는지**를 본다:
 * 작업 기록, 결과 콘텐츠의 연결, 파일, 참조 이미지의 사용 표시.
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
const mockContentModel = () => ({ updateMany: jest.fn().mockResolvedValue({}), findByIdAndDelete: jest.fn().mockResolvedValue({}) });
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
  contentWrites: [GeneratedImage, GeneratedVideo, GeneratedAudio].reduce((n, M) => n + M.updateMany.mock.calls.length + M.findByIdAndDelete.mock.calls.length, 0),
  refWrites: UploadedImage.findByIdAndUpdate.mock.calls.length,
  files: deleteFile.mock.calls.length,
});
const NOTHING = { jobDeleted: [], contentWrites: 0, refWrites: 0, files: 0 };

let app;
let queueResult;
beforeAll(() => { app = express(); app.use(express.json()); app.use('/api/jobs', require('../routes/jobs')); });
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = { _id: 'user-1', isAdmin: false };
  queueResult = {};
  ImageGenerationJob.findById.mockImplementation((id) => chainable(QUEUE[id] ? makeJob(id) : null));
  cancelQueueJob.mockImplementation(async (queueJobId) => queueResult[queueJobId] || { removed: true, state: 'waiting' });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => console.log.mockRestore());

describe('DELETE /api/jobs/:id — 대기열에서 빼지 못했을 때', () => {
  test.each([
    ['빼기 실패 (워커가 막 가져감)', { removed: false, state: 'error' }, 409],
    ['워커가 이미 가져감', { removed: false, state: 'active' }, 400],
    ['아직 대기 중인데 뺐다는 확인이 없음', { removed: false, state: 'waiting' }, 409],
    ['처음 보는 대기열 상태', { removed: false, state: 'stuck' }, 409],
    ['대기열에서 방금 끝남 (결과 기록 중일 수 있음)', { removed: false, state: 'completed', finishedOn: Date.now() }, 409],
    ['대기열을 확인하지 못함', { removed: false, state: 'unavailable' }, 409],
  ])('%s → 거절하고 아무것도 지우지 않는다', async (_n, result, status) => {
    queueResult[QUEUE[ID.racing]] = result;
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(status);
    expect(res.body.message).toBeTruthy();
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('콘텐츠까지 지우라는 요청(deleteContent=true)이어도 마찬가지다', async () => {
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    const res = await request(app).delete(`/api/jobs/${ID.racing}?deleteContent=true`);
    expect(res.status).toBe(409);
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('관리자가 지워도 마찬가지다', async () => {
    mockCurrentUser = { _id: 'admin', isAdmin: true };
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    expect((await request(app).delete(`/api/jobs/${ID.racing}`)).status).toBe(409);
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('대기열 확인이 던지면 500 이고 아무것도 지우지 않는다', async () => {
    cancelQueueJob.mockRejectedValueOnce(new Error('redis down'));
    expect((await request(app).delete(`/api/jobs/${ID.racing}`)).status).toBe(500);
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('거절은 작업을 취소시키지 않는다 — 상태도 중단 신호도 건드리지 않는다', async () => {
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(abortActiveJob).not.toHaveBeenCalled();
  });

  test.each([
    ['대기열에서 뺌', { removed: true, state: 'waiting' }],
    ['대기열에 없음', { removed: false, state: null }],
    ['대기열에서 끝난 지 한참 됨', { removed: false, state: 'completed', finishedOn: 1 }],
    ['대기열 번호가 다른 작업의 것', { removed: false, state: 'mismatch' }],
  ])('%s → 그 작업만 지운다', async (_n, result) => {
    queueResult[QUEUE[ID.racing]] = result;
    const res = await request(app).delete(`/api/jobs/${ID.racing}`);
    expect(res.status).toBe(200);
    expect(sideEffects().jobDeleted).toEqual([ID.racing]);
    expect(cancelQueueJob).toHaveBeenCalledTimes(1);
    expect(cancelQueueJob).toHaveBeenCalledWith(QUEUE[ID.racing], { expectedJobId: ID.racing });
  });
});

describe('POST /api/jobs/bulk-delete — 대기열에서 빼지 못한 작업이 섞여 있을 때', () => {
  test('그 작업만 사유와 함께 건너뛰고, 나머지는 지운다', async () => {
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.quiet, ID.racing, ID.third] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ deleted: 2, skipped: 1 });
    const skipped = res.body.results.find((r) => r.id === ID.racing);
    expect(skipped.status).toBe('skipped');
    expect(skipped.reason).toMatch(/could not be removed from the queue/);
    expect(sideEffects().jobDeleted).toEqual([ID.quiet, ID.third]);
  });

  test('건너뛴 작업의 참조 이미지 · 콘텐츠는 건드리지 않는다', async () => {
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing] });
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('전부 빼지 못했으면 0건 삭제다', async () => {
    for (const id of Object.values(QUEUE)) queueResult[id] = { removed: false, state: 'error' };
    const res = await request(app).post('/api/jobs/bulk-delete').send({ ids: Object.keys(QUEUE) });
    expect(res.body).toMatchObject({ deleted: 0, skipped: 3 });
    expect(sideEffects()).toEqual(NOTHING);
  });

  test('한 작업의 실패가 다른 작업의 대기열 항목을 건드리게 하지 않는다 — 작업마다 자기 번호로만 묻는다', async () => {
    queueResult[QUEUE[ID.racing]] = { removed: false, state: 'error' };
    await request(app).post('/api/jobs/bulk-delete').send({ ids: [ID.racing, ID.quiet] });
    expect(cancelQueueJob.mock.calls).toEqual([
      [QUEUE[ID.racing], { expectedJobId: ID.racing }],
      [QUEUE[ID.quiet], { expectedJobId: ID.quiet }],
    ]);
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
