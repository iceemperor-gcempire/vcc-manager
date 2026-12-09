/**
 * 예상하지 못한 오류(500)의 응답 문구 (#1460).
 *
 * 일반 사용자가 받는 500 응답에는 잡은 오류의 문구를 싣지 않는다 — 그 글은 DB · 파일 · 외부 서버가 만든 것이다.
 * 오류는 로그에 남기고, 응답에는 공통 오류 처리기(middleware/errorHandler)와 같은 일반 문구를 싣는다.
 * 사용자에게 보여 줄 안내는 4xx 로 답하는 자리에서 직접 적는다.
 */
const { logError } = require('./logError');

const INTERNAL_ERROR_MESSAGE = 'Internal Server Error';

/** 오류를 로그에 남기고 일반 문구를 돌려준다 */
function internalErrorMessage(error) {
  logError('요청을 처리하다 오류가 났다:', error);
  return INTERNAL_ERROR_MESSAGE;
}

module.exports = { internalErrorMessage, INTERNAL_ERROR_MESSAGE };
