import { describe, test, expect, vi } from 'vitest';
import { watchTurnEnd, createTurnWatchers } from './watchTurnEnd';

// 타이머를 손으로 돌린다 — 예약된 함수를 모아 두고 하나씩 실행한다
const harness = () => {
  const queue = [];
  let clock = 0;
  return {
    setTimer: (fn, ms) => { queue.push({ fn, ms }); },
    now: () => clock,
    advance: (ms) => { clock += ms; },
    // 조회마다 '조회 기한' 타이머도 예약된다 — 감시 틱(intervalMs 짜리)만 골라 돌린다
    pending: () => queue.filter((q) => q.ms === 3000).length,
    runNext: async () => { const i = queue.findIndex((q) => q.ms === 3000); const [next] = queue.splice(i, 1); await next.fn(); },
    fireFetchTimeout: () => { const i = queue.findIndex((q) => q.ms !== 3000); const [t] = queue.splice(i, 1); t.fn(); },
  };
};

describe('watchTurnEnd', () => {
  test('턴이 도는 동안은 볼 때마다 알리고, 끝나면 한 번 알리고 멈춘다', async () => {
    const h = harness();
    const answers = [{ turnInProgress: true }, { turnInProgress: true }, { turnInProgress: false }];
    const onTick = vi.fn();
    const onEnd = vi.fn();
    watchTurnEnd({ fetchSession: async () => answers.shift(), onTick, onEnd, intervalMs: 3000, setTimer: h.setTimer, now: h.now });
    await h.runNext();
    await h.runNext();
    expect(onEnd).not.toHaveBeenCalled();
    await h.runNext();
    expect(onTick).toHaveBeenCalledTimes(3);
    expect(onEnd.mock.calls).toEqual([['ended']]);
    expect(h.pending()).toBe(0); // 더 예약하지 않는다
  });

  test('기한이 지나면 턴이 안 끝났어도 멈춘다 — 끝없이 돌지 않는다', async () => {
    const h = harness();
    const onEnd = vi.fn();
    watchTurnEnd({ fetchSession: async () => ({ turnInProgress: true }), onEnd, intervalMs: 3000, maxMs: 5000, setTimer: h.setTimer, now: h.now });
    await h.runNext();
    expect(onEnd).not.toHaveBeenCalled();
    h.advance(5000);
    await h.runNext();
    expect(onEnd.mock.calls).toEqual([['timeout']]);
    expect(h.pending()).toBe(0);
  });

  test('연결 실패는 다음에 다시 보고, 지워진 대화(404)는 더 보지 않는다', async () => {
    const h = harness();
    const onEnd = vi.fn();
    const onTick = vi.fn();
    const fetchSession = vi.fn()
      .mockRejectedValueOnce(new Error('network'))
      .mockRejectedValueOnce(Object.assign(new Error('없음'), { response: { status: 404 } }));
    watchTurnEnd({ fetchSession, onTick, onEnd, intervalMs: 3000, setTimer: h.setTimer, now: h.now });
    await h.runNext();
    expect(onEnd).not.toHaveBeenCalled();
    expect(h.pending()).toBe(1);
    await h.runNext();
    expect(onEnd.mock.calls).toEqual([['gone']]);
    expect(onTick).toHaveBeenCalledTimes(1); // 지워진 대화에서는 알리지 않는다
    expect(h.pending()).toBe(0);
  });

  test('멈추면 그 뒤로 알리지도 예약하지도 않는다', async () => {
    const h = harness();
    const onEnd = vi.fn();
    const onTick = vi.fn();
    const stop = watchTurnEnd({ fetchSession: async () => ({ turnInProgress: false }), onTick, onEnd, intervalMs: 3000, setTimer: h.setTimer, now: h.now });
    stop();
    await h.runNext();
    expect(onTick).not.toHaveBeenCalled();
    expect(onEnd).not.toHaveBeenCalled();
    expect(h.pending()).toBe(0);
  });

  test('답 없이 멈춘 조회를 기다리지 않는다 — 조회 기한이 지나면 다음 조회로 간다', async () => {
    const h = harness();
    const onEnd = vi.fn();
    const fetchSession = vi.fn().mockReturnValueOnce(new Promise(() => {})).mockResolvedValueOnce({ turnInProgress: false });
    watchTurnEnd({ fetchSession, onEnd, intervalMs: 3000, fetchTimeoutMs: 20000, setTimer: h.setTimer, now: h.now });
    const first = h.runNext();
    await Promise.resolve();
    h.fireFetchTimeout();
    await first;
    expect(onEnd).not.toHaveBeenCalled();
    expect(h.pending()).toBe(1);
    await h.runNext();
    expect(onEnd.mock.calls).toEqual([['ended']]);
  });
});

describe('createTurnWatchers', () => {
  const fakeStart = () => {
    const started = [];
    const start = (opts) => { const w = { opts, stop: vi.fn() }; started.push(w); return w.stop; };
    return { start, started };
  };

  test('같은 대화는 한 번만 지켜본다 — 끝나면 다시 지켜볼 수 있다', () => {
    const { start, started } = fakeStart();
    const watchers = createTurnWatchers(start);
    const onEnd = vi.fn();
    expect(watchers.watch('s1', { onEnd })).toBe(true);
    expect(watchers.watch('s1', { onEnd })).toBe(false);
    expect(watchers.watch('s2', { onEnd })).toBe(true);
    expect(started).toHaveLength(2);
    started[0].opts.onEnd('ended');
    expect(onEnd).toHaveBeenCalledWith('ended');
    expect(watchers.size()).toBe(1);
    expect(watchers.watch('s1', { onEnd })).toBe(true);
  });

  test('모두 멈추면 감시가 남지 않는다', () => {
    const { start, started } = fakeStart();
    const watchers = createTurnWatchers(start);
    watchers.watch('s1', { onEnd: vi.fn() });
    watchers.watch('s2', { onEnd: vi.fn() });
    watchers.stopAll();
    expect(started.map((w) => w.stop.mock.calls.length)).toEqual([1, 1]);
    expect(watchers.size()).toBe(0);
  });
});
