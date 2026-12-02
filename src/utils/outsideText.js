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

/** 비밀 값이 글에 나타날 수 있는 꼴들 */
function formsOf(secret) {
  const forms = new Set([secret]);
  try { forms.add(encodeURIComponent(secret)); } catch { /* 인코딩할 수 없는 값은 그대로만 본다 */ }
  const b64 = Buffer.from(secret, 'utf8').toString('base64');
  forms.add(b64);
  forms.add(b64.replace(/=+$/, ''));
  return [...forms].filter((form) => form.length >= MIN_SECRET);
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
    for (const secret of Array.isArray(secrets) ? secrets : []) {
      if (typeof secret !== 'string' || secret.length < MIN_SECRET) continue;
      for (const form of formsOf(secret)) out = out.replace(new RegExp(escapeRegExp(form), 'g'), MASK);
    }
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
    const at = message.match(/position (\d{1,12})/);
    const line = message.match(/line (\d{1,9}) column (\d{1,9})/);
    if (at && line) return `position ${at[1]}, line ${line[1]} column ${line[2]}`;
    if (at) return `position ${at[1]}`;
    return line ? `line ${line[1]} column ${line[2]}` : '';
  } catch {
    return '';
  }
}

module.exports = { outsideText, jsonErrorPlace, MASK };
