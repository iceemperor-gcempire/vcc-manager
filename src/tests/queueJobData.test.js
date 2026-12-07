/**
 * 대기열에 넣는 작업 데이터 (#1411) — 실제 queueService 코드를 Bull 만 흉내 내어 돌린다.
 *
 * - 넣을 때: 서버의 주소 · 키 · 제한 시간을 싣지 않고 식별자만 싣는다
 * - 실행할 때: 그 식별자로 서버 문서를 읽어, 주소와 키를 같은 문서에서 함께 가져다 쓴다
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
jest.mock('../models/ImageGenerationJob', () => {
  // 저장될 꼴은 보낸 그대로라고 친다 — 저장하며 꼴이 바뀌는 경우는 queueAttachmentOwners.test.js 가 실제 스키마로 본다 (#1422)
  const ctor = jest.fn(function construct(fields) { this.toObject = () => ({ ...fields }); });
  ctor.create = jest.fn(async (fields) => ({ ...fields, status: 'pending', save: jest.fn() }));
  ctor.transitionStatus = jest.fn(async () => ({ status: 'processing' }));
  ctor.updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
  ctor.findById = jest.fn();
  ctor.findByIdAndUpdate = jest.fn();
  return ctor;
});
jest.mock('../services/geminiService', () => ({ generateImage: jest.fn() }));

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const geminiService = require('../services/geminiService');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { RetiredInputError, RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');
const { encryptSecret } = require('../utils/secretCrypto');
const queueService = require('../services/queueService');

const KEY_HEX = 'ab'.repeat(32);
const SECRET = 'zz-server-key-must-not-be-queued-zz';
const OLD_URL = 'http://old.example.com';
const NOW_URL = 'http://now.example.com';
const SERVER_ID = '5f0000000000000000000001';
const BOARD_ID = '5f0000000000000000000002';

/** 객체 안의 모든 이름과 글 값을 훑는다 */
const walk = (value, visit, key = '') => {
  visit(key, value);
  if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, visit, k);
};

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
  geminiService.generateImage.mockReset();
  Server.findById.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const workboardDoc = (over = {}) => ({
  _id: BOARD_ID,
  isActive: true,
  workflowData: '{}',
  outputFormat: 'image',
  // 판에 복사돼 있는 주소는 옛 값이다 — 서버 문서의 주소가 기준이다
  serverUrl: OLD_URL,
  serverId: { _id: SERVER_ID, serverType: 'Gemini', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET), timeout: 4321 } },
  additionalInputFields: [],
  incrementUsage: jest.fn(async () => {}),
  ...over,
});

describe('넣을 때 — 식별자만 싣는다', () => {
  test('서버의 주소 · 키 · 제한 시간이 대기열 데이터에 없다', async () => {
    Workboard.findById.mockReturnValue({ populate: async () => workboardDoc() });
    await queueService.addImageGenerationJob('user-1', BOARD_ID, { prompt: 'p' });

    expect(mockQueue.added).toHaveLength(1);
    const { data } = mockQueue.added[0];
    expect(data.workboardData.serverId).toBe(SERVER_ID);
    expect(data.workboardData.serverType).toBe('Gemini');

    const names = []; const texts = [];
    walk(data, (key, value) => { names.push(key); if (typeof value === 'string') texts.push(value); });
    // 이름으로도, 값으로도 없다 — 암호문도 싣지 않는다
    expect(names.filter((n) => /apikey|secret|password|token|serverurl|timeout|configuration/i.test(n))).toEqual([]);
    expect(texts.some((t) => t.includes(SECRET))).toBe(false);
    expect(texts.some((t) => t.startsWith('enc:'))).toBe(false);
    expect(texts.some((t) => t.includes(OLD_URL) || t.includes(NOW_URL))).toBe(false);
    // 대기열 저장소에 들어가는 꼴 그대로(JSON)도 확인한다
    expect(JSON.stringify(mockQueue.added[0])).not.toContain(SECRET);
  });

  // 서버가 없는 판 · 서버가 꺼진 판은 대기열 입구에서 막는다 (#1431) — 넣고 나서 실행할 때 멈추게 두지 않는다
  test.each([
    ['서버가 연결되지 않은 작업판', { serverId: null }, '작업판에 연결된 서버가 없음'],
    ['서버가 꺼진 작업판', { serverId: { _id: SERVER_ID, serverType: 'Gemini', isActive: false } }, '작업판의 서버가 비활성'],
    ['꺼진 작업판', { isActive: false }, '작업판이 비활성'],
  ])('%s 은 대기열에 넣지 않는다', async (_name, over, message) => {
    Workboard.findById.mockReturnValue({ populate: async () => workboardDoc(over) });
    await expect(queueService.addImageGenerationJob('user-1', BOARD_ID, { prompt: 'p' })).rejects.toThrow(message);
    expect(mockQueue.added).toHaveLength(0);
  });

  test('없는 작업판 · 식별자 꼴이 아닌 값도 넣지 않는다', async () => {
    Workboard.findById.mockReturnValue({ populate: async () => null });
    await expect(queueService.addImageGenerationJob('user-1', BOARD_ID, { prompt: 'p' })).rejects.toThrow('작업판이 삭제됨');
    Workboard.findById.mockClear();
    await expect(queueService.addImageGenerationJob('user-1', { $ne: null }, { prompt: 'p' })).rejects.toThrow('작업판이 삭제됨');
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(mockQueue.added).toHaveLength(0);
  });

  test('서버 식별자가 없는 대기열 데이터(넣은 뒤 서버가 떼인 작업)는 실행할 때 고정 문구로 멈춘다', async () => {
    Workboard.findById.mockReturnValue({ populate: async () => workboardDoc() });
    await queueService.addImageGenerationJob('user-1', BOARD_ID, { prompt: 'p' });
    // 대기열 저장소를 거친 꼴(JSON)로 워커에 넘긴다
    const queuedData = JSON.parse(JSON.stringify(mockQueue.added[0].data));
    delete queuedData.workboardData.serverId;
    expect(JSON.stringify(queuedData)).not.toContain(OLD_URL);
    await expect(queueService.processImageGeneration({ id: '7', data: queuedData, progress: jest.fn() }))
      .rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    expect(Server.findById).not.toHaveBeenCalled();
  });
});

describe('실행할 때 — 그 자리에서 읽는다', () => {
  const bull = (workboardData) => ({ id: '7', data: { jobId: 'job-1', workboardData, inputData: { prompt: 'p' } }, progress: jest.fn() });
  const serverNow = (doc) => Server.findById.mockReturnValue({ select: async () => doc });
  const STOP = new Error('여기까지만 본다');

  test('주소와 키를 지금의 서버 문서에서 함께 읽어 넘긴다 — 넣을 때의 값이 아니다', async () => {
    serverNow({ serverType: 'Gemini', serverUrl: `${NOW_URL}/`, configuration: { apiKey: encryptSecret(SECRET), timeout: 4321 } });
    geminiService.generateImage.mockRejectedValue(STOP);
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID, workboardId: BOARD_ID, additionalInputFields: [] })))
      .rejects.toBe(STOP);
    expect(Server.findById).toHaveBeenCalledWith(SERVER_ID);
    const [url, key, , options] = geminiService.generateImage.mock.calls[0];
    expect(url).toBe(NOW_URL);
    expect(key).toBe(SECRET);
    expect(options.timeout).toBe(4321);
  });

  test('서버가 지워졌으면 생성을 시작하지 않고 실패한다 — 문구에 식별자를 싣지 않는다', async () => {
    serverNow(null);
    const run = queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID, workboardId: BOARD_ID }));
    await expect(run).rejects.toThrow('작업판에 연결된 서버를 찾을 수 없습니다');
    await expect(run).rejects.not.toThrow(SERVER_ID);
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test('서버 종류도 지금의 서버 문서에서 읽는다 — 넣은 뒤에 종류를 바꿨으면 새 종류의 방식으로 보낸다', async () => {
    serverNow({ serverType: 'NoSuchServer', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET) } });
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID })))
      .rejects.toThrow('지원하지 않는 서비스 조합');
    // 옛 종류(Gemini)의 방식으로 새 키를 보내지 않았다
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test('서버 문서의 주소가 비어 있으면 멈춘다 — 키를 서비스의 기본 주소로 보내지 않는다', async () => {
    serverNow({ serverType: 'Gemini', serverUrl: '  ', configuration: { apiKey: encryptSecret(SECRET) } });
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID })))
      .rejects.toThrow('서버의 주소가 비어 있습니다');
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test.each([['형식이 틀린 글', 'not-an-id; zz-raw-input-zz'], ['객체', { $ne: null }], ['숫자', 42]])('서버 식별자가 %s 이면 DB 에 묻지 않고 고정 문구로 멈춘다', async (_label, bad) => {
    const run = queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverId: bad }));
    await expect(run).rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    await expect(run).rejects.not.toThrow('zz-raw-input-zz');
    expect(Server.findById).not.toHaveBeenCalled();
  });

  test.each([[undefined], [null], [''], ['  ']])('이 변경 전에 들어간 작업이라도 주소가 비어 있으면(%p) 돌리지 않는다 — 실린 키를 서비스의 기본 주소로 보내지 않는다', async (url) => {
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverUrl: url, apiKey: 'older', additionalInputFields: [] })))
      .rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    expect(geminiService.generateImage).not.toHaveBeenCalled();
    expect(Server.findById).not.toHaveBeenCalled();
  });

  test('이 변경 전에 대기열에 들어간 작업(주소가 실려 있다)은 실린 대로 끝낸다', async () => {
    geminiService.generateImage.mockRejectedValue(STOP);
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image', serverUrl: OLD_URL, apiKey: 'older', additionalInputFields: [] })))
      .rejects.toBe(STOP);
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage.mock.calls[0].slice(0, 2)).toEqual([OLD_URL, 'older']);
  });

  test('식별자도 주소도 없으면 실패한다', async () => {
    await expect(queueService.processImageGeneration(bull({ serverType: 'Gemini', outputFormat: 'image' })))
      .rejects.toThrow('작업을 실행할 서버 정보를 찾을 수 없습니다');
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });
});

// #1422 (v5) — 작업 입력 최상위의 참조 이미지 칸은 없앤 입력이다. 그 칸에 값이 실린 대기열 항목은 없애기 전에 들어간 작업이고,
// 예전에는 그 이미지를 모델에 보냈다. 읽지 않고 돌리면 이미지가 빠진 결과가 나오므로 돌리지 않는다
describe('실행할 때 — 없어진 입력에 값이 실린 작업은 돌리지 않는다', () => {
  const IMG = 'a'.repeat(24);
  const GEMINI = { serverType: 'Gemini', outputFormat: 'image', serverId: SERVER_ID, workboardId: BOARD_ID, additionalInputFields: [] };
  const bull = (inputData, workboardData = GEMINI) => ({ id: '7', data: { jobId: 'job-1', workboardData, inputData, attachmentOwnerIds: ['user-1'] }, progress: jest.fn() });
  const serverNow = () => Server.findById.mockReturnValue({ select: async () => ({ serverType: 'Gemini', serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET) } }) });
  const STOP = new Error('여기까지만 본다');

  test.each([
    ['저장되는 꼴의 목록', [{ imageId: IMG }]],
    ['방식 · 세기가 붙은 목록', [{ imageId: IMG, method: 'm', strength: 0.5 }]],
    ['글 id 의 목록', [IMG]],
    ['객체 하나', { imageId: IMG }],
    ['글', IMG],
    ['빈 글', ''],
    ['false', false],
    ['읽을 id 가 없는 목록', [null]],
  ])('값이 실렸다(%s) → 안내를 사유로 실패하고, 서버 문서를 읽지도 모델을 부르지도 않는다', async (_name, referenceImages) => {
    const failure = await queueService.processImageGeneration(bull({ prompt: 'p', userId: 'user-1', referenceImages })).catch((error) => error);
    expect(failure).toBeInstanceOf(RetiredInputError);
    expect(failure.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(Server.findById).not.toHaveBeenCalled();
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  // 예전에는 판의 그 이름의 이미지 칸이 최상위 값을 자기 값으로도 읽었다 — 서버 종류와 무관하게 같다
  test('판에 같은 이름의 이미지 칸이 있어도 같다', async () => {
    const named = { ...GEMINI, additionalInputFields: [{ name: 'referenceImages', label: '참조 이미지', type: 'image' }] };
    const failure = await queueService.processImageGeneration(bull({ prompt: 'p', userId: 'user-1', referenceImages: [{ imageId: IMG }] }, named)).catch((error) => error);
    expect(failure).toBeInstanceOf(RetiredInputError);
    expect(geminiService.generateImage).not.toHaveBeenCalled();
  });

  test.each([
    ['칸이 없다', {}],
    ['null', { referenceImages: null }],
    ['빈 목록', { referenceImages: [] }],
  ])('받는 값(%s) → 평소대로 모델을 부른다', async (_name, extra) => {
    serverNow();
    geminiService.generateImage.mockRejectedValue(STOP);
    await expect(queueService.processImageGeneration(bull({ prompt: 'p', userId: 'user-1', ...extra }))).rejects.toBe(STOP);
    expect(geminiService.generateImage).toHaveBeenCalledTimes(1);
  });

  // 실패가 대기열의 실패 이벤트로 가면 작업 기록에 사유로 남는다 — 사유가 안내 그대로다
  test('실패 이벤트가 작업 기록에 남기는 사유는 안내 그대로다', async () => {
    const failure = await queueService.processImageGeneration(bull({ prompt: 'p', userId: 'user-1', referenceImages: [{ imageId: IMG }] })).catch((error) => error);
    ImageGenerationJob.transitionStatus.mockClear();
    await mockQueue.handlers.failed({ id: '7', data: { jobId: 'job-1' } }, failure);
    const [jobId, status, fields] = ImageGenerationJob.transitionStatus.mock.calls[0];
    expect([jobId, status]).toEqual(['job-1', 'failed']);
    expect(fields.error.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
  });

  // 시작 승인이 먼저다 — 지워진 작업 · 취소된 작업은 실패가 아니라 정상 종료로 끝나고(그 작업의 기록을 실패로 바꾸지 않는다),
  // 하다 만 작업은 다시 넘겨받은 사유로 끝난다. 어느 쪽도 안내를 사유로 남기지 않는다
  test.each([
    ['지워진 작업', null],
    ['취소된 작업', { status: 'cancelled' }],
    ['하다 만 작업을 대기열이 다시 넘겼다', { status: 'processing' }],
  ])('시작 승인을 받지 못한 작업(%s)은 값이 실려 있어도 안내로 실패시키지 않는다', async (_name, record) => {
    const reconcile = require('../services/jobReconcileService');
    const interrupted = jest.spyOn(reconcile, 'markInterrupted').mockResolvedValue(undefined);
    ImageGenerationJob.transitionStatus.mockClear();
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    ImageGenerationJob.findById.mockReturnValueOnce({ select: () => ({ lean: async () => record }) });
    await expect(queueService.processImageGeneration(bull({ prompt: 'p', userId: 'user-1', referenceImages: [{ imageId: IMG }] }))).resolves.toEqual({ cancelled: true });
    expect(geminiService.generateImage).not.toHaveBeenCalled();
    // 상태를 바꾸려 한 것은 시작 승인 한 번뿐이다
    expect(ImageGenerationJob.transitionStatus.mock.calls.map((call) => call[1])).toEqual(['processing']);
    expect(interrupted.mock.calls).toEqual(record?.status === 'processing' ? [['job-1', reconcile.MESSAGES.redelivered]] : []);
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
