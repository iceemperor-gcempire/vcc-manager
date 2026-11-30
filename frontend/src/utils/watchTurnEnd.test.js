import { describe, test, expect, vi } from 'vitest';
import { watchTurnEnd } from './watchTurnEnd';

// 타이머를 손으로 돌린다 — 예약된 함수를 모아 두고 하나씩 실행한다
const harness = () => {
  const queue = [];
  let clock = 0;
  return {
    setTimer: (fn, ms) => { queue.push({ fn, ms }); },
    now: () => clock,
    advance: (ms) => { clock += ms; },
    pending: () => queue.length,
    runNext: async () => { const next = queue.shift(); await next.fn(); },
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
});
