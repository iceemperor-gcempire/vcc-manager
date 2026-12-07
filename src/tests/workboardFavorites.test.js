/**
 * 작업판 즐겨찾기 (#1216) — GET /api/workboards/favorites · POST /api/workboards/:id/favorite
 *
 * 목록은 생성 화면과 같은 조건(활성 + 접근 권한)으로 거르고 즐겨찾기한 순서를 지킨다.
 * 지워진 판은 저장 목록에서도 빼고, 비활성·권한 없는 판은 감추기만 한다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => ({
  // 접근 판정은 실물을 쓴다 — 여기서 흉내 내면 라우트가 실제 규칙으로 가리는지 알 수 없다 (#1431)
  ...jest.requireActual('../middleware/auth'),
  requireNonApiKeyAuth: (req, res, next) => next(),
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  requireAdmin: (req, res, next) => { req.user = mockCurrentUser; next(); },
}));
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn(), findByIdAndDelete: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/Server', () => ({ findById: jest.fn(), findOne: jest.fn(), find: jest.fn() }));
jest.mock('../models/Group', () => ({ findDefault: jest.fn().mockResolvedValue(null) }));
jest.mock('../models/ImageGenerationJob', () => ({ countDocuments: jest.fn().mockResolvedValue(0) }));
// 판을 지우기 전에 쓰는 곳을 찾는다 (#1316) — 여기서는 아무도 쓰지 않는 판이다
jest.mock('../services/deletionGuards', () => ({ findWorkboardUsers: jest.fn().mockResolvedValue({ inUse: false, pipelines: { count: 0, names: [] }, sequences: { count: 0, names: [] } }), describeUsers: jest.fn(() => '') }));
jest.mock('../models/ServerLoraCache', () => ({}));
jest.mock('../services/loraMetadataService', () => ({}));
jest.mock('../services/openAIChatService', () => ({}));
jest.mock('../services/geminiService', () => ({}));
jest.mock('../services/comfyUIService', () => ({}));
jest.mock('../services/workflowConverterService', () => ({}));

const Workboard = require('../models/Workboard');
const User = require('../models/User');

// mongoose 쿼리 체인 흉내 — await 하면 result. 무엇을 골라 읽고 무엇을 붙였는지 적어 둔다
const chainable = (result) => {
  const chain = { selected: [], populated: [] };
  chain.populate = (...args) => { chain.populated.push(args); return chain; };
  chain.select = (arg) => { chain.selected.push(arg); return chain; };
  chain.lean = () => chain;
  chain.then = (res, rej) => Promise.resolve(result).then(res, rej);
  return chain;
};

const ID = {
  a: '6a0000000000000000000001',
  b: '6a0000000000000000000002',
  c: '6a0000000000000000000003',
  gone: '6a0000000000000000000009',
};
const board = (id, extra = {}) => ({ _id: id, name: `판 ${id.slice(-1)}`, isActive: true, allowedGroupIds: ['grp-1'], outputFormat: 'image', ...extra });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/workboards', require('../routes/workboards'));
  return app;
}

describe('작업판 즐겨찾기 (#1216)', () => {
  let app;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { _id: 'user-1', isAdmin: false, groupIds: ['grp-1'] };
    User.updateOne.mockResolvedValue({});
    User.updateMany.mockResolvedValue({});
  });

  describe('GET /favorites', () => {
    test('비어 있으면 판을 조회하지 않고 빈 목록', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [] }));
      const res = await request(app).get('/api/workboards/favorites');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { workboards: [], favoriteIds: [] } });
      expect(Workboard.find).not.toHaveBeenCalled();
    });

    test('즐겨찾기한 순서를 지키고, 비활성·권한 없는 판은 감추고, 지워진 판은 저장 목록에서 뺀다', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.c, ID.gone, ID.a, ID.b] }));
      Workboard.find.mockReturnValue(chainable([
        board(ID.a),
        board(ID.b, { isActive: false }),                  // 비활성 — 감춤
        board(ID.c, { allowedGroupIds: ['grp-other'] }),   // 권한 없음 — 감춤
      ]));
      let res = await request(app).get('/api/workboards/favorites');
      expect(res.status).toBe(200);
      expect(res.body.data.favoriteIds).toEqual([ID.a]);
      expect(res.body.data.workboards.map((w) => w._id)).toEqual([ID.a]);
      // 지워진 판만 뺀다 — 비활성·권한 없는 판은 남겨 둔다 (다시 켜지면 보인다)
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'user-1' }, { $pull: { favoriteWorkboards: { $in: [ID.gone] } } });

      // 같은 저장 목록을 관리자가 보면 권한 없는 판도 보이지만, 비활성 판은 여전히 감춘다 (생성 화면이 막으므로)
      mockCurrentUser = { _id: 'admin-1', isAdmin: true };
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.c, ID.a, ID.b] }));
      res = await request(app).get('/api/workboards/favorites');
      expect(res.body.data.favoriteIds).toEqual([ID.c, ID.a]);
    });

    test('목록에 실을 칸만 읽고, 서버는 이름 · 종류만 붙인다', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.a] }));
      const query = chainable([board(ID.a)]);
      Workboard.find.mockReturnValue(query);
      const res = await request(app).get('/api/workboards/favorites');
      expect(res.body.data.favoriteIds).toEqual([ID.a]);
      expect(Workboard.find.mock.calls).toEqual([[{ _id: { $in: [ID.a] } }]]);
      expect(query.selected).toEqual(['name description outputFormat workboardType serverId version usageCount isActive allowedGroupIds updatedAt']);
      expect(query.populated).toEqual([['serverId', 'name serverType']]);
    });

    // 싣는 것은 카드 꼴이다 (#1437) — 판정에 쓰려고 읽은 접근 그룹은 싣지 않는다. 관리자에게도 같다 (관리 화면이 읽는 응답이 아니다)
    test.each([
      ['일반 사용자', { _id: 'user-1', isAdmin: false, groupIds: ['grp-1'] }],
      ['관리자', { _id: 'admin-1', isAdmin: true }],
    ])('%s 에게 카드 꼴로 싣는다', async (_name, user) => {
      mockCurrentUser = user;
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.a] }));
      Workboard.find.mockReturnValue(chainable([
        board(ID.a, { serverId: { _id: ID.b, name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', isActive: true } }),
      ]));
      const res = await request(app).get('/api/workboards/favorites');
      expect(res.body.data.workboards).toEqual([
        { _id: ID.a, name: '판 1', isActive: true, outputFormat: 'image', serverId: { _id: ID.b, name: '서버', serverType: 'ComfyUI' } },
      ]);
    });

    test('지워진 판이 없으면 저장 목록을 건드리지 않는다', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.a, ID.b] }));
      Workboard.find.mockReturnValue(chainable([board(ID.b), board(ID.a)]));
      const res = await request(app).get('/api/workboards/favorites');
      expect(res.body.data.favoriteIds).toEqual([ID.a, ID.b]);
      expect(User.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('POST /:id/favorite', () => {
    test('없던 판은 넣는다', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.b] }));
      Workboard.findById.mockReturnValue(chainable(board(ID.a)));
      const res = await request(app).post(`/api/workboards/${ID.a}/favorite`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ isFavorite: true, favoriteCount: 2 });
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'user-1' }, { $addToSet: { favoriteWorkboards: ID.a } });
    });

    test('있던 판은 뺀다 — 판이 비활성이거나 권한이 없어도 뺄 수 있다', async () => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [ID.a, ID.b] }));
      const res = await request(app).post(`/api/workboards/${ID.a}/favorite`);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ isFavorite: false, favoriteCount: 1 });
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'user-1' }, { $pull: { favoriteWorkboards: ID.a } });
      expect(Workboard.findById).not.toHaveBeenCalled();
    });

    test.each([
      ['없는 판', null],
      ['비활성 판', board(ID.a, { isActive: false })],
      ['권한 없는 판', board(ID.a, { allowedGroupIds: ['grp-other'] })],
    ])('%s 은 넣지 않고 404', async (_label, found) => {
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: [] }));
      Workboard.findById.mockReturnValue(chainable(found));
      const res = await request(app).post(`/api/workboards/${ID.a}/favorite`);
      expect(res.status).toBe(404);
      expect(User.updateOne).not.toHaveBeenCalled();
    });

    test('잘못된 id 는 조회 없이 404', async () => {
      const res = await request(app).post('/api/workboards/not-an-id/favorite');
      expect(res.status).toBe(404);
      expect(User.findById).not.toHaveBeenCalled();
    });

    test('보이는 즐겨찾기가 12개면 더 넣지 않는다 — 감춰진 판은 세지 않는다', async () => {
      const saved = Array.from({ length: 12 }, (_, i) => `6b00000000000000000000${String(i).padStart(2, '0')}`);
      User.findById.mockReturnValue(chainable({ favoriteWorkboards: saved }));
      Workboard.findById.mockReturnValue(chainable(board(ID.a)));

      // 12개 모두 보이면 400
      Workboard.find.mockReturnValue(chainable(saved.map((id) => board(id))));
      let res = await request(app).post(`/api/workboards/${ID.a}/favorite`);
      expect(res.status).toBe(400);
      expect(res.body.message).toContain('최대 12개');

      // 그중 하나가 비활성이면 들어간다
      Workboard.find.mockReturnValue(chainable(saved.map((id, i) => board(id, { isActive: i !== 0 }))));
      res = await request(app).post(`/api/workboards/${ID.a}/favorite`);
      expect(res.status).toBe(200);
      expect(res.body.data.isFavorite).toBe(true);
    });
  });

  test('판을 지우면 모든 사용자의 즐겨찾기에서 뺀다', async () => {
    mockCurrentUser = { _id: 'admin-1', isAdmin: true };
    Workboard.findById.mockResolvedValue(board(ID.a));
    Workboard.findByIdAndDelete.mockResolvedValue({});
    const res = await request(app).delete(`/api/workboards/${ID.a}`);
    expect(res.status).toBe(200);
    expect(User.updateMany).toHaveBeenCalledWith({ favoriteWorkboards: ID.a }, { $pull: { favoriteWorkboards: ID.a } });
  });
});

describe('작업판 삭제 — 단계로 쓰이는 판은 지우지 않는다 (#1316)', () => {
  const { findWorkboardUsers, describeUsers } = require('../services/deletionGuards');
  const ImageGenerationJob = require('../models/ImageGenerationJob');
  const free = { inUse: false, pipelines: { count: 0, names: [] }, sequences: { count: 0, names: [] } };
  let app;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.clearAllMocks();
    mockCurrentUser = { _id: 'admin-1', isAdmin: true };
    Workboard.findById.mockResolvedValue(board(ID.a));
    Workboard.findByIdAndDelete.mockResolvedValue({});
    ImageGenerationJob.countDocuments.mockResolvedValue(0);
    findWorkboardUsers.mockResolvedValue(free);
    describeUsers.mockImplementation((label, { count }) => (count ? `${label} ${count}개` : ''));
  });
  const untouched = () => {
    expect(Workboard.findByIdAndDelete).not.toHaveBeenCalled();
    expect(User.updateMany).not.toHaveBeenCalled();
  };

  test.each([
    ['파이프라인이', { pipelines: { count: 2, names: ['A', 'B'] }, sequences: { count: 0, names: [] } }, /파이프라인 2개/],
    ['작업 절차가', { pipelines: { count: 0, names: [] }, sequences: { count: 1, names: ['S'] } }, /작업 절차 1개/],
    ['둘 다', { pipelines: { count: 1, names: ['A'] }, sequences: { count: 3, names: ['S'] } }, /파이프라인 1개, 작업 절차 3개/],
  ])('%s 쓰고 있으면 409 이고 판도 즐겨찾기도 그대로다', async (_n, users, pattern) => {
    findWorkboardUsers.mockResolvedValue({ inUse: true, ...users });
    const res = await request(app).delete(`/api/workboards/${ID.a}`);
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(pattern);
    expect(res.body.message).toMatch(/비활성화/);
    expect(res.body.inUse).toEqual(users);
    untouched();
  });

  test('그 판의 id 로 쓰는 곳을 찾는다', async () => {
    await request(app).delete(`/api/workboards/${ID.a}`);
    expect(findWorkboardUsers).toHaveBeenCalledTimes(1);
    expect(String(findWorkboardUsers.mock.calls[0][0])).toBe(ID.a);
  });

  test('아무도 안 쓰면 지운다', async () => {
    expect((await request(app).delete(`/api/workboards/${ID.a}`)).status).toBe(200);
    expect(Workboard.findByIdAndDelete).toHaveBeenCalledWith(ID.a);
  });

  test('쓰는 곳을 찾다가 실패하면 지우지 않는다', async () => {
    findWorkboardUsers.mockRejectedValue(new Error('db down'));
    expect((await request(app).delete(`/api/workboards/${ID.a}`)).status).toBe(500);
    untouched();
  });

  test('진행 중인 작업이 있으면 쓰는 곳을 찾기 전에 거절한다 (기존 동작)', async () => {
    ImageGenerationJob.countDocuments.mockResolvedValueOnce(1);
    expect((await request(app).delete(`/api/workboards/${ID.a}`)).status).toBe(400);
    expect(findWorkboardUsers).not.toHaveBeenCalled();
    untouched();
  });

  test('없는 판은 404 이고 아무것도 찾지 않는다', async () => {
    Workboard.findById.mockResolvedValue(null);
    expect((await request(app).delete(`/api/workboards/${ID.a}`)).status).toBe(404);
    expect(findWorkboardUsers).not.toHaveBeenCalled();
  });
});
