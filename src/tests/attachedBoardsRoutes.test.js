/**
 * 다른 문서에 붙여 싣는 작업판이 누구에게 무엇으로 실리는가 (#1437) — 라우트의 응답 본문 전체로 본다
 *
 * 정의 · 기록에 적힌 판은 요청한 사용자의 판정으로 붙는다 (src/services/attachedBoards.js): 접근할 수 있는 판은 꼴에 적힌 칸,
 * 접근할 수 없는 판은 `{ _id }`, 없는 판은 null. 관리자도 같은 꼴을 받는다 (문서를 통째로 받는 길이 아니다).
 * **이 파일의 모든 요청은 `ask` 를 지나고, 거기서 어느 응답에도 실리지 않는 것(저장된 서버 키 · 인증에 쓰는 칸 ·
 * 일반 사용자에게 싣지 않는 칸의 표식)을 센다.**
 *
 * 모델은 실물이다 — 조회만 흉내 낸다. 작업판 조회는 고른 칸을 평가하지 않고 "가장 넓게 읽힌 문서"(스키마의 모든 칸에 표식을
 * 채우고 서버 · 가이드 · 만든 사람을 통째로 붙인 판)를 돌려준다: 조회가 무엇을 읽어 왔든 나가는 것은 꼴에 적힌 칸뿐이어야 한다.
 * 판정 파일 · 접근 판정 · 꼴 파일은 실물이고, 일반 사용자로 본다.
 *
 * **못 보는 것.** 조회 흉내는 조건 · 고른 칸을 평가하지 않는다 (부른 인자를 견줄 뿐이다). 실제 조회가 읽어 오는 것과
 * 화면이 그리는 것은 알파에서 본다. 프로젝트 접근(누가 그 정의를 읽는가)은 여기서 판정하지 않는다 — 읽을 수 있는 사람으로 둔다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;
let mockProject;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    requireAuth: (req, res, next) => (req.user ? next() : res.status(401).json({ message: 'Authentication required' })),
  };
});
jest.mock('../middleware/projectAccess', () => ({
  loadProjectForRead: () => async () => mockProject,
  loadProjectForManage: () => async () => mockProject,
}));
jest.mock('../services/deletionGuards', () => ({ findUploadedTextUsers: jest.fn(), describeUsers: jest.fn(() => '') }));

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');
const User = require('../models/User');
const Group = require('../models/Group');
const Pipeline = require('../models/Pipeline');
const GeneratedText = require('../models/GeneratedText');
const { boardLabel, boardStep, boardStepForm } = require('../services/workboardView');
const { fullBoard, sent, marksIn, hiddenMarksIn, keysNamed } = require('./setup/fullDocument');

const MODELS = { Workboard, Server, PromptGuide, User, Group };
const MINE = new mongoose.Types.ObjectId();
const THEIRS = new mongoose.Types.ObjectId();
const member = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [MINE] };
const admin = { _id: new mongoose.Types.ObjectId(), isAdmin: true, groupIds: [] };
const owner = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [THEIRS] };
const GONE = new mongoose.Types.ObjectId();
const PROJECT_ID = new mongoose.Types.ObjectId();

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
// lean 으로 읽힌 문서의 꼴 — 실제 스키마로 만든 문서를 평범한 객체로 바꾼 것 (식별자는 ObjectId 다)
const leanOf = (doc) => doc.toObject();
const idText = (doc) => String(doc._id);

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  app.use('/api/projects/:projectId/pipelines', require('../routes/pipelines')); // eslint-disable-line global-require
  app.use('/api/texts', require('../routes/texts')); // eslint-disable-line global-require
  return app;
}

let app;
let open;       // 요청한 사람이 접근할 수 있는 판
let off;        // 접근할 수 있는데 꺼진 판
let closed;     // 접근 그룹이 다른 판 — 요청한 사람은 접근할 수 없다
let boardReads; // 작업판 조회마다 — { ids, chain }

beforeAll(() => { app = createApp(); });
beforeEach(() => {
  mockCurrentUser = member;
  mockProject = { _id: PROJECT_ID, userId: owner._id };
  open = fullBoard(MODELS, { groupIds: [MINE] });
  off = fullBoard(MODELS, { groupIds: [MINE] });
  off.isActive = false;
  closed = fullBoard(MODELS, { groupIds: [THEIRS] });
  boardReads = [];
  jest.spyOn(Workboard, 'find').mockImplementation((filter) => {
    const ids = filter._id.$in.map(String);
    const chain = queryOf([open, off, closed].filter((board) => ids.includes(idText(board))));
    boardReads.push({ ids, chain });
    return chain;
  });
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/**
 * 요청을 보내고, 어느 응답에도 실리지 않는 것을 센 뒤 응답을 돌려준다 — 이 파일의 모든 요청이 여기를 지난다.
 *   - 저장된 서버 키: 칸 이름도, 암호문의 머리도 없다
 *   - 사용자 문서의 인증에 쓰는 칸 · 만든 사람 · 접근 그룹: 그 이름의 칸이 없다
 *   - 일반 사용자에게 싣지 않는 칸의 표식 (꼴 파일의 "싣지 않는다" 목록): 하나도 없다 — 관리자에게 붙여 싣는 판도 같은 꼴이다
 */
async function ask(url) {
  const res = await request(app).get(url);
  const text = JSON.stringify(res.body);
  expect({ url, apiKey: count(text, 'apiKey'), cipher: count(text, 'enc:') }).toEqual({ url, apiKey: 0, cipher: 0 });
  expect(keysNamed(res.body, [...User.CREDENTIAL_FIELDS, 'createdBy', 'allowedGroupIds', 'workflowData'])).toEqual([]);
  expect(hiddenMarksIn(res.body)).toEqual([]);
  return res;
}

// 접근할 수 없는 판이 응답에 남기는 것 — 식별자뿐이다
const bare = (board) => ({ _id: idText(board) });

describe('GET /api/projects/:projectId/pipelines — 파이프라인 목록 · 상세의 단계에 붙는 판', () => {
  let pipeline;
  let plain;
  let read;

  beforeEach(() => {
    // 프로젝트 주인이 만든 정의 — 주인만 접근하는 판이 단계와 AI 프롬프트 판에 적혀 있다
    pipeline = leanOf(new Pipeline({
      name: '공유한 정의',
      projectId: PROJECT_ID,
      userId: owner._id,
      steps: [
        { workboardId: open._id, note: '첫 단계', promptEnhance: { enabled: true, workboardId: closed._id, instruction: '늘려 써라' } },
        { workboardId: closed._id, inputs: { steps: 4 } },
        { workboardId: off._id, promptEnhance: { enabled: false, workboardId: open._id } },
        { workboardId: GONE },
      ],
    }));
    plain = sent(pipeline);
    read = null;
    jest.spyOn(Pipeline, 'find').mockImplementation(() => { read = queryOf([pipeline]); return read; });
    jest.spyOn(Pipeline, 'findOne').mockImplementation(() => { read = queryOf(pipeline); return read; });
  });

  // 단계마다 판의 자리만 바꾼 정의 — 나머지는 저장된 그대로다
  const expected = (view, viewer) => ({
    ...plain,
    steps: [
      { ...plain.steps[0], workboardId: sent(view(open)), promptEnhance: { ...plain.steps[0].promptEnhance, workboardId: viewer === 'admin' ? sent(view(closed)) : bare(closed) } },
      { ...plain.steps[1], workboardId: viewer === 'admin' ? sent(view(closed)) : bare(closed) },
      { ...plain.steps[2], workboardId: sent(view(off)), promptEnhance: { ...plain.steps[2].promptEnhance, workboardId: sent(view(open)) } },
      { ...plain.steps[3], workboardId: null },
    ],
  });

  test('목록 — 접근할 수 있는 판은 단계 꼴로, 접근할 수 없는 판은 식별자만, 없는 판은 null 로 싣는다', async () => {
    const res = await ask(`/api/projects/${PROJECT_ID}/pipelines`);
    expect(res.status).toBe(200);
    expect(res.body.data.pipelines).toEqual([expected(boardStep, 'member')]);
    // 꺼진 판은 접근할 수 있는 판이다 — 꺼져 있는지가 실린다
    expect(res.body.data.pipelines[0].steps[2].workboardId.isActive).toBe(false);
    // 나가는 글은 정의의 것과, 접근할 수 있는 판의 이름 · 설명 · 서버 이름뿐이다
    expect(marksIn(res.body)).toEqual(['Server:name', 'Workboard:description', 'Workboard:name']);
  });

  test('상세 — 접근할 수 있는 판은 입력 폼까지, 접근할 수 없는 판은 식별자만 싣는다', async () => {
    const res = await ask(`/api/projects/${PROJECT_ID}/pipelines/${pipeline._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.pipeline).toEqual(expected(boardStepForm, 'member'));
    const shown = res.body.data.pipeline.steps[0].workboardId;
    expect(shown.additionalInputFields.length).toBeGreaterThan(0);
    expect(shown.promptGeneratorInstructions).toBe('§Workboard:promptGeneratorInstructions§');
    expect(shown.serverId).toEqual({ _id: idText(open.serverId), name: '§Server:name§', serverType: open.serverId.serverType });
    // 접근할 수 없는 판의 자리에는 식별자 말고 아무 칸도 없다 — 단계에도, AI 프롬프트 판에도
    expect(Object.keys(res.body.data.pipeline.steps[1].workboardId)).toEqual(['_id']);
    expect(Object.keys(res.body.data.pipeline.steps[0].promptEnhance.workboardId)).toEqual(['_id']);
  });

  test('판은 판정 파일이 한 번에 읽는다 — 라우트는 정의에 판을 붙여 읽지 않는다', async () => {
    for (const url of [`/api/projects/${PROJECT_ID}/pipelines`, `/api/projects/${PROJECT_ID}/pipelines/${pipeline._id}`]) {
      boardReads = [];
      await ask(url);
      expect(called(read, 'populate')).toEqual([]);
      expect(boardReads).toHaveLength(1);
      expect(boardReads[0].ids.sort()).toEqual([open, off, closed].map(idText).concat(String(GONE)).sort());
    }
  });

  test('관리자는 접근 그룹과 무관하게 같은 꼴을 받는다 — 문서를 통째로 받지 않는다', async () => {
    mockCurrentUser = admin;
    const list = await ask(`/api/projects/${PROJECT_ID}/pipelines`);
    expect(list.body.data.pipelines).toEqual([expected(boardStep, 'admin')]);
    const detail = await ask(`/api/projects/${PROJECT_ID}/pipelines/${pipeline._id}`);
    expect(detail.body.data.pipeline).toEqual(expected(boardStepForm, 'admin'));
  });

  test('어느 판에도 접근할 수 없는 사람에게는 정의만 실린다 — 판의 글은 하나도 없다', async () => {
    mockCurrentUser = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [] };
    for (const url of [`/api/projects/${PROJECT_ID}/pipelines`, `/api/projects/${PROJECT_ID}/pipelines/${pipeline._id}`]) {
      const res = await ask(url);
      expect(marksIn(res.body)).toEqual([]);
      const got = url.endsWith('pipelines') ? res.body.data.pipelines[0] : res.body.data.pipeline;
      expect(got.steps.map((step) => step.workboardId)).toEqual([bare(open), bare(closed), bare(off), null]);
      expect(got.name).toBe('공유한 정의');
    }
  });

  test('없는 파이프라인은 판을 읽지 않고 404 다', async () => {
    Pipeline.findOne.mockImplementation(() => queryOf(null));
    const res = await ask(`/api/projects/${PROJECT_ID}/pipelines/${new mongoose.Types.ObjectId()}`);
    expect(res.status).toBe(404);
    expect(boardReads).toEqual([]);
  });
});

describe('GET /api/texts/generated — 저장한 글 목록에 붙는 판', () => {
  let texts;

  beforeEach(() => {
    // 공유 프로젝트의 태그로 조회하면 프로젝트 주인의 글이 함께 실린다 — 주인만 접근하는 판에서 저장한 글이다
    texts = [
      leanOf(new GeneratedText({ userId: member._id, content: '내 글', workboardId: open._id })),
      leanOf(new GeneratedText({ userId: owner._id, content: '주인의 글', workboardId: closed._id })),
      leanOf(new GeneratedText({ userId: member._id, content: '판이 지워진 글', workboardId: GONE })),
      leanOf(new GeneratedText({ userId: member._id, content: '판 없이 저장한 글' })),
    ];
    jest.spyOn(GeneratedText, 'find').mockImplementation(() => queryOf(texts));
    jest.spyOn(GeneratedText, 'countDocuments').mockResolvedValue(texts.length);
  });

  test('접근할 수 있는 판은 표시로, 접근할 수 없는 판은 식별자만, 없는 판은 null 로 싣는다 — 판이 없던 글은 그대로다', async () => {
    const res = await ask('/api/texts/generated');
    expect(res.status).toBe(200);
    const plain = sent(texts);
    expect(res.body.data.items).toEqual([
      { ...plain[0], workboardId: sent(boardLabel(open)) },
      { ...plain[1], workboardId: bare(closed) },
      { ...plain[2], workboardId: null },
      plain[3],
    ]);
    expect(res.body.data.items[3]).not.toHaveProperty('workboardId');
    expect(marksIn(res.body)).toEqual(['Workboard:name']);
  });

  test('관리자는 같은 표시를 받는다', async () => {
    mockCurrentUser = admin;
    const res = await ask('/api/texts/generated');
    expect(res.body.data.items.map((item) => item.workboardId)).toEqual([sent(boardLabel(open)), sent(boardLabel(closed)), null, undefined]);
  });
});
