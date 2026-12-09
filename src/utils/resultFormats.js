/**
 * 결과 파일의 형식 (#1460).
 *
 * 모델 서버가 돌려준 결과물은 이 표에 있는 형식일 때만 저장하고, **저장하는 파일의 확장자는 이 표에서만 고른다.**
 * 모델 서버가 알려 준 파일 이름은 저장하는 파일의 이름으로도, 확장자로도 쓰지 않는다 — 밖에서 온 글이 저장 경로에 들어가지 않는다.
 * 파일 주소(`/api/files/…`)는 이 표의 확장자가 아닌 파일을 브라우저가 문서로 열지 않게 내려받기로 답한다 (routes/files.js).
 */
const MIME_TO_EXTENSION = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg', // GPT Image 2.6 SVG 출력 (#1132)
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'image/apng': 'apng',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv',
  // 오디오 (#805) — SaveAudioAdvanced 는 flac / mp3 / opus 를 낸다
  'audio/flac': 'flac',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
});

// 형식이 적혀 있지 않은 결과물에 쓰는 확장자 — 종류마다 하나
const DEFAULT_EXTENSION = Object.freeze({ image: 'png', video: 'mp4', audio: 'flac' });

/**
 * 형식(MIME) → 확장자. 표에 없는 형식은 null (글이 아닌 값 · 객체의 내장 속성 이름도 null).
 * 형식 글은 같은 뜻의 다른 표기를 함께 읽는다: 대소문자를 가리지 않고, 뒤에 붙은 매개변수(`; charset=…`)와 앞뒤 공백을 뗀다
 */
function extensionOfMime(mimeType) {
  if (typeof mimeType !== 'string') return null;
  const name = mimeType.split(';')[0].trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(MIME_TO_EXTENSION, name) ? MIME_TO_EXTENSION[name] : null;
}

/**
 * 결과물을 저장할 확장자.
 * - 형식이 적혀 있으면 표에서 고른다. 표에 없는 형식이면 null — 그 결과물은 저장하지 않는다
 * - 형식이 적혀 있지 않으면(없다 · null · 빈 글) 그 종류의 기본 확장자
 * @param {unknown} mimeType 처리기가 결과물에 적은 형식
 * @param {'image'|'video'|'audio'} mediaType 저장하는 종류
 * @returns {string|null}
 */
function resultExtension(mimeType, mediaType) {
  if (mimeType === undefined || mimeType === null || mimeType === '') {
    return typeof mediaType === 'string' && Object.prototype.hasOwnProperty.call(DEFAULT_EXTENSION, mediaType) ? DEFAULT_EXTENSION[mediaType] : DEFAULT_EXTENSION.image;
  }
  return extensionOfMime(mimeType);
}

// 브라우저가 그 자리에서 열어도 되는 확장자 — 표의 확장자와, 같은 형식의 다른 표기
const INLINE_EXTENSIONS = Object.freeze(new Set([...Object.values(MIME_TO_EXTENSION), 'jpeg']));

/** 그 파일 이름의 확장자가 브라우저가 그 자리에서 열어도 되는 것인가 */
function opensInline(filename) {
  const match = /\.([A-Za-z0-9]+)$/.exec(String(filename || ''));
  return !!match && INLINE_EXTENSIONS.has(match[1].toLowerCase());
}

module.exports = { MIME_TO_EXTENSION, DEFAULT_EXTENSION, extensionOfMime, resultExtension, opensInline };
