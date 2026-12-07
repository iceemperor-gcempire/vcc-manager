/**
 * 워커는 실행할 것을 작업 문서에서 읽는다 (#1422) — src/services/jobRun.js
 *
 * 대기열(Redis)에는 작업의 식별자만 싣는다. 워커는 시작을 승인받으며 돌려받은 작업 문서에서 입력 · 판의 사본 · 허용 소유자를 읽는다.
 * 실제 queueService 코드를 Bull 만 흉내 내어 돌리고, 작업 모델은 실제 스키마다 (setup/storedJobs). 여기서 고정하는 것:
 *   1. 실행 명세(`runSpec`)은 적은 글 그대로 읽힌다 — 스키마와 저장 형식이 다듬지 않는다
 *   2. 실행 명세가 없거나 객체로 읽히지 않는 문서는 고정된 안내로 멈춘다
 *   3. 처리기가 받는 입력은 저장된 입력을 JSON 으로 바꾼 값에 문서 주인의 식별자를 붙인 것이다
 *   4. 넣는 쪽이 넘긴 값과 처리기가 받는 값의 차이를 표로 적어 둔다 — 스키마나 Mongoose 를 올려 저장되는 꼴이 달라지면 이 표가 깨진다.
 *      작업을 넣는 세 길(생성 요청 · 실행 루프의 생성 단계 · 재시도)이 만드는 입력에서 달라지는 것은 둘이다: 없어진 입력의 칸이 빈 목록으로
 *      생기고, 빈 `additionalParams` 가 빠진다. 그 둘은 네 처리기가 모델 서버 · ComfyUI 로 보내는 값을 바꾸지 않는다 (처리기를 돌려 견준다)
 *   5. 넣은 작업이 워커를 지나 완료 기록까지 간다 — 결과물의 주인은 워커가 결과와 함께 돌려준 값이다
 *   6. 소스의 구조: 대기열 항목에서 읽는 것은 작업의 식별자 하나, 실행 명세를 적는 곳은 대기열 입구 하나, 읽는 곳은 워커 하나
 *
 * 워커가 받는 값에서 읽히는 첨부 · 허용 소유자는 queueAttachmentOwners.test.js, 서버 연결과 실행 명세가 없는 작업은 queueJobData.test.js,
 * 응답으로 나갈 꼴에 그 칸이 없는 것은 jobStoredWorkflow.test.js 가 본다.
 *
 * **6 이 읽는 것.** 소스에 이름을 그대로 적은 코드다: `x.data.이름` · `const { 이름 } = x.data` · `imageGenerationQueue.add(이름, { … })` ·
 * 맨 위에서 이름 그대로 풀어 가져온 jobRun 의 함수를 부르는 자리 · 주석을 뺀 글에 나오는 `runSpec`.
 * 생성 대기열(queueService)을 본다. 파이프라인 · 작업 절차 실행의 대기열(pipelineRunService)은 다른 대기열이고, 그 항목에는
 * 실행 기록의 식별자와 이어 갈 단계 번호가 실린다.
 */
const mockQueue = {
  handlers: {},
  added: [],
  process: jest.fn(),
  on(event, fn) { this.handlers[event] = fn; },
  add: jest.fn(async (name, data, opts) => { mockQueue.added.push({ name, data, opts }); return { id: opts.jobId }; }),
  getJob: jest.fn(async () => null),
};
jest.mock('bull', () => jest.fn(() => mockQueue));
jest.mock('redis', () => ({ createClient: () => ({ connect: async () => {}, on: () => {} }) }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/Server', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => jest.requireActual('./setup/storedJobs').storedJobModel());
jest.mock('../services/geminiService', () => ({ generateImage: jest.fn() }));
jest.mock('../services/gptImageService', () => ({ generateImage: jest.fn() }));
jest.mock('../services/dIceAllService', () => ({ generateImage: jest.fn() }));
jest.mock('../services/comfyUIService', () => ({ uploadImage: jest.fn(), submitWorkflow: jest.fn() }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const traverse = require('@babel/traverse').default;
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const geminiService = require('../services/geminiService');
const gptImageService = require('../services/gptImageService');
const dIceAllService = require('../services/dIceAllService');
const comfyUIService = require('../services/comfyUIService');
const { writeRunSpec, storedInputOf, storedSpecOf, RunRecordMissingError, RUN_RECORD_MISSING } = require('../services/jobRun');
const { handlerArgsOf, DEFAULT_USER: USER } = require('./setup/storedJobs');
const { ast, flat, literal, isMember, isCall, memberName, sourceFiles, rel, read, importProblems, importedUses } = require('./setup/sourceScan');
const { ROOT, listSourceFiles } = require('../../scripts/log-call-rule');
const queueService = require('../services/queueService');

const SERVER_ID = '5f0000000000000000000001';
const BOARD_ID = '5f0000000000000000000002';
const OTHER = 'b2'.repeat(12);
const IMG = 'c'.repeat(24);
const MODEL_URL = 'http://model.example.com';
const PROMPT = '보낸 프롬프트';

const boardDoc = (over = {}) => ({
  _id: BOARD_ID, isActive: true, name: '판', workflowData: '{}', outputFormat: 'image',
  serverId: { _id: SERVER_ID, serverType: 'Gemini' },
  additionalInputFields: [],
  incrementUsage: jest.fn(async () => {}),
  ...over,
});
const enqueue = (inputData, { marker, board } = {}) => {
  Workboard.findById.mockReturnValue({ populate: async () => boardDoc(board) });
  return queueService.addImageGenerationJob(USER, BOARD_ID, inputData, marker);
};
/** 방금 넣은 대기열 항목의 데이터 — 대기열 저장소를 지난 꼴(JSON) */
const lastItem = () => JSON.parse(JSON.stringify(mockQueue.added[mockQueue.added.length - 1].data));
/** 다시 읽어 온 작업 문서 (저장 형식을 지난 것) */
const readBack = (id) => ImageGenerationJob.findById(id);
const duck = (stored) => ({ toObject: () => stored });

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
beforeEach(() => {
  mockQueue.added.length = 0;
  mockQueue.add.mockClear();
  ImageGenerationJob.resetStore();
  for (const provider of [geminiService.generateImage, gptImageService.generateImage, dIceAllService.generateImage, comfyUIService.submitWorkflow, comfyUIService.uploadImage]) provider.mockReset();
  // 워커가 실행하는 자리에서 읽는 서버 문서 (#1411)
  Server.findById.mockReset().mockReturnValue({ select: async () => ({ serverType: 'Gemini', serverUrl: MODEL_URL, configuration: {} }) });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('실행 명세 — 적은 글 그대로 읽힌다', () => {
  // 스키마 · 저장 형식이 다듬는 값들을 넣어 둔다: 빈 객체, null, 점 · $ 가 든 이름, 짝 없는 대리 문자
  const FIELDS = [
    { name: 'steps', label: '스텝', type: 'number', formatString: '{{##steps##}}', defaultValue: 20 },
    { name: 'opt', type: 'select', options: [], extra: {}, deep: { a: {} }, nothing: null, 'a.b': 1, $c: 2, text: 'x\uD800y', ratio: 0.1 },
  ];
  const board = (over = {}) => ({
    name: '판', workflowData: '{"1":{}}', outputFormat: 'video', serverUrl: 'http://old.example.com',
    serverId: { _id: new mongoose.Types.ObjectId(SERVER_ID), serverType: 'ComfyUI', serverUrl: 'http://now.example.com', configuration: { apiKey: 'zz-key-zz', timeout: 1 } },
    additionalInputFields: FIELDS,
    ...over,
  });

  test('적는 것은 넷이다 — 서버의 식별자 · 출력 종류 · 입력 칸 정의 · 허용 소유자', () => {
    const text = writeRunSpec(board(), [USER, OTHER]);
    expect(typeof text).toBe('string');
    expect(JSON.parse(text)).toEqual({ serverId: SERVER_ID, outputFormat: 'video', additionalInputFields: FIELDS, attachmentOwnerIds: [USER, OTHER] });
    for (const unwritten of ['zz-key-zz', 'example.com', 'ComfyUI', 'timeout']) expect(text).not.toContain(unwritten);
  });

  test("가리지 않는 범위('any')는 그 표시 그대로 적는다. 서버가 없는 판은 식별자 없이 적는다", () => {
    expect(JSON.parse(writeRunSpec(board(), 'any')).attachmentOwnerIds).toBe('any');
    for (const serverId of [null, undefined, {}]) expect(JSON.parse(writeRunSpec(board({ serverId }), [USER]))).not.toHaveProperty('serverId');
  });

  test('스키마와 저장 형식을 지나도 글자까지 같다', async () => {
    const text = writeRunSpec(board(), [USER]);
    const id = ImageGenerationJob.put({ spec: null, runSpec: text, workflowData: '{"1":{}}' });
    expect(ImageGenerationJob.storedRow(id).runSpec).toBe(text);
    const job = await readBack(id);
    expect(job.runSpec).toBe(text);
    expect(storedSpecOf(job)).toEqual({
      workboardData: { serverId: SERVER_ID, outputFormat: 'video', additionalInputFields: FIELDS, workflowData: '{"1":{}}' },
      attachmentOwnerIds: [USER],
    });

    // 견줄 대상 — 같은 값을 꼴을 정하지 않은 칸에 그대로 두면 다듬어진다 (빈 객체가 빠지고, 짝 없는 대리 문자가 바뀐다). 글로 적는 이유다
    const asValue = ImageGenerationJob.put({ inputData: { prompt: 'p', additionalParams: { fields: FIELDS } } });
    const kept = JSON.parse(JSON.stringify(ImageGenerationJob.storedRow(asValue).inputData.additionalParams.fields));
    expect(kept[0]).toEqual(FIELDS[0]);
    expect(kept[1]).toEqual({ name: 'opt', type: 'select', options: [], nothing: null, 'a.b': 1, $c: 2, text: 'x�y', ratio: 0.1 });
  });

  test('읽을 때 넘기는 것은 정해 둔 칸뿐이다 — 명세에 다른 칸이 적혀 있어도 넘기지 않는다', () => {
    const spec = { serverId: SERVER_ID, outputFormat: 'image', additionalInputFields: [], attachmentOwnerIds: [USER], serverType: 'Gemini', serverUrl: MODEL_URL, apiKey: 'zz-key-zz', workflowData: '{"명세":1}' };
    expect(storedSpecOf(duck({ userId: USER, workflowData: '{"문서":1}', runSpec: JSON.stringify(spec) }))).toEqual({
      workboardData: { serverId: SERVER_ID, outputFormat: 'image', additionalInputFields: [], workflowData: '{"문서":1}' },
      attachmentOwnerIds: [USER],
    });
  });

  test.each([
    ['칸이 없다', undefined], ['null', null], ['수', 42], ['객체', { serverId: SERVER_ID }], ['목록', []],
    ['빈 글', ''], ['JSON 이 아닌 글', '{"serverId":'], ['목록을 적은 글', '[]'], ['null 을 적은 글', 'null'], ['글을 적은 글', '"text"'], ['수를 적은 글', '42'], ['false 를 적은 글', 'false'],
  ])('명세가 객체를 적은 글이 아니다(%s) → 고정된 안내로 멈춘다', (_name, runSpec) => {
    const failure = (() => { try { return storedSpecOf(duck({ userId: USER, workflowData: '{}', runSpec })); } catch (error) { return error; } })();
    expect(failure).toBeInstanceOf(RunRecordMissingError);
    expect([failure.message, failure.code, failure.name]).toEqual([RUN_RECORD_MISSING, 'RUN_RECORD_MISSING', 'RunRecordMissingError']);
  });
});

describe('처리기가 받는 입력 — 저장된 입력을 JSON 으로 바꾼 값에 문서 주인의 식별자를 붙인다', () => {
  test('다시 읽어 온 문서에서', async () => {
    const TAG = 'd'.repeat(24);
    const id = ImageGenerationJob.put({
      inputData: { prompt: 'p', seed: 7, tags: [TAG], additionalParams: { start_image: { imageId: new mongoose.Types.ObjectId(IMG) }, when: new Date(0) } },
    });
    const input = storedInputOf(await readBack(id));
    expect(input).toEqual({
      prompt: 'p', seed: 7, tags: [TAG], referenceImages: [],
      additionalParams: { start_image: { imageId: IMG }, when: '1970-01-01T00:00:00.000Z' },
      userId: USER,
    });
    // 평범한 값이다 — JSON 으로 바꿔도 그대로다 (문서의 속성 · 식별자 객체가 딸려 오지 않는다)
    expect(JSON.parse(JSON.stringify(input))).toEqual(input);
    expect(Object.getPrototypeOf(input)).toBe(Object.prototype);
    expect(typeof input.userId).toBe('string');
  });

  test('주인은 문서의 주인이다 — 입력 안에 userId 가 적혀 있어도 덮인다', () => {
    expect(storedInputOf(duck({ userId: new mongoose.Types.ObjectId(USER), inputData: { prompt: 'p', userId: OTHER } }))).toEqual({ prompt: 'p', userId: USER });
  });

  test('입력이 없는 문서 → 주인만', () => {
    expect(storedInputOf(duck({ userId: USER }))).toEqual({ userId: USER });
    expect(storedInputOf(duck({ userId: USER, inputData: null }))).toEqual({ userId: USER });
  });
});

// 기준(넘긴 값): 넣는 쪽이 넘긴 입력에 주인과 푼 태그를 붙여 JSON 으로 바꾼 것 — 이 구조를 넣기 전에 워커가 대기열에서 받던 값이다.
// 처리기가 받는 값은 저장된 작업 문서에서 만든 것이다. 재시도는 저장된 입력을 다시 넣으므로, 달라지는 것은 처음 도는 작업이다
describe('넣는 쪽이 넘긴 값과 처리기가 받는 값', () => {
  const handed = (input) => JSON.parse(JSON.stringify({ ...input, userId: USER, tags: [] }));
  const received = async (input) => {
    await enqueue(input);
    return (await handlerArgsOf(queueService, lastItem(), 'Gemini:image')).inputData;
  };
  // 저장된 입력에는 없어진 입력의 칸이 빈 목록으로 있다 (스키마의 기본값)
  const withEmptyRefs = (before) => ({ ...before, referenceImages: [] });
  const without = (before, ...keys) => { const out = { ...before }; for (const key of keys) delete out[key]; return out; };

  // 생성 요청이 만드는 입력 (services/generationRequest 의 queued) — 칸은 그 코드가 정한 것들이다
  const REQUEST = () => ({
    prompt: PROMPT, negativePrompt: 'n', aiModel: 'gpt-x', imageSize: { key: '1024x1024', value: '1024x1024' },
    referenceImageMethod: undefined, stylePreset: undefined, upscaleMethod: undefined,
    additionalParams: { steps: 20, start_image: [{ imageId: IMG, image: { url: '/uploads/reference/x.png' } }], lora: [], note: '', flag: false, zero: 0, nothing: null },
    seed: 7, randomSeed: false, tags: [],
  });
  // 실행 루프의 생성 단계가 만드는 입력 (services/pipelineRunService 의 jobInput) — 단계 입력이 통째로 additionalParams 다
  const STEP = () => ({
    prompt: PROMPT, negativePrompt: undefined, referenceImageMethod: undefined, stylePreset: undefined, upscaleMethod: undefined,
    additionalParams: { prompt: PROMPT, start_image: { imageId: new mongoose.Types.ObjectId(IMG) }, tags: [], when: new Date(0) },
    seed: undefined, randomSeed: undefined, tags: [],
  });
  // 재시도가 넣는 입력 — 다시 읽어 온 작업 문서의 입력
  const RETRY = async () => (await readBack(ImageGenerationJob.put({ inputData: REQUEST() }))).inputData;

  // [이름, 넘긴 입력을 만드는 함수, 넘긴 값(기준)에서 처리기가 받는 값을 만드는 함수]
  const ROWS = [
    // 작업을 넣는 세 길
    ['생성 요청이 만드는 입력 → 없어진 입력의 칸이 빈 목록으로 생긴다', REQUEST, withEmptyRefs],
    ['실행 루프의 생성 단계가 만드는 입력 (첨부의 id 가 식별자 객체, 값에 날짜) → 같다', STEP, withEmptyRefs],
    ['재시도가 넣는 입력 (다시 읽어 온 작업 문서의 입력) → 그대로다', RETRY, (before) => before],
    ['입력 칸 값이 없는 생성 요청 (additionalParams 가 빈 객체) → 그 칸이 빠진다', () => ({ prompt: 'p', additionalParams: {}, tags: [] }), (before) => without(withEmptyRefs(before), 'additionalParams')],
    // 그 길들이 만들지 않는 꼴 — 스키마와 저장 형식이 하는 일을 적어 둔다
    ['값 안의 빈 객체는 빠진다 (빈 목록 · 목록 안의 빈 객체는 남는다)',
      () => ({ prompt: 'p', aiModel: {}, seed: {}, additionalParams: { opts: {}, deep: { a: {} }, list: [{}], keep: { a: 1 }, empty: [] } }),
      (before) => ({ ...without(withEmptyRefs(before), 'aiModel', 'seed'), additionalParams: { list: [{}], keep: { a: 1 }, empty: [] } })],
    ['글 · 참거짓 칸은 그 종류로 바뀐다',
      () => ({ prompt: 7, negativePrompt: 5, randomSeed: 'true' }),
      (before) => ({ ...withEmptyRefs(before), prompt: '7', negativePrompt: '5', randomSeed: true })],
    ['스키마에 없는 최상위 칸은 저장되지 않는다',
      () => ({ prompt: 'p', n: 2, quality: 'high', outputFormat: 'webp', priority: 5, steps: 30, extra: { a: 1 }, userId: OTHER }),
      () => ({ prompt: 'p', referenceImages: [], tags: [], userId: USER })],
    ['프롬프트가 없다 → 빈 글', () => ({ additionalParams: { x: 1 } }), (before) => ({ ...withEmptyRefs(before), prompt: '' })],
    ['없어진 입력의 칸이 null → null 그대로', () => ({ prompt: 'p', referenceImages: null }), (before) => before],
    ['JSON 이 싣지 못하는 수(NaN · Infinity)는 어느 쪽에서나 null 이다', () => ({ prompt: 'p', seed: NaN, additionalParams: { a: Infinity, b: -0 } }), withEmptyRefs],
    ['값 안의 undefined', () => ({ prompt: 'p', additionalParams: { a: undefined, list: [undefined, { b: undefined, c: 1 }] } }), withEmptyRefs],
    ['짝 없는 대리 문자는 바뀐다',
      () => ({ prompt: 'a\uD83D', additionalParams: { t: 'b\uDE00' } }),
      (before) => ({ ...withEmptyRefs(before), prompt: 'a�', additionalParams: { t: 'b�' } })],
    ['점 · $ 가 든 이름 → 같다', () => ({ prompt: 'p', additionalParams: { 'a.b': 1, $c: 2, nested: { 'x.y': { $z: 3 } } } }), withEmptyRefs],
  ];

  test.each(ROWS)('%s', async (_name, make, expected) => {
    const before = handed(await make());
    const after = await received(await make());
    expect(after).toEqual(expected(before));
    // 기준이 헛돌지 않게 — 넘긴 값에도 주인이 붙어 있다
    expect(before.userId).toBe(USER);
  });

  // 작업을 넣는 길들이 만드는 입력에서 달라지는 둘(없어진 입력의 칸이 빈 목록으로 생긴다 · 빈 additionalParams 가 빠진다)이
  // 처리기가 밖으로 보내는 값을 바꾸지 않는다 — 넘긴 값으로 돌린 것과 처리기가 받는 값으로 돌린 것을 견준다
  describe('그 차이는 처리기가 밖으로 보내는 값을 바꾸지 않는다', () => {
    const FIELDS = [
      { name: 'base_model', label: '모델', type: 'baseModel', defaultValue: 'gpt-test' },
      { name: 'image_size', label: '크기', type: 'select', defaultValue: '1024x1024' },
      { name: 'quality', label: '품질', type: 'select', defaultValue: 'high' },
      { name: 'steps', label: '스텝', type: 'number', defaultValue: 20 },
    ];
    const WORKFLOW = '{"1":{"inputs":{"text":"{{##prompt##}}","negative":"{{##negative_prompt##}}","steps":"{{##steps##}}","model":"{{##base_model##}}","width":"{{##width##}}","height":"{{##height##}}"}}}';
    const INPUTS = [
      ['생성 요청이 만드는 입력', REQUEST],
      ['입력 칸 값이 없는 생성 요청', () => ({ prompt: PROMPT, negativePrompt: '', additionalParams: {}, seed: 7, randomSeed: false, tags: [] })],
      ['실행 루프의 생성 단계가 만드는 입력', () => ({ ...STEP(), seed: 7 })],
    ];
    const PROVIDERS = [
      ['Gemini:image', () => geminiService.generateImage, (calls) => calls[0]],
      ['OpenAI:image', () => gptImageService.generateImage, (calls) => calls[0]],
      ['d-ice-all:image', () => dIceAllService.generateImage, (calls) => calls[0]],
      ['ComfyUI:image', () => comfyUIService.submitWorkflow, (calls) => [calls[0][0], calls[0][1], calls[0][3]]],   // 주소 · 보낼 워크플로 · 제한 시간
    ];
    const cases = PROVIDERS.flatMap(([key, provider, pick]) => INPUTS.map(([inputName, make]) => [`${key} · ${inputName}`, key, provider, pick, make]));

    test.each(cases)('%s', async (_name, key, provider, pick, make) => {
      const before = handed(make());
      const after = await received(make());
      expect(after).not.toEqual(before);   // 견줄 두 값이 실제로 다르다
      const sentWith = async (inputData) => {
        provider().mockReset().mockResolvedValue({ images: [] });
        await queueService.SERVICE_MAP[key]({
          workboardData: { serverType: key.split(':')[0], serverUrl: MODEL_URL, apiKey: 'k', timeout: 1000, outputFormat: 'image', additionalInputFields: FIELDS, workflowData: WORKFLOW },
          inputData, job: { progress: () => {} }, jobId: 'e'.repeat(24), signal: undefined, attachmentOwners: [USER],
        });
        expect(provider()).toHaveBeenCalledTimes(1);
        return JSON.parse(JSON.stringify(pick(provider().mock.calls)));
      };
      const sentBefore = await sentWith(before);
      expect(await sentWith(after)).toEqual(sentBefore);
      // 헛돌지 않게 — 보낸 값에 입력이 실제로 들어 있다
      expect(JSON.stringify(sentBefore)).toContain(PROMPT);
    });
  });
});

describe('넣은 작업이 워커를 지나 완료 기록까지 간다', () => {
  let dir;
  let previousUploadPath;
  let saved;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-jobrun-${process.pid}-`));
    previousUploadPath = process.env.UPLOAD_PATH;
    process.env.UPLOAD_PATH = dir;
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previousUploadPath === undefined) delete process.env.UPLOAD_PATH; else process.env.UPLOAD_PATH = previousUploadPath;
  });
  beforeEach(() => {
    saved = [];
    jest.spyOn(GeneratedImage.prototype, 'save').mockImplementation(async function save() {
      const invalid = this.validateSync();
      if (invalid) throw invalid;
      saved.push(this);
      return this;
    });
    geminiService.generateImage.mockResolvedValue({ images: [{ buffer: Buffer.from('made'), mimeType: 'image/png', filename: 'out.png' }] });
  });
  const work = (data) => queueService.processImageGeneration({ id: 'q', data, progress: jest.fn() });

  test('완료 — 저장된 입력으로 만들고, 결과가 작업 문서에 적힌다', async () => {
    const job = await enqueue({ prompt: '넣은 프롬프트', additionalParams: { resolution: '2K' }, tags: [] });
    expect(lastItem()).toEqual({ jobId: String(job._id) });

    Workboard.findById.mockClear();
    const result = await work(lastItem());
    // 워커는 판을 다시 읽지 않는다 — 넣을 때 적어 둔 사본으로 돈다 (판 모델의 흉내에는 이 조회 하나만 있다)
    expect(Workboard.findById).not.toHaveBeenCalled();
    const [url, , prompt, options] = geminiService.generateImage.mock.calls[0];
    expect([url, prompt, options.resolution]).toEqual([MODEL_URL, '넣은 프롬프트', '2K']);
    expect(saved).toHaveLength(1);
    expect([String(saved[0].userId), String(saved[0].jobId), saved[0].generationParams.prompt]).toEqual([USER, String(job._id), '넣은 프롬프트']);
    expect(result).toMatchObject({ images: [saved[0]._id], videos: [], audios: [], userId: USER });

    await mockQueue.handlers.completed({ id: 'q', data: lastItem() }, result);
    const row = ImageGenerationJob.storedRow(job._id);
    expect([row.status, row.progress, row.resultImages.map(String)]).toEqual(['completed', 100, [String(saved[0]._id)]]);
  });

  // 저장 직전 확인을 지난 뒤에 지워지거나 취소된 작업 — 결과물을 버린다. 지워진 작업은 문서가 없고 대기열 항목에는 식별자뿐이라,
  // 버릴 결과물의 주인은 워커가 결과와 함께 돌려준 값이다
  test.each([
    ['지워졌다', (id) => ImageGenerationJob.drop(id)],
    ['취소됐다', (id) => ImageGenerationJob.transitionStatus(id, 'cancelled')],
  ])('만든 뒤에 작업이 %s → 결과물을 버릴 때 넘기는 주인은 워커가 돌려준 값이다', async (_name, stop) => {
    const deletion = require('../services/jobDeletionService');
    const discard = jest.spyOn(deletion, 'discardJobResults').mockResolvedValue(undefined);
    const job = await enqueue({ prompt: 'p', tags: [] });
    const result = await work(lastItem());
    expect(result.userId).toBe(USER);
    await stop(job._id);

    await mockQueue.handlers.completed({ id: 'q', data: lastItem() }, result);
    expect(discard.mock.calls).toEqual([[String(job._id), { images: result.images, videos: result.videos, audios: result.audios }, { userId: USER }]]);
    expect(ImageGenerationJob.storedRow(job._id)?.status ?? null).toBe(_name === '지워졌다' ? null : 'cancelled');
  });
});

describe('소스의 구조', () => {
  const HOME = 'src/services/jobRun.js';
  const QUEUE = 'src/services/queueService.js';
  /** 주석을 뺀 글 */
  const codeOnly = (code) => {
    let out = '';
    let at = 0;
    for (const comment of ast(code).comments || []) { out += code.slice(at, comment.start); at = comment.end; }
    return out + code.slice(at);
  };
  const countOf = (text, name) => text.split(name).length - 1;

  test('수집기 — 주석에 적힌 이름은 세지 않는다', () => {
    const sample = "// runSpec 을 적는다\nconst a = { runSpec: 1 }; /* runSpec */ q.select('-runSpec'); x.runSpec;";
    expect(countOf(codeOnly(sample), 'runSpec')).toBe(3);
  });

  test('실행 명세 칸의 이름이 나오는 자리 — 백엔드의 네 파일뿐이고, 화면과 MCP 서버에는 없다', () => {
    const table = {};
    for (const file of sourceFiles()) {
      const count = countOf(codeOnly(read(file)), 'runSpec');
      if (count > 0) table[rel(file)] = count;
    }
    // 줄이 생기면: 그 자리가 실행 명세를 **읽어 쓰는지**부터 본다 — 읽는 곳은 워커가 부르는 jobRun 하나다. 응답에 싣는 자리를 만들지 않는다
    expect(table).toEqual({
      'src/models/ImageGenerationJob.js': 2,   // 스키마의 칸 · 응답으로 나갈 꼴에서 빼는 줄
      'src/services/historyItems.js': 1,       // 목록 조회가 그 칸을 빼고 읽는다
      'src/services/jobRun.js': 2,             // 읽는 곳 — 글인지 보고, JSON 으로 읽는다
      'src/services/queueService.js': 1,       // 적는 곳 — 대기열 입구가 작업 문서를 만들 때
    });
    // 화면 · MCP 서버는 주석까지 통틀어 그 이름을 적지 않는다 (응답에 실리지 않는 칸이다)
    const others = listSourceFiles(['frontend/src', 'mcp-server/src']).filter((file) => fs.readFileSync(file, 'utf8').includes('runSpec'));
    expect(others.map((file) => path.relative(ROOT, file))).toEqual([]);
  });

  test('실행 명세를 적는 곳은 대기열 입구 하나, 읽는 곳은 워커 하나다 — jobRun 의 함수를 부르는 자리', () => {
    const table = {};
    const problems = [];
    for (const file of sourceFiles()) {
      const from = rel(file);
      if (from === HOME) continue;
      const code = read(file);
      problems.push(...importProblems(code, /(^|\/)jobRun$/).map((line) => `${from}: ${line}`));
      const uses = importedUses(code, from, HOME, (_imported, call, source) => (call ? flat(source, call) : null));
      problems.push(...uses.problems.map((line) => `${from}: ${line}`));
      if (uses.rows.length > 0) table[from] = uses.rows;
    }
    expect(problems).toEqual([]);
    expect(table).toEqual({
      [QUEUE]: [
        // 워커 — 시작을 승인받으며 돌려받은 문서에서
        'storedInputOf(start.job)',
        'storedSpecOf(start.job)',
        // 대기열 입구 — 입구가 읽은 판과, 넣는 쪽이 정한 허용 소유자로
        'writeRunSpec(workboard, attachmentOwners)',
      ],
    });
  });

  test('대기열 항목에서 읽는 것은 작업의 식별자 하나다', () => {
    const code = read(QUEUE);
    const rows = [];
    traverse(ast(code), {
      'MemberExpression|OptionalMemberExpression'(at) {
        if (memberName(at.node) !== 'data') return;
        const parent = at.parentPath.node;
        if (isMember(parent) && parent.object === at.node) rows.push(flat(code, parent));
        else if (parent.type === 'VariableDeclarator' && parent.init === at.node && parent.id.type === 'ObjectPattern') rows.push(flat(code, parent));
        else rows.push(`통째로 쓴다: ${flat(code, parent)}`);
      },
    });
    // 줄이 생기면: 대기열 항목에 실어 온 값으로 실행하려는 것인지 본다 — 실행할 것은 작업 문서에서 읽는다
    expect(rows).toEqual([
      // 완료 · (완료가 거절됐을 때) 결과물 버리기 · 실패 · 진행률 — 어느 작업의 기록인지
      'job.data.jobId',
      'job.data.jobId',
      'job.data.jobId',
      'job.data.jobId',
      // 워커
      '{ jobId } = job.data',
      // 대기열에서 빼기 · 찾기 — 그 항목이 요청한 작업의 것인지
      'queueJob.data?.jobId',
      'queueJob.data?.jobId',
      'queueJob.data?.jobId',
      'queueJob.data?.jobId',
    ]);
  });

  test('대기열에 넣는 데이터의 칸은 작업의 식별자 하나다', () => {
    const code = read(QUEUE);
    const rows = [];
    traverse(ast(code), {
      CallExpression(at) {
        const { callee, arguments: args } = at.node;
        if (!isMember(callee) || memberName(callee) !== 'add' || callee.object.type !== 'Identifier' || callee.object.name !== 'imageGenerationQueue') return;
        const data = args[1];
        rows.push([
          literal(args[0]),
          data && data.type === 'ObjectExpression' && data.properties.every((prop) => prop.type === 'ObjectProperty' && !prop.computed)
            ? data.properties.map((prop) => (prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key)))
            : `읽지 못한 꼴: ${data ? flat(code, data) : '(없다)'}`,
        ]);
      },
    });
    expect(rows).toEqual([['generateImage', ['jobId']]]);
    expect(isCall({ type: 'CallExpression' })).toBe(true);
  });
});
