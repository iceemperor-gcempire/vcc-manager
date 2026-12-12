/**
 * 내 기록에 붙여 싣는 작업판 (#1437) — 작업 · 대화 · 저장한 글 · 실행 기록 · 통합 히스토리 · 채팅 대화(#1444)의 응답 본문으로 본다
 *
 * 기록에 적힌 판도 요청한 사용자의 **지금의** 판정으로 붙는다 (src/services/attachedBoards.js). 내가 만든 기록이어도
 * 그 뒤에 접근이 빠진 판은 `{ _id }` 만, 지워진 판은 null 로 실린다. 기록 자체(프롬프트 · 결과 · 상태)는 그대로다.
 * 관리자는 접근 그룹과 무관하게 표시를 받는다 (남의 기록을 읽는 길에서도 같다).
 * **이 파일의 모든 요청은 `ask` 를 지나고, 거기서 어느 응답에도 실리지 않는 것을 센다.** 다르게 세는 것은 하나다 — 대화에 저장해 둔
 * 글(그때 모델에 보낸 글)은 지금의 판정을 지나지 않는 값이라, 그 글을 싣는 테스트가 **자리와 글**을 건네면 그 자리에 그 글 그대로
 * 놓인 것만 빼고 센다. 건넨 자리의 글이 달라지면 걸리고, 숨기는 칸의 표식이 든 글(가이드의 본문이 든 시스템 메시지)은 다른 자리에
 * 또 실려도 걸린다. 표식이 없는 글이 다른 자리에 한 번 더 실리는 것까지 세지는 않는다 — 길마다의 테스트가 응답의 나머지 칸을 견준다.
 *
 * 모델 · 판정 파일 · 접근 판정 · 꼴 파일은 실물이고 조회만 흉내 낸다. 작업판 조회는 고른 칸을 평가하지 않고 "가장 넓게 읽힌
 * 문서"를 돌려준다 — 조회가 무엇을 읽어 왔든 나가는 것은 표시 꼴의 칸뿐이어야 한다.
 *
 * **못 보는 것.** 조회 흉내는 조건 · 고른 칸 · 붙여 읽기를 평가하지 않는다 — 조회에 이어 부른 것을 적어 둘 뿐이다. 그래서
 * 견본은 그 길의 조회가 읽는 꼴로 만들고(목록은 워크플로 칸 둘과 실행 명세를 빼고 읽는다), 조회가 그렇게 불렸는지는 적어 둔 것으로 본다.
 * 소스 전체에서 판을 붙여 읽는 자리는 attachedBoardsGuard.test.js 가 보고, 실제 조회와 화면은 알파에서 본다.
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
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(), getQueueStats: jest.fn(), cancelQueueJob: jest.fn(), abortActiveJob: jest.fn(),
}));
jest.mock('../services/pipelineRunService', () => ({
  startPipelineRun: jest.fn(), retryPipelineRun: jest.fn(), startSequenceRun: jest.fn(), retrySequenceRun: jest.fn(),
}));
jest.mock('../services/deletionGuards', () => ({ findUploadedTextUsers: jest.fn(), describeUsers: jest.fn(() => ''), isBuiltinTagName: jest.fn(() => false) }));
jest.mock('../services/historyList', () => {
  const actual = jest.requireActual('../services/historyList');
  return { ...actual, listHistory: jest.fn(), countHistory: jest.fn() };
});

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');
const User = require('../models/User');
const Group = require('../models/Group');
const Project = require('../models/Project');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const GeneratedText = require('../models/GeneratedText');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const Sequence = require('../models/Sequence');
const { listHistory } = require('../services/historyList');
const { boardLabel } = require('../services/workboardView');
const { composeSystemPrompt } = require('../utils/promptComposition');
const { mark, fullBoard, sent, marksIn, hiddenMarksIn, keysNamed } = require('./setup/fullDocument');

const MODELS = { Workboard, Server, PromptGuide, User, Group };
const MINE = new mongoose.Types.ObjectId();
const THEIRS = new mongoose.Types.ObjectId();
const member = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [MINE] };
const admin = { _id: new mongoose.Types.ObjectId(), isAdmin: true, groupIds: [] };
const other = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [MINE] };
const GONE = new mongoose.Types.ObjectId();
const PROJECT_ID = new mongoose.Types.ObjectId();

// Mongoose 조회 흉내 — 무엇을 부르든 이어지고, 기다리면 result 를 준다. 이어 부른 것은 log 에 [이름, ...인자] 로 적는다
let recordCalls;   // 기록(작업 · 대화 · 글 · 실행 기록)의 조회에 이어 부른 것
function queryOf(result, log = recordCalls) {
  const chain = new Proxy({}, {
    get(_target, name) {
      if (name === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return (...args) => { log.push([name, ...args]); return chain; };
    },
  });
  return chain;
}
// 기록의 조회가 붙여 읽은 경로 가운데 판의 것
const boardPopulates = () => recordCalls
  .filter(([name]) => name === 'populate')
  .map(([, first]) => (typeof first === 'string' ? first : first && first.path))
  .filter((populated) => /workboardId/i.test(String(populated)));
const count = (text, needle) => text.split(needle).length - 1;
const leanOf = (doc) => doc.toObject();
const idText = (doc) => String(doc._id);

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  /* eslint-disable global-require */
  app.use('/api/jobs', require('../routes/jobs'));
  app.use('/api/conversations', require('../routes/conversations'));
  app.use('/api/texts', require('../routes/texts'));
  app.use('/api/projects/:projectId/pipeline-runs', require('../routes/pipelineRuns'));
  app.use('/api/projects', require('../routes/projects'));
  app.use('/api/sequence-runs', require('../routes/sequenceRuns'));
  app.use('/api/history', require('../routes/history'));
  app.use('/api/chat', require('../routes/chat'));
  /* eslint-enable global-require */
  return app;
}

let app;
let open;       // 지금도 접근할 수 있는 판
let revoked;    // 기록을 만든 뒤 접근이 빠진 판 — 지금 요청한 사람은 접근할 수 없다
let boardReads; // 작업판 조회가 물은 식별자들

beforeAll(() => { app = createApp(); });
beforeEach(() => {
  mockCurrentUser = member;
  mockProject = { _id: PROJECT_ID, userId: member._id, tagId: new mongoose.Types.ObjectId() };
  open = fullBoard(MODELS, { groupIds: [MINE] });
  revoked = fullBoard(MODELS, { groupIds: [THEIRS] });
  boardReads = [];
  recordCalls = [];
  jest.spyOn(Workboard, 'find').mockImplementation((filter) => {
    const ids = filter._id.$in.map(String);
    boardReads.push(ids);
    return queryOf([open, revoked].filter((board) => ids.includes(idText(board))), []);
  });
  jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(mockProject));
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/**
 * 요청을 보내고, 어느 응답에도 실리지 않는 것을 센 뒤 응답을 돌려준다 — 이 파일의 모든 요청이 여기를 지난다.
 * 저장된 서버 키 · 인증에 쓰는 칸 · 만든 사람 · 접근 그룹 · 워크플로 본문 · 입력 칸 정의의 이름과, 일반 사용자에게 싣지 않는 칸의 표식,
 * 그리고 작업이 만들 때 적어 둔 판의 워크플로 사본(작업 문서의 `workflowData` 칸 — 통째로 읽은 작업에는 들어 있다).
 */
const HIDDEN_NAMES = [...User.CREDENTIAL_FIELDS, 'createdBy', 'allowedGroupIds', 'workflowData', 'additionalInputFields'];
async function ask(url, { stored = {} } = {}) {
  const res = await request(app).get(url);
  const text = JSON.stringify(res.body);
  expect({ url, apiKey: count(text, 'apiKey'), cipher: count(text, 'enc:'), copy: count(text, WORKFLOW_COPY) }).toEqual({ url, apiKey: 0, cipher: 0, copy: 0 });
  expect({ url, named: keysNamed(res.body, HIDDEN_NAMES) }).toEqual({ url, named: [] });
  expect({ url, hidden: hiddenOutside(res.body, stored) }).toEqual({ url, hidden: [] });
  // 건넨 자리마다 건넨 글이 실려 있다 — 건넨 것이 실제 응답과 어긋나면 여기서 드러난다
  const placed = Object.fromEntries(textsIn(res.body));
  expect({ url, stored: Object.fromEntries(Object.keys(stored).map((at) => [at, placed[at]])) }).toEqual({ url, stored });
  return res;
}
// 응답 본문의 글을 자리마다 편다 — [자리, 글]. 칸의 이름도 글이다 (값이 칸의 이름으로 실리는 응답이 있다 — 실행 입력의 표시 이름)
function textsIn(value, at = '') {
  if (typeof value === 'string') return [[at, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => textsIn(item, `${at}[${index}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.keys(value).flatMap((name) => {
    const inner = at ? `${at}.${name}` : name;
    return [[`${inner} (칸 이름)`, name], ...textsIn(value[name], inner)];
  });
}
/**
 * 일반 사용자에게 싣지 않는 칸의 표식이 실린 자리 — [자리, 표식들].
 * 저장해 둔 글(stored: 자리 → 글)은 **그 자리에 그 글 그대로** 놓였을 때만 뺀다. 글을 응답 전체에서 지우고 세지 않는다 —
 * 그러면 같은 글이 다른 칸에 또 실리거나 그 글을 품은 더 긴 글이 실려도 지워져 버린다.
 */
function hiddenOutside(body, stored = {}) {
  return textsIn(body)
    .filter(([at, text]) => stored[at] !== text)
    .map(([at, text]) => [at, hiddenMarksIn(text)])
    .filter(([, marks]) => marks.length > 0);
}

const bare = (board) => ({ _id: idText(board) });
// 기록 셋에 적힌 판 — 지금도 접근할 수 있는 판 · 접근이 빠진 판 · 지워진 판
const boardIds = () => [open._id, revoked._id, GONE];
// 요청한 사람에 따라 그 자리에 실리는 값
const shownTo = (viewer) => [sent(boardLabel(open)), viewer === 'admin' ? sent(boardLabel(revoked)) : bare(revoked), null];
const without = (name) => (doc) => { const { [name]: _dropped, ...rest } = doc; return rest; };
const withoutStepBoards = (run) => ({ ...run, steps: run.steps.map(without('workboardId')) });

// 작업 문서를 통째로 읽은 것 (작업 한 건) — 만들 때 적어 둔 판의 워크플로 사본과 실제로 보낸 워크플로가 들어 있다
const WORKFLOW_COPY = mark('ImageGenerationJob', 'workflowData');
const WORKFLOW_SENT = mark('ImageGenerationJob', 'resolvedWorkflowData');
const job = (workboardId, extra = {}) => new ImageGenerationJob({
  userId: member._id, workboardId, status: 'completed', inputData: { prompt: '프롬프트', additionalParams: { steps: 4 } }, memo: '메모',
  workflowData: WORKFLOW_COPY, resolvedWorkflowData: WORKFLOW_SENT, ...extra,
});
// 목록 조회가 읽은 것 — 워크플로 칸 둘과 실행 명세를 빼고 읽는다 (historyItems.withJobListFields). 조회 흉내가 고른 칸을 평가하지 않아 견본을 그 꼴로 만든다
const LISTED_OUT = { workflowData: 0, resolvedWorkflowData: 0, runSpec: 0 };
const LISTED_SELECT = ['select', '-resolvedWorkflowData -workflowData -runSpec'];
const listedJob = (workboardId, extra = {}) => {
  const raw = job(workboardId, extra).toObject();
  for (const name of Object.keys(LISTED_OUT)) delete raw[name];
  return ImageGenerationJob.hydrate(raw, LISTED_OUT);
};
const conversation = (workboardId, extra = {}) => leanOf(new ConversationJob({
  userId: member._id, workboardId, model: 'gpt-test', status: 'completed', messages: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '답' }], ...extra,
}));
// 대화에 저장해 둔 글 — 그때 모델에 보낸 시스템 메시지와, 그 가운데 화면이 따로 보여 주는 세 층. 실제 합성 함수로 만든다.
// 가이드의 본문은 가이드의 응답이 일반 사용자에게 싣지 않는 칸이고, 대상 판의 지침은 그 판에 접근할 수 있어야 읽는 칸이다
const STORED = {
  target: `그때의 대상 판 지침 ${mark('Workboard', 'promptGeneratorInstructions')}`,
  task: '그때의 작업 지침',
  context: '## 문서\n그때의 사전 컨텍스트',
};
STORED.system = composeSystemPrompt({
  guides: [{ title: mark('PromptGuide', 'title'), content: mark('PromptGuide', 'content') }],
  targetInstructions: STORED.target,
  systemPrompt: STORED.task,
  worldviewTexts: [{ title: '문서', content: '그때의 사전 컨텍스트' }],
});
const storedConversation = (workboardId) => conversation(workboardId, {
  targetWorkboardId: revoked._id,
  targetWorkboardInstructions: STORED.target,
  workboardSystemPrompt: STORED.task,
  worldviewContext: STORED.context,
  messages: [{ role: 'system', content: STORED.system }, { role: 'user', content: '질문' }, { role: 'assistant', content: '답' }],
});
const runSteps = () => boardIds().map((workboardId) => ({ workboardId, stepId: new mongoose.Types.ObjectId(), status: 'completed', output: { type: 'text', value: '결과' } }));

/**
 * 길마다 — 조회가 돌려줄 기록을 놓고, 응답에서 판의 자리(positions)와 그 밖의 것(rest)을 따로 꺼낸다.
 * rest 는 조회가 돌려준 기록에서 판의 자리만 뺀 것(raw)과 같아야 한다 — 판을 붙이는 일이 기록의 다른 칸을 바꾸지 않는다.
 */
const ROUTES = [
  {
    name: 'GET /api/jobs/my — 작업 목록',
    url: '/api/jobs/my',
    selects: [LISTED_SELECT],
    arrange() {
      const docs = boardIds().map((id) => listedJob(id));
      jest.spyOn(ImageGenerationJob, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(ImageGenerationJob, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(without('workboardId'));
    },
    positions: (body) => body.jobs.map((item) => item.workboardId),
    rest: (body) => body.jobs.map(without('workboardId')),
  },
  {
    name: 'GET /api/projects/:id/jobs — 프로젝트의 작업 목록',
    url: `/api/projects/${PROJECT_ID}/jobs`,
    selects: [LISTED_SELECT],
    arrange() {
      const docs = boardIds().map((id) => listedJob(id));
      jest.spyOn(ImageGenerationJob, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(ImageGenerationJob, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(without('workboardId'));
    },
    positions: (body) => body.data.jobs.map((item) => item.workboardId),
    rest: (body) => body.data.jobs.map(without('workboardId')),
  },
  {
    name: 'GET /api/conversations/my — 대화 목록',
    url: '/api/conversations/my',
    arrange() {
      const docs = boardIds().map((id) => conversation(id));
      jest.spyOn(ConversationJob, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(ConversationJob, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(without('workboardId'));
    },
    positions: (body) => body.data.conversations.map((item) => item.workboardId),
    rest: (body) => body.data.conversations.map(without('workboardId')),
  },
  {
    name: 'GET /api/projects/:id/conversations — 프로젝트의 대화 목록',
    url: `/api/projects/${PROJECT_ID}/conversations`,
    arrange() {
      const docs = boardIds().map((id) => conversation(id));
      jest.spyOn(ConversationJob, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(ConversationJob, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(without('workboardId'));
    },
    positions: (body) => body.data.conversations.map((item) => item.workboardId),
    rest: (body) => body.data.conversations.map(without('workboardId')),
  },
  {
    // 채팅 대화 목록 (#1444) — 조회는 칸을 골라 읽고(메시지는 싣지 않는다), 응답은 줄마다 "응답 중" 여부를 더한다
    name: 'GET /api/chat/sessions — 채팅 대화 목록',
    url: '/api/chat/sessions',
    selects: [['select', 'title status model workboardId createdAt updatedAt']],
    arrange() {
      const docs = boardIds().map((id) => conversation(id, { kind: 'chat', title: '채팅' }));
      jest.spyOn(ConversationJob, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(ConversationJob, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(without('workboardId')).map((doc) => ({ ...doc, turnInProgress: false }));
    },
    positions: (body) => body.data.sessions.map((item) => item.workboardId),
    rest: (body) => body.data.sessions.map(without('workboardId')),
  },
  {
    name: 'GET /api/projects/:projectId/pipeline-runs — 파이프라인 실행 목록',
    url: `/api/projects/${PROJECT_ID}/pipeline-runs`,
    arrange() {
      const docs = [leanOf(new PipelineRun({ userId: member._id, projectId: PROJECT_ID, pipelineId: new mongoose.Types.ObjectId(), status: 'completed', initialPrompt: '시작', steps: runSteps() }))];
      jest.spyOn(PipelineRun, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(PipelineRun, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(withoutStepBoards);
    },
    positions: (body) => body.data.runs[0].steps.map((step) => step.workboardId),
    rest: (body) => body.data.runs.map(withoutStepBoards),
  },
  {
    name: 'GET /api/projects/:projectId/pipeline-runs/:runId — 파이프라인 실행 상세',
    url: `/api/projects/${PROJECT_ID}/pipeline-runs/${new mongoose.Types.ObjectId()}`,
    arrange() {
      const doc = leanOf(new PipelineRun({ userId: member._id, projectId: PROJECT_ID, pipelineId: new mongoose.Types.ObjectId(), status: 'failed', initialPrompt: '시작', steps: runSteps() }));
      jest.spyOn(PipelineRun, 'findOne').mockImplementation(() => queryOf(doc));
      return withoutStepBoards(sent(doc));
    },
    positions: (body) => body.data.run.steps.map((step) => step.workboardId),
    rest: (body) => withoutStepBoards(body.data.run),
  },
  {
    name: 'GET /api/sequence-runs — 작업 절차 실행 목록',
    url: '/api/sequence-runs',
    selects: [['select', '-runInputs']],
    arrange() {
      const docs = [leanOf(new SequenceRun({ userId: member._id, sequenceId: new mongoose.Types.ObjectId(), sequenceName: '절차', status: 'completed', steps: runSteps() }))];
      jest.spyOn(SequenceRun, 'find').mockImplementation(() => queryOf(docs));
      jest.spyOn(SequenceRun, 'countDocuments').mockResolvedValue(docs.length);
      return sent(docs).map(withoutStepBoards);
    },
    positions: (body) => body.data.runs[0].steps.map((step) => step.workboardId),
    rest: (body) => body.data.runs.map(withoutStepBoards),
  },
];

describe.each(ROUTES)('$name', (route) => {
  test('지금 접근할 수 있는 판은 표시로, 접근이 빠진 판은 식별자만, 지워진 판은 null 로 싣는다 — 기록의 다른 칸은 그대로다', async () => {
    const raw = route.arrange();
    const res = await ask(route.url);
    expect(res.status).toBe(200);
    expect(route.positions(res.body)).toEqual(shownTo('member'));
    expect(route.rest(res.body)).toEqual(raw);
    // 기록의 조회는 판을 붙여 읽지 않는다 — 판은 싣는 줄에서 판정으로 붙는다
    expect(boardPopulates()).toEqual([]);
    // 조회가 고른 칸 — 작업의 목록은 워크플로 칸 둘과 실행 명세를 빼고 읽는다
    expect(recordCalls.filter(([name]) => name === 'select')).toEqual(route.selects || []);
    // 나가는 판의 글은 접근할 수 있는 판의 이름뿐이다
    expect(marksIn(res.body)).toEqual(['Workboard:name']);
    // 판은 한 번에 읽는다
    expect(boardReads).toHaveLength(1);
    expect([...boardReads[0]].sort()).toEqual(boardIds().map(String).sort());
  });

  test('관리자는 접근 그룹과 무관하게 표시를 받는다 — 꼴은 같다', async () => {
    mockCurrentUser = { ...admin, _id: member._id };   // 기록의 주인인 관리자
    route.arrange();
    const res = await ask(route.url);
    expect(route.positions(res.body)).toEqual(shownTo('admin'));
  });
});

describe('GET /api/chat/sessions/:id — 채팅 대화 한 건과 그 대화에서 만든 작업 (#1444)', () => {
  // 채팅 대화는 주인만 읽는다 (관리자도 남의 대화를 읽지 못한다) — 그래서 아래 "단건" 표에 넣지 않고 따로 본다
  const CHAT_ID = new mongoose.Types.ObjectId();
  const chat = (workboardId, extra = {}) => new ConversationJob({
    _id: CHAT_ID, userId: member._id, workboardId, kind: 'chat', title: '채팅', model: 'gpt-test', status: 'completed',
    messages: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '답' }], ...extra,
  });
  // 이 길의 작업 조회는 워크플로 칸 둘을 빼고 읽는다 — 견본도 그 꼴로 만든다
  const CHAT_JOB_OUT = { workflowData: 0, resolvedWorkflowData: 0 };
  const chatJob = (workboardId) => {
    const raw = job(workboardId, { conversationId: CHAT_ID }).toObject();
    for (const name of Object.keys(CHAT_JOB_OUT)) delete raw[name];
    return ImageGenerationJob.hydrate(raw, CHAT_JOB_OUT);
  };
  const arrange = (workboardId, jobs = boardIds().map((id) => chatJob(id))) => {
    const doc = chat(workboardId);
    jest.spyOn(ConversationJob, 'findById').mockImplementation(() => queryOf(doc));
    jest.spyOn(ImageGenerationJob, 'find').mockImplementation(() => queryOf(jobs));
    return { doc, jobs };
  };
  const url = `/api/chat/sessions/${CHAT_ID}`;

  test('대화의 판과 작업의 판 모두 지금의 판정으로 붙는다 — 대화 · 작업의 다른 칸은 그대로다', async () => {
    const [shownOpen, shownRevoked, shownGone] = shownTo('member');
    for (const [workboardId, expected] of [[open._id, shownOpen], [revoked._id, shownRevoked], [GONE, shownGone]]) {
      recordCalls = [];
      const { doc, jobs } = arrange(workboardId);
      const res = await ask(url);
      expect(res.status).toBe(200);
      expect(res.body.data.session.workboardId).toEqual(expected);
      expect(without('workboardId')(res.body.data.session)).toEqual(without('workboardId')(sent(doc)));
      expect(res.body.data.jobs.map((item) => item.workboardId)).toEqual(shownTo('member'));
      expect(res.body.data.jobs.map(without('workboardId'))).toEqual(sent(jobs).map(without('workboardId')));
      expect(res.body.data.turnInProgress).toBe(false);
      // 조회는 판을 붙여 읽지 않는다 — 작업의 결과물만 붙여 읽는다
      expect(boardPopulates()).toEqual([]);
      expect(recordCalls.filter(([name]) => name === 'populate').map(([, first]) => first)).toEqual(['resultImages', 'resultVideos', 'resultAudios']);
      expect(recordCalls.filter(([name]) => name === 'select')).toEqual([['select', '-workflowData -resolvedWorkflowData']]);
    }
  });

  test('접근이 빠진 판의 이름은 응답 어디에도 없다', async () => {
    arrange(revoked._id, [chatJob(revoked._id)]);
    const res = await ask(url);
    expect(res.body.data.session.workboardId).toEqual(bare(revoked));
    expect(res.body.data.jobs[0].workboardId).toEqual(bare(revoked));
    expect(marksIn(res.body)).toEqual([]);
  });

  test('주인인 관리자는 접근 그룹과 무관하게 표시를 받는다', async () => {
    mockCurrentUser = { ...admin, _id: member._id };
    arrange(revoked._id, [chatJob(revoked._id)]);
    const res = await ask(url);
    expect(res.body.data.session.workboardId).toEqual(sent(boardLabel(revoked)));
    expect(res.body.data.jobs[0].workboardId).toEqual(sent(boardLabel(revoked)));
  });

  test.each([['다른 사용자', () => other], ['관리자', () => admin]])('주인이 아니면 404 이고 판을 읽지 않는다 — %s', async (_name, who) => {
    mockCurrentUser = who();
    arrange(open._id);
    const res = await ask(url);
    expect(res.status).toBe(404);
    expect(boardReads).toEqual([]);
  });

  // 작업만 읽는 조회 (#1342) — 응답을 스트림으로 받는 동안 작업 패널이 읽는다. 대화 상세와 같은 조회 · 같은 꼴이다
  describe('GET /api/chat/sessions/:id/jobs — 그 대화에서 만든 작업만', () => {
    const jobsUrl = `/api/chat/sessions/${CHAT_ID}/jobs`;

    test('작업의 판은 지금의 판정으로 붙는다 — 작업의 다른 칸은 그대로이고 대화는 싣지 않는다', async () => {
      recordCalls = [];
      const { jobs } = arrange(open._id);
      const res = await ask(jobsUrl);
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.data)).toEqual(['jobs']);
      expect(res.body.data.jobs.map((item) => item.workboardId)).toEqual(shownTo('member'));
      expect(res.body.data.jobs.map(without('workboardId'))).toEqual(sent(jobs).map(without('workboardId')));
      // 조회는 판을 붙여 읽지 않는다 — 작업의 결과물만 붙여 읽는다
      expect(boardPopulates()).toEqual([]);
      expect(recordCalls.filter(([name]) => name === 'populate').map(([, first]) => first)).toEqual(['resultImages', 'resultVideos', 'resultAudios']);
    });

    test('접근이 빠진 판의 이름은 응답 어디에도 없다', async () => {
      arrange(open._id, [chatJob(revoked._id)]);
      const res = await ask(jobsUrl);
      expect(res.body.data.jobs[0].workboardId).toEqual(bare(revoked));
      expect(marksIn(res.body)).toEqual([]);
    });

    test.each([['다른 사용자', () => other], ['관리자', () => admin]])('주인이 아니면 404 이고 판을 읽지 않는다 — %s', async (_name, who) => {
      mockCurrentUser = who();
      arrange(open._id);
      const res = await ask(jobsUrl);
      expect(res.status).toBe(404);
      expect(boardReads).toEqual([]);
    });
  });
});

describe('단건 — 주인과 관리자만 읽는다', () => {
  const SINGLES = [
    {
      name: 'GET /api/jobs/:id',
      url: `/api/jobs/${new mongoose.Types.ObjectId()}`,
      arrange(workboardId) {
        const doc = job(workboardId);
        jest.spyOn(ImageGenerationJob, 'findById').mockImplementation(() => queryOf(doc));
        return without('workboardId')(sent(doc));
      },
      got: (body) => body.job,
    },
    {
      name: 'GET /api/conversations/:id',
      url: `/api/conversations/${new mongoose.Types.ObjectId()}`,
      arrange(workboardId) {
        const doc = conversation(workboardId);
        jest.spyOn(ConversationJob, 'findById').mockImplementation(() => queryOf(doc));
        return without('workboardId')(sent(doc));
      },
      got: (body) => body.data,
    },
    {
      name: 'GET /api/texts/generated/:id',
      url: `/api/texts/generated/${new mongoose.Types.ObjectId()}`,
      arrange(workboardId) {
        const doc = leanOf(new GeneratedText({ userId: member._id, content: '저장한 글', workboardId }));
        jest.spyOn(GeneratedText, 'findById').mockImplementation(() => queryOf(doc));
        return without('workboardId')(sent(doc));
      },
      got: (body) => body.data,
    },
  ];

  test.each(SINGLES)('$name — 주인에게: 접근할 수 있는 판은 표시, 접근이 빠진 판은 식별자만, 지워진 판은 null', async (single) => {
    const [shownOpen, shownRevoked, shownGone] = shownTo('member');
    for (const [workboardId, expected] of [[open._id, shownOpen], [revoked._id, shownRevoked], [GONE, shownGone]]) {
      const raw = single.arrange(workboardId);
      const res = await ask(single.url);
      expect(res.status).toBe(200);
      expect(boardPopulates()).toEqual([]);
      expect(single.got(res.body).workboardId).toEqual(expected);
      expect(without('workboardId')(single.got(res.body))).toEqual(raw);
    }
  });

  test.each(SINGLES)('$name — 남의 기록을 읽는 관리자는 표시를 받는다', async (single) => {
    mockCurrentUser = admin;
    single.arrange(revoked._id);
    const res = await ask(single.url);
    expect(res.status).toBe(200);
    expect(single.got(res.body).workboardId).toEqual(sent(boardLabel(revoked)));
  });

  test('작업 한 건은 실제로 보낸 워크플로를 싣는다 — 만들 때 적어 둔 판의 워크플로 사본은 싣지 않는다', async () => {
    // 실제로 보낸 워크플로는 작업 상세 화면이 작업 주인에게 보여 주는 값이다 ("요청 워크플로우 JSON"). 판에 접근할 수 없게 된 뒤에도 내 작업의 기록으로 남는다
    for (const workboardId of [open._id, revoked._id, GONE]) {
      const doc = job(workboardId);
      jest.spyOn(ImageGenerationJob, 'findById').mockImplementation(() => queryOf(doc));
      const res = await ask(`/api/jobs/${doc._id}`);
      expect(res.body.job.resolvedWorkflowData).toBe(WORKFLOW_SENT);
      expect(Object.keys(res.body.job)).not.toContain('workflowData');
      // 문서에는 그대로 있다 — 응답으로 나갈 꼴에서만 빠진다
      expect(doc.workflowData).toBe(WORKFLOW_COPY);
    }
  });

  test('대화는 그때 모델에 보낸 글을 그대로 싣는다 — 붙는 판의 표시와 달리 지금의 판정을 지나지 않는다', async () => {
    // 시스템 메시지는 이어가기가 그대로 다시 보내는 글이라 대화에 저장돼 있고, 세 층(대상 작업판 지침 · 작업 지침 · 사전 컨텍스트)은
    // 대화 상세 화면이 대화 주인에게 따로 보여 준다 (셋이 다 없으면 시스템 메시지를 보여 준다). 그 판에 접근할 수 없게 된 뒤에도,
    // 가이드의 응답이 본문을 싣지 않아도 내 대화의 기록으로 남는다 — 작업의 "실제로 보낸 워크플로"와 같은 자리다.
    // 이 값을 줄이거나 가리기로 하면 화면(대화 상세)과 문서(API.md 의 "저장해 둔 값")를 함께 고치고 이 테스트를 바꾼다
    // 저장해 둔 글이 놓이는 자리 — 시스템 메시지와 세 층
    const storedAt = (base) => ({
      [`${base}.messages[0].content`]: STORED.system,
      [`${base}.targetWorkboardInstructions`]: STORED.target,
      [`${base}.workboardSystemPrompt`]: STORED.task,
      [`${base}.worldviewContext`]: STORED.context,
    });
    const kept = (got) => ({
      messages: got.messages.map((message) => [message.role, message.content]),
      layers: [got.targetWorkboardInstructions, got.workboardSystemPrompt, got.worldviewContext],
      target: got.targetWorkboardId,   // 대상 판은 식별자로만 적혀 있다 — 표시를 붙이지 않는다
    });
    const expected = {
      messages: [['system', STORED.system], ['user', '질문'], ['assistant', '답']],
      layers: [STORED.target, STORED.task, STORED.context],
      target: idText(revoked),
    };
    expect(hiddenMarksIn(STORED.system)).toEqual(['PromptGuide:content']);
    for (const workboardId of [open._id, revoked._id, GONE]) {
      const doc = storedConversation(workboardId);
      jest.spyOn(ConversationJob, 'findById').mockImplementation(() => queryOf(doc));
      const one = await ask(`/api/conversations/${doc._id}`, { stored: storedAt('data') });
      expect(kept(one.body.data)).toEqual(expected);
      jest.spyOn(ConversationJob, 'find').mockImplementation(() => queryOf([doc]));
      jest.spyOn(ConversationJob, 'countDocuments').mockResolvedValue(1);
      const listed = await ask('/api/conversations/my', { stored: storedAt('data.conversations[0]') });
      expect(listed.body.data.conversations.map(kept)).toEqual([expected]);
    }
    // 빼는 것은 건넨 자리에 건넨 글 그대로 놓인 것뿐이다
    const at = { 'messages[0].content': STORED.system };
    const HIDDEN = ['PromptGuide:content'];
    expect(hiddenOutside({ messages: [{ content: STORED.system }] }, at)).toEqual([]);
    // 같은 표식이 다른 자리(붙어 온 판 등)에 실리면 걸린다
    expect(hiddenOutside({ messages: [{ content: STORED.system }], workboardId: { promptGuideIds: [{ content: mark('PromptGuide', 'content') }] } }, at))
      .toEqual([['workboardId.promptGuideIds[0].content', HIDDEN]]);
    // 같은 글이 다른 자리에 또 실려도, 그 글을 품은 더 긴 글이 실려도 걸린다
    expect(hiddenOutside({ messages: [{ content: STORED.system }], preview: STORED.system }, at)).toEqual([['preview', HIDDEN]]);
    expect(hiddenOutside({ messages: [{ content: STORED.system }, { content: `요약: ${STORED.system}` }] }, at)).toEqual([['messages[1].content', HIDDEN]]);
    // 건넨 자리의 글이 달라져도 걸린다
    expect(hiddenOutside({ messages: [{ content: `${STORED.system}\n덧붙인 글` }] }, at)).toEqual([['messages[0].content', HIDDEN]]);
    // 칸의 이름으로 실린 표식도 본다
    expect(hiddenOutside({ labels: { [mark('PromptGuide', 'content')]: { type: 'string' } } })).toEqual([['labels.§PromptGuide:content§ (칸 이름)', HIDDEN]]);
    // 저장해 둔 글을 건네지 않으면 같은 응답이 걸린다
    const doc = storedConversation(open._id);
    jest.spyOn(ConversationJob, 'findById').mockImplementation(() => queryOf(doc));
    const res = await request(app).get(`/api/conversations/${doc._id}`);
    expect(hiddenMarksIn(res.body)).toEqual(['PromptGuide:content']);
    expect(marksIn(res.body)).toEqual(['PromptGuide:content', 'PromptGuide:title', 'Workboard:name', 'Workboard:promptGeneratorInstructions']);
  });

  test.each(SINGLES)('$name — 주인도 관리자도 아니면 403 이고, 판을 읽지 않는다', async (single) => {
    mockCurrentUser = other;
    single.arrange(open._id);
    const res = await ask(single.url);
    expect(res.status).toBe(403);
    expect(boardReads).toEqual([]);
    expect(marksIn(res.body)).toEqual([]);
  });
});

describe('GET /api/sequence-runs/:runId — 작업 절차 실행 상세', () => {
  const url = `/api/sequence-runs/${new mongoose.Types.ObjectId()}`;
  let run;

  beforeEach(() => {
    run = leanOf(new SequenceRun({
      userId: member._id, sequenceId: new mongoose.Types.ObjectId(), sequenceName: '절차', status: 'completed', steps: runSteps(),
      runInputs: {},
    }));
    jest.spyOn(SequenceRun, 'findOne').mockImplementation(() => queryOf(run));
    jest.spyOn(Sequence, 'findById').mockImplementation(() => queryOf({ _id: run.sequenceId, name: '절차', isActive: true, allowedGroupIds: [MINE] }));
  });

  test('단계의 판은 표시만 싣는다 — 접근이 빠진 판은 식별자만, 지워진 판은 null', async () => {
    const res = await ask(url);
    expect(res.status).toBe(200);
    expect(res.body.data.run.steps.map((step) => step.workboardId)).toEqual(shownTo('member'));
    expect(withoutStepBoards(res.body.data.run)).toEqual(withoutStepBoards(sent(run)));
    expect(res.body.data.sequence).toEqual({ _id: String(run.sequenceId), name: '절차' });
  });

  test('실행 입력의 표시 이름은 지금 접근할 수 있는 판의 것만 싣는다', async () => {
    const res = await ask(url);
    const [openStep, revokedStep, goneStep] = run.steps.map((step) => String(step.stepId));
    expect(Object.keys(res.body.data.inputLabels)).toEqual([openStep]);
    expect(res.body.data.inputLabels[revokedStep]).toBeUndefined();
    expect(res.body.data.inputLabels[goneStep]).toBeUndefined();
    // 접근할 수 있는 판의 입력 칸 — 이름 · 표시 이름 · 종류만 (칸의 정의는 싣지 않는다)
    const labels = res.body.data.inputLabels[openStep];
    expect(labels['§Workboard:additionalInputFields[].name§']).toEqual({
      label: '§Workboard:additionalInputFields[].label§',
      type: open.additionalInputFields[0].type,
    });
    expect(Object.values(labels).every((entry) => Object.keys(entry).sort().join() === 'label,type')).toBe(true);
    expect(marksIn(res.body)).toEqual(['Workboard:additionalInputFields[].label', 'Workboard:additionalInputFields[].name', 'Workboard:name']);
  });

  test('관리자는 모든 있는 판의 표시와 입력 이름을 받는다', async () => {
    mockCurrentUser = { ...admin, _id: member._id };
    const res = await ask(url);
    expect(res.body.data.run.steps.map((step) => step.workboardId)).toEqual(shownTo('admin'));
    const [openStep, revokedStep] = run.steps.map((step) => String(step.stepId));
    expect(Object.keys(res.body.data.inputLabels).sort()).toEqual([openStep, revokedStep].sort());
  });

  test('남의 실행 기록은 404 이고, 판을 읽지 않는다', async () => {
    SequenceRun.findOne.mockImplementation(() => queryOf(null));   // 조회 조건에 주인이 들어 있다
    const res = await ask(url);
    expect(res.status).toBe(404);
    expect(boardReads).toEqual([]);
  });
});

describe('GET /api/history — 통합 목록', () => {
  test('줄마다의 원본에 적힌 판을 붙인다 — 판이 없는 종류의 줄은 그대로다', async () => {
    const rows = [
      { kind: 'generation', mediaType: 'image', occurredAt: new Date(3000), item: listedJob(revoked._id) },
      { kind: 'conversation', mediaType: 'text', occurredAt: new Date(2000), item: conversation(open._id) },
      { kind: 'chat', mediaType: 'text', occurredAt: new Date(1500), item: conversation(GONE, { kind: 'chat', title: '채팅' }) },
      { kind: 'pipelineRun', mediaType: 'pipeline', occurredAt: new Date(1000), item: { _id: new mongoose.Types.ObjectId(), pipelineName: '파이프라인', status: 'completed', stepStatuses: ['completed'] } },
      { kind: 'sequenceRun', mediaType: 'pipeline', occurredAt: new Date(500), item: { _id: new mongoose.Types.ObjectId(), sequenceName: '절차', status: 'completed', stepStatuses: [] } },
    ];
    listHistory.mockResolvedValue({ items: rows, nextBefore: 'cursor', hasMore: true });
    const res = await ask('/api/history');
    expect(res.status).toBe(200);
    const plain = sent(rows);
    expect(res.body).toEqual({
      success: true,
      data: {
        items: [
          { ...plain[0], item: { ...plain[0].item, workboardId: bare(revoked) } },
          { ...plain[1], item: { ...plain[1].item, workboardId: sent(boardLabel(open)) } },
          { ...plain[2], item: { ...plain[2].item, workboardId: null } },
          plain[3],
          plain[4],
        ],
        nextBefore: 'cursor',
        hasMore: true,
      },
    });
    expect(marksIn(res.body)).toEqual(['Workboard:name']);
    expect(boardReads).toHaveLength(1);
  });

  test('목록의 주인은 로그인한 사용자다 — 판을 붙여도 넘기는 값은 그대로다', async () => {
    listHistory.mockResolvedValue({ items: [], nextBefore: null, hasMore: false });
    const res = await ask('/api/history?limit=5');
    expect(res.body).toEqual({ success: true, data: { items: [], nextBefore: null, hasMore: false } });
    expect(String(listHistory.mock.calls[0][0])).toBe(String(member._id));
    expect(boardReads).toEqual([]);
  });
});
