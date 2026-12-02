/**
 * 로그인 토큰의 세대 (#1413) — 실제 발급 · 검증 코드를 사용자 조회만 흉내 내어 돌린다.
 *
 * 로그아웃 · 비밀번호 변경 · 재설정을 하면 그 전에 발급한 토큰은 더 이상 받지 않는다.
 * 브라우저가 쿠키를 지우는 것만으로는 이미 밖으로 나간 토큰이 만료까지 살아 있다.
 */
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ApiKey', () => ({}));

const jwt = require('jsonwebtoken');
const User = require('../models/User');

let previous;
beforeAll(() => { previous = process.env.JWT_SECRET; process.env.JWT_SECRET = 'unit-test-signing-value-not-used-anywhere'; });
afterAll(() => { if (previous === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous; });

const { generateJWT, verifyJWT } = require('../middleware/auth');

const account = (over = {}) => ({ _id: '5f00000000000000000000aa', email: 'a@example.com', isAdmin: false, authProvider: 'local', isActive: true, approvalStatus: 'approved', tokenVersion: 0, ...over });

/** 미들웨어를 한 번 돌려 통과했는지와 응답 상태를 본다 */
const pass = async (token, userNow) => {
  User.findById.mockResolvedValue(userNow);
  const req = { header: (name) => (name === 'Authorization' ? `Bearer ${token}` : undefined) };
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  const next = jest.fn();
  await verifyJWT(req, res, next);
  return { passed: next.mock.calls.length === 1, status: res.statusCode };
};

describe('발급 · 검증', () => {
  test('토큰에 계정의 세대 번호가 실린다', () => {
    expect(jwt.decode(generateJWT(account({ tokenVersion: 3 }))).tv).toBe(3);
    expect(jwt.decode(generateJWT(account({ tokenVersion: undefined }))).tv).toBe(0);
  });

  test('세대가 같으면 통과한다', async () => {
    await expect(pass(generateJWT(account()), account())).resolves.toEqual({ passed: true, status: 200 });
    await expect(pass(generateJWT(account({ tokenVersion: 4 })), account({ tokenVersion: 4 }))).resolves.toEqual({ passed: true, status: 200 });
  });

  test('계정의 세대가 올라가면 그 전에 발급한 토큰은 401 이다', async () => {
    const before = generateJWT(account({ tokenVersion: 1 }));
    await expect(pass(before, account({ tokenVersion: 2 }))).resolves.toEqual({ passed: false, status: 401 });
  });

  test('세대가 더 높은 토큰도 받지 않는다 (복원으로 번호가 뒤로 돌아간 경우)', async () => {
    await expect(pass(generateJWT(account({ tokenVersion: 5 })), account({ tokenVersion: 1 }))).resolves.toEqual({ passed: false, status: 401 });
  });

  test('이 기능 전에 발급한 토큰(번호 없음)은 계정이 아직 0 일 때만 통과한다 — 올리는 날 전원이 로그아웃되지 않는다', async () => {
    const legacy = jwt.sign({ id: '5f00000000000000000000aa', email: 'a@example.com', isAdmin: false }, process.env.JWT_SECRET, { issuer: 'vcc-manager', audience: 'vcc-users', expiresIn: '1h' });
    await expect(pass(legacy, account({ tokenVersion: 0 }))).resolves.toEqual({ passed: true, status: 200 });
    await expect(pass(legacy, account({ tokenVersion: undefined }))).resolves.toEqual({ passed: true, status: 200 });
    await expect(pass(legacy, account({ tokenVersion: 1 }))).resolves.toEqual({ passed: false, status: 401 });
  });

  test.each([['글', '1'], ['소수', 1.5], ['객체', { $gt: 0 }], ['음수', -1]])('번호가 정수가 아닌 토큰(%s)은 0 으로 본다 — 세대가 오른 계정에서는 거절', async (_label, tv) => {
    const forged = jwt.sign({ id: '5f00000000000000000000aa', tv }, process.env.JWT_SECRET, { issuer: 'vcc-manager', audience: 'vcc-users', expiresIn: '1h' });
    const result = await pass(forged, account({ tokenVersion: 1 }));
    expect(result.passed).toBe(false);
  });
});

describe('세대를 올리는 자리 (소스 확인)', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  test('모델의 revokeSessions 는 번호를 하나 올린다', () => {
    const RealUser = jest.requireActual('../models/User');
    const user = new RealUser({ email: 'a@example.com', nickname: 'n', authProvider: 'local', password: 'Passw0rd!x' });
    expect(user.tokenVersion).toBe(0);
    user.revokeSessions();
    user.revokeSessions();
    expect(user.tokenVersion).toBe(2);
  });

  test('비밀번호 재설정 · 비밀번호 변경 · 로그아웃이 세대를 올린다', () => {
    const auth = read('routes/auth.js');
    expect(auth.split("router.post('/reset-password'")[1]).toMatch(/user\.revokeSessions\(\);\s*\n\s*await user\.save\(\);/);
    expect(auth.split("router.post('/logout'")[1].split("router.post('/signup'")[0]).toMatch(/user\.revokeSessions\(\);/);
    const users = read('routes/users.js').split("router.put('/password'")[1];
    expect(users).toMatch(/user\.revokeSessions\(\);\s*\n\s*await user\.save\(\);/);
    // 비밀번호를 바꾼 화면은 새 토큰을 받아 이어 간다
    expect(users).toMatch(/token: generateJWT\(user\)/);
  });

  test('백업을 복원하면 복원 전의 토큰을 전부 끊는다', () => {
    expect(read('migrations/verifyExistingAdmins.js')).toMatch(/updateMany\(\{\}, \{ \$inc: \{ tokenVersion: 1 \} \}\)/);
    expect(read('services/restoreService.js')).toMatch(/reconcileAdminsAfterRestore\(\)/);
  });
});

describe('reconcileAdminsAfterRestore — 복원 뒤 관리자 상태를 지금 설정에 맞춘다', () => {
  const RealUser = jest.requireActual('../models/User');
  let previousAdmins;
  beforeEach(() => { previousAdmins = process.env.ADMIN_EMAILS; process.env.ADMIN_EMAILS = 'Owner@Example.com, second@example.com'; jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { if (previousAdmins === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = previousAdmins; jest.restoreAllMocks(); });

  test('백업의 관리자는 확인으로 넘기고, 지금 목록에 없는 관리자 표시는 끄고, 토큰을 끊는다', async () => {
    jest.isolateModules(() => {});
    jest.doMock('../models/User', () => RealUser);
    jest.resetModules();
    const Model = require('../models/User');
    const count = jest.spyOn(Model, 'countDocuments').mockResolvedValue(1);
    const update = jest.spyOn(Model, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
    const { reconcileAdminsAfterRestore } = require('../migrations/verifyExistingAdmins');
    await expect(reconcileAdminsAfterRestore()).resolves.toEqual({ verified: 1, demoted: 1, revoked: 1 });
    expect(count).toHaveBeenCalledWith({ isAdmin: true, isEmailVerified: { $ne: true } });
    const calls = update.mock.calls.map(([filter, change]) => [filter, change]);
    expect(calls).toEqual([
      [{ isAdmin: true, isEmailVerified: { $ne: true } }, { $set: { isEmailVerified: true } }],
      // 목록은 소문자로 맞춰 견준다. 끄는 것은 관리자 표시뿐이다 — 계정을 지우거나 승인을 바꾸지 않는다
      [{ isAdmin: true, email: { $nin: ['owner@example.com', 'second@example.com'] } }, { $set: { isAdmin: false } }],
      [{}, { $inc: { tokenVersion: 1 } }],
    ]);
  });
});
