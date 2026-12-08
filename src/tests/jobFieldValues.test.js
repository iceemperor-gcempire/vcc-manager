/**
 * 생성 작업의 입력에서 판의 칸마다 값 하나를 읽는다 (#1435) — services/jobFieldValues.
 *
 * 읽는 순서가 그 파일 하나에 있다는 것은 jobFieldValuesGuard.test.js 가 소스로 보고, 요청 → 저장 → 실행을 지나며 검사 · 기록 · 실행이
 * 같은 값을 쓰는지는 jobInputOneValue.test.js 가 입력 꼴의 표로 본다. 여기서는 순서 그 자체를 본다.
 */
const { jobValuesOf, plain, isBlank, PAIRED, FIELD_ALIASES } = require('../services/jobFieldValues');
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

  test('크기 칸은 이름이 image_size 인 칸이고, 없으면 옛 표기 imageSize 인 칸이다', () => {
    const old = { additionalInputFields: [{ name: 'imageSize', type: 'select', defaultValue: '512x512' }] };
    expect(jobValuesOf(old, { imageSize: '640x640', additionalParams: {} }).of('imageSize')).toBe('640x640');   // 최상위의 크기가 그 칸의 값이다 — 그 칸의 검사를 지난다
    expect(jobValuesOf(old, { imageSize: '640x640', additionalParams: { imageSize: '320x320' } }).imageSize).toBe('320x320');
    expect(jobValuesOf(old, { additionalParams: {} }).imageSize).toBe('512x512');
    // 두 이름의 칸이 다 있는 판은 image_size 가 크기 칸이다 (판에 적힌 순서와 무관하다) — 다른 칸은 그냥 칸이다
    const fields = [{ name: 'imageSize', type: 'select', defaultValue: '512x512' }, { name: 'image_size', type: 'select', defaultValue: '1024x1024' }];
    for (const additionalInputFields of [fields, [...fields].reverse()]) {
      const values = jobValuesOf({ additionalInputFields }, { imageSize: '640x640', additionalParams: {} });
      expect([values.imageSize, values.of('image_size'), values.of('imageSize')]).toEqual(['640x640', '640x640', '512x512']);
    }
  });

  test('한 칸이 두 내장 입력의 짝이 되지 않는다 — 모델 칸은 크기 칸으로 찾지 않는다', () => {
    const wb = { additionalInputFields: [{ name: 'image_size', type: 'baseModel', defaultValue: 'd/model' }] };
    const values = jobValuesOf(wb, { aiModel: 'top/m', imageSize: '640x640', additionalParams: {} });
    expect([values.model, values.imageSize, values.of('image_size')]).toEqual(['top/m', '640x640', 'top/m']);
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
});

describe('짝이 아닌 내장 입력 — 최상위에 적힌 값이다', () => {
  test('프롬프트 · 시드 · 스타일 프리셋 · 업스케일 방식 · 참조 이미지 방식', () => {
    const values = read({ prompt: 'P', seed: 5, stylePreset: 's', upscaleMethod: 'u', referenceImageMethod: 'r', additionalParams: { prompt: 'Q', seed: 7, style_preset: 'x' } });
    expect([values.prompt, values.seed, values.stylePreset, values.upscaleMethod, values.referenceImageMethod]).toEqual(['P', 5, 's', 'u', 'r']);
    const none = read({});
    expect([none.prompt, none.seed, none.stylePreset, none.upscaleMethod, none.referenceImageMethod]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    expect(read({ seed: null }).seed).toBeNull();   // 적힌 그대로 — 빈 값이면 실행기가 무작위로 정한다
  });

  // 판에 내장 입력과 이름이 같은 칸이 있어도 그 칸은 그냥 칸이다 — 내장 입력과 값을 주고받지 않는다
  test.each([
    ['negative_prompt', 'negativePrompt'], ['negativePrompt', 'negativePrompt'], ['seed', 'seed'], ['prompt', 'prompt'],
    ['style_preset', 'stylePreset'], ['upscale_method', 'upscaleMethod'], ['reference_image_method', 'referenceImageMethod'],
  ])('이름이 %s 인 칸 — 칸의 값은 칸에 적힌 값 · 칸 기본값이고, 내장 %s 은 최상위의 값이다', (fieldName, key) => {
    const wb = { additionalInputFields: [{ name: fieldName, type: 'string', defaultValue: '칸 기본' }] };
    const both = jobValuesOf(wb, { [key]: '최상위', additionalParams: { [fieldName]: '칸 값' } });
    expect([both.of(fieldName), both[key]]).toEqual(['칸 값', '최상위']);
    const topOnly = jobValuesOf(wb, { [key]: '최상위', additionalParams: {} });
    expect([topOnly.of(fieldName), topOnly.sent(fieldName), topOnly[key]]).toEqual(['칸 기본', undefined, '최상위']);
    const fieldOnly = jobValuesOf(wb, { additionalParams: { [fieldName]: '칸 값' } });
    expect([fieldOnly.of(fieldName), fieldOnly[key]]).toEqual(['칸 값', undefined]);
    expect(jobValuesOf(wb, { [key]: '최상위', additionalParams: { [fieldName]: '' } }).of(fieldName)).toBe('');   // 빈 값도 보낸 값이다
  });

  test('짝의 표 — 둘이다', () => {
    expect(Object.keys(PAIRED).sort()).toEqual(['aiModel', 'imageSize']);
    const fields = [{ name: 'imageSize', type: 'select' }, { name: 'image_size', type: 'select' }, { name: 'base_model', type: 'string' }, { name: 'unet', type: 'baseModel' }];
    expect([PAIRED.aiModel(fields).name, PAIRED.imageSize(fields).name]).toEqual(['unet', 'image_size']);
    expect([PAIRED.aiModel([fields[2]]).name, PAIRED.aiModel([]), PAIRED.imageSize([fields[0]]).name, PAIRED.imageSize([])]).toEqual(['base_model', undefined, 'imageSize', undefined]);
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
