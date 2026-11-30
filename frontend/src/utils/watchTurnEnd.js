// 스트림을 끊고 떠난 턴이 끝날 때까지 대화 저장본으로 지켜본다 (#1394 리뷰).
//
// 채팅 화면을 떠나면 스트림을 끊는다 — 서버는 턴을 끝까지 돌린다. 그런데 끊은 뒤에는 "턴이 끝났다"를 알려 줄 것이
// 없어서, 그 뒤에 등록된 생성 작업을 열려 있는 다른 목록(작업 히스토리)이 다시 읽지 않았다.
// 연결을 붙들지 않고 짧은 조회로 지켜본다. 기한이 있다 — 끝없이 돌지 않는다.

export const WATCH_MAX_MS = 30 * 60 * 1000; // 서버의 스트림 전체 기한과 같다

/**
 * @param {Object} opts
 * @param {Function} opts.fetchSession () => Promise<{ turnInProgress?: boolean }> — 대화 저장본 읽기
 * @param {Function} [opts.onTick] () => void — 볼 때마다 (턴이 도는 중에 등록된 작업이 목록에 보이게)
 * @param {Function} opts.onEnd (how: 'ended' | 'gone' | 'timeout') => void — 한 번만 불린다
 * @param {number} opts.intervalMs @param {number} [opts.maxMs]
 * @returns {Function} 멈추기
 */
export function watchTurnEnd({ fetchSession, onTick, onEnd, intervalMs, maxMs = WATCH_MAX_MS, setTimer = setTimeout, now = Date.now }) {
  const startedAt = now();
  let stopped = false;
  const end = (how) => { if (!stopped) { stopped = true; onEnd(how); } };
  const tick = async () => {
    if (stopped) return;
    let inProgress = true;
    let gone = false;
    try {
      const session = await fetchSession();
      inProgress = !!(session && session.turnInProgress);
    } catch (err) {
      // 지워졌거나 볼 수 없게 된 대화는 더 지켜보지 않는다. 그 밖의 실패(연결 등)는 다음에 다시 본다
      const status = err && (err.status || (err.response && err.response.status));
      gone = status === 404 || status === 403 || status === 401;
    }
    if (stopped) return;
    if (gone) return end('gone');
    if (typeof onTick === 'function') onTick();
    if (!inProgress) return end('ended');
    if (now() - startedAt >= maxMs) return end('timeout');
    setTimer(tick, intervalMs);
    return undefined;
  };
  setTimer(tick, intervalMs);
  return () => { stopped = true; };
}
