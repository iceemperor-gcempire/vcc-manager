// 채팅 대화 목록의 "더 보기" (#1342).
//
// 첫 쪽(가장 최근에 쓴 대화들)은 주기적으로 다시 읽고, 그보다 오래된 대화는 "더 보기"로 이어 읽어 따로 든다.
// 둘을 합칠 때 같은 대화가 두 번 나오거나(오래된 대화에 다시 말을 걸어 첫 쪽으로 올라온 경우) 사이가 비지 않게
// (새 대화가 생겨 첫 쪽 끝의 대화가 밀려난 경우) 한다.

export const SESSION_PAGE_SIZE = 50;

const time = (s) => new Date(s?.updatedAt || 0).getTime();
/** 최근에 쓴 순, 같은 시각이면 id 가 큰 것 먼저 — 서버 정렬과 같다 */
const byRecent = (a, b) => (time(b) - time(a)) || (String(a._id) < String(b._id) ? 1 : -1);

/** 첫 쪽 뒤에, 이어 읽어 둔 대화 가운데 첫 쪽에 없는 것을 붙인다. 같은 대화는 첫 쪽 것(더 새로 읽은 것)을 쓴다 */
export function mergeSessionPages(first, older) {
  const top = first || [];
  const seen = new Set(top.map((s) => String(s._id)));
  const rest = [];
  for (const s of older || []) {
    const id = String(s._id);
    if (seen.has(id)) continue;
    seen.add(id);
    rest.push(s);
  }
  return [...top, ...rest.sort(byRecent)];
}

/**
 * 첫 쪽을 다시 읽었더니 빠진 대화 가운데, 뒤로 밀려났을 뿐인 것을 골라 준다 — 이어 읽어 둔 쪽에 넣어 목록 사이가 비지 않게.
 * 밀려난 것: 새 첫 쪽이 꽉 차 있고, 그 대화가 새 첫 쪽의 마지막 항목보다 오래됐다.
 * 그 밖에 빠진 것(첫 쪽이 덜 찼거나, 마지막 항목보다 새것)은 지워진 대화다 — 되살리지 않는다.
 */
export function pushedOutSessions(prevFirst, nextFirst, pageSize = SESSION_PAGE_SIZE) {
  const next = nextFirst || [];
  if (next.length < pageSize) return [];
  const last = next[next.length - 1];
  const kept = new Set(next.map((s) => String(s._id)));
  return (prevFirst || []).filter((s) => !kept.has(String(s._id)) && byRecent(last, s) < 0);
}

/** 이어 읽을 자리 — 지금 목록의 마지막 항목. 목록이 비었으면 null */
export function nextSessionCursor(sessions) {
  const last = (sessions || [])[(sessions || []).length - 1];
  return last && last.updatedAt ? { before: new Date(last.updatedAt).toISOString(), beforeId: String(last._id) } : null;
}

/**
 * 이어 읽어 둔 쪽에 대화를 더한다. 같은 대화가 이미 있으면 더 새로 쓴 것을 남긴다 — 옛 제목 · 시각이 되살아나지 않게.
 * removedIds 에 든 대화(이 화면에서 지운 것)는 넣지 않는다.
 */
export function appendSessions(current, incoming, removedIds = new Set()) {
  const byId = new Map();
  for (const s of [...(current || []), ...(incoming || [])]) {
    const id = String(s._id);
    if (removedIds.has(id)) continue;
    // 더 새로 쓴 사본을 남긴다 — 늦게 도착한 옛 응답이 새 제목 · 시각을 되돌리지 않게. 같으면 나중에 받은 것
    const had = byId.get(id);
    if (!had || time(s) >= time(had)) byId.set(id, s);
  }
  return [...byId.values()];
}

/**
 * 첫 쪽을 다시 읽은 뒤에도, 들고 있던 목록이 새 첫 쪽에 빈 데 없이 이어지는가 (#1397).
 *
 * 이어진다고 볼 수 있는 경우는 둘이다: 새 첫 쪽이 덜 찼다(그 뒤에 아무것도 없다), 또는 새 첫 쪽의 마지막 항목이
 * 들고 있던 것 그대로다(갱신 시각이 같다 — 자리를 옮기지 않았으니 그 뒤는 전에 읽은 그대로다).
 * 그 밖에는 — 그사이 새 대화가 한 쪽 넘게 생긴 경우 등 — 새 첫 쪽과 들고 있던 목록 사이에 읽지 않은 대화가 있을 수 있다.
 * 그때는 이어 읽어 둔 쪽을 버리고 첫 쪽 뒤부터 다시 읽게 한다. 건너뛰고 붙이면 그 대화는 영영 안 보인다.
 */
export function continuesFrom(held, nextFirst, pageSize = SESSION_PAGE_SIZE) {
  const next = nextFirst || [];
  if (next.length < pageSize) return true;
  const last = next[next.length - 1];
  const had = (held || []).find((x) => String(x._id) === String(last._id));
  return !!had && time(had) === time(last);
}

