import { describe, it, expect } from 'vitest';
import { MAX_LIVE_TURNS, liveFor, liveCount, canStartLive, addLive, patchLive, removeLive, SEND_WATCH_MS, markSent, sentRecently } from './liveTurns';

const entry = (sessionId) => ({ sessionId, base: [], baseJobs: [], userRow: { content: 'x' }, turn: { rows: [], jobs: [] } });

describe('받는 중인 턴 — 대화마다 따로 (#1342)', () => {
  it('보고 있는 대화의 턴만 찾는다. 새 대화 화면(id 없음)은 id 가 아직 없는 턴과 맞는다', () => {
    const lives = addLive(addLive({}, 'k1', entry('A')), 'k2', entry(undefined));
    expect(liveFor(lives, 'A').sessionId).toBe('A');
    expect(liveFor(lives, 'B')).toBeNull();
    expect(liveFor(lives, null).sessionId).toBeNull();
    expect(liveFor(lives, undefined).sessionId).toBeNull();
    expect(liveFor({}, null)).toBeNull();
    expect(liveFor(undefined, 'A')).toBeNull();
  });

  it('한 대화가 받는 중이어도 다른 대화로는 보낼 수 있다. 같은 대화로는 못 보낸다', () => {
    const lives = addLive({}, 'k1', entry('A'));
    expect(canStartLive(lives, 'A')).toBe(false);
    expect(canStartLive(lives, 'B')).toBe(true);
    expect(canStartLive(lives, null)).toBe(true);
  });

  it('새 대화의 첫 응답을 기다리는 동안에는 새 대화를 또 열지 못한다 — id 를 받은 뒤에는 된다', () => {
    let lives = addLive({}, 'k1', entry(null));
    expect(canStartLive(lives, null)).toBe(false);
    lives = patchLive(lives, 'k1', (l) => ({ ...l, sessionId: 'N' }));
    expect(canStartLive(lives, null)).toBe(true);
    expect(canStartLive(lives, 'N')).toBe(false);
  });

  it(`동시에 받는 턴은 ${MAX_LIVE_TURNS}개까지 — 넘으면 받는 중이 아닌 대화로도 못 보낸다`, () => {
    let lives = {};
    for (let i = 0; i < MAX_LIVE_TURNS; i += 1) {
      expect(canStartLive(lives, 'Z')).toBe(true);
      lives = addLive(lives, `k${i}`, entry(`S${i}`));
    }
    expect(liveCount(lives)).toBe(MAX_LIVE_TURNS);
    expect(canStartLive(lives, 'Z')).toBe(false);
    expect(canStartLive(removeLive(lives, 'k0'), 'Z')).toBe(true);
  });

  it('고치기 · 걷기는 그 전송의 턴만 건드린다', () => {
    const lives = addLive(addLive({}, 'k1', entry('A')), 'k2', entry('B'));
    const patched = patchLive(lives, 'k1', (l) => ({ ...l, turn: { rows: [1], jobs: [] } }));
    expect(patched.k1.turn.rows).toEqual([1]);
    expect(patched.k2).toBe(lives.k2);
    expect(lives.k1.turn.rows).toEqual([]); // 원본은 그대로
    const removed = removeLive(patched, 'k1');
    expect(Object.keys(removed)).toEqual(['k2']);
    expect(removed.k2).toBe(lives.k2);
  });

  it('이미 걷힌 턴에 늦게 온 이벤트는 되살리지 않는다 (같은 객체를 돌려준다)', () => {
    const lives = addLive({}, 'k2', entry('B'));
    expect(patchLive(lives, 'gone', (l) => ({ ...l, sessionId: 'X' }))).toBe(lives);
    expect(removeLive(lives, 'gone')).toBe(lives);
    expect(patchLive(lives, 'k2', (l) => l)).toBe(lives);
  });
});

describe('방금 보낸 전송 — 대화 목록을 한동안 더 읽는다 (#1342)', () => {
  it('보낸 적이 없으면 아니다. 보낸 뒤 정해진 시간 동안만 그렇다', () => {
    expect(sentRecently(1_000_000)).toBe(false);
    markSent(1_000_000);
    expect(sentRecently(1_000_000)).toBe(true);
    expect(sentRecently(1_000_000 + SEND_WATCH_MS - 1)).toBe(true);
    expect(sentRecently(1_000_000 + SEND_WATCH_MS)).toBe(false);
  });
});
