// 바깥 로그인(Google)을 시작한 브라우저 · 돌아온 브라우저 · 로그인 결과를 받는 브라우저가 같은지 확인한다 (#1415).
//
// 1) 시작: 무작위 값을 만들어 그 브라우저의 쿠키에 두고, 같은 값을 로그인 제공자에게 state 로 보낸다.
// 2) 돌아옴: 요청의 state 가 쿠키의 값과 같을 때만 다음으로 넘긴다 — 확인은 제공자에게 토큰을 요청하기 전에 끝난다.
// 3) 전달: 로그인 토큰은 주소에 싣지 않고 그 브라우저의 쿠키에 잠깐 둔다. 화면이 한 번 꺼내 가면 지운다.
//    주소로 받은 토큰을 화면이 그대로 쓰면, 남이 만든 주소를 여는 것만으로 남의 계정에 로그인된다.
//
// 쿠키는 스크립트가 읽지 못하고(HttpOnly), https 에서는 이름에 `__Host-` 를 붙인다 — 그 이름은 같은 사이트의 다른
// 하위 도메인이 대신 심을 수 없다.
//
// 규칙: passport.authenticate('google', …) 는 이 파일의 미들웨어 뒤에서만 부른다 (검사: src/tests/oauthState.test.js).

const crypto = require('crypto');

const STATE_COOKIE = 'vcc_oauth_state';
const HANDOFF_COOKIE = 'vcc_login_handoff';
const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const HANDOFF_MAX_AGE_MS = 60 * 1000;
const STATE_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** 돌아오는 주소가 https 면 쿠키도 https 에서만 보낸다. 주소가 상대 경로면 들어온 요청을 따른다 */
function isSecure(req) {
  const callback = String(process.env.GOOGLE_CALLBACK_URL || '');
  return /^https:\/\//i.test(callback) || (!/^http:\/\//i.test(callback) && req.secure === true);
}

const cookieName = (base, secure) => (secure ? `__Host-${base}` : base);

/** `__Host-` 이름은 Path=/ · Secure · Domain 없음이어야 브라우저가 받는다 */
const cookieOptions = (secure, sameSite) => ({ httpOnly: true, sameSite, secure, path: '/' });

/** Cookie 헤더에서 이름 하나를 읽는다. 같은 이름이 둘 이상이면 믿지 않는다 */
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

function sameText(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * 로그인 시작 — 값을 만들어 쿠키에 두고 res.locals.oauthState 로 넘긴다.
 * 시작하는 주소에 code 가 붙어 오면 받지 않는다: 로그인 전략은 code 가 보이면 어느 경로에서든 교환을 시작한다.
 * @param {(req, res) => void} reject
 */
function startOAuthState(reject) {
  return (req, res, next) => {
    const hasCode = (req.query && req.query.code !== undefined) || (req.body && req.body.code !== undefined);
    if (hasCode) return reject(req, res);
    const secure = isSecure(req);
    const state = crypto.randomBytes(32).toString('base64url');
    // SameSite=Lax — 제공자에게서 돌아오는 이동(최상위 GET)에는 쿠키가 실려야 한다
    res.cookie(cookieName(STATE_COOKIE, secure), state, { ...cookieOptions(secure, 'lax'), maxAge: STATE_MAX_AGE_MS });
    res.locals.oauthState = state;
    return next();
  };
}

/**
 * 돌아온 요청 — state 가 쿠키의 값과 같을 때만 넘긴다. 맞았을 때만 쿠키를 지운다
 * (남이 만든 주소를 열었다고 진행 중인 로그인이 끊기지 않게).
 * @param {(req, res) => void} reject
 */
function checkOAuthState(reject) {
  return (req, res, next) => {
    const secure = isSecure(req);
    const name = cookieName(STATE_COOKIE, secure);
    const expected = readCookie(req, name);
    const given = req.query ? req.query.state : undefined;
    const ok = typeof given === 'string' && typeof expected === 'string'
      && STATE_SHAPE.test(given) && STATE_SHAPE.test(expected) && sameText(given, expected);
    if (!ok) return reject(req, res);
    res.clearCookie(name, cookieOptions(secure, 'lax'));
    return next();
  };
}

/** 로그인 토큰을 이 브라우저의 쿠키에 잠깐 둔다 — 화면이 takeLoginHandoff 로 한 번 꺼내 간다 */
function leaveLoginHandoff(req, res, token) {
  const secure = isSecure(req);
  // SameSite=Strict — 꺼내 가는 요청은 우리 화면이 보내는 것뿐이다
  res.cookie(cookieName(HANDOFF_COOKIE, secure), token, { ...cookieOptions(secure, 'strict'), maxAge: HANDOFF_MAX_AGE_MS });
}

/** 두었던 로그인 토큰을 꺼내고 지운다. 없으면 null */
function takeLoginHandoff(req, res) {
  const secure = isSecure(req);
  const name = cookieName(HANDOFF_COOKIE, secure);
  const token = readCookie(req, name);
  // 맡긴 것이 실려 온 요청에서만 지운다 — 다른 사이트가 보낸 빈 요청이 진행 중인 로그인을 끊지 못하게
  if (token !== null) res.clearCookie(name, cookieOptions(secure, 'strict'));
  return typeof token === 'string' && token.length <= 4096 && TOKEN_SHAPE.test(token) ? token : null;
}

module.exports = { startOAuthState, checkOAuthState, leaveLoginHandoff, takeLoginHandoff, STATE_COOKIE, HANDOFF_COOKIE };
