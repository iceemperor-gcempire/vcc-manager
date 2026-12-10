/**
 * 작업판 · 서버 · 프롬프트 가이드를 직접 싣는 라우트가 누구에게 무엇을 싣는가 (#1437)
 * — GET /api/workboards · /favorites · /:id · GET /api/servers · POST · PUT /api/servers · GET /api/prompt-guides · /:id
 *
 * 일반 사용자에게는 꼴 파일(src/services/workboardView.js)에 적힌 칸만 싣고, 관리자에게는 읽은 문서를 그대로 싣는다
 * (관리 화면 · 구성 스크립트가 읽는다). 저장된 서버 키와 사용자 문서의 인증에 쓰는 칸은 누구에게도 싣지 않는다 —
 * 그 둘은 문서의 스키마가 응답으로 나갈 꼴에서 뺀다. **이 파일의 모든 요청은 `ask` 를 지나고, 거기서 그 둘이 응답의
 * 글에 없는지 센다** (견줄 값도 라우트와 같은 직렬화를 지나므로, 견줄 값에 기대지 않고 따로 센다).
 *
 * 모델은 실물이다 — 조회만 흉내 내어 "가장 넓게 읽힌 문서"(스키마의 모든 칸 + 통째로 붙은 서버 · 가이드 · 만든 사람)를 돌려준다.
 * 라우트가 조회에서 칸을 얼마나 골랐든, 일반 사용자에게 나가는 것은 꼴에 적힌 칸뿐이어야 한다. 글 칸마다 표식이 들어 있어
 * 응답의 글에서 싣지 않는 칸의 값을 찾는다. 접근 판정과 판정 파일도 실물이다 — 일반 사용자로 본다.
 * 꼴 자체(어느 칸이 나가는가)는 workboardView.test.js 가 고정한다.
 *
 * **못 보는 것.** 조회 흉내는 고른 칸(select · populate 의 둘째 인자)을 평가하지 않는다 — 부른 인자를 견줄 뿐이고, 조회 옵션으로
 * 붙여 읽기를 바꾸는 것(setOptions)도 따라가지 않는다. 실제 조회가 무엇을 읽어 오는지는 알파에서 응답의 칸을 세어 본다.
 * 사용자는 `req.user` 만 넣는다 — 키로 온 요청인지에 따라 갈리는 코드는 여기서 갈리지 않는다.
 */
const crypto = require('crypto');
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
const {
  mark, fullDoc, fullPerson, fullBoard, sent, pathsOf, marksIn, hiddenMarksIn: hiddenMarks, keysNamed,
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
const count = (text, needle) => text.split(needle).length - 1;
// 그 문서들이 통째로 읽힌 꼴(toObject)에 든 것 — "문서에는 들어 있다"를 확인하는 데 쓴다
const held = (docs) => sent([].concat(docs).map((doc) => doc.toObject()));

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
let previousKey;
beforeAll(() => {
  app = createApp();
  // 이 파일에서만 쓰는 지어낸 암호화 키 — 서버 키가 실제처럼 암호문(`enc:` 로 시작한다)으로 저장되게 한다
  previousKey = process.env.CONFIG_ENCRYPTION_KEY;
  process.env.CONFIG_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
});
afterAll(() => {
  if (previousKey === undefined) delete process.env.CONFIG_ENCRYPTION_KEY; else process.env.CONFIG_ENCRYPTION_KEY = previousKey;
});
beforeEach(() => {
  mockCurrentUser = member;
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/**
 * 요청을 보내고, 어느 응답에도 실리지 않는 것을 센 뒤 응답을 돌려준다 — 이 파일의 모든 요청이 여기를 지난다.
 *   - 저장된 서버 키: 칸 이름(`apiKey` — 문서에 채워 넣은 표식에도 이 글이 들어 있다)도, 암호문의 머리(`enc:`)도 없다
 *   - 사용자 문서의 인증에 쓰는 칸: 그 이름의 칸이 없다 (이름으로 찾는다 — 표식을 넣지 못하는 날짜 칸까지)
 */
async function ask(method, url, body) {
  const pending = request(app)[method](url);
  const res = await (body === undefined ? pending : pending.send(body));
  const text = JSON.stringify(res.body);
  expect({ url, apiKey: count(text, 'apiKey'), cipher: count(text, 'enc:') }).toEqual({ url, apiKey: 0, cipher: 0 });
  expect(keysNamed(res.body, User.CREDENTIAL_FIELDS)).toEqual([]);
  return res;
}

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
    const res = await ask('get', '/api/workboards');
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
    // 이 문서들은 붙은 서버의 저장된 키와, 붙은 사용자의 인증에 쓰는 칸까지 들고 있다 — 그래도 응답에는 없다 (ask 가 센다)
    expect(marksIn(held(boards))).toContain('Server:configuration.apiKey');
    expect(keysNamed(held(boards), User.CREDENTIAL_FIELDS)).not.toEqual([]);
    const res = await ask('get', '/api/workboards');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboards: sent(boards), pagination: { total: 2, pages: 1, page: 1, limit: 10, current: 1 } });
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Workboard:serverUrl', 'Server:serverUrl', 'Group:name', 'User:nickname']));
    expect(called(chain, 'populate')).toEqual([
      ['serverId', 'name serverType serverUrl isActive'],
      ['promptGuideIds', 'title isActive'],
      ['createdBy', 'nickname email'],
      ['allowedGroupIds', 'name'],
    ]);
  });

  test('둘 다 워크플로 본문과 지침은 목록에서 빼고 읽는다', async () => {
    await ask('get', '/api/workboards');
    expect(called(chain, 'select')).toEqual([['-workflowData -promptGeneratorInstructions']]);
  });
});

describe('GET /api/workboards/:id — 판 열기', () => {
  // 실제 워크플로처럼 읽히는 본문 — 계산하는 함수 둘이 제 갈래를 지난다. 안에 표식을 넣어 본문이 응답에 실렸는지 찾는다
  const WORKFLOW = JSON.stringify({
    1: { class_type: 'LoraTagLoader', inputs: { text: '{{##prompt##}}', note: mark('Workboard', 'workflowData') } },
    2: { class_type: 'KSampler', inputs: { seed: '{{##seed##}}', image: ['3', 0] }, _vcc: { omitInputsUnless: { image: '{{##face_attached##}}' } } },
  });
  // 그 본문에서 계산돼 얹히는 값 — 손으로 적는다 (계산하는 함수로 만들지 않는다)
  const DERIVED = {
    omitConditionedFields: ['face'],
    supportedInputs: { prompt: true, negativePrompt: false, seed: true, lora: true },
  };
  let board;
  let payload;
  let chain;
  beforeEach(() => {
    board = fullBoard(MODELS, { groupIds: [GROUP] });
    board.workflowData = WORKFLOW;
    board.populate = jest.fn(async () => board);
    // 응답으로 나갈 꼴(sent)에 계산한 값 둘을 얹은 것
    payload = { ...sent(board), ...DERIVED };
    chain = queryOf(board);
    jest.spyOn(Workboard, 'findById').mockReturnValue(chain);
  });

  test('일반 사용자에게는 상세 꼴로 싣는다 — 서버는 표시만, 만든 사람은 붙여 읽지 않는다', async () => {
    const res = await ask('get', `/api/workboards/${board._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboard: sent(boardDetail(payload)) });
    expect(hiddenMarks(res.body)).toEqual([]);
    // 지침과 계산한 값은 상세에 실린다 — 계산한 값은 손으로 적은 것과 같다
    expect(res.body.workboard).toHaveProperty('promptGeneratorInstructions');
    expect(res.body.workboard.omitConditionedFields).toEqual(DERIVED.omitConditionedFields);
    expect(res.body.workboard.supportedInputs).toEqual(DERIVED.supportedInputs);
    expect(called(chain, 'populate')).toEqual([['serverId', 'name serverType']]);
    expect(board.populate.mock.calls).toEqual([[{ path: 'promptGuideIds', select: 'title isActive' }]]);
  });

  test('관리자에게는 읽은 문서를 그대로 싣는다 — 워크플로 본문까지', async () => {
    mockCurrentUser = admin;
    expect(marksIn(held(board))).toContain('Server:configuration.apiKey');
    expect(keysNamed(held(board), User.CREDENTIAL_FIELDS)).not.toEqual([]);
    const res = await ask('get', `/api/workboards/${board._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ workboard: payload });
    expect(res.body.workboard.workflowData).toBe(WORKFLOW);
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Workboard:workflowData', 'Workboard:llmExtraParams', 'Server:serverUrl', 'User:nickname']));
    expect(called(chain, 'populate')).toEqual([['serverId', 'name serverType serverUrl isActive']]);
    expect(board.populate.mock.calls).toEqual([
      [{ path: 'promptGuideIds', select: 'title isActive' }],
      [{ path: 'createdBy', select: 'nickname email' }],
    ]);
  });

  test('접근 그룹에 들지 않은 사용자에게는 아무 칸도 싣지 않는다', async () => {
    mockCurrentUser = { ...member, groupIds: [new mongoose.Types.ObjectId()] };
    const res = await ask('get', `/api/workboards/${board._id}`);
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
    const res = await ask('get', '/api/workboards/favorites');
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
    const res = await ask('get', '/api/servers');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { servers: sent(servers.map((server) => serverStatus(server))) } });
    expect(pathsOf(res.body.data.servers)).toEqual(['[]._id', '[].name', '[].serverType', '[].healthCheck.status', '[].healthCheck.responseTime']);
    expect(hiddenMarks(res.body)).toEqual([]);
    expect(Server.find).toHaveBeenCalledWith({ isActive: true });
    expect(called(chain, 'select')).toEqual([['name serverType healthCheck.status healthCheck.responseTime']]);
    expect(called(chain, 'populate')).toEqual([]);
  });

  test('관리자에게는 저장된 키를 뺀 문서를 싣는다 — 조회에서 빼고 읽고, 읽혀 왔더라도 응답으로 나갈 꼴에는 없다', async () => {
    mockCurrentUser = admin;
    // 이 문서들은 조회가 그 칸을 빼지 못하고 읽어 온 꼴이다 (키가 들어 있다) — 그래도 응답에는 없다 (ask 가 센다)
    expect(marksIn(held(servers))).toContain('Server:configuration.apiKey');
    expect(keysNamed(held(servers), User.CREDENTIAL_FIELDS)).not.toEqual([]);
    const res = await ask('get', '/api/servers');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { servers: sent(servers) } });
    // 나머지 칸은 그대로다 — 주소 · 메모 · 연결 설정 · 등록한 사람
    expect(marksIn(res.body)).toEqual(expect.arrayContaining(['Server:serverUrl', 'Server:description', 'User:nickname']));
    expect(res.body.data.servers[0].configuration).toEqual({ timeout: 7 });
    expect(called(chain, 'select')).toEqual([['-configuration.apiKey']]);
    expect(called(chain, 'populate')).toEqual([['createdBy', 'email nickname']]);
  });
});

describe('GET /api/servers/:id — 관리자의 서버 상세', () => {
  test('저장된 키를 뺀 문서를 싣는다 — 조회에서 빼고 읽고, 읽혀 왔더라도 응답으로 나갈 꼴에는 없다', async () => {
    mockCurrentUser = admin;
    const server = fullDoc(Server);
    server.createdBy = fullPerson(User);
    const chain = queryOf(server);
    jest.spyOn(Server, 'findById').mockReturnValue(chain);
    expect(marksIn(held(server))).toContain('Server:configuration.apiKey');
    const res = await ask('get', `/api/servers/${server._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { server: sent(server) } });
    expect(res.body.data.server.configuration).toEqual({ timeout: 7 });
    expect(called(chain, 'select')).toEqual([['-configuration.apiKey']]);
    expect(called(chain, 'populate')).toEqual([['createdBy', 'email nickname']]);
  });

  test('관리자가 아니면 서버를 읽지 않고 거절한다', async () => {
    const reading = jest.spyOn(Server, 'findById');
    const res = await ask('get', `/api/servers/${'a'.repeat(24)}`);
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

  test('POST — 키는 암호문으로 저장하고, 응답에는 싣지 않는다', async () => {
    const res = await ask('post', '/api/servers', {
      name: '새 서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { apiKey: PLAIN_KEY, timeout: 1000 },
    });
    expect(res.status).toBe(201);
    // 저장된 문서에는 키가 암호문으로 있다 — 응답으로 나갈 꼴에서만 빠진 것이다
    expect(saved).toHaveLength(1);
    const stored = String(saved[0].configuration.apiKey);
    expect(stored.startsWith('enc:')).toBe(true);
    expect(res.body.data.server.configuration).toEqual({ timeout: 1000 });
    // 응답 전체 — 저장한 문서가 응답으로 나갈 꼴과, 방금 한 점검의 결과
    expect(res.body).toEqual({
      success: true,
      data: { server: sent(saved[0]), healthCheck: { status: 'healthy', responseTime: 5 } },
      message: '서버가 성공적으로 생성되었습니다.',
    });
    expect(res.body.data.server).toMatchObject({ name: '새 서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' });
    // 보낸 값도 저장된 값도 응답의 글 어디에도 없다 (다른 칸에 옮겨 실은 것까지)
    const text = JSON.stringify(res.body);
    expect(count(text, PLAIN_KEY)).toBe(0);
    expect(count(text, stored)).toBe(0);
  });

  test('PUT — 저장돼 있던 키도, 새로 보낸 키도 응답에 싣지 않는다', async () => {
    const OLD = 'enc:v1:aa:bb:cc';
    const stored = new Server({
      name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: { apiKey: OLD, timeout: 1000 }, createdBy: admin._id,
    });
    // 등록한 사람이 통째로 붙어 있어도(인증에 쓰는 칸까지) 그 칸은 싣지 않는다
    stored.createdBy = fullPerson(User);
    expect(keysNamed(held(stored), User.CREDENTIAL_FIELDS)).not.toEqual([]);
    jest.spyOn(Server, 'findById').mockResolvedValue(stored);

    // 키를 비워 보내면 저장돼 있던 값이 남는다
    let res = await ask('put', `/api/servers/${stored._id}`, { description: '메모', configuration: { timeout: 2000 } });
    expect(res.status).toBe(200);
    expect(stored.configuration.apiKey).toBe(OLD);
    expect(res.body.data.server.configuration).toEqual({ timeout: 2000 });
    expect(res.body).toEqual({
      success: true,
      data: { server: sent(stored), healthCheck: { status: 'healthy', responseTime: 5 } },
      message: '서버가 성공적으로 수정되었습니다.',
    });
    expect(marksIn(res.body)).toContain('User:nickname');

    // 새 키를 보내면 바뀐 값이 암호문으로 저장되고, 응답에는 보낸 값도 저장된 값도 없다
    res = await ask('put', `/api/servers/${stored._id}`, { configuration: { apiKey: PLAIN_KEY } });
    expect(res.status).toBe(200);
    const renewed = String(stored.configuration.apiKey);
    expect(renewed.startsWith('enc:')).toBe(true);
    expect(renewed).not.toBe(OLD);
    expect(count(JSON.stringify(res.body), PLAIN_KEY)).toBe(0);
    expect(count(JSON.stringify(res.body), renewed)).toBe(0);
    // 키를 건드리지 않는 수정도 같다 — 저장된 값은 그대로이고 응답에는 없다
    res = await ask('put', `/api/servers/${stored._id}`, { name: '이름만' });
    expect(res.status).toBe(200);
    expect(res.body.data.server.name).toBe('이름만');
    expect(stored.configuration.apiKey).toBe(renewed);
    expect(count(JSON.stringify(res.body), renewed)).toBe(0);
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
    const res = await ask('get', '/api/prompt-guides');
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
    const res = await ask('get', '/api/prompt-guides');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { guides: sent([{ ...listed, contentLength: 41 }]) } });
    expect(PromptGuide.find).toHaveBeenCalledWith({ isActive: true }, { content: 0 });
    expect(called(chain, 'populate')).toEqual([['createdBy', 'nickname email']]);
  });

  test('단건 — 일반 사용자에게는 표시만 싣는다 (본문은 판을 통해서만 적용된다)', async () => {
    const chain = queryOf(guide);
    jest.spyOn(PromptGuide, 'findById').mockReturnValue(chain);
    const res = await ask('get', `/api/prompt-guides/${guide._id}`);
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
    const res = await ask('get', `/api/prompt-guides/${guide._id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, data: { guide: sent(guide) } });
    expect(marksIn(res.body)).toContain('PromptGuide:content');
    expect(called(chain, 'populate')).toEqual([['createdBy', 'nickname email']]);
  });

  test.each([['일반 사용자', member], ['관리자', admin]])('단건 — 없는 가이드는 %s 에게 404', async (_name, user) => {
    mockCurrentUser = user;
    jest.spyOn(PromptGuide, 'findById').mockReturnValue(queryOf(null));
    const res = await ask('get', `/api/prompt-guides/${new mongoose.Types.ObjectId()}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: '가이드를 찾을 수 없습니다.' });
  });
});
