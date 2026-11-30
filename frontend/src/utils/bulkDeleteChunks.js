/**
 * 작업 히스토리의 선택 삭제를 서버 상한에 맞춰 나눠 보낸다 (#1345).
 *
 * 서버는 한 번에 200건까지만 받는다 (`src/routes/jobs.js` 의 BULK_DELETE_MAX). 그보다 많이 골라 한 번에 보내면
 * 요청 전체가 400 으로 거절돼 하나도 지워지지 않았다. 나눠서 차례로 보내고 결과를 합친다.
 * 중간에 실패하면 거기서 멈춘다 — 그때까지 지워진 것은 되돌릴 수 없으므로, 어디까지 됐는지를 오류에 실어 알린다.
 */

/** 서버의 BULK_DELETE_MAX 와 같아야 한다 — bulkDeleteChunks.test.js 가 서버 소스와 견준다 */
export const JOB_BULK_DELETE_MAX = 200;

const COUNT_KEYS = ['deleted', 'skipped', 'deletedImagesCount', 'deletedVideosCount', 'deletedAudiosCount'];
const emptyTotals = () => ({ deleted: 0, skipped: 0, deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0, results: [] });

/** 목록을 size 개씩 나눈다. 같은 id 가 두 번 있으면 한 번만 보낸다 */
export function chunkIds(ids, size = JOB_BULK_DELETE_MAX) {
  const unique = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean).map(String))];
  if (!Number.isInteger(size) || size <= 0) throw new Error('chunkIds: size 는 1 이상의 정수여야 합니다');
  const chunks = [];
  for (let i = 0; i < unique.length; i += size) chunks.push(unique.slice(i, i + size));
  return chunks;
}

/**
 * 나눠서 차례로 지운다.
 * @param {string[]} ids
 * @param {(chunk: string[]) => Promise<{ data?: object }>} sendChunk 한 묶음을 지우는 요청
 * @returns {Promise<object>} 합친 결과 (deleted · skipped · 콘텐츠 건수 · results)
 * @throws 중간에 실패하면 원래 오류에 `partial`(확인된 합계) · `unknown`(실패한 묶음 — 지워졌는지 모르는 건수) ·
 *   `remaining`(보내지 않은 건수)을 붙여 던진다
 */
export async function bulkDeleteInChunks(ids, sendChunk) {
  const chunks = chunkIds(ids);
  const totals = emptyTotals();
  for (let i = 0; i < chunks.length; i += 1) {
    let response;
    try {
      response = await sendChunk(chunks[i]);
    } catch (error) {
      // 실패한 묶음은 결과를 모른다 — 서버가 몇 건을 지운 뒤에 오류가 났거나 응답만 못 받았을 수 있다.
      // "안 지워졌다"고 세지 않는다
      error.partial = totals;
      error.unknown = chunks[i].length;
      error.remaining = chunks.slice(i + 1).reduce((n, c) => n + c.length, 0);
      throw error;
    }
    const data = response?.data || {};
    for (const key of COUNT_KEYS) totals[key] += Number(data[key]) || 0;
    if (Array.isArray(data.results)) totals.results.push(...data.results);
  }
  return totals;
}

/** 히스토리 일괄 삭제(`POST /history/bulk-delete`)의 상한 — 서버의 `services/historyDeletion.js` 와 같아야 한다 */
export const HISTORY_BULK_DELETE_MAX = 200;

/** 히스토리 항목({ kind, id })을 size 개씩 나눈다. 같은 항목이 두 번 있으면 한 번만 보낸다 (종류가 다르면 다른 항목이다) */
export function chunkHistoryItems(items, size = HISTORY_BULK_DELETE_MAX) {
  if (!Number.isInteger(size) || size <= 0) throw new Error('chunkHistoryItems: size 는 1 이상의 정수여야 합니다');
  const seen = new Set();
  const unique = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !item.kind || !item.id) continue;
    const key = `${item.kind}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ kind: item.kind, id: String(item.id) });
  }
  const chunks = [];
  for (let i = 0; i < unique.length; i += size) chunks.push(unique.slice(i, i + size));
  return chunks;
}

/**
 * 히스토리 항목을 나눠서 차례로 지운다. 중간에 실패하면 거기서 멈추고, bulkDeleteInChunks 와 같은 모양으로
 * 어디까지 됐는지를 오류에 실어 던진다 (partial · unknown · remaining).
 * @param {Array<{ kind: string, id: string }>} items
 * @param {(chunk: Array) => Promise<{ data?: object }>} sendChunk 한 묶음을 지우는 요청 — 결과 객체를 data 로 돌려준다
 */
export async function bulkDeleteHistoryInChunks(items, sendChunk) {
  const chunks = chunkHistoryItems(items);
  const totals = emptyTotals();
  for (let i = 0; i < chunks.length; i += 1) {
    let response;
    try {
      response = await sendChunk(chunks[i]);
    } catch (error) {
      error.partial = totals;
      error.unknown = chunks[i].length;
      error.remaining = chunks.slice(i + 1).reduce((n, c) => n + c.length, 0);
      throw error;
    }
    const data = response?.data || {};
    for (const key of COUNT_KEYS) totals[key] += Number(data[key]) || 0;
    if (Array.isArray(data.results)) totals.results.push(...data.results);
  }
  return totals;
}

/**
 * 중간에 멈춘 삭제를 사람에게 알리는 한 줄. 지워진 것은 되돌릴 수 없으므로 세 가지를 나눠 말한다:
 * 지워진 것이 확인된 수 · 결과를 모르는 수 · 보내지 않은 수.
 */
export function describeInterruptedDelete(error, reason) {
  const done = error?.partial?.deleted || 0;
  const skipped = error?.partial?.skipped || 0;
  const unknown = error?.unknown || 0;
  const remaining = error?.remaining || 0;
  const parts = [];
  if (done) parts.push(`${done}개는 지워졌습니다`);
  if (skipped) parts.push(`${skipped}개는 건너뛰었습니다`);
  if (unknown) parts.push(`${unknown}개는 지워졌는지 확인하지 못했습니다`);
  if (remaining) parts.push(`${remaining}개는 보내지 않았습니다`);
  return `삭제가 중간에 멈췄습니다 — ${parts.join(', ')}${reason ? ` (${reason})` : ''}. 목록을 다시 읽습니다 — 다시 뜬 목록에서 확인해 주세요`;
}
