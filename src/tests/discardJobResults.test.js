/**
 * 취소 · 삭제된 작업이 그 순간 저장해 버린 결과를 버린다 (#1337).
 *
 * 지우는 코드다. 휴지통이 없다. 그래서 **지워지면 안 되는 것**을 경우마다 고정한다:
 * 다른 작업의 결과, 이 작업의 다른(넘겨받지 않은) 결과, 완료로 끝난 작업의 결과, 상태를 확인하지 못한 경우.
 */
const mockRows = (name) => {
  const m = { name, docs: [] };
  const match = (d, f) => String(d.jobId) === String(f.jobId) && f._id.$in.map(String).includes(String(d._id));
  m.find = jest.fn((filter) => ({ select: () => ({ lean: async () => m.docs.filter((d) => match(d, filter)) }) }));
  m.deleteMany = jest.fn(async (filter) => {
    const before = m.docs.length;
    m.docs = m.docs.filter((d) => !match(d, filter));
    return { deletedCount: before - m.docs.length };
  });
  return m;
};
jest.mock('../models/GeneratedImage', () => mockRows('GeneratedImage'));
jest.mock('../models/GeneratedVideo', () => mockRows('GeneratedVideo'));
jest.mock('../models/GeneratedAudio', () => mockRows('GeneratedAudio'));
jest.mock('../models/UploadedImage', () => ({}));
jest.mock('../models/ImageGenerationJob', () => ({}));
jest.mock('../models/Tag', () => ({ updateOne: jest.fn(async () => ({})) }));
jest.mock('../services/mediaFileCleanup', () => ({ deleteMediaFilesFor: jest.fn(async () => ({ deleted: 0, absent: 0, kept: 0, byCollection: [] })) }));

const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const Tag = require('../models/Tag');
const { deleteMediaFilesFor } = require('../services/mediaFileCleanup');
const { discardJobResults } = require('../services/jobDeletionService');

const STORES = [GeneratedImage, GeneratedVideo, GeneratedAudio];
const ids = (store) => store.docs.map((d) => d._id);
const noWrites = () => {
  expect(deleteMediaFilesFor).not.toHaveBeenCalled();
  expect(Tag.updateOne).not.toHaveBeenCalled();
  for (const s of STORES) expect(s.deleteMany).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  GeneratedImage.docs = [
    { _id: 'img-1', jobId: 'job-1', tags: ['t1', 't2'] },
    { _id: 'img-2', jobId: 'job-1', tags: ['t1'] },
    { _id: 'img-old', jobId: 'job-1', tags: [] },      // 같은 작업의 것이지만 이번에 넘겨받지 않았다
    { _id: 'img-x', jobId: 'job-2', tags: ['t1'] },    // 다른 작업의 것
  ];
  GeneratedVideo.docs = [{ _id: 'vid-1', jobId: 'job-1', tags: ['t2'] }, { _id: 'vid-x', jobId: 'job-2', tags: [] }];
  GeneratedAudio.docs = [{ _id: 'aud-1', jobId: 'job-1', tags: [] }];
});
afterEach(() => console.log.mockRestore());

describe('discardJobResults — 이 작업이 방금 만든 것만 버린다', () => {
  test('넘겨받은 id 이면서 이 작업의 것인 문서만 지운다', async () => {
    const r = await discardJobResults('job-1', { images: ['img-1', 'img-2'], videos: ['vid-1'], audios: ['aud-1'] });
    expect(r).toEqual({ deleted: 4 });
    expect(ids(GeneratedImage)).toEqual(['img-old', 'img-x']);
    expect(ids(GeneratedVideo)).toEqual(['vid-x']);
    expect(ids(GeneratedAudio)).toEqual([]);
  });

  test('모든 삭제 조건에 작업 id 와 넘겨받은 id 가 둘 다 들어 있다', async () => {
    await discardJobResults('job-1', { images: ['img-1'], videos: ['vid-1'] });
    const filter = { jobId: 'job-1', _id: { $in: ['img-1', 'vid-1'] } };
    expect(deleteMediaFilesFor.mock.calls).toEqual([[filter]]);
    for (const s of STORES) expect(s.deleteMany.mock.calls).toEqual([[filter]]);
  });

  test('다른 작업의 결과 id 가 섞여 와도 그것은 지우지 않는다', async () => {
    const r = await discardJobResults('job-1', { images: ['img-1', 'img-x'], videos: ['vid-x'] });
    expect(r).toEqual({ deleted: 1 });
    expect(ids(GeneratedImage)).toContain('img-x');
    expect(ids(GeneratedVideo)).toEqual(['vid-1', 'vid-x']);
  });

  test('이 작업의 다른 결과(넘겨받지 않은 것)는 남는다', async () => {
    await discardJobResults('job-1', { images: ['img-1'] });
    expect(ids(GeneratedImage)).toEqual(['img-2', 'img-old', 'img-x']);
  });

  test('파일 → 태그 횟수 → 문서 순서다 (문서를 먼저 지우면 파일 경로를 잃는다)', async () => {
    const order = [];
    deleteMediaFilesFor.mockImplementationOnce(async () => { order.push('files'); return {}; });
    Tag.updateOne.mockImplementation(async () => { order.push('tags'); return {}; });
    for (const s of STORES) { const real = s.deleteMany.getMockImplementation(); s.deleteMany.mockImplementation(async (f) => { order.push('docs'); return real(f); }); }
    await discardJobResults('job-1', { images: ['img-1'] });
    expect(order[0]).toBe('files');
    expect(order.indexOf('tags')).toBeLessThan(order.indexOf('docs'));
  });

  test('태그 횟수는 실제로 지우는 문서에 붙은 만큼만 내린다', async () => {
    await discardJobResults('job-1', { images: ['img-1', 'img-2', 'img-x'], videos: ['vid-1'] });
    const calls = Object.fromEntries(Tag.updateOne.mock.calls.map(([f, u]) => [f._id, u.$inc.usageCount]));
    expect(calls).toEqual({ t1: -2, t2: -2 });   // img-x(다른 작업)의 t1 은 세지 않는다
  });

  test('문서 id 대신 문서를 넘겨도 같다', async () => {
    const r = await discardJobResults('job-1', { images: [{ _id: 'img-1' }] });
    expect(r).toEqual({ deleted: 1 });
  });

  test.each([
    ['작업 id 가 없다', [undefined, { images: ['img-1'] }]],
    ['작업 id 가 null 이다', [null, { images: ['img-1'] }]],
    ['작업 id 가 빈 문자열이다', ['', { images: ['img-1'] }]],
    ['넘겨받은 것이 없다', ['job-1', {}]],
    ['넘겨받은 것이 undefined 다', ['job-1', undefined]],
    ['목록이 비어 있다', ['job-1', { images: [], videos: [], audios: [] }]],
    ['목록이 배열이 아니다', ['job-1', { images: 'img-1', videos: null }]],
    ['빈 값만 들어 있다', ['job-1', { images: [null, undefined, ''] }]],
  ])('%s → 조회도 삭제도 하지 않는다 (조건이 비어 전부가 대상이 되지 않게)', async (_n, args) => {
    expect(await discardJobResults(...args)).toEqual({ deleted: 0 });
    for (const s of STORES) expect(s.find).not.toHaveBeenCalled();
    noWrites();
  });

  test('맞는 문서가 하나도 없으면 아무것도 쓰지 않는다 (이미 없거나 다른 작업의 것)', async () => {
    expect(await discardJobResults('job-1', { images: ['img-x', 'nope'] })).toEqual({ deleted: 0 });
    noWrites();
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/0건/);
  });

  test('파일 삭제가 던지면 문서는 지우지 않는다', async () => {
    deleteMediaFilesFor.mockRejectedValueOnce(new Error('disk'));
    await expect(discardJobResults('job-1', { images: ['img-1'] })).rejects.toThrow('disk');
    expect(ids(GeneratedImage)).toContain('img-1');
  });
});

describe('완료 이벤트 — 언제 버리는가 (#1337)', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'services', 'queueService.js'), 'utf8');
  const start = src.indexOf("imageGenerationQueue.on('completed'");
  const handler = src.slice(start, src.indexOf("imageGenerationQueue.on('failed'"));

  test('버리는 것은 완료 전이가 거절됐을 때만이고, 취소됐거나 지워진 경우로 한정한다', () => {
    expect(handler).toMatch(/onRefused: async \(currentStatus\) => \{/);
    expect(handler).toMatch(/if \(currentStatus !== 'cancelled' && currentStatus !== null\) return;/);
    expect(handler.indexOf("currentStatus !== 'cancelled'")).toBeLessThan(handler.indexOf('discardJobResults('));
  });

  test('버리는 대상은 그 작업 id 와 워커가 돌려준 결과다', () => {
    expect(handler).toMatch(/discardJobResults\(job\.data\.jobId, \{ images: result\.images, videos: result\.videos, audios: result\.audios \}\)/);
  });

  test('결과를 버리는 코드는 완료 이벤트 한 곳에서만 부른다 — 실패 · 시간 초과 · 종료 경로에는 없다', () => {
    expect(src.match(/discardJobResults\(/g)).toHaveLength(1);
    const root = path.join(__dirname, '..');
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) return d.name === 'tests' ? [] : walk(p);
      return p.endsWith('.js') ? [p] : [];
    });
    const callers = walk(root)
      .filter((f) => /discardJobResults\(/.test(fs.readFileSync(f, 'utf8').replace(/async function discardJobResults\(/, '')))
      .map((f) => path.relative(root, f));
    expect(callers).toEqual([path.join('services', 'queueService.js')]);
  });
});
