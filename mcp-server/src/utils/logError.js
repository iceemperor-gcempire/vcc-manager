// generated — 수정 금지. source: src/utils/logError.js (#1410)
// 재생성: node scripts/sync-log-error-mirror.js
// 오류를 로그로 내보내는 한 곳 (#1410).
//
// 오류 객체를 console 에 그대로 넘기면 객체에 딸린 것이 전부 찍힌다 — HTTP 클라이언트의 오류에는
// 요청 설정(주소 · 헤더 · 본문)과 응답이 통째로 붙어 있다. 그래서 오류는 여기를 거쳐서만 찍고,
// 찍는 항목을 정해 둔다: 종류 · 문구 · HTTP 상태 · 오류 코드 · 스택의 호출 위치.
//
// 규칙: console.* 에는 글 하나만 넘긴다.
//   - 오류와 함께 남길 때: logError(글, err) / logWarn(글, err)
//   - 글 안에 오류 한 줄만 넣을 때: errorMessage(err) — err.message 를 직접 넣지 않는다
//   - 값을 여럿 남길 때: logFields({ 이름: 값 }), 이름 목록은 logKeys(객체)
//   - 객체를 통째로 글로 바꾸지 않는다 (JSON.stringify · inspect)
// 규칙의 본문은 scripts/log-call-rule.js, 검사는 src/tests/logCallShape.test.js, 일괄 변환은 scripts/convert-log-calls.js.
//
// 여기 함수들은 **던지지 않는다.** 로그를 남기다 난 예외가 호출한 쪽의 오류 처리를 끊으면 안 된다 —
// 무엇이 들어와도(읽을 때 던지는 속성 · Proxy · 글이 아닌 문구) 정해 둔 글을 돌려준다.
//
// mcp-server/src/utils/logError.js 는 이 파일에서 만든 사본이다 (scripts/sync-log-error-mirror.js).

const MAX_TEXT = 2000;
const MAX_LABEL = 500;
const MAX_FIELD = 200;
const MAX_FRAME = 300;
const MAX_FRAMES = 12;
const MAX_ENTRIES = 30;
const MAX_KEY = 60;
const UNREADABLE = '<읽을 수 없는 값>';

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}…(${text.length}자)` : text);

const kindOf = (value) => {
  if (value === null || value === undefined) return '<없음>';
  if (typeof value === 'string') return `<글 ${value.length}자>`;
  if (Array.isArray(value)) return `<array ${value.length}>`;
  return `<${typeof value}>`;
};

const isCode = (value) => (typeof value === 'string' && /^[\w.:-]{1,60}$/.test(value)) || Number.isInteger(value);
const isHttpStatus = (value) => Number.isInteger(value) && value >= 100 && value <= 599;

/** 오류에서 찍을 항목을 한 번씩만 읽는다 — 읽을 때마다 값이 달라지는 속성에 두 번 묻지 않는다 */
function readError(err) {
  if (err === null || err === undefined) return { text: '오류 정보 없음' };
  if (typeof err !== 'object' && typeof err !== 'function') return { text: kindOf(err) };
  if (!(err instanceof Error)) return { text: kindOf(err) };

  const rawName = err.name;
  const rawMessage = err.message;
  const rawCode = err.code;
  const response = err.response;
  const responseStatus = response && typeof response === 'object' ? response.status : undefined;
  const ownStatus = err.status;
  const ownStatusCode = err.statusCode;
  const cause = err.cause;
  const causeCode = cause && typeof cause === 'object' ? cause.code : undefined;
  const rawStack = err.stack;

  const name = typeof rawName === 'string' && /^[\w$]{1,60}$/.test(rawName) ? rawName : 'Error';
  const message = typeof rawMessage === 'string' ? clip(rawMessage, MAX_TEXT) : kindOf(rawMessage);
  const parts = [`${name}: ${message}`];
  const status = [responseStatus, ownStatus, ownStatusCode].find(isHttpStatus);
  if (status !== undefined) parts.push(`status=${status}`);
  if (isCode(rawCode)) parts.push(`code=${rawCode}`);
  if (isCode(causeCode)) parts.push(`cause=${causeCode}`);

  let frames = [];
  if (typeof rawStack === 'string') {
    // 스택은 "종류: 문구" 뒤에 호출 위치가 이어진다. 문구에 든 줄이 호출 위치처럼 보여도 옮기지 않도록 문구 뒤부터 본다
    const at = typeof rawMessage === 'string' && rawMessage ? rawStack.indexOf(rawMessage) : -1;
    const rest = at >= 0 ? rawStack.slice(at + rawMessage.length) : rawStack;
    frames = rest.split('\n').filter((line) => /^\s+at \S/.test(line)).slice(0, MAX_FRAMES).map((line) => clip(line, MAX_FRAME));
  }
  return { text: parts.join(' '), frames };
}

/**
 * 오류 한 줄 — 종류 · 문구 · 상태 · 코드. 글 안에 넣을 때 쓴다.
 * Error 가 아닌 값은 종류만 적는다 (무엇이 들어올지 모르는 자리에서 값을 풀어 쓰지 않는다).
 * @param {unknown} err
 * @returns {string}
 */
function errorMessage(err) {
  try { return readError(err).text; } catch { return UNREADABLE; }
}

/**
 * 오류 한 줄에 스택의 호출 위치를 덧붙인다.
 * @param {unknown} err
 * @returns {string}
 */
function describeError(err) {
  try {
    const { text, frames } = readError(err);
    return frames && frames.length ? `${text}\n${frames.join('\n')}` : text;
  } catch {
    return UNREADABLE;
  }
}

function fieldValue(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return clip(value, MAX_FIELD);
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '<날짜 아님>' : value.toISOString();
  if (typeof value === 'object' && value._bsontype === 'ObjectId') {
    const hex = String(value);
    return /^[0-9a-f]{24}$/i.test(hex) ? hex : '<object>';
  }
  return kindOf(value);
}

const keyText = (key) => clip(String(key).replace(/[^\w.$-]/g, '?'), MAX_KEY);

/**
 * 이름을 댄 값만 `이름=값` 으로 늘어놓는다. 값이 객체 · 배열이면 풀지 않고 종류만 적는다 —
 * 무엇을 찍을지는 호출하는 쪽이 이름으로 고른다.
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
function logFields(record) {
  try {
    if (!record || typeof record !== 'object') return '';
    const keys = Object.keys(record);
    const shown = keys.slice(0, MAX_ENTRIES).map((key) => {
      let value;
      try { value = fieldValue(record[key]); } catch { value = UNREADABLE; }
      return `${keyText(key)}=${value}`;
    });
    if (keys.length > MAX_ENTRIES) shown.push(`…(${keys.length}개 중 ${MAX_ENTRIES}개)`);
    return shown.join(' ');
  } catch {
    return UNREADABLE;
  }
}

/**
 * 객체의 이름 목록 — 값은 적지 않는다. 이름도 밖에서 정할 수 있으므로 개수와 길이를 자른다.
 * @param {unknown} record
 * @returns {string}
 */
function logKeys(record) {
  try {
    if (!record || typeof record !== 'object') return '';
    const keys = Object.keys(record);
    const shown = keys.slice(0, MAX_ENTRIES).map(keyText).join(',');
    return keys.length > MAX_ENTRIES ? `${shown},…(${keys.length}개)` : shown;
  } catch {
    return UNREADABLE;
  }
}

const line = (message, err) => {
  const label = typeof message === 'string' ? clip(message, MAX_LABEL) : (message === undefined || message === null ? '' : kindOf(message));
  return `${label} ${describeError(err)}`.trim();
};

/** 오류를 남긴다 (stderr). message 는 어디서 무엇을 하다 났는지 */
function logError(message, err) {
  try { console.error(line(message, err)); } catch { /* 로그를 남기지 못해도 호출한 쪽은 계속한다 */ }
}

/** 경고 수준으로 남긴다 — 계속 진행하는 자리 */
function logWarn(message, err) {
  try { console.warn(line(message, err)); } catch { /* 위와 같다 */ }
}

export { logError, logWarn, describeError, errorMessage, logFields, logKeys };
