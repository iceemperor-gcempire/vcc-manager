const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { ROOT } = require('../../scripts/log-call-rule');
const { googleLoginEnabled, googleCredentials, requireGoogleLogin } = require('../config/googleLogin');

// Google 로그인 값을 넣지 않은 설치본에서는 버튼과 경로를 닫는다 (#1416).

const ID = 'example-client.apps.googleusercontent.com';

describe('쓰는 설치본인지', () => {
  test('ID 가 Google 꼴이고 비밀 값이 있을 때만 쓴다', () => {
    expect(googleLoginEnabled({ GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: 'example-secret' })).toBe(true);
    expect(googleLoginEnabled({ GOOGLE_CLIENT_ID: ` ${ID} `, GOOGLE_CLIENT_SECRET: 'example-secret' })).toBe(true);
  });

  test.each([
    ['아무것도 없음', {}],
    ['빈 값', { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }],
    ['ID 만', { GOOGLE_CLIENT_ID: ID }],
    ['비밀 값만', { GOOGLE_CLIENT_SECRET: 'example-secret' }],
    ['자리 채움 ID', { GOOGLE_CLIENT_ID: 'your_google_client_id', GOOGLE_CLIENT_SECRET: 'your_google_client_secret' }],
    ['꼴이 비슷한 다른 주소', { GOOGLE_CLIENT_ID: 'x.apps.googleusercontent.com.example.org', GOOGLE_CLIENT_SECRET: 'example-secret' }],
    ['너무 짧은 비밀 값', { GOOGLE_CLIENT_ID: ID, GOOGLE_CLIENT_SECRET: 'short' }],
    ['글이 아닌 값', { GOOGLE_CLIENT_ID: 1, GOOGLE_CLIENT_SECRET: {} }],
  ])('%s → 쓰지 않는다', (name, env) => {
    expect(googleLoginEnabled(env)).toBe(false);
  });
});

test('로그인 전략에는 판단에 쓴 것과 같은 값(앞뒤 공백을 뗀 것)을 넘긴다', () => {
  expect(googleCredentials({ GOOGLE_CLIENT_ID: ` ${ID}\n`, GOOGLE_CLIENT_SECRET: ' example-secret ' })).toEqual({ clientID: ID, clientSecret: 'example-secret' });
  expect(fs.readFileSync(path.join(ROOT, 'src/config/passport.js'), 'utf8')).toMatch(/\.\.\.googleCredentials\(\),/);
});

describe('경로', () => {
  const saved = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
  const restore = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  afterEach(() => { restore('GOOGLE_CLIENT_ID', saved.id); restore('GOOGLE_CLIENT_SECRET', saved.secret); });

  const app = express();
  app.use('/google', requireGoogleLogin);
  app.get('/google', (req, res) => res.json({ reached: 'start' }));
  app.get('/google/callback', (req, res) => res.json({ reached: 'callback' }));

  test('값이 없으면 두 경로 모두 없는 것처럼 답한다', async () => {
    delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
    expect((await request(app).get('/google')).status).toBe(404);
    expect((await request(app).get('/google/callback?code=x&state=y')).status).toBe(404);
  });

  test('값이 있으면 지나간다', async () => {
    process.env.GOOGLE_CLIENT_ID = ID; process.env.GOOGLE_CLIENT_SECRET = 'example-secret';
    expect((await request(app).get('/google')).body).toEqual({ reached: 'start' });
    expect((await request(app).get('/google/callback')).body).toEqual({ reached: 'callback' });
  });

  test('값이 없어도 로그인 전략 파일을 불러올 수 있다 — 서버가 뜬다', () => {
    delete process.env.GOOGLE_CLIENT_ID; delete process.env.GOOGLE_CLIENT_SECRET;
    jest.isolateModules(() => {
      jest.doMock('../models/User', () => ({}));
      jest.doMock('../models/Group', () => ({}));
      const passport = require('../config/passport');
      expect(passport._strategy('google')).toBeUndefined();
    });
  });

  test('값이 있으면 전략을 등록한다', () => {
    process.env.GOOGLE_CLIENT_ID = ID; process.env.GOOGLE_CLIENT_SECRET = 'example-secret';
    jest.isolateModules(() => {
      jest.doMock('../models/User', () => ({}));
      jest.doMock('../models/Group', () => ({}));
      const passport = require('../config/passport');
      expect(passport._strategy('google')).toBeDefined();
    });
  });
});

describe('소스 검사 — 판단은 한 곳에서 하고, 경로 · 전략 · 화면이 그것을 본다', () => {
  const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

  test('Google 경로를 등록하기 전에 문을 먼저 단다', () => {
    const routes = read('src/routes/auth.js');
    const gate = routes.indexOf("router.use('/google', requireGoogleLogin);");
    const paths = [...routes.matchAll(/router\.(get|post|put|delete|all)\('\/google[^']*'/g)];
    expect(gate).toBeGreaterThan(0);
    expect(paths.map((m) => m[0])).toEqual(["router.get('/google'", "router.get('/google/callback'"]);
    for (const match of paths) expect(match.index).toBeGreaterThan(gate);
  });

  test('전략 등록은 판단 안에 있다', () => {
    expect(read('src/config/passport.js')).toMatch(/if \(googleLoginEnabled\(\)\) \{\n\s+passport\.use\(new GoogleStrategy\(/);
  });

  test('환경 값을 직접 읽어 판단하는 곳은 없다', () => {
    // GOOGLE_CLIENT_ID 를 읽는 곳: 판단 모듈, 전략 등록
    for (const file of ['src/routes/auth.js', 'src/server.js']) expect(read(file)).not.toMatch(/GOOGLE_CLIENT_(ID|SECRET)/);
  });

  test('화면의 Google 버튼은 한 곳이고, 서버가 쓴다고 한 때만 보인다', () => {
    const button = read('frontend/src/components/auth/GoogleLoginButton.js');
    expect(button).toMatch(/if \(data\?\.googleLogin !== true\) return/);
    for (const page of ['frontend/src/pages/Login.js', 'frontend/src/pages/Signup.js']) {
      const source = read(page);
      expect(source).toMatch(/<GoogleLoginButton label="/);
      expect(source).not.toMatch(/auth\/google|GoogleIcon/);
    }
    expect(read('src/routes/auth.js')).toMatch(/res\.json\(\{ googleLogin: googleLoginEnabled\(\) \}\);/);
  });
});
