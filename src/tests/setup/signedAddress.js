/**
 * 응답에 실린 서명 주소를 알아보는 도우미 (#1419) — 미디어 주소의 테스트가 함께 쓴다.
 *
 * 서명 주소는 `/api/files<경로>?expires=<초>&sig=<서명>` 꼴의 글이다. "지금 유효하다"는 실제 검증 함수(verifySignature)로 본다 —
 * 꼴만 맞고 서명이 틀린 글 · 기한이 지난 글은 유효한 주소로 세지 않는다.
 */
const { verifySignature } = require('../../utils/signedUrl');

const SIGNED = /\/api\/files(\/[^?\s"]+)\?expires=(\d+)&sig=([0-9a-f]+)/g;

/** 글 안의, 지금 유효한 서명 주소가 가리키는 저장 경로들 (`/uploads/…`) */
function liveTargetsIn(text) {
  const found = [];
  for (const [, filePath, expires, sig] of String(text).matchAll(SIGNED)) {
    if (verifySignature(filePath, expires, sig).valid === true) found.push(`/uploads${filePath}`);
  }
  return found;
}

/** 그 값이 통째로, 그 저장 경로에 대한 지금 유효한 서명 주소인가 */
function liveFor(value, stored) {
  if (typeof value !== 'string' || !/^\/api\/files\/[^?\s"]+\?expires=\d+&sig=[0-9a-f]+$/.test(value)) return false;
  const targets = liveTargetsIn(value);
  return targets.length === 1 && targets[0] === stored;
}

// 값 안의 글 — [자리, 글] 의 목록. 객체는 점으로, 목록은 `[번호]` 로 잇는다
function textsIn(value, prefix = '') {
  if (typeof value === 'string') return [[prefix, value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => textsIn(item, `${prefix}[${index}]`));
  if (value !== null && typeof value === 'object') {
    return Object.keys(value).flatMap((name) => textsIn(value[name], prefix ? `${prefix}.${name}` : name));
  }
  return [];
}

/**
 * 값 안에 실린, 지금 유효한 서명 주소 전부 — `{ 자리: 그 주소가 가리키는 저장 경로 }`.
 * 글의 일부로 든 주소도 센다 (한 글에 여럿이면 목록으로 적는다). 응답으로 나간 꼴(res.body)에서 센다.
 */
function liveAddressesIn(value) {
  const out = {};
  for (const [at, text] of textsIn(value)) {
    const targets = liveTargetsIn(text);
    if (targets.length === 1) [out[at]] = targets;
    if (targets.length > 1) out[at] = targets;
  }
  return out;
}

module.exports = { liveFor, liveAddressesIn };
