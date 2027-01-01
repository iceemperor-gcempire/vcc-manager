/**
 * 요청 본문을 읽다 난 오류인가 — JSON 문법 · 크기 · 인코딩, 폼 본문의 항목 수 · 깊이 등.
 * body-parser 는 이런 오류에 type 을 붙이고, 읽던 원문을 body 에 실어 두기도 한다.
 * 종류 이름을 하나씩 세지 않는다: **원문이 실려 있으면** 무조건 여기로 오고, 그 밖에는 body-parser 가 쓰는 이름 무리로 가린다
 */
const { logError, val } = require('../utils/logError');
const { safeUrl } = require('../utils/accessLog');
const BODY_ERROR_TYPE = /^(entity|parameters|querystring|charset|encoding|request|stream)\./;
const isBodyParseError = (err) => !!err && typeof err === 'object'
  && ('body' in err || (typeof err.type === 'string' && BODY_ERROR_TYPE.test(err.type)));

/**
 * 응답의 상태 코드 (#1429) — 우리 코드가 오류에 적어 둔 400~599 의 정수만 쓴다. 그 밖의 값은 500 이다.
 * 외부 서버를 부르다 난 오류(axios)의 `status` 는 그 서버가 답한 코드다 — 우리 응답의 코드로 쓰지 않는다
 */
const responseStatusOf = (err) => {
  if (!err || typeof err !== 'object' || err.isAxiosError) return 500;
  return Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 ? err.status : 500;
};

// 응답에 싣는 문구는 글이어야 한다 — 오류의 문구가 글이 아니면 일반 문구를 쓴다
const GENERIC_MESSAGE = 'Internal Server Error';
const textOf = (value) => (typeof value === 'string' && value ? value : GENERIC_MESSAGE);

const errorHandler = (given, req, res, next) => {
  // 오류 값 없이 불려도 오류 응답으로 끝낸다 (#1429)
  const err = given === null || given === undefined ? new Error('오류 값 없이 오류 처리기가 불렸다') : given;
  // 본문을 읽다 난 오류는 **오류 객체를 통째로 찍지 않는다** (#1402). body-parser 가 요청 원문을 err.body 에 붙이고,
  // 문구(err.message)에도 원문의 조각이 들어간다 — 로그인 · 재설정 요청이면 비밀번호와 토큰이 로그에 남는다.
  // 어떤 종류의 오류인지만 남기고, 응답에도 원문이 든 문구를 돌려주지 않는다
  const bodyError = isBodyParseError(err);
  const bodyStatus = bodyError && Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 400;
  if (bodyError) {
    const kind = typeof err.type === 'string' && /^[\w.]{1,60}$/.test(err.type) ? err.type : '종류 모름';
    console.error(`Error: 요청 본문을 읽지 못했다 (${val(kind)}, HTTP ${val(bodyStatus)}) ${val(req.method)} ${val(safeUrl(String(req.originalUrl || req.url || '')))}`);
  } else {
    logError(`Error:`, err);
  }

  // 응답을 이미 내보내기 시작했으면 오류 응답을 쓸 수 없다 (#1429). 위에서 기록은 남겼다.
  // 다 보내지 못한 응답이면 연결을 끊는다 — 받는 쪽이 끝나지 않는 응답을 기다리지 않게 한다.
  // Express 의 기본 처리기로 넘기지 않는다: 그 처리기는 오류의 스택을 그대로 찍는다
  if (res.headersSent) {
    if (!res.writableEnded && req.socket) req.socket.destroy();
    return undefined;
  }

  if (bodyError) {
    return res.status(bodyStatus).json({
      message: bodyStatus === 413 ? '요청 본문이 너무 큽니다.' : '요청 본문의 형식이 올바르지 않습니다.'
    });
  }

  if (err.name === 'ValidationError') {
    // 항목별 오류가 실려 있지 않은 것도 같은 이름으로 온다 — 실려 있는 문구만 싣는다 (#1429)
    const errors = err.errors && typeof err.errors === 'object'
      ? Object.values(err.errors).map((item) => item?.message).filter((text) => typeof text === 'string')
      : [];
    return res.status(400).json({
      message: 'Validation Error',
      errors
    });
  }

  if (err.code === 11000) {
    // 겹친 칸의 이름이 실려 있지 않을 수 있다 (#1429)
    const field = err.keyValue && typeof err.keyValue === 'object' ? Object.keys(err.keyValue)[0] : undefined;
    return res.status(400).json({
      message: field ? `${field} already exists` : 'Already exists'
    });
  }

  if (err.name === 'CastError') {
    return res.status(400).json({
      message: 'Invalid ID format'
    });
  }

  // multer 자체 오류 (#842) — 용량 초과 등이 status 없이 올라와 500 으로 은닉되던 것.
  // 용량 초과는 사용자가 직접 고칠 수 있는 문제라 상한을 함께 알려준다.
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      const limitMb = Math.floor((parseInt(process.env.MAX_FILE_SIZE) || 30 * 1024 * 1024) / (1024 * 1024));
      return res.status(413).json({
        message: `파일이 너무 큽니다. 업로드 상한은 ${limitMb}MB 입니다.`
      });
    }
    return res.status(400).json({ message: `업로드 오류: ${textOf(err.message)}` });
  }

  if (err.name === 'JsonWebTokenError') {
    return res.status(401).json({
      message: 'Invalid token'
    });
  }

  if (err.name === 'TokenExpiredError') {
    return res.status(401).json({
      message: 'Token expired'
    });
  }

  // 500(예상치 못한 오류)은 내부 메시지를 클라이언트에 노출하지 않는다 (#694).
  // err.status 가 명시된 4xx 는 의도된 사용자 메시지로 보고 그대로 전달.
  const status = responseStatusOf(err);
  const isDev = process.env.NODE_ENV === 'development';
  const message = status >= 500 && !isDev ? GENERIC_MESSAGE : textOf(err.message);

  res.status(status).json({
    message,
    ...(isDev && typeof err.stack === 'string' && { stack: err.stack })
  });
};

module.exports = errorHandler;