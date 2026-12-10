/**
 * 작업 생성·재시도의 첨부 참조 검증 (#959).
 *
 * 첨부 칸의 값이 소유 확인을 거치는지, 그 확인이 첨부 메타데이터를 읽는 사전 검사보다
 * 먼저인지, 재시도로 우회되지 않는지를 라우트 단위로 고정한다.
 * 없어진 입력(작업 입력 최상위의 참조 이미지, #1422 · v5)은 생성 요청과 재시도가 안내와 함께 받지 않는다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  userHasWorkboardAccess: () => true,
  userHasProjectAccess: () => true,
  // 재시도는 작업 주인을 지금 읽어 판정한다 (#1452) — 계정 상태를 묻는 함수는 실물을 쓴다
  accountCanAct: jest.requireActual('../middleware/auth').accountCanAct,
}));
// 재시도의 판정이 읽는 작업 주인 (#1452). 연결 없는 실제 모델로 읽으면 기한까지 기다린다
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(async () => ({ _id: 'job-new', status: 'pending', progress: 0, createdAt: new Date() })),
  getQueueStats: jest.fn(),
  cancelQueueJob: jest.fn(),
  abortActiveJob: jest.fn(),
}));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn(), find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../services/videoAudioGuard', () => ({ findSilentVideoViolation: jest.fn(async () => null) }));
jest.mock('../services/imageOrientationGuard', () => ({ findOrientationViolation: jest.fn(async () => null) }));
jest.mock('../models/mediaModels', () => {
  const owners = {
    ['a'.repeat(24)]: '1a'.repeat(12), // 내 업로드
    ['c'.repeat(24)]: '2b'.repeat(12), // 남의 업로드
  };
  // 조회 조건(_id · 소유자 범위)을 실제로 따진다 — 확인은 읽는 쪽과 같은 조회(findOne)로 판정한다 (#1422)
  const model = {
    findById: (id) => ({ select: () => ({ lean: async () => (owners[id] ? { _id: id, userId: owners[id] } : null) }) }),
    findOne: async (query) => {
      const owner = owners[query._id];
      if (!owner) return null;
      if (query.userId && !query.userId.$in.includes(owner)) return null;
      return { _id: query._id, userId: owner, constructor: model };   // 문서는 자기가 나온 모델을 안다 (실제 문서처럼)
    },
    updateOne: jest.fn(async () => ({ matchedCount: 1, modifiedCount: 1 })),
  };
  const empty = { findById: () => ({ select: () => ({ lean: async () => null }) }), findOne: async () => null, updateOne: jest.fn() };
  return {
    UPLOADED_MEDIA_MODELS_BY_TYPE: { image: model, video: model, audio: model },
    GENERATED_MEDIA_MODELS_BY_TYPE: { image: empty, video: empty, audio: empty },
  };
});

const Workboard = require('../models/Workboard');
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { UPLOADED_MEDIA_MODELS_BY_TYPE, GENERATED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const { addImageGenerationJob } = require('../services/queueService');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { ANY_OWNER, AttachmentRefusedError, RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');

const MINE = 'a'.repeat(24);
const OTHERS = 'c'.repeat(24);
const USER_1 = '1a'.repeat(12);
const ADMIN_1 = '3c'.repeat(12);

const wb = {
  _id: 'b1b1b1b1b1b1b1b1b1b1b1b1',
  isActive: true,
  additionalInputFields: [{ name: 'start_image', label: '시작 이미지', type: 'image' }],
};
// 실행 판정은 서버를 붙여 읽는다 (#1431) — 판에 서버 문서가 없으면(식별자만 있거나 적지 않았으면) 켜진 서버를 붙여 준다
const withServer = (doc) => (doc && typeof doc.serverId !== 'object'
  ? { ...doc, serverId: { _id: doc.serverId || 'srv-1', isActive: true } }
  : doc);
const wbQuery = (doc) => ({
  populate: async () => withServer(doc),
  lean: async () => doc,
  then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
});
// 재시도의 판정이 지금 읽는 작업 주인 (#1452) — 켜져 있고 승인된 계정이다. 접근 그룹은 위의 접근 대역이 늘 통과시킨다
const ownerQuery = (id) => ({
  select: async () => ({ _id: id, isAdmin: false, groupIds: [], isActive: true, approvalStatus: 'approved' }),
});

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/jobs', require('../routes/jobs'));
  return app;
}

let app;
let logSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  mockCurrentUser = { _id: USER_1, isAdmin: false };
  Workboard.findById.mockImplementation(() => wbQuery(wb));
  User.findById.mockImplementation(ownerQuery);
});
afterEach(() => logSpy.mockRestore());

const generate = (body) => request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1', prompt: '고양이', ...body });

describe('POST /api/jobs/generate — 첨부 참조 (#959)', () => {
  test('남의 첨부 → 400, 작업을 만들지 않고 첨부 메타데이터 검사도 하지 않는다', async () => {
    const res = await generate({ additionalParams: { start_image: [{ imageId: OTHERS }] } });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('시작 이미지');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    expect(findSilentVideoViolation).not.toHaveBeenCalled();
  });

  test('없는 id 도 같은 메시지 — 존재 여부를 흘리지 않는다', async () => {
    const foreign = await generate({ additionalParams: { start_image: [OTHERS] } });
    const missing = await generate({ additionalParams: { start_image: ['d'.repeat(24)] } });
    expect(missing.status).toBe(400);
    expect(missing.body.message).toBe(foreign.body.message);
  });

  test('내 첨부 → 작업 생성', async () => {
    const res = await generate({ additionalParams: { start_image: [{ imageId: MINE }] } });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('admin 은 검증하지 않는다', async () => {
    mockCurrentUser = { _id: ADMIN_1, isAdmin: true };
    const res = await generate({ additionalParams: { start_image: [OTHERS] } });
    expect(res.status).toBe(201);
  });

  // #1422 — 소유 확인 · 첨부의 내용을 읽는 사전 검사 · 대기열이 서로 다른 범위를 쓰면, 한쪽이 막은 것을 다른 쪽이 읽는다
  test('소유 확인 · 사전 검사 · 대기열이 같은 허용 소유자를 받는다 — 요청자 한 사람', async () => {
    await generate({ additionalParams: { start_image: [{ imageId: MINE }] } });
    const owners = [USER_1];
    expect(findSilentVideoViolation.mock.calls[0][2]).toEqual(owners);
    expect(findOrientationViolation.mock.calls[0][2]).toEqual(owners);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: owners });
  });

  test("관리자의 요청은 세 곳 모두 가리지 않는 범위('any')를 받는다", async () => {
    mockCurrentUser = { _id: ADMIN_1, isAdmin: true };
    await generate({ additionalParams: { start_image: [OTHERS] } });
    expect(findSilentVideoViolation.mock.calls[0][2]).toBe(ANY_OWNER);
    expect(findOrientationViolation.mock.calls[0][2]).toBe(ANY_OWNER);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: ANY_OWNER });
  });

  // #1422 — 검사가 읽는 값과 대기열에 들어가는 값이 따로면, 검사한 것과 다른 것이 실행된다
  test('사전 검사가 받는 입력은 대기열에 넣는 그 객체다 — 요청 본문이 아니다', async () => {
    await generate({ additionalParams: { start_image: [{ imageId: MINE }] } });
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(findSilentVideoViolation.mock.calls[0][1]).toBe(queued);
    expect(findOrientationViolation.mock.calls[0][1]).toBe(queued);
  });

  // 본문 최상위의 임의 칸은 작업 입력에 실리지 않는다. 실리지 않는 값은 검사도 읽지 않는다 — 읽으면 실행되지 않을 값을 검사하게 된다
  test('본문 최상위에만 적은 첨부 값은 작업 입력에 없다 — 소유 확인 · 사전 검사가 읽지 않고, 대기열에도 실리지 않는다', async () => {
    const res = await generate({ start_image: [{ imageId: OTHERS }], use_audio: true });
    expect(res.status).toBe(201);
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(queued.start_image).toBeUndefined();
    expect(queued.use_audio).toBeUndefined();
    expect(queued.additionalParams).toEqual({});
    expect(findSilentVideoViolation.mock.calls[0][1].start_image).toBeUndefined();
    expect(findSilentVideoViolation.mock.calls[0][1].use_audio).toBeUndefined();
  });

  test('같은 값을 additionalParams 로 보내면 소유 확인에 걸린다', async () => {
    const res = await generate({ additionalParams: { start_image: [{ imageId: OTHERS }] } });
    expect(res.status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('요청 본문에 허용 소유자를 적어 보내도 쓰이지 않는다', async () => {
    const res = await generate({ attachmentOwnerIds: ANY_OWNER, additionalParams: { start_image: [OTHERS], attachmentOwnerIds: ANY_OWNER } });
    expect(res.status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 확인을 지난 뒤 대기열에 넣는 자리에서 거절될 수 있다 (그 사이에 첨부가 지워진 경우 등) — 같은 검증 실패로 돌려준다
  test('대기열에 넣는 자리의 첨부 거절 → 400, 확인에서 걸렸을 때와 같은 문구', async () => {
    addImageGenerationJob.mockRejectedValueOnce(new AttachmentRefusedError([{ label: '시작 이미지', reason: 'not_found' }]));
    const atQueue = await generate({ additionalParams: { start_image: [{ imageId: MINE }] } });
    const atCheck = await generate({ additionalParams: { start_image: [{ imageId: OTHERS }] } });
    expect(atQueue.status).toBe(400);
    expect(atQueue.body.message).toBe(atCheck.body.message);
    expect(atQueue.body.message).toBe('쓸 수 없는 첨부가 있습니다: 시작 이미지 — 내가 올리거나 만든 미디어만 첨부할 수 있습니다');
  });
});

// 필수 첨부 검사는 **작업으로 만들 입력**에서, 읽는 쪽이 쓰는 함수로 "id 가 나오는가"를 본다 (#1422).
// 값이 있기만 하면 통과시키면 읽을 것이 없는 채로 실행된다
describe('POST /api/jobs/generate — 필수 첨부 (#758 · #1422)', () => {
  const required = { ...wb, additionalInputFields: [{ name: 'start_image', label: '시작 이미지', type: 'image', required: true }] };
  beforeEach(() => { Workboard.findById.mockImplementation(() => wbQuery(required)); });

  test.each([
    ['안 보냄', {}],
    ['빈 배열', { additionalParams: { start_image: [] } }],
    ['빈 항목', { additionalParams: { start_image: [null] } }],
    ['id 없는 객체', { additionalParams: { start_image: [{}] } }],
    ['id 가 빈 객체', { additionalParams: { start_image: [{ imageId: '' }] } }],
    ['주소만 든 객체', { additionalParams: { start_image: [{ image: { url: '/uploads/reference/x.png' } }] } }],
    ['다른 종류의 칸 이름', { additionalParams: { start_image: [{ videoId: MINE }] } }],
    ['참', { additionalParams: { start_image: true } }],
    ['수', { additionalParams: { start_image: 7 } }],
    // 본문 최상위의 임의 칸은 작업 입력에 실리지 않는다 — 실리지 않는 값으로 필수를 채울 수 없다
    ['본문 최상위에만', { start_image: [{ imageId: MINE }] }],
  ])('%s → 400 필수 첨부 누락, 작업을 만들지 않는다', async (name, body) => {
    const res = await generate(body);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('필수 첨부가 누락되었습니다: 시작 이미지');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test.each([
    ['객체 배열', [{ imageId: MINE }]],
    ['객체 하나', { imageId: MINE }],
    ['글', MINE],
  ])('내 미디어를 %s 로 → 생성', async (name, value) => {
    const res = await generate({ additionalParams: { start_image: value } });
    expect(res.status).toBe(201);
    // 필수 검사가 본 그 값이 작업 입력으로 간다
    expect(addImageGenerationJob.mock.calls[0][2].additionalParams.start_image).toEqual(value);
  });

  // 판의 칸 이름이 작업 입력의 최상위 칸과 같으면 그 값은 작업 입력에 실리고 워커가 읽는다 — 필수 검사 · 소유 확인도 같은 값을 읽는다
  test('필수 칸 이름이 작업 입력의 최상위 칸(stylePreset)과 같으면 그 값으로 채운다 — 소유 확인도 그 값을 본다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, additionalInputFields: [{ name: 'stylePreset', label: '스타일 이미지', type: 'image', required: true }] }));
    expect((await generate({})).body.message).toBe('필수 첨부가 누락되었습니다: 스타일 이미지');
    const theirs = await generate({ stylePreset: [{ imageId: OTHERS }] });
    expect(theirs.status).toBe(400);
    expect(theirs.body.message).toContain('쓸 수 없는 첨부가 있습니다: 스타일 이미지');
    const mine = await generate({ stylePreset: [{ imageId: MINE }] });
    expect(mine.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(addImageGenerationJob.mock.calls[0][2].stylePreset).toEqual([{ imageId: MINE }]);
  });

  // 이름이 없어진 입력과 같은 판의 칸은 여느 칸과 같다 — additionalParams 로 온 값으로만 채워진다
  test('필수 칸의 이름이 referenceImages 이면 additionalParams 의 값으로 채운다 — 최상위로 보낸 값은 안내와 함께 받지 않는다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, additionalInputFields: [{ name: 'referenceImages', label: '참조 이미지', type: 'image', required: true }] }));
    expect((await generate({})).body.message).toBe('필수 첨부가 누락되었습니다: 참조 이미지');
    const top = await generate({ referenceImages: [{ imageId: MINE }] });
    expect(top.status).toBe(400);
    expect(top.body.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    const theirs = await generate({ additionalParams: { referenceImages: [{ imageId: OTHERS }] } });
    expect(theirs.status).toBe(400);
    expect(theirs.body.message).toContain('쓸 수 없는 첨부가 있습니다: 참조 이미지');
    const res = await generate({ additionalParams: { referenceImages: [{ imageId: MINE }] } });
    expect(res.status).toBe(201);
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(queued.additionalParams.referenceImages).toEqual([{ imageId: MINE }]);
    expect('referenceImages' in queued).toBe(false);
  });
});

// #1422 (v5) — 작업 입력 최상위의 참조 이미지 칸은 없앤 입력이다. 값이 실린 요청은 받지 않고, 대신 쓸 자리를 알린다
describe('POST /api/jobs/generate — 없어진 입력(최상위 참조 이미지)', () => {
  const uploaded = UPLOADED_MEDIA_MODELS_BY_TYPE.image;

  test.each([
    ['내 이미지', [{ imageId: MINE }]],
    ['남의 이미지', [{ imageId: OTHERS }]],
    ['없는 이미지', [{ imageId: 'd'.repeat(24) }]],
    ['id 없는 항목이 섞인 목록', [null, {}, { imageId: MINE }, { id: OTHERS }]],
    ['객체 하나', { imageId: MINE }],
    ['빈 글', ''],
  ])('값이 실린 요청(%s) → 400 과 안내. 누구의 이미지인지에 따라 답이 달라지지 않는다', async (name, referenceImages) => {
    for (const user of [{ _id: USER_1, isAdmin: false }, { _id: ADMIN_1, isAdmin: true }]) {
      mockCurrentUser = user;
      const res = await generate({ referenceImages });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    }
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    expect(findSilentVideoViolation).not.toHaveBeenCalled();
    expect(uploaded.updateOne).not.toHaveBeenCalled();
  });

  test.each([
    ['칸이 없다', {}],
    ['null', { referenceImages: null }],
    ['빈 목록 (옛 화면이 보내는 값)', { referenceImages: [] }],
  ])('받는 값(%s) → 생성. 대기열에 넘기는 입력에 그 칸이 없다', async (name, extra) => {
    const res = await generate({ ...extra, additionalParams: { start_image: [{ imageId: MINE }] } });
    expect(res.status).toBe(201);
    expect('referenceImages' in addImageGenerationJob.mock.calls[0][2]).toBe(false);
  });

  // 새 작업은 업로드 이미지에 "이 작업이 참조함" 기록을 적지 않는다 — 미디어 문서를 고쳐 쓰는 호출이 없다
  test('작업을 만들어도 미디어 문서를 고쳐 쓰지 않는다', async () => {
    for (const user of [{ _id: USER_1, isAdmin: false }, { _id: ADMIN_1, isAdmin: true }]) {
      mockCurrentUser = user;
      expect((await generate({ additionalParams: { start_image: [{ imageId: MINE }] } })).status).toBe(201);
    }
    expect(uploaded.updateOne).not.toHaveBeenCalled();
    expect(GENERATED_MEDIA_MODELS_BY_TYPE.image.updateOne).not.toHaveBeenCalled();
  });
});

describe('POST /api/jobs/:id/retry — 첨부 참조 (#959)', () => {
  const failedJob = (inputData) => ({
    _id: 'job-1',
    userId: USER_1,
    workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1',
    status: 'failed',
    inputData,
    canRetry: () => true,
    incrementRetry: jest.fn(async () => {}),
  });

  // #1422 (v5) — 없어진 입력에 값이 적힌 옛 작업. 그 값을 모델에 보내던 자리가 없어져, 다시 돌리면 이미지가 빠진 다른 결과가 나온다
  describe('없어진 입력(최상위 참조 이미지)에 값이 적힌 옛 작업', () => {
    test.each([
      ['작업 주인이', { _id: USER_1, isAdmin: false }],
      ['관리자가', { _id: ADMIN_1, isAdmin: true }],
    ])('%s 눌러도 400 과 안내 — 재시도 횟수를 쓰지 않고, 판을 읽지 않고, 대기열에 넣지 않는다', async (name, user) => {
      mockCurrentUser = user;
      const job = failedJob({ prompt: 'x', referenceImages: [{ imageId: MINE }], additionalParams: { start_image: [MINE] } });
      ImageGenerationJob.findById.mockResolvedValue(job);
      Workboard.findById.mockClear();
      const res = await request(app).post('/api/jobs/job-1/retry');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
      expect(job.incrementRetry).not.toHaveBeenCalled();
      expect(Workboard.findById).not.toHaveBeenCalled();
      // 판정이 읽는 작업 주인도 읽지 않는다 (#1452) — 없어진 입력의 판정이 먼저다
      expect(User.findById).not.toHaveBeenCalled();
      expect(addImageGenerationJob).not.toHaveBeenCalled();
    });

    test.each([
      ['남의 이미지가 적혀 있다', [{ imageId: OTHERS }]],
      ['읽을 id 가 없는 목록', [{}]],
    ])('%s → 같은 안내다 (첨부 거절 문구가 아니다)', async (name, referenceImages) => {
      const job = failedJob({ prompt: 'x', referenceImages });
      ImageGenerationJob.findById.mockResolvedValue(job);
      const res = await request(app).post('/api/jobs/job-1/retry');
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
      expect(job.incrementRetry).not.toHaveBeenCalled();
    });

    test.each([
      ['칸이 없다', {}],
      ['빈 목록 (여느 작업에 저장된 값)', { referenceImages: [] }],
      ['null', { referenceImages: null }],
    ])('받는 값(%s)이 저장된 작업 → 재시도한다. 횟수를 한 번 쓴다', async (name, extra) => {
      const job = failedJob({ prompt: 'x', ...extra, additionalParams: { start_image: [MINE] } });
      ImageGenerationJob.findById.mockResolvedValue(job);
      const res = await request(app).post('/api/jobs/job-1/retry');
      expect(res.status).toBe(200);
      expect(job.incrementRetry).toHaveBeenCalledTimes(1);
      expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
      // 저장된 입력을 그대로 넘긴다
      expect(addImageGenerationJob.mock.calls[0][2]).toBe(job.inputData);
    });

    test('없는 작업 · 남의 작업에는 그 답이 먼저다 — 안내를 내지 않는다', async () => {
      ImageGenerationJob.findById.mockResolvedValue(null);
      const none = await request(app).post('/api/jobs/job-1/retry');
      expect([none.status, none.body.message]).toEqual([404, 'Job not found']);

      const job = failedJob({ prompt: 'x', referenceImages: [{ imageId: MINE }] });
      ImageGenerationJob.findById.mockResolvedValue(job);
      mockCurrentUser = { _id: '2b'.repeat(12), isAdmin: false };
      const others = await request(app).post('/api/jobs/job-1/retry');
      expect([others.status, others.body.message]).toEqual([403, 'Access denied']);
      expect(job.incrementRetry).not.toHaveBeenCalled();
      expect(addImageGenerationJob).not.toHaveBeenCalled();
    });

    test('재시도할 수 없는 작업(실패가 아니다 · 횟수를 다 썼다)에는 그 사유가 먼저다', async () => {
      const done = { ...failedJob({ prompt: 'x', referenceImages: [{ imageId: MINE }] }), status: 'completed' };
      ImageGenerationJob.findById.mockResolvedValue(done);
      expect((await request(app).post('/api/jobs/job-1/retry')).body.message).toBe('Only failed jobs can be retried');
      const spent = { ...failedJob({ prompt: 'x', referenceImages: [{ imageId: MINE }] }), canRetry: () => false };
      ImageGenerationJob.findById.mockResolvedValue(spent);
      expect((await request(app).post('/api/jobs/job-1/retry')).body.message).toBe('Maximum retry attempts reached');
    });
  });

  test('저장된 입력에 남의 첨부가 있으면 재시도로도 통과하지 않는다', async () => {
    const job = failedJob({ prompt: 'x', additionalParams: { start_image: [OTHERS] } });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(400);
    expect(job.incrementRetry).not.toHaveBeenCalled();
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('작업 주인의 첨부면 재시도 — admin 이 남의 작업을 재시도해도 주인 기준', async () => {
    mockCurrentUser = { _id: ADMIN_1, isAdmin: true };
    const job = failedJob({ prompt: 'x', additionalParams: { start_image: [MINE] } });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(200);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  // #1422 — 재시도가 쓸 수 있는 첨부는 누가 누르든 작업 주인 한 사람의 것이다. 확인 · 사전 검사 · 대기열이 같은 값을 받는다
  test.each([
    ['작업 주인이', { _id: USER_1, isAdmin: false }],
    ['관리자가', { _id: ADMIN_1, isAdmin: true }],
  ])('%s 재시도해도 허용 소유자는 작업 주인 — 세 곳 모두', async (name, user) => {
    mockCurrentUser = user;
    ImageGenerationJob.findById.mockResolvedValue(failedJob({ prompt: 'x', additionalParams: { start_image: [MINE] } }));
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(200);
    const owners = [USER_1];
    expect(findSilentVideoViolation.mock.calls[0][2]).toEqual(owners);
    expect(findOrientationViolation.mock.calls[0][2]).toEqual(owners);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: owners });
  });

  test('관리자가 눌러도 남의 첨부가 든 재시도는 통과하지 않는다', async () => {
    mockCurrentUser = { _id: ADMIN_1, isAdmin: true };
    const job = failedJob({ prompt: 'x', additionalParams: { start_image: [OTHERS] } });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });
});

// 입력에 적힌 첨부 id 는 요청이 적어 보낸 값이다. 그 id 로 미디어 문서를 붙여 응답하면, 그 미디어를 볼 수 있는 사람인지 따지지 않고 내주게 된다
describe('GET /api/jobs/:id — 입력의 첨부 id 로 미디어 문서를 붙이지 않는다 (#1422)', () => {
  const detail = (job) => {
    const paths = [];
    const query = {
      populate(path) { paths.push(typeof path === 'string' ? path : path.path); return query; },
      then: (resolve, reject) => Promise.resolve(job).then(resolve, reject),
    };
    ImageGenerationJob.findById.mockReturnValue(query);
    return paths;
  };

  // 작업판은 조회에서 붙여 읽지 않는다 — 싣는 줄에서 요청한 사람의 판정으로 붙인다 (#1437, attachedBoardsRoutes.test.js)
  test('조회에서 붙여 읽는 것은 결과물뿐이다', async () => {
    const paths = detail({ _id: 'job-1', userId: USER_1, inputData: { referenceImages: [{ imageId: OTHERS }] } });
    const res = await request(app).get('/api/jobs/job-1');
    expect(res.status).toBe(200);
    expect(paths.sort()).toEqual(['resultAudios', 'resultImages', 'resultVideos']);
    expect(paths.filter((path) => path.startsWith('inputData'))).toEqual([]);
    // 옛 작업의 참조 이미지 칸은 저장된 그대로(id) 나간다
    expect(res.body.job.inputData.referenceImages).toEqual([{ imageId: OTHERS }]);
  });
});

describe('POST /api/jobs/generate — 텍스트 작업판 (#1015)', () => {
  test('작업을 만들지 않고 바로 400, generate-prompt 를 안내한다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, outputFormat: 'text' }));
    const res = await generate({});
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('/api/jobs/generate-prompt');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });
});

describe('POST /api/jobs/generate — 프롬프트를 쓰지 않는 판 (#1035)', () => {
  test('워크플로가 {{##prompt##}} 를 쓰지 않는 ComfyUI 판은 프롬프트 없이 생성된다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, workflowData: JSON.stringify({ 1: { class_type: 'LoadVideo', inputs: {} } }) }));
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1' });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('프롬프트를 쓰는 판은 여전히 프롬프트가 필수', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, workflowData: '{"1":{"inputs":{"text":"{{##prompt##}}"}}}' }));
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1' });
    expect(res.status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('워크플로가 없는 API 판(OpenAI·Gemini)도 프롬프트 필수', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, workflowData: '' }));
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1' });
    expect(res.status).toBe(400);
  });
});
