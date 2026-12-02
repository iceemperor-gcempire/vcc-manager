// 바깥 로그인(Google)을 시작한 브라우저와 돌아온 브라우저가 같은지 확인한다 (#1415).
//
// 시작할 때 무작위 값을 만들어 그 브라우저의 쿠키에 두고, 같은 값을 로그인 제공자에게 state 로 보낸다.
// 돌아온 요청의 state 가 쿠키의 값과 같을 때만 다음으로 넘긴다 — 확인은 제공자에게 토큰을 요청하기 전에 끝난다.
// 값이 없거나 다르면 로그인하지 않는다. 쿠키는 한 번 쓰고 지운다.
//
// 규칙: passport.authenticate('google', …) 는 이 파일의 두 미들웨어 뒤에서만 부른다 (검사: src/tests/oauthState.test.js).

const crypto = require('crypto');

const COOKIE = 'vcc_oauth_state';
const MAX_AGE_MS = 10 * 60 * 1000;
const STATE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** 돌아오는 주소가 https 면 쿠키도 https 에서만 보낸다. 주소가 상대 경로면 들어온 요청을 따른다 */
function cookieOptions(req) {
  const callback = String(process.env.GOOGLE_CALLBACK_URL || '');
  const secure = /^https:\/\//i.test(callback) || (!/^http:\/\//i.test(callback) && req.secure === true);
  // SameSite=Lax — 제공자에게서 돌아오는 이동(최상위 GET)에는 쿠키가 실려야 한다
  return { httpOnly: true, sameSite: 'lax', secure, path: '/' };
}

/** Cookie 헤더에서 이름 하나를 읽는다. 같은 이름이 둘 이상이면 믿지 않는다 */
function readCookie(req, name) {
  const header = req.headers && req.headers.cookie;
  if (typeof header !== 'string' || header.length > 8192) return null;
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

/** 로그인 시작 — 값을 만들어 쿠키에 두고 res.locals.oauthState 로 넘긴다 */
function startOAuthState(req, res, next) {
  const state = crypto.randomBytes(32).toString('base64url');
  res.cookie(COOKIE, state, { ...cookieOptions(req), maxAge: MAX_AGE_MS });
  res.locals.oauthState = state;
  next();
}

/**
 * 돌아온 요청 — state 가 쿠키의 값과 같을 때만 넘긴다.
 * @param {(req, res) => void} reject 다를 때 할 일 (로그인 화면으로 돌려보내기)
 */
function checkOAuthState(reject) {
  return (req, res, next) => {
    const expected = readCookie(req, COOKIE);
    res.clearCookie(COOKIE, cookieOptions(req));
    const given = req.query ? req.query.state : undefined;
    const ok = typeof given === 'string' && typeof expected === 'string'
      && STATE_SHAPE.test(given) && STATE_SHAPE.test(expected) && sameText(given, expected);
    if (!ok) return reject(req, res);
    return next();
  };
}

module.exports = { startOAuthState, checkOAuthState, OAUTH_STATE_COOKIE: COOKIE };
