const { GENERATED_MEDIA_MODELS_BY_TYPE, UPLOADED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { logFields, val } = require('../utils/logError');

// 작업 입력의 첨부 참조를 다루는 한 곳 (#959 · #1422).
//
// 작업판 첨부 필드(이미지·영상·오디오)와 참조 이미지는 미디어 id 로 들어오고, 큐는 그 id 로 파일을 읽어 밖(ComfyUI · 모델 서버)으로 보낸다.
// "이 요청이 쓸 수 있는 미디어인가" 를 판정하는 곳은 여기 하나다 — 작업 생성·재시도·파이프라인·
// 작업 절차 단계가 모두 거친다. 한 경로만 검사하면 나머지가 우회로가 된다.
//
// **값에서 id 를 꺼내는 규칙도 여기 하나다** (attachmentIdOf). 확인하는 쪽 · 사전 검사 · 실제로 읽는 워커가 각자 꺼내면
// 규칙이 서로 달라져 확인한 것과 읽는 것이 어긋난다 (#1422). 다른 파일에서 id 를 따로 꺼내지 않는다 (검사: attachmentRefsGuard.test.js).
//
// 읽는 쪽은 읽기 직전에 한 번 더 소유를 확인한다 (loadAttachmentDoc) — 확인을 거치지 않은 입력이 있어도 허용된 소유자의
// 미디어만 읽는다. **미디어 문서를 찾는 조회도 이것 하나다**: 확인(findUnusableAttachments)은 "읽는 쪽이 그 문서를 받는가"로
// 판정하고, 첨부의 내용을 보는 사전 검사(무음 영상 · 이미지 방향)도 이 조회로만 문서를 받는다. 따로 찾는 자리를 두면
// 한쪽이 쓸 수 있다고 본 것과 다른 쪽이 읽는 것이 어긋난다.
//
// **읽는 것만이 아니라 쓰는 것도 같다.** 입력의 첨부 id 로 미디어 문서를 고쳐 쓰는 자리(참조 이미지의 "이 작업이 참조함" 기록)도
// 이 파일에 있고, 같은 조회가 준 문서에만 쓴다 (recordReferenceImages · releaseReferenceImages).
//
// **확인하는 값과 실행되는 값도 하나다.** 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀌고, 워커는 보낸 값을, 재시도 · 계속하기는 저장된 값을
// 읽는다. 두 값에서 읽히는 첨부가 다르면 받지 않는다 (findStoredAttachmentMismatch) — 꼴마다 규칙을 따로 두지 않고 실제로 저장될 값과 견준다.
//
// 쓸 수 있는 미디어 = 허용된 소유자(ownerIds)의 업로드본 또는 생성물.
// 없는 id 와 남의 id 는 호출자에게 같은 결과로 돌려준다 — 메시지로 존재 여부를 흘리지 않는다.
// 사유는 서버 로그에만 남긴다.

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

// 값에서 id 를 찾는 칸 — 앞에서부터. 영상 · 오디오 칸에는 옛 화면이 imageId 로 넣어 보낸 값이 저장돼 있어 그것도 읽는다.
// **읽는 쪽이 받는 칸은 전부 여기 있다** — 여기 없는 칸에서 id 를 읽는 코드를 따로 두지 않는다
const ID_KEYS_BY_TYPE = Object.freeze({
  image: Object.freeze(['imageId', '_id', 'id']),
  video: Object.freeze(['videoId', 'imageId', '_id', 'id']),
  audio: Object.freeze(['audioId', 'imageId', '_id', 'id']),
});

/** 허용 소유자를 가리지 않는다 — 관리자가 넣은 작업 (관리자는 누구의 미디어든 첨부할 수 있다) */
const ANY_OWNER = 'any';

/**
 * 첨부 값 하나에서 미디어 id 를 꺼낸다. 꺼낼 것이 없으면 null (= 첨부하지 않은 것).
 * 글이면 그 글, 객체면 정해 둔 칸의 값. 그 밖(수 · 배열 · 함수)은 첨부로 보지 않는다.
 * 돌려주는 값이 id 꼴인지는 여기서 보지 않는다 — 꼴이 틀린 값은 확인하는 쪽이 거절하고, 읽는 쪽은 찾지 못한다.
 * @param {unknown} entry
 * @param {'image'|'video'|'audio'} type
 * @returns {string|null}
 */
function attachmentIdOf(entry, type) {
  if (entry === null || entry === undefined) return null;
  if (typeof entry === 'string') return entry === '' ? null : entry;
  if (typeof entry !== 'object' || Array.isArray(entry)) return null;
  // 저장된 입력에서는 id 가 ObjectId 로 들어 있을 수 있다
  if (entry._bsontype === 'ObjectId') return String(entry);
  for (const key of ID_KEYS_BY_TYPE[type] || []) {
    const id = idText(entry[key]);
    if (id) return id;
  }
  return null;
}

/** 칸에 든 값을 id 글로 — 빈 값은 null */
function idText(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

/**
 * 입력에서 그 칸의 값들 — additionalParams 가 먼저, 비었으면 최상위. 하나만 와도 배열로 돌려준다.
 * 확인 · 사전 검사 · 워커가 모두 이 순서로 읽는다.
 */
function attachmentEntriesOf(inputData, fieldName) {
  const raw = inputData?.additionalParams?.[fieldName] || inputData?.[fieldName];
  if (Array.isArray(raw)) return raw;
  return raw ? [raw] : [];
}

/** 그 칸에 첨부된 미디어 id 들 (순서대로, 첨부가 아닌 값은 뺀다) */
function attachmentIdsOf(inputData, field) {
  return attachmentEntriesOf(inputData, field.name)
    .map((entry) => attachmentIdOf(entry, field.type))
    .filter(Boolean);
}

/**
 * 참조 이미지(inputData.referenceImages)의 id 들 — **저장되는 꼴 `{ imageId }` 만** 읽는다.
 * 작업 문서의 referenceImages 는 `{ imageId, method, strength }` 하위 문서 배열이고, 저장할 때 그 꼴에 맞춰진다.
 * 저장되는 칸만 읽어, 보낸 입력과 저장된 입력에서 같은 id 가 나오게 한다 (검사: attachmentReferenceCast.test.js)
 */
function referenceImageIdsOf(inputData) {
  const list = Array.isArray(inputData?.referenceImages) ? inputData.referenceImages : [];
  return list
    .map((entry) => (entry && typeof entry === 'object' && !Array.isArray(entry) ? idText(entry.imageId) : null))
    .filter(Boolean);
}

/**
 * 입력의 첨부 참조를 모은다 — 읽는 쪽이 읽는 순서 그대로 (참조 이미지 먼저, 그다음 작업판 칸 순서대로. 같은 것이 두 번 읽히면 두 번 나온다).
 * `reader` 는 어느 쪽이 읽는가다: 참조 이미지(`reference`)와 작업판 칸(`field`). 판에 이름이 referenceImages 인 칸이 있어도 둘은 따로 읽힌다.
 * @returns {Array<{ reader: 'reference'|'field', field: string, label: string, type: 'image'|'video'|'audio', id: string }>}
 */
function collectAttachmentRefs(workboard, inputData = {}) {
  const refs = [];
  for (const id of referenceImageIdsOf(inputData)) {
    refs.push({ reader: 'reference', field: 'referenceImages', label: '참조 이미지', type: 'image', id });
  }
  for (const field of workboard?.additionalInputFields || []) {
    if (!ATTACHMENT_FIELD_TYPES.includes(field.type)) continue;
    for (const id of attachmentIdsOf(inputData, field)) {
      refs.push({ reader: 'field', field: field.name, label: field.label || field.name, type: field.type, id });
    }
  }
  return refs;
}

/** 서버 로그에 남길 사유를 가른다 — 그 id 의 문서가 (누구 것이든) 있는가. 쓸 수 있는지는 이것으로 정하지 않는다 */
async function existsForAnyone(type, id) {
  for (const Model of [UPLOADED_MEDIA_MODELS_BY_TYPE[type], GENERATED_MEDIA_MODELS_BY_TYPE[type]]) {
    if (await Model.findById(id).select('_id').lean()) return true;
  }
  return false;
}

/**
 * 허용된 소유자 것이 아닌 첨부 참조.
 * **쓸 수 있다 = 읽는 쪽의 조회(loadAttachmentDoc)가 문서를 준다.** 판정을 따로 하지 않는다 — 여기서 통과한 id 는 워커가 같은 조회로 읽는다.
 * @param {{ workboard: Object, inputData: Object, ownerIds: 'any'|Array, label?: string }} args
 * @returns {Promise<Array<{ field, label, type, id, reason: 'invalid'|'not_found'|'not_owned' }>>} 없으면 []
 */
async function findUnusableAttachments({ workboard, inputData, ownerIds, label = 'attachments' }) {
  const refs = collectAttachmentRefs(workboard, inputData);
  const unusable = [];
  for (const ref of refs) {
    if (!OBJECT_ID_RE.test(ref.id)) {
      unusable.push({ ...ref, reason: 'invalid' });
      continue;
    }
    if (await loadAttachmentDoc(ref.type, ref.id, ownerIds)) continue;
    unusable.push({ ...ref, reason: (await existsForAnyone(ref.type, ref.id)) ? 'not_owned' : 'not_found' });
  }
  const detail = unusable.length
    ? ` ${unusable.slice(0, 20).map(({ field, type, id, reason }) => logFields({ field, type, id: OBJECT_ID_RE.test(id) ? id : '(형식 아님)', reason })).join(' | ')}`
    : '';
  console.log(`[attachmentOwnership] ${val(label)}: asked=${val(refs.length)} unusable=${val(unusable.length)}${val(detail)}`);
  return unusable;
}

/**
 * 대기열에 넣는 작업이 들고 갈 허용 소유자 — 워커가 읽기 직전에 이 범위로 다시 확인한다.
 * 호출하는 쪽이 정해 주지 않으면 작업 주인 한 사람이다 (넓히는 쪽은 호출자가 명시한다).
 * @returns {'any'|string[]}
 */
function resolveAttachmentOwners(given, userId) {
  if (given === ANY_OWNER) return ANY_OWNER;
  const ids = (Array.isArray(given) ? given : []).filter(Boolean).map(String).filter((id) => OBJECT_ID_RE.test(id));
  return ids.length > 0 ? [...new Set(ids)] : [String(userId)];
}

/**
 * 파일을 읽기 직전의 조회 — 허용된 소유자의 미디어일 때만 문서를 준다. 아니면 null (없는 것과 같은 결과).
 * 워커 · 사전 검사 · 확인이 모두 이 함수로만 첨부 문서를 찾는다.
 * @param {'image'|'video'|'audio'} type
 * @param {string} id
 * @param {'any'|string[]} ownerIds
 */
async function loadAttachmentDoc(type, id, ownerIds) {
  if (!ATTACHMENT_FIELD_TYPES.includes(type) || !OBJECT_ID_RE.test(String(id || ''))) return null;
  let ownerFilter = {};
  if (ownerIds !== ANY_OWNER) {
    const owners = (Array.isArray(ownerIds) ? ownerIds : []).filter(Boolean).map(String).filter((owner) => OBJECT_ID_RE.test(owner));
    if (owners.length === 0) return null;
    ownerFilter = { userId: { $in: owners } };
  }
  for (const Model of [UPLOADED_MEDIA_MODELS_BY_TYPE[type], GENERATED_MEDIA_MODELS_BY_TYPE[type]]) {
    const doc = await Model.findOne({ _id: String(id), ...ownerFilter });
    if (doc) return doc;
  }
  return null;
}

/**
 * 보낸 입력과 저장될 입력에서 읽히는 첨부가 서로 다른 것들 — 같으면 [].
 *
 * 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀔 수 있다. 워커는 대기열에 넣은 값을, 재시도는 저장된 값을 읽으므로
 * 스키마가 꼴을 바꾸는 입력은 받지 않는다 — **준 두 값에서 읽히는 첨부가 같아야 한다.**
 * 견주는 것은 호출자가 준 두 값뿐이다: 대기열의 JSON 과 다시 읽어 온 문서까지 본뜨지 않는다. 그 값들이 같다는 보장이 아니고,
 * 소유는 이 견줌이 아니라 읽는 자리의 조회(loadAttachmentDoc)가 지킨다.
 * 꼴마다 "이 꼴은 이렇게 저장된다"를 흉내 내지 않는다 — 호출자가 실제 스키마로 바꿔 본 값(storedInputData)을 주면 그것과 견준다.
 * **읽히는 그대로 견준다**: 읽는 쪽 · 칸 · 종류마다 id 가 순서와 개수까지 같아야 한다. 모음으로 줄여 견주지 않는다 —
 * 같은 첨부가 다른 자리에서 한 번 더 읽히는 것도 다른 것이다. id 의 대소문자만 가리지 않는다 (저장하면 소문자가 된다).
 * 소유가 아니라 꼴의 문제라 허용 소유자와 무관하다 (관리자가 넣는 작업에도 적용한다).
 * @param {{ workboard: Object, inputData: Object, storedInputData: Object, label?: string }} args
 * @returns {Array<{ reader, field, label, type, id, side: 'sent'|'stored' }>} 다르게 읽히는 자리의 첨부들 (양쪽 것 모두)
 */
function findStoredAttachmentMismatch({ workboard, inputData, storedInputData, label = 'stored-shape' }) {
  const sent = collectAttachmentRefs(workboard, inputData || {});
  const stored = collectAttachmentRefs(workboard, storedInputData || {});
  // 읽는 자리(읽는 쪽 · 칸 · 종류)마다 읽히는 id 를 순서대로
  const placeOf = (ref) => [ref.reader, ref.field, ref.type].join('\u0000');
  const byPlace = (refs) => refs.reduce((places, ref) => places.set(placeOf(ref), [...(places.get(placeOf(ref)) || []), ref]), new Map());
  const sentPlaces = byPlace(sent);
  const storedPlaces = byPlace(stored);
  const differing = [];
  for (const place of new Set([...sentPlaces.keys(), ...storedPlaces.keys()])) {
    const a = sentPlaces.get(place) || [];
    const b = storedPlaces.get(place) || [];
    if (a.length === b.length && a.every((ref, index) => ref.id.toLowerCase() === b[index].id.toLowerCase())) continue;
    differing.push(...a.map((ref) => ({ ...ref, side: 'sent' })), ...b.map((ref) => ({ ...ref, side: 'stored' })));
  }
  const detail = differing.length > 0
    ? ` ${differing.slice(0, 20).map(({ reader, field, type, side }) => logFields({ reader, field, type, side })).join(' | ')}`
    : '';
  console.log(`[attachmentOwnership] ${val(label)}: sent=${val(sent.length)} stored=${val(stored.length)} differ=${val(differing.length)}${val(detail)}`);
  return differing;
}

/**
 * 참조 이미지에 "이 작업이 참조함"을 적는다 — 업로드 이미지를 지울 때 쓰는 중인지 보는 기록이다.
 * **확인 · 워커와 같은 조회(loadAttachmentDoc)가 준 그 문서에만** 적는다 — 고칠 문서를 id 로 따로 고르지 않는다.
 * 참조 기록은 업로드 이미지에만 둔다 — 조회가 준 문서가 생성 이미지면 적지 않는다.
 * @param {{ inputData: Object, ownerIds: 'any'|Array, jobId: unknown }} args
 * @returns {Promise<number>} 기록을 적은 횟수
 */
async function recordReferenceImages({ inputData, ownerIds, jobId }) {
  const UploadedImage = UPLOADED_MEDIA_MODELS_BY_TYPE.image;
  const ids = referenceImageIdsOf(inputData);
  let recorded = 0;
  for (const id of ids) {
    const doc = await loadAttachmentDoc('image', id, ownerIds);
    if (!doc || doc.constructor !== UploadedImage) continue;
    await UploadedImage.updateOne({ _id: doc._id }, { $push: { referencedBy: { jobId } }, $set: { isReferenced: true } });
    recorded += 1;
  }
  console.log(`[attachmentOwnership] reference-marks: asked=${val(ids.length)} recorded=${val(recorded)}`);
  return recorded;
}

/**
 * 작업을 지울 때 그 작업이 적어 둔 참조 기록을 거둔다 — **이 작업의 기록이 적힌 문서에만** 손댄다.
 * id 는 저장된 입력에서 같은 함수로 꺼내고, 조건에 이 작업의 기록(referencedBy.jobId)을 건다. 기록이 없는 문서는 누구 것이든 고치지 않는다.
 * 표시(isReferenced)는 읽고 다시 쓰지 않고, 남은 기록이 없다는 조건으로 내린다.
 * 실패하면 던진다 — 호출자(작업 삭제)가 기록을 남긴 채 작업만 지우지 않게.
 * @param {{ _id: unknown, inputData?: Object }} job
 * @returns {Promise<number>} 기록을 거둔 문서 수
 */
async function releaseReferenceImages(job) {
  const UploadedImage = UPLOADED_MEDIA_MODELS_BY_TYPE.image;
  const ids = [...new Set(referenceImageIdsOf(job?.inputData).filter((id) => OBJECT_ID_RE.test(id)))];
  let released = 0;
  for (const id of ids) {
    const pulled = await UploadedImage.updateOne({ _id: id, 'referencedBy.jobId': job._id }, { $pull: { referencedBy: { jobId: job._id } } });
    if (!pulled?.modifiedCount) continue;
    released += 1;
    await UploadedImage.updateOne({ _id: id, referencedBy: { $size: 0 } }, { $set: { isReferenced: false } });
  }
  console.log(`[attachmentOwnership] reference-marks-release: asked=${val(ids.length)} released=${val(released)}`);
  return released;
}

/** 사용자에게 보일 메시지 — 사유는 싣지 않는다 */
function describeUnusableAttachments(unusable) {
  const labels = [...new Set(unusable.map((u) => u.label))];
  return `쓸 수 없는 첨부가 있습니다: ${labels.join(', ')}`;
}

/**
 * 쓸 수 없는 첨부가 있어 작업을 받지 않았다 — 대기열에 넣는 자리(addImageGenerationJob)가 던진다.
 * 요청을 고치면 되는 검증 실패다(400). 호출자는 이 종류로 알아보고 검증 실패로 다룬다 (상태 값이나 문구로 가려내지 않는다)
 */
class AttachmentRefusedError extends Error {
  constructor(unusable) {
    super(describeUnusableAttachments(unusable));
    this.name = 'AttachmentRefusedError';
    this.status = 400;
    // 호출자가 문구를 다시 만들 수 있게 칸만 들고 간다 — id 와 사유는 싣지 않는다 (서버 로그에만 남는다)
    this.unusable = unusable.map(({ field, label, type }) => ({ field, label, type }));
  }
}

module.exports = {
  ANY_OWNER,
  attachmentIdOf,
  attachmentEntriesOf,
  attachmentIdsOf,
  referenceImageIdsOf,
  collectAttachmentRefs,
  findUnusableAttachments,
  findStoredAttachmentMismatch,
  resolveAttachmentOwners,
  loadAttachmentDoc,
  recordReferenceImages,
  releaseReferenceImages,
  describeUnusableAttachments,
  AttachmentRefusedError,
};
