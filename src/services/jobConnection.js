// 작업을 실행하는 순간에 서버 연결 정보를 읽는다 (#1411).
//
// 대기열에 넣는 작업 데이터에는 식별자만 둔다 — 서버 주소와 키를 넣어 두면 대기열(Redis)에 평문으로 남고,
// 넣은 뒤에 서버 설정을 고쳐도 옛 값으로 실행된다. 그래서 주소와 키는 실행하는 쪽이 **같은 서버 문서에서 함께** 읽는다.

const Server = require('../models/Server');
const Workboard = require('../models/Workboard');
const { serverApiKey } = require('../utils/serverSecrets');
const { val } = require('../utils/logError');

/**
 * @param {{ serverId?: string, workboardId?: string }} ref 대기열 작업 데이터의 식별자
 * @returns {Promise<{ serverUrl: string, apiKey: string|null|undefined, timeout: number|undefined }>}
 */
async function resolveJobConnection({ serverId, workboardId } = {}) {
  if (serverId) {
    const server = await Server.findById(serverId).select('serverUrl configuration').lean();
    if (!server) throw new Error('작업판에 연결된 서버를 찾을 수 없습니다. 서버가 삭제됐는지 확인하세요.');
    return { serverUrl: server.serverUrl, apiKey: serverApiKey(server), timeout: server.configuration?.timeout };
  }
  // 서버를 따로 등록하기 전에 만든 작업판 — 주소만 판에 적혀 있고 키는 없다
  if (workboardId) {
    const workboard = await Workboard.findById(workboardId).select('serverUrl').lean();
    if (workboard?.serverUrl) {
      console.log(`[jobConnection] 서버 문서가 없는 작업판 ${val(workboardId)} — 판에 적힌 주소를 쓴다`);
      return { serverUrl: workboard.serverUrl, apiKey: undefined, timeout: undefined };
    }
  }
  throw new Error('작업을 실행할 서버 정보를 찾을 수 없습니다.');
}

module.exports = { resolveJobConnection };
