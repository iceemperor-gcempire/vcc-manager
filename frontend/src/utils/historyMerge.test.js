import { describe, it, expect } from 'vitest';
import { mergeHistory, nextPageOf, collectPages, pollIntervalFor, HISTORY_PAGE_SIZE } from './historyMerge';

const at = (type, ...times) => times.map((time) => ({ id: `${type}-${time}`, type, time }));
const ids = (result) => result.items.map((i) => i.id);

describe('mergeHistory — 따로 받아 온 기록을 시간순으로 합친다 (#1317)', () => {
  it('더 받을 것이 없으면 전부 최신순으로 보여 준다', () => {
    const r = mergeHistory([
      { items: at('job', 100, 80), hasMore: false },
      { items: at('conv', 90, 10), hasMore: false },
    ]);
    expect(ids(r)).toEqual(['job-100', 'conv-90', 'job-80', 'conv-10']);
    expect(r).toMatchObject({ hasMore: false, held: 0 });
  });

  it('작업이 더 남아 있으면, 받아 온 가장 오래된 작업보다 옛 대화는 보이지 않는다', () => {
    // 작업 최신 3건은 100~80. 대화는 드물어서 3건이 95 · 50 · 10 까지 간다
    const r = mergeHistory([
      { items: at('job', 100, 90, 80), hasMore: true },
      { items: at('conv', 95, 50, 10), hasMore: false },
    ]);
    // 경계(80)에 걸친 job-80 도 아직은 숨긴다 — 다음 페이지에 같은 시각의 작업이 더 있을 수 있다
    expect(ids(r)).toEqual(['job-100', 'conv-95', 'job-90']);
    expect(r).toMatchObject({ hasMore: true, held: 3 });
  });

  it('더 불러오면 새 항목은 이미 보이던 목록의 아래에만 붙는다 — 사이에 끼어들지 않는다', () => {
    const convs = { items: at('conv', 95, 50, 10), hasMore: false };
    const first = mergeHistory([{ items: at('job', 100, 90, 80), hasMore: true }, convs]);
    const second = mergeHistory([{ items: at('job', 100, 90, 80, 70, 60, 40), hasMore: true }, convs]);
    const third = mergeHistory([{ items: at('job', 100, 90, 80, 70, 60, 40, 30, 20), hasMore: false }, convs]);
    for (const [before, after] of [[first, second], [second, third]]) {
      expect(ids(after).slice(0, ids(before).length)).toEqual(ids(before));   // 앞부분이 그대로다
    }
    expect(ids(second)).toEqual(['job-100', 'conv-95', 'job-90', 'job-80', 'job-70', 'job-60', 'conv-50']);
    expect(ids(third).at(-1)).toBe('conv-10');
    expect(third.held).toBe(0);
  });

  it('더 남은 기록이 여럿이면 가장 덜 내려간 기록이 경계다', () => {
    const r = mergeHistory([
      { items: at('job', 100, 90), hasMore: true },      // 90 까지 받음
      { items: at('conv', 99, 40), hasMore: true },      // 40 까지 받음
      { items: at('run', 95, 70, 5), hasMore: false },
    ]);
    expect(ids(r)).toEqual(['job-100', 'conv-99', 'run-95']);
    expect(r.held).toBe(4);
  });

  it('경계와 같은 시각의 항목은 아직 보여 주지 않는다 — 같은 시각의 항목이 다음 페이지에 더 있을 수 있다', () => {
    const r = mergeHistory([
      { items: at('job', 100, 50), hasMore: true },
      { items: at('conv', 50, 49), hasMore: false },
    ]);
    expect(ids(r)).toEqual(['job-100']);
  });

  it('같은 시각의 작업이 다음 페이지에 걸쳐 있어도, 이미 보이던 항목 사이에 끼어들지 않는다', () => {
    const conv = { items: [{ id: 'conv-T', type: 'conv', time: 50 }], hasMore: false };
    const first = mergeHistory([{ items: [{ id: 'job-a', time: 100 }, { id: 'job-b', time: 50 }], hasMore: true }, conv]);
    const second = mergeHistory([{ items: [{ id: 'job-a', time: 100 }, { id: 'job-b', time: 50 }, { id: 'job-c', time: 50 }, { id: 'job-d', time: 10 }], hasMore: false }, conv]);
    expect(ids(first)).toEqual(['job-a']);                              // 시각 50 은 통째로 보류
    expect(ids(second).slice(0, 1)).toEqual(ids(first));                // 앞부분 그대로
    expect(ids(second).slice(1).sort()).toEqual(['conv-T', 'job-b', 'job-c', 'job-d'].sort());
  });

  it('입력 순서가 뒤섞여 있어도 결과는 최신순이다', () => {
    const r = mergeHistory([{ items: at('job', 10, 300, 20), hasMore: false }, { items: at('conv', 150), hasMore: false }]);
    expect(r.items.map((i) => i.time)).toEqual([300, 150, 20, 10]);
  });

  it('더 남았다는 기록이 비어 있으면 아무것도 확정하지 않는다 (어디까지 받았는지 모른다)', () => {
    const r = mergeHistory([{ items: [], hasMore: true }, { items: at('conv', 50), hasMore: false }]);
    expect(r.items).toEqual([]);
    expect(r).toMatchObject({ hasMore: true, held: 1 });
  });

  it('비어 있고 더 없는 기록은 경계에 영향을 주지 않는다', () => {
    const r = mergeHistory([{ items: [], hasMore: false }, { items: at('job', 9, 8), hasMore: false }]);
    expect(ids(r)).toEqual(['job-9', 'job-8']);
  });

  it('원본 배열을 바꾸지 않는다', () => {
    const jobs = at('job', 1, 3, 2);
    const snapshot = [...jobs];
    mergeHistory([{ items: jobs, hasMore: false }]);
    expect(jobs).toEqual(snapshot);
  });

  it.each([undefined, null, [], [null], [{}], [{ items: null, hasMore: false }]])('입력이 %j 여도 던지지 않는다', (sources) => {
    expect(mergeHistory(sources)).toMatchObject({ items: [], hasMore: false, held: 0 });
  });

  it('보이는 항목 수 + 숨긴 항목 수 = 받아 온 전체', () => {
    const sources = [
      { items: at('job', 100, 90, 80), hasMore: true },
      { items: at('conv', 95, 50, 10), hasMore: true },
      { items: at('run', 85, 60), hasMore: false },
    ];
    const r = mergeHistory(sources);
    expect(r.items.length + r.held).toBe(8);
  });
});

describe('mergeHistory — 화면이 실제로 넘기는 모양 (time 이 Date)', () => {
  // 화면의 jobToItem · convToItem · runToItem 은 time 을 Date 로 만든다. 숫자로만 테스트했다가
  // 실제 화면에서 목록이 통째로 비었다 — 경계를 못 구해 아무것도 확정하지 못했기 때문이다
  const on = (type, ...days) => days.map((d) => ({ id: `${type}-${d}`, type, time: new Date(Date.UTC(2026, 10, d)) }));

  it('더 남은 기록이 있어도 받아 온 구간은 보인다', () => {
    const r = mergeHistory([{ items: on('job', 28, 27, 26), hasMore: true }, { items: on('conv', 27, 3), hasMore: false }]);
    expect(ids(r)).toEqual(['job-28', 'job-27', 'conv-27']);
    expect(r.held).toBe(2);
    expect(r.loadNext).toEqual([true, false]);
  });

  it('Date 와 숫자가 섞여 있어도 같은 기준으로 견준다', () => {
    const r = mergeHistory([
      { items: [{ id: 'a', time: new Date(3000) }, { id: 'b', time: 1000 }], hasMore: false },
      { items: [{ id: 'c', time: 2000 }], hasMore: false },
    ]);
    expect(ids(r)).toEqual(['a', 'c', 'b']);
  });

  it('시각을 읽을 수 없는 항목만 있는 "더 남은" 기록은 아무것도 확정하지 않는다', () => {
    const r = mergeHistory([{ items: [{ id: 'x', time: new Date('nope') }], hasMore: true }, { items: on('conv', 5), hasMore: false }]);
    expect(r.items).toEqual([]);
    expect(r.hasMore).toBe(true);
  });
});

describe('mergeHistory — 더 보기 때 무엇을 받을지 (loadNext)', () => {
  it('경계를 만든(가장 덜 내려간) 기록만 받는다 — 이미 멀리 내려간 기록은 받지 않는다', () => {
    const r = mergeHistory([
      { items: at('job', 100, 90), hasMore: true },     // 90 까지 — 경계
      { items: at('conv', 99, 40), hasMore: true },     // 40 까지 — 이미 더 내려갔다
      { items: at('run', 95, 5), hasMore: false },
    ]);
    expect(r.loadNext).toEqual([true, false, false]);
  });

  it('같은 시각까지 받은 기록이 둘이면 둘 다 받는다', () => {
    const r = mergeHistory([{ items: at('job', 100, 50), hasMore: true }, { items: at('conv', 80, 50), hasMore: true }]);
    expect(r.loadNext).toEqual([true, true]);
  });

  it('더 없는 기록은 받지 않는다', () => {
    const r = mergeHistory([{ items: at('job', 100), hasMore: false }, { items: at('conv', 80), hasMore: false }]);
    expect(r.loadNext).toEqual([false, false]);
    expect(r.hasMore).toBe(false);
  });

  it('더 남은 기록이 있으면 받을 기록이 적어도 하나는 있다 — 더 보기 버튼이 헛돌지 않는다', () => {
    const cases = [
      [{ items: at('job', 100, 90), hasMore: true }, { items: at('conv', 99, 40), hasMore: true }],
      [{ items: [], hasMore: true }, { items: at('conv', 50), hasMore: false }],
      [{ items: at('job', 3, 2, 1), hasMore: true }],
    ];
    for (const sources of cases) {
      const r = mergeHistory(sources);
      expect(r.hasMore).toBe(true);
      expect(r.loadNext.some(Boolean)).toBe(true);
    }
  });

  it('받아 내려가면 언젠가 끝난다 — 페이지를 다 받으면 전부 보인다', () => {
    const full = { job: at('job', ...Array.from({ length: 45 }, (_, i) => 1000 - i * 3)), conv: at('conv', 990, 700, 400, 100) };
    const got = { job: 0, conv: 0 };
    const take = (k, n) => { got[k] = Math.min(full[k].length, got[k] + n); };
    take('job', 20); take('conv', 2);
    let r; let rounds = 0; let previous = [];
    do {
      r = mergeHistory([
        { items: full.job.slice(0, got.job), hasMore: got.job < full.job.length },
        { items: full.conv.slice(0, got.conv), hasMore: got.conv < full.conv.length },
      ]);
      expect(ids(r).slice(0, previous.length)).toEqual(previous);   // 매번 아래로만 늘어난다
      previous = ids(r);
      if (r.loadNext[0]) take('job', 20);
      if (r.loadNext[1]) take('conv', 2);
      rounds += 1;
    } while (r.hasMore && rounds < 50);
    expect(r.hasMore).toBe(false);
    expect(r.items).toHaveLength(49);
    expect(r.held).toBe(0);
  });
});

describe('pollIntervalFor — 여러 페이지를 펼쳤을 때는 진행 중인 것이 있을 때만 다시 읽는다', () => {
  const pick = (page) => page.list;
  const page = (...statuses) => ({ list: statuses.map((status, i) => ({ _id: `${status}-${i}`, status })) });

  it('한 페이지만 받았으면 늘 돈다 (예전과 같다 — 요청 한 번)', () => {
    expect(pollIntervalFor({ pages: [page('completed')] }, pick, 3000)).toBe(3000);
    expect(pollIntervalFor({ pages: [] }, pick, 3000)).toBe(3000);
    expect(pollIntervalFor(undefined, pick, 3000)).toBe(3000);
  });

  it('여러 페이지를 받았고 전부 끝났으면 돌지 않는다', () => {
    expect(pollIntervalFor({ pages: [page('completed', 'failed'), page('cancelled')] }, pick, 3000)).toBe(false);
  });

  it.each(['pending', 'processing', 'running'])('여러 페이지 가운데 %s 가 하나라도 있으면 돈다', (status) => {
    expect(pollIntervalFor({ pages: [page('completed'), page('failed', status)] }, pick, 3000)).toBe(3000);
  });

  it.each([false, 0, undefined, null])('기본 간격이 %p 면 돌지 않는다', (interval) => {
    expect(pollIntervalFor({ pages: [page('processing')] }, pick, interval)).toBe(false);
  });

  it('목록을 못 꺼내는 페이지가 섞여 있어도 던지지 않는다', () => {
    expect(pollIntervalFor({ pages: [{}, { list: null }, page('completed')] }, pick, 3000)).toBe(false);
  });
});

describe('nextPageOf — 건수를 키우지 않고 페이지를 이어 받는다', () => {
  it('뒤에 페이지가 남았으면 다음 번호', () => {
    expect(nextPageOf({ current: 1, pages: 3 })).toBe(2);
    expect(nextPageOf({ current: 2, pages: 3 })).toBe(3);
  });
  it('마지막 페이지면 undefined', () => {
    expect(nextPageOf({ current: 3, pages: 3 })).toBeUndefined();
    expect(nextPageOf({ current: 1, pages: 0 })).toBeUndefined();   // 기록이 하나도 없을 때
    expect(nextPageOf({ current: 1, pages: 1 })).toBeUndefined();
  });
  it.each([undefined, null, {}, { current: 1 }, { pages: 3 }, { current: 'a', pages: 3 }, { current: 1.5, pages: 3 }])('쪽 정보가 %j 면 더 없다고 본다', (pagination) => {
    expect(nextPageOf(pagination)).toBeUndefined();
  });
  it('한 번에 받는 건수는 서버 상한(100)보다 작다', () => {
    expect(HISTORY_PAGE_SIZE).toBeLessThanOrEqual(100);
  });
});

describe('collectPages — 이어 받은 페이지를 한 목록으로', () => {
  const pick = (page) => page.list;
  it('페이지 순서대로 잇는다', () => {
    expect(collectPages([{ list: [{ _id: 'a' }, { _id: 'b' }] }, { list: [{ _id: 'c' }] }], pick).map((x) => x._id)).toEqual(['a', 'b', 'c']);
  });
  it('받는 사이 밀려서 두 페이지에 걸쳐 온 항목은 한 번만 남긴다', () => {
    expect(collectPages([{ list: [{ _id: 'a' }, { _id: 'b' }] }, { list: [{ _id: 'b' }, { _id: 'c' }] }], pick).map((x) => x._id)).toEqual(['a', 'b', 'c']);
  });
  it('id 가 없는 항목은 그대로 둔다 (같다고 볼 근거가 없다)', () => {
    expect(collectPages([{ list: [{ n: 1 }, { n: 2 }] }], pick)).toHaveLength(2);
  });
  it.each([undefined, null, [], [{}], [{ list: null }]])('입력이 %j 여도 던지지 않는다', (pages) => {
    expect(collectPages(pages, pick)).toEqual([]);
  });
});
