// 작업 입력 최상위의 참조 이미지(inputData.referenceImages)는 v5 에서 없앴다 (#1422).
// 서버는 그 값이 실린 생성 요청 · 재시도 · 파이프라인 단계를 안내와 함께 받지 않는다 (src/services/attachmentOwnership.js).
// 화면이 그 이름을 다루는 자리는 이 파일이다:
//   - 계속하기: 옛 작업에 저장된 값을 폼에 옮기지 않고 한 줄 알린다
//   - 파이프라인 편집기: 판에 그 이름의 칸이 없는 단계에 남은 값을 폼에 싣지 않고 한 줄 알린다 — 편집기는 그 값을 그리지 않으면서
//     저장할 때는 단계 입력을 통째로 다시 보내므로, 싣지 않아야 저장할 때 정의에서 빠진다
//
// 편집기의 이 처리는 저장할 정의를 다듬는 편의다 — 실행을 막는 것은 서버의 판정이고, 여기서 빼지 못한 값은 실행할 때 서버가 안내와 함께 멈춘다.
// 편집기가 판정하는 범위: 칸 목록이 배열로 응답에 실린 판의 단계 (단계의 종류는 가리지 않는다 — 글 단계에서도 뺀다).
// 판정은 불러올 때 한 번, 그때 응답에 실린 칸 목록으로 한다. 칸 목록이 배열로 실리지 않은 단계는 받은 그대로 둔다.

const RETIRED_REFERENCE_KEY = 'referenceImages';
const CONTINUE_NOTICE = '이전 작업에 예전 방식으로 넣은 참조 이미지는 불러오지 않았습니다.';

/**
 * 계속하기에서 띄울 알림 — 원본 작업에 옛 참조 이미지가 있었을 때만 글을 돌려준다.
 * 읽는 값은 저장된 작업의 입력이다 — 그 칸은 목록이거나 null 이고, 서버가 "값이 실렸다"로 읽는 것은 항목이 있는 목록이다
 * (실제 스키마로 확인한 표: 백엔드 src/tests/attachmentReferenceCast.test.js)
 * @param {object} args
 * @param {object} args.inputData 원본 작업의 inputData
 * @param {Array<{type: string}>} args.fields 대상 작업판의 additionalInputFields
 * @returns {string|null}
 */
export function retiredReferenceNotice({ inputData, fields }) {
  const stored = inputData?.[RETIRED_REFERENCE_KEY];
  if (!Array.isArray(stored) || stored.length === 0) return null;
  const hasImageField = (fields || []).some((field) => field?.type === 'image');
  return hasImageField
    ? `${CONTINUE_NOTICE} 필요하면 이미지를 다시 첨부해 주세요.`
    : `${CONTINUE_NOTICE} 이 작업판에는 이미지를 넣는 칸이 없습니다.`;
}

/**
 * 파이프라인 편집기가 불러온 단계 입력에서 옛 참조 이미지 값을 뺀다.
 * 판에 그 이름의 칸이 없는데 그 이름으로 값이 실려 있으면 뺀다. 칸의 종류는 가리지 않는다 — 그 이름의 칸이 있으면 그 칸의 값이다.
 * 서버의 단계 판정(stepCarriesRetiredReferenceInput)과 사례 표를 함께 읽는다 (src/tests/fixtures/retiredStepInputCases.json) —
 * 표의 범위는 칸 목록이 배열인 판이다.
 * 칸 목록이 배열로 실리지 않은 단계(접근할 수 없는 판 · 없는 판이 그렇다)는 판정하지 않고 받은 그대로 둔다.
 * @param {object} args
 * @param {object} args.inputs 단계 입력 (칸 이름 → 값)
 * @param {Array<{name: string}>} [args.fields] 그 단계 작업판의 additionalInputFields
 * @returns {{ inputs: object, dropped: boolean }}
 */
export function withoutRetiredStepInput({ inputs, fields }) {
  const kept = { inputs, dropped: false };
  if (!Array.isArray(fields) || !inputs || typeof inputs !== 'object') return kept;
  if (fields.some((field) => field?.name === RETIRED_REFERENCE_KEY)) return kept;
  const value = inputs[RETIRED_REFERENCE_KEY];
  if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return kept;
  const rest = { ...inputs };
  delete rest[RETIRED_REFERENCE_KEY];
  return { inputs: rest, dropped: true };
}

/**
 * 파이프라인 편집기에서 띄울 알림 — 값을 뺀 단계가 있을 때만 글을 돌려준다.
 * @param {number[]} stepNumbers 값을 뺀 단계의 번호 (1부터)
 * @returns {string|null}
 */
export function retiredStepInputNotice(stepNumbers) {
  if (!Array.isArray(stepNumbers) || stepNumbers.length === 0) return null;
  return `${stepNumbers.join(', ')}단계에 예전 방식으로 넣은 참조 이미지는 불러오지 않았습니다. 저장하면 지워집니다. 참조 이미지는 이미지 칸이 있는 작업판에서 그 칸에 넣을 수 있습니다.`;
}
