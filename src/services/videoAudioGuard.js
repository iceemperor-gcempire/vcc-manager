/**
 * 무음 영상 + "소리도 참조" 가드 (#859).
 *
 * 오디오 트랙이 없는 영상을 참조로 붙이고 소리 참조 스위치(audioOfVideoField 가 선언된
 * boolean 필드)를 켜면, ComfyUI 의 VHS_LoadVideo 오디오 출력에서 원인불명으로 실패한다.
 * 제출 시점에 오디오 트랙을 확인해 명확한 400 사유를 돌려준다 (#842 팝업 경로).
 *
 * 트랙 유무 판정 순서: metadata.hasAudio (신규 업로드/생성분) → 파일 ffprobe (구 레코드,
 * 결과는 metadata 에 backfill) → 둘 다 불가하면 미상으로 허용 (막을 근거가 없다).
 *
 * 영상 문서는 attachmentOwnership 의 loadAttachmentDoc 으로만 받는다 (#1422) — 이 요청이 쓸 수 있는 소유자의 영상일 때만 나온다.
 * 여기서 미디어 모델을 직접 찾지 않는다: 소유를 가리지 않고 찾으면 남의 영상의 정보로 사유가 달라지고 그 파일을 열게 된다.
 */
const { probeVideoMetadata } = require('../utils/videoUpload');
const fs = require('fs');
const { errorMessage, logFields, val } = require('../utils/logError');
const { attachmentIdsOf, loadAttachmentDoc } = require('./attachmentOwnership');

// true/false = 판정, null = 미상 (문서 없음 · 쓸 수 없는 영상 · 파일 없음 · probe 실패)
// ownerIds — 이 요청이 첨부로 쓸 수 있는 미디어의 소유자 ('any' 또는 id 배열). 안 주면 아무것도 찾지 않는다
const videoHasAudioTrack = async (videoId, ownerIds) => {
  if (!videoId) return null;

  const doc = await loadAttachmentDoc('video', videoId, ownerIds).catch(() => null);
  if (!doc) return null;

  if (typeof doc.metadata?.hasAudio === 'boolean') return doc.metadata.hasAudio;

  if (!doc.path || !fs.existsSync(doc.path)) return null;
  const probed = await probeVideoMetadata(doc.path);
  if (typeof probed.hasAudio !== 'boolean') return null;

  // 다음 제출부터는 probe 없이 판정하도록 저장 (구 레코드 점진 backfill) — 방금 받은 그 문서의 모델에 쓴다
  await doc.constructor.updateOne({ _id: doc._id }, { $set: { 'metadata.hasAudio': probed.hasAudio } })
    .catch((e) => console.warn(`⚠️ hasAudio backfill 실패: ${errorMessage(e)}`));

  return probed.hasAudio;
};

// 제출 데이터에서 첨부값 조회 — additionalParams 우선, top-level fallback (generate 라우트 관례)
const fieldValueOf = (inputLike, name) => {
  const ap = inputLike.additionalParams || {};
  return ap[name] !== undefined ? ap[name] : inputLike[name];
};

/**
 * 켜진 소리 참조 스위치가 무음 영상을 가리키면 사용자용 사유 문자열을, 문제없으면 null 을 반환.
 * @param workboard additionalInputFields 를 가진 Workboard 문서 (lean 가능)
 * @param inputLike { additionalParams, ...top-level } — generate 요청 body 또는 job.inputData
 * @param ownerIds 이 요청이 첨부로 쓸 수 있는 미디어의 소유자 — 소유 확인 · 대기열과 같은 값을 넘긴다
 */
const findSilentVideoViolation = async (workboard, inputLike, ownerIds) => {
  const fields = workboard.additionalInputFields || [];
  const checked = [];

  for (const field of fields) {
    if (field.type !== 'boolean' || !field.audioOfVideoField) continue;
    const flag = fieldValueOf(inputLike, field.name);
    if (!(flag === true || flag === 'true')) continue;

    // 스위치가 가리키는 칸이 **판의 영상 칸일 때만** 본다 — 이름만으로 영상 칸을 지어내지 않는다.
    // 소유 확인은 판의 첨부 칸만 보므로, 첨부 칸이 아닌 칸의 값을 여기서 영상 id 로 읽으면 확인을 거치지 않은 값이다
    const videoField = fields.find((f) => f.name === field.audioOfVideoField && f.type === 'video');
    if (!videoField) continue;

    // 첨부 값에서 id 를 꺼내는 규칙은 attachmentOwnership 한 곳에 있다 (#1422) — 여기서 따로 꺼내지 않는다
    const [videoId] = attachmentIdsOf(inputLike, videoField);
    if (!videoId) continue; // 영상 미첨부 — omit 조건이 오디오 입력째 제거하므로 문제 없음

    const hasAudio = await videoHasAudioTrack(videoId, ownerIds);
    checked.push({ field: field.name, video: String(videoId), hasAudio });

    if (hasAudio === false) {
      const videoLabel = videoField.label || field.audioOfVideoField;
      console.log(`🔇 무음 영상 + 소리 참조 차단 (#859): ${val(checked.map((c) => logFields({ field: c.field, video: c.video, hasAudio: c.hasAudio })).join(' | '))}`);
      return `"${videoLabel}"에 첨부한 영상에는 오디오 트랙이 없습니다. ` +
        `"${field.label}" 옵션을 끄거나 소리가 있는 영상을 첨부해 주세요.`;
    }
  }

  // 0건 포함 결과 로그 — "검사 안 함"과 "검사했는데 문제 없음"을 로그로 구분
  console.log(`🔊 소리 참조 검사 (#859): ${val(checked.length)}건 확인, 위반 없음 ${val(checked.map((c) => logFields({ field: c.field, video: c.video, hasAudio: c.hasAudio })).join(' | '))}`);
  return null;
};

module.exports = { videoHasAudioTrack, findSilentVideoViolation };
