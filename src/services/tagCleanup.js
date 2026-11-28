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

/**
 * 그 사용자의 것에서만 뗀다. 남의 것에 붙은 같은 태그는 건드리지 않는다.
 * @returns {Promise<number>} 태그를 뗀 문서 수
 */
async function removeTagFromOwnedItems(userId, tagId) {
  if (!userId || !tagId) return 0;
  const results = await Promise.all(TAGGED.map(([modelPath, ownerField, tagField]) => {
    const Model = require(modelPath);
    return Model.updateMany({ [ownerField]: userId, [tagField]: tagId }, { $pull: { [tagField]: tagId } });
  }));
  return results.reduce((n, r) => n + (r?.modifiedCount || 0), 0);
}

module.exports = { removeTagFromOwnedItems, TAGGED_MODELS: TAGGED.map(([p, owner, field]) => ({ model: p.split('/').pop(), owner, field })) };
