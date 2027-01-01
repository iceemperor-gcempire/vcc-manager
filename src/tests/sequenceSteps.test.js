/**
 * 작업 절차 단계 정규화·점검 (#952).
 */
jest.mock('../models/Workboard', () => ({ find: jest.fn() }));

const Workboard = require('../models/Workboard');
const { loadWorkboards, BLOCK_REASONS } = require('../services/workboardUse');
const {
  normalizeSequenceSteps, computeGroupCoverage, checkRunnable, describeBlockedSteps,
} = require('../utils/sequenceSteps');

const WB_TEXT = {
  _id: 'a'.repeat(24), name: '프롬프트 LLM', outputFormat: 'text', isActive: true, allowedGroupIds: ['g1', 'g2'],
  additionalInputFields: [{ name: 'system_prompt', type: 'string' }],
};
const WB_IMAGE = {
  _id: 'b'.repeat(24), name: '이미지', outputFormat: 'image', isActive: true, allowedGroupIds: ['g1'],
  additionalInputFields: [
    { name: 'ref_image', type: 'image' },
    { name: 'steps', type: 'number' },
    { name: 'voice', type: 'audio' },
  ],
};
const DOC1 = 'c'.repeat(24);
const DOC2 = 'd'.repeat(24);

const refs = () => ({
  workboardsById: new Map([[WB_TEXT._id, WB_TEXT], [WB_IMAGE._id, WB_IMAGE]]),
  existingDocIds: new Set([DOC1, DOC2]),
});

describe('normalizeSequenceSteps', () => {
  test('미디어 필드 사전 입력은 저장하지 않고 경고, 나머지 값은 보존', () => {
    const out = normalizeSequenceSteps([
      { workboardId: WB_IMAGE._id, inputs: { ref_image: ['x'], steps: 8, voice: 'y', prompt: '고정' } },
    ], refs());
    expect(out.ok).toBe(true);
    expect(out.steps[0].inputs).toEqual({ steps: 8, prompt: '고정' });
    expect(out.warnings).toHaveLength(1);
    expect(out.warnings[0]).toContain('ref_image');
    expect(out.warnings[0]).toContain('voice');
  });

  test('존재하지 않는 작업판 → 실패', () => {
    const out = normalizeSequenceSteps([{ workboardId: 'e'.repeat(24) }], refs());
    expect(out).toEqual({ ok: false, message: '1단계: 존재하지 않는 작업판입니다' });
  });

  test('작업판 미지정·형식 오류 → 실패', () => {
    expect(normalizeSequenceSteps([{}], refs()).ok).toBe(false);
    expect(normalizeSequenceSteps([{ workboardId: 'nope' }], refs()).ok).toBe(false);
  });

  test('존재하지 않는 문서 → 실패', () => {
    const out = normalizeSequenceSteps([
      { workboardId: WB_TEXT._id, contextDocIds: [DOC1, 'f'.repeat(24)] },
    ], refs());
    expect(out.ok).toBe(false);
    expect(out.message).toContain('문서');
  });

  test('populate 된 작업판·문서 객체도 id 로 받고, 중복 문서는 한 번만', () => {
    const out = normalizeSequenceSteps([
      { workboardId: { _id: WB_TEXT._id, name: 'x' }, contextDocIds: [{ _id: DOC1 }, DOC1], systemPromptDocId: { _id: DOC2 } },
    ], refs());
    expect(out.ok).toBe(true);
    expect(out.steps[0]).toMatchObject({ workboardId: WB_TEXT._id, contextDocIds: [DOC1], systemPromptDocId: DOC2 });
    expect(out.warnings).toEqual([]);
  });

  test('텍스트가 아닌 단계에 문서 → 저장하되 경고', () => {
    const out = normalizeSequenceSteps([{ workboardId: WB_IMAGE._id, contextDocIds: [DOC1] }], refs());
    expect(out.ok).toBe(true);
    expect(out.steps[0].contextDocIds).toEqual([DOC1]);
    expect(out.warnings[0]).toContain('텍스트 단계에만');
  });

  test('단계 _id 보존 — 같은 _id 가 또 오면 두 번째는 새로 발급받게 비운다', () => {
    const sid = '1'.repeat(24);
    const out = normalizeSequenceSteps([
      { _id: sid, workboardId: WB_TEXT._id },
      { _id: sid, workboardId: WB_IMAGE._id },
      { _id: 'bad', workboardId: WB_IMAGE._id },
    ], refs());
    expect(out.steps[0]._id).toBe(sid);
    expect(out.steps[1]._id).toBeUndefined();
    expect(out.steps[2]._id).toBeUndefined();
  });

  test('autoInject 기본 true, note 는 trim + 500자', () => {
    const out = normalizeSequenceSteps([
      { workboardId: WB_TEXT._id, note: `  ${'가'.repeat(600)}  ` },
      { workboardId: WB_IMAGE._id, autoInject: false },
    ], refs());
    expect(out.steps[0].autoInject).toBe(true);
    expect(out.steps[0].note).toHaveLength(500);
    expect(out.steps[1].autoInject).toBe(false);
  });

  test('steps 가 배열이 아니면 실패', () => {
    expect(normalizeSequenceSteps('x', refs()).ok).toBe(false);
  });
});

describe('normalizeSequenceSteps — 입력 출처 (#953)', () => {
  test('작업판에 있는 필드·올바른 출처만 저장, 나머지는 경고', () => {
    const out = normalizeSequenceSteps([
      { workboardId: WB_TEXT, inputSources: { prompt: { mode: 'exposed' }, temperature: 'locked', nope: { mode: 'exposed' } } },
      {
        workboardId: WB_IMAGE,
        inputSources: { prompt: { mode: 'previous' }, steps: { mode: 'exposed' }, voice: { mode: 'bogus' } },
      },
    ], refs());
    expect(out.ok).toBe(true);
    expect(out.steps[0].inputSources).toEqual({ prompt: { mode: 'exposed' } });
    expect(out.steps[1].inputSources).toEqual({ prompt: { mode: 'previous' }, steps: { mode: 'exposed' } });
    expect(out.warnings).toEqual([
      '1단계(프롬프트 LLM): 작업판에 없는 입력 temperature 의 출처는 저장하지 않습니다',
      '1단계(프롬프트 LLM): 작업판에 없는 입력 nope 의 출처는 저장하지 않습니다',
      '2단계(이미지): voice 의 출처 값이 올바르지 않아 저장하지 않습니다',
    ]);
  });

  test('첫 단계의 앞 단계 출처는 버리고, 형식이 안 맞는 앞 단계 출처는 저장하되 경고', () => {
    const out = normalizeSequenceSteps([
      { workboardId: WB_IMAGE, inputSources: { prompt: { mode: 'previous' } } },
      { workboardId: WB_IMAGE, inputSources: { ref_image: { mode: 'previous' }, prompt: { mode: 'previous' } } },
    ], refs());
    expect(out.steps[0].inputSources).toEqual({});
    expect(out.steps[1].inputSources).toEqual({ ref_image: { mode: 'previous' }, prompt: { mode: 'previous' } });
    expect(out.warnings).toEqual([
      '1단계(이미지): 첫 단계는 앞 단계 결과를 받을 수 없습니다 — 프롬프트',
      '2단계(이미지): 프롬프트 은 앞 단계 결과와 형식이 맞지 않아 실행 때 비어 있게 됩니다',
    ]);
  });
});

describe('computeGroupCoverage — 작업 절차 그룹에 작업판이 안 열린 단계', () => {
  const byId = new Map([[WB_TEXT._id, WB_TEXT], [WB_IMAGE._id, { ...WB_IMAGE }]]);

  test('모든 단계 작업판이 그룹을 덮으면 빈 배열', () => {
    const seq = { allowedGroupIds: ['g1'], steps: [{ workboardId: WB_TEXT._id }, { workboardId: WB_IMAGE._id }] };
    expect(computeGroupCoverage(seq, byId)).toEqual([]);
  });

  test('일부 그룹이 빠진 단계만, 빠진 그룹 id 와 함께', () => {
    const seq = { allowedGroupIds: [{ _id: 'g1', name: 'A' }, { _id: 'g2', name: 'B' }], steps: [{ workboardId: WB_TEXT._id }, { workboardId: WB_IMAGE._id }] };
    expect(computeGroupCoverage(seq, byId)).toEqual([
      { stepIndex: 1, workboardId: WB_IMAGE._id, workboardName: '이미지', missingGroupIds: ['g2'], inactive: false, missing: false },
    ]);
  });

  test('비활성·삭제된 작업판도 표시', () => {
    const inactive = new Map([[WB_TEXT._id, { ...WB_TEXT, isActive: false }]]);
    const seq = { allowedGroupIds: ['g1'], steps: [{ workboardId: WB_TEXT._id }, { workboardId: 'e'.repeat(24) }] };
    const out = computeGroupCoverage(seq, inactive);
    expect(out[0]).toMatchObject({ stepIndex: 0, inactive: true, missingGroupIds: [] });
    expect(out[1]).toMatchObject({ stepIndex: 1, missing: true });
  });
});

// 실행 판정은 판정 파일의 실물을 쓴다 — 작업 절차가 받는 이유는 거기서 나온 그대로다. 관리자는 접근 검사를 건너뛰므로 일반 사용자로 본다
describe('checkRunnable — 실행 전 점검 (작업판은 작업 절차 권한과 따로, 실행 판정으로 본다 — #802 · #1431)', () => {
  const SERVER = { _id: 'c0'.repeat(12), isActive: true };
  const ready = (wb, extra = {}) => ({ ...wb, serverId: SERVER, ...extra });
  const seq = { steps: [{ workboardId: WB_TEXT._id }, { workboardId: WB_IMAGE._id }] };
  const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
  const otherGroup = { _id: 'u2', isAdmin: false, groupIds: ['g2'] };   // 글 판에만 든다
  const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

  const chain = (result) => {
    const q = {};
    ['select', 'populate', 'lean'].forEach((m) => { q[m] = () => q; });
    q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
    return q;
  };
  // 단계의 판을 그 사용자의 실행 판정으로 읽는다 — 라우트가 하는 대로
  const judge = (user, boards) => {
    Workboard.find.mockReturnValue(chain(boards));
    return loadWorkboards(user, seq.steps.map((st) => st.workboardId), 'run', { fields: 'name', serverFields: '_id', lean: true });
  };

  test('모든 단계의 판을 실행할 수 있으면 실행 가능', async () => {
    const judged = await judge(member, [ready(WB_TEXT), ready(WB_IMAGE)]);
    expect(checkRunnable(seq, judged)).toEqual({ runnable: true, blockedSteps: [] });
  });

  test('한 단계라도 접근 그룹 밖이면 막힌다 — 어느 단계인지 알린다. 접근할 수 없는 판의 이름은 싣지 않는다 (#1437)', async () => {
    const out = checkRunnable(seq, await judge(otherGroup, [ready(WB_TEXT), ready(WB_IMAGE)]));
    expect(out.runnable).toBe(false);
    expect(out.blockedSteps).toEqual([{ stepIndex: 1, reason: 'no_access', workboardName: null }]);
    expect(describeBlockedSteps(out.blockedSteps)).toBe('실행할 수 없는 단계가 있습니다 — 2단계: 작업판 접근 권한 없음');
  });

  test.each([
    ['꺼진 판', { isActive: false }, 'inactive', '작업판이 비활성'],
    ['서버가 연결되지 않은 판', { serverId: null }, 'server_missing', '작업판에 연결된 서버가 없음'],
    ['서버가 꺼진 판', { serverId: { ...SERVER, isActive: false } }, 'server_inactive', '작업판의 서버가 비활성'],
  ])('%s 이 있으면 막힌다 — 접근할 수 있는 사람도, 관리자도', async (_name, state, reason, text) => {
    for (const user of [member, admin]) {
      const out = checkRunnable(seq, await judge(user, [ready(WB_TEXT), ready(WB_IMAGE, state)]));
      expect(out).toEqual({ runnable: false, blockedSteps: [{ stepIndex: 1, reason, workboardName: '이미지' }] });
      expect(describeBlockedSteps(out.blockedSteps)).toBe(`실행할 수 없는 단계가 있습니다 — 2단계 (이미지): ${text}`);
    }
  });

  test('지워진 판은 이름 없이 알린다 — 막힌 단계는 전부 늘어놓는다', async () => {
    const out = checkRunnable(seq, await judge(admin, [ready(WB_TEXT, { isActive: false })]));
    expect(out.blockedSteps).toEqual([
      { stepIndex: 0, reason: 'inactive', workboardName: '프롬프트 LLM' },
      { stepIndex: 1, reason: 'missing', workboardName: null },
    ]);
    expect(describeBlockedSteps(out.blockedSteps))
      .toBe('실행할 수 없는 단계가 있습니다 — 1단계 (프롬프트 LLM): 작업판이 비활성, 2단계: 작업판이 삭제됨');
  });

  test('접근할 수 없는 사람에게는 판의 상태가 아니라 접근이 이유다', async () => {
    const closedAndOff = ready(WB_IMAGE, { isActive: false, serverId: { ...SERVER, isActive: false } });
    const out = checkRunnable(seq, await judge(otherGroup, [ready(WB_TEXT), closedAndOff]));
    expect(out.blockedSteps).toEqual([{ stepIndex: 1, reason: 'no_access', workboardName: null }]);
  });

  test('같은 판을 여러 단계가 쓰면 단계마다 알린다', async () => {
    const twice = { steps: [{ workboardId: WB_IMAGE._id }, { workboardId: WB_TEXT._id }, { workboardId: WB_IMAGE._id }] };
    Workboard.find.mockReturnValue(chain([ready(WB_TEXT), ready(WB_IMAGE, { isActive: false })]));
    const judged = await loadWorkboards(member, twice.steps.map((st) => st.workboardId), 'run', { fields: 'name', serverFields: '_id', lean: true });
    expect(checkRunnable(twice, judged).blockedSteps.map((b) => [b.stepIndex, b.reason])).toEqual([[0, 'inactive'], [2, 'inactive']]);
  });

  test('단계가 없으면 실행 불가', async () => {
    const judged = await judge(admin, []);
    expect(checkRunnable({ steps: [] }, judged)).toEqual({ runnable: false, blockedSteps: [] });
    expect(checkRunnable({}, judged).runnable).toBe(false);
  });

  test('막힌 이유마다 말이 있다 — 이유 값이 글에 그대로 실리지 않는다', () => {
    expect(BLOCK_REASONS.length).toBeGreaterThanOrEqual(5);
    for (const reason of BLOCK_REASONS) {
      const text = describeBlockedSteps([{ stepIndex: 0, reason, workboardName: '판' }]);
      expect(text.startsWith('실행할 수 없는 단계가 있습니다 — 1단계 (판): ')).toBe(true);
      expect(text).not.toContain(reason);
    }
  });
});
