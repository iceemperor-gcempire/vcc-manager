/**
 * 판의 모델 폴더 밖 베이스 모델은 실행·재시도에서 막는다 (#1086).
 *
 * API·MCP 는 모델 선택 목록을 거치지 않는다. 막을 때는 작업을 만들지 않고, 메시지에 허용 폴더를 적는다.
 * 하네스는 jobsAttachmentOwnership.test.js 와 같다.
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
    ['a'.repeat(24)]: 'user-1', // 내 업로드
    ['c'.repeat(24)]: 'user-2', // 남의 업로드
  };
  const model = {
    findById: (id) => ({ select: () => ({ lean: async () => (owners[id] ? { _id: id, userId: owners[id] } : null) }) }),
  };
  const empty = { findById: () => ({ select: () => ({ lean: async () => null }) }) };
  return {
    UPLOADED_MEDIA_MODELS_BY_TYPE: { image: model, video: model, audio: model },
    GENERATED_MEDIA_MODELS_BY_TYPE: { image: empty, video: empty, audio: empty },
  };
});

const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { addImageGenerationJob } = require('../services/queueService');

const wb = {
  _id: 'wb-1',
  isActive: true,
  outputFormat: 'image',
  allowedModelFolders: ['qwen/'],
  additionalInputFields: [{ name: 'base_model', label: '베이스 모델', type: 'baseModel', required: true }],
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
  mockCurrentUser = { _id: 'user-1', isAdmin: false };
  Workboard.findById.mockImplementation(() => wbQuery(wb));
});
afterEach(() => logSpy.mockRestore());

const generate = (body) => request(app).post('/api/jobs/generate').send({ workboardId: 'wb-1', prompt: '고양이', ...body });

describe('POST /api/jobs/generate — 모델 폴더 (#1086)', () => {
  test('폴더 밖 모델 → 400, 허용 폴더를 알려 주고 작업을 만들지 않는다', async () => {
    const res = await generate({ additionalParams: { base_model: 'Z-Image\\z_image_turbo_bf16.safetensors' } });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('qwen/');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('폴더 안 모델 → 작업을 만든다 (Windows 경로)', async () => {
    const res = await generate({ additionalParams: { base_model: 'qwen\\qwen_image_2.1_int8_convrot.safetensors' } });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('폴더 제한이 없는 판은 예전과 같다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, allowedModelFolders: [] }));
    const res = await generate({ additionalParams: { base_model: 'Z-Image\\z.safetensors' } });
    expect(res.status).toBe(201);
  });
});

// 모델 이름은 이 파일이 이미 쓰는 것만 쓴다 (새 이름은 넣지 않는다)
describe('POST /api/jobs/generate — 모델 노출 목록 (#1261)', () => {
  const listed = { ...wb, allowedModelFolders: [], modelExposurePolicy: 'whitelist', modelWhitelist: ['qwen\\ok.safetensors', 'qwen\\picked.safetensors'] };
  const use = (doc) => Workboard.findById.mockImplementation(() => wbQuery(doc));

  test('목록에 없는 모델 → 400 이고 작업을 만들지 않는다', async () => {
    use(listed);
    const res = await generate({ additionalParams: { base_model: 'qwen\\field.safetensors' } });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('정해 둔 모델만');
    expect(res.body.message).toContain('qwen\\field.safetensors');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('목록에 있는 모델 → 작업을 만든다', async () => {
    use(listed);
    const res = await generate({ additionalParams: { base_model: 'qwen\\picked.safetensors' } });
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('경로 구분자 · 대소문자만 다른 것은 같은 모델로 본다', async () => {
    use(listed);
    expect((await generate({ additionalParams: { base_model: 'QWEN/Ok.safetensors' } })).status).toBe(201);
  });

  test('top-level aiModel 로 보내도 같은 판정이다', async () => {
    use(listed);
    expect((await generate({ aiModel: 'qwen\\field.safetensors', additionalParams: {} })).status).toBe(400);
    expect((await generate({ aiModel: { key: 'q', value: 'qwen\\ok.safetensors' }, additionalParams: {} })).status).toBe(201);
  });

  test('목록이 비어 있으면 어떤 모델도 통과하지 못한다 (선택 목록도 0개를 보여 준다)', async () => {
    use({ ...listed, modelWhitelist: [] });
    expect((await generate({ additionalParams: { base_model: 'qwen\\ok.safetensors' } })).status).toBe(400);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('정책이 full 이면 목록이 남아 있어도 거르지 않는다', async () => {
    use({ ...listed, modelExposurePolicy: 'full' });
    expect((await generate({ additionalParams: { base_model: 'qwen\\field.safetensors' } })).status).toBe(201);
  });

  test('폴더 제한과 목록이 함께 있으면 둘 다 통과해야 한다', async () => {
    use({ ...listed, allowedModelFolders: ['qwen/'], modelWhitelist: ['qwen\\ok.safetensors', 'Z-Image\\z.safetensors'] });
    const outOfFolder = await generate({ additionalParams: { base_model: 'Z-Image\\z.safetensors' } });   // 목록에는 있지만 폴더 밖
    expect(outOfFolder.status).toBe(400);
    expect(outOfFolder.body.message).toContain('qwen/');
    const notListed = await generate({ additionalParams: { base_model: 'qwen\\field.safetensors' } });    // 폴더 안이지만 목록 밖
    expect(notListed.status).toBe(400);
    expect(notListed.body.message).toContain('정해 둔 모델만');
    expect((await generate({ additionalParams: { base_model: 'qwen\\ok.safetensors' } })).status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('베이스 모델 칸이 없는 판은 목록 정책이 있어도 거르지 않는다', async () => {
    use({ ...listed, additionalInputFields: [] });
    expect((await generate({ additionalParams: {} })).status).toBe(201);
  });
});

describe('findModelWhitelistViolation — 판정만', () => {
  const { findModelWhitelistViolation, findModelFolderViolation } = require('../services/modelFolderGuard');
  const board = (over = {}) => ({ modelExposurePolicy: 'whitelist', modelWhitelist: ['qwen\\ok.safetensors'], additionalInputFields: [{ name: 'base_model', type: 'baseModel' }], ...over });

  test('목록에 있으면 null, 없으면 사유', () => {
    expect(findModelWhitelistViolation(board(), 'qwen\\ok.safetensors')).toBeNull();
    expect(findModelWhitelistViolation(board(), 'qwen\\field.safetensors')).toMatch(/정해 둔 모델만/);
  });

  test('이름의 일부만 같은 것은 통과하지 못한다 (정확히 같은 파일이어야 한다)', () => {
    expect(findModelWhitelistViolation(board(), 'ok.safetensors')).not.toBeNull();
    expect(findModelWhitelistViolation(board(), 'qwen\\ok.safetensors.bak')).not.toBeNull();
    expect(findModelWhitelistViolation(board(), 'other\\qwen\\ok.safetensors')).not.toBeNull();
  });

  test.each([undefined, null, 'full', 'WHITELIST', ''])('정책이 %p 면 거르지 않는다', (policy) => {
    expect(findModelWhitelistViolation(board({ modelExposurePolicy: policy }), 'qwen\\field.safetensors')).toBeNull();
  });

  test.each([undefined, null, 'qwen\\ok.safetensors', {}])('목록 값이 배열이 아니면(%p) 빈 목록으로 본다 — 통과시키지 않는다', (list) => {
    expect(findModelWhitelistViolation(board({ modelWhitelist: list }), 'qwen\\ok.safetensors')).not.toBeNull();
  });

  test('모델 값이 비어 있으면 여기서 막지 않는다 — 필수값 검사가 막는다', () => {
    expect(findModelFolderViolation(board(), {})).toBeNull();
    expect(findModelFolderViolation(board(), { additionalParams: { base_model: '' } })).toBeNull();
  });

  test('작업판이 없으면 null', () => {
    expect(findModelFolderViolation(null, {})).toBeNull();
    expect(findModelWhitelistViolation(undefined, 'x')).toBeNull();
  });
});

describe('POST /api/jobs/generate — top-level aiModel·imageSize (#1174)', () => {
  const recorded = () => addImageGenerationJob.mock.calls[0][2];

  test('top-level aiModel 이 폴더 밖이면 400', async () => {
    const res = await generate({ aiModel: 'Z-Image\\z.safetensors', additionalParams: {} });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Z-Image');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('top-level aiModel 만 보내면 그 모델을 기록한다', async () => {
    const res = await generate({ aiModel: { key: 'q', value: 'qwen\\picked.safetensors' }, additionalParams: {} });
    expect(res.status).toBe(201);
    expect(recorded().aiModel).toEqual({ key: 'q', value: 'qwen\\picked.safetensors' });
  });

  test('칸 값과 함께 오면 칸 값을 검사하고 기록한다 — 실행하는 모델과 같게', async () => {
    const res = await generate({
      aiModel: 'Z-Image\\z.safetensors',
      imageSize: '1344x768',
      additionalParams: { base_model: 'qwen\\field.safetensors', image_size: '768x1344' },
    });
    expect(res.status).toBe(201);
    expect(recorded().aiModel).toBe('qwen\\field.safetensors');
    expect(recorded().imageSize).toBe('768x1344');
  });

  test('top-level imageSize 만 보내면 그 크기를 기록한다', async () => {
    const res = await generate({ imageSize: '1344x768', additionalParams: { base_model: 'qwen\\ok.safetensors' } });
    expect(res.status).toBe(201);
    expect(recorded().imageSize).toBe('1344x768');
  });
});

describe('POST /api/jobs/:id/retry — 모델 폴더 (#1086)', () => {
  const failedJob = (inputData) => ({
    _id: 'job-1',
    userId: 'user-1',
    workboardId: 'wb-1',
    status: 'failed',
    inputData,
    canRetry: () => true,
    incrementRetry: jest.fn(async () => {}),
  });

  test('나중에 생긴 폴더 제한 밖의 예전 작업은 재시도로도 통과하지 않는다', async () => {
    const job = failedJob({ prompt: 'x', aiModel: 'Z-Image\\z.safetensors', additionalParams: { base_model: 'Z-Image\\z.safetensors' } });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('qwen/');
    expect(job.incrementRetry).not.toHaveBeenCalled();
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('폴더 안이면 재시도한다', async () => {
    const job = failedJob({ prompt: 'x', additionalParams: { base_model: 'qwen\\ok.safetensors' } });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(200);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });
});
