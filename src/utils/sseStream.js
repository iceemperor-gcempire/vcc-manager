// LLM 서버의 SSE 응답 읽기 — `data:` 줄을 하나씩 넘겨준다.
//
// OpenAI Chat Completions · Responses · Gemini 가 같은 것을 한다 (#769 에서 한 곳으로 모았다):
// - 청크 경계가 글자 중간(한글은 3바이트)이나 줄 중간에 올 수 있다 — 디코더와 버퍼가 다음 청크와 합친다 (#1293)
// - axios 의 timeout 은 응답 머리까지만 본다. 조각 사이의 침묵과 전체 길이에 기한을 둔다 — 연결만 붙들고 있는
//   서버가 턴을 영영 잡아 두지 못하게 (#1340)
// - 스트림의 data 콜백에서 새는 예외는 Promise 로 가지 않고 프로세스의 uncaughtException 으로 간다 (서버가
//   내려간다) — 여기서 잡아 이 호출의 실패로 돌린다 (#1340)

const { StringDecoder } = require('string_decoder');
const { outsideText } = require('./outsideText');

/** 스트림 조각 사이의 침묵 기한 · 스트림 전체 기한 */
const STREAM_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const STREAM_TOTAL_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * @param {Object} stream Node 읽기 스트림 (axios responseType: 'stream' 의 response.data)
 * @param {Object} opts
 * @param {Function} opts.onData (data: string) => boolean — `data:` 뒤의 문자열(앞뒤 공백 제거, 빈 것은 안 준다).
 *   true 를 돌려주면 끝난 것으로 보고 연결을 닫는다 (끝 표시 뒤에도 연결을 열어 두는 서버가 있다). throw 하면 이 호출이 실패한다
 * @param {number} [opts.idleMs] @param {number} [opts.totalMs]
 * @param {Function} [opts.idleError] (초) => 오류 문구 @param {Function} [opts.totalError] (분) => 오류 문구
 * @param {Function} [opts.transportError] (err) => Error — 응답을 받던 중의 전송 오류를 무엇으로 올릴지. 원본 오류를 그대로
 *   올리지 않는다 (밖에서 온 글이다, #1412). 호출자는 자기가 보낸 인증 값을 가리는 것을 넘긴다
 * @returns {Promise<'done'|'end'|'close'>} 어떻게 끝났는지 — 'done' onData 가 true 를 돌려줌, 'end' 스트림이 정상으로 끝남,
 *   'close' 끝 이벤트 없이 연결이 닫힘 (응답이 잘렸을 수 있다 — 받은 것을 믿을지는 호출자가 정한다)
 */
function readSSEData(stream, {
  onData,
  idleMs = STREAM_IDLE_TIMEOUT_MS,
  totalMs = STREAM_TOTAL_TIMEOUT_MS,
  idleError = (sec) => `LLM 서버가 ${sec}초 동안 응답을 보내지 않아 중단했습니다.`,
  totalError = (min) => `LLM 응답이 ${min}분 넘게 이어져 중단했습니다.`,
  transportError = (err) => new Error(`LLM 서버: 응답을 받다가 끊겼습니다 (${outsideText(err?.message, { max: 200 })})`),
}) {
  const decoder = new StringDecoder('utf8');
  let buffer = '';
  return new Promise((resolve, reject) => {
    let settled = false;
    let idle = null;
    let total = null;
    const finish = (err, { destroy = false, how = 'end' } = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(idle);
      clearTimeout(total);
      if ((err || destroy) && typeof stream.destroy === 'function') stream.destroy();
      if (err) reject(err); else resolve(how);
    };
    const arm = () => {
      clearTimeout(idle);
      idle = setTimeout(() => finish(new Error(idleError(Math.round(idleMs / 1000)))), idleMs);
    };
    total = setTimeout(() => finish(new Error(totalError(Math.round(totalMs / 60000)))), totalMs);
    arm();
    stream.on('data', (chunk) => {
      if (settled) return;
      arm();
      try {
        buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let nl;
        // SSE 는 줄 단위 — 청크 경계에서 잘린 줄은 buffer 에 남겨 다음 청크와 합친다. `event:` 줄과 주석은 안 본다
        while ((nl = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data) continue;
          if (onData(data)) { finish(null, { destroy: true, how: 'done' }); return; }
        }
      } catch (e) {
        finish(e);
      }
    });
    stream.on('end', () => finish());
    stream.on('close', () => finish(null, { how: 'close' }));
    // 응답을 받던 중의 전송 오류 — 문구를 그대로 올리지 않는다
    stream.on('error', (err) => finish(transportError(err)));
  });
}

module.exports = { readSSEData, STREAM_IDLE_TIMEOUT_MS, STREAM_TOTAL_TIMEOUT_MS };
