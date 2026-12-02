const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { Passport } = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');
const { startOAuthState, checkOAuthState, leaveLoginHandoff, takeLoginHandoff, STATE_COOKIE, HANDOFF_COOKIE } = require('../middleware/oauthState');
const OAUTH_STATE_COOKIE = STATE_COOKIE;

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
    const reject = (req, res) => res.status(403).json({ rejected: true });
    app.get('/start', startOAuthState(reject),
      (req, res, next) => passport.authenticate('google', { session: false, scope: ['profile'], state: res.locals.oauthState })(req, res, next));
    app.get('/cb', checkOAuthState(reject),
      passport.authenticate('google', { session: false }),
      (req, res) => { leaveLoginHandoff(req, res, 'aaa.bbb.ccc'); res.json({ user: req.user.id }); });
    app.post('/complete', (req, res) => res.json({ token: takeLoginHandoff(req, res) }));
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

  test('돌아오는 주소가 https 면 쿠키는 https 전용이고, 다른 하위 도메인이 심을 수 없는 이름을 쓴다', async () => {
    process.env.GOOGLE_CALLBACK_URL = 'https://app.example.com/api/auth/google/callback';
    const res = await request(app).get('/start');
    const sent = new URL(res.headers.location).searchParams.get('state');
    const line = res.headers['set-cookie'].find((item) => item.startsWith(`__Host-${OAUTH_STATE_COOKIE}=`));
    expect(line).toMatch(/; Secure/i);
    expect(line).toMatch(/Path=\//i);
    expect(line).not.toMatch(/Domain=/i);
    // 보호되지 않는 이름으로 온 쿠키는 읽지 않는다
    const plain = await request(app).get('/cb').query({ code: 'c', state: sent }).set('Cookie', `${OAUTH_STATE_COOKIE}=${sent}`);
    expect(plain.status).toBe(403);
    expect(tokenHits).toBe(0);
    const guarded = await request(app).get('/cb').query({ code: 'c', state: sent }).set('Cookie', `__Host-${OAUTH_STATE_COOKIE}=${sent}`);
    expect(guarded.status).toBe(200);
  });

  test('시작하는 주소에 code 가 붙어 오면 받지 않는다 — 제공자에게 묻지 않는다', async () => {
    const res = await request(app).get('/start').query({ code: 'c' });
    expect(res.status).toBe(403);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(tokenHits).toBe(0);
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
    // 거절할 때는 쿠키를 건드리지 않는다 — 남이 만든 주소를 열었다고 진행 중인 로그인이 끊기지 않는다
    expect(res.headers['set-cookie']).toBeUndefined();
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

describe('로그인 토큰 전달 — 주소가 아니라 그 브라우저에 맡긴다', () => {
  const savedCallback = process.env.GOOGLE_CALLBACK_URL;
  afterEach(() => { if (savedCallback === undefined) delete process.env.GOOGLE_CALLBACK_URL; else process.env.GOOGLE_CALLBACK_URL = savedCallback; });

  const build = () => {
    const app = express();
    app.get('/leave', (req, res) => { leaveLoginHandoff(req, res, 'aaa.bbb.ccc'); res.end(); });
    app.post('/take', (req, res) => res.json({ token: takeLoginHandoff(req, res) }));
    return app;
  };

  test('맡길 때: 스크립트가 못 읽고, 다른 사이트에서 온 요청에는 실리지 않고, 1분 뒤 사라진다', async () => {
    delete process.env.GOOGLE_CALLBACK_URL;
    const res = await request(build()).get('/leave');
    const line = res.headers['set-cookie'].find((item) => item.startsWith(`${HANDOFF_COOKIE}=`));
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/SameSite=Strict/i);
    expect(line).toMatch(/Max-Age=60\b/i);
    expect(line).toMatch(/Path=\//i);
  });

  test('https 에서는 다른 하위 도메인이 심을 수 없는 이름만 읽는다', async () => {
    process.env.GOOGLE_CALLBACK_URL = 'https://app.example.com/api/auth/google/callback';
    const app = build();
    const res = await request(app).get('/leave');
    expect(res.headers['set-cookie'].some((item) => item.startsWith(`__Host-${HANDOFF_COOKIE}=aaa.bbb.ccc`) && /; Secure/i.test(item))).toBe(true);
    expect((await request(app).post('/take').set('Cookie', `${HANDOFF_COOKIE}=aaa.bbb.ccc`)).body).toEqual({ token: null });
    expect((await request(app).post('/take').set('Cookie', `__Host-${HANDOFF_COOKIE}=aaa.bbb.ccc`)).body).toEqual({ token: 'aaa.bbb.ccc' });
  });

  test('꺼낼 때: 한 번 주고 지운다. 없거나 · 둘이거나 · 꼴이 틀리면 주지 않는다', async () => {
    delete process.env.GOOGLE_CALLBACK_URL;
    const app = build();
    const ok = await request(app).post('/take').set('Cookie', `${HANDOFF_COOKIE}=aaa.bbb.ccc`);
    expect(ok.body).toEqual({ token: 'aaa.bbb.ccc' });
    expect(ok.headers['set-cookie'].some((item) => item.startsWith(`${HANDOFF_COOKIE}=;`))).toBe(true);
    const empty = await request(app).post('/take');
    expect(empty.body).toEqual({ token: null });
    expect(empty.headers['set-cookie']).toBeUndefined(); // 빈 요청은 쿠키를 건드리지 않는다
    expect((await request(app).post('/take').set('Cookie', `${HANDOFF_COOKIE}=aaa.bbb.ccc; ${HANDOFF_COOKIE}=ddd.eee.fff`)).body).toEqual({ token: null });
    expect((await request(app).post('/take').set('Cookie', `${HANDOFF_COOKIE}=not-a-token`)).body).toEqual({ token: null });
  });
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
          const method = route ? route.node.callee.property.name : '?';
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
          uses.push({ method, file: rel(file), provider: p.node.arguments[0] && p.node.arguments[0].value, before, optionNames, source: source.slice(options ? options.start : p.node.start, options ? options.end : p.node.end) });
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
    expect(uses.map((use) => `${use.file} ${use.method} ${use.provider} ${use.before.join(' ')}`)).toEqual([
      "src/routes/auth.js get google '/google' startOAuthState()",
      "src/routes/auth.js get google '/google/callback' checkOAuthState()",
    ]);
    // authenticate 라는 이름은 그 두 곳에만 나온다 — 다른 이름에 담아 부르는 길을 막는다
    const mentions = files.filter((file) => rel(file) !== 'src/middleware/oauthState.js').reduce((sum, file) => sum + (fs.readFileSync(file, 'utf8').match(/\bauthenticate\b/g) || []).length, 0);
    expect(mentions).toBe(2);
    // 두 미들웨어는 정해 둔 파일에서 가져온 것이고, 다른 이름으로 다시 담지 않는다
    const routes = fs.readFileSync(path.join(ROOT, 'src/routes/auth.js'), 'utf8');
    expect(routes).toMatch(/const \{ startOAuthState, checkOAuthState, leaveLoginHandoff, takeLoginHandoff \} = require\('\.\.\/middleware\/oauthState'\);/);
    for (const name of ['startOAuthState', 'checkOAuthState']) expect(routes.match(new RegExp(`\\b${name}\\b`, 'g'))).toHaveLength(2);
  });

  test('시작하는 쪽은 미들웨어가 만든 값을 state 로 넘긴다', () => {
    const [start] = findUses();
    expect(start.optionNames.filter((name) => name === 'state')).toHaveLength(1);
    expect(start.optionNames).toEqual(['session', 'scope', 'state']);
    expect(start.source).toMatch(/state: res\.locals\.oauthState\b/);
  });

  test('로그인 전략을 등록하는 곳은 한 곳이고, 스스로 state 를 다루지 않는다', () => {
    const registering = files.filter((file) => /passport\.use\(/.test(fs.readFileSync(file, 'utf8'))).map(rel);
    expect(registering).toEqual(['src/config/passport.js']);
    expect(fs.readFileSync(path.join(ROOT, 'src/config/passport.js'), 'utf8')).not.toMatch(/\b(state|store|pkce)\s*:/);
  });
  test('로그인 토큰을 주소에 싣지 않고, 화면도 주소에서 읽지 않는다', () => {
    const routes = fs.readFileSync(path.join(ROOT, 'src/routes/auth.js'), 'utf8');
    // 주소에 토큰을 붙이는 곳은 재설정 메일 링크 하나뿐이다 (#1402)
    expect(routes.match(/[#?&]token=/g)).toEqual(['#token=']);
    expect(routes).toMatch(/reset-password#token=\$\{resetToken\}/);
    expect(routes).toMatch(/leaveLoginHandoff\(req, res, token\);\s+const frontendUrl = [^\n]+\n\s+res\.redirect\(`\$\{frontendUrl\}\/auth\/callback`\);/);
    const screen = fs.readFileSync(path.join(ROOT, 'frontend/src/pages/AuthCallback.js'), 'utf8');
    expect(screen).not.toMatch(/location\.(hash|search|href)|get\('token'\)|URLSearchParams\(/);
    expect(screen).toMatch(/authAPI\.completeGoogleLogin\(\)/);
    // 꺼내는 요청은 지금의 로그인과 무관하다 — 401 이 와도 이미 해 둔 로그인을 지우지 않는다
    const client = fs.readFileSync(path.join(ROOT, 'frontend/src/services/api.js'), 'utf8');
    expect(client).toMatch(/completeGoogleLogin: \(\) => api\.post\('\/auth\/google\/complete', undefined, \{ skipErrorToast: true, noLogin: true \}\)/);
    expect(client).toMatch(/if \(!error\.config\?\.noLogin && \(!sent \|\| sent === current\)\)/);
    expect(fs.readFileSync(path.join(ROOT, 'src/middleware/backupLock.js'), 'utf8')).toMatch(/req\.path === '\/auth\/google\/complete'/);
    // login(…) 에 토큰을 넘기는 화면은 로그인 · 가입 · 이 콜백뿐이다 — 주소에서 읽은 값을 넘기는 화면이 생기면 여기서 걸린다
    const callers = listSourceFiles(['frontend/src']).filter((file) => !/\.test\.js$/.test(file) && /\blogin\(/.test(fs.readFileSync(file, 'utf8'))).map(rel).sort();
    expect(callers).toEqual(expect.arrayContaining(['frontend/src/pages/AuthCallback.js']));
    expect(callers.length).toBeLessThanOrEqual(4);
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
