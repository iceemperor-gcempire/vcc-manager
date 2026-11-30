import { describe, it, expect } from 'vitest';
import { mergeSessionPages, pushedOutSessions, nextSessionCursor, appendSessions } from './chatSessionPages';

const s = (id, minute, extra = {}) => ({ _id: id, updatedAt: `2026-11-01T00:${String(minute).padStart(2, '0')}:00.000Z`, ...extra });

describe('채팅 대화 목록 — 더 보기 (#1342)', () => {
  it('첫 쪽 뒤에 이어 읽은 대화를 최근에 쓴 순으로 붙인다', () => {
    const merged = mergeSessionPages([s('c', 30), s('b', 20)], [s('z', 5), s('a', 10)]);
    expect(merged.map((x) => x._id)).toEqual(['c', 'b', 'a', 'z']);
  });

  it('오래된 대화에 다시 말을 걸어 첫 쪽으로 올라오면 한 번만, 첫 쪽 것으로 보인다', () => {
    const merged = mergeSessionPages([s('a', 40, { title: '새 제목' }), s('c', 30)], [s('a', 10, { title: '옛 제목' }), s('z', 5)]);
    expect(merged.map((x) => x._id)).toEqual(['a', 'c', 'z']);
    expect(merged[0].title).toBe('새 제목');
  });

  it('이어 읽은 쪽에 같은 대화가 두 번 들어 있어도 한 번만 보인다', () => {
    expect(mergeSessionPages([s('c', 30)], [s('a', 10), s('a', 10)]).map((x) => x._id)).toEqual(['c', 'a']);
  });

  it('비어 있는 입력을 받는다', () => {
    expect(mergeSessionPages(undefined, undefined)).toEqual([]);
    expect(mergeSessionPages([], [s('a', 1)]).map((x) => x._id)).toEqual(['a']);
  });

  it('새 대화가 생겨 첫 쪽 끝에서 밀려난 대화를 골라낸다 — 목록 사이가 비지 않는다', () => {
    const prev = [s('c', 30), s('b', 20), s('a', 10)];
    const next = [s('n', 50), s('c', 30), s('b', 20)];
    expect(pushedOutSessions(prev, next, 3).map((x) => x._id)).toEqual(['a']);
  });

  it('지워져서 빠진 대화는 되살리지 않는다 — 첫 쪽이 덜 찼거나, 빠진 대화가 마지막 항목보다 새것', () => {
    const prev = [s('c', 30), s('b', 20), s('a', 10)];
    expect(pushedOutSessions(prev, [s('c', 30), s('a', 10)], 3)).toEqual([]); // 덜 찼다: b 는 지워졌다
    expect(pushedOutSessions(prev, [s('c', 30), s('a', 10), s('z', 5)], 3)).toEqual([]); // b 는 a·z 보다 새것인데 없다: 지워졌다
  });

  it('같은 시각의 대화는 id 로 가른다 (서버 정렬과 같게)', () => {
    const prev = [s('b', 20), s('a', 20)];
    expect(pushedOutSessions(prev, [s('n', 50), s('b', 20)], 2).map((x) => x._id)).toEqual(['a']);
    expect(mergeSessionPages([], [s('a', 20), s('b', 20)]).map((x) => x._id)).toEqual(['b', 'a']);
  });

  it('이어 읽을 자리는 목록의 마지막 항목이다', () => {
    expect(nextSessionCursor([s('c', 30), s('a', 10)])).toEqual({ before: '2026-11-01T00:10:00.000Z', beforeId: 'a' });
    expect(nextSessionCursor([])).toBeNull();
    expect(nextSessionCursor(undefined)).toBeNull();
  });
});

describe('이어 읽어 둔 쪽에 더하기 (#1342)', () => {
  it('같은 대화가 다시 오면 새로 받은 것으로 바꾼다 — 옛 사본이 되살아나지 않는다', () => {
    const out = appendSessions([s('a', 10, { title: '옛' }), s('z', 5)], [s('a', 40, { title: '새' })]);
    expect(out).toHaveLength(2);
    expect(out.find((x) => x._id === 'a').title).toBe('새');
  });

  it('늦게 도착한 옛 사본은 이미 든 새 사본을 덮지 못한다', () => {
    const out = appendSessions([s('a', 40, { title: '새' })], [s('a', 10, { title: '옛' })]);
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe('새');
  });

  it('이 화면에서 지운 대화는 다시 넣지 않는다 — 첫 쪽에서 밀려난 것으로 보여도', () => {
    const out = appendSessions([s('z', 5), s('d', 8)], [s('d', 8), s('a', 10)], new Set(['d']));
    expect(out.map((x) => x._id).sort()).toEqual(['a', 'z']);
  });

  it('비어 있는 입력을 받는다', () => {
    expect(appendSessions(undefined, undefined)).toEqual([]);
  });
});
