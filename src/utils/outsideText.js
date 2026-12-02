// 밖에서 온 글(외부 서버의 오류 문구 등)을 우리 오류 문구 · 작업 기록에 넣기 전에 거치는 곳.
//
// 외부 서버가 돌려준 문구는 사용자가 원인을 아는 데 필요하지만, 그 안에 무엇이 들어 있을지는 그 서버가 정한다 —
// 우리가 보낸 인증 값을 그대로 되돌려 적는 서버도 있다. 오류 문구는 로그 · 작업 기록 · 대기열의 실패 사유 · 화면까지 가므로,
// 여기서 세 가지를 한다:
//   1. 우리가 보낸 비밀 값(호출하는 쪽이 넘긴다)이 글에 있으면 가린다 — 그대로, 주소 인코딩, base64 꼴
//   2. 한 줄로 만든다
//   3. 길이를 자른다
// 던지지 않는다. 글이 아니면 빈 글을 돌려준다.

const MASK = '<가림>';
const DEFAULT_MAX = 500;
const MIN_SECRET = 6;   // 이보다 짧은 값은 가리지 않는다 — 평범한 글자와 겹쳐 문구를 망가뜨린다

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 글자 그대로 찾는 정규식. 다만 %xx 의 16진수 두 글자는 대소문자를 가리지 않는다 (같은 값을 두 가지로 적을 수 있다) */
const patternOf = (form) => escapeRegExp(form).replace(/%([0-9A-Fa-f])([0-9A-Fa-f])/g, (_m, a, b) => {
  const either = (ch) => (/[a-f]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : ch);
  return `%${either(a)}${either(b)}`;
});

/** 비밀 값이 글에 나타날 수 있는 꼴들 */
function formsOf(secret) {
  const forms = new Set([secret]);
  try {
    const encoded = encodeURIComponent(secret);
    forms.add(encoded);
    forms.add(encoded.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));   // 소문자로 적는 쪽도 있다
    forms.add(encoded.replace(/%20/g, '+'));                                // 폼 인코딩
  } catch { /* 인코딩할 수 없는 값은 그대로만 본다 */ }
  const b64 = Buffer.from(secret, 'utf8').toString('base64');
  for (const form of [b64, b64.replace(/=+$/, '')]) {
    forms.add(form);
    forms.add(form.replace(/\+/g, '-').replace(/\//g, '_'));               // base64url
  }
  return [...forms].filter((form) => form.length >= MIN_SECRET);
}

/**
 * 이 호출에 우리가 보낸 인증 값들 — 키, 그리고 서버 주소에 적힌 사용자 정보(주소에 `사용자:비밀번호@` 가 있으면
 * HTTP 클라이언트가 그것으로 Basic 인증을 보낸다).
 * @param {string|null|undefined} serverUrl
 * @param {...(string|null|undefined)} keys
 * @returns {string[]}
 */
function sentSecrets(serverUrl, ...keys) {
  const out = keys.filter((key) => typeof key === 'string' && key);
  let u = null;
  try { u = new URL(String(serverUrl || '')); } catch { return out; }   // 주소로 읽히지 않으면 주소에서 보낸 값도 없다
  const decode = (text) => { try { return decodeURIComponent(text); } catch { return text; } };
  const user = decode(u.username);
  const pass = decode(u.password);
  if (!user && !pass) return out;
  // 주소에 적힌 그대로와 풀어 읽은 것, Basic 인증에 실리는 `사용자:비밀번호`(한쪽이 비어도 그 꼴로 나간다)
  out.push(`${user}:${pass}`, `${u.username}:${u.password}@`);
  // 비밀번호는 따로도 가린다. 사용자 이름만은 가리지 않는다 — 평범한 낱말일 수 있어 문구를 망가뜨린다
  for (const part of [pass, u.password]) if (part) out.push(part);
  return out;
}

/**
 * @param {unknown} text 밖에서 온 글
 * @param {{ secrets?: Array<string|null|undefined>, max?: number }} [options] secrets: 이 호출에 우리가 보낸 비밀 값
 * @returns {string}
 */
function outsideText(text, options) {
  try {
    const { secrets = [], max = DEFAULT_MAX } = options || {};
    if (typeof text !== 'string' || text === '') return '';
    let out = text;
    // 긴 꼴부터 가린다 — 한 값이 다른 값의 앞부분이면 짧은 쪽을 먼저 가렸을 때 뒷부분이 남는다
    const forms = new Set();
    for (const secret of Array.isArray(secrets) ? secrets : []) {
      if (typeof secret !== 'string' || secret.length < MIN_SECRET) continue;
      formsOf(secret).forEach((form) => forms.add(form));
    }
    for (const form of [...forms].sort((a, b) => b.length - a.length)) out = out.replace(new RegExp(patternOf(form), 'g'), MASK);
    // eslint-disable-next-line no-control-regex
    out = out.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
    const limit = Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX;
    return out.length > limit ? `${out.slice(0, limit)}…(${out.length}자)` : out;
  } catch {
    return '';
  }
}

/**
 * JSON 을 읽다 난 오류에서 "어디서 틀렸는지"만 꺼낸다 (예: `position 123`). 없으면 빈 글.
 * JSON.parse 의 오류 문구에는 읽던 원문의 조각이 들어가므로 문구를 그대로 옮기지 않는다.
 * @param {unknown} err
 */
function jsonErrorPlace(err) {
  try {
    const message = err && typeof err.message === 'string' ? err.message : '';
    // 엔진이 문구 끝에 붙이는 꼴만 읽는다 — 읽던 원문 안에 같은 글자가 있어도 위치로 읽지 않는다
    const found = message.match(/ at position (\d{1,12})(?: \(line (\d{1,9}) column (\d{1,9})\))?$/);
    if (!found) return '';
    return found[2] ? `position ${found[1]}, line ${found[2]} column ${found[3]}` : `position ${found[1]}`;
  } catch {
    return '';
  }
}

/**
 * 인증 값을 실은 요청에 펼쳐 넣는 옵션 — 리다이렉트를 따르지 않는다.
 * 따라가면 우리가 보낸 인증 값이 처음 정한 주소가 아닌 곳으로 갈 수 있다. 어느 헤더가 어느 조건에서 넘어가는지는
 * HTTP 클라이언트와 프록시 설정에 따라 달라서, 넘어가는 것 자체를 막는다. 서버가 다른 주소로 넘기려 하면
 * 요청은 3xx 로 실패한다 — 서버 주소를 최종 주소로 적으면 된다.
 */
const NO_REDIRECT = Object.freeze({ maxRedirects: 0 });

module.exports = { outsideText, jsonErrorPlace, sentSecrets, NO_REDIRECT, MASK };
