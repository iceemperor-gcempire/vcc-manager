// 서버(provider)의 키를 읽는 한 곳 (#1411).
//
// 키는 DB 에 암호문으로 있고, 평문은 **쓰는 그 자리에서만** 만든다. 평문을 만드는 곳이 여럿이면
// 그 값이 어디로 흘러가는지(대기열 · 로그 · 응답) 따라가기 어렵다. 그래서 서버 키의 복호화는 여기서만 한다
// (src/tests/secretReadPlaces.test.js 가 소스를 읽어 확인한다).
//
// 돌려받은 값은 변수에 담아 외부 호출에 바로 넘긴다. 객체에 넣어 저장하거나 다른 곳으로 보내지 않는다.

const { decryptSecret } = require('./secretCrypto');

/**
 * 서버 문서(또는 lean 객체)의 API 키 평문. 키가 없으면 undefined · null 그대로.
 * @param {{ configuration?: { apiKey?: string } } | null | undefined} server
 */
function serverApiKey(server) {
  return decryptSecret(server?.configuration?.apiKey);
}

module.exports = { serverApiKey };
