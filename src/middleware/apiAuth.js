// /api 로 들어온 요청을 누구의 것으로 볼지 정한다 (#1417). server.js 가 이 순서대로 건다.
//
// 인증 방식은 둘이고, 요청마다 하나만 쓴다 — 한쪽이 틀렸다고 다른 쪽으로 넘어가지 않는다.
//   - 프로그램: `X-API-Key` 헤더
//   - 브라우저 화면: 서버가 심은 로그인 쿠키 (middleware/sessionCookie)
// 로그인 토큰을 `Authorization` 헤더로 받지 않는다 — 받으려면 토큰을 스크립트가 읽을 수 있게 내줘야 한다.
//
// 쿠키는 브라우저가 알아서 싣기 때문에, 다른 사이트가 사용자의 브라우저를 시켜 요청을 보낼 수 있다.
// 그래서 키 없이 온 쓰기 요청(GET · HEAD · OPTIONS 가 아닌 것)은 화면이 붙이는 헤더 `X-VCC-Request: 1` 이 있어야 받는다.
// 다른 출처의 페이지는 이 헤더를 붙여 보낼 수 없다 (폼은 못 붙이고, 스크립트는 CORS 사전 요청에서 막힌다).
// 로그인 · 가입 · 재설정처럼 쿠키가 아직 없는 요청에도 똑같이 건다 — 남의 계정으로 로그인시키는 요청도 막아야 한다.
// 이 방어의 전제: 상태를 바꾸는 일을 GET 으로 하지 않는다.

const { verifyApiKey, verifyJWT } = require('./auth');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BROWSER_HEADER = 'X-VCC-Request';

/** 인증 없이 지나가는 경로 — 스스로 확인한다 (/auth/* 는 경로마다, /files/* 는 서명으로) */
const isOpenPath = (path) => path === '/health' || path === '/auth' || path.startsWith('/auth/')
  || path === '/files' || path.startsWith('/files/');

/** 로그인 토큰을 헤더로 보내는 요청은 받지 않는다 */
function rejectAuthorizationHeader(req, res, next) {
  if (req.headers.authorization !== undefined) {
    return res.status(401).json({ message: 'Authorization 헤더는 받지 않습니다. 프로그램은 X-API-Key 헤더로 API 키를 보내세요.' });
  }
  return next();
}

/** 키 없이 온 쓰기 요청은 화면이 붙이는 헤더가 있어야 한다 */
function requireBrowserHeader(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.headers['x-api-key'] !== undefined) return next();
  if (req.headers[BROWSER_HEADER.toLowerCase()] === '1') return next();
  return res.status(403).json({ message: '요청을 받을 수 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.' });
}

/** 키가 실려 왔으면 키로만, 아니면 로그인 쿠키로 */
function authenticateApi(req, res, next) {
  if (isOpenPath(req.path)) return next();
  if (req.headers['x-api-key'] !== undefined) return verifyApiKey(req, res, next);
  return verifyJWT(req, res, next);
}

module.exports = { rejectAuthorizationHeader, requireBrowserHeader, authenticateApi, isOpenPath, BROWSER_HEADER };
