// 비밀번호 재설정 토큰을 주소에 싣지 않는다 (#1402).
// 주소에 실으면 접근 로그 · 프록시 로그 · Referer 에 남는다 — 메일 링크는 조각(#)으로, 검증은 본문으로.
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

jest.mock('../services/emailService', () => ({ sendPasswordResetEmail: jest.fn().mockResolvedValue(true) }));
jest.mock('../models/User');

const User = require('../models/User');
const { sendPasswordResetEmail } = require('../services/emailService');

const TOKEN = 'ab12'.repeat(16);
const HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/auth', require('../routes/auth'));
});
beforeEach(() => { jest.clearAllMocks(); });

describe('재설정 메일의 링크', () => {
  test('토큰을 조각(#token=)에 싣는다 — 경로 · 쿼리에는 없다', async () => {
    const user = { email: 'someone@example.com', createPasswordResetToken: jest.fn(() => TOKEN), clearPasswordResetToken: jest.fn(), revokeAllSessionsOnSave: jest.fn(), save: jest.fn().mockResolvedValue() };
    User.findOne.mockResolvedValue(user);
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'someone@example.com' });
    expect(res.status).toBe(200);
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    const url = new URL(sendPasswordResetEmail.mock.calls[0][1]);
    expect(url.pathname).toBe('/reset-password');
    expect(url.search).toBe('');
    expect(url.hash).toBe(`#token=${TOKEN}`);
    // 서버로 가는 부분(조각 앞)에는 토큰이 없다
    expect(`${url.origin}${url.pathname}${url.search}`).not.toContain(TOKEN);
    expect(res.text).not.toContain(TOKEN);
  });
});

describe('POST /auth/verify-reset-token — 토큰은 본문으로', () => {
  test('유효한 토큰: 저장된 해시와 만료 전 조건으로 찾는다', async () => {
    User.findOne.mockResolvedValue({ _id: 'u1' });
    const res = await request(app).post('/api/auth/verify-reset-token').send({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ valid: true });
    expect(User.findOne).toHaveBeenCalledWith({ passwordResetToken: HASH, passwordResetExpires: { $gt: expect.any(Number) } });
  });

  test('맞는 사용자가 없으면 400', async () => {
    User.findOne.mockResolvedValue(null);
    const res = await request(app).post('/api/auth/verify-reset-token').send({ token: TOKEN });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ valid: false });
  });

  test.each([
    ['없음', {}], ['빈 글', { token: '' }], ['짧음', { token: 'abc' }], ['한 글자 김', { token: `${TOKEN}0` }], ['16진수가 아님', { token: 'z'.repeat(64) }],
    ['숫자', { token: 12345 }], ['배열', { token: [TOKEN] }], ['객체(조회 연산자)', { token: { $ne: null } }], ['null', { token: null }], ['참', { token: true }],
  ])('토큰 꼴이 아니면(%s) DB 를 묻지 않고 400 — 던지지 않는다', async (_, body) => {
    const res = await request(app).post('/api/auth/verify-reset-token').send(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ valid: false });
    expect(User.findOne).not.toHaveBeenCalled();
  });

  test('본문이 없어도 400', async () => {
    const res = await request(app).post('/api/auth/verify-reset-token');
    expect(res.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });
});

describe('주소에 토큰을 받는 경로는 없다', () => {
  test('예전의 GET /auth/verify-reset-token/:token 은 404 — 옛 메일의 링크는 받지 않는다', async () => {
    const res = await request(app).get(`/api/auth/verify-reset-token/${TOKEN}`);
    expect(res.status).toBe(404);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  test('인증 라우트에 :token 을 경로로 받는 곳이 없다', () => {
    const router = require('../routes/auth');
    const paths = router.stack.filter((l) => l.route).map((l) => l.route.path);
    expect(paths).toContain('/verify-reset-token');
    expect(paths.filter((p) => /:token/i.test(p))).toEqual([]);
  });
});

describe('POST /auth/reset-password — 같은 토큰 읽기를 쓴다', () => {
  const GOOD = { password: 'Abcdef1!', confirmPassword: 'Abcdef1!' };

  test('유효한 토큰이면 비밀번호를 바꾸고 토큰을 지운다', async () => {
    const user = { clearPasswordResetToken: jest.fn(), revokeAllSessionsOnSave: jest.fn(), save: jest.fn().mockResolvedValue() };
    User.findOne.mockResolvedValue(user);
    const res = await request(app).post('/api/auth/reset-password').send({ token: TOKEN, ...GOOD });
    expect(res.status).toBe(200);
    expect(User.findOne).toHaveBeenCalledWith({ passwordResetToken: HASH, passwordResetExpires: { $gt: expect.any(Number) } });
    expect(user.password).toBe(GOOD.password);
    expect(user.clearPasswordResetToken).toHaveBeenCalledTimes(1);
    // 그 계정에 이미 발급된 로그인 토큰도 같은 저장에서 끊는다 (#1413)
    expect(user.revokeAllSessionsOnSave).toHaveBeenCalledTimes(1);
    expect(user.revokeAllSessionsOnSave.mock.invocationCallOrder[0]).toBeLessThan(user.save.mock.invocationCallOrder[0]);
    expect(user.save).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['객체(조회 연산자)', { $ne: null }], ['배열', [TOKEN]], ['숫자', 1], ['토큰 꼴이 아닌 글', 'not-a-token'],
  ])('토큰이 %s 이면 아무 비밀번호도 바꾸지 않는다 — 400', async (_, token) => {
    const res = await request(app).post('/api/auth/reset-password').send({ token, ...GOOD });
    expect(res.status).toBe(400);
    expect(User.findOne).not.toHaveBeenCalled();
  });

  test('맞는 사용자가 없으면 400 이고 저장하지 않는다', async () => {
    User.findOne.mockResolvedValue(null);
    const res = await request(app).post('/api/auth/reset-password').send({ token: TOKEN, ...GOOD });
    expect(res.status).toBe(400);
  });
});

describe('백업 · 복원 중 (유지보수 잠금)', () => {
  const lock = require('../middleware/backupLock');
  let locked;
  beforeAll(() => {
    locked = express();
    locked.use(express.json());
    locked.use('/api', lock.blockDuringBackup);
    locked.use('/api/auth', require('../routes/auth'));
  });
  afterEach(() => { lock.endBackupLock(); lock.endRestoreLock(); });

  test('복원 중에도 같다 — 검증은 통과, 저장은 막힌다', async () => {
    lock.startRestoreLock('restore-1');
    User.findOne.mockResolvedValue({ _id: 'u1' });
    expect((await request(locked).post('/api/auth/verify-reset-token').send({ token: TOKEN })).status).toBe(200);
    expect((await request(locked).post('/api/auth/reset-password').send({ token: TOKEN, password: 'Abcdef1!', confirmPassword: 'Abcdef1!' })).status).toBe(503);
  });

  test('토큰 검증은 통과한다 — 읽기다. 막으면 유효한 링크가 만료로 보인다', async () => {
    lock.startBackupLock('job-1');
    User.findOne.mockResolvedValue({ _id: 'u1' });
    const res = await request(locked).post('/api/auth/verify-reset-token').send({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ valid: true });
  });

  test('비밀번호 저장은 계속 막는다 — 사용자 문서를 쓰는 일이다', async () => {
    lock.startBackupLock('job-1');
    const user = { clearPasswordResetToken: jest.fn(), revokeAllSessionsOnSave: jest.fn(), save: jest.fn().mockResolvedValue() };
    User.findOne.mockResolvedValue(user);
    const res = await request(locked).post('/api/auth/reset-password').send({ token: TOKEN, password: 'Abcdef1!', confirmPassword: 'Abcdef1!' });
    expect(res.status).toBe(503);
    expect(user.save).not.toHaveBeenCalled();
    // 재설정 메일 요청도 막힌다 (토큰을 사용자 문서에 쓴다)
    const forgot = await request(locked).post('/api/auth/forgot-password').send({ email: 'someone@example.com' });
    expect(forgot.status).toBe(503);
  });

  test('통과시키는 경로는 정확히 그 하나다 — 비슷한 이름은 막힌다', async () => {
    lock.startBackupLock('job-1');
    for (const path of ['/api/auth/verify-reset-token/', '/api/auth/verify-reset-token/x', '/api/auth/verify-reset-tokens', '/api/auth/Verify-Reset-Token']) {
      const res = await request(locked).post(path).send({ token: TOKEN });
      expect([503]).toContain(res.status);
    }
  });
});
