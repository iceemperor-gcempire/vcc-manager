// 대기열에 기록할 판과 저장 형식의 입력으로 검사한다. 첨부 소유권 검사가 먼저 끝나야 한다.
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { attachmentIdsOf } = require('./attachmentOwnership');
const { jobValuesOf, pinnedLora } = require('./jobFieldValues');
const { findModelFolderViolation, modelFileViolation } = require('./modelFolderGuard');
const { loraFileViolation, findLoraFieldViolation, findLoraFolderViolation } = require('./loraFolderGuard');
const { findFieldValueViolation } = require('./fieldValueGuard');
const { findSilentVideoViolation } = require('./videoAudioGuard');
const { findOrientationViolation } = require('./imageOrientationGuard');

class GenerationInputError extends Error {}

async function checkGenerationInput(workboard, inputData, owners) {
  const values = jobValuesOf(workboard, inputData);
  for (const field of values.fields) {
    if (field.required && ATTACHMENT_FIELD_TYPES.includes(field.type) && values.fieldEnabled(field)
        && !attachmentIdsOf(inputData, field).length) {
      throw new GenerationInputError(`필수 첨부가 누락되었습니다: ${field.label || field.name}`);
    }
  }
  const reason = findFieldValueViolation(workboard, inputData)
    || findModelFolderViolation(workboard, inputData)
    || findLoraFieldViolation(workboard, inputData)
    || await findLoraFolderViolation(workboard, values.prompt, { inputData })
    || await findSilentVideoViolation(workboard, inputData, owners)
    || await findOrientationViolation(workboard, inputData, owners);
  if (reason) throw new GenerationInputError(reason);
}


// 전용 칸 이외에 일반 글·선택 칸도 로더로 연결될 수 있다. 치환 및 조건 분기 후의 입력을 검사한다.
async function checkLoaderInputs(workboard, workflow) {
  // 이중 인용이 불가능한 레거시 템플릿은 치환 뒤에만 JSON이 된다.
  let original;
  try { original = JSON.parse(workboard.workflowData); } catch { original = {}; }
  const texts = [];
  for (const [id, node] of Object.entries(workflow)) {
    const inputs = node?.inputs;
    if (!inputs) continue;
    for (const [key, file] of Object.entries(inputs)) {
      if (typeof file !== 'string' || !file) continue;
      if (file.includes('<lora:')) texts.push(file);
      const template = original[id]?.inputs?.[key];
      // 관리자 고정 경로와 사용자가 선택한 파일을 구분한다.
      if (template === file) continue;
      if (['unet_name', 'ckpt_name'].includes(key)
          || (key === 'model_name' && !/upscale|clip|vae|controlnet/i.test(node.class_type))) {
        const reason = modelFileViolation(workboard, file);
        if (reason) throw new GenerationInputError(reason);
      }
      if (key === 'lora_name') {
        const fixed = workboard.additionalInputFields?.some(f =>
          pinnedLora(f) && (f.formatString || '{{##pinned_lora##}}') === template && f.defaultValue === file);
        if (!fixed) {
          const reason = loraFileViolation(workboard, file);
          if (reason) throw new GenerationInputError(reason);
        }
      }
    }
  }
  if (texts.length) {
    const reason = await findLoraFolderViolation(workboard, texts.join('\n'));
    if (reason) throw new GenerationInputError(reason);
  }
}

module.exports = { GenerationInputError, checkGenerationInput, checkLoaderInputs };
