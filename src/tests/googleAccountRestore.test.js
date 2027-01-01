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

describe('백업의 Google 계정 번호를 이 서버의 다른 계정이 이미 쓰고 있으면 (합치기 · 덮어쓰기)', () => {
  /** 몽고 드라이버가 고유 색인 충돌로 던지는 오류의 꼴 */
  const duplicate = (field) => Object.assign(new Error(`E11000 duplicate key error collection: users index: ${field}_1 dup key`), { code: 11000, keyPattern: { [field]: 1 } });
  const backedUp = () => ({ _id: '64b000000000000000000002', email: 'other@example.com', nickname: '다른 서버 가입', authProvider: 'google', googleId: GOOGLE_ID });
  const warn = () => jest.spyOn(console, 'warn').mockImplementation(() => {});
  const quiet = () => jest.spyOn(console, 'error').mockImplementation(() => {});

  test('합치기: 번호를 빼고 다시 넣는다 — 사용자 문서를 잃지 않고, 센 수를 남긴다', async () => {
    warn();
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne')
      .mockRejectedValueOnce(duplicate('googleId'))
      .mockResolvedValueOnce({ acknowledged: true });
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, { sessionEpoch: 'e' }, statistics);
    expect(ok).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(2);
    expect(insertOne.mock.calls[0][0].googleId).toBe(GOOGLE_ID);
    expect(insertOne.mock.calls[1][0]).not.toHaveProperty('googleId');
    expect(insertOne.mock.calls[1][0].email).toBe('other@example.com');
    expect(insertOne.mock.calls[1][0].sessionEpoch).toBe('e');
    expect(statistics).toMatchObject({ errors: 0, googleIdConflicts: 1 });
  });

  test('덮어쓰기: 백업의 번호만 빼고 다시 쓴다 — 이 서버에 있던 연결은 지우지 않는다', async () => {
    warn();
    const update = jest.spyOn(User, 'findByIdAndUpdate')
      .mockRejectedValueOnce(duplicate('googleId'))
      .mockResolvedValueOnce({});
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, { overwriteExisting: true }, statistics);
    expect(ok).toBe(true);
    expect(update).toHaveBeenCalledTimes(2);
    // 같은 문서를 같은 옵션으로 다시 쓴다
    expect(update.mock.calls[1][0]).toBe(update.mock.calls[0][0]);
    expect(String(update.mock.calls[1][0])).toBe('64b000000000000000000002');
    expect(update.mock.calls[1][2]).toEqual(update.mock.calls[0][2]);
    expect(update.mock.calls[1][2]).toMatchObject({ upsert: true, timestamps: false });
    const retried = update.mock.calls[1][1];
    expect(retried).not.toHaveProperty('googleId');
    // 같은 _id 의 문서에 이 서버의 연결이 있으면 남는다 — 지우는 연산을 싣지 않는다 (번호를 백업하지 않던 때와 같다)
    expect(JSON.stringify(retried)).not.toMatch(/\$unset|googleId/);
    expect(retried.email).toBe('other@example.com');
    expect(statistics).toMatchObject({ errors: 0, googleIdConflicts: 1 });
  });

  test('합치기: 다시 쓸 때 같은 _id 가 생겨 건너뛰면 번호 충돌로 세지 않는다', async () => {
    warn();
    jest.spyOn(User, 'findById').mockResolvedValueOnce(null).mockResolvedValueOnce({ _id: 'x' });
    const insertOne = jest.spyOn(User.collection, 'insertOne').mockRejectedValueOnce(duplicate('googleId'));
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, {}, statistics);
    expect(ok).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(statistics.skipped).toBe(1);
    expect(statistics.googleIdConflicts).toBeUndefined();
  });

  test.each([
    ['서버가 다른 칸(메일)을 알려 줬는데 문구에 googleId 색인 이름이 섞인 경우', Object.assign(new Error('E11000 duplicate key error index: googleId_1 dup key'), { code: 11000, keyPattern: { email: 1 } })],
    ['googleId 가 든 복합 색인', Object.assign(new Error('E11000 duplicate key error index: googleId_1_email_1 dup key'), { code: 11000, keyPattern: { googleId: 1, email: 1 } })],
    ['칸을 알려 주지 않고, 다른 색인의 겹친 값 글에 googleId 색인 이름이 든 경우', Object.assign(new Error('E11000 duplicate key error collection: vcc.users index: email_1 dup key: { email: "index: googleId_1 dup key" }'), { code: 11000 })],
    ['칸을 알려 주지 않고 문구의 색인 이름이 다른 경우', Object.assign(new Error('E11000 duplicate key error index: googleId_other dup key'), { code: 11000 })],
    ['고유 색인 충돌이 아닌 오류', Object.assign(new Error('index: googleId_1 dup key'), { code: 2 })],
  ])('번호 충돌로 보지 않는다 — %s', async (_, err) => {
    quiet();
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne').mockRejectedValue(err);
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, {}, statistics);
    expect(ok).toBe(false);
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(statistics.errors).toBe(1);
  });

  test('칸을 알려 주지 않아도 문구가 googleId 색인이면 번호 충돌로 본다', async () => {
    warn();
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne')
      .mockRejectedValueOnce(Object.assign(new Error('E11000 duplicate key error collection: vcc.users index: googleId_1 dup key: { googleId: "x" }'), { code: 11000 }))
      .mockResolvedValueOnce({ acknowledged: true });
    const statistics = { errors: 0, skipped: 0 };
    expect(await restoreOneDoc(backedUp(), { name: 'User', model: User }, {}, statistics)).toBe(true);
    expect(insertOne).toHaveBeenCalledTimes(2);
    expect(statistics.googleIdConflicts).toBe(1);
  });

  test('메일 주소가 겹친 충돌은 전처럼 그 문서의 실패로 남긴다 — 다시 넣지 않는다', async () => {
    quiet();
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne').mockRejectedValue(duplicate('email'));
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, {}, statistics);
    expect(ok).toBe(false);
    expect(insertOne).toHaveBeenCalledTimes(1);
    expect(statistics.errors).toBe(1);
    expect(statistics.googleIdConflicts).toBeUndefined();
  });

  test('번호를 빼고 넣어도 다른 색인(메일)에서 겹치면 그 문서의 실패로 남긴다', async () => {
    warn(); quiet();
    jest.spyOn(User, 'findById').mockResolvedValue(null);
    const insertOne = jest.spyOn(User.collection, 'insertOne').mockRejectedValueOnce(duplicate('googleId')).mockRejectedValueOnce(duplicate('email'));
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc(backedUp(), { name: 'User', model: User }, {}, statistics);
    expect(ok).toBe(false);
    expect(insertOne).toHaveBeenCalledTimes(2);
    expect(insertOne.mock.calls[1][0]).not.toHaveProperty('googleId');
    expect(statistics.errors).toBe(1);
    expect(statistics.googleIdConflicts).toBeUndefined();
  });

  test('사용자 밖의 컬렉션에서 난 고유 색인 충돌은 건드리지 않는다', async () => {
    quiet();
    const Model = { findById: jest.fn().mockResolvedValue(null), collection: { insertOne: jest.fn().mockRejectedValue(duplicate('googleId')) } };
    function FakeModel(d) { return { toObject: () => ({ ...d }) }; }
    Object.assign(FakeModel, Model);
    const statistics = { errors: 0, skipped: 0 };
    const ok = await restoreOneDoc({ _id: 'x', googleId: 'g' }, { name: 'Group', model: FakeModel }, {}, statistics);
    expect(ok).toBe(false);
    expect(Model.collection.insertOne).toHaveBeenCalledTimes(1);
  });

  test('복원 기록이 그 수를 저장한다 — 스키마에 칸이 있다', () => {
    const RestoreJob = require('../models/RestoreJob');
    const job = new RestoreJob({ backupFileName: 'b.zip', tempFilePath: '/tmp/b.zip', statistics: { googleIdConflicts: 2 } });
    expect(job.statistics.googleIdConflicts).toBe(2);
    expect(new RestoreJob({ backupFileName: 'b.zip' }).statistics.googleIdConflicts).toBe(0);
  });

  test('(소스 확인) 관리자 화면의 복원 기록이 그 수와, 메일 설정이 필요하다는 조건을 보여 준다', () => {
    const screen = read('frontend/src/pages/admin/BackupRestorePage.js');
    const block = screen.split('restore.statistics?.googleIdConflicts > 0 && (')[1].split(')}')[0];
    expect(block).toMatch(/\{restore\.statistics\.googleIdConflicts\}개/);
    expect(block).toMatch(/메일 발송이 설정돼 있을 때/);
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

  test('없는 주소여도 Google 가입 계정일 때와 같은 답이고, 메일을 보내지 않는다', async () => {
    const user = restoredGoogleUser();
    jest.spyOn(User, 'findOne').mockResolvedValueOnce(user).mockResolvedValueOnce(null);
    jest.spyOn(user, 'save').mockResolvedValue(user);
    const found = await request(app).post('/api/auth/forgot-password').send({ email: 'g@example.com' });
    const missing = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@example.com' });
    expect(missing.status).toBe(found.status);
    expect(missing.body).toEqual(found.body);
    // 메일은 있는 주소의 요청에서 한 번만 나갔다
    expect(sendPasswordResetEmail).toHaveBeenCalledTimes(1);
    expect(sendPasswordResetEmail.mock.calls[0][0]).toBe('g@example.com');
  });

  test('연결이 끊긴 Google 가입 계정: 비밀번호를 정하면 메일 · 비밀번호 계정이 되고, 로그인 세대를 올린다(그 전 로그인을 끊는 값)', async () => {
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

  test('(소스 확인) 메일 · 비밀번호 로그인이 찾는 조건은 authProvider local 이다 — 비밀번호를 정한 계정이 그 조건에 든다. 실제 로그인은 알파에서 확인', () => {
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

  test.each([
    ['저장된 주소와 같은 주소', 'g@example.com'],
    ['Google 쪽 주소가 바뀐 경우', 'changed@example.com'],
  ])('Google 계정 번호로 찾은 계정은 전처럼 로그인한다 — 그 주소로 다른 계정을 찾지 않는다 (%s)', async (_, email) => {
    const found = { email: 'g@example.com', isEmailVerified: true, updateLastLogin: jest.fn(), updateAdminStatus: jest.fn() };
    const UserMock = jest.fn();
    UserMock.findOne = jest.fn().mockResolvedValue(found);
    UserMock.exists = jest.fn();
    const verify = loadVerify({ User: UserMock, Group: { findDefault: jest.fn() } });
    const [err, user] = await run(verify, profile(email));
    expect(err).toBeNull();
    expect(user).toBe(found);
    expect(UserMock.findOne).toHaveBeenCalledTimes(1);
    expect(UserMock.findOne).toHaveBeenCalledWith({ googleId: GOOGLE_ID });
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

  test('로그인 화면은 그 안내 번호를 받아, 화면에 있는 링크 이름으로 재설정 메일을 안내한다', () => {
    const login = read('frontend/src/pages/Login.js');
    const toast = login.split("error === 'email_in_use'")[1].split('}')[0];
    expect(toast).toMatch(/"비밀번호를 잊으셨나요\?"/);
    expect(login).toMatch(/>\s*비밀번호를 잊으셨나요\?\s*</);
  });
});

describe('Google 로그인 콜백 — 실제 passport · 실제 경로를 지난다', () => {
  // 흉내 Google(토큰 · 사용자 정보)을 띄우고, 등록된 전략이 그쪽에 묻게 한다. 시작 → 돌아옴 → 로그인 화면으로 보내는 주소까지
  const http = require('http');
  const ID = 'example-client.apps.googleusercontent.com';
  const saved = { id: process.env.GOOGLE_CLIENT_ID, secret: process.env.GOOGLE_CLIENT_SECRET, front: process.env.FRONTEND_URL, cb: process.env.GOOGLE_CALLBACK_URL };
  let provider; let app; let UserMock;
  const WITH_EMAIL = { sub: GOOGLE_ID, name: '구글 가입', email: 'G@Example.com', email_verified: true };
  let userinfo = WITH_EMAIL;
  beforeEach(() => { userinfo = WITH_EMAIL; });

  beforeAll(async () => {
    provider = http.createServer((req, res) => {
      const send = (obj) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      req.resume();
      req.on('end', () => {
        if (req.url.startsWith('/token')) return send({ access_token: 'test-access', token_type: 'Bearer' });
        if (req.url.startsWith('/userinfo')) return send(userinfo);
        res.writeHead(404); return res.end();
      });
    });
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    const providerUrl = `http://127.0.0.1:${provider.address().port}`;

    process.env.GOOGLE_CLIENT_ID = ID; process.env.GOOGLE_CLIENT_SECRET = 'example-secret';
    delete process.env.FRONTEND_URL; delete process.env.GOOGLE_CALLBACK_URL;
    UserMock = jest.fn();
    jest.isolateModules(() => {
      jest.doMock('../models/User', () => UserMock);
      jest.doMock('../models/Group', () => ({ findDefault: jest.fn() }));
      const passport = require('passport');
      require('../config/passport');
      const strategy = passport._strategy('google');
      strategy._oauth2._accessTokenUrl = `${providerUrl}/token`;
      strategy._userProfileURL = `${providerUrl}/userinfo`;
      app = express();
      app.use('/api/auth', require('../routes/auth'));
    });
  });

  afterAll(async () => {
    const put = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    put('GOOGLE_CLIENT_ID', saved.id); put('GOOGLE_CLIENT_SECRET', saved.secret); put('FRONTEND_URL', saved.front); put('GOOGLE_CALLBACK_URL', saved.cb);
    await new Promise((resolve) => provider.close(resolve));
  });

  /** 시작해서 받은 state 와 쿠키로 돌아오는 요청을 보낸다 */
  async function roundTrip() {
    const start = await request(app).get('/api/auth/google');
    expect(start.status).toBe(302);
    const state = new URL(start.headers.location).searchParams.get('state');
    const cookie = start.headers['set-cookie'].map((line) => line.split(';')[0]).join('; ');
    return request(app).get('/api/auth/google/callback').query({ code: 'c', state }).set('Cookie', cookie);
  }

  test('그 주소로 가입된 계정이 있으면 로그인 화면의 안내 번호(email_in_use)로 보낸다 — 로그인 쿠키는 심지 않는다', async () => {
    UserMock.findOne = jest.fn().mockResolvedValue(null);
    UserMock.exists = jest.fn().mockResolvedValue({ _id: 'u1' });
    const back = await roundTrip();
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('http://localhost:3001/login?error=email_in_use');
    expect((back.headers['set-cookie'] || []).some((line) => /vcc_session=[^;]/.test(line))).toBe(false);
    expect(UserMock.findOne).toHaveBeenCalledWith({ googleId: GOOGLE_ID });
    expect(UserMock.exists).toHaveBeenCalledWith({ email: 'g@example.com' });
    expect(UserMock).not.toHaveBeenCalled();
  });

  test('사유 없는 실패(주소를 알려 주지 않은 프로필)는 전처럼 일반 실패(auth_failed)로 보낸다 — 오류로 남기지 않는다', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    userinfo = { sub: GOOGLE_ID, name: '구글 가입' };
    UserMock.findOne = jest.fn().mockResolvedValue(null);
    UserMock.exists = jest.fn();
    const back = await roundTrip();
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('http://localhost:3001/login?error=auth_failed');
    expect(UserMock.exists).not.toHaveBeenCalled();
    expect(UserMock).not.toHaveBeenCalled();
    // 처리 중 오류(아래 테스트)와 달리 오류 기록이 없다 — 전략이 거절했고 던지지 않았다
    expect(logged).not.toHaveBeenCalled();
  });

  test('처리 중 오류는 전처럼 일반 실패(auth_failed)로 보낸다 — 사유가 없는 실패를 안내 번호로 바꾸지 않는다', async () => {
    const logged = jest.spyOn(console, 'error').mockImplementation(() => {});
    UserMock.findOne = jest.fn().mockRejectedValue(new Error('db down'));
    UserMock.exists = jest.fn();
    const back = await roundTrip();
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('http://localhost:3001/login?error=auth_failed');
    expect(UserMock.exists).not.toHaveBeenCalled();
    expect(logged).toHaveBeenCalled();
  });
});

describe('화면 문구', () => {
  test('비밀번호 찾기 화면이 Google 가입 계정을 막는다고 적지 않는다', () => {
    const screen = read('frontend/src/pages/ForgotPassword.js');
    expect(screen).not.toMatch(/Google 계정으로 가입하신 경우 이메일\/비밀번호 재설정을 사용하실 수 없습니다/);
    expect(screen).toMatch(/Google 로 가입한 계정도 받을 수 있습니다/);
  });
});
