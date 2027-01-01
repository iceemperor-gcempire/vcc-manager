/**
 * 대기열에 넣는 작업 데이터 (#1411 · #1422) — 실제 queueService 코드를 돌린다. 이 파일 맨 위에 jest.mock 으로 적은 모듈(대기열 · Redis ·
 * 판 · 서버 · 사용자의 조회 · 모델 서버를 부르는 함수)은 흉내다.
 *
 * - 넣을 때: 대기열 항목에는 작업의 식별자 하나만 싣는다. 실행할 것은 작업 문서에 적어 둔다 — 서버는 식별자만 적고,
 *   주소 · 키 · 제한 시간은 문서에도 적지 않는다
 * - 실행할 때: 시작을 승인받으며 돌려받은 작업 문서에서 입력과 실행 명세를 읽고, 거기 적힌 식별자로 서버 문서를 읽어
 *   주소와 키를 같은 문서에서 함께 가져다 쓴다. 대기열 항목에 실려 온 다른 값은 읽지 않는다
 * - 그 사이에 워커는 꺼낸 작업을 판정한다 (#1452 — 작업 주인이 지금 그 판을 실행할 수 있는가). 이 파일의 견본은 "넣은 뒤 달라진 것이 없다"다:
 *   켜져 있고 승인된 주인이 판의 접근 그룹에 들고, 판은 넣을 때의 서버에 연결돼 있다 (setup/queueRecheckDoubles). 판정에 막히는 경우는
 *   queueRecheckOnStart.test.js 가 본다
 *
 * 작업 모델도 jest.mock 으로 바꿔 끼운다 — 실제 스키마에 저장소만 흉내 낸 것이다 (setup/storedJobs): 입구가 만든 문서가 저장 형식을 지나
 * 워커에게 간다.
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

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const User = require('../models/User');
const geminiService = require('../services/geminiService');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { DEFAULT_USER: USER } = require('./setup/storedJobs');
const { boardReads, ownerReads, ownerRow, RECHECK_GROUP } = require('./setup/queueRecheckDoubles');
const { RetiredInputError, RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');
const { RunRecordMissingError, RUN_RECORD_MISSING } = require('../services/jobRun');
const { encryptSecret } = require('../utils/secretCrypto');
const queueService = require('../services/queueService');

const KEY_HEX = 'ab'.repeat(32);
const SECRET = 'zz-server-key-must-not-be-queued-zz';
const OLD_URL = 'http://old.example.com';
const NOW_URL = 'http://now.example.com';
const SERVER_ID = '5f0000000000000000000001';
const OTHER_SERVER_ID = '5f00000000000000000000ff';
const BOARD_ID = '5f0000000000000000000002';

/** 객체 안의 모든 이름과 글 값을 훑는다 */
const walk = (value, visit, key = '') => {
  visit(key, value);
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, k);
};
/** 저장된 작업을 JSON 으로 바꾼 것 — 실행 명세(JSON 글)은 풀어서 함께 본다 */
const storedOf = (id) => {
  const row = JSON.parse(JSON.stringify(ImageGenerationJob.storedRow(id)));
  return { ...row, runSpec: JSON.parse(row.runSpec) };
};
/** 워커를 부른다 — 대기열이 넘기는 꼴. extra 는 대기열 항목에 더 실려 온 값이다 */
const work = (jobId, extra = {}) => queueService.processImageGeneration({ id: '7', data: { jobId, ...extra }, progress: jest.fn() });

let previousKey;
beforeAll(async () => {
  previousKey = process.env.CONFIG_ENCRYPTION_KEY;
  process.env.CONFIG_ENCRYPTION_KEY = KEY_HEX;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
afterAll(() => {
  if (previousKey === undefined) delete process.env.CONFIG_ENCRYPTION_KEY; else process.env.CONFIG_ENCRYPTION_KEY = previousKey;
});
beforeEach(() => {
  mockQueue.added.length = 0;
  mockQueue.add.mockClear();
  ImageGenerationJob.resetStore();
  geminiService.generateImage.mockReset();
  Server.findById.mockReset();
  // 워커가 꺼낸 작업을 판정할 때 읽는 주인과 판 (#1452) — 넣은 뒤 달라진 것이 없는 견본이다. 사례가 판을 따로 놓으면 그 판이 읽힌다
  User.findById.mockReset().mockImplementation(ownerReads((id) => ownerRow(id)));
  Workboard.findById.mockReset();
  readsBoard(workboardDoc());
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const workboardDoc = (over = {}) => ({
  _id: BOARD_ID,
  isActive: true,
  allowedGroupIds: [RECHECK_GROUP],
  workflowData: '{}',
  outputFormat: 'image',
  // 판에 복사돼 있는 주소는 옛 값이다 — 서버 문서의 주소가 기준이다
  serverUrl: OLD_URL,
  serverId: { _id: SERVER_ID, serverType: 'Gemini', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET), timeout: 4321 } },
  additionalInputFields: [],
  incrementUsage: jest.fn(async () => {}),
  ...over,
});
/** 지금의 판을 놓는다 — 대기열 입구(통째로)와 워커의 판정(고른 칸만)이 이 판을 읽는다 */
const readsBoard = (doc) => Workboard.findById.mockImplementation(boardReads(() => doc));

describe('넣을 때 — 대기열에는 작업의 식별자만 싣는다', () => {
  test('대기열 항목의 데이터는 작업의 식별자 하나다', async () => {
    readsBoard(workboardDoc());
    const job = await queueService.addImageGenerationJob(USER, BOARD_ID, { prompt: 'p' });

    expect(mockQueue.added).toHaveLength(1);
    expect(mockQueue.added[0]).toEqual({ name: 'generateImage', data: { jobId: String(job._id) }, opts: { priority: 0, jobId: String(job._id) } });
    // 대기열 저장소에 들어가는 꼴 그대로(JSON)도 확인한다
    expect(JSON.parse(JSON.stringify(mockQueue.added[0].data))).toEqual({ jobId: String(job._id) });
  });

  test('실행할 것은 작업 문서에 적는다 — 서버는 식별자만, 주소 · 키 · 제한 시간은 문서에도 없다', async () => {
    const field = { name: 'steps', label: '스텝', type: 'number', formatString: '{{##steps##}}', defaultValue: 20 };
    readsBoard(workboardDoc({ workflowData: '{"1":{}}', additionalInputFields: [field] }));
    const job = await queueService.addImageGenerationJob(USER, BOARD_ID, { prompt: 'p' });

    const stored = storedOf(job._id);
    expect(stored.workflowData).toBe('{"1":{}}');
    expect(stored.runSpec).toEqual({ serverId: SERVER_ID, outputFormat: 'image', additionalInputFields: [field], attachmentOwnerIds: [USER] });
    expect(stored.inputData.prompt).toBe('p');

    const names = []; const texts = [];
    walk(stored, (key, value) => { names.push(key); if (typeof value === 'string') texts.push(value); });
    // 이름으로도, 값으로도 없다 — 암호문도 적지 않는다
    expect(names.filter((n) => /apikey|secret|password|token|serverurl|servertype|timeout|configuration/i.test(n))).toEqual([]);
    expect(texts.some((t) => t.includes(SECRET))).toBe(false);
    expect(texts.some((t) => t.startsWith('enc:'))).toBe(false);
    expect(texts.some((t) => t.includes(OLD_URL) || t.includes(NOW_URL))).toBe(false);
    // 풀지 않은 글에도 없다
    const raw = JSON.stringify(ImageGenerationJob.storedRow(job._id));
    for (const text of [SECRET, 'enc:', OLD_URL, NOW_URL]) expect(raw).not.toContain(text);
  });

  // 서버가 없는 판 · 서버가 꺼진 판은 대기열 입구에서 막는다 (#1431) — 넣고 나서 실행할 때 멈추게 두지 않는다
  test.each([
    ['서버가 연결되지 않은 작업판', { serverId: null }, '작업판에 연결된 서버가 없음'],
    ['서버가 꺼진 작업판', { serverId: { _id: SERVER_ID, serverType: 'Gemini', isActive: false } }, '작업판의 서버가 비활성'],
    ['꺼진 작업판', { isActive: false }, '작업판이 비활성'],
  ])('%s 은 대기열에 넣지 않는다 — 작업 문서도 만들지 않는다', async (_name, over, message) => {
    readsBoard(workboardDoc(over));
    await expect(queueService.addImageGenerationJob(USER, BOARD_ID, { prompt: 'p' })).rejects.toThrow(message);
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.created).toHaveLength(0);
  });

  test('없는 작업판 · 식별자 꼴이 아닌 값도 넣지 않는다', async () => {
    readsBoard(null);
    await expect(queueService.addImageGenerationJob(USER, BOARD_ID, { prompt: 'p' })).rejects.toThrow('작업판이 삭제됨');
    Workboard.findById.mockClear();
    await expect(queueService.addImageGenerationJob(USER, { $ne: null }, { prompt: 'p' })).rejects.toThrow('작업판이 삭제됨');
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.created).toHaveLength(0);
  });
});

describe('실행할 때 — 작업 문서에서 읽고, 서버는 그 자리에서 읽는다', () => {
  const serverNow = (doc) => Server.findById.mockReturnValue({ select: async () => doc });
  const STOP = new Error('여기까지만 본다');

  test('넣은 작업을 워커가 돌린다 — 주소와 키를 지금의 서버 문서에서 함께 읽어 넘긴다', async () => {
    readsBoard(workboardDoc());
    const job = await queueService.addImageGenerationJob(USER, BOARD_ID, { prompt: '넣은 프롬프트' });
    serverNow({ serverType: 'Gemini', serverUrl: `${NOW_URL}/`, configuration: { apiKey: encryptSecret(SECRET), timeout: 4321 } });
    geminiService.generateImage.mockRejectedValue(STOP);

    // 대기열 저장소를 거친 꼴(JSON)로 워커에 넘긴다
    await expect(work(JSON.parse(JSON.stringify(mockQueue.added[0].data)).jobId)).rejects.toBe(STOP);
    expect(Server.findById.mock.calls).toEqual([[SERVER_ID]]);
    const [url, key, prompt, options] = geminiService.generateImage.mock.calls[0];
    expect([url, key, prompt, options.timeout]).toEqual([NOW_URL, SECRET, '넣은 프롬프트', 4321]);
    expect(ImageGenerationJob.storedRow(job._id).status).toBe('processing');
  });

  // 대기열 항목에 다른 값이 실려 있어도(이 구조를 넣기 전의 꼴) 실행에 쓰는 것은 작업 문서의 값이다
  test('대기열 항목에 실려 온 입력 · 판의 사본 · 허용 소유자는 읽지 않는다', async () => {
    const id = ImageGenerationJob.put({ inputData: { prompt: '문서의 프롬프트' } });
    serverNow({ serverType: 'Gemini', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET) } });
    geminiService.generateImage.mockRejectedValue(STOP);
    const carried = {
      workboardData: { serverType: 'NoSuchServer', outputFormat: 'video', serverId: OTHER_SERVER_ID, serverUrl: OLD_URL, apiKey: 'older', additionalInputFields: [{ name: 'x', type: 'image' }] },
      inputData: { prompt: '항목의 프롬프트', userId: 'b2'.repeat(12), referenceImages: [{ imageId: 'c'.repeat(24) }] },
      attachmentOwnerIds: 'any',
    };
    await expect(work(id, carried)).rejects.toBe(STOP);
    expect(Server.findById.mock.calls).toEqual([[SERVER_ID]]);
    expect(geminiService.generateImage.mock.calls[0].slice(0, 3)).toEqual([NOW_URL, SECRET, '문서의 프롬프트']);
  });

  // 넣은 뒤에 지워진 서버는 꺼낸 작업의 판정에서 먼저 멈춘다 (#1452 — queueRecheckOnStart.test.js). 여기서 보는 것은 그 판정을 지난 뒤다:
  // 판정이 읽을 때는 있던 서버 문서가 연결을 읽을 때 없다
  test('판정을 지난 뒤 서버 문서를 읽지 못하면(그 사이에 지워졌다) 생성을 시작하지 않고 실패한다 — 문구에 식별자를 싣지 않는다', async () => {
    serverNow(null);
    const run = work(ImageGenerationJob.put());
    await expect(run).rejects.toThrow('작업판에 연결된 서버를 찾을 수 없습니다');
    await expect(run).rejects.not.toThrow(SERVER_ID);
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test('서버 종류는 지금의 서버 문서에서 읽는다 — 넣은 뒤에 종류를 바꿨으면 새 종류의 방식으로 보낸다', async () => {
    serverNow({ serverType: 'NoSuchServer', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET) } });
    // 넣을 때의 종류를 적어 둔 명세여도 읽지 않는다
    await expect(work(ImageGenerationJob.put({ spec: { serverType: 'Gemini' } }))).rejects.toThrow('지원하지 않는 서비스 조합');
    // 옛 종류(Gemini)의 방식으로 새 키를 보내지 않았다
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test('서버 문서의 주소가 비어 있으면 멈춘다 — 키를 서비스의 기본 주소로 보내지 않는다', async () => {
    serverNow({ serverType: 'Gemini', serverUrl: '  ', configuration: { apiKey: encryptSecret(SECRET) } });
    await expect(work(ImageGenerationJob.put())).rejects.toThrow('서버의 주소가 비어 있습니다');
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test.each([
    ['없으면', undefined], ['형식이 틀린 글이면', 'not-an-id; zz-raw-input-zz'], ['객체면', { $ne: null }], ['수면', 42], ['null 이면', null],
  ])('실행 명세의 서버 식별자가 %s DB 에 묻지 않고 고정 문구로 멈춘다', async (_label, bad) => {
    const run = work(ImageGenerationJob.put({ spec: { serverId: bad, serverUrl: OLD_URL, apiKey: 'older' } }));
    await expect(run).rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    await expect(run).rejects.not.toThrow('zz-raw-input-zz');
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  // 빈 객체를 적은 글은 명세로 읽힌다 (jobRun.test.js 가 읽는 함수로 본다). 그 명세에는 서버의 식별자가 없다 — 여기서는 워커를 돌려 멈추는 문구를 본다
  test("명세가 빈 객체를 적은 글(`{}`)인 작업 → '작업을 실행할 서버 정보를 찾을 수 없습니다' 로 멈춘다. 서버 문서를 읽지 않고 모델 서버를 부르지 않는다", async () => {
    const id = ImageGenerationJob.put({ spec: null, runSpec: '{}' });
    expect(ImageGenerationJob.storedRow(id).runSpec).toBe('{}');
    await expect(work(id)).rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });
});

// 이 구조를 넣기 전에 대기열에 들어간 작업 (#1422) — 작업 문서에 실행 명세가 없고, 대기열 항목에 예전 값이 실려 있다.
// 실린 값으로 돌리지 않는다: 다시 시도하라는 고정된 안내를 사유로 실패로 끝낸다 (다시 시도하면 지금의 판으로 새 작업이 만들어진다)
describe('실행할 때 — 실행 명세가 없는 작업은 돌리지 않는다', () => {
  const carried = {
    workboardData: { serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID, serverUrl: OLD_URL, apiKey: 'older', additionalInputFields: [] },
    inputData: { prompt: 'p', userId: USER },
    attachmentOwnerIds: [USER],
  };
  const refusedRun = async (id, extra) => {
    const failure = await work(id, extra).catch((error) => error);
    expect(failure).toBeInstanceOf(RunRecordMissingError);
    expect([failure.message, failure.code]).toEqual([RUN_RECORD_MISSING, 'RUN_RECORD_MISSING']);
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage).not.toHaveBeenCalled();
    return failure;
  };

  test('명세가 없는 문서 — 대기열 항목에 주소와 키가 실려 있어도 읽지 않는다', async () => {
    const id = ImageGenerationJob.put({ spec: null });
    expect(ImageGenerationJob.storedRow(id)).not.toHaveProperty('runSpec');
    await refusedRun(id, carried);
  });

  test.each([
    ['빈 글', ''], ['JSON 이 아닌 글', '{"serverId":'], ['목록', '[]'], ['null', 'null'], ['글', '"text"'], ['수', '42'], ['true', 'true'],
  ])('명세가 객체로 읽히지 않는다(%s) → 같은 안내로 멈춘다', async (_name, runSpec) => {
    await refusedRun(ImageGenerationJob.put({ spec: null, runSpec }), carried);
  });

  test('안내는 고정된 글이다 — 다시 시도하라는 말로 끝난다', () => {
    expect(RUN_RECORD_MISSING).toBe('이 작업에는 실행에 필요한 기록이 없습니다 (이 버전으로 올리기 전에 대기열에 들어간 작업입니다). 다시 시도해 주세요');
  });

  test('실패 이벤트가 작업 기록에 남기는 사유 · 코드', async () => {
    const id = ImageGenerationJob.put({ spec: null });
    const failure = await refusedRun(id, carried);
    await mockQueue.handlers.failed({ id: '7', data: { jobId: id, ...carried } }, failure);
    const row = ImageGenerationJob.storedRow(id);
    expect([row.status, row.error]).toEqual(['failed', { message: RUN_RECORD_MISSING, code: 'RUN_RECORD_MISSING' }]);
  });
});

// #1422 (v5) — 작업 입력 최상위의 참조 이미지 칸은 없앤 입력이다. 그 칸에 값이 저장된 대기 중인 작업은 없애기 전에 들어간 작업이고,
// 예전에는 그 이미지를 모델에 보냈다. 읽지 않고 돌리면 이미지가 빠진 결과가 나오므로 돌리지 않는다
describe('실행할 때 — 없어진 입력에 값이 실린 작업은 돌리지 않는다', () => {
  const IMG = 'a'.repeat(24);
  const serverNow = () => Server.findById.mockReturnValue({ select: async () => ({ serverType: 'Gemini', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET) } }) });
  const STOP = new Error('여기까지만 본다');
  const retiredRun = async (job) => {
    const failure = await work(ImageGenerationJob.put(job)).catch((error) => error);
    expect(failure).toBeInstanceOf(RetiredInputError);
    expect(failure.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage).not.toHaveBeenCalled();
    return failure;
  };

  // 스키마가 저장하는 꼴들이다 (꼴마다 저장되는지는 attachmentReferenceCast.test.js 의 표) — 실행 명세가 멀쩡한 문서로 본다:
  // 이 판정을 워커에서 빼면 이 작업들은 모델까지 간다
  test.each([
    ['정해 둔 꼴의 목록', [{ imageId: IMG }]],
    ['방식 · 세기가 붙은 목록', [{ imageId: IMG, method: 'm', strength: 0.5 }]],
    ['객체 하나 — 목록으로 싸여 저장된다', { imageId: IMG }],
    ['빈 글 — 항목 하나짜리 목록으로 저장된다', ''],
    ['false — 항목 하나짜리 목록으로 저장된다', false],
    ['읽을 id 가 없는 목록', [null]],
  ])('값이 실렸다(%s) → 안내를 사유로 실패하고, 서버 문서를 읽지도 모델을 부르지도 않는다', async (_name, referenceImages) => {
    await retiredRun({ inputData: { prompt: 'p', referenceImages } });
  });

  // 그 칸을 없애기 전에 들어간 작업에는 실행 명세도 없다 — 안내는 "다시 시도"가 아니라 옮기는 법이다 (다시 시도해도 이 안내에서 멈춘다)
  test('실행 명세까지 없는 작업 → 없어진 입력의 안내가 먼저다', async () => {
    await retiredRun({ spec: null, inputData: { prompt: 'p', referenceImages: [{ imageId: IMG }] } });
  });

  // 예전에는 판의 그 이름의 이미지 칸이 최상위 값을 자기 값으로도 읽었다 — 서버 종류와 무관하게 같다
  test('판에 같은 이름의 이미지 칸이 있어도 같다', async () => {
    await retiredRun({
      spec: { additionalInputFields: [{ name: 'referenceImages', label: '참조 이미지', type: 'image' }] },
      inputData: { prompt: 'p', referenceImages: [{ imageId: IMG }] },
    });
  });

  test.each([
    ['칸이 없다 — 빈 목록으로 저장된다', {}, []],
    ['null', { referenceImages: null }, null],
    ['빈 목록', { referenceImages: [] }, []],
  ])('받는 값(%s) → 평소대로 모델을 부른다', async (_name, extra, storedValue) => {
    serverNow();
    geminiService.generateImage.mockRejectedValue(STOP);
    const id = ImageGenerationJob.put({ inputData: { prompt: 'p', ...extra } });
    expect(ImageGenerationJob.storedRow(id).inputData.referenceImages).toEqual(storedValue);
    await expect(work(id)).rejects.toBe(STOP);
    expect(geminiService.generateImage).toHaveBeenCalledTimes(1);
  });

  // 실패가 대기열의 실패 이벤트로 가면 작업 기록에 사유로 남는다 — 사유가 안내 그대로다
  test('실패 이벤트가 작업 기록에 남기는 사유는 안내 그대로다', async () => {
    const id = ImageGenerationJob.put({ inputData: { prompt: 'p', referenceImages: [{ imageId: IMG }] } });
    const failure = await work(id).catch((error) => error);
    await mockQueue.handlers.failed({ id: '7', data: { jobId: id } }, failure);
    const row = ImageGenerationJob.storedRow(id);
    expect([row.status, row.error.message]).toEqual(['failed', RETIRED_REFERENCE_INPUT_GUIDE]);
  });

  // 시작 승인이 먼저다 — 지워진 작업 · 취소된 작업은 실패가 아니라 정상 종료로 끝나고(그 작업의 기록을 실패로 바꾸지 않는다),
  // 하다 만 작업은 다시 넘겨받은 사유로 끝난다. 어느 쪽도 안내를 사유로 남기지 않는다
  test.each([
    ['지워진 작업', null],
    ['취소된 작업', 'cancelled'],
    ['하다 만 작업을 대기열이 다시 넘겼다', 'processing'],
  ])('시작 승인을 받지 못한 작업(%s)은 값이 실려 있어도 안내로 실패시키지 않는다', async (_name, status) => {
    const reconcile = require('../services/jobReconcileService');
    const interrupted = jest.spyOn(reconcile, 'markInterrupted').mockResolvedValue(undefined);
    const id = ImageGenerationJob.put({ inputData: { prompt: 'p', referenceImages: [{ imageId: IMG }] }, ...(status ? { status } : {}) });
    if (!status) ImageGenerationJob.drop(id);
    await expect(work(id)).resolves.toEqual({ cancelled: true });
    expect(geminiService.generateImage).not.toHaveBeenCalled();
    // 상태를 바꾸려 한 것은 시작 승인 한 번뿐이다
    expect(ImageGenerationJob.transitionStatus.mock.calls.map((call) => call[1])).toEqual(['processing']);
    expect(ImageGenerationJob.storedRow(id)?.status ?? null).toBe(status);
    expect(interrupted.mock.calls).toEqual(status === 'processing' ? [[id, reconcile.MESSAGES.redelivered]] : []);
    interrupted.mockRestore();
  });
});

describe('resolveJobConnection', () => {
  const { resolveJobConnection } = require('../services/jobConnection');

  test('키가 없는 서버(ComfyUI)는 종류와 주소만 준다 — 주소 끝의 / 는 뗀다', async () => {
    Server.findById.mockReturnValue({ select: async () => ({ serverType: 'ComfyUI', serverUrl: `${NOW_URL}//`, configuration: { timeout: 300000 } }) });
    await expect(resolveJobConnection({ serverId: SERVER_ID })).resolves.toEqual({ serverType: 'ComfyUI', serverUrl: NOW_URL, apiKey: undefined, timeout: 300000 });
  });

  test('식별자가 없으면 고정 문구로 멈춘다', async () => {
    await expect(resolveJobConnection({})).rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    await expect(resolveJobConnection()).rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
  });
});
