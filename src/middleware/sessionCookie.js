// 브라우저의 로그인 — 서버가 심고 서버만 읽는 쿠키 (#1417).
//
// 로그인 토큰은 응답 본문 · 주소로 내보내지 않는다. 화면의 스크립트는 토큰을 읽지도 쓰지도 못하고,
// 로그인돼 있는지는 GET /api/auth/me 에 물어 안다. 쿠키의 수명은 토큰의 만료와 같다 (쓸 때마다 늘리지 않는다).
//
// SameSite=Lax — 메일 · 바깥 링크로 들어와도 로그인이 유지된다. 다른 사이트가 보내는 쓰기 요청은
// middleware/apiAuth 의 requireBrowserHeader 가 막는다.
//
// 쿠키를 심거나 지우는 응답은 캐시에 두지 않는다 (no-store).
//
// 규칙: 로그인 쿠키를 심고 지우는 것은 이 파일의 함수로만 한다 (검사: src/tests/sessionCookie.test.js).

const jwt = require('jsonwebtoken');
const { cookieName, cookieOptions, readCookie } = require('../utils/browserCookie');

const SESSION_COOKIE = 'vcc_session';
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

// http 설치본에서는 API 경로에만 싣는다 (같은 호스트의 다른 경로로 나가지 않게)
const options = () => cookieOptions('lax', '/api');

/** 로그인 쿠키를 심는다. 수명은 토큰의 만료까지 */
function setSessionCookie(res, token) {
  const decoded = jwt.decode(token);
  const left = decoded && Number.isInteger(decoded.exp) ? decoded.exp * 1000 - Date.now() : 0;
  if (left <= 0) throw new Error('만료 시각이 없는 토큰은 쿠키에 두지 않는다');
  res.cookie(cookieName(SESSION_COOKIE), token, { ...options(), maxAge: left });
  res.set('Cache-Control', 'no-store');
}

/** 로그인 쿠키를 지운다 */
function clearSessionCookie(res) {
  res.clearCookie(cookieName(SESSION_COOKIE), options());
  res.set('Cache-Control', 'no-store');
}

/** 요청에 실린 로그인 토큰. 없거나 · 같은 이름이 둘이거나 · 꼴이 틀리면 null */
function readSessionCookie(req) {
  const token = readCookie(req, cookieName(SESSION_COOKIE));
  return typeof token === 'string' && token.length <= 4096 && TOKEN_SHAPE.test(token) ? token : null;
}

module.exports = { setSessionCookie, clearSessionCookie, readSessionCookie, SESSION_COOKIE };
