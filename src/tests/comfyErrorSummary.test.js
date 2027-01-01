const { summarizeComfyError } = require('../services/comfyUIService');

// ComfyUI 가 작업을 거절할 때 돌려주는 본문에서 진단에 쓸 것만 고른다 (#1410).
// 본문에는 입력 값 · 선택지 목록 · 예외 문구가 그대로 들어 있고, 이 요약은 로그와 작업 기록, 사용자 화면까지 간다.
// 응답이 준 글을 믿지 않는다 — 종류는 아는 이름만, 노드와 입력은 우리가 보낸 워크플로에 있는 것만 적는다.

const MARK = 'zz-must-not-appear-zz';
const SAFE_LOOKING = 'looks_like_an_identifier';   // 식별자처럼 생겼어도 우리가 보낸 것이 아니면 적지 않는다

const workflow = () => ({
  7: { class_type: 'KSampler', inputs: { seed: 1, model: ['12', 0] } },
  12: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
});

const rejected = () => ({
  error: { type: 'prompt_outputs_failed_validation', message: `Prompt outputs failed validation ${MARK}`, details: MARK, extra_info: { note: MARK } },
  node_errors: {
    12: {
      class_type: SAFE_LOOKING,
      dependent_outputs: [MARK],
      errors: [{
        type: 'value_not_in_list',
        message: `Value not in list ${MARK}`,
        details: `ckpt_name: '${MARK}' not in [${MARK}]`,
        extra_info: { input_name: 'ckpt_name', input_config: [[MARK]], received_value: MARK },
      }],
    },
    7: { class_type: 'KSampler', errors: [{ type: 'required_input_missing', extra_info: { input_name: 'positive' } }] },
  },
});

describe('summarizeComfyError', () => {
  test('오류 종류 · 노드 번호와 종류 · 입력 이름을 남긴다 — 노드 종류는 보낸 워크플로에서 읽는다', () => {
    expect(summarizeComfyError(rejected(), workflow())).toBe(
      'type=prompt_outputs_failed_validation · node 7 KSampler [required_input_missing:positive] · node 12 CheckpointLoaderSimple [value_not_in_list:ckpt_name]'
    );
  });

  test('본문의 문구 · 값 · 선택지 목록은 옮기지 않는다', () => {
    const text = summarizeComfyError(rejected(), workflow());
    expect(text).not.toContain(MARK);
    expect(text).not.toContain(SAFE_LOOKING);
  });

  test('없는 노드 종류: 맨 위 오류의 노드 정보로 어느 노드인지 남긴다', () => {
    const data = { error: { type: 'missing_node_type', message: MARK, extra_info: { node_id: '12', class_type: SAFE_LOOKING } }, node_errors: {} };
    expect(summarizeComfyError(data, workflow())).toBe('type=missing_node_type (node 12 CheckpointLoaderSimple)');
  });

  test('이어진 입력이 틀렸을 때: 어느 노드에서 온 것인지 남긴다 — 응답이 아니라 보낸 워크플로의 연결에서 읽는다', () => {
    // 응답은 다른 노드(7 자신)를 가리키지만, 보낸 워크플로에서 model 은 12 에 이어져 있다
    const data = { node_errors: { 7: { errors: [{ type: 'return_type_mismatch', extra_info: { input_name: 'model', linked_node: ['7', 0], received_type: MARK } }] } } };
    expect(summarizeComfyError(data, workflow())).toBe('node 7 KSampler [return_type_mismatch:model ← node 12 CheckpointLoaderSimple]');
  });

  test('빠진 필수 입력의 이름은 보낸 워크플로에 없으니, 짧은 식별자 꼴일 때만 적는다 — 다른 종류의 오류에서는 적지 않는다', () => {
    const missing = (input, type = 'required_input_missing') => summarizeComfyError({ node_errors: { 7: { errors: [{ type, extra_info: { input_name: input } }] } } }, workflow());
    expect(missing('latent_image')).toBe('node 7 KSampler [required_input_missing:latent_image]');
    expect(missing(`bad name ${MARK}`)).toBe('node 7 KSampler [required_input_missing]');
    expect(missing('a'.repeat(65))).toBe('node 7 KSampler [required_input_missing]');
    expect(missing(`x\n${MARK}`)).toBe('node 7 KSampler [required_input_missing]');
    expect(missing('latent_image', 'value_not_in_list')).toBe('node 7 KSampler [value_not_in_list]');
  });

  test('영향받는 출력 노드를 남긴다 (보낸 워크플로에 있는 것만, 3개까지)', () => {
    const data = { node_errors: { 12: { errors: [{ type: 'value_not_in_list', extra_info: { input_name: 'ckpt_name' } }], dependent_outputs: ['7', MARK, '999'] } } };
    expect(summarizeComfyError(data, workflow())).toBe('node 12 CheckpointLoaderSimple [value_not_in_list:ckpt_name] → node 7 KSampler');
  });

  test('보낸 워크플로의 이름이 여러 줄이거나 길면 그대로 적지 않는다', () => {
    const sent = { 1: { class_type: `A\n${MARK}`, inputs: {} }, 2: { class_type: 'B'.repeat(500), inputs: {} } };
    const text = summarizeComfyError({ node_errors: { 1: { errors: [] }, 2: { errors: [] } } }, sent);
    expect(text).toBe('node 1 (이름 80자 초과) · node 2 (이름 80자 초과)');
  });

  test('노드 번호가 여러 줄이거나 길면 그 노드는 적지 않는다', () => {
    const badId = `9\n${MARK}`;
    const longId = 'n'.repeat(2100);
    const sent = { [badId]: { class_type: 'A', inputs: {} }, [longId]: { class_type: 'B', inputs: {} }, 7: { class_type: 'KSampler', inputs: {} } };
    const text = summarizeComfyError({ node_errors: { [badId]: { errors: [] }, [longId]: { errors: [] }, 7: { errors: [] } } }, sent);
    expect(text).toBe('node 7 KSampler · 보낸 워크플로에 없는 노드 2개');
  });

  test('요약 전체가 1,500자를 넘으면 자르고 원래 길이를 적는다', () => {
    const sent = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`n${i}`, { class_type: 'C'.repeat(80), inputs: Object.fromEntries(Array.from({ length: 5 }, (_, j) => [`${'i'.repeat(70)}${j}`, 1])) }]));
    const node_errors = Object.fromEntries(Object.keys(sent).map((id) => [id, { errors: Object.keys(sent[id].inputs).map((input) => ({ type: 'value_not_in_list', extra_info: { input_name: input } })) }]));
    const text = summarizeComfyError({ node_errors }, sent);
    expect(text.length).toBeLessThan(1530);
    expect(text).toMatch(/…\(\d+자\)$/);
  });

  test('모르는 종류 이름은 other 로 — 식별자처럼 생겼어도 옮기지 않는다', () => {
    const data = { error: { type: SAFE_LOOKING }, node_errors: { 7: { errors: [{ type: SAFE_LOOKING, extra_info: { input_name: SAFE_LOOKING } }] } } };
    const text = summarizeComfyError(data, workflow());
    expect(text).toBe('type=other · node 7 KSampler [other]');
    expect(text).not.toContain(SAFE_LOOKING);
  });

  test('보낸 워크플로에 없는 노드는 개수만 적는다', () => {
    // 없는 노드가 앞에 많이 와도 실제 노드를 밀어내지 못한다
    const ghosts = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`ghost${i}`, { errors: [{ type: 'value_not_in_list' }] }]));
    // 실제 노드가 목록의 맨 뒤에 오도록 글자 이름을 쓴다 (숫자 이름은 객체에서 늘 앞에 나온다)
    const sent = { zlast: { class_type: 'KSampler', inputs: {} } };
    expect(Object.keys({ ...ghosts, zlast: {} }).pop()).toBe('zlast');
    expect(summarizeComfyError({ node_errors: { ...ghosts, zlast: { errors: [] } } }, sent)).toBe('node zlast KSampler · 보낸 워크플로에 없는 노드 30개');
    const data = { node_errors: { [SAFE_LOOKING]: { errors: [{ type: 'value_not_in_list' }] }, 999: { errors: [] }, 7: { errors: [] } } };
    const text = summarizeComfyError(data, workflow());
    expect(text).toBe('node 7 KSampler · 보낸 워크플로에 없는 노드 2개');
    expect(text).not.toContain(SAFE_LOOKING);
  });

  test('객체에 원래 있는 이름(constructor · __proto__)을 노드나 입력으로 받아들이지 않는다', () => {
    const data = { error: { type: 'constructor', extra_info: { node_id: '__proto__' } }, node_errors: { constructor: { errors: [{ type: 'toString', extra_info: { input_name: 'hasOwnProperty' } }] }, 7: { errors: [{ type: 'value_not_in_list', extra_info: { input_name: 'constructor' } }] } } };
    expect(summarizeComfyError(data, workflow())).toBe('type=other · node 7 KSampler [value_not_in_list] · 보낸 워크플로에 없는 노드 1개');
  });

  test('노드는 10개, 노드마다 오류는 5개까지 — 줄인 것은 적는다', () => {
    const sent = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i + 1), { class_type: 'N', inputs: {} }]));
    const node_errors = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i + 1), { errors: Array.from({ length: 9 }, () => ({ type: 'value_not_in_list' })) }]));
    const text = summarizeComfyError({ node_errors }, sent);
    expect(text).toContain('node 10 N [value_not_in_list, value_not_in_list, value_not_in_list, value_not_in_list, value_not_in_list, …(9건 중 5건)]');
    expect(text).not.toContain('node 11 ');
    expect(text).toContain('(노드 25개 중 10개)');
    expect(text.length).toBeLessThan(1500);
  });

  test.each([[undefined], [null], ['<html>'], [42], [[]], [{}], [{ error: MARK, node_errors: MARK }], [{ node_errors: [MARK] }]])('본문이 기대한 모양이 아니면 빈 글 (%p)', (data) => {
    expect(summarizeComfyError(data, workflow())).toBe('');
  });

  test('보낸 워크플로를 모르면 종류만 남는다', () => {
    expect(summarizeComfyError(rejected(), undefined)).toBe('type=prompt_outputs_failed_validation · 보낸 워크플로에 없는 노드 2개');
  });

  test('읽을 때 던지는 본문에도 던지지 않는다', () => {
    const data = {};
    Object.defineProperty(data, 'error', { get() { throw new Error(MARK); } });
    expect(summarizeComfyError(data, workflow())).toBe('');
  });
});
