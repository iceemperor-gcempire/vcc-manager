/**
 * 프로젝트에 걸린 작업판 (#802 · #1431) — POST /api/projects/:id/workboards/:workboardId · GET /api/projects/:id/workboards
 *
 * 새로 거는 것은 열 수 있는 판만이다 (접근 그룹에 들고 켜져 있는 판). 이미 걸린 판의 목록은 접근 그룹에 든 판만 싣되,
 * 꺼진 판도 싣는다 — "비활성"으로 보여야 떼어 낼 수 있다. 판정에 쓰는 칸은 판정 파일이 읽는다.
 * 접근 판정(프로젝트 · 작업판)과 판정 파일은 실물을 쓰고, 일반 사용자로 본다 — 관리자는 접근 검사를 건너뛴다.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../models/Project', () => ({ find: jest.fn(), findOne: jest.fn(), findById: jest.fn() }));
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn() }));

const Project = require('../models/Project');
const Workboard = require('../models/Workboard');

const hex = (n, head = '6d') => `${head}${String(n).padStart(22, '0')}`;
const PROJECT = hex(1, '6c');
const ID = { open: hex(1), off: hex(2), closed: hex(3), offClosed: hex(4), adminOnly: hex(5), gone: hex(9) };

const owner = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const reader = { _id: 'u2', isAdmin: false, groupIds: ['g1'] };   // 프로젝트를 공유받은 사람 — 읽을 수는 있고 고칠 수는 없다
const outsider = { _id: 'u3', isAdmin: false, groupIds: ['g9'] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

// Mongoose 문서 흉내 — 칸은 접근자로 읽히고, 제 것으로 열거되는 속성은 속에 든 것뿐이다.
// 그래서 문서를 그대로 펼쳐 응답을 만들면 칸이 실리지 않는다 (toObject 를 지나야 실린다)
const fakeDoc = (plain) => {
  const doc = { $__: {}, _doc: plain };
  for (const key of Object.keys(plain)) Object.defineProperty(doc, key, { get: () => plain[key] });
  Object.defineProperty(doc, 'toObject', { value: () => ({ ...plain }) });
  Object.defineProperty(doc, 'toJSON', { value: () => ({ ...plain }) });
  return doc;
};
const board = (id, extra = {}) => fakeDoc({
  _id: id, name: `판 ${id.slice(-1)}`, description: '', workboardType: 'image', outputFormat: 'image', isActive: true,
  allowedGroupIds: ['g1'], serverId: { _id: 'srv-1', name: '서버', serverType: 'ComfyUI' }, additionalInputFields: [], ...extra,
});
const BOARDS = {
  [ID.open]: board(ID.open),
  [ID.off]: board(ID.off, { isActive: false }),
  [ID.closed]: board(ID.closed, { name: '남의 그룹 판', allowedGroupIds: ['g9'] }),
  [ID.offClosed]: board(ID.offClosed, { name: '남의 그룹의 꺼진 판', isActive: false, allowedGroupIds: ['g9'] }),
  [ID.adminOnly]: board(ID.adminOnly, { name: '관리자 전용 판', allowedGroupIds: [] }),
};

// Mongoose 쿼리 흉내 — 무엇을 골라 읽고 무엇을 붙였는지 적어 둔다
const chain = (result) => {
  const c = { selected: [], populated: [], leaned: 0 };
  c.select = (arg) => { c.selected.push(arg); return c; };
  c.populate = (...args) => { c.populated.push(args); return c; };
  c.lean = () => { c.leaned += 1; return c; };
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
};

// 조회 조건 평가 — 이 라우트들의 프로젝트 조회가 쓰는 꼴만 안다 (같음 · $ne · $in · $or). 모르는 꼴이면 던진다
const matches = (doc, filter) => Object.entries(filter).every(([key, cond]) => {
  if (key === '$or') return cond.some((sub) => matches(doc, sub));
  if (key.startsWith('$')) throw new Error(`테스트가 모르는 조건: ${key}`);
  const value = doc[key];
  if (cond && typeof cond === 'object' && !Array.isArray(cond)) {
    const ops = Object.keys(cond);
    if (ops.length === 1 && ops[0] === '$in') return [].concat(value ?? []).some((v) => cond.$in.map(String).includes(String(v)));
    if (ops.length === 1 && ops[0] === '$ne') return String(value) !== String(cond.$ne);
    throw new Error(`테스트가 모르는 조건: ${key} ${ops.join(',')}`);
  }
  return String(value) === String(cond);
});

let project;   // 요청이 찾는 프로젝트 문서 — 주인은 u1, g1 그룹에 공유
let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/projects', require('../routes/projects')); // eslint-disable-line global-require
});
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = owner;
  project = { _id: PROJECT, userId: 'u1', scope: 'personal', isPublic: false, allowedGroupIds: ['g1'], workboardIds: [], save: jest.fn().mockResolvedValue(undefined) };
  // 라우트가 건 조건을 그대로 평가한다 — 조건이 빠지면 닿지 못할 사람에게 문서가 나온다
  Project.findOne.mockImplementation((filter) => chain(matches(project, filter) ? project : null));
  // 식별자는 16진수 글이라 대소문자를 가리지 않는다 — 실제 조회가 그렇게 찾는다
  const stored = (id) => BOARDS[String(id).toLowerCase()] || null;
  Workboard.findById.mockImplementation((id) => chain(stored(id)));
  Workboard.find.mockImplementation((filter) => chain(filter._id.$in.map(stored).filter(Boolean)));
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('POST /api/projects/:id/workboards/:workboardId — 새로 거는 것은 열 수 있는 판만', () => {
  const attach = (workboardId) => request(app).post(`/api/projects/${PROJECT}/workboards/${workboardId}`);
  const untouched = () => {
    expect(project.workboardIds).toEqual([]);
    expect(project.save).not.toHaveBeenCalled();
  };

  test('열 수 있는 판을 건다 — 판은 판정에 쓰는 칸만 읽는다', async () => {
    const res = await attach(ID.open);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { workboardIds: [ID.open] } });
    expect(project.save).toHaveBeenCalledTimes(1);
    const query = Workboard.findById.mock.results[0].value;
    expect(Workboard.findById).toHaveBeenCalledWith(ID.open);
    expect(query.selected).toEqual(['_id isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([]);
  });

  test.each([
    ['없는 판', ID.gone, 404, '작업판을 찾을 수 없습니다'],
    ['접근 그룹에 들지 않은 판', ID.closed, 403, '이 작업판에 접근할 권한이 없습니다'],
    ['관리자 전용 판', ID.adminOnly, 403, '이 작업판에 접근할 권한이 없습니다'],
    ['꺼진 판', ID.off, 403, '비활성 작업판입니다.'],
    // 접근할 수 없는 사람에게는 그 판이 켜져 있는지를 알려 주지 않는다
    ['접근할 수 없고 꺼진 판', ID.offClosed, 403, '이 작업판에 접근할 권한이 없습니다'],
  ])('%s 은 걸지 않는다', async (_name, id, status, message) => {
    const res = await attach(id);
    expect(res.status).toBe(status);
    expect(res.body).toEqual({ success: false, message });
    untouched();
  });

  test('식별자 꼴이 아닌 판 값은 조회하지 않고 404', async () => {
    for (const bad of ['abc', 'abcdefghijkl', `${ID.open}0`]) {
      const res = await attach(bad);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, message: '작업판을 찾을 수 없습니다' });
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    untouched();
  });

  test('관리자는 접근 그룹과 무관하게 걸지만, 꺼진 판은 관리자도 새로 걸지 않는다', async () => {
    mockCurrentUser = admin;
    expect((await attach(ID.closed)).status).toBe(200);
    expect(project.workboardIds).toEqual([ID.closed]);
    const res = await attach(ID.off);
    expect(res.status).toBe(403);
    expect(project.workboardIds).toEqual([ID.closed]);
  });

  test('이미 걸린 판은 다시 넣지 않는다 — 대문자로 적어 보내도 같은 판으로 알아본다', async () => {
    project.workboardIds = [ID.open];
    for (const id of [ID.open, ID.open.toUpperCase()]) {
      const res = await attach(id);
      expect(res.status).toBe(200);
      expect(res.body.data.workboardIds).toEqual([ID.open]);
    }
    expect(project.save).not.toHaveBeenCalled();
  });

  test.each([['프로젝트를 읽을 수만 있는 사람', reader], ['프로젝트에 닿지 못하는 사람', outsider]])(
    '%s 은 걸지 못한다 — 판을 읽지도 않는다', async (_name, user) => {
      mockCurrentUser = user;
      const res = await attach(ID.open);
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, message: '프로젝트를 찾을 수 없습니다' });
      expect(Workboard.findById).not.toHaveBeenCalled();
      untouched();
    });
});

describe('DELETE /api/projects/:id/workboards/:workboardId — 떼어 내기는 판정하지 않는다', () => {
  const detach = (workboardId) => request(app).delete(`/api/projects/${PROJECT}/workboards/${workboardId}`);

  test.each([
    ['꺼진 판', ID.off],
    ['더는 접근할 수 없는 판', ID.closed],
    ['지워진 판', ID.gone],
  ])('%s 도 떼어 낸다 — 판을 읽지 않는다', async (_name, id) => {
    project.workboardIds = [ID.open, id];
    const res = await detach(id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { workboardIds: [ID.open] } });
    expect(project.save).toHaveBeenCalledTimes(1);
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('프로젝트를 읽을 수만 있는 사람은 떼어 내지 못한다', async () => {
    mockCurrentUser = reader;
    project.workboardIds = [ID.open];
    const res = await detach(ID.open);
    expect(res.status).toBe(404);
    expect(project.workboardIds).toEqual([ID.open]);
    expect(project.save).not.toHaveBeenCalled();
  });
});

describe('GET /api/projects/:id/workboards — 이미 걸린 판을 알아본다', () => {
  const list = () => request(app).get(`/api/projects/${PROJECT}/workboards`);
  beforeEach(() => { project.workboardIds = [ID.off, ID.closed, ID.gone, ID.open, ID.adminOnly, ID.offClosed]; });

  test.each([['프로젝트 주인', owner], ['프로젝트를 공유받은 사람', reader]])(
    '%s 에게 접근 그룹에 든 판만, 걸린 순서대로 싣는다 — 꺼진 판도 싣는다', async (_name, user) => {
      mockCurrentUser = user;
      const res = await list();
      expect(res.status).toBe(200);
      expect(res.body.data.workboards.map((wb) => wb._id)).toEqual([ID.off, ID.open]);
      expect(res.body.data.workboards[0]).toMatchObject({ isActive: false, serverId: { name: '서버', serverType: 'ComfyUI' } });
      // 접근할 수 없는 판의 것은 응답 어디에도 없다
      const body = JSON.stringify(res.body);
      for (const hiddenText of ['남의 그룹 판', '남의 그룹의 꺼진 판', '관리자 전용 판', ID.closed, ID.adminOnly, ID.offClosed]) {
        expect(body).not.toContain(hiddenText);
      }
    });

  test('판정에만 쓴 칸(접근 그룹)은 싣지 않는다', async () => {
    const res = await list();
    const listed = ['_id', 'additionalInputFields', 'description', 'isActive', 'name', 'outputFormat', 'serverId', 'workboardType'];
    // 실린 판마다 본다 — 목록이 비면 아무것도 확인하지 않은 것이므로 개수까지 견준다
    expect(res.body.data.workboards.map((wb) => Object.keys(wb).sort())).toEqual([listed, listed]);
  });

  // 싣는 것은 카드 꼴이다 (#1437) — 조회가 고른 칸에 기대지 않는다. 관리자에게도 같다 (관리 화면이 읽는 응답이 아니다)
  test.each([['프로젝트 주인', owner], ['관리자', admin]])('%s — 조회가 더 넓게 읽혀도 카드 꼴에 적힌 칸만 싣는다', async (_name, user) => {
    mockCurrentUser = user;
    project.workboardIds = [ID.open];
    const wide = board(ID.open, {
      workflowData: '{"n":1}', serverUrl: 'http://comfy.invalid', llmExtraParams: { a: 1 }, createdBy: { email: 'maker@example.com' },
      serverId: { _id: 'srv-1', name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', isActive: true },
    });
    Workboard.find.mockImplementation(() => chain([wide]));
    const res = await list();
    expect(res.body.data.workboards).toEqual([{
      _id: ID.open, name: `판 ${ID.open.slice(-1)}`, description: '', workboardType: 'image', outputFormat: 'image', isActive: true,
      serverId: { _id: 'srv-1', name: '서버', serverType: 'ComfyUI' }, additionalInputFields: [],
    }]);
    const body = JSON.stringify(res.body);
    for (const hiddenText of ['comfy.invalid', 'maker@example.com', 'llmExtraParams', 'workflowData', 'allowedGroupIds']) {
      expect(body).not.toContain(hiddenText);
    }
  });

  test('판은 판정 파일이 읽는다 — 싣는 칸에 판정에 쓰는 칸을 더해 읽고, 서버는 이름 · 종류만 붙인다', async () => {
    await list();
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: project.workboardIds } });
    const query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name description workboardType outputFormat isActive serverId additionalInputFields allowedGroupIds']);
    expect(query.populated).toEqual([['serverId', 'name serverType']]);
    // 문서로 읽는다 — 스키마 기본값이 채워진 값을 싣는다 (활성 칸이 없는 옛 판이 "비활성"으로 보이지 않게)
    expect(query.leaned).toBe(0);
    // 프로젝트에서는 걸린 판의 식별자만 읽는다
    expect(Project.findOne.mock.results[0].value.selected).toEqual(['workboardIds']);
    expect(Project.findOne.mock.results[0].value.populated).toEqual([]);
  });

  test('관리자에게는 걸린 판을 전부 싣는다 (지워진 판은 빠진다)', async () => {
    mockCurrentUser = admin;
    const res = await list();
    expect(res.body.data.workboards.map((wb) => wb._id)).toEqual([ID.off, ID.closed, ID.open, ID.adminOnly, ID.offClosed]);
  });

  test('걸린 판이 없으면 판을 찾지 않는다', async () => {
    project.workboardIds = [];
    const res = await list();
    expect(res.body).toEqual({ success: true, data: { workboards: [] } });
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('프로젝트에 닿지 못하는 사람은 404 — 판을 찾지 않는다', async () => {
    mockCurrentUser = outsider;
    const res = await list();
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    expect(Workboard.find).not.toHaveBeenCalled();
  });
});
