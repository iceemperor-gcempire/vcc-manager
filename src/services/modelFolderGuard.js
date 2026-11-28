// 판의 베이스 모델 제한 밖의 모델로 들어온 실행을 막는다 — 모델 폴더(#1086)와 노출 목록(#1261).
//
// 모델 선택 목록은 판의 폴더 제한으로 걸러지지만, API·MCP 호출과 예전 작업의 재시도는 목록을 거치지
// 않는다. 짝이 안 맞는 모델이 ComfyUI 까지 가면 원인을 알기 어려운 오류로 실패한다(10-20 Qwen 판에
// Z-Image 모델이 들어가 normalized_shape 오류). 판단은 파일 경로만으로 한다 — 모델 종류 제한은
// Civitai 정보가 없으면 판단할 수 없어 여기서 막지 않는다.

const { getModelValue } = require('../utils/customFieldHelpers');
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
  // 워크플로에 실제로 들어갈 값 — queueService 도 같은 함수로 모델 칸을 채운다 (#1174)
  const model = valueOf(getModelValue(workboard, inputLike || {}));
  if (!model || typeof model !== 'string') return null; // 비었으면 필수값 검사가 막는다
  if (folders.length > 0 && !isInModelFolders(model, folders)) {
    return `이 작업판은 ${folders.join(', ')} 폴더의 모델만 쓸 수 있습니다 (받은 모델: ${model}). 모델 선택 목록에서 다시 골라 주세요.`;
  }
  return findModelWhitelistViolation(workboard, model);
}

module.exports = { findModelFolderViolation, findModelWhitelistViolation };
