/**
 * 작업 상태 전이는 "DB 의 지금 상태가 허용할 때만, 한 번의 갱신으로" (#1328).
 *
 * 예전에는 문서를 읽고 → 고치고 → 저장했다. 취소 라우트와 워커의 시작/완료/실패 기록이 같은 때 돌면
 * 먼저 읽어 둔 쪽이 나중에 저장하면서 상대가 쓴 상태를 덮어썼다.
 * 여기서는 (1) 갱신 쿼리에 들어가는 조건을 상태마다 고정하고, (2) 그 조건을 지키는 가짜 저장소로
 * 두 쪽이 엇갈리는 순서를 하나씩 돌려 결말을 고정한다.
 */
const mongoose = require('mongoose');
const ImageGenerationJob = require('../models/ImageGenerationJob');

const ID = new mongoose.Types.ObjectId();

/** `{ _id, status: { $in } }` 조건을 지키는 가짜 저장소 — 조건이 맞을 때만 쓴다 */
function fakeStore(initial) {
  const store = { doc: initial ? { _id: ID, ...initial } : null, writes: [] };
  jest.spyOn(ImageGenerationJob, 'findOneAndUpdate').mockImplementation(async (filter, update) => {
    const d = store.doc;
    if (!d || String(filter._id) !== String(d._id)) return null;
    if (filter.status && !filter.status.$in.includes(d.status)) return null;
    Object.assign(d, update.$set);
    store.writes.push({ filter, set: update.$set });
    return { ...d };
  });
  jest.spyOn(ImageGenerationJob, 'updateOne').mockImplementation(async (filter, update) => {
    if (store.doc && String(filter._id) === String(store.doc._id)) Object.assign(store.doc, update.$set);
    store.writes.push({ filter, set: update.$set });
    return { modifiedCount: 1 };
  });
  return store;
}

afterEach(() => jest.restoreAllMocks());

describe('transitionStatus — 갱신 조건', () => {
  test.each([
    ['processing', ['pending']],
    ['completed', ['pending', 'processing']],
    ['failed', ['pending', 'processing']],
    ['cancelled', ['pending', 'processing']],
  ])('%s 로는 %j 에서만 간다', async (to, from) => {
    fakeStore({ status: from[0] });
    await ImageGenerationJob.transitionStatus(ID, to);
    const [filter, update, options] = ImageGenerationJob.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: ID, status: { $in: from } });
    expect(update.$set.status).toBe(to);
    expect(options).toEqual({ new: true });
  });

  test('끝난 상태는 어느 전이의 출발점에도 없다', () => {
    for (const from of Object.values(ImageGenerationJob.STATUS_FROM)) {
      expect(from).not.toContain('completed');
      expect(from).not.toContain('failed');
      expect(from).not.toContain('cancelled');
    }
  });

  test('pending 으로 되돌리는 전이는 없다 — 등록 뒤 상태를 다시 pending 으로 쓰지 않는다', async () => {
    fakeStore({ status: 'processing' });
    await expect(ImageGenerationJob.transitionStatus(ID, 'pending')).rejects.toThrow(/갈 수 없는 상태/);
    expect(ImageGenerationJob.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test.each(['', undefined, null, 'done', 'PROCESSING'])('모르는 상태 %p 는 쓰지 않고 던진다', async (to) => {
    fakeStore({ status: 'pending' });
    await expect(ImageGenerationJob.transitionStatus(ID, to)).rejects.toThrow();
    expect(ImageGenerationJob.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('transitionStatus — 지금 상태가 허용하지 않으면 아무것도 쓰지 않는다', () => {
  const TERMINAL = ['completed', 'failed', 'cancelled'];
  const cases = [];
  for (const from of TERMINAL) for (const to of ['processing', 'completed', 'failed', 'cancelled']) cases.push([from, to]);

  test.each(cases)('%s → %s 는 거절', async (from, to) => {
    const store = fakeStore({ status: from, error: { message: 'kept' } });
    const result = await ImageGenerationJob.transitionStatus(ID, to, { error: { message: 'new' }, resultImages: [new mongoose.Types.ObjectId()] });
    expect(result).toBeNull();
    expect(store.doc.status).toBe(from);
    expect(store.doc.error).toEqual({ message: 'kept' });
    expect(store.doc.resultImages).toBeUndefined();
    expect(store.writes).toHaveLength(0);
  });

  test('processing → processing 은 거절 (시작 시각을 다시 쓰지 않는다)', async () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');
    const store = fakeStore({ status: 'processing', startedAt });
    expect(await ImageGenerationJob.transitionStatus(ID, 'processing')).toBeNull();
    expect(store.doc.startedAt).toBe(startedAt);
  });

  test('지워진 작업은 어떤 상태로도 되살아나지 않는다', async () => {
    const store = fakeStore(null);
    for (const to of ['processing', 'completed', 'failed', 'cancelled']) {
      expect(await ImageGenerationJob.transitionStatus(ID, to)).toBeNull();
    }
    expect(store.writes).toHaveLength(0);
    expect(store.doc).toBeNull();
  });
});

describe('transitionStatus — 함께 쓰는 값', () => {
  test('processing 은 시작 시각을 쓴다', async () => {
    const store = fakeStore({ status: 'pending' });
    const doc = await ImageGenerationJob.transitionStatus(ID, 'processing');
    expect(doc.status).toBe('processing');
    expect(store.doc.startedAt).toBeInstanceOf(Date);
    expect(store.doc.completedAt).toBeUndefined();
  });

  test('completed 는 끝 시각 · 걸린 시간 · 결과를 쓴다', async () => {
    const startedAt = new Date(Date.now() - 5000);
    const store = fakeStore({ status: 'processing', startedAt });
    const images = [new mongoose.Types.ObjectId()];
    const doc = await ImageGenerationJob.transitionStatus(ID, 'completed', { resultImages: images, usage: { totalTokens: 3 }, costEstimate: { usd: 0.1 } });
    expect(store.doc.status).toBe('completed');
    expect(store.doc.resultImages).toBe(images);
    expect(store.doc.usage).toEqual({ totalTokens: 3 });
    expect(store.doc.completedAt).toBeInstanceOf(Date);
    expect(store.doc.actualTime).toBe(store.doc.completedAt - startedAt);
    expect(doc.actualTime).toBe(store.doc.actualTime);
  });

  test('시작 기록 없이 끝나면 (pending → failed) 걸린 시간은 쓰지 않는다', async () => {
    const store = fakeStore({ status: 'pending' });
    await ImageGenerationJob.transitionStatus(ID, 'failed', { error: { message: 'boom', code: 'X' } });
    expect(store.doc.status).toBe('failed');
    expect(store.doc.error).toEqual({ message: 'boom', code: 'X' });
    expect(store.doc.actualTime).toBeUndefined();
    expect(ImageGenerationJob.updateOne).not.toHaveBeenCalled();
  });

  test('cancelled 는 상태만 쓴다 — 끝 시각 · 결과를 쓰지 않는다', async () => {
    const store = fakeStore({ status: 'processing', startedAt: new Date() });
    await ImageGenerationJob.transitionStatus(ID, 'cancelled');
    expect(store.writes).toHaveLength(1);
    expect(store.writes[0].set).toEqual({ status: 'cancelled' });
  });

  test('전이와 무관한 값(queueJobId · userId · 임의 키)은 받아도 쓰지 않는다', async () => {
    const store = fakeStore({ status: 'pending', queueJobId: '7', userId: 'owner' });
    await ImageGenerationJob.transitionStatus(ID, 'processing', { queueJobId: '99', userId: 'someone-else', status: 'completed', _id: 'x' });
    expect(store.doc.queueJobId).toBe('7');
    expect(store.doc.userId).toBe('owner');
    expect(store.doc.status).toBe('processing');
  });

  test('progress 는 0 도 쓴다', async () => {
    const store = fakeStore({ status: 'pending', progress: 50 });
    await ImageGenerationJob.transitionStatus(ID, 'processing', { progress: 0 });
    expect(store.doc.progress).toBe(0);
  });
});

describe('transitionStatus — 출발 상태 좁히기 (대기 중일 때만 취소)', () => {
  test('좁힌 출발 상태가 조건에 그대로 들어간다', async () => {
    fakeStore({ status: 'pending' });
    await ImageGenerationJob.transitionStatus(ID, 'cancelled', {}, { from: ['pending'] });
    expect(ImageGenerationJob.findOneAndUpdate.mock.calls[0][0]).toEqual({ _id: ID, status: { $in: ['pending'] } });
  });

  test('처리 중인 작업은 "대기 중일 때만 취소"로 잡히지 않는다', async () => {
    const store = fakeStore({ status: 'processing' });
    expect(await ImageGenerationJob.transitionStatus(ID, 'cancelled', {}, { from: ['pending'] })).toBeNull();
    expect(store.doc.status).toBe('processing');
    expect(store.writes).toHaveLength(0);
  });

  test.each([
    [['completed']], [['pending', 'failed']], [['cancelled']], [[]], ['pending'], [null], [{}],
  ])('출발 상태를 넓히거나 형식이 틀리면(%j) 쓰지 않고 던진다', async (from) => {
    fakeStore({ status: 'completed' });
    await expect(ImageGenerationJob.transitionStatus(ID, 'cancelled', {}, { from })).rejects.toThrow(/넓힐 수 없다/);
    expect(ImageGenerationJob.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

describe('transitionStatus — 진행률 · 시작 시각 보정', () => {
  test('완료는 진행률을 100 으로 쓴다 (100 기록이 완료 기록보다 늦게 와도)', async () => {
    const store = fakeStore({ status: 'processing', progress: 83, startedAt: new Date() });
    await ImageGenerationJob.transitionStatus(ID, 'completed');
    expect(store.doc.progress).toBe(100);
  });

  test.each([101, 0, -5, 'x', null])('완료에 진행률 %p 를 줘도 100 으로 쓴다', async (progress) => {
    const store = fakeStore({ status: 'processing', startedAt: new Date() });
    await ImageGenerationJob.transitionStatus(ID, 'completed', { progress });
    expect(store.doc.progress).toBe(100);
  });

  test.each([101, -1, '50', NaN, null])('다른 전이에 범위 밖 진행률 %p 를 주면 진행률은 쓰지 않는다', async (progress) => {
    const store = fakeStore({ status: 'pending', progress: 7 });
    await ImageGenerationJob.transitionStatus(ID, 'processing', { progress });
    expect(store.doc.progress).toBe(7);
    expect(store.doc.status).toBe('processing');
  });

  test.each(['failed', 'cancelled'])('%s 는 진행률을 건드리지 않는다', async (to) => {
    const store = fakeStore({ status: 'processing', progress: 40 });
    await ImageGenerationJob.transitionStatus(ID, to);
    expect(store.doc.progress).toBe(40);
  });

  test('시작 기록이 없으면 대기열이 준 시작 시각으로 메우고 걸린 시간을 쓴다', async () => {
    const store = fakeStore({ status: 'pending' });
    const startedAt = new Date(Date.now() - 4000);
    await ImageGenerationJob.transitionStatus(ID, 'completed', { startedAt });
    expect(store.doc.startedAt).toBe(startedAt);
    expect(store.doc.actualTime).toBe(store.doc.completedAt - startedAt);
  });

  test('시작 기록이 이미 있으면 그것을 쓴다 — 대신 값으로 덮지 않는다', async () => {
    const recorded = new Date(Date.now() - 9000);
    const store = fakeStore({ status: 'processing', startedAt: recorded });
    await ImageGenerationJob.transitionStatus(ID, 'failed', { startedAt: new Date(Date.now() - 1000) });
    expect(store.doc.startedAt).toBe(recorded);
    expect(store.doc.actualTime).toBe(store.doc.completedAt - recorded);
  });

  test('대신 값이 끝 시각보다 뒤여도 걸린 시간이 음수가 되지 않는다', async () => {
    const store = fakeStore({ status: 'pending' });
    await ImageGenerationJob.transitionStatus(ID, 'completed', { startedAt: new Date(Date.now() + 60000) });
    expect(store.doc.actualTime).toBe(0);
  });

  test.each([undefined, null, 'yesterday', 1700000000000, new Date('nope')])('대신 값이 날짜가 아니면(%p) 쓰지 않는다', async (startedAt) => {
    const store = fakeStore({ status: 'pending' });
    await ImageGenerationJob.transitionStatus(ID, 'failed', { startedAt });
    expect(store.doc.startedAt).toBeUndefined();
    expect(store.doc.actualTime).toBeUndefined();
  });

  test('processing · cancelled 전이는 대신 값을 쓰지 않는다', async () => {
    const store = fakeStore({ status: 'pending' });
    await ImageGenerationJob.transitionStatus(ID, 'cancelled', { startedAt: new Date(0) });
    expect(store.doc.startedAt).toBeUndefined();
  });
});

describe('엇갈리는 순서 — 어느 쪽이 먼저 쓰든 끝난 상태는 하나로 남는다', () => {
  const T = (to, data) => ImageGenerationJob.transitionStatus(ID, to, data);
  const FAIL = { error: { message: 'boom' } };

  test('취소가 먼저, 워커의 실패 기록이 나중 → cancelled (예전: 실패 쪽이 먼저 읽어 두었으면 failed)', async () => {
    const store = fakeStore({ status: 'processing' });
    expect(await T('cancelled')).not.toBeNull();
    expect(await T('failed', FAIL)).toBeNull();
    expect(store.doc.status).toBe('cancelled');
    expect(store.doc.error).toBeUndefined();
  });

  test('워커의 실패 기록이 먼저, 취소가 나중 → failed 그대로 (예전: 취소가 실패를 덮었다)', async () => {
    const store = fakeStore({ status: 'processing' });
    expect(await T('failed', FAIL)).not.toBeNull();
    expect(await T('cancelled')).toBeNull();
    expect(store.doc.status).toBe('failed');
    expect(store.doc.error).toEqual({ message: 'boom' });
  });

  test('완료가 먼저, 취소가 나중 → completed 그대로이고 결과가 남는다', async () => {
    const store = fakeStore({ status: 'processing' });
    const images = [new mongoose.Types.ObjectId()];
    await T('completed', { resultImages: images });
    expect(await T('cancelled')).toBeNull();
    expect(store.doc.status).toBe('completed');
    expect(store.doc.resultImages).toBe(images);
  });

  test('취소가 먼저, 완료가 나중 → cancelled 이고 결과가 붙지 않는다', async () => {
    const store = fakeStore({ status: 'processing' });
    await T('cancelled');
    expect(await T('completed', { resultImages: [new mongoose.Types.ObjectId()] })).toBeNull();
    expect(store.doc.status).toBe('cancelled');
    expect(store.doc.resultImages).toBeUndefined();
  });

  test('워커의 시작 기록이 끝 기록보다 늦게 와도 처리 중으로 되돌아가지 않는다', async () => {
    for (const end of ['completed', 'failed', 'cancelled']) {
      const store = fakeStore({ status: 'pending' });
      expect(await T(end)).not.toBeNull();        // 시작 기록이 아직 안 쓰였다
      expect(await T('processing')).toBeNull();   // 늦게 도착
      expect(store.doc.status).toBe(end);
      expect(store.doc.startedAt).toBeUndefined();
      jest.restoreAllMocks();
    }
  });

  test('대기 중에 취소한 뒤 워커가 가져가도 processing 이 되지 않는다', async () => {
    const store = fakeStore({ status: 'pending' });
    await T('cancelled');
    expect(await T('processing')).toBeNull();
    expect(store.doc.status).toBe('cancelled');
  });

  test('같은 작업을 두 번 취소하면 두 번째는 거절된다', async () => {
    fakeStore({ status: 'processing' });
    expect(await T('cancelled')).not.toBeNull();
    expect(await T('cancelled')).toBeNull();
  });

  test('완료와 실패가 둘 다 와도 먼저 쓴 쪽만 남는다', async () => {
    const store = fakeStore({ status: 'processing' });
    await T('failed', FAIL);
    expect(await T('completed', { resultImages: [new mongoose.Types.ObjectId()] })).toBeNull();
    expect(store.doc.status).toBe('failed');
    expect(store.doc.resultImages).toBeUndefined();
  });

  test('모든 두 걸음 순서: 끝난 뒤의 두 번째 기록은 언제나 거절된다', async () => {
    const ENDS = ['completed', 'failed', 'cancelled'];
    const ALL = ['processing', ...ENDS];
    for (const start of ['pending', 'processing']) {
      for (const first of ENDS) {
        for (const second of ALL) {
          const store = fakeStore({ status: start });
          expect(await T(first)).not.toBeNull();
          expect(await T(second)).toBeNull();
          expect(store.doc.status).toBe(first);
          jest.restoreAllMocks();
        }
      }
    }
  });
});

describe('상태를 쓰는 곳은 transitionStatus 하나다', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return d.name === 'tests' ? [] : walk(p);
    return p.endsWith('.js') ? [p] : [];
  });
  const files = walk(root).map((f) => ({ rel: path.relative(root, f), src: fs.readFileSync(f, 'utf8') }));

  test('읽고-고치고-저장하는 updateStatus 를 부르는 곳이 없다', () => {
    const callers = files.filter((f) => /\.updateStatus\(/.test(f.src)).map((f) => f.rel);
    expect(callers).toEqual([]);
  });

  test('작업 문서를 직접 고치는 갱신에 status 가 들어 있지 않다', () => {
    const offenders = [];
    for (const f of files) {
      if (f.rel === path.join('models', 'ImageGenerationJob.js')) continue;
      const re = /ImageGenerationJob\.(findByIdAndUpdate|findOneAndUpdate|updateOne|updateMany)\(/g;
      let m;
      while ((m = re.exec(f.src))) {
        const call = f.src.slice(m.index, f.src.indexOf(');', m.index) + 2);
        // 조건(filter)에 status 가 있는 것은 괜찮다. 쓰는 값($set 등)에 있으면 안 된다
        if (/\$(set|unset|inc|push)\b[^;]*?\bstatus\b/s.test(call.replace(/status: \{ \$in: [^}]*\}/g, ''))) offenders.push(`${f.rel}: ${call.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('워커 이벤트와 취소 라우트가 transitionStatus 로 쓴다', () => {
    const queue = files.find((f) => f.rel === path.join('services', 'queueService.js')).src;
    const routes = files.find((f) => f.rel === path.join('routes', 'jobs.js')).src;
    expect(queue).toMatch(/ImageGenerationJob\.transitionStatus\(jobId, status, data\)/);
    expect(routes).toMatch(/ImageGenerationJob\.transitionStatus\(job\._id, 'cancelled'\)/);
  });

  test('문서의 status 를 직접 대입하는 곳이 없다 (모델 밖)', () => {
    const offenders = files
      .filter((f) => f.rel !== path.join('models', 'ImageGenerationJob.js'))
      .filter((f) => /ImageGenerationJob/.test(f.src) && /\bjob\.status\s*=[^=]/.test(f.src))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

});
