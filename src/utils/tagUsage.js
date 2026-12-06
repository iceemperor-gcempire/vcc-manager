/**
 * 태그 사용 횟수(usageCount)를 바꾸는 곳 — 횟수를 고치는 코드는 이 파일에만 둔다 (#1428, requestIdsGuard.test.js 가 고정한다).
 *
 * 올리는 쪽에는 **tagAccess 가 풀어 준 식별자만** 넘긴다 — 요청 값을 그대로 넘기지 않는다.
 * 내리는 쪽은 문서에 달려 있던 태그다 (콘텐츠 삭제 · 취소된 작업의 결과 버리기 · 태그 떼기).
 */
const mongoose = require('mongoose');
const Tag = require('../models/Tag');

/**
 * @param {Array} tagIds tagAccess 가 풀어 준 식별자
 * @param {number} [times] 한 번에 올릴 횟수 (한 작업이 만든 결과물 수)
 */
async function incrementTagCounts(tagIds, times = 1) {
  if (!Array.isArray(tagIds) || tagIds.length === 0 || !(times > 0)) return;
  await Tag.updateMany({ _id: { $in: tagIds } }, { $inc: { usageCount: times } });
}

/**
 * 문서 하나의 태그가 바뀐 것을 횟수에 반영한다. 실패하면 던진다 — 부르는 쪽이 그 뒤의 일(문서 저장 · 삭제)을 하지 않는다.
 * @param {{ added?: Array, removed?: Array }} change
 *   added — tagAccess 가 태그 고치기를 풀어 준 값. removed — 그 문서에 달려 있던 태그 (태그를 뗄 때 · 문서 하나를 지울 때)
 */
async function applyTagCountChange({ added = [], removed = [] } = {}) {
  await incrementTagCounts(added);
  if (removed.length > 0) await Tag.updateMany({ _id: { $in: removed } }, { $inc: { usageCount: -1 } });
}

/**
 * 여러 문서를 한꺼번에 지울 때 — 태그마다 지운 문서 수만큼 내린다. 실패해도 던지지 않는다 (삭제는 이미 끝났다).
 * 문서에 달려 있던 목록에는 빈 원소(null)가 있을 수 있다 (스키마가 받는다, tagStoredShape.test.js) — 식별자만 센다.
 * @param {Array<{ tags?: Array }>} docs **실제로 지우는** 문서만 넘긴다
 */
async function decrementTagCounts(docs) {
  const tagCountMap = {};
  for (const doc of docs || []) {
    for (const tagId of doc.tags || []) {
      if (!mongoose.isObjectIdOrHexString(tagId)) continue;
      const key = String(tagId);
      tagCountMap[key] = (tagCountMap[key] || 0) + 1;
    }
  }
  await Promise.allSettled(Object.entries(tagCountMap).map(([tagId, count]) =>
    Tag.updateOne({ _id: tagId }, { $inc: { usageCount: -count } })
  ));
}

module.exports = { incrementTagCounts, applyTagCountChange, decrementTagCounts };
