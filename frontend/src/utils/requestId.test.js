import { describe, test, expect, vi, afterEach } from 'vitest';
import { newRequestId, sendKey, pickRequestId, mayHaveBeenSaved, sameTarget, RETRY_WINDOW_MS } from './requestId';

const SERVER_FORMAT = /^[A-Za-z0-9_-]{8,64}$/; // src/routes/chat.js 의 REQUEST_ID 와 같다

afterEach(() => vi.unstubAllGlobals());

describe('newRequestId', () => {
  test('서버가 받는 형식이고 매번 다르다', () => {
    const a = newRequestId();
    expect(a).toMatch(SERVER_FORMAT);
    expect(newRequestId()).not.toBe(a);
  });

  test('randomUUID 가 없는 환경(HTTP)에서도 만든다', () => {
    vi.stubGlobal('crypto', { getRandomValues: (b) => { b.fill(7); return b; } });
    expect(newRequestId()).toBe('07'.repeat(16));
    vi.stubGlobal('crypto', undefined);
    expect(newRequestId()).toMatch(SERVER_FORMAT);
  });
});

describe('pickRequestId — 같은 전송만 id 를 다시 쓴다', () => {
  const base = { text: '고양이', imageIds: ['i1'] };
  const NOW = 1_000_000_000;
  const pending = { key: sendKey(base), requestId: 'kept-id-1', at: NOW };
  const make = () => 'fresh-id-1';
  const pick = (send, now = NOW + 1000, from = pending) => pickRequestId(from, sendKey(send), make, now);

  test('글 · 첨부가 같으면 앞의 id', () => {
    expect(pick({ ...base })).toBe('kept-id-1');
  });

  test('어느 대화에서 다시 보내는지는 보지 않는다 — 새 대화의 첫 전송이 저장돼 그 대화를 열고 다시 보내는 경우', () => {
    expect(sendKey({ workboardId: 'w1', ...base })).toBe(sendKey({ sessionId: 's1', ...base }));
  });

  test.each([
    ['글이 다름', { ...base, text: '강아지' }],
    ['첨부가 다름', { ...base, imageIds: [] }],
    ['첨부 순서가 다름', { ...base, imageIds: ['i1', 'i0'] }],
  ])('%s — 새 id', (_n, send) => {
    expect(pick(send)).toBe('fresh-id-1');
  });

  test('오래된 실패는 같은 전송으로 치지 않는다', () => {
    expect(pick(base, NOW + RETRY_WINDOW_MS - 1)).toBe('kept-id-1');
    expect(pick(base, NOW + RETRY_WINDOW_MS)).toBe('fresh-id-1');
  });

  test('앞선 실패가 없으면 새 id', () => {
    expect(pick(base, NOW, null)).toBe('fresh-id-1');
  });
});

describe('mayHaveBeenSaved — 실패한 전송의 id 를 남길지', () => {
  test.each([[undefined, true], [500, true], [502, true], [409, true], [400, false], [404, false], [413, false]])('status %s → %s', (status, kept) => {
    expect(mayHaveBeenSaved(status)).toBe(kept);
  });
});

describe('sameTarget — 다른 작업판으로 여는 새 대화는 다른 전송이다 (#1340)', () => {
  const pending = { workboardId: 'w1' };
  test.each([
    ['같은 판의 새 대화', pending, { sessionId: null, workboardId: 'w1' }, true],
    ['다른 판의 새 대화', pending, { sessionId: null, workboardId: 'w2' }, false],
    ['저장된 그 대화를 열어 다시 보냄', pending, { sessionId: 's1', workboardId: 'w2' }, true],
    ['이어가던 대화의 실패', { workboardId: null }, { sessionId: null, workboardId: 'w2' }, true],
    ['앞선 실패 없음', null, { sessionId: null, workboardId: 'w1' }, true],
  ])('%s → %s', (_n, pend, target, same) => {
    expect(sameTarget(pend, target)).toBe(same);
  });
});
