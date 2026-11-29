// 판의 베이스 모델 제한 밖의 모델로 들어온 실행을 막는다 — 모델 폴더(#1086)와 노출 목록(#1261).
//
// 모델 선택 목록은 판의 폴더 제한으로 걸러지지만, API·MCP 호출과 예전 작업의 재시도는 목록을 거치지
// 않는다. 짝이 안 맞는 모델이 ComfyUI 까지 가면 원인을 알기 어려운 오류로 실패한다(10-20 Qwen 판에
// Z-Image 모델이 들어가 normalized_shape 오류). 판단은 파일 경로만으로 한다 — 모델 종류 제한은
// Civitai 정보가 없으면 판단할 수 없어 여기서 막지 않는다.

const { FIELD_ROLES } = require('../constants/fieldRoles');
const { isInModelFolders } = require('../utils/modelFolders');
const { comparableModelPath } = require('../utils/modelPath');

const valueOf = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);

/**
 * 판이 노출 목록(`modelExposurePolicy: 'whitelist'`)을 쓰면, 목록에 없는 모델로 들어온 실행을 막는다 (#1261).
 * 목록은 웹 화면의 모델 선택 목록만 걸렀고, API · MCP · 재시도는 목록 밖 모델을 그대로 받았다.
 * 판을 만든 사람이 막으려던 조합(예: 가속이 든 모델을 가속 LoRA 판에서 돌리기)이 그 길로는 그대로 됐다.
 *
 * - 경로 구분자(`/` · `\\`)와 대소문자는 가리지 않는다 — 폴더 제한과 같은 기준이다
 * - 목록이 비어 있으면 어떤 모델도 통과하지 못한다 (모델 선택 목록도 0개를 보여 준다)
 * @returns {string|null} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
function findModelWhitelistViolation(workboard, model) {
  if (!workboard || workboard.modelExposurePolicy !== 'whitelist') return null;
  const list = Array.isArray(workboard.modelWhitelist) ? workboard.modelWhitelist : [];
  const wanted = comparableModelPath(model);
  if (list.some((allowed) => comparableModelPath(allowed) === wanted)) return null;
  return `이 작업판은 정해 둔 모델만 쓸 수 있습니다 (받은 모델: ${model}). 모델 선택 목록에서 다시 골라 주세요.`;
}

/**
 * 이 요청에서 베이스 모델로 쓰일 수 있는 값을 모은다 (#1261).
 *
 * 모델 칸의 값은 칸 이름으로 top-level 과 `additionalParams` 양쪽에 올 수 있다. 기록하는 쪽은 top-level 을 먼저,
 * 워크플로에 넣는 쪽은 `additionalParams` 를 먼저 본다. 한 자리만 검사하면 "검사는 허용 모델로 통과하고
 * 실행은 다른 자리의 목록 밖 모델로" 가 된다. 그래서 **칸 이름으로 온 값은 양쪽 모두** 검사한다.
 * top-level `aiModel` 은 칸 값이 하나도 없을 때만 쓰인다 (#1174) — 그때만 검사한다.
 * @returns {Array<*>} 비어 있지 않은 후보 값 (모양은 그대로 — 판정하는 쪽이 문자열인지 본다)
 */
function candidateModelValues(workboard, inputLike) {
  const input = inputLike || {};
  const params = input.additionalParams && typeof input.additionalParams === 'object' ? input.additionalParams : {};
  const present = (v) => v !== undefined && v !== null && v !== '';
  const names = new Set(['base_model']);
  for (const f of workboard.additionalInputFields || []) {
    if (f && f.name && (f.type === 'baseModel' || f.role === FIELD_ROLES.MODEL)) names.add(f.name);
  }
  const fromFields = [];
  for (const name of names) fromFields.push(valueOf(input[name]), valueOf(params[name]));
  const used = fromFields.filter(present);
  if (used.length) return used;
  return [valueOf(input.aiModel)].filter(present);
}

/**
 * 판의 베이스 모델 제한(폴더 · 노출 목록) 밖의 모델이면 막는다.
 * 이름은 처음 만든 폴더 제한(#1086)에서 왔다 — 부르는 곳을 늘리지 않으려고 노출 목록(#1261)도 여기서 본다.
 *
 * @param {Object} workboard — allowedModelFolders · modelExposurePolicy · modelWhitelist · additionalInputFields 를 가진 작업판
 * @param {Object} inputLike — 작업 입력 (top-level 또는 additionalParams 에 베이스 모델 값)
 * @returns {string|null} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
function findModelFolderViolation(workboard, inputLike) {
  if (!workboard) return null;
  const folders = Array.isArray(workboard.allowedModelFolders) ? workboard.allowedModelFolders : [];
  const whitelisted = workboard.modelExposurePolicy === 'whitelist';
  if (folders.length === 0 && !whitelisted) return null;
  if (!(workboard.additionalInputFields || []).some((f) => f.type === 'baseModel')) return null;
  // 비었으면 필수값 검사가 막는다. 값이 왔으면 그 모두가 제한 안이어야 한다
  for (const model of candidateModelValues(workboard, inputLike)) {
    // 배열 · 객체는 워크플로에 넣을 때 문자열로 바뀐다 — 판정을 비켜 갈 수 있으므로 받지 않는다
    if (typeof model !== 'string') return '베이스 모델 값의 형식이 올바르지 않습니다. 모델 파일 이름 하나를 문자열로 보내 주세요.';
    if (folders.length > 0 && !isInModelFolders(model, folders)) {
      return `이 작업판은 ${folders.join(', ')} 폴더의 모델만 쓸 수 있습니다 (받은 모델: ${model}). 모델 선택 목록에서 다시 골라 주세요.`;
    }
    const whitelistViolation = findModelWhitelistViolation(workboard, model);
    if (whitelistViolation) return whitelistViolation;
  }
  return null;
}

module.exports = { findModelFolderViolation, findModelWhitelistViolation, candidateModelValues };
