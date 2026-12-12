// 작업판 응답에 실린 칸으로 정하는 화면의 글 (#1437).
// 위쪽은 작업판을 직접 싣는 응답(서버 주소 · 만든 사람), 아래쪽은 다른 문서에 붙어 온 작업판이다.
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

// ── 다른 문서에 붙어 온 작업판 ──
//
// 작업 · 대화 · 저장한 글 · 파이프라인 · 작업 절차 · 실행 기록에 적힌 판은 요청한 사용자의 지금 판정으로 붙어 온다.
//   - 판의 표시가 실려 있다 (이름이 실려 있다).
//   - 식별자만 실려 있다 — 지금 접근할 수 없는 판이다. 지워진 판도, 꺼진 판도 아니다.
//   - null 이다 — 지워진 판이다 (또는 기록에 판이 적히지 않았다).
// 여기서도 **이름이 실려 있는가**(`!== undefined`)로 가른다 — 값이 비었는가로 가르지 않는다.
// 붙어 오지 않은 값(식별자만 적힌 글)은 어느 쪽도 아니다 — 판이 없는 것처럼 화면이 쓰던 글이 나온다.

const isAttached = (board) => !!board && typeof board === 'object';

/** 판의 표시가 실려 있는가 — 이름을 적고, 그 판으로 이어 갈 수 있다 */
export function attachedBoardShown(board) {
  return isAttached(board) && board.name !== undefined;
}

/** 식별자만 실려 있는가 — 지금 접근할 수 없는 판이다. 그 판의 상세를 다시 청하지 않는다 (거절된다) */
export function attachedBoardWithheld(board) {
  return isAttached(board) && board.name === undefined;
}

export const WITHHELD_BOARD_TEXT = '접근할 수 없는 작업판';

/**
 * 붙어 온 판의 이름 줄.
 * @param {*} board 응답에 붙어 온 값
 * @param {string} [missingText] 판이 없을 때 적을 글 — 화면마다 쓰던 글을 그대로 넘긴다
 * @returns {string|undefined}
 */
export function attachedBoardName(board, missingText) {
  if (attachedBoardWithheld(board)) return WITHHELD_BOARD_TEXT;
  return (attachedBoardShown(board) && board.name) || missingText;
}

/**
 * 파이프라인 편집기에서, 접근할 수 없는 판이 적힌 자리. 저장을 거절하는 응답이 알리는 말과 같은 꼴로 적는다.
 * @param {Array} steps 편집기의 단계 — { workboard, promptEnhance: { workboard } }
 * @returns {string[]} 예: ['2단계', '3단계의 AI 프롬프트 판']
 */
export function withheldStepLabels(steps) {
  const labels = [];
  (steps || []).forEach((step, index) => {
    if (attachedBoardWithheld(step?.workboard)) labels.push(`${index + 1}단계`);
    if (attachedBoardWithheld(step?.promptEnhance?.workboard)) labels.push(`${index + 1}단계의 AI 프롬프트 판`);
  });
  return labels;
}
