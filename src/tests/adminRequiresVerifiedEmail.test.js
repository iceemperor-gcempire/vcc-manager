/**
 * 관리자 지정은 메일 소유가 확인된 계정에만 (#1413) — 실제 User 모델의 판정을 DB 없이 돌린다.
 *
 * ADMIN_EMAILS 에 적힌 주소와 같다는 것만으로는 관리자가 되지 않는다. 가입은 누구나 아무 주소로나 할 수 있다.
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const Group = require('../models/Group');
const verifyExistingAdmins = require('../migrations/verifyExistingAdmins');

const ADMIN = 'owner@example.com';
const DEFAULT_GROUP = new mongoose.Types.ObjectId();
let previous;
let findDefault;
beforeEach(() => {
  previous = process.env.ADMIN_EMAILS;
  process.env.ADMIN_EMAILS = `${ADMIN}, second@example.com`;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  // 기본 그룹의 조회 — 테스트가 따로 정하지 않으면 기본 그룹이 없는 설치다
  findDefault = jest.spyOn(Group, 'findDefault').mockResolvedValue(null);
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

  // 관리자 표시가 꺼져 일반 사용자가 되는 계정은 기본 그룹에 들어간다 (#1460) — 가입한 일반 사용자와 같다
  describe('관리자 표시가 꺼질 때의 기본 그룹', () => {
    const OTHER_GROUP = new mongoose.Types.ObjectId();
    const idsOf = (user) => user.groupIds.map(String);
    /** 관리자였다가 목록에서 빠진 계정 */
    const demotedUser = async (groupIds = []) => {
      const user = userOf({ email: ADMIN, isEmailVerified: true, groupIds });
      await user.updateAdminStatus();
      expect(user.isAdmin).toBe(true);
      process.env.ADMIN_EMAILS = 'second@example.com';
      user.save.mockClear(); findDefault.mockClear();
      return user;
    };

    test('꺼지는 그 저장에서 기본 그룹에 들어간다 — 저장은 한 번이고, 저장할 때 이미 들어가 있다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = await demotedUser();
      let atSave;
      user.save.mockImplementation(async () => { atSave = { isAdmin: user.isAdmin, groups: idsOf(user) }; return user; });
      await user.updateAdminStatus();
      expect(user.save).toHaveBeenCalledTimes(1);
      expect(atSave).toEqual({ isAdmin: false, groups: [String(DEFAULT_GROUP)] });
    });

    test('가지고 있던 다른 그룹은 그대로이고 기본 그룹이 더해진다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = await demotedUser([OTHER_GROUP]);
      await user.updateAdminStatus();
      expect(idsOf(user)).toEqual([String(OTHER_GROUP), String(DEFAULT_GROUP)]);
    });

    test('이미 기본 그룹에 있으면 한 번 더 넣지 않는다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = await demotedUser([OTHER_GROUP, DEFAULT_GROUP]);
      await user.updateAdminStatus();
      expect(idsOf(user)).toEqual([String(OTHER_GROUP), String(DEFAULT_GROUP)]);
    });

    test('기본 그룹이 없는 설치에서는 그룹이 그대로다', async () => {
      const user = await demotedUser([OTHER_GROUP]);
      await user.updateAdminStatus();
      expect(user.isAdmin).toBe(false);
      expect(idsOf(user)).toEqual([String(OTHER_GROUP)]);
    });

    // DB 에서 읽은 문서(새 문서가 아닌 것)로 본다 — 저장이 어떤 쓰기로 나가는지
    const stored = (fields) => {
      const user = User.hydrate({ _id: new mongoose.Types.ObjectId(), email: ADMIN, nickname: 'n', authProvider: 'local', isAdmin: true, isEmailVerified: true, ...fields });
      user.save = jest.fn(async () => user);
      process.env.ADMIN_EMAILS = 'second@example.com';
      return user;
    };

    test('기본 그룹은 "목록에 더하는 쓰기"($addToSet)로 나간다 — 같은 계정의 두 요청이 겹쳐도 한 번만 들어간다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = stored({ groupIds: [OTHER_GROUP] });
      await user.updateAdminStatus();
      const changes = user.getChanges();
      expect(changes.$set.isAdmin).toBe(false);
      expect(changes.$addToSet).toEqual({ groupIds: { $each: [DEFAULT_GROUP] } });
      expect(changes.$push).toBeUndefined();
      expect(changes.$set.groupIds).toBeUndefined();   // 목록을 통째로 다시 쓰지 않는다
    });

    test('그룹 목록이 null 로 저장된 계정은 [기본 그룹]으로 저장한다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = stored({ groupIds: null });
      await user.updateAdminStatus();
      expect(user.isAdmin).toBe(false);
      expect(idsOf(user)).toEqual([String(DEFAULT_GROUP)]);
    });

    test.each([
      ['빈 원소 하나', () => [null], () => [String(DEFAULT_GROUP)]],
      ['빈 원소와 다른 그룹', () => [null, OTHER_GROUP], () => [String(OTHER_GROUP), String(DEFAULT_GROUP)]],
      ['빈 원소와 기본 그룹', () => [DEFAULT_GROUP, null], () => [String(DEFAULT_GROUP)]],
    ])('그룹 목록에 빈 원소가 든 계정(%s)은 빈 원소를 빼고 기본 그룹을 더해 저장한다', async (_name, groups, expected) => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = stored({ groupIds: groups() });
      await user.updateAdminStatus();
      expect(user.isAdmin).toBe(false);
      expect(idsOf(user)).toEqual(expected());
      expect(user.save).toHaveBeenCalledTimes(1);
    });

    test('기본 그룹을 찾다가 실패하면 문서는 읽은 그대로이고 저장하지 않는다', async () => {
      const user = stored({ groupIds: [OTHER_GROUP] });
      findDefault.mockRejectedValue(new Error('db down'));
      await expect(user.updateAdminStatus()).rejects.toThrow('db down');
      expect(user.isAdmin).toBe(true);
      expect(idsOf(user)).toEqual([String(OTHER_GROUP)]);
      expect(user.save).not.toHaveBeenCalled();
    });

    test('관리자가 아니던 계정은 판정을 다시 해도 그룹이 그대로다 — 기본 그룹에서 뺀 일반 사용자가 로그인으로 되돌아오지 않는다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = userOf({ email: 'someone@example.com', isEmailVerified: true, groupIds: [] });
      await user.updateAdminStatus();
      await user.updateAdminStatus();
      expect(user.isAdmin).toBe(false);
      expect(idsOf(user)).toEqual([]);
      expect(findDefault).not.toHaveBeenCalled();
    });

    test('관리자로 남는 계정 · 관리자가 되는 계정의 그룹은 그대로다', async () => {
      findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
      const user = userOf({ email: ADMIN, isEmailVerified: true, groupIds: [] });
      await user.updateAdminStatus();   // 관리자가 된다
      await user.updateAdminStatus();   // 관리자로 남는다
      expect(user.isAdmin).toBe(true);
      expect(idsOf(user)).toEqual([]);
      expect(findDefault).not.toHaveBeenCalled();
    });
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

// 지정 목록에서 뺀 계정의 관리자 표시는 서버를 올릴 때도 꺼진다 (#1454). 전에는 그 계정이 다시 로그인할 때까지 남았다 —
// 로그인하지 않는 쓰임(API 키)에는 기한이 없었다
describe('demoteUnlistedAdmins — 지정 목록에 없는 계정의 관리자 표시를 끈다 (#1454)', () => {
  const { demoteUnlistedAdmins } = verifyExistingAdmins;
  /** 관리자 표시가 켜진 계정의 조회를 흉내 낸다 — 무엇으로 찾았는지 · 무엇을 골라 읽었는지 적어 둔다 */
  const adminsAre = (rows) => {
    const seen = {};
    jest.spyOn(User, 'find').mockImplementation((filter) => { seen.filter = filter; return { select: (fields) => { seen.select = fields; return { lean: async () => rows }; } }; });
    return seen;
  };

  test('목록에 없는 계정만 끈다 — 주소는 소문자로 맞춰 견준다 (로그인 때와 같다)', async () => {
    const seen = adminsAre([
      { _id: 'listed', email: ADMIN },
      { _id: 'listed-mixed-case', email: 'Second@Example.COM' },   // 대문자가 섞여 저장된 주소도 목록의 주소다
      { _id: 'removed', email: 'left@example.com' },
      { _id: 'blank', email: '' },
      { _id: 'missing' },
    ]);
    const update = jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 3 });
    await expect(demoteUnlistedAdmins()).resolves.toEqual({ listed: 2, admins: 5, unlisted: 3, demoted: 3 });
    expect([seen.filter, seen.select]).toEqual([{ isAdmin: true }, '_id email']);
    // 쓰는 것은 한 번이다: 목록에 없는 계정의 관리자 표시만 — 읽은 뒤에 이미 꺼졌거나 주소가 목록의 주소로 바뀐 계정은 조건에서 빠진다
    expect(update.mock.calls).toEqual([[{ _id: { $in: ['removed', 'blank', 'missing'] }, isAdmin: true, email: { $nin: ['owner@example.com', 'second@example.com'] } }, { $set: { isAdmin: false } }]]);
  });

  test('끄기만 한다 — 목록에 있는 계정을 찾아 켜지 않는다', async () => {
    const seen = adminsAre([{ _id: 'listed', email: ADMIN }]);
    const update = jest.spyOn(User, 'updateMany');
    await expect(demoteUnlistedAdmins()).resolves.toEqual({ listed: 2, admins: 1, unlisted: 0, demoted: 0 });
    expect(seen.filter).toEqual({ isAdmin: true });     // 관리자 표시가 켜진 계정만 읽는다
    expect(update).not.toHaveBeenCalled();
  });

  // 표시가 꺼진 계정은 기본 그룹에 들어간다 (#1460) — 표시를 끄는 그 쓰기에서 넣는다
  test('기본 그룹이 있으면 끄는 그 쓰기에서 기본 그룹에 넣는다 — 쓰는 것은 한 번이다', async () => {
    findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
    adminsAre([{ _id: 'listed', email: ADMIN }, { _id: 'removed', email: 'left@example.com' }]);
    const update = jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
    await expect(demoteUnlistedAdmins()).resolves.toEqual({ listed: 2, admins: 2, unlisted: 1, demoted: 1 });
    expect(update.mock.calls).toEqual([[
      { _id: { $in: ['removed'] }, isAdmin: true, email: { $nin: ['owner@example.com', 'second@example.com'] } },
      { $set: { isAdmin: false }, $addToSet: { groupIds: DEFAULT_GROUP } },
    ]]);
  });

  test('끌 계정이 없으면 기본 그룹을 찾지 않는다', async () => {
    findDefault.mockResolvedValue({ _id: DEFAULT_GROUP });
    adminsAre([{ _id: 'listed', email: ADMIN }]);
    const update = jest.spyOn(User, 'updateMany');
    await demoteUnlistedAdmins();
    expect(findDefault).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  test('끌 계정이 없어도 센 수를 남긴다 (0건도)', async () => {
    adminsAre([]);
    await expect(demoteUnlistedAdmins()).resolves.toEqual({ listed: 2, admins: 0, unlisted: 0, demoted: 0 });
    const line = console.log.mock.calls.map(([text]) => text).find((text) => text.includes('관리자 지정 목록 맞추기'));
    expect(line).toMatch(/목록의 주소 2 · 관리자 표시가 켜진 계정 0 · 목록에 없는 계정 0 · 끈 수 0/);
  });

  test('로그에 주소를 적지 않는다 — 수만 남긴다', async () => {
    adminsAre([{ _id: 'removed', email: 'left@example.com' }]);
    jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 1 });
    await demoteUnlistedAdmins();
    const text = console.log.mock.calls.map(([line]) => line).join('\n');
    expect(text).not.toMatch(/@example\.com|removed/);
  });

  test.each([[''], [' , ,'], [undefined]])('목록이 비어 있으면(%p) 관리자 표시가 모두 꺼지고, 그 사실을 따로 알린다', async (list) => {
    if (list === undefined) delete process.env.ADMIN_EMAILS; else process.env.ADMIN_EMAILS = list;
    adminsAre([{ _id: 'a', email: ADMIN }, { _id: 'b', email: 'second@example.com' }]);
    const update = jest.spyOn(User, 'updateMany').mockResolvedValue({ modifiedCount: 2 });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(demoteUnlistedAdmins()).resolves.toEqual({ listed: 0, admins: 2, unlisted: 2, demoted: 2 });
    expect(update.mock.calls[0][0]).toEqual({ _id: { $in: ['a', 'b'] }, isAdmin: true, email: { $nin: [] } });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('비어 있다'));
    // 알림에도 주소를 적지 않는다
    expect(warn.mock.calls.map(([line]) => line).join('\n')).not.toMatch(/@example\.com/);
  });

  test('목록이 있으면 빈 목록 알림은 없다', async () => {
    adminsAre([{ _id: 'listed', email: ADMIN }]);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await demoteUnlistedAdmins();
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([['조회', 'find'], ['쓰기', 'updateMany']])('%s가 실패하면 던진다 — 서버가 조용히 뜨지 않는다', async (_n, which) => {
    if (which === 'find') jest.spyOn(User, 'find').mockReturnValue({ select: () => ({ lean: async () => { throw new Error('db down'); } }) });
    else { adminsAre([{ _id: 'removed', email: 'left@example.com' }]); jest.spyOn(User, 'updateMany').mockRejectedValue(new Error('db down')); }
    await expect(demoteUnlistedAdmins()).rejects.toThrow('db down');
  });

  test('서버 시작 순서 — 확인으로 넘긴 다음 · 기본 그룹을 넣기 전 · 요청을 받기 전에 한 번 돈다', () => {
    const fs = require('fs');
    const path = require('path');
    const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    const call = 'await verifyExistingAdmins.demoteUnlistedAdmins();';
    expect(server.split(call)).toHaveLength(2);
    // 조건 없이 도는 한 줄이다 (앞의 정리들과 같은 들여쓰기 — `if (…)` 뒤에 붙지 않는다)
    expect(server).toMatch(/\n    await verifyExistingAdmins\(\);[^\n]*\n    await verifyExistingAdmins\.demoteUnlistedAdmins\(\);/);
    // 정리들이 도는 구간에는 조건 · 블록이 없다 — 이 호출을 건너뛰는 갈래를 둘 자리가 없다
    expect(server.slice(server.indexOf("console.log('Running migrations...');"), server.indexOf(call))).not.toMatch(/\bif\s*\(|[{}?]|&&|\|\|/);
    // 이 호출이 던지면 시작 코드의 바깥 catch 로 가고, 거기서 프로세스를 끝낸다
    expect(server).toMatch(/\} catch \(err\) \{\s*logError\(`Failed to start server:`, err\);\s*process\.exit\(1\);/);
    const at = server.indexOf(call);
    expect(server.indexOf('await verifyExistingAdmins();')).toBeLessThan(at);
    // 관리자 표시가 꺼진 계정은 같은 기동에서 일반 사용자의 기본 그룹을 받는다
    expect(server.indexOf('await initializeDefaultGroup();')).toBeGreaterThan(at);
    expect(server.search(/\.listen\(/)).toBeGreaterThan(at);
    // 시작 코드가 이 호출의 실패를 받아 넘기지 않는다 (앞의 정리들과 같은 블록에 있다)
    expect(server.slice(at - 120, at)).not.toMatch(/try \{\s*$/);
  });

  test('복원 뒤의 정리도 같은 함수를 쓴다 — 목록과 견주는 코드가 둘이 아니다', () => {
    const fs = require('fs');
    const path = require('path');
    const source = fs.readFileSync(path.join(__dirname, '..', 'migrations', 'verifyExistingAdmins.js'), 'utf8');
    const restore = source.split('async function reconcileAdminsAfterRestore')[1].split('\n}\n')[0];
    expect(restore).toContain('await demoteUnlistedAdmins()');
    // 관리자 표시를 끄는 쓰기는 파일에 하나이고, 복원 쪽 함수에는 목록을 읽거나 견주는 코드가 없다
    expect(source.match(/isAdmin: false/g)).toHaveLength(1);
    expect(restore).not.toMatch(/adminEmailList|isListedAdminEmail|\$nin|isAdmin/);
  });
});

describe('지정 목록을 읽는 곳은 하나다 (#1454)', () => {
  const fs = require('fs');
  const path = require('path');
  const { adminEmailList, isListedAdminEmail } = require('../utils/adminEmails');

  // 문법 트리로 본다 — 그 이름을 칸으로 읽는 코드(`x.ADMIN_EMAILS` · `x['ADMIN_EMAILS']` · `{ ADMIN_EMAILS } = x`)가 있는 파일.
  // `process.env` 를 다른 이름에 담아 읽어도 잡힌다. 주석 · 로그 글에 적힌 이름은 코드가 아니다
  const readsTheList = (code) => {
    const traverse = require('@babel/traverse').default;
    const { ast, isMember, memberName } = require('./setup/sourceScan');
    let hits = 0;
    traverse(ast(code), {
      enter(at) {
        const { node } = at;
        if (isMember(node) && memberName(node) === 'ADMIN_EMAILS') hits += 1;
        if (node.type === 'ObjectPattern') hits += node.properties.filter((prop) => prop.type === 'ObjectProperty' && !prop.computed && prop.key.name === 'ADMIN_EMAILS').length;
      },
    });
    return hits;
  };

  test('환경 변수 ADMIN_EMAILS 를 읽는 소스 파일', () => {
    const { listSourceFiles, ROOT } = require('../../scripts/log-call-rule');
    const where = listSourceFiles(['src'])
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .filter((file) => !file.startsWith('src/tests/'))
      .filter((file) => readsTheList(fs.readFileSync(path.join(ROOT, file), 'utf8')) > 0)
      .sort();
    expect(where).toEqual(['src/utils/adminEmails.js']);
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    for (const bad of ['const a = process.env.ADMIN_EMAILS;', "const env = process.env; const b = env['ADMIN_EMAILS'];", 'const { ADMIN_EMAILS } = process.env;', 'const c = config?.ADMIN_EMAILS || "";']) {
      expect([bad, readsTheList(bad)]).toEqual([bad, 1]);
    }
    expect(readsTheList("// ADMIN_EMAILS 에 적힌 주소\nconsole.log('ADMIN_EMAILS 에 없는 주소다');")).toBe(0);
  });

  test('목록 — 쉼표로 나누고, 앞뒤 공백을 떼고, 소문자로 맞추고, 빈 조각을 버린다', () => {
    process.env.ADMIN_EMAILS = ' Owner@Example.com ,, second@example.com , ';
    expect(adminEmailList()).toEqual(['owner@example.com', 'second@example.com']);
    process.env.ADMIN_EMAILS = '';
    expect(adminEmailList()).toEqual([]);
    delete process.env.ADMIN_EMAILS;
    expect(adminEmailList()).toEqual([]);
  });

  test('부를 때마다 환경 변수를 다시 읽는다 — 값을 담아 두지 않는다', () => {
    process.env.ADMIN_EMAILS = 'a@example.com';
    expect(isListedAdminEmail('a@example.com')).toBe(true);
    process.env.ADMIN_EMAILS = 'b@example.com';
    expect([isListedAdminEmail('a@example.com'), isListedAdminEmail('b@example.com')]).toEqual([false, true]);
  });

  test.each([
    ['owner@example.com', true], ['OWNER@Example.com', true], ['other@example.com', false], ['', false], [undefined, false], [null, false],
    ['owner@example.com ', false],   // 계정의 주소는 앞뒤 공백 없이 저장된다 — 여기서 다듬지 않는다
  ])('주소 %p 가 목록에 있는가 → %p', (email, expected) => {
    process.env.ADMIN_EMAILS = 'Owner@Example.com';
    expect(isListedAdminEmail(email)).toBe(expected);
  });
});

// 관리자 표시를 끄는 것이 곧바로 듣는 것은, 인증이 요청마다 계정 문서를 읽기 때문이다
describe('관리자 여부는 요청마다 계정 문서에서 읽는다 (#1454)', () => {
  const fs = require('fs');
  const path = require('path');
  const ApiKey = require('../models/ApiKey');
  const { verifyApiKey, requireAdmin } = require('../middleware/auth');

  const through = async (middleware, req) => {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    let passed = false;
    await middleware(req, res, () => { passed = true; });
    return passed ? 'next' : res.statusCode;
  };

  test('같은 API 키로 보낸 두 요청 — 그 사이에 관리자 표시가 꺼지면 둘째 요청은 관리자 요청이 아니다', async () => {
    const account = { _id: 'u1', isActive: true, approvalStatus: 'approved', isAdmin: true };
    jest.spyOn(ApiKey, 'findOne').mockResolvedValue({ _id: 'k1', userId: 'u1', scope: 'api' });
    jest.spyOn(ApiKey, 'updateOne').mockResolvedValue({});
    const find = jest.spyOn(User, 'findById').mockImplementation(async () => ({ ...account }));
    const request = async () => {
      const req = { header: (name) => (name === 'X-API-Key' ? 'not-a-real-key' : undefined) };
      expect(await through(verifyApiKey, req)).toBe('next');
      return through(requireAdmin, req);
    };
    expect(await request()).toBe('next');
    account.isAdmin = false;            // 서버를 올릴 때의 정리가 표시를 껐다
    expect(await request()).toBe(403);
    expect(find).toHaveBeenCalledTimes(2);   // 요청마다 계정을 읽는다
  });

  test('같은 로그인 쿠키로 보낸 두 요청 — 토큰에는 관리자라고 적혀 있어도, 계정의 표시가 꺼지면 관리자 요청이 아니다', async () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-only-signing-value-for-this-test';
    try {
      const { verifyJWT, generateJWT } = require('../middleware/auth');
      const RevokedToken = require('../models/RevokedToken');
      const account = { _id: 'c'.repeat(24), email: 'left@example.com', isActive: true, approvalStatus: 'approved', isAdmin: true, tokenVersion: 0, sessionEpoch: '' };
      const token = generateJWT(account);   // 관리자일 때 발급한 토큰 — 안에 isAdmin: true 가 적혀 있다
      jest.spyOn(RevokedToken, 'exists').mockResolvedValue(null);
      const find = jest.spyOn(User, 'findById').mockImplementation(async () => ({ ...account }));
      const request = async () => {
        const req = { headers: { cookie: `vcc_session=${token}` }, header: () => undefined };
        expect(await through(verifyJWT, req)).toBe('next');
        return through(requireAdmin, req);
      };
      expect(await request()).toBe('next');
      account.isAdmin = false;            // 서버를 올릴 때의 정리가 표시를 껐다
      expect(await request()).toBe(403);
      expect(find).toHaveBeenCalledTimes(2);
    } finally {
      if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret;
    }
  });

  test('로그인 토큰에 적힌 관리자 표시를 읽는 코드가 없다 — 쿠키로 온 요청도 계정 문서의 값으로 판정한다', () => {
    const { listSourceFiles, ROOT } = require('../../scripts/log-call-rule');
    const readers = listSourceFiles(['src'])
      .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      .filter((file) => !file.startsWith('src/tests/'))
      .filter((file) => /\b(decoded|loginToken|payload|claims)\??\.isAdmin\b/.test(fs.readFileSync(path.join(ROOT, file), 'utf8')));
    expect(readers).toEqual([]);
    const auth = fs.readFileSync(path.join(ROOT, 'src/middleware/auth.js'), 'utf8');
    // 쿠키의 토큰을 확인하는 함수와 키를 확인하는 함수가 각각 계정을 읽어 그 문서를 요청에 싣는다
    expect(auth.split('async function readLoginToken')[1].split('\n}\n')[0]).toContain('const user = await User.findById(decoded.id);');
    expect(auth.split('const verifyApiKey = ')[1].split('\n};\n')[0]).toContain('const user = await User.findById(apiKeyDoc.userId);');
    expect(auth.match(/req\.user = user;/g)).toHaveLength(2);
  });
});
