/**
 * 채팅 도구 (#1284) — 요청자 권한으로 실행하고, 모델이 준 id·값은 전부 다시 검사한다.
 * 판을 여는 판정은 판정 파일(services/workboardUse)의 실물이 한다 (#1480) — 요청자를 지금 읽어(켜짐 · 승인) 판정한다.
 */
jest.mock('../services/modelMetadataService', () => ({ searchServerModels: jest.fn() }));
const { searchServerModels } = require('../services/modelMetadataService');
jest.mock('../middleware/auth', () => ({
  buildProjectListFilter: jest.requireActual('../middleware/auth').buildProjectListFilter,
  userHasWorkboardAccess: jest.requireActual('../middleware/auth').userHasWorkboardAccess,
  buildWorkboardAccessFilter: jest.requireActual('../middleware/auth').buildWorkboardAccessFilter,
  accountCanAct: jest.requireActual('../middleware/auth').accountCanAct,
}));
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn(), updateOne: jest.fn(async () => ({})) }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ exists: jest.fn() }));
let mockBackup = false;
let mockRestore = false;
jest.mock('../middleware/backupLock', () => ({ isBackupInProgress: () => mockBackup, isRestoreInProgress: () => mockRestore }));
jest.mock('../models/GeneratedImage', () => ({ find: jest.fn() }));
jest.mock('../models/GeneratedVideo', () => ({ find: jest.fn() }));
jest.mock('../models/GeneratedAudio', () => ({ find: jest.fn() }));
jest.mock('../services/workboardReadiness', () => ({ checkWorkboardReadiness: jest.fn() }));
jest.mock('../services/generationRequest', () => {
  class GenerationRequestError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  return { submitGenerationRequest: jest.fn(), GenerationRequestError };
});

const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const User = require('../models/User');
const ConversationJob = require('../models/ConversationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const { checkWorkboardReadiness } = require('../services/workboardReadiness');
const { submitGenerationRequest, GenerationRequestError } = require('../services/generationRequest');
const { createChatTools, TOOL_DEFINITIONS, MAX_FOUND_WORKBOARDS, MAX_GENERATIONS_PER_TURN } = require('../services/chatTools');

// 24자 hex — 도구가 id 형식을 검사한다
const id = (c) => c.charCodeAt(0).toString(16).padStart(2, '0').repeat(12);
const GROUP = id('g');
const user = { _id: id('1'), isAdmin: false, groupIds: [GROUP] };
// 판정 파일이 도구를 부를 때마다 지금 읽는 계정 문서 — 켜져 있고 승인된 계정 (요청의 인증과 같은 기준)
const account = { ...user, isActive: true, approvalStatus: 'approved' };
// 대화 — 판을 여는 판정은 이 대화의 주인으로 한다
const conversation = { _id: id('c'), userId: user._id, workboardId: id('p') };
// 계정을 지금 읽는 조회 — 판정 파일의 `User.findById(…).select(…)`
const accountIs = (doc) => User.findById.mockImplementation(() => ({ select: jest.fn(async () => doc) }));
const activeServer = { isActive: true, serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' };

const board = (c, extra = {}) => ({
  _id: id(c), name: `판 ${c}`, isActive: true, outputFormat: 'image', usageCount: 0,
  allowedGroupIds: [GROUP], serverId: activeServer, workflowData: '{"secret":"wf","text":"{{##prompt##}}"}', serverUrl: 'http://comfy.invalid',
  additionalInputFields: [
    { name: 'base_model', type: 'baseModel', defaultValue: 'm.safetensors' },
    { name: 'size', type: 'select', defaultValue: 'a', options: [{ key: 'A', value: 'a' }, { key: 'B', value: 'b' }] },
  ],
  ...extra,
});

const findChain = (docs) => { const chain = { sort: () => chain, populate: async () => docs }; return chain; };
const byIdChain = (doc) => { const chain = { populate: async () => doc, then: (res, rej) => Promise.resolve(doc).then(res, rej) }; return chain; };

// 도구가 여는 판 — 판정 파일이 식별자로 읽는다
const targetIs = (doc) => Workboard.findById.mockImplementation(() => byIdChain(doc));

// 대화 상대의 판정 (services/chatService 의 partnerNow 가 넘어온다). 판정 자체는 chatService.test.js 가 본다 —
// 여기서는 도구가 부를 때마다 이것부터 지나고 그 결과를 어떻게 쓰는지를 본다
const passed = (owner = { _id: user._id, isAdmin: false, groupIds: [GROUP] }) => ({ workboard: {}, block: null, owner });
let partnerNow;

let logs;
const make = (extra = {}) => createChatTools({ user, conversation, partnerNow, log: (l) => logs.push(l), ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  logs = [];
  mockBackup = false;
  mockRestore = false;
  accountIs(account);
  targetIs(null);
  partnerNow = jest.fn(async () => passed());
  ConversationJob.exists.mockImplementation(async () => ({ _id: conversation._id }));
  checkWorkboardReadiness.mockResolvedValue({ issues: [], unavailable: null });
  submitGenerationRequest.mockImplementation(async () => ({ _id: id('j'), status: 'pending' }));
});

test('도구 정의는 여섯 — 이름과 필수 인자', () => {
  expect(TOOL_DEFINITIONS.map((t) => [t.name, t.parameters.required])).toEqual([
    ['find_projects', []], ['find_workboards', ['output']], ['get_workboard', ['workboardId']], ['find_models', ['workboardId']], ['generate', ['workboardId']], ['get_job', ['jobId']],
  ]);
});

describe('find_workboards', () => {
  test('이름으로 고른 작업판은 사용량 순위가 낮아도 검색된다', async () => {
    const others = Array.from({ length: 14 }, () => board('a'));
    Workboard.find.mockReturnValue(findChain([...others, board('b')]));
    const result = await make().handlers.find_workboards({ output: 'image', name: '판 B' });
    expect(result.workboards.map(w => w.id)).toEqual([id('b')]);
  });

  test('접근·활성·출력 종류로 묻고, 서버가 꺼진 판은 뺀다', async () => {
    Workboard.find.mockReturnValue(findChain([board('a'), board('b', { serverId: { ...activeServer, isActive: false } }), board('d', { serverId: null })]));
    const r = await make().handlers.find_workboards({ output: 'image' });
    // 열 수 있는 판의 조건은 판정 파일의 것이다 — 켜짐 칸은 false 만 꺼진 것으로 읽는다 (#1480)
    expect(Workboard.find).toHaveBeenCalledWith({ allowedGroupIds: { $in: [GROUP] }, isActive: { $ne: false }, outputFormat: 'image' });
    expect(r.workboards.map((w) => w.id)).toEqual([id('a')]);
  });

  test('켜짐 칸이 비어 있는 서버(null)의 판은 빼지 않는다 — 판정과 같이 false 만 꺼진 것이다 (#1480)', async () => {
    Workboard.find.mockReturnValue(findChain([board('a', { serverId: { ...activeServer, isActive: null } }), board('b', { serverId: { ...activeServer, isActive: false } })]));
    const r = await make().handlers.find_workboards({ output: 'image' });
    expect(r.workboards.map((w) => w.id)).toEqual([id('a')]);
  });

  test('이미지 입력: needsImageInput=true 면 받는 판만, 아니면 이미지 없이 도는 판만', async () => {
    const plain = board('a');
    const optional = board('b', { additionalInputFields: [{ name: 'ref', type: 'image', required: false }] });
    const required = board('d', { additionalInputFields: [{ name: 'start', type: 'image', required: true, imageConfig: { maxImages: 2 } }] });
    Workboard.find.mockReturnValue(findChain([plain, optional, required]));
    const withImage = await make().handlers.find_workboards({ output: 'image', needsImageInput: true });
    expect(withImage.workboards.map((w) => w.id)).toEqual([id('b'), id('d')]);
    expect(withImage.workboards[1].imageInputs).toEqual([{ field: 'start', required: true, max: 2 }]);
    const without = await make().handlers.find_workboards({ output: 'image' });
    expect(without.workboards.map((w) => w.id)).toEqual([id('a'), id('b')]);
  });

  test('준비 검사: 문제가 확인된 판만 빼고, 확인 못 한 판은 남긴다 — 사유를 로그에', async () => {
    Workboard.find.mockReturnValue(findChain([board('a'), board('b'), board('d')]));
    checkWorkboardReadiness.mockImplementation(async ({ workboard }) => {
      if (String(workboard._id) === id('a')) return { issues: [{ code: 'NODE_MISSING' }], unavailable: null };
      if (String(workboard._id) === id('b')) return { issues: [], unavailable: 'ComfyUI 에 닿지 못해' };
      throw new Error('boom');
    });
    const r = await make().handlers.find_workboards({ output: 'image' });
    expect(r.workboards.map((w) => w.id)).toEqual([id('b'), id('d')]);
    expect(logs.find((l) => l.includes('readiness'))).toMatch(/asked=3 kept=2 unchecked=2 \(.*\) dropped=1 .*NODE_MISSING/);
  });

  test('준비 검사가 워크플로를 못 읽은 판은 "확인 못 함" — 빼지 않는다', async () => {
    Workboard.find.mockReturnValue(findChain([board('a'), board('b')]));
    checkWorkboardReadiness.mockImplementation(async ({ workboard }) => (String(workboard._id) === id('a')
      ? { issues: [{ code: 'WORKFLOW_PARSE_FAILED' }], unavailable: null }
      : { issues: [{ code: 'WORKFLOW_PARSE_FAILED' }, { code: 'VALUE_MISSING' }], unavailable: null }));
    const r = await make().handlers.find_workboards({ output: 'image' });
    expect(r.workboards.map((w) => w.id)).toEqual([id('a')]);
    expect(logs.find((l) => l.includes('readiness'))).toMatch(/kept=1 unchecked=1 \(판 a: WORKFLOW_PARSE_FAILED\) dropped=1 \(판 b: VALUE_MISSING\)/);
  });

  test('영상·오디오 첨부가 필수인 판은 어느 쪽으로도 나오지 않는다 (채팅에서 붙일 수 있는 것은 이미지뿐)', async () => {
    const upscale = board('a', { outputFormat: 'video', additionalInputFields: [{ name: 'src', type: 'video', required: true }] });
    const optionalAudio = board('b', { outputFormat: 'video', additionalInputFields: [{ name: 'bgm', type: 'audio', required: false }, { name: 'first', type: 'image' }] });
    Workboard.find.mockReturnValue(findChain([upscale, optionalAudio]));
    expect((await make().handlers.find_workboards({ output: 'video' })).workboards.map((w) => w.id)).toEqual([id('b')]);
    expect((await make().handlers.find_workboards({ output: 'video', needsImageInput: true })).workboards.map((w) => w.id)).toEqual([id('b')]);
  });

  test('사용량 순서를 지키고 상한까지만 — 더 있으면 알린다', async () => {
    const many = Array.from({ length: MAX_FOUND_WORKBOARDS + 3 }, (_, i) => board(String.fromCharCode(97 + i)));
    Workboard.find.mockReturnValue(findChain(many));
    const r = await make().handlers.find_workboards({ output: 'image' });
    expect(r.workboards.map((w) => w.id)).toEqual(many.slice(0, MAX_FOUND_WORKBOARDS).map((w) => String(w._id)));
    expect(r.more).toBe(3);
  });

  test('0건이어도 로그를 남기고 안내를 준다', async () => {
    Workboard.find.mockReturnValue(findChain([]));
    const r = await make().handlers.find_workboards({ output: 'video', needsImageInput: true });
    expect(r.workboards).toEqual([]);
    expect(r.note).toMatch(/이미지를 입력으로 받는/);
    expect(logs.find((l) => l.includes('find_workboards'))).toMatch(/accessible=0 serverActive=0 matched=0 returned=0/);
  });

  test('모르는 출력 종류(텍스트 포함)는 오류', async () => {
    expect((await make().handlers.find_workboards({ output: 'text' })).error).toBeDefined();
    expect(Workboard.find).not.toHaveBeenCalled();
  });
});

describe('get_workboard', () => {
  test('입력 칸·선택지·기본값만 — 워크플로·서버 주소·그룹은 내보내지 않는다', async () => {
    targetIs(board('a', { description: '설명', promptGeneratorInstructions: '영어로' }));
    const r = await make().handlers.get_workboard({ workboardId: id('a') });
    expect(r).toMatchObject({ id: id('a'), name: '판 a', output: 'image', promptRequired: true, promptInstructions: '영어로' });
    expect(r.fields).toEqual([
      { name: 'base_model', type: 'baseModel', required: false, default: 'm.safetensors' },
      { name: 'size', type: 'select', required: false, default: 'a', options: ['a', 'b'] },
    ]);
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/secret|comfy\.invalid|allowedGroupIds/);
  });

  test.each([
    ['없는 판', null],
    ['권한 없는 판', board('a', { allowedGroupIds: [id('x')] })],
    ['꺼진 판', board('a', { isActive: false })],
  ])('%s — 같은 말로 거절', async (_, doc) => {
    targetIs(doc);
    const r = await make().handlers.get_workboard({ workboardId: id('a') });
    expect(r).toEqual({ error: '쓸 수 없는 작업판입니다. find_workboards 로 다시 찾으세요.' });
  });

  test('텍스트 판과 형식이 틀린 id 는 거절', async () => {
    targetIs(board('a', { outputFormat: 'text' }));
    expect((await make().handlers.get_workboard({ workboardId: id('a') })).error).toMatch(/생성용이 아닙니다/);
    expect((await make().handlers.get_workboard({ workboardId: 'w1' })).error).toMatch(/올바르지 않습니다/);
    expect((await make().handlers.get_workboard({})).error).toMatch(/올바르지 않습니다/);
  });
});

describe('generate', () => {
  beforeEach(() => targetIs(board('a')));

  test.each([
    ['sky\nNegative prompt: blur, haze', undefined, 'sky', 'blur, haze'],
    ['sky\r\n**Negative Prompt:**\r\nblur', undefined, 'sky', 'blur'],
    ['sky\n네거티브 프롬프트: 흐림', 'noise', 'sky', 'noise'],
    ['sky\n부정 프롬프트: 흐림', '', 'sky', ''],
    ['sign saying "Negative prompt: blur"', undefined, 'sign saying "Negative prompt: blur"', undefined],
    ['sky\nno text, no watermark', undefined, 'sky\nno text, no watermark', undefined],
  ])('이미지 생성 도구에서 본문과 부정 칸 분리 %j', async (prompt, negativePrompt, positive, negative) => {
    const args = { workboardId: id('a'), prompt, negativePrompt };
    await make().handlers.generate(args);
    expect(submitGenerationRequest.mock.calls[0][0].body).toMatchObject({ prompt: positive, negativePrompt: negative });
    expect(args).toEqual({ workboardId: id('a'), prompt, negativePrompt });
  });

  test.each([
    ['sky\n\nworst quality, blur', undefined, 'sky'],
    ['sky\r\n  noise  ', 'noise', 'sky'],
    ['sky\nworst quality, blur', '', 'sky'],
    ['sky\nworst quality, blur', 'noise', 'sky'],
    ['sky\nnoise\nhaze', 'noise\nhaze', 'sky'],
    ['sky, worst quality, blur', undefined, 'sky, worst quality, blur'],
    ['sky\nblur', undefined, 'sky\nblur'],
    ['sky\nnoise\nrain', 'noise', 'sky\nnoise\nrain'],
    ['noise', 'noise', 'noise'],
  ])('구분 문구 없는 마지막 문단은 부정 칸 전체와 일치할 때만 제거 %j', async (prompt, negativePrompt, expected) => {
    targetIs(board('a', { defaultNegativePrompt: 'worst quality, blur' }));
    await make().handlers.generate({ workboardId: id('a'), prompt, negativePrompt });
    expect(submitGenerationRequest.mock.calls[0][0].body).toMatchObject({ prompt: expected, negativePrompt });
  });

  test.each(['worst quality, low quality, blur', '(bad anatomy:1.2), extra fingers'])(
    '기본값과 다른 부정 태그 줄은 등록 전에 재작성 요청하고 수정된 작업만 한 번 등록 %s', async tail => {
      targetIs(board('a', { defaultNegativePrompt: 'watermark' }));
      const tools = make();
      const result = await tools.handlers.generate({ workboardId: id('a'), prompt: 'sky\n' + tail });
      expect(result.error).toContain('negativePrompt');
      expect(submitGenerationRequest).not.toHaveBeenCalled();
      expect(tools.state.generations).toBe(0);
      await tools.handlers.generate({ workboardId: id('a'), prompt: 'sky', negativePrompt: tail });
      expect(submitGenerationRequest).toHaveBeenCalledTimes(1);
      expect(submitGenerationRequest.mock.calls[0][0].body).toMatchObject({ prompt: 'sky', negativePrompt: tail });
    });

  test('영상의 여러 줄 프롬프트는 그대로 보낸다', async () => {
    targetIs(board('a', { outputFormat: 'video' }));
    const prompt = 'scene\nNegative prompt: blur';
    await make().handlers.generate({ workboardId: id('a'), prompt });
    expect(submitGenerationRequest.mock.calls[0][0].body.prompt).toBe(prompt);
  });

  test('기본값을 채워 등록하고, 작업을 대화에 잇고, id 만 바로 돌려준다', async () => {
    const onJob = jest.fn();
    const tools = make({ onJob });
    const r = await tools.handlers.generate({ workboardId: id('a'), prompt: 'a cat', params: { size: 'B' } });
    expect(submitGenerationRequest).toHaveBeenCalledWith({
      user,
      body: {
        workboardId: id('a'), prompt: 'a cat', negativePrompt: undefined, randomSeed: true,
        additionalParams: { base_model: 'm.safetensors', size: { key: 'B', value: 'b' } },
      },
      // 대화 연결은 등록과 함께 적는다 (#1342) — 등록 뒤에 따로 쓰지 않는다
      marker: { conversationId: conversation._id },
    });
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
    expect(r).toMatchObject({ jobId: id('j'), status: 'pending', workboard: { id: id('a'), name: '판 a', output: 'image' } });
    expect(tools.state).toEqual({ generations: 1, jobIds: [id('j')] });
    expect(onJob).toHaveBeenCalledTimes(1);
  });

  test('판을 읽는 사이 턴이 넘어갔으면 등록하지 않는다 — 등록 직전에 한 번 더 본다 (#1342)', async () => {
    ConversationJob.exists.mockResolvedValueOnce(true).mockResolvedValueOnce(null);
    const tools = make();
    const r = await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(r.error).toMatch(/더는 유효하지 않습니다/);
    expect(ConversationJob.exists).toHaveBeenCalledTimes(2);
    expect(submitGenerationRequest).not.toHaveBeenCalled();
    expect(tools.state.generations).toBe(0);
  });

  test('없는 칸·선택지 밖 값은 등록하지 않고 무엇이 틀렸는지 돌려준다', async () => {
    const tools = make();
    const r = await tools.handlers.generate({ workboardId: id('a'), prompt: 'p', params: { size: 'huge', cfg: 7 } });
    expect(r.error).toBeDefined();
    expect(r.details).toHaveLength(2);
    expect(submitGenerationRequest).not.toHaveBeenCalled();
    expect(tools.state.generations).toBe(0);
  });

  test('등록 쪽 검증 거절은 문구 그대로 돌려주고 횟수에 세지 않는다', async () => {
    submitGenerationRequest.mockRejectedValue(new GenerationRequestError(400, '필수 첨부가 누락되었습니다: 시작 이미지'));
    const tools = make();
    const r = await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(r).toEqual({ error: '필수 첨부가 누락되었습니다: 시작 이미지' });
    expect(tools.state.generations).toBe(0);
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
  });

  test('검증이 아닌 오류는 올려 보낸다 (루프가 handler_error 로 돌려준다)', async () => {
    submitGenerationRequest.mockRejectedValue(new Error('redis down'));
    await expect(make().handlers.generate({ workboardId: id('a'), prompt: 'p' })).rejects.toThrow('redis down');
  });

  test('권한 없는 판에는 등록하지 않는다', async () => {
    targetIs(board('a', { allowedGroupIds: [] }));
    const r = await make().handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(r.error).toMatch(/쓸 수 없는 작업판/);
    expect(submitGenerationRequest).not.toHaveBeenCalled();
  });

  test(`한 턴에 ${MAX_GENERATIONS_PER_TURN}개까지 — 넘으면 등록하지 않고 오류`, async () => {
    const tools = make();
    for (let i = 0; i < MAX_GENERATIONS_PER_TURN; i += 1) {
      expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).jobId).toBeDefined();
    }
    const over = await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(over.error).toMatch(/까지만/);
    expect(submitGenerationRequest).toHaveBeenCalledTimes(MAX_GENERATIONS_PER_TURN);
  });

});

describe('get_job', () => {
  const lean = (doc) => ({ lean: async () => doc });

  test('작업 오류 문구의 서버 주소는 가려서 돌려준다 (#1342)', async () => {
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'failed', error: { message: 'connect ECONNREFUSED 192.0.2.20:8188' } }));
    const r = await make().handlers.get_job({ jobId: id('j') });
    expect(r.error).toBe('connect ECONNREFUSED [주소 가림]');
  });

  // 있는 것만 돌려주는 가짜 조회 — 조건의 id 중 present 에 든 것만
  const having = (present) => (filter) => ({ select: () => ({ lean: async () => filter._id.$in.filter((x) => present.includes(x)).map((x) => ({ _id: x })) }) });
  beforeEach(() => {
    GeneratedImage.find.mockImplementation(having([id('r')]));
    GeneratedVideo.find.mockImplementation(having([]));
    GeneratedAudio.find.mockImplementation(having([]));
  });

  test('지운 생성물의 id 는 돌려주지 않는다 — 작업에 적힌 순서는 지킨다 (#1331)', async () => {
    GeneratedImage.find.mockImplementation(having([id('c'), id('a')]));
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'completed', progress: 100, resultImages: [id('a'), null, id('b'), id('c')], resultVideos: [id('d')], resultAudios: [null] }));
    const r = await make().handlers.get_job({ jobId: id('j') });
    expect(r.resultImageIds).toEqual([id('a'), id('c')]);
    expect(r.resultVideoIds).toEqual([]);
    expect(GeneratedAudio.find).not.toHaveBeenCalled(); // 결과가 없는 종류는 조회하지 않는다
  });

  test('내 작업의 상태와 결과 id', async () => {
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'completed', progress: 100, resultImages: [id('r')], resultVideos: [] }));
    expect(await make().handlers.get_job({ jobId: id('j') })).toEqual({
      jobId: id('j'), status: 'completed', progress: 100, resultImageIds: [id('r')], resultVideoIds: [], resultAudioIds: [],
    });
  });

  test('남의 작업·없는 작업·틀린 id 는 내용을 주지 않는다', async () => {
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: id('9'), status: 'completed' }));
    expect(await make().handlers.get_job({ jobId: id('j') })).toEqual({ error: '작업을 찾을 수 없습니다.' });
    ImageGenerationJob.findById.mockReturnValue(lean(null));
    expect(await make().handlers.get_job({ jobId: id('j') })).toEqual({ error: '작업을 찾을 수 없습니다.' });
    expect((await make().handlers.get_job({ jobId: 'job-1' })).error).toMatch(/올바르지 않습니다/);
  });
});

describe('병합 전 전체 리뷰 반영 (#1340)', () => {
  const lean = (doc) => ({ lean: async () => doc });
  beforeEach(() => targetIs(board('a')));
  const generate = (extra) => make(extra).handlers.generate({ workboardId: id('a'), prompt: 'p' });
  const notRegistered = () => expect(submitGenerationRequest).not.toHaveBeenCalled();

  test.each([['백업', () => { mockBackup = true; }], ['복원', () => { mockRestore = true; }]])('%s 중에는 생성을 등록하지 않는다', async (_n, arrange) => {
    arrange();
    expect((await generate()).error).toMatch(/백업 또는 복원 중/);
    notRegistered();
  });

  test('대화가 지워졌거나 턴이 더는 응답 중이 아니면 등록하지 않는다', async () => {
    ConversationJob.exists.mockResolvedValue(null);
    expect((await generate()).error).toMatch(/더는 유효하지 않습니다/);
    expect(ConversationJob.exists).toHaveBeenCalledWith({ _id: conversation._id, status: 'processing' });
    notRegistered();
  });

  test('턴 표가 있으면 표까지 맞아야 이 턴의 것이다 — 넘겨받은 쪽의 processing 에 속지 않는다 (#1397)', async () => {
    ConversationJob.exists.mockResolvedValue(null);
    const r = await make({ turnToken: 'tok-1' }).handlers.generate({ workboardId: id('a'), prompt: '고양이' });
    expect(r.error).toMatch(/더는 유효하지 않습니다/);
    expect(ConversationJob.exists).toHaveBeenCalledWith({ _id: conversation._id, status: 'processing', turnToken: 'tok-1' });
    notRegistered();
  });

  test('턴 기한이 지났으면 등록하지 않는다', async () => {
    expect((await generate({ deadlineAt: Date.now() - 1 })).error).toMatch(/더는 유효하지 않습니다/);
    notRegistered();
  });

  test('턴 도중 그룹에서 빠졌으면 그 판을 더는 못 쓴다 — 요청을 받을 때의 권한으로 판정하지 않는다', async () => {
    accountIs({ ...account, groupIds: [] });
    const tools = make();
    expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).error).toMatch(/쓸 수 없는 작업판/);
    expect((await tools.handlers.get_workboard({ workboardId: id('a') })).error).toMatch(/쓸 수 없는 작업판/);
    notRegistered();
  });

  // 도구는 부를 때마다 대화 상대의 판정부터 지난다 — 모델을 부르기 직전과 같은 판정이다 (#1480). 막히면 어느 도구도 돌지 않는다
  const PARTNER_GONE = '대화 상대 작업판을 더는 쓸 수 없어 이 대화를 이어갈 수 없습니다.';
  const allTools = async (tools) => [
    await tools.handlers.find_projects(),
    await tools.handlers.find_workboards({ output: 'image' }),
    await tools.handlers.get_workboard({ workboardId: id('a') }),
    await tools.handlers.find_models({ workboardId: id('a') }),
    await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' }),
    await tools.handlers.get_job({ jobId: id('j') }),
  ];
  const nothingRead = () => {
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(ImageGenerationJob.findById).not.toHaveBeenCalled();
    notRegistered();
  };

  test.each([
    ['대화 상대가 막혔다', { workboard: null, block: 'inactive', owner: { _id: user._id, isAdmin: false, groupIds: [GROUP] } }, PARTNER_GONE],
    ['대화 상대가 다른 서버로 옮겨졌다', { workboard: null, block: 'other_server', owner: { _id: user._id, isAdmin: false, groupIds: [GROUP] } }, PARTNER_GONE],
    ['계정을 쓸 수 없다 (주인으로 읽히지 않는다)', { workboard: null, block: 'no_access', owner: null }, '계정을 쓸 수 없습니다.'],
    ['판정 조회가 실패했다', { workboard: null, block: 'check_failed', owner: null, checkFailed: true }, '지금은 대화 상대 작업판을 확인할 수 없습니다. 사용자에게 잠시 뒤 다시 요청해 달라고 알리세요.'],
  ])('%s — 모든 도구가 돌지 않고 판 · 작업을 읽지 않는다', async (_n, judged, message) => {
    partnerNow.mockResolvedValue(judged);
    Workboard.find.mockReturnValue(findChain([board('a')]));
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'completed' }));
    expect(await allTools(make())).toEqual(TOOL_DEFINITIONS.map(() => ({ error: message })));
    expect(searchServerModels).not.toHaveBeenCalled();
    expect(partnerNow).toHaveBeenCalledTimes(TOOL_DEFINITIONS.length);
    nothingRead();
  });

  // 계정은 요청의 인증과 같은 기준으로 본다 — 켜져 있고 승인된 계정만. 대화 상대의 판정을 지난 뒤에 판을 여는 판정에서도 판정 파일이
  // 주인을 다시 읽는다 (그사이 승인이 풀린 경우)
  test.each([
    ['지워진 계정', null],
    ['꺼진 계정', { ...account, isActive: false }],
    ['승인을 기다리는 계정', { ...account, approvalStatus: 'pending' }],
    ['승인이 거절된 계정', { ...account, approvalStatus: 'rejected' }],
  ])('판을 여는 판정에서 %s 이면 판을 주지 않는다', async (_n, fresh) => {
    accountIs(fresh);
    const tools = make();
    expect((await tools.handlers.get_workboard({ workboardId: id('a') })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect(Workboard.findById).not.toHaveBeenCalled(); // 주인으로 읽히지 않는 계정이면 판을 읽지 않는다
    notRegistered();
  });

  test('도구마다 대화 상대를 먼저 판정하고, 판을 여는 도구는 대화의 주인으로 그 판을 판정한다', async () => {
    Workboard.find.mockReturnValue(findChain([]));
    ImageGenerationJob.findById.mockReturnValue(lean(null));
    const order = [];
    partnerNow.mockImplementation(async () => { order.push('partner'); return passed(); });
    User.findById.mockImplementation((who) => { order.push(`owner:${String(who)}`); return { select: async () => account }; });
    const tools = make({ user: { ...user, _id: id('9') } }); // 요청자 값이 아니라 대화의 주인으로 판정한다
    await tools.handlers.find_workboards({ output: 'image' });
    await tools.handlers.get_job({ jobId: id('j') });
    await tools.handlers.get_workboard({ workboardId: id('a') });
    await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(order).toEqual(['partner', 'partner', 'partner', `owner:${user._id}`, 'partner', `owner:${user._id}`]);
    expect(Workboard.findById.mock.calls.map((c) => String(c[0]))).toEqual([id('a'), id('a')]);
  });

  test('판 찾기의 조건은 대화 상대 판정이 지금 읽은 주인 값으로 만든다 — 턴을 시작할 때의 그룹이 아니다', async () => {
    const OTHER = id('h');
    partnerNow.mockResolvedValue(passed({ _id: user._id, isAdmin: false, groupIds: [OTHER] }));
    Workboard.find.mockReturnValue(findChain([]));
    await make().handlers.find_workboards({ output: 'image' });
    expect(Workboard.find).toHaveBeenCalledWith({ allowedGroupIds: { $in: [OTHER] }, isActive: { $ne: false }, outputFormat: 'image' });
  });

  test('판을 여는 판정의 조회가 실패하면 고정된 안내 — 조회 오류의 글은 도구 결과에 싣지 않고 로그에만', async () => {
    Workboard.findById.mockImplementation(() => { throw new Error('mongo-internal:27017 down'); });
    const tools = make();
    for (const r of [await tools.handlers.get_workboard({ workboardId: id('a') }), await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })]) {
      expect(r).toEqual({ error: '지금은 이 작업판을 확인할 수 없습니다. 사용자에게 잠시 뒤 다시 요청해 달라고 알리세요.' });
    }
    expect(logs.filter((l) => /작업판 판정 조회 실패 .*mongo-internal/.test(l))).toHaveLength(2);
    notRegistered();
  });

  test('대화 상대의 판정 없이는 도구를 만들지 않는다', () => {
    expect(() => createChatTools({ user, conversation, log: () => {} })).toThrow(/partnerNow/);
  });

  test('생성 요청은 판정이 지금 읽은 사용자 값으로 낸다 — 턴을 시작할 때의 값이 아니다', async () => {
    const OTHER = id('h');
    accountIs({ ...account, groupIds: [GROUP, OTHER] });
    await generate();
    const sent = submitGenerationRequest.mock.calls[0][0].user;
    expect(sent).toEqual({ _id: user._id, isAdmin: false, groupIds: [GROUP, OTHER] });
    expect(sent).not.toBe(user);
  });

  test.each([['꺼진 서버', { ...activeServer, isActive: false }], ['서버 없음', null]])('%s 의 판은 id 로 바로 불러도 못 쓴다', async (_n, serverId) => {
    targetIs(board('a', { serverId }));
    expect((await generate()).error).toMatch(/쓸 수 없는 작업판/);
    notRegistered();
  });

  test('등록 도중 검증 밖의 오류가 나도 턴당 상한에 센다 — 대기열에는 들어갔을 수 있다', async () => {
    submitGenerationRequest.mockRejectedValue(new Error('usage update failed'));
    const tools = make();
    for (let i = 0; i < MAX_GENERATIONS_PER_TURN; i += 1) {
      await expect(tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).rejects.toThrow('usage update failed');
    }
    expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).error).toMatch(/까지만 만들 수 있습니다/);
    expect(submitGenerationRequest).toHaveBeenCalledTimes(MAX_GENERATIONS_PER_TURN);
  });

  test('검증에서 거절된 요청은 상한에 세지 않는다 — 모델이 고쳐 다시 부를 수 있다', async () => {
    submitGenerationRequest.mockRejectedValue(new GenerationRequestError(400, '지원하지 않는 값입니다'));
    const tools = make();
    for (let i = 0; i < MAX_GENERATIONS_PER_TURN + 2; i += 1) {
      expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).error).toBe('지원하지 않는 값입니다');
    }
  });

  test('get_job — 내 작업이어도 이 대화에서 만든 것이 아니면 주지 않는다', async () => {
    for (const conversationId of [id('z'), undefined, null]) {
      ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId, status: 'completed', resultImages: [id('r')] }));
      expect(await make().handlers.get_job({ jobId: id('j') })).toEqual({ error: '작업을 찾을 수 없습니다.' });
    }
  });
});

describe('find_models — 작업판별 베이스 모델 검색과 생성', () => {
  const workboardId = id('a');
  const filename = board('a').additionalInputFields[0].defaultValue;
  const file = folder => `${folder}\\${filename}`;
  const available = (...names) => searchServerModels.mockResolvedValue({ models: names.map(filename => ({ filename })) });
  const run = query => make().handlers.generate({ workboardId, params: { base_model: query } });

  beforeEach(() => {
    targetIs(board('a', { serverId: { ...activeServer, _id: id('s') } }));
    available(file('folder'));
  });

  test('판을 실행할 수 없으면 캐시도 읽지 않는다', async () => {
    targetIs(board('a', { isActive: false }));
    expect((await make().handlers.find_models({ workboardId })).error).toBeDefined();
    expect(searchServerModels).not.toHaveBeenCalled();
  });

  test('모델 칸이 없거나 검색 인자가 잘못되면 조회하지 않는다', async () => {
    const { find_models } = make().handlers;
    for (const args of [{ page: -1 }, { query: {} }, { query: '../' }, { query: 'x'.repeat(513) }]) {
      expect((await find_models({ workboardId, ...args })).error).toBeDefined();
    }
    targetIs(board('a', { additionalInputFields: [] }));
    expect((await find_models({ workboardId })).error).toBeDefined();
    expect(searchServerModels).not.toHaveBeenCalled();
  });

  test('화면 선택기와 같은 로더, 폴더, 타입, 노출 목록을 적용하고 실제 서버 경로로 등록한다', async () => {
    const whitelist = [file('folder').replace('\\', '/')];
    targetIs(board('a', {
      serverId: { ...activeServer, _id: id('s') },
      workflowData: JSON.stringify({ 1: { class_type: 'UNETLoader', inputs: { unet_name: '{{##base_model##}}' } } }),
      allowedModelTypes: ['type'], allowedModelFolders: ['folder'], modelExposurePolicy: 'whitelist', modelWhitelist: whitelist,
    }));
    const result = await run(file('FOLDER').replace('\\', '\\\\'));
    expect(searchServerModels).toHaveBeenCalledWith(id('s'), expect.objectContaining({
      source: 'diffusion_models', allowedFolders: ['folder'], allowedBaseModels: ['type'],
      outputFormat: 'image', serverType: 'ComfyUI', whitelist,
    }));
    expect(result.model).toBe(file('folder'));
    expect(submitGenerationRequest.mock.calls[0][0].body.additionalParams.base_model).toBe(file('folder'));
  });

  test('모든 페이지에서 후보를 찾으며 같은 파일명이 여러 폴더에 있으면 자동 선택하지 않는다', async () => {
    available(...Array.from({ length: 12 }, (_, i) => file(String(i))));
    const second = await make().handlers.find_models({ workboardId, page: 2 });
    expect(second).toMatchObject({ total: 12, page: 2, match: null, field: 'base_model' });
    expect(second.models).toHaveLength(2);
    expect((await run(filename)).error).toBeDefined();
    expect(submitGenerationRequest).not.toHaveBeenCalled();
    expect((await run(second.models[1])).model).toBe(second.models[1]);
  });

  test('표시 이름과 공백을 맞추고, 한 글자 오타도 유일한 경우에만 보정한다', async () => {
    searchServerModels.mockResolvedValue({ models: [{ filename, civitai: { name: 'Display Name', description: 'private' } }] });
    const result = await make().handlers.find_models({ workboardId, query: 'display-name' });
    expect(result.match).toBe(filename);
    expect(JSON.stringify(result)).not.toContain('private');
    available(file('folder'));
    expect((await run('folxer m')).model).toBe(file('folder'));
  });

  test('다른 버전, 없는 이름, 빈 캐시는 기본값으로 대체하지 않는다', async () => {
    available(file('folder10'));
    expect((await run('folder1')).error).toBeDefined();
    expect((await run('missing')).error).toBeDefined();
    available();
    expect((await run(filename)).error).toBeDefined();
    expect(submitGenerationRequest).not.toHaveBeenCalled();
  });

  test('모델을 지정하지 않으면 검색 없이 원래 기본값을 사용한다', async () => {
    await make().handlers.generate({ workboardId });
    expect(searchServerModels).not.toHaveBeenCalled();
    expect(submitGenerationRequest.mock.calls[0][0].body.additionalParams.base_model).toBe(filename);
  });
});

test('프로젝트 검색은 계정 범위와 이름을 함께 보고 생성에 선택한 ID를 넘긴다', async () => {
  const Project = require('../models/Project');
  const find = jest.spyOn(Project, 'find').mockReturnValue({
    select() { return this; }, sort() { return this; }, limit() { return this; },
    lean: async () => [{ _id: id('d'), name: '등대', private: true }],
  });
  const tools = make();
  const result = await tools.handlers.find_projects({ name: '등대' });
  expect(find.mock.calls[0][0].$or).toContainEqual({ userId: user._id });
  expect(result.projects).toEqual([{ id: id('d'), name: '등대' }]);
  find.mockRestore();
  targetIs(board('a'));
  await tools.handlers.generate({ workboardId: id('a'), prompt: 'p', projectId: id('d') });
  expect(submitGenerationRequest.mock.calls[0][0].body.projectId).toBe(id('d'));
});
