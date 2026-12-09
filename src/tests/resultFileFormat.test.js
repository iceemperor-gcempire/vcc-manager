/**
 * 결과 파일의 형식 (#1460) — 실제 queueService 의 저장 코드를 돌린다 (대기열 · Redis · 판 · 서버 · 사용자의 조회와 결과물 모델의 저장만 흉내다).
 *
 * 이 파일이 지키는 것:
 *   1. 저장하는 결과 파일의 확장자는 정해 둔 표(utils/resultFormats)에서만 나온다. 모델 서버가 알려 준 파일 이름은 이름으로도 확장자로도 쓰이지 않는다
 *   2. 표에 없는 형식의 결과물은 저장하지 않는다. 결과물을 하나도 저장하지 못한 작업은 실패로 끝난다
 *   3. 저장은 정해 둔 폴더 안에만 한다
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
jest.mock('../services/jobReconcileService', () => ({ failInterruptedOnStartup: jest.fn(async () => {}), markInterrupted: jest.fn(async () => {}) }));
jest.mock('../utils/videoUpload', () => ({ probeVideoMetadata: jest.fn(async () => ({})) }));
jest.mock('../utils/videoThumbnail', () => ({ generateVideoThumbnail: jest.fn(async () => {}), thumbnailPathFor: (file) => `${file}.jpg` }));
jest.mock('../utils/audioUpload', () => ({ probeAudioMetadata: jest.fn(async () => ({})) }));
// 결과물에 다는 태그는 여기서 보지 않는다
jest.mock('../services/tagAccess', () => ({ ...jest.requireActual('../services/tagAccess'), usableTagIdsForUserId: jest.fn(async () => []) }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const { boardReads, ownerReads, ownerRow, RECHECK_GROUP } = require('./setup/queueRecheckDoubles');
const { MIME_TO_EXTENSION, DEFAULT_EXTENSION, extensionOfMime, resultExtension, opensInline } = require('../utils/resultFormats');
const queueService = require('../services/queueService');

const ME = 'a1'.repeat(12);
const BOARD_ID = '5f0000000000000000000002';
const SERVER_ID = '5f0000000000000000000001';
const SUBDIR = { image: 'generated', video: 'videos', audio: 'audios' };

let root;      // 이 테스트의 폴더 — 그 안의 uploads 가 저장 폴더다
let dir;
const savedDocs = [];
/** 폴더 아래의 모든 파일 (root 기준 경로) */
const filesUnder = (base) => fs.readdirSync(base, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(base, entry.name);
  return entry.isDirectory() ? filesUnder(full) : [path.relative(root, full)];
});

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-result-${process.pid}-`));
  dir = path.join(root, 'uploads');
  fs.mkdirSync(dir);
  process.env.UPLOAD_PATH = dir;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  savedDocs.length = 0;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  ImageGenerationJob.resetStore();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const Model of [GeneratedImage, GeneratedVideo, GeneratedAudio]) {
    jest.spyOn(Model.prototype, 'save').mockImplementation(async function save() {
      const invalid = this.validateSync();
      if (invalid) throw invalid;
      savedDocs.push(this);
      return this;
    });
  }
});
afterEach(() => jest.restoreAllMocks());

const item = (fields) => ({ buffer: Buffer.from('result-bytes'), ...fields });
const save = (items, type = 'image') => queueService.saveGeneratedMedia(new mongoose.Types.ObjectId(), items, { userId: ME, prompt: 'p' }, type, { additionalInputFields: [] });
const NAME = /^generated_\d+_\d+_[0-9a-f]{8}\.([a-z0-9]+)$/;

describe('형식의 표 (utils/resultFormats)', () => {
  test('표의 확장자는 영문 소문자 · 숫자뿐이다', () => {
    for (const ext of [...Object.values(MIME_TO_EXTENSION), ...Object.values(DEFAULT_EXTENSION)]) expect(ext).toMatch(/^[a-z0-9]{2,5}$/);
  });

  test.each([
    ['표에 없는 형식', 'text/html'], ['형식을 모른다는 표시', 'application/octet-stream'], ['표의 형식에 글자가 더 붙은 글', 'image/png; charset=utf-8'], ['대문자로 적은 형식', 'IMAGE/PNG'],
    ['객체의 내장 속성 이름', '__proto__'], ['객체의 내장 속성 이름 2', 'constructor'], ['객체의 내장 속성 이름 3', 'toString'], ['hasOwnProperty', 'hasOwnProperty'],
    ['수', 7], ['목록', ['image/png']], ['객체', { toString: () => 'image/png' }], ['참', true],
  ])('%s → 표에서 찾지 못한다 (null)', (_name, mimeType) => {
    expect(extensionOfMime(mimeType)).toBeNull();
    for (const type of ['image', 'video', 'audio']) expect(resultExtension(mimeType, type)).toBeNull();
  });

  test('형식이 적혀 있지 않으면 그 종류의 기본 확장자다', () => {
    for (const missing of [undefined, null, '']) {
      expect(resultExtension(missing, 'image')).toBe('png');
      expect(resultExtension(missing, 'video')).toBe('mp4');
      expect(resultExtension(missing, 'audio')).toBe('flac');
      expect(resultExtension(missing, 'something-else')).toBe('png');
    }
  });

  test('ComfyUI 결과물에 붙이는 형식(comfyUIService 의 표)은 모두 이 표에 있다 — 아는 확장자의 결과물이 저장에서 빠지지 않는다', () => {
    const source = fs.readFileSync(path.join(__dirname, '../services/comfyUIService.js'), 'utf8');
    const table = source.split('const getMimeType = (filename) => {')[1].split('return mimeTypes[ext]')[0];
    const mimes = [...table.matchAll(/'[a-z0-9]+': '([a-z]+\/[a-z0-9.+-]+)'/g)].map((match) => match[1]);
    expect(mimes.length).toBeGreaterThanOrEqual(20);
    expect(mimes.filter((mime) => extensionOfMime(mime) === null)).toEqual([]);
  });

  test('브라우저가 그 자리에서 여는 확장자는 표의 확장자와 jpeg 다', () => {
    for (const ext of [...Object.values(MIME_TO_EXTENSION), 'jpeg', 'PNG', 'Mp4']) expect(opensInline(`generated_1_0_ab12cd34.${ext}`)).toBe(true);
    for (const name of ['a.html', 'a.htm', 'a.xhtml', 'a.js', 'a.xml', 'a.pdf', 'a.txt', 'a.json', 'a.png.html', 'a', 'a.', '.png/', 'a.png ', '', null, undefined, 'a.p-ng']) expect(opensInline(name)).toBe(false);
  });
});

describe('저장하는 파일의 이름 · 확장자', () => {
  test.each(Object.entries(MIME_TO_EXTENSION))('%s → 확장자 %s 로 저장 폴더 안에 저장한다', async (mimeType, ext) => {
    const type = mimeType.split('/')[0];
    const ids = await save([item({ mimeType, filename: 'whatever.bin' })], type);
    expect(ids).toHaveLength(1);
    const [doc] = savedDocs;
    expect(NAME.exec(doc.filename)[1]).toBe(ext);
    expect(doc.url).toBe(`/uploads/${SUBDIR[type]}/${doc.filename}`);
    expect(filesUnder(root).filter((file) => !file.endsWith('.jpg') || type !== 'video')).toEqual([path.join('uploads', SUBDIR[type], doc.filename)]);
  });

  // 모델 서버가 알려 준 파일 이름 — 이름으로도 확장자로도 쓰이지 않는다
  // 마지막 점 뒤에 경로 구분자가 든 이름도 넣는다 — 그 부분을 확장자로 쓰면 저장 폴더 밖(이 테스트의 폴더 바로 아래)에 쓰게 되는 이름이다
  const HOSTILE_NAMES = ['x.html', 'x.svg', 'x.PNG.exe', 'a./../../escaped.sh', 'a.png/../../../escaped.png', 'x.a/../../../escaped', '..\\..\\escaped.png', '/etc/escaped.png', 'x.png\u0000.html', '.htaccess', 'x'];

  test.each(HOSTILE_NAMES)('형식을 모르는 결과물의 파일 이름이 %p → 저장하지 않는다. 어디에도 파일이 생기지 않는다', async (filename) => {
    for (const mimeType of ['application/octet-stream', 'text/html']) {
      for (const type of ['image', 'video', 'audio']) expect(await save([item({ mimeType, filename })], type)).toEqual([]);
    }
    expect(savedDocs).toEqual([]);
    expect(filesUnder(root)).toEqual([]);
    // 저장 폴더 밖(이 테스트의 폴더와 그 위)에 그 이름의 파일이 생기지 않았다 — 임시 폴더는 다른 테스트와 함께 쓰므로 이름으로 본다
    for (const base of [root, path.dirname(root)]) {
      for (const escaped of ['escaped.sh', 'escaped.png', 'escaped']) expect(fs.existsSync(path.join(base, escaped))).toBe(false);
    }
    expect(console.warn.mock.calls.map(([line]) => line).join('\n')).toMatch(/형식을 알 수 없는 결과물은 저장하지 않는다/);
  });

  test.each(HOSTILE_NAMES)('형식을 아는 결과물의 파일 이름이 %p → 이름과 확장자는 서버가 정한다 (저장 폴더 안, 표의 확장자)', async (filename) => {
    await save([item({ mimeType: 'image/png', filename })], 'image');
    await save([item({ mimeType: undefined, filename })], 'video');
    expect(savedDocs.map((doc) => NAME.exec(doc.filename)?.[1])).toEqual(['png', 'mp4']);
    const files = filesUnder(root).filter((file) => !file.endsWith('.mp4.jpg'));
    expect(files.sort()).toEqual([path.join('uploads', 'generated', savedDocs[0].filename), path.join('uploads', 'videos', savedDocs[1].filename)].sort());
    for (const doc of savedDocs) expect(path.basename(doc.path)).toBe(doc.filename);
  });

  test('아는 형식과 모르는 형식이 섞여 오면 아는 것만 저장한다', async () => {
    const ids = await save([item({ mimeType: 'image/png' }), item({ mimeType: 'text/html', filename: 'x.html' }), item({ mimeType: 'image/webp' })]);
    expect(ids).toHaveLength(2);
    expect(savedDocs.map((doc) => NAME.exec(doc.filename)[1])).toEqual(['png', 'webp']);
  });
});

describe('워커 — 결과물을 하나도 저장하지 못한 작업은 실패로 끝난다', () => {
  const board = () => ({
    _id: BOARD_ID, isActive: true, allowedGroupIds: [RECHECK_GROUP], workflowData: '{}', outputFormat: 'image',
    serverId: { _id: SERVER_ID, serverType: 'ComfyUI' }, additionalInputFields: [], incrementUsage: jest.fn(async () => {}),
  });
  let handler;
  beforeEach(() => {
    handler = queueService.SERVICE_MAP['ComfyUI:image'];
    Server.findById.mockReset().mockReturnValue({ select: async () => ({ serverType: 'ComfyUI', serverUrl: 'http://comfy.example.com', configuration: {} }) });
    User.findById.mockReset().mockImplementation(ownerReads((id) => ownerRow(id)));
    Workboard.findById.mockReset().mockImplementation(boardReads(() => board()));
  });
  afterEach(() => { queueService.SERVICE_MAP['ComfyUI:image'] = handler; });

  const run = async (images) => {
    queueService.SERVICE_MAP['ComfyUI:image'] = async () => ({ images });
    const jobId = ImageGenerationJob.put({ userId: ME, spec: { serverId: SERVER_ID, outputFormat: 'image', additionalInputFields: [] } });
    const job = { id: 'q', data: { jobId }, progress: jest.fn() };
    const outcome = await queueService.processImageGeneration(job).then((result) => ({ result }), (error) => ({ error }));
    if (outcome.error) await mockQueue.handlers.failed(job, outcome.error);
    return { ...outcome, stored: ImageGenerationJob.storedRow(jobId) };
  };

  test('모르는 형식의 결과물뿐이면 실패하고, 작업 문서에 사유가 적힌다', async () => {
    const { error, stored } = await run([item({ mimeType: 'application/octet-stream', filename: 'x.html' })]);
    expect(error?.name).toBe('ResultNotSavedError');
    expect(stored.status).toBe('failed');
    expect(stored.error).toEqual({ message: '생성은 끝났지만 결과물을 저장하지 못했습니다. 다시 시도해 주세요', code: 'RESULT_NOT_SAVED' });
    expect(filesUnder(root)).toEqual([]);
  });

  test('결과물의 저장이 모두 실패해도 같다 (저장소 오류)', async () => {
    GeneratedImage.prototype.save.mockRejectedValue(new Error('db down'));
    const { error, stored } = await run([item({ mimeType: 'image/png' })]);
    expect(error?.name).toBe('ResultNotSavedError');
    expect(stored.error.code).toBe('RESULT_NOT_SAVED');
  });

  test('하나라도 저장했으면 끝까지 간다', async () => {
    const { error, result } = await run([item({ mimeType: 'text/html', filename: 'x.html' }), item({ mimeType: 'image/png' })]);
    expect(error).toBeUndefined();
    expect(result.images).toHaveLength(1);
  });
});
