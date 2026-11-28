// 전송 요청 id (#1297) — 서버가 같은 요청을 한 번만 받게 하는 표식.
// crypto.randomUUID 는 보안 컨텍스트(HTTPS · localhost)에서만 있다. 내부망 HTTP 로 여는 설치도 있어 대신할 길을 둔다.
export function newRequestId() {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 다시 보내는 것이 "같은 전송" 인지 가려 요청 id 를 고른다.
 * 저장됐는지 모른 채 실패한 전송(pending)과 대화 · 글 · 첨부가 모두 같으면 그 id 를 다시 쓴다 — 서버가 이미 받았으면
 * 한 번 더 올리지 않는다. 하나라도 다르면 새 전송이다.
 */
export const sendKey = ({ sessionId, workboardId, text, imageIds }) => JSON.stringify([sessionId || null, sessionId ? null : (workboardId || null), text, imageIds || []]);

export function pickRequestId(pending, key, make = newRequestId) {
  return pending && pending.key === key ? pending.requestId : make();
}
