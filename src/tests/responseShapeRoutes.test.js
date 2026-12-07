/**
 * 작업판 · 서버 · 프롬프트 가이드를 직접 싣는 라우트가 누구에게 무엇을 싣는가 (#1437)
 * — GET /api/workboards · /favorites · /:id · GET /api/servers · POST · PUT /api/servers · GET /api/prompt-guides · /:id
 *
 * 일반 사용자에게는 꼴 파일(src/services/workboardView.js)에 적힌 칸만 싣고, 관리자에게는 읽은 문서를 그대로 싣는다
 * (관리 화면 · 구성 스크립트가 읽는다). 저장된 서버 키는 관리자에게도 싣지 않는다.
 *
 * 모델은 실물이다 — 조회만 흉내 내어 "가장 넓게 읽힌 문서"(스키마의 모든 칸 + 통째로 붙은 서버 · 가이드 · 만든 사람)를 돌려준다.
 * 라우트가 조회에서 칸을 얼마나 골랐든, 일반 사용자에게 나가는 것은 꼴에 적힌 칸뿐이어야 한다. 글 칸마다 표식이 들어 있어
 * 응답의 글에서 싣지 않는 칸의 값을 찾는다. 접근 판정과 판정 파일도 실물이다 — 일반 사용자로 본다.
 * 꼴 자체(어느 칸이 나가는가)는 workboardView.test.js 가 고정한다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    // 전역 인증이 채운 사용자를 확인하는 자리 — 관리자 검사는 실물이 그 값을 읽는다
    requireAuth: (req, res, next) => (req.user ? next() : res.status(401).json({ message: 'Authentication required' })),
  };
});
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
const User = require('../models/User');
const Group = require('../models/Group');
const {
  boardCard, boardDetail, serverStatus, guideLabel,
} = require('../services/workboardView');
const { getOmitConditionedFieldNames, getSupportedBuiltinInputs } = require('../utils/workflowDirectives');
const {
  fullDoc, fullPerson, fullBoard, sent, pathsOf, marksIn, hiddenMarksIn: hiddenMarks, credentialMarksIn,
} = require('./setup/fullDocument');

const MODELS = { Workboard, Server, PromptGuide, User, Group };
const GROUP = new mongoose.Types.ObjectId();
const member = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [GROUP] };
const admin = { _id: new mongoose.Types.ObjectId(), isAdmin: true, groupIds: [] };

// Mongoose 조회 흉내 — 무엇을 부르든 이어지고, 기다리면 result 를 준다. 부른 것을 적어 둔다
function queryOf(result) {
  const calls = [];
  const chain = new Proxy({}, {
    get(_target, name) {
      if (name === 'calls') return calls;
      if (name === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return (...args) => { calls.push([name, ...args]); return chain; };
    },
  });
  return chain;
}
const called = (chain, name) => chain.calls.filter((call) => call[0] === name).map((call) => call.slice(1));
// 응답으로 나간 서버 문서에서 저장된 키만 뺀 것 — 꼴 파일의 함수를 쓰지 않고 따로 만든다 (견줄 대상이 같은 함수에서 나오지 않게)
const keyless = ({ configuration: { apiKey: _stored, ...configuration }, ...rest }) => ({ ...rest, configuration });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  app.use('/api/workboards', require('../routes/workboards')); // eslint-disable-line global-require
  app.use('/api/servers', require('../routes/servers')); // eslint-disable-line global-require
  app.use('/api/prompt-guides', require('../routes/promptGuides')); // eslint-disable-line global-require
  return app;
}

let app;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  mockCurrentUser = member;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('GET /api/workboards — 목록', () => {
  let boards;
  let chain;
  beforeEach(() => {
    boards = [fullBoard(MODELS), fullBoard(MODELS)];
    chain = queryOf(boards);
    jest.spyOn(Workboard, 'find').mockReturnValue(chain);
    jest.spyOn(Workboard, 'countDocuments').mockResolvedValue(2);
  });

  test('일반 사용자에게는 카드 꼴로 싣는다 — 만든 사람 · 접근 그룹은 붙여 읽지도 않는다', async () => {
    const res = await request(app).get('/api/workboards');
    expect(res.status).toBe(200);
    // 응답 전체 — 판의 목록과 쪽 정보 말고는 아무것도 싣지 않는다
    expect(res.body).toEqual({
      workboards: sent(boards.map((board) => boardCard(board))),
      pagination: { total: 2, pages: 1, page: 1, limit: 10, current: 1 },
    });
    expect(hiddenMarks(res.body)).toEqual([]);
    for (const name of ['workflowData', 'serverUrl', 'createdBy', 'allowedGroupIds', 'llmExtraParams']) {
      expect(res.body.workboards[0]).not.toHaveProperty(name);
    }
    expect(res.body.workboards[0].serverId).toEqual({ _id: String(boards[0].serverId._id), name: boards[0].serverId.name, serverType: boards[0].serverId.serverType });
    expect(called(chain, 'populate')).toEqual([
      ['serverId', 'name serverType'],
      ['promptGuideIds', 'title isActive'],
    ]);
  });

  test('관리자에게는 읽은 문서를 그대로 싣는다 — 서버의 칸 · 만든 사람 · 접근 그룹까지 붙여 읽는다', async () => {
    mockCurrentUser = admin;
    const res = await request(app).get('/api/workboards');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboards: sent(boards), pagination: { total: 2, pages: 1, page: 1, limit: 10, current: 1 } });
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Workboard:serverUrl', 'Server:serverUrl', 'Group:name', 'User:nickname']));
    // 붙은 사용자 문서의 인증에 쓰는 칸은 관리자에게도 싣지 않는다 (그 문서들에는 들어 있다)
    expect(credentialMarksIn(boards.map((board) => board.toObject()))).not.toEqual([]);
    expect(credentialMarksIn(res.body)).toEqual([]);
    expect(called(chain, 'populate')).toEqual([
      ['serverId', 'name serverType serverUrl isActive'],
      ['promptGuideIds', 'title isActive'],
      ['createdBy', 'nickname email'],
      ['allowedGroupIds', 'name'],
    ]);
  });

  test('둘 다 워크플로 본문과 지침은 목록에서 빼고 읽는다', async () => {
    await request(app).get('/api/workboards');
    expect(called(chain, 'select')).toEqual([['-workflowData -promptGeneratorInstructions']]);
  });
});

describe('GET /api/workboards/:id — 판 열기', () => {
  let board;
  let payload;
  let chain;
  beforeEach(() => {
    board = fullBoard(MODELS, { groupIds: [GROUP] });
    board.populate = jest.fn(async () => board);
    // 응답으로 나갈 꼴(sent)에 계산한 값 둘을 얹은 것
    payload = {
      ...sent(board),
      omitConditionedFields: getOmitConditionedFieldNames(board.workflowData),
      supportedInputs: getSupportedBuiltinInputs(board.workflowData),
    };
    chain = queryOf(board);
    jest.spyOn(Workboard, 'findById').mockReturnValue(chain);
  });

  test('일반 사용자에게는 상세 꼴로 싣는다 — 서버는 표시만, 만든 사람은 붙여 읽지 않는다', async () => {
    const res = await request(app).get(`/api/workboards/${board._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboard: sent(boardDetail(payload)) });
    expect(hiddenMarks(res.body)).toEqual([]);
    // 지침과 계산한 값은 상세에 실린다
    expect(res.body.workboard).toHaveProperty('promptGeneratorInstructions');
    expect(res.body.workboard).toHaveProperty('omitConditionedFields');
    expect(res.body.workboard).toHaveProperty('supportedInputs');
    expect(called(chain, 'populate')).toEqual([['serverId', 'name serverType']]);
    expect(board.populate.mock.calls).toEqual([[{ path: 'promptGuideIds', select: 'title isActive' }]]);
  });

  test('관리자에게는 읽은 문서를 그대로 싣는다 — 워크플로 본문까지', async () => {
    mockCurrentUser = admin;
    const res = await request(app).get(`/api/workboards/${board._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboard: payload });
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Workboard:workflowData', 'Workboard:llmExtraParams', 'Server:serverUrl', 'User:nickname']));
    // 붙은 사용자 문서의 인증에 쓰는 칸은 관리자에게도 싣지 않는다 (그 문서에는 들어 있다)
    expect(credentialMarksIn(board.toObject())).not.toEqual([]);
    expect(credentialMarksIn(res.body)).toEqual([]);
    expect(called(chain, 'populate')).toEqual([['serverId', 'name serverType serverUrl isActive']]);
    expect(board.populate.mock.calls).toEqual([
      [{ path: 'promptGuideIds', select: 'title isActive' }],
      [{ path: 'createdBy', select: 'nickname email' }],
    ]);
  });

  test('접근 그룹에 들지 않은 사용자에게는 아무 칸도 싣지 않는다', async () => {
    mockCurrentUser = { ...member, groupIds: [new mongoose.Types.ObjectId()] };
    const res = await request(app).get(`/api/workboards/${board._id}`);
    expect(res.status).toBe(403);
    expect(Object.keys(res.body)).toEqual(['message']);
    expect(marksIn(res.body)).toEqual([]);
  });
});

describe('GET /api/workboards/favorites — 즐겨찾기 칸', () => {
  test.each([['일반 사용자', member], ['관리자', admin]])('%s 에게 카드 꼴로 싣는다', async (_name, user) => {
    mockCurrentUser = user;
    const board = fullBoard(MODELS, { groupIds: [GROUP] });
    jest.spyOn(User, 'findById').mockReturnValue(queryOf({ favoriteWorkboards: [board._id] }));
    const chain = queryOf([board]);
    jest.spyOn(Workboard, 'find').mockReturnValue(chain);
    const res = await request(app).get('/api/workboards/favorites');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { workboards: sent([boardCard(board)]), favoriteIds: [String(board._id)] } });
    expect(hiddenMarks(res.body)).toEqual([]);
    expect(called(chain, 'populate')).toEqual([['serverId', 'name serverType']]);
  });
});

describe('GET /api/servers — 서버 목록', () => {
  let servers;
  let chain;
  beforeEach(() => {
    servers = [fullDoc(Server), fullDoc(Server)];
    servers[0].createdBy = fullPerson(User);
    chain = queryOf(servers);
    jest.spyOn(Server, 'find').mockReturnValue(chain);
  });

  test('일반 사용자에게는 이름 · 종류 · 상태만 읽어 싣는다', async () => {
    const res = await request(app).get('/api/servers');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { servers: sent(servers.map((server) => serverStatus(server))) } });
    expect(pathsOf(res.body.data.servers)).toEqual(['[]._id', '[].name', '[].serverType', '[].healthCheck.status', '[].healthCheck.responseTime']);
    expect(hiddenMarks(res.body)).toEqual([]);
    expect(Server.find).toHaveBeenCalledWith({ isActive: true });
    expect(called(chain, 'select')).toEqual([['name serverType healthCheck.status healthCheck.responseTime']]);
    expect(called(chain, 'populate')).toEqual([]);
  });

  test('관리자에게는 저장된 키만 뺀 문서를 싣는다 — 조회에서 빼고 읽고, 싣는 줄에서도 뺀다', async () => {
    mockCurrentUser = admin;
    const res = await request(app).get('/api/servers');
    expect(res.status).toBe(200);
    // 이 문서들은 조회가 그 칸을 빼지 못하고 읽어 온 꼴이다 (키가 들어 있다) — 그래도 응답에는 없다
    expect(marksIn(sent(servers))).toContain('Server:configuration.apiKey');
    expect(res.body).toEqual({ success: true, data: { servers: sent(servers).map(keyless) } });
    expect(JSON.stringify(res.body)).not.toContain('apiKey');
    // 나머지 칸은 그대로다 — 주소 · 메모 · 등록한 사람
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Server:serverUrl', 'Server:description', 'User:nickname']));
    // 등록한 사람의 인증에 쓰는 칸은 싣지 않는다 (그 문서에는 들어 있다)
    expect(credentialMarksIn(servers[0].toObject())).not.toEqual([]);
    expect(credentialMarksIn(res.body)).toEqual([]);
    expect(called(chain, 'select')).toEqual([['-configuration.apiKey']]);
    expect(called(chain, 'populate')).toEqual([['createdBy', 'email nickname']]);
  });
});

describe('GET /api/servers/:id — 관리자의 서버 상세', () => {
  test('저장된 키만 뺀 문서를 싣는다 — 조회에서 빼고 읽고, 싣는 줄에서도 뺀다', async () => {
    mockCurrentUser = admin;
    const server = fullDoc(Server);
    server.createdBy = fullPerson(User);
    const chain = queryOf(server);
    jest.spyOn(Server, 'findById').mockReturnValue(chain);
    const res = await request(app).get(`/api/servers/${server._id}`);
    expect(res.status).toBe(200);
    // 이 문서는 조회가 그 칸을 빼지 못하고 읽어 온 꼴이다 (키가 들어 있다) — 그래도 응답에는 없다
    expect(marksIn(sent(server))).toContain('Server:configuration.apiKey');
    expect(res.body).toEqual({ success: true, data: { server: keyless(sent(server)) } });
    expect(JSON.stringify(res.body)).not.toContain('apiKey');
    expect(credentialMarksIn(res.body)).toEqual([]);
    expect(called(chain, 'select')).toEqual([['-configuration.apiKey']]);
    expect(called(chain, 'populate')).toEqual([['createdBy', 'email nickname']]);
  });

  test('관리자가 아니면 서버를 읽지 않고 거절한다', async () => {
    const reading = jest.spyOn(Server, 'findById');
    const res = await request(app).get(`/api/servers/${'a'.repeat(24)}`);
    expect(res.status).toBe(403);
    expect(reading).not.toHaveBeenCalled();
  });
});

describe('POST · PUT /api/servers — 저장한 서버를 응답에 실을 때', () => {
  const PLAIN_KEY = 'plain-key-for-this-test';
  let saved;
  beforeEach(() => {
    mockCurrentUser = admin;
    saved = [];
    jest.spyOn(Server.prototype, 'save').mockImplementation(async function save() { saved.push(this); return this; });
    jest.spyOn(Server.prototype, 'checkHealth').mockImplementation(async function checkHealth() {
      this.healthCheck = { status: 'healthy', responseTime: 5 };
      return this;
    });
    jest.spyOn(Server.prototype, 'populate').mockImplementation(async function populate() { return this; });
    jest.spyOn(Server, 'findOne').mockResolvedValue(null);
  });

  test('POST — 키는 저장하고, 응답에는 싣지 않는다', async () => {
    const res = await request(app).post('/api/servers').send({
      name: '새 서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { apiKey: PLAIN_KEY, timeout: 1000 },
    });
    expect(res.status).toBe(201);
    // 저장된 문서에는 키가 있다 — 응답에서만 뺀 것이다
    expect(saved).toHaveLength(1);
    expect(saved[0].configuration.apiKey).toBeTruthy();
    expect(res.body.data.server.configuration).toEqual({ timeout: 1000 });
    // 응답 전체 — 저장한 문서가 응답으로 나갈 꼴에서 키만 뺀 것과, 방금 한 점검의 결과
    expect(res.body).toEqual({
      success: true,
      data: { server: keyless(sent(saved[0])), healthCheck: { status: 'healthy', responseTime: 5 } },
      message: '서버가 성공적으로 생성되었습니다.',
    });
    expect(res.body.data.server).toMatchObject({ name: '새 서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' });
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(PLAIN_KEY);
    expect(text).not.toContain(String(saved[0].configuration.apiKey));
    expect(text).not.toContain('apiKey');
  });

  test('PUT — 저장돼 있던 키도, 새로 보낸 키도 응답에 싣지 않는다', async () => {
    const stored = new Server({
      name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { apiKey: 'enc:v1:aa:bb:cc', timeout: 1000 }, createdBy: admin._id,
    });
    // 등록한 사람이 통째로 붙어 있어도(인증에 쓰는 칸까지) 그 칸은 싣지 않는다
    stored.createdBy = fullPerson(User);
    jest.spyOn(Server, 'findById').mockResolvedValue(stored);

    // 키를 비워 보내면 저장돼 있던 값이 남는다
    let res = await request(app).put(`/api/servers/${stored._id}`).send({ description: '메모', configuration: { timeout: 2000 } });
    expect(res.status).toBe(200);
    expect(stored.configuration.apiKey).toBe('enc:v1:aa:bb:cc');
    expect(res.body.data.server.configuration).toEqual({ timeout: 2000 });
    expect(res.body).toEqual({
      success: true,
      data: { server: keyless(sent(stored)), healthCheck: { status: 'healthy', responseTime: 5 } },
      message: '서버가 성공적으로 수정되었습니다.',
    });
    expect(JSON.stringify(res.body)).not.toContain('enc:v1:aa:bb:cc');
    expect(JSON.stringify(res.body)).not.toContain('apiKey');
    expect(marksIn(res.body)).toContain('User:nickname');
    expect(credentialMarksIn(stored.toObject())).not.toEqual([]);
    expect(credentialMarksIn(res.body)).toEqual([]);

    // 새 키를 보내면 바뀐 값이 저장되고, 응답에는 없다
    res = await request(app).put(`/api/servers/${stored._id}`).send({ configuration: { apiKey: PLAIN_KEY } });
    expect(res.status).toBe(200);
    expect(stored.configuration.apiKey).toBeTruthy();
    expect(stored.configuration.apiKey).not.toBe('enc:v1:aa:bb:cc');
    expect(JSON.stringify(res.body)).not.toContain(PLAIN_KEY);
    expect(JSON.stringify(res.body)).not.toContain('apiKey');
    // 키를 건드리지 않는 수정도 같다
    res = await request(app).put(`/api/servers/${stored._id}`).send({ name: '이름만' });
    expect(res.status).toBe(200);
    expect(res.body.data.server.name).toBe('이름만');
    expect(JSON.stringify(res.body)).not.toContain('apiKey');
  });
});

describe('GET /api/prompt-guides — 가이드 목록 · 단건', () => {
  let guide;
  beforeEach(() => {
    const doc = fullDoc(PromptGuide);
    doc.createdBy = new User({ email: 'maker@example.com', nickname: '§User:nickname§' });
    // 가이드 조회는 평범한 객체로 읽는다 (lean) — 붙이는 사람은 고른 칸만 읽힌다
    guide = doc.toObject();
  });

  test('목록 — 일반 사용자에게는 표시(제목 · 켜짐)만 읽어 싣는다', async () => {
    const chain = queryOf([guide]);
    jest.spyOn(PromptGuide, 'find').mockReturnValue(chain);
    const lengths = jest.spyOn(PromptGuide, 'aggregate');
    const res = await request(app).get('/api/prompt-guides');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { guides: sent([guideLabel(guide)]) } });
    expect(pathsOf(res.body.data.guides)).toEqual(['[]._id', '[].title', '[].isActive']);
    expect(hiddenMarks(res.body)).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain('maker@example.com');
    expect(PromptGuide.find).toHaveBeenCalledWith({ isActive: true });
    expect(called(chain, 'select')).toEqual([['title isActive']]);
    expect(called(chain, 'populate')).toEqual([]);
    // 본문 길이도 세지 않는다
    expect(lengths).not.toHaveBeenCalled();
  });

  test('목록 — 관리자에게는 본문을 뺀 문서와 본문 길이를 싣는다', async () => {
    mockCurrentUser = admin;
    const { content: _body, ...listed } = guide;
    const chain = queryOf([listed]);
    jest.spyOn(PromptGuide, 'find').mockReturnValue(chain);
    jest.spyOn(PromptGuide, 'aggregate').mockResolvedValue([{ _id: guide._id, contentLength: 41 }]);
    const res = await request(app).get('/api/prompt-guides');
    expect(res.status).toBe(200);
    expect(res.body.data.guides).toEqual(sent([{ ...listed, contentLength: 41 }]));
    expect(PromptGuide.find).toHaveBeenCalledWith({ isActive: true }, { content: 0 });
    expect(called(chain, 'populate')).toEqual([['createdBy', 'nickname email']]);
  });

  test('단건 — 일반 사용자에게는 표시만 싣는다 (본문은 판을 통해서만 적용된다)', async () => {
    const chain = queryOf(guide);
    jest.spyOn(PromptGuide, 'findById').mockReturnValue(chain);
    const res = await request(app).get(`/api/prompt-guides/${guide._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { guide: sent(guideLabel(guide)) } });
    expect(hiddenMarks(res.body)).toEqual([]);
    expect(called(chain, 'select')).toEqual([['title isActive']]);
    expect(called(chain, 'populate')).toEqual([]);
  });

  test('단건 — 관리자에게는 본문까지 싣는다', async () => {
    mockCurrentUser = admin;
    const chain = queryOf(guide);
    jest.spyOn(PromptGuide, 'findById').mockReturnValue(chain);
    const res = await request(app).get(`/api/prompt-guides/${guide._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.guide).toEqual(sent(guide));
    expect(marksIn(res.body)).toContain('PromptGuide:content');
    expect(called(chain, 'populate')).toEqual([['createdBy', 'nickname email']]);
  });

  test.each([['일반 사용자', member], ['관리자', admin]])('단건 — 없는 가이드는 %s 에게 404', async (_name, user) => {
    mockCurrentUser = user;
    jest.spyOn(PromptGuide, 'findById').mockReturnValue(queryOf(null));
    const res = await request(app).get(`/api/prompt-guides/${new mongoose.Types.ObjectId()}`);
    expect(res.status).toBe(404);
  });
});
