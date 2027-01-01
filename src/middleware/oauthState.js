// 바깥 로그인(Google)을 시작한 브라우저와 돌아온 브라우저가 같은지 확인한다 (#1415).
//
// 1) 시작: 무작위 값을 만들어 그 브라우저의 쿠키에 두고, 같은 값을 로그인 제공자에게 state 로 보낸다.
// 2) 돌아옴: 요청의 state 가 쿠키의 값과 같을 때만 다음으로 넘긴다 — 확인은 제공자에게 토큰을 요청하기 전에 끝난다.
// 로그인 결과는 주소에 싣지 않는다: 돌아온 응답이 바로 로그인 쿠키를 심는다 (middleware/sessionCookie, #1417).
//
// 쿠키의 이름 · 속성 규칙은 utils/browserCookie.
// 규칙: passport.authenticate('google', …) 는 이 파일의 미들웨어 뒤에서만 부른다 (검사: src/tests/oauthState.test.js).

const crypto = require('crypto');
const { cookieName, cookieOptions, readCookie } = require('../utils/browserCookie');

const STATE_COOKIE = 'vcc_oauth_state';
const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const STATE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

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
    const state = crypto.randomBytes(32).toString('base64url');
    // SameSite=Lax — 제공자에게서 돌아오는 이동(최상위 GET)에는 쿠키가 실려야 한다
    res.cookie(cookieName(STATE_COOKIE), state, { ...cookieOptions('lax'), maxAge: STATE_MAX_AGE_MS });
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
    const name = cookieName(STATE_COOKIE);
    const expected = readCookie(req, name);
    const given = req.query ? req.query.state : undefined;
    const ok = typeof given === 'string' && typeof expected === 'string'
      && STATE_SHAPE.test(given) && STATE_SHAPE.test(expected) && sameText(given, expected);
    if (!ok) return reject(req, res);
    res.clearCookie(name, cookieOptions('lax'));
    return next();
  };
}

module.exports = { startOAuthState, checkOAuthState, STATE_COOKIE };
