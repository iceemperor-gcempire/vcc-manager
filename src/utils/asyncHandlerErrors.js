/**
 * 비동기 처리기 · 미들웨어가 던진 값을 Express 의 오류 처리기로 넘긴다 (#1429).
 *
 * Express 4 는 처리기가 돌려준 promise 를 보지 않는다. 그래서 `async` 처리기의 `try` 밖에서 난 예외와
 * `catch` 안에서 다시 난 예외는 오류 처리기에 닿지 않고 "받지 않은 거부"가 된다.
 * 처리기마다 `try/catch` 를 맞게 썼는지에 기대지 않는다 — Express 가 처리기를 부르는 한 곳
 * (`Layer.prototype.handle_request`)에서, 처리기가 돌려준 promise 의 거부를 `next(err)` 로 넘긴다.
 * 라우터 파일의 처리기, 앱에 건 미들웨어, 앞으로 만들 라우트가 모두 그 한 곳을 지난다.
 *
 * 쓰는 법: `src/server.js` 가 맨 앞에서 `install()` 을 한 번 부른다. 라우트 파일에서는 할 일이 없다.
 *
 * 이 파일은 Express 의 내부 파일(`express/lib/router/layer`)에 기댄다. Express 를 올려 그 자리가 달라지면
 * `install()` 이 던지거나 `asyncHandlerErrors.test.js` 가 깨진다. Express 5 는 이 일을 스스로 한다 — 그때 이 파일을 없앤다.
 */
const Layer = require('express/lib/router/layer');

const INSTALLED = Symbol.for('vcc.asyncHandlerErrors');

/** 오류 처리기에 넘길 값 — 객체가 아닌 값(없음 · 글 · 수)으로 거부한 경우는 오류 객체로 바꾼다 (`next('route')` 처럼 읽히지 않게) */
const asError = (reason) => (reason !== null && typeof reason === 'object'
  ? reason
  : new Error('처리기가 오류 객체가 아닌 값으로 거부했다'));

function install() {
  const original = Layer.prototype.handle_request;
  if (typeof original !== 'function') {
    throw new Error('Express 가 처리기를 부르는 자리를 찾지 못했다 (express/lib/router/layer 의 handle_request)');
  }
  if (original[INSTALLED]) return;

  // Express 4 의 handle_request 와 같은 순서다. 더한 것은 돌려받은 promise 의 거부를 next 로 넘기는 줄 하나다
  function handle(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next();   // 인자가 넷인 것은 오류 처리기다 — 요청 처리기로 부르지 않는다
    try {
      const returned = fn(req, res, next);
      if (returned && typeof returned.then === 'function') {
        returned.then(undefined, (reason) => next(asError(reason)));
      }
    } catch (err) {
      next(err);
    }
    return undefined;
  }
  handle[INSTALLED] = true;
  Layer.prototype.handle_request = handle;
}

module.exports = { install };
