/**
 * 파이프라인 · 작업 절차의 단계가 만드는 문서에 달리는 프로젝트 태그 (#923 · #1428) — 실제 실행 루프(pipelineRunService)를 돌린다.
 *
 * 단계가 만드는 문서는 둘이다: 글 단계 · AI 프롬프트 늘려 쓰기가 남기는 대화, 그리고 이미지 · 영상 단계의 생성 작업.
 * 결과가 귀속되는 프로젝트(실행 요청의 targetProjectId 가 있으면 그쪽, 없으면 파이프라인의 프로젝트)의 태그는
 * **실행한 사람이 달 수 있는 태그일 때만** 달린다. 판정은 다른 자리와 같은 곳이 한다 (services/tagAccess).
 *
 *   - 대화: 여기서 저장되는 값을 본다
 *   - 생성 작업: 대기열 입구(addImageGenerationJob)에 넘기는 값을 본다. 단계는 단계의 태그 뒤에 프로젝트의 태그를 붙여 넘길 뿐,
 *     원소의 꼴 · 겹치는지 · 달 수 있는지를 보지 않는다. 저장되는 값은 입구가 작업 주인 기준으로 풀어 정한다 (queueTagAccess.test.js)
 *
 * 사용자 · 프로젝트 · 태그는 조회 조건을 평가하는 메모리 모델이고, 프로젝트를 읽을 수 있는지는 실제 규칙(middleware/auth)이 정한다.
 *
 * **파이프라인의 프로젝트(실행 기록의 projectId)를 실행한 사람이 읽을 수 없으면 단계가 돌지 않는다 (#1452)** — 단계 직전마다
 * 다시 본다. 그런 실행은 대화도 생성 작업도 남기지 않으므로 태그를 따질 문서가 없다. "달 수 없는 태그"가 문서에 닿는 길은
 * 결과를 귀속하는 프로젝트(targetProjectId)다: 그 프로젝트는 실행을 만들 때 한 번 확인하고, 태그는 쓸 때마다 다시 푼다.
 * 단계 사이에 사정이 바뀌는 경우는 runRecheckBetweenSteps.test.js 가 본다.
 *
 * 같은 실행 루프와 대역으로, 이미지 단계가 입구에 넘기는 입력에서 없어진 입력(작업 입력 최상위의 참조 이미지, #1422)을 다루는 것도 여기서 본다.
 */
jest.mock('bull', () => jest.fn());
jest.mock('../models/PipelineRun', () => ({ findById: jest.fn() }));
jest.mock('../models/Pipeline', () => ({ findById: jest.fn() }));
jest.mock('../models/SequenceRun', () => ({ findById: jest.fn() }));
jest.mock('../models/Sequence', () => ({ findById: jest.fn() }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ create: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn() }));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
jest.mock('../services/openAIChatService', () => ({ complete: jest.fn() }));
jest.mock('../services/geminiService', () => ({ complete: jest.fn() }));
jest.mock('../services/queueService', () => ({ addImageGenerationJob: jest.fn() }));
jest.mock('../services/promptGuideService', () => ({ loadGuidesForWorkboard: jest.fn(async () => []) }));
jest.mock('../utils/secretCrypto', () => ({ decryptSecret: (v) => v }));
jest.mock('../utils/customFieldHelpers', () => {
  const { FIELD_ROLES } = jest.requireActual('../constants/fieldRoles');
  return { getFieldValueByRole: (wb, input, role) => (role === FIELD_ROLES.MODEL ? 'gpt-test' : undefined) };
});
// 문서를 읽는 쪽만 흉내 낸다 (여기서 보지 않는다) — 나머지는 실제 것
jest.mock('../services/containerDocAccess', () => {
  const source = () => ({
    loadSystemPrompt: jest.fn(async () => null),
    loadContext: jest.fn(async () => []),
    loadVisionImages: jest.fn(async () => []),
    attachmentOwnerIds: jest.fn(() => []),
  });
  return {
    ...jest.requireActual('../services/containerDocAccess'),
    createSequenceDocSource: jest.fn(source),
    createProjectDocSource: jest.fn(source),
  };
});
jest.mock('../services/attachmentOwnership', () => ({
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
}));

const mongoose = require('mongoose');
const PipelineRun = require('../models/PipelineRun');
const Pipeline = require('../models/Pipeline');
const SequenceRun = require('../models/SequenceRun');
const Sequence = require('../models/Sequence');
const Workboard = require('../models/Workboard');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const User = require('../models/User');
const openAIChatService = require('../services/openAIChatService');
const queueService = require('../services/queueService');
const { processPipelineRun, processSequenceRun } = require('../services/pipelineRunService');
const { usableTagIdsForUserId } = require('../services/tagAccess');
const { RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');

const hex = (pair) => pair.repeat(12);
const oid = (pair) => new mongoose.Types.ObjectId(hex(pair));
const WB_TEXT = hex('a1');
const WB_IMAGE = hex('a2');
const OWNER = hex('b2');        // 프로젝트 주인
const READER = hex('c3');       // 공유 그룹의 독자
const OUTSIDER = hex('c4');     // 공유받지 않은 사용자
const ADMIN = hex('d4');
const GONE_USER = hex('d9');
const GROUP = hex('e5');        // 프로젝트를 공유받은 그룹
const BOARD_GROUP = hex('e6');  // 작업판을 쓸 수 있는 그룹 — 실행하는 사람은 모두 여기 든다 (프로젝트 공유와 따로 본다)

// untagged — 공유 그룹이 읽을 수 있고 태그가 없는 프로젝트
const P = { shared: hex('f1'), priv: hex('f2'), pub: hex('f3'), target: hex('f4'), untagged: hex('f6'), gone: hex('f9') };
// 단계 직전에 프로젝트를 읽을 수 없을 때 실행 기록에 남는 말 (#1452)
const PROJECT_REFUSAL = '프로젝트를 읽을 수 없어 실행을 멈췄습니다';
const T = { shared: hex('0a'), priv: hex('0b'), pub: hex('0c'), target: hex('0d'), readerOwn: hex('0e') };

const strings = (list) => {
  expect(Array.isArray(list)).toBe(true);
  return list.map(String);
};

function workboardDoc(id) {
  const base = id === WB_TEXT
    ? {
      _id: WB_TEXT, name: '글 판', outputFormat: 'text', allowedGroupIds: [BOARD_GROUP], additionalInputFields: [],
      serverId: { isActive: true, serverType: 'OpenAI', serverUrl: 'http://llm', configuration: {} },
    }
    : { _id: WB_IMAGE, name: '이미지 판', outputFormat: 'image', allowedGroupIds: [BOARD_GROUP], serverId: { isActive: true, serverType: 'ComfyUI' }, additionalInputFields: [{ name: 'prompt', type: 'string' }] };
  return { ...base, isActive: true, incrementUsage: jest.fn() };
}

// 작업 절차 조회 — 머리는 문서로, 단계 직전에는 `.select(…).lean()` 으로 읽는다 (#1452)
const mockSequence = (doc) => Sequence.findById.mockImplementation(() => ({
  then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
  select: () => ({ lean: async () => doc }),
}));

function fakeRun(fields) {
  return {
    _id: 'run1',
    initialPrompt: '고양이 한 마리',
    status: 'pending',
    markModified: jest.fn(),
    save: jest.fn(async () => undefined),
    ...fields,
    steps: fields.steps.map((workboardId) => ({ workboardId, status: 'pending' })),
  };
}

async function runPipeline({ userId, projectId, targetProjectId, steps, stepInputs = {}, promptEnhance }) {
  const run = fakeRun({ userId, pipelineId: 'pl1', projectId, targetProjectId, steps });
  PipelineRun.findById.mockResolvedValue(run);
  Pipeline.findById.mockResolvedValue({
    steps: steps.map((workboardId) => ({
      workboardId, autoInject: true,
      ...(workboardId === WB_IMAGE ? { inputs: stepInputs, ...(promptEnhance ? { promptEnhance } : {}) } : { inputs: {} }),
    })),
  });
  jest.useFakeTimers();
  const done = processPipelineRun({ data: { runId: 'run1' } });
  await jest.advanceTimersByTimeAsync(3000);   // 이미지 단계는 작업이 끝나기를 기다린다
  await done;
  return run;
}

let consoleSpies = [];
beforeEach(() => {
  jest.clearAllMocks();
  consoleSpies = ['log', 'warn', 'error'].map((method) => jest.spyOn(console, method).mockImplementation(() => {}));
  // 사용자 · 그룹 · 프로젝트의 식별자는 실제 조회가 돌려주는 꼴(ObjectId)로 둔다.
  // 단계 직전의 판정은 켜져 있고 승인된 계정만 실행 주인으로 읽는다 (#1452)
  const account = { isActive: true, approvalStatus: 'approved' };
  User.docs = [
    { _id: OWNER, isAdmin: false, groupIds: [oid('e6')], ...account },
    { _id: READER, isAdmin: false, groupIds: [oid('e6'), oid('e5')], ...account },
    { _id: OUTSIDER, isAdmin: false, groupIds: [oid('e6')], ...account },
    { _id: ADMIN, isAdmin: true, groupIds: [], ...account },
  ];
  Tag.docs = [
    { _id: T.shared, userId: OWNER, isProjectTag: true },
    { _id: T.priv, userId: OWNER, isProjectTag: true },
    { _id: T.pub, userId: OWNER, isProjectTag: true },
    { _id: T.target, userId: OWNER, isProjectTag: true },
    { _id: T.readerOwn, userId: READER },
  ];
  Project.docs = [
    { _id: P.shared, userId: oid('b2'), tagId: oid('0a'), isPublic: false, allowedGroupIds: [oid('e5')] },
    { _id: P.priv, userId: oid('b2'), tagId: oid('0b'), isPublic: false, allowedGroupIds: [] },
    { _id: P.pub, userId: oid('b2'), tagId: oid('0c'), isPublic: true, allowedGroupIds: [] },
    { _id: P.target, userId: oid('b2'), tagId: oid('0d'), isPublic: false, allowedGroupIds: [oid('e5')] },
    { _id: P.untagged, userId: oid('b2'), isPublic: false, allowedGroupIds: [oid('e5')] },
  ];
  Workboard.findById.mockImplementation((id) => {
    const wb = [WB_TEXT, WB_IMAGE].includes(String(id)) ? workboardDoc(String(id)) : null;
    return { populate: async () => wb, lean: async () => wb, then: (resolve, reject) => Promise.resolve(wb).then(resolve, reject) };
  });
  ConversationJob.create.mockImplementation(async (doc) => ({ ...doc, _id: 'conv1', messages: [...doc.messages], save: jest.fn() }));
  openAIChatService.complete.mockResolvedValue({ content: '생성된 프롬프트', usage: {} });
  queueService.addImageGenerationJob.mockResolvedValue({ _id: 'img-job1' });
  ImageGenerationJob.findById.mockReturnValue({ populate: () => ({ lean: async () => ({ _id: 'img-job1', status: 'completed', resultImages: [{ _id: 'img1' }] }) }) });
});
afterEach(() => {
  jest.useRealTimers();
  consoleSpies.forEach((spy) => spy.mockRestore());
});

const conversationTags = () => {
  expect(ConversationJob.create).toHaveBeenCalledTimes(1);
  return strings(ConversationJob.create.mock.calls[0][0].tags);
};
const tagAccessLines = () => consoleSpies[0].mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[tagAccess]'));

describe('글 단계가 남기는 대화 — 실행한 사람이 달 수 있을 때만 프로젝트 태그가 달린다', () => {
  test.each([
    ['프로젝트 주인이 실행 (공유하지 않은 프로젝트)', OWNER, P.priv, [T.priv]],
    ['공유 그룹의 독자가 실행', READER, P.shared, [T.shared]],
    ['공개 프로젝트 — 누가 실행하든', OUTSIDER, P.pub, [T.pub]],
    ['관리자가 실행 (프로젝트를 다 읽는다)', ADMIN, P.priv, [T.priv]],
  ])('%s', async (name, userId, projectId, expected) => {
    const run = await runPipeline({ userId, projectId, steps: [WB_TEXT] });
    expect(run.status).toBe('completed');
    expect(conversationTags()).toEqual(expected);
  });

  // #1452 전에는 이 실행들이 끝까지 돌고 대화에 태그만 달리지 않았다. 이제 단계 직전의 판정에서 멈춘다 —
  // 글 모델을 부르지 않고, 대화를 남기지 않고, 태그를 푸는 곳까지 가지 않는다
  test.each([
    ['공유받지 않은 사람의 실행 (공유 그룹 프로젝트)', OUTSIDER, P.shared],
    ['공유받지 않은 사람의 실행 (공유하지 않은 프로젝트)', READER, P.priv],
    ['지워진 프로젝트', OWNER, P.gone],
  ])('%s — 단계가 돌지 않는다. 대화가 남지 않아 달릴 태그도 없다', async (name, userId, projectId) => {
    const run = await runPipeline({ userId, projectId, steps: [WB_TEXT] });
    expect(run.status).toBe('failed');
    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: PROJECT_REFUSAL } });
    expect(openAIChatService.complete).not.toHaveBeenCalled();
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(tagAccessLines()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('결과를 다른 프로젝트에 귀속하면(targetProjectId) 그 프로젝트의 태그다 — 파이프라인의 프로젝트 태그가 아니다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.target, steps: [WB_TEXT] });
    expect(conversationTags()).toEqual([T.target]);
  });

  test('귀속할 프로젝트를 읽을 수 없으면 태그가 달리지 않는다 — 파이프라인의 프로젝트 태그로 돌아가지도 않는다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.priv, steps: [WB_TEXT] });
    expect(conversationTags()).toEqual([]);
  });

  test('프로젝트가 가리키는 태그 문서가 없으면 달리지 않는다 — 대화의 프로젝트는 그대로다', async () => {
    Tag.docs = Tag.docs.filter((tag) => tag._id !== T.shared);
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_TEXT] });
    expect(run.status).toBe('completed');
    expect(conversationTags()).toEqual([]);
    expect(String(ConversationJob.create.mock.calls[0][0].projectId)).toBe(P.shared);
  });

  // 판정은 다른 자리와 같다: 실행한 사람의 태그면 달린다 (자기 문서에 스스로 달 수 있는 태그다).
  // 프로젝트의 태그는 프로젝트 주인의 것으로 만들어지므로 정상 자료에서는 "읽을 수 있는 프로젝트의 태그"와 갈리지 않는다
  test('프로젝트의 태그가 실행한 사람의 태그면, 그 프로젝트를 읽을 수 없어도 달린다', async () => {
    Tag.docs.find((tag) => tag._id === T.priv).userId = READER;
    await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.priv, steps: [WB_TEXT] });
    expect(conversationTags()).toEqual([T.priv]);
  });

  // 태그는 대화 주인 기준으로 푼다 — 그 주인은 실행한 사람이다. 프로젝트의 주인 · 귀속되는 프로젝트의 주인으로 바뀌지 않는다
  test.each([
    ['공유 그룹의 독자', READER, P.shared, undefined],
    ['결과를 다른 프로젝트에 귀속하는 독자', READER, P.shared, P.target],
    ['관리자', ADMIN, P.priv, undefined],
  ])('대화의 주인은 실행한 사람이다 — %s', async (name, userId, projectId, targetProjectId) => {
    await runPipeline({ userId, projectId, targetProjectId, steps: [WB_TEXT] });
    expect(ConversationJob.create).toHaveBeenCalledTimes(1);
    expect(String(ConversationJob.create.mock.calls[0][0].userId)).toBe(userId);
    expect(String(ConversationJob.create.mock.calls[0][0].userId)).not.toBe(OWNER);
  });

  test('달리는 값은 푸는 곳이 돌려준 값이다 — 프로젝트에서 읽은 값을 그대로 쓰지 않는다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_TEXT] });
    // 프로젝트 문서의 tagId 는 ObjectId 이고 푸는 곳이 돌려주는 값은 글자다
    expect(ConversationJob.create.mock.calls[0][0].tags).toStrictEqual([T.shared]);
    expect(tagAccessLines()).toEqual(['[tagAccess] pipeline conversation project tag: asked=1 usable=1 dropped=0 droppedIds=']);
  });

  // 달 수 없는 태그가 대화까지 오는 길은 결과를 귀속하는 프로젝트다 (파이프라인의 프로젝트를 읽을 수 없는 실행은 단계가 돌지 않는다, #1452).
  // 태그가 없는 프로젝트의 실행은 풀 것이 없어 푸는 곳을 지나지 않는다
  test('달 수 없으면 걸러진 수가 로그에 남는다. 프로젝트에 태그가 없으면 푸는 곳을 지나지 않는다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.priv, steps: [WB_TEXT] });
    expect(conversationTags()).toEqual([]);
    expect(tagAccessLines()).toEqual([`[tagAccess] pipeline conversation project tag: asked=1 usable=0 dropped=1 droppedIds=${T.priv}`]);
    jest.clearAllMocks();
    const run = await runPipeline({ userId: READER, projectId: P.untagged, steps: [WB_TEXT] });
    expect(run.status).toBe('completed');
    expect(conversationTags()).toEqual([]);
    expect(String(ConversationJob.create.mock.calls[0][0].projectId)).toBe(P.untagged);
    expect(tagAccessLines()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('프로젝트가 없는 실행(작업 절차)은 태그가 없다', async () => {
    const run = fakeRun({ userId: READER, sequenceId: 'seq1', steps: [WB_TEXT] });
    SequenceRun.findById.mockResolvedValue(run);
    mockSequence({ _id: 'seq1', isActive: true, allowedGroupIds: [BOARD_GROUP], steps: [{ workboardId: WB_TEXT, inputs: {} }] });
    await processSequenceRun({ data: { runId: 'run1' } });
    expect(run.status).toBe('completed');
    expect(conversationTags()).toEqual([]);
  });

  test('작업 절차의 결과를 프로젝트에 귀속하면 그 프로젝트의 태그다 — 읽을 수 있을 때만', async () => {
    const start = async (targetProjectId) => {
      jest.clearAllMocks();
      const run = fakeRun({ userId: READER, sequenceId: 'seq1', targetProjectId, steps: [WB_TEXT] });
      SequenceRun.findById.mockResolvedValue(run);
      mockSequence({ _id: 'seq1', isActive: true, allowedGroupIds: [BOARD_GROUP], steps: [{ workboardId: WB_TEXT, inputs: {} }] });
      await processSequenceRun({ data: { runId: 'run1' } });
      return conversationTags();
    };
    expect(await start(P.target)).toEqual([T.target]);
    expect(await start(P.priv)).toEqual([]);
  });
});

describe('이미지 단계가 대기열 입구에 넘기는 태그 — 단계의 태그 뒤에 결과가 귀속되는 프로젝트의 태그를 붙인다', () => {
  const handed = () => {
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    return queueService.addImageGenerationJob.mock.calls[0][2].tags;
  };
  const handedTags = () => strings(handed());

  test('공유 그룹의 독자가 실행하면 프로젝트 태그가 들어간다', async () => {
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE] });
    expect(run.status).toBe('completed');
    expect(handedTags()).toEqual([T.shared]);
  });

  test('단계에 적힌 태그 뒤에 붙는다. 이미 들어 있어도 가리지 않고 붙인다 — 겹치는 것은 입구가 부르는 푸는 곳에서 하나가 된다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { tags: [T.readerOwn] } });
    expect(handedTags()).toEqual([T.readerOwn, T.shared]);
    jest.clearAllMocks();
    await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { tags: [T.shared, T.readerOwn] } });
    expect(handedTags()).toEqual([T.shared, T.readerOwn, T.shared]);
    // 입구가 부르는 함수 (queueService 의 입구는 이 파일에서 흉내다 — 입구가 그 함수를 부르는 것은 queueTagAccess.test.js 가 본다)
    expect(await usableTagIdsForUserId(READER, handed(), 'test')).toEqual([T.shared, T.readerOwn]);
  });

  // 단계가 원소를 들여다보면 판정하는 곳이 둘이 된다. 식별자 글자가 아닌 원소가 섞여 있어도 손대지 않고 넘긴다 — 꼴이 틀린 원소로
  // 작업을 받지 않는 것도 입구의 일이다
  test('원소의 꼴은 단계가 보지 않는다 — ObjectId · 태그 문서 · 빈 원소 · 꼴이 틀린 값도 온 그대로, 온 순서대로 넘어간다', async () => {
    const stepTags = [oid('0e'), { _id: T.shared, name: '프로젝트' }, null, 'not-an-id', Object.create(null)];
    // 원소의 내용을 미리 적어 둔다 — 넘어간 원소가 같은 객체라는 것만으로는 그 사이에 내용이 고쳐진 것을 알 수 없다
    const contents = () => stepTags.map((element) => JSON.stringify(element));
    const before = contents();
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { tags: stepTags } });
    expect(run.status).toBe('completed');
    expect(handed()).toHaveLength(6);
    stepTags.forEach((element, at) => expect(handed()[at]).toBe(element));
    expect(contents()).toEqual(before);
    expect(before[1]).toBe(JSON.stringify({ _id: T.shared, name: '프로젝트' }));
    expect(String(handed()[5])).toBe(T.shared);
    // 넘기는 목록은 새 목록이다 — 정의에서 읽은 단계의 목록을 고치지 않는다
    expect(handed()).not.toBe(stepTags);
    expect(stepTags).toHaveLength(5);
  });

  test('공개 프로젝트의 태그도, 결과를 귀속하는 프로젝트가 공개 프로젝트일 때도 같다', async () => {
    await runPipeline({ userId: OUTSIDER, projectId: P.pub, steps: [WB_IMAGE] });
    expect(handedTags()).toEqual([T.pub]);
    jest.clearAllMocks();
    await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.pub, steps: [WB_IMAGE], stepInputs: { tags: [T.readerOwn] } });
    expect(handedTags()).toEqual([T.readerOwn, T.pub]);
  });

  // 단계는 달 수 있는 태그인지 가리지 않는다 — 판정하는 곳을 둘로 두지 않는다. 넘긴 목록은 입구가 작업 주인 기준으로 전부 푼다
  // (입구가 거르는 것은 queueTagAccess.test.js, 작업을 만드는 길이 모두 입구를 지나는 것은 requestIdsGuard.test.js 가 본다)
  test('실행한 사람이 읽을 수 없는 프로젝트의 태그도 입구에는 넘어간다 — 단계는 푸는 곳을 부르지 않는다', async () => {
    const run = await runPipeline({ userId: READER, projectId: P.shared, targetProjectId: P.priv, steps: [WB_IMAGE], stepInputs: { tags: [T.readerOwn] } });
    expect(run.status).toBe('completed');
    expect(handedTags()).toEqual([T.readerOwn, T.priv]);
    expect(tagAccessLines()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('단계에 적힌 태그가 목록이 아니면 프로젝트 태그만 넘어간다. 프로젝트의 태그가 없으면 단계의 태그만 넘어간다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { tags: T.readerOwn } });
    expect(handedTags()).toEqual([T.shared]);
    jest.clearAllMocks();
    await runPipeline({ userId: READER, projectId: P.untagged, steps: [WB_IMAGE], stepInputs: { tags: [T.readerOwn] } });
    expect(handedTags()).toEqual([T.readerOwn]);
    jest.clearAllMocks();
    await runPipeline({ userId: READER, projectId: P.untagged, steps: [WB_IMAGE] });
    expect(handedTags()).toEqual([]);
  });

  // #1452 전에는 지워진 프로젝트의 실행도 단계의 태그만 들고 입구까지 갔다. 이제 단계 직전의 판정에서 멈춘다
  test.each([
    ['지워진 프로젝트', READER, P.gone],
    ['실행한 사람이 읽을 수 없는 프로젝트', OUTSIDER, P.shared],
  ])('파이프라인의 프로젝트가 %s면 이미지 단계는 입구에 아무것도 넘기지 않는다', async (name, userId, projectId) => {
    const run = await runPipeline({ userId, projectId, steps: [WB_IMAGE], stepInputs: { tags: [T.readerOwn] } });
    expect(run.status).toBe('failed');
    expect(run.steps[0]).toMatchObject({ status: 'failed', error: { message: PROJECT_REFUSAL } });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('작업 주인은 실행한 사람이다 — 입구가 그 사람 기준으로 푼다', async () => {
    await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE] });
    expect(String(queueService.addImageGenerationJob.mock.calls[0][0])).toBe(READER);
  });
});

// #1422 (v5) — 예전에는 단계 입력에서 referenceImages 라는 이름의 값을 작업 입력의 최상위로 옮겨 실었고, 그 값이 모델에 보낼 이미지로 읽혔다.
// 이제 옮기지 않는다: 판에 그 이름의 칸이 있으면 그 칸의 값으로 넘어가고, 그런 칸이 없는 판에서 값이 있으면 단계를 멈추고 대신 쓸 자리를 알린다
describe('이미지 단계가 대기열 입구에 넘기는 입력 — 없어진 입력(최상위 참조 이미지)', () => {
  const IMG = hex('9a');
  const handedInput = () => {
    expect(queueService.addImageGenerationJob).toHaveBeenCalledTimes(1);
    return queueService.addImageGenerationJob.mock.calls[0][2];
  };
  // 이미지 판에 이름이 referenceImages 인 이미지 칸을 더한다
  const withNamedField = () => {
    Workboard.findById.mockImplementation((id) => {
      const base = [WB_TEXT, WB_IMAGE].includes(String(id)) ? workboardDoc(String(id)) : null;
      const wb = base && String(id) === WB_IMAGE
        ? { ...base, additionalInputFields: [...base.additionalInputFields, { name: 'referenceImages', label: '참조 이미지', type: 'image' }] }
        : base;
      return { populate: async () => wb, lean: async () => wb, then: (resolve, reject) => Promise.resolve(wb).then(resolve, reject) };
    });
  };

  test.each([
    ['id 가 든 목록', [{ imageId: IMG }]],
    ['객체 하나', { imageId: IMG }],
    ['읽을 id 가 없는 목록', [{}]],
  ])('그 이름의 칸이 없는 판의 단계에 값이 있으면(%s) 단계가 안내와 함께 실패한다 — 대기열에 넣지 않는다', async (name, referenceImages) => {
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { referenceImages } });
    expect(run.status).toBe('failed');
    expect(run.steps[0].status).toBe('failed');
    expect(run.steps[0].error).toEqual({ message: RETIRED_REFERENCE_INPUT_GUIDE });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('관리자가 실행해도 같다', async () => {
    const run = await runPipeline({ userId: ADMIN, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { referenceImages: [{ imageId: IMG }] } });
    expect(run.steps[0].error).toEqual({ message: RETIRED_REFERENCE_INPUT_GUIDE });
    expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 프롬프트를 늘려 쓰는 단계 — 멈출 단계에 모델을 부르지 않는다 (대화도, 사용량도 남지 않는다)
  describe('프롬프트를 늘려 쓰는 단계', () => {
    const promptEnhance = { enabled: true, workboardId: WB_TEXT, inputs: {} };

    test('값이 없으면 모델을 불러 늘려 쓴 뒤 실행한다 — 이 설정으로 늘려 쓰기가 실제로 돈다', async () => {
      const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { prompt: '고양이' }, promptEnhance });
      expect(run.status).toBe('completed');
      expect(openAIChatService.complete).toHaveBeenCalledTimes(1);
      expect(ConversationJob.create).toHaveBeenCalledTimes(1);
      expect(handedInput().prompt).toBe('생성된 프롬프트');
    });

    test('그 이름의 칸이 없는 판의 단계에 값이 있으면, 모델을 부르기 전에 안내와 함께 실패한다', async () => {
      const run = await runPipeline({
        userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { prompt: '고양이', referenceImages: [{ imageId: IMG }] }, promptEnhance,
      });
      expect(run.status).toBe('failed');
      expect(run.steps[0].error).toEqual({ message: RETIRED_REFERENCE_INPUT_GUIDE });
      expect(run.steps[0].conversationJobId).toBeUndefined();
      expect(openAIChatService.complete).not.toHaveBeenCalled();
      expect(ConversationJob.create).not.toHaveBeenCalled();
      expect(queueService.addImageGenerationJob).not.toHaveBeenCalled();
    });
  });

  // 작업 절차는 단계 입력을 판의 칸으로 만든다 — 판에 없는 이름으로 적힌 값은 (정의에 적힌 것도, 실행 기록에 적힌 것도)
  // 단계 입력에 실리지 않아 판정까지 오지 않는다. 첨부 칸의 값은 실행할 때 넣는 값이다 (정의에 미리 적어 두는 값이 아니다)
  describe('작업 절차의 이미지 단계', () => {
    const STEP_ID = hex('5e');
    const runSequence = async ({ inputs = {}, runInputs = {} }) => {
      const run = fakeRun({ userId: READER, sequenceId: 'seq1', steps: [WB_IMAGE], runInputs: { [STEP_ID]: runInputs } });
      SequenceRun.findById.mockResolvedValue(run);
      mockSequence({ _id: 'seq1', isActive: true, allowedGroupIds: [BOARD_GROUP], steps: [{ _id: STEP_ID, workboardId: WB_IMAGE, inputs }] });
      jest.useFakeTimers();
      const done = processSequenceRun({ data: { runId: 'run1' } });
      await jest.advanceTimersByTimeAsync(3000);
      await done;
      return run;
    };

    test.each([
      ['정의에 그 이름으로 적힌 값', { inputs: { referenceImages: [{ imageId: IMG }] }, runInputs: { prompt: '고양이' } }],
      ['실행 기록에 그 이름으로 적힌 값', { runInputs: { prompt: '고양이', referenceImages: [{ imageId: IMG }] } }],
    ])('그 이름의 칸이 없는 판 — %s 은 실리지 않고, 단계는 실행된다', async (name, given) => {
      const run = await runSequence(given);
      expect(run.status).toBe('completed');
      const handed = handedInput();
      expect('referenceImages' in handed).toBe(false);
      expect('referenceImages' in handed.additionalParams).toBe(false);
      expect(handed.prompt).toBe('고양이');
    });

    test('그 이름의 이미지 칸이 있는 판 — 실행할 때 넣은 값이 그 칸의 값으로 실린다', async () => {
      withNamedField();
      const run = await runSequence({ runInputs: { prompt: '고양이', referenceImages: [{ imageId: IMG }] } });
      expect(run.status).toBe('completed');
      const handed = handedInput();
      expect(handed.additionalParams.referenceImages).toEqual([{ imageId: IMG }]);
      expect('referenceImages' in handed).toBe(false);
    });
  });

  test.each([
    ['값이 없다', {}],
    ['빈 목록', { referenceImages: [] }],
    ['null', { referenceImages: null }],
  ])('그 이름의 칸이 없는 판의 단계 — %s → 실행하고, 넘기는 입력의 최상위에 그 칸이 없다', async (name, stepInputs) => {
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs });
    expect(run.status).toBe('completed');
    expect('referenceImages' in handedInput()).toBe(false);
  });

  test('판에 그 이름의 이미지 칸이 있으면 그 칸의 값이다 — additionalParams 로 넘어가고 최상위에는 싣지 않는다', async () => {
    withNamedField();
    const run = await runPipeline({ userId: READER, projectId: P.shared, steps: [WB_IMAGE], stepInputs: { referenceImages: [{ imageId: IMG }] } });
    expect(run.status).toBe('completed');
    const handed = handedInput();
    expect(handed.additionalParams.referenceImages).toEqual([{ imageId: IMG }]);
    expect('referenceImages' in handed).toBe(false);
    // 넘기는 입력의 최상위 칸은 이것이 전부다
    expect(Object.keys(handed).sort()).toEqual([
      'additionalParams', 'negativePrompt', 'prompt', 'randomSeed', 'referenceImageMethod', 'seed', 'stylePreset', 'tags', 'upscaleMethod',
    ]);
  });
});
