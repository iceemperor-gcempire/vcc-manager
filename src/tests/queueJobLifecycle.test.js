/**
 * 대기열(Bull)과 작업 기록이 맞닿는 곳 — 실제 queueService 코드를 Bull 만 흉내 내어 돌린다 (#1328, #1333).
 *
 * - 등록: 대기열 번호를 등록 **전에** 작업 기록에 적는다. 등록 뒤에 작업 기록을 다시 쓰지 않는다
 * - 빼기: 대기 중으로 읽은 직후 워커가 가져가 잠그면 Bull 의 remove() 가 실패한다. 그것을 "뺐다"로도
 *   "없다"로도 읽지 않는다
 * - 워커 이벤트(시작 · 완료 · 실패 · 진행률): 조건부 갱신으로만 쓴다
 */
const mockQueue = {
  handlers: {},
  jobs: new Map(),
  added: [],
  process: jest.fn(),
  on(event, fn) { this.handlers[event] = fn; },
  add: jest.fn(async function add(name, data, opts) { mockQueue.added.push({ name, data, opts }); return { id: opts.jobId }; }),
  getJob: jest.fn(async (id) => mockQueue.jobs.get(String(id)) || null),
};
jest.mock('bull', () => jest.fn(() => mockQueue));
jest.mock('redis', () => ({ createClient: () => ({ connect: async () => {}, on: () => {} }) }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => {
  const ctor = jest.fn(function Job(fields) {
    Object.assign(this, fields);
    this._id = { toString: () => 'job-new' };
    this.status = 'pending';
    this.save = jest.fn(async () => { ctor.savedSnapshots.push({ ...this, save: undefined }); return this; });
  });
  ctor.savedSnapshots = [];
  ctor.transitionStatus = jest.fn();
  ctor.updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
  ctor.findById = jest.fn();
  ctor.findByIdAndUpdate = jest.fn();
  return ctor;
});

const ImageGenerationJob = require('../models/ImageGenerationJob');
const Workboard = require('../models/Workboard');
const queueService = require('../services/queueService');

/** Bull 의 Job 흉내 */
const queueJob = ({ id = '7', jobId = 'job-1', states = ['waiting'], removeFails = false, finishedOn } = {}) => {
  const seq = [...states];
  const j = {
    id, data: { jobId }, finishedOn,
    getState: jest.fn(async () => (seq.length > 1 ? seq.shift() : seq[0])),
    remove: jest.fn(async () => { if (removeFails) throw new Error(`Could not remove job ${id}`); mockQueue.jobs.delete(String(id)); }),
  };
  mockQueue.jobs.set(String(id), j);
  return j;
};

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
beforeEach(() => {
  mockQueue.jobs.clear(); mockQueue.added.length = 0;
  ImageGenerationJob.savedSnapshots.length = 0;
  ImageGenerationJob.transitionStatus.mockReset().mockResolvedValue({ status: 'x' });
  ImageGenerationJob.updateOne.mockClear();
  ImageGenerationJob.findById.mockReset();
  mockQueue.add.mockClear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('cancelQueueJob — 실제 코드, Bull 만 흉내', () => {
  test('대기 중이면 빼고 removed: true', async () => {
    const j = queueJob({ states: ['waiting'] });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toMatchObject({ removed: true, state: 'waiting' });
    expect(j.remove).toHaveBeenCalledTimes(1);
  });

  test('대기 중으로 읽었는데 그 사이 워커가 가져가 잠갔으면 (remove 실패) removed: false · state: error', async () => {
    const j = queueJob({ states: ['waiting'], removeFails: true });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'error' });
    expect(j.remove).toHaveBeenCalledTimes(1);
    expect(mockQueue.jobs.has('7')).toBe(true);
  });

  test('이미 실행 중이면 빼려 하지 않는다', async () => {
    const j = queueJob({ states: ['active'] });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toMatchObject({ removed: false, state: 'active' });
    expect(j.remove).not.toHaveBeenCalled();
  });

  test('끝난 항목은 빼지 않고 끝난 시각을 함께 준다', async () => {
    const j = queueJob({ states: ['completed'], finishedOn: 1234 });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'completed', finishedOn: 1234 });
    expect(j.remove).not.toHaveBeenCalled();
  });

  test('그 번호의 항목이 다른 작업의 것이면 상태를 보지도 빼지도 않는다', async () => {
    const j = queueJob({ jobId: 'someone-else', states: ['waiting'] });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'mismatch' });
    expect(j.getState).not.toHaveBeenCalled();
    expect(j.remove).not.toHaveBeenCalled();
  });

  test('대기열에 없으면 state: null — 없음을 확인한 것이다', async () => {
    await expect(queueService.cancelQueueJob('404', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: null });
  });

  test('대기열 조회가 실패하면 state: error — 없다고 답하지 않는다', async () => {
    mockQueue.getJob.mockRejectedValueOnce(new Error('redis down'));
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'error' });
  });

  test('상태 조회가 실패해도 state: error 이고 빼지 않는다', async () => {
    const j = queueJob();
    j.getState.mockRejectedValueOnce(new Error('redis down'));
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'error' });
    expect(j.remove).not.toHaveBeenCalled();
  });

  test('다른 항목은 건드리지 않는다', async () => {
    queueJob({ id: '7', jobId: 'job-1' });
    const other = queueJob({ id: '8', jobId: 'job-2' });
    await queueService.cancelQueueJob('7', { expectedJobId: 'job-1' });
    expect(other.remove).not.toHaveBeenCalled();
    expect(mockQueue.jobs.has('8')).toBe(true);
  });
});

describe('실제 dequeueIfPending + 실제 cancelQueueJob', () => {
  const { dequeueIfPending, FINISH_RECORD_GRACE_MS } = require('../services/jobDeletionService');
  const pending = { _id: 'job-1', status: 'pending', queueJobId: '7' };

  test('워커가 막 가져가 빼기가 실패하면 지우지 않는다 (#1333 의 그 순서)', async () => {
    queueJob({ states: ['waiting'], removeFails: true });
    const result = await dequeueIfPending(pending);
    expect(result).toMatchObject({ ok: false, status: 409 });
  });

  test('대기 중이면 빼고 지운다', async () => {
    queueJob({ states: ['waiting'] });
    await expect(dequeueIfPending(pending)).resolves.toEqual({ ok: true });
    expect(mockQueue.jobs.has('7')).toBe(false);
  });

  test('방금 끝났으면 지우지 않는다 — 결과를 작업 기록에 쓰는 중일 수 있다', async () => {
    const now = 1_000_000;
    queueJob({ states: ['completed'], finishedOn: now - 1000 });
    await expect(dequeueIfPending(pending, { now })).resolves.toMatchObject({ ok: false, status: 409 });
  });

  test('끝난 지 한참 됐으면 지운다 — 끝 기록이 유실된 작업이 영영 남지 않는다', async () => {
    const now = 1_000_000;
    queueJob({ states: ['failed'], finishedOn: now - FINISH_RECORD_GRACE_MS });
    await expect(dequeueIfPending(pending, { now })).resolves.toEqual({ ok: true });
  });

  test('대기열에 없으면 지운다', async () => {
    await expect(dequeueIfPending(pending)).resolves.toEqual({ ok: true });
  });
});

describe('작업 등록 — 대기열 번호를 먼저 적는다 (#1333)', () => {
  beforeEach(() => {
    Workboard.findById.mockReturnValue({ populate: async () => ({ isActive: true, workflowData: '{}', serverId: { serverType: 'ComfyUI', configuration: {} }, outputFormat: 'image', serverUrl: 'http://comfy.example.com', additionalInputFields: [], incrementUsage: jest.fn(async () => {}) }) });
  });

  test('작업 기록을 저장할 때 이미 대기열 번호가 들어 있고, 그 번호로 대기열에 넣는다', async () => {
    const job = await queueService.addImageGenerationJob('user-1', 'wb-1', { prompt: 'p' });
    expect(ImageGenerationJob.savedSnapshots).toHaveLength(1);
    expect(ImageGenerationJob.savedSnapshots[0].queueJobId).toBe('job-new');
    expect(mockQueue.added).toHaveLength(1);
    expect(mockQueue.added[0].opts.jobId).toBe('job-new');
    expect(mockQueue.added[0].data.jobId).toBe('job-new');
    expect(job.queueJobId).toBe('job-new');
  });

  test('저장이 대기열 등록보다 먼저다', async () => {
    const order = [];
    ImageGenerationJob.mockImplementationOnce(function Job(fields) {
      Object.assign(this, fields); this._id = { toString: () => 'job-new' };
      this.save = jest.fn(async () => { order.push('save'); return this; });
    });
    mockQueue.add.mockImplementationOnce(async (n, d, opts) => { order.push('add'); return { id: opts.jobId }; });
    await queueService.addImageGenerationJob('user-1', 'wb-1', { prompt: 'p' });
    expect(order).toEqual(['save', 'add']);
  });

  test('등록 뒤에는 작업 기록을 다시 쓰지 않는다 — 워커가 바꾼 상태를 덮지 않는다', async () => {
    const job = await queueService.addImageGenerationJob('user-1', 'wb-1', { prompt: 'p' });
    expect(job.save).toHaveBeenCalledTimes(1);
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('대기열 등록이 실패하면 던진다 (작업 기록은 대기열에 없는 pending 으로 남아 지울 수 있다)', async () => {
    mockQueue.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(queueService.addImageGenerationJob('user-1', 'wb-1', { prompt: 'p' })).rejects.toThrow('redis down');
  });
});

describe('워커 이벤트 — 조건부 갱신으로만 쓴다 (#1328)', () => {
  const bullJob = { id: '7', data: { jobId: 'job-1' } };

  test('시작 → processing 전이', async () => {
    await mockQueue.handlers.active(bullJob);
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'processing', {});
  });

  test('완료 → completed 전이에 결과를 싣는다', async () => {
    await mockQueue.handlers.completed(bullJob, { images: ['i1'], videos: [], audios: [], usage: { t: 1 }, costEstimate: null });
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'completed', { resultImages: ['i1'], resultVideos: [], resultAudios: [], usage: { t: 1 }, costEstimate: null });
  });

  test('취소로 끝난 워커 결과는 상태를 쓰지 않는다', async () => {
    await mockQueue.handlers.completed(bullJob, { cancelled: true });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('실패 → failed 전이에 오류를 싣는다', async () => {
    await mockQueue.handlers.failed(bullJob, Object.assign(new Error('boom'), { code: 'E1' }));
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'failed', { error: { message: 'boom', code: 'E1' } });
  });

  test('전이가 거절되면 (이미 취소됨 등) 지금 상태를 기록에 남기고 던지지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => ({ status: 'cancelled' }) }) });
    await expect(mockQueue.handlers.failed(bullJob, new Error('boom'))).resolves.toBeUndefined();
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/failed 로 바꾸지 않았다.*cancelled/);
  });

  test('지워진 작업에 대한 전이 거절도 기록에 남긴다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => null }) });
    await mockQueue.handlers.completed(bullJob, { images: [] });
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/기록 없음/);
  });

  test('전이가 던져도 이벤트 핸들러는 던지지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    await expect(mockQueue.handlers.active(bullJob)).resolves.toBeUndefined();
  });

  test('진행률은 진행 중인 작업에만, 앞으로만 쓴다', async () => {
    await mockQueue.handlers.progress(bullJob, 40);
    expect(ImageGenerationJob.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update] = ImageGenerationJob.updateOne.mock.calls[0];
    expect(filter._id).toBe('job-1');
    expect(filter.status).toEqual({ $in: ['pending', 'processing'] });
    expect(filter.$or).toEqual(expect.arrayContaining([{ progress: { $lt: 40 } }]));
    expect(update).toEqual({ $set: { progress: 40 } });
  });

  test.each([undefined, null, NaN, '50', {}, Infinity])('진행률이 숫자가 아니면(%p) 쓰지 않는다', async (value) => {
    await mockQueue.handlers.progress(bullJob, value);
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
  });

  test('진행률 기록은 상태를 쓰지 않는다', async () => {
    await mockQueue.handlers.progress(bullJob, 90);
    expect(Object.keys(ImageGenerationJob.updateOne.mock.calls[0][1].$set)).toEqual(['progress']);
  });
});
