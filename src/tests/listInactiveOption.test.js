/**
 * 목록에 꺼진 것까지 싣는 옵션 (#1431) — GET /api/workboards · /api/servers · /api/prompt-guides 의 includeInactive
 *
 * 꺼진 것까지 싣는 목록은 관리자의 것이다 (관리 화면 · 작업판 동기화). 다른 사용자가 청하면 조용히 좁히지 않고 403 으로
 * 답하고, 아무것도 읽지 않는다. 값을 읽는 규칙은 세 라우트가 같다 (판정 파일의 inactiveIncluded).
 * 작업판 목록의 조건(접근 그룹 · 활성)은 판정 파일이 만들고, includeAll 은 그 조건을 넓히지 않는다.
 * 접근 판정과 판정 파일은 실물을 쓴다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    requireNonApiKeyAuth: actual.requireNonApiKeyAuth,
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    requireAdmin: actual.requireAdmin,
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
    buildWorkboardAccessFilter: actual.buildWorkboardAccessFilter,
  };
});
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn(), countDocuments: jest.fn(), exists: jest.fn() }));
jest.mock('../models/Server', () => ({ find: jest.fn(), findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/PromptGuide', () => ({ find: jest.fn(), findById: jest.fn(), aggregate: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn() }));
jest.mock('../models/Group', () => ({ findDefault: jest.fn().mockResolvedValue(null) }));
jest.mock('../models/ImageGenerationJob', () => ({ countDocuments: jest.fn().mockResolvedValue(0) }));
jest.mock('../models/ServerLoraCache', () => ({}));
jest.mock('../models/ServerModelCache', () => ({}));
jest.mock('../models/ModelLicense', () => ({}));
jest.mock('../services/deletionGuards', () => ({ findWorkboardUsers: jest.fn(), describeUsers: jest.fn(() => '') }));
jest.mock('../services/loraMetadataService', () => ({}));
jest.mock('../services/modelMetadataService', () => ({}));
jest.mock('../services/openAIChatService', () => ({}));
jest.mock('../services/geminiService', () => ({}));
jest.mock('../services/comfyUIService', () => ({}));
jest.mock('../services/workflowConverterService', () => ({}));

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

const REFUSAL = '비활성 항목을 포함한 목록은 관리자만 조회할 수 있습니다.';
// "싣겠다"로 읽지 않는 값 — 조용히 넓히지 않는다 (같은 이름을 두 번 보낸 목록 꼴도 그렇다)
const NOT_WANTED = [{}, { includeInactive: 'false' }, { includeInactive: '' }, { includeInactive: '1' }, { includeInactive: 'yes' }, { includeInactive: 'TRUE' }, { includeInactive: ['true', 'true'] }];

// Mongoose 쿼리 흉내 — 어떤 메서드를 이어 불러도 같은 결과로 끝난다
function chain(result) {
  const c = {};
  for (const m of ['populate', 'select', 'sort', 'skip', 'limit', 'lean']) c[m] = jest.fn(() => c);
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
}

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  /* eslint-disable global-require */
  app.use('/api/workboards', require('../routes/workboards'));
  app.use('/api/servers', require('../routes/servers'));
  app.use('/api/prompt-guides', require('../routes/promptGuides'));
  /* eslint-enable global-require */
});
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = member;
  Workboard.find.mockImplementation(() => chain([]));
  Workboard.countDocuments.mockResolvedValue(0);
  Server.find.mockImplementation(() => chain([]));
  PromptGuide.find.mockImplementation(() => chain([]));
  PromptGuide.aggregate.mockResolvedValue([]);
});

const LISTS = [
  {
    name: '작업판 목록', url: '/api/workboards', find: Workboard.find, refusalBody: { message: REFUSAL },
    reads: [Workboard.find, Workboard.countDocuments],
    activeOnly: { isActive: { $ne: false } },
  },
  {
    name: '서버 목록', url: '/api/servers', find: Server.find, refusalBody: { success: false, message: REFUSAL },
    reads: [Server.find],
    activeOnly: { isActive: true },
  },
  {
    name: '프롬프트 가이드 목록', url: '/api/prompt-guides', find: PromptGuide.find, refusalBody: { success: false, message: REFUSAL },
    reads: [PromptGuide.find, PromptGuide.aggregate],
    activeOnly: { isActive: true },
  },
];

describe.each(LISTS)('$name', ({ url, find, refusalBody, reads, activeOnly }) => {
  const list = (query) => request(app).get(url).query(query);
  const filterOf = () => find.mock.calls[find.mock.calls.length - 1][0];

  test.each([['접근 그룹에 든 사용자', member], ['그룹이 없는 사용자', loner]])(
    '%s 가 꺼진 것까지 청하면 403 — 아무것도 읽지 않는다', async (_name, user) => {
      mockCurrentUser = user;
      for (const query of [{ includeInactive: 'true' }, { includeInactive: 'true', includeAll: 'true' }, { includeInactive: 'true', search: 'x' }]) {
        const res = await list(query);
        expect(res.status).toBe(403);
        expect(res.body).toEqual(refusalBody);
      }
      for (const read of reads) expect(read).not.toHaveBeenCalled();
    });

  test('"싣겠다"로 읽지 않는 값은 켜진 것만 싣는다 — 관리자에게도', async () => {
    for (const user of [member, admin]) {
      mockCurrentUser = user;
      for (const query of NOT_WANTED) {
        const res = await list(query);
        expect(res.status).toBe(200);
        expect(filterOf()).toMatchObject(activeOnly);
      }
    }
  });

  test('관리자가 청하면 꺼진 것까지 싣는다', async () => {
    mockCurrentUser = admin;
    const res = await list({ includeInactive: 'true' });
    expect(res.status).toBe(200);
    expect(filterOf()).toEqual({});
  });
});

describe('작업판 목록의 조회 조건', () => {
  const list = (query) => request(app).get('/api/workboards').query(query);
  const filterOf = () => Workboard.find.mock.calls[Workboard.find.mock.calls.length - 1][0];

  test('일반 사용자에게는 켜져 있고 접근 그룹에 든 판만 — 개수도 같은 조건으로 센다', async () => {
    await list({});
    expect(filterOf()).toEqual({ isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    expect(Workboard.countDocuments).toHaveBeenCalledWith(filterOf());
  });

  test('그룹이 없는 사용자는 어느 판도 찾지 못하는 조건으로 찾는다', async () => {
    mockCurrentUser = loner;
    await list({});
    expect(filterOf()).toEqual({ isActive: { $ne: false }, _id: null });
  });

  test('관리자는 접근 그룹을 가리지 않는다', async () => {
    mockCurrentUser = admin;
    await list({});
    expect(filterOf()).toEqual({ isActive: { $ne: false } });
  });

  test('includeAll 은 조건을 넓히지 않는다 — 옛 workboardType 거름만 끈다', async () => {
    for (const user of [member, loner]) {
      mockCurrentUser = user;
      await list({});
      const plain = filterOf();
      await list({ includeAll: 'true' });
      expect(filterOf()).toEqual(plain);

      await list({ workboardType: 'image' });
      expect(filterOf()).toEqual({ ...plain, workboardType: 'image' });
      await list({ workboardType: 'image', includeAll: 'true' });
      expect(filterOf()).toEqual(plain);
    }
  });

  test('검색 · 출력 형식 거름은 접근 조건 위에 더해진다', async () => {
    await list({ search: '고양이', outputFormat: 'video' });
    const filter = filterOf();
    expect(filter).toMatchObject({ isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] }, outputFormat: 'video' });
    expect(filter.$or).toHaveLength(2);
  });
});

describe('서버 · 프롬프트 가이드 목록의 조회 조건', () => {
  test('서버 목록은 종류 거름을 더한다', async () => {
    await request(app).get('/api/servers').query({ serverType: 'ComfyUI' });
    expect(Server.find).toHaveBeenCalledWith({ serverType: 'ComfyUI', isActive: true });
  });

  test('프롬프트 가이드의 본문 길이도 목록과 같은 조건으로 센다 — 본문 길이는 관리자의 목록에만 싣는다 (#1437)', async () => {
    // 관리자가 아니면 켜진 가이드의 표시만 읽는다 — 본문 길이를 세지 않는다
    await request(app).get('/api/prompt-guides');
    expect(PromptGuide.find.mock.calls[0][0]).toEqual({ isActive: true });
    expect(PromptGuide.aggregate).not.toHaveBeenCalled();

    mockCurrentUser = admin;
    await request(app).get('/api/prompt-guides');
    expect(PromptGuide.find.mock.calls[1][0]).toEqual({ isActive: true });
    expect(PromptGuide.aggregate.mock.calls[0][0][0]).toEqual({ $match: { isActive: true } });

    await request(app).get('/api/prompt-guides').query({ includeInactive: 'true' });
    expect(PromptGuide.find.mock.calls[2][0]).toEqual({});
    expect(PromptGuide.aggregate.mock.calls[1][0][0]).toEqual({ $match: {} });
  });
});
