const { ANY_OWNER, loadAttachmentDoc } = require('./attachmentOwnership');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { addressOf, forResponse } = require('../utils/mediaAddress');

// 다른 문서에 id 로 적힌 미디어를 응답에 싣는 한 곳 (#1419)
//
// 미디어의 주소는 그 미디어 문서에서 나간다. 다른 문서에 적히는 것은 미디어의 id 다 — 작업 입력의 첨부, 대화의 첨부,
// 프로젝트의 표지, 저장한 프롬프트의 대표 이미지. 그 미디어를 화면에 그릴 주소는 id 를 **소유자 범위로 푼 문서**에서 얻는다.
// 푸는 조회는 작업 첨부의 것 하나다 (loadAttachmentDoc) — 없는 id 와 범위 밖의 id 는 같은 결과다.
//
// 범위는 둘이다.
//   요청이 고른 id (attachableMedia)
//     요청한 사람이 올렸거나 만든 미디어 — 생성 요청이 첨부의 소유자를 확인하는 범위와 같다 (자기 것. 관리자는 가리지 않는다).
//     화면이 저장된 입력을 폼에 되살리거나 대화의 첨부를 그릴 때 이 조회로 미디어를 다시 읽는다 (GET /api/images/attachments).
//   문서에 걸어 둔 이미지 (pinChange · projectShown · promptDataShown)
//     걸어 둔 사람 한 사람의 이미지. 문서에 적는 것은 이미지의 id 와 종류다 (표지는 걸어 둔 사람도).
//     걸 수 있는 것은 거는 사람 자신의 이미지다 (관리자도 같다). 응답에 실을 때마다 걸어 둔 사람의 이미지로 다시 풀고,
//     풀린 것만 싣는다 — 응답의 주소는 그때 푼 문서의 것이다.

const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

// ── 요청이 고른 id ──

/** 한 번에 청할 수 있는 id 의 수 */
const LOOKUP_LIMIT = 50;

/** 조회 요청의 꼴이 틀렸다 — 라우트가 400 으로 답한다 */
class MediaLookupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MediaLookupError';
  }
}

/**
 * 조회 요청의 값을 읽는다 — 종류 하나(`type`)와, id 를 쉼표로 이은 글(`ids`).
 * 꼴이 틀린 요청은 던진다 — 원소 하나가 틀려도 요청 전체가 틀린 것이다.
 * @param {unknown} query
 * @returns {{ type: 'image'|'video'|'audio', ids: string[] }}
 */
function readLookup(query) {
  const { type, ids: text } = query && typeof query === 'object' ? query : {};
  if (!ATTACHMENT_FIELD_TYPES.includes(type)) {
    throw new MediaLookupError('type 은 image · video · audio 가운데 하나로 적어 주세요');
  }
  if (typeof text !== 'string' || text === '') {
    throw new MediaLookupError('ids 에 미디어 id 를 쉼표로 이어 적어 주세요');
  }
  const ids = text.split(',');
  if (ids.length > LOOKUP_LIMIT) {
    throw new MediaLookupError(`한 번에 ${LOOKUP_LIMIT}개까지 조회할 수 있습니다`);
  }
  if (!ids.every((id) => OBJECT_ID_RE.test(id))) {
    throw new MediaLookupError('ids 에 미디어 id 가 아닌 값이 있습니다');
  }
  return { type, ids: [...new Set(ids.map((id) => id.toLowerCase()))] };
}

/**
 * 요청이 고른 id 의 미디어 문서 — 요청한 사람의 소유자 범위에서 찾은 것만, 청한 순서로.
 * 풀리지 않는 id(없다 · 범위 밖이다)는 빠진다.
 * @param {{ _id: unknown, isAdmin?: boolean }} user
 * @param {{ type: 'image'|'video'|'audio', ids: string[] }} asked readLookup 이 읽은 값
 */
async function attachableMedia(user, { type, ids }) {
  // 생성 요청이 첨부를 확인하는 범위와 같은 식이다 (services/generationRequest.js)
  const owners = user.isAdmin ? ANY_OWNER : [user._id];
  const found = [];
  for (const id of ids) {
    const media = await loadAttachmentDoc(type, id, owners);
    if (media) found.push(media);
  }
  return found;
}

/** 조회 응답에 싣는 미디어의 칸 — 화면이 첨부를 그리는 데 읽는 것 */
const LOOKUP_FIELDS = Object.freeze(['_id', 'url', 'thumbnailUrl', 'originalName', 'mimeType', 'metadata']);

/**
 * 미디어 문서(들)를 조회 응답에 실을 꼴로 — 이름으로 적힌 칸만 고르고, 주소는 서명 주소다.
 */
function shownMedia(media) {
  if (Array.isArray(media)) return media.map(shownMedia);
  const whole = forResponse(() => media.toJSON());
  return Object.fromEntries(LOOKUP_FIELDS.filter((name) => whole[name] !== undefined).map((name) => [name, whole[name]]));
}

// ── 문서에 걸어 둔 이미지 ──

/** 프로젝트 표지가 이미지의 종류를 적는 말 (모델 이름 → 저장하는 값) */
const COVER_KINDS = Object.freeze({ UploadedImage: 'uploaded', GeneratedImage: 'generated' });
/** 저장한 프롬프트의 대표 이미지가 종류를 적는 말 — 모델 이름 그대로다 */
const REPRESENTATIVE_KINDS = Object.freeze({ UploadedImage: 'UploadedImage', GeneratedImage: 'GeneratedImage' });

const idOf = (value) => (value && typeof value === 'object' && value._id ? value._id : value);

/** 그 사람의 이미지(올린 것 · 만든 것)면 그 문서, 아니면 null */
const ownImage = (ownerId, imageId) => loadAttachmentDoc('image', imageId, [idOf(ownerId)]);

/**
 * 요청이 보낸 "걸 이미지" 값을 읽어 할 일을 돌려준다. 넷 가운데 하나다.
 *   { keep: true }    보내지 않았다 · 지금 걸린 것과 같은 id 다 — 걸린 값을 그대로 둔다 (걸린 이미지가 지워진 뒤에도 이름 고치기 같은 다른 수정이 된다)
 *   { clear: true }   null 을 보냈다
 *   { pin: { imageId, imageType } }   보낸 사람의 이미지다 — 이 값을 적는다
 *   { refused: true } 그 밖 — 객체가 아니다 · id 꼴이 아니다 · 없는 이미지다 · 보낸 사람의 이미지가 아니다 (네 경우의 답이 같다)
 * 요청의 값에서 읽는 것은 이미지의 id 하나다. 종류는 찾은 문서에서 정한다.
 * @param {object} args
 * @param {unknown} args.sent 요청 본문의 값
 * @param {{ imageId?: unknown }|null|undefined} args.stored 지금 문서에 적힌 값
 * @param {{ _id: unknown }} args.user 요청한 사람
 * @param {Record<string, string>} args.kinds COVER_KINDS 또는 REPRESENTATIVE_KINDS
 */
async function pinChange({ sent, stored, user, kinds }) {
  if (sent === undefined) return { keep: true };
  if (sent === null) return { clear: true };
  const imageId = typeof sent === 'object' && !Array.isArray(sent) && typeof sent.imageId === 'string' ? sent.imageId.toLowerCase() : '';
  if (!OBJECT_ID_RE.test(imageId)) return { refused: true };
  if (stored && stored.imageId && String(stored.imageId) === imageId) return { keep: true };
  const image = await ownImage(user._id, imageId);
  if (!image) return { refused: true };
  return { pin: { imageId: image._id, imageType: kinds[image.constructor.modelName] } };
}

// 저장된 값을 걸어 둔 사람의 이미지로 풀어, 응답에 실을 값으로 만든다. 풀리지 않으면 undefined
async function shownPin(stored, ownerId, kinds) {
  const imageId = stored ? stored.imageId : null;
  if (!imageId || !ownerId) return undefined;
  const image = await ownImage(ownerId, String(imageId));
  const url = addressOf(image);
  return url ? { imageId: image._id, imageType: kinds[image.constructor.modelName], url } : undefined;
}

/**
 * 프로젝트 문서(하나 또는 목록)를 응답에 실을 값으로 — 저장된 표지 칸을 빼고, 걸어 둔 사람의 이미지로 풀린 표지만 얹는다
 * (`{ imageId, imageType, url }`). 걸어 둔 사람이 적히지 않은 표지는 프로젝트 주인이 건 것으로 읽는다.
 */
async function projectShown(project) {
  if (Array.isArray(project)) return Promise.all(project.map((one) => projectShown(one)));
  const { coverImage: stored, ...rest } = project.toJSON();
  const cover = await shownPin(stored, stored && (stored.setBy || project.userId), COVER_KINDS);
  return cover ? { ...rest, coverImage: cover } : rest;
}

/**
 * 저장한 프롬프트 문서(하나 또는 목록)를 응답에 실을 값으로 — 저장된 대표 이미지 칸을 빼고, 풀린 것만 얹는다.
 * 저장한 프롬프트는 만든 사람만 읽는다. 대표 이미지는 그 사람(`ownerId`)의 이미지로 푼다.
 */
async function promptDataShown(ownerId, data) {
  if (Array.isArray(data)) return Promise.all(data.map((one) => promptDataShown(ownerId, one)));
  const { representativeImage: stored, ...rest } = data.toJSON();
  const image = await shownPin(stored, ownerId, REPRESENTATIVE_KINDS);
  return image ? { ...rest, representativeImage: image } : rest;
}

module.exports = {
  LOOKUP_LIMIT,
  LOOKUP_FIELDS,
  MediaLookupError,
  readLookup,
  attachableMedia,
  shownMedia,
  COVER_KINDS,
  REPRESENTATIVE_KINDS,
  pinChange,
  projectShown,
  promptDataShown,
};
