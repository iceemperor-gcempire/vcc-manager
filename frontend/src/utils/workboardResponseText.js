// 작업판 응답에 실린 칸으로 정하는 화면의 글 (#1437).
//
// 서버 주소(`serverUrl`) · 만든 사람(`createdBy`)은 관리자가 받는 응답에만 실린다. 화면은 역할을 따로 보지 않고,
// **그 칸이 응답에 실려 있는가**(`!== undefined`)로 가른다 — 값이 비었는가로 가르지 않는다.
//   - 실려 있으면: 값이 비었든 `null` 이든 읽지 못하는 꼴이든, 그 칸을 읽어 적던 표시 그대로다.
//   - 실려 있지 않으면: 주소 대신 서버의 이름을 적고, 만든 사람 줄은 그리지 않는다.
// 칸이 실리지 않은 응답에서는 누가 받은 응답인지 알 수 없다 — 저장된 문서에 그 칸이 아예 없는 판은
// 관리자가 받아도 실리지 않은 쪽으로 보인다. 그것을 가르려고 여기서 역할을 읽지 않는다.

/**
 * 생성 화면의 "어느 서버인가".
 * @param {Object} workboard 작업판 상세 응답
 * @returns {{ text: string, isAddress: boolean }} 적을 글과, 그것이 주소인지 (주소는 고정폭 글꼴로 적는다)
 */
export function workboardServerText(workboard) {
  if (workboard?.serverUrl !== undefined) {
    // 주소가 비었거나 읽지 못하는 꼴이어도 렌더가 죽지 않게 — 비었으면 '-', 읽지 못하면 적힌 그대로
    let host = '-';
    try { host = new URL(workboard.serverUrl || '').host; } catch (_) { host = workboard.serverUrl || '-'; }
    return { text: host, isAddress: true };
  }
  return { text: workboard?.serverId?.name || '서버 미설정', isAddress: false };
}

/**
 * 작업판 상세 창의 "생성자" 줄.
 * @param {Object} workboard 작업판 목록 응답의 한 건
 * @returns {string|null} 적을 이름. 응답에 만든 사람이 실려 있지 않으면 null — 줄을 그리지 않는다
 */
export function workboardCreatorText(workboard) {
  if (workboard?.createdBy === undefined) return null;
  return workboard.createdBy?.nickname || '알 수 없음';
}
