// 밖으로 나가는 HTTP 요청의 뒷받침 장치 (#1412).
//
// 인증 값을 실은 요청은 리다이렉트를 따르지 않는다 — 따라가면 그 값이 처음 정한 주소가 아닌 곳으로 갈 수 있다.
// 호출하는 자리마다 NO_REDIRECT 를 적지만(utils/outsideText), 빠뜨린 자리와 "주소에 사용자 정보가 든 요청"
// (HTTP 클라이언트가 Basic 인증으로 바꿔 보낸다)을 여기서 한 번 더 잡는다.

const axios = require('axios');

const CREDENTIAL_HEADERS = ['authorization', 'x-goog-api-key', 'x-api-key', 'proxy-authorization', 'cookie'];

/** 이 요청이 인증 값을 싣고 나가는가 */
function carriesCredentials(config) {
  if (!config) return false;
  if (config.auth) return true;
  const headers = config.headers || {};
  const names = typeof headers.toJSON === 'function' ? Object.keys(headers.toJSON()) : Object.keys(headers);
  if (names.some((name) => CREDENTIAL_HEADERS.includes(String(name).toLowerCase()) && headers[name] !== undefined && headers[name] !== null && headers[name] !== '')) return true;
  try {
    const url = new URL(String(config.url || ''), config.baseURL || undefined);
    return url.username !== '' || url.password !== '';
  } catch {
    return false;
  }
}

function guard(config) {
  if (carriesCredentials(config)) config.maxRedirects = 0;
  return config;
}

let installed = false;
/** 기본 axios 에 한 번만 건다 */
function installOutboundGuard() {
  if (installed) return;
  installed = true;
  axios.interceptors.request.use(guard);
}

installOutboundGuard();

module.exports = { installOutboundGuard, carriesCredentials, guard };
