import { describe, test, expect } from 'vitest';
import {
  runStatusMeta, runProgress, retryStartIndex, blockedSummary, stepGroupGaps,
  toEditorState, buildSequencePayload, newEditorStep, moveItem, isRunInProgress,
  setFieldMode, initialRunValues, applyRunPrefill, missingRequiredInputs, buildRunInputs, describeRunInput, stepContinuations,
} from './sequenceRuns';

describe('실행 상태 표시', () => {
  test('알려진 상태는 라벨·톤, 모르는 값은 그대로 중립', () => {
    expect(runStatusMeta('failed')).toEqual({ label: '실패', tone: 'error' });
    expect(runStatusMeta('weird')).toEqual({ label: 'weird', tone: 'neutral' });
  });

  test('진행 중 판정과 진행률', () => {
    expect(isRunInProgress({ status: 'pending' })).toBe(true);
    expect(isRunInProgress({ status: 'failed' })).toBe(false);
    expect(runProgress({ steps: [{ status: 'completed' }, { status: 'running' }, { status: 'pending' }] }))
      .toEqual({ done: 1, total: 3, pct: 33 });
    expect(runProgress({})).toEqual({ done: 0, total: 0, pct: 0 });
  });
});

describe('retryStartIndex', () => {
  test('완료되지 않은 첫 단계부터', () => {
    expect(retryStartIndex({ status: 'failed', steps: [{ status: 'completed' }, { status: 'failed' }, { status: 'skipped' }] })).toBe(1);
  });

  test('접근 문제로 전부 건너뜀이어도 다시 시작할 수 있다', () => {
    expect(retryStartIndex({ status: 'failed', steps: [{ status: 'skipped' }, { status: 'skipped' }] })).toBe(0);
  });

  test('실패가 아니면 -1', () => {
    expect(retryStartIndex({ status: 'completed', steps: [{ status: 'completed' }] })).toBe(-1);
    expect(retryStartIndex(null)).toBe(-1);
  });
});

describe('blockedSummary', () => {
  test('막힌 단계를 번호와 사유로 — 사유의 말은 서버가 실어 보낸 것을 그대로 쓴다', () => {
    const steps = [
      { blocked: null, blockedText: null },
      { blocked: 'no_access', blockedText: '작업판 접근 권한 없음' },
      { blocked: 'server_inactive', blockedText: '작업판의 서버가 비활성' },
    ];
    expect(blockedSummary({ steps })).toBe('2단계 작업판 접근 권한 없음, 3단계 작업판의 서버가 비활성');
    expect(blockedSummary({ steps: [] })).toBe('단계가 없습니다');
    expect(blockedSummary({ steps: [{ blocked: null }] })).toBe('');
  });

  test('말이 없는 응답이면 이유 값을 그대로 보여 준다 (빈칸으로 두지 않는다)', () => {
    expect(blockedSummary({ steps: [{ blocked: 'inactive' }] })).toBe('1단계 inactive');
  });
});

describe('stepGroupGaps', () => {
  test('populate 된 그룹과 id 를 섞어도 빠진 그룹만', () => {
    const wb = { allowedGroupIds: [{ _id: 'g1', name: 'A' }, 'g3'] };
    expect(stepGroupGaps(wb, ['g1', 'g2', 'g3'])).toEqual(['g2']);
    expect(stepGroupGaps(null, ['g1'])).toEqual([]);
  });

  test('작업판 접근 그룹 정보가 없으면 경고하지 않는다', () => {
    expect(stepGroupGaps({ name: 'x' }, ['g1'])).toEqual([]);
    expect(stepGroupGaps({ allowedGroupIds: [] }, ['g1'])).toEqual(['g1']);
  });
});

describe('편집기 상태 ↔ 저장 본문', () => {
  const managed = {
    name: '절차',
    description: '설명',
    isActive: false,
    allowedGroupIds: [{ _id: 'g1', name: 'A' }],
    steps: [
      {
        _id: 's1', workboardId: 'w1', workboard: { _id: 'w1', name: 'LLM' }, inputs: { tone: '차분' },
        inputSources: { tone: { mode: 'exposed' } }, contextDocIds: ['d1'], systemPromptDocId: 'd2', note: '메모',
      },
    ],
  };

  test('단계 _id·입력 출처를 돌려보내고 표시용 필드는 뺀다', () => {
    const payload = buildSequencePayload(toEditorState(managed));
    expect(payload).toEqual({
      name: '절차',
      description: '설명',
      isActive: false,
      allowedGroupIds: ['g1'],
      steps: [{
        _id: 's1', workboardId: 'w1', autoInject: true, inputs: { tone: '차분' }, inputSources: { tone: { mode: 'exposed' } },
        contextDocIds: ['d1'], systemPromptDocId: 'd2', note: '메모',
      }],
    });
  });

  test('새 단계는 _id 없이, 이름·설명은 trim', () => {
    const form = { ...toEditorState(null), name: '  새 절차 ', steps: [newEditorStep({ _id: 'w9', name: '이미지' })] };
    const payload = buildSequencePayload(form);
    expect(payload.name).toBe('새 절차');
    expect(payload.steps[0]).toEqual({
      workboardId: 'w9', autoInject: true, inputs: {}, inputSources: {}, contextDocIds: [], systemPromptDocId: undefined, note: '',
    });
  });

  test('새 단계마다 다른 clientKey', () => {
    expect(newEditorStep({ _id: 'w' }).clientKey).not.toBe(newEditorStep({ _id: 'w' }).clientKey);
  });
});

describe('setFieldMode — 기본 출처와 같으면 저장하지 않는다', () => {
  const field = { name: 'quality', defaultMode: 'exposed' };

  test('기본과 다르면 저장, 되돌리면 지운다', () => {
    const locked = setFieldMode({ inputSources: {} }, field, 'locked');
    expect(locked.inputSources).toEqual({ quality: { mode: 'locked' } });
    expect(setFieldMode(locked, field, 'exposed').inputSources).toEqual({});
  });
});

describe('실행 화면 입력', () => {
  const steps = [
    {
      _id: 's1',
      fields: [
        { name: 'prompt', label: '프롬프트', type: 'string', required: true, mode: 'exposed', defaultValue: undefined },
        { name: 'quality', label: '품질', type: 'select', mode: 'exposed', defaultValue: 'medium' },
      ],
    },
    {
      _id: 's2',
      fields: [
        { name: 'prompt', label: '프롬프트', type: 'string', required: true, mode: 'previous' },
        { name: 'start_image', label: '시작 이미지', type: 'image', required: true, mode: 'exposed', defaultValue: [] },
      ],
    },
  ];

  test('초기값은 노출 필드만, 기본값이 없으면 빈 값', () => {
    expect(initialRunValues(steps)).toEqual({
      s1: { prompt: '', quality: 'medium' },
      s2: { start_image: [] },
    });
  });

  test('필수 노출 필드 중 빈 것', () => {
    expect(missingRequiredInputs(steps, initialRunValues(steps))).toEqual([
      { stepIndex: 0, label: '프롬프트' },
      { stepIndex: 1, label: '시작 이미지' },
    ]);
  });

  test('요청 본문 — 첨부는 id 만, 앞 단계 필드는 싣지 않는다', () => {
    const values = { s1: { prompt: '고양이', quality: 'low' }, s2: { start_image: [{ imageId: 'i1', image: { url: 'x' } }], prompt: '무시' } };
    expect(buildRunInputs(steps, values)).toEqual({
      s1: { prompt: '고양이', quality: 'low' },
      s2: { start_image: [{ imageId: 'i1' }] },
    });
  });

  test('같은 입력으로 새로 실행 — 노출 필드의 이전 값, 첨부는 다시 고르게, 옛 기록은 첫 프롬프트만', () => {
    const prefilled = applyRunPrefill(initialRunValues(steps), steps, {
      runInputs: { s1: { quality: 'low', prompt: '이전' }, s2: { start_image: [{ imageId: 'i1' }] } },
    });
    expect(prefilled).toEqual({ s1: { prompt: '이전', quality: 'low' }, s2: { start_image: [] } });

    const legacy = applyRunPrefill(initialRunValues(steps), steps, { initialPrompt: '옛 입력' });
    expect(legacy.s1.prompt).toBe('옛 입력');
  });

  test('실행 기록 표시 한 줄', () => {
    expect(describeRunInput([{ imageId: 'a' }, { imageId: 'b' }], 'image')).toBe('이미지 2개');
    expect(describeRunInput([], 'video')).toBe('첨부 없음');
    expect(describeRunInput(true, 'boolean')).toBe('켜짐');
    expect(describeRunInput('', 'string')).toBe('(비어 있음)');
    expect(describeRunInput('가'.repeat(250), 'string')).toHaveLength(201);
  });
});

describe('moveItem', () => {
  test('옮긴 새 배열, 범위 밖은 원본 그대로', () => {
    const list = ['a', 'b', 'c'];
    expect(moveItem(list, 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(list, 2, 1)).toEqual(['a', 'c', 'b']);
    expect(moveItem(list, 0, -1)).toBe(list);
    expect(list).toEqual(['a', 'b', 'c']);
  });
});

// 실행 상세에서 단계의 결과로 이어 가기 (#1437) — 이어 갈 판은 단계에 붙어 온 판으로 읽는다.
// 단계에 딸려 온 작업 · 대화에는 판의 식별자만 적혀 있다 (지금 접근할 수 있는지를 알려 주지 않는다)
describe('stepContinuations — 실행 상세의 계속하기 · 대화 이어가기', () => {
  const BOARD = 'a'.repeat(24);
  const shown = { _id: BOARD, name: '그림 판', workboardType: 'image', outputFormat: 'image' };
  const withheld = { _id: BOARD };
  const job = { _id: 'j1', workboardId: BOARD, inputData: { prompt: 'p' }, resultImages: [] };
  const conversation = { _id: 'c1', workboardId: BOARD, model: 'gpt-x' };

  test('계속하기에 넘기는 작업은 판 자리에 단계의 판을 싣는다 — 표시 · 식별자만 · 지워진 판 그대로', () => {
    for (const board of [shown, withheld, null]) {
      const out = stepContinuations({ workboardId: board, imageGenerationJobId: job });
      expect(out.job).toBe(job);
      expect(out.continueJob).toEqual({ ...job, workboardId: board });
      // 받은 작업은 고치지 않는다
      expect(job.workboardId).toBe(BOARD);
    }
  });

  test('대화 이어가기는 표시가 실린 판의 대화만이다 — 주소의 판은 단계에 붙어 온 판이다', () => {
    expect(stepContinuations({ workboardId: shown, conversationJobId: conversation }).conversationPath)
      .toBe(`/prompt-generate/${BOARD}?conversationId=c1`);
    // 지금 접근할 수 없는 판 · 지워진 판 · 붙어 오지 않은 값(식별자만 적힌 글)
    for (const board of [withheld, null, undefined, BOARD, {}]) {
      const out = stepContinuations({ workboardId: board, conversationJobId: conversation });
      expect(out.conversation).toBe(conversation);
      expect(out.conversationPath).toBeNull();
    }
  });

  test('딸려 온 작업 · 대화가 없으면(식별자만 · 없음) 이어 갈 것도 없다', () => {
    for (const step of [{ workboardId: shown }, { workboardId: shown, imageGenerationJobId: 'j1', conversationJobId: 'c1' }, { workboardId: shown, imageGenerationJobId: null, conversationJobId: null }, {}, null, undefined]) {
      expect(stepContinuations(step)).toEqual({ job: null, conversation: null, continueJob: null, conversationPath: null });
    }
  });
});
