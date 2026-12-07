/**
 * 취소 · 삭제된 작업이 그 순간 저장해 버린 결과를 버린다 (#1337).
 *
 * 지우는 코드다. 휴지통이 없다. 그래서 **지워지면 안 되는 것**을 경우마다 고정한다:
 * 다른 작업 · 다른 사용자의 결과, 이 작업의 다른(넘겨받지 않은) 결과, 오래된 결과, 사용자가 손댄 결과,
 * 다른 종류의 같은 id, 완료로 끝난 작업의 결과, 상태를 확인하지 못한 경우.
 */
const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const at = (secondsAgo) => new Date(NOW - secondsAgo * 1000);

/** 조건(_id · jobId · userId · createdAt · 손대지 않음)을 실제로 평가하는 가짜 모델 */
const mockRows = () => {
  const m = { docs: [] };
  const match = (d, f) => {
    if (f._id && !f._id.$in.map(String).includes(String(d._id))) return false;
    if (f.jobId !== undefined && String(d.jobId) !== String(f.jobId)) return false;
    if (f.userId !== undefined && String(d.userId) !== String(f.userId)) return false;
    if (f.createdAt && !(d.createdAt >= f.createdAt.$gte)) return false;
    if (f.$expr && d.createdAt.getTime() !== d.updatedAt.getTime()) return false;
    return true;
  };
  m.find = jest.fn((filter) => ({ select: () => ({ lean: async () => m.docs.filter((d) => match(d, filter)).map((d) => ({ ...d })) }) }));
  m.deleteMany = jest.fn(async (filter) => {
    const before = m.docs.length;
    m.docs = m.docs.filter((d) => !match(d, filter));
    return { deletedCount: before - m.docs.length };
  });
  return m;
};
jest.mock('../models/GeneratedImage', () => mockRows());
jest.mock('../models/GeneratedVideo', () => mockRows());
jest.mock('../models/GeneratedAudio', () => mockRows());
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
// 태그 식별자는 실제 꼴(24글자 16진)이다 — 횟수를 내리는 곳은 식별자만 센다 (#1428)
const T1 = 'a1'.repeat(12);
const T2 = 'a2'.repeat(12);
const ids = (store) => store.docs.map((d) => d._id);
const fresh = (over) => ({ jobId: 'job-1', userId: 'u1', tags: [], createdAt: at(5), updatedAt: at(5), ...over });
const OWNER = { userId: 'u1', now: NOW };
const noWrites = () => {
  expect(deleteMediaFilesFor).not.toHaveBeenCalled();
  expect(Tag.updateOne).not.toHaveBeenCalled();
  for (const s of STORES) expect(s.deleteMany).not.toHaveBeenCalled();
};
const tagDeltas = () => {
  const out = {};
  for (const [f, u] of Tag.updateOne.mock.calls) out[f._id] = (out[f._id] || 0) + u.$inc.usageCount;
  return out;
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  GeneratedImage.docs = [
    fresh({ _id: 'img-1', tags: [T1, T2] }),
    fresh({ _id: 'img-2', tags: [T1] }),
    fresh({ _id: 'img-other-run' }),                              // 같은 작업의 것이지만 이번에 넘겨받지 않았다
    fresh({ _id: 'img-x', jobId: 'job-2', tags: [T1] }),        // 다른 작업의 것
  ];
  GeneratedVideo.docs = [fresh({ _id: 'vid-1', tags: [T2] }), fresh({ _id: 'vid-x', jobId: 'job-2' })];
  GeneratedAudio.docs = [fresh({ _id: 'aud-1' })];
});
afterEach(() => console.log.mockRestore());

describe('discardJobResults — 이 작업이 방금 만들었고 아무도 손대지 않은 것만 버린다', () => {
  test('넘겨받은 id 이면서 이 작업 · 이 사용자의 방금 만든 문서를 지운다', async () => {
    const r = await discardJobResults('job-1', { images: ['img-1', 'img-2'], videos: ['vid-1'], audios: ['aud-1'] }, OWNER);
    expect(r).toEqual({ deleted: 4, kept: 0 });
    expect(ids(GeneratedImage)).toEqual(['img-other-run', 'img-x']);
    expect(ids(GeneratedVideo)).toEqual(['vid-x']);
    expect(ids(GeneratedAudio)).toEqual([]);
  });

  test('모든 삭제 조건에 id · 작업 · 주인 · 만든 시각 · 손대지 않음이 다 들어 있다', async () => {
    await discardJobResults('job-1', { images: ['img-1'], videos: ['vid-1'] }, OWNER);
    const filters = [...GeneratedImage.deleteMany.mock.calls, ...GeneratedVideo.deleteMany.mock.calls, ...deleteMediaFilesFor.mock.calls].map(([f]) => f);
    expect(filters.length).toBeGreaterThanOrEqual(4);
    for (const f of filters) {
      expect(Object.keys(f).sort()).toEqual(['$expr', '_id', 'createdAt', 'jobId', 'userId']);
      expect(f.jobId).toBe('job-1');
      expect(f.userId).toBe('u1');
      expect(f.createdAt.$gte).toEqual(new Date(NOW - 10 * 60 * 1000));
      expect(f.$expr).toEqual({ $eq: ['$createdAt', '$updatedAt'] });
      expect(f._id.$in.length).toBeGreaterThan(0);
    }
  });

  test('다른 작업의 결과 id 가 섞여 와도 그것은 지우지 않는다', async () => {
    const r = await discardJobResults('job-1', { images: ['img-1', 'img-x'], videos: ['vid-x'] }, OWNER);
    expect(r).toEqual({ deleted: 1, kept: 2 });
    expect(ids(GeneratedImage)).toContain('img-x');
    expect(ids(GeneratedVideo)).toEqual(['vid-1', 'vid-x']);
  });

  test('다른 사용자의 문서는 작업 id 가 같아도 지우지 않는다', async () => {
    GeneratedImage.docs.push(fresh({ _id: 'img-theirs', userId: 'u2' }));
    const r = await discardJobResults('job-1', { images: ['img-theirs'] }, OWNER);
    expect(r).toEqual({ deleted: 0, kept: 1 });
    expect(ids(GeneratedImage)).toContain('img-theirs');
    noWrites();
  });

  test('이 작업의 다른 결과(넘겨받지 않은 것)는 남는다', async () => {
    await discardJobResults('job-1', { images: ['img-1'] }, OWNER);
    expect(ids(GeneratedImage)).toEqual(['img-2', 'img-other-run', 'img-x']);
  });

  test('이미지 id 로 온 것이 영상 · 오디오 컬렉션의 같은 id 를 지우지 않는다 (종류별로 본다)', async () => {
    GeneratedVideo.docs.push(fresh({ _id: 'img-1' }));   // 다른 종류에 우연히 같은 id
    await discardJobResults('job-1', { images: ['img-1'] }, OWNER);
    expect(ids(GeneratedVideo)).toContain('img-1');
    expect(GeneratedVideo.deleteMany).not.toHaveBeenCalled();
    expect(GeneratedAudio.find).not.toHaveBeenCalled();
  });

  test('만든 지 10분이 넘은 결과는 버리지 않는다 — 같은 완료 기록이 한참 뒤에 다시 와도 옛 결과를 지우지 않는다', async () => {
    GeneratedImage.docs = [fresh({ _id: 'img-old', createdAt: at(601), updatedAt: at(601) }), fresh({ _id: 'img-edge', createdAt: at(599), updatedAt: at(599) })];
    const r = await discardJobResults('job-1', { images: ['img-old', 'img-edge'] }, OWNER);
    expect(r).toEqual({ deleted: 1, kept: 1 });
    expect(ids(GeneratedImage)).toEqual(['img-old']);
  });

  test('작업 기록이 지워진 완료 작업의 남은 결과: 같은 완료 기록이 다시 와도 지우지 않는다', async () => {
    // 결과 A 를 "작업 기록도 삭제"로 지워 작업 기록이 없다. 남은 결과 B 는 한 시간 전에 만든 완료 결과다
    GeneratedImage.docs = [fresh({ _id: 'B', createdAt: at(3600), updatedAt: at(3600) })];
    const r = await discardJobResults('job-1', { images: ['A', 'B'] }, OWNER);
    expect(r).toEqual({ deleted: 0, kept: 2 });
    expect(ids(GeneratedImage)).toEqual(['B']);
    noWrites();
  });

  test('저장된 뒤 사용자가 손댄 결과는 남긴다 (태그를 달았거나 고쳤다)', async () => {
    GeneratedImage.docs = [fresh({ _id: 'img-touched', updatedAt: at(1) }), fresh({ _id: 'img-clean' })];
    const r = await discardJobResults('job-1', { images: ['img-touched', 'img-clean'] }, OWNER);
    expect(r).toEqual({ deleted: 1, kept: 1 });
    expect(ids(GeneratedImage)).toEqual(['img-touched']);
  });

  test('찾은 뒤 지우기 전에 사용자가 손댄 결과는 남기고, 그 태그 횟수는 내리지 않는다', async () => {
    GeneratedImage.docs = [fresh({ _id: 'img-a', tags: [T1] }), fresh({ _id: 'img-b', tags: [T1] })];
    deleteMediaFilesFor.mockImplementationOnce(async () => {
      GeneratedImage.docs.find((d) => d._id === 'img-b').updatedAt = new Date(NOW);   // 그 사이 사용자가 고침
      return {};
    });
    const r = await discardJobResults('job-1', { images: ['img-a', 'img-b'] }, OWNER);
    expect(r).toEqual({ deleted: 1, kept: 1 });
    expect(ids(GeneratedImage)).toEqual(['img-b']);
    expect(tagDeltas()).toEqual({ [T1]: -1 });
  });

  test('파일을 먼저 지우고 문서를 지운다 (문서를 먼저 지우면 파일 경로를 잃는다)', async () => {
    const order = [];
    deleteMediaFilesFor.mockImplementationOnce(async () => { order.push('files'); return {}; });
    const real = GeneratedImage.deleteMany.getMockImplementation();
    GeneratedImage.deleteMany.mockImplementationOnce(async (f) => { order.push('docs'); return real(f); });
    const realUpdate = Tag.updateOne.getMockImplementation();
    Tag.updateOne.mockImplementation(async () => { order.push('tags'); return {}; });
    try {
      await discardJobResults('job-1', { images: ['img-1'] }, OWNER);
    } finally {
      Tag.updateOne.mockImplementation(realUpdate);   // 다음 테스트로 넘어가지 않게 — clearAllMocks 는 바꿔 끼운 구현을 되돌리지 않는다
    }
    expect(order.slice(0, 2)).toEqual(['files', 'docs']);
    expect(order.indexOf('tags')).toBeGreaterThan(order.indexOf('docs'));
  });

  test('파일 삭제와 문서 삭제가 같은 대상을 본다', async () => {
    await discardJobResults('job-1', { images: ['img-1', 'img-2', 'img-x'] }, OWNER);
    const fileFilter = deleteMediaFilesFor.mock.calls[0][0];
    const docFilter = GeneratedImage.deleteMany.mock.calls[0][0];
    expect(fileFilter).toEqual(docFilter);
    expect(docFilter._id.$in).toEqual(['img-1', 'img-2']);   // 찾은 것만 — img-x 는 처음부터 빠졌다
  });

  test('태그 횟수는 실제로 지운 문서에 붙은 만큼만 내린다', async () => {
    await discardJobResults('job-1', { images: ['img-1', 'img-2', 'img-x'], videos: ['vid-1'] }, OWNER);
    expect(tagDeltas()).toEqual({ [T1]: -2, [T2]: -2 });   // img-x(다른 작업)의 태그는 세지 않는다
  });

  test('한 문서에 같은 태그가 두 번 있어도 한 번만 내린다', async () => {
    GeneratedImage.docs = [fresh({ _id: 'img-d', tags: [T1, T1] })];
    await discardJobResults('job-1', { images: ['img-d'] }, OWNER);
    expect(tagDeltas()).toEqual({ [T1]: -1 });
  });

  // 스키마는 태그 목록의 빈 원소를 저장한다 (tagStoredShape.test.js) — 그런 결과물도 버릴 수 있고, 식별자만 센다
  test('태그 목록에 빈 원소가 있어도 지우고, 횟수는 식별자만 내린다', async () => {
    GeneratedImage.docs = [fresh({ _id: 'img-n', tags: [null, T1, undefined] }), fresh({ _id: 'img-m', tags: [null] })];
    expect(await discardJobResults('job-1', { images: ['img-n', 'img-m'] }, OWNER)).toEqual({ deleted: 2, kept: 0 });
    expect(tagDeltas()).toEqual({ [T1]: -1 });
  });

  test('문서 id 대신 문서를 넘겨도 같다', async () => {
    expect(await discardJobResults('job-1', { images: [{ _id: 'img-1' }] }, OWNER)).toEqual({ deleted: 1, kept: 0 });
  });

  test.each([
    ['작업 id 가 없다', [undefined, { images: ['img-1'] }, OWNER]],
    ['작업 id 가 null 이다', [null, { images: ['img-1'] }, OWNER]],
    ['작업 id 가 빈 문자열이다', ['', { images: ['img-1'] }, OWNER]],
    ['주인을 모른다', ['job-1', { images: ['img-1'] }, {}]],
    ['주인 인자가 없다', ['job-1', { images: ['img-1'] }]],
    ['주인이 null 이다', ['job-1', { images: ['img-1'] }, { userId: null }]],
    ['넘겨받은 것이 없다', ['job-1', {}, OWNER]],
    ['넘겨받은 것이 undefined 다', ['job-1', undefined, OWNER]],
    ['넘겨받은 것이 null 이다', ['job-1', null, OWNER]],
    ['목록이 비어 있다', ['job-1', { images: [], videos: [], audios: [] }, OWNER]],
    ['목록이 배열이 아니다', ['job-1', { images: 'img-1', videos: null }, OWNER]],
    ['빈 값만 들어 있다', ['job-1', { images: [null, undefined, ''] }, OWNER]],
    ['모르는 종류 키뿐이다', ['job-1', { texts: ['img-1'], all: ['img-1'] }, OWNER]],
  ])('%s → 조회도 삭제도 하지 않는다 (조건이 비어 전부가 대상이 되지 않게)', async (_n, args) => {
    expect(await discardJobResults(...args)).toEqual({ deleted: 0, kept: 0 });
    for (const s of STORES) expect(s.find).not.toHaveBeenCalled();
    noWrites();
  });

  test('맞는 문서가 하나도 없으면 아무것도 쓰지 않는다', async () => {
    expect(await discardJobResults('job-1', { images: ['img-x', 'nope'] }, OWNER)).toEqual({ deleted: 0, kept: 2 });
    noWrites();
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/삭제 0 · 남김 2/);
  });

  test('파일 삭제가 던지면 문서는 지우지 않는다', async () => {
    deleteMediaFilesFor.mockRejectedValueOnce(new Error('disk'));
    await expect(discardJobResults('job-1', { images: ['img-1'] }, OWNER)).rejects.toThrow('disk');
    expect(ids(GeneratedImage)).toContain('img-1');
    expect(Tag.updateOne).not.toHaveBeenCalled();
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

  test('버리는 대상은 그 작업 id · 워커가 돌려준 결과 · 그 작업의 사용자다', () => {
    const call = handler.slice(handler.indexOf('discardJobResults('), handler.indexOf(');', handler.indexOf('discardJobResults(')));
    expect(call).toContain('job.data.jobId');
    expect(call).toContain('images: result.images, videos: result.videos, audios: result.audios');
    // 주인은 워커가 결과와 함께 돌려준 값이다 (#1422) — 대기열 항목의 데이터에는 작업의 식별자만 있고, 지워진 작업은 문서도 없다.
    // 그 값이 실제로 건너오는지는 jobRun.test.js 가 워커와 완료 처리를 이어 돌려 본다
    expect(call).toContain('userId: result.userId');
  });

  test('결과를 버리는 코드는 완료 이벤트 한 곳에서만 부른다', () => {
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
    expect(src.match(/discardJobResults\(/g)).toHaveLength(1);
  });
});
