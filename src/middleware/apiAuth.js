// /api 로 들어온 요청을 누구의 것으로 볼지 정한다 (#1417). server.js 가 이 순서대로 건다.
//
// 인증 방식은 둘이고, 요청마다 하나만 쓴다 — 한쪽이 틀렸다고 다른 쪽으로 넘어가지 않는다.
//   - 프로그램: `X-API-Key` 헤더
//   - 브라우저 화면: 서버가 심은 로그인 쿠키 (middleware/sessionCookie)
// 로그인 토큰을 `Authorization` 헤더로 받지 않는다 — 받으려면 토큰을 스크립트가 읽을 수 있게 내줘야 한다.
//
// 쿠키는 브라우저가 알아서 싣기 때문에, 다른 사이트가 사용자의 브라우저를 시켜 요청을 보낼 수 있다.
// 그래서 **키 없이 온 요청은 화면이 붙이는 헤더 `X-VCC-Request: 1` 이 있어야 받는다** — 읽기 · 쓰기 모두.
// 다른 출처의 페이지는 이 헤더를 붙여 보낼 수 없다 (링크 · 폼 · 이미지는 못 붙이고, 스크립트는 CORS 사전 요청에서 막힌다).
// 로그인 · 가입 · 재설정처럼 쿠키가 아직 없는 요청에도 똑같이 건다 — 남의 계정으로 로그인시키는 요청도 막아야 한다.
// 예외는 인증 없이 지나가는 경로의 읽기뿐이다: 밖에서 들어오는 것이 정상이다 (Google 에서 돌아오는 이동, 서명된 파일 주소).
//
// 쿠키는 그 브라우저의 모든 탭이 함께 쓴다. 한 탭이 A 의 화면을 보여 주는 동안 다른 탭에서 B 로 로그인하면,
// 앞 탭의 요청은 B 의 쿠키로 나간다. 그래서 화면은 자기가 아는 로그인의 번호(`X-VCC-Session`, GET /auth/me 가 준다)를
// 요청에 싣고, 서버는 그 번호가 지금 쿠키의 로그인과 다르면 받지 않는다 (409). 쓰기 요청에는 번호가 반드시 있어야 한다.
// 번호는 로그인 토큰의 고유 번호를 한 방향으로 바꾼 것이라, 알아도 로그인할 수 없다.

const { verifyApiKey, verifyJWT } = require('./auth');
const { isSecureSite } = require('../utils/browserCookie');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const BROWSER_HEADER = 'X-VCC-Request';
const SESSION_HEADER = 'X-VCC-Session';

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

const REFUSED = { message: '요청을 받을 수 없습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.' };

/**
 * 키로 오지 않은 요청은 화면이 붙이는 헤더가 있어야 한다.
 * 키로 온 요청은 여기서 보지 않는다 — 단, 키를 확인하지 않는 경로(/auth/* 등)에서는 키 헤더가 있다고 넘기지 않는다.
 */
function requireBrowserHeader(req, res, next) {
  const open = isOpenPath(req.path);
  if (!open && req.headers['x-api-key'] !== undefined) return next();
  if (open && SAFE_METHODS.has(req.method)) return next();
  if (req.headers[BROWSER_HEADER.toLowerCase()] === '1') return next();
  return res.status(403).json(REFUSED);
}

/**
 * 쿠키로 온 요청이 화면이 아는 그 로그인으로 온 것인지 본다 (authenticateApi 뒤에 건다).
 * 번호가 다르면 409 — 다른 탭에서 로그인이 바뀌었다. 쓰기 요청은 번호가 없어도 받지 않는다.
 */
function requireSameSession(req, res, next) {
  if (req.authMethod !== 'cookie') return next();
  const claimed = req.headers[SESSION_HEADER.toLowerCase()];
  if (claimed === undefined && SAFE_METHODS.has(req.method)) return next();
  if (typeof claimed === 'string' && claimed === req.sessionId) return next();
  return res.status(409).json({ code: 'session_changed', message: '로그인 상태가 바뀌었습니다. 화면을 새로 고칩니다.' });
}

let warnedScheme = false;
/**
 * https 로 들어온 요청인데 공개 주소(FRONTEND_URL)가 https 로 적혀 있지 않으면 한 번 알린다 —
 * 그 설치본의 로그인 쿠키는 https 전용 · 보호된 이름으로 나가지 않는다 (utils/browserCookie).
 * 프록시가 스킴을 전하지 않는 구성에서는 알아채지 못한다. 설정 문서에 적어 둔다.
 */
function warnSchemeMismatch(req, res, next) {
  if (!warnedScheme && req.secure === true && !isSecureSite()) {
    warnedScheme = true;
    console.warn('[보안] https 로 접속하고 있는데 FRONTEND_URL 이 https:// 로 적혀 있지 않습니다 — 로그인 쿠키가 https 전용으로 나가지 않습니다. FRONTEND_URL 을 실제 공개 주소로 고치세요.');
  }
  return next();
}

/** 키가 실려 왔으면 키로만, 아니면 로그인 쿠키로 */
function authenticateApi(req, res, next) {
  if (isOpenPath(req.path)) return next();
  if (req.headers['x-api-key'] !== undefined) return verifyApiKey(req, res, next);
  return verifyJWT(req, res, next);
}

module.exports = { rejectAuthorizationHeader, requireBrowserHeader, requireSameSession, authenticateApi, warnSchemeMismatch, isOpenPath, BROWSER_HEADER, SESSION_HEADER };
