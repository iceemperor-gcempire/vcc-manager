/**
 * 서버에 딸린 목록과 동기화 상태를 누가 읽는가 (#1431)
 * — GET /api/servers/:id/models · /loras · /models/status · /loras/status
 *
 * 일반 사용자는 열 수 있는 작업판을 통해서만 서버의 모델 · LoRA 목록을 읽는다. 그 판은 그 서버에 연결된 판이어야 한다
 * (다른 서버의 판을 내밀어 이 서버의 목록을 읽지 못한다). 관리자는 관리 화면에서 판 없이 읽는다 — 관리자가 준 판은 문이 아니라
 * 목록을 거르는 기준이라 꺼진 판이어도 되고, 있는 판 · 그 서버의 판이어야 하는 것은 같다.
 * 동기화 상태는 그 서버에 연결된 판을 하나라도 열 수 있는 사용자가 읽고, 실패 사유의 원문은 관리자에게만 싣는다.
 * 접근 판정과 판정 파일은 실물을 쓴다 — 관리자는 접근 검사를 건너뛰므로 일반 사용자로 본다.
 * (판의 제한이 목록에 어떻게 적용되는지는 serverModelsRestrictions.test.js 가 본다.)
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    requireNonApiKeyAuth: actual.requireNonApiKeyAuth,
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    requireAdmin: (req, res, next) => (mockCurrentUser?.isAdmin ? (req.user = mockCurrentUser, next()) : res.status(403).json({ success: false })),
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
    buildWorkboardAccessFilter: actual.buildWorkboardAccessFilter,
  };
});
jest.mock('../models/Server', () => ({ findById: jest.fn() }));
jest.mock('../models/ServerLoraCache', () => ({ findOne: jest.fn() }));
jest.mock('../models/ServerModelCache', () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/ModelLicense', () => ({ find: jest.fn() }));
jest.mock('../services/loraMetadataService', () => ({ searchServerLoras: jest.fn(), getSyncStatus: jest.fn() }));
jest.mock('../services/modelMetadataService', () => ({
  searchServerModels: jest.fn(), getSyncStatus: jest.fn(), getModelFileEntries: jest.fn(), mergeModelFileEntries: jest.fn(),
}));
jest.mock('../services/comfyUIService', () => ({}));

const Server = require('../models/Server');
const ServerModelCache = require('../models/ServerModelCache');
const Workboard = require('../models/Workboard');
const ModelLicense = require('../models/ModelLicense');
const modelMetadataService = require('../services/modelMetadataService');
const loraMetadataService = require('../services/loraMetadataService');

const SERVER = 'a'.repeat(24);
const OTHER_SERVER = 'c'.repeat(24);
const WB = 'b'.repeat(24);

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const stranger = { _id: 'u2', isAdmin: false, groupIds: ['g9'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

const board = (over = {}) => ({
  _id: WB, name: '판', isActive: true, allowedGroupIds: ['g1'], serverId: SERVER, outputFormat: 'image',
  workflowData: '{}', additionalInputFields: [], allowedModelTypes: [], allowedModelFolders: ['Krea2/'], modelExposurePolicy: 'full',
  allowedLoraFolders: ['style/'], loraExposurePolicy: 'full',
  ...over,
});

let app;
beforeAll(() => {
  app = express();
  app.use('/api/servers', require('../routes/servers')); // eslint-disable-line global-require
});
beforeEach(() => {
  jest.clearAllMocks();
  Workboard.findById.mockReset();
  Workboard.exists.mockReset();
  mockCurrentUser = member;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  // 서버 문서는 물은 그 식별자의 것만 준다 — 주소에 적힌 서버가 아닌 값으로 찾으면 없는 서버다
  Server.findById.mockImplementation(async (id) => (
    String(id).toLowerCase() === SERVER ? { _id: SERVER, serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' } : null
  ));
  ModelLicense.find.mockReturnValue({ lean: async () => [] });
  modelMetadataService.searchServerModels.mockResolvedValue({ models: [], pagination: { current: 1, pages: 0, total: 0 } });
  loraMetadataService.searchServerLoras.mockResolvedValue({ loraModels: [], pagination: { current: 1, pages: 0, total: 0 } });
});
afterEach(() => jest.restoreAllMocks());

const LISTS = [
  ['모델 목록 (상세)', (query) => request(app).get(`/api/servers/${SERVER}/models`).query({ detailed: 'true', ...query }), modelMetadataService.searchServerModels, '작업판을 통해서만 모델 목록을 조회할 수 있습니다.'],
  ['LoRA 목록', (query) => request(app).get(`/api/servers/${SERVER}/loras`).query(query), loraMetadataService.searchServerLoras, '작업판을 통해서만 LoRA 목록을 조회할 수 있습니다.'],
];

describe.each(LISTS)('%s', (_title, list, search, noBoardMessage) => {
  // 막힌 요청에는 그 서버에 대한 것을 아무것도 답하지 않는다 — 서버 문서를 읽지도, 목록을 찾지도 않는다
  const expectNothingRead = () => {
    expect(Server.findById).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  };

  test('일반 사용자는 작업판 없이 읽지 못한다 — 폴더를 보내도 같다', async () => {
    for (const query of [{}, { allowedFolders: 'style' }, { workboardId: '' }]) {
      const res = await list(query);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ success: false, message: noBoardMessage });
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    expectNothingRead();
  });

  test.each([
    ['없는 판', member, null, 404, '작업판을 찾을 수 없습니다.'],
    ['접근 그룹에 들지 않은 사용자', stranger, board(), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['그룹이 없는 사용자', loner, board(), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['꺼진 판', member, board({ isActive: false }), 403, '비활성 작업판입니다.'],
    ['다른 서버의 판', member, board({ serverId: OTHER_SERVER }), 400, '이 서버의 작업판이 아닙니다.'],
    ['관리자 — 없는 판', admin, null, 404, '작업판을 찾을 수 없습니다.'],
    ['관리자 — 다른 서버의 판', admin, board({ serverId: OTHER_SERVER }), 400, '이 서버의 작업판이 아닙니다.'],
    ['관리자 — 다른 서버의 꺼진 판', admin, board({ serverId: OTHER_SERVER, isActive: false }), 400, '이 서버의 작업판이 아닙니다.'],
    ['관리자 — 서버가 연결되지 않은 판', admin, board({ serverId: null }), 400, '이 서버의 작업판이 아닙니다.'],
    ['서버가 연결되지 않은 판', member, board({ serverId: null }), 400, '이 서버의 작업판이 아닙니다.'],
    // 접근할 수 없는 사람에게는 그 판이 어느 서버의 것인지, 켜져 있는지를 알려 주지 않는다
    ['접근할 수 없는 다른 서버의 판', stranger, board({ serverId: OTHER_SERVER }), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['접근할 수 없고 꺼진 판', stranger, board({ isActive: false }), 403, '이 작업판에 접근할 권한이 없습니다.'],
  ])('작업판을 줘도 막힌다 — %s', async (_name, user, doc, status, message) => {
    mockCurrentUser = user;
    Workboard.findById.mockResolvedValue(doc);
    const res = await list({ workboardId: WB });
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ success: false, message });
    expectNothingRead();
  });

  test('식별자 꼴이 아닌 작업판 값은 조회하지 않고 404', async () => {
    for (const query of [{ workboardId: 'not-an-id' }, { workboardId: { $ne: '' } }, { workboardId: [WB, WB] }]) {
      const res = await list(query);
      expect(res.status).toBe(404);
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    expectNothingRead();
  });

  test('그 서버에 연결된, 열 수 있는 판을 주면 읽는다', async () => {
    Workboard.findById.mockResolvedValue(board());
    const res = await list({ workboardId: WB });
    expect(res.status).toBe(200);
    expect(Workboard.findById).toHaveBeenCalledWith(WB);
    // 서버 문서는 주소에 적힌 서버로 읽는다
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0]).toBe(SERVER);
  });

  test('연결된 서버를 문서(붙여 읽은 꼴)로 갖고 있어도 같은 서버로 읽는다', async () => {
    Workboard.findById.mockResolvedValue(board({ serverId: { _id: SERVER, name: '서버' } }));
    expect((await list({ workboardId: WB })).status).toBe(200);
  });

  // 관리자에게 판은 문이 아니다 (판 없이도 읽는다) — 준 판은 목록을 거르는 기준이라 꺼진 판이어도 읽는다.
  // 작업 절차 관리 화면이 꺼진 판의 단계 값을 고를 때 이 길로 온다
  test.each([
    ['꺼진 판', board({ isActive: false })],
    ['접근 그룹이 빈 꺼진 판', board({ isActive: false, allowedGroupIds: [] })],
  ])('관리자가 준 판은 꺼져 있어도 그 판으로 거른다 — %s', async (_name, doc) => {
    mockCurrentUser = admin;
    Workboard.findById.mockResolvedValue(doc);
    const res = await list({ workboardId: WB });
    expect(res.status).toBe(200);
    expect(Workboard.findById).toHaveBeenCalledWith(WB);
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
    expect(search).toHaveBeenCalledTimes(1);
    // 판의 제한이 실제로 적용된다 — 목록을 찾을 때 판의 폴더로 거르고, 응답에도 그 제한을 적는다 (판 없이 읽은 것과 같은 목록이 아니다)
    const folders = search === modelMetadataService.searchServerModels ? ['Krea2/'] : ['style/'];
    expect(search.mock.calls[0][1].allowedFolders).toEqual(folders);
    expect(res.body.data.restrictions.folders).toEqual(folders);
  });

  test('관리자는 판 없이 읽는다 (관리 화면)', async () => {
    mockCurrentUser = admin;
    const res = await list({});
    expect(res.status).toBe(200);
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
    expect(search).toHaveBeenCalledTimes(1);
  });

  test('판정을 통과한 뒤 서버가 없으면 404', async () => {
    Workboard.findById.mockResolvedValue(board());
    Server.findById.mockResolvedValue(null);
    const res = await list({ workboardId: WB });
    expect(res.status).toBe(404);
    expect(res.body.message).toBe('서버를 찾을 수 없습니다.');
    expect(search).not.toHaveBeenCalled();
  });
});

describe('모델 목록 (기본 모드) — 서버의 파일 이름을 통째로 싣는다', () => {
  const basic = (query) => request(app).get(`/api/servers/${SERVER}/models`).query(query);

  test('일반 사용자는 읽지 못한다 — 열 수 있는 판을 줘도, 재조회를 요청해도', async () => {
    Workboard.findById.mockResolvedValue(board());
    for (const query of [{}, { workboardId: WB }, { refresh: 'true' }, { workboardId: WB, refresh: 'true' }, { detailed: 'false', workboardId: WB }]) {
      const res = await basic(query);
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ success: false, message: '작업판을 통해서만 모델 목록을 조회할 수 있습니다.' });
    }
    expect(Server.findById).not.toHaveBeenCalled();
    expect(ServerModelCache.findOne).not.toHaveBeenCalled();
    // 서버에서 다시 읽어 오지도, 캐시를 고쳐 쓰지도 않는다
    expect(modelMetadataService.getModelFileEntries).not.toHaveBeenCalled();
    expect(ServerModelCache.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('관리자는 읽는다', async () => {
    mockCurrentUser = admin;
    ServerModelCache.findOne.mockResolvedValue({ models: [{ filename: 'a.safetensors' }], lastFetched: null });
    const res = await basic({});
    expect(res.status).toBe(200);
    expect(res.body.data.checkpointModels).toEqual(['a.safetensors']);
  });
});

describe.each([
  ['모델 동기화 상태', 'models', modelMetadataService.getSyncStatus, { totalModels: 3, modelsWithHash: 2 }],
  ['LoRA 동기화 상태', 'loras', loraMetadataService.getSyncStatus, { totalLoras: 5, lorasWithHash: 4 }],
])('%s', (_title, kind, getSyncStatus, totals) => {
  const RAW = 'connect ECONNREFUSED comfy.invalid:8188 (원문)';
  const status = (id = SERVER) => request(app).get(`/api/servers/${id}/${kind}/status`);
  const synced = (over = {}) => ({
    status: 'completed', progress: { current: 3, total: 3, stage: 'completed' }, lastFetched: '2026-01-01T00:00:00.000Z', errorMessage: null, ...totals, ...over,
  });

  beforeEach(() => getSyncStatus.mockResolvedValue(synced()));

  test('그 서버에 연결된, 열 수 있는 판이 있는 사용자는 읽는다 — 켜져 있고 접근 그룹에 든 판으로 찾는다', async () => {
    Workboard.exists.mockResolvedValue({ _id: WB });
    const res = await status();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: synced() });
    expect(Workboard.exists).toHaveBeenCalledTimes(1);
    expect(Workboard.exists).toHaveBeenCalledWith({ serverId: SERVER, isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
    expect(getSyncStatus).toHaveBeenCalledWith(SERVER);
  });

  test('그런 판이 없는 사용자는 읽지 못한다 — 서버 문서도 상태도 읽지 않는다', async () => {
    Workboard.exists.mockResolvedValue(null);
    const res = await status();
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ success: false, message: '이 서버의 작업판을 열 수 있는 사용자만 동기화 상태를 조회할 수 있습니다.' });
    expect(Server.findById).not.toHaveBeenCalled();
    expect(getSyncStatus).not.toHaveBeenCalled();
  });

  test('그룹이 없는 사용자는 어느 판도 찾지 못하는 조건으로 찾는다', async () => {
    mockCurrentUser = loner;
    Workboard.exists.mockResolvedValue(null);
    expect((await status()).status).toBe(403);
    expect(Workboard.exists).toHaveBeenCalledWith({ serverId: SERVER, isActive: { $ne: false }, _id: null });
    expect(getSyncStatus).not.toHaveBeenCalled();
  });

  test('식별자 꼴이 아닌 서버 값은 조회하지 않고 막는다', async () => {
    expect((await status('not-an-id')).status).toBe(403);
    expect(Workboard.exists).not.toHaveBeenCalled();
    expect(Server.findById).not.toHaveBeenCalled();
    expect(getSyncStatus).not.toHaveBeenCalled();
  });

  test('관리자는 판을 찾지 않고 읽는다 — 없는 서버는 404', async () => {
    mockCurrentUser = admin;
    expect((await status()).status).toBe(200);
    expect(Workboard.exists).not.toHaveBeenCalled();
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);

    Server.findById.mockResolvedValue(null);
    const missing = await status();
    expect(missing.status).toBe(404);
    expect(missing.body.message).toBe('서버를 찾을 수 없습니다.');
  });

  describe('실패 사유', () => {
    beforeEach(() => {
      Workboard.exists.mockResolvedValue({ _id: WB });
      getSyncStatus.mockResolvedValue(synced({ status: 'failed', errorMessage: RAW }));
    });

    test('일반 사용자에게는 원문 대신 정해 둔 문구를 싣는다 — 나머지 칸은 그대로다', async () => {
      const res = await status();
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual(synced({ status: 'failed', errorMessage: '자세한 내용은 관리자에게 문의하세요.' }));
      expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    });

    test('관리자에게는 원문을 싣는다', async () => {
      mockCurrentUser = admin;
      const res = await status();
      expect(res.body.data.errorMessage).toBe(RAW);
    });

    test('실패 사유가 없으면 일반 사용자에게도 빈 값 그대로다', async () => {
      for (const empty of [null, '']) {
        getSyncStatus.mockResolvedValue(synced({ errorMessage: empty }));
        expect((await status()).body.data.errorMessage).toBe(empty);
      }
      // 칸이 아예 없는 답(캐시가 아직 없다)에는 칸을 만들지 않는다
      getSyncStatus.mockResolvedValue({ status: 'idle', progress: { current: 0, total: 0, stage: 'idle' }, lastFetched: null });
      expect((await status()).body.data).toEqual({ status: 'idle', progress: { current: 0, total: 0, stage: 'idle' }, lastFetched: null });
    });
  });
});
