/**
 * 로그인 토큰을 끊는 세 가지 (#1413) — 실제 발급 · 검증 · 로그아웃 코드를 저장소만 흉내 내어 돌린다.
 *
 * - 로그아웃: 그 브라우저의 토큰 하나만 끊는다 (토큰의 고유 번호를 거절 목록에). 다른 기기의 로그인은 그대로다
 * - 비밀번호 변경 · 재설정 · 승인 거절: 그 계정의 토큰을 전부 끊는다 (계정의 세대 번호)
 * - 백업 복원: 복원 전의 토큰을 전부 끊는다 (복원 세대)
 */
jest.mock('../models/User', () => ({ findById: jest.fn(), revokeAllSessions: jest.fn(), countDocuments: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/ApiKey', () => ({}));
jest.mock('../models/Group', () => ({ findDefault: async () => null }));   // 기본 그룹이 없는 설치 — 관리자 표시를 끄는 쓰기는 표시만 바꾼다
jest.mock('../models/RevokedToken', () => ({ exists: jest.fn(), updateOne: jest.fn() }));

const jwt = require('jsonwebtoken');
const User = require('../models/User');
const RevokedToken = require('../models/RevokedToken');

let previous;
beforeAll(() => { previous = process.env.JWT_SECRET; process.env.JWT_SECRET = 'unit-test-signing-value-not-used-anywhere'; });
afterAll(() => { if (previous === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous; });
beforeEach(() => {
  User.findById.mockReset();
  RevokedToken.exists.mockReset().mockResolvedValue(null);
  RevokedToken.updateOne.mockReset().mockResolvedValue({ upsertedCount: 1 });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const { generateJWT, verifyJWT, readLoginToken, sessionIdOf } = require('../middleware/auth');
/** 화면이 로그아웃에 싣는 그 로그인의 번호 */
const sidOf = (token) => sessionIdOf(jwt.decode(token).jti);

const account = (over = {}) => ({ _id: '5f00000000000000000000aa', email: 'a@example.com', isAdmin: false, authProvider: 'local', isActive: true, approvalStatus: 'approved', tokenVersion: 0, sessionEpoch: '', ...over });
const sign = (payload, options = {}) => jwt.sign(payload, process.env.JWT_SECRET, { issuer: 'vcc-manager', audience: 'vcc-session', expiresIn: '1h', ...options });

/** 미들웨어를 한 번 돌려 통과했는지와 응답 상태를 본다 */
const pass = async (token, userNow) => {
  User.findById.mockResolvedValue(userNow);
  const req = { headers: { cookie: `vcc_session=${token}` } };
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  const next = jest.fn();
  await verifyJWT(req, res, next);
  return { passed: next.mock.calls.length === 1, status: res.statusCode };
};

describe('발급', () => {
  test('토큰마다 다른 고유 번호가 실린다 — 같은 계정에 같은 순간 발급해도', () => {
    const a = jwt.decode(generateJWT(account()));
    const b = jwt.decode(generateJWT(account()));
    expect(a.jti).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.jti).not.toBe(b.jti);
  });

  test('계정의 세대 번호와 복원 세대가 실린다', () => {
    const decoded = jwt.decode(generateJWT(account({ tokenVersion: 3, sessionEpoch: 'epoch-1' })));
    expect([decoded.tv, decoded.se]).toEqual([3, 'epoch-1']);
    const legacyDoc = jwt.decode(generateJWT(account({ tokenVersion: undefined, sessionEpoch: undefined })));
    expect([legacyDoc.tv, legacyDoc.se]).toEqual([0, '']);
  });
});

describe('검증', () => {
  test('세대가 같고 로그아웃하지 않은 토큰은 통과한다', async () => {
    await expect(pass(generateJWT(account()), account())).resolves.toEqual({ passed: true, status: 200 });
    const user = account({ tokenVersion: 4, sessionEpoch: 'e' });
    await expect(pass(generateJWT(user), user)).resolves.toEqual({ passed: true, status: 200 });
  });

  test('로그아웃한 토큰은 401 — 같은 계정의 다른 토큰은 그대로 통과한다', async () => {
    const user = account();
    const phone = generateJWT(user);
    const laptop = generateJWT(user);
    const phoneId = jwt.decode(phone).jti;
    RevokedToken.exists.mockImplementation(async ({ _id }) => (_id === phoneId ? { _id } : null));
    await expect(pass(phone, user)).resolves.toEqual({ passed: false, status: 401 });
    await expect(pass(laptop, user)).resolves.toEqual({ passed: true, status: 200 });
  });

  test('계정의 세대가 올라가면 그 전에 발급한 토큰은 전부 401 이다', async () => {
    const before = generateJWT(account({ tokenVersion: 1 }));
    await expect(pass(before, account({ tokenVersion: 2 }))).resolves.toEqual({ passed: false, status: 401 });
  });

  test('복원 세대가 다르면 401 — 세대 번호가 우연히 같아도', async () => {
    // 백업에 든 번호가 3 이었고 복원 뒤에도 3 이다. 복원 전에 번호 3 으로 발급된 토큰이 살아나면 안 된다
    const beforeRestore = generateJWT(account({ tokenVersion: 3, sessionEpoch: 'old' }));
    await expect(pass(beforeRestore, account({ tokenVersion: 3, sessionEpoch: 'new' }))).resolves.toEqual({ passed: false, status: 401 });
    const neverRestored = generateJWT(account({ tokenVersion: 3, sessionEpoch: '' }));
    await expect(pass(neverRestored, account({ tokenVersion: 3, sessionEpoch: 'new' }))).resolves.toEqual({ passed: false, status: 401 });
  });

  test('고유 번호가 없는 토큰(이 기능 전에 발급한 것)은 받지 않는다 — 다시 로그인한다', async () => {
    const legacy = sign({ id: '5f00000000000000000000aa', email: 'a@example.com', isAdmin: false });
    await expect(pass(legacy, account())).resolves.toEqual({ passed: false, status: 401 });
    expect(User.findById).not.toHaveBeenCalled();
  });

  test.each([['글이 아닌 번호', { jti: 12345 }], ['꼴이 틀린 번호', { jti: 'not-a-uuid' }], ['객체', { jti: { $ne: null } }]])('고유 번호가 %s 이면 받지 않는다', async (_label, extra) => {
    await expect(pass(sign({ id: '5f00000000000000000000aa', tv: 0, se: '', ...extra }), account())).resolves.toEqual({ passed: false, status: 401 });
    expect(RevokedToken.exists).not.toHaveBeenCalled();
  });

  test('만료 시각이 없는 토큰은 받지 않는다', async () => {
    const noExp = jwt.sign({ id: '5f00000000000000000000aa', tv: 0, se: '', jti: '11111111-1111-4111-8111-111111111111' }, process.env.JWT_SECRET, { issuer: 'vcc-manager', audience: 'vcc-users' });
    await expect(pass(noExp, account())).resolves.toEqual({ passed: false, status: 401 });
  });

  test('다른 알고리즘으로 서명한 토큰은 받지 않는다', async () => {
    const other = sign({ id: '5f00000000000000000000aa', tv: 0, se: '', jti: '11111111-1111-4111-8111-111111111111' }, { algorithm: 'HS512' });
    await expect(pass(other, account())).resolves.toEqual({ passed: false, status: 401 });
  });

  test.each([['계정 조회', () => User.findById.mockRejectedValue(new Error('db down'))], ['거절 목록 조회', () => RevokedToken.exists.mockRejectedValue(new Error('db down'))]])('%s 를 못 하면 503 — 확인하지 못한 토큰을 받아 주지도, 틀렸다고 답하지도 않는다', async (_label, breakIt) => {
    const token = generateJWT(account());
    User.findById.mockResolvedValue(account());
    breakIt();
    const req = { headers: { cookie: `vcc_session=${token}` } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
    const next = jest.fn();
    await verifyJWT(req, res, next);
    expect([next.mock.calls.length, res.statusCode]).toEqual([0, 503]);
  });

  test('승인 대기 계정의 토큰은 읽히지만(로그아웃은 된다) 보호된 요청은 403 이다', async () => {
    const user = account({ approvalStatus: 'pending' });
    const token = generateJWT(user);
    User.findById.mockResolvedValue(user);
    await expect(readLoginToken(token)).resolves.toMatchObject({ ok: true });
    await expect(pass(token, user)).resolves.toEqual({ passed: false, status: 403 });
  });
});

describe('POST /auth/logout — 이 토큰 하나만 끊는다', () => {
  const express = require('express');
  const request = require('supertest');
  const app = () => { const a = express(); a.use(express.json()); a.use('/auth', require('../routes/auth')); return a; };

  test('유효한 토큰이면 그 고유 번호를 만료 시각까지 거절 목록에 올린다. 계정의 세대는 건드리지 않는다', async () => {
    const user = account();
    const token = generateJWT(user);
    const decoded = jwt.decode(token);
    User.findById.mockResolvedValue(user);
    const res = await request(app()).post('/auth/logout').set('X-VCC-Session', sidOf(token)).set('Cookie', `vcc_session=${token}`);
    expect(res.status).toBe(204);
    expect(RevokedToken.updateOne).toHaveBeenCalledTimes(1);
    const [filter, change, options] = RevokedToken.updateOne.mock.calls[0];
    expect(filter).toEqual({ _id: decoded.jti });
    expect(options).toEqual({ upsert: true });
    // 토큰보다 먼저 지워지지 않게 만료 시각 뒤로 여유를 둔다
    expect(change.$setOnInsert.expiresAt.getTime()).toBeGreaterThanOrEqual(decoded.exp * 1000);
    expect(change.$setOnInsert.expiresAt.getTime()).toBeLessThanOrEqual((decoded.exp + 600) * 1000);
    expect(User.revokeAllSessions).not.toHaveBeenCalled();
    // 토큰 자체는 저장하지 않는다
    expect(JSON.stringify(RevokedToken.updateOne.mock.calls)).not.toContain(token);
  });

  test.each([['토큰 없음', null], ['만료된 토큰', () => sign({ id: 'x', tv: 0, se: '', jti: '11111111-1111-4111-8111-111111111111' }, { expiresIn: -10 })], ['틀린 토큰', () => 'garbage']])('%s 이면 끊을 것이 없다 — 204 로 끝낸다', async (_label, make) => {
    const req = request(app()).post('/auth/logout');
    const res = await (make ? req.set('Cookie', `vcc_session=${make()}`) : req);
    expect(res.status).toBe(204);
    expect(RevokedToken.updateOne).not.toHaveBeenCalled();
  });

  test('이미 로그아웃한 토큰으로 다시 불러도 204 다 (응답을 못 받고 다시 누른 경우)', async () => {
    const user = account();
    const token = generateJWT(user);
    User.findById.mockResolvedValue(user);
    RevokedToken.exists.mockResolvedValue({ _id: 'x' });
    const res = await request(app()).post('/auth/logout').set('X-VCC-Session', sidOf(token)).set('Cookie', `vcc_session=${token}`);
    expect(res.status).toBe(204);
    expect(RevokedToken.updateOne).not.toHaveBeenCalled();
  });

  test('거절 목록에 적지 못하면 503 — 로그아웃됐다고 답하지 않는다', async () => {
    const user = account();
    User.findById.mockResolvedValue(user);
    RevokedToken.updateOne.mockRejectedValue(new Error('db down'));
    const token = generateJWT(user);
    const res = await request(app()).post('/auth/logout').set('X-VCC-Session', sidOf(token)).set('Cookie', `vcc_session=${token}`);
    expect(res.status).toBe(503);
  });
});

describe('세대를 올리는 자리', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
  const RealUser = jest.requireActual('../models/User');
  const stored = (fields) => RealUser.hydrate({ _id: '5f00000000000000000000aa', email: 'a@example.com', nickname: 'n', authProvider: 'local', approvalStatus: 'approved', tokenVersion: 3, sessionEpoch: '', ...fields });

  test('계정 변경과 세대 올리기가 한 번의 쓰기다 — 하나만 되고 하나는 안 되는 일이 없다', () => {
    const user = stored({});
    user.revokeAllSessionsOnSave();
    user.approvalStatus = 'rejected';
    const [, update] = user.$__delta();
    // 같은 갱신 안에 상태 변경($set)과 번호 올리기($inc)가 함께 있다. 번호는 읽어 둔 값을 다시 쓰지 않고 DB 에서 더한다
    expect(update.$inc.tokenVersion).toBe(1);
    expect(update.$set.approvalStatus).toBe('rejected');
    expect(update.$set && 'tokenVersion' in update.$set).toBe(false);
    // 새 토큰을 만들 때 쓸 값도 올라가 있다
    expect(user.tokenVersion).toBe(4);
  });

  test('비밀번호 변경: 읽은 번호가 저장 조건에 들어간다 — 그 사이 다른 요청이 번호를 올렸으면 저장되지 않는다', async () => {
    const user = stored({ password: 'stored-hash-placeholder' });   // 번호 3 을 읽었다
    let seen = null;
    const original = RealUser.collection.updateOne;
    RealUser.collection.updateOne = async (filter, update) => { seen = { filter, update }; return { acknowledged: true, matchedCount: 0, modifiedCount: 0 }; };
    try {
      user.$where = { tokenVersion: 3, sessionEpoch: '' };
      user.revokeAllSessionsOnSave();
      user.nickname = 'changed';
      await expect(user.save()).rejects.toMatchObject({ name: expect.stringMatching(/^(VersionError|DocumentNotFoundError)$/) });
    } finally {
      RealUser.collection.updateOne = original;
    }
    expect(String(seen.filter._id)).toBe('5f00000000000000000000aa');
    expect(seen.filter.tokenVersion).toBe(3);
    expect(seen.filter.sessionEpoch).toBe('');
    expect(seen.update.$inc.tokenVersion).toBe(1);
    // 저장이 됐다면 새 토큰의 번호는 저장된 번호(읽은 번호 + 1)와 같다
    expect(jwt.decode(generateJWT(user)).tv).toBe(4);
  });

  test('승인 거절은 거절과 같은 쓰기에서 그 계정의 토큰을 끊는다', () => {
    const user = stored({});
    user.save = jest.fn(async () => user);
    user.reject('5f00000000000000000000bb');
    const [, update] = user.$__delta();
    expect(update.$inc.tokenVersion).toBe(1);
    expect(update.$set.approvalStatus).toBe('rejected');
  });

  test('비밀번호 재설정 · 비밀번호 변경은 저장하기 전에 세대 올리기를 걸어 둔다 (저장 한 번)', () => {
    const reset = read('routes/auth.js').split("router.post('/reset-password'")[1];
    expect(reset).toMatch(/user\.revokeAllSessionsOnSave\(\);\s*\n\s*await user\.save\(\);/);
    const password = read('routes/users.js').split("router.put('/password'")[1];
    expect(password).toMatch(/user\.revokeAllSessionsOnSave\(\);\s*\n\s*try \{\s*\n\s*await user\.save\(\);/);
    // 비밀번호를 바꾼 화면은 새 토큰을 받아 이어 간다
    expect(password).toMatch(/if \(req\.authMethod === 'cookie'\) \{\n\s+const token = generateJWT\(user\);\n\s+setSessionCookie\(res, token\);/);
    // 읽은 뒤에 세대가 바뀌었으면 저장하지 않는다 — 저장 조건에 읽은 번호를 넣는다
    expect(password).toMatch(/user\.\$where = \{ tokenVersion: readVersion, sessionEpoch: /);
    // 이름이 아니라 오류의 종류로 가린다 — 이름만 같은 다른 오류를 409 로 삼키지 않는다
    expect(password).toMatch(/saveError instanceof mongoose\.Error\.VersionError \|\| saveError instanceof mongoose\.Error\.DocumentNotFoundError[\s\S]{0,60}\n[\s\S]{0,40}status\(409\)/);
    // 따로 한 번 더 쓰는 방식은 쓰지 않는다
    expect(read('routes/auth.js') + read('routes/users.js') + read('routes/admin.js') + read('models/User.js')).not.toMatch(/revokeAllSessions\(/);
  });

  test('번호 · 복원 세대가 없는 옛 문서에 값을 적어 둔다 — 뒤늦게 도착한 저장이 기본값으로 되돌리지 않게', () => {
    const migration = read('migrations/verifyExistingAdmins.js');
    expect(migration).toMatch(/updateMany\(\{ tokenVersion: \{ \$exists: false \} \}, \{ \$set: \{ tokenVersion: 0 \} \}\)/);
    expect(migration).toMatch(/updateMany\(\{ sessionEpoch: \{ \$exists: false \} \}, \{ \$set: \{ sessionEpoch: '' \} \}\)/);
    expect(read('server.js')).toMatch(/await verifyExistingAdmins\.ensureTokenVersion\(\);/);
    // 값이 이미 있는 문서는 다른 것을 저장할 때 번호 · 세대를 다시 쓰지 않는다
    const user = stored({ sessionEpoch: 'e1' });
    user.lastLogin = new Date();
    const [, update] = user.$__delta();
    expect(Object.keys(update.$set)).not.toContain('tokenVersion');
    expect(Object.keys(update.$set)).not.toContain('sessionEpoch');
    expect(update.$inc && 'tokenVersion' in update.$inc).toBeFalsy();
  });

  test('로그아웃은 계정의 세대를 올리지 않는다', () => {
    const logout = read('routes/auth.js').split("router.post('/logout'")[1].split("router.post('/signup'")[0];
    expect(logout).not.toMatch(/revokeAllSessionsOnSave|tokenVersion/);
    expect(logout).toMatch(/RevokedToken\.updateOne/);
  });

  test('복원 세대는 백업하지 않고, 사용자 문서를 넣는 그 쓰기에서 이번 복원의 값을 적는다', () => {
    // googleId 는 백업한다 (#1506) — 빼는 것은 세대 하나다
    expect(read('services/backupCollections.js')).toMatch(/name: 'User', model: User, sensitiveFields: \['sessionEpoch'\]/);
    const restore = read('services/restoreService.js');
    expect(restore).toMatch(/options = \{ \.\.\.options, sessionEpoch: require\('crypto'\)\.randomUUID\(\) \};/);
    expect(restore).toMatch(/if \(config\.name === 'User' && options\.sessionEpoch\) \{\s*\n\s*processedDoc = \{ \.\.\.processedDoc, sessionEpoch: options\.sessionEpoch \};/);
    // 넣기 전에 적는다 (넣은 뒤에 따로 고치지 않는다)
    expect(restore.indexOf('sessionEpoch: options.sessionEpoch')).toBeLessThan(restore.indexOf('config.model.findByIdAndUpdate(docId, rest'));
  });

  test('복원 뒤 관리자 상태 맞추기는 끝난 것으로 적기 전에 하고, 실패를 삼키지 않는다', () => {
    const restore = read('services/restoreService.js');
    const reconcile = restore.indexOf('reconcileAdminsAfterRestore(options.sessionEpoch)');
    expect(reconcile).toBeGreaterThan(0);
    expect(restore.indexOf('await job.complete(statistics);')).toBeGreaterThan(reconcile);
    expect(restore.slice(reconcile - 200, reconcile)).not.toMatch(/try \{\s*$/);
  });
});

describe('reconcileAdminsAfterRestore — 복원 뒤 관리자 상태를 지금 설정에 맞춘다', () => {
  let previousAdmins;
  beforeEach(() => { previousAdmins = process.env.ADMIN_EMAILS; process.env.ADMIN_EMAILS = 'Owner@Example.com, second@example.com'; jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { if (previousAdmins === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = previousAdmins; });

  // 관리자 표시가 켜진 계정 둘 — 하나는 목록에 있고(대문자가 섞여 저장된 주소), 하나는 없다
  const KEPT = { _id: 'kept-admin', email: 'OWNER@example.com' };
  const GONE = { _id: 'gone-admin', email: 'left@example.com' };
  const load = () => {
    User.countDocuments.mockReset().mockResolvedValue(1);
    User.updateMany.mockReset().mockResolvedValue({ modifiedCount: 1 });
    User.find = jest.fn(() => ({ select: () => ({ lean: async () => [KEPT, GONE] }) }));
    return { User, ...require('../migrations/verifyExistingAdmins') };
  };

  test('백업의 관리자는 확인으로 넘기고, 지금 목록에 없는 관리자 표시는 끈다 — 그 밖의 것은 건드리지 않는다', async () => {
    const { User: Model, reconcileAdminsAfterRestore } = load();
    await expect(reconcileAdminsAfterRestore('epoch-now')).resolves.toEqual({ verified: 1, demoted: 1, stamped: 1 });
    expect(Model.updateMany.mock.calls).toEqual([
      // 먼저 로그인을 끊는다 — 복원이 넣지 않은 계정(백업에 없던 계정 · 건너뛴 계정)까지. 뒤 단계가 실패해도 끊겨 있다
      [{ sessionEpoch: { $ne: 'epoch-now' } }, { $set: { sessionEpoch: 'epoch-now' } }],
      [{ isAdmin: true, isEmailVerified: { $ne: true } }, { $set: { isEmailVerified: true } }],
      // 주소는 소문자로 맞춰 견준다 (로그인 때와 같다). 끄는 것은 목록에 없는 계정의 관리자 표시뿐이다 — 계정을 지우거나 승인을 바꾸지 않는다
      [{ _id: { $in: ['gone-admin'] }, isAdmin: true, email: { $nin: ['owner@example.com', 'second@example.com'] } }, { $set: { isAdmin: false } }],
    ]);
    expect(Model.find).toHaveBeenCalledWith({ isAdmin: true });
  });

  test('복원 세대를 받지 못했으면 계정의 세대를 건드리지 않는다 (빈 값으로 덮지 않는다)', async () => {
    const { User: Model, reconcileAdminsAfterRestore } = load();
    await expect(reconcileAdminsAfterRestore()).resolves.toEqual({ verified: 1, demoted: 1, stamped: 0 });
    expect(Model.updateMany).toHaveBeenCalledTimes(2);
  });

  test.each([[0, '로그인 끊기'], [1, '관리자 확인 넘기기'], [2, '관리자 표시 끄기']])('%i번째 쓰기(%s)가 실패하면 던진다 — 조용히 넘어가지 않는다', async (failAt) => {
    const { User: Model, reconcileAdminsAfterRestore } = load();
    let call = 0;
    Model.updateMany.mockImplementation(async () => { call += 1; if (call - 1 === failAt) throw new Error('db down'); return { modifiedCount: 1 }; });
    await expect(reconcileAdminsAfterRestore('epoch-now')).rejects.toThrow('db down');
    // 로그인 끊기는 늘 가장 먼저다 — 뒤 단계가 실패했다면 그 전에 끊겨 있다
    expect(Model.updateMany.mock.calls[0]).toEqual([{ sessionEpoch: { $ne: 'epoch-now' } }, { $set: { sessionEpoch: 'epoch-now' } }]);
  });
});
