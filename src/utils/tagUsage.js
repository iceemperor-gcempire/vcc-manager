/**
 * 태그 사용 횟수(usageCount) 줄이기 — 콘텐츠를 지울 때 그 콘텐츠에 붙어 있던 태그의 횟수를 내린다.
 * 콘텐츠를 지우는 곳이 여럿이라 한 곳에 둔다 (내 콘텐츠 삭제, 취소된 작업의 결과 버리기).
 */
const Tag = require('../models/Tag');

/**
 * @param {Array<{ tags?: Array }>} docs **실제로 지우는** 문서만 넘긴다
 */
async function decrementTagCounts(docs) {
  const tagCountMap = {};
  for (const doc of docs || []) {
    for (const tagId of doc.tags || []) {
      const key = tagId.toString();
      tagCountMap[key] = (tagCountMap[key] || 0) + 1;
    }
  }
  await Promise.allSettled(Object.entries(tagCountMap).map(([tagId, count]) =>
    Tag.updateOne({ _id: tagId }, { $inc: { usageCount: -count } })
  ));
}

module.exports = { decrementTagCounts };
