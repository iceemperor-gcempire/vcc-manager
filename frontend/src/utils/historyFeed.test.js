import { describe, it, expect } from 'vitest';
import {
  HISTORY_PAGE_SIZE, HISTORY_QUERY_MAX, segmentOf, historyListParams, historyCountParams, entriesOfPage, nextBeforeOf, collectEntries, pollIntervalFor,
} from './historyFeed';

const page = (items, { hasMore = false, nextBefore = null } = {}) => ({ data: { success: true, data: { items, hasMore, nextBefore } } });
const entry = (kind, id, status = 'completed') => ({ kind, mediaType: 'image', occurredAt: '2026-06-01T00:00:00Z', item: { _id: id, status } });

describe('segmentOf', () => {
  it('아는 탭은 그대로, 모르는 값은 전체', () => {
    expect(segmentOf('video')).toBe('video');
    expect(segmentOf('all')).toBe('all');
    for (const v of [undefined, null, '', 'movie', 'IMAGE', {}, ['image']]) expect(segmentOf(v)).toBe('all');
  });
});

describe('historyListParams', () => {
  it('아무 조건이 없으면 건수만', () => {
    expect(historyListParams()).toEqual({ limit: HISTORY_PAGE_SIZE });
    expect(historyListParams({ seg: 'all', q: '', before: null })).toEqual({ limit: HISTORY_PAGE_SIZE });
  });

  it('탭 · 검색어 · 위치를 싣는다', () => {
    expect(historyListParams({ seg: 'video', q: '  고양이 ', before: '1_a' })).toEqual({ limit: HISTORY_PAGE_SIZE, type: 'video', q: '고양이', before: '1_a' });
  });

  it('모르는 탭 · 공백뿐인 검색어 · 문자열이 아닌 검색어는 보내지 않는다', () => {
    expect(historyListParams({ seg: 'movie', q: '   ' })).toEqual({ limit: HISTORY_PAGE_SIZE });
    expect(historyListParams({ q: { $ne: 1 } })).toEqual({ limit: HISTORY_PAGE_SIZE });
    expect(historyListParams({ q: ['a'] })).toEqual({ limit: HISTORY_PAGE_SIZE });
  });
});

describe('검색어 길이', () => {
  it('서버가 받는 길이까지만 보낸다 — 넘겨 보내면 400 이라 "결과 없음"처럼 보인다', () => {
    const long = 'a'.repeat(HISTORY_QUERY_MAX + 30);
    expect(historyListParams({ q: long }).q).toHaveLength(HISTORY_QUERY_MAX);
    expect(historyCountParams({ q: long }).q).toHaveLength(HISTORY_QUERY_MAX);
    expect(HISTORY_QUERY_MAX).toBe(200);
  });
});

describe('historyCountParams', () => {
  it('검색어만 싣는다 — 탭은 건수에 영향을 주지 않는다', () => {
    expect(historyCountParams({ seg: 'video', q: ' cat ' })).toEqual({ q: 'cat' });
    expect(historyCountParams({ seg: 'video', q: '' })).toEqual({});
    expect(historyCountParams()).toEqual({});
  });
});

describe('nextBeforeOf', () => {
  it('더 있으면 다음 위치, 없으면 undefined', () => {
    expect(nextBeforeOf(page([], { hasMore: true, nextBefore: '9_b' }))).toBe('9_b');
    expect(nextBeforeOf(page([], { hasMore: false, nextBefore: '9_b' }))).toBeUndefined();
    expect(nextBeforeOf(page([], { hasMore: true, nextBefore: null }))).toBeUndefined();
    expect(nextBeforeOf(undefined)).toBeUndefined();
  });
});

describe('collectEntries', () => {
  it('쪽 순서대로 잇는다 — 서버가 준 순서를 바꾸지 않는다', () => {
    const pages = [page([entry('chat', 'c1'), entry('generation', 'j1')]), page([entry('pipelineRun', 'r1')])];
    expect(collectEntries(pages).map((e) => e.item._id)).toEqual(['c1', 'j1', 'r1']);
  });

  it('두 쪽에 걸쳐 온 같은 항목은 한 번만 — 먼저 온 자리에 남는다', () => {
    const pages = [page([entry('generation', 'j1'), entry('generation', 'j2')]), page([entry('generation', 'j2'), entry('generation', 'j3')])];
    expect(collectEntries(pages).map((e) => e.item._id)).toEqual(['j1', 'j2', 'j3']);
  });

  it('종류가 다르면 id 가 같아도 다른 항목이다', () => {
    const pages = [page([entry('generation', 'x'), entry('pipelineRun', 'x')])];
    expect(collectEntries(pages).map((e) => e.kind)).toEqual(['generation', 'pipelineRun']);
  });

  it('모양이 틀린 것은 버린다', () => {
    const pages = [page([null, {}, { kind: 'chat' }, { item: { _id: 'a' } }, entry('chat', 'ok')]), undefined, { data: {} }];
    expect(collectEntries(pages).map((e) => e.item._id)).toEqual(['ok']);
    expect(collectEntries(undefined)).toEqual([]);
    expect(collectEntries('nope')).toEqual([]);
  });

  it('entriesOfPage 는 응답에서 항목들을 꺼낸다', () => {
    expect(entriesOfPage(page([entry('chat', 'c')]))).toHaveLength(1);
    expect(entriesOfPage(undefined)).toBeUndefined();
  });
});

describe('pollIntervalFor', () => {
  it('한 쪽만 받았을 때는 늘 돈다', () => {
    expect(pollIntervalFor({ pages: [page([entry('generation', 'j1')])] }, 3000)).toBe(3000);
    expect(pollIntervalFor(undefined, 3000)).toBe(3000);
  });

  it('여러 쪽을 펼쳤을 때는 진행 중인 항목이 있을 때만 돈다', () => {
    const idle = { pages: [page([entry('generation', 'j1')]), page([entry('chat', 'c1')])] };
    expect(pollIntervalFor(idle, 3000)).toBe(false);
    for (const status of ['pending', 'processing', 'running']) {
      const busy = { pages: [page([entry('generation', 'j1')]), page([entry('pipelineRun', 'r1', status)])] };
      expect(pollIntervalFor(busy, 3000)).toBe(3000);
    }
  });

  it('응답을 받는 중인 대화도 진행 중으로 본다', () => {
    const busy = { pages: [page([entry('generation', 'j1')]), page([entry('chat', 'c1', 'processing')])] };
    expect(pollIntervalFor(busy, 3000)).toBe(3000);
  });

  it('간격이 꺼져 있으면 돌지 않는다', () => {
    expect(pollIntervalFor({ pages: [page([entry('generation', 'j1', 'processing')])] }, false)).toBe(false);
    expect(pollIntervalFor({ pages: [] }, 0)).toBe(false);
  });
});
