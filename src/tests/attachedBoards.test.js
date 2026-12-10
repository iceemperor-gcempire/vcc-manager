/**
 * 다른 문서에 붙여 싣는 작업판 (#1437) — src/services/attachedBoards.js
 *
 * 붙이는 판은 요청한 사용자의 적기 판정으로 읽는다: 접근할 수 있는 판은 꼴에 적힌 칸, 접근할 수 없는 판은 `{ _id }`,
 * 없는 판은 null. 판정 파일 · 접근 판정 · 꼴 파일 · 모델은 실물이고, 조회만 흉내 낸다 — 조회는 고른 칸을 평가하지 않고
 * "가장 넓게 읽힌 문서"(스키마의 모든 칸에 표식을 채우고 서버 · 가이드 · 만든 사람을 통째로 붙인 판)를 돌려준다.
 * 조회가 무엇을 읽어 왔든 나가는 것은 꼴에 적힌 칸뿐이어야 한다. 실제 조회가 읽어 오는 칸은 알파에서 응답으로 본다.
 */
const mongoose = require('mongoose');

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const PromptGuide = require('../models/PromptGuide');
const User = require('../models/User');
const Group = require('../models/Group');
const Pipeline = require('../models/Pipeline');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { attachBoards, ATTACH_KINDS } = require('../services/attachedBoards');
const {
  boardLabel, boardStep, boardStepForm, SHAPES,
  BOARD_LABEL_FIELDS, BOARD_STEP_FIELDS, BOARD_STEP_FORM_FIELDS, SERVER_LABEL_FIELDS,
} = require('../services/workboardView');
const { fullBoard, sent, pathsOf, marksIn, keysNamed } = require('./setup/fullDocument');

const MODELS = { Workboard, Server, PromptGuide, User, Group };
const MINE = new mongoose.Types.ObjectId();
const THEIRS = new mongoose.Types.ObjectId();
const member = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [MINE] };
const admin = { _id: new mongoose.Types.ObjectId(), isAdmin: true, groupIds: [] };
const stranger = { _id: new mongoose.Types.ObjectId(), isAdmin: false, groupIds: [] };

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

let open;      // 접근할 수 있는 판
let off;       // 접근할 수 있는데 꺼진 판
let closed;    // 접근 그룹이 다른 판
let reads;     // 조회마다 — { ids, chain }
const GONE = new mongoose.Types.ObjectId();   // 지워진 판의 식별자

beforeEach(() => {
  open = fullBoard(MODELS, { groupIds: [MINE] });
  off = fullBoard(MODELS, { groupIds: [MINE] });
  off.isActive = false;
  closed = fullBoard(MODELS, { groupIds: [THEIRS] });
  reads = [];
  jest.spyOn(Workboard, 'find').mockImplementation((filter) => {
    const ids = filter._id.$in.map(String);
    const chain = queryOf([open, off, closed].filter((board) => ids.includes(String(board._id))));
    reads.push({ ids, chain });
    return chain;
  });
});
afterEach(() => jest.restoreAllMocks());

// 판 하나의 표식 — 그 판(과 거기 붙은 문서)에서 온 글이 값 안에 몇 가지 있는가. 판마다 표식이 같으므로 값을 따로 떼어 센다
const marksOf = (value) => marksIn(sent(value));

describe('붙이는 값 — 판정의 결과마다', () => {
  test('접근할 수 있는 판은 꼴에 적힌 칸으로 싣는다', async () => {
    const out = await attachBoards(member, { _id: 'job', workboardId: open._id }, 'label', ['workboardId']);
    expect(sent(out)).toEqual({ _id: 'job', workboardId: sent(boardLabel(open)) });
    expect(pathsOf(sent(out.workboardId)).sort()).toEqual(['_id', 'name', 'outputFormat', 'workboardType']);
    expect(marksOf(out)).toEqual(['Workboard:name']);
  });

  test('접근할 수 없는 판은 식별자만 싣는다 — 읽힌 문서의 어떤 값도 없다', async () => {
    for (const kind of ATTACH_KINDS) {
      const out = await attachBoards(member, { workboardId: closed._id }, kind, ['workboardId']);
      expect(sent(out)).toEqual({ workboardId: { _id: String(closed._id) } });
      expect(marksOf(out)).toEqual([]);
    }
  });

  test('없는 판은 null 이다', async () => {
    const out = await attachBoards(member, { workboardId: GONE }, 'label', ['workboardId']);
    expect(out).toEqual({ workboardId: null });
  });

  test('없는 판과 접근할 수 없는 판은 응답에서 갈린다 — null 과 식별자', async () => {
    const out = await attachBoards(member, [{ workboardId: GONE }, { workboardId: closed._id }], 'label', ['workboardId']);
    expect(sent(out)).toEqual([{ workboardId: null }, { workboardId: { _id: String(closed._id) } }]);
  });

  test('꺼진 판도 접근할 수 있는 판이다 — 꺼져 있는지는 그 칸으로 싣는다', async () => {
    const label = await attachBoards(member, { workboardId: off._id }, 'label', ['workboardId']);
    expect(sent(label.workboardId)).toEqual(sent(boardLabel(off)));
    const step = await attachBoards(member, { workboardId: off._id }, 'step', ['workboardId']);
    expect(sent(step.workboardId)).toEqual(sent(boardStep(off)));
    expect(step.workboardId.isActive).toBe(false);
  });

  test('관리자는 접근 그룹과 무관하게 표시를 받는다 — 꼴은 같다 (통째로 싣지 않는다)', async () => {
    const out = await attachBoards(admin, { workboardId: closed._id }, 'label', ['workboardId']);
    expect(sent(out.workboardId)).toEqual(sent(boardLabel(closed)));
    expect(marksOf(out)).toEqual(['Workboard:name']);
  });

  test('그룹이 없는 사용자 · 사용자가 없는 요청은 어느 판의 표시도 받지 않는다', async () => {
    for (const user of [stranger, null, undefined, { _id: 'x' }]) {
      const out = await attachBoards(user, [{ workboardId: open._id }, { workboardId: closed._id }], 'stepForm', ['workboardId']);
      expect(sent(out)).toEqual([{ workboardId: { _id: String(open._id) } }, { workboardId: { _id: String(closed._id) } }]);
      expect(marksOf(out)).toEqual([]);
    }
  });

  test('판이 적혀 있지 않은 자리는 그대로 둔다 — null · 칸이 없다', async () => {
    const docs = [{ _id: 1, workboardId: null }, { _id: 2 }, { _id: 3, workboardId: undefined }];
    const out = await attachBoards(member, docs, 'label', ['workboardId']);
    expect(out).toEqual([{ _id: 1, workboardId: null }, { _id: 2 }, { _id: 3, workboardId: undefined }]);
    expect(Object.keys(out[1])).toEqual(['_id']);
  });

  test('식별자로 읽히지 않는 값은 없는 판과 같다', async () => {
    for (const odd of ['not-an-id', 7, true, '', {}, { name: 'x' }, [open._id]]) {
      const out = await attachBoards(member, { workboardId: odd }, 'label', ['workboardId']);
      // 목록은 원소마다 따라 들어간다 — 원소가 판이면 그 판을 붙인다
      if (Array.isArray(odd)) expect(sent(out.workboardId)).toEqual([sent(boardLabel(open))]);
      else expect(out.workboardId).toBeNull();
    }
  });

  test('이미 문서가 붙어 있던 자리도 판정을 다시 지난다 — 붙어 있던 값은 싣지 않는다', async () => {
    const out = await attachBoards(member, [{ workboardId: closed }, { workboardId: open }, { workboardId: sent(closed.toObject()) }], 'label', ['workboardId']);
    expect(sent(out)).toEqual([
      { workboardId: { _id: String(closed._id) } },
      { workboardId: sent(boardLabel(open)) },
      { workboardId: { _id: String(closed._id) } },
    ]);
    expect(marksOf(out)).toEqual(['Workboard:name']);
  });
});

describe('붙이는 꼴', () => {
  test('꼴 이름은 셋이다', () => {
    expect(ATTACH_KINDS).toEqual(['label', 'step', 'stepForm']);
  });

  test.each([
    ['label', boardLabel, ['Workboard:name']],
    ['step', boardStep, ['Server:name', 'Workboard:description', 'Workboard:name']],
  ])('%s — 꼴 함수가 고른 칸과 같다', async (kind, view, marks) => {
    const out = await attachBoards(member, { workboardId: open._id }, kind, ['workboardId']);
    expect(sent(out.workboardId)).toEqual(sent(view(open)));
    expect(marksOf(out)).toEqual(marks);
  });

  test('stepForm — 입력 칸의 정의는 입력 폼이 읽는 칸만, 서버는 표시만 싣는다', async () => {
    const out = await attachBoards(member, { workboardId: open._id }, 'stepForm', ['workboardId']);
    expect(sent(out.workboardId)).toEqual(sent(boardStepForm(open)));
    const marks = marksOf(out);
    expect(marks).toContain('Workboard:promptGeneratorInstructions');
    expect(marks).toContain('Workboard:additionalInputFields[].label');
    // 싣지 않는 칸 — 워크플로 쪽의 이름 · 서버의 주소와 키 · 가이드 · 만든 사람 · 접근 그룹
    expect(marks.filter((found) => /formatString|workflowData|serverUrl|llmExtraParams|^User:|^Group:|^PromptGuide:/.test(found))).toEqual([]);
    expect(marks.filter((found) => found.startsWith('Server:'))).toEqual(['Server:name']);
    expect(keysNamed(sent(out), ['apiKey', 'configuration', 'createdBy', 'allowedGroupIds', ...User.CREDENTIAL_FIELDS])).toEqual([]);
  });

  test('읽는 칸은 꼴이 싣는 칸이다 — 서버는 꼴이 서버의 표시를 그릴 때만 붙여 읽는다', async () => {
    const expected = {
      label: { fields: BOARD_LABEL_FIELDS, server: [] },
      step: { fields: BOARD_STEP_FIELDS, server: [] },
      stepForm: { fields: BOARD_STEP_FORM_FIELDS, server: [['serverId', SERVER_LABEL_FIELDS]] },
    };
    for (const kind of ATTACH_KINDS) {
      reads = [];
      await attachBoards(member, { workboardId: open._id }, kind, ['workboardId']);
      expect(reads).toHaveLength(1);
      const { chain } = reads[0];
      // 꼴이 싣는 칸 + 판정에 쓰는 칸 (판정 파일이 더한다)
      const selected = called(chain, 'select')[0][0].split(' ');
      expect(selected).toEqual([...new Set([...expected[kind].fields.split(' '), 'isActive', 'allowedGroupIds', 'serverId'])]);
      expect(called(chain, 'populate')).toEqual(expected[kind].server);
      expect(called(chain, 'lean')).toHaveLength(1);
    }
    // 읽는 칸의 이름은 꼴의 맨 위 칸이다
    expect(BOARD_LABEL_FIELDS.split(' ')).toEqual(Object.keys(SHAPES.BOARD_LABEL).filter((name) => name !== '_id'));
    expect(BOARD_STEP_FORM_FIELDS.split(' ')).toEqual(Object.keys(SHAPES.BOARD_STEP_FORM).filter((name) => name !== '_id'));
  });

  test('모르는 꼴 · 틀린 경로는 읽기 전에 던진다', async () => {
    const doc = { workboardId: open._id };
    await expect(attachBoards(member, doc, 'card', ['workboardId'])).rejects.toThrow('모르는 꼴');
    await expect(attachBoards(member, doc, 'toString', ['workboardId'])).rejects.toThrow('모르는 꼴');
    await expect(attachBoards(member, doc, undefined, ['workboardId'])).rejects.toThrow('모르는 꼴');
    for (const paths of [undefined, 'workboardId', [], [''], ['steps..workboardId'], ['steps.$.workboardId'], ['-workboardId'], [7], ['a b']]) {
      await expect(attachBoards(member, doc, 'label', paths)).rejects.toThrow('경로');
    }
    expect(reads).toEqual([]);
  });
});

describe('경로', () => {
  test('단계마다 따라 들어간다 — 단계의 판과 그 안쪽의 늘려 쓰기 판을 한 번의 조회로 읽는다', async () => {
    const pipeline = {
      _id: 'p1',
      name: '정의',
      steps: [
        { _id: 's1', workboardId: open._id, note: '첫 단계', promptEnhance: { enabled: true, workboardId: closed._id, instruction: '늘려 써라' } },
        { _id: 's2', workboardId: closed._id },
        { _id: 's3', workboardId: GONE, promptEnhance: null },
        { _id: 's4', workboardId: off._id, promptEnhance: { enabled: false } },
      ],
    };
    const out = await attachBoards(member, pipeline, 'step', ['steps.workboardId', 'steps.promptEnhance.workboardId']);
    expect(sent(out)).toEqual({
      _id: 'p1',
      name: '정의',
      steps: [
        { _id: 's1', workboardId: sent(boardStep(open)), note: '첫 단계', promptEnhance: { enabled: true, workboardId: { _id: String(closed._id) }, instruction: '늘려 써라' } },
        { _id: 's2', workboardId: { _id: String(closed._id) } },
        { _id: 's3', workboardId: null, promptEnhance: null },
        { _id: 's4', workboardId: sent(boardStep(off)), promptEnhance: { enabled: false } },
      ],
    });
    expect(reads).toHaveLength(1);
    // 같은 식별자는 한 번, 없는 판의 식별자도 묻는다
    expect(reads[0].ids.sort()).toEqual([open._id, closed._id, GONE, off._id].map(String).sort());
  });

  test('목록을 받으면 목록을, 하나를 받으면 하나를, 빈 값을 받으면 그 값을 돌려준다', async () => {
    expect(await attachBoards(member, [], 'label', ['workboardId'])).toEqual([]);
    expect(await attachBoards(member, null, 'label', ['workboardId'])).toBeNull();
    expect(await attachBoards(member, undefined, 'label', ['workboardId'])).toBeUndefined();
    const list = await attachBoards(member, [{ workboardId: open._id }], 'label', ['workboardId']);
    expect(Array.isArray(list)).toBe(true);
    const one = await attachBoards(member, { workboardId: open._id }, 'label', ['workboardId']);
    expect(Array.isArray(one)).toBe(false);
    // 적힌 식별자가 하나도 없으면 조회하지 않는다
    reads = [];
    await attachBoards(member, [{ workboardId: null }, {}], 'label', ['workboardId']);
    expect(reads).toEqual([]);
  });

  test('감싼 객체 안의 문서도 따라 들어간다 — 통합 목록의 한 줄', async () => {
    const rows = [
      { kind: 'generation', occurredAt: 1, item: { _id: 'j1', workboardId: closed._id } },
      { kind: 'pipelineRun', occurredAt: 2, item: { _id: 'r1', pipelineName: '이름' } },
      { kind: 'conversation', occurredAt: 3, item: { _id: 'c1', workboardId: open._id } },
    ];
    const out = await attachBoards(member, rows, 'label', ['item.workboardId']);
    expect(sent(out)).toEqual([
      { kind: 'generation', occurredAt: 1, item: { _id: 'j1', workboardId: { _id: String(closed._id) } } },
      { kind: 'pipelineRun', occurredAt: 2, item: { _id: 'r1', pipelineName: '이름' } },
      { kind: 'conversation', occurredAt: 3, item: { _id: 'c1', workboardId: sent(boardLabel(open)) } },
    ]);
  });

  test('받은 문서는 고치지 않는다', async () => {
    const step = { _id: 's1', workboardId: open._id, promptEnhance: { enabled: true, workboardId: closed._id } };
    const pipeline = { _id: 'p1', steps: [step] };
    const before = JSON.stringify(pipeline);
    const out = await attachBoards(member, pipeline, 'step', ['steps.workboardId', 'steps.promptEnhance.workboardId']);
    expect(JSON.stringify(pipeline)).toBe(before);
    expect(pipeline.steps[0]).toBe(step);
    expect(out).not.toBe(pipeline);
    expect(out.steps[0]).not.toBe(step);
  });
});

describe('Mongoose 문서를 받았을 때', () => {
  test('응답으로 나갈 꼴로 바꿔 붙인다 — 판의 자리 말고는 문서가 나가던 그대로다', async () => {
    const job = new ImageGenerationJob({
      userId: member._id,
      workboardId: closed._id,
      status: 'completed',
      inputData: { prompt: '프롬프트', additionalParams: { steps: 4 } },
      memo: '메모',
    });
    const mine = new ImageGenerationJob({ userId: member._id, workboardId: open._id, inputData: { prompt: 'p' } });
    const out = await attachBoards(member, [job, mine], 'label', ['workboardId']);
    expect(sent(out)).toEqual([
      { ...sent(job), workboardId: { _id: String(closed._id) } },
      { ...sent(mine), workboardId: sent(boardLabel(open)) },
    ]);
    // 받은 문서는 그대로다 — 식별자가 적힌 채다
    expect(String(job.workboardId)).toBe(String(closed._id));
    expect(job instanceof ImageGenerationJob).toBe(true);
  });

  test('판의 칸이 없는 문서도 응답으로 나갈 꼴로 돌려준다 — 문서 그대로 돌려주지 않는다', async () => {
    // 칸이 있는 문서와 없는 문서가 같은 모양으로 나온다. 돌려받은 값을 펼치거나 칸을 더해 실어도 문서의 안쪽 값
    // (스키마가 응답으로 나갈 꼴에서 빼는 칸까지 든 값)이 따라 나가지 않는다
    const COPY = '만들 때 적어 둔 판의 워크플로 사본';
    const withBoard = new ImageGenerationJob({ userId: member._id, workboardId: open._id, inputData: { prompt: 'p' }, workflowData: COPY });
    const without = new ImageGenerationJob({ userId: member._id, inputData: { prompt: 'p' }, workflowData: COPY });
    const out = await attachBoards(member, [withBoard, without], 'label', ['workboardId']);
    expect(out.map((item) => item instanceof ImageGenerationJob)).toEqual([false, false]);
    expect(out.map((item) => JSON.stringify({ ...item }).includes(COPY))).toEqual([false, false]);
    expect(Object.keys(out[1])).not.toContain('workboardId');
    expect(JSON.stringify(out[1])).toBe(JSON.stringify(without));
    // 한 건으로 건네도 같다 (작업 한 건 조회)
    const one = await attachBoards(member, without, 'label', ['workboardId']);
    expect(one instanceof ImageGenerationJob).toBe(false);
    expect(JSON.stringify({ ...one }).includes(COPY)).toBe(false);
    expect(JSON.stringify(one)).toBe(JSON.stringify(without));
    // 받은 문서는 그대로다
    expect(without instanceof ImageGenerationJob).toBe(true);
    expect(without.workflowData).toBe(COPY);
    // 감싼 값 안의 문서도 같다 (통합 목록의 한 줄)
    const [row] = await attachBoards(member, [{ kind: 'generation', item: without }], 'label', ['item.workboardId']);
    expect(row.item instanceof ImageGenerationJob).toBe(false);
    expect(JSON.stringify({ ...row.item }).includes(COPY)).toBe(false);
    expect(JSON.stringify(row.item)).toBe(JSON.stringify(without));
  });

  test('안쪽 문서의 목록도 따라 들어간다 — 파이프라인의 단계', async () => {
    const pipeline = new Pipeline({
      name: '정의',
      projectId: new mongoose.Types.ObjectId(),
      userId: member._id,
      steps: [
        { workboardId: open._id, promptEnhance: { enabled: true, workboardId: closed._id } },
        { workboardId: closed._id },
      ],
    });
    const out = await attachBoards(member, pipeline, 'stepForm', ['steps.workboardId', 'steps.promptEnhance.workboardId']);
    const plain = sent(pipeline);
    expect(sent(out)).toEqual({
      ...plain,
      steps: [
        { ...plain.steps[0], workboardId: sent(boardStepForm(open)), promptEnhance: { ...plain.steps[0].promptEnhance, workboardId: { _id: String(closed._id) } } },
        { ...plain.steps[1], workboardId: { _id: String(closed._id) } },
      ],
    });
    expect(marksOf(out).filter((found) => /formatString|workflowData|^User:|^Group:/.test(found))).toEqual([]);
  });
});
