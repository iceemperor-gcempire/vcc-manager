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
  const ctor = jest.fn();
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
    expect(data.workboardData.workboardId).toBe(BOARD_ID);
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

  test('서버 문서가 없는 옛 작업판은 작업판 식별자만 싣는다', async () => {
    Workboard.findById.mockReturnValue({ populate: async () => workboardDoc({ serverId: null }) });
    await queueService.addImageGenerationJob('user-1', BOARD_ID, { prompt: 'p' });
    const { workboardData } = mockQueue.added[0].data;
    expect(workboardData.serverId).toBeUndefined();
    expect(workboardData.workboardId).toBe(BOARD_ID);
    expect(JSON.stringify(mockQueue.added[0])).not.toContain(OLD_URL);
  });
});

describe('실행할 때 — 그 자리에서 읽는다', () => {
  const bull = (workboardData) => ({ id: '7', data: { jobId: 'job-1', workboardData, inputData: { prompt: 'p' } }, progress: jest.fn() });
  const serverNow = (doc) => Server.findById.mockReturnValue({ select: () => ({ lean: async () => doc }) });
  const STOP = new Error('여기까지만 본다');

  test('주소와 키를 지금의 서버 문서에서 함께 읽어 넘긴다 — 넣을 때의 값이 아니다', async () => {
    serverNow({ serverUrl: NOW_URL, configuration: { apiKey: encryptSecret(SECRET), timeout: 4321 } });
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

  test('서버 종류를 모르면 서버 문서를 읽기 전에 멈춘다', async () => {
    await expect(queueService.processImageGeneration(bull({ serverType: 'NoSuchServer', outputFormat: 'image', serverId: SERVER_ID })))
      .rejects.toThrow('지원하지 않는 서비스 조합');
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

describe('resolveJobConnection', () => {
  const { resolveJobConnection } = require('../services/jobConnection');

  test('서버 문서가 없는 작업판은 판에 적힌 주소를 쓰고 키는 없다', async () => {
    Workboard.findById.mockReturnValue({ select: () => ({ lean: async () => ({ serverUrl: OLD_URL }) }) });
    await expect(resolveJobConnection({ workboardId: BOARD_ID })).resolves.toEqual({ serverUrl: OLD_URL, apiKey: undefined, timeout: undefined });
  });

  test('키가 없는 서버(ComfyUI)는 주소만 준다', async () => {
    Server.findById.mockReturnValue({ select: () => ({ lean: async () => ({ serverUrl: NOW_URL, configuration: {} }) }) });
    await expect(resolveJobConnection({ serverId: SERVER_ID })).resolves.toEqual({ serverUrl: NOW_URL, apiKey: undefined, timeout: undefined });
  });

  test('서버 식별자가 있으면 작업판으로 돌아가지 않는다 — 지워진 서버의 작업을 옛 주소로 보내지 않는다', async () => {
    Server.findById.mockReturnValue({ select: () => ({ lean: async () => null }) });
    Workboard.findById.mockClear();
    await expect(resolveJobConnection({ serverId: SERVER_ID, workboardId: BOARD_ID })).rejects.toThrow('서버를 찾을 수 없습니다');
    expect(Workboard.findById).not.toHaveBeenCalled();
  });
});
