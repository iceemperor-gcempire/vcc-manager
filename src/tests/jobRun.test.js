/**
 * 워커는 실행할 것을 작업 문서에서 읽는다 (#1422) — src/services/jobRun.js
 *
 * 대기열(Redis)에는 작업의 식별자만 싣는다. 워커는 시작을 승인받으며 돌려받은 작업 문서에서 입력 · 판의 사본 · 허용 소유자를 읽는다.
 * 실제 queueService 코드를 돌린다 — 이 파일 맨 위에 jest.mock 으로 적은 모듈(대기열 · Redis · 판 · 서버 · 사용자의 조회 · 모델 서버와
 * ComfyUI 를 부르는 함수)은 흉내다. 작업 모델은 실제 스키마에 저장소만 흉내 낸 것이다 (setup/storedJobs).
 * 워커는 꺼낸 작업을 실행하기 전에 판정한다 (#1452 — 작업 주인이 지금 그 판을 실행할 수 있는가). 그 판정은 지금의 판을 **판정에만** 읽고,
 * 실행은 여기서 고정하는 사본으로 한다. 이 파일의 견본은 판정을 지나는 주인과 판이다 (setup/queueRecheckDoubles) — 판정에 막히는 경우는
 * queueRecheckOnStart.test.js 가 본다. 여기서 고정하는 것:
 *   1. 실행 명세(`runSpec`)은 적은 글 그대로 읽힌다 — 스키마와 저장 형식이 다듬지 않는다
 *   2. 실행 명세가 없거나 객체로 읽히지 않는 문서는 고정된 안내로 멈춘다
 *   3. 처리기가 받는 입력은 저장된 입력을 JSON 으로 바꾼 값에 문서 주인의 식별자를 붙인 것이다
 *   4. 넣는 쪽이 넘긴 값과 처리기가 받는 값의 차이를 견본의 표로 적어 둔다 — 스키마나 Mongoose 를 올려 저장되는 꼴이 달라지면 이 표가 깨진다.
 *      견본은 작업을 넣는 세 길(생성 요청 · 실행 루프의 생성 단계 · 재시도)이 만드는 입력의 꼴과, 스키마 · 저장 형식이 다듬는 그 밖의 꼴이다.
 *      세 길의 견본 넷 가운데 재시도의 견본은 그대로이고, 나머지 셋에서 달라지는 것은 둘이다: 없어진 입력의 칸이 빈 목록으로 생기고, 빈
 *      `additionalParams` 가 빠진다. 그 둘이 모델 서버 · ComfyUI 로 보내는 값을 바꾸지 않는 것은 입력 셋(생성 요청 · 입력 칸 값이 없는 생성
 *      요청 · 실행 루프의 생성 단계)으로 네 처리기를 돌려 견준다. 그 밖의 꼴(값 안의 빈 객체 · 종류가 바뀌는 칸 등)은 처리기가
 *      받는 값을 바꾼다 — 표의 줄이 받는 값이다 (빠진 칸은 처리기에게 없는 칸이다)
 *   5. 넣은 작업이 워커를 지나 완료 기록까지 간다 — 결과물의 주인은 워커가 결과와 함께 돌려준 값이다. 워커가 읽는 문서는 시작 승인의
 *      조건부 갱신이 돌려준, 고친 뒤의 문서 전체다. 상태 전이(갈 수 있는 상태 넷)는 모델이 정해 둔 칸만 적는다
 *   6. 소스의 구조: 대기열 항목의 데이터에서 읽는 칸은 작업의 식별자 하나, jobRun 의 함수를 부르는 자리(명세를 적는 함수는 대기열 입구, 읽는
 *      함수는 워커), 작업 모델을 쓰는 자리의 표(모델에 부른 호출은 인자까지, 채팅 탭의 파일은 부르는 이름만)
 *
 * 워커가 받는 값에서 읽히는 첨부 · 허용 소유자는 queueAttachmentOwners.test.js, 서버 연결과 실행 명세가 없는 작업은 queueJobData.test.js,
 * 응답으로 나갈 꼴에 그 칸이 없는 것은 jobStoredWorkflow.test.js 가 본다.
 *
 * **6 이 읽는 것.** 소스에 이름을 그대로 적은 코드다: `x.data.이름` · `const { 이름 } = x.data` · `imageGenerationQueue.add(이름, { … })` ·
 * 맨 위에서 이름 그대로 풀어 가져온 jobRun 의 함수를 부르는 자리 · 주석을 뺀 글에 나오는 `runSpec`.
 * 생성 대기열(queueService)을 본다. 파이프라인 · 작업 절차 실행의 대기열(pipelineRunService)은 다른 대기열이고, 그 항목에는
 * 실행 기록의 식별자와 이어 갈 단계 번호가 실린다.
 * 작업 문서에 쓰는 자리의 표가 읽는 것: 작업 모델을 담은 이름(`const 이름 = require('…/models/ImageGenerationJob')`)과 그 자리에서 불러온
 * 모델에 부른 호출, 모델을 값으로 넘기는 자리, 모델 파일의 경로를 글로 적은 자리, 모델 파일 안에서 `this` 에 부른 호출, 문서를 저장하는
 * 메서드의 이름과 그것을 부르는 호출(부르는 곳이 있는 메서드는 본문까지), 작업 모델을 들이는 파일에서 `.save()` 를 받는 쪽의 이름과 횟수.
 * **못 보는 것**: 계산해 만든 이름, 모델을 넘겨받은 쪽이 그 이름으로 하는 일
 * (줄마다 주석에 적어 둔다), 문서로 읽은 작업을 다른 파일에 넘겨 거기서 고쳐 저장하는 것, 다른 문서에 붙여 읽은 작업(`populate`)을 고쳐
 * 저장하는 것. 채팅 탭의 파일(CHAT_FILES)은 다른 작업 줄기에서 고치는 중이라 줄을 고정하지 않고 부르는 이름만 적는다.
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
jest.mock('../models/User', () => ({ findById: jest.fn() }));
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
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const geminiService = require('../services/geminiService');
const gptImageService = require('../services/gptImageService');
const dIceAllService = require('../services/dIceAllService');
const comfyUIService = require('../services/comfyUIService');
const { writeRunSpec, storedInputOf, storedSpecOf, RunRecordMissingError, RUN_RECORD_MISSING } = require('../services/jobRun');
const { handlerArgsOf, DEFAULT_USER: USER } = require('./setup/storedJobs');
const { boardReads, ownerReads, ownerRow, RECHECK_GROUP } = require('./setup/queueRecheckDoubles');
const { ast, flat, literal, isMember, isCall, memberName, sourceFiles, rel, read, importProblems, importedUses, CHAT_FILES } = require('./setup/sourceScan');
const { ROOT, listSourceFiles } = require('../../scripts/log-call-rule');
const queueService = require('../services/queueService');

const SERVER_ID = '5f0000000000000000000001';
const BOARD_ID = '5f0000000000000000000002';
const OTHER = 'b2'.repeat(12);
const IMG = 'c'.repeat(24);
const MODEL_URL = 'http://model.example.com';
const PROMPT = '보낸 프롬프트';

const boardDoc = (over = {}) => ({
  _id: BOARD_ID, isActive: true, allowedGroupIds: [RECHECK_GROUP], name: '판', workflowData: '{}', outputFormat: 'image',
  serverId: { _id: SERVER_ID, serverType: 'Gemini' },
  additionalInputFields: [],
  incrementUsage: jest.fn(async () => {}),
  ...over,
});
/** 지금의 판을 놓는다 — 대기열 입구(통째로)와 워커의 판정(고른 칸만)이 이 판을 읽는다. 조회마다 한 줄이 `reads` 에 적힌다 */
const readsBoard = (doc) => {
  const reads = boardReads(() => doc);
  Workboard.findById.mockReset().mockImplementation(reads);
  return reads;
};
const enqueue = (inputData, { marker, board } = {}) => {
  readsBoard(boardDoc(board));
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
  // 워커가 꺼낸 작업을 판정할 때 읽는 주인 (#1452) — 켜져 있고 승인된 계정이고 판의 접근 그룹에 든다. 판은 사례가 놓는다 (readsBoard)
  User.findById.mockReset().mockImplementation(ownerReads((id) => ownerRow(id)));
  Workboard.findById.mockReset();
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

  test('빈 객체를 적은 글(`{}`)은 명세로 읽힌다 — 던지지 않고, 서버의 식별자 · 출력 종류 · 입력 칸 정의 · 허용 소유자가 없는 명세를 돌려준다', () => {
    const spec = storedSpecOf(duck({ userId: USER, workflowData: '{"문서":1}', runSpec: '{}' }));
    expect(spec).toEqual({ workboardData: { workflowData: '{"문서":1}' }, attachmentOwnerIds: undefined });
    expect([spec.workboardData.serverId, spec.workboardData.outputFormat, spec.workboardData.additionalInputFields, spec.attachmentOwnerIds]).toEqual([undefined, undefined, undefined, undefined]);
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

// 기준(넘긴 값): 넣는 쪽이 넘긴 입력에 주인과 빈 태그 목록을 붙여 JSON 으로 바꾼 것 — 이 구조를 넣기 전에 워커가 대기열에서 받던 값의 꼴이다.
// 처리기가 받는 값은 저장된 작업 문서에서 만든 것이다. 태그는 양쪽 다 빈 목록으로 둔다 — 태그를 푸는 일은 queueTagAccess.test.js 가 본다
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
    // 작업을 넣는 세 길이 만드는 입력의 견본
    ['생성 요청이 만드는 입력 → 없어진 입력의 칸이 빈 목록으로 생긴다', REQUEST, withEmptyRefs],
    ['실행 루프의 생성 단계가 만드는 입력 (첨부의 id 가 식별자 객체, 값에 날짜) → 같다', STEP, withEmptyRefs],
    ['재시도가 넣는 입력 (다시 읽어 온 작업 문서의 입력) → 그대로다', RETRY, (before) => before],
    ['입력 칸 값이 없는 생성 요청 (additionalParams 가 빈 객체) → 그 칸이 빠진다', () => ({ prompt: 'p', additionalParams: {}, tags: [] }), (before) => without(withEmptyRefs(before), 'additionalParams')],
    // 그 밖의 꼴 — 스키마와 저장 형식이 하는 일을 적어 둔다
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

  // 위 견본에서 달라지는 둘(없어진 입력의 칸이 빈 목록으로 생긴다 · 빈 additionalParams 가 빠진다)이 처리기가 밖으로 보내는 값을
  // 바꾸는지 본다 — 아래 세 입력으로, 넘긴 값으로 돌린 것과 처리기가 받는 값으로 돌린 것을 견준다
  describe('달라지는 둘은 처리기가 밖으로 보내는 값을 바꾸지 않는다 — 입력 셋 · 처리기 넷에서', () => {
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
    // 넣을 때의 판에는 해상도 칸이 있다 — 모델 서버에 넘기는 인자는 판의 칸 값이다 (#1435)
    const RESOLUTION = { name: 'resolution', label: '해상도', type: 'select', defaultValue: '1K', options: [{ key: '1K', value: '1K' }, { key: '2K', value: '2K' }] };
    const job = await enqueue({ prompt: '넣은 프롬프트', additionalParams: { resolution: '2K' }, tags: [] }, { board: { additionalInputFields: [RESOLUTION] } });
    expect(lastItem()).toEqual({ jobId: String(job._id) });

    // 넣은 뒤에 판을 고쳤다 — 지금의 판에는 다른 워크플로 · 다른 출력 종류(이 서버 종류에 처리기가 없는 조합) · 다른 칸이 적혀 있다
    const boardNow = readsBoard(boardDoc({ workflowData: '{"고친":1}', outputFormat: 'video', additionalInputFields: [{ name: 'resolution', label: '고친 칸', type: 'image' }] }));
    const result = await work(lastItem());
    // 워커는 판을 **판정에만** 읽는다 (#1452) — 한 번, 판의 식별자와 판정에 쓰는 칸(활성 · 접근 그룹 · 서버)과 서버의 식별자 · 활성 칸만 골라서.
    // 실행은 넣을 때 적어 둔 사본으로 한다: 지금의 판의 출력 종류로 돌렸다면 처리기를 찾지 못하고 멈춘다 (판 모델의 흉내에는 이 조회 하나만 있다)
    expect(boardNow.reads).toEqual([{ id: BOARD_ID, select: ['_id isActive allowedGroupIds serverId'], populate: [['serverId', '_id isActive']], lean: 0 }]);
    expect(Workboard.findById).toHaveBeenCalledTimes(1);
    expect(geminiService.generateImage).toHaveBeenCalledTimes(1);
    const [url, , prompt, options] = geminiService.generateImage.mock.calls[0];
    expect([url, prompt, options.resolution]).toEqual([MODEL_URL, '넣은 프롬프트', '2K']);
    expect(saved).toHaveLength(1);
    expect([String(saved[0].userId), String(saved[0].jobId), saved[0].generationParams.prompt]).toEqual([USER, String(job._id), '넣은 프롬프트']);
    expect(result).toMatchObject({ images: [saved[0]._id], videos: [], audios: [], userId: USER });

    await mockQueue.handlers.completed({ id: 'q', data: lastItem() }, result);
    const row = ImageGenerationJob.storedRow(job._id);
    expect([row.status, row.progress, row.resultImages.map(String)]).toEqual(['completed', 100, [String(saved[0]._id)]]);

    // 워커가 읽은 문서는 시작 승인의 조건부 갱신이 돌려준 것이다. 그 갱신에 넘기는 것은 셋이다 — 조건, 바꿀 값, 고친 뒤의 문서를
    // 달라는 선택지. 칸을 골라 읽지 않는다 (저장소 흉내는 선택지를 보지 않으니 넘긴 인자로 본다)
    const claim = ImageGenerationJob.findOneAndUpdate.mock.calls[0];
    expect(claim).toHaveLength(3);
    expect([claim[0], Object.keys(claim[1]), Object.keys(claim[1].$set), claim[2]])
      .toEqual([{ _id: String(job._id), status: { $in: ['pending'] } }, ['$set'], ['status', 'startedAt'], { new: true }]);
  });

  // 상태 전이는 받은 값 가운데 모델이 정해 둔 칸만 적는다. 워커가 읽는 칸을 실어 보내도 작업 문서의 그 칸은 그대로다 —
  // 갈 수 있는 상태 넷(모델의 STATUS_FROM)에서 본다. 끝 상태는 걸린 시간을 적는 갱신을 한 번 더 한다 — 그 갱신이 적는 칸도 본다
  const MOVES = [
    // [갈 상태, 조건부 갱신이 적는 칸, 뒤따르는 갱신이 적는 칸, 적힌 진행률]
    ['processing', ['status', 'startedAt', 'progress'], [], 5],
    ['completed', ['status', 'completedAt', 'progress'], [['actualTime', 'startedAt']], 100],
    ['failed', ['status', 'completedAt', 'progress'], [['actualTime', 'startedAt']], 5],
    ['cancelled', ['status', 'progress'], [], 5],
  ];
  test('표의 갈 상태는 모델이 정해 둔 상태 전부다', () => {
    expect(MOVES.map(([to]) => to).sort()).toEqual(Object.keys(ImageGenerationJob.STATUS_FROM).sort());
  });
  test.each(MOVES)('%s 로 바꾸며 함께 쓰는 값은 정해 둔 칸이다 — 입력 · 판의 사본 · 주인 · 판의 식별자를 실어 보내도 적히지 않는다', async (to, keys, followUps, progress) => {
    const job = await enqueue({ prompt: PROMPT, additionalParams: { steps: 20 }, tags: [] });
    const picked = (stored) => JSON.stringify([stored.inputData, stored.workflowData, stored.runSpec, String(stored.userId), String(stored.workboardId)]);
    const before = picked(ImageGenerationJob.storedRow(job._id));
    expect(before).toContain(PROMPT);
    ImageGenerationJob.findOneAndUpdate.mockClear();
    ImageGenerationJob.updateOne.mockClear();

    const moved = await ImageGenerationJob.transitionStatus(job._id, to, {
      inputData: { prompt: '바꾼 프롬프트' }, workflowData: '{"바꾼":1}', runSpec: '{}', userId: OTHER, workboardId: OTHER, status: 'pending', progress: 5,
      startedAt: new Date(0),
    });
    // 헛돌지 않게 — 전이는 실제로 일어났고, 정해 둔 칸(진행률)은 적혔다
    expect([moved.status, moved.progress]).toEqual([to, progress]);
    expect(ImageGenerationJob.findOneAndUpdate.mock.calls.map(([, update]) => [Object.keys(update), Object.keys(update.$set)])).toEqual([[['$set'], keys]]);
    expect(ImageGenerationJob.updateOne.mock.calls.map(([, update]) => [Object.keys(update), Object.keys(update.$set)])).toEqual(followUps.map((fields) => [['$set'], fields]));
    expect(picked(ImageGenerationJob.storedRow(job._id))).toBe(before);
    expect(picked(moved.toObject())).toBe(before);
  });

  // 저장 직전 확인을 지난 뒤에 지워지거나 취소된 작업 — 결과물을 버린다. 지워진 작업은 문서가 없고 대기열 항목의 데이터에는 식별자뿐이라,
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

  test('jobRun 의 함수를 부르는 자리 — 명세를 적는 함수는 대기열 입구, 읽는 함수는 워커', () => {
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

  test('대기열 항목의 데이터(`data`)에서 읽는 칸은 작업의 식별자 하나다', () => {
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

  // ── 작업 문서에 쓰는 자리 ──
  // 워커는 실행할 것을 작업 문서에서 읽는다. 작업 모델을 쓰는 자리를 표로 적어 둔다 — 모델에 부른 호출은 인자까지 적는다
  // (어느 문서의 어느 칸에 쓰는지가 그 줄에 보인다). 채팅 탭의 파일은 부르는 이름만 적는다
  const JOB_MODEL = 'src/models/ImageGenerationJob.js';
  const isJobModelPath = (text) => /(^|\/)models\/ImageGenerationJob(\.js)?$/.test(text || '');
  const isJobModelRequire = (node) => !!node && node.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require'
    && node.arguments.length === 1 && isJobModelPath(literal(node.arguments[0]));
  // 모델에 부르는 읽기 — 이 이름으로 부른 호출은 적지 않는다
  const MODEL_READS = ['find', 'findOne', 'findById', 'countDocuments', 'exists', 'distinct', 'aggregate'];
  /** 넘기는 인자를 줄여 적는다 — 이름은 그대로, 객체는 칸 이름만 */
  const brief = (node) => {
    if (node.type === 'Identifier') return node.name;
    if (node.type !== 'ObjectExpression') return '…';
    return `{ ${node.properties.map((prop) => (prop.type !== 'ObjectProperty' ? '...' : prop.computed ? '[…]' : prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key))).join(', ')} }`;
  };
  /**
   * 한 파일에서, 작업 모델을 쓰는 자리 가운데 읽기 호출이 아닌 것.
   *   - 모델에 부른 호출은 인자까지 통째로 적는다 (`모델.updateOne({ … }, { $set: { memo } })`)
   *   - 모델을 값으로 넘기는 자리는 "넘긴다:" 로 적는다 — 호출의 인자면 그 호출을 줄여서, 객체의 칸이면 그 객체(함수에 싸서 넘기면 그 칸)를
   *   - 모델 파일의 경로를 require 밖에 글로 적어 둔 자리는 "경로를 글로 적는다:", 등록된 이름으로 꺼내는 자리는 "이름으로 꺼낸다:" 로 적는다
   */
  function jobModelUses(code) {
    const rows = [];
    const use = (at) => {
      const parent = at.parent;
      if (isMember(parent) && parent.object === at.node) {
        const call = isCall(at.parentPath.parent) && at.parentPath.parent.callee === parent ? at.parentPath.parent : null;
        if (!(call && MODEL_READS.includes(memberName(parent)))) rows.push(flat(code, call || parent));
        return;
      }
      if (parent.type === 'NewExpression' && parent.callee === at.node) { rows.push(`new ${flat(code, at.node)}(…)`); return; }
      if (isCall(parent) && parent.arguments.includes(at.node)) { rows.push(`넘긴다: ${flat(code, parent.callee)}(${parent.arguments.map(brief).join(', ')})`); return; }
      let holder = at.parentPath;
      while (holder.isArrowFunctionExpression()) holder = holder.parentPath;
      if (holder.isObjectProperty()) rows.push(`넘긴다: ${flat(code, holder === at.parentPath ? holder.parent : holder.node)}`);
      else if (holder.isArrayExpression()) rows.push(`넘긴다: ${holder.parentPath.isVariableDeclarator() ? flat(code, holder.parent.id) : '(이름 없는 목록)'} 의 원소`);
      else rows.push(`넘긴다: ${flat(code, holder.node)}`);
    };
    traverse(ast(code), {
      VariableDeclarator(at) {
        const { id, init } = at.node;
        if (!isJobModelRequire(init)) return;
        if (id.type !== 'Identifier') rows.push(`읽지 못한 꼴: ${flat(code, at.node)}`);
        else for (const ref of at.scope.getBinding(id.name).referencePaths) use(ref);
      },
      CallExpression(at) {
        const { callee, arguments: args } = at.node;
        if (isJobModelRequire(at.node)) { if (!(at.parentPath.isVariableDeclarator() && at.parent.init === at.node)) use(at); return; }
        const name = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
        if (name === 'model' && args.length === 1 && literal(args[0]) === 'ImageGenerationJob') rows.push(`이름으로 꺼낸다: ${flat(code, at.node)}`);
      },
      'MemberExpression|OptionalMemberExpression'(at) {
        if (memberName(at.node) === 'ImageGenerationJob') rows.push(`이름으로 꺼낸다: ${flat(code, at.node)}`);
      },
      StringLiteral(at) {
        if (isJobModelPath(at.node.value) && !isJobModelRequire(at.parent)) rows.push(`경로를 글로 적는다: ${flat(code, at.parent)}`);
      },
    });
    return rows;
  }
  /** 한 파일에서 `this` 에 부르는 것 가운데 읽기가 아닌 것 — 모델 파일의 statics · methods 가 하는 쓰기 */
  function ownCalls(code) {
    const rows = [];
    traverse(ast(code), {
      'CallExpression|OptionalCallExpression'(at) {
        const { callee } = at.node;
        if (isMember(callee) && callee.object.type === 'ThisExpression' && !MODEL_READS.includes(memberName(callee))) rows.push(flat(code, at.node));
      },
    });
    return rows;
  }
  /** 스키마의 methods 가운데 그 안에서 `this.save()` 를 부르는 것의 이름 — 문서에 부르면 그 문서를 저장하는 메서드 */
  function savingMethods(code) {
    const names = [];
    traverse(ast(code), {
      AssignmentExpression(at) {
        const { left } = at.node;
        if (!isMember(left) || !isMember(left.object) || memberName(left.object) !== 'methods') return;
        let saves = false;
        at.get('right').traverse({
          'CallExpression|OptionalCallExpression'(inner) {
            const { callee } = inner.node;
            if (isMember(callee) && callee.object.type === 'ThisExpression' && memberName(callee) === 'save') saves = true;
          },
        });
        if (saves) names.push(memberName(left));
      },
    });
    return names;
  }
  /** 한 파일에서, 주어진 이름의 메서드를 부르는 호출 — 받는 쪽이 무엇이든 */
  function methodCalls(code, names) {
    const rows = [];
    traverse(ast(code), {
      'CallExpression|OptionalCallExpression'(at) {
        const { callee } = at.node;
        if (isMember(callee) && names.includes(memberName(callee))) rows.push(flat(code, at.node));
      },
    });
    return rows;
  }
  /** 한 파일에서 `.save()` 를 부르는 받는 쪽의 이름과 횟수 (`이름 ×횟수`, 이름순) */
  const saveReceivers = (code) => {
    const counts = new Map();
    for (const row of methodCalls(code, ['save'])) { const who = row.slice(0, row.lastIndexOf('.save')); counts.set(who, (counts.get(who) || 0) + 1); }
    return [...counts].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([who, count]) => `${who} ×${count}`);
  };
  /** 스키마의 methods 에 놓은 함수의 본문 (이름 → 한 줄로 편 글) */
  function methodBodies(code) {
    const bodies = {};
    traverse(ast(code), {
      AssignmentExpression(at) {
        const { left, right } = at.node;
        if (isMember(left) && isMember(left.object) && memberName(left.object) === 'methods' && right.body) bodies[memberName(left)] = flat(code, right.body);
      },
    });
    return bodies;
  }
  const bindsJobModel = (code) => {
    let found = false;
    traverse(ast(code), { CallExpression(at) { if (isJobModelRequire(at.node)) found = true; } });
    return found;
  };
  const jobTable = (collect, only = () => true) => {
    const ours = {}; const chat = {};
    for (const file of sourceFiles()) {
      const from = rel(file);
      if (from === JOB_MODEL || !only(read(file))) continue;
      const rows = collect(read(file));
      if (rows.length === 0) continue;
      // 채팅 탭의 파일은 다른 작업 줄기에서 고치는 중이다 — 줄을 고정하지 않고 부르는 이름만 적는다
      if (CHAT_FILES.includes(from)) chat[from] = rows.map((row) => row.split('(')[0]); else ours[from] = rows;
    }
    return { ours, chat };
  };

  test('수집기 — 읽기 호출은 빼고, 쓰는 호출 · 넘기는 자리 · 글로 적은 경로를 잡는다', () => {
    const head = "const Job = require('../models/ImageGenerationJob');\nconst Workboard = require('../models/Workboard');\n";
    expect(jobModelUses(`${head}async function a() { await Job.findById(id).lean(); await Job?.find({}); await Job.aggregate([]); await Workboard.updateOne({}, {}); }`)).toEqual([]);
    expect(jobModelUses(`${head}async function a() { await Job.updateOne({ _id }, { $set: { memo } }); await Job\n  .deleteMany ({ userId }); return new Job({}); }`))
      .toEqual(['Job.updateOne({ _id }, { $set: { memo } })', 'Job .deleteMany ({ userId })', 'new Job(…)']);
    expect(jobModelUses(`${head}const col = Job.collection; const Model = Job; create(Job, { userId, 'inputData.tags': tags, ...rest }, opts()); const T = [{ name: 'j', model: Job }]; const ALL = [Job, Workboard];`))
      .toEqual(['Job.collection', '넘긴다: Model = Job', '넘긴다: create(Job, { userId, inputData.tags, ... }, …)', "넘긴다: { name: 'j', model: Job }", '넘긴다: ALL 의 원소']);
    expect(jobModelUses("const KIND = { load: () => require('../models/ImageGenerationJob'), read: () => require('../models/ImageGenerationJob').find({}) };"))
      .toEqual(["넘긴다: load: () => require('../models/ImageGenerationJob')"]);
    expect(jobModelUses("async function a() { await require('../models/ImageGenerationJob.js').updateMany({}, { $set: { x: 1 } }); }"))
      .toEqual(["require('../models/ImageGenerationJob.js').updateMany({}, { $set: { x: 1 } })"]);
    expect(jobModelUses("const ROWS = [['../models/ImageGenerationJob', 'userId', 'inputData.tags']]; const { find } = require('../models/ImageGenerationJob');"))
      .toEqual(["경로를 글로 적는다: ['../models/ImageGenerationJob', 'userId', 'inputData.tags']", "읽지 못한 꼴: { find } = require('../models/ImageGenerationJob')"]);
    expect(jobModelUses("const a = mongoose.model('ImageGenerationJob'); const b = mongoose.models.ImageGenerationJob; mongoose.model('ImageGenerationJob', schema); mongoose.model('Workboard');"))
      .toEqual(["이름으로 꺼낸다: mongoose.model('ImageGenerationJob')", '이름으로 꺼낸다: mongoose.models.ImageGenerationJob']);
    // 다른 모델 · 이름만 같은 다른 모듈은 잡지 않는다
    expect(jobModelUses("const ImageGenerationJob = require('./other');\nasync function a() { await ImageGenerationJob.updateOne({}, {}); }")).toEqual([]);

    const model = 's.statics.move = async function () { await this.findOne({}); await this.findOneAndUpdate(a, b, c); }; s.methods.bump = function () { this.n += 1; return this.save(); }; s.methods.can = function () { return this.n < 3; };';
    expect(ownCalls(model)).toEqual(['this.findOneAndUpdate(a, b, c)', 'this.save()']);
    expect(savingMethods(model)).toEqual(['bump']);
    expect(methodCalls('await job.bump(); await other?.bump(1); bump(); job.can();', ['bump'])).toEqual(['job.bump()', 'other?.bump(1)']);
    expect(saveReceivers('await run.save(); await run.save(); await created.project.save(); save();')).toEqual(['created.project ×1', 'run ×2']);
    expect(methodBodies(model)).toEqual({ bump: '{ this.n += 1; return this.save(); }', can: '{ return this.n < 3; }' });
  });

  // 워커가 읽는 칸의 이름이 나오는 세 줄 — 아래 두 테스트가 같이 쓴다
  const STORED_FORM_ROW = "넘긴다: require('./historyService').storedFormOf(ImageGenerationJob, { userId, workboardId, inputData })";
  const CREATE_ROW = "넘긴다: require('./historyService').create(ImageGenerationJob, { _id, userId, workboardId, inputData, inputData.tags, workflowData, runSpec, queueJobId, ..., ... }, { outputFormat, workboardName })";
  const TAG_PULL_ROW = "경로를 글로 적는다: ['../models/ImageGenerationJob', 'userId', 'inputData.tags']";
  const namesWorkerFields = (row) => /inputData|workflowData|runSpec/.test(row.replace(/resolvedWorkflowData/g, ''));

  test('작업 모델을 쓰는 자리 가운데 읽기 호출이 아닌 것의 표 — 모델에 부른 호출은 인자까지 적고, 채팅 탭의 파일은 부르는 이름만 적는다', () => {
    const { ours, chat } = jobTable(jobModelUses);
    // 줄이 생기면: 그 쓰기가 **대기 중인 작업의 입력 · 판의 사본 · 주인**을 바꾸는지부터 본다 — 워커는 그 값으로 실행한다.
    // 바꾼다면 표가 아니라 코드를 고친다: 입력을 바꾸는 일은 대기열 입구를 다시 지나는 새 작업으로 한다
    // 채팅 도구는 작업을 만든 뒤에 쓰지 않는다 — 대화 연결(conversationId)은 대기열 입구가 작업을 만들 때 함께 적는다 (#1342)
    expect(chat).toEqual({});
    expect(ours).toEqual({
      'src/routes/jobs.js': [
        'ImageGenerationJob.updateOne({ _id: job._id }, { $set: { memo } })',   // 메모
        "ImageGenerationJob.transitionStatus(job._id, 'cancelled')",             // 취소 — 상태
      ],
      // 백업 대상 표 — 백업이 읽고, 복원(restoreService)이 이 모델로 쓴다: 없는 문서는 넣고, 덮어쓰기 복원이면 같은 식별자의 문서에 백업의
      // 칸을 적고, 완전 교체 복원이면 컬렉션을 비운 뒤 넣는다
      'src/services/backupCollections.js': ["넘긴다: { name: 'ImageGenerationJob', model: ImageGenerationJob }"],
      // 대화를 지울 때 그 대화에 걸린 작업에서 대화의 식별자를 거둔다
      'src/services/historyDeletion.js': ['ImageGenerationJob.updateMany({ conversationId: item._id, userId: item.userId }, { $unset: { conversationId: 1 } })'],
      // 히스토리 색인 — 넘겨받은 쪽(historyService)은 이 이름으로 읽기만 한다. 만드는 것은 아래 대기열 입구의 create 다
      'src/services/historyKinds.js': ["넘긴다: load: () => require('../models/ImageGenerationJob')"],
      'src/services/jobDeletionService.js': [
        "ImageGenerationJob.transitionStatus(job._id, 'cancelled', {}, { from: ['pending'] })",
        'ImageGenerationJob.deleteMany({ _id: { $in: ids }, userId, status: { $in: FINISHED_STATUSES } })',
        "ImageGenerationJob.transitionStatus(job._id, 'cancelled')",
        'ImageGenerationJob.findByIdAndDelete(job._id)',
      ],
      'src/services/jobReconcileService.js': ["ImageGenerationJob.transitionStatus(jobId, 'failed', { error: { message, code: INTERRUPTED_CODE } })"],
      'src/services/queueService.js': [
        // 입력을 채워 만든 워크플로 — 그 칸 하나 (jobStoredWorkflow.test.js 가 적는 값을 본다)
        'ImageGenerationJob.findByIdAndUpdate(jobId, { resolvedWorkflowData: injectError.resolvedWorkflowString, })',
        'ImageGenerationJob.findByIdAndUpdate(jobId, { resolvedWorkflowData: JSON.stringify(workflowJson), })',
        // 시작 승인 · 완료와 실패 — 상태와, 모델이 정해 둔 칸 (아래 "상태를 바꾸며 함께 쓰는 값")
        "ImageGenerationJob.transitionStatus(jobId, 'processing')",
        'ImageGenerationJob.transitionStatus(jobId, status, data)',
        // 진행률
        "ImageGenerationJob.updateOne( { _id: jobId, status: { $in: ['pending', 'processing'] }, $or: [{ progress: { $lt: progress } }, { progress: { $exists: false } }, { progress: null }] }, { $set: { progress } } )",
        // 대기열 입구 — 스키마로 바꿔 본 꼴을 만든다 (쓰지 않는다)
        STORED_FORM_ROW,
        // 대기열 입구 — **작업 문서를 만든다.** 워커가 읽는 칸(입력 · 판의 사본 · 주인)을 적는 곳은 이 줄이다
        CREATE_ROW,
      ],
      // 태그를 지울 때 그 태그를 단 문서에서 뗀다 — 작업은 입력의 태그 목록에서 (`$pull`)
      'src/services/tagCleanup.js': [TAG_PULL_ROW],
      'src/services/userDeletionService.js': [
        // 사용자를 지울 때 그 사용자의 문서를 지우는 모델 목록 (무결성 정리가 같은 목록으로 주인 없는 문서를 지운다)
        '넘긴다: USER_CONTENT_MODELS 의 원소',
        '넘긴다: historyService.idsOf(ImageGenerationJob, { userId })',
        'ImageGenerationJob.deleteMany({ userId })',
      ],
    });
  });

  // 셋째 줄은 태그 정리가 모델과 칸의 경로를 적어 둔 표다. 그 경로로 하는 쓰기(`$pull`)는 requestIdsGuard.test.js 가 글로 고정한다
  test('워커가 읽는 칸의 이름(inputData · workflowData · runSpec)이 나오는 줄은 셋이다 — 스키마로 바꿔 보는 줄 · 만드는 줄 · 태그 정리의 경로 표', () => {
    const { ours, chat } = jobTable(jobModelUses);
    const named = Object.entries(ours).flatMap(([file, rows]) => rows.filter(namesWorkerFields).map((row) => `${file} — ${row}`));
    expect(named).toEqual([`${QUEUE} — ${STORED_FORM_ROW}`, `${QUEUE} — ${CREATE_ROW}`, `src/services/tagCleanup.js — ${TAG_PULL_ROW}`]);
    // 채팅 탭의 파일은 줄을 고정하지 않으니 여기서 따로 본다 — 그 파일의 줄에는 그 칸의 이름이 없다
    for (const file of Object.keys(chat)) expect(jobModelUses(read(file)).filter(namesWorkerFields)).toEqual([]);
    // 헛돌지 않게 — 그 이름이 든 줄을 실제로 가려낸다
    expect(['M.updateOne({ _id }, { $set: { \'inputData.prompt\': p } })', 'M.updateOne({ _id }, { resolvedWorkflowData: w })'].filter(namesWorkerFields)).toHaveLength(1);
  });

  test('모델 파일의 statics · methods 가 하는 쓰기, 그리고 문서를 저장하는 메서드를 부르는 자리', () => {
    const model = read(JOB_MODEL);
    expect(ownCalls(model)).toEqual([
      // 상태 전이 — 조건부 갱신 하나. 고친 뒤의 문서를 통째로 돌려준다 (`{ new: true }`, 고르는 칸 없음): 워커는 이 문서에서 실행할 것을 읽는다
      'this.findOneAndUpdate({ _id: jobId, status: { $in: from } }, { $set: set }, { new: true })',
      'this.updateOne({ _id: doc._id }, { $set: extra })',   // 걸린 시간 · 비어 있던 시작 시각
      'this.save()',   // updateStatus — 이름을 그대로 적어 부르는 호출이 아래 표에 없다
      'this.save()',   // incrementRetry
    ]);
    expect(savingMethods(model)).toEqual(['updateStatus', 'incrementRetry']);
    // 줄이 생기면: 그 문서가 대기 중일 수 있는지, 저장 전에 문서의 입력 · 판의 사본에 값을 적는지 본다
    expect(jobTable((code) => methodCalls(code, savingMethods(model)))).toEqual({
      ours: { 'src/routes/jobs.js': ['job.incrementRetry()'] },   // 재시도 — 끝난 옛 작업의 재시도 횟수
      chat: {},
    });
    // 부르는 곳이 있는 메서드의 본문 — 저장 전에 고치는 칸은 재시도 횟수다
    expect(methodBodies(model).incrementRetry).toBe('{ this.retryCount += 1; return this.save(); }');
  });

  test('작업 모델을 들이는 파일에서 `.save()` 를 부르는 받는 쪽의 이름과 횟수 — 파일마다 적어 둔다', () => {
    // 이름으로 본다 (그 변수에 무엇이 담겼는지는 읽지 못한다). 줄이 생기거나 횟수가 달라지면: 저장하는 것이 작업 문서인지 본다 —
    // 작업 문서의 칸은 위 표의 호출(정해 둔 칸만 적는 갱신)로 고친다. 읽어서 고쳐 저장하면 그 사이 다른 쪽이 쓴 값을 덮는다 (#1328)
    expect(jobTable(saveReceivers, bindsJobModel)).toEqual({
      ours: {
        'src/routes/images.js': ['audio ×1', 'image ×2', 'uploadedAudio ×1', 'uploadedImage ×1', 'uploadedVideo ×1', 'video ×1'],   // 미디어 문서
        'src/routes/jobs.js': ['conversation ×4'],                                                                              // 글 작업의 대화
        'src/routes/projects.js': ['created.project ×1', 'project ×4', 'tag ×1'],
        'src/routes/users.js': ['req.user ×1', 'user ×1'],
        'src/routes/workboards.js': ['duplicatedWorkboard ×1', 'existing ×1', 'newWorkboard ×1', 'workboard ×4'],
        'src/services/pipelineRunService.js': ['conversation ×2', 'run ×7'],                                                    // 실행 기록 · 글 단계의 대화
        'src/services/queueService.js': ['savedItem ×1'],                                                                       // 만든 결과물의 문서
      },
      chat: {},
    });
  });

  test('`$out` · `$merge` 라는 글이 든 소스 파일은 없다 — aggregate 를 읽기로 치는 근거 (계산해 만든 이름은 읽지 못한다)', () => {
    expect(sourceFiles().filter((file) => /\$(out|merge)\b/.test(read(file))).map(rel)).toEqual([]);
  });
});
