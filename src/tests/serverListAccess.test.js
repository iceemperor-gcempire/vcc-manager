/**
 * 서버에 딸린 목록을 누가 읽는가 (#1431) — GET /api/servers/:id/models · GET /api/servers/:id/loras
 *
 * 일반 사용자는 열 수 있는 작업판을 통해서만 서버의 모델 · LoRA 목록을 읽는다. 그 판은 그 서버에 연결된 판이어야 한다
 * (다른 서버의 판을 내밀어 이 서버의 목록을 읽지 못한다). 관리자는 관리 화면에서 판 없이 읽지만, 판을 주면 같은 판정을 거친다.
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
  mockCurrentUser = member;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  Server.findById.mockResolvedValue({ _id: SERVER, serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' });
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
    ['관리자 — 꺼진 판', admin, board({ isActive: false }), 403, '비활성 작업판입니다.'],
    ['다른 서버의 판', member, board({ serverId: OTHER_SERVER }), 400, '이 서버의 작업판이 아닙니다.'],
    ['관리자 — 다른 서버의 판', admin, board({ serverId: OTHER_SERVER }), 400, '이 서버의 작업판이 아닙니다.'],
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
    expect(search).toHaveBeenCalledTimes(1);
    expect(search.mock.calls[0][0]).toBe(SERVER);
  });

  test('연결된 서버를 문서(붙여 읽은 꼴)로 갖고 있어도 같은 서버로 읽는다', async () => {
    Workboard.findById.mockResolvedValue(board({ serverId: { _id: SERVER, name: '서버' } }));
    expect((await list({ workboardId: WB })).status).toBe(200);
  });

  test('관리자는 판 없이 읽는다 (관리 화면)', async () => {
    mockCurrentUser = admin;
    const res = await list({});
    expect(res.status).toBe(200);
    expect(Workboard.findById).not.toHaveBeenCalled();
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
