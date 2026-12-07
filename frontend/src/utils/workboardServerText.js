// 생성 화면에 적는 "어느 서버인가" (#1437).
//
// 작업판 응답에 서버 주소가 실려 있으면(관리자에게만 실린다) 그 host 를, 아니면 서버의 이름을 쓴다.
// 화면이 역할을 따로 보지 않는다 — 응답에 실린 것으로 정한다.

/**
 * @param {Object} workboard 작업판 상세 응답
 * @returns {{ text: string, isAddress: boolean }} 적을 글과, 그것이 주소인지 (주소는 고정폭 글꼴로 적는다)
 */
export function workboardServerText(workboard) {
  const address = workboard?.serverUrl;
  if (typeof address === 'string' && address) {
    // 주소가 비정상이어도 렌더가 죽지 않게 — 읽지 못하면 적힌 그대로 보인다
    try {
      return { text: new URL(address).host || address, isAddress: true };
    } catch (_) {
      return { text: address, isAddress: true };
    }
  }
  return { text: workboard?.serverId?.name || '서버 미설정', isAddress: false };
}
