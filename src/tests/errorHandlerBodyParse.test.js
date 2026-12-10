// 요청 본문을 읽다 난 오류에서 본문이 로그 · 응답으로 나가지 않는다 (#1402).
// body-parser 는 깨진 본문의 원문을 err.body 에 붙이고, 문구에도 조각을 넣는다 — 로그인 · 재설정 요청이면 비밀번호와 토큰이다.
const util = require('util');
const express = require('express');
const request = require('supertest');
const errorHandler = require('../middleware/errorHandler');

const PASSWORD = 'Sup3r-S3cret-Pass!';
const TOKEN = 'ab12'.repeat(16);

function appWith(handler, limit) {
  const app = express();
  app.use(express.json(limit ? { limit } : {}));
  app.use(express.urlencoded({ extended: true })); // 서버는 폼 본문도 읽는다
  app.post('/api/auth/signin', (req, res) => res.json({ ok: true }));
  app.post('/api/auth/reset-password', (req, res) => res.json({ ok: true }));
  app.post('/api/boom', () => { throw Object.assign(new Error('boom'), { status: 418 }); });
  app.use(handler);
  return app;
}

describe('깨진 본문', () => {
  let logged;
  beforeEach(() => {
    logged = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => { logged.push(args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 6, showHidden: true }))).join(' ')); });
  });
  afterEach(() => jest.restoreAllMocks());

  const broken = [
    ['로그인 — 따옴표가 빠진 JSON', '/api/auth/signin', `{"email":"someone@example.com","password":"${PASSWORD}`],
    ['재설정 — 쉼표가 남은 JSON', '/api/auth/reset-password', `{"token":"${TOKEN}","password":"${PASSWORD}",}`],
    ['재설정 — JSON 이 아닌 글', '/api/auth/reset-password', `token=${TOKEN}&password=${PASSWORD}`],
  ];

  test.each(broken)('%s: 로그에도 응답에도 본문이 없다', async (_, path, body) => {
    const res = await request(appWith(errorHandler)).post(path).set('Content-Type', 'application/json').send(body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: '요청 본문의 형식이 올바르지 않습니다.' });
    const all = logged.join('\n') + res.text;
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(TOKEN);
    // 무엇이 났는지는 남긴다 — 종류 · 상태 · 어느 경로인지
    expect(logged.join('\n')).toMatch(/entity\.parse\.failed/);
    expect(logged.join('\n')).toContain(`POST ${path}`);
  });

  test('주소의 경로 · 쿼리에 든 토큰도 로그에 남지 않는다 — 접근 로그와 같은 표기를 쓴다', async () => {
    const app = express();
    app.use(express.json());
    app.post('/api/auth/verify-reset-token/:token', (req, res) => res.json({ ok: true }));
    app.use(errorHandler);
    const res = await request(app).post(`/api/auth/verify-reset-token/${TOKEN}?sig=${TOKEN}`).set('Content-Type', 'application/json').send('{"a":');
    expect(res.status).toBe(400);
    const all = logged.join('\n');
    expect(all).toContain('요청 본문을 읽지 못했다');
    expect(all).toContain('POST /api/auth/verify-reset-token/');
    expect(all).not.toContain(TOKEN);
  });

  // 폼(urlencoded) 본문 — JSON 과 다른 종류의 오류가 난다 (항목 수 · 깊이). 원문이 오류에 실려 오는 것은 같다
  const form = [
    ['항목이 너무 많은 폼', `token=${TOKEN}&password=${encodeURIComponent(PASSWORD)}&` + Array.from({ length: 1100 }, (_, i) => `f${i}=1`).join('&'), 413],
    ['너무 깊게 겹친 폼', `token=${TOKEN}&password=${encodeURIComponent(PASSWORD)}&a${'[x]'.repeat(40)}=1`, 400],
  ];
  test.each(form)('%s: 로그에도 응답에도 본문이 없고, 상태 코드는 그대로다', async (_, body, status) => {
    const res = await request(appWith(errorHandler)).post('/api/auth/reset-password').set('Content-Type', 'application/x-www-form-urlencoded').send(body);
    expect(res.status).toBe(status);
    const all = logged.join('\n') + res.text;
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain(encodeURIComponent(PASSWORD));
    expect(all).not.toContain(TOKEN);
    expect(logged.join('\n')).toContain('요청 본문을 읽지 못했다');
  });

  test('종류가 무엇이든 원문(body)이 실린 오류는 통째로 찍지 않는다 — 앞으로 생길 종류도', async () => {
    const app = express();
    app.post('/x', (req, res, next) => next(Object.assign(new Error(`bad ${PASSWORD}`), { status: 422, type: 'some.future.type', body: `password=${PASSWORD}` })));
    app.use(errorHandler);
    const res = await request(app).post('/x');
    expect(res.status).toBe(422);
    expect(logged.join('\n') + res.text).not.toContain(PASSWORD);
  });

  test('주소의 쿼리는 로그에 남기지 않는다', async () => {
    await request(appWith(errorHandler)).post(`/api/auth/signin?next=${TOKEN}`).set('Content-Type', 'application/json').send('{"a":');
    expect(logged.join('\n')).not.toContain(TOKEN);
  });

  test('본문이 너무 크면 413 이고, 본문은 남지 않는다', async () => {
    const res = await request(appWith(errorHandler, '100b')).post('/api/auth/signin').send({ password: PASSWORD.repeat(20) });
    expect(res.status).toBe(413);
    expect(res.body).toEqual({ message: '요청 본문이 너무 큽니다.' });
    expect(logged.join('\n')).not.toContain(PASSWORD);
  });

  test('고치기 전의 방식(오류 객체를 통째로 찍음)은 같은 요청에서 본문을 로그에 남긴다 — 이 테스트가 보는 것이 실제 문제다', async () => {
    const old = (err, req, res, next) => { console.error('Error:', err); res.status(err.status || 500).json({ message: err.message }); };
    await request(appWith(old)).post(broken[0][1]).set('Content-Type', 'application/json').send(broken[0][2]);
    expect(logged.join('\n')).toContain(PASSWORD);
  });

  test('본문과 무관한 오류는 전처럼 처리한다', async () => {
    const res = await request(appWith(errorHandler)).post('/api/boom').send({ a: 1 });
    expect(res.status).toBe(418);
    expect(res.body).toMatchObject({ message: 'boom' });
    expect(logged.join('\n')).toContain('boom');
  });
});
