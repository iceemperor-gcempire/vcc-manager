/**
 * 파이프라인 저장 — AI 프롬프트 늘려 쓰기 설정 검사 (#1212).
 *
 * 텍스트 판도 단계 판과 같은 접근 검사를 받고(#802), 판 종류가 맞지 않으면 저장하지 않는다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
const mockProject = { _id: 'p1', userId: 'u1' };

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
  };
});
jest.mock('../middleware/projectAccess', () => ({
  loadProjectForRead: () => async () => mockProject,
  loadProjectForManage: () => async () => mockProject,
}));
jest.mock('../models/Pipeline', () => ({ create: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Project', () => ({}));
jest.mock('../models/Workboard', () => ({ find: jest.fn() }));

const Pipeline = require('../models/Pipeline');
const Workboard = require('../models/Workboard');

const TEXT = 'a'.repeat(24);
const VIDEO = 'b'.repeat(24);
const IMAGE_AS_ENHANCER = 'c'.repeat(24);
const HIDDEN_TEXT = 'd'.repeat(24);

const BOARDS = [
  { _id: TEXT, name: '프롬프트 LLM', outputFormat: 'text', allowedGroupIds: ['g1'] },
  { _id: VIDEO, name: 'H3 I2V', outputFormat: 'video', allowedGroupIds: ['g1'] },
  { _id: IMAGE_AS_ENHANCER, name: '이미지 판', outputFormat: 'image', allowedGroupIds: ['g1'] },
  { _id: HIDDEN_TEXT, name: '남의 LLM', outputFormat: 'text', allowedGroupIds: ['other'] },
];

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/projects/:projectId/pipelines', require('../routes/pipelines'));
  return app;
}

const post = (app, steps) => request(app).post('/api/projects/p1/pipelines').send({ name: '늘려 쓰기', steps });

describe('파이프라인 저장 — promptEnhance (#1212)', () => {
  let app;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { _id: 'u1', groupIds: ['g1'] };
    Workboard.find.mockImplementation(({ _id: { $in: ids } }) => ({
      lean: async () => BOARDS.filter((b) => ids.map(String).includes(b._id)),
    }));
    Pipeline.create.mockImplementation(async (doc) => ({ _id: 'pl1', ...doc }));
  });

  test('켜고 텍스트 판을 고르면 정리된 모양으로 저장한다', async () => {
    const res = await post(app, [{
      workboardId: VIDEO,
      promptEnhance: { enabled: true, workboardId: { _id: TEXT, name: '프롬프트 LLM' }, inputs: { model: 'm1' } },
    }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps[0].promptEnhance).toEqual({
      enabled: true, workboardId: TEXT, inputs: { model: 'm1' }, includeImages: true,
    });
  });

  test('설정이 없는 단계는 promptEnhance 를 남기지 않는다', async () => {
    const res = await post(app, [{ workboardId: VIDEO }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps[0].promptEnhance).toBeUndefined();
  });

  test('꺼도 고른 판·입력은 남긴다', async () => {
    const res = await post(app, [{ workboardId: VIDEO, promptEnhance: { enabled: false, workboardId: TEXT, includeImages: false } }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps[0].promptEnhance).toEqual({
      enabled: false, workboardId: TEXT, inputs: {}, includeImages: false,
    });
  });

  test('켰는데 텍스트 판이 없으면 400', async () => {
    const res = await post(app, [{ workboardId: VIDEO, promptEnhance: { enabled: true } }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('텍스트 판을 고르세요');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('텍스트 판이 아닌 판을 고르면 400', async () => {
    const res = await post(app, [{ workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: IMAGE_AS_ENHANCER } }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('텍스트 판만');
  });

  test('텍스트 단계에는 켤 수 없다', async () => {
    const res = await post(app, [{ workboardId: TEXT, promptEnhance: { enabled: true, workboardId: TEXT } }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('텍스트 단계에는');
  });

  test('접근 권한이 없는 텍스트 판은 꺼져 있어도 400 (#802)', async () => {
    const res = await post(app, [{ workboardId: VIDEO, promptEnhance: { enabled: false, workboardId: HIDDEN_TEXT } }]);
    expect(res.status).toBe(400);
    // 어느 단계의 판인지로 알린다 — 접근할 수 없는 판의 이름은 싣지 않는다 (#1437)
    expect(res.body.message).toBe('접근 권한이 없는 작업판이 포함되어 있습니다: 1단계의 AI 프롬프트 판');
    expect(JSON.stringify(res.body)).not.toContain('남의 LLM');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('없는 텍스트 판은 400', async () => {
    const res = await post(app, [{ workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: 'e'.repeat(24) } }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('찾을 수 없습니다');
  });
});

// 단계에 적는 판 (#802 · #1431) — "알아보기"로 판정한다: 있는가 · 접근할 수 있는가.
// 꺼진 판은 여기서 막지 않는다 (이미 적혀 있던 정의를 고칠 수 있어야 한다 — 실행할 때 막힌다).
describe('파이프라인 저장 — 단계에 적는 판 (#1431)', () => {
  const OFF = 'f'.repeat(24);
  const HIDDEN_VIDEO = '1'.repeat(24);
  const HIDDEN_OFF = '2'.repeat(24);
  const GONE = '3'.repeat(24);
  const STEP_BOARDS = [
    ...BOARDS,
    { _id: OFF, name: '꺼진 판', outputFormat: 'image', isActive: false, allowedGroupIds: ['g1'] },
    { _id: HIDDEN_VIDEO, name: '남의 영상 판', outputFormat: 'video', allowedGroupIds: ['other'] },
    { _id: HIDDEN_OFF, name: '남의 꺼진 판', outputFormat: 'image', isActive: false, allowedGroupIds: [] },
  ];
  let app;
  let asked;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
    asked = [];
    Workboard.find.mockImplementation(({ _id: { $in: ids } }) => {
      asked.push(ids);
      return { lean: async () => STEP_BOARDS.filter((b) => ids.map(String).includes(b._id)) };
    });
    Pipeline.create.mockImplementation(async (doc) => ({ _id: 'pl1', ...doc }));
  });

  test('접근할 수 있는 판만 적으면 저장한다', async () => {
    const res = await post(app, [{ workboardId: TEXT }, { workboardId: VIDEO }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps.map((s) => s.workboardId)).toEqual([TEXT, VIDEO]);
  });

  test('접근할 수 없는 판이 섞여 있으면 400 — 저장하지 않는다', async () => {
    const res = await post(app, [{ workboardId: VIDEO }, { workboardId: HIDDEN_VIDEO }, { workboardId: HIDDEN_OFF }]);
    expect(res.status).toBe(400);
    // 어느 단계인지로 알린다 — 접근할 수 없는 판의 이름은 싣지 않는다 (#1437)
    expect(res.body.message).toBe('접근 권한이 없는 작업판이 포함되어 있습니다: 2단계, 3단계');
    expect(JSON.stringify(res.body)).not.toContain('남의');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('접근할 수 없는 판은 단계의 판이든 AI 프롬프트 판이든 자리마다 알린다 — 없는 판과 섞여 있어도', async () => {
    const res = await post(app, [
      { workboardId: GONE },
      { workboardId: HIDDEN_VIDEO, promptEnhance: { enabled: true, workboardId: HIDDEN_TEXT } },
      { workboardId: VIDEO, promptEnhance: { enabled: false, workboardId: HIDDEN_TEXT } },
    ]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('접근 권한이 없는 작업판이 포함되어 있습니다: 2단계, 2단계의 AI 프롬프트 판, 3단계의 AI 프롬프트 판');
    expect(JSON.stringify(res.body)).not.toContain('남의');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('접근할 수 없는 판 하나만 적어도 "없는 판"으로 답하지 않는다 — 접근이 이유다', async () => {
    const res = await post(app, [{ workboardId: HIDDEN_VIDEO }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('접근 권한이 없는 작업판이 포함되어 있습니다: 1단계');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('그룹이 없는 사용자는 어느 판도 적지 못한다', async () => {
    mockCurrentUser = { _id: 'u3', isAdmin: false, groupIds: [] };
    const res = await post(app, [{ workboardId: VIDEO }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('접근 권한이 없는 작업판');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('꺼진 판은 접근할 수 있으면 저장을 막지 않는다', async () => {
    const res = await post(app, [{ workboardId: VIDEO }, { workboardId: OFF }]);
    expect(res.status).toBe(201);
  });

  test('관리자는 접근 그룹과 무관하게 적는다', async () => {
    mockCurrentUser = { _id: 'a1', isAdmin: true, groupIds: [] };
    const res = await post(app, [{ workboardId: HIDDEN_VIDEO }, { workboardId: HIDDEN_OFF }]);
    expect(res.status).toBe(201);
  });

  test('단계의 판이 하나도 없으면 400', async () => {
    const res = await post(app, [{ workboardId: GONE }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('존재하지 않는 작업판이 있습니다');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('같은 판을 여러 단계에 적어도 한 번만 읽고, 식별자 꼴이 아닌 값은 조회에 넣지 않는다 — 그런 값이 있으면 저장하지 않는다', async () => {
    const res = await post(app, [
      { workboardId: VIDEO },
      { workboardId: VIDEO, promptEnhance: { enabled: false, workboardId: TEXT } },
      { workboardId: { $ne: null } },
      { workboardId: 'not-an-id' },
    ]);
    // 꼴이 틀린 값은 조회 조건으로 넘어가지 않는다
    expect(asked).toEqual([[VIDEO, TEXT]]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('각 단계에 workboardId 필수');
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  // 검사의 순서 (docs/API.md "단계의 AI 프롬프트 늘려 쓰기"에 적힌 순서) — 둘에 함께 걸리는 요청으로 어느 문구가 먼저인지 본다
  const NOWHERE = '4'.repeat(24);
  test.each([
    ['판을 적지 않은 단계 + 글 판을 고르지 않은 AI 프롬프트',
      [{}, { workboardId: VIDEO, promptEnhance: { enabled: true } }],
      '각 단계에 workboardId 필수'],
    ['식별자로 읽히지 않는 판 + 글 판을 고르지 않은 AI 프롬프트',
      [{ workboardId: 5 }, { workboardId: VIDEO, promptEnhance: { enabled: true } }],
      '2단계: AI 프롬프트에 쓸 텍스트 판을 고르세요'],
    ['단계의 판이 전부 없는 판 + 접근할 수 없는 AI 프롬프트 판',
      [{ workboardId: GONE, promptEnhance: { enabled: false, workboardId: HIDDEN_TEXT } }],
      '존재하지 않는 작업판이 있습니다'],
    ['일부만 없는 판 + 접근할 수 없는 판',
      [{ workboardId: GONE }, { workboardId: HIDDEN_VIDEO }],
      '접근 권한이 없는 작업판이 포함되어 있습니다: 2단계'],
    ['접근할 수 없는 판 + 글 판이 아닌 AI 프롬프트 판',
      [{ workboardId: HIDDEN_VIDEO, promptEnhance: { enabled: true, workboardId: IMAGE_AS_ENHANCER } }],
      '접근 권한이 없는 작업판이 포함되어 있습니다: 1단계'],
    ['일부만 없는 판 + 없는 AI 프롬프트 판',
      [{ workboardId: GONE }, { workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: NOWHERE } }],
      '2단계: AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다'],
    ['꺼 둔 AI 프롬프트에 적힌 없는 판',
      [{ workboardId: VIDEO, promptEnhance: { enabled: false, workboardId: NOWHERE } }],
      '1단계: AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다'],
    ['식별자로 읽히지 않는 판 — 목록',
      [{ workboardId: [VIDEO] }, { workboardId: VIDEO }],
      '각 단계에 workboardId 필수'],
    ['식별자로 읽히지 않는 AI 프롬프트 판 — 수',
      [{ workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: 5 } }],
      '1단계: AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다'],
    ['식별자로 읽히지 않는 AI 프롬프트 판 — 조건 객체',
      [{ workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: { $ne: null } } }],
      '1단계: AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다'],
    ['텍스트 단계 + 없는 AI 프롬프트 판',
      [{ workboardId: TEXT, promptEnhance: { enabled: true, workboardId: NOWHERE } }],
      '1단계: 텍스트 단계에는 AI 프롬프트 늘려 쓰기를 켤 수 없습니다'],
    ['글 판이 아닌 AI 프롬프트 판 — 접근할 수 있는 판이라 이름이 붙는다',
      [{ workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: IMAGE_AS_ENHANCER } }],
      `1단계: AI 프롬프트에는 텍스트 판만 쓸 수 있습니다 (${BOARDS.find((b) => b._id === IMAGE_AS_ENHANCER).name})`],
  ])('순서 — %s', async (_name, steps, message) => {
    const res = await post(app, steps);
    expect([res.status, res.body.message]).toEqual([400, message]);
    expect(Pipeline.create).not.toHaveBeenCalled();
  });

  test('일부만 없는 판이면 다른 검사에 걸리지 않는 한 저장한다 — 그 단계는 실행할 때 실패한다', async () => {
    const res = await post(app, [{ workboardId: GONE, promptEnhance: { enabled: true, workboardId: TEXT } }, { workboardId: VIDEO }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps.map((s) => s.workboardId)).toEqual([GONE, VIDEO]);
  });

  // 저장되는 식별자의 꼴(대문자 · 목록 · 객체)과 고치기(PATCH) 경로는 pipelineStepBoardIds.test.js 가 실제 스키마로 본다
});

// 단계 입력에 든 서명 주소 (#1419) — 저장하는 길은 서명을 떼고 저장 경로로 적는다 (생성 요청 · 작업 절차의 실행 입력과 같다).
// 서명 주소는 그 글을 가진 사람이 파일을 받는 값이라, 정의에 적혀 그 정의를 읽는 사람에게 실리지 않게 한다
describe('파이프라인 저장 — 단계 입력에 든 서명 주소 (#1419)', () => {
  const IMAGE = 'e'.repeat(24);
  const CLIP = '9'.repeat(24);
  const signed = (file) => `/api/files/${file}?expires=1900000000&sig=abcdef0123456789`;
  const sentInputs = {
    reference: [{ imageId: IMAGE, image: { _id: IMAGE, url: signed('reference/sent.png'), originalName: 'sent.png' } }],
    clip: [{ videoId: CLIP, video: { url: signed('videos/sent.mp4'), thumbnailUrl: signed('videos/sent.jpg') } }],
    kept: '/uploads/reference/already-stored.png',
    note: '주소가 아닌 글',
    seed: 7,
  };
  const storedInputs = {
    reference: [{ imageId: IMAGE, image: { _id: IMAGE, url: '/uploads/reference/sent.png', originalName: 'sent.png' } }],
    clip: [{ videoId: CLIP, video: { url: '/uploads/videos/sent.mp4', thumbnailUrl: '/uploads/videos/sent.jpg' } }],
    kept: '/uploads/reference/already-stored.png',
    note: '주소가 아닌 글',
    seed: 7,
  };
  let app;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
    Workboard.find.mockImplementation(({ _id: { $in: ids } }) => ({ lean: async () => BOARDS.filter((b) => ids.map(String).includes(b._id)) }));
    Pipeline.create.mockImplementation(async (doc) => ({ _id: 'pl1', ...doc }));
  });

  test('만들 때 — 서명 주소는 저장 경로로 적고, 그 밖의 값은 받은 그대로 적는다. 응답에도 서명이 없다', async () => {
    const res = await post(app, [{ workboardId: VIDEO, inputs: sentInputs }]);
    expect(res.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps[0].inputs).toEqual(storedInputs);
    expect(res.body.data.pipeline.steps[0].inputs).toEqual(storedInputs);
    expect(JSON.stringify(res.body)).not.toContain('sig=');
  });

  test('고칠 때도 같다', async () => {
    const pipeline = { _id: 'pl1', steps: [], markModified: jest.fn(), save: jest.fn(async () => {}) };
    Pipeline.findOne.mockResolvedValue(pipeline);
    const res = await request(app).patch('/api/projects/p1/pipelines/pl1').send({ steps: [{ workboardId: VIDEO, inputs: sentInputs }] });
    expect(res.status).toBe(200);
    expect(pipeline.save).toHaveBeenCalledTimes(1);
    expect(pipeline.steps[0].inputs).toEqual(storedInputs);
    expect(JSON.stringify(res.body)).not.toContain('sig=');
  });

  test('늘려 쓰기의 입력도 같다 — 만들 때와 고칠 때', async () => {
    const step = { workboardId: VIDEO, promptEnhance: { enabled: true, workboardId: TEXT, inputs: sentInputs } };
    const created = await post(app, [step]);
    expect(created.status).toBe(201);
    expect(Pipeline.create.mock.calls[0][0].steps[0].promptEnhance).toEqual({
      enabled: true, workboardId: TEXT, inputs: storedInputs, includeImages: true,
    });
    expect(JSON.stringify(created.body)).not.toContain('sig=');

    const pipeline = { _id: 'pl1', steps: [], markModified: jest.fn(), save: jest.fn(async () => {}) };
    Pipeline.findOne.mockResolvedValue(pipeline);
    const patched = await request(app).patch('/api/projects/p1/pipelines/pl1').send({ steps: [step] });
    expect(patched.status).toBe(200);
    expect(pipeline.steps[0].promptEnhance.inputs).toEqual(storedInputs);
    expect(JSON.stringify(patched.body)).not.toContain('sig=');
  });
});
