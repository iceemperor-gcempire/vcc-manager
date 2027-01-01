/**
 * 태그를 지울 때, 그 태그가 붙어 있던 것들에서 태그를 뗀다 (#1316).
 *
 * 예전에는 지우는 곳마다 떼는 대상이 달랐다 — 태그 삭제는 이미지 · 프롬프트 데이터만,
 * 프로젝트 삭제는 이미지 · 영상 · 오디오 · 프롬프트 데이터 · 작업만. 빠진 종류에는 없어진 태그의 id 가 남았다.
 * 태그를 달 수 있는 종류를 여기 한 곳에 적고, 지우는 쪽은 모두 이 함수를 쓴다.
 */
const TAGGED = [
  // [모델 경로, 주인 필드, 태그 필드]
  ['../models/GeneratedImage', 'userId', 'tags'],
  ['../models/GeneratedVideo', 'userId', 'tags'],
  ['../models/GeneratedAudio', 'userId', 'tags'],
  ['../models/UploadedImage', 'userId', 'tags'],
  ['../models/UploadedVideo', 'userId', 'tags'],
  ['../models/UploadedAudio', 'userId', 'tags'],
  ['../models/GeneratedText', 'userId', 'tags'],
  ['../models/UploadedText', 'userId', 'tags'],
  ['../models/PromptData', 'createdBy', 'tags'],
  ['../models/ConversationJob', 'userId', 'tags'],
  ['../models/ImageGenerationJob', 'userId', 'inputData.tags'],
];

// 작업판은 주인이 따로 없는 공유 자산이다 — 태그 id 만으로 뗀다 (태그 id 는 하나뿐이라 남의 태그와 겹치지 않는다)
const UNOWNED = [['../models/Workboard', 'tags']];

const pullFrom = (modelPath, filter, tagField, tagId) => require(modelPath).updateMany(filter, { $pull: { [tagField]: tagId } });
const total = (results) => results.reduce((n, r) => n + (r?.modifiedCount || 0), 0);

/**
 * 개인 태그를 지울 때: 그 사용자의 것에서만 뗀다. 남의 것은 건드리지 않는다.
 * @returns {Promise<number>} 태그를 뗀 문서 수
 */
async function removeTagFromOwnedItems(userId, tagId) {
  if (!userId || !tagId) return 0;
  return total(await Promise.all([
    ...TAGGED.map(([modelPath, ownerField, tagField]) => pullFrom(modelPath, { [ownerField]: userId, [tagField]: tagId }, tagField, tagId)),
    ...UNOWNED.map(([modelPath, tagField]) => pullFrom(modelPath, { [tagField]: tagId }, tagField, tagId)),
  ]));
}

/**
 * 프로젝트 태그처럼 **여러 사람의 콘텐츠에 붙는 태그**가 통째로 없어질 때: 누구 것이든 그 태그를 뗀다.
 * 공용 프로젝트에서 다른 멤버가 만든 결과에도 프로젝트 태그가 붙어 있다. 요청한 사람의 것에서만 떼면
 * 나머지에는 없어진 태그의 id 가 남는다. 조건은 그 태그 id 하나다 — 다른 태그는 건드리지 않는다.
 * @returns {Promise<number>} 태그를 뗀 문서 수
 */
async function removeTagFromAllItems(tagId) {
  if (!tagId) return 0;
  return total(await Promise.all([
    ...TAGGED.map(([modelPath, , tagField]) => pullFrom(modelPath, { [tagField]: tagId }, tagField, tagId)),
    ...UNOWNED.map(([modelPath, tagField]) => pullFrom(modelPath, { [tagField]: tagId }, tagField, tagId)),
  ]));
}

const names = (list) => list.map(([p]) => p.split('/').pop());
module.exports = {
  removeTagFromOwnedItems,
  removeTagFromAllItems,
  TAGGED_MODELS: TAGGED.map(([p, owner, field]) => ({ model: p.split('/').pop(), owner, field })),
  UNOWNED_TAGGED_MODELS: names(UNOWNED),
};
