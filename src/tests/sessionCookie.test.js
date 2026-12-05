/**
 * 브라우저의 로그인은 서버가 심은 쿠키로 한다 (#1417) — 실제 요청 판정 모듈과 인증 경로를 저장소만 흉내 내어 돌린다.
 *
 * - 로그인 토큰은 응답 본문 · 주소로 나가지 않고, 헤더로도 받지 않는다
 * - 키 없이 온 쓰기 요청은 화면이 붙이는 헤더가 있어야 한다
 * - 요청마다 인증 방식은 하나다 — 키가 틀렸다고 쿠키로 넘어가지 않는다
 */
jest.mock('../models/User', () => ({ findById: jest.fn(), findOne: jest.fn() }));
jest.mock('../models/Group', () => ({ findDefault: jest.fn() }));
jest.mock('../models/ApiKey', () => ({ hashKey: jest.fn((key) => `hash:${key}`), findOne: jest.fn(), updateOne: jest.fn(() => Promise.resolve()) }));
jest.mock('../models/RevokedToken', () => ({ exists: jest.fn(), updateOne: jest.fn() }));
jest.mock('../services/emailService', () => ({ sendPasswordResetEmail: jest.fn() }));

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const ApiKey = require('../models/ApiKey');
const RevokedToken = require('../models/RevokedToken');
const { ROOT, listSourceFiles } = require('../../scripts/log-call-rule');

const saved = {};
beforeAll(() => {
  for (const key of ['JWT_SECRET', 'FRONTEND_URL', 'JWT_EXPIRES_IN']) saved[key] = process.env[key];
  process.env.JWT_SECRET = 'unit-test-signing-value-not-used-anywhere';
});
afterAll(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
beforeEach(() => {
  delete process.env.FRONTEND_URL; delete process.env.JWT_EXPIRES_IN;
  User.findById.mockReset(); User.findOne.mockReset();
  ApiKey.findOne.mockReset();
  RevokedToken.exists.mockReset().mockResolvedValue(null);
  RevokedToken.updateOne.mockReset().mockResolvedValue({ upsertedCount: 1 });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const { generateJWT, sessionIdOf } = require('../middleware/auth');
const { rejectAuthorizationHeader, requireBrowserHeader, requireSameSession, authenticateApi, warnSchemeMismatch, isOpenPath } = require('../middleware/apiAuth');
const { setSessionCookie, clearSessionCookie, readSessionCookie, SESSION_COOKIE } = require('../middleware/sessionCookie');

const account = (over = {}) => ({
  _id: '5f00000000000000000000aa', email: 'a@example.com', nickname: 'n', isAdmin: false, authProvider: 'local', isActive: true,
  approvalStatus: 'approved', tokenVersion: 0, sessionEpoch: '', preferences: {},
  comparePassword: jest.fn().mockResolvedValue(true), updateAdminStatus: jest.fn().mockResolvedValue(), updateLastLogin: jest.fn().mockResolvedValue(),
  ...over,
});

/** server.js 와 같은 순서로 건다 — 판정 모듈과 인증 경로는 실제 것이다 */
const app = () => {
  const a = express();
  a.use('/api', warnSchemeMismatch, rejectAuthorizationHeader, requireBrowserHeader);
  a.use(express.json());
  a.use('/api', authenticateApi);
  a.use('/api', requireSameSession);
  a.use('/api/auth', require('../routes/auth'));
  a.get('/api/things', (req, res) => res.json({ who: String(req.user._id), by: req.authMethod }));
  a.post('/api/things', (req, res) => res.json({ who: String(req.user._id), by: req.authMethod }));
  return a;
};
const cookieOf = (res) => (res.headers['set-cookie'] || []).find((line) => line.includes(`${SESSION_COOKIE}=`));
const BROWSER = ['X-VCC-Request', '1'];
/** 한 로그인 — 쿠키와, 화면이 요청에 싣는 그 로그인의 번호 */
const signedIn = (user = account()) => { const token = generateJWT(user); return { cookie: `${SESSION_COOKIE}=${token}`, sid: sessionIdOf(jwt.decode(token).jti) }; };

describe('서버 구성이 판정 모듈을 그 순서로 쓴다', () => {
  test('server.js — 본문을 읽기 전에 헤더 확인, 그 뒤에 인증', () => {
    const server = fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8');
    const gate = server.indexOf("app.use('/api', warnSchemeMismatch, rejectAuthorizationHeader, requireBrowserHeader);");
    const body = server.indexOf('app.use(express.json(');
    const auth = server.indexOf("app.use('/api', authenticateApi);");
    const same = server.indexOf("app.use('/api', requireSameSession);");
    const routes = server.indexOf("app.use('/api/auth', authRoutes);");
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(body);
    expect(body).toBeLessThan(auth);
    expect(auth).toBeLessThan(same);
    expect(same).toBeLessThan(routes);
    // 다른 출처에 쿠키를 실은 요청을 허용하지 않는다
    expect(server).not.toMatch(/credentials:\s*true/);
    // 인증 판정을 server.js 에 따로 적지 않는다
    expect(server).not.toMatch(/verifyJWT|verifyApiKey|X-API-Key|req\.header\(|req\.headers/);
  });
});

describe('로그인', () => {
  test('성공하면 쿠키를 심고, 본문에는 토큰이 없다', async () => {
    User.findOne.mockResolvedValue(account());
    const res = await request(app()).post('/api/auth/signin').set(...BROWSER).send({ email: 'a@example.com', password: 'Passw0rd!x' });
    expect(res.status).toBe(200);
    const line = cookieOf(res);
    expect(line).toMatch(new RegExp(`^${SESSION_COOKIE}=[\\w-]+\\.[\\w-]+\\.[\\w-]+;`));
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Path=\/api(;|$)/i);
    expect(line).not.toMatch(/Secure|Domain=/i);
    const maxAge = Number(line.match(/Max-Age=(\d+)/i)[1]);
    expect(maxAge).toBeGreaterThan(7 * 86400 - 60);
    expect(maxAge).toBeLessThanOrEqual(7 * 86400);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(JSON.stringify(res.body)).not.toMatch(/eyJ|token/i);
  });

  test('https 설치본 — 다른 하위 도메인이 심을 수 없는 이름, https 전용, 경로는 /', async () => {
    process.env.FRONTEND_URL = 'https://app.example.com';
    User.findOne.mockResolvedValue(account());
    const res = await request(app()).post('/api/auth/signin').set(...BROWSER).send({ email: 'a@example.com', password: 'Passw0rd!x' });
    const line = cookieOf(res);
    expect(line).toMatch(new RegExp(`^__Host-${SESSION_COOKIE}=`));
    expect(line).toMatch(/; Secure/i);
    expect(line).toMatch(/Path=\/(;|$)/i);
    expect(line).not.toMatch(/Domain=/i);
    // 보호되지 않는 이름으로 온 쿠키는 읽지 않는다
    User.findById.mockResolvedValue(account());
    const token = line.split(';')[0].split('=')[1];
    expect((await request(app()).get('/api/auth/me').set(...BROWSER).set('Cookie', `${SESSION_COOKIE}=${token}`)).status).toBe(401);
    expect((await request(app()).get('/api/auth/me').set(...BROWSER).set('Cookie', `__Host-${SESSION_COOKIE}=${token}`)).status).toBe(200);
  });

  test('쿠키의 수명은 토큰의 만료를 따른다', async () => {
    process.env.JWT_EXPIRES_IN = '2h';
    User.findOne.mockResolvedValue(account());
    const res = await request(app()).post('/api/auth/signin').set(...BROWSER).send({ email: 'a@example.com', password: 'Passw0rd!x' });
    const maxAge = Number(cookieOf(res).match(/Max-Age=(\d+)/i)[1]);
    expect(maxAge).toBeGreaterThan(7200 - 60);
    expect(maxAge).toBeLessThanOrEqual(7200);
  });

  test('실패하면 쿠키를 건드리지 않는다', async () => {
    User.findOne.mockResolvedValue(account({ comparePassword: jest.fn().mockResolvedValue(false) }));
    const res = await request(app()).post('/api/auth/signin').set(...BROWSER).send({ email: 'a@example.com', password: 'Wrongpass1!' });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('승인 대기 계정은 쿠키를 받지 못한다', async () => {
    User.findOne.mockResolvedValue(account({ approvalStatus: 'pending' }));
    const res = await request(app()).post('/api/auth/signin').set(...BROWSER).send({ email: 'a@example.com', password: 'Passw0rd!x' });
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('요청의 주인 — 쿠키 또는 키, 하나만', () => {
  const session = () => `${SESSION_COOKIE}=${generateJWT(account())}`;

  test('쿠키로 읽기', async () => {
    User.findById.mockResolvedValue(account());
    const res = await request(app()).get('/api/things').set(...BROWSER).set('Cookie', session());
    expect(res.body).toEqual({ who: '5f00000000000000000000aa', by: 'cookie' });
  });

  test('쿠키도 키도 없으면 401', async () => {
    expect((await request(app()).get('/api/things').set(...BROWSER)).status).toBe(401);
  });

  test('로그인 토큰을 Authorization 헤더로 보내면 받지 않는다 — 쿠키가 같이 있어도', async () => {
    User.findById.mockResolvedValue(account());
    const token = generateJWT(account());
    expect((await request(app()).get('/api/things').set(...BROWSER).set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect((await request(app()).get('/api/things').set(...BROWSER).set('Authorization', `Bearer ${token}`).set('Cookie', session())).status).toBe(401);
    expect((await request(app()).get('/api/auth/me').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('쿠키로 옮기기 전에 발급한 토큰은 쿠키에 넣어도 받지 않는다', async () => {
    User.findById.mockResolvedValue(account());
    const old = jwt.sign({ id: '5f00000000000000000000aa', tv: 0, se: '', jti: '11111111-1111-4111-8111-111111111111' }, process.env.JWT_SECRET,
      { issuer: 'vcc-manager', audience: 'vcc-users', expiresIn: '1h' });
    expect((await request(app()).get('/api/things').set(...BROWSER).set('Cookie', `${SESSION_COOKIE}=${old}`)).status).toBe(401);
  });

  test('같은 이름의 쿠키가 둘이면 받지 않는다', async () => {
    User.findById.mockResolvedValue(account());
    const one = session();
    expect((await request(app()).get('/api/things').set(...BROWSER).set('Cookie', `${one}; ${one}`)).status).toBe(401);
  });

  test('키가 실려 왔으면 키로만 — 키가 틀리면 쿠키가 맞아도 401', async () => {
    User.findById.mockResolvedValue(account());
    ApiKey.findOne.mockResolvedValue(null);
    const res = await request(app()).get('/api/things').set('X-API-Key', 'wrong-key').set(...BROWSER).set('Cookie', session());
    expect(res.status).toBe(401);
    ApiKey.findOne.mockResolvedValue({ _id: 'k', userId: '5f00000000000000000000aa', scope: 'api' });
    const ok = await request(app()).get('/api/things').set('X-API-Key', 'good-key').set('Cookie', session());
    expect(ok.body).toEqual({ who: '5f00000000000000000000aa', by: 'apikey' });
  });
});

describe('키 없이 온 요청은 화면이 붙이는 헤더가 있어야 한다 — 읽기 · 쓰기 모두', () => {
  test.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])('%s — 쿠키만 실린 요청은 403, 계정을 찾아보지도 않는다', async (method) => {
    User.findById.mockResolvedValue(account());
    const { cookie } = signedIn();
    const res = await request(app())[method.toLowerCase()]('/api/things').set('Cookie', cookie);
    expect(res.status).toBe(403);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('헤더가 있으면 받는다. 값이 다르면 받지 않는다', async () => {
    User.findById.mockResolvedValue(account());
    const { cookie } = signedIn();
    expect((await request(app()).get('/api/things').set('Cookie', cookie).set(...BROWSER)).body.by).toBe('cookie');
    expect((await request(app()).get('/api/things').set('Cookie', cookie).set('X-VCC-Request', 'true')).status).toBe(403);
    expect((await request(app()).get('/api/things').set('Cookie', cookie).set('X-VCC-Request', '1, 1')).status).toBe(403);
  });

  test('다른 사이트가 사용자의 브라우저를 보낼 수 있는 꼴(링크 · 주소 이동)은 헤더가 없어 읽기도 거절된다', async () => {
    User.findById.mockResolvedValue(account());
    const res = await request(app()).get('/api/things?refresh=true').set('Cookie', signedIn().cookie).set('Sec-Fetch-Site', 'none');
    expect(res.status).toBe(403);
  });

  test('키로 온 요청은 헤더가 없어도 된다', async () => {
    User.findById.mockResolvedValue(account());
    ApiKey.findOne.mockResolvedValue({ _id: 'k', userId: '5f00000000000000000000aa', scope: 'api' });
    expect((await request(app()).get('/api/things').set('X-API-Key', 'good-key')).body.by).toBe('apikey');
    expect((await request(app()).post('/api/things').set('X-API-Key', 'good-key').send({})).body.by).toBe('apikey');
  });

  test.each(['/api/auth/signin', '/api/auth/signup', '/api/auth/logout', '/api/auth/forgot-password', '/api/auth/verify-reset-token', '/api/auth/reset-password'])(
    '%s — 쿠키가 없는 요청에도 똑같이 건다', async (url) => {
      const res = await request(app()).post(url).send({ email: 'a@example.com', password: 'Passw0rd!x' });
      expect(res.status).toBe(403);
      expect(User.findOne).not.toHaveBeenCalled();
    });

  test('본문을 읽기 전에 거절한다 — 틀린 JSON 이어도 403 이다', async () => {
    const res = await request(app()).post('/api/things').set('Cookie', signedIn().cookie).set('Content-Type', 'application/json').send('{"broken');
    expect(res.status).toBe(403);
  });

  test('인증 없이 지나가는 경로의 읽기는 헤더 없이 받는다 — Google 에서 돌아오는 이동 · 서명된 파일 주소가 그렇다', async () => {
    expect((await request(app()).get('/api/auth/status')).status).toBe(200);
  });
});

describe('쿠키로 온 요청은 화면이 아는 그 로그인으로 온 것이어야 한다', () => {
  test('/auth/me 가 로그인의 번호를 준다 — 토큰이나 그 고유 번호가 아니다', async () => {
    User.findById.mockResolvedValue(account());
    const token = generateJWT(account());
    const res = await request(app()).get('/api/auth/me').set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(res.body.session).toMatch(/^[0-9a-f]{32}$/);
    expect(res.body.session).toBe(sessionIdOf(jwt.decode(token).jti));
    expect(JSON.stringify(res.body)).not.toContain(jwt.decode(token).jti);
  });

  test('쓰기 — 번호가 맞으면 받는다', async () => {
    User.findById.mockResolvedValue(account());
    const { cookie, sid } = signedIn();
    expect((await request(app()).post('/api/things').set('Cookie', cookie).set(...BROWSER).set('X-VCC-Session', sid).send({})).body.by).toBe('cookie');
  });

  test('쓰기 — 번호가 없거나 다른 로그인의 번호면 409 (다른 탭에서 로그인이 바뀌었다)', async () => {
    User.findById.mockResolvedValue(account());
    const now = signedIn();
    const before = signedIn();
    for (const build of [(r) => r, (r) => r.set('X-VCC-Session', before.sid), (r) => r.set('X-VCC-Session', '')]) {
      const res = await build(request(app()).delete('/api/things').set('Cookie', now.cookie).set(...BROWSER));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe('session_changed');
    }
  });

  test('읽기 — 번호가 없으면 받고, 다른 번호면 409', async () => {
    User.findById.mockResolvedValue(account());
    const now = signedIn();
    expect((await request(app()).get('/api/things').set('Cookie', now.cookie).set(...BROWSER)).status).toBe(200);
    expect((await request(app()).get('/api/things').set('Cookie', now.cookie).set(...BROWSER).set('X-VCC-Session', signedIn().sid)).status).toBe(409);
  });

  test('키로 온 요청은 번호를 보지 않는다', async () => {
    User.findById.mockResolvedValue(account());
    ApiKey.findOne.mockResolvedValue({ _id: 'k', userId: '5f00000000000000000000aa', scope: 'api' });
    expect((await request(app()).post('/api/things').set('X-API-Key', 'good-key').set('X-VCC-Session', 'whatever').send({})).status).toBe(200);
  });
});

describe('키를 확인하지 않는 경로에서는 키 헤더가 있다고 넘기지 않는다', () => {
  test.each(['', 'anything'])('/auth/logout 에 X-API-Key "%s" 만 붙여 보내면 403 — 로그인을 끊지 못한다', async (key) => {
    User.findById.mockResolvedValue(account());
    const res = await request(app()).post('/api/auth/logout').set('X-API-Key', key).set('Cookie', `${SESSION_COOKIE}=${generateJWT(account())}`);
    expect(res.status).toBe(403);
    expect(RevokedToken.updateOne).not.toHaveBeenCalled();
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('/auth/signin 도 같다', async () => {
    const res = await request(app()).post('/api/auth/signin').set('X-API-Key', 'anything').send({ email: 'a@example.com', password: 'Passw0rd!x' });
    expect(res.status).toBe(403);
    expect(User.findOne).not.toHaveBeenCalled();
  });
});

describe('로그아웃 · 로그인 확인', () => {
  test('로그아웃 — 거절 목록에 적은 뒤 쿠키를 지운다', async () => {
    const user = account();
    User.findById.mockResolvedValue(user);
    const token = generateJWT(user);
    const res = await request(app()).post('/api/auth/logout').set(...BROWSER).set('X-VCC-Session', sessionIdOf(jwt.decode(token).jti)).set('Cookie', `${SESSION_COOKIE}=${token}`);
    expect(res.status).toBe(204);
    expect(RevokedToken.updateOne).toHaveBeenCalledTimes(1);
    expect(cookieOf(res)).toMatch(new RegExp(`^${SESSION_COOKIE}=;`));
    expect(res.headers['cache-control']).toMatch(/no-store/);
  });

  test('로그아웃 — 화면이 아는 로그인과 쿠키의 로그인이 다르면 끊지 않는다 (다른 탭에서 로그인이 바뀐 화면)', async () => {
    User.findById.mockResolvedValue(account());
    const shown = signedIn();
    const now = signedIn();
    const res = await request(app()).post('/api/auth/logout').set(...BROWSER).set('X-VCC-Session', shown.sid).set('Cookie', now.cookie);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('session_changed');
    expect(RevokedToken.updateOne).not.toHaveBeenCalled();
    expect(res.headers['set-cookie']).toBeUndefined();
    // 번호를 싣지 않은 로그아웃도 끊지 않는다 — 다른 쓰기와 같다
    expect((await request(app()).post('/api/auth/logout').set(...BROWSER).set('Cookie', now.cookie)).status).toBe(409);
    expect(RevokedToken.updateOne).not.toHaveBeenCalled();
    const ok = await request(app()).post('/api/auth/logout').set(...BROWSER).set('X-VCC-Session', now.sid).set('Cookie', now.cookie);
    expect(ok.status).toBe(204);
    expect(RevokedToken.updateOne).toHaveBeenCalledTimes(1);
  });

  test('로그아웃 — 승인 대기가 된 계정은 번호 없이도 로그아웃된다 (번호를 받을 길이 없다)', async () => {
    const user = account({ approvalStatus: 'pending' });
    User.findById.mockResolvedValue(user);
    const held = signedIn(user);
    expect((await request(app()).get('/api/auth/me').set('Cookie', held.cookie)).status).toBe(403);
    const res = await request(app()).post('/api/auth/logout').set(...BROWSER).set('Cookie', held.cookie);
    expect(res.status).toBe(204);
    expect(RevokedToken.updateOne).toHaveBeenCalledTimes(1);
  });

  test('로그아웃 — 적지 못하면 503 이고 쿠키는 그대로 둔다', async () => {
    const user = account();
    User.findById.mockResolvedValue(user);
    RevokedToken.updateOne.mockRejectedValue(new Error('store down'));
    const held = signedIn(user);
    const res = await request(app()).post('/api/auth/logout').set(...BROWSER).set('X-VCC-Session', held.sid).set('Cookie', held.cookie);
    expect(res.status).toBe(503);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('/auth/me — 쿠키가 맞으면 사용자, 없으면 401. 401 이라고 쿠키를 지우지 않는다', async () => {
    User.findById.mockResolvedValue(account());
    const ok = await request(app()).get('/api/auth/me').set(...BROWSER).set('Cookie', `${SESSION_COOKIE}=${generateJWT(account())}`);
    expect(ok.body.user.email).toBe('a@example.com');
    const none = await request(app()).get('/api/auth/me');
    expect(none.status).toBe(401);
    expect(none.headers['set-cookie']).toBeUndefined();
  });

  test('/auth/status 는 로그인 여부를 답하지 않는다', async () => {
    const res = await request(app()).get('/api/auth/status');
    expect(Object.keys(res.body)).toEqual(['googleLogin']);
  });
});

describe('공개 주소 설정이 실제 접속과 어긋날 때', () => {
  test('https 로 들어왔는데 FRONTEND_URL 이 https 가 아니면 한 번 알린다', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const next = jest.fn();
    warnSchemeMismatch({ secure: false }, {}, next);
    expect(warn).not.toHaveBeenCalled();
    warnSchemeMismatch({ secure: true }, {}, next);
    warnSchemeMismatch({ secure: true }, {}, next);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(3);
  });
});

describe('쿠키 함수', () => {
  const run = (fn) => { const a = express(); a.get('/x', (req, res) => { fn(req, res); res.end(); }); return request(a).get('/x'); };

  test('만료 시각이 없는 토큰은 쿠키에 두지 않는다', async () => {
    const noExp = jwt.sign({ id: 'x' }, process.env.JWT_SECRET);
    let thrown = null;
    await run((req, res) => { try { setSessionCookie(res, noExp); } catch (error) { thrown = error; } });
    expect(thrown).toBeInstanceOf(Error);
  });

  test('지울 때는 심을 때와 같은 이름 · 경로다', async () => {
    const res = await run((req, res) => clearSessionCookie(res));
    expect(res.headers['set-cookie'][0]).toMatch(new RegExp(`^${SESSION_COOKIE}=; Path=/api;`));
  });

  test('꼴이 틀린 값은 읽지 않는다', () => {
    expect(readSessionCookie({ headers: { cookie: `${SESSION_COOKIE}=not-a-token` } })).toBeNull();
    expect(readSessionCookie({ headers: { cookie: `${SESSION_COOKIE}=a.b.c` } })).toBe('a.b.c');
    expect(readSessionCookie({ headers: {} })).toBeNull();
  });

  test('인증 없이 지나가는 경로는 경계가 정확하다', () => {
    for (const open of ['/health', '/auth/me', '/auth/google/callback', '/files/x']) expect(isOpenPath(open)).toBe(true);
    for (const closed of ['/authz', '/auth-admin/x', '/filesystem', '/healthz', '/users', '/admin/auth/x']) expect(isOpenPath(closed)).toBe(false);
  });
});

describe('소스 검사', () => {
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
  const backend = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
  const screen = listSourceFiles(['frontend/src']).filter((file) => !/\.test\.js$/.test(file));
  const read = (file) => fs.readFileSync(file, 'utf8');

  test('검사할 파일을 찾았다', () => {
    expect(backend.length).toBeGreaterThan(150);
    expect(screen.length).toBeGreaterThan(150);
  });

  test('로그인 토큰을 만드는 곳은 정해져 있고, 만든 것은 쿠키로만 간다', () => {
    const makers = backend.filter((file) => /\bgenerateJWT\(/.test(read(file))).map(rel).sort();
    expect(makers).toEqual(['src/routes/auth.js', 'src/routes/users.js']);
    for (const file of makers) {
      const calls = read(path.join(ROOT, file)).match(/[^\n]*\bgenerateJWT\([^\n]*/g);
      // 만든 토큰은 쿠키 함수로만 넘어간다 — 바로 넘기거나, 변수에 받아 다음 줄에서 넘긴다
      for (const line of calls) expect(line).toMatch(/setSessionCookie\(res, generateJWT\(\w+\)\);|^\s*const token = generateJWT\(\w+\);$/);
      const source = read(path.join(ROOT, file));
      for (const held of source.match(/const token = generateJWT\(\w+\);\n[^\n]*/g) || []) expect(held).toMatch(/\n\s*setSessionCookie\(res, token\);$/);
      expect(source).not.toMatch(/json\([^)]*\btoken\b/);
    }
  });

  test('응답 본문에 token 을 싣는 인증 경로는 없다', () => {
    for (const file of ['src/routes/auth.js', 'src/routes/users.js']) {
      expect(read(path.join(ROOT, file))).not.toMatch(/^\s*token,?\s*$|\btoken:\s*generateJWT/m);
    }
  });

  test('로그인 쿠키를 심고 지우는 것은 정해 둔 함수로만 한다', () => {
    const direct = backend.filter((file) => /res\.(cookie|clearCookie)\(/.test(read(file))).map(rel).sort();
    expect(direct).toEqual(['src/middleware/oauthState.js', 'src/middleware/sessionCookie.js']);
  });

  test('서버는 로그인 토큰을 헤더에서 읽지 않는다', () => {
    const readers = backend.filter((file) => /header\(['"]Authorization['"]\)|headers\.authorization\b(?!\s*!==)/.test(read(file))).map(rel);
    expect(readers).toEqual([]);
  });

  test('화면의 스크립트는 로그인 토큰을 읽지도 싣지도 않는다', () => {
    for (const file of screen) {
      const source = read(file);
      expect(`${rel(file)}: ${/js-cookie|document\.cookie|Bearer |Authorization/.test(source)}`).toBe(`${rel(file)}: false`);
    }
    const pkg = JSON.parse(read(path.join(ROOT, 'frontend/package.json')));
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).not.toContain('js-cookie');
  });

  test('공용 클라이언트를 안 거치는 쓰기 요청은 화면 헤더를 싣는다', () => {
    const direct = screen.filter((file) => /\bfetch\(/.test(read(file)) && /method:\s*['"](POST|PUT|PATCH|DELETE)/.test(read(file))).map(rel);
    expect(direct).toEqual(['frontend/src/services/streamChat.js']);
    expect(read(path.join(ROOT, direct[0]))).toMatch(/\.\.\.browserHeaders\(\),/);
  });
});
