/**
 * 생성 작업의 칸 값은 하나다 (#1435) — 입력 꼴의 표로, 요청 → 저장 → 실행을 실제 코드로 지나며 본다.
 *
 * 입력 꼴마다: 생성 요청(submitGenerationRequest)을 실제로 부르고, 대기열 입구가 받은 입력을 실제 스키마로 저장한 꼴로 바꿔(storedInputOf),
 * 워커가 쓰는 함수(워크플로 치환 · 모델 서버 호출 인자)에 넣는다. 그리고 판의 정의로 — 코드가 아니라 — 판정한다:
 *   ① 받은 요청은 판의 제한 안의 값으로만 실행된다 (모델 폴더 · LoRA 폴더 · 선택지 · 숫자 범위)
 *   ② 기록한 값과 실행되는 값이 같다 (모델 · 크기 · 부정 프롬프트 — 작업 기록과 결과물의 기록 둘 다)
 *   ③ 요청의 사전 검사와, 저장된 입력을 다시 보는 재시도의 사전 검사가 같은 답을 낸다
 * 줄마다의 결과(받는다 · 무엇으로 막는다)와 실행 값도 적어 둔다 — 순서를 바꾸면 그 줄이 깨진다.
 *
 * 값을 읽는 순서 그 자체는 jobFieldValues.test.js, 읽는 곳이 하나라는 것은 jobFieldValuesGuard.test.js 가 본다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.mock('../middleware/auth', () => ({ userHasWorkboardAccess: () => true }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ServerLoraCache', () => ({ findOne: jest.fn(() => ({ select: () => ({ lean: async () => null }) })) }));
jest.mock('../services/videoAudioGuard', () => ({ findSilentVideoViolation: jest.fn(async () => null) }));
jest.mock('../services/imageOrientationGuard', () => ({ findOrientationViolation: jest.fn(async () => null) }));
jest.mock('../services/gptImageService', () => ({ generateImage: jest.fn(async () => ({ images: [], usage: null })) }));
jest.mock('../services/geminiService', () => ({ generateImage: jest.fn(async () => ({ images: [], usage: null })) }));
jest.mock('../services/dIceAllService', () => ({ generateImage: jest.fn(async () => ({ images: [] })) }));
jest.mock('../services/tagAccess', () => ({ ...jest.requireActual('../services/tagAccess'), usableTagIdsForUserId: jest.fn(async () => []) }));
jest.mock('../services/queueService', () => {
  const actual = jest.requireActual('../services/queueService');
  return { ...actual, addImageGenerationJob: jest.fn(async () => ({ _id: 'job-new', status: 'pending' })) };
});

const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const queueService = require('../services/queueService');
const gptImageService = require('../services/gptImageService');
const geminiService = require('../services/geminiService');
const dIceAllService = require('../services/dIceAllService');
const { submitGenerationRequest } = require('../services/generationRequest');
const { storedInputOf } = require('../services/jobRun');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { findModelFolderViolation } = require('../services/modelFolderGuard');
const { findLoraFieldViolation } = require('../services/loraFolderGuard');
const { jobValuesOf, plain } = require('../services/jobFieldValues');

const WB = 'b1b1b1b1b1b1b1b1b1b1b1b1';
const USER = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const board = {
  _id: WB, isActive: true, outputFormat: 'image', serverId: { _id: 'c1c1c1c1c1c1c1c1c1c1c1c1', isActive: true },
  allowedModelFolders: ['ok/'], allowedLoraFolders: ['good/'], defaultNegativePrompt: 'DEF',
  additionalInputFields: [
    { name: 'base_model', label: '모델', type: 'baseModel', defaultValue: 'ok/default.safetensors' },
    { name: 'image_size', label: '크기', type: 'select', defaultValue: '1024x1024', options: [{ key: 'a', value: '1024x1024' }, { key: 'b', value: '1344x768' }] },
    { name: 'steps', label: '스텝', type: 'select', defaultValue: '8', options: [{ key: '4', value: '4' }, { key: '8', value: '8' }] },
    { name: 'strength', label: '강도', type: 'number', defaultValue: 0.5, validation: { min: 0.1, max: 1 } },
    { name: 'style_lora', label: 'LoRA', type: 'lora' },
    { name: 'note', label: '메모', type: 'string', defaultValue: 'd' },
    { name: 'flag', label: '스위치', type: 'boolean', defaultValue: false },
  ],
};
const template = JSON.stringify({
  1: { inputs: {
    model: '{{##base_model##}}', size: '{{##image_size##}}', width: '{{##width##}}', height: '{{##height##}}',
    steps: '{{##steps##}}', strength: '{{##strength##}}', lora: '{{##style_lora##}}', note: '{{##note##}}', flag: '{{##flag##}}',
    prompt: '{{##prompt##}}', negative: '{{##negative_prompt##}}', seed: '{{##seed##}}',
  } },
});

const ap = (o) => ({ additionalParams: o });
const CASES = {
  // 모델
  m01_top_aiModel_ok: { aiModel: 'ok/a' },
  m02_ap_ok: ap({ base_model: 'ok/a' }),
  m03_top_aiModel_bad: { aiModel: 'bad/x' },
  m04_ap_bad: ap({ base_model: 'bad/x' }),
  m05_aiModel_ok_ap_bad: { aiModel: 'ok/a', ...ap({ base_model: 'bad/x' }) },
  m06_aiModel_bad_ap_ok: { aiModel: 'bad/x', ...ap({ base_model: 'ok/a' }) },
  m07_topname_ok_ap_bad: { base_model: 'ok/a', ...ap({ base_model: 'bad/x' }) },
  m08_topname_bad: { base_model: 'bad/x' },
  m09_topname_ok_aiModel_bad: { base_model: 'ok/a', aiModel: 'bad/x' },
  m10_ap_blank_aiModel_bad: { aiModel: 'bad/x', ...ap({ base_model: '' }) },
  m11_ap_null_aiModel_bad: { aiModel: 'bad/x', ...ap({ base_model: null }) },
  m12_ap_keyvalue_bad: ap({ base_model: { key: 'k', value: 'bad/x' } }),
  m13_aiModel_array: { aiModel: ['bad/x'] },
  m14_all_blank: { aiModel: '', ...ap({ base_model: '' }) },
  m15_nothing: {},
  m16_topname_bad_ap_ok: { base_model: 'bad/x', ...ap({ base_model: 'ok/a' }) },
  m17_ap_keyvalue_ok: ap({ base_model: { key: 'k', value: 'ok/a' } }),
  m18_topname_blank_ap_bad: { base_model: '', ...ap({ base_model: 'bad/x' }) },
  // 크기
  s01_top_ok: { imageSize: '1344x768' },
  s02_ap_ok: ap({ image_size: '1344x768' }),
  s03_top_bad: { imageSize: '999x999' },
  s04_ap_bad: ap({ image_size: '999x999' }),
  s05_top_ok_ap_bad: { imageSize: '1344x768', ...ap({ image_size: '999x999' }) },
  s06_top_bad_ap_ok: { imageSize: '999x999', ...ap({ image_size: '1344x768' }) },
  s07_topname_bad: { image_size: '999x999' },
  s08_ap_camel_bad: ap({ imageSize: '999x999' }),
  s09_ap_blank_top_bad: { imageSize: '999x999', ...ap({ image_size: '' }) },
  s10_ap_null_top_bad: { imageSize: '999x999', ...ap({ image_size: null }) },
  s11_ap_keyvalue_bad: ap({ image_size: { key: 'x', value: '999x999' } }),
  s12_topname_ok_ap_bad: { image_size: '1344x768', ...ap({ image_size: '999x999' }) },
  s13_ap_camel_bad_ap_snake_ok: ap({ imageSize: '999x999', image_size: '1344x768' }),
  // 선택 칸
  t01_ap_ok: ap({ steps: '4' }),
  t02_ap_number: ap({ steps: 4 }),
  t03_ap_bad: ap({ steps: '99' }),
  t04_topname_bad: { steps: '99' },
  t05_topname_ok_ap_bad: { steps: '4', ...ap({ steps: '99' }) },
  t06_ap_blank: ap({ steps: '' }),
  t07_ap_null: ap({ steps: null }),
  t08_ap_keyvalue_bad: ap({ steps: { key: 'a', value: '99' } }),
  t09_ap_zero: ap({ steps: 0 }),
  t10_ap_array: ap({ steps: ['4'] }),
  t11_ap_true: ap({ steps: true }),
  t12_topname_bad_ap_ok: { steps: '99', ...ap({ steps: '4' }) },
  t13_ap_false: ap({ steps: false }),
  t14_ap_keyvalue_blank: ap({ steps: { key: 'a', value: '' } }),
  t15_ap_object_novalue: ap({ steps: { key: 'a' } }),
  // 숫자 칸
  n01_ap_ok: ap({ strength: 0.7 }),
  n02_ap_over: ap({ strength: 5 }),
  n03_ap_text_ok: ap({ strength: '0.7' }),
  n04_ap_text_bad: ap({ strength: 'abc' }),
  n05_topname_over: { strength: 5 },
  n06_ap_blank: ap({ strength: '' }),
  n07_ap_null: ap({ strength: null }),
  n08_ap_keyvalue_over: ap({ strength: { value: 5 } }),
  n09_ap_spaced_over: ap({ strength: ' 5 ' }),
  n10_ap_array: ap({ strength: [0.7] }),
  n11_ap_true: ap({ strength: true }),
  n12_ap_exp: ap({ strength: '1e1' }),
  n13_ap_hex: ap({ strength: '0x10' }),
  n14_ap_zero: ap({ strength: 0 }),
  n15_ap_false: ap({ strength: false }),
  n16_ap_array_over: ap({ strength: [5] }),
  // LoRA 칸
  l01_ap_ok: ap({ style_lora: 'good/a' }),
  l02_ap_bad: ap({ style_lora: 'evil/a' }),
  l03_topname_ok_ap_bad: { style_lora: 'good/a', ...ap({ style_lora: 'evil/a' }) },
  l04_topname_bad: { style_lora: 'evil/a' },
  l05_ap_keyvalue_bad: ap({ style_lora: { value: 'evil/a' } }),
  l06_ap_array_bad: ap({ style_lora: ['evil/a'] }),
  l07_ap_nested: ap({ style_lora: { key: 'k', value: { x: 1 } } }),
  l08_topname_blank_ap_bad: { style_lora: '', ...ap({ style_lora: 'evil/a' }) },
  // 부정 프롬프트 · 시드 · 프롬프트
  g01_top: { negativePrompt: 'A' },
  g02_ap_snake: ap({ negative_prompt: 'B' }),
  g03_top_and_ap_snake: { negativePrompt: 'A', ...ap({ negative_prompt: 'B' }) },
  g04_top_and_ap_camel: { negativePrompt: 'A', ...ap({ negativePrompt: 'B' }) },
  g05_none: {},
  g06_top_blank: { negativePrompt: '' },
  g07_top_blank_ap_snake: { negativePrompt: '', ...ap({ negative_prompt: 'B' }) },
  d01_top: { seed: 5 },
  d02_ap: ap({ seed: 7 }),
  d03_both: { seed: 5, ...ap({ seed: 7 }) },
  d04_top_text: { seed: 'abc' },
  d05_top_negative: { seed: -3 },
  p01_both: ap({ prompt: 'Q' }),
  // 글 · 스위치
  x01_note_topname: { note: 'T' },
  x02_note_ap: ap({ note: 'A' }),
  x03_flag_ap_text: ap({ flag: 'false' }),
  x04_flag_topname: { flag: true },
};

// 거절의 종류 — 문구의 앞머리로 가른다
const REFUSALS = {
  MODEL: /^이 작업판은 ok\/ 폴더의 모델만 쓸 수 있습니다/,
  NO_MODEL: /^베이스 모델이 지정되지 않았습니다/,
  MODEL_SHAPE: /^베이스 모델 값의 형식이 올바르지 않습니다/,
  VALUE: /^지원하지 않는 값입니다: /,
  LORA: /^이 작업판의 「LoRA」 칸에는 good\/ 폴더의 LoRA 만 쓸 수 있습니다/,
  LORA_SHAPE: /^「LoRA」 칸의 값 형식이 올바르지 않습니다/,
};

// 줄마다의 결과 — [받는다('OK') 또는 거절의 종류, 받았을 때 워크플로에 들어가는 값 가운데 아래 BASE 와 다른 것]
const BASE = { model: 'ok/a', size: '1024x1024', width: 1024, height: 1024, steps: '8', strength: 0.5, lora: '', note: 'd', flag: false, prompt: 'P', negative: 'DEF' };
const EXPECTED = {
  m01_top_aiModel_ok: ['OK'],
  m02_ap_ok: ['OK'],
  m03_top_aiModel_bad: ['MODEL'],
  m04_ap_bad: ['MODEL'],
  m05_aiModel_ok_ap_bad: ['MODEL'],
  m06_aiModel_bad_ap_ok: ['OK'],
  m07_topname_ok_ap_bad: ['MODEL'],
  m08_topname_bad: ['NO_MODEL'],
  m09_topname_ok_aiModel_bad: ['MODEL'],
  m10_ap_blank_aiModel_bad: ['MODEL'],
  m11_ap_null_aiModel_bad: ['MODEL'],
  m12_ap_keyvalue_bad: ['MODEL'],
  m13_aiModel_array: ['MODEL_SHAPE'],
  m14_all_blank: ['NO_MODEL'],
  m15_nothing: ['NO_MODEL'],
  m16_topname_bad_ap_ok: ['OK'],
  m17_ap_keyvalue_ok: ['OK'],
  m18_topname_blank_ap_bad: ['MODEL'],
  s01_top_ok: ['OK', {'size':'1344x768','width':1344,'height':768}],
  s02_ap_ok: ['OK', {'size':'1344x768','width':1344,'height':768}],
  s03_top_bad: ['VALUE'],
  s04_ap_bad: ['VALUE'],
  s05_top_ok_ap_bad: ['VALUE'],
  s06_top_bad_ap_ok: ['OK', {'size':'1344x768','width':1344,'height':768}],
  s07_topname_bad: ['OK'],
  s08_ap_camel_bad: ['OK'],
  s09_ap_blank_top_bad: ['VALUE'],
  s10_ap_null_top_bad: ['VALUE'],
  s11_ap_keyvalue_bad: ['VALUE'],
  s12_topname_ok_ap_bad: ['VALUE'],
  s13_ap_camel_bad_ap_snake_ok: ['OK', {'size':'1344x768','width':1344,'height':768}],
  t01_ap_ok: ['OK', {'steps':'4'}],
  t02_ap_number: ['OK', {'steps':'4'}],
  t03_ap_bad: ['VALUE'],
  t04_topname_bad: ['OK'],
  t05_topname_ok_ap_bad: ['VALUE'],
  t06_ap_blank: ['OK', {'steps':''}],
  t07_ap_null: ['OK', {'steps':''}],
  t08_ap_keyvalue_bad: ['VALUE'],
  t09_ap_zero: ['VALUE'],
  t10_ap_array: ['VALUE'],
  t11_ap_true: ['VALUE'],
  t12_topname_bad_ap_ok: ['OK', {'steps':'4'}],
  t13_ap_false: ['VALUE'],
  t14_ap_keyvalue_blank: ['OK', {'steps':''}],
  t15_ap_object_novalue: ['VALUE'],
  n01_ap_ok: ['OK', {'strength':0.7}],
  n02_ap_over: ['VALUE'],
  n03_ap_text_ok: ['OK', {'strength':0.7}],
  n04_ap_text_bad: ['VALUE'],
  n05_topname_over: ['OK'],
  n06_ap_blank: ['OK', {'strength':0}],
  n07_ap_null: ['OK', {'strength':0}],
  n08_ap_keyvalue_over: ['VALUE'],
  n09_ap_spaced_over: ['VALUE'],
  n10_ap_array: ['VALUE'],
  n11_ap_true: ['VALUE'],
  n12_ap_exp: ['VALUE'],
  n13_ap_hex: ['VALUE'],
  n14_ap_zero: ['VALUE'],
  n15_ap_false: ['VALUE'],
  n16_ap_array_over: ['VALUE'],
  l01_ap_ok: ['OK', {'lora':'good/a'}],
  l02_ap_bad: ['LORA'],
  l03_topname_ok_ap_bad: ['LORA'],
  l04_topname_bad: ['OK'],
  l05_ap_keyvalue_bad: ['LORA'],
  l06_ap_array_bad: ['LORA_SHAPE'],
  l07_ap_nested: ['LORA_SHAPE'],
  l08_topname_blank_ap_bad: ['LORA'],
  g01_top: ['OK', {'negative':'A'}],
  g02_ap_snake: ['OK'],
  g03_top_and_ap_snake: ['OK', {'negative':'A'}],
  g04_top_and_ap_camel: ['OK', {'negative':'A'}],
  g05_none: ['OK'],
  g06_top_blank: ['OK', {'negative':''}],
  g07_top_blank_ap_snake: ['OK', {'negative':''}],
  d01_top: ['OK', {'seed':5}],
  d02_ap: ['OK'],
  d03_both: ['OK', {'seed':5}],
  d04_top_text: ['OK'],
  d05_top_negative: ['OK', {'seed':3}],
  p01_both: ['OK'],
  x01_note_topname: ['OK'],
  x02_note_ap: ['OK', {'note':'A'}],
  x03_flag_ap_text: ['OK', {'flag':true}],
  x04_flag_topname: ['OK'],
};

const user = { _id: USER, isAdmin: false };
// 모델을 보는 줄(m…)이 아니면 판 안의 모델을 칸 값으로 함께 보낸다 — 모델이 없어 막히는 것과 섞이지 않게
const bodyOf = (name, part) => (name.startsWith('m')
  ? { workboardId: WB, prompt: 'P', ...part }
  : { workboardId: WB, prompt: 'P', ...part, additionalParams: { base_model: 'ok/a', ...(part.additionalParams || {}) } });

/** 생성 요청을 실제로 부른다 — 받았으면 대기열 입구가 받은 입력, 막혔으면 그 문구 */
async function request(body) {
  queueService.addImageGenerationJob.mockClear();
  try {
    await submitGenerationRequest({ user, body });
    return { queued: queueService.addImageGenerationJob.mock.calls[0][2] };
  } catch (error) {
    return { refused: String(error.message) };
  }
}
/** 그 입력을 실제 스키마로 저장한 꼴로 — 워커가 받는 값이다 */
const storedOf = (inputData) => storedInputOf(new ImageGenerationJob({ userId: USER, workboardId: WB, inputData }));
/** 판의 사전 검사 셋의 답 — 재시도(routes/jobs.js)가 저장된 입력으로 부르는 그 호출이다 */
const verdictOf = (wb, inputData) => [findModelFolderViolation(wb, inputData), findLoraFieldViolation(wb, inputData), findFieldValueViolation(wb, inputData)].map((v) => (v ? '막는다' : '통과'));

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterAll(() => jest.restoreAllMocks());

describe('ComfyUI 판 — 입력 꼴의 표', () => {
  beforeEach(() => Workboard.findById.mockReturnValue({ populate: async () => board }));

  test('표의 줄마다 결과가 적혀 있다', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual(Object.keys(CASES).sort());
    expect(Object.keys(CASES).length).toBeGreaterThan(80);
  });

  test.each(Object.keys(CASES))('%s', async (name) => {
    const [outcome, diff = {}] = EXPECTED[name];
    const { queued, refused } = await request(bodyOf(name, CASES[name]));

    if (outcome !== 'OK') {
      expect(queued).toBeUndefined();
      expect(refused).toMatch(REFUSALS[outcome]);
      return;
    }
    expect(refused).toBeUndefined();

    const stored = storedOf(queued);
    const { workflowJson, actualSeed } = await queueService.injectInputsIntoWorkflow(template, stored, board);
    const ran = workflowJson[1].inputs;

    // 적어 둔 실행 값
    const { seed: expectedSeed, ...fields } = { ...BASE, ...diff };
    const { seed: ranSeed, ...ranFields } = ran;
    expect(ranFields).toEqual(fields);
    if (expectedSeed !== undefined) expect(ranSeed).toBe(expectedSeed);
    expect(ranSeed).toBe(actualSeed);

    // ① 판의 제한 안의 값으로만 실행된다 — 판의 정의로 본다
    expect(ran.model.startsWith('ok/')).toBe(true);
    expect(ran.lora === '' || ran.lora.startsWith('good/')).toBe(true);
    expect(['1024x1024', '1344x768']).toContain(ran.size);
    expect(['4', '8', '']).toContain(ran.steps);                       // 빈 글은 "선택 없음"으로 보낸 값이다
    expect(ran.strength === 0 || (ran.strength >= 0.1 && ran.strength <= 1)).toBe(true);   // 0 은 빈 값을 보낸 것이다

    // ② 기록한 값과 실행되는 값이 같다 — 작업 기록(inputData)과 결과물의 기록(generationParams 가 읽는 값)
    const recorded = jobValuesOf(board, stored);
    expect([plain(queued.aiModel), plain(recorded.model)]).toEqual([ran.model, ran.model]);
    expect([plain(queued.imageSize), plain(recorded.imageSize), `${ran.width}x${ran.height}`]).toEqual([ran.size, ran.size, ran.size]);
    expect([queued.negativePrompt, recorded.negativePrompt]).toEqual([ran.negative, ran.negative]);

    // ③ 저장된 입력을 다시 보는 검사(재시도)도 통과한다
    expect(verdictOf(board, stored)).toEqual(['통과', '통과', '통과']);
  });

  // 막힌 줄도, 사전 검사가 본 값과 저장된 뒤에 보는 값이 같다 — 요청에서 막힌 입력이 재시도에서 통과하는 일이 없다
  test.each(Object.keys(CASES).filter((name) => ['MODEL', 'MODEL_SHAPE', 'VALUE', 'LORA', 'LORA_SHAPE'].includes(EXPECTED[name][0])))(
    '막힌 줄 %s — 그 입력을 저장한 꼴로 다시 봐도 막힌다', (name) => {
      const body = bodyOf(name, CASES[name]);
      const received = { prompt: 'P', aiModel: body.aiModel, imageSize: body.imageSize, negativePrompt: body.negativePrompt, additionalParams: body.additionalParams || {}, seed: body.seed, tags: [] };
      const sent = jobValuesOf(board, received);
      const made = { ...received, aiModel: sent.modelSent, imageSize: sent.imageSize, negativePrompt: sent.negativePrompt };
      expect(verdictOf(board, made)).toContain('막는다');
      expect(verdictOf(board, storedOf(made))).toEqual(verdictOf(board, made));
    },
  );
});

describe('실행 루프의 생성 단계가 만드는 입력의 꼴 — 단계 입력이 통째로 additionalParams 로 간다', () => {
  // pipelineRunService.runImageStep 이 만드는 꼴을 여기서 만들어, 그 단계가 부르는 사전 검사 셋과 워커의 치환에 넣어 본다.
  // 단계가 그 검사를 그 입력으로 부른다는 것은 jobFieldValuesGuard.test.js 가 소스로 본다 (단계를 실제로 돌리는 것은 sequenceRunEngine · pipeline 테스트의 일이다)
  const stepInput = (inputs) => ({
    prompt: String(inputs.prompt || inputs.userPrompt || ''), negativePrompt: inputs.negativePrompt, referenceImageMethod: inputs.referenceImageMethod,
    stylePreset: inputs.stylePreset, upscaleMethod: inputs.upscaleMethod, additionalParams: inputs, seed: inputs.seed, randomSeed: inputs.randomSeed, tags: [],
  });
  const runStep = async (inputs) => (await queueService.injectInputsIntoWorkflow(template, storedOf(stepInput(inputs)), board)).workflowJson[1].inputs;

  test('단계에 적힌 칸 값 · 내장 입력이 그대로 들어간다', async () => {
    const ran = await runStep({ prompt: '단계 프롬프트', negativePrompt: '단계 부정', seed: 11, base_model: 'ok/step', image_size: '1344x768', steps: '4', style_lora: 'good/s' });
    expect(ran).toMatchObject({ prompt: '단계 프롬프트', negative: '단계 부정', seed: 11, model: 'ok/step', size: '1344x768', width: 1344, height: 768, steps: '4', lora: 'good/s' });
    expect(verdictOf(board, stepInput({ base_model: 'ok/step', steps: '4', style_lora: 'good/s' }))).toEqual(['통과', '통과', '통과']);
  });

  test.each([
    ['폴더 밖 모델', { base_model: 'bad/x' }, ['막는다', '통과', '통과']],
    ['폴더 밖 LoRA', { base_model: 'ok/a', style_lora: 'evil/a' }, ['통과', '막는다', '통과']],
    ['배열로 적은 LoRA', { base_model: 'ok/a', style_lora: ['evil/a'] }, ['통과', '막는다', '통과']],
    ['선택지 밖 값', { base_model: 'ok/a', steps: '99' }, ['통과', '통과', '막는다']],
    ['범위 밖 숫자', { base_model: 'ok/a', strength: 5 }, ['통과', '통과', '막는다']],
  ])('%s — 단계가 만드는 꼴의 입력을 사전 검사가 막는다 (저장한 꼴로 다시 봐도 같다)', (_n, inputs, verdict) => {
    expect(verdictOf(board, stepInput(inputs))).toEqual(verdict);
    expect(verdictOf(board, storedOf(stepInput(inputs)))).toEqual(verdict);
  });
});

describe('결과물의 기록(generationParams) — 실행기가 쓴 그 값이 적힌다', () => {
  let dir; let previousUploadPath; let saved;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-onevalue-${process.pid}-`));
    previousUploadPath = process.env.UPLOAD_PATH;
    process.env.UPLOAD_PATH = dir;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previousUploadPath === undefined) delete process.env.UPLOAD_PATH; else process.env.UPLOAD_PATH = previousUploadPath;
  });
  beforeEach(() => {
    Workboard.findById.mockReturnValue({ populate: async () => board });
    saved = [];
    jest.spyOn(GeneratedImage.prototype, 'save').mockImplementation(async function save() { saved.push(this); return this; });
  });
  afterEach(() => GeneratedImage.prototype.save.mockRestore());

  test('서버가 확정한 모델과 출력 크기를 기록하고 원본 입력을 유지한다', async () => {
    const input = { imageSize: 'auto', additionalParams: { base_model: 'requested' } };
    const image = { buffer: Buffer.from('made'), mimeType: 'image/png', width: 896, height: 512 };
    await queueService.saveGeneratedMedia('c'.repeat(24), [image], input, 'image', board, 'resolved');
    expect(saved[0].generationParams).toMatchObject({
      model: 'resolved', imageSize: '896x512', additionalParams: { base_model: 'requested' },
    });
    expect(input.imageSize).toBe('auto');
  });

  test.each([
    ['칸 값으로 보낸 모델 · 크기, 보내지 않은 부정 프롬프트', { additionalParams: { base_model: 'ok/a', image_size: '1344x768' }, seed: 5 }],
    ['top-level 로 보낸 모델 · 크기 · 부정 프롬프트', { aiModel: 'ok/b', imageSize: '1344x768', negativePrompt: '보낸 부정' }],
    ['칸이 비어 top-level 로 넘어가는 모델, 크기는 판 기본값', { aiModel: 'ok/c', additionalParams: { base_model: '', image_size: null } }],
    ['판에 없는 이름으로 적힌 값이 섞인 입력', { additionalParams: { base_model: 'ok/a', negative_prompt: '읽지 않는 값', seed: 9, imageSize: '1x1' } }],
  ])('%s', async (_n, part) => {
    const { queued, refused } = await request({ workboardId: WB, prompt: 'P', ...part });
    expect(refused).toBeUndefined();
    const stored = storedOf(queued);
    const { workflowJson, actualSeed } = await queueService.injectInputsIntoWorkflow(template, stored, board);
    const ran = workflowJson[1].inputs;

    // 워커는 실제로 쓴 시드를 입력에 얹어 저장 함수에 넘긴다
    await queueService.saveGeneratedMedia('c'.repeat(24), [{ buffer: Buffer.from('made'), mimeType: 'image/png', filename: 'out.png' }], { ...stored, seed: actualSeed }, 'image', board);
    expect(saved).toHaveLength(1);
    const params = saved[0].generationParams;
    expect([plain(params.model), plain(params.imageSize), params.negativePrompt, params.seed, params.prompt])
      .toEqual([ran.model, `${ran.width}x${ran.height}`, ran.negative, ran.seed, ran.prompt]);
    // 받은 칸 값은 적힌 그대로 남는다
    expect(params.additionalParams).toEqual(stored.additionalParams);
  });

  // 이름이 내장 입력과 같은 칸이 있는 판 — 그 칸은 그냥 칸이다. 내장 자리 · 작업 기록 · 결과물의 기록에는 최상위의 값이 들어간다
  test.each([
    ['둘 다 보냄', { negativePrompt: '최상위', additionalParams: { negative_prompt: '칸 값' } }, '최상위', '칸 값'],
    ['최상위만 보냄', { negativePrompt: '최상위', additionalParams: {} }, '최상위', '칸 기본'],
    ['칸만 보냄 — 내장 값은 판의 기본 부정 프롬프트', { additionalParams: { negative_prompt: '칸 값' } }, 'DEF', '칸 값'],
    ['칸에 싸인 값', { negativePrompt: '최상위', additionalParams: { negative_prompt: { key: 'k', value: '싸인 값' } } }, '최상위', '싸인 값'],
  ])('부정 프롬프트 칸 · 시드 칸이 있는 판 — %s', async (_n, part, builtIn, fieldValue) => {
    const wb = { ...board, additionalInputFields: [...board.additionalInputFields,
      { name: 'negative_prompt', label: '부정', type: 'string', formatString: '{{##neg_field##}}', defaultValue: '칸 기본' },
      { name: 'seed', label: '시드 칸', type: 'number', formatString: '{{##seed_field##}}' }] };
    Workboard.findById.mockReturnValue({ populate: async () => wb });
    const body = { workboardId: WB, prompt: 'P', seed: 7, ...part, additionalParams: { base_model: 'ok/a', seed: 9, ...part.additionalParams } };
    const { queued, refused } = await request(body);
    expect(refused).toBeUndefined();
    expect(queued.negativePrompt).toBe(builtIn);           // 작업 기록 — 내장 값
    const stored = storedOf(queued);
    const tpl = JSON.stringify({ 1: { inputs: { seed: 0, negative: '{{##negative_prompt##}}', negField: '{{##neg_field##}}', seedField: '{{##seed_field##}}' } } });
    const { workflowJson, actualSeed } = await queueService.injectInputsIntoWorkflow(tpl, stored, wb);
    expect(workflowJson[1].inputs).toEqual({ seed: 7, negative: builtIn, negField: fieldValue, seedField: 9 });
    await queueService.saveGeneratedMedia('c'.repeat(24), [{ buffer: Buffer.from('made'), mimeType: 'image/png', filename: 'out.png' }], { ...stored, seed: actualSeed }, 'image', wb);
    expect([saved[0].generationParams.negativePrompt, saved[0].generationParams.seed]).toEqual([builtIn, 7]);
  });

  // 모델 · 크기를 보내지 않은 입력 — 모델 칸이 선택 칸인 판은 모델 없이도 받는다. 실행기는 칸 기본값으로 돌고, 기록에도 그 값이 적힌다
  test('보내지 않은 모델 · 크기는 실행기가 쓴 판 기본값으로 적힌다', async () => {
    const wb = {
      additionalInputFields: [
        { name: 'base_model', label: '모델', type: 'select', defaultValue: 'gpt-x', options: [{ key: 'x', value: 'gpt-x' }] },
        { name: 'image_size', label: '크기', type: 'select', defaultValue: '1344x768', options: [{ key: 'a', value: '1344x768' }] },
      ],
    };
    const stored = storedOf({ prompt: 'P', additionalParams: {}, tags: [] });
    gptImageService.generateImage.mockClear();
    await queueService.SERVICE_MAP['OpenAI:image']({ workboardData: { ...wb, serverUrl: 'http://model.example.com', apiKey: 'k' }, inputData: stored, job: { progress: () => {} }, attachmentOwners: 'any' });
    const ran = gptImageService.generateImage.mock.calls[0][3];
    expect([ran.model, ran.size]).toEqual(['gpt-x', '1344x768']);

    await queueService.saveGeneratedMedia('c'.repeat(24), [{ buffer: Buffer.from('made'), mimeType: 'image/png', filename: 'out.png' }], stored, 'image', wb);
    expect([saved[0].generationParams.model, saved[0].generationParams.imageSize]).toEqual([ran.model, ran.size]);
  });
});

// ── 외부 API 판
const apiBoard = (fields) => ({
  _id: WB, isActive: true, outputFormat: 'image', serverId: { _id: 'c1c1c1c1c1c1c1c1c1c1c1c1', isActive: true },
  additionalInputFields: [{ name: 'base_model', label: '모델', type: 'baseModel', defaultValue: 'gpt-x' }, ...fields],
});
const FULL = apiBoard([
  { name: 'image_size', label: '크기', type: 'select', defaultValue: '1024x1024', options: [{ key: 'a', value: '1024x1024' }] },
  { name: 'quality', label: '품질', type: 'select', defaultValue: 'low', options: [{ key: 'l', value: 'low' }, { key: 'h', value: 'high' }] },
  { name: 'output_format', label: '형식', type: 'select', defaultValue: 'png', options: [{ key: 'p', value: 'png' }, { key: 'w', value: 'webp' }] },
  { name: 'output_compression', label: '압축', type: 'number', defaultValue: 80, validation: { min: 0, max: 100 } },
  { name: 'resolution', label: '해상도', type: 'select', defaultValue: '1K', options: [{ key: '1', value: '1K' }] },
]);
const BARE = apiBoard([]);
const WITH_N = apiBoard([{ name: 'n', label: '장 수', type: 'select', defaultValue: '1', options: [{ key: '1', value: '1' }, { key: '2', value: '2' }] }]);
const API_CASES = {
  o01_full_quality_ok: [FULL, ap({ quality: 'high' })],
  o02_full_quality_bad: [FULL, ap({ quality: 'ultra' })],
  o03_bare_quality: [BARE, ap({ quality: 'high' })],
  o04_bare_n: [BARE, ap({ n: 10 })],
  o05_full_n: [FULL, ap({ n: 10 })],
  o06_full_format_blank_alias: [FULL, ap({ output_format: '', outputFormat: 'evil' })],
  o07_full_format_null_alias: [FULL, ap({ output_format: null, outputFormat: 'evil' })],
  o08_full_quality_blank: [FULL, ap({ quality: '' })],
  o09_full_quality_null: [FULL, ap({ quality: null })],
  o10_bare_many: [BARE, ap({ background: 'transparent', output_compression: 5, frame_count: 99, frame_duration_ms: 1, svg_model: 'm', complexity: 'x', resolution: '4K', output_format: 'gif' })],
  o11_full_quality_keyvalue_bad: [FULL, ap({ quality: { key: 'k', value: 'ultra' } })],
  o12_full_top_quality_bad: [FULL, { quality: 'ultra' }],
  o13_full_top_n: [FULL, { n: 10 }],
  o14_full_compression_over: [FULL, ap({ output_compression: 500 })],
  o15_full_resolution_bad: [FULL, ap({ resolution: '4K' })],
  o16_full_alias_only: [FULL, ap({ outputFormat: 'evil' })],
  o17_full_size_bad: [FULL, ap({ image_size: '9999x9999' })],
  o18_full_top_size_bad: [FULL, { imageSize: '9999x9999' }],
  o19_n_field_ok: [WITH_N, ap({ n: '2' })],
  o20_n_field_over: [WITH_N, ap({ n: 10 })],
  o21_full_compression_null: [FULL, ap({ output_compression: null })],
  o22_full_compression_blank: [FULL, ap({ output_compression: '' })],
};

// 받은 요청이 모델 서버에 넘기는 인자 — [OpenAI, Gemini, d-ice-all]. 막힌 줄은 실행되지 않는다
const FULL_OPENAI = { model: 'gpt-x', size: '1024x1024', quality: 'low', n: 1, outputFormat: 'png', outputCompression: 80 };
const FULL_GEMINI = { model: 'gpt-x', aspectRatio: '1:1', resolution: '1K' };
const FULL_DICE = { model: 'gpt-x', size: '1024x1024', n: 1 };
const BARE_ARGS = [{ model: 'gpt-x', n: 1, outputFormat: 'png' }, { model: 'gpt-x' }, { model: 'gpt-x', n: 1 }];
const API_EXPECTED = {
  o01_full_quality_ok: ['OK', [{ ...FULL_OPENAI, quality: 'high' }, FULL_GEMINI, FULL_DICE]],
  o02_full_quality_bad: ['VALUE'],
  o03_bare_quality: ['OK', BARE_ARGS],                       // 판에 품질 칸이 없다 — 그 이름으로 적은 값은 넘기지 않는다
  o04_bare_n: ['OK', BARE_ARGS],                             // 판에 장 수 칸이 없다 — 한 장이다
  o05_full_n: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],
  o06_full_format_blank_alias: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],   // 칸에 빈 값을 보냈다 — 옛 이름의 값으로 넘어가지 않고 판 기본값이다
  o07_full_format_null_alias: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],
  o08_full_quality_blank: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],
  o09_full_quality_null: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],
  o10_bare_many: ['OK', BARE_ARGS],                          // 판에 없는 이름 여덟 — 하나도 넘기지 않는다
  o11_full_quality_keyvalue_bad: ['VALUE'],
  o12_full_top_quality_bad: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],      // 본문 최상위의 값은 작업 입력에 실리지 않는다 — 검사가 읽지 않고, 워커에 닿지도 않는다
  o13_full_top_n: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],
  o14_full_compression_over: ['VALUE'],
  o15_full_resolution_bad: ['VALUE'],
  o16_full_alias_only: ['VALUE'],
  o17_full_size_bad: ['VALUE'],
  o18_full_top_size_bad: ['VALUE'],
  o19_n_field_ok: ['OK', [{ model: 'gpt-x', n: '2', outputFormat: 'png' }, { model: 'gpt-x' }, { model: 'gpt-x', n: '2' }]],   // 판에 장 수 칸이 있으면 그 칸의 값이다
  o20_n_field_over: ['VALUE'],
  o21_full_compression_null: ['OK', [FULL_OPENAI, FULL_GEMINI, FULL_DICE]],                       // null 로 보낸 칸은 판 기본값이다 (#1142)
  o22_full_compression_blank: ['OK', [{ ...FULL_OPENAI, outputCompression: '' }, FULL_GEMINI, FULL_DICE]],   // 빈 글은 일부러 비운 것이다 — 채우지 않는다
};

describe('외부 API 판 — 모델 서버에 넘기는 인자는 판의 칸 값이다', () => {
  const job = { progress: () => {} };
  const lastArgs = (service) => {
    const { signal, timeout, images, ...args } = service.generateImage.mock.calls[service.generateImage.mock.calls.length - 1][3];
    return JSON.parse(JSON.stringify(args));   // undefined 인 인자는 넘기지 않은 것으로 본다
  };

  test('표의 줄마다 결과가 적혀 있다', () => {
    expect(Object.keys(API_EXPECTED).sort()).toEqual(Object.keys(API_CASES).sort());
  });

  test.each(Object.keys(API_CASES))('%s', async (name) => {
    const [wb, part] = API_CASES[name];
    const [outcome, args] = API_EXPECTED[name];
    Workboard.findById.mockReturnValue({ populate: async () => wb });
    const { queued, refused } = await request({ workboardId: WB, prompt: 'P', ...part, additionalParams: { base_model: 'gpt-x', ...(part.additionalParams || {}) } });

    if (outcome !== 'OK') {
      expect(queued).toBeUndefined();
      expect(refused).toMatch(REFUSALS[outcome]);
      return;
    }
    expect(refused).toBeUndefined();

    const stored = storedOf(queued);
    const workboardData = { ...wb, serverUrl: 'http://model.example.com', apiKey: 'k' };
    const ran = [];
    for (const [key, service] of [['OpenAI:image', gptImageService], ['Gemini:image', geminiService], ['d-ice-all:image', dIceAllService]]) {
      service.generateImage.mockClear();
      await queueService.SERVICE_MAP[key]({ workboardData, inputData: stored, job, attachmentOwners: 'any' });
      ran.push(lastArgs(service));
    }
    expect(ran).toEqual(args);
    expect(verdictOf(wb, stored)).toEqual(['통과', '통과', '통과']);
  });
});
