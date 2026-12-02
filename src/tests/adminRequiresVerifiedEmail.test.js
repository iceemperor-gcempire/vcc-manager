/**
 * 관리자 지정은 메일 소유가 확인된 계정에만 (#1413) — 실제 User 모델의 판정을 DB 없이 돌린다.
 *
 * ADMIN_EMAILS 에 적힌 주소와 같다는 것만으로는 관리자가 되지 않는다. 가입은 누구나 아무 주소로나 할 수 있다.
 */
const User = require('../models/User');
const verifyExistingAdmins = require('../migrations/verifyExistingAdmins');

const ADMIN = 'owner@example.com';
let previous;
beforeEach(() => {
  previous = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = `${ADMIN}, second@example.com`;
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  if (previous === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = previous;
  jest.restoreAllMocks();
});

/** save 만 흉내 낸 실제 모델 문서 */
const userOf = (fields) => {
  const user = new User({ nickname: 'n', authProvider: 'local', password: 'Passw0rd!x', ...fields });
  user.save = jest.fn(async () => user);
  return user;
};

describe('updateAdminStatus', () => {
  test('목록에 있는 주소여도 메일이 확인되지 않았으면 관리자가 아니고, 승인도 되지 않는다', async () => {
    const user = userOf({ email: ADMIN, isEmailVerified: false });
    await user.updateAdminStatus();
    expect(user.isAdmin).toBe(false);
    expect(user.approvalStatus).toBe('pending');
  });

  test('목록에 있고 메일이 확인됐으면 관리자이고 승인된다', async () => {
    const user = userOf({ email: ADMIN, isEmailVerified: true });
    await user.updateAdminStatus();
    expect(user.isAdmin).toBe(true);
    expect(user.approvalStatus).toBe('approved');
  });

  test('메일이 확인됐어도 목록에 없으면 관리자가 아니다', async () => {
    const user = userOf({ email: 'someone@example.com', isEmailVerified: true });
    await user.updateAdminStatus();
    expect(user.isAdmin).toBe(false);
    expect(user.approvalStatus).toBe('pending');
  });

  test.each([[undefined], [null], ['true'], [1]])('확인 표시가 참(true)이 아닌 값(%p)이면 관리자가 아니다', async (value) => {
    const user = userOf({ email: ADMIN });
    user.isEmailVerified = value;   // 스키마 변환을 거치지 않은 값이 들어와도
    user.$__.activePaths?.clearPath?.('isEmailVerified');
    Object.defineProperty(user, 'isEmailVerified', { value, configurable: true });
    await user.updateAdminStatus();
    expect(user.isAdmin).toBe(false);
  });

  test('목록에서 빠지면 다음 판정에서 관리자가 아니게 된다', async () => {
    const user = userOf({ email: ADMIN, isEmailVerified: true });
    await user.updateAdminStatus();
    process.env.ADMIN_EMAILS = 'second@example.com';
    await user.updateAdminStatus();
    expect(user.isAdmin).toBe(false);
  });

  test.each([[''], [' , ,'], [undefined]])('목록이 비어 있으면(%p) 누구도 관리자가 아니다 — 주소가 빈 계정도', async (list) => {
    if (list === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = list;
    const a = userOf({ email: ADMIN, isEmailVerified: true });
    const b = userOf({ email: '', isEmailVerified: true });
    await a.updateAdminStatus();
    await b.updateAdminStatus();
    expect([a.isAdmin, b.isAdmin]).toEqual([false, false]);
  });
});

describe('가입 · 로그인 경로 (소스 확인)', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

  test('로컬 가입은 메일을 확인된 것으로 만들지 않는다', () => {
    const signup = read('routes/auth.js').split("router.post('/signup'")[1].split("router.post('/signin'")[0];
    expect(signup).toContain('isEmailVerified: false');
    expect(signup).not.toMatch(/isEmailVerified\s*[:=]\s*true/);
  });

  test('비밀번호 재설정을 끝내면 메일이 확인된 것으로 적는다 — 그 밖에 auth 라우트에서 확인 처리하는 곳은 없다', () => {
    const auth = read('routes/auth.js');
    const reset = auth.split("router.post('/reset-password'")[1];
    expect(reset).toMatch(/user\.isEmailVerified = true;/);
    expect(auth.match(/isEmailVerified\s*=\s*true/g)).toHaveLength(1);
  });

  test('가입 요청으로 관리자 · 승인 상태를 정하는 길이 없다 — 요청의 헤더 · 본문을 보고 권한을 주지 않는다', () => {
    const signup = read('routes/auth.js').split("router.post('/signup'")[1].split("router.post('/signin'")[0];
    expect(signup).not.toMatch(/isAdmin\s*=/);
    expect(signup).not.toMatch(/approvalStatus\s*=/);
    expect(signup).not.toMatch(/req\.header\(|req\.headers/);
    // 환경 변수로 여는 가입 분기를 다시 넣지 않는다
    expect(read('routes/auth.js')).not.toMatch(/process\.env\.[A-Z0-9_]*(E2E|TEST)[A-Z0-9_]*/);
  });

  test('관리자 표시(isAdmin)를 직접 켜는 곳은 정해 둔 파일뿐이다', () => {
    const { listSourceFiles, ROOT } = require('../../scripts/log-call-rule');
    const where = listSourceFiles(['src'])
      .filter((file) => /\.isAdmin\s*=\s*(?!false)/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();
    expect(where).toEqual([
      'src/models/User.js',               // ADMIN_EMAILS 와 메일 확인으로 정한다
      'src/scripts/grantTestAdmin.js',    // 서버에서 실행하는 테스트용 명령 (@example.com 만)
    ]);
  });

  test('메일을 확인된 것으로 적는 곳은 정해 둔 파일뿐이다', () => {
    const { listSourceFiles, ROOT } = require('../../scripts/log-call-rule');
    const where = listSourceFiles(['src'])
      .filter((file) => /isEmailVerified['"]?\s*[:=]\s*true|isEmailVerified:\s*true\s*\}/.test(fs.readFileSync(file, 'utf8')))
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .sort();
    expect(where).toEqual([
      'src/config/passport.js',                 // Google 이 확인한 주소
      'src/migrations/verifyExistingAdmins.js', // 이미 관리자인 계정을 넘긴다
      'src/routes/auth.js',                     // 비밀번호 재설정 완료
      'src/scripts/grantTestAdmin.js',          // 서버에서 실행하는 테스트용 명령 (@example.com 만)
      'src/scripts/verifyEmail.js',             // 서버에서 실행하는 확인 명령
    ]);
  });
});

describe('verifyExistingAdmins — 이미 관리자인 계정을 넘긴다', () => {
  test('확인되지 않은 관리자만 고친다 — 조건에 isAdmin 이 들어간다', async () => {
    const count = jest.spyOn(User, 'countDocuments').mockResolvedValue(2);
    const update = jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 2 });
    await expect(verifyExistingAdmins()).resolves.toEqual({ found: 2, updated: 2 });
    const filter = { isAdmin: true, isEmailVerified: { $ne: true } };
    expect(count).toHaveBeenCalledWith(filter);
    expect(update).toHaveBeenCalledWith(filter, { $set: { isEmailVerified: true } });
  });

  test('대상이 없으면 아무것도 쓰지 않고, 0건이었다고 남긴다', async () => {
    jest.spyOn(User, 'countDocuments').mockResolvedValue(0);
    const update = jest.spyOn(User, 'updateMany');
    await expect(verifyExistingAdmins()).resolves.toEqual({ found: 0, updated: 0 });
    expect(update).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('대상 없음'));
  });

  test('로그인을 받기 전에 실행된다 — 서버 시작 순서', () => {
    const fs = require('fs');
    const path = require('path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const migrate = server.indexOf('await verifyExistingAdmins()');
    const listen = server.search(/\.listen\(/);
    expect(migrate).toBeGreaterThan(0);
    expect(listen).toBeGreaterThan(migrate);
  });
});
