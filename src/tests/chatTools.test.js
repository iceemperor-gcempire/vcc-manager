/**
 * 채팅 도구 (#1284) — 요청자 권한으로 실행하고, 모델이 준 id·값은 전부 다시 검사한다.
 * 판을 여는 판정은 판정 파일(services/workboardUse)의 실물이 한다 (#1480) — 요청자를 지금 읽어(켜짐 · 승인) 판정한다.
 */
jest.mock('../middleware/auth', () => ({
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
// 대화 상대 판 — 판이 없는 도구(판 찾기 · 작업 보기)는 이 판을 대화 주인으로 판정한다
const PARTNER = id('p');
const conversation = { _id: id('c'), userId: user._id, workboardId: PARTNER };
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

// 대화 상대 판 — 텍스트 판. 판정 파일이 식별자로 읽는다
const partnerBoard = (extra = {}) => board('p', { outputFormat: 'text', serverId: { isActive: true, serverType: 'OpenAI Compatible' }, ...extra });
let mockPartner;
let mockTarget;
const byKey = () => Workboard.findById.mockImplementation((key) => byIdChain(String(key) === PARTNER ? mockPartner : mockTarget));
// 도구가 여는 판 (대화 상대가 아닌 식별자로 읽힐 때)
const targetIs = (doc) => { mockTarget = doc; byKey(); };
const partnerIs = (doc) => { mockPartner = doc; byKey(); };

let logs;
const make = (extra = {}) => createChatTools({ user, conversation, log: (l) => logs.push(l), ...extra });

beforeEach(() => {
  jest.clearAllMocks();
  logs = [];
  mockBackup = false;
  mockRestore = false;
  accountIs(account);
  mockTarget = null;
  partnerIs(partnerBoard());
  ConversationJob.exists.mockImplementation(async () => ({ _id: conversation._id }));
  checkWorkboardReadiness.mockResolvedValue({ issues: [], unavailable: null });
  submitGenerationRequest.mockImplementation(async () => ({ _id: id('j'), status: 'pending' }));
});

test('도구 정의는 넷 — 이름과 필수 인자', () => {
  expect(TOOL_DEFINITIONS.map((t) => [t.name, t.parameters.required])).toEqual([
    ['find_workboards', ['output']], ['get_workboard', ['workboardId']], ['generate', ['workboardId']], ['get_job', ['jobId']],
  ]);
});

describe('find_workboards', () => {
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
    });
    expect(ImageGenerationJob.updateOne).toHaveBeenCalledWith({ _id: id('j') }, { $set: { conversationId: conversation._id } });
    expect(r).toMatchObject({ jobId: id('j'), status: 'pending', workboard: { id: id('a'), name: '판 a', output: 'image' } });
    expect(tools.state).toEqual({ generations: 1, jobIds: [id('j')] });
    expect(onJob).toHaveBeenCalledTimes(1);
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

  test('대화 연결이 실패해도 등록된 작업은 돌려준다', async () => {
    ImageGenerationJob.updateOne.mockRejectedValueOnce(new Error('write failed'));
    const r = await make().handlers.generate({ workboardId: id('a'), prompt: 'p' });
    expect(r.jobId).toBe(id('j'));
    expect(logs.some((l) => l.includes('잇지 못함'))).toBe(true);
  });
});

describe('get_job', () => {
  const lean = (doc) => ({ lean: async () => doc });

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

  // 계정은 요청의 인증과 같은 기준으로 본다 — 켜져 있고 승인된 계정만 (#1480). 승인이 풀린 계정도 꺼진 계정과 같다
  test.each([
    ['지워진 계정', null],
    ['꺼진 계정', { ...account, isActive: false }],
    ['승인을 기다리는 계정', { ...account, approvalStatus: 'pending' }],
    ['승인이 거절된 계정', { ...account, approvalStatus: 'rejected' }],
  ])('%s 이면 어떤 판도 주지 않고 작업도 알려 주지 않는다', async (_n, fresh) => {
    accountIs(fresh);
    Workboard.find.mockReturnValue(findChain([board('a')]));
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'completed' }));
    const tools = make();
    expect((await tools.handlers.find_workboards({ output: 'image' })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect((await tools.handlers.get_workboard({ workboardId: id('a') })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect((await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect((await tools.handlers.get_job({ jobId: id('j') })).error).toMatch(/계정을 쓸 수 없습니다/);
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled(); // 주인으로 읽히지 않는 계정이면 판을 읽지 않는다
    expect(ImageGenerationJob.findById).not.toHaveBeenCalled();
    notRegistered();
  });

  test('도구는 대화의 주인으로 판정한다 — 판을 여는 도구는 그 판으로, 판이 없는 도구는 대화 상대 판으로', async () => {
    Workboard.find.mockReturnValue(findChain([]));
    ImageGenerationJob.findById.mockReturnValue(lean(null));
    const tools = make();
    await tools.handlers.find_workboards({ output: 'image' });
    await tools.handlers.get_job({ jobId: id('j') });
    await tools.handlers.get_workboard({ workboardId: id('a') });
    await tools.handlers.generate({ workboardId: id('a'), prompt: 'p' });
    // 도구를 부를 때마다 주인을 읽는다 (판정 파일이 읽는다)
    expect(User.findById.mock.calls.map((c) => String(c[0]))).toEqual([user._id, user._id, user._id, user._id]);
    expect(Workboard.findById.mock.calls.map((c) => String(c[0]))).toEqual([PARTNER, PARTNER, id('a'), id('a')]);
  });

  // 판이 없는 도구는 대화 상대 판으로 판정한다 — 모델을 부르기 직전의 판정과 같다. 막히면 그 도구도 돌지 않는다
  test.each([
    ['접근 그룹에서 빠진 대화 상대', () => partnerBoard({ allowedGroupIds: [id('x')] })],
    ['꺼진 대화 상대', () => partnerBoard({ isActive: false })],
    ['지워진 대화 상대', () => null],
    ['서버가 꺼진 대화 상대', () => partnerBoard({ serverId: { isActive: false, serverType: 'OpenAI Compatible' } })],
  ])('%s — 판 찾기 · 작업 보기는 돌지 않는다', async (_n, make2) => {
    partnerIs(make2());
    Workboard.find.mockReturnValue(findChain([board('a')]));
    ImageGenerationJob.findById.mockReturnValue(lean({ _id: id('j'), userId: user._id, conversationId: conversation._id, status: 'completed' }));
    const tools = make();
    expect(await tools.handlers.find_workboards({ output: 'image' })).toEqual({ error: '대화 상대 작업판을 더는 쓸 수 없어 이 대화를 이어갈 수 없습니다.' });
    expect(await tools.handlers.get_job({ jobId: id('j') })).toEqual({ error: '대화 상대 작업판을 더는 쓸 수 없어 이 대화를 이어갈 수 없습니다.' });
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(ImageGenerationJob.findById).not.toHaveBeenCalled();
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
