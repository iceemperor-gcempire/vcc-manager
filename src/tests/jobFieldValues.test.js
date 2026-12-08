/**
 * 생성 작업의 입력에서 판의 칸마다 값 하나를 읽는다 (#1435) — services/jobFieldValues.
 *
 * 읽는 순서가 그 파일 하나에 있다는 것은 jobFieldValuesGuard.test.js 가 소스로 보고, 요청 → 저장 → 실행을 지나며 검사 · 기록 · 실행이
 * 같은 값을 쓰는지는 jobInputOneValue.test.js 가 입력 꼴의 표로 본다. 여기서는 순서 그 자체를 본다.
 */
const { jobValuesOf, plain, isBlank, BUILT_INS, FIELD_ALIASES } = require('../services/jobFieldValues');
const ImageGenerationJob = require('../models/ImageGenerationJob');

const board = (over = {}) => ({
  defaultNegativePrompt: '판의 기본 부정',
  additionalInputFields: [
    { name: 'base_model', type: 'baseModel', defaultValue: 'd/model' },
    { name: 'image_size', type: 'select', defaultValue: '1344x768' },
    { name: 'steps', type: 'select', defaultValue: '8' },
    { name: 'strength', type: 'number', defaultValue: 0.5 },
    { name: 'flag', type: 'boolean', defaultValue: true },
    { name: 'output_format', type: 'select', defaultValue: 'png' },
    { name: 'bare', type: 'string' },
  ],
  ...over,
});
const read = (inputData, wb = board()) => jobValuesOf(wb, inputData);

describe('칸의 값 — 칸에 적힌 값, 없으면 짝인 내장 입력, 없으면 판의 기본값', () => {
  test('칸 이름으로 적힌 값이 먼저다', () => {
    expect(read({ additionalParams: { steps: '4' } }).of('steps')).toBe('4');
    expect(read({ additionalParams: { steps: { key: '4', value: '4' } } }).of('steps')).toEqual({ key: '4', value: '4' }); // 싸인 채로 돌려준다
  });

  test('보내지 않았으면 판의 기본값이고, 기본값도 없으면 undefined 다', () => {
    const values = read({ additionalParams: {} });
    expect([values.of('steps'), values.sent('steps')]).toEqual(['8', undefined]);
    expect([values.of('strength'), values.of('flag')]).toEqual([0.5, true]);
    expect([values.of('bare'), values.sent('bare')]).toEqual([undefined, undefined]);
  });

  test.each([['빈 글', ''], ['null', null], ['0', 0], ['false', false]])('칸에 적힌 %s 은 보낸 값이다 — 기본값으로 바꾸지 않는다', (_n, value) => {
    const values = read({ additionalParams: { steps: value, strength: value, flag: value } });
    expect([values.of('steps'), values.of('strength'), values.of('flag')]).toEqual([value, value, value]);
    expect(values.sent('steps')).toBe(value);
  });

  test('undefined 로 적힌 칸은 보내지 않은 것이다', () => {
    expect(read({ additionalParams: { steps: undefined } }).of('steps')).toBe('8');
  });

  test('입력 최상위에 칸 이름으로 적힌 값은 읽지 않는다', () => {
    const values = read({ steps: '99', strength: 9, flag: false, bare: 'x', base_model: 'top/model', image_size: '1x1', additionalParams: {} });
    expect([values.of('steps'), values.of('strength'), values.of('flag'), values.of('bare')]).toEqual(['8', 0.5, true, undefined]);
    expect([values.model, values.imageSize]).toEqual(['d/model', '1344x768']);
  });

  test('판에 없는 이름으로 적힌 값은 읽지 않는다', () => {
    const values = read({ additionalParams: { n: 10, quality: 'high', seed: 7, negative_prompt: 'x', imageSize: '1x1' } });
    expect([values.of('n'), values.sent('n'), values.of('quality'), values.field('n')]).toEqual([undefined, undefined, undefined, null]);
    expect([values.seed, values.negativePrompt, values.imageSize]).toEqual([undefined, '판의 기본 부정', '1344x768']);
  });

  test.each([
    ['목록', ['a']], ['글', 'steps'], ['수', 5], ['null', null], ['없다', undefined],
  ])('additionalParams 가 객체가 아니면(%s) 칸 값이 없는 것으로 읽는다', (_n, additionalParams) => {
    const values = read({ additionalParams });
    expect([values.of('steps'), values.sent('steps')]).toEqual(['8', undefined]);
  });

  test('객체가 직접 가진 이름만 읽는다 — 물려받은 이름(length · constructor · toString)은 칸 값이 아니다', () => {
    const wb = { additionalInputFields: [{ name: 'length', type: 'select', defaultValue: '124' }, { name: 'constructor', type: 'string' }, { name: 'toString', type: 'string' }] };
    for (const additionalParams of [{}, ['a', 'b'], 'abc']) {
      const values = jobValuesOf(wb, { additionalParams });
      expect([values.of('length'), values.of('constructor'), values.of('toString')]).toEqual(['124', undefined, undefined]);
    }
    expect(jobValuesOf(wb, { additionalParams: { length: '241' } }).of('length')).toBe('241');
  });

  test('같은 이름의 칸이 둘이면 앞의 칸이다 · 이름 없는 칸은 칸이 아니다', () => {
    const wb = { additionalInputFields: [{ type: 'string' }, null, { name: 'a', type: 'select', defaultValue: '1' }, { name: 'a', type: 'number', defaultValue: 2 }] };
    const values = jobValuesOf(wb, {});
    expect(values.fields.map((f) => f.name)).toEqual(['a', 'a']);
    expect([values.field('a').type, values.of('a')]).toEqual(['select', '1']);
  });

  test('판 · 입력이 없거나 객체가 아니어도 던지지 않는다', () => {
    for (const [wb, input] of [[null, null], [undefined, undefined], [{}, 'x'], [{ additionalInputFields: 'x' }, []], [board(), 5]]) {
      const values = jobValuesOf(wb, input);
      expect([values.of('steps') === undefined || values.of('steps') === '8', values.prompt, values.seed]).toEqual([true, undefined, undefined]);
    }
  });
});

describe('옛 이름 (#943) — 칸 값이 없을 때만, 비어 있지 않은 값을 읽는다', () => {
  test('표에 적힌 것은 출력 형식 하나다', () => {
    expect(FIELD_ALIASES).toEqual({ output_format: ['outputFormat'] });
  });

  test.each([
    [{ outputFormat: 'webp' }, 'webp'],
    [{ output_format: 'gif', outputFormat: 'webp' }, 'gif'],
    [{ output_format: '', outputFormat: 'webp' }, ''],          // 칸에 빈 값을 보냈다 — 옛 이름으로 넘어가지 않는다
    [{ output_format: null, outputFormat: 'webp' }, null],
    [{ outputFormat: '' }, 'png'],                              // 옛 이름의 빈 값은 보내지 않은 것이다
    [{ output_format: undefined, outputFormat: 'webp' }, 'webp'],   // undefined 로 적힌 칸은 없는 칸이다 — 저장되며 사라지는 꼴이라 저장 전과 후에 같은 값이 읽힌다
    [{}, 'png'],
  ])('%j → %j', (additionalParams, expected) => {
    expect(read({ additionalParams }).of('output_format')).toBe(expected);
  });

  test('입력 최상위의 옛 이름은 읽지 않는다 · 판에 그 칸이 없으면 옛 이름도 읽지 않는다', () => {
    expect(read({ outputFormat: 'webp', additionalParams: {} }).of('output_format')).toBe('png');
    expect(jobValuesOf({ additionalInputFields: [] }, { additionalParams: { outputFormat: 'webp' } }).of('output_format')).toBeUndefined();
  });
});

describe('모델 — 모델 칸 ↔ aiModel (#1174)', () => {
  test.each([
    ['칸 값이 먼저다', { aiModel: 'top/m', additionalParams: { base_model: 'field/m' } }, 'field/m', 'field/m'],
    ['칸 값이 없으면 aiModel', { aiModel: 'top/m', additionalParams: {} }, 'top/m', 'top/m'],
    ['칸에 적힌 빈 글은 보내지 않은 것이다', { aiModel: 'top/m', additionalParams: { base_model: '' } }, 'top/m', 'top/m'],
    ['칸에 적힌 null 도', { aiModel: 'top/m', additionalParams: { base_model: null } }, 'top/m', 'top/m'],
    ['안이 빈 { key, value } 도', { aiModel: 'top/m', additionalParams: { base_model: { key: 'k', value: '' } } }, 'top/m', 'top/m'],
    ['둘 다 없으면 보낸 모델은 없고, 실행할 모델은 판 기본값', { additionalParams: {} }, undefined, 'd/model'],
    ['둘 다 비었어도', { aiModel: '', additionalParams: { base_model: '' } }, undefined, 'd/model'],
  ])('%s', (_n, input, sent, runs) => {
    const values = read(input);
    expect([values.modelSent, values.model]).toEqual([sent, runs]);
    // 모델 칸의 값(워크플로의 {{##base_model##}})도 같은 값이다
    expect(values.of('base_model')).toBe(runs);
  });

  test('싸인 값은 싸인 채 돌려준다', () => {
    expect(read({ aiModel: { key: 'k', value: 'top/m' }, additionalParams: {} }).model).toEqual({ key: 'k', value: 'top/m' });
  });

  test('모델 칸은 종류가 baseModel 인 첫 칸이다 — 이름이 무엇이든', () => {
    const wb = { additionalInputFields: [{ name: 'base_model', type: 'string', defaultValue: 'x' }, { name: 'unet', type: 'baseModel', defaultValue: 'd/unet' }] };
    expect(jobValuesOf(wb, { aiModel: 'top/m', additionalParams: {} }).of('unet')).toBe('top/m');
    expect(jobValuesOf(wb, { aiModel: 'top/m', additionalParams: { unet: 'field/m', base_model: 'other' } }).model).toBe('field/m');
    expect(jobValuesOf(wb, { additionalParams: {} }).model).toBe('d/unet');
    // 이름이 base_model 인 다른 칸은 그냥 칸이다 — aiModel 을 받지 않는다
    expect(jobValuesOf(wb, { aiModel: 'top/m', additionalParams: {} }).of('base_model')).toBe('x');
  });

  test('종류가 baseModel 인 칸이 없으면 이름이 base_model 인 칸이 모델 칸이다', () => {
    const wb = { additionalInputFields: [{ name: 'base_model', type: 'select', defaultValue: 'gpt-x' }] };
    expect([jobValuesOf(wb, { aiModel: 'gpt-test' }).model, jobValuesOf(wb, {}).model]).toEqual(['gpt-test', 'gpt-x']);
  });

  test('모델 칸이 없는 판은 최상위 aiModel 이다 — additionalParams 의 base_model 은 판에 없는 이름이라 읽지 않는다', () => {
    const wb = { additionalInputFields: [] };
    expect(jobValuesOf(wb, { aiModel: 'gpt-x', additionalParams: { base_model: 'other' } }).model).toBe('gpt-x');
    expect(jobValuesOf(wb, { additionalParams: { base_model: 'other' } }).model).toBeUndefined();
    expect(jobValuesOf(wb, { aiModel: '' }).modelSent).toBeUndefined();
  });
});

describe('크기 — 크기 칸 ↔ imageSize (#1174 · #1221)', () => {
  test.each([
    ['보낸 칸 값이 먼저', { imageSize: '1x1', additionalParams: { image_size: '832x480' } }, '832x480'],
    ['칸 값이 없으면 imageSize', { imageSize: '768x1344', additionalParams: {} }, '768x1344'],
    ['칸에 적힌 빈 글은 보내지 않은 것이다 — imageSize', { imageSize: '768x1344', additionalParams: { image_size: '' } }, '768x1344'],
    ['칸에 적힌 null 도', { imageSize: '768x1344', additionalParams: { image_size: null } }, '768x1344'],
    ['안 보냈으면 판의 크기 칸 기본값', { additionalParams: {} }, '1344x768'],
    ['둘 다 빈 값이어도', { imageSize: '', additionalParams: { image_size: '' } }, '1344x768'],
  ])('%s', (_n, input, expected) => {
    const values = read(input);
    expect(values.imageSize).toBe(expected);
    // 크기 칸의 값(워크플로의 {{##image_size##}})과 가로 · 세로를 만드는 값이 같다
    expect(values.of('image_size')).toBe(expected);
  });

  test('크기 칸의 이름은 image_size · imageSize 다', () => {
    const wb = { additionalInputFields: [{ name: 'imageSize', type: 'select', defaultValue: '512x512' }] };
    expect(jobValuesOf(wb, { additionalParams: { imageSize: '640x640' } }).imageSize).toBe('640x640');
    expect(jobValuesOf(wb, { additionalParams: { image_size: '640x640' } }).imageSize).toBe('512x512'); // 판에 없는 이름
  });

  test('두 이름의 칸이 다 있는 판은 image_size 가 크기 칸이다 — 판에 적힌 순서와 무관하다', () => {
    const fields = [{ name: 'imageSize', type: 'select', defaultValue: '512x512' }, { name: 'image_size', type: 'select', defaultValue: '1024x1024' }];
    for (const additionalInputFields of [fields, [...fields].reverse()]) {
      const wb = { additionalInputFields };
      expect(jobValuesOf(wb, { additionalParams: { image_size: '1344x768' } }).imageSize).toBe('1344x768');
      expect(jobValuesOf(wb, { additionalParams: {} }).imageSize).toBe('1024x1024');
      expect(jobValuesOf(wb, { imageSize: '640x640', additionalParams: {} }).of('imageSize')).toBe('512x512');   // 다른 이름의 칸은 그냥 칸이다
    }
  });

  test('판에 크기 칸이 없으면 최상위 imageSize, 그것도 없으면 undefined — 경로마다 자기 기본값을 쓴다', () => {
    const wb = { additionalInputFields: [] };
    expect(jobValuesOf(wb, { imageSize: '640x640', additionalParams: { image_size: '1x1' } }).imageSize).toBe('640x640');
    expect(jobValuesOf(wb, { additionalParams: {} }).imageSize).toBeUndefined();
    expect(jobValuesOf({ additionalInputFields: [{ name: 'image_size', type: 'select' }] }, {}).imageSize).toBeUndefined();
  });
});

describe('부정 프롬프트 (#1262)', () => {
  test.each([
    ['보낸 값이 먼저다', { negativePrompt: 'blurry' }, 'blurry'],
    ['빈 글도 값이다 — 칸을 비운 것을 기본값으로 되돌리지 않는다', { negativePrompt: '' }, ''],
    ['보내지 않았으면 판의 기본 부정 프롬프트', {}, '판의 기본 부정'],
    ['null 도 보내지 않은 것이다', { negativePrompt: null }, '판의 기본 부정'],
    ['판에 없는 이름으로 적힌 값은 읽지 않는다', { negativePrompt: 'A', additionalParams: { negative_prompt: 'B', negativePrompt: 'C' } }, 'A'],
  ])('%s', (_n, input, expected) => {
    expect(read(input).negativePrompt).toBe(expected);
  });

  test('판에 기본값이 없으면 undefined — 워커가 읽는 판의 사본이 그렇다', () => {
    expect(jobValuesOf({ additionalInputFields: [] }, {}).negativePrompt).toBeUndefined();
    expect(jobValuesOf({ additionalInputFields: [], defaultNegativePrompt: '' }, {}).negativePrompt).toBeUndefined();
  });

  // 판에 부정 프롬프트 칸이 있으면 내장 부정 프롬프트는 그 칸의 값이다 — 워크플로의 그 칸 자리와 내장 자리, 기록에 같은 값이 들어간다
  test.each([
    ['칸에 보낸 값이 먼저다', { negativePrompt: 'A', additionalParams: { negative_prompt: 'B' } }, 'B', 'B'],
    ['칸에 보낸 빈 글도 값이다', { negativePrompt: 'A', additionalParams: { negative_prompt: '' } }, '', ''],
    ['칸에 보낸 null 은 빈 글이다 — 최상위로 넘어가지 않는다', { negativePrompt: 'A', additionalParams: { negative_prompt: null } }, null, ''],
    ['싸인 값은 벗긴 글이다', { additionalParams: { negative_prompt: { key: 'k', value: 'W' } } }, { key: 'k', value: 'W' }, 'W'],
    ['칸을 보내지 않았으면 최상위의 값', { negativePrompt: 'A', additionalParams: {} }, 'A', 'A'],
    ['최상위의 빈 글도 값이다', { negativePrompt: '', additionalParams: {} }, '', ''],
    ['둘 다 없으면 칸 기본값', { additionalParams: {} }, '칸 기본', '칸 기본'],
  ])('부정 프롬프트 칸이 있는 판 — %s', (_n, input, fieldValue, builtIn) => {
    const wb = board({ additionalInputFields: [{ name: 'negative_prompt', type: 'string', defaultValue: '칸 기본' }] });
    const values = jobValuesOf(wb, input);
    expect(values.of('negative_prompt')).toEqual(fieldValue);
    expect(values.negativePrompt).toBe(builtIn);
  });

  test('부정 프롬프트 칸에 기본값이 없으면 판의 기본 부정 프롬프트다 — 칸의 값도 내장 값도', () => {
    const wb = board({ additionalInputFields: [{ name: 'negative_prompt', type: 'string' }] });
    const values = jobValuesOf(wb, { additionalParams: {} });
    expect([values.of('negative_prompt'), values.negativePrompt]).toEqual(['판의 기본 부정', '판의 기본 부정']);
    const bare = jobValuesOf({ additionalInputFields: [{ name: 'negative_prompt', type: 'string' }] }, { additionalParams: {} });
    expect([bare.of('negative_prompt'), bare.negativePrompt]).toEqual([undefined, undefined]);
  });
});

describe('그 밖의 내장 입력', () => {
  test('프롬프트는 최상위의 글이다 — 이름이 prompt 인 칸이 있어도', () => {
    const wb = { additionalInputFields: [{ name: 'prompt', type: 'string', defaultValue: 'd' }] };
    expect(jobValuesOf(wb, { prompt: 'P', additionalParams: { prompt: 'Q' } }).prompt).toBe('P');
    // 그 칸의 값은 칸에 보낸 값 → 최상위의 프롬프트 → 칸 기본값이다
    expect(jobValuesOf(wb, { prompt: 'P', additionalParams: { prompt: 'Q' } }).of('prompt')).toBe('Q');
    expect(jobValuesOf(wb, { prompt: 'P', additionalParams: {} }).of('prompt')).toBe('P');
    expect(jobValuesOf(wb, { prompt: '', additionalParams: {} }).of('prompt')).toBe('d');
  });

  test('시드는 최상위에 적혀 있으면 그 값이다. 최상위에 없을 때만 판의 시드 칸에 보낸 값이다', () => {
    expect(read({ seed: 5 }).seed).toBe(5);
    expect(read({ seed: 5, additionalParams: { seed: 7 } }).seed).toBe(5);          // 판에 없는 이름
    expect(read({ additionalParams: { seed: 7 } }).seed).toBeUndefined();           // 판에 없는 이름
    expect(read({}).seed).toBeUndefined();
    const wb = { additionalInputFields: [{ name: 'seed', type: 'number' }] };
    // 화면 · MCP 는 시드를 최상위로 보낸다 — 워커가 실제로 쓴 시드를 최상위에 얹어 적는 값도 이 순서로 읽힌다
    expect(jobValuesOf(wb, { seed: 42, additionalParams: { seed: -9 } }).seed).toBe(42);
    expect(jobValuesOf(wb, { seed: null, additionalParams: { seed: 7 } }).seed).toBeNull();   // 최상위에 적힌 빈 값은 "무작위"다
    expect(jobValuesOf(wb, { additionalParams: { seed: 7 } }).seed).toBe(7);
    expect(jobValuesOf(wb, { additionalParams: {} }).seed).toBeUndefined();
    // 시드 칸의 값은 칸에 보낸 값 → 최상위 → 칸 기본값이다
    expect(jobValuesOf(wb, { seed: 42, additionalParams: { seed: -9 } }).of('seed')).toBe(-9);
    expect(jobValuesOf(wb, { seed: 42, additionalParams: {} }).of('seed')).toBe(42);
  });

  test.each([
    ['stylePreset', 'style_preset'], ['upscaleMethod', 'upscale_method'], ['referenceImageMethod', 'reference_image_method'],
  ])('%s — 최상위의 값이고, 판에 %s 칸이 있으면 그 칸에 보낸 값이 먼저다', (key, fieldName) => {
    expect(read({ [key]: 'top', additionalParams: { [fieldName]: 'ignored' } })[key]).toBe('top');
    const wb = { additionalInputFields: [{ name: fieldName, type: 'select', defaultValue: 'd' }] };
    expect(jobValuesOf(wb, { [key]: 'top', additionalParams: { [fieldName]: 'field' } })[key]).toBe('field');
    expect(jobValuesOf(wb, { [key]: 'top', additionalParams: {} })[key]).toBe('top');
    expect(jobValuesOf(wb, { additionalParams: {} })[key]).toBeUndefined();   // 기록에는 보낸 값만 — 칸 기본값은 칸의 값으로 읽는다
    expect(jobValuesOf(wb, { additionalParams: {} }).of(fieldName)).toBe('d');
  });

  test('짝의 표 — 내장 입력 여덟과 그 칸의 이름', () => {
    expect(Object.keys(BUILT_INS).sort()).toEqual(['aiModel', 'imageSize', 'negativePrompt', 'prompt', 'referenceImageMethod', 'seed', 'stylePreset', 'upscaleMethod']);
    expect(Object.entries(BUILT_INS).filter(([, rule]) => rule.blankIsUnsent).map(([key]) => key)).toEqual(['aiModel', 'imageSize']);
    // 한 이름이 두 내장 입력의 짝이 되지 않는다
    const names = Object.values(BUILT_INS).flatMap((rule) => rule.names || []);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('스위치 칸 — 워크플로에 넣는 값과 같은 식으로 읽는다', () => {
  test.each([
    [true, true], ['true', true], ['false', true], [1, true], [{ key: 'k', value: true }, true],
    [false, false], ['', false], [null, false], [0, false], [{ key: 'k', value: false }, false],
  ])('칸에 %j 를 보내면 %j', (value, on) => {
    expect(read({ additionalParams: { flag: value } }).switchOn('flag')).toBe(on);
  });

  test('보내지 않았으면 판의 기본값이다 · 판에 없는 칸은 꺼진 것이다', () => {
    expect(read({ additionalParams: {} }).switchOn('flag')).toBe(true);
    expect(read({ additionalParams: { nope: true } }).switchOn('nope')).toBe(false);
  });
});

describe('저장된 작업 문서의 입력도 같은 값으로 읽힌다', () => {
  // 재시도는 작업 문서의 입력(Mongoose 가 만든 객체)을, 워커는 그 문서를 JSON 으로 바꾼 값을 넘긴다
  const INPUT = {
    prompt: 'P', negativePrompt: '', aiModel: 'top/m', imageSize: '768x1344', seed: 5,
    additionalParams: { steps: '4', strength: 0, flag: false, base_model: '', image_size: null },
  };
  const pick = (values) => ({
    prompt: values.prompt, negativePrompt: values.negativePrompt, model: values.model, modelSent: values.modelSent, imageSize: values.imageSize, seed: values.seed,
    steps: values.of('steps'), strength: values.of('strength'), flag: values.of('flag'), format: values.of('output_format'), on: values.switchOn('flag'),
  });

  test('만든 입력 · 문서의 입력 · 문서를 JSON 으로 바꾼 입력', () => {
    const doc = new ImageGenerationJob({ userId: 'a'.repeat(24), workboardId: 'b'.repeat(24), inputData: INPUT });
    const expected = {
      prompt: 'P', negativePrompt: '', model: 'top/m', modelSent: 'top/m', imageSize: '768x1344', seed: 5,
      steps: '4', strength: 0, flag: false, format: 'png', on: false,
    };
    expect(pick(read(INPUT))).toEqual(expected);
    expect(pick(read(doc.inputData))).toEqual(expected);
    expect(pick(read(JSON.parse(JSON.stringify(doc.toObject().inputData))))).toEqual(expected);
  });
});

describe('값을 다루는 두 함수', () => {
  test('plain — 싸인 값이면 안의 값', () => {
    expect([plain({ key: 'k', value: 'v' }), plain({ key: 'k' }), plain('v'), plain(null), plain(0), plain(['a'])]).toEqual(['v', { key: 'k' }, 'v', null, 0, ['a']]);
  });

  test('isBlank — 없다 · null · 빈 글 (싸인 값은 안의 값으로)', () => {
    expect([undefined, null, '', { value: '' }, { value: null }].map(isBlank)).toEqual([true, true, true, true, true]);
    expect([0, false, ' ', [], {}, { value: 0 }].map(isBlank)).toEqual([false, false, false, false, false, false]);
  });
});
