// Google 로 가입한 계정이 복원 뒤에도 로그인할 수 있게 한다 (#1506).
// 1) 백업에 Google 계정 번호(googleId)를 담는다 — 빼면 완전 교체 복원 뒤 자기 계정을 찾지 못한다.
// 2) 예전 백업으로 복원해 연결이 끊긴 계정은 비밀번호 재설정 메일로 비밀번호를 정해 되찾는다.
// 3) 그 계정으로 Google 로그인을 하면 새 계정을 만들지 않고, 메일 · 비밀번호 로그인을 안내한다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

jest.mock('../services/emailService', () => ({ sendPasswordResetEmail: jest.fn().mockResolvedValue(true) }));

const User = require('../models/User');
const { sendPasswordResetEmail } = require('../services/emailService');
const { BACKUP_COLLECTIONS } = require('../services/backupCollections');
const { processDoc } = require('../services/backupService');
const { restoreOneDoc } = require('../services/restoreService');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const GOOGLE_ID = '100000000000000000001';
const TOKEN = 'cd34'.repeat(16);
const HASH = crypto.createHash('sha256').update(TOKEN).digest('hex');
const userConfig = () => BACKUP_COLLECTIONS.find((c) => c.name === 'User');

afterEach(() => { jest.restoreAllMocks(); jest.clearAllMocks(); });

describe('백업에 Google 계정 번호를 담는다', () => {
  test('사용자 문서에서 빼는 것은 복원 세대(sessionEpoch) 하나다', () => {
    expect(userConfig().sensitiveFields).toEqual(['sessionEpoch']);
    expect(userConfig().encryptFields).toBeUndefined();
  });

  test('기록물에 googleId 가 그대로 들어가고, sessionEpoch 는 빠진다', () => {
    const doc = { _id: 'u1', email: 'g@example.com', authProvider: 'google', googleId: GOOGLE_ID, sessionEpoch: 'old-epoch' };
    const out = processDoc(doc, userConfig());
    expect(out.googleId).toBe(GOOGLE_ID);
    expect(out).not.toHaveProperty('sessionEpoch');
  });
});

describe('복원이 googleId 를 그대로 넣는다', () => {
  const backedUp = () => ({
    _id: '64b000000000000000000001', email: 'g@example.com', nickname: '구글 가입', authProvider: 'google',
    googleId: GOOGLE_ID, isEmailVerified: true, approvalStatus: 'approved', isActive: true,
  });

  test('완전 교체 · 빈 서버 복원(문서를 새로 넣는 길): 넣는 문서에 googleId 와 이번 복원의 세대가 있다', async () => {
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne').mockResolvedValue({ acknowledged: true });
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, { sessionEpoch: 'new-epoch' }, statistics);
    expect(ok).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(1);
    const inserted = insertOne.mock.calls[0][0];
    expect(inserted.googleId).toBe(GOOGLE_ID);
    expect(inserted.authProvider).toBe('google');
    expect(inserted.sessionEpoch).toBe('new-epoch');
    expect(statistics.errors).toBe(0);
  });

  test('덮어쓰기 복원: 쓰는 값에 googleId 가 있다', async () => {
    const update = jest.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});
    const statistics = { errors: 0, skipped: 0 };
    await restoreOneDoc(backedUp(), { name: 'User', model: User }, { overwriteExisting: true, sessionEpoch: 'new-epoch' }, statistics);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][1].googleId).toBe(GOOGLE_ID);
    expect(statistics.errors).toBe(0);
  });
});

describe('Google 로 가입한 계정도 재설정 메일로 비밀번호를 정한다', () => {
  let app;
  beforeAll(() => {
    app = express();
    app.use(express.json());
    app.use('/api/auth', require('../routes/auth'));
  });

  /** 예전 백업으로 완전 교체 복원한 뒤의 Google 가입 계정 — 비밀번호도 Google 연결 값도 없다 */
  const restoredGoogleUser = (extra = {}) => new User({
    email: 'g@example.com', nickname: '구글 가입', authProvider: 'google', isEmailVerified: false,
    approvalStatus: 'approved', isActive: true, ...extra,
  });

  test('재설정 메일 요청은 메일 주소로만 찾는다 — 가입한 길(authProvider)을 조건에 넣지 않는다', async () => {
    const user = restoredGoogleUser();
    const findOne = jest.spyOn(User, 'findOne').mockResolvedValue(user);
    jest.spyOn(user, 'save').mockResolvedValue(user);
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'G@Example.com' });
    expect(res.status).toBe(200);
    expect(findOne).toHaveBeenCalledWith({ email: 'g@example.com' });
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordResetEmail.mock.calls[0][0]).toBe('g@example.com');
  });

  test('없는 주소여도 같은 답이고 메일을 보내지 않는다', async () => {
    jest.spyOn(User, 'findOne').mockResolvedValue(null);
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@example.com' });
    expect(res.status).toBe(200);
    expect(sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  test('연결이 끊긴 Google 가입 계정: 비밀번호를 정하면 메일 · 비밀번호 계정이 되고, 그 전 로그인을 끊는다', async () => {
    const user = restoredGoogleUser({ passwordResetToken: HASH, passwordResetExpires: Date.now() + 60000 });
    const tokenVersionBefore = user.tokenVersion || 0;
    const findOne = jest.spyOn(User, 'findOne').mockResolvedValue(user);
    const save = jest.spyOn(user, 'save').mockResolvedValue(user);
    const res = await request(app).post('/api/auth/reset-password').send({ token: TOKEN, password: 'Newpass123!', confirmPassword: 'Newpass123!' });
    expect(res.status).toBe(200);
    expect(findOne).toHaveBeenCalledWith({ passwordResetToken: HASH, passwordResetExpires: { $gt: expect.any(Number) } });
    expect(save).toHaveBeenCalledTimes(1);
    expect(user.authProvider).toBe('local');
    expect(user.password).toBe('Newpass123!'); // 해시는 저장 훅이 한다 (여기서는 저장을 막았다)
    expect(user.isEmailVerified).toBe(true);
    expect(user.passwordResetToken).toBeUndefined();
    expect(user.tokenVersion).toBe(tokenVersionBefore + 1);
    expect(user.isLocalUser()).toBe(true);
    // 스키마 검사를 지난다 — Google 연결 값이 없는 계정은 비밀번호가 있어야 한다
    expect(user.validateSync()).toBeUndefined();
  });

  test('Google 연결 값이 남아 있는 계정: 비밀번호를 정해도 googleId 를 지우지 않는다 — Google 로그인도 그대로 된다', async () => {
    const user = restoredGoogleUser({ googleId: GOOGLE_ID, passwordResetToken: HASH, passwordResetExpires: Date.now() + 60000 });
    jest.spyOn(User, 'findOne').mockResolvedValue(user);
    jest.spyOn(user, 'save').mockResolvedValue(user);
    const res = await request(app).post('/api/auth/reset-password').send({ token: TOKEN, password: 'Newpass123!', confirmPassword: 'Newpass123!' });
    expect(res.status).toBe(200);
    expect(user.authProvider).toBe('local');
    expect(user.googleId).toBe(GOOGLE_ID);
  });

  test('메일 · 비밀번호 로그인은 메일 계정(authProvider local)을 찾는다 — 비밀번호를 정한 계정이 그 조건에 든다', () => {
    const signin = read('src/routes/auth.js').split("router.post('/signin'")[1].split('router.')[0];
    expect(signin).toMatch(/authProvider: 'local'/);
  });
});

describe('Google 로그인 — 그 주소로 가입된 계정이 이미 있으면', () => {
  const ID = 'example-client.apps.googleusercontent.com';
  const env = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET };
  afterAll(() => {
    if (env.id === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = env.id;
    if (env.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = env.secret;
  });

  /** 등록된 전략의 확인 함수와, 그 함수가 쓰는 모델 모의 객체 */
  function loadVerify(models) {
    process.env.GOOGLE_CLIENT_ID = ID; process.env.GOOGLE_CLIENT_SECRET = 'example-secret';
    let verify;
    jest.isolateModules(() => {
      jest.doMock('../models/User', () => models.User);
      jest.doMock('../models/Group', () => models.Group);
      verify = require('../config/passport')._strategy('google')._verify;
    });
    return verify;
  }
  const profile = (email) => ({ id: GOOGLE_ID, displayName: '구글 가입', emails: [{ value: email, verified: true }], photos: [] });
  const run = (verify, p) => new Promise((resolve) => verify('access', 'refresh', p, (...args) => resolve(args)));

  test('새 계정을 만들지 않고, 잇지도 않고, 사유를 돌려준다 — 주소는 앞뒤 공백을 떼고 소문자로 견준다', async () => {
    const UserMock = jest.fn();
    UserMock.findOne = jest.fn().mockResolvedValue(null);
    UserMock.exists = jest.fn().mockResolvedValue({ _id: 'u1' });
    const Group = { findDefault: jest.fn() };
    const verify = loadVerify({ User: UserMock, Group });
    const [err, user, info] = await run(verify, profile(' G@Example.com '));
    expect(err).toBeNull();
    expect(user).toBe(false);
    expect(info).toEqual({ reason: 'email_in_use' });
    expect(UserMock.findOne).toHaveBeenCalledWith({ googleId: GOOGLE_ID });
    expect(UserMock.exists).toHaveBeenCalledWith({ email: 'g@example.com' });
    expect(UserMock).not.toHaveBeenCalled();
    expect(Group.findDefault).not.toHaveBeenCalled();
  });

  test('Google 계정 번호로 찾은 계정은 전처럼 로그인한다 — 주소를 견주지 않는다', async () => {
    const found = { email: 'g@example.com', isEmailVerified: true, updateLastLogin: jest.fn(), updateAdminStatus: jest.fn() };
    const UserMock = jest.fn();
    UserMock.findOne = jest.fn().mockResolvedValue(found);
    UserMock.exists = jest.fn();
    const verify = loadVerify({ User: UserMock, Group: { findDefault: jest.fn() } });
    const [err, user] = await run(verify, profile('g@example.com'));
    expect(err).toBeNull();
    expect(user).toBe(found);
    expect(UserMock.exists).not.toHaveBeenCalled();
  });

  test('그 주소의 계정이 없으면 전처럼 새로 만든다', async () => {
    const created = { isAdmin: false, updateAdminStatus: jest.fn(), save: jest.fn().mockResolvedValue() };
    const UserMock = jest.fn(() => created);
    UserMock.findOne = jest.fn().mockResolvedValue(null);
    UserMock.exists = jest.fn().mockResolvedValue(null);
    const verify = loadVerify({ User: UserMock, Group: { findDefault: jest.fn().mockResolvedValue(null) } });
    const [err, user] = await run(verify, profile('new@example.com'));
    expect(err).toBeNull();
    expect(user).toBe(created);
    expect(UserMock).toHaveBeenCalledWith(expect.objectContaining({ googleId: GOOGLE_ID, email: 'new@example.com', authProvider: 'google' }));
    expect(created.save).toHaveBeenCalledTimes(1);
  });

  test('돌아온 경로는 그 사유를 로그인 화면의 안내 번호로 넘기고, 화면은 그 번호를 안내한다', () => {
    const callback = read('src/routes/auth.js').split("router.get('/google/callback'")[1].split('async (req, res)')[0];
    expect(callback).toMatch(/info\?\.reason === 'email_in_use'/);
    expect(callback).toMatch(/\/login\?error=email_in_use/);
    const login = read('frontend/src/pages/Login.js');
    expect(login).toMatch(/error === 'email_in_use'/);
    expect(login).toMatch(/비밀번호 찾기/);
  });
});

describe('화면 문구', () => {
  test('비밀번호 찾기 화면이 Google 가입 계정을 막는다고 적지 않는다', () => {
    const screen = read('frontend/src/pages/ForgotPassword.js');
    expect(screen).not.toMatch(/Google 계정으로 가입하신 경우 이메일\/비밀번호 재설정을 사용하실 수 없습니다/);
    expect(screen).toMatch(/Google 로 가입한 계정도 받을 수 있습니다/);
  });
});
