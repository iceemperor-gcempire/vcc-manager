// 비밀번호 재설정 토큰은 주소의 조각(#token=…)으로 온다 (#1402).
// 조각은 서버로 전송되지 않는다 — 접근 로그 · 프록시 로그 · Referer 어디에도 남지 않는다.

const RESET_TOKEN = /^[0-9a-f]{64}$/i;

/** 주소의 조각에서 재설정 토큰을 읽는다. 없거나 꼴이 아니면 null */
export function readResetToken(hash) {
  if (typeof hash !== 'string' || hash.length < 2) return null;
  let token = null;
  try { token = new URLSearchParams(hash.replace(/^#/, '')).get('token'); } catch { token = null; }
  return token && RESET_TOKEN.test(token) ? token : null;
}
