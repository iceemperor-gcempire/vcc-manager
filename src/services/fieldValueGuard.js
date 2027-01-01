// 작업판 칸이 허용하지 않는 값으로 들어온 실행을 막는다 (#1163).
//
// 웹 화면은 선택 칸에서 선택지만 고르게 하지만, API·MCP 호출과 예전 작업의 재시도는 화면을 거치지 않는다.
// 판 작성자가 선택지로 정한 범위(길이·스텝·해상도 등)를 그대로 넘겨 워크플로에 넣으면 실패하거나, 서버가
// 멈추는 조건에 닿는다 (#1303 — pi-H3 판의 길이를 5초로 줄였어도 API 로는 15초를 보낼 수 있었다).
//
// 여기서 보는 것은 값이 정해진 칸뿐이다.
//   select  — 선택지에 있는 값인가
//   number  — 숫자인가, 판이 정한 최솟값·최댓값 안인가
// 모델·LoRA 칸은 폴더·목록 검사가 따로 있고(modelFolderGuard · loraFolderGuard), 첨부 칸은 소유 검사가 있다.
//
// 조용히 기본값으로 바꾸지 않고 거절한다 — 요청한 것과 다른 결과가 나오면 원인을 알기 어렵다.

// 보는 값은 실행기가 쓰는 그 값이다 — 칸마다 값 하나를 읽는 곳(jobFieldValues, #1435)에서 읽는다.
// 칸을 보내지 않으면 판 기본값이 쓰이므로 기본값도 본다 — 판을 고치며 선택지에서 기본값을 빼 두면, 칸을 생략한
// API 호출만 그 값으로 도는 일이 생긴다.
// 빈 값은 OpenAI 이미지 처리기가 사용하는 기본값이 있으면 그 값을 검사한다. 작업 절차 · 파이프라인의 사전 입력에서 빈 값은
// "선택 없음" 이고, 그 처리는 예전 그대로다.

const { jobValuesOf, plain } = require('./jobFieldValues');

// 실행기는 숫자 칸을 parseFloat 로 읽는다. "0x2" · "3abc" 처럼 Number 와 parseFloat 가 다르게 읽는 글자는 받지 않는다
const NUMERIC_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

const describe = (field, value) => {
  const shown = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `지원하지 않는 값입니다: ${field.label || field.name} = ${shown.length > 80 ? `${shown.slice(0, 80)}…` : shown}`;
};

/**
 * @param {Object} workboard — additionalInputFields 를 가진 작업판
 * @param {Object} inputData — 생성 작업의 입력 (대기열에 넣으려고 만든 값, 또는 저장된 작업의 입력)
 * @returns {string|null} 막을 때 사용자에게 보일 메시지, 통과면 null
 */
function findFieldValueViolation(workboard, inputData) {
  const values = jobValuesOf(workboard, inputData);
  const openAI = ['OpenAI', 'OpenAI Compatible'].includes(workboard?.serverId?.serverType || workboard?.serverType);
  for (const field of values.fields) {
    if (field.type === 'boolean') {
      const raw = plain(values.of(field.name));
      if (raw !== null && typeof raw === 'object') return describe(field, raw);
    }
    if (field.type !== 'select' && field.type !== 'number') continue;
    // 싸인 값은 실행기처럼 한 겹만 벗긴다. 빈 값인지는 벗긴 그 값으로 본다 — 두 겹으로 싼 값을 빈 값으로 읽지 않는다
    const useDefault = openAI && ['quality', 'output_format', 'background', 'output_compression',
      'complexity', 'frame_count', 'frame_duration_ms', 'svg_model'].includes(field.name);
    const value = plain(useDefault ? values.openAIParam(field.name) : values.of(field.name));
    if (value === undefined || value === null || value === '') continue;

    if (field.type === 'select') {
      if (typeof value === 'object') return describe(field, value);
      const options = field.options || [];
      if (options.length === 0) continue; // 선택지를 정하지 않은 칸은 범위가 없다
      // 선택지 값은 글자로 저장된다 — 숫자 4 와 "4" 는 같은 값으로 본다
      if (!options.some((o) => String(o.value) === String(value))) return describe(field, value);
      continue;
    }

    // number — queueService 는 숫자가 아닌 값을 0 으로 바꿔 넣는다. 여기서 먼저 막는다
    const n = typeof value === 'number' ? value : (typeof value === 'string' && NUMERIC_TEXT.test(value.trim()) ? Number(value) : NaN);
    if (!Number.isFinite(n)) return describe(field, value);
    const { min, max } = field.validation || {};
    if (typeof min === 'number' && n < min) return describe(field, value);
    if (typeof max === 'number' && n > max) return describe(field, value);
  }
  return null;
}

module.exports = { findFieldValueViolation };
