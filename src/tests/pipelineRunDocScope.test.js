/**
 * 파이프라인의 글 단계가 싣는 문서 — 실행한 사람이 프로젝트를 읽을 수 있는지는 실행을 만들 때 한 번 보고 끝나지 않는다 (#923 · #1428).
 *
 * 정의에 적힌 문서는 컨테이너(프로젝트 주인) 범위로 푼다 (services/containerDocAccess). 그 범위는 실행한 사람이 그 프로젝트를
 * 읽을 수 있을 때만 열린다. 판정은 두 군데서 다시 한다:
 *   - 재시도는 새 요청이다 — 라우트가 프로젝트 접근을 다시 본다 (읽을 수 없으면 404, 대기열에 넣지 않는다)
 *   - 대기열에서 꺼낸 **워커 작업은 시작할 때** 실행한 사람과 프로젝트를 새로 읽어 판정한다
 * 그래서 공유가 풀린 뒤에 시작한 워커 작업은 주인의 문서를 싣지 않는다.
 *
 * 한 워커 작업이 도는 동안에는 시작할 때 읽은 값으로 판정한다. 도는 중에 공유가 풀리는 경우는 여기서 정하지 않는다.
 *
 * 문서 · 프로젝트 · 사용자 · 실행 기록은 조회 조건을 평가하는 메모리 모델이고, 판정 규칙(middleware/auth · middleware/projectAccess ·
 * services/containerDocAccess)은 실물이다. 본문에는 표식 문자열을 넣고, 그 표식이 LLM 호출과 저장되는 대화에 실리는지로 본다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;
const mockQueued = [];

jest.mock('bull', () => jest.fn(() => ({
  process: jest.fn(),
  on: jest.fn(),
  add: jest.fn(async (name, data) => { mockQueued.push({ name, data }); }),
})));
jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
}));
jest.mock('../models/PipelineRun', () => require('./setup/memoryModel').mockModel('PipelineRun'));
jest.mock('../models/Pipeline', () => require('./setup/memoryModel').mockModel('Pipeline'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/UploadedText', () => require('./setup/memoryModel').mockModel('UploadedText'));
jest.mock('../models/SequenceDoc', () => ({}));
jest.mock('../models/SequenceRun', () => ({ findById: jest.fn() }));
jest.mock('../models/Sequence', () => ({ findById: jest.fn() }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ create: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn() }));
jest.mock('../services/openAIChatService', () => ({ complete: jest.fn() }));
jest.mock('../services/geminiService', () => ({ complete: jest.fn() }));
jest.mock('../services/queueService', () => ({ addImageGenerationJob: jest.fn() }));
jest.mock('../services/promptGuideService', () => ({ loadGuidesForWorkboard: jest.fn(async () => []) }));
jest.mock('../utils/secretCrypto', () => ({ decryptSecret: (v) => v }));
jest.mock('../utils/customFieldHelpers', () => {
  const { FIELD_ROLES } = jest.requireActual('../constants/fieldRoles');
  return { getFieldValueByRole: (wb, input, role) => (role === FIELD_ROLES.MODEL ? 'gpt-test' : undefined) };
});

const PipelineRun = require('../models/PipelineRun');
const Pipeline = require('../models/Pipeline');
const Project = require('../models/Project');
const User = require('../models/User');
const UploadedText = require('../models/UploadedText');
const Workboard = require('../models/Workboard');
const ConversationJob = require('../models/ConversationJob');
const openAIChatService = require('../services/openAIChatService');
const { processPipelineRun } = require('../services/pipelineRunService');

const hex = (pair) => pair.repeat(12);
const WB_TEXT = hex('a1');
const OWNER = hex('b2');        // 프로젝트 주인
const READER = hex('c3');       // 공유 그룹의 독자 — 실행한 사람
const GROUP = hex('e5');        // 프로젝트를 공유받은 그룹
const BOARD_GROUP = hex('e6');  // 작업판을 쓸 수 있는 그룹 (프로젝트 공유와 따로 본다)
const PROJECT = hex('f1');
const PIPELINE = hex('f5');
const RUN = hex('f7');
const DOC = { ownerContext: hex('d1'), ownerSystem: hex('d2'), readerContext: hex('d3') };

// 표식 — 본문이 어디까지 갔는지 이것으로 본다
const OWNER_CONTEXT = 'CANARY_OWNER_CONTEXT_DOC';
const OWNER_SYSTEM = 'CANARY_OWNER_SYSTEM_PROMPT_DOC';
const READER_CONTEXT = 'CANARY_READER_OWN_CONTEXT_DOC';

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/projects/:projectId/pipeline-runs', require('../routes/pipelineRuns'));
  return app;
}

let app;
let consoleSpies = [];
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  mockQueued.length = 0;
  consoleSpies = ['log', 'warn', 'error'].map((method) => jest.spyOn(console, method).mockImplementation(() => {}));
  mockCurrentUser = { _id: READER, isAdmin: false, groupIds: [BOARD_GROUP, GROUP] };
  User.docs = [
    { _id: OWNER, isAdmin: false, groupIds: [BOARD_GROUP] },
    { _id: READER, isAdmin: false, groupIds: [BOARD_GROUP, GROUP] },
  ];
  Project.docs = [{ _id: PROJECT, userId: OWNER, isPublic: false, allowedGroupIds: [GROUP] }];
  UploadedText.docs = [
    { _id: DOC.ownerContext, userId: OWNER, title: '주인의 설정', content: OWNER_CONTEXT, tags: [] },
    { _id: DOC.ownerSystem, userId: OWNER, title: '주인의 지침', content: OWNER_SYSTEM, tags: [] },
    { _id: DOC.readerContext, userId: READER, title: '내 메모', content: READER_CONTEXT, tags: [] },
  ];
  // 정의에 적힌 문서 — 주인의 문서 둘과 실행한 사람의 문서 하나
  Pipeline.docs = [{
    _id: PIPELINE, projectId: PROJECT,
    steps: [{ workboardId: WB_TEXT, inputs: {}, contextDocIds: [DOC.ownerContext, DOC.readerContext], systemPromptDocId: DOC.ownerSystem }],
  }];
  PipelineRun.docs = [{
    _id: RUN, userId: READER, projectId: PROJECT, pipelineId: PIPELINE, status: 'failed', initialPrompt: '고양이 한 마리', triggerCount: 1,
    steps: [{ workboardId: WB_TEXT, status: 'failed' }],
    markModified: jest.fn(), save: jest.fn(async () => undefined),
  }];
  const workboard = {
    _id: WB_TEXT, name: '글 판', outputFormat: 'text', isActive: true, allowedGroupIds: [BOARD_GROUP], additionalInputFields: [],
    serverId: { isActive: true, serverType: 'OpenAI', serverUrl: 'http://llm', configuration: {} },
    incrementUsage: jest.fn(),
  };
  Workboard.findById.mockImplementation(() => ({
    populate: async () => workboard, lean: async () => workboard, then: (resolve, reject) => Promise.resolve(workboard).then(resolve, reject),
  }));
  ConversationJob.create.mockImplementation(async (doc) => ({ ...doc, _id: 'conv1', messages: [...doc.messages], save: jest.fn() }));
  openAIChatService.complete.mockResolvedValue({ content: '생성된 글', usage: {} });
});
afterEach(() => consoleSpies.forEach((spy) => spy.mockRestore()));

const theRun = () => PipelineRun.docs[0];
const startWorkerJob = (data = { runId: RUN, fromStep: 0 }) => processPipelineRun({ data });
// LLM 에 넘어간 메시지와 저장되는 대화를 통째로 글로 — 표식이 어느 칸에 있든 잡힌다
const sentText = (call = 0) => JSON.stringify(openAIChatService.complete.mock.calls[call][2]);
const savedText = (call = 0) => JSON.stringify(ConversationJob.create.mock.calls[call][0]);
const revokeSharing = () => { Project.docs[0].allowedGroupIds = []; };
const leaveGroup = () => { User.docs.find((user) => user._id === READER).groupIds = [BOARD_GROUP]; };

describe('워커 작업 — 시작할 때 실행한 사람의 프로젝트 접근을 다시 본다', () => {
  test('프로젝트를 읽을 수 있는 독자의 실행에는 주인이 정의에 걸어 둔 문서가 실린다 (#923)', async () => {
    await startWorkerJob();
    expect(theRun().status).toBe('completed');
    for (const canary of [OWNER_CONTEXT, OWNER_SYSTEM, READER_CONTEXT]) {
      expect(sentText()).toContain(canary);
      expect(savedText()).toContain(canary);
    }
  });

  test.each([
    ['프로젝트의 공유가 풀린 뒤', revokeSharing],
    ['실행한 사람이 공유 그룹에서 빠진 뒤', leaveGroup],
  ])('%s에 시작한 워커 작업은 주인의 문서를 싣지 않는다 — 자기 문서는 그대로 실린다', async (name, revoke) => {
    revoke();
    await startWorkerJob();
    expect(theRun().status).toBe('completed');
    for (const canary of [OWNER_CONTEXT, OWNER_SYSTEM]) {
      expect(sentText()).not.toContain(canary);
      expect(savedText()).not.toContain(canary);
    }
    expect(sentText()).toContain(READER_CONTEXT);
    // 본문을 읽는 조회의 소유자 범위는 실행한 사람 한 명이다 (사유 분류용 조회는 소유자 조건이 없다)
    const bodyReads = [...UploadedText.find.mock.calls, ...UploadedText.findOne.mock.calls].map((call) => call[0]).filter((filter) => filter.userId !== undefined);
    expect(bodyReads.length).toBe(2);
    for (const filter of bodyReads) expect(filter.userId).toEqual({ $in: [READER] });
  });

  test('같은 실행이라도 워커 작업마다 새로 판정한다 — 앞 작업에서 실렸던 문서가 공유가 풀린 뒤의 작업에는 실리지 않는다', async () => {
    await startWorkerJob();
    expect(sentText(0)).toContain(OWNER_CONTEXT);
    revokeSharing();
    await startWorkerJob({ runId: RUN, fromStep: 0 });
    expect(openAIChatService.complete).toHaveBeenCalledTimes(2);
    expect(sentText(1)).not.toContain(OWNER_CONTEXT);
    expect(sentText(1)).not.toContain(OWNER_SYSTEM);
    expect(savedText(1)).not.toContain(OWNER_CONTEXT);
    expect(sentText(1)).toContain(READER_CONTEXT);
  });

  test('실행한 사람이 지워졌으면 단계가 돌지 않는다', async () => {
    User.docs = User.docs.filter((user) => user._id !== READER);
    await startWorkerJob();
    expect(theRun().status).toBe('failed');
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(ConversationJob.create).not.toHaveBeenCalled();
  });
});

describe('재시도 요청 — 프로젝트를 읽을 수 있을 때만 대기열에 들어간다', () => {
  const retry = () => request(app).post(`/api/projects/${PROJECT}/pipeline-runs/${RUN}/retry`).send({});

  test('읽을 수 있으면 대기열에 들어가고, 그 워커 작업에는 주인의 문서가 실린다', async () => {
    const res = await retry();
    expect(res.status).toBe(200);
    expect(mockQueued).toEqual([{ name: 'runPipeline', data: { runId: RUN, fromStep: 0 } }]);
    await startWorkerJob(mockQueued[0].data);
    expect(sentText()).toContain(OWNER_CONTEXT);
  });

  test.each([
    ['프로젝트의 공유가 풀린 뒤', revokeSharing],
    ['공유 그룹에서 빠진 뒤', () => { leaveGroup(); mockCurrentUser = { _id: READER, isAdmin: false, groupIds: [BOARD_GROUP] }; }],
  ])('%s의 재시도는 404 — 대기열에 넣지 않고 실행 기록도 고치지 않는다', async (name, revoke) => {
    revoke();
    const res = await retry();
    expect(res.status).toBe(404);
    expect(mockQueued).toEqual([]);
    expect(theRun().save).not.toHaveBeenCalled();
    expect([theRun().status, theRun().triggerCount]).toEqual(['failed', 1]);
    expect(openAIChatService.complete).not.toHaveBeenCalled();
  });
});
