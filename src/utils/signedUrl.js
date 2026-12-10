const crypto = require('crypto');
const path = require('path');

const jwtSecret = process.env.JWT_SECRET;

if (!jwtSecret) {
  throw new Error('JWT_SECRET environment variable is required');
}

const SECRET = jwtSecret;
const DEFAULT_EXPIRY = parseInt(process.env.SIGNED_URL_EXPIRY, 10) || 3600; // 1 hour
const ROUND_SECONDS = parseInt(process.env.SIGNED_URL_ROUND_SECONDS, 10) || 1440; // 24 min

/**
 * Generate HMAC-SHA256 signature for a file path + expiry.
 */
function createSignature(filePath, expires) {
  return crypto
    .createHmac('sha256', SECRET)
    .update(`${filePath}:${expires}`)
    .digest('hex');
}

// 받은 서명의 형식: 16진수 64자 (HMAC-SHA256 을 16진수로 적은 글)
const SIGNATURE_SHAPE = /^[0-9a-f]{64}$/i;
// 받은 만료 시각의 형식: 숫자만으로 된 글 (초 단위 시각 — 발급하는 쪽이 정수를 글로 적은 것)
const EXPIRES_SHAPE = /^[0-9]+$/;

/** 받은 만료 시각이 읽을 수 있는 값인가 — 숫자만으로 된 글이거나 0 이상의 정수다. 그 밖의 값(목록 · 객체 등)은 수로도 글로도 바꾸지 않는다 */
function readableExpires(expires) {
  if (typeof expires === 'string') return EXPIRES_SHAPE.test(expires);
  return Number.isSafeInteger(expires) && expires >= 0;
}

/**
 * 받은 서명이 기대한 서명과 같은가.
 * 받은 값은 요청이 적어 보낸 것이라 글이 아닐 수도(목록 · 객체), 16진수가 아닐 수도 있다.
 * **형식을 먼저 보고**, 형식이 맞는 값만 바이트로 바꿔 견준다 — `crypto.timingSafeEqual` 은 두 값의 길이가 다르면 예외를 던진다.
 * 미디어 주소와 백업 주소의 확인이 둘 다 이 함수 하나로 견준다. 만료 시각도 같은 까닭으로 형식부터 본다 (`readableExpires`)
 */
function sameSignature(expected, given) {
  if (typeof given !== 'string' || !SIGNATURE_SHAPE.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

/**
 * Convert an /uploads/... path to a signed /api/files/... URL.
 *
 * @param {string} uploadPath - e.g. '/uploads/generated/uuid.png'
 * @param {number} [expirySeconds] - seconds until expiry (default: SIGNED_URL_EXPIRY or 3600)
 * @returns {string} e.g. '/api/files/generated/uuid.png?expires=1700000000&sig=abc123'
 */
function generateSignedUrl(uploadPath, expirySeconds = DEFAULT_EXPIRY) {
  // Strip '/uploads' prefix and normalize to prevent signing inconsistencies
  const filePath = path.normalize(uploadPath.replace(/^\/uploads/, ''));
  // 만료 시간을 라운딩하여 동일 구간 내에서는 같은 URL 생성
  // → 빈번한 API refetch 시에도 URL이 바뀌지 않아 <video>/<img> 재로드 방지
  const now = Math.floor(Date.now() / 1000);
  const expires = Math.ceil((now + expirySeconds) / ROUND_SECONDS) * ROUND_SECONDS;
  const sig = createSignature(filePath, expires);
  return `/api/files${filePath}?expires=${expires}&sig=${sig}`;
}

/**
 * Verify a signed URL's signature and expiry.
 *
 * @param {string} filePath - e.g. '/generated/uuid.png' (without /uploads or /api/files prefix)
 * @param {string|number} expires - Unix timestamp (seconds)
 * @param {string} signature - hex HMAC signature
 * @returns {{ valid: boolean, expired: boolean }}
 */
function verifySignature(filePath, expires, signature) {
  if (!readableExpires(expires)) return { valid: false, expired: false };
  const now = Math.floor(Date.now() / 1000);
  if (now > Number(expires)) {
    return { valid: false, expired: true };
  }
  return { valid: sameSignature(createSignature(filePath, expires), signature), expired: false };
}

// 백업 ZIP 은 같은 /api/files 아래지만 서명 키가 다르다 (createBackupSignature) — 되돌리기 대상에서 뺀다.
const BACKUP_URL_PREFIX = '/api/files/backup/';

// 미디어 파일의 서명 주소 꼴인가 (`/api/files/…` — 백업 주소는 아니다)
function isMediaFileUrl(value) {
  return value.startsWith('/api/files/') && !value.startsWith(BACKUP_URL_PREFIX);
}

/**
 * 저장 직전에 서명 주소를 /uploads/... 경로로 되돌린다 (#966).
 * 부르는 자리가 저장하는 값에, 화면이 들고 있다가 다시 보낸 서명 주소를 그대로 적지 않으려는 것이다. 응답의 서명은 미디어 문서의
 * 주소 칸에서 새로 만든다 (utils/mediaAddress.js) — 여기서 되돌려 저장한 사본은 저장된 글 그대로 응답에 실린다.
 *
 * 글은 `/api/files/<경로>` 로 시작하면 되돌린다 (백업 주소는 그대로 둔다 — 바꾸는 식은 아래 `reverseSignedUrl`).
 * 목록과 일반 객체(원형이 `Object.prototype` 이거나 없는 객체)는 안으로 들어가 새 목록 · 새 객체로 돌려준다.
 * 그 밖의 값(수 · 참거짓 · Date · ObjectId 등)은 받은 그대로 돌려준다.
 * 이 이름이 적힌 파일과 파일마다 쓰는 자리의 수는 mediaAddressGuard.test.js 가 적어 둔다
 */
function reverseUploadUrls(obj) {
  if (obj === null || obj === undefined) return obj;

  if (typeof obj === 'string') {
    return isMediaFileUrl(obj) ? reverseSignedUrl(obj) : obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(reverseUploadUrls);
  }

  if (typeof obj === 'object') {
    // 일반 객체인가는 원형으로 본다 — 객체의 `constructor` 칸은 요청이 적어 보낼 수 있는 값이다
    const proto = Object.getPrototypeOf(obj);
    if (proto !== Object.prototype && proto !== null) {
      return obj;
    }
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      result[key] = reverseUploadUrls(value);
    }
    return result;
  }

  return obj;
}

/**
 * Reverse a signed URL back to the original /uploads/... path.
 * If the URL is not a signed URL, return as-is.
 *
 * @param {string} url
 * @returns {string}
 */
function reverseSignedUrl(url) {
  if (!url || typeof url !== 'string') return url;

  // Match /api/files/... pattern (with or without query params)
  const match = url.match(/^\/api\/files(\/[^?]+)/);
  if (match) {
    return `/uploads${match[1]}`;
  }

  return url;
}

// 백업 ZIP 다운로드용 signed URL — uploads 의 path-based 서명과 분리.
// 백업은 /uploads 외부 (BACKUP_PATH) 에 저장되므로 별도 namespace 사용.
// 키 입력은 backup ID (Mongo ObjectId 문자열) + expires.

function createBackupSignature(backupId, expires) {
  return crypto
    .createHmac('sha256', SECRET)
    .update(`backup:${backupId}:${expires}`)
    .digest('hex');
}

function generateBackupSignedUrl(backupId, expirySeconds = DEFAULT_EXPIRY) {
  const now = Math.floor(Date.now() / 1000);
  const expires = now + expirySeconds;
  const sig = createBackupSignature(backupId, expires);
  // /api/files/* 는 글로벌 JWT 미들웨어 우회 — 서명이 곧 인증
  return `/api/files/backup/${backupId}?expires=${expires}&sig=${sig}`;
}

function verifyBackupSignature(backupId, expires, signature) {
  if (!readableExpires(expires)) return { valid: false, expired: false };
  const now = Math.floor(Date.now() / 1000);
  if (now > Number(expires)) {
    return { valid: false, expired: true };
  }
  return { valid: sameSignature(createBackupSignature(backupId, expires), signature), expired: false };
}

module.exports = {
  generateSignedUrl,
  verifySignature,
  reverseSignedUrl,
  reverseUploadUrls,
  generateBackupSignedUrl,
  verifyBackupSignature,
};
