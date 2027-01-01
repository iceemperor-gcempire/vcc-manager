// 판의 LoRA 폴더 밖의 LoRA 태그로 들어온 실행을 막는다 (#1099).
//
// LoRA 선택 목록은 판의 폴더 제한으로 걸러지지만, 프롬프트에 태그를 직접 적거나 API·MCP 로 부르면
// 목록을 거치지 않는다. 계열이 다른 LoRA 는 ComfyUI 가 `lora key not loaded` 를 로그에만 남기고
// LoRA 없이 그려서, 사용자는 LoRA 가 걸린 줄 안다. 태그는 LoRA 태그 로더와 같은 규칙으로 파일로 푼다
// (utils/loraTags). 허용 목록을 설정하면 서버 캐시에서 확인되지 않는 이름도 거절한다.

const ServerLoraCache = require('../models/ServerLoraCache');
const { isInModelFolders } = require('../utils/modelFolders');
const { extractLoraTagNames, resolveLoraTag } = require('../utils/loraTags');
const { jobValuesOf, plain, pinnedLora } = require('./jobFieldValues');

/**
 * @param {Object} workboard — allowedLoraFolders · serverId 를 가진 작업판
 * @param {string} prompt — LoRA 태그가 들어가는 프롬프트
 * @param {{ loraFilenames?: string[] }} [opts] — 서버 LoRA 목록 (없으면 서버 LoRA 캐시에서 읽는다)
 * @returns {Promise<string|null>} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
async function findLoraFolderViolation(workboard, prompt, { loraFilenames, inputData } = {}) {
  const folders = workboard && workboard.allowedLoraFolders;
  const restricted = workboard?.loraExposurePolicy === 'whitelist';
  if (!restricted && !folders?.length) return null;
  const names = extractLoraTagNames(prompt);
  if (inputData) {
    const values = jobValuesOf(workboard, inputData);
    names.push(...extractLoraTagNames(values.negativePrompt));
    for (const field of values.fields) {
      if (['string', 'select'].includes(field.type) && values.fieldEnabled(field)) {
        names.push(...extractLoraTagNames(plain(values.of(field.name))));
      }
    }
  }
  if (names.length === 0) return null;

  let filenames = loraFilenames;
  if (!filenames) {
    const serverId = workboard.serverId && workboard.serverId._id ? workboard.serverId._id : workboard.serverId;
    if (!serverId) return restricted ? 'LoRA 허용 목록을 확인할 수 없습니다.' : null;
    const cache = await ServerLoraCache.findOne({ serverId }).select('loraModels.filename').lean();
    filenames = (cache && cache.loraModels ? cache.loraModels : []).map((l) => l.filename);
  }

  const outside = [];
  for (const name of names) {
    const file = resolveLoraTag(name, filenames);
    if (restricted && (!file || !workboard.loraWhitelist?.includes(file))) return '허용 목록에 있는 LoRA 태그만 사용할 수 있습니다.';
    if (file && !isInModelFolders(file, folders) && !outside.includes(file)) outside.push(file);
  }
  if (outside.length === 0) return null;
  return `이 작업판은 ${folders.join(', ')} 폴더의 LoRA 만 쓸 수 있습니다 (받은 LoRA: ${outside.join(', ')}). LoRA 목록에서 다시 골라 주세요.`;
}

/**
 * `lora` 타입 입력 칸의 값이 판의 LoRA 폴더 밖이면 막는다 (#1157).
 * 칸 값은 파일 경로 그대로라 서버 LoRA 목록 없이 판단한다. 판에 칸이 여럿이면 모두 본다.
 * 보는 값은 실행기가 쓰는 그 값이다 (#1435) — 칸마다 값 하나를 읽는 곳(jobFieldValues)이 돌려준 값이다.
 *
 * @param {Object} workboard — allowedLoraFolders · additionalInputFields 를 가진 작업판
 * @param {Object} inputData — 생성 작업의 입력 (대기열에 넣으려고 만든 값, 또는 저장된 작업의 입력)
 * @returns {string|null} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
function findLoraFieldViolation(workboard, inputData) {
  const folders = workboard && workboard.allowedLoraFolders;
  const restricted = workboard?.loraExposurePolicy === 'whitelist';
  if (!restricted && !folders?.length) return null;
  const values = jobValuesOf(workboard, inputData);
  for (const field of values.fields) {
    if (field.type !== 'lora') continue;
    const file = plain(values.of(field.name));
    if (!file) continue; // 비었으면 LoRA 를 걸지 않는다 (실행기도 빈 글로 넣는다)
    // 배열 · 객체는 워크플로에 넣을 때 문자열로 바뀐다 — 판정을 비켜 갈 수 있으므로 받지 않는다 (모델 칸과 같다)
    if (typeof file !== 'string') return `「${field.label || field.name}」 칸의 값 형식이 올바르지 않습니다. LoRA 파일 이름 하나를 문자열로 보내 주세요.`;
    const reason = loraFileViolation(workboard, file, field);
    if (reason) return reason;
  }
  return null;
}

function loraFileViolation(workboard, file, field = {}) {
  if (workboard.loraExposurePolicy === 'whitelist' && !pinnedLora(field) && !workboard.loraWhitelist?.includes(file)) {
    return '허용 목록에 있는 LoRA만 사용할 수 있습니다.';
  }
  const folders = workboard.allowedLoraFolders;
  if (isInModelFolders(file, folders)) return null;
  return `이 작업판의 「${field.label || field.name || 'LoRA'}」 칸에는 ${folders.join(', ')} 폴더의 LoRA 만 쓸 수 있습니다 (받은 LoRA: ${file}). LoRA 목록에서 다시 골라 주세요.`;
}

module.exports = { loraFileViolation, findLoraFolderViolation, findLoraFieldViolation };
