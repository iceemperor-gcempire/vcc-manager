// generated — 수정 금지. source: src/utils/logError.js (#1410)
// 재생성: node scripts/sync-log-error-mirror.js
// 오류를 로그로 내보내는 한 곳 (#1410).
//
// 오류 객체를 console 에 그대로 넘기면 객체에 딸린 것이 전부 찍힌다 — HTTP 클라이언트의 오류에는
// 요청 설정(주소 · 헤더 · 본문)과 응답이 통째로 붙어 있다. 그래서 오류는 여기를 거쳐서만 찍고,
// 찍는 항목을 정해 둔다: 종류 · 문구 · HTTP 상태 · 오류 코드 · 스택의 호출 위치.
//
// 규칙: console.* 에는 글 하나만 넘기고, **글에 끼워 넣는 값은 모두 여기 함수를 거친다.**
//   - 값 하나: val(값) — 글 · 수는 한 줄로 잘라 적고, 객체 · 배열은 종류만 적는다
//   - 오류 한 줄: errorMessage(err), 오류와 호출 위치까지: logError(글, err) / logWarn(글, err)
//   - 값 여럿: logFields({ 이름: 값 }), 이름 목록: logKeys(객체)
// 호출하는 쪽이 값을 직접 글로 바꾸지 않으므로, 무엇이 얼마나 찍히는지는 이 파일이 정한다.
// 규칙의 본문은 scripts/log-call-rule.js, 검사는 src/tests/logCallShape.test.js.
//
// 여기서 막지 못하는 것: 오류의 문구(message) 자체에 밖에서 온 글이 들어 있는 경우. 문구는 오류를 만드는 자리에서 정한다.
// (스택을 만든 뒤 문구를 바꾼 오류에서, 옛 문구의 둘째 줄부터가 호출 위치와 똑같이 생겼다면 글만 보고는 가를 수 없다 —
//  그 줄은 호출 위치로 찍힌다. 같은 오류의 옛 문구이고 길이 제한은 그대로 걸린다)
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

/** 한 줄로 — 줄바꿈과 제어 문자를 표시로 바꾼다. 로그 한 줄이 여러 줄처럼 보이게 만들 수 없다 */
// eslint-disable-next-line no-control-regex
const oneLine = (text, max) => clip(text, max).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, '⏎');

const kindOf = (value) => {
  if (value === null || value === undefined) return '<없음>';
  if (typeof value === 'string') return `<글 ${value.length}자>`;
  if (Array.isArray(value)) {
    const { length } = value;
    return Number.isInteger(length) ? `<array ${length}>` : '<array>';
  }
  return `<${typeof value}>`;
};

const isCode = (value) => (typeof value === 'string' && /^[\w.:-]{1,60}$/.test(value)) || Number.isInteger(value);
const isHttpStatus = (value) => Number.isInteger(value) && value >= 100 && value <= 599;

/** 오류에서 찍을 항목을 한 번씩만 읽는다 — 읽을 때마다 값이 달라지는 속성에 두 번 묻지 않는다 */
function readError(err, withStack) {
  if (err === null || err === undefined) return { text: '오류 정보 없음' };
  if (typeof err !== 'object' && typeof err !== 'function') return { text: kindOf(err) };
  if (!(err instanceof Error)) return { text: kindOf(err) };

  // 스택을 먼저 읽는다 — 처음 읽을 때 종류 · 문구를 다시 묻는 엔진이 있어, 그 뒤에 읽은 값이 스택 속 문구와 같다
  const rawStack = withStack ? err.stack : undefined;
  const rawName = err.name;
  const rawMessage = err.message;
  const rawCode = err.code;
  const response = err.response;
  const responseStatus = response && typeof response === 'object' ? response.status : undefined;
  const ownStatus = err.status;
  const ownStatusCode = err.statusCode;
  const cause = err.cause;
  const causeCode = cause && typeof cause === 'object' ? cause.code : undefined;

  const name = typeof rawName === 'string' && /^[\w$]{1,60}$/.test(rawName) ? rawName : 'Error';
  const message = typeof rawMessage === 'string' ? oneLine(rawMessage, MAX_TEXT) : kindOf(rawMessage);
  const parts = [`${name}: ${message}`];
  const status = [responseStatus, ownStatus, ownStatusCode].find(isHttpStatus);
  if (status !== undefined) parts.push(`status=${status}`);
  if (isCode(rawCode)) parts.push(`code=${rawCode}`);
  if (isCode(causeCode)) parts.push(`cause=${causeCode}`);

  let frames = [];
  if (typeof rawStack === 'string') {
    // 스택은 "종류: 문구" 한 덩어리 뒤에 호출 위치가 이어진다. 그 머리를 정확히 떼어 낼 수 있을 때만 뒤를 본다 —
    // 스택을 만든 뒤 문구가 바뀐 오류는 어디까지가 옛 문구인지 알 수 없으므로 호출 위치를 옮기지 않는다
    let rest = '';
    if (typeof rawMessage === 'string' && rawMessage !== '') {
      // 머리는 "종류: 문구" — 첫 줄이 `: 문구` 로 끝날 때만 인정한다 (종류 이름은 무엇이든 될 수 있어 줄바꿈이 없는 짧은 글이면 된다)
      const mark = `: ${rawMessage}`;
      // 종류 이름에 같은 글이 있을 수 있으니 첫 줄에서 가장 뒤의 것을 고른다
      const firstBreak = rawStack.indexOf('\n');
      const firstLineEnd = Math.min(firstBreak < 0 ? rawStack.length : firstBreak, 80);
      const at = rawStack.lastIndexOf(mark, firstLineEnd);
      const tail = at >= 0 ? rawStack.charAt(at + mark.length) : 'x';
      if (at >= 1 && (firstBreak < 0 || at < firstBreak) && (tail === '\n' || tail === '')) rest = rawStack.slice(at + mark.length);
    } else {
      const firstBreak = rawStack.indexOf('\n');
      if (firstBreak >= 0 && /^[\w$]{1,60}:? ?$/.test(rawStack.slice(0, firstBreak))) rest = rawStack.slice(firstBreak);
    }
    // 호출 위치는 `at 함수 (파일:줄:칸)` 이나 `at 파일:줄:칸` 꼴만 — 위치가 없는 줄은 옮기지 않는다
    frames = rest.slice(0, 20000).split('\n').filter((line) => /^\s+at .*:\d+:\d+\)?$/.test(line) || /^\s+at .*\((native|<anonymous>)\)$/.test(line))
      .slice(0, MAX_FRAMES).map((line) => oneLine(line, MAX_FRAME));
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
  try { return readError(err, false).text; } catch { return UNREADABLE; }
}

/**
 * 오류 한 줄에 스택의 호출 위치를 덧붙인다.
 * @param {unknown} err
 * @returns {string}
 */
function describeError(err) {
  try {
    const { text, frames } = readError(err, true);
    return frames && frames.length ? `${text}\n${frames.join('\n')}` : text;
  } catch {
    return UNREADABLE;
  }
}

function fieldValue(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return oneLine(value, MAX_FIELD);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'bigint') return clip(String(value), MAX_KEY);
  if (value instanceof Date) {
    const time = Date.prototype.getTime.call(value);
    return Number.isNaN(time) ? '<날짜 아님>' : new Date(time).toISOString();
  }
  // ObjectId 는 값이 스스로 만드는 글(toString)을 쓰지 않고, 12바이트를 직접 16진수로 적는다
  if (typeof value === 'object' && !Array.isArray(value) && value._bsontype === 'ObjectId') {
    const bytes = value.id;
    if (!(bytes instanceof Uint8Array) || bytes.length !== 12) return '<object>';
    let hex = '';
    for (let i = 0; i < 12; i += 1) hex += ((Number(bytes[i]) & 255) + 256).toString(16).slice(1);
    return hex;
  }
  return kindOf(value);
}

const keyText = (key) => clip(String(key).slice(0, MAX_KEY * 4).replace(/[^\w.$-]/g, '?'), MAX_KEY);

/**
 * 값 하나를 글에 끼워 넣을 꼴로 — 글 · 수 · 날짜 · ObjectId 는 한 줄로 잘라 적고, 그 밖(객체 · 배열 · 함수)은 종류만 적는다.
 * @param {unknown} value
 * @returns {string}
 */
function val(value) {
  try { return fieldValue(value); } catch { return UNREADABLE; }
}

/**
 * 이름을 댄 값만 `이름=값` 으로 늘어놓는다. 값이 객체 · 배열이면 풀지 않고 종류만 적는다 —
 * 무엇을 찍을지는 호출하는 쪽이 이름으로 고른다.
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
function logFields(record) {
  try {
    if (!record || typeof record !== 'object') return '';
    if (Array.isArray(record)) return kindOf(record);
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
    if (Array.isArray(record)) return kindOf(record);
    const keys = Object.keys(record);
    const shown = keys.slice(0, MAX_ENTRIES).map(keyText).join(',');
    return keys.length > MAX_ENTRIES ? `${shown},…(${keys.length}개)` : shown;
  } catch {
    return UNREADABLE;
  }
}

const line = (message, err) => {
  const label = typeof message === 'string' ? oneLine(message, MAX_LABEL) : (message === undefined || message === null ? '' : kindOf(message));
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

export { logError, logWarn, describeError, errorMessage, val, logFields, logKeys };
