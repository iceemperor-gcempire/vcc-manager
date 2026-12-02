const { summarizeComfyError } = require('../services/comfyUIService');

// ComfyUI 가 작업을 거절할 때 돌려주는 본문에서 정해 둔 항목만 고른다 (#1410).
// 본문에는 입력 값 · 선택지 목록 · 예외 문구가 그대로 들어 있고, 이 요약은 로그와 작업 기록, 사용자 화면까지 간다.

const MARK = 'zz-must-not-appear-zz';

const rejected = () => ({
  error: { type: 'prompt_outputs_failed_validation', message: `Prompt outputs failed validation ${MARK}`, details: MARK, extra_info: { note: MARK } },
  node_errors: {
    12: {
      class_type: 'CheckpointLoaderSimple',
      dependent_outputs: [MARK],
      errors: [{
        type: 'value_not_in_list',
        message: `Value not in list ${MARK}`,
        details: `ckpt_name: '${MARK}' not in [${MARK}]`,
        extra_info: { input_name: 'ckpt_name', input_config: [[MARK]], received_value: MARK },
      }],
    },
    7: { class_type: 'KSampler', errors: [{ type: 'required_input_missing', extra_info: { input_name: 'seed' } }] },
  },
});

describe('summarizeComfyError', () => {
  test('오류 종류 · 노드 번호와 종류 · 입력 이름을 남긴다', () => {
    expect(summarizeComfyError(rejected())).toBe(
      'type=prompt_outputs_failed_validation · node 7 KSampler [required_input_missing:seed] · node 12 CheckpointLoaderSimple [value_not_in_list:ckpt_name]'
    );
  });

  test('본문의 문구 · 값 · 선택지 목록은 옮기지 않는다', () => {
    expect(summarizeComfyError(rejected())).not.toContain(MARK);
  });

  test('식별자 모양이 아닌 값은 버린다', () => {
    const data = { error: { type: `bad\n${MARK}` }, node_errors: { [`x\n${MARK}`]: { class_type: `{${MARK}}`, errors: [{ type: `<${MARK}>`, extra_info: { input_name: 'a'.repeat(200) } }] } } };
    const text = summarizeComfyError(data);
    expect(text).toBe('node ?');
    expect(text).not.toContain(MARK);
  });

  test('노드는 10개, 노드마다 오류는 5개까지', () => {
    const node_errors = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i + 1), { class_type: 'N', errors: Array.from({ length: 9 }, (_, j) => ({ type: `t${j}` })) }]));
    const text = summarizeComfyError({ node_errors });
    expect(text).toContain('node 10 N [t0, t1, t2, t3, t4]');
    expect(text).not.toContain('node 11 ');
    expect(text).not.toContain('t5');
    expect(text).toContain('(노드 25개 중 10개)');
  });

  test.each([[undefined], [null], ['<html>'], [42], [[]], [{}], [{ error: MARK, node_errors: MARK }]])('본문이 기대한 모양이 아니면 빈 글 (%p)', (data) => {
    expect(summarizeComfyError(data)).toBe('');
  });

  test('읽을 때 던지는 본문에도 던지지 않는다', () => {
    const data = {};
    Object.defineProperty(data, 'error', { get() { throw new Error(MARK); } });
    expect(summarizeComfyError(data)).toBe('');
  });
});
