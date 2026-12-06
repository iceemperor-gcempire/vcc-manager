/**
 * 저장하는 글에 적는 작업판 (#1431) — POST /api/texts/generated
 *
 * 내용을 직접 보내 저장할 때, 요청이 고른 작업판은 적어도 되는지 판정하고(있다 · 접근 그룹) 판정이 읽은 문서의 식별자를 적는다.
 * 적을 수 없는 판은 적지 않고 글은 그대로 저장한다. 대화의 메시지를 저장할 때는 그 대화에 적힌 판을 그대로 옮긴다 —
 * 그 값은 요청이 고른 것이 아니다.
 * 접근 판정과 판정 파일은 실물을 쓰고, 일반 사용자로 본다 — 관리자는 접근 검사를 건너뛴다.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/GeneratedText', () => ({ create: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ findById: jest.fn() }));
jest.mock('../services/tagAccess', () => ({
  ...jest.requireActual('../services/tagAccess'),
  usableTagIds: jest.fn(async () => []),
}));

const Workboard = require('../models/Workboard');
const GeneratedText = require('../models/GeneratedText');
const ConversationJob = require('../models/ConversationJob');

const hex = (n) => `6d${String(n).padStart(22, '0')}`;
const ID = { open: hex(1), off: hex(2), closed: hex(3), adminOnly: hex(4), gone: hex(9), fromConversation: hex(7) };

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

// 읽힌 문서가 가진 식별자 객체 — 저장되는 값이 요청이 보낸 글이 아니라 이 객체인지 본다
const storedIdOf = (id) => ({ toString: () => id, toJSON: () => id });
const board = (id, extra = {}) => ({
  _id: storedIdOf(id), name: `판 ${id.slice(-1)}`, isActive: true, allowedGroupIds: ['g1'], serverId: 'srv-1', promptGeneratorInstructions: '판의 지침', ...extra,
});
const BOARDS = {
  [ID.open]: board(ID.open),
  [ID.off]: board(ID.off, { isActive: false }),
  [ID.closed]: board(ID.closed, { allowedGroupIds: ['g9'] }),
  [ID.adminOnly]: board(ID.adminOnly, { allowedGroupIds: [] }),
};

// Mongoose 쿼리 흉내 — 고른 칸만 돌려준다 (판정에 쓰는 칸을 빠뜨리고 읽으면 판정이 달라진다). 무엇을 골랐는지 적어 둔다
function chainOf(doc) {
  const calls = { select: [], populate: [], lean: 0 };
  const chain = {
    calls,
    select(arg) { calls.select.push(arg); return chain; },
    populate(...args) { calls.populate.push(args); return chain; },
    lean() { calls.lean += 1; return chain; },
    then(resolve, reject) {
      const names = calls.select.join(' ').split(' ').filter(Boolean);
      const picked = doc && names.length > 0
        ? Object.fromEntries(['_id', ...names].filter((name) => name in doc).map((name) => [name, doc[name]]))
        : doc;
      return Promise.resolve(picked).then(resolve, reject);
    },
  };
  return chain;
}

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/texts', require('../routes/texts')); // eslint-disable-line global-require
});
beforeEach(() => {
  jest.clearAllMocks();
  mockCurrentUser = member;
  // 식별자는 16진수 글이라 대소문자를 가리지 않는다 — 실제 조회가 그렇게 찾는다
  Workboard.findById.mockImplementation((id) => chainOf(BOARDS[String(id).toLowerCase()] || null));
  GeneratedText.create.mockImplementation(async (fields) => ({ _id: 't1', ...fields }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const save = (body) => request(app).post('/api/texts/generated').send({ content: '저장할 글', ...body });
const storedBoard = () => GeneratedText.create.mock.calls[0][0].workboardId;

describe('내용을 직접 보내 저장할 때 — 요청이 고른 작업판', () => {
  test('접근할 수 있는 판은 적는다 — 판정에 쓰는 칸만 읽고, 읽은 문서의 식별자를 적는다', async () => {
    const res = await save({ workboardId: ID.open });
    expect(res.status).toBe(201);
    expect(Workboard.findById.mock.calls).toEqual([[ID.open]]);
    const query = Workboard.findById.mock.results[0].value;
    expect(query.calls).toEqual({ select: ['_id isActive allowedGroupIds serverId'], populate: [], lean: 1 });
    expect(storedBoard()).toBe(BOARDS[ID.open]._id);
  });

  test.each([
    ['대문자로 적은 식별자', ID.open.toUpperCase()],
    ['문서 꼴 ({ _id })', { _id: ID.open.toUpperCase() }],
  ])('%s 도 같은 판으로 읽고, 보낸 값이 아니라 읽은 문서의 식별자를 적는다', async (_name, sent) => {
    const res = await save({ workboardId: sent });
    expect(res.status).toBe(201);
    expect(Workboard.findById.mock.calls).toEqual([[ID.open]]);
    expect(storedBoard()).toBe(BOARDS[ID.open]._id);
  });

  test('꺼진 판도 적는다 — 적는 것은 여는 것이 아니다', async () => {
    const res = await save({ workboardId: ID.off });
    expect(res.status).toBe(201);
    expect(storedBoard()).toBe(BOARDS[ID.off]._id);
  });

  test.each([
    ['접근 그룹에 들지 않은 판', member, ID.closed],
    ['관리자 전용 판', member, ID.adminOnly],
    ['그룹이 없는 사용자', loner, ID.open],
    ['없는 판', member, ID.gone],
  ])('%s 은 적지 않는다 — 글은 저장한다', async (_name, user, id) => {
    mockCurrentUser = user;
    const res = await save({ workboardId: id });
    expect(res.status).toBe(201);
    expect(GeneratedText.create).toHaveBeenCalledTimes(1);
    expect(GeneratedText.create.mock.calls[0][0]).toMatchObject({ userId: user._id, content: '저장할 글' });
    expect(storedBoard()).toBeUndefined();
    // 응답에도 그 판의 것이 없다
    expect(JSON.stringify(res.body)).not.toContain(id);
  });

  test.each([
    ['식별자 꼴이 아닌 글', 'not-an-id'],
    ['조회 연산자 꼴의 객체', { $ne: null }],
    ['배열', [ID.open]],
    ['숫자', 42],
  ])('%s 은 조회하지 않고 적지 않는다 — 글은 저장한다', async (_name, sent) => {
    const res = await save({ workboardId: sent });
    expect(res.status).toBe(201);
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(storedBoard()).toBeUndefined();
  });

  test.each([['보내지 않음', {}], ['null', { workboardId: null }], ['빈 글', { workboardId: '' }]])(
    '판을 고르지 않으면(%s) 판을 읽지 않는다', async (_name, body) => {
      const res = await save(body);
      expect(res.status).toBe(201);
      expect(Workboard.findById).not.toHaveBeenCalled();
      expect(storedBoard()).toBeUndefined();
    });

  test('관리자는 접근 그룹과 무관하게 적는다', async () => {
    mockCurrentUser = admin;
    const res = await save({ workboardId: ID.adminOnly });
    expect(res.status).toBe(201);
    expect(storedBoard()).toBe(BOARDS[ID.adminOnly]._id);
  });
});

describe('대화의 메시지를 저장할 때 — 그 대화에 적힌 판을 옮긴다', () => {
  const conversation = (over = {}) => ({
    _id: 'c1', userId: 'u1', model: 'gpt-x', workboardId: ID.fromConversation,
    messages: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '답' }],
    ...over,
  });
  const found = (doc) => ConversationJob.findById.mockReturnValue({ lean: async () => doc });

  test('요청이 함께 보낸 판은 읽지도 적지도 않는다', async () => {
    found(conversation());
    const res = await request(app).post('/api/texts/generated').send({ conversationJobId: 'c1', messageIndex: 1, workboardId: ID.closed });
    expect(res.status).toBe(201);
    expect(ConversationJob.findById.mock.calls).toEqual([['c1']]); // 대화는 요청이 고른 그 식별자로 찾는다
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(GeneratedText.create.mock.calls[0][0]).toMatchObject({ content: '답', workboardId: ID.fromConversation, sourcePrompt: '질문' });
  });

  test('남의 대화는 저장하지 못한다', async () => {
    found(conversation({ userId: 'u2' }));
    const res = await request(app).post('/api/texts/generated').send({ conversationJobId: 'c1', messageIndex: 1 });
    expect(res.status).toBe(403);
    expect(ConversationJob.findById.mock.calls).toEqual([['c1']]);
    expect(GeneratedText.create).not.toHaveBeenCalled();
  });
});
