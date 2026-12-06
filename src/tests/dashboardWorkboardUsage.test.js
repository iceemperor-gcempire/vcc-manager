/**
 * 대시보드의 "자주 쓰는 작업판" (#453 · #1431) — GET /api/dashboard/workboard-usage
 *
 * 그 사용자가 열 수 있는 판만 싣는다. 조건은 판정 파일의 것이고(openableWorkboardFilter), 여기서는 라우트가
 * 그 조건으로 찾는지와 싣는 칸을 본다. 접근 판정은 실물을 쓰고, 일반 사용자로 본다.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../models/Workboard', () => ({ find: jest.fn() }));

const Workboard = require('../models/Workboard');

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1', 'g2'] };
const loner = { _id: 'u2', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

const chain = (result) => {
  const q = { selected: [], populated: [], sorted: [], limited: [] };
  q.select = (arg) => { q.selected.push(arg); return q; };
  q.populate = (...args) => { q.populated.push(args); return q; };
  q.sort = (arg) => { q.sorted.push(arg); return q; };
  q.limit = (arg) => { q.limited.push(arg); return q; };
  q.lean = () => q;
  q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return q;
};

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/dashboard', require('../routes/dashboard')); // eslint-disable-line global-require
});
beforeEach(() => {
  jest.clearAllMocks();
  Workboard.find.mockImplementation(() => chain([{ _id: 'w1', name: '판', usageCount: 3, outputFormat: 'image', serverId: { name: '서버', serverType: 'ComfyUI' } }]));
});

describe('GET /api/dashboard/workboard-usage', () => {
  test.each([
    ['그룹에 든 사용자', member, { isActive: { $ne: false }, allowedGroupIds: { $in: ['g1', 'g2'] } }],
    // 그룹이 없는 사용자는 아무 판도 찾지 못하는 조건이 된다
    ['그룹이 없는 사용자', loner, { isActive: { $ne: false }, _id: null }],
    // 꺼진 판은 관리자에게도 싣지 않는다 — 여는 화면에 쓰는 목록이다
    ['관리자', admin, { isActive: { $ne: false } }],
  ])('%s — 열 수 있는 판의 조건으로만 찾는다', async (_name, user, filter) => {
    mockCurrentUser = user;
    const res = await request(app).get('/api/dashboard/workboard-usage');
    expect(res.status).toBe(200);
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find).toHaveBeenCalledWith(filter);
    expect(res.body.data.workboards).toHaveLength(1);
  });

  test('요청 값으로 조건을 넓히지 못한다', async () => {
    mockCurrentUser = member;
    await request(app).get('/api/dashboard/workboard-usage?includeInactive=true&includeAll=true&isActive=false&allowedGroupIds=g9');
    expect(Workboard.find).toHaveBeenCalledWith({ isActive: { $ne: false }, allowedGroupIds: { $in: ['g1', 'g2'] } });
  });

  // 싣는 것은 카드 꼴이다 (#1437) — 조회가 고른 칸에 기대지 않는다
  test.each([['그룹에 든 사용자', member], ['관리자', admin]])('%s — 조회가 더 넓게 읽혀도 카드 꼴에 적힌 칸만 싣는다', async (_name, user) => {
    mockCurrentUser = user;
    Workboard.find.mockImplementation(() => chain([{
      _id: 'w1', name: '판', usageCount: 3, outputFormat: 'image', workflowData: '{"n":1}', serverUrl: 'http://comfy.invalid', allowedGroupIds: ['g1'],
      serverId: { _id: 's1', name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { timeout: 1 } },
    }]));
    const res = await request(app).get('/api/dashboard/workboard-usage');
    expect(res.body.data.workboards).toEqual([
      { _id: 'w1', name: '판', usageCount: 3, outputFormat: 'image', serverId: { _id: 's1', name: '서버', serverType: 'ComfyUI' } },
    ]);
  });

  test('싣는 칸과 개수 — 많이 쓴 순으로, 기본 4개 · 최대 10개', async () => {
    mockCurrentUser = member;
    await request(app).get('/api/dashboard/workboard-usage');
    let query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name usageCount outputFormat serverId']);
    expect(query.populated).toEqual([['serverId', 'name serverType']]);
    expect(query.sorted).toEqual([{ usageCount: -1, createdAt: -1 }]);
    expect(query.limited).toEqual([4]);

    await request(app).get('/api/dashboard/workboard-usage?limit=999');
    query = Workboard.find.mock.results[1].value;
    expect(query.limited).toEqual([10]);
  });
});
