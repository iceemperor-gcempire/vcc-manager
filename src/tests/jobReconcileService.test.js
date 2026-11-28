/**
 * 실행할 주체가 없어진 작업을 실패로 정리한다 (#1338).
 *
 * 상태를 바꾸는 코드다. **건드리면 안 되는 작업**을 경우마다 고정한다:
 * 끝난 작업, 대기열에서 차례를 기다리는 작업, 대기열 상태를 확인하지 못한 작업, 그 사이 끝난 작업.
 */
jest.mock('../models/ImageGenerationJob', () => ({ find: jest.fn(), transitionStatus: jest.fn() }));
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { failInterruptedOnStartup, failInterruptedAfterRestore, markInterrupted, INTERRUPTED_CODE, MESSAGES } = require('../services/jobReconcileService');

const rows = (list) => ImageGenerationJob.find.mockReturnValue({ select: () => ({ lean: async () => list }) });
const queue = (states = {}) => ({
  inspect: jest.fn(async (queueJobId) => (queueJobId in states ? states[queueJobId] : null)),
  discard: jest.fn(async () => true),
});
const failedIds = () => ImageGenerationJob.transitionStatus.mock.calls.map(([id]) => id);

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  ImageGenerationJob.transitionStatus.mockResolvedValue({ status: 'failed' });
});
afterEach(() => { console.log.mockRestore(); console.error.mockRestore(); });

describe('markInterrupted', () => {
  test('실패로 전이하면서 사유와 코드를 남긴다', async () => {
    expect(await markInterrupted('j1', '사유')).toBe(true);
    expect(ImageGenerationJob.transitionStatus.mock.calls).toEqual([['j1', 'failed', { error: { message: '사유', code: INTERRUPTED_CODE } }]]);
  });
  test('그 사이 끝난 작업이면(전이 거절) false — 덮어쓰지 않는다', async () => {
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    expect(await markInterrupted('j1', '사유')).toBe(false);
  });
});

describe('failInterruptedOnStartup — 백엔드가 뜰 때', () => {
  test('대기 중 · 처리 중인 작업만 찾는다 — 끝난 작업은 조회 대상이 아니다', async () => {
    rows([]);
    await failInterruptedOnStartup(queue());
    expect(ImageGenerationJob.find.mock.calls).toEqual([[{ status: { $in: ['pending', 'processing'] } }]]);
  });

  test('처리 중인 작업은 실패로 바꾸고 대기열 항목을 치운다', async () => {
    rows([{ _id: 'p1', status: 'processing', queueJobId: 'q1' }]);
    const q = queue({ q1: 'active' });
    const r = await failInterruptedOnStartup(q);
    expect(r).toMatchObject({ processing: 1, failedProcessing: 1 });
    expect(ImageGenerationJob.transitionStatus.mock.calls[0]).toEqual(['p1', 'failed', { error: { message: MESSAGES.startup, code: INTERRUPTED_CODE } }]);
    expect(q.discard.mock.calls).toEqual([['q1', { expectedJobId: 'p1' }]]);
  });

  test('처리 중인 작업은 대기열 상태를 묻지 않는다 — 이 프로세스는 방금 떴다', async () => {
    rows([{ _id: 'p1', status: 'processing', queueJobId: 'q1' }]);
    const q = queue({ q1: 'waiting' });
    await failInterruptedOnStartup(q);
    expect(q.inspect).not.toHaveBeenCalled();
    expect(failedIds()).toEqual(['p1']);
  });

  test.each(['waiting', 'delayed', 'paused', 'active'])('대기 중이고 대기열 상태가 %s 면 그대로 둔다 (곧 실행된다)', async (state) => {
    rows([{ _id: 'w1', status: 'pending', queueJobId: 'q1' }]);
    const q = queue({ q1: state });
    const r = await failInterruptedOnStartup(q);
    expect(r).toMatchObject({ pending: 1, keptPending: 1, failedPending: 0 });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(q.discard).not.toHaveBeenCalled();
  });

  test.each([
    ['대기열에 없다', null],
    ['대기열에서 이미 끝났다', 'completed'],
    ['대기열에서 이미 실패했다', 'failed'],
    ['어느 목록에도 없다', 'stuck'],
  ])('대기 중인데 %s → 실패로 바꾼다', async (_n, state) => {
    rows([{ _id: 'w1', status: 'pending', queueJobId: 'q1' }]);
    const r = await failInterruptedOnStartup(queue({ q1: state }));
    expect(r).toMatchObject({ pending: 1, failedPending: 1 });
    expect(ImageGenerationJob.transitionStatus.mock.calls[0]).toEqual(['w1', 'failed', { error: { message: MESSAGES.notQueued, code: INTERRUPTED_CODE } }]);
  });

  test('대기열 번호가 없는 대기 중 작업 → 실패로 바꾼다 (대기열에 넣지 못한 것)', async () => {
    rows([{ _id: 'w1', status: 'pending' }]);
    const q = queue();
    expect(await failInterruptedOnStartup(q)).toMatchObject({ failedPending: 1 });
    expect(q.inspect).not.toHaveBeenCalled();
  });

  test('대기열 상태를 확인하지 못한 대기 중 작업은 건드리지 않는다 — 모르는 채로 실패시키지 않는다', async () => {
    rows([{ _id: 'w1', status: 'pending', queueJobId: 'q1' }]);
    const r = await failInterruptedOnStartup(queue({ q1: 'error' }));
    expect(r).toMatchObject({ unknown: 1, failedPending: 0 });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
  });

  test('대기열 조회가 던져도 그 작업은 건드리지 않고 나머지는 계속한다', async () => {
    rows([{ _id: 'w1', status: 'pending', queueJobId: 'q1' }, { _id: 'p2', status: 'processing', queueJobId: 'q2' }]);
    const q = queue();
    q.inspect.mockRejectedValueOnce(new Error('redis down'));
    const r = await failInterruptedOnStartup(q);
    expect(r).toMatchObject({ unknown: 1, failedProcessing: 1 });
    expect(failedIds()).toEqual(['p2']);
  });

  test('그 사이 끝난 작업(전이 거절)은 실패로 세지 않는다', async () => {
    rows([{ _id: 'p1', status: 'processing', queueJobId: 'q1' }]);
    ImageGenerationJob.transitionStatus.mockResolvedValueOnce(null);
    expect(await failInterruptedOnStartup(queue())).toMatchObject({ processing: 1, failedProcessing: 0 });
  });

  test('섞여 있을 때 각자 규칙대로', async () => {
    rows([
      { _id: 'p1', status: 'processing', queueJobId: 'q1' },
      { _id: 'w-queued', status: 'pending', queueJobId: 'q2' },
      { _id: 'w-gone', status: 'pending', queueJobId: 'q3' },
      { _id: 'w-unknown', status: 'pending', queueJobId: 'q4' },
    ]);
    const r = await failInterruptedOnStartup(queue({ q2: 'waiting', q4: 'error' }));
    expect(r).toEqual({ processing: 1, failedProcessing: 1, pending: 3, failedPending: 1, keptPending: 1, unknown: 1 });
    expect(failedIds().sort()).toEqual(['p1', 'w-gone']);
  });

  test('대기열 항목은 자기 번호 · 자기 작업으로만 묻고 치운다', async () => {
    rows([{ _id: 'p1', status: 'processing', queueJobId: 'q1' }, { _id: 'w1', status: 'pending', queueJobId: 'q2' }]);
    const q = queue({ q2: 'waiting' });
    await failInterruptedOnStartup(q);
    expect(q.discard.mock.calls).toEqual([['q1', { expectedJobId: 'p1' }]]);
    expect(q.inspect.mock.calls).toEqual([['q2', { expectedJobId: 'w1' }]]);
  });

  test('정리할 것이 없어도 0건이었다고 기록에 남긴다', async () => {
    rows([]);
    expect(await failInterruptedOnStartup(queue())).toEqual({ processing: 0, failedProcessing: 0, pending: 0, failedPending: 0, keptPending: 0, unknown: 0 });
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/처리 중 0 → 실패 0/);
  });

  test('작업 조회가 던지면 그대로 던진다', async () => {
    ImageGenerationJob.find.mockImplementation(() => { throw new Error('db down'); });
    await expect(failInterruptedOnStartup(queue())).rejects.toThrow('db down');
  });
});

describe('failInterruptedAfterRestore — 복원이 끝났을 때', () => {
  const BEFORE = new Date('2026-11-29T00:00:00Z');

  test('복원 전에 만들어진 대기 중 · 처리 중 작업을 실패로 바꾼다 (대기열을 비웠다)', async () => {
    rows([{ _id: 'a' }, { _id: 'b' }]);
    expect(await failInterruptedAfterRestore({ before: BEFORE })).toEqual({ found: 2, failed: 2 });
    for (const [, to, data] of ImageGenerationJob.transitionStatus.mock.calls) {
      expect(to).toBe('failed');
      expect(data.error).toEqual({ message: MESSAGES.restore, code: INTERRUPTED_CODE });
    }
  });

  test('조건에 "복원 시작 전에 만들어진 것"이 들어 있다 — 복원이 도는 사이 들어온 작업은 건드리지 않는다', async () => {
    rows([]);
    await failInterruptedAfterRestore({ before: BEFORE });
    expect(ImageGenerationJob.find.mock.calls).toEqual([[{ status: { $in: ['pending', 'processing'] }, createdAt: { $lt: BEFORE } }]]);
  });

  test.each([[undefined], [{}], [{ before: undefined }], [{ before: null }], [{ before: '2026-11-29' }], [{ before: 1764374400000 }], [{ before: new Date('nope') }]])(
    '기준 시각이 없거나 날짜가 아니면(%j) 조회도 하지 않는다 — 전부를 대상으로 삼지 않는다',
    async (options) => {
      expect(await failInterruptedAfterRestore(options)).toEqual({ found: 0, failed: 0 });
      expect(ImageGenerationJob.find).not.toHaveBeenCalled();
      expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    }
  );

  test('하나가 실패해도 나머지는 계속한다', async () => {
    rows([{ _id: 'a' }, { _id: 'b' }, { _id: 'c' }]);
    ImageGenerationJob.transitionStatus.mockRejectedValueOnce(new Error('blip'));
    expect(await failInterruptedAfterRestore({ before: BEFORE })).toEqual({ found: 3, failed: 2 });
  });

  test('정리할 것이 없으면 아무것도 바꾸지 않고 0건이었다고 남긴다', async () => {
    rows([]);
    expect(await failInterruptedAfterRestore({ before: BEFORE })).toEqual({ found: 0, failed: 0 });
    expect(ImageGenerationJob.transitionStatus).not.toHaveBeenCalled();
    expect(console.log.mock.calls.flat().join(' ')).toMatch(/0 → 실패 0/);
  });
});

describe('언제 부르는가', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  test('시작 시 정리는 워커를 붙이기 전에 한다 — 방금 정상으로 시작한 작업을 실패시키지 않는다', () => {
    const src = read('services/queueService.js');
    const reconcile = src.indexOf('failInterruptedOnStartup(');
    const attach = src.indexOf("imageGenerationQueue.process('generateImage'");
    expect(reconcile).toBeGreaterThan(-1);
    expect(reconcile).toBeLessThan(attach);
  });

  test('복원 뒤 정리는 대기열을 비운 다음에 한다', () => {
    const src = read('services/restoreService.js');
    const clear = src.indexOf('clearImageGenerationQueue()');
    const reconcile = src.indexOf('failInterruptedAfterRestore(');
    expect(clear).toBeGreaterThan(-1);
    expect(clear).toBeLessThan(reconcile);
    expect(reconcile).toBeLessThan(src.indexOf('await job.complete(statistics)'));
  });

  test('복원 뒤 정리는 대기열을 실제로 비웠을 때만 하고, 복원을 시작한 시각을 기준으로 넘긴다', () => {
    const src = read('services/restoreService.js');
    expect(src).toMatch(/if \(imageQueueCleared\) await require\('\.\/jobReconcileService'\)\.failInterruptedAfterRestore\(\{ before: restoreStartedAt \}\)/);
    expect(src).toMatch(/imageQueueCleared = !!cleared\?\.cleared/);
    // 기준 시각은 복원 함수의 맨 앞에서 잡는다 (스냅샷 · 압축 풀기보다 먼저)
    const fn = src.indexOf('async function executeRestore(');
    expect(src.indexOf('const restoreStartedAt = new Date();')).toBeGreaterThan(fn);
    expect(src.indexOf('const restoreStartedAt = new Date();')).toBeLessThan(src.indexOf("job.status = 'processing';", fn));
  });

  test('작업을 "하다 만 것"으로 실패시키는 곳은 세 곳뿐이다 — 시작 · 복원 · 다시 넘겨졌을 때', () => {
    const root = path.join(__dirname, '..');
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) return d.name === 'tests' ? [] : walk(p);
      return p.endsWith('.js') ? [p] : [];
    });
    const users = walk(root)
      .filter((f) => /markInterrupted\(|failInterruptedOnStartup\(|failInterruptedAfterRestore\(/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(root, f)).sort();
    expect(users).toEqual(['services/jobReconcileService.js', 'services/queueService.js', 'services/restoreService.js']);
  });
});
