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
// 규칙이 어긋난 자리로 확인을 지나친 id 가 읽힌다 — 영상 칸에 `{ imageId: 남의 영상 }` 을 넣으면 확인은 "첨부 없음"으로 보고
// 워커는 그 id 의 파일을 읽어 보내던 것이 그 사례다 (#1422). 다른 파일에서 id 를 따로 꺼내지 않는다 (검사: attachmentRefsGuard.test.js).
//
// 읽는 쪽은 읽기 직전에 한 번 더 소유를 확인한다 (loadAttachmentDoc) — 확인과 읽기 사이에 다른 길로 들어온 입력이 있어도
// 남의 파일을 읽지 않는다.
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
    const value = entry[key];
    if (value === null || value === undefined || value === '') continue;
    return String(value);
  }
  return null;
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

/** 참조 이미지(inputData.referenceImages)의 id 들 */
function referenceImageIdsOf(inputData) {
  const list = Array.isArray(inputData?.referenceImages) ? inputData.referenceImages : [];
  return list.map((entry) => attachmentIdOf(entry, 'image')).filter(Boolean);
}

/**
 * 입력의 첨부 참조를 모은다.
 * @returns {Array<{ field: string, label: string, type: 'image'|'video'|'audio', id: string }>}
 */
function collectAttachmentRefs(workboard, inputData = {}) {
  const refs = [];
  for (const id of referenceImageIdsOf(inputData)) {
    refs.push({ field: 'referenceImages', label: '참조 이미지', type: 'image', id });
  }
  for (const field of workboard?.additionalInputFields || []) {
    if (!ATTACHMENT_FIELD_TYPES.includes(field.type)) continue;
    for (const id of attachmentIdsOf(inputData, field)) {
      refs.push({ field: field.name, label: field.label || field.name, type: field.type, id });
    }
  }
  return refs;
}

async function ownerOf(type, id) {
  for (const Model of [UPLOADED_MEDIA_MODELS_BY_TYPE[type], GENERATED_MEDIA_MODELS_BY_TYPE[type]]) {
    const doc = await Model.findById(id).select('userId').lean();
    if (doc) return doc.userId ? String(doc.userId) : null;
  }
  return null;
}

/**
 * 허용된 소유자 것이 아닌 첨부 참조.
 * @param {{ workboard: Object, inputData: Object, ownerIds: Array, label?: string }} args
 * @returns {Promise<Array<{ field, label, type, id, reason: 'invalid'|'not_found'|'not_owned' }>>} 없으면 []
 */
async function findUnusableAttachments({ workboard, inputData, ownerIds, label = 'attachments' }) {
  const refs = collectAttachmentRefs(workboard, inputData);
  const owners = new Set((ownerIds || []).filter(Boolean).map(String));
  const unusable = [];
  for (const ref of refs) {
    if (!OBJECT_ID_RE.test(ref.id)) {
      unusable.push({ ...ref, reason: 'invalid' });
      continue;
    }
    const owner = await ownerOf(ref.type, ref.id);
    if (!owner) unusable.push({ ...ref, reason: 'not_found' });
    else if (!owners.has(owner)) unusable.push({ ...ref, reason: 'not_owned' });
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
 * 워커는 이 함수로만 첨부 문서를 찾는다.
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

/** 사용자에게 보일 메시지 — 사유는 싣지 않는다 */
function describeUnusableAttachments(unusable) {
  const labels = [...new Set(unusable.map((u) => u.label))];
  return `쓸 수 없는 첨부가 있습니다: ${labels.join(', ')}`;
}

module.exports = {
  ANY_OWNER,
  attachmentIdOf,
  attachmentEntriesOf,
  attachmentIdsOf,
  referenceImageIdsOf,
  collectAttachmentRefs,
  findUnusableAttachments,
  resolveAttachmentOwners,
  loadAttachmentDoc,
  describeUnusableAttachments,
};
