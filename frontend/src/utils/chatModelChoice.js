// 새 대화가 쓸 모델 고르기 (#1385).
// 고른 모델은 판마다 따로, 이 기기에만 기억한다. 서버가 그 판의 선택 목록에 있는 모델인지 다시 검증한다.

/** 이 판에서 고른 모델 — 판이 모델을 고를 수 없거나 고른 적이 없으면 '' (= 판의 기본 모델) */
export function chosenModelFor(choices, board) {
  if (!board || !board.canChooseModel) return '';
  const choice = choices && typeof choices === 'object' ? choices[board._id] : '';
  return typeof choice === 'string' && choice !== board.model ? choice : '';
}

/** 새 대화가 실제로 쓸 모델 — 고른 것, 없으면 판의 기본 모델 ('' 이면 아직 못 시작한다) */
export const effectiveModel = (choices, board) => chosenModelFor(choices, board) || board?.model || '';

/** 판별 선택을 바꾼 새 맵 — 빈 값 · 기본 모델을 고르면 기억을 지운다 */
export function withModelChoice(choices, board, model) {
  const next = { ...(choices && typeof choices === 'object' ? choices : {}) };
  if (!board) return next;
  if (!model || model === board.model) delete next[board._id];
  else next[board._id] = model;
  return next;
}

/** 화면에 보일 짧은 이름 — 경로가 붙은 이름은 마지막 조각만 */
export const modelLabel = (model) => String(model || '').split(/[/\\]/).pop();
