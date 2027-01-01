// 접근 로그에 남기는 주소 표기 (#1402).
//
// 요청 주소를 그대로 남기면 주소에 든 자격 증명이 로그에 평문으로 남는다:
//   - 비밀번호 재설정 토큰 (/auth/verify-reset-token/<토큰>, 화면 주소 /reset-password/<토큰> 은 Referer 로 온다)
//   - 파일 · 백업 다운로드의 서명 (?expires=…&sig=…) — 이 서명만으로 내려받을 수 있다
// 어느 경로를 불렀는지는 남기고, 값은 남기지 않는다.

/** 이만큼 긴 불투명 문자열(16진수 · base64url)은 식별자가 아니라 토큰으로 본다. ObjectId(24자) · UUID(36자, 줄표 포함)는 남긴다 */
const TOKEN_LIKE = /^[A-Za-z0-9_-]{40,}$/;
const MASK = '<가림>';

const maskSegment = (segment) => {
  let plain = segment;
  try { plain = decodeURIComponent(segment); } catch { /* 풀리지 않는 조각은 적힌 그대로 본다 */ }
  return TOKEN_LIKE.test(plain) ? MASK : segment;
};

/**
 * 주소에서 쿼리의 값과 토큰처럼 보이는 경로 조각을 가린다. 쿼리는 이름만 남긴다 (`?expires&sig`).
 * 절대 주소(Referer)는 출처(프로토콜 · 호스트)를 남기고 사용자 정보는 뺀다.
 * @param {string} url
 * @returns {string}
 */
function safeUrl(url) {
  if (typeof url !== 'string' || !url) return '-';
  let origin = '';
  let rest = url;
  const absolute = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)(.*)$/i.exec(url);
  if (absolute) {
    const host = absolute[2].includes('@') ? absolute[2].slice(absolute[2].lastIndexOf('@') + 1) : absolute[2];
    origin = `${absolute[1]}//${host}`;
    rest = absolute[3] || '/';
  }
  const hashAt = rest.indexOf('#');
  if (hashAt >= 0) rest = rest.slice(0, hashAt); // 조각(#…)에는 토큰이 실린다 (OAuth 콜백) — 통째로 뺀다
  const queryAt = rest.indexOf('?');
  const path = queryAt >= 0 ? rest.slice(0, queryAt) : rest;
  const query = queryAt >= 0 ? rest.slice(queryAt + 1) : '';
  const names = query.split('&').map((pair) => pair.split('=')[0]).filter(Boolean).map(maskSegment);
  const safePath = path.split('/').map(maskSegment).join('/');
  return `${origin}${safePath}${names.length ? `?${names.join('&')}` : ''}`;
}

/** morgan 의 'combined' 와 같은 줄에서 주소 두 곳(:url · :referrer)만 가린 형식 */
const ACCESS_LOG_FORMAT = ':remote-addr - :remote-user [:date[clf]] ":method :safe-url HTTP/:http-version" :status :res[content-length] ":safe-referrer" ":user-agent"';

/** morgan 에 가린 주소 토큰을 등록하고 형식을 돌려준다 */
function accessLogFormat(morgan) {
  morgan.token('safe-url', (req) => safeUrl(req.originalUrl || req.url));
  morgan.token('safe-referrer', (req) => safeUrl(req.headers.referer || req.headers.referrer || ''));
  return ACCESS_LOG_FORMAT;
}

module.exports = { safeUrl, accessLogFormat, ACCESS_LOG_FORMAT };
