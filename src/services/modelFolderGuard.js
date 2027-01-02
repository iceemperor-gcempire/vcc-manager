// 판의 베이스 모델 제한 밖의 모델로 들어온 실행을 막는다 — 모델 폴더(#1086)와 노출 목록(#1261).
//
// 모델 선택 목록은 판의 폴더 제한으로 걸러지지만, API·MCP 호출과 예전 작업의 재시도는 목록을 거치지
// 않는다. 짝이 안 맞는 모델이 ComfyUI 까지 가면 원인을 알기 어려운 오류로 실패한다(10-20 Qwen 판에
// Z-Image 모델이 들어가 normalized_shape 오류). 판단은 파일 경로만으로 한다 — 모델 종류 제한은
// Civitai 정보가 없으면 판단할 수 없어 여기서 막지 않는다.

const { isInModelFolders } = require('../utils/modelFolders');
const { comparableModelPath } = require('../utils/modelPath');
const { jobValuesOf, plain } = require('./jobFieldValues');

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
 * 보는 값은 실행기가 모델로 쓰는 값 전부다 (#1435) — 칸마다 값 하나를 읽는 곳(jobFieldValues)이 돌려준 값으로:
 * 종류가 baseModel 인 칸마다의 값과, 이름이 base_model 인 칸의 값. 내장 모델 자리({{##base_model##}} · 모델 서버의 model 인자)에는
 * 종류가 baseModel 인 첫 칸의 값이 들어가므로 그 안에 든다. 모델 칸이 없으면 내장 모델 값을 검사한다.
 * 전에는 한 칸의 값이 적힐 수 있는 자리를 모두 모아 검사했다 (#1261): 읽는 자리마다 순서가 달라 한 자리만 보면 비켜 갔기 때문이다.
 *
 * @param {Object} workboard — allowedModelFolders · modelExposurePolicy · modelWhitelist · additionalInputFields 를 가진 작업판
 * @param {Object} inputData — 생성 작업의 입력 (대기열에 넣으려고 만든 값, 또는 저장된 작업의 입력)
 * @returns {string|null} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
function findModelFolderViolation(workboard, inputData) {
  if (!workboard) return null;
  const folders = Array.isArray(workboard.allowedModelFolders) ? workboard.allowedModelFolders : [];
  const whitelisted = workboard.modelExposurePolicy === 'whitelist';
  if (folders.length === 0 && !whitelisted) return null;
  const values = jobValuesOf(workboard, inputData);
  const modelFields = values.fields.filter((f) => f.type === 'baseModel' || f.name === 'base_model');
  const models = modelFields.map(field => plain(values.of(field.name)));
  if (!models.length) models.push(plain(values.model));
  for (const model of models) {
    // 비었으면 필수값 검사가 막는다
    if (model === undefined || model === null || model === '') continue;
    // 배열 · 객체는 워크플로에 넣을 때 문자열로 바뀐다 — 판정을 비켜 갈 수 있으므로 받지 않는다
    if (typeof model !== 'string') return '베이스 모델 값의 형식이 올바르지 않습니다. 모델 파일 이름 하나를 문자열로 보내 주세요.';
    const reason = modelFileViolation(workboard, model);
    if (reason) return reason;
  }
  return null;
}

function modelFileViolation(workboard, model) {
  const folders = workboard.allowedModelFolders;
  if (!isInModelFolders(model, folders)) {
    return `이 작업판은 ${folders.join(', ')} 폴더의 모델만 쓸 수 있습니다 (받은 모델: ${model}). 모델 선택 목록에서 다시 골라 주세요.`;
  }
  return findModelWhitelistViolation(workboard, model);
}

module.exports = { modelFileViolation, findModelFolderViolation, findModelWhitelistViolation };
