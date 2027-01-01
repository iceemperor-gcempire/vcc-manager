/**
 * 파이프라인 이미지·영상 단계의 AI 프롬프트 늘려 쓰기 (#1212).
 *
 *   (1) 텍스트 판으로 늘려 쓰고, 단계 판의 AI 프롬프트 지침이 [대상 작업판 지침] 층으로 들어가는지
 *   (2) 늘려 쓴 결과가 생성 입력이 되고, 실행 기록에 대화·늘려 쓴 프롬프트가 남는지
 *   (3) 빈 결과면 원래 프롬프트로 대신하는지 (#1204)
 *   (4) 텍스트 판 접근을 실행 직전에 다시 보는지 (#802)
 *   (5) 요청·이미지가 없으면 멈추고, 이미지만 있으면 고정 요청을 보내는지
 *
 * 단계 판과 늘려 쓰기 판의 판정은 실제 판정 파일(services/workboardUse)이 저장된 실행 주인을 읽어서 한다 (#1452) — 사용자 대역은
 * 판정 파일의 읽기(`.select(…)`)를 받는다. 단계 사이 · 단계 판정과 늘려 쓰기 판정 사이에 사정이 바뀌는 경우는
 * runRecheckBetweenSteps.test.js 가 본다.
 */
jest.mock('bull', () => jest.fn());
jest.mock('../models/PipelineRun', () => ({ findById: jest.fn() }));
jest.mock('../models/Pipeline', () => ({ findById: jest.fn() }));
jest.mock('../models/SequenceRun', () => ({ findById: jest.fn() }));
jest.mock('../models/Sequence', () => ({ findById: jest.fn() }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ create: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn() }));
jest.mock('../models/Project', () => ({ findById: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/Tag', () => ({}));
jest.mock('../services/openAIChatService', () => ({ complete: jest.fn() }));
jest.mock('../services/geminiService', () => ({ complete: jest.fn() }));
jest.mock('../services/queueService', () => ({ addImageGenerationJob: jest.fn() }));
jest.mock('../services/promptGuideService', () => ({ loadGuidesForWorkboard: jest.fn(async () => []) }));
jest.mock('../utils/secretCrypto', () => ({ decryptSecret: (v) => v }));
jest.mock('../utils/customFieldHelpers', () => {
  const { FIELD_ROLES } = jest.requireActual('../constants/fieldRoles');
  return { getFieldValueByRole: (wb, input, role) => (role === FIELD_ROLES.MODEL ? 'gpt-test' : undefined) };
});
jest.mock('../services/containerDocAccess', () => {
  const makeSource = (kind) => ({
    loadSystemPrompt: jest.fn(async ({ docId }) => (docId ? { title: `${kind} 지침`, content: `${kind} 본문` } : null)),
    loadContext: jest.fn(async () => []),
    loadVisionImages: jest.fn(async () => []),
    attachmentOwnerIds: jest.fn(() => (kind === 'sequence' ? ['u1'] : ['u1', 'owner1'])),
  });
  return {
    createSequenceDocSource: jest.fn(() => makeSource('sequence')),
    createProjectDocSource: jest.fn(() => makeSource('project')),
  };
});
jest.mock('../services/attachmentOwnership', () => ({
  // 소유 확인만 흉내 낸다 — 값에서 id 를 꺼내는 함수 등 나머지는 실제 것을 쓴다 (#1422)
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
  describeUnusableAttachments: jest.fn((list) => `쓸 수 없는 첨부가 있습니다: ${list.map((u) => u.label).join(', ')}`),
}));
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
    userHasSequenceAccess: actual.userHasSequenceAccess,
    // 단계 직전의 판정이 쓰는 둘 (#1452) — 계정이 지금 요청을 낼 수 있는지, 실행자가 파이프라인의 프로젝트를 읽을 수 있는지
    userHasProjectAccess: actual.userHasProjectAccess,
    accountCanAct: actual.accountCanAct,
  };
});

const PipelineRun = require('../models/PipelineRun');
const Pipeline = require('../models/Pipeline');
const SequenceRun = require('../models/SequenceRun');
const Sequence = require('../models/Sequence');
const Workboard = require('../models/Workboard');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const Project = require('../models/Project');
const User = require('../models/User');
const openAIChatService = require('../services/openAIChatService');
const queueService = require('../services/queueService');
const { createSequenceDocSource, createProjectDocSource } = require('../services/containerDocAccess');
const { processPipelineRun, callTextWorkboard } = require('../services/pipelineRunService');
const { IMAGE_ONLY_REQUEST } = require('../utils/promptEnhance');

const WB_TEXT = 'a'.repeat(24);
const WB_IMAGE = 'b'.repeat(24);
const DOC_SP = 'c'.repeat(24);
// 판정 파일은 켜져 있고 승인된 계정만 주인으로 읽는다 (#1452)
const runner = { _id: 'u1', groupIds: ['g1'], isActive: true, approvalStatus: 'approved' };

const lean = (value) => ({ lean: async () => value });
// 사용자 조회 — 판정 파일은 `.select(…)` 로 읽는다 (작업 절차의 머리는 `.lean()`)
const userQuery = (user) => ({ lean: async () => user, select: () => Promise.resolve(user) });

function workboardDoc(id, overrides = {}) {
  const base = id === WB_TEXT
    ? {
      _id: WB_TEXT, name: '프롬프트 LLM', outputFormat: 'text', allowedGroupIds: ['g1'], additionalInputFields: [],
      serverId: { isActive: true, serverType: 'OpenAI', serverUrl: 'http://llm', configuration: {} },
    }
    : { _id: WB_IMAGE, name: '이미지', outputFormat: 'image', allowedGroupIds: ['g1'], serverId: { isActive: true, serverType: 'ComfyUI' }, additionalInputFields: [{ name: 'prompt', type: 'string' }] };
  return { ...base, incrementUsage: jest.fn(), ...overrides };
}

function mockWorkboards(byId) {
  Workboard.findById.mockImplementation((id) => {
    const wb = byId[String(id)] || null;
    return { populate: async () => wb, lean: async () => wb, then: (resolve, reject) => Promise.resolve(wb).then(resolve, reject) };
  });
}

function fakeRun(overrides = {}) {
  return {
    _id: 'run1',
    userId: 'u1',
    sequenceId: 'seq1',
    initialPrompt: '고양이 한 마리',
    status: 'pending',
    steps: [{ workboardId: WB_TEXT, status: 'pending' }, { workboardId: WB_IMAGE, status: 'pending' }],
    markModified: jest.fn(),
    save: jest.fn(async () => undefined),
    ...overrides,
  };
}

function definition(overrides = {}) {
  return {
    _id: 'seq1',
    isActive: true,
    allowedGroupIds: ['g1'],
    steps: [
      { workboardId: WB_TEXT, systemPromptDocId: DOC_SP, contextDocIds: [], inputs: {} },
      { workboardId: WB_IMAGE, autoInject: true, inputs: { seed: 7 } },
    ],
    ...overrides,
  };
}

let consoleSpies = [];
beforeEach(() => {
  jest.clearAllMocks();
  consoleSpies = ['log', 'warn', 'error'].map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
  mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT), [WB_IMAGE]: workboardDoc(WB_IMAGE) });
  User.findById.mockImplementation(() => userQuery(runner));
  Project.findById.mockReturnValue(lean(null));
  ConversationJob.create.mockImplementation(async (doc) => ({ ...doc, _id: 'conv1', messages: [...doc.messages], save: jest.fn() }));
  openAIChatService.complete.mockResolvedValue({ content: '생성된 프롬프트', usage: {} });
  queueService.addImageGenerationJob.mockResolvedValue({ _id: 'img-job1' });
  ImageGenerationJob.findById.mockReturnValue({
    populate: () => lean({ _id: 'img-job1', status: 'completed', resultImages: [{ _id: 'img1' }] }),
  });
});
afterEach(() => {
  jest.useRealTimers();
  consoleSpies.forEach((s) => s.mockRestore());
});


const WB_VIDEO = 'd'.repeat(24);
const INSTRUCTIONS = 'H3 구조로 쓴다: integrated_multimodal_description …';

function videoBoard(overrides = {}) {
  return {
    _id: WB_VIDEO, name: 'H3 I2V', outputFormat: 'video', allowedGroupIds: ['g1'], serverId: { isActive: true, serverType: 'ComfyUI' },
    additionalInputFields: [{ name: 'prompt', type: 'string' }, { name: 'first_frame', label: '첫 프레임 (선택)', type: 'image' }, { name: 'last_frame', label: '끝 프레임 (선택)', type: 'image' }],
    defaultNegativePrompt: 'blur',
    promptGeneratorInstructions: INSTRUCTIONS,
    incrementUsage: jest.fn(),
    ...overrides,
  };
}

function pipelineRun(steps, overrides = {}) {
  return fakeRun({ pipelineId: 'pl1', projectId: 'p1', steps: steps.map((s) => ({ workboardId: s.workboardId, status: 'pending' })), ...overrides });
}

async function runPipeline(run, defSteps) {
  PipelineRun.findById.mockResolvedValue(run);
  Pipeline.findById.mockResolvedValue({ steps: defSteps });
  Project.findById.mockReturnValue(lean({ _id: 'p1', userId: 'u1' }));
  jest.useFakeTimers();
  const done = processPipelineRun({ data: { runId: 'run1' } });
  await jest.advanceTimersByTimeAsync(3000); // 이미지 단계 폴링 간격
  await done;
}

const enhanceStep = (extra = {}) => ({
  workboardId: WB_VIDEO,
  inputs: {},
  promptEnhance: { enabled: true, workboardId: WB_TEXT, inputs: {}, includeImages: true, ...extra },
});

describe('AI 프롬프트 늘려 쓰기 (#1212)', () => {
  beforeEach(() => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT), [WB_VIDEO]: videoBoard() });
    openAIChatService.complete.mockResolvedValue({ content: '  integrated_multimodal_description: [Shot 1] 늘려 쓴 결과  ', usage: {} });
  });

  test('단계 판 지침이 [대상 작업판 지침] 으로 들어가고, 늘려 쓴 결과로 생성한다', async () => {
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('completed');
    const conv = ConversationJob.create.mock.calls[0][0];
    expect(conv.workboardId).toBe(WB_TEXT);
    expect(conv.targetWorkboardId).toBe(WB_VIDEO);
    expect(conv.targetWorkboardInstructions).toBe(INSTRUCTIONS);
    const system = conv.messages.find((m) => m.role === 'system').content;
    expect(system).toContain('[대상 작업판 지침]\n' + INSTRUCTIONS);
    expect(conv.messages.at(-1).content).toBe('고양이 한 마리'); // 시작 프롬프트가 요청

    const input = queueService.addImageGenerationJob.mock.calls[0][2];
    expect(input.negativePrompt).toBe('blur');
    expect(input.prompt).toBe('integrated_multimodal_description: [Shot 1] 늘려 쓴 결과');
    expect(run.steps[0].conversationJobId).toBe('conv1');
    expect(run.steps[0].imageGenerationJobId).toBe('img-job1');
    expect(run.steps[0].output.enhancedPrompt).toBe('integrated_multimodal_description: [Shot 1] 늘려 쓴 결과');
    expect(run.steps[0].output).not.toHaveProperty('promptEnhanceFallback');
  });

  test('단계 문서(시스템 프롬프트)도 늘려 쓰는 LLM 호출에 들어간다', async () => {
    const step = { ...enhanceStep(), systemPromptDocId: DOC_SP };
    const run = pipelineRun([step]);
    await runPipeline(run, [step]);

    const conv = ConversationJob.create.mock.calls[0][0];
    expect(conv.workboardSystemPrompt).toContain('project 본문');
    const system = conv.messages.find((m) => m.role === 'system').content;
    expect(system.indexOf('[대상 작업판 지침]')).toBeLessThan(system.indexOf('[작업 지침]'));
  });

  test('빈 결과면 원래 프롬프트로 생성하고 대신했다고 남긴다 (#1204)', async () => {
    openAIChatService.complete.mockResolvedValue({ content: '   ', usage: {} });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('completed');
    expect(queueService.addImageGenerationJob.mock.calls[0][2].prompt).toBe('고양이 한 마리');
    expect(run.steps[0].output.promptEnhanceFallback).toBe(true);
    expect(run.steps[0].output.enhancedPrompt).toBe('고양이 한 마리');
  });

  test('텍스트 판 접근 권한이 없으면 생성하지 않고 그 단계에서 멈춘다 (#802)', async () => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT, { allowedGroupIds: ['other'] }), [WB_VIDEO]: videoBoard() });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('failed');
    expect(run.steps[0].error.message).toContain('AI 프롬프트 판 접근 권한이 없습니다');
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('텍스트 판이 아닌 판을 골랐으면 멈춘다', async () => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT, { outputFormat: 'image' }), [WB_VIDEO]: videoBoard() });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('failed');
    expect(run.steps[0].error.message).toContain('텍스트 판만');
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('요청도 이미지도 없으면 LLM 을 부르지 않고 멈춘다', async () => {
    const run = pipelineRun([enhanceStep()], { initialPrompt: '' });
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('failed');
    expect(run.steps[0].error.message).toContain('AI 프롬프트에 넘길 요청이 없습니다');
    expect(openAIChatService.complete).not.toHaveBeenCalled();
  });

  test('이미지만 있으면 고정 요청과 함께 단계 이미지를 보낸다', async () => {
    createProjectDocSource.mockImplementationOnce(() => ({
      loadSystemPrompt: jest.fn(async () => null),
      loadContext: jest.fn(async () => []),
      loadVisionImages: jest.fn(async ({ imageIds }) => imageIds.map((id) => ({ imageId: id, base64: 'AAAA', mimeType: 'image/png' }))),
      attachmentOwnerIds: jest.fn(() => ['u1']),
    }));
    const step = { ...enhanceStep(), inputs: { first_frame: ['e'.repeat(24)] } };
    const run = pipelineRun([step], { initialPrompt: '' });
    await runPipeline(run, [step]);

    expect(run.status).toBe('completed');
    const userMsg = openAIChatService.complete.mock.calls[0][2].at(-1);
    expect(userMsg.content.startsWith(IMAGE_ONLY_REQUEST)).toBe(true);
    expect(userMsg.images).toHaveLength(1);
  });

  test('보낸 이미지마다 어느 칸의 그림인지 요청에 붙인다 — 칸 순서, 못 읽은 이미지는 번호에서 뺀다', async () => {
    const FIRST = 'e'.repeat(24);
    const LAST = 'f'.repeat(24);
    createProjectDocSource.mockImplementationOnce(() => ({
      loadSystemPrompt: jest.fn(async () => null),
      loadContext: jest.fn(async () => []),
      // 첫 프레임은 못 읽었다고 가정 — 끝 프레임이 그림 1 이 된다
      loadVisionImages: jest.fn(async ({ imageIds }) => imageIds.filter((id) => id === LAST).map((id) => ({ imageId: id, base64: 'BBBB', mimeType: 'image/png' }))),
      attachmentOwnerIds: jest.fn(() => ['u1']),
    }));
    const step = { ...enhanceStep(), inputs: { last_frame: [LAST], first_frame: [FIRST] } };
    const run = pipelineRun([step]);
    await runPipeline(run, [step]);

    const userMsg = openAIChatService.complete.mock.calls[0][2].at(-1);
    expect(userMsg.content).toBe('고양이 한 마리\n\n[이 단계에 들어가는 이미지 — 첨부한 순서]\n- 첫 프레임 (불러오지 못해 보내지 않았다)\n- 그림 1: 끝 프레임');
    expect(userMsg.images).toHaveLength(1);
  });

  test('이미지를 보내지 않아도 어느 칸이 차 있는지는 알린다 (지침이 칸 이름으로 모드를 정한다)', async () => {
    const step = { ...enhanceStep({ includeImages: false }), inputs: { first_frame: ['e'.repeat(24)] } };
    const run = pipelineRun([step]);
    await runPipeline(run, [step]);

    const userMsg = openAIChatService.complete.mock.calls[0][2].at(-1);
    expect(userMsg.content).toBe('고양이 한 마리\n\n[이 단계에 들어가는 이미지 — 이미지는 보내지 않았다]\n- 첫 프레임');
    expect(userMsg.images).toBeUndefined();
  });

  test('이미지 넘기기를 끄면 단계 이미지를 읽지 않는다', async () => {
    const step = { ...enhanceStep({ includeImages: false }), inputs: { first_frame: ['e'.repeat(24)] } };
    const run = pipelineRun([step]);
    await runPipeline(run, [step]);

    expect(run.status).toBe('completed');
    const source = createProjectDocSource.mock.results[0].value;
    expect(source.loadVisionImages).not.toHaveBeenCalled();
    expect(openAIChatService.complete.mock.calls[0][2].at(-1).images).toBeUndefined();
  });

  test('꺼져 있으면 지금처럼 LLM 없이 생성한다', async () => {
    const step = enhanceStep({ enabled: false });
    const run = pipelineRun([step]);
    await runPipeline(run, [step]);

    expect(run.status).toBe('completed');
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob.mock.calls[0][2].prompt).toBe('고양이 한 마리');
    expect(run.steps[0].output).not.toHaveProperty('enhancedPrompt');
  });

  test('텍스트 단계는 대상 판 지침 없이 지금처럼 돈다', async () => {
    const run = pipelineRun([{ workboardId: WB_TEXT }]);
    await runPipeline(run, [{ workboardId: WB_TEXT }]);

    expect(run.status).toBe('completed');
    const conv = ConversationJob.create.mock.calls[0][0];
    expect(conv.targetWorkboardId).toBeUndefined();
    expect(conv.targetWorkboardInstructions).toBeUndefined();
  });
});

// 글 모델을 부르기 전의 실행 판정 (#1431) — 글 단계와 늘려 쓰기 판 모두 켜져 있고 서버가 켜져 있어야 한다.
// 실행자는 일반 사용자다 (관리자는 접근 검사를 건너뛰므로 따로 본다).
describe('글 모델을 부르기 전의 실행 판정 (#1431)', () => {
  const textServer = (extra = {}) => ({ isActive: true, serverType: 'OpenAI', serverUrl: 'http://llm.invalid', configuration: {}, ...extra });
  const TEXT_STEP_BLOCKED = [
    { name: '꺼진 글 판', board: { isActive: false }, message: '작업판이 비활성: 프롬프트 LLM' },
    { name: '서버가 꺼진 글 판', board: { serverId: textServer({ isActive: false }) }, message: '작업판의 서버가 비활성: 프롬프트 LLM' },
    { name: '연결된 서버가 없는 글 판', board: { serverId: null }, message: '작업판에 연결된 서버가 없음: 프롬프트 LLM' },
  ];

  test.each(TEXT_STEP_BLOCKED)('글 단계 — $name 은 LLM 을 부르지 않고 그 단계에서 멈춘다', async ({ board, message }) => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT, board) });
    const run = pipelineRun([{ workboardId: WB_TEXT }]);
    await runPipeline(run, [{ workboardId: WB_TEXT }]);

    expect(run.status).toBe('failed');
    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message } });
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(ConversationJob.create).not.toHaveBeenCalled();
  });

  test('글 단계 — 실행자가 관리자여도 꺼진 판은 실행하지 않는다', async () => {
    User.findById.mockImplementation(() => userQuery({ _id: 'u1', isAdmin: true, groupIds: [], isActive: true, approvalStatus: 'approved' }));
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT, { isActive: false, allowedGroupIds: [] }) });
    const run = pipelineRun([{ workboardId: WB_TEXT }]);
    await runPipeline(run, [{ workboardId: WB_TEXT }]);

    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: '작업판이 비활성: 프롬프트 LLM' } });
    expect(openAIChatService.complete).not.toHaveBeenCalled();
  });

  const ENHANCER_BLOCKED = [
    { name: '꺼진 판', board: { isActive: false }, message: 'AI 프롬프트 판이 비활성: 프롬프트 LLM' },
    { name: '서버가 꺼진 판', board: { serverId: textServer({ isActive: false }) }, message: 'AI 프롬프트 판의 서버가 비활성: 프롬프트 LLM' },
    { name: '연결된 서버가 없는 판', board: { serverId: null }, message: 'AI 프롬프트 판에 연결된 서버가 없음: 프롬프트 LLM' },
    // 쓸 수 없는 판의 종류를 먼저 알려 주지 않는다 — 접근 쪽 말로 답한다. 접근할 수 없는 판은 이름도 남기지 않는다 (#1437)
    { name: '접근할 수 없고 글 판도 아닌 판', board: { allowedGroupIds: ['other'], outputFormat: 'image' }, message: 'AI 프롬프트 판 접근 권한이 없습니다' },
    { name: '접근할 수 없고 꺼진 판', board: { allowedGroupIds: ['other'], isActive: false }, message: 'AI 프롬프트 판 접근 권한이 없습니다' },
  ];

  test.each(ENHANCER_BLOCKED)('늘려 쓰기 — $name 이면 LLM 도 부르지 않고 생성도 하지 않는다', async ({ board, message }) => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT, board), [WB_VIDEO]: videoBoard() });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('failed');
    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message } });
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('늘려 쓰기 — 판이 지워졌으면 생성하지 않고 멈춘다', async () => {
    mockWorkboards({ [WB_VIDEO]: videoBoard() });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: 'AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다' } });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 이미지 · 영상 단계도 같은 판정을 거친다 — 판이 꺼져 있거나 서버가 꺼져 있으면 대기열까지 가지 않는다
  const imageServer = (extra = {}) => ({ isActive: true, serverType: 'ComfyUI', ...extra });
  const IMAGE_STEP_BLOCKED = [
    { name: '꺼진 판', board: { isActive: false }, message: '작업판이 비활성: 이미지' },
    { name: '서버가 꺼진 판', board: { serverId: imageServer({ isActive: false }) }, message: '작업판의 서버가 비활성: 이미지' },
    { name: '연결된 서버가 없는 판', board: { serverId: null }, message: '작업판에 연결된 서버가 없음: 이미지' },
    // 접근할 수 없는 실행자의 기록에는 그 판의 이름도, 꺼져 있는지도 남기지 않는다 (#1437)
    { name: '접근할 수 없는 판', board: { allowedGroupIds: ['other'] }, message: '작업판 접근 권한이 없습니다' },
    { name: '접근할 수 없고 꺼진 판', board: { allowedGroupIds: ['other'], isActive: false }, message: '작업판 접근 권한이 없습니다' },
  ];

  test.each(IMAGE_STEP_BLOCKED)('이미지 단계 — $name 이면 대기열에 넣지 않고 그 단계에서 멈춘다', async ({ board, message }) => {
    mockWorkboards({ [WB_IMAGE]: workboardDoc(WB_IMAGE, board) });
    const run = pipelineRun([{ workboardId: WB_IMAGE }]);
    await runPipeline(run, [{ workboardId: WB_IMAGE, inputs: { prompt: '고양이' } }]);

    expect(run.status).toBe('failed');
    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message } });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('이미지 단계 — 실행자가 관리자여도 서버가 꺼진 판은 실행하지 않는다', async () => {
    User.findById.mockImplementation(() => userQuery({ _id: 'u1', isAdmin: true, groupIds: [], isActive: true, approvalStatus: 'approved' }));
    mockWorkboards({ [WB_IMAGE]: workboardDoc(WB_IMAGE, { allowedGroupIds: [], serverId: imageServer({ isActive: false }) }) });
    const run = pipelineRun([{ workboardId: WB_IMAGE }]);
    await runPipeline(run, [{ workboardId: WB_IMAGE, inputs: { prompt: '고양이' } }]);

    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: '작업판의 서버가 비활성: 이미지' } });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('지워진 판의 단계는 그 단계에서 멈추고 남은 단계는 건너뛴다', async () => {
    mockWorkboards({ [WB_IMAGE]: workboardDoc(WB_IMAGE) });
    const run = pipelineRun([{ workboardId: WB_TEXT }, { workboardId: WB_IMAGE }]);
    await runPipeline(run, [{ workboardId: WB_TEXT }, { workboardId: WB_IMAGE }]);

    expect(run.steps.map((s) => s.status)).toEqual(['failed', 'skipped']);
    expect(run.steps[0].error.message).toBe('작업판이 삭제됨');
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('실행자를 찾을 수 없으면 판을 읽지 않고 멈춘다', async () => {
    User.findById.mockImplementation(() => userQuery(null));
    const run = pipelineRun([{ workboardId: WB_IMAGE }]);
    await runPipeline(run, [{ workboardId: WB_IMAGE }]);

    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: '실행한 계정을 지금 쓸 수 없어 실행을 멈췄습니다' } });
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 판정한 문서와 실행하는 문서가 따로면, 판정을 통과한 것과 다른 상태의 판이 실행된다 — 단계마다 한 번 읽어 그 문서로 실행한다
  test('단계의 판은 단계마다 한 번만 읽는다 — 판정한 그 문서로 글 모델을 부르고 대기열에 넣는다', async () => {
    const text = workboardDoc(WB_TEXT);
    const image = workboardDoc(WB_IMAGE);
    mockWorkboards({ [WB_TEXT]: text, [WB_IMAGE]: image });
    const run = pipelineRun([{ workboardId: WB_TEXT }, { workboardId: WB_IMAGE }]);
    await runPipeline(run, [{ workboardId: WB_TEXT }, { workboardId: WB_IMAGE }]);

    expect(run.status).toBe('completed');
    expect(Workboard.findById.mock.calls.map(([id]) => String(id))).toEqual([WB_TEXT, WB_IMAGE]);
    expect(text.incrementUsage).toHaveBeenCalledTimes(1);
    expect(queueService.addImageGenerationJob.mock.calls[0][1]).toBe(image._id);
  });

  test('늘려 쓰기를 켠 단계는 단계 판과 늘려 쓰기 판을 한 번씩 읽는다', async () => {
    mockWorkboards({ [WB_TEXT]: workboardDoc(WB_TEXT), [WB_VIDEO]: videoBoard() });
    const run = pipelineRun([enhanceStep()]);
    await runPipeline(run, [enhanceStep()]);

    expect(run.status).toBe('completed');
    expect(Workboard.findById.mock.calls.map(([id]) => String(id))).toEqual([WB_VIDEO, WB_TEXT]);
  });

  // 글 모델을 부르는 함수는 실행 판정이 읽어 통과시킨 그 문서만 받는다 — 판정을 거치지 않은 문서를 넘기는 길이 새로 생겨도 여기서 멈춘다.
  // 문서의 내용은 여기서 다시 보지 않는다: 켜져 있고 서버가 켜져 있는 문서라도 판정 파일이 통과시킨 것이 아니면 받지 않는다
  describe('글 모델을 부르는 자리', () => {
    const { loadWorkboard } = require('../services/workboardUse');
    const call = (textWorkboard) => callTextWorkboard({
      userId: 'u1', run: fakeRun(), textWorkboard, inputData: {}, definitionStep: {}, userContent: '고양이', ctx: { runner },
    });
    const judge = (doc, use = 'run') => {
      mockWorkboards({ [WB_TEXT]: doc });
      return loadWorkboard(runner, WB_TEXT, use);
    };
    const notCalled = () => {
      expect(openAIChatService.complete).not.toHaveBeenCalled();
      expect(ConversationJob.create).not.toHaveBeenCalled();
    };
    const UNJUDGED = '실행 판정을 거치지 않은';

    test('실행 판정을 통과한 그 문서로 부른다', async () => {
      const { workboard, block } = await judge(workboardDoc(WB_TEXT));
      expect(block).toBeNull();
      const { content } = await call(workboard);
      expect(content).toBe('생성된 프롬프트');
      expect(openAIChatService.complete).toHaveBeenCalledTimes(1);
    });

    test('판정을 거치지 않은 문서는 부르지 않는다 — 켜져 있고 서버가 켜져 있어도', async () => {
      await expect(call(workboardDoc(WB_TEXT))).rejects.toThrow(UNJUDGED);
      notCalled();
    });

    test.each([
      ['꺼진 판', { isActive: false }, 'inactive'],
      ['서버가 꺼진 판', { serverId: textServer({ isActive: false }) }, 'server_inactive'],
      ['연결된 서버가 없는 판', { serverId: null }, 'server_missing'],
      ['접근할 수 없는 판', { allowedGroupIds: ['other'] }, 'no_access'],
    ])('판정에서 막힌 문서(%s)는 넘겨도 부르지 않는다', async (_name, board, expected) => {
      const { workboard, block } = await judge(workboardDoc(WB_TEXT, board));
      expect(block).toBe(expected);
      await expect(call(workboard)).rejects.toThrow(UNJUDGED);
      notCalled();
    });

    test('실행이 아닌 쓰임으로 읽은 문서 · 통과한 문서를 옮겨 담은 사본은 부르지 않는다', async () => {
      const opened = await judge(workboardDoc(WB_TEXT), 'open');
      expect(opened.block).toBeNull();
      await expect(call(opened.workboard)).rejects.toThrow(UNJUDGED);
      const passed = await judge(workboardDoc(WB_TEXT));
      expect(passed.block).toBeNull();
      await expect(call({ ...passed.workboard })).rejects.toThrow(UNJUDGED);
      notCalled();
    });

    test('문서가 아닌 값은 부르지 않는다', async () => {
      for (const notDoc of [null, undefined, WB_TEXT, {}]) {
        await expect(call(notDoc)).rejects.toThrow(UNJUDGED);
      }
      notCalled();
    });
  });
});
