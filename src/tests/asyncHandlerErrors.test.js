// 비동기 처리기 · 미들웨어가 던진 값이 오류 처리기에 닿는다 (#1429).
//
// 이 파일이 지키는 것:
//   1. 장치(`src/utils/asyncHandlerErrors.js`)를 건 Express 앱에서, 처리기가 돌려준 promise 의 거부는 오류 처리기의 응답이 된다
//   2. `src/server.js` 는 첫 문장에서 그 장치를 건다
//   3. 응답을 내보내기 시작한 뒤의 오류는 기록 한 번으로 남고, 다 보내지 못한 응답의 연결은 끊긴다
//   4. 이 장치는 Express 4 의 내부 파일에 기댄다 — Express 의 큰 버전이 4 다
const fs = require('fs');
const path = require('path');
const http = require('http');
const express = require('express');
const request = require('supertest');
const { install } = require('../utils/asyncHandlerErrors');
const errorHandler = require('../middleware/errorHandler');

install();

const tick = () => new Promise((resolve) => setImmediate(resolve));
const DEADLINE = { deadline: 2000 };   // 응답이 오지 않으면 테스트가 여기서 끝난다

function appWith(mount) {
  const app = express();
  mount(app);
  app.use(errorHandler);
  return app;
}

describe('처리기가 돌려준 promise 의 거부는 오류 처리기의 응답이 된다', () => {
  let logged;
  let unhandled;
  const onUnhandled = (reason) => { unhandled.push(reason); };

  beforeEach(() => {
    logged = [];
    unhandled = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args); });
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(async () => {
    await tick();
    process.removeListener('unhandledRejection', onUnhandled);
    jest.restoreAllMocks();
    expect(unhandled).toEqual([]);
  });

  const INTERNAL = { message: 'Internal Server Error' };

  test('async 처리기의 try 밖에서 난 예외', async () => {
    const app = appWith((a) => a.get('/x', async () => { throw new Error('밖'); }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('await 뒤에 난 예외', async () => {
    const app = appWith((a) => a.get('/x', async () => { await tick(); throw new Error('뒤'); }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('catch 안에서 다시 난 예외', async () => {
    const app = appWith((a) => a.get('/x', async () => {
      try { throw new Error('처음'); } catch { throw new Error('정리하다가'); }
    }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('앱에 건 async 미들웨어', async () => {
    const app = appWith((a) => {
      a.use(async () => { await tick(); throw new Error('미들웨어'); });
      a.get('/x', (req, res) => res.json({ reached: true }));
    });
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('라우트 파일이 만든 라우터와 그 안의 라우터 — 라우트 파일은 아무것도 하지 않는다', async () => {
    const inner = express.Router();
    inner.post('/deep', async () => { throw new Error('안쪽'); });
    const outer = express.Router({ mergeParams: true });
    outer.use(async (req, res, next) => { await tick(); next(); });
    outer.use('/inner', inner);
    outer.get('/top', async () => { throw new Error('바깥쪽'); });
    const app = appWith((a) => a.use('/api/things/:id', outer));

    const top = await request(app).get('/api/things/1/top').timeout(DEADLINE);
    expect(top.status).toBe(500);
    const deep = await request(app).post('/api/things/1/inner/deep').timeout(DEADLINE);
    expect(deep.status).toBe(500);
  });

  test('async 가 아닌 함수가 돌려준 promise 의 거부', async () => {
    const app = appWith((a) => {
      a.use((req, res, next) => (req.path === '/mw' ? Promise.reject(new Error('미들웨어가 돌려준 promise')) : next()));
      a.get('/x', () => new Promise((resolve, reject) => { setImmediate(() => reject(new Error('처리기가 돌려준 promise'))); }));
    });
    for (const path of ['/mw', '/x']) {
      const res = await request(app).get(path).timeout(DEADLINE);
      expect(res.status).toBe(500);
      expect(res.body).toEqual(INTERNAL);
    }
  });

  test('promise 가 아니어도 then 이 있는 값의 거부', async () => {
    const app = appWith((a) => a.get('/x', () => ({ then(resolve, reject) { reject(new Error('then 이 있는 값')); } })));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('next() 를 부른 뒤에 거부한 미들웨어: 뒤의 처리기가 보낸 응답은 그대로이고, 그 오류는 기록 한 번으로 남는다', async () => {
    let late;
    const app = appWith((a) => {
      a.use((req, res, next) => { next(); late = new Promise((resolve) => setImmediate(resolve)); return late.then(() => { throw new Error('넘긴 뒤'); }); });
      a.get('/x', (req, res) => res.json({ ok: true }));
    });
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    await late; await tick(); await tick();
    expect(logged).toHaveLength(1);
    expect(logged[0][0]).toMatch(/^Error: Error: 넘긴 뒤/);
  });

  test('상태가 적힌 오류는 그 상태와 문구로 답한다', async () => {
    const app = appWith((a) => a.get('/x', async () => { throw Object.assign(new Error('이미 있다'), { status: 409 }); }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ message: '이미 있다' });
  });

  test.each([
    ['없음', undefined], ['null', null], ["글 'route'", 'route'], ["글 'router'", 'router'], ['수 0', 0], ['빈 글', ''],
  ])('객체가 아닌 값(%s)으로 거부해도 오류 응답이다 — 다음 라우트로 넘어가지 않는다', async (_, reason) => {
    const app = appWith((a) => {
      a.get('/x', async () => { await tick(); return Promise.reject(reason); });
      a.get('/x', (req, res) => res.json({ reachedNext: true }));
    });
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('동기 처리기의 예외는 전과 같이 오류 응답이다', async () => {
    const app = appWith((a) => a.get('/x', () => { throw new Error('동기'); }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(500);
    expect(res.body).toEqual(INTERNAL);
  });

  test('잘 끝난 처리기는 그대로다 — 오류 처리기를 지나지 않는다', async () => {
    const app = appWith((a) => {
      a.use(async (req, res, next) => { await tick(); next(); });
      a.get('/x', async (req, res) => { await tick(); res.json({ ok: true }); });
    });
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(logged).toEqual([]);
  });

  test('오류마다 기록은 한 번이다 (console.error 한 번, 글 하나)', async () => {
    const app = appWith((a) => a.get('/x', async () => { throw new Error('한 번'); }));
    await request(app).get('/x').timeout(DEADLINE);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toHaveLength(1);
    expect(logged[0][0]).toMatch(/^Error: Error: 한 번/);
  });
});

describe('응답을 내보내기 시작한 뒤의 오류', () => {
  let logged;
  beforeEach(() => {
    logged = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args); });
  });
  afterEach(() => jest.restoreAllMocks());

  // Express 의 기본 처리기는 env 가 test 가 아닐 때 오류의 스택을 찍는다 — 그 처리기로 넘기지 않는 것을 보려고 production 으로 둔다
  function productionApp(mount) {
    const app = appWith(mount);
    app.set('env', 'production');
    return app;
  }

  test('응답을 다 보낸 뒤의 오류: 받은 응답은 그대로이고 기록은 한 번이다', async () => {
    const app = productionApp((a) => a.get('/x', async (req, res) => { res.json({ ok: true }); await tick(); throw new Error('보낸 뒤'); }));
    const res = await request(app).get('/x').timeout(DEADLINE);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    await tick(); await tick();
    expect(logged).toHaveLength(1);
    expect(logged[0]).toHaveLength(1);
    expect(logged[0][0]).toMatch(/^Error: Error: 보낸 뒤/);
  });

  test('큰 응답을 다 넘긴 직후의 오류: 응답은 끝까지 간다', async () => {
    const big = 'x'.repeat(8 * 1024 * 1024);
    const app = productionApp((a) => a.get('/x', async (req, res) => { res.json({ big }); throw new Error('넘긴 직후'); }));
    const res = await request(app).get('/x').timeout({ deadline: 10000 });
    expect(res.status).toBe(200);
    expect(res.body.big).toHaveLength(big.length);
    expect(logged).toHaveLength(1);
  });

  test('보내던 중의 오류: 연결이 끊기고(응답이 끝나지 않은 채 닫힌다) 기록은 한 번이다', async () => {
    const app = productionApp((a) => a.get('/x', async (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.write('앞부분');
      await tick();
      throw new Error('보내던 중');
    }));
    const server = app.listen(0);
    try {
      const outcome = await new Promise((resolve) => {
        const chunks = [];
        const done = (value) => { clearTimeout(timer); resolve(value); };
        const clientRequest = http.get({ port: server.address().port, path: '/x', agent: false }, (res) => {
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('error', () => {});
          res.on('close', () => done({ status: res.statusCode, complete: res.complete, body: Buffer.concat(chunks).toString() }));
        }).on('error', (err) => done({ requestError: err.code }));
        // 서버가 연결을 끊지 않으면 기다리다 여기서 끝낸다 — 받은 쪽에서 연결을 닫아 테스트가 매달리지 않게 한다
        const timer = setTimeout(() => { resolve({ timedOut: true, body: Buffer.concat(chunks).toString() }); clientRequest.destroy(); }, DEADLINE.deadline);
      });
      expect(outcome).toEqual({ status: 200, complete: false, body: '앞부분' });
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    expect(logged).toHaveLength(1);
    expect(logged[0]).toHaveLength(1);
    expect(logged[0][0]).toMatch(/^Error: Error: 보내던 중/);
  });
});

describe('장치를 거는 자리', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const INSTALL_LINE = "require('./utils/asyncHandlerErrors').install();";

  test('src/server.js 의 첫 문장이 장치를 건다', () => {
    const statements = read('server.js').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('//'));
    expect(statements[0]).toBe(INSTALL_LINE);
    expect(statements.filter((line) => line.includes('asyncHandlerErrors'))).toEqual([INSTALL_LINE]);
  });

  test('src/server.js 는 오류 처리기를 한 번, 라우트를 모두 건 뒤에 건다', () => {
    const lines = read('server.js').split('\n').map((line) => line.trim());
    const handlerAt = lines.reduce((found, line, at) => (line === 'app.use(errorHandler);' ? [...found, at] : found), []);
    expect(handlerAt).toHaveLength(1);
    const mounts = lines.reduce((found, line, at) => (/^app\.(use|get|post|put|patch|delete)\(\s*['"`]\/(api|health)/.test(line) ? [...found, at] : found), []);
    expect(mounts.length).toBeGreaterThan(30);
    expect(Math.max(...mounts)).toBeLessThan(handlerAt[0]);
  });

  test('장치는 Express 가 처리기를 부르는 함수 하나를 바꿔 끼운다 — 두 번 걸어도 한 번이다', () => {
    const Layer = require('express/lib/router/layer');
    const first = Layer.prototype.handle_request;
    install();
    expect(Layer.prototype.handle_request).toBe(first);
    expect(first[Symbol.for('vcc.asyncHandlerErrors')]).toBe(true);
  });

  test('Express 의 큰 버전은 4 다 (5 는 이 일을 스스로 한다 — 올릴 때 이 장치를 없앤다)', () => {
    expect(require('express/package.json').version).toMatch(/^4\./);
  });
});
