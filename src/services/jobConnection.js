// 작업을 실행하는 순간에 서버 연결 정보를 읽는다 (#1411).
//
// 작업에 적어 두는 것은 서버의 식별자뿐이다 (작업 문서의 실행 명세 — services/jobRun). 서버 주소와 키를 적어 두면 그 사본이 평문으로 남고,
// 넣은 뒤에 서버 설정을 고쳐도 옛 값으로 실행된다. 그래서 서버 종류 · 주소 · 키 · 제한 시간은 실행하는 쪽이
// **같은 서버 문서에서 함께** 읽는다. 종류만 옛 값이고 주소 · 키가 새 값이면, 새 키를 옛 방식으로 보내게 된다.

const Server = require('../models/Server');
const { serverApiKey } = require('../utils/serverSecrets');

const OBJECT_ID = /^[a-f0-9]{24}$/i;

/**
 * 실행 명세에 적힌 서버의 식별자를 읽는다 — 꼴이 틀리면 고정된 안내로 멈춘다.
 * 워커는 서버 문서를 읽기 전에, 꺼낸 작업을 다시 판정하는 자리에서 먼저 부른다 (#1452 — 판의 지금 서버가 이 식별자의 서버여야 한다)
 * @param {{ serverId?: string }} ref 작업의 실행 명세에 적힌 서버의 식별자
 * @returns {string}
 */
function specServerId({ serverId } = {}) {
  // 식별자의 꼴을 먼저 본다 — 틀린 값을 DB 에 넘기면 그 값이 실린 오류가 작업 기록까지 간다
  if (typeof serverId !== 'string' || !OBJECT_ID.test(serverId)) {
    throw new Error('작업을 실행할 서버 정보를 찾을 수 없습니다. 작업판에 서버가 연결돼 있는지 확인하세요.');
  }
  return serverId;
}

/**
 * @param {{ serverId?: string }} ref 작업의 실행 명세에 적힌 서버의 식별자
 * @returns {Promise<{ serverType: string, serverUrl: string, apiKey: string|null|undefined, timeout: number|undefined }>}
 */
async function resolveJobConnection(ref) {
  const serverId = specServerId(ref);
  // lean 으로 읽지 않는다 — 제한 시간처럼 스키마가 채워 주는 기본값을 그대로 받는다
  const server = await Server.findById(serverId).select('serverType serverUrl configuration');
  if (!server) throw new Error('작업판에 연결된 서버를 찾을 수 없습니다. 서버가 삭제됐는지 확인하세요.');
  const serverUrl = typeof server.serverUrl === 'string' ? server.serverUrl.trim().replace(/\/+$/, '') : '';
  // 주소가 비면 멈춘다 — 빈 주소를 서비스의 공개 기본 주소로 바꿔 키를 보내는 일이 없게
  if (!serverUrl) throw new Error('작업판에 연결된 서버의 주소가 비어 있습니다. 서버 설정을 확인하세요.');
  return {
    serverType: server.serverType,
    serverUrl,
    apiKey: serverApiKey(server),
    timeout: server.configuration?.timeout,
  };
}

module.exports = { resolveJobConnection, specServerId };
