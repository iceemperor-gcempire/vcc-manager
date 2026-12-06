/**
 * 작업 생성·재시도의 첨부 참조 검증 (#959).
 *
 * 첨부 필드와 참조 이미지가 모두 같은 검증을 거치는지, 첨부 메타데이터를 읽는 사전 검사보다
 * 먼저인지, 재시도로 우회되지 않는지를 라우트 단위로 고정한다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  userHasWorkboardAccess: () => true,
  userHasProjectAccess: () => true,
}));
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(async () => ({ _id: 'job-new', status: 'pending', progress: 0, createdAt: new Date() })),
  getQueueStats: jest.fn(),
  cancelQueueJob: jest.fn(),
  abortActiveJob: jest.fn(),
}));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn(), find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/UploadedImage', () => ({ findById: jest.fn(), findByIdAndUpdate: jest.fn() }));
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
      return { _id: query._id, userId: owner };
    },
  };
  const empty = { findById: () => ({ select: () => ({ lean: async () => null }) }), findOne: async () => null };
  return {
    UPLOADED_MEDIA_MODELS_BY_TYPE: { image: model, video: model, audio: model },
    GENERATED_MEDIA_MODELS_BY_TYPE: { image: empty, video: empty, audio: empty },
  };
});

const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const UploadedImage = require('../models/UploadedImage');
const { addImageGenerationJob } = require('../services/queueService');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { ANY_OWNER, AttachmentRefusedError } = require('../services/attachmentOwnership');

const MINE = 'a'.repeat(24);
const OTHERS = 'c'.repeat(24);
const USER_1 = '1a'.repeat(12);
const ADMIN_1 = '3c'.repeat(12);

const wb = {
  _id: 'wb-1',
  isActive: true,
  additionalInputFields: [{ name: 'start_image', label: '시작 이미지', type: 'image' }],
};
const wbQuery = (doc) => ({ lean: async () => doc, then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject) });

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
});
afterEach(() => logSpy.mockRestore());

const generate = (body) => request(app).post('/api/jobs/generate').send({ workboardId: 'wb-1', prompt: '고양이', ...body });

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

  test('참조 이미지도 같은 검증을 거친다', async () => {
    const res = await generate({ referenceImages: [{ imageId: OTHERS }] });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('참조 이미지');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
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

// 필수 첨부 검사는 **대기열에 들어갈 입력**에서, 읽는 쪽이 쓰는 함수로 "id 가 나오는가"를 본다 (#1422).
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

  test('필수 칸이 참조 이미지 칸(referenceImages)이면 최상위 참조 이미지로 채운다 — 그 값은 작업 입력에 실린다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, additionalInputFields: [{ name: 'referenceImages', label: '참조 이미지', type: 'image', required: true }] }));
    expect((await generate({})).status).toBe(400);
    const res = await generate({ referenceImages: [{ imageId: MINE }] });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob.mock.calls[0][2].referenceImages).toEqual([{ imageId: MINE }]);
  });
});

describe('POST /api/jobs/generate — 참조 이미지에 참조 기록 남기기', () => {
  test('id 가 있는 항목만 적는다 — 빈 항목 · id 없는 항목이 섞여도 작업을 만든 뒤에 실패하지 않는다', async () => {
    mockCurrentUser = { _id: ADMIN_1, isAdmin: true };   // 관리자는 확인을 거치지 않아 이런 입력이 여기까지 온다
    const res = await generate({ referenceImages: [null, {}, { imageId: MINE }, { id: OTHERS }, OTHERS] });
    expect(res.status).toBe(201);
    expect(UploadedImage.findByIdAndUpdate.mock.calls.map((call) => call[0])).toEqual([MINE]);
  });
});

describe('POST /api/jobs/:id/retry — 첨부 참조 (#959)', () => {
  const failedJob = (inputData) => ({
    _id: 'job-1',
    userId: USER_1,
    workboardId: 'wb-1',
    status: 'failed',
    inputData,
    canRetry: () => true,
    incrementRetry: jest.fn(async () => {}),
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

  test('붙이는 것은 작업판 이름과 결과물뿐이다', async () => {
    const paths = detail({ _id: 'job-1', userId: USER_1, inputData: { referenceImages: [{ imageId: OTHERS }] } });
    const res = await request(app).get('/api/jobs/job-1');
    expect(res.status).toBe(200);
    expect(paths.sort()).toEqual(['resultAudios', 'resultImages', 'resultVideos', 'workboardId']);
    expect(paths.filter((path) => path.startsWith('inputData'))).toEqual([]);
    // 참조 이미지는 저장된 그대로(id) 나간다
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
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'wb-1' });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('프롬프트를 쓰는 판은 여전히 프롬프트가 필수', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, workflowData: '{"1":{"inputs":{"text":"{{##prompt##}}"}}}' }));
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'wb-1' });
    expect(res.status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('워크플로가 없는 API 판(OpenAI·Gemini)도 프롬프트 필수', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, workflowData: '' }));
    const res = await request(app).post('/api/jobs/generate').send({ workboardId: 'wb-1' });
    expect(res.status).toBe(400);
  });
});
