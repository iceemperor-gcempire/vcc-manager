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

/** 저장 여부를 모른 채 실패한 전송을 "같은 전송" 으로 쳐 주는 시간 */
export const RETRY_WINDOW_MS = 10 * 60 * 1000;

/**
 * 다시 보내는 것이 "같은 전송" 인지 가려 요청 id 를 고른다.
 * 저장됐는지 모른 채 실패한 전송(pending)과 글 · 첨부가 같고 오래되지 않았으면 그 id 를 다시 쓴다 — 서버가 이미
 * 받았으면 한 번 더 올리지 않는다. 어느 대화에서 보내는지는 보지 않는다: 새 대화의 첫 전송이 저장됐다면 다시 보낼 때는
 * 그 대화가 열려 있을 수 있다 (서버는 대화 안의 메시지에서도 같은 id 를 찾는다).
 */
export const sendKey = ({ text, imageIds }) => JSON.stringify([text, imageIds || []]);

export function pickRequestId(pending, key, make = newRequestId, now = Date.now()) {
  return pending && pending.key === key && now - pending.at < RETRY_WINDOW_MS ? pending.requestId : make();
}

/** 실패한 전송의 id 를 다시 쓸 일이 있는가 — 서버가 거절한 것(4xx)은 저장되지 않았다. 409(응답 중)와 5xx · 연결 실패는 알 수 없다 */
export const mayHaveBeenSaved = (status) => !status || status >= 500 || status === 409;

/**
 * 앞선 실패와 보내는 곳이 어긋나는가 — 새 대화의 첫 전송 둘이 서로 다른 작업판을 향하면 다른 전송이다.
 * (새 대화 → 저장된 그 대화로 옮겨 다시 보내는 경우는 같은 전송일 수 있어 가르지 않는다)
 */
export const sameTarget = (pending, { sessionId, workboardId }) => !(pending && pending.workboardId && !sessionId && workboardId && pending.workboardId !== workboardId);

/**
 * 저장 여부를 모른 채 실패한 전송들 가운데, 지금 보내는 것과 "같은 전송" 인 것을 고른다 (#1342).
 * 실패는 보낸 곳(대화 id, 새 대화는 newKey)마다 하나씩 든다 — 한 벌만 두면 다른 대화로 보내는 순간 지워져,
 * 되돌아와 다시 보낼 때 새 요청으로 올라간다 (같은 메시지 · 같은 생성이 한 번 더).
 * 저장된 대화에서 보낼 때는 새 대화에서 실패한 것도 본다: 그 첫 전송이 저장돼 지금 이 대화가 됐을 수 있다.
 * @returns {{ from: string, pending: object } | null}
 */
export function findRetry(retries, { draftKey, newKey, key, target, now = Date.now() }) {
  for (const from of draftKey === newKey ? [newKey] : [draftKey, newKey]) {
    const pending = (retries || {})[from];
    if (pending && pending.key === key && now - pending.at < RETRY_WINDOW_MS && sameTarget(pending, target)) return { from, pending };
  }
  return null;
}

/** 기한이 지난 실패를 지운다 (제자리에서) — 다시 보내지 않은 대화의 글 · 첨부 id 가 화면을 떠날 때까지 남지 않게 */
export function pruneRetries(retries, now = Date.now()) {
  for (const k of Object.keys(retries)) if (now - retries[k].at >= RETRY_WINDOW_MS) delete retries[k];
  return retries;
}

/**
 * 실패한 전송(pending)을 다시 보내는 것으로 쳐도 되는가 — 모델 쪽 (#1385).
 * 새 대화를 다른 모델로 다시 보낸 것은 새 요청이다: 같은 id 를 쓰면 앞서 저장된 대화가 옛 모델로 돌아온다.
 * 이미 열린 대화로 보내는 것(sessionId)은 모델을 고르지 않으므로 따지지 않는다 — 그 대화의 모델은 정해져 있다.
 * model 은 실제로 쓰일 모델(고른 것, 없으면 판의 기본 모델)이다 — 요청 본문의 model 만 보면 기본 모델이 바뀐 것을 놓친다.
 */
export const sameModelChoice = (pending, { sessionId, model } = {}) => !!sessionId || (pending?.model || '') === (model || '');
