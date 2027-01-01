/**
 * 판의 LoRA 폴더 밖 LoRA 태그는 실행·재시도에서 막는다 (#1099).
 *
 * 프롬프트에 태그를 직접 적거나 API·MCP 로 부르면 LoRA 선택 목록을 거치지 않는다. 막을 때는 작업을
 * 만들지 않고, 메시지에 허용 폴더를 적는다. 하네스는 jobsModelFolders.test.js 와 같다.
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
jest.mock('../models/ServerLoraCache', () => ({ findOne: jest.fn() }));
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
const User = require('../models/User');
const ServerLoraCache = require('../models/ServerLoraCache');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { addImageGenerationJob } = require('../services/queueService');

const wb = {
  _id: 'b1b1b1b1b1b1b1b1b1b1b1b1',
  isActive: true,
  outputFormat: 'image',
  serverId: 'srv-1',
  allowedLoraFolders: ['style/openmoss/'],
  additionalInputFields: [],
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
const LORAS = [
  'style\\ZImage\\AnimeLora3.safetensors',
  'style\\openmoss\\MOSS-Image-Anime-LoRA-ComfyUI.safetensors',
];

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
  User.findById.mockImplementation(ownerQuery);
  ServerLoraCache.findOne.mockReturnValue({
    select: () => ({ lean: async () => ({ loraModels: LORAS.map((filename) => ({ filename })) }) }),
  });
});
afterEach(() => logSpy.mockRestore());

const generate = (prompt) => request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1', prompt });

describe('POST /api/jobs/generate — LoRA 폴더 (#1099)', () => {
  test('폴더 밖 LoRA 태그 → 400, 허용 폴더를 알려 주고 작업을 만들지 않는다', async () => {
    const res = await generate('anime girl <lora:AnimeLora3:1>');
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('style/openmoss/');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('폴더 안 LoRA 태그 → 작업을 만든다', async () => {
    const res = await generate('anime girl <lora:MOSS-Image-Anime-LoRA-ComfyUI:1>');
    expect(res.status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('폴더 제한이 없는 판은 예전과 같다', async () => {
    Workboard.findById.mockImplementation(() => wbQuery({ ...wb, allowedLoraFolders: [] }));
    const res = await generate('anime girl <lora:AnimeLora3:1>');
    expect(res.status).toBe(201);
    expect(ServerLoraCache.findOne).not.toHaveBeenCalled();
  });
});

describe('POST /api/jobs/:id/retry — LoRA 폴더 (#1099)', () => {
  const failedJob = (inputData) => ({
    _id: 'job-1',
    userId: 'user-1',
    workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1',
    status: 'failed',
    inputData,
    canRetry: () => true,
    incrementRetry: jest.fn(async () => {}),
  });

  test('나중에 생긴 폴더 제한 밖의 예전 작업은 재시도로도 통과하지 않는다', async () => {
    const job = failedJob({ prompt: 'x <lora:AnimeLora3:1>' });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('style/openmoss/');
    expect(job.incrementRetry).not.toHaveBeenCalled();
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('폴더 안이면 재시도한다', async () => {
    const job = failedJob({ prompt: 'x <lora:MOSS-Image-Anime-LoRA-ComfyUI:1>' });
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-1/retry');
    expect(res.status).toBe(200);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });
});

describe('LoRA 선택 칸 값 — 폴더 (#1157)', () => {
  const styleField = { name: 'style_lora', label: '스타일 LoRA', type: 'lora' };
  const fieldWb = { ...wb, allowedLoraFolders: ['style/minimax/fl2va/'], additionalInputFields: [styleField] };
  const REF = 'style\\Minimax\\ref2va\\Mystic-ref2va.safetensors';
  const FL = 'style\\Minimax\\fl2va\\Mystic.safetensors';
  beforeEach(() => { Workboard.findById.mockImplementation(() => wbQuery(fieldWb)); });

  const generateWith = (style_lora) => request(app).post('/api/jobs/generate')
    .send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1', prompt: 'x', additionalParams: { style_lora } });

  test('폴더 밖 칸 값 → 400, 작업을 만들지 않는다', async () => {
    const res = await generateWith(REF);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('스타일 LoRA');
    expect(res.body.message).toContain('style/minimax/fl2va/');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('폴더 안 칸 값·빈 칸 → 작업을 만든다', async () => {
    expect((await generateWith(FL)).status).toBe(201);
    expect((await generateWith('')).status).toBe(201);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(2);
  });

  test('나중에 바뀐 폴더 밖의 예전 작업은 재시도로도 통과하지 않는다', async () => {
    const job = {
      _id: 'job-2', userId: 'user-1', workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1', status: 'failed',
      inputData: { prompt: 'x', additionalParams: { style_lora: REF } },
      canRetry: () => true, incrementRetry: jest.fn(async () => {}),
    };
    ImageGenerationJob.findById.mockResolvedValue(job);
    const res = await request(app).post('/api/jobs/job-2/retry');
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('스타일 LoRA');
    expect(job.incrementRetry).not.toHaveBeenCalled();
  });
});
