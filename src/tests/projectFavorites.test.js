/**
 * 프로젝트 즐겨찾기 라우트 (#1431) — GET /api/projects/favorites · POST /api/projects/:id/favorite,
 * 그리고 별 표시에 쓰는 GET /api/projects 의 favoriteIds · GET /api/projects/:id 의 isFavorite
 *
 * 규칙은 services/favorites.js 에 있고 favorites.test.js 가 본다. 여기서는 라우트가 그 규칙을 지나는지와 응답의 꼴을 본다:
 * 더는 볼 수 없는 프로젝트는 즐겨찾기 목록에 실리지 않고, 그래도 뺄 수는 있다.
 * 프로젝트 접근 판정은 실물을 쓰고, 일반 사용자로 본다.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../utils/projectCounts', () => ({ buildProjectCounts: jest.fn().mockResolvedValue({ images: 1, promptData: 0, jobs: 2 }) }));
jest.mock('../models/Project', () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn() }));

const Project = require('../models/Project');
const User = require('../models/User');
const { buildProjectCounts } = require('../utils/projectCounts');

const hex = (n) => `6e${String(n).padStart(22, '0')}`;
const ID = { mine: hex(1), shared: hex(2), revoked: hex(3), open: hex(4), gone: hex(9) };

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };

// 프로젝트 문서 흉내 — 응답에 실을 때 toObject 를 지난다
const project = (id, extra = {}) => {
  const plain = { _id: id, name: `프로젝트 ${id.slice(-1)}`, userId: 'u1', isPublic: false, allowedGroupIds: [], tagId: { _id: `tag-${id.slice(-1)}`, name: 't', color: '#000' }, ...extra };
  return { ...plain, toObject: () => ({ ...plain }) };
};
const DOCS = {
  [ID.mine]: project(ID.mine),
  [ID.shared]: project(ID.shared, { userId: 'u2', allowedGroupIds: ['g1'] }),
  // 공유받아 즐겨찾기해 둔 뒤 공유가 거둬진 프로젝트
  [ID.revoked]: project(ID.revoked, { userId: 'u2', name: '거둬진 프로젝트', allowedGroupIds: ['g9'] }),
  [ID.open]: project(ID.open, { userId: 'u2', isPublic: true }),
};

const chain = (result) => {
  const c = {};
  for (const m of ['select', 'populate', 'sort', 'lean']) c[m] = () => c;
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
};

let saved;
let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/projects', require('../routes/projects')); // eslint-disable-line global-require
});
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = member;
  saved = [];
  User.findById.mockImplementation(() => chain({ favoriteProjects: saved }));
  User.updateOne.mockResolvedValue({});
  Project.find.mockImplementation((filter) => chain(((filter._id && filter._id.$in) || []).map((id) => DOCS[id]).filter(Boolean)));
  Project.findById.mockImplementation((id) => chain(DOCS[id] || null));
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GET /api/projects/favorites', () => {
  test('저장한 순서대로, 지금 볼 수 있는 프로젝트만 개수와 함께 싣는다', async () => {
    saved = [ID.open, ID.revoked, ID.mine, ID.shared];
    const res = await request(app).get('/api/projects/favorites');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.projects.map((p) => p._id)).toEqual([ID.open, ID.mine, ID.shared]);
    expect(res.body.data.projects[0]).toMatchObject({ name: '프로젝트 4', counts: { images: 1, promptData: 0, jobs: 2 }, tagId: { name: 't' } });
    // 볼 수 없는 프로젝트의 것은 응답 어디에도 없다
    expect(JSON.stringify(res.body)).not.toContain('거둬진 프로젝트');
    expect(JSON.stringify(res.body)).not.toContain(ID.revoked);
    // 개수는 보는 사람의 것으로, 실은 프로젝트만큼만 센다
    expect(buildProjectCounts.mock.calls).toEqual([['u1', 'tag-4'], ['u1', 'tag-1'], ['u1', 'tag-2']]);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test('지워진 프로젝트는 저장 목록에서 뺀다', async () => {
    saved = [ID.gone, ID.mine];
    const res = await request(app).get('/api/projects/favorites');
    expect(res.body.data.projects.map((p) => p._id)).toEqual([ID.mine]);
    expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $pull: { favoriteProjects: { $in: [ID.gone] } } });
  });

  test('저장한 것이 없으면 빈 목록', async () => {
    const res = await request(app).get('/api/projects/favorites');
    expect(res.body).toEqual({ success: true, data: { projects: [] } });
    expect(Project.find).not.toHaveBeenCalled();
  });
});

describe('POST /api/projects/:id/favorite', () => {
  const toggle = (id) => request(app).post(`/api/projects/${id}/favorite`);

  test('볼 수 있는 프로젝트를 넣는다', async () => {
    saved = [ID.mine];
    const res = await toggle(ID.shared);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { isFavorite: true, favoriteCount: 2 } });
    expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $addToSet: { favoriteProjects: ID.shared } });
  });

  test('있던 것은 뺀다 — 더는 볼 수 없는 프로젝트도 뺄 수 있다', async () => {
    saved = [ID.mine, ID.revoked];
    const res = await toggle(ID.revoked);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { isFavorite: false, favoriteCount: 1 } });
    expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $pull: { favoriteProjects: ID.revoked } });
    expect(Project.findById).not.toHaveBeenCalled();
  });

  test.each([['볼 수 없는 프로젝트', ID.revoked], ['없는 프로젝트', ID.gone], ['식별자 꼴이 아닌 값', 'not-an-id']])(
    '%s 는 넣지 않고 404 — 셋의 답이 같다', async (_name, id) => {
      const res = await toggle(id);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, message: '프로젝트를 찾을 수 없습니다' });
      expect(User.updateOne).not.toHaveBeenCalled();
    });

  test('보이는 즐겨찾기가 3개면 더 넣지 않는다 — 볼 수 없게 된 것은 세지 않는다', async () => {
    DOCS[hex(5)] = project(hex(5));
    saved = [ID.mine, ID.shared, ID.open];
    let res = await toggle(hex(5));
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ success: false, message: '즐겨찾기는 최대 3개까지 가능합니다' });
    expect(User.updateOne).not.toHaveBeenCalled();

    saved = [ID.mine, ID.revoked, ID.open];
    res = await toggle(hex(5));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ isFavorite: true, favoriteCount: 4 });
    delete DOCS[hex(5)];
  });

  test('사용자 문서가 없으면 404', async () => {
    User.findById.mockImplementation(() => chain(null));
    const res = await toggle(ID.mine);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: '사용자를 찾을 수 없습니다' });
  });
});

describe('별 표시에 쓰는 값', () => {
  test('GET /api/projects — 저장된 즐겨찾기의 식별자를 글로 싣는다', async () => {
    saved = [ID.mine, ID.shared];
    Project.find.mockImplementation(() => chain([DOCS[ID.mine], DOCS[ID.shared]]));
    const res = await request(app).get('/api/projects');
    expect(res.status).toBe(200);
    expect(res.body.data.favoriteIds).toEqual([ID.mine, ID.shared]);
  });

  test('GET /api/projects/:id — 즐겨찾기 여부', async () => {
    Project.findOne.mockImplementation(() => chain(DOCS[ID.shared]));
    saved = [ID.shared];
    let res = await request(app).get(`/api/projects/${ID.shared}`);
    expect(res.body.data.project.isFavorite).toBe(true);
    saved = [ID.mine];
    res = await request(app).get(`/api/projects/${ID.shared}`);
    expect(res.body.data.project.isFavorite).toBe(false);
  });
});
