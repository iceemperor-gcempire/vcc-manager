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
 * @throws 중간에 실패하면 원래 오류에 `partial`(그때까지의 합계)과 `remaining`(안 보낸 건수)을 붙여 던진다
 */
export async function bulkDeleteInChunks(ids, sendChunk) {
  const chunks = chunkIds(ids);
  const totals = emptyTotals();
  for (let i = 0; i < chunks.length; i += 1) {
    let response;
    try {
      response = await sendChunk(chunks[i]);
    } catch (error) {
      error.partial = totals;
      error.remaining = chunks.slice(i).reduce((n, c) => n + c.length, 0);
      throw error;
    }
    const data = response?.data || {};
    for (const key of COUNT_KEYS) totals[key] += Number(data[key]) || 0;
    if (Array.isArray(data.results)) totals.results.push(...data.results);
  }
  return totals;
}
