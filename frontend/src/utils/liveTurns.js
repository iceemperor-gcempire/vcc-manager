// 이 화면이 스트림으로 받고 있는 턴들 (#1342).
//
// 한 벌만 두면 한 대화가 응답을 받는 동안 다른 대화로도 보내지 못한다. 전송마다 키를 주어 따로 둔다 —
// 새 대화는 서버가 id 를 알려 줄 때까지(session 이벤트) 대화 id 가 없으므로 대화 id 를 키로 쓸 수 없다.
// 모양: { [key]: { sessionId (새 대화는 null), base, baseJobs, userRow, turn } }

/**
 * 한 화면이 동시에 받는 턴의 상한. 스트림 하나가 연결 하나를 붙든다 — HTTP/1.1 로 서빙되면 브라우저가
 * 호스트당 연결을 6개까지만 열어, 스트림이 그 수를 채우면 다른 조회가 전부 멈춘다.
 */
export const MAX_LIVE_TURNS = 3;

/** 지금 보고 있는 대화(sessionId, 새 대화 화면은 null)의 받는 중인 턴. 없으면 null */
export function liveFor(lives, sessionId) {
  return Object.values(lives || {}).find((l) => l.sessionId === (sessionId || null)) || null;
}

export const liveCount = (lives) => Object.keys(lives || {}).length;

/** 이 대화로 지금 보낼 수 있는가 — 이 대화가 받는 중이 아니고, 화면 전체가 상한에 닿지 않았을 때 */
export function canStartLive(lives, sessionId) {
  return !liveFor(lives, sessionId) && liveCount(lives) < MAX_LIVE_TURNS;
}

export const addLive = (lives, key, entry) => ({ ...lives, [key]: { ...entry, sessionId: entry.sessionId || null } });

/** 그 전송의 턴만 고친다. 이미 걷힌 턴이면 아무것도 하지 않는다 (같은 객체를 돌려준다) — 늦게 온 이벤트가 되살리지 않게 */
export function patchLive(lives, key, change) {
  const cur = lives[key];
  if (!cur) return lives;
  const next = change(cur);
  return next === cur ? lives : { ...lives, [key]: next };
}

/** 그 전송의 턴만 걷는다. 다른 대화의 턴은 그대로 둔다 */
export function removeLive(lives, key) {
  if (!(key in lives)) return lives;
  const { [key]: _gone, ...rest } = lives;
  return rest;
}

/**
 * 방금 보낸 전송이 있는 동안은 대화 목록을 계속 다시 읽는다 — 이 시간만큼.
 * 새 대화의 첫 응답을 기다리다 다른 화면에 다녀오면 스트림은 버려지고, 돌아왔을 때 그 대화가 아직 저장되기 전이면
 * 목록에 '응답 중' 인 대화가 없어 다시 읽기가 멈춘다. 보낸 지 얼마 안 됐으면 한동안 더 읽어 그 대화가 나타나게 한다.
 */
export const SEND_WATCH_MS = 60 * 1000;
let lastSendAt = 0; // 화면을 떠났다 돌아와도 남게 모듈에 둔다
export const markSent = (now = Date.now()) => { lastSendAt = now; };
export const sentRecently = (now = Date.now()) => lastSendAt > 0 && now - lastSendAt < SEND_WATCH_MS;
