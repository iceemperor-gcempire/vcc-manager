const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { Passport } = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');
const { startOAuthState, checkOAuthState, OAUTH_STATE_COOKIE } = require('../middleware/oauthState');

// 바깥 로그인을 시작한 브라우저와 돌아온 브라우저가 같은지 확인한다 (#1415).
// 실제 제공자 대신 이 테스트가 띄운 서버가 토큰 · 프로필 요청을 받는다 — 거절한 요청에서는 그 서버에 아무것도 가지 않아야 한다.

describe('돌아온 요청의 state 대조', () => {
  let provider; let providerUrl; let tokenHits; let app;
  const savedCallback = process.env.GOOGLE_CALLBACK_URL;

  beforeAll(async () => {
    provider = http.createServer((req, res) => {
      const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      req.resume();
      req.on('end', () => {
        if (req.url.startsWith('/token')) { tokenHits += 1; return send({ access_token: 'test-access', token_type: 'Bearer' }); }
        if (req.url.startsWith('/userinfo')) return send({ sub: '1', name: 'tester', email: 'tester@example.com', email_verified: true });
        res.writeHead(404); return res.end();
      });
    });
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    providerUrl = `http://127.0.0.1:${provider.address().port}`;

    const passport = new Passport();
    passport.use(new GoogleStrategy({
      clientID: 'test-client',
      clientSecret: 'test-client-secret',
      callbackURL: 'http://localhost/cb',
      authorizationURL: `${providerUrl}/authorize`,
      tokenURL: `${providerUrl}/token`,
      userProfileURL: `${providerUrl}/userinfo`,
    }, (accessToken, refreshToken, profile, done) => done(null, { id: profile.id })));

    app = express();
    app.get('/start', startOAuthState,
      (req, res, next) => passport.authenticate('google', { session: false, scope: ['profile'], state: res.locals.oauthState })(req, res, next));
    app.get('/cb', checkOAuthState((req, res) => res.status(403).json({ rejected: true })),
      passport.authenticate('google', { session: false }),
      (req, res) => res.json({ user: req.user.id }));
  });

  afterAll(async () => {
    if (savedCallback === undefined) delete process.env.GOOGLE_CALLBACK_URL; else process.env.GOOGLE_CALLBACK_URL = savedCallback;
    await new Promise((resolve) => provider.close(resolve));
  });

  beforeEach(() => { tokenHits = 0; delete process.env.GOOGLE_CALLBACK_URL; });

  const begin = async () => {
    const res = await request(app).get('/start');
    expect(res.status).toBe(302);
    const sent = new URL(res.headers.location).searchParams.get('state');
    const setCookie = res.headers['set-cookie'].find((line) => line.startsWith(`${OAUTH_STATE_COOKIE}=`));
    return { sent, setCookie, cookie: setCookie.split(';')[0] };
  };

  test('시작하면 무작위 값을 쿠키와 제공자 주소에 같이 싣는다', async () => {
    const first = await begin();
    const second = await begin();
    expect(first.sent).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.cookie).toBe(`${OAUTH_STATE_COOKIE}=${first.sent}`);
    expect(second.sent).not.toBe(first.sent);
    expect(first.setCookie).toMatch(/HttpOnly/i);
    expect(first.setCookie).toMatch(/SameSite=Lax/i);
    expect(first.setCookie).toMatch(/Path=\//i);
    expect(first.setCookie).toMatch(/Max-Age=600/i);
    expect(first.setCookie).not.toMatch(/Secure/i);
  });

  test('돌아오는 주소가 https 면 쿠키도 https 전용이다', async () => {
    process.env.GOOGLE_CALLBACK_URL = 'https://app.example.com/auth/google/callback';
    const { setCookie } = await begin();
    expect(setCookie).toMatch(/; Secure/i);
  });

  test('같은 값으로 돌아오면 넘어가고, 쿠키는 지운다', async () => {
    const { sent, cookie } = await begin();
    const res = await request(app).get('/cb').query({ code: 'c', state: sent }).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: '1' });
    expect(tokenHits).toBe(1);
    expect(res.headers['set-cookie'].some((line) => line.startsWith(`${OAUTH_STATE_COOKIE}=;`))).toBe(true);
  });

  const rejected = async (build) => {
    const started = await begin();
    const res = await build(request(app).get('/cb'), started);
    expect(res.status).toBe(403);
    expect(tokenHits).toBe(0);
    expect(res.headers['set-cookie'].some((line) => line.startsWith(`${OAUTH_STATE_COOKIE}=;`))).toBe(true);
  };

  test('쿠키가 없으면 거절하고 제공자에게 묻지 않는다', () =>
    rejected((req, { sent }) => req.query({ code: 'c', state: sent })));

  test('state 가 없으면 거절한다', () =>
    rejected((req, { cookie }) => req.query({ code: 'c' }).set('Cookie', cookie)));

  test('다른 브라우저에서 시작한 값이면 거절한다', async () => {
    const other = await begin();
    await rejected((req, { cookie }) => req.query({ code: 'c', state: other.sent }).set('Cookie', cookie));
  });

  test('state 가 여러 개면 거절한다', () =>
    rejected((req, { sent, cookie }) => req.query(`code=c&state=${sent}&state=${sent}`).set('Cookie', cookie)));

  test('같은 이름의 쿠키가 둘이면 거절한다', () =>
    rejected((req, { sent, cookie }) => req.query({ code: 'c', state: sent }).set('Cookie', `${cookie}; ${cookie}`)));

  test('정해 둔 꼴이 아닌 값은 양쪽이 같아도 거절한다', () =>
    rejected((req) => req.query({ code: 'c', state: 'short' }).set('Cookie', `${OAUTH_STATE_COOKIE}=short`)));

  test('제공자가 오류로 돌려보낸 요청도 값이 없으면 거절한다', () =>
    rejected((req) => req.query({ error: 'access_denied' })));
});

describe('소스 검사 — Google 로그인 경로는 state 확인 뒤에만 있다', () => {
  const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
  const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));

  /** authenticate('google', …) 호출과, 그 호출이 들어 있는 router.get(…) 의 인자 목록 */
  const findUses = () => {
    const uses = [];
    for (const file of files) {
      const source = fs.readFileSync(file, 'utf8');
      if (!/authenticate/.test(source)) continue;
      traverse(parse(source, file), {
        CallExpression(p) {
          const callee = p.node.callee;
          const name = callee.type === 'MemberExpression' ? (callee.property.name || callee.property.value) : callee.name;
          if (name !== 'authenticate') return;
          const route = p.findParent((parent) => parent.isCallExpression()
            && parent.node.callee.type === 'MemberExpression' && parent.node.callee.object.name === 'router');
          const before = [];
          if (route) {
            for (const arg of route.node.arguments) {
              if (p.isDescendant(route.get('arguments')[route.node.arguments.indexOf(arg)]) || arg === p.node) break;
              if (arg.type === 'Identifier') before.push(arg.name);
              else if (arg.type === 'CallExpression' && arg.callee.type === 'Identifier') before.push(`${arg.callee.name}()`);
              else if (arg.type === 'StringLiteral') before.push(`'${arg.value}'`);
            }
          }
          const options = p.node.arguments[1];
          const optionNames = options && options.type === 'ObjectExpression' ? options.properties.map((prop) => prop.key && prop.key.name) : [];
          uses.push({ file: rel(file), provider: p.node.arguments[0] && p.node.arguments[0].value, before, optionNames, source: source.slice(options ? options.start : p.node.start, options ? options.end : p.node.end) });
        },
      });
    }
    return uses;
  };

  test('검사할 파일을 찾았다', () => {
    expect(files.length).toBeGreaterThan(150);
  });

  test('authenticate 호출은 두 곳이고, 각각 state 미들웨어 뒤에 있다', () => {
    const uses = findUses();
    expect(uses.map((use) => `${use.file} ${use.provider} ${use.before.join(' ')}`)).toEqual([
      "src/routes/auth.js google '/google' startOAuthState",
      "src/routes/auth.js google '/google/callback' checkOAuthState()",
    ]);
  });

  test('시작하는 쪽은 미들웨어가 만든 값을 state 로 넘긴다', () => {
    const [start] = findUses();
    expect(start.optionNames).toContain('state');
    expect(start.source).toMatch(/state: res\.locals\.oauthState\b/);
  });

  test('로그인 전략을 등록하는 곳은 한 곳이고, 스스로 state 를 다루지 않는다', () => {
    const registering = files.filter((file) => /passport\.use\(/.test(fs.readFileSync(file, 'utf8'))).map(rel);
    expect(registering).toEqual(['src/config/passport.js']);
    expect(fs.readFileSync(path.join(ROOT, 'src/config/passport.js'), 'utf8')).not.toMatch(/\b(state|store|pkce)\s*:/);
  });
  test('예시 · 문서의 콜백 주소는 실제로 받는 경로다', () => {
    // 경로가 붙는 곳: server.js 의 app.use('/api/auth', …) + routes/auth.js 의 '/google/callback'
    expect(fs.readFileSync(path.join(ROOT, 'src/server.js'), 'utf8')).toMatch(/app\.use\('\/api\/auth', authRoutes\)/);
    const places = ['.env.example', '.env.production.example', 'docker-compose.yml', 'docs/CONFIGURATION.md', 'docs/DEPLOYMENT.md',
      'docs/INSTALLATION.md', 'docs/SECURITY.md', 'scripts/canary-check/docker-compose.yml'];
    let seen = 0;
    for (const place of places) {
      const lines = fs.readFileSync(path.join(ROOT, place), 'utf8').split('\n').filter((line) => /GOOGLE_CALLBACK_URL/.test(line) && /google\/callback/.test(line));
      seen += lines.length;
      for (const line of lines) expect(`${place}: ${line.split('/api/auth/google/callback').length}`).toBe(`${place}: ${line.split('google/callback').length}`);
    }
    expect(seen).toBeGreaterThanOrEqual(places.length);
  });
});
