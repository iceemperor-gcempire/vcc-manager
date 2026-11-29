/**
 * 작업 히스토리 화면이 통합 목록(`GET /history`)을 읽는 법 (#1348).
 *
 * 생성 작업 · 대화 · 채팅 · 파이프라인 실행은 서버가 한 목록으로 준다. 화면은 종류별로 따로 받아 합치지 않는다
 * (그렇게 하던 때는 "더 보기"마다 순서가 섞였다 — #1317).
 */

/** 한 번에 받는 항목 수 */
export const HISTORY_PAGE_SIZE = 20;

/** 검색어를 다 치고 나서 요청하기까지 기다리는 시간 */
export const HISTORY_SEARCH_DELAY_MS = 300;

/** 검색어 길이 상한 — 서버가 받는 길이와 같다 (넘으면 400) */
export const HISTORY_QUERY_MAX = 200;

/** 종류 탭 — 서버의 `type` 값과 같다. `all` 은 거르지 않는다 */
export const HISTORY_SEGMENTS = ['all', 'pipeline', 'image', 'video', 'audio', 'text'];

/** 탭 값을 고른다 — 모르는 값(옛 주소 등)은 전체로 본다 */
export const segmentOf = (value) => (HISTORY_SEGMENTS.includes(value) ? value : 'all');

/**
 * 목록 요청의 쿼리. 빈 값은 보내지 않는다.
 * @param {{ seg?: string, q?: string, before?: string|null }} view
 */
export function historyListParams({ seg, q, before } = {}) {
  const params = { limit: HISTORY_PAGE_SIZE };
  const type = segmentOf(seg);
  if (type !== 'all') params.type = type;
  const text = typeof q === 'string' ? q.trim().slice(0, HISTORY_QUERY_MAX) : '';
  if (text) params.q = text;
  if (before) params.before = before;
  return params;
}

/** 건수 요청의 쿼리 — 검색어만 */
export function historyCountParams({ q } = {}) {
  const text = typeof q === 'string' ? q.trim().slice(0, HISTORY_QUERY_MAX) : '';
  return text ? { q: text } : {};
}

/** 응답 한 쪽에서 항목들 */
export const entriesOfPage = (page) => page?.data?.data?.items;

/** 다음 쪽을 이어 받을 위치. 없으면 undefined (더 없음) */
export const nextBeforeOf = (page) => (page?.data?.data?.hasMore && page?.data?.data?.nextBefore) || undefined;

/**
 * 이어 받은 쪽들을 한 목록으로. 같은 항목이 두 쪽에 걸쳐 오면 한 번만 남긴다 (다시 읽는 도중에 생길 수 있다).
 * 종류가 달라도 id 가 같을 수 있으므로 종류와 id 로 가린다.
 * @param {Array} pages useInfiniteQuery 의 pages
 * @returns {Array<{ kind: string, mediaType: string, occurredAt: string, item: object }>}
 */
export function collectEntries(pages) {
  const seen = new Set();
  const out = [];
  for (const page of Array.isArray(pages) ? pages : []) {
    const list = entriesOfPage(page);
    for (const entry of Array.isArray(list) ? list : []) {
      const id = entry?.item?._id;
      if (!entry?.kind || !id) continue;
      const key = `${entry.kind}:${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
    }
  }
  return out;
}

/** 아직 끝나지 않은 상태 — 이것이 보이는 동안에는 주기적으로 다시 읽는다 */
const ACTIVE_STATUSES = new Set(['pending', 'processing', 'running']);

/**
 * 주기적으로 다시 읽을 간격. 다시 읽을 때는 받아 둔 쪽을 **전부** 다시 받는다 —
 * 여러 쪽을 펼쳐 둔 채 3초마다 돌면 한 번에 쪽 수만큼 요청이 나간다.
 * 그래서 한 쪽만 받았을 때는 늘 돌고, 더 펼쳤을 때는 진행 중인 항목이 있을 때만 돈다.
 * 대화 · 채팅도 본다 (응답을 받는 중이면 `processing` 이다).
 * @param {{ pages?: Array }} data useInfiniteQuery 의 data
 * @param {number|false} interval 기본 간격
 * @returns {number|false}
 */
export function pollIntervalFor(data, interval) {
  if (!interval) return false;
  const pages = Array.isArray(data?.pages) ? data.pages : [];
  if (pages.length <= 1) return interval;
  const active = pages.some((page) => (entriesOfPage(page) || []).some((entry) => ACTIVE_STATUSES.has(entry?.item?.status)));
  return active ? interval : false;
}
