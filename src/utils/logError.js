// 오류를 로그로 내보내는 한 곳 (#1410).
//
// 오류 객체를 console 에 그대로 넘기면 객체에 딸린 것이 전부 찍힌다 — HTTP 클라이언트의 오류에는
// 요청 설정(주소 · 헤더 · 본문)과 응답이 통째로 붙어 있다. 그래서 오류는 여기를 거쳐서만 찍고,
// 찍는 항목을 정해 둔다: 종류 · 문구 · HTTP 상태 · 오류 코드 · 스택.
//
// 규칙: console.* 에는 글 하나만 넘긴다. 오류를 함께 남기려면 logError / logWarn 을 쓴다
// (src/tests/logCallShape.test.js 가 소스를 읽어 확인한다).

const MAX_TEXT = 2000;

const clip = (text) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}… (${text.length}자 중 ${MAX_TEXT}자)` : text);

/** 글이면 그대로, 아니면 무엇이었는지만 — 값을 풀어 쓰지 않는다 */
const textOrKind = (value) => {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return `<${Array.isArray(value) ? 'array' : typeof value}>`;
};

const isScalarCode = (value) => (typeof value === 'string' && /^[\w.:-]{1,60}$/.test(value)) || Number.isInteger(value);

/**
 * 오류에서 찍어도 되는 항목만 골라 한 줄(스택이 있으면 여러 줄)로 만든다.
 * Error 가 아닌 값은 종류만 적는다 — 무엇이 들어올지 모르는 자리(외부 응답 · 요청 본문)에서 값이 새지 않게.
 * @param {unknown} err
 * @returns {string}
 */
function describeError(err) {
  if (err === null || err === undefined) return '오류 정보 없음';
  if (typeof err === 'string') return `<글 ${err.length}자>`;
  if (typeof err !== 'object') return `<${typeof err}>`;
  if (!(err instanceof Error) && typeof err.message !== 'string') {
    return `<${Array.isArray(err) ? 'array' : 'object'}>`;
  }

  const name = typeof err.name === 'string' && /^[\w$]{1,60}$/.test(err.name) ? err.name : 'Error';
  const parts = [`${name}: ${clip(textOrKind(err.message))}`];

  const status = err.response?.status ?? err.status ?? err.statusCode;
  if (Number.isInteger(status)) parts.push(`status=${status}`);
  if (isScalarCode(err.code)) parts.push(`code=${err.code}`);

  let text = parts.join(' ');
  if (typeof err.stack === 'string') {
    // 스택의 첫 줄은 "종류: 문구" 의 반복이다. 호출 위치만 덧붙인다
    const frames = err.stack.split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 12);
    if (frames.length) text += `\n${frames.join('\n')}`;
  }
  return text;
}

const line = (message, err) => `${textOrKind(message)} ${describeError(err)}`.trim();

/** 오류를 남긴다 (stderr). message 는 어디서 무엇을 하다 났는지 */
function logError(message, err) {
  console.error(line(message, err));
}

/** 경고 수준으로 남긴다 — 계속 진행하는 자리 */
function logWarn(message, err) {
  console.warn(line(message, err));
}

module.exports = { logError, logWarn, describeError };
