const { WORKFLOW_VARIABLE_KEYS } = require('../constants/workflowVariables');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');

// 기존 충돌은 그대로 편집할 수 있다. 같은 이름이나 자리의 점유 수가 늘 때만 막는다.
function counts(fields) {
  const seen = new Map();
  function add(key) { seen.set(key, (seen.get(key) || 0) + 1); }
  for (const key of WORKFLOW_VARIABLE_KEYS) add(key);
  for (const field of Array.isArray(fields) ? fields : []) {
    if (!field?.name) continue;
    add('name:' + field.name);
    const slot = field.formatString || `{{##${field.name}##}}`;
    // 작업판의 기본 모델 칸은 내장 모델과 짝을 이룬다.
    if (slot !== '{{##base_model##}}' || (field.name !== 'base_model' && field.type !== 'baseModel')) {
      add(slot);
    } else {
      add('paired:' + slot);
    }
    if (ATTACHMENT_FIELD_TYPES.includes(field.type)) add(`{{##${field.name}_attached##}}`);
  }
  return seen;
}

function newFieldCollision(fields, previous) {
  const before = counts(previous);
  for (const [key, count] of counts(fields)) {
    if (count > 1 && count > (before.get(key) || 0)) {
      return '입력 칸 이름 또는 치환 기호가 겹칩니다. ' + key.replace(/^(name|paired):/, '');
    }
  }
  return null;
}
module.exports = { newFieldCollision };
