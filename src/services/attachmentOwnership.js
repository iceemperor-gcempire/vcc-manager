const { GENERATED_MEDIA_MODELS_BY_TYPE, UPLOADED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { logFields, val } = require('../utils/logError');

// 작업 입력의 첨부 참조를 다루는 한 곳 (#959 · #1422).
//
// 작업판 첨부 필드(이미지·영상·오디오)의 값은 미디어 id 로 들어오고, 큐는 그 id 로 파일을 읽어 밖(ComfyUI · 모델 서버)으로 보낸다.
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
// **없어진 입력도 여기서 가른다.** 작업 입력 최상위의 참조 이미지 칸은 v5 에서 없앴다 — 새 작업은 그 칸에 값을 갖지 않고, 이미지는
// 작업판의 이미지 칸으로만 받는다. 그 칸에 값이 실렸는지의 판정 · 안내 문구 · 오류 종류가 이 파일에 있고(carriesRetiredReferenceInput),
// 그 판정을 지나는 자리는 다섯이다 — 생성 요청 · 재시도 · 실행 루프의 생성 단계(파이프라인과 작업 절차가 함께 쓴다) · 대기열 입구 · 워커
// (attachmentRefsGuard.test.js 가 줄로 적어 둔다). 옛 작업이 그 칸으로 업로드 이미지에 적어 둔 "이 작업이 참조함" 기록은
// 작업을 지울 때 여기서 거둔다 (releaseReferenceImages) — 그 기록을 거두는 코드는 그것 하나다.
//
// **확인하는 첨부와 실행되는 첨부가 어긋나는 입력을 걸러 낸다.** 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀐다. 첨부 확인은 보낸 값에서 하고,
// 워커와 재시도는 저장된 작업 문서의 입력을 읽는다 (services/jobRun — 계속하기는 그 값을 받아 새 요청으로 보낸다).
// 그래서 보낸 값과 실제 스키마로 바꿔 본 값에서 읽히는 첨부가 다르면 받지 않는다 (findStoredAttachmentMismatch) — 꼴마다 규칙을 따로 두지 않는다.
// 견주는 것은 그 두 값이다 (그 함수의 설명). 어느 값에서 읽히든 허용 범위 밖의 미디어를 주지 않는 것은 읽는 자리의 조회다 (loadAttachmentDoc).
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

// 서버가 처리기에 넘기는 입력의 최상위에 덧붙이는 이름 — 작업 주인의 식별자다 (services/jobRun 의 storedInputOf).
// 요청이 보낸 값이 아니므로, 같은 이름의 첨부 칸이 있어도 최상위의 그 값은 첨부로 읽지 않는다 (#1427):
// 읽으면 비워 둔 칸이 워커에서만 "첨부가 적힌 칸"이 된다
const SERVER_ADDED_INPUT_KEYS = Object.freeze(['userId']);

/**
 * 입력에서 그 칸의 값들 — additionalParams 가 먼저, 비었으면 최상위 (서버가 덧붙이는 이름은 최상위에서 읽지 않는다). 하나만 와도 배열로 돌려준다.
 * 확인 · 사전 검사 · 워커가 모두 이 순서로 읽는다.
 */
function attachmentEntriesOf(inputData, fieldName) {
  const top = SERVER_ADDED_INPUT_KEYS.includes(fieldName) ? undefined : inputData?.[fieldName];
  const raw = inputData?.additionalParams?.[fieldName] || top;
  if (Array.isArray(raw)) return raw;
  return raw ? [raw] : [];
}

/** 그 칸에 첨부된 미디어 id 들 (순서대로, 첨부가 아닌 값은 뺀다) */
function attachmentIdsOf(inputData, field) {
  return attachmentEntriesOf(inputData, field.name)
    .map((entry) => attachmentIdOf(entry, field.type))
    .filter(Boolean);
}

// 없어진 입력의 칸 이름 — 작업 입력(inputData)의 최상위에 있던 참조 이미지 목록이다
const RETIRED_REFERENCE_KEY = 'referenceImages';

/**
 * 없어진 입력에 값이 실렸는가 (#1422, v5).
 * **받는 값은 셋이다 — 칸이 없다 · null · 빈 목록.** (옛 화면이 빈 목록을 보내고, 저장된 작업에는 빈 목록이 적혀 있다.)
 * 그 밖의 값은 모두 "값이 실렸다"로 본다 — 목록이 아닌 값도, 읽을 id 가 없는 목록도. 꼴마다 따로 가르지 않는다.
 * 값이 실린 입력은 조용히 빼지 않고 받지 않는다: 이미지를 넣었다고 여긴 작업이 이미지 없이 도는 일이 없게.
 * @param {Object} inputData 작업 입력 — 요청 본문 · 저장된 작업의 입력 · 워커가 받는 입력 어느 것이든
 * @returns {boolean}
 */
function carriesRetiredReferenceInput(inputData) {
  const value = inputData?.[RETIRED_REFERENCE_KEY];
  if (value === undefined || value === null) return false;
  return !(Array.isArray(value) && value.length === 0);
}

/**
 * 단계 입력(칸 이름 → 값)에 없어진 입력의 값이 실렸는가 — 실행 루프의 생성 단계가 본다 (파이프라인과 작업 절차가 함께 쓰는 루프다).
 * 단계 입력에서 그 이름의 값은, 판에 그 이름의 칸이 있으면 그 칸의 값이다 (칸 값으로 실행된다 — 칸의 종류는 가리지 않는다).
 * 그런 칸이 없는 판에서는 예전에 작업 입력의 최상위로 옮겨 실었다 — 이제 옮기지 않으므로 값이 있으면 받지 않는다.
 * 작업 절차는 단계 입력을 판의 칸으로 만들어 넘긴다 (utils/sequenceInputs) — 판에 그 이름의 칸이 없으면, 정의나 실행 기록에 그 이름으로 적힌 값은 그 입력에 실리지 않는다.
 * 화면의 파이프라인 편집기는 칸 목록이 배열로 실린 판의 단계에서 그 값을 폼에서 뺀다 (frontend/src/utils/retiredReferenceInput.js — 사례 표를 함께 읽고, 범위는 그 파일 머리말에 있다).
 */
function stepCarriesRetiredReferenceInput(workboard, stepInput) {
  const named = (workboard?.additionalInputFields || []).some((field) => field?.name === RETIRED_REFERENCE_KEY);
  return !named && carriesRetiredReferenceInput(stepInput);
}

// 받지 않을 때 돌려주는 안내 — 대신 쓸 자리를 알린다. 고정된 글이다: 받은 값도, 판의 칸 이름도 싣지 않는다
// (재시도 · 대기열에서는 누른 사람이 그 판에 접근할 수 있는지 판정하지 않은 채 이 글이 나간다).
// 읽는 자리가 여럿이라 자리마다 할 일을 한 문장씩 적는다: 옛 작업의 재시도(계속하기로) · 파이프라인 단계(정의에서 그 값을 지운다) · API 요청.
// 파이프라인의 편집 화면은 이미지 칸의 값을 미리 정해 두지 못한다 (앞 단계의 결과를 자동으로 넣는다) — 그래서 화면에서 할 일은 지우는 것이고,
// 단계에 정해 둘 이미지는 API 로 그 단계의 입력에 적는다. 편집 화면이 그 값을 빼는 범위는 frontend/src/utils/retiredReferenceInput.js 의 머리말에 있다 —
// 그래서 "열어 저장하면 지워진다"가 아니라 "알림이 뜨면"으로 적는다 (알림은 값을 뺀 단계에만 뜬다).
const RETIRED_REFERENCE_INPUT_GUIDE = '작업 입력의 referenceImages(참조 이미지)는 v5부터 받지 않습니다. 이미지는 작업판의 이미지 칸에 넣어 주세요. '
  + '이전 작업은 계속하기로 불러와 이미지를 다시 넣습니다. 파이프라인은 그 단계의 입력에 적힌 이 값을 지워야 합니다 — 편집 화면을 열 때 이 값을 불러오지 않았다는 알림이 뜨면, 저장하면 지워집니다. '
  + 'API 요청은 additionalParams 에 { "칸 이름": [{ "imageId": "…" }] } 로 보냅니다 (파이프라인 정의는 그 단계의 inputs 에 같은 꼴로). 칸 이름은 작업판 상세(GET /api/workboards/:id)의 additionalInputFields 에서 type 이 image 인 칸의 name 이고, 그 이름으로 보낸 이미지만 쓰입니다. 이미지 칸이 없는 작업판은 관리자가 칸을 추가해야 합니다.';

/**
 * 없어진 입력에 값이 실려 있어 작업을 받지 않았다 (또는 돌리지 않았다). 요청을 고치면 되는 검증 실패다(400).
 * 문구는 고정된 안내 하나다
 */
class RetiredInputError extends Error {
  constructor() {
    super(RETIRED_REFERENCE_INPUT_GUIDE);
    this.name = 'RetiredInputError';
    this.status = 400;
  }
}

/**
 * 옛 작업의 저장된 입력에서 참조 이미지의 id 들 — **저장되는 꼴 `{ imageId }` 만** 읽는다.
 * 작업 문서의 그 칸은 `{ imageId, method, strength }` 하위 문서 배열이다 (꼴마다의 저장 결과: attachmentReferenceCast.test.js).
 * 쓰는 곳은 참조 기록을 거두는 자리 하나다 — 실행에 쓸 id 를 여기서 읽지 않는다
 */
function referenceImageIdsOf(inputData) {
  const list = Array.isArray(inputData?.[RETIRED_REFERENCE_KEY]) ? inputData[RETIRED_REFERENCE_KEY] : [];
  return list
    .map((entry) => (entry && typeof entry === 'object' && !Array.isArray(entry) ? idText(entry.imageId) : null))
    .filter(Boolean);
}

/**
 * 입력의 첨부 참조를 모은다 — 읽는 쪽이 읽는 순서 그대로 (작업판 칸 순서대로. 같은 것이 두 번 읽히면 두 번 나온다).
 * 첨부는 작업판의 첨부 칸에서만 읽힌다.
 * @returns {Array<{ field: string, label: string, type: 'image'|'video'|'audio', id: string }>}
 */
function collectAttachmentRefs(workboard, inputData = {}) {
  const refs = [];
  for (const field of workboard?.additionalInputFields || []) {
    if (!ATTACHMENT_FIELD_TYPES.includes(field.type)) continue;
    for (const id of attachmentIdsOf(inputData, field)) {
      refs.push({ field: field.name, label: field.label || field.name, type: field.type, id });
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
 * 허용 소유자를 한 가지 꼴로 읽는다: 가리지 않는 범위(`'any'`)는 그대로, 목록은 식별자 꼴인 것만(겹치는 것은 하나로), 하나도 없으면
 * 둘째 인자로 받은 주인 한 사람 (넓히는 쪽은 호출자가 명시한다). 대기열 입구가 이 결과를 작업 문서의 실행 명세에 적고, 워커가 명세의 그 값을 이 함수로
 * 다시 읽는다 — 파일을 읽기 직전의 조회(loadAttachmentDoc)가 그 범위로 찾는다.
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
 * 보낸 입력과 스키마로 바꿔 본 입력에서 읽히는 첨부가 서로 다른 것들 — 같으면 [].
 *
 * 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀔 수 있다. 첨부 확인은 보낸 값에서 하고 워커 · 재시도는 저장된 값을 읽으므로
 * 스키마가 꼴을 바꿔 읽히는 첨부가 달라지는 입력은 받지 않는다 — **준 두 값에서 읽히는 첨부가 같아야 한다.**
 * 견주는 것은 호출자가 준 두 값이다: 받은 입력과, 그것을 실제 스키마로 바꿔 본 값. 저장 형식(BSON)을 지나 다시 읽어 온 문서는 여기서 만들지 않는다 —
 * 그 문서로 워커를 돌려 처리기가 받는 값에서 읽히는 첨부는 queueAttachmentOwners.test.js 가 꼴의 표로 본다.
 * 소유는 이 견줌이 아니라 읽는 자리의 조회(loadAttachmentDoc)가 지킨다.
 * 꼴마다 "이 꼴은 이렇게 저장된다"를 흉내 내지 않는다 — 호출자가 실제 스키마로 바꿔 본 값(storedInputData)을 주면 그것과 견준다.
 * **읽히는 그대로 견준다**: 칸 · 종류마다 id 가 순서와 개수까지 같아야 한다. 모음으로 줄여 견주지 않는다 —
 * 같은 첨부가 다른 자리에서 한 번 더 읽히는 것도 다른 것이다. id 의 대소문자만 가리지 않는다 (어느 쪽으로 적든 조회가 같은 문서를 찾는다).
 * 소유가 아니라 꼴의 문제라 허용 소유자와 무관하다 (관리자가 넣는 작업에도 적용한다).
 * @param {{ workboard: Object, inputData: Object, storedInputData: Object, label?: string }} args
 * @returns {Array<{ field, label, type, id, side: 'sent'|'stored' }>} 다르게 읽히는 자리의 첨부들 (양쪽 것 모두)
 */
function findStoredAttachmentMismatch({ workboard, inputData, storedInputData, label = 'stored-shape' }) {
  const sent = collectAttachmentRefs(workboard, inputData || {});
  const stored = collectAttachmentRefs(workboard, storedInputData || {});
  // 읽는 자리(칸 · 종류)마다 읽히는 id 를 순서대로
  const placeOf = (ref) => [ref.field, ref.type].join('\u0000');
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
    ? ` ${differing.slice(0, 20).map(({ field, type, side }) => logFields({ field, type, side })).join(' | ')}`
    : '';
  console.log(`[attachmentOwnership] ${val(label)}: sent=${val(sent.length)} stored=${val(stored.length)} differ=${val(differing.length)}${val(detail)}`);
  return differing;
}

/**
 * 작업을 지울 때 그 작업이 적어 둔 참조 기록을 거둔다 — **이 작업의 기록이 적힌 문서에만** 손댄다.
 * 기록("이 작업이 참조함")은 없어진 입력으로 참조 이미지를 넣은 옛 작업이 업로드 이미지에 적어 둔 것이다. 새 작업은 적지 않는다.
 * id 는 저장된 입력에서 꺼내고, 조건에 이 작업의 기록(referencedBy.jobId)을 건다. 기록이 없는 문서는 누구 것이든 고치지 않는다.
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

/**
 * 입력에 적힌 첨부를 읽지 못해 작업을 실패로 끝낸다 (#1427) — 워커가 파일을 읽는 자리에서 던진다.
 * 읽지 못한 까닭(문서가 없다 · 허용된 소유자의 것이 아니다 · 파일이 없다 · 읽다가 실패했다)은 문구에 싣지 않는다 — 서버 로그에만 남는다.
 * 문구에 적는 것은 어느 입력 항목인지(판의 칸 이름)뿐이다. 식별자는 적지 않는다
 */
class AttachmentUnreadableError extends Error {
  constructor(label) {
    super(`첨부한 파일을 읽지 못했습니다: ${label}. 파일이 지워졌거나 이 작업에서 쓸 수 없는 파일입니다. 다시 첨부해 주세요`);
    this.name = 'AttachmentUnreadableError';
    this.code = 'ATTACHMENT_UNREADABLE';
  }
}

/** 읽은 첨부를 모델 서버에 올리지 못해 작업을 실패로 끝낸다 (#1427). 올리다 난 오류의 문구는 싣지 않는다 — 서버 로그에만 남는다 */
class AttachmentUploadError extends Error {
  constructor(label) {
    super(`첨부한 파일을 모델 서버에 올리지 못했습니다: ${label}. 잠시 뒤 다시 시도해 주세요`);
    this.name = 'AttachmentUploadError';
    this.code = 'ATTACHMENT_UPLOAD_FAILED';
  }
}

module.exports = {
  ANY_OWNER,
  SERVER_ADDED_INPUT_KEYS,
  attachmentIdOf,
  attachmentEntriesOf,
  attachmentIdsOf,
  carriesRetiredReferenceInput,
  stepCarriesRetiredReferenceInput,
  RETIRED_REFERENCE_INPUT_GUIDE,
  RetiredInputError,
  referenceImageIdsOf,
  collectAttachmentRefs,
  findUnusableAttachments,
  findStoredAttachmentMismatch,
  resolveAttachmentOwners,
  loadAttachmentDoc,
  releaseReferenceImages,
  describeUnusableAttachments,
  AttachmentRefusedError,
  AttachmentUnreadableError,
  AttachmentUploadError,
};
