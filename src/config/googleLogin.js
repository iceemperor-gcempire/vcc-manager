// Google 로그인을 쓸 수 있는 설치본인지 (#1416).
//
// 값을 넣지 않았거나 자리만 채운 값이면 쓰지 않는 것이다 — 버튼을 숨기고 경로는 닫는다.
// 동작하지 않는 로그인 길을 열어 두지 않는다. 판단은 여기 한 곳에서 하고, 서버 · 경로 · 화면이 모두 이것을 본다.

const CLIENT_ID_SHAPE = /^[\w-]{1,200}\.apps\.googleusercontent\.com$/;

/** @returns {boolean} */
function googleLoginEnabled(env = process.env) {
  const id = typeof env.GOOGLE_CLIENT_ID === 'string' ? env.GOOGLE_CLIENT_ID.trim() : '';
  const secret = typeof env.GOOGLE_CLIENT_SECRET === 'string' ? env.GOOGLE_CLIENT_SECRET.trim() : '';
  return CLIENT_ID_SHAPE.test(id) && secret.length >= 8;
}

/** 로그인 전략에 넘길 값 — 판단에 쓴 것과 같은 값(앞뒤 공백을 뗀 것)이다 */
function googleCredentials(env = process.env) {
  return { clientID: String(env.GOOGLE_CLIENT_ID || '').trim(), clientSecret: String(env.GOOGLE_CLIENT_SECRET || '').trim() };
}

/** 쓰지 않는 설치본에서는 Google 경로가 없는 것처럼 답한다 */
function requireGoogleLogin(req, res, next) {
  if (!googleLoginEnabled()) return res.status(404).json({ message: 'Not found' });
  return next();
}

module.exports = { googleLoginEnabled, googleCredentials, requireGoogleLogin };
