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
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { addImageGenerationJob } = require('../services/queueService');

const wb = {
  _id: 'b1b1b1b1b1b1b1b1b1b1b1b1',
  isActive: true,
  outputFormat: 'image',
  allowedModelFolders: ['qwen/'],
  additionalInputFields: [
    { name: 'base_model', label: '베이스 모델', type: 'baseModel', required: true },
    { name: 'image_size', label: '크기', type: 'select' },
  ],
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
  mockCurrentUser = { _id: 'user-1', isAdmin: false };
  Workboard.findById.mockImplementation(() => wbQuery(wb));
  User.findById.mockImplementation(ownerQuery);
});
afterEach(() => logSpy.mockRestore());

const generate = (body) => request(app).post('/api/jobs/generate').send({ workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1', prompt: '고양이', ...body });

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

describe('검사한 모델과 실행하는 모델이 같다 (#1261)', () => {
  const { findModelFolderViolation } = require('../services/modelFolderGuard');
  const { jobValuesOf } = require('../services/jobFieldValues');
  const board = { modelExposurePolicy: 'whitelist', modelWhitelist: ['qwen\\ok.safetensors'], additionalInputFields: [{ name: 'base_model', type: 'baseModel' }] };
  const OK = 'qwen\\ok.safetensors'; const BAD = 'qwen\\field.safetensors';

  // 검사가 보는 것은 실행기가 쓰는 그 모델 하나다 (#1435) — 값을 읽는 곳(jobFieldValues)이 돌려준 값이다.
  // 입력 최상위에 칸 이름으로 적힌 값은 검사도 기록도 실행도 읽지 않는다
  test('입력 최상위에 칸 이름으로 적힌 값은 읽지 않는다 — 칸 값을 검사한다', () => {
    expect(findModelFolderViolation(board, { base_model: OK, additionalParams: { base_model: BAD } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(board, { base_model: BAD, additionalParams: { base_model: OK } })).toBeNull();
    expect(findModelFolderViolation(board, { base_model: OK, additionalParams: { base_model: OK } })).toBeNull();
    expect(findModelFolderViolation(board, { base_model: OK, aiModel: BAD })).toMatch(/정해 둔 모델만/);
  });

  test('칸 값이 있으면 top-level aiModel 은 쓰이지 않으므로 검사하지 않는다 (#1174)', () => {
    expect(jobValuesOf(board, { aiModel: BAD, additionalParams: { base_model: OK } }).model).toBe(OK);
    expect(findModelFolderViolation(board, { aiModel: BAD, additionalParams: { base_model: OK } })).toBeNull();
  });

  test('칸 값이 비었으면(빈 글 · null) 보내지 않은 것이다 — top-level aiModel 을 검사한다', () => {
    expect(findModelFolderViolation(board, { aiModel: BAD, additionalParams: { base_model: '' } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(board, { aiModel: BAD, additionalParams: { base_model: null } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(board, { aiModel: OK, additionalParams: { base_model: '' } })).toBeNull();
  });

  test('칸을 보내지 않으면 판 기본값을 검사한다 — 실행기가 그 값으로 돈다', () => {
    const withDefault = { ...board, additionalInputFields: [{ name: 'base_model', type: 'baseModel', defaultValue: BAD }] };
    expect(findModelFolderViolation(withDefault, { additionalParams: {} })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(withDefault, { additionalParams: { base_model: OK } })).toBeNull();
  });

  test('칸 값이 없으면 top-level aiModel 을 검사한다', () => {
    expect(findModelFolderViolation(board, { aiModel: BAD, additionalParams: {} })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(board, { aiModel: { key: 'k', value: OK } })).toBeNull();
  });

  test('모델 칸의 이름이 달라도 그 이름으로 온 값을 본다', () => {
    const custom = { ...board, additionalInputFields: [{ name: 'my_model', type: 'baseModel' }] };
    expect(findModelFolderViolation(custom, { additionalParams: { my_model: BAD } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(custom, { aiModel: BAD, additionalParams: {} })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(custom, { additionalParams: { my_model: OK } })).toBeNull();
    // 판에 없는 이름(base_model)으로 적힌 값은 읽지 않는다 — 실행기도 그 값을 쓰지 않는다
    expect(findModelFolderViolation(custom, { additionalParams: { my_model: OK, base_model: BAD } })).toBeNull();
  });

  test.each([
    ['배열', [OK]],
    ['배열에 허용 모델과 다른 모델', [OK, BAD]],
    ['값 없는 객체', { name: OK }],
    ['숫자', 123],
    ['true', true],
  ])('모델 값이 문자열이 아니면(%s) 거절한다 — 워크플로에 넣을 때 문자열로 바뀌어 판정을 비켜 간다', (_n, value) => {
    expect(findModelFolderViolation(board, { additionalParams: { base_model: value } })).toMatch(/형식이 올바르지 않습니다/);
  });

  test('{ key, value } 모양은 value 로 판정한다', () => {
    expect(findModelFolderViolation(board, { additionalParams: { base_model: { key: 'k', value: OK } } })).toBeNull();
    expect(findModelFolderViolation(board, { additionalParams: { base_model: { key: 'k', value: BAD } } })).toMatch(/정해 둔 모델만/);
  });

  // 모델로 들어가는 자리가 여럿인 판 — 워크플로는 칸마다 그 칸의 값을 넣는다. 검사도 칸마다 본다 (#1435)
  test('모델 칸이 둘인 판은 두 칸을 모두 검사한다', () => {
    const two = { ...board, additionalInputFields: [{ name: 'main_model', type: 'baseModel' }, { name: 'ref_model', type: 'baseModel' }] };
    expect(findModelFolderViolation(two, { additionalParams: { main_model: OK, ref_model: BAD } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(two, { additionalParams: { main_model: BAD, ref_model: OK } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(two, { additionalParams: { main_model: OK, ref_model: OK } })).toBeNull();
    expect(findModelFolderViolation(two, { additionalParams: { main_model: OK, ref_model: [OK] } })).toMatch(/형식이 올바르지 않습니다/);
    // 둘째 칸의 기본값도 본다 — 보내지 않으면 그 값으로 돈다
    const withDefault = { ...board, additionalInputFields: [{ name: 'main_model', type: 'baseModel' }, { name: 'ref_model', type: 'baseModel', defaultValue: BAD }] };
    expect(findModelFolderViolation(withDefault, { additionalParams: { main_model: OK } })).toMatch(/정해 둔 모델만/);
    // top-level aiModel 은 첫 모델 칸의 값이다 — 둘째 칸으로 가지 않는다
    expect(findModelFolderViolation(two, { aiModel: OK, additionalParams: { ref_model: OK } })).toBeNull();
    expect(findModelFolderViolation(two, { aiModel: BAD, additionalParams: { ref_model: OK } })).toMatch(/정해 둔 모델만/);
  });

  test('모델 칸의 이름이 base_model 이 아닌 판에 이름이 base_model 인 다른 칸이 있으면 그 칸의 값도 검사한다', () => {
    const mixed = { ...board, additionalInputFields: [{ name: 'unet', type: 'baseModel' }, { name: 'base_model', type: 'string' }] };
    expect(findModelFolderViolation(mixed, { additionalParams: { unet: OK, base_model: BAD } })).toMatch(/정해 둔 모델만/);
    expect(findModelFolderViolation(mixed, { additionalParams: { unet: OK, base_model: OK } })).toBeNull();
    expect(findModelFolderViolation(mixed, { additionalParams: { unet: OK } })).toBeNull();
  });

  test('폴더 제한만 있는 판에서도 칸 값을 검사한다', () => {
    const folderOnly = { allowedModelFolders: ['qwen/'], additionalInputFields: [{ name: 'base_model', type: 'baseModel' }] };
    expect(findModelFolderViolation(folderOnly, { base_model: OK, additionalParams: { base_model: 'Z-Image\\z.safetensors' } })).toContain('qwen/');
  });
});

describe('모델 선택 목록과 실행 판정이 같은 비교를 쓴다 (#1261)', () => {
  const { workboardFilterReason } = require('../utils/workboardModelFilters');
  const { findModelWhitelistViolation } = require('../services/modelFolderGuard');
  const whitelist = ['qwen\\ok.safetensors'];
  const board = { modelExposurePolicy: 'whitelist', modelWhitelist: whitelist };

  test.each(['qwen\\ok.safetensors', 'qwen/ok.safetensors', 'QWEN\\OK.safetensors', 'qwen\\field.safetensors', 'ok.safetensors'])(
    '%s — 목록에 보이는 것과 실행되는 것이 일치한다',
    (filename) => {
      const shown = workboardFilterReason({ filename }, { whitelist }) === null;
      const runs = findModelWhitelistViolation(board, filename) === null;
      expect(shown).toBe(runs);
    }
  );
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
    workboardId: 'b1b1b1b1b1b1b1b1b1b1b1b1',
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
