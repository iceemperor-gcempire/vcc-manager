// 기본 그룹의 구성원은 서버가 그 그룹을 만들 때 한 번만 채운다 (#1460).
//
// 이 파일이 지키는 것:
//   1. 기본 그룹이 없으면 만들고, 그때 있던 일반 사용자를 넣은 뒤 "채웠다"고 적는다
//   2. 이미 있는 기본 그룹의 구성원은 서버를 시작해도 그대로다 — 관리자가 뺀 사용자가 되돌아오지 않는다
//   3. 넣다가 실패한 그룹은 다음 시작 때 다시 채운다
//   4. 사용자의 그룹 목록에 기본 그룹을 더하는 쓰기가 있는 이관 파일은 둘이다
jest.mock('../models/Group', () => ({ findDefault: jest.fn(), create: jest.fn(), updateOne: jest.fn() }));
jest.mock('../models/User', () => ({ updateMany: jest.fn() }));

const fs = require('fs');
const path = require('path');
const Group = require('../models/Group');
const User = require('../models/User');
const initializeDefaultGroup = require('../migrations/initializeDefaultGroup');

const ID = 'default-group-id';
const SEED_FILTER = { isAdmin: { $ne: true }, groupIds: { $ne: ID } };
const SEED_CHANGE = { $addToSet: { groupIds: ID } };

beforeEach(() => {
  Group.findDefault.mockReset();
  Group.create.mockReset().mockImplementation(async (fields) => ({ _id: ID, ...fields }));
  Group.updateOne.mockReset().mockResolvedValue({ modifiedCount: 1 });
  User.updateMany.mockReset().mockResolvedValue({ modifiedCount: 3 });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('기본 그룹이 없는 설치', () => {
  test('기본 그룹을 "아직 채우지 않았다"로 만들고, 그때 있던 일반 사용자를 넣은 뒤 "채웠다"로 바꾼다', async () => {
    Group.findDefault.mockResolvedValue(null);
    await expect(initializeDefaultGroup()).resolves.toEqual({ created: true, joined: 3 });
    expect(Group.create).toHaveBeenCalledTimes(1);
    expect(Group.create.mock.calls[0][0]).toMatchObject({ isDefault: true, membersSeeded: false });
    expect(User.updateMany.mock.calls).toEqual([[SEED_FILTER, SEED_CHANGE]]);
    expect(Group.updateOne.mock.calls).toEqual([[{ _id: ID, membersSeeded: false }, { $set: { membersSeeded: true } }]]);
    // 순서: 사용자를 넣은 뒤에 "채웠다"고 적는다
    expect(User.updateMany.mock.invocationCallOrder[0]).toBeLessThan(Group.updateOne.mock.invocationCallOrder[0]);
  });
});

describe('기본 그룹이 이미 있는 설치 — 구성원은 그대로다', () => {
  test.each([
    ['채웠다고 적힌 그룹', { _id: ID, isDefault: true, membersSeeded: true }],
    ['그 표시가 없는 그룹 (이 표시가 생기기 전의 기본 그룹 · 관리자가 기본으로 지정한 그룹)', { _id: ID, isDefault: true }],
    ['그 표시가 null 인 그룹', { _id: ID, isDefault: true, membersSeeded: null }],
  ])('%s: 사용자도 그룹도 쓰지 않는다', async (_name, group) => {
    Group.findDefault.mockResolvedValue(group);
    await expect(initializeDefaultGroup()).resolves.toEqual({ created: false, joined: 0 });
    expect(Group.create).not.toHaveBeenCalled();
    expect(User.updateMany).not.toHaveBeenCalled();
    expect(Group.updateOne).not.toHaveBeenCalled();
  });

  test('두 번 이어서 시작해도 사용자를 넣는 것은 만든 그때 한 번이다', async () => {
    let stored = null;
    Group.findDefault.mockImplementation(async () => stored);
    Group.create.mockImplementation(async (fields) => { stored = { _id: ID, ...fields }; return stored; });
    Group.updateOne.mockImplementation(async (_filter, change) => { stored = { ...stored, ...change.$set }; return { modifiedCount: 1 }; });
    await initializeDefaultGroup();
    await initializeDefaultGroup();
    await initializeDefaultGroup();
    expect(Group.create).toHaveBeenCalledTimes(1);
    expect(User.updateMany).toHaveBeenCalledTimes(1);
  });
});

describe('넣다가 실패한 그룹은 다음 시작 때 다시 채운다', () => {
  test('사용자를 넣는 쓰기가 실패하면 "채웠다"고 적지 않고, 던지지 않는다', async () => {
    Group.findDefault.mockResolvedValue(null);
    User.updateMany.mockRejectedValue(new Error('db down'));
    await expect(initializeDefaultGroup()).resolves.toEqual({ created: false, joined: 0, failed: true });
    expect(Group.updateOne).not.toHaveBeenCalled();
  });

  test('"아직 채우지 않았다"로 남은 그룹은 다시 채우고 "채웠다"로 바꾼다 — 그룹을 또 만들지 않는다', async () => {
    Group.findDefault.mockResolvedValue({ _id: ID, isDefault: true, membersSeeded: false });
    await expect(initializeDefaultGroup()).resolves.toEqual({ created: true, joined: 3 });
    expect(Group.create).not.toHaveBeenCalled();
    expect(User.updateMany.mock.calls).toEqual([[SEED_FILTER, SEED_CHANGE]]);
    expect(Group.updateOne.mock.calls).toEqual([[{ _id: ID, membersSeeded: false }, { $set: { membersSeeded: true } }]]);
  });
});

describe('소스', () => {
  const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const code = (file) => read(file).split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');

  test('사용자의 그룹 목록에 그룹을 더하는 쓰기($addToSet groupIds)가 있는 이관 파일은 둘이고, 파일마다 한 자리다', () => {
    const dir = path.join(__dirname, '..', 'migrations');
    const found = fs.readdirSync(dir).filter((name) => name.endsWith('.js'))
      .map((name) => [name, (code(`migrations/${name}`).match(/\$addToSet\s*[:=]\s*\{\s*groupIds/g) || []).length])
      .filter(([, count]) => count > 0);
    expect(found).toEqual([['initializeDefaultGroup.js', 1], ['verifyExistingAdmins.js', 1]]);
  });

  test('그룹 스키마의 "채웠다" 표시에는 기본값이 없다 — 표시가 없는 그룹은 채울 것이 없는 그룹이다', () => {
    const { schema } = jest.requireActual('../models/Group');
    const field = schema.path('membersSeeded');
    expect(field.instance).toBe('Boolean');
    expect(field.defaultValue).toBeUndefined();
  });

  test('서버는 기본 그룹 이관을 한 번 부른다', () => {
    expect(code('server.js').match(/await initializeDefaultGroup\(\);/g)).toHaveLength(1);
  });
});
