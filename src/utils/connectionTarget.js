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
function describeConnectionTarget(url) {
  if (typeof url !== 'string' || !url) return '(주소 없음)';
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ''}`;
  } catch {
    return '(읽을 수 없는 주소)';
  }
}

module.exports = { describeConnectionTarget };
