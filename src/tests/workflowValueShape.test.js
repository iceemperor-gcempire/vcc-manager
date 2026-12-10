/**
 * 워크플로에 넣는 값은 글 · 수 · 참거짓뿐이다 (#1460).
 *
 * 자리표가 값 전체인 자리(`"text": "{{##prompt##}}"`)에는 입력의 값이 그대로 들어간다. 그 값이 목록이나 객체면 ComfyUI 는 그것을
 * 노드의 연결 · 구조로 읽는다 — 그런 값이 든 입력으로는 워크플로를 만들지 않는다.
 *
 * 이 파일이 지키는 것:
 *   1. 목록 · 객체가 자리표 전체를 대신하게 되는 입력은 정해 둔 오류로 멈춘다 (사유에는 자리표의 이름만 적힌다)
 *   2. 글 · 수 · 참거짓은 전과 같이 들어가고, 워크플로의 노드와 입력의 이름은 판의 것 그대로다
 *   3. 판의 워크플로가 그대로는 JSON 으로 읽히지 않을 때 쓰는 글 치환 경로에서도, 넣는 글이 구조를 바꾸지 못한다
 */
const { injectInputsIntoWorkflow } = require('../services/queueService');

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const FIELDS = [
  { name: 'base_model', label: '모델', type: 'baseModel', defaultValue: 'models/default.safetensors' },
  { name: 'style', label: '스타일', type: 'string' },
  { name: 'steps', label: '스텝', type: 'number', defaultValue: 4 },
  { name: 'mode', label: '모드', type: 'select', options: [{ key: 'a', value: 'a' }] },
  { name: 'fast', label: '빠르게', type: 'boolean' },
  { name: 'count', label: '기본값 없는 수', type: 'number' },
];
const board = { additionalInputFields: FIELDS };
const GRAPH = {
  1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: '{{##base_model##}}' } },
  2: { class_type: 'CLIPTextEncode', inputs: { text: '{{##prompt##}}', clip: ['1', 1] } },
  3: { class_type: 'CLIPTextEncode', inputs: { text: '{{##negative_prompt##}}', clip: ['1', 1] } },
  4: { class_type: 'EmptyLatentImage', inputs: { width: '{{##width##}}', height: '{{##height##}}' } },
  5: { class_type: 'Sampler', inputs: { seed: '{{##seed##}}', steps: '{{##steps##}}', fast: '{{##fast##}}', style: '{{##style##}}', mode: '{{##mode##}}', note: 'style={{##style##}} mode={{##mode##}}' } },
  6: { class_type: 'Count', inputs: { count: '{{##count##}}' } },
};
const template = JSON.stringify(GRAPH);
const inject = (inputData, wb = board, text = template) => injectInputsIntoWorkflow(text, { userId: 'a1'.repeat(12), prompt: 'a cat', ...inputData }, wb, {});
/** 워크플로의 뼈대 — 노드 번호 · 종류 · 입력 이름, 그리고 다른 노드로 이어진 입력(목록) */
const shapeOf = (workflow) => Object.fromEntries(Object.entries(workflow).map(([id, node]) => [id, {
  class_type: node.class_type,
  inputs: Object.keys(node.inputs).sort(),
  links: Object.entries(node.inputs).filter(([, value]) => typeof value === 'object' && value !== null).map(([name, value]) => `${name}→${JSON.stringify(value)}`),
}]));
const BASE_SHAPE = shapeOf(GRAPH);

describe('글 · 수 · 참거짓은 전과 같이 들어간다', () => {
  test('값의 종류가 그대로다 — 글 자리에는 글, 수 자리에는 수, 스위치 자리에는 참거짓', async () => {
    const { workflowJson } = await inject({
      negativePrompt: 'blurry', seed: 7, imageSize: '768x512',
      additionalParams: { base_model: 'models/x.safetensors', style: 'ink', steps: 8, mode: 'a', fast: true },
    });
    expect(workflowJson[1].inputs.ckpt_name).toBe('models/x.safetensors');
    expect(workflowJson[2].inputs.text).toBe('a cat');
    expect(workflowJson[3].inputs.text).toBe('blurry');
    expect(workflowJson[4].inputs).toEqual({ width: 768, height: 512 });
    expect(workflowJson[5].inputs).toEqual({ seed: 7, steps: 8, fast: true, style: 'ink', mode: 'a', note: 'style=ink mode=a' });
    expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
  });

  test('기본값이 없는 수 칸은 보내지 않으면 0 이, 수가 아닌 글을 보내도 0 이 들어간다', async () => {
    expect((await inject({})).workflowJson[6].inputs.count).toBe(0);
    expect((await inject({ additionalParams: { count: 'abc' } })).workflowJson[6].inputs.count).toBe(0);
    expect((await inject({ additionalParams: { count: '2.5' } })).workflowJson[6].inputs.count).toBe(2.5);
  });

  test('모델을 {key, value} 로 보내면 그 값(글)이 들어간다', async () => {
    const { workflowJson } = await inject({ additionalParams: { base_model: { key: '표시 이름', value: 'models/y.safetensors' } } });
    expect(workflowJson[1].inputs.ckpt_name).toBe('models/y.safetensors');
  });

  test('글 칸 · 선택 칸에 목록을 보내면 글로 바뀌어 들어간다 — 연결이 되지 않는다', async () => {
    const { workflowJson } = await inject({ additionalParams: { style: ['1', 0], mode: ['1', 0] } });
    expect(workflowJson[5].inputs.style).toBe('1,0');
    expect(workflowJson[5].inputs.mode).toBe('1,0');
    expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
  });

  test('프롬프트에 따옴표 · 중괄호 · 자리표 글자가 있어도 글로만 들어간다', async () => {
    const tricky = '"}, "9": {"class_type": "X", "inputs": {}} {{##seed##}} \\\\ $& $\' $`';
    const { workflowJson } = await inject({ prompt: tricky, negativePrompt: tricky });
    expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
    // 자리표가 값 전체인 자리에는 보낸 글이 한 글자도 바뀌지 않고 들어간다
    expect(workflowJson[2].inputs.text).toBe(tricky);
    expect(workflowJson[3].inputs.text).toBe(tricky);
  });
});

describe('목록 · 객체가 자리표 전체를 대신하게 되는 입력은 멈춘다', () => {
  const LINK = ['1', 0];
  const NO_MODEL_FIELD = { additionalInputFields: FIELDS.filter((field) => field.type !== 'baseModel') };

  test('모델 칸이 있는 판에서는 모델 칸의 값이 글로 바뀌어 들어간다 — 목록을 보내도 연결이 되지 않는다', async () => {
    for (const inputData of [{ aiModel: LINK, additionalParams: { base_model: '' } }, { additionalParams: { base_model: LINK } }, { additionalParams: { base_model: { key: 'k', value: LINK } } }]) {
      const { workflowJson } = await inject(inputData);
      expect(workflowJson[1].inputs.ckpt_name).toBe('1,0');
      expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
    }
  });

  test('모델 칸이 없는 판에서 최상위 모델을 글로 보내면 그 글이 들어간다', async () => {
    const { workflowJson } = await inject({ aiModel: 'models/z.safetensors' }, NO_MODEL_FIELD);
    expect(workflowJson[1].inputs.ckpt_name).toBe('models/z.safetensors');
  });
  const cases = [
    ['프롬프트에 목록', { prompt: LINK }, 'prompt'],
    ['프롬프트에 객체', { prompt: { a: 1 } }, 'prompt'],
    ['부정 프롬프트에 목록', { negativePrompt: LINK }, 'negative_prompt'],
    ['부정 프롬프트에 객체', { negativePrompt: { __value__: 'x' } }, 'negative_prompt'],
    // 모델 칸이 없는 판에서는 최상위의 모델 값이 그대로 모델 자리에 들어간다
    ['모델 칸이 없는 판 — 최상위 모델에 목록', { aiModel: LINK }, 'base_model', NO_MODEL_FIELD],
    ['모델 칸이 없는 판 — 최상위 모델에 value 가 목록인 객체', { aiModel: { key: 'k', value: LINK } }, 'base_model', NO_MODEL_FIELD],
    ['모델 칸이 없는 판 — 최상위 모델에 value 가 객체인 객체', { aiModel: { value: { a: 1 } } }, 'base_model', NO_MODEL_FIELD],
  ];

  // 줄마다 원소 수가 다르다 — 인자를 이름으로 받지 않는다 (받는 인자가 줄의 원소보다 많으면 jest 가 끝내는 함수를 넘긴다)
  test.each(cases)('%s → 정해 둔 오류. 사유에는 자리표의 이름만 적힌다', async (...row) => {
    const [, inputData, placeholder, wb] = row;
    const error = await inject(inputData, wb || board).then(() => null, (thrown) => thrown);
    expect(error?.name).toBe('WorkflowValueShapeError');
    expect(error.code).toBe('WORKFLOW_VALUE_SHAPE');
    expect(error.message).toBe(`입력 값의 형식이 올바르지 않아 워크플로를 만들 수 없습니다: ${placeholder}`);
    expect(error.resolvedWorkflowString).toBeUndefined();   // 만든 워크플로가 없다
  });

  test('판의 워크플로가 그대로는 JSON 으로 읽히지 않는 경우(글 치환 경로)에도 같은 오류로 멈춘다', async () => {
    const loose = template.replace('"{{##seed##}}"', '{{##seed##}}');   // 따옴표 밖의 자리표 — 그대로는 JSON 이 아니다
    expect(() => JSON.parse(loose)).toThrow();
    const error = await inject({ prompt: LINK }, board, loose).then(() => null, (thrown) => thrown);
    expect(error?.name).toBe('WorkflowValueShapeError');
  });

  test('수 칸에 수가 아닌 값을 보내면 0 이 들어간다 (전과 같다) — 무한대는 멈춘다', async () => {
    const { workflowJson } = await inject({ additionalParams: { steps: ['1', 0] } });
    expect(workflowJson[5].inputs.steps).toBe(1);   // parseFloat('1,0')
    const error = await inject({ additionalParams: { steps: 'Infinity' } }).then(() => null, (thrown) => thrown);
    expect(error?.name).toBe('WorkflowValueShapeError');
    expect(error.message).toMatch(/: steps$/);
  });
});

describe('글 치환 경로 — 판의 워크플로가 그대로는 JSON 으로 읽히지 않을 때', () => {
  // 수 자리의 자리표를 따옴표 밖에 둔 판 (옛 방식)
  const loose = template.replace('"{{##seed##}}"', '{{##seed##}}').replace('"{{##steps##}}"', '{{##steps##}}');

  test('그대로는 JSON 이 아니고, 값을 넣으면 같은 뼈대의 워크플로가 된다', async () => {
    expect(() => JSON.parse(loose)).toThrow();
    const { workflowJson } = await inject({ seed: 11, additionalParams: { steps: 6, style: 'ink' } }, board, loose);
    expect(workflowJson[5].inputs.seed).toBe(11);
    expect(workflowJson[5].inputs.steps).toBe(6);
    expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
  });

  test.each([
    ['치환 무늬 글자', 'cat $& $\' $` $1 $$ dog'],
    ['따옴표와 중괄호', 'x", "evil": {"a": 1}, "y": "'],
    ['역슬래시와 따옴표', 'C:\\\\models\\\\"x"'],
    ['줄바꿈 · 탭', 'line1\nline2\tend\r'],
    ['그 밖의 제어 문자', 'a\bb\fc\u0000d\u001fe\u007f'],
    ['줄 구분 문자(U+2028 · U+2029)', 'a\u2028b\u2029c'],
    ['자리표 글자', '{{##seed##}} {{##prompt##}}'],
  ])('프롬프트에 %s 가 있어도 그 글 그대로 들어가고 뼈대가 같다', async (_name, text) => {
    const { workflowJson } = await inject({ prompt: text, negativePrompt: text, seed: 5, additionalParams: { style: text } }, board, loose);
    expect(shapeOf(workflowJson)).toEqual(BASE_SHAPE);
    if (!text.includes('{{##')) {
      expect(workflowJson[2].inputs.text).toBe(text);
      expect(workflowJson[3].inputs.text).toBe(text);
      expect(workflowJson[5].inputs.style).toBe(text);
    }
  });
});
