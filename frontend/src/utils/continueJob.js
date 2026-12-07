// '계속하기' / '다른 작업판으로 이어가기' 페이로드 생성 (#792).
//
// 이 페이로드는 sessionStorage('continueJobData') 를 거쳐 ImageGeneration 이 소비한다.
// 진입점이 두 곳(JobHistoryPanel · pages/JobHistory)이고 각자 객체를 직접 조립하다가,
// #762 수정이 한쪽에만 적용되어 같은 버그가 다른 경로에 남았다. 계약을 여기 한 곳에 모은다.
//
// 소비 측 계약 (ImageGeneration.js):
//   sameWorkboard    같은 작업판 계속하기 여부. true 면 히스토리의 base_model 을 작업판
//                    기본값보다 우선 복원한다 (#762)
//   prevOutputFormat 이전 작업의 출력 타입. 크로스에서 출력 타입이 다르면 base_model
//                    prefill 을 건너뛴다 (#673)

const KEY = 'continueJobData';

// 결과물이 비디오면 'video', 아니면 'image' (#673)
function outputFormatOf(job) {
  return job?.resultVideos?.length ? 'video' : 'image';
}

/**
 * 같은 작업판에서 계속하기.
 * 히스토리에 남은 모델은 이 작업판에서 실제로 선택됐던 유효값이므로 기본값보다 우선한다.
 */
export function buildSameWorkboardContinue({ workboardId, workboard, job }) {
  return {
    workboardId,
    workboard,
    inputData: job.inputData,
    prevOutputFormat: outputFormatOf(job),
    sameWorkboard: true,
  };
}

/**
 * 다른 작업판으로 이어가기 (크로스).
 * 이전 모델이 새 작업판에서 유효하다는 보장이 없으므로 #673 안전 조건을 그대로 둔다.
 */
export function buildCrossWorkboardContinue({ workboard, job, lastGeneratedMedia }) {
  return {
    workboardId: workboard._id,
    workboard,
    inputData: job.inputData,
    lastGeneratedMedia,
    prevOutputFormat: outputFormatOf(job),
    sameWorkboard: false,
  };
}

/**
 * 작업판을 특정하지 못해 선택 페이지로 보낼 때의 최소 페이로드.
 * base_model 복원 판단에 쓰이는 필드가 없으므로 sameWorkboard 도 없다.
 */
export function buildWorkboardPickerContinue(job) {
  return { inputData: job.inputData, fromJobHistory: true };
}

// 이 저장 내용은 계정의 것이고, 한 탭 안에서 화면을 옮기는 동안만 필요하다 (#1417).
// - 탭마다 따로인 sessionStorage 에 둔다: 브라우저의 다른 탭 · 다음 사용자가 읽을 수 없고, 탭을 닫으면 사라진다.
//   (전에는 모든 탭이 함께 쓰는 localStorage 에 두어, 다른 탭에 남은 앞 계정의 화면이 써 넣은 것이 남았다)
// - 누가 둔 것인지 적어 두고 그 계정일 때만 읽는다: 한 탭에서 계정이 바뀌어 화면을 새로 연 경우.
// 규칙: 이 키는 여기 함수로만 읽고 쓴다 (검사: frontend/src/utils/continueJob.owner.test.js)
const store = () => window.sessionStorage;
// 전에 localStorage 에 두던 것은 읽지 않고 지운다
try { window.localStorage.removeItem(KEY); } catch { /* 저장소를 못 쓰는 환경 */ }

let owner = null;
/** 지금 화면의 계정 — AuthContext 가 넣는다. 없으면(로그인 전) 읽지도 쓰지도 않는다 */
export function setContinueJobOwner(id) { owner = id ? String(id) : null; }
/**
 * 지금 화면의 계정. 저장하기 전에 기다리는 일(작업판 조회 등)이 있는 흐름은 시작할 때 이 값을 잡아 두고,
 * 기다린 뒤에 같은지 본다 — 그 사이 계정이 바뀌었으면 앞 계정의 입력을 새 계정의 것으로 저장하게 된다
 */
export function continueJobOwner() { return owner; }

/** 저장하지 못해도(용량 · 저장소를 못 쓰는 환경) 던지지 않는다 — 화면 이동을 막지 않는다. 이어 하기 입력만 빠진다 */
export function storeContinueJobData(payload) {
  if (!owner) return false;
  // 먼저 지운다 — 저장에 실패했을 때 앞서 둔 다른 입력이 남아 대신 채워지지 않게
  clearContinueJobData();
  try { store().setItem(KEY, JSON.stringify({ ...payload, owner })); return true; } catch { return false; }
}

/** 지금 계정이 둔 내용만 돌려준다. 남의 것 · 주인이 적히지 않은 것 · 깨진 것은 지우고 null */
export function readContinueJobData() {
  let raw = null;
  try { raw = store().getItem(KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const { owner: storedOwner, ...payload } = JSON.parse(raw);
    if (owner && storedOwner === owner) return payload;
  } catch { /* 깨진 값 */ }
  clearContinueJobData();
  return null;
}

export function clearContinueJobData() {
  try { store().removeItem(KEY); } catch { /* 저장소를 못 쓰는 환경 */ }
}

// 작업 입력 최상위의 참고 이미지(inputData.referenceImages)는 v5 에서 없앴다 (#1422). 옛 작업에는 값이 저장돼 있다.
// 계속하기는 그 값을 폼에 옮기지 않고, 원본 작업에 참고 이미지가 있었으면 한 줄 알린다.
// 읽는 값은 저장된 작업의 입력이다 — 그 칸은 목록이거나 null 이고, 서버가 "값이 실렸다"로 읽는 것은 항목이 있는 목록이다
// (실제 스키마로 확인한 표: 백엔드 src/tests/attachmentReferenceCast.test.js)
const RETIRED_REFERENCE_KEY = 'referenceImages';
const RETIRED_REFERENCE_NOTICE = '이전 작업의 참고 이미지는 예전 방식으로 넣은 것이라 불러오지 않았습니다.';

/**
 * 계속하기에서 띄울 알림 — 원본 작업에 옛 참고 이미지가 있었을 때만 글을 돌려준다.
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
    ? `${RETIRED_REFERENCE_NOTICE} 필요하면 이미지를 다시 첨부해 주세요.`
    : `${RETIRED_REFERENCE_NOTICE} 이 작업판에는 이미지를 첨부하는 항목이 없습니다.`;
}

// 옛 작업은 값을 inputData 최상위에 두었다. 지금 작업도 백엔드가 aiModel · imageSize 를 최상위에 적는다 (#1174 · #1221).
const LEGACY_TOP_LEVEL_KEYS = ['aiModel', 'imageSize', 'imageSizes', 'stylePreset', 'upscaleMethod', 'referenceImageMethod'];

const unwrapOption = (v) => (typeof v === 'object' && v !== null && v.value !== undefined ? v.value : v);

/**
 * 계속하기에서 폼의 additionalParams 로 되살릴 값 (#1304).
 * 대상 작업판에 그 이름의 칸이 있을 때만 넣는다. 폼 값은 제출 때 그대로 서버에 가므로,
 * 칸이 없는 값을 넣으면 그 판과 무관한 값이 작업에 저장된다.
 *
 * @param {object} args
 * @param {object} args.inputData 원본 작업의 inputData
 * @param {Array<{name: string}>} args.fields 대상 작업판의 additionalInputFields
 * @param {boolean} args.allowBaseModelPrefill false 면 base_model 은 가져오지 않는다 (#673)
 * @returns {{ values: Record<string, any>, skipped: string[] }} skipped 는 칸이 없어 버린 이름
 */
export function restorableAdditionalParams({ inputData, fields, allowBaseModelPrefill }) {
  const names = new Set((fields || []).map((f) => f.name));
  const values = {};
  const skipped = [];
  const put = (name, raw) => {
    if (raw === undefined || raw === null) return;
    if (!names.has(name)) {
      if (!skipped.includes(name)) skipped.push(name);
      return;
    }
    values[name] = unwrapOption(raw);
  };

  Object.entries(inputData?.additionalParams || {}).forEach(([name, raw]) => {
    if (name === 'base_model' && !allowBaseModelPrefill) return;
    put(name, raw);
  });
  LEGACY_TOP_LEVEL_KEYS.forEach((name) => put(name, inputData?.[name]));

  return { values, skipped };
}
