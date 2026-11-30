// 오류 문구에서 서버 주소를 가린다 (#1342).
//
// LLM 서버 · 대기열 · 생성 서버의 오류 문구에는 내부 주소가 그대로 들어 있다 ("connect ECONNREFUSED 10.0.0.5:8188",
// "request to http://llm.internal:8000/v1/... failed"). 채팅은 그 문구를 대화에 저장하고 다음 LLM 호출에도 싣는다 —
// 일반 사용자의 화면과, 외부 LLM 서버로 나가는 입력에 내부 구성이 실리지 않게 주소만 가린다.
// 원문은 호출한 쪽이 서버 로그에 남긴다. 무엇이 실패했는지(오류 코드 · 상태 코드 · 나머지 문구)는 그대로 둔다.

const MASK = '[주소 가림]';

// 순서가 있다: URL 을 먼저 통째로 가려야 그 안의 IP · 호스트가 따로 걸리지 않는다
// 호스트가 대괄호 IPv6 인 URL(http://[2001:db8::1]:8080/x)도 포트 · 경로까지 한 덩어리로
const URL_PATTERN = /\b(?:https?|wss?):\/\/(?:\[[0-9a-f:.]*\][^\s"'<>)\]}]*|[^\s"'<>)\]}]+)/gi;
const IPV4_PATTERN = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const IPV6_HOST_PATTERN = /\[[0-9a-f:]{3,}\](?::\d{1,5})?/gi;
// 연결 오류 코드 뒤에 오는 호스트 ("getaddrinfo ENOTFOUND comfy.internal", "connect ECONNREFUSED localhost:6379", "… ::1:6379")
// 이름 풀이 오류 뒤에는 늘 호스트 이름이 온다 (컨테이너 이름처럼 점 없는 것도)
const AFTER_LOOKUP_PATTERN = /\b(ENOTFOUND|EAI_AGAIN)\s+(?!\[주소 가림\])(?=[^\s]*[A-Za-z0-9])([A-Za-z0-9._:-]+)/g;
// 연결 오류 뒤에는 주소가 올 수도, 보통 낱말이 올 수도 있다 ("ECONNRESET while reading") — 주소 꼴(점 · 콜론 · localhost)만 가린다
const AFTER_CONNECT_PATTERN = /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)\s+(?!\[주소 가림\])(localhost\b(?::\d{1,5})?|(?=[^\s]*[A-Za-z0-9])[A-Za-z0-9_-]*[.:][A-Za-z0-9._:-]*)/g;

/**
 * @param {unknown} text 오류 문구. 문자열이 아니면 문자열로 바꿔 본다
 * @returns {string} 주소가 가려진 문구
 */
function hideAddresses(text) {
  if (text === undefined || text === null) return '';
  return String(text)
    .replace(URL_PATTERN, MASK)
    .replace(IPV6_HOST_PATTERN, MASK)
    .replace(IPV4_PATTERN, MASK)
    .replace(AFTER_LOOKUP_PATTERN, (_all, code) => `${code} ${MASK}`)
    .replace(AFTER_CONNECT_PATTERN, (_all, code) => `${code} ${MASK}`);
}

module.exports = { hideAddresses, ADDRESS_MASK: MASK };
