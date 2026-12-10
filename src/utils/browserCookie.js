// 서버가 브라우저에 두는 쿠키의 공통 규칙 (#1415 · #1417).
//
// - 스크립트가 읽지 못한다 (HttpOnly). Domain 은 주지 않는다 — 그 호스트에만 실린다.
// - https 로 서비스하는 설치본에서는 이름에 `__Host-` 를 붙인다: 그 이름은 같은 사이트의 다른 하위 도메인이
//   대신 심을 수 없고, https 로만 실린다. http 설치본(내부망)은 그 보호를 쓸 수 없다 — 문서에 적어 둔다.
// - https 인지는 설치하는 사람이 정한 공개 주소(FRONTEND_URL)로 판단한다. 들어온 요청의 스킴은 프록시 구성에
//   따라 달라져(바깥에서 TLS 를 끝내고 안쪽은 http) 믿을 수 없다.
// - 같은 이름의 쿠키가 둘 이상 실려 오면 읽지 않는다.

/** 이 설치본을 https 로 서비스하는가 */
function isSecureSite(env = process.env) {
  return /^https:\/\//i.test(String(env.FRONTEND_URL || '').trim());
}

/** 쿠키의 실제 이름 — https 에서는 `__Host-` 를 붙인다 */
const cookieName = (base) => (isSecureSite() ? `__Host-${base}` : base);

/**
 * 쿠키 속성. `__Host-` 이름은 Path=/ · Secure · Domain 없음이어야 브라우저가 받는다 —
 * http 설치본에서만 path 를 좁힐 수 있다.
 * @param {'lax'|'strict'} sameSite
 * @param {string} [httpPath] http 설치본에서 쓸 경로
 */
function cookieOptions(sameSite, httpPath = '/') {
  const secure = isSecureSite();
  return { httpOnly: true, sameSite, secure, path: secure ? '/' : httpPath };
}

/** Cookie 헤더에서 이름 하나를 읽는다. 없거나 같은 이름이 둘 이상이면 null */
function readCookie(req, name) {
  const header = req.headers && req.headers.cookie;
  if (typeof header !== 'string' || header.length > 16384) return null;
  const found = [];
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) found.push(part.slice(eq + 1).trim());
  }
  return found.length === 1 ? found[0] : null;
}

module.exports = { isSecureSite, cookieName, cookieOptions, readCookie };
