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
  // 저장될 꼴은 보낸 그대로라고 친다 — 저장하며 꼴이 바뀌는 경우는 queueAttachmentOwners.test.js 가 실제 스키마로 본다 (#1422)
  const ctor = jest.fn(function construct(fields) { this.toObject = () => ({ ...fields }); });
  ctor.savedSnapshots = [];
  // 작업은 히스토리 서비스를 거쳐 Model.create 로 만든다 (#1348). id 는 등록하는 쪽이 먼저 정해 넘긴다
  ctor.create = jest.fn(async (fields) => {
    const doc = { ...fields, status: 'pending', save: jest.fn() };
    ctor.savedSnapshots.push({ ...fields });
    return doc;
  });
  ctor.transitionStatus = jest.fn();
  ctor.updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
  ctor.findById = jest.fn();
  ctor.findByIdAndUpdate = jest.fn();
  return ctor;
});

const ImageGenerationJob = require('../models/ImageGenerationJob');
const Workboard = require('../models/Workboard');
const queueService = require('../services/queueService');

/** 시작 승인이 돌려주는 작업 문서 흉내 — 워커는 실행할 것을 이 문서에서 읽는다 (#1422). 명세에 서버가 없어 생성 단계의 첫머리에서 멈춘다 */
const claimedJob = (over = {}) => ({
  status: 'processing',
  toObject: () => ({ userId: 'user-1', inputData: {}, workflowData: '{}', runSpec: JSON.stringify({ outputFormat: 'image', additionalInputFields: [] }), ...over }),
});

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
  ImageGenerationJob.create.mockClear();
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

  test('끝난 항목은 빼지 않는다', async () => {
    const j = queueJob({ states: ['completed'], finishedOn: 1234 });
    await expect(queueService.cancelQueueJob('7', { expectedJobId: 'job-1' })).resolves.toEqual({ removed: false, state: 'completed' });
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

describe('작업 등록 — 대기열 번호를 먼저 적는다 (#1333)', () => {
  beforeEach(() => {
    Workboard.findById.mockReturnValue({ populate: async () => ({ _id: 'b1b1b1b1b1b1b1b1b1b1b1b1', isActive: true, workflowData: '{}', serverId: { serverType: 'ComfyUI', configuration: {} }, outputFormat: 'image', serverUrl: 'http://comfy.example.com', additionalInputFields: [], incrementUsage: jest.fn(async () => {}) }) });
  });

  test('작업 기록을 저장할 때 이미 대기열 번호가 들어 있고, 그 번호로 대기열에 넣는다', async () => {
    const job = await queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' });
    expect(ImageGenerationJob.savedSnapshots).toHaveLength(1);
    const saved = ImageGenerationJob.savedSnapshots[0];
    expect(saved.queueJobId).toMatch(/^[0-9a-f]{24}$/);
    expect(saved.queueJobId).toBe(String(saved._id));
    expect(mockQueue.added).toHaveLength(1);
    expect(mockQueue.added[0].opts.jobId).toBe(saved.queueJobId);
    // 대기열에 싣는 것은 작업의 식별자 하나다 (#1422)
    expect(mockQueue.added[0].data).toEqual({ jobId: saved.queueJobId });
    expect(job.queueJobId).toBe(saved.queueJobId);
  });

  test('작업은 히스토리 서비스로 만든다 — 줄의 종류는 작업판의 출력 종류 (#1348)', async () => {
    const historyService = require('../services/historyService');
    historyService.create.mockClear();
    await queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' });
    expect(historyService.create).toHaveBeenCalledTimes(1);
    const [Model, fields, ctx] = historyService.create.mock.calls[0];
    expect(Model).toBe(ImageGenerationJob);
    expect(fields).toMatchObject({ userId: 'user-1', workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1' });
    expect(ctx).toEqual({ outputFormat: 'image' });
  });

  // 판정한 판과 작업에 적히는 판이 같아야 한다 (#1431) — 받은 값을 그대로 적으면, 조회와 저장이 그 값을 다르게 읽을 때 둘이 갈린다
  test('작업에 적는 판의 식별자는 받은 값이 아니라 입구가 읽은 문서의 것이다', async () => {
    const historyService = require('../services/historyService');
    const readId = { toString: () => 'b1b1b1b1b1b1b1b1b1b1b1b1' }; // 문서가 가진 식별자 객체 — 같은 객체가 적히는지 본다
    Workboard.findById.mockReturnValue({ populate: async () => ({ _id: readId, isActive: true, workflowData: '{}', serverId: { serverType: 'ComfyUI', configuration: {} }, outputFormat: 'image', additionalInputFields: [], incrementUsage: jest.fn(async () => {}) }) });
    for (const sent of ['B1B1B1B1B1B1B1B1B1B1B1B1', { _id: 'B1B1B1B1B1B1B1B1B1B1B1B1' }]) {
      historyService.create.mockClear();
      ImageGenerationJob.mockClear();
      await queueService.addImageGenerationJob('user-1', sent, { prompt: 'p' });
      expect(Workboard.findById).toHaveBeenLastCalledWith('b1b1b1b1b1b1b1b1b1b1b1b1');
      expect(historyService.create.mock.calls[0][1].workboardId).toBe(readId);
      // 저장될 꼴을 만들어 보는 자리(스키마로 바꿔 보기)도 같은 값을 받는다
      expect(ImageGenerationJob.mock.calls.map(([fields]) => fields.workboardId)).toEqual([readId]);
    }
  });

  test('저장이 대기열 등록보다 먼저다', async () => {
    const order = [];
    ImageGenerationJob.create.mockImplementationOnce(async (fields) => { order.push('save'); return { ...fields }; });
    mockQueue.add.mockImplementationOnce(async (n, d, opts) => { order.push('add'); return { id: opts.jobId }; });
    await queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' });
    expect(order).toEqual(['save', 'add']);
  });

  test('등록 뒤에는 작업 기록을 다시 쓰지 않는다 — 워커가 바꾼 상태를 덮지 않는다', async () => {
    const job = await queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' });
    expect(job.save).not.toHaveBeenCalled();
    expect(ImageGenerationJob.create).toHaveBeenCalledTimes(1);
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('대기열 등록이 실패하면 던진다 (작업 기록은 대기열에 없는 pending 으로 남아 지울 수 있다)', async () => {
    mockQueue.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' })).rejects.toThrow('redis down');
  });
});

describe('워커 이벤트 — 조건부 갱신으로만 쓴다 (#1328)', () => {
  const bullJob = { id: '7', data: { jobId: 'job-1' } };

  test('시작 이벤트는 작업 기록을 쓰지 않는다 — 처리 중 기록은 워커가 생성 전에 직접 쓴다', async () => {
    await mockQueue.handlers.active(bullJob);
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
  });

  test('완료 → completed 전이에 결과를 싣는다', async () => {
    await mockQueue.handlers.completed(bullJob, { images: ['i1'], videos: [], audios: [], usage: { t: 1 }, costEstimate: null });
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'completed', { startedAt: undefined, resultImages: ['i1'], resultVideos: [], resultAudios: [], usage: { t: 1 }, costEstimate: null });
  });

  test('취소로 끝난 워커 결과는 상태를 쓰지 않는다', async () => {
    await mockQueue.handlers.completed(bullJob, { cancelled: true });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('실패 → failed 전이에 오류를 싣는다', async () => {
    await mockQueue.handlers.failed(bullJob, Object.assign(new Error('boom'), { code: 'E1' }));
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'failed', { startedAt: undefined, error: { message: 'boom', code: 'E1' } });
  });

  test('대기열이 기록한 처리 시작 시각을 끝 전이에 함께 넘긴다 (시작 기록이 늦게 와도 걸린 시간이 남는다)', async () => {
    const withStart = { ...bullJob, processedOn: 1_700_000_000_000 };
    await mockQueue.handlers.completed(withStart, { images: [] });
    await mockQueue.handlers.failed(withStart, new Error('x'));
    for (const call of ImageGenerationJob.transitionStatus.mock.calls) expect(call[2].startedAt).toEqual(new Date(1_700_000_000_000));
  });

  test.each([0, -1, null, '1700000000000', NaN])('처리 시작 시각이 %p 면 넘기지 않는다', async (processedOn) => {
    await mockQueue.handlers.completed({ ...bullJob, processedOn }, { images: [] });
    expect(ImageGenerationJob.transitionStatus.mock.calls[0][2].startedAt).toBeUndefined();
  });

  describe('완료 전이가 거절됐을 때 저장된 결과 (#1337)', () => {
    const jobDeletion = require('../services/jobDeletionService');
    const refusedWith = (status) => {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => (status === null ? null : { status }) }) });
    };
    let discard;
    beforeEach(() => { discard = jest.spyOn(jobDeletion, 'discardJobResults').mockResolvedValue({ deleted: 0 }); });
    afterEach(() => discard.mockRestore());
    // 결과물의 주인은 워커가 결과와 함께 돌려준다 (#1422) — 대기열 항목의 데이터에는 작업의 식별자만 있다
    const result = { images: ['i1', 'i2'], videos: ['v1'], audios: [], userId: 'user-9' };
    const bullJob = { id: '7', data: { jobId: 'job-1' } };

    test('그 사이 취소됐으면 저장된 결과를 버린다 — 주인은 워커가 돌려준 값이다', async () => {
      refusedWith('cancelled');
      await mockQueue.handlers.completed(bullJob, result);
      expect(discard.mock.calls).toEqual([['job-1', { images: ['i1', 'i2'], videos: ['v1'], audios: [] }, { userId: 'user-9' }]]);
    });

    // 대기열 항목에 다른 값이 실려 있어도(이 구조를 넣기 전에 들어간 항목) 그것을 주인으로 읽지 않는다
    test('대기열 항목에 실린 입력의 사용자는 읽지 않는다', async () => {
      refusedWith('cancelled');
      await mockQueue.handlers.completed({ id: '7', data: { jobId: 'job-1', inputData: { userId: 'user-in-queue' } } }, result);
      expect(discard.mock.calls.map((call) => call[2])).toEqual([{ userId: 'user-9' }]);
    });

    test('그 사이 작업 기록이 지워졌으면 저장된 결과를 버린다', async () => {
      refusedWith(null);
      await mockQueue.handlers.completed(bullJob, result);
      expect(discard).toHaveBeenCalledTimes(1);
    });

    test.each(['completed', 'failed', 'processing', 'pending'])('지금 상태가 %s 면 버리지 않는다 — 완료된 작업의 결과를 지우지 않는다', async (status) => {
      refusedWith(status);
      await mockQueue.handlers.completed(bullJob, result);
      expect(discard).not.toHaveBeenCalled();
    });

    test('완료 전이가 성공하면 버리지 않는다', async () => {
      await mockQueue.handlers.completed(bullJob, result);
      expect(discard).not.toHaveBeenCalled();
    });

    test('상태를 확인하지 못하면(조회 오류) 버리지 않는다 — 모르는 채로 지우지 않는다', async () => {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => { throw new Error('db down'); } }) });
      await expect(mockQueue.handlers.completed(bullJob, result)).resolves.toBeUndefined();
      expect(discard).not.toHaveBeenCalled();
    });

    test('전이 자체가 던져도 버리지 않는다', async () => {
      ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
      await mockQueue.handlers.completed(bullJob, result);
      expect(discard).not.toHaveBeenCalled();
    });

    test('취소로 끝난 워커 결과(저장 전 확인에서 멈춤)는 버릴 것이 없다', async () => {
      await mockQueue.handlers.completed(bullJob, { cancelled: true });
      expect(discard).not.toHaveBeenCalled();
    });

    test('실패 이벤트는 결과를 버리지 않는다', async () => {
      refusedWith('cancelled');
      await mockQueue.handlers.failed(bullJob, new Error('x'));
      expect(discard).not.toHaveBeenCalled();
    });

    test('버리다가 실패해도 이벤트 핸들러는 던지지 않는다', async () => {
      refusedWith('cancelled');
      discard.mockRejectedValueOnce(new Error('disk'));
      await expect(mockQueue.handlers.completed(bullJob, result)).resolves.toBeUndefined();
    });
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
    await expect(mockQueue.handlers.failed(bullJob, new Error('x'))).resolves.toBeUndefined();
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

  test.each([undefined, null, NaN, '50', {}, Infinity, -Infinity, -1, 100.5, 101, 1000])('진행률이 0~100 의 숫자가 아니면(%p) 쓰지 않는다', async (value) => {
    await mockQueue.handlers.progress(bullJob, value);
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
  });

  test.each([0, 100])('경계값 %p 은 쓴다', async (value) => {
    await mockQueue.handlers.progress(bullJob, value);
    expect(ImageGenerationJob.updateOne).toHaveBeenCalledTimes(1);
  });

  test('진행률 기록은 상태를 쓰지 않는다', async () => {
    await mockQueue.handlers.progress(bullJob, 90);
    expect(Object.keys(ImageGenerationJob.updateOne.mock.calls[0][1].$set)).toEqual(['progress']);
  });
});

describe('대기열이 살아 있는 작업을 한 번 더 넘겼을 때 (#1338)', () => {
  const bull = () => ({ id: '7', data: { jobId: 'job-live' }, progress: jest.fn() });

  test('이 프로세스가 돌리고 있는 작업이면 건너뛴다 — 실패로 바꾸지 않고, 살아 있는 실행의 중단 핸들도 그대로다', async () => {
    let release;
    // 첫 실행이 시작 승인에서 멈춰 있게 한다 (= 실행 중)
    ImageGenerationJob.transitionStatus.mockImplementationOnce(() => new Promise((r) => { release = r; }));
    const first = queueService.processImageGeneration(bull()).catch((e) => e);
    await new Promise((r) => setImmediate(r));

    const second = await queueService.processImageGeneration(bull());
    expect(second).toEqual({ cancelled: true });
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledTimes(1);          // 둘째 호출은 상태를 건드리지 않았다
    expect(queueService.abortActiveJob('job-live')).toBe(true);                    // 중단 핸들은 첫 실행의 것이 살아 있다

    release(claimedJob());
    await first;
    expect(queueService.abortActiveJob('job-live')).toBe(false);                   // 첫 실행이 끝나면 핸들이 치워진다
  });

  test('앞선 실행이 끝난 뒤에 다시 넘겨진 것은 건너뛰지 않고 보통의 판정을 받는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => ({ status: 'completed' }) }) });
    await expect(queueService.processImageGeneration(bull())).resolves.toEqual({ cancelled: true });
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledTimes(1);
  });
});

describe('대기열에 넣지 못한 작업 (#1338)', () => {
  beforeEach(() => {
    Workboard.findById.mockReturnValue({ populate: async () => ({ _id: 'b1b1b1b1b1b1b1b1b1b1b1b1', isActive: true, workflowData: '{}', serverId: { serverType: 'ComfyUI', configuration: {} }, outputFormat: 'image', serverUrl: 'http://comfy.example.com', additionalInputFields: [], incrementUsage: jest.fn(async () => {}) }) });
  });

  test('실패로 바꾸고 원래 오류를 그대로 올린다 — 실행될 길 없는 "대기 중"으로 남기지 않는다', async () => {
    mockQueue.add.mockRejectedValueOnce(new Error('redis down'));
    await expect(queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' })).rejects.toThrow('redis down');
    const failed = ImageGenerationJob.transitionStatus.mock.calls.filter(([, to]) => to === 'failed');
    expect(failed).toHaveLength(1);
    expect(failed[0][2].error.code).toBe('INTERRUPTED');
    expect(failed[0][2].error.message).toMatch(/대기열에 넣지 못했습니다/);
  });

  test('실패로 바꾸는 것마저 실패해도 원래 오류를 올린다', async () => {
    mockQueue.add.mockRejectedValueOnce(new Error('redis down'));
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    await expect(queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' })).rejects.toThrow('redis down');
  });

  test('정상으로 넣었으면 상태를 건드리지 않는다', async () => {
    await queueService.addImageGenerationJob('user-1', 'b1b1b1b1b1b1b1b1b1b1b1b1', { prompt: 'p' });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });
});

describe('워커의 시작 승인 — 생성 전에 작업 기록에서 pending → processing 을 직접 잡는다 (#1333)', () => {
  const status = (value) => ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => (value === null ? null : { status: value }) }) });

  test('잡으면 시작한다 — 그 갱신이 돌려준 작업 문서를 함께 준다 (워커가 실행할 것을 읽는 문서다, #1422)', async () => {
    const started = claimedJob();
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(started);
    const start = await queueService.claimStart('job-1');
    expect(start).toEqual({ ok: true, job: started });
    expect(start.job).toBe(started);
    expect(ImageGenerationJob.transitionStatus).toHaveBeenCalledWith('job-1', 'processing');
    // 승인받은 뒤에 작업을 따로 다시 읽지 않는다
    expect(ImageGenerationJob.findById).not.toHaveBeenCalled();
  });

  test.each([
    ['취소됨', 'cancelled'], ['완료됨', 'completed'], ['실패함', 'failed'],
  ])('못 잡았고 지금 %s → 시작하지 않는다', async (_n, value) => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    status(value);
    await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: false });
  });

  test('못 잡았고 기록이 없다(지워짐) → 시작하지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    status(null);
    await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: false, reason: expect.stringMatching(/지워짐/) });
  });

  test('못 잡았는데 이미 processing → 다시 돌리지 않고 실패로 끝낸다 (하다 만 작업을 대기열이 다시 넘긴 것, #1338)', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'failed' });
    status('processing');
    await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: false });
    const [id, to, data] = ImageGenerationJob.transitionStatus.mock.calls[1];
    expect([id, to]).toEqual(['job-1', 'failed']);
    expect(data.error.code).toBe('INTERRUPTED');
    expect(data.error.message).toMatch(/두 번 하지 않도록/);
  });

  test('다시 넘겨진 작업은 생성 단계로 가지 않는다 — 같은 생성을 두 번 제출하지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null).mockResolvedValueOnce({ status: 'failed' });
    status('processing');
    const bull = { id: '7', data: { jobId: 'job-1' }, progress: jest.fn() };
    // 서버 정보가 없는데도 그 오류가 아니라 조용히 끝난다 = 생성 단계에 닿지 않았다
    await expect(queueService.processImageGeneration(bull)).resolves.toEqual({ cancelled: true });
  });

  test('못 잡았고 여전히 pending 으로 읽힌다 → 시작하지 않는다 (승인 없이 돌리지 않는다)', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    status('pending');
    await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: false });
  });

  test.each(['전이', '재조회'])('%s 가 던지면 그대로 던진다 — 확인하지 못한 작업을 돌리지 않는다', async (where) => {
    if (where === '전이') ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
    else {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      ImageGenerationJob.findById.mockReturnValue({ select: () => ({ lean: async () => { throw new Error('db down'); } }) });
    }
    await expect(queueService.claimStart('job-1')).rejects.toThrow('db down');
  });

  describe('실제 워커 함수', () => {
    const bull = (data = {}) => ({ id: '7', data: { jobId: 'job-1', ...data }, progress: jest.fn() });

    test('승인받지 못하면 생성 단계로 가지 않고 취소로 끝낸다 (실패로 던지지 않는다)', async () => {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      status('cancelled');
      await expect(queueService.processImageGeneration(bull())).resolves.toEqual({ cancelled: true });
    });

    test('지워진 작업도 생성 단계로 가지 않는다', async () => {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      status(null);
      await expect(queueService.processImageGeneration(bull())).resolves.toEqual({ cancelled: true });
    });

    test('승인 확인이 실패하면 생성하지 않고 작업을 실패로 끝낸다', async () => {
      ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('db down'));
      await expect(queueService.processImageGeneration(bull())).rejects.toThrow('db down');
    });

    test('승인받으면 생성 단계로 넘어간다 (여기서는 서버 정보가 없어 그 단계의 첫머리에서 실패한다)', async () => {
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(claimedJob());
      await expect(queueService.processImageGeneration(bull())).rejects.toThrow(/작업을 실행할 서버 정보를 찾을 수 없습니다/);
    });

    test('승인은 생성 단계보다 먼저다 — 승인 전에는 서버 종류조차 보지 않는다', async () => {
      // 서버 정보가 없는데도 그 오류가 아니라 취소로 끝난다 = 생성 단계에 닿지 않았다
      ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
      status('cancelled');
      const result = await queueService.processImageGeneration(bull());
      expect(result).toEqual({ cancelled: true });
    });

    test('삭제가 먼저 잡으면 워커는 시작하지 못하고, 워커가 먼저 잡으면 삭제는 거절된다 — 둘 중 하나만 이긴다', async () => {
      const { claimPendingForDeletion } = require('../services/jobDeletionService');
      const make = () => {
        const doc = { _id: 'job-1', status: 'pending' };
        ImageGenerationJob.transitionStatus.mockImplementation(async (id, to, data, opts) => {
          const from = opts?.from || (to === 'processing' ? ['pending'] : ['pending', 'processing']);
          if (!from.includes(doc.status)) return null;
          doc.status = to; return { ...doc };
        });
        const chain = { select: () => ({ lean: async () => ({ status: doc.status }) }), populate: () => chain, then: (res) => Promise.resolve({ ...doc }).then(res) };
        ImageGenerationJob.findById.mockReturnValue(chain);
        return doc;
      };

      let doc = make();   // 삭제가 먼저
      expect((await claimPendingForDeletion({ _id: 'job-1', status: 'pending' })).ok).toBe(true);
      await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: false });
      expect(doc.status).toBe('cancelled');

      doc = make();       // 워커가 먼저
      await expect(queueService.claimStart('job-1')).resolves.toMatchObject({ ok: true });
      expect(await claimPendingForDeletion({ _id: 'job-1', status: 'pending' })).toMatchObject({ ok: false, status: 400 });
      expect(doc.status).toBe('processing');
    });
  });
});
