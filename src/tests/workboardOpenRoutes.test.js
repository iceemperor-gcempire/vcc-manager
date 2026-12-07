/**
 * 작업판을 여는 길 (#1431) — GET /api/workboards/:id · GET /api/workboards/:id/lora-models
 * · POST /api/workboards/:id/lora-models/refresh
 *
 * 읽는 두 길은 "열 수 있는 판인가"(있는가 · 접근 그룹 · 활성)를 판정 파일에 맡긴다. 여기서는 일반 사용자로 불러
 * 막히는 경우마다 무엇으로 답하는지와, 막힌 요청이 판의 내용을 읽으러 가지 않는지를 본다.
 * 접근 판정과 판정 파일은 실물을 쓴다 — 관리자는 접근 검사를 건너뛰므로 관리자로만 보면 아무것도 확인되지 않는다.
 * LoRA 캐시 갱신은 서버를 동기화시키는 일이라 관리자만 하고, 같은 판정으로 판을 읽는다 (관리자 검사도 실물이다).
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    requireNonApiKeyAuth: (req, res, next) => next(),
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    requireAdmin: actual.requireAdmin,
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
    buildWorkboardAccessFilter: actual.buildWorkboardAccessFilter,
  };
});
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn() }));
jest.mock('../models/Server', () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn() }));
jest.mock('../models/Group', () => ({ findDefault: jest.fn().mockResolvedValue(null) }));
jest.mock('../models/ImageGenerationJob', () => ({ countDocuments: jest.fn().mockResolvedValue(0) }));
jest.mock('../models/ServerLoraCache', () => ({}));
jest.mock('../services/deletionGuards', () => ({ findWorkboardUsers: jest.fn(), describeUsers: jest.fn(() => '') }));
jest.mock('../services/loraMetadataService', () => ({ searchServerLoras: jest.fn(), syncServerLoras: jest.fn() }));
jest.mock('../services/openAIChatService', () => ({}));
jest.mock('../services/geminiService', () => ({}));
jest.mock('../services/comfyUIService', () => ({}));
jest.mock('../services/workflowConverterService', () => ({}));

const Workboard = require('../models/Workboard');
const loraMetadataService = require('../services/loraMetadataService');

const ID = { board: '6a0000000000000000000001', server: '6b0000000000000000000001' };

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const stranger = { _id: 'u2', isAdmin: false, groupIds: ['g9'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

// 문서 흉내 — 판정 뒤에 무엇을 붙였는지 적어 둔다
function boardDoc(extra = {}) {
  const plain = {
    _id: ID.board,
    name: '판',
    isActive: true,
    allowedGroupIds: ['g1'],
    outputFormat: 'image',
    workflowData: '{}',
    serverId: { _id: ID.server, name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' },
    loraExposurePolicy: 'all',
    allowedLoraFolders: [],
    ...extra,
  };
  const doc = { ...plain };
  doc.populate = jest.fn(async () => doc);
  // 응답에 실을 때는 응답으로 나갈 꼴(toJSON)을 지난다
  doc.toJSON = () => ({ ...plain });
  return doc;
}

// Mongoose 쿼리 흉내 — 무엇을 골라 읽고 무엇을 붙였는지 적어 둔다
function findsOne(result) {
  const calls = { select: [], populate: [] };
  const chain = {
    calls,
    select: (arg) => { calls.select.push(arg); return chain; },
    populate: (...args) => { calls.populate.push(args); return chain; },
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  Workboard.findById.mockReturnValue(chain);
  return chain;
}

function createApp() {
  const app = express();
  app.use(express.json());
  // 전역 인증이 하는 일 — 요청에 사용자를 싣는다. 관리자 검사는 실물이 그 값을 읽는다
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  app.use('/api/workboards', require('../routes/workboards'));
  return app;
}

let app;
let errorSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  Workboard.findById.mockReset();
  loraMetadataService.searchServerLoras.mockReset();
  loraMetadataService.syncServerLoras.mockReset();
  loraMetadataService.syncServerLoras.mockResolvedValue(undefined);
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  mockCurrentUser = member;
});
afterEach(() => errorSpy.mockRestore());

// 막히는 경우 — 두 길이 같은 표를 쓴다
const REFUSED = [
  { name: '없는 판', user: member, doc: null, status: 404, message: 'Workboard not found' },
  { name: '접근 그룹에 들지 않은 사용자', user: stranger, doc: () => boardDoc(), status: 403, message: '이 작업판에 접근할 권한이 없습니다.' },
  { name: '그룹이 없는 사용자', user: loner, doc: () => boardDoc(), status: 403, message: '이 작업판에 접근할 권한이 없습니다.' },
  { name: '접근 그룹이 빈 판 (관리자 전용)', user: member, doc: () => boardDoc({ allowedGroupIds: [] }), status: 403, message: '이 작업판에 접근할 권한이 없습니다.' },
  { name: '꺼진 판', user: member, doc: () => boardDoc({ isActive: false }), status: 403, message: 'Workboard is not active' },
  // 접근할 수 없는 사람에게는 그 판이 켜져 있는지를 알려 주지 않는다
  { name: '꺼져 있고 접근도 할 수 없는 판', user: stranger, doc: () => boardDoc({ isActive: false }), status: 403, message: '이 작업판에 접근할 권한이 없습니다.' },
  // 꺼진 판은 관리자에게도 이 길로 열리지 않는다
  { name: '관리자 — 꺼진 판', user: admin, doc: () => boardDoc({ isActive: false }), status: 403, message: 'Workboard is not active' },
];

describe.each([
  ['GET /api/workboards/:id', ''],
  ['GET /api/workboards/:id/lora-models', '/lora-models'],
])('%s — 열 수 없는 판', (_title, suffix) => {
  test.each(REFUSED)('$name → $status', async ({ user, doc, status, message }) => {
    mockCurrentUser = user;
    const found = doc ? doc() : null;
    findsOne(found);
    const res = await request(app).get(`/api/workboards/${ID.board}${suffix}`);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ message });
    // 막힌 요청은 판에 더 붙이지도, LoRA 를 찾으러 가지도 않는다
    if (found) expect(found.populate).not.toHaveBeenCalled();
    expect(loraMetadataService.searchServerLoras).not.toHaveBeenCalled();
  });

  test('식별자 꼴이 틀리면 조회하지 않고 404', async () => {
    for (const bad of ['abc', '6a000000000000000000000Z', 'undefined']) {
      const res = await request(app).get(`/api/workboards/${bad}${suffix}`);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Workboard not found' });
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
  });

  test('판정에 쓰는 칸은 늘 읽는다 — 서버는 화면에 쓰는 칸만 붙인다', async () => {
    const chain = findsOne(boardDoc());
    loraMetadataService.searchServerLoras.mockResolvedValue({ loraModels: [], pagination: {}, cacheInfo: {} });
    await request(app).get(`/api/workboards/${ID.board}${suffix}`);
    expect(Workboard.findById).toHaveBeenCalledWith(ID.board);
    // 작업판은 통째로 읽는다 (칸을 고르지 않는다) — 접근 그룹 · 활성 칸이 빠질 일이 없다
    expect(chain.calls.select).toEqual([]);
    // 판을 여는 길은 일반 사용자에게 서버의 표시(이름 · 종류)만 붙인다 (#1437). LoRA 목록은 서버에서 찾는 데 주소를 쓴다 (응답에는 싣지 않는다)
    expect(chain.calls.populate).toEqual([
      ['serverId', suffix ? 'name serverType serverUrl' : 'name serverType'],
    ]);
  });
});

describe('GET /api/workboards/:id — 열 수 있는 판', () => {
  // 싣는 꼴 (#1437) — 일반 사용자에게는 상세 꼴에 적힌 칸만, 관리자에게는 읽은 문서 그대로
  test('접근 그룹에 든 사용자에게 상세 꼴로 싣는다 — 판정을 통과한 뒤에 지침 문서만 붙이고, 만든 사람은 붙이지 않는다', async () => {
    const doc = boardDoc({ serverUrl: 'http://comfy.invalid', promptGeneratorInstructions: '지침', createdBy: 'u9', llmExtraParams: { a: 1 } });
    findsOne(doc);
    const res = await request(app).get(`/api/workboards/${ID.board}`);
    expect(res.status).toBe(200);
    expect(res.body.workboard).toEqual({
      _id: ID.board,
      name: '판',
      isActive: true,
      outputFormat: 'image',
      serverId: { _id: ID.server, name: '서버', serverType: 'ComfyUI' },
      promptGeneratorInstructions: '지침',
      omitConditionedFields: [],
      supportedInputs: expect.anything(),
    });
    expect(doc.populate.mock.calls).toEqual([[{ path: 'promptGuideIds', select: 'title isActive' }]]);
  });

  test('관리자는 접근 그룹과 무관하게 열고, 읽은 문서를 그대로 받는다 — 서버의 칸 · 만든 사람까지 붙인다', async () => {
    mockCurrentUser = admin;
    const doc = boardDoc({ allowedGroupIds: [], serverUrl: 'http://comfy.invalid', createdBy: 'u9' });
    const chain = findsOne(doc);
    const res = await request(app).get(`/api/workboards/${ID.board}`);
    expect(res.status).toBe(200);
    expect(res.body.workboard).toMatchObject({
      _id: ID.board,
      workflowData: '{}',
      allowedGroupIds: [],
      serverUrl: 'http://comfy.invalid',
      serverId: { _id: ID.server, serverUrl: 'http://comfy.invalid' },
      loraExposurePolicy: 'all',
      omitConditionedFields: [],
    });
    expect(chain.calls.populate).toEqual([['serverId', 'name serverType serverUrl isActive']]);
    expect(doc.populate.mock.calls).toEqual([
      [{ path: 'promptGuideIds', select: 'title isActive' }],
      [{ path: 'createdBy', select: 'nickname email' }],
    ]);
  });

  test('활성 칸이 없는 옛 문서는 켜져 있는 것으로 읽는다', async () => {
    const old = boardDoc();
    delete old.isActive;
    findsOne(old);
    const res = await request(app).get(`/api/workboards/${ID.board}`);
    expect(res.status).toBe(200);
  });
});

describe('GET /api/workboards/:id/lora-models — 열 수 있는 판', () => {
  test('그 판의 서버에서, 그 판의 제한(폴더 · 허용 목록)으로 찾는다', async () => {
    findsOne(boardDoc({ allowedLoraFolders: ['style'], loraExposurePolicy: 'whitelist', loraWhitelist: ['a.safetensors'] }));
    loraMetadataService.searchServerLoras.mockResolvedValue({
      loraModels: [{ filename: 'a.safetensors' }], pagination: { total: 1 }, cacheInfo: { lastFetched: 't' },
    });
    const res = await request(app).get(`/api/workboards/${ID.board}/lora-models`).query({ search: 'a', page: '2', limit: '10' });
    expect(res.status).toBe(200);
    expect(loraMetadataService.searchServerLoras).toHaveBeenCalledWith(ID.server, {
      search: 'a', allowedFolders: ['style'], whitelist: ['a.safetensors'], page: 2, limit: 10,
    });
    expect(res.body).toMatchObject({
      loraModels: [{ filename: 'a.safetensors' }],
      serverId: ID.server,
      serverName: '서버',
      restrictions: { folders: ['style'], whitelist: true },
    });
  });

  test('연결된 서버가 없는 판은 400 — 찾으러 가지 않는다', async () => {
    findsOne(boardDoc({ serverId: null }));
    const res = await request(app).get(`/api/workboards/${ID.board}/lora-models`);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: 'Workboard has no server configured' });
    expect(loraMetadataService.searchServerLoras).not.toHaveBeenCalled();
  });

  test('ComfyUI 가 아닌 서버의 판은 빈 목록', async () => {
    findsOne(boardDoc({ serverId: { _id: ID.server, name: '글 서버', serverType: 'OpenAI' } }));
    const res = await request(app).get(`/api/workboards/${ID.board}/lora-models`);
    expect(res.status).toBe(200);
    expect(res.body.loraModels).toEqual([]);
    expect(loraMetadataService.searchServerLoras).not.toHaveBeenCalled();
  });
});

describe('POST /api/workboards/:id/lora-models/refresh — 서버를 동기화시키는 일이라 관리자만', () => {
  const refresh = (id = ID.board) => request(app).post(`/api/workboards/${id}/lora-models/refresh`);
  let logSpy;
  beforeEach(() => { logSpy = jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => logSpy.mockRestore());

  test.each([
    ['판을 열 수 있는 일반 사용자', member],
    ['접근 그룹에 들지 않은 사용자', stranger],
    ['그룹이 없는 사용자', loner],
  ])('%s 는 하지 못한다 — 판을 읽지도, 동기화를 시작하지도 않는다', async (_name, user) => {
    mockCurrentUser = user;
    findsOne(boardDoc());
    const res = await refresh();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Admin access required' });
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(loraMetadataService.syncServerLoras).not.toHaveBeenCalled();
  });

  test('로그인하지 않은 요청은 401', async () => {
    mockCurrentUser = undefined;
    const res = await refresh();
    expect(res.status).toBe(401);
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(loraMetadataService.syncServerLoras).not.toHaveBeenCalled();
  });

  describe('관리자', () => {
    beforeEach(() => { mockCurrentUser = admin; });

    test('그 판의 서버에서 동기화를 시작한다 — 서버는 쓰는 칸만 붙여 읽는다', async () => {
      const chain = findsOne(boardDoc({ allowedGroupIds: [] }));
      const res = await refresh();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ serverId: ID.server, serverName: '서버' });
      expect(Workboard.findById).toHaveBeenCalledWith(ID.board);
      expect(chain.calls).toEqual({ select: [], populate: [['serverId', 'name serverType serverUrl']] });
      expect(loraMetadataService.syncServerLoras).toHaveBeenCalledTimes(1);
      expect(loraMetadataService.syncServerLoras).toHaveBeenCalledWith(ID.server, 'http://comfy.invalid');
    });

    test.each([
      ['없는 판', null, 404, 'Workboard not found'],
      ['꺼진 판', () => boardDoc({ isActive: false }), 403, 'Workboard is not active'],
      ['연결된 서버가 없는 판', () => boardDoc({ serverId: null }), 400, 'Workboard has no server configured'],
      ['ComfyUI 가 아닌 서버의 판', () => boardDoc({ serverId: { _id: ID.server, name: '글 서버', serverType: 'OpenAI' } }), 400, 'LoRA refresh is only supported on ComfyUI servers'],
    ])('%s → 동기화를 시작하지 않는다', async (_name, doc, status, message) => {
      findsOne(doc ? doc() : null);
      const res = await refresh();
      expect(res.status).toBe(status);
      expect(res.body).toEqual({ message });
      expect(loraMetadataService.syncServerLoras).not.toHaveBeenCalled();
    });

    test('식별자 꼴이 틀리면 조회하지 않고 404', async () => {
      const res = await refresh('abc');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ message: 'Workboard not found' });
      expect(Workboard.findById).not.toHaveBeenCalled();
      expect(loraMetadataService.syncServerLoras).not.toHaveBeenCalled();
    });
  });
});
