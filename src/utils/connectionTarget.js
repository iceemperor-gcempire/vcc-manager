// 접속 주소를 로그에 남길 때 쓰는 표기 (#1400).
//
// 접속 주소(redis://:비밀번호@호스트, mongodb://사용자:비밀번호@호스트)를 그대로 찍으면 비밀번호가 로그에 평문으로 남는다 —
// 로그를 모으는 곳과 로그를 붙여 넣은 문의에 그대로 따라간다. 어디에 붙는지만 남긴다.

/**
 * 접속 주소에서 사용자 · 비밀번호 · 경로 · 쿼리를 뺀 "프로토콜//호스트:포트".
 * 읽지 못하는 주소는 원문을 돌려주지 않는다 (원문에 비밀번호가 있을 수 있다).
 * @param {string} url
 * @returns {string}
 */
// 아는 프로토콜만 표기한다 — 주소가 아닌 글("비밀번호:나머지")은 앞부분이 프로토콜로 읽혀 그대로 찍힌다
const KNOWN_PROTOCOLS = new Set(['redis:', 'rediss:', 'mongodb:', 'mongodb+srv:', 'http:', 'https:']);

function describeConnectionTarget(url) {
  if (typeof url !== 'string' || !url) return '(주소 없음)';
  try {
    const u = new URL(url);
    if (!KNOWN_PROTOCOLS.has(u.protocol) || !u.hostname) return '(읽을 수 없는 주소)';
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return '(읽을 수 없는 주소)';
  }
}

/**
 * Redis 접속 주소를 읽어 { host, port, password } 로 준다.
 * 읽지 못하면 **주소를 담지 않은** 오류를 던진다 — `new URL()` 이 던지는 오류는 원문 주소를 `input` 에 담고 있어,
 * 그 오류를 로그에 찍으면 주소 안의 비밀번호가 함께 찍힌다 (#1400).
 * @param {string} url
 * @param {string} [name] 오류 문구에 쓸 설정 이름
 */
function parseRedisUrl(url, name = 'REDIS_URL') {
  let u = null;
  try { u = new URL(url); } catch { u = null; }
  // 호스트를 생략한 주소(redis://, redis:///0)는 지금까지처럼 받는다 — 클라이언트가 빈 호스트를 localhost 로 붙는다
  if (!u || (u.protocol !== 'redis:' && u.protocol !== 'rediss:')) {
    throw new Error(`${name} 을 읽을 수 없습니다 — redis://[:비밀번호@]호스트[:포트] 꼴인지 확인하세요.`);
  }
  return {
    host: u.hostname,
    port: parseInt(u.port, 10) || 6379,
    password: u.password || undefined, // 지금까지처럼 주소에 적힌 그대로 (풀어 읽지 않는다)
  };
}

module.exports = { describeConnectionTarget, parseRedisUrl };
