// 저장된 첨부를 그릴 때는 그 미디어를 id 로 다시 읽는다 (#1419).
//
// 작업 입력 · 대화 메시지에는 첨부한 미디어의 id 와 그때의 주소가 함께 적혀 있다. 그 주소는 그리는 데 쓰지 않는다 —
// 화면이 그리는 주소는 서버가 지금 읽어 준 미디어 문서의 것이다 (GET /api/images/attachments).
// 예외: 채팅 화면이 보낸 직후, 첫 답이 오기 전에 그리는 미리보기 (hooks/useAttachedMedia.js 의 primeAttachedMedia, #1483).
// 그 조회는 생성 요청이 첨부의 주인을 확인하는 것과 같은 범위에서 찾는다 — 폼에 되살린 첨부는 그 범위에서 찾은 것이다.
import { imageAPI } from '../services/api';
import { ATTACHMENT_FIELD_TYPES } from '../templates/capabilities';

/** 서버가 한 번에 받는 id 수 (src/services/mediaById.js 의 LOOKUP_LIMIT) */
export const LOOKUP_LIMIT = 50;

// 값에서 id 를 찾는 칸 — 앞에서부터. 서버가 읽는 것과 같다 (src/services/attachmentOwnership.js 의 ID_KEYS_BY_TYPE).
// 두 쪽이 같은 사례 표를 읽는다: src/tests/fixtures/attachmentIdCases.json
const ID_KEYS_BY_TYPE = {
  image: ['imageId', '_id', 'id'],
  video: ['videoId', 'imageId', '_id', 'id'],
  audio: ['audioId', 'imageId', '_id', 'id'],
};

// 폼의 첨부 칸이 쓰는 값의 꼴 — [id 를 적는 칸, 미디어 문서를 적는 칸]
const ENTRY_KEYS = {
  image: ['imageId', 'image'],
  video: ['videoId', 'video'],
  audio: ['audioId', 'audio'],
};

const MEDIA_ID = /^[a-f0-9]{24}$/i;

/** 첨부를 받는 종류의 칸인가 (image · video · audio) */
export const isAttachmentType = (type) => ATTACHMENT_FIELD_TYPES.includes(type);

/**
 * 첨부 값 하나에서 미디어 id. 글이면 그 글, 객체면 정해 둔 칸의 값. 그 밖은 null.
 * @param {unknown} entry
 * @param {string} type 칸의 종류
 * @returns {string|null}
 */
export function attachmentIdOf(entry, type) {
  if (entry === null || entry === undefined) return null;
  if (typeof entry === 'string') return entry === '' ? null : entry;
  if (typeof entry !== 'object' || Array.isArray(entry)) return null;
  for (const key of ID_KEYS_BY_TYPE[type] || []) {
    const id = idText(entry[key]);
    if (id) return id;
  }
  return null;
}

// 칸에 든 값을 id 글로 — 빈 값은 null. 글로 바꾸면 비는 값(빈 목록 등)은 다음 칸으로 넘어간다 (서버의 것과 같은 식이다)
function idText(value) {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

/**
 * 칸에 저장된 값(하나 또는 목록)에 적힌 미디어 id 들 — 적힌 순서대로.
 * @returns {string[]}
 */
export function storedAttachmentIds(raw, type) {
  const entries = Array.isArray(raw) ? raw : (raw ? [raw] : []);
  return entries.map((entry) => attachmentIdOf(entry, type)).filter(Boolean);
}

/**
 * id 로 미디어를 찾는다. 돌아오는 것은 서버가 내 범위에서 찾은 미디어다 — 내가 올렸거나 만든 것 (관리자에게는 소유자를 가리지 않는다).
 * 찾지 못한 id 는 결과에 없다. 요청이 실패하면 던진다 (찾지 못한 것과 다르다).
 * @param {'image'|'video'|'audio'} type
 * @param {string[]} ids
 * @returns {Promise<Map<string, object>>} id(소문자) → 미디어 문서 (_id · url · thumbnailUrl · originalName · mimeType · metadata)
 */
export async function lookupAttachedMedia(type, ids) {
  const wanted = [...new Set((ids || []).map(String).filter((id) => MEDIA_ID.test(id)).map((id) => id.toLowerCase()))];
  const found = new Map();
  for (let start = 0; start < wanted.length; start += LOOKUP_LIMIT) {
    const response = await imageAPI.getAttachments(type, wanted.slice(start, start + LOOKUP_LIMIT));
    for (const item of response.data?.data?.items || []) found.set(String(item._id).toLowerCase(), item);
  }
  return found;
}

/**
 * 찾아 온 문서로 첨부 칸의 값을 만든다 — 적힌 순서대로, 찾지 못한 id 는 뺀다.
 * @param {'image'|'video'|'audio'} type
 * @param {string[]} ids
 * @param {Map<string, object>} found lookupAttachedMedia 의 결과
 */
export function attachmentEntries(type, ids, found) {
  const [idKey, docKey] = ENTRY_KEYS[type];
  return (ids || [])
    .map((id) => found.get(String(id).toLowerCase()))
    .filter(Boolean)
    .map((doc) => ({ [idKey]: doc._id, [docKey]: doc }));
}

/**
 * 계속하기에서 첨부를 다 옮기지 못했을 때 띄울 알림 — 다 옮겼으면 null.
 * 조회가 실패한 것과 찾지 못한 것은 다른 말로 알린다: 앞의 것은 다시 해 보면 될 수 있고, 뒤의 것은 그 미디어가 지금 내 것에 없다.
 * @param {{ failed: boolean, missing?: number }} result failed 는 조회 요청이 실패했는가, missing 은 찾지 못해 뺀 첨부의 수
 * @returns {string|null}
 */
export function attachmentRestoreNotice({ failed, missing = 0 }) {
  if (failed) return '이전 작업의 첨부를 불러오지 못했습니다. 첨부는 다시 골라 주세요.';
  if (missing > 0) return `이전 작업의 첨부 ${missing}개는 찾지 못해 옮기지 않았습니다. 필요하면 다시 골라 주세요.`;
  return null;
}

/**
 * 저장된 입력의 첨부를 지금 읽은 문서로 되살린다 (계속하기).
 * @param {Record<string, { type: 'image'|'video'|'audio', ids: string[] }>} stored 칸 이름 → 종류와 적힌 id (continueJob 의 storedAttachments)
 * @returns {Promise<{ values: Record<string, object[]>, missing: number }>}
 *   values 는 칸마다 폼에 넣을 값(찾은 것이 하나도 없는 칸은 없다), missing 은 찾지 못해 뺀 첨부의 수
 */
export async function restoreStoredAttachments(stored) {
  const idsByType = {};
  Object.values(stored || {}).forEach(({ type, ids }) => {
    idsByType[type] = [...(idsByType[type] || []), ...ids];
  });
  const foundByType = {};
  for (const [type, ids] of Object.entries(idsByType)) {
    foundByType[type] = await lookupAttachedMedia(type, ids);
  }
  const values = {};
  let missing = 0;
  Object.entries(stored || {}).forEach(([name, { type, ids }]) => {
    const entries = attachmentEntries(type, ids, foundByType[type]);
    missing += ids.length - entries.length;
    if (entries.length > 0) values[name] = entries;
  });
  return { values, missing };
}
