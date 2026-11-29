/**
 * "조건에 맞는 것 전체 삭제" 요청 만들기 (#1314).
 *
 * 휴지통이 없어 되돌릴 수 없다. 그래서 화면이 본 목록과 정확히 같은 대상만 지운다.
 * - 조건(검색어 · 태그)이 있는 목록 응답에는 "이 조건에 맞는 전체"의 지문(pagination.digest)이 온다
 * - 확인창을 열 때 종류 · 조건 · 건수 · 그 지문을 고정하고, 삭제 요청은 그것으로만 만든다
 * - 서버는 지금 대상의 지문이 다르면(한 건이라도 빠지거나 들어왔으면) 지우지 않는다
 * - 목록이 아직 예전 응답을 보여 주는 중(조건을 바꾼 직후)이면 삭제를 열지 않는다
 */

/** 서버의 일괄 삭제가 받는 종류 (`POST /api/images/bulk-delete*`) */
export const BULK_DELETE_TYPES = ['uploaded', 'generated', 'video'];

/**
 * 지금 목록 상태로 "전체 삭제"를 열어도 되는지와, 열 때 고정할 대상.
 * @param {string} type 지금 탭의 콘텐츠 종류
 * @param {{ search?: string, tags?: string, pagination?: { total?: number, digest?: string }, isStale?: boolean }} listState
 *   MediaGrid 가 알려 준 상태. `tags` 는 그 목록을 받아 올 때 쓴 태그 조건, `isStale` 은 조건이 바뀌어 새 응답을 기다리는 중
 * @returns {{ type: string, search: string, tags: string, count: number, digest: string } | null} 열 수 없으면 null
 */
export function snapshotForBulkDelete(type, listState) {
  if (!BULK_DELETE_TYPES.includes(type)) return null;
  if (!listState || listState.isStale) return null;
  const search = typeof listState.search === 'string' ? listState.search : '';
  const tags = typeof listState.tags === 'string' ? listState.tags : '';
  const count = listState.pagination?.total;
  const digest = listState.pagination?.digest;
  if (!search.trim() && !tags) return null;                 // 조건 없이 전체를 지우는 길은 열지 않는다
  if (!Number.isInteger(count) || count <= 0) return null;
  if (typeof digest !== 'string' || !digest) return null;   // 목록이 대상 지문을 주지 않았으면 지울 대상을 모른다
  return { type, search, tags, count, digest };
}

/** 고정해 둔 대상으로 삭제 요청 본문을 만든다 — 화면의 지금 상태는 읽지 않는다 */
export function buildBulkDeleteFilters(snapshot, { deleteJob = false } = {}) {
  const body = { deleteJob: deleteJob === true, expectedDigest: snapshot.digest };
  if (snapshot.search) body.search = snapshot.search;
  if (snapshot.tags) body.tags = snapshot.tags;
  return body;
}

/**
 * 확인창에 적을 조건 설명 — 서버가 실제로 적용하는 조건을 그대로 적는다.
 * 검색어는 공백도 조건이므로 다듬지 않고 따옴표 안에 그대로 보인다. 태그는 이름을 적고, 여러 개면
 * "하나라도 붙은 것"이 대상임을 밝힌다.
 * @param {{ search: string, tags: string }} condition
 * @param {Record<string, string>} [tagNames] 태그 id → 이름
 */
export function describeCondition(condition, tagNames = {}) {
  if (!condition) return '';
  const parts = [];
  if (condition.search) parts.push(`검색어 "${condition.search}"`);
  if (condition.tags) {
    const ids = condition.tags.split(',');
    const names = ids.map((id) => tagNames[id]).filter(Boolean);
    const label = names.length === ids.length ? names.map((n) => `"${n}"`).join(', ') : `${ids.length}개`;
    parts.push(ids.length > 1 ? `태그 ${label} 중 하나라도 붙은 것` : `태그 ${label}`);
  }
  return parts.join(' · ');
}

/**
 * 콘텐츠를 지우면서 "작업 기록도 삭제"를 켰는데, 아직 진행 중이라 기록을 남긴 작업이 있을 때의 안내 (#1336).
 * 진행 중인 작업의 기록은 서버가 지우지 않는다.
 * @param {number} [keptJobs] 서버 응답의 keptJobs
 * @returns {string} 붙일 말이 없으면 빈 문자열
 */
export function keptJobsNote(keptJobs) {
  const n = Number(keptJobs);
  if (!Number.isInteger(n) || n <= 0) return '';
  return n === 1
    ? ' · 진행 중인 작업의 기록은 남겼습니다'
    : ` · 진행 중인 작업 ${n}개의 기록은 남겼습니다`;
}

/** 일괄 삭제 결과 한 줄 */
export function describeBulkDeleteResult(result = {}) {
  const failed = result.failed ? ` (${result.failed}개 실패)` : '';
  return `${result.deleted}개 항목이 삭제되었습니다${failed}${keptJobsNote(result.keptJobs)}`;
}

/** 확인창 · 체크박스에 붙이는 안내 — "작업 기록도 삭제"는 끝난 작업에만 적용된다 (#1336) */
export const RUNNING_JOB_KEPT_HINT = '아직 진행 중인 작업의 기록은 남습니다.';
