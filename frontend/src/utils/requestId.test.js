import { describe, test, expect, vi, afterEach } from 'vitest';
import { newRequestId, sendKey, pickRequestId } from './requestId';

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
  const base = { sessionId: 's1', text: '고양이', imageIds: ['i1'] };
  const pending = { key: sendKey(base), requestId: 'kept-id-1' };
  const make = () => 'fresh-id-1';

  test('대화 · 글 · 첨부가 같으면 앞의 id', () => {
    expect(pickRequestId(pending, sendKey({ ...base }), make)).toBe('kept-id-1');
  });

  test.each([
    ['글이 다름', { ...base, text: '강아지' }],
    ['첨부가 다름', { ...base, imageIds: [] }],
    ['첨부 순서가 다름', { ...base, imageIds: ['i1', 'i0'] }],
    ['다른 대화', { ...base, sessionId: 's2' }],
    ['새 대화', { workboardId: 'w1', text: '고양이', imageIds: ['i1'] }],
  ])('%s — 새 id', (_n, send) => {
    expect(pickRequestId(pending, sendKey(send), make)).toBe('fresh-id-1');
  });

  test('앞선 실패가 없으면 새 id', () => {
    expect(pickRequestId(null, sendKey(base), make)).toBe('fresh-id-1');
  });

  test('새 대화는 상대 판까지 같아야 같은 전송이다. 이어가는 대화는 판을 보지 않는다', () => {
    const fresh = { workboardId: 'w1', text: 'a', imageIds: [] };
    expect(sendKey(fresh)).not.toBe(sendKey({ ...fresh, workboardId: 'w2' }));
    expect(sendKey({ sessionId: 's', workboardId: 'w1', text: 'a', imageIds: [] })).toBe(sendKey({ sessionId: 's', workboardId: 'w2', text: 'a', imageIds: [] }));
  });
});
