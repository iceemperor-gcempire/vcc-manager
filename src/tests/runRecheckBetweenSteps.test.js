/**
 * 도는 실행의 단계 직전 판정 (#1452) — 파이프라인과 작업 절차가 함께 쓰는 단계 루프(pipelineRunService 의 executeRunSteps)를 돌린다.
 *
 * 실행은 대기열에서 꺼낸 뒤 단계를 차례로 돌고, 단계 하나가 글 모델 호출이나 생성 작업을 기다리는 동안 사정이 바뀔 수 있다:
 * 실행한 사람이 그룹에서 빠진다 · 계정의 승인이 풀린다 · 프로젝트의 공유가 풀린다 · 작업 절차가 꺼진다. 그래서 루프는 단계마다,
 * 외부 서버를 부르거나 남의 것을 읽기 직전에 **저장된 실행 주인을 지금 다시 읽어** 판정하고, 그 값으로 그 단계가 읽을 범위를 정한다.
 * 이미 넘긴 호출 · 작업은 끊지 않는다 — 바뀐 사정은 다음 단계를 시작할 때의 판정에 반영된다.
 *
 * 여기서 보는 것:
 *   - 단계 판의 접근: 앞 단계가 도는 동안 실행한 사람이 판의 접근 그룹에서 빠진 경우
 *   - 계정 상태: 도는 중에 승인이 풀리거나 계정이 꺼지거나 지워진 경우
 *   - 파이프라인: 도는 중에 프로젝트의 공유가 풀리거나, 실행한 사람이 공유 그룹에서 빠지거나, 프로젝트가 지워진 경우
 *   - 작업 절차: 도는 중에 절차가 꺼지거나, 공개 그룹에서 빠지거나, 절차가 지워진 경우
 *   - 프롬프트를 늘려 쓰는 판: 단계 판과 따로, 그 자리에서 주인을 다시 읽는 것
 *   - 단계 실행이 받는 실행자 값이 그 단계에서 읽은 값인 것 (첨부의 허용 소유자 · 문서 출처의 주체)
 *   - 단계의 생성 작업이 실패했을 때 실행 기록으로 옮기는 사유
 *
 * 판정 파일(services/workboardUse) · 접근 규칙(middleware/auth) · 문서 범위(services/containerDocAccess)는 실물이다. 모델은 조회 조건을
 * 평가하는 메모리 모델이고, 글 모델 호출 · 대기열 입구 · 생성 작업 문서는 대역이다 (대기열 입구와 워커의 판정은 이 파일이 보지 않는다).
 *
 * **사정이 바뀌는 것은 저장소의 문서를 새 객체로 갈아 끼워 흉내 낸다.** 메모리 모델은 읽어 간 쪽에 저장된 객체를 그대로 주므로,
 * 제자리에서 고치면 앞 단계에서 읽은 값을 붙들고 있는 코드도 바뀐 값을 보게 된다 — 다시 읽는지를 가리지 못한다.
 * **판의 접근이 풀리는 것은 사용자 문서 쪽을 바꿔(그룹에서 빠진다) 흉내 낸다.** 판의 문서는 #1452 전에도 단계마다 다시 읽었다 —
 * 판의 접근 그룹을 바꾸는 것으로는 주인을 다시 읽는지 가르지 못한다. 붙들고 있던 것은 실행한 사람의 값과, 워커 작업의 머리에서
 * 한 번 읽은 프로젝트 · 절차다.
 *
 * 주인을 읽은 횟수는 사용자 조회 가운데 계정 상태 칸(approvalStatus)까지 고른 것으로 센다 — 판정 파일의 읽기가 그 꼴이다.
 * 이 파일의 프로젝트에는 태그가 없다 (태그를 푸는 곳도 사용자를 읽는다 — 그 길은 pipelineProjectTags.test.js 가 본다).
 */
jest.mock('bull', () => jest.fn());
jest.mock('../models/PipelineRun', () => require('./setup/memoryModel').mockModel('PipelineRun'));
jest.mock('../models/Pipeline', () => require('./setup/memoryModel').mockModel('Pipeline'));
jest.mock('../models/SequenceRun', () => require('./setup/memoryModel').mockModel('SequenceRun'));
jest.mock('../models/Sequence', () => require('./setup/memoryModel').mockModel('Sequence'));
jest.mock('../models/SequenceDoc', () => require('./setup/memoryModel').mockModel('SequenceDoc'));
jest.mock('../models/Workboard', () => require('./setup/memoryModel').mockModel('Workboard'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/UploadedText', () => require('./setup/memoryModel').mockModel('UploadedText'));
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
// 문서 출처는 실물을 그대로 부른다 — 단계마다 어느 실행자 값으로 만들었는지만 적어 둔다
jest.mock('../services/containerDocAccess', () => {
  const actual = jest.requireActual('../services/containerDocAccess');
  return {
    ...actual,
    createProjectDocSource: jest.fn(actual.createProjectDocSource),
    createSequenceDocSource: jest.fn(actual.createSequenceDocSource),
  };
});
// 첨부의 소유 확인만 대역이다 (받은 소유자 범위를 본다) — 나머지는 실제 것
jest.mock('../services/attachmentOwnership', () => ({
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
}));

const PipelineRun = require('../models/PipelineRun');
const Pipeline = require('../models/Pipeline');
const SequenceRun = require('../models/SequenceRun');
const Sequence = require('../models/Sequence');
const Workboard = require('../models/Workboard');
const Project = require('../models/Project');
const User = require('../models/User');
const UploadedText = require('../models/UploadedText');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const openAIChatService = require('../services/openAIChatService');
const queueService = require('../services/queueService');
const { createProjectDocSource, createSequenceDocSource } = require('../services/containerDocAccess');
const { findUnusableAttachments, ANY_OWNER } = require('../services/attachmentOwnership');
const { QUEUED_BLOCK_TEXT, RECHECK_CODE } = require('../services/recheckOnUse');
const { processPipelineRun, processSequenceRun } = require('../services/pipelineRunService');

const hex = (pair) => pair.repeat(12);
const RUNNER = hex('c3');           // 실행한 사람 — 실행 기록의 주인
const PROJECT_OWNER = hex('b2');    // 프로젝트의 주인 (실행한 사람이 아니다)
const BOARD_GROUP = hex('e6');      // 단계 판을 쓰는 그룹
const ENHANCER_GROUP = hex('e7');   // 늘려 쓰기 판만 쓰는 그룹 — 단계 판의 그룹과 따로 본다
const SHARE_GROUP = hex('e5');      // 프로젝트를 공유받은 그룹
const SEQUENCE_GROUP = hex('e8');   // 작업 절차의 공개 그룹
const OTHER_GROUP = hex('e9');
const BOARD = { text1: hex('a1'), text2: hex('a2'), image: hex('a3'), enhancer: hex('a4') };
const PROJECT = hex('f1');
const PIPELINE = hex('f5');
const SEQUENCE = hex('f6');
const RUN = hex('f7');
const STEP_ID = [hex('51'), hex('52')];
const OWNER_DOC = hex('d1');
const RUNNER_DOC = hex('d3');
const IMAGE_ID = hex('9a');
// 문서 본문에 넣는 표식 — 글 모델에 넘어갔는지 이것으로 본다. 프로젝트 주인의 문서와 실행한 사람 자신의 문서
const OWNER_CANARY = 'CANARY_PROJECT_OWNER_DOC';
const RUNNER_CANARY = 'CANARY_RUNNER_OWN_DOC';

// 실행 기록에 남는 말
const NO_BOARD_ACCESS = '작업판 접근 권한이 없습니다';
const NO_RUNNER = '실행한 계정을 지금 쓸 수 없어 실행을 멈췄습니다';
const PROJECT_REFUSAL = '프로젝트를 읽을 수 없어 실행을 멈췄습니다';
const SEQUENCE_REFUSAL = '작업 절차 접근 권한이 없습니다';
const SEQUENCE_GONE = '작업 절차가 삭제됨';
const NO_ENHANCER_ACCESS = 'AI 프롬프트 판 접근 권한이 없습니다';
const JOB_FAILED = '이미지 생성 실패';

const EVERY_GROUP = [BOARD_GROUP, ENHANCER_GROUP, SHARE_GROUP, SEQUENCE_GROUP];
const without = (group) => EVERY_GROUP.filter((id) => id !== group);

const textServer = () => ({ _id: hex('91'), isActive: true, serverType: 'OpenAI', serverUrl: 'https://example.com/v1', configuration: {} });
const imageServer = () => ({ _id: hex('92'), isActive: true, serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' });
const textBoard = (id, name, groups) => ({
  _id: id, name, outputFormat: 'text', isActive: true, allowedGroupIds: groups, additionalInputFields: [], serverId: textServer(), incrementUsage: jest.fn(),
});

// 단계 정의 — 글 단계에는 프로젝트 주인의 문서와 실행한 사람의 문서를 걸어 둔다 (파이프라인에서만 읽힌다)
const textStep = (workboardId, extra = {}) => ({ workboardId, inputs: {}, contextDocIds: [OWNER_DOC, RUNNER_DOC], ...extra });
const imageStep = (extra = {}) => ({ workboardId: BOARD.image, autoInject: true, inputs: {}, ...extra });
// 늘려 쓰는 단계 — 늘려 쓰는 글 모델 호출에도 단계에 걸어 둔 문서가 실린다
const enhanceStep = () => imageStep({
  contextDocIds: [OWNER_DOC],
  promptEnhance: { enabled: true, workboardId: BOARD.enhancer, inputs: {}, includeImages: false },
});
// 단계 구성 — 사례마다 새로 만든다
const twoText = () => [textStep(BOARD.text1), textStep(BOARD.text2)];
const textThenImage = () => [textStep(BOARD.text1), imageStep()];
const imageThenText = () => [imageStep(), textStep(BOARD.text2)];
// 작업 절차의 단계에는 프로젝트의 문서를 걸지 않는다 (작업 절차는 자기 문서를 따로 둔다)
const sequenceTwoText = () => [{ workboardId: BOARD.text1, inputs: {} }, { workboardId: BOARD.text2, inputs: {} }];
const sequenceTextThenImage = () => [{ workboardId: BOARD.text1, inputs: {} }, { workboardId: BOARD.image, inputs: {} }];

const runFields = (steps) => ({
  _id: RUN, userId: RUNNER, status: 'pending', initialPrompt: '고양이 한 마리',
  steps: steps.map((step) => ({ workboardId: step.workboardId, status: 'pending' })),
  markModified: jest.fn(), save: jest.fn(async () => undefined),
});
const pipelineOf = (steps, runExtra = {}) => {
  Pipeline.docs = [{ _id: PIPELINE, projectId: PROJECT, steps }];
  PipelineRun.docs = [{ ...runFields(steps), pipelineId: PIPELINE, projectId: PROJECT, ...runExtra }];
};
const sequenceOf = (steps) => {
  Sequence.docs = [{ _id: SEQUENCE, isActive: true, allowedGroupIds: [SEQUENCE_GROUP], steps: steps.map((step, at) => ({ _id: STEP_ID[at], ...step })) }];
  SequenceRun.docs = [{ ...runFields(steps), sequenceId: SEQUENCE }];
};
const pipelineRun = () => PipelineRun.docs[0];
const sequenceRun = () => SequenceRun.docs[0];

// 저장된 문서를 새 객체로 갈아 끼운다 (이 파일 머리말)
const swap = (Model, id, change) => { Model.docs = Model.docs.map((doc) => (doc._id === id ? { ...doc, ...change } : doc)); };
const remove = (Model, id) => { Model.docs = Model.docs.filter((doc) => doc._id !== id); };
const setRunner = (change) => swap(User, RUNNER, change);

// 메모리 모델의 원래 조회 — 조회를 감싸는 대역을 사례마다 다시 걸 때 쓴다
const userFindById = User.findById.getMockImplementation();
const projectFindById = Project.findById.getMockImplementation();
const sequenceFindById = Sequence.findById.getMockImplementation();

// 판정 파일이 실행 주인을 읽은 기록 — 읽을 때마다 그때까지의 글 모델 호출 수와 대기열 등록 수를 적는다.
// 주인 읽기는 계정 상태 칸까지 고르는 조회다 (작업 절차 머리의 읽기 · 태그를 푸는 곳의 읽기는 그 칸을 고르지 않아 세지 않는다)
const ownerReads = [];
const FINISHED_JOB = { _id: 'img-job1', status: 'completed', resultImages: [{ _id: IMAGE_ID }] };
const jobRead = (job) => ({ populate: () => ({ lean: async () => job }) });
const reply = (content) => ({ content, usage: {} });

let consoleSpies = [];
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  consoleSpies = ['log', 'warn', 'error'].map((method) => jest.spyOn(console, method).mockImplementation(() => {}));
  ownerReads.length = 0;

  const account = { isActive: true, approvalStatus: 'approved' };
  User.docs = [
    { _id: PROJECT_OWNER, isAdmin: false, groupIds: [BOARD_GROUP], ...account },
    { _id: RUNNER, isAdmin: false, groupIds: EVERY_GROUP, ...account },
  ];
  // 태그가 없는 프로젝트다 — 태그를 푸는 곳이 사용자를 읽지 않는다
  Project.docs = [{ _id: PROJECT, userId: PROJECT_OWNER, isPublic: false, allowedGroupIds: [SHARE_GROUP] }];
  UploadedText.docs = [
    { _id: OWNER_DOC, userId: PROJECT_OWNER, title: '주인의 설정', content: OWNER_CANARY, tags: [] },
    { _id: RUNNER_DOC, userId: RUNNER, title: '내 메모', content: RUNNER_CANARY, tags: [] },
  ];
  Workboard.docs = [
    textBoard(BOARD.text1, '글 판 하나', [BOARD_GROUP]),
    textBoard(BOARD.text2, '글 판 둘', [BOARD_GROUP]),
    textBoard(BOARD.enhancer, '늘려 쓰기 판', [ENHANCER_GROUP]),
    {
      _id: BOARD.image, name: '이미지 판', outputFormat: 'image', isActive: true, allowedGroupIds: [BOARD_GROUP],
      additionalInputFields: [{ name: 'prompt', type: 'string' }], serverId: imageServer(), incrementUsage: jest.fn(),
    },
  ];
  Pipeline.docs = [];
  PipelineRun.docs = [];
  Sequence.docs = [];
  SequenceRun.docs = [];

  // 한 번만 쓰는 대역(mockImplementationOnce)이 다음 사례로 넘어가지 않게 비우고 다시 건다
  User.findById.mockReset();
  User.findById.mockImplementation((id) => {
    const query = userFindById(id);
    const select = query.select;
    query.select = (fields) => {
      if (String(fields).split(' ').includes('approvalStatus')) {
        ownerReads.push({ id: String(id), modelCalls: openAIChatService.complete.mock.calls.length, queued: queueService.addImageGenerationJob.mock.calls.length });
      }
      return select(fields);
    };
    return query;
  });
  Project.findById.mockReset();
  Project.findById.mockImplementation(projectFindById);
  Sequence.findById.mockReset();
  Sequence.findById.mockImplementation(sequenceFindById);
  openAIChatService.complete.mockReset();
  openAIChatService.complete.mockImplementation(async () => reply('글 모델이 쓴 글'));
  queueService.addImageGenerationJob.mockReset();
  queueService.addImageGenerationJob.mockImplementation(async () => ({ _id: 'img-job1' }));
  ImageGenerationJob.findById.mockReset();
  ImageGenerationJob.findById.mockImplementation(() => jobRead(FINISHED_JOB));
  let conversations = 0;
  ConversationJob.create.mockImplementation(async (doc) => ({ ...doc, _id: `conv${++conversations}`, messages: [...doc.messages], save: jest.fn() }));
});
afterEach(() => {
  jest.useRealTimers();
  consoleSpies.forEach((spy) => spy.mockRestore());
});

// 워커 작업을 끝까지 돌린다. 이미지 단계는 생성 작업을 3초마다 다시 읽으므로 끝날 때까지 시계를 민다 (상한 20번)
async function finish(job) {
  let outcome = null;
  job.then(() => { outcome = { ok: true }; }, (error) => { outcome = { error }; });
  for (let turn = 0; turn < 20 && !outcome; turn += 1) await jest.advanceTimersByTimeAsync(3000);
  if (!outcome) throw new Error('워커 작업이 끝나지 않았다');
  if (outcome.error) throw outcome.error;
}
const runPipelineJob = () => finish(processPipelineRun({ data: { runId: RUN, fromStep: 0 } }));
const runSequenceJob = () => finish(processSequenceRun({ data: { runId: RUN, fromStep: 0 } }));

// 첫 글 모델 호출 안에서 사정을 바꾼다 — 그 호출은 그대로 끝난다
const duringFirstModelCall = (change) => openAIChatService.complete.mockImplementationOnce(async () => { change(); return reply('1단계가 쓴 글'); });
// 첫 생성 작업을 기다리는 동안(작업 문서를 다시 읽는 조회 안에서) 사정을 바꾼다 — 그 작업은 그대로 끝난다
const whileWaitingForFirstJob = (change) => ImageGenerationJob.findById.mockImplementationOnce(() => { change(); return jobRead(FINISHED_JOB); });
// 단계 판의 판정을 지난 뒤, 그 단계가 프로젝트를 읽는 조회 안에서 사정을 바꾼다
const duringFirstProjectRead = (change) => Project.findById.mockImplementationOnce((id) => { change(); return projectFindById(id); });

const statuses = (run) => run.steps.map((step) => step.status);
const modelCalls = () => openAIChatService.complete.mock.calls.length;
// 글 모델에 넘어간 메시지를 통째로 글로 — 표식이 어느 칸에 있든 잡힌다
const sentText = (call) => JSON.stringify(openAIChatService.complete.mock.calls[call][2]);
const docReads = () => UploadedText.find.mock.calls.length + UploadedText.findOne.mock.calls.length;
// 본문을 읽는 조회의 소유자 범위 (사유 분류용 조회는 소유자 조건이 없다)
const bodyReadOwners = () => [...UploadedText.find.mock.calls, ...UploadedText.findOne.mock.calls]
  .map(([filter]) => filter.userId).filter((owners) => owners !== undefined).map((owners) => owners.$in);
const judgmentLines = () => consoleSpies[0].mock.calls.map(([line]) => String(line)).filter((line) => line.includes('단계 직전의 판정'));
const failedAt = (run, at, message) => {
  expect(run.status).toBe('failed');
  expect(run.steps[at]).toMatchObject({ status: 'failed', error: { message } });
  expect(run.error).toEqual({ message: `단계 ${at + 1} 실패: ${message}` });
};

describe('단계 판의 접근 — 단계마다 저장된 실행 주인을 다시 읽어 판정한다', () => {
  const leaveBoardGroup = () => setRunner({ groupIds: without(BOARD_GROUP) });

  test('사정이 바뀌지 않으면 두 단계가 돌고, 주인은 단계마다 한 번씩 읽는다', async () => {
    pipelineOf(twoText());
    await runPipelineJob();
    expect(pipelineRun().status).toBe('completed');
    expect(statuses(pipelineRun())).toEqual(['completed', 'completed']);
    expect(modelCalls()).toBe(2);
    // 1단계의 읽기는 글 모델을 부르기 전, 2단계의 읽기는 1단계의 호출이 끝난 뒤다
    expect(ownerReads).toEqual([{ id: RUNNER, modelCalls: 0, queued: 0 }, { id: RUNNER, modelCalls: 1, queued: 0 }]);
    expect(judgmentLines()).toEqual([
      `[PipelineRun ${RUN}] step 0 단계 직전의 판정: ok`,
      `[PipelineRun ${RUN}] step 1 단계 직전의 판정: ok`,
    ]);
  });

  test.each([
    ['글 단계', twoText],
    ['이미지 단계', textThenImage],
  ])('1단계의 글 모델 호출 안에서 실행한 사람이 판의 접근 그룹에서 빠지면 2단계(%s)가 돌지 않는다', async (name, steps) => {
    pipelineOf(steps());
    duringFirstModelCall(leaveBoardGroup);
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    expect(pipelineRun().steps[0].output).toEqual({ type: 'text', value: '1단계가 쓴 글' });
    // 접근할 수 없는 판의 이름은 실행 기록에 남기지 않는다 (#1437)
    expect(pipelineRun().steps[1].error).toEqual({ message: NO_BOARD_ACCESS });
    failedAt(pipelineRun(), 1, NO_BOARD_ACCESS);
    // 2단계는 글 모델을 부르지 않았고 대화를 남기지 않았고 대기열에 넣지 않았다
    expect(modelCalls()).toBe(1);
    expect(ConversationJob.create).toHaveBeenCalledTimes(1);
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
    expect(ownerReads).toEqual([{ id: RUNNER, modelCalls: 0, queued: 0 }, { id: RUNNER, modelCalls: 1, queued: 0 }]);
    expect(judgmentLines()).toEqual([
      `[PipelineRun ${RUN}] step 0 단계 직전의 판정: ok`,
      `[PipelineRun ${RUN}] step 1 단계 직전의 판정: no_access`,
    ]);
  });

  test('1단계의 생성 작업을 기다리는 동안 빠지면, 넘긴 작업은 끝까지 기다리고 2단계가 돌지 않는다', async () => {
    pipelineOf(imageThenText());
    whileWaitingForFirstJob(leaveBoardGroup);
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    expect(pipelineRun().steps[0].output).toEqual({ type: 'image', imageIds: [IMAGE_ID] });
    failedAt(pipelineRun(), 1, NO_BOARD_ACCESS);
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(modelCalls()).toBe(0);
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(ownerReads).toEqual([{ id: RUNNER, modelCalls: 0, queued: 0 }, { id: RUNNER, modelCalls: 0, queued: 1 }]);
  });

  test('작업 절차의 실행도 같은 루프를 돈다 — 1단계 뒤에 판의 접근 그룹에서 빠지면 2단계가 돌지 않는다', async () => {
    sequenceOf(sequenceTwoText());
    duringFirstModelCall(leaveBoardGroup);
    await runSequenceJob();

    expect(statuses(sequenceRun())).toEqual(['completed', 'failed']);
    failedAt(sequenceRun(), 1, NO_BOARD_ACCESS);
    expect(modelCalls()).toBe(1);
    expect(ownerReads).toEqual([{ id: RUNNER, modelCalls: 0, queued: 0 }, { id: RUNNER, modelCalls: 1, queued: 0 }]);
  });
});

describe('계정 상태 — 지금 요청을 낼 수 없는 계정은 실행 주인으로 읽히지 않는다', () => {
  test.each([
    ['승인이 풀리면', () => setRunner({ approvalStatus: 'rejected' })],
    ['승인 대기로 돌아가면', () => setRunner({ approvalStatus: 'pending' })],
    ['계정이 꺼지면', () => setRunner({ isActive: false })],
    ['계정이 지워지면', () => remove(User, RUNNER)],
  ])('1단계가 도는 동안 %s 2단계는 판을 읽지 않고 멈춘다', async (name, change) => {
    pipelineOf(twoText());
    duringFirstModelCall(change);
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    failedAt(pipelineRun(), 1, NO_RUNNER);
    expect(modelCalls()).toBe(1);
    // 주인이 없으면 판을 읽지 않는다 — 읽은 판은 1단계의 판 하나다
    expect(Workboard.findById.mock.calls.map(([id]) => String(id))).toEqual([BOARD.text1]);
    expect(judgmentLines()[1]).toBe(`[PipelineRun ${RUN}] step 1 단계 직전의 판정: 계정을 쓸 수 없음`);
  });

  // 그룹은 그대로다 — 그룹만 보는 판정이라면 지난다
  test('승인이 풀린 계정은 관리자여도, 판의 접근 그룹에 들어 있어도 주인이 아니다', async () => {
    pipelineOf(twoText());
    duringFirstModelCall(() => setRunner({ isAdmin: true, approvalStatus: 'rejected' }));
    await runPipelineJob();
    failedAt(pipelineRun(), 1, NO_RUNNER);
    expect(modelCalls()).toBe(1);
  });
});

// 판정이 답을 내지 못한 경우 — 조회가 오류로 끝났다. 확인할 수 없으면 그 단계를 돌리지 않는다 (통과로 읽지 않는다)
describe('판정에 쓰는 조회가 실패했을 때 — 그 단계는 돌지 않는다', () => {
  // 다음 조회 한 번만 실패한다 — 2단계의 판정이 부르는 조회다
  const BROKEN = '조회가 실패했다';
  const broken = () => { throw new Error(BROKEN); };

  test('주인 조회가 실패하면 그 단계가 실패하고, 글 모델을 부르지 않고 판도 읽지 않는다', async () => {
    pipelineOf(twoText());
    duringFirstModelCall(() => User.findById.mockImplementationOnce(broken));
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    // 멈춘 까닭이 그 조회의 실패다 (다른 까닭으로 멈춘 것이 아니다)
    failedAt(pipelineRun(), 1, BROKEN);
    expect(modelCalls()).toBe(1);
    expect(Workboard.findById.mock.calls.map(([id]) => String(id))).toEqual([BOARD.text1]);
    expect(ConversationJob.create).toHaveBeenCalledTimes(1);
  });

  test('프로젝트 조회가 실패하면 그 단계가 실패하고, 글 모델을 부르지 않고 문서를 읽지 않는다', async () => {
    pipelineOf(twoText());
    const readsAfterFirstStep = { count: null };
    duringFirstModelCall(() => { readsAfterFirstStep.count = docReads(); Project.findById.mockImplementationOnce(broken); });
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    failedAt(pipelineRun(), 1, BROKEN);
    expect(modelCalls()).toBe(1);
    expect(docReads()).toBe(readsAfterFirstStep.count);
  });

  test('작업 절차 조회가 실패하면 그 단계가 실패하고 글 모델을 부르지 않는다', async () => {
    sequenceOf(sequenceTwoText());
    duringFirstModelCall(() => Sequence.findById.mockImplementationOnce(broken));
    await runSequenceJob();

    expect(statuses(sequenceRun())).toEqual(['completed', 'failed']);
    failedAt(sequenceRun(), 1, BROKEN);
    expect(modelCalls()).toBe(1);
  });
});

describe('파이프라인 — 단계마다 프로젝트를 다시 읽어 실행한 사람의 접근을 본다', () => {
  const revokeSharing = () => swap(Project, PROJECT, { allowedGroupIds: [] });
  const leaveShareGroup = () => setRunner({ groupIds: without(SHARE_GROUP) });
  const deleteProject = () => remove(Project, PROJECT);

  test('프로젝트를 읽을 수 있으면 두 단계 모두 주인이 걸어 둔 문서가 실린다 — 프로젝트는 단계마다 한 번 읽는다', async () => {
    pipelineOf(twoText());
    await runPipelineJob();
    expect(pipelineRun().status).toBe('completed');
    for (const call of [0, 1]) {
      expect(sentText(call)).toContain(OWNER_CANARY);
      expect(sentText(call)).toContain(RUNNER_CANARY);
    }
    expect(bodyReadOwners()).toEqual([[RUNNER, PROJECT_OWNER], [RUNNER, PROJECT_OWNER]]);
    expect(Project.findById.mock.calls.map(([id]) => String(id))).toEqual([PROJECT, PROJECT]);
  });

  test.each([
    ['프로젝트의 공유가 풀리면', revokeSharing],
    ['실행한 사람이 공유 그룹에서 빠지면', leaveShareGroup],
    ['프로젝트가 지워지면', deleteProject],
  ])('1단계가 도는 동안 %s 2단계가 돌지 않는다 — 프로젝트 주인의 문서를 읽지 않는다', async (name, change) => {
    pipelineOf(twoText());
    let readsAtChange = null;
    duringFirstModelCall(() => { readsAtChange = docReads(); change(); });
    await runPipelineJob();

    // 1단계는 판정했을 때의 범위로 돌았다 — 주인의 문서가 실렸다
    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    expect(sentText(0)).toContain(OWNER_CANARY);
    // 없는 프로젝트와 읽을 수 없는 프로젝트를 같은 말로 알린다
    failedAt(pipelineRun(), 1, PROJECT_REFUSAL);
    expect(modelCalls()).toBe(1);
    expect(ConversationJob.create).toHaveBeenCalledTimes(1);
    // 2단계는 문서를 읽는 조회를 하나도 하지 않았다 (실행한 사람 자신의 범위로도 읽지 않는다)
    expect(readsAtChange).toBe(1);
    expect(docReads()).toBe(readsAtChange);
    expect(bodyReadOwners()).toEqual([[RUNNER, PROJECT_OWNER]]);
  });

  test('프로젝트의 공유가 풀리면 이미지 단계도 대기열에 넣지 않는다', async () => {
    pipelineOf(textThenImage());
    duringFirstModelCall(revokeSharing);
    await runPipelineJob();
    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    failedAt(pipelineRun(), 1, PROJECT_REFUSAL);
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
    expect(findUnusableAttachments).not.toHaveBeenCalled();
  });

  test.each([
    ['프로젝트의 공유가 풀려 있으면', revokeSharing],
    ['실행한 사람이 공유 그룹에서 빠져 있으면', leaveShareGroup],
    ['프로젝트가 지워져 있으면', deleteProject],
  ])('대기열에서 꺼냈을 때 이미 %s 1단계부터 돌지 않는다', async (name, change) => {
    pipelineOf(twoText());
    change();
    await runPipelineJob();
    expect(statuses(pipelineRun())).toEqual(['failed', 'skipped']);
    failedAt(pipelineRun(), 0, PROJECT_REFUSAL);
    expect(modelCalls()).toBe(0);
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(docReads()).toBe(0);
  });

  // 실행 기록의 스키마는 프로젝트를 필수로 둔다 — 그 칸이 빈 기록을 루프가 어떻게 다루는지만 적어 둔다
  test('프로젝트가 적히지 않은 실행 기록은 프로젝트를 읽지 않고 돈다 — 문서는 실행한 사람의 범위로만 읽는다', async () => {
    pipelineOf(twoText(), { projectId: undefined });
    await runPipelineJob();
    expect(pipelineRun().status).toBe('completed');
    expect(statuses(pipelineRun())).toEqual(['completed', 'completed']);
    expect(Project.findById).not.toHaveBeenCalled();
    // 범위가 실행한 사람 한 명이면 자기 문서는 실리고 프로젝트 주인의 문서는 빠진다
    expect(bodyReadOwners()).toEqual([[RUNNER], [RUNNER]]);
    for (const call of [0, 1]) {
      expect(sentText(call)).toContain(RUNNER_CANARY);
      expect(sentText(call)).not.toContain(OWNER_CANARY);
    }
  });
});

describe('작업 절차 — 단계마다 절차를 다시 읽어 실행한 사람의 접근을 본다', () => {
  test('사정이 바뀌지 않으면 두 단계가 돈다 — 절차는 머리에서 한 번, 단계마다 한 번 읽는다', async () => {
    sequenceOf(sequenceTwoText());
    await runSequenceJob();
    expect(sequenceRun().status).toBe('completed');
    expect(statuses(sequenceRun())).toEqual(['completed', 'completed']);
    expect(modelCalls()).toBe(2);
    expect(Sequence.findById.mock.calls.map(([id]) => String(id))).toEqual([SEQUENCE, SEQUENCE, SEQUENCE]);
    expect(judgmentLines()).toEqual([
      `[SequenceRun ${RUN}] step 0 단계 직전의 판정: ok`,
      `[SequenceRun ${RUN}] step 1 단계 직전의 판정: ok`,
    ]);
  });

  test.each([
    ['절차가 꺼지면', () => swap(Sequence, SEQUENCE, { isActive: false }), SEQUENCE_REFUSAL],
    ['실행한 사람이 절차의 공개 그룹에서 빠지면', () => setRunner({ groupIds: without(SEQUENCE_GROUP) }), SEQUENCE_REFUSAL],
    ['절차의 공개 그룹이 바뀌면', () => swap(Sequence, SEQUENCE, { allowedGroupIds: [OTHER_GROUP] }), SEQUENCE_REFUSAL],
    ['절차가 지워지면', () => remove(Sequence, SEQUENCE), SEQUENCE_GONE],
  ])('1단계가 도는 동안 %s 2단계가 돌지 않는다', async (name, change, message) => {
    sequenceOf(sequenceTwoText());
    duringFirstModelCall(change);
    await runSequenceJob();

    expect(statuses(sequenceRun())).toEqual(['completed', 'failed']);
    expect(sequenceRun().steps[0].output).toEqual({ type: 'text', value: '1단계가 쓴 글' });
    failedAt(sequenceRun(), 1, message);
    expect(modelCalls()).toBe(1);
    expect(ConversationJob.create).toHaveBeenCalledTimes(1);
  });

  test('절차가 꺼지면 이미지 단계도 대기열에 넣지 않는다', async () => {
    sequenceOf(sequenceTextThenImage());
    duringFirstModelCall(() => swap(Sequence, SEQUENCE, { isActive: false }));
    await runSequenceJob();
    failedAt(sequenceRun(), 1, SEQUENCE_REFUSAL);
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });
});

describe('프롬프트를 늘려 쓰는 단계 — 늘려 쓰기 판은 그 자리에서 주인을 다시 읽어 판정한다', () => {
  const leaveEnhancerGroup = () => setRunner({ groupIds: without(ENHANCER_GROUP) });

  test('두 판을 모두 쓸 수 있으면 늘려 쓴 글로 생성한다 — 주인은 단계 판에 한 번, 늘려 쓰기 판에 한 번 읽는다', async () => {
    pipelineOf([enhanceStep()]);
    await runPipelineJob();
    expect(pipelineRun().status).toBe('completed');
    expect(modelCalls()).toBe(1);
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(queueService.addImageGenerationJob.mock.calls[0][2].prompt).toBe('글 모델이 쓴 글');
    expect(ownerReads).toEqual([{ id: RUNNER, modelCalls: 0, queued: 0 }, { id: RUNNER, modelCalls: 0, queued: 0 }]);
    // 늘려 쓰는 호출도 그 단계의 범위(실행한 사람 + 읽을 수 있는 프로젝트의 주인)로 문서를 읽는다
    expect(sentText(0)).toContain(OWNER_CANARY);
    expect(bodyReadOwners()).toEqual([[RUNNER, PROJECT_OWNER]]);
  });

  test('앞 단계가 도는 동안 늘려 쓰기 판의 접근 그룹에서 빠지면, 그 단계는 글 모델을 부르지 않고 멈춘다', async () => {
    pipelineOf([textStep(BOARD.text1), enhanceStep()]);
    duringFirstModelCall(leaveEnhancerGroup);
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    failedAt(pipelineRun(), 1, NO_ENHANCER_ACCESS);
    // 글 모델 호출은 1단계의 것 하나다
    expect(modelCalls()).toBe(1);
    expect(pipelineRun().steps[1].conversationJobId).toBeUndefined();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 단계 판을 판정할 때 읽은 주인 값을 늘려 쓰기 판에 다시 쓰지 않는다
  test('단계 판의 판정을 지난 뒤에 빠져도 늘려 쓰기 판에서 막힌다', async () => {
    pipelineOf([enhanceStep()]);
    duringFirstProjectRead(leaveEnhancerGroup);
    await runPipelineJob();

    expect(statuses(pipelineRun())).toEqual(['failed']);
    failedAt(pipelineRun(), 0, NO_ENHANCER_ACCESS);
    expect(modelCalls()).toBe(0);
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
    expect(ownerReads).toHaveLength(2);
  });
});

describe('실행한 사람이 관리자일 때', () => {
  beforeEach(() => {
    setRunner({ isAdmin: true, groupIds: [] });
    // 공유하지 않은 프로젝트 — 관리자는 주인이 아니어도 읽는다
    swap(Project, PROJECT, { allowedGroupIds: [] });
  });

  test('프로젝트의 주인이 아니고 어느 그룹에도 들지 않아도 두 단계가 돈다', async () => {
    pipelineOf(twoText());
    await runPipelineJob();
    expect(pipelineRun().status).toBe('completed');
    expect(statuses(pipelineRun())).toEqual(['completed', 'completed']);
    expect(modelCalls()).toBe(2);
    expect(sentText(1)).toContain(OWNER_CANARY);
  });

  // 활성 · 서버 조건은 관리자에게도 같다 (판은 #1452 전에도 단계마다 다시 읽었다 — 저장된 주인으로 판정하는 길에서도 같은지 본다)
  test.each([
    ['판이 꺼지면', { isActive: false }, '작업판이 비활성: 글 판 둘'],
    ['판의 서버가 꺼지면', { serverId: { ...textServer(), isActive: false } }, '작업판의 서버가 비활성: 글 판 둘'],
  ])('1단계가 도는 동안 2단계의 %s 관리자의 실행도 그 단계에서 멈춘다', async (name, change, message) => {
    pipelineOf(twoText());
    duringFirstModelCall(() => swap(Workboard, BOARD.text2, change));
    await runPipelineJob();
    expect(statuses(pipelineRun())).toEqual(['completed', 'failed']);
    failedAt(pipelineRun(), 1, message);
    expect(modelCalls()).toBe(1);
  });
});

// 단계 실행이 받는 실행자는 그 단계의 판정이 읽은 값이다 — 앞 단계에서 읽은 값도, 머리에서 읽어 둔 값도 아니다.
// 그 값이 밖으로 드러나는 두 자리로 본다: 생성 단계가 대기열 입구에 넘기는 첨부의 허용 소유자, 문서 출처를 만들 때의 주체.
// (글 단계와 늘려 쓰기가 그 단계의 범위를 받는 것은 위의 문서 표식 사례들이 본다)
describe('단계 실행이 받는 실행자 — 그 단계에서 읽은 값이다', () => {
  const handedOptions = () => {
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    return queueService.addImageGenerationJob.mock.calls[0][3];
  };
  const projectViewers = () => createProjectDocSource.mock.calls.map(([scope]) => scope.viewer);

  test('1단계가 도는 동안 관리자가 되면, 2단계의 첨부는 소유자를 가리지 않는다', async () => {
    pipelineOf(textThenImage());
    duringFirstModelCall(() => setRunner({ isAdmin: true, groupIds: [] }));
    await runPipelineJob();

    expect(pipelineRun().status).toBe('completed');
    expect(handedOptions()).toEqual({ attachmentOwnerIds: ANY_OWNER });
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(projectViewers()).toEqual([
      { _id: RUNNER, isAdmin: false, groupIds: EVERY_GROUP },
      { _id: RUNNER, isAdmin: true, groupIds: [] },
    ]);
  });

  test('1단계가 도는 동안 관리자가 아니게 되면, 2단계의 첨부는 실행한 사람과 프로젝트 주인의 것만 받는다', async () => {
    setRunner({ isAdmin: true, groupIds: [] });
    pipelineOf(textThenImage());
    duringFirstModelCall(() => setRunner({ isAdmin: false, groupIds: [BOARD_GROUP, SHARE_GROUP] }));
    await runPipelineJob();

    expect(pipelineRun().status).toBe('completed');
    expect(handedOptions()).toEqual({ attachmentOwnerIds: [RUNNER, PROJECT_OWNER] });
    expect(findUnusableAttachments).toHaveBeenCalledTimes(1);
    expect(findUnusableAttachments.mock.calls[0][0].ownerIds).toEqual([RUNNER, PROJECT_OWNER]);
    expect(projectViewers()).toEqual([
      { _id: RUNNER, isAdmin: true, groupIds: [] },
      { _id: RUNNER, isAdmin: false, groupIds: [BOARD_GROUP, SHARE_GROUP] },
    ]);
  });

  test('작업 절차 — 1단계가 도는 동안 관리자가 되면, 2단계의 첨부는 소유자를 가리지 않는다', async () => {
    sequenceOf(sequenceTextThenImage());
    duringFirstModelCall(() => setRunner({ isAdmin: true, groupIds: [] }));
    await runSequenceJob();

    expect(sequenceRun().status).toBe('completed');
    expect(handedOptions()).toEqual({ sequenceRunId: RUN, attachmentOwnerIds: ANY_OWNER });
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(createSequenceDocSource.mock.calls.map(([scope]) => scope.viewer)).toEqual([
      { _id: RUNNER, isAdmin: false, groupIds: EVERY_GROUP },
      { _id: RUNNER, isAdmin: true, groupIds: [] },
    ]);
  });

  test('작업 절차 — 관리자가 아닌 실행의 첨부는 실행한 사람의 것만 받는다. 그룹이 바뀌면 2단계의 주체도 바뀐 값이다', async () => {
    sequenceOf(sequenceTextThenImage());
    duringFirstModelCall(() => setRunner({ groupIds: [BOARD_GROUP, SEQUENCE_GROUP] }));
    await runSequenceJob();

    expect(sequenceRun().status).toBe('completed');
    expect(handedOptions()).toEqual({ sequenceRunId: RUN, attachmentOwnerIds: [RUNNER] });
    expect(createSequenceDocSource.mock.calls.map(([scope]) => scope.viewer)).toEqual([
      { _id: RUNNER, isAdmin: false, groupIds: EVERY_GROUP },
      { _id: RUNNER, isAdmin: false, groupIds: [BOARD_GROUP, SEQUENCE_GROUP] },
    ]);
  });
});

// 단계의 생성 작업이 실패하면 단계의 사유는 고정된 글이다. 옮기는 것은 하나다 — 워커가 꺼낸 뒤의 판정에서 멈추며 남긴 안내
// (services/recheckOnUse 의 코드와 글이 둘 다 맞을 때). 외부 서버가 돌려준 글 같은 그 밖의 사유는 실행 기록으로 옮기지 않는다
describe('단계의 생성 작업이 실패했을 때 실행 기록에 남는 사유', () => {
  const failJobWith = (fields) => ImageGenerationJob.findById.mockImplementation(() => jobRead({ _id: 'img-job1', status: 'failed', ...fields }));
  const runImageStepOnce = async () => {
    pipelineOf([imageStep()]);
    await runPipelineJob();
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    return pipelineRun();
  };

  test.each(Object.entries(QUEUED_BLOCK_TEXT))('워커가 판정(%s)에서 멈춘 작업이면 그 안내가 단계의 사유다', async (block, guide) => {
    failJobWith({ error: { code: RECHECK_CODE, message: guide } });
    const run = await runImageStepOnce();
    failedAt(run, 0, guide);
    expect(run.steps[0].error).toEqual({ message: guide });
  });

  test.each([
    ['코드가 다른 실패 (글은 안내와 같다)', { error: { code: 'COMFYUI_ERROR', message: QUEUED_BLOCK_TEXT.no_access } }],
    ['코드가 없는 실패 (글은 안내와 같다)', { error: { message: QUEUED_BLOCK_TEXT.inactive } }],
    ['코드는 맞지만 글이 안내의 표에 없는 실패', { error: { code: RECHECK_CODE, message: '외부 서버가 돌려준 글' } }],
    ['코드도 글도 다른 실패', { error: { code: 'COMFYUI_ERROR', message: '외부 서버가 돌려준 글' } }],
    ['사유가 적히지 않은 실패', {}],
    ['사유가 다른 칸에 적힌 실패', { errorMessage: '외부 서버가 돌려준 글' }],
  ])('%s — 단계의 사유는 고정된 글 그대로다', async (name, fields) => {
    failJobWith(fields);
    const run = await runImageStepOnce();
    failedAt(run, 0, JOB_FAILED);
    expect(run.steps[0].error).toEqual({ message: JOB_FAILED });
  });
});
