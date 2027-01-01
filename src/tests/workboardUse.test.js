/**
 * "지금 이 작업판을 쓸 수 있는가" (#1431) — 판정은 services/workboardUse 한 곳에서 한다.
 *
 * 쓰임 셋(걸어 둔 것 알아보기 · 열기 · 실행)이 무엇을 보는지, 보는 순서, 판정에 쓰는 칸을 이 파일이 늘 읽는지,
 * 그리고 같은 판정을 조회 조건으로 적은 것(목록)과 문서 하나를 놓고 한 판정이 같은 답을 내는지를 본다.
 * 접근 그룹의 규칙 자체는 middleware/auth 의 것을 그대로 쓴다 (모의로 바꾸지 않는다).
 *
 * 요청 밖의 자리(재시도 · 대기열에서 꺼낸 작업 · 도는 실행의 단계)가 쓰는 판정(loadWorkboardForOwner, #1452)도 여기서 본다:
 * 사용자 값을 받지 않고 저장된 주인을 부를 때마다 읽는지, 지금 요청을 낼 수 없는 계정을 주인으로 읽지 않는지,
 * 같은 사용자 값이면 loadWorkboard 와 같은 답인지. 계정이 요청을 낼 수 있는지의 규칙도 middleware/auth 의 것 그대로다
 * (accountCanAct — 요청의 인증과 같은 답인지는 accountCanAct.test.js 가 견준다).
 */
jest.mock('../models/Workboard', () => ({ findById: jest.fn(), find: jest.fn(), exists: jest.fn() }));
// 사용자 모델을 읽는 곳은 저장된 주인을 읽는 한 줄이다 (판정 파일의 ownerNow)
jest.mock('../models/User', () => ({ findById: jest.fn() }));

const mongoose = require('mongoose');
const Workboard = require('../models/Workboard');
const User = require('../models/User');
const {
  loadWorkboard, loadWorkboards, loadWorkboardForOwner, loadWorkboardForQueue, wasJudgedRunnable,
  openableWorkboardFilter, listedWorkboardFilter, hasOpenableWorkboardOn, inactiveIncluded,
  refusalOf, describeBlock, BLOCK_REASONS,
} = require('../services/workboardUse');

const { ObjectId } = mongoose.Types;

const ID = {
  a: '6b0000000000000000000001',
  b: '6b0000000000000000000002',
  c: '6b0000000000000000000003',
  gone: '6b0000000000000000000009',
  server: '6c0000000000000000000001',
  otherServer: '6c0000000000000000000002',
};

const admin = { _id: 'admin', isAdmin: true, groupIds: [] };
const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const stranger = { _id: 'u2', isAdmin: false, groupIds: ['g9'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };

const server = (extra = {}) => ({ _id: ID.server, name: '서버', serverType: 'ComfyUI', isActive: true, ...extra });
const board = (extra = {}) => ({ _id: ID.a, name: '판', isActive: true, allowedGroupIds: ['g1'], serverId: server(), ...extra });

// Mongoose 쿼리 흉내 — 무엇을 골라 읽고 무엇을 붙였는지 적어 두고, **고른 칸만 남긴 문서를 돌려준다.**
// 읽기에서 판정에 쓰는 칸이 빠지면 실제 조회처럼 그 칸이 없는 문서가 판정된다 — 꺼진 판이 통과해 테스트가 깨진다.
// 칸을 고르지 않은 읽기는 받은 문서를 그대로(같은 객체로) 돌려준다
const only = (doc, fields) => {
  const kept = new Set(['_id', ...fields.split(' ').map((name) => name.split('.')[0])]);
  return Object.fromEntries(Object.entries(doc).filter(([key]) => kept.has(key)));
};
function shaped(doc, calls) {
  if (!doc || typeof doc !== 'object') return doc;
  let out = doc;
  for (const fields of calls.select) out = only(out, fields);
  for (const [path, fields] of calls.populate) {
    const attached = out[path];
    if (fields === undefined || !attached || typeof attached !== 'object' || attached instanceof ObjectId) continue;
    out = { ...out, [path]: only(attached, fields) };
  }
  return out;
}
function query(result) {
  const calls = { select: [], populate: [], lean: 0 };
  const read = () => (Array.isArray(result) ? result.map((doc) => shaped(doc, calls)) : shaped(result, calls));
  const chain = {
    calls,
    select: (arg) => { calls.select.push(arg); return chain; },
    populate: (...args) => { calls.populate.push(args); return chain; },
    lean: () => { calls.lean += 1; return chain; },
    then: (resolve, reject) => Promise.resolve().then(read).then(resolve, reject),
  };
  return chain;
}

function findsOne(result) {
  const chain = query(result);
  Workboard.findById.mockReturnValue(chain);
  return chain;
}

function findsMany(result) {
  const chain = query(result);
  Workboard.find.mockReturnValue(chain);
  return chain;
}

// 사용자 조회 흉내 — `User.findById(식별자).select(칸)` 에서 끝나는 문서 읽기다 (그 뒤에 lean 을 붙이면 그런 함수가 없어 깨진다).
// 부를 때마다 차례로 다음 계정을 돌려주고(마지막 것은 되풀이한다), **고른 칸만 남긴다** — 판정에 쓰는 칸이나 계정 상태 칸을 고르지 않으면
// 실제 조회처럼 그 칸이 없는 값이 판정된다. 계정 자리에 함수를 주면 고른 칸을 받아 문서를 만든다 (실제 스키마로 읽은 문서를 줄 때).
// 돌려주는 목록에 읽기마다 무엇으로 찾고 무엇을 골랐는지 적힌다
function readsOwner(...accounts) {
  const reads = [];
  User.findById.mockImplementation((id) => ({
    select: (fields) => {
      const stored = accounts[Math.min(reads.length, accounts.length - 1)];
      reads.push({ id, fields });
      return Promise.resolve(typeof stored === 'function' ? stored(fields) : stored && only(stored, fields));
    },
  }));
  return reads;
}

beforeEach(() => {
  Workboard.findById.mockReset();
  Workboard.find.mockReset();
  Workboard.exists.mockReset();
  User.findById.mockReset();
});

describe('쓰임마다 보는 것', () => {
  // 손으로 적은 표다 — 판정 코드로 계산하지 않는다
  const CASES = [
    // [설명, 사용자, 읽힌 문서, 걸어 둔 것 알아보기, 열기, 실행]
    ['쓸 수 있는 판 · 그룹이 맞는 사용자', member, board(), null, null, null],
    ['쓸 수 있는 판 · 관리자', admin, board(), null, null, null],
    ['없는 판', member, null, 'missing', 'missing', 'missing'],
    ['없는 판 · 관리자', admin, null, 'missing', 'missing', 'missing'],
    ['그룹이 다른 사용자', stranger, board(), 'no_access', 'no_access', 'no_access'],
    ['그룹이 없는 사용자', loner, board(), 'no_access', 'no_access', 'no_access'],
    ['사용자가 없다', null, board(), 'no_access', 'no_access', 'no_access'],
    ['접근 그룹이 빈 판(관리자 전용) · 일반 사용자', member, board({ allowedGroupIds: [] }), 'no_access', 'no_access', 'no_access'],
    ['접근 그룹이 빈 판 · 관리자', admin, board({ allowedGroupIds: [] }), null, null, null],
    ['꺼진 판 · 그룹이 맞는 사용자', member, board({ isActive: false }), null, 'inactive', 'inactive'],
    ['꺼진 판 · 관리자 — 관리자에게도 열리지 않는다', admin, board({ isActive: false }), null, 'inactive', 'inactive'],
    ['활성 칸이 없는 옛 문서 — 켜져 있는 것이다', member, board({ isActive: undefined }), null, null, null],
    ['활성 칸이 null 인 문서 — 꺼진 것은 false 뿐이다', member, board({ isActive: null }), null, null, null],
    ['서버가 없는 판', member, board({ serverId: null }), null, null, 'server_missing'],
    ['서버 칸이 없는 판', member, board({ serverId: undefined }), null, null, 'server_missing'],
    ['서버가 꺼진 판', member, board({ serverId: server({ isActive: false }) }), null, null, 'server_inactive'],
    ['서버가 꺼진 판 · 관리자', admin, board({ serverId: server({ isActive: false }) }), null, null, 'server_inactive'],
    ['서버에 활성 칸이 없는 옛 문서 — 켜져 있는 것이다', member, board({ serverId: server({ isActive: undefined }) }), null, null, null],
    ['서버의 활성 칸이 null 인 문서 — 꺼진 것은 false 뿐이다', member, board({ serverId: server({ isActive: null }) }), null, null, null],
  ];

  test.each(CASES)('%s', async (_name, user, doc, reference, open, run) => {
    findsOne(doc);
    expect((await loadWorkboard(user, ID.a, 'reference')).block).toBe(reference);
    findsOne(doc);
    expect((await loadWorkboard(user, ID.a, 'open')).block).toBe(open);
    findsOne(doc);
    expect((await loadWorkboard(user, ID.a, 'run')).block).toBe(run);
  });

  test('보는 순서는 접근 → 활성 → 서버다 — 접근할 수 없는 사람에게 판이 꺼져 있는지를 알려 주지 않는다', async () => {
    const everything = board({ isActive: false, serverId: server({ isActive: false }) });
    findsOne(everything);
    expect((await loadWorkboard(stranger, ID.a, 'run')).block).toBe('no_access');
    findsOne(everything);
    expect((await loadWorkboard(member, ID.a, 'run')).block).toBe('inactive');
    findsOne(board({ isActive: false, serverId: null }));
    expect((await loadWorkboard(member, ID.a, 'run')).block).toBe('inactive');
  });

  // 막힌 판의 문서 (#1437) — 접근할 수 없는 판의 문서는 이 파일 밖으로 나가지 않는다. 그 밖의 이유로 막힌 판은 접근할 수 있는
  // 판이라 읽힌 대로 돌려준다 (꺼진 판을 "비활성"으로 그려 떼게 하는 자리가 있다). 손으로 적은 표다
  const RETURNED = [
    // [설명, 사용자, 읽힌 문서, 쓰임, 막힌 이유, 문서를 돌려주는가]
    ['꺼진 판 · 열기', member, board({ isActive: false }), 'open', 'inactive', true],
    ['꺼진 판 · 실행', member, board({ isActive: false }), 'run', 'inactive', true],
    ['꺼진 판 · 관리자', admin, board({ isActive: false, allowedGroupIds: [] }), 'open', 'inactive', true],
    ['서버가 없는 판 · 실행', member, board({ serverId: null }), 'run', 'server_missing', true],
    ['서버가 꺼진 판 · 실행', member, board({ serverId: server({ isActive: false }) }), 'run', 'server_inactive', true],
    ['그룹이 다른 사용자 · 알아보기', stranger, board(), 'reference', 'no_access', false],
    ['그룹이 다른 사용자 · 열기', stranger, board(), 'open', 'no_access', false],
    ['그룹이 다른 사용자 · 실행', stranger, board(), 'run', 'no_access', false],
    ['그룹이 없는 사용자 · 알아보기', loner, board(), 'reference', 'no_access', false],
    ['사용자가 없다 · 실행', null, board(), 'run', 'no_access', false],
    ['접근 그룹이 빈 판 · 일반 사용자', member, board({ allowedGroupIds: [] }), 'reference', 'no_access', false],
    ['접근할 수 없고 꺼진 판 · 열기', stranger, board({ isActive: false }), 'open', 'no_access', false],
    ['접근할 수 없고 서버도 꺼진 판 · 실행', stranger, board({ serverId: server({ isActive: false }) }), 'run', 'no_access', false],
  ];
  test.each(RETURNED)('막힌 판의 문서 — %s', async (_name, user, doc, use, block, returned) => {
    const workboard = returned ? doc : null;
    findsOne(doc);
    expect(await loadWorkboard(user, ID.a, use)).toEqual({ workboard, block });
    findsMany([doc]);
    const judged = await loadWorkboards(user, [ID.a], use);
    expect(judged.of(ID.a)).toEqual({ id: ID.a, workboard, block });
    expect(judged.all).toEqual([{ id: ID.a, workboard, block }]);
  });

  test('접근할 수 없는 판의 답에는 읽힌 문서의 어떤 값도 없다 — 이유와 식별자뿐이다', async () => {
    const marked = () => board({
      name: '표식-이름', description: '표식-설명', additionalInputFields: [{ name: '표식-칸', label: '표식-라벨' }],
      promptGeneratorInstructions: '표식-지침', serverId: server({ name: '표식-서버', serverUrl: 'http://표식-주소' }),
    });
    for (const use of ['reference', 'open', 'run']) {
      findsOne(marked());
      const one = await loadWorkboard(stranger, ID.a, use);
      findsMany([marked()]);
      const many = await loadWorkboards(stranger, [ID.a], use);
      const answer = [one, many.of(ID.a), many.all];
      expect(JSON.stringify(answer)).not.toContain('표식');
      expect(answer).toEqual([
        { workboard: null, block: 'no_access' },
        { id: ID.a, workboard: null, block: 'no_access' },
        [{ id: ID.a, workboard: null, block: 'no_access' }],
      ]);
    }
    // 같은 문서가 접근할 수 있는 사람에게는 읽힌 대로 간다 — 위의 빈 답이 "아무에게나 빈 답"이어서가 아니다
    const doc = marked();
    findsOne(doc);
    expect((await loadWorkboard(member, ID.a, 'reference')).workboard).toBe(doc);
  });

  test('없는 판과 접근할 수 없는 판은 둘 다 문서가 없다 — 이유로 가른다', async () => {
    findsMany([board({ _id: ID.b, allowedGroupIds: ['g9'] })]);
    const judged = await loadWorkboards(member, [ID.gone, ID.b], 'reference');
    expect(judged.all).toEqual([
      { id: ID.gone, workboard: null, block: 'missing' },
      { id: ID.b, workboard: null, block: 'no_access' },
    ]);
  });

  test('모르는 쓰임은 판정하지 않고 던진다', async () => {
    findsOne(board());
    await expect(loadWorkboard(member, ID.a, 'view')).rejects.toThrow('모르는 쓰임');
    await expect(loadWorkboard(member, ID.a, undefined)).rejects.toThrow('모르는 쓰임');
    await expect(loadWorkboard(member, ID.a, 'constructor')).rejects.toThrow('모르는 쓰임');
    await expect(loadWorkboards(member, [ID.a], 'toString')).rejects.toThrow('모르는 쓰임');
    expect(Workboard.findById).not.toHaveBeenCalled();
  });

  // 식별자로 읽지 않는 값. 목록은 글로 바꾸면 그 원소와 같아 보인다 — 원소가 하나여도, 문서의 `_id` 자리에 있어도 식별자가 아니다
  const NOT_IDS = [
    undefined, null, '', 'abc', '6b00000000000000000000zz', ` ${ID.a}`, `${ID.a} `, 'abcdefghijkl', 12345, 0, true,
    { $ne: null }, {}, { id: ID.a }, { _id: null }, { _id: [ID.a] }, { _id: { $ne: null } },
    ['x'], [ID.a], [[ID.a]], [ID.a, ID.a],
    { toString: () => { throw new Error('글로 바꿀 수 없다'); } }, Object.create(null),
    // 글로 바꾸면 식별자가 되는 객체 · ObjectId 처럼 보이게 꾸민 객체 — 글도 ObjectId 도 아니다
    { toString: () => ID.a }, { _id: { toString: () => ID.a } }, { _bsontype: 'ObjectId', toString: () => ID.a },
    { _bsontype: 'ObjectId', toHexString: () => ID.a }, { _id: { _bsontype: 'ObjectId', toHexString: () => ID.a } },
    { _id: { _id: ID.a } }, Buffer.from(ID.a), new Date(),
  ];

  test('식별자로 읽히지 않는 값은 조회하지 않고 없는 것으로 읽는다', async () => {
    for (const bad of NOT_IDS) {
      expect(await loadWorkboard(member, bad, 'open')).toEqual({ workboard: null, block: 'missing' });
      expect(await loadWorkboardForQueue(bad)).toEqual({ workboard: null, block: 'missing' });
      expect((await loadWorkboards(member, [bad], 'open')).of(bad)).toEqual({ id: null, workboard: null, block: 'missing' });
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  // 같은 식별자를 적는 여러 꼴 — 어느 꼴이든 소문자 글 하나로 읽는다
  const UPPER = ID.a.toUpperCase();
  const SAME_ID = [
    ID.a, UPPER, '6B0000000000000000000001', new ObjectId(ID.a), new ObjectId(UPPER),
    { _id: ID.a, name: '붙어 온 문서' }, { _id: UPPER }, { _id: new ObjectId(ID.a) },
  ];

  test('식별자는 어느 꼴로 받아도 같은 글(소문자)로 조회한다 — 하나를 읽을 때 · 대기열 입구', async () => {
    expect(UPPER).not.toBe(ID.a);
    for (const form of SAME_ID) {
      findsOne(board());
      expect((await loadWorkboard(member, form, 'open')).block).toBeNull();
      expect(Workboard.findById).toHaveBeenLastCalledWith(ID.a);
      findsOne(board());
      expect((await loadWorkboardForQueue(form)).block).toBeNull();
      expect(Workboard.findById).toHaveBeenLastCalledWith(ID.a);
    }
  });

  // 같은 값은 몇 번을 읽어도 같은 식별자다 — 읽을 때 값이 가진 코드를 부르면, 부를 때마다 다른 글을 내는 값이 판정과 조회를 가른다
  test('값이 가진 코드를 부르지 않는다 — 글로 바꾸는 함수를 가진 값은 식별자가 아니다', async () => {
    let reads = 0;
    const spy = () => { reads += 1; return reads % 2 ? ID.a : ID.b; };
    const sly = [
      { toString: spy }, { valueOf: spy, toString: spy }, { [Symbol.toPrimitive]: spy }, { toHexString: spy },
      { _bsontype: 'ObjectId', toString: spy, toHexString: spy }, { _id: { toString: spy } }, { toJSON: spy },
    ];
    for (const value of sly) {
      expect(await loadWorkboard(member, value, 'open')).toEqual({ workboard: null, block: 'missing' });
      expect(await loadWorkboardForQueue(value)).toEqual({ workboard: null, block: 'missing' });
      const judged = await loadWorkboards(member, [value], 'open');
      expect(judged.all).toEqual([]);
      expect(judged.of(value)).toEqual({ id: null, workboard: null, block: 'missing' });
      expect(await hasOpenableWorkboardOn(member, value)).toBe(false);
    }
    expect(reads).toBe(0);
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(Workboard.exists).not.toHaveBeenCalled();
  });
});

describe('판정에 쓰는 칸은 이 파일이 읽는다', () => {
  test('칸을 골라 읽어도 활성 · 접근 그룹 · 서버 칸은 늘 읽는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'open', { fields: 'name description' });
    expect(chain.calls.select).toEqual(['name description isActive allowedGroupIds serverId']);
  });

  test('이미 고른 칸을 두 번 적지 않는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'open', { fields: 'name isActive serverId' });
    expect(chain.calls.select).toEqual(['name isActive serverId allowedGroupIds']);
  });

  test('칸을 고르지 않으면 통째로 읽는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'open');
    expect(chain.calls.select).toEqual([]);
  });

  // 읽을 칸으로 받지 않는 값. 빼는 꼴이 하나라도 섞이면 판정에 쓰는 칸이 빠진 문서가 읽힐 수 있다
  // (`'name -_id'` 는 Mongoose 가 받는 꼴이다 — 이름만 읽고, 판정 칸은 더해지지 않는다)
  const NOT_FIELD_LISTS = [
    '-workflowData', '-workflowData -promptGeneratorInstructions', 'name -_id', '-_id', '-isActive', '-allowedGroupIds', '-serverId',
    '+configuration.apiKey', '', ' ', '   ', ' name', 'name ', 'name  description', 'name\tdescription', 'name\ndescription',
    'name,description', '$where', 'na-me', '1name', null, 0, 1, true, false, ['name'], { name: 1 }, { isActive: 0 },
  ];

  test.each(['fields', 'serverFields'])('%s 는 칸 이름을 빈칸 하나로 나열한 글로만 받는다 — 그 밖의 꼴은 읽기 전에 던진다', async (option) => {
    for (const use of ['reference', 'open', 'run']) {
      for (const bad of NOT_FIELD_LISTS) {
        findsOne(board());
        findsMany([board()]);
        await expect(loadWorkboard(member, ID.a, use, { [option]: bad })).rejects.toThrow(`workboardUse: ${option} 는`);
        await expect(loadWorkboards(member, [ID.a], use, { [option]: bad })).rejects.toThrow(`workboardUse: ${option} 는`);
      }
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('읽기 옵션은 읽을 것이 없는 호출에서도 확인한다 — 식별자를 보기 전이다', async () => {
    for (const options of [{ fields: 'name -_id' }, { serverFields: ' ' }, { lean: 1 }, { populate: 'serverId' }, null, [], 'name', 7]) {
      await expect(loadWorkboard(member, 'not-an-id', 'open', options)).rejects.toThrow('workboardUse:');
      await expect(loadWorkboard(member, null, 'run', options)).rejects.toThrow('workboardUse:');
      await expect(loadWorkboards(member, [], 'open', options)).rejects.toThrow('workboardUse:');
      await expect(loadWorkboards(member, undefined, 'reference', options)).rejects.toThrow('workboardUse:');
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('칸 이름에는 점으로 이은 경로와 밑줄을 쓸 수 있다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'run', { fields: '_id additionalInputFields.name', serverFields: '_id configuration.model' });
    expect(chain.calls.select).toEqual(['_id additionalInputFields.name isActive allowedGroupIds serverId']);
    expect(chain.calls.populate).toEqual([['serverId', '_id configuration.model isActive']]);
  });

  test('실행 판정은 서버 문서를 통째로 붙인다 — 실행하는 쪽이 주소 · 키를 읽는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'run');
    expect(chain.calls.populate).toEqual([['serverId']]);
    const door = findsOne(board());
    await loadWorkboardForQueue(ID.a);
    expect(door.calls.populate).toEqual([['serverId']]);
  });

  test('실행 판정에서 서버의 칸을 고르면 활성 칸을 더해 읽는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'run', { serverFields: 'name serverType' });
    expect(chain.calls.populate).toEqual([['serverId', 'name serverType isActive']]);
  });

  test('열기 · 알아보기는 서버를 보지 않는다 — 붙여 달라고 한 칸만 붙인다', async () => {
    const plain = findsOne(board());
    await loadWorkboard(member, ID.a, 'open');
    expect(plain.calls.populate).toEqual([]);
    const shown = findsOne(board());
    await loadWorkboard(member, ID.a, 'reference', { serverFields: 'name serverType' });
    expect(shown.calls.populate).toEqual([['serverId', 'name serverType']]);
  });

  test('서버 말고 붙일 것은 받지 않는다 — 모르는 읽기 옵션은 읽기 전에 던진다', async () => {
    for (const use of ['reference', 'open', 'run']) {
      for (const options of [{ populate: [{ path: 'createdBy', select: 'nickname' }] }, { populate: ['serverId'] }, { serverField: 'name' }, { select: 'name' }]) {
        findsOne(board());
        await expect(loadWorkboard(member, ID.a, use, options)).rejects.toThrow('모르는 읽기 옵션이다');
        findsMany([board()]);
        await expect(loadWorkboards(member, [ID.a], use, options)).rejects.toThrow('모르는 읽기 옵션이다');
        expect(Workboard.findById).not.toHaveBeenCalled();
        expect(Workboard.find).not.toHaveBeenCalled();
      }
    }
  });

  test('서버 문서가 붙지 않은 작업판(식별자만)은 실행 판정을 통과시키지 않고 던진다', async () => {
    const objectIdLike = { _bsontype: 'ObjectId', _id: ID.server, toString: () => ID.server };
    for (const unattached of [ID.server, new ObjectId(ID.server), objectIdLike, 42]) {
      findsOne(board({ serverId: unattached }));
      await expect(loadWorkboard(member, ID.a, 'run')).rejects.toThrow('서버 문서를 붙이지 않은');
      findsMany([board({ serverId: unattached })]);
      await expect(loadWorkboards(member, [ID.a], 'run')).rejects.toThrow('서버 문서를 붙이지 않은');
      findsOne(board({ serverId: unattached }));
      await expect(loadWorkboardForQueue(ID.a)).rejects.toThrow('서버 문서를 붙이지 않은');
    }
    // 열기는 서버를 보지 않으므로 식별자만 있어도 된다
    findsOne(board({ serverId: ID.server }));
    expect((await loadWorkboard(member, ID.a, 'open')).block).toBeNull();
  });

  test('lean 으로 읽어 달라고 하면 lean 으로 읽는다', async () => {
    const chain = findsOne(board());
    await loadWorkboard(member, ID.a, 'open', { lean: true });
    expect(chain.calls.lean).toBe(1);
    for (const options of [undefined, {}, { lean: false }, { lean: undefined }]) {
      const hydrated = findsOne(board());
      await loadWorkboard(member, ID.a, 'open', options);
      expect(hydrated.calls.lean).toBe(0);
    }
  });

  test('lean 은 참 · 거짓으로만 받는다', async () => {
    for (const bad of ['true', 1, 0, null, {}]) {
      findsOne(board());
      await expect(loadWorkboard(member, ID.a, 'open', { lean: bad })).rejects.toThrow('lean 은 참 · 거짓으로');
    }
    expect(Workboard.findById).not.toHaveBeenCalled();
  });
});

describe('그 서버의 작업판인가', () => {
  test('연결된 서버가 같으면 통과, 다르면 막는다 — 서버가 문서로 붙어 있든 식별자든', async () => {
    findsOne(board());
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.server })).block).toBeNull();
    findsOne(board({ serverId: ID.server }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: new ObjectId(ID.server) })).block).toBeNull();
    findsOne(board({ serverId: new ObjectId(ID.server) }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.server })).block).toBeNull();
    findsOne(board({ serverId: new ObjectId(ID.server) }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.otherServer })).block).toBe('other_server');
    findsOne(board());
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.otherServer })).block).toBe('other_server');
    findsOne(board({ serverId: null }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.server })).block).toBe('other_server');
  });

  test('관리자에게도 같다', async () => {
    findsOne(board());
    expect((await loadWorkboard(admin, ID.a, 'open', { onServer: ID.otherServer })).block).toBe('other_server');
  });

  test('서버 식별자도 어느 꼴로 적든 같은 서버다', async () => {
    const upper = ID.server.toUpperCase();
    expect(upper).not.toBe(ID.server);
    for (const form of [upper, { _id: upper }, new ObjectId(upper), { _id: new ObjectId(upper) }]) {
      findsOne(board());
      expect((await loadWorkboard(member, ID.a, 'open', { onServer: form })).block).toBeNull();
      findsOne(board({ serverId: upper }));
      expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.server })).block).toBeNull();
    }
  });

  test('식별자로 읽히지 않는 서버 값 · 서버가 없는 판은 어느 서버의 판도 아니다', async () => {
    // 글로 바꾸면 우연히 같아지는 짝이 있다 — 없는 서버(null · undefined)와 그 글자 그대로의 값
    const unreadable = [null, 'null', 'undefined', '', 'abc', [ID.server], { $ne: null }, {}, 0, false, { toString: () => ID.server }];
    for (const serverId of [null, undefined, 'undefined', 'null', '']) {
      for (const onServer of unreadable) {
        findsOne(board({ serverId }));
        expect((await loadWorkboard(member, ID.a, 'open', { onServer })).block).toBe('other_server');
      }
    }
    for (const onServer of unreadable) {
      findsOne(board());
      expect((await loadWorkboard(member, ID.a, 'open', { onServer })).block).toBe('other_server');
    }
    // 주지 않은 것과는 다르다
    findsOne(board({ serverId: null }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: undefined })).block).toBeNull();
  });

  test('앞의 이유가 먼저다 — 접근 · 활성을 통과한 뒤에야 서버가 다르다고 알린다', async () => {
    findsOne(board());
    expect((await loadWorkboard(stranger, ID.a, 'open', { onServer: ID.otherServer })).block).toBe('no_access');
    findsOne(board({ isActive: false }));
    expect((await loadWorkboard(member, ID.a, 'open', { onServer: ID.otherServer })).block).toBe('inactive');
  });
});

describe('여럿을 한 번에', () => {
  test('읽힌 식별자마다 한 줄 — 읽었는데 없는 것도 싣고, 같은 것은 한 번만. 식별자로 읽히지 않는 값은 줄이 없다', async () => {
    const a = board();
    const b = board({ _id: ID.b, isActive: false });
    const chain = findsMany([a, b]);
    const judged = await loadWorkboards(member, [ID.a, ID.b, ID.gone, 'nope', ID.a, null, undefined, [ID.c]], 'open');
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [ID.a, ID.b, ID.gone] } });
    expect(chain.calls.populate).toEqual([]);
    expect(judged.all).toEqual([
      { id: ID.a, workboard: a, block: null },
      { id: ID.b, workboard: b, block: 'inactive' },
      { id: ID.gone, workboard: null, block: 'missing' },
    ]);
  });

  test('of — 식별자를 받은 꼴 그대로 넘겨 찾는다. 답에는 판정이 읽은 식별자가 실린다', async () => {
    const a = board();
    findsMany([a]);
    const judged = await loadWorkboards(member, [new ObjectId(ID.a), ID.gone], 'open');
    for (const form of [ID.a, new ObjectId(ID.a), { _id: ID.a, name: '붙어 온 문서' }, { _id: new ObjectId(ID.a) }]) {
      expect(judged.of(form)).toEqual({ id: ID.a, workboard: a, block: null });
    }
    // 읽었는데 없는 판 — 식별자는 조회한 그 값이다
    expect(judged.of(ID.gone)).toEqual({ id: ID.gone, workboard: null, block: 'missing' });
  });

  // 같은 판을 적는 꼴이 여럿이어도 판정은 하나다 — 물은 꼴과 다른 꼴로 찾아도, 조회가 돌려준 문서는 그 판정에 붙는다
  test('같은 식별자를 어떤 꼴로 묻고 어떤 꼴로 찾아도 같은 판정이다 (대문자 · 문서)', async () => {
    const upper = { a: ID.a.toUpperCase(), b: ID.b.toUpperCase() };
    const hidden = board({ _id: ID.b, allowedGroupIds: ['g9'] });
    const forms = (id) => [id, id.toUpperCase(), { _id: id.toUpperCase() }, new ObjectId(id), { _id: new ObjectId(id) }];
    for (const askedA of forms(ID.a)) {
      for (const askedB of forms(ID.b)) {
        const a = board();
        findsMany([a, hidden]);
        const judged = await loadWorkboards(member, [askedA, askedB, upper.a, ID.b], 'open');
        // 조회는 소문자 글로, 같은 것은 한 번
        expect(Workboard.find).toHaveBeenLastCalledWith({ _id: { $in: [ID.a, ID.b] } });
        // 접근할 수 없는 판은 문서 없이 이유만 돌아온다
        expect(judged.all).toEqual([
          { id: ID.a, workboard: a, block: null },
          { id: ID.b, workboard: null, block: 'no_access' },
        ]);
        for (const lookedUp of forms(ID.b)) {
          expect(judged.of(lookedUp)).toEqual({ id: ID.b, workboard: null, block: 'no_access' });
        }
        for (const lookedUp of forms(ID.a)) {
          expect(judged.of(lookedUp)).toEqual({ id: ID.a, workboard: a, block: null });
        }
      }
    }
  });

  test('조회가 돌려준 문서가 물은 식별자에 붙지 않으면 던진다 — 있는 판을 없는 판으로 읽지 않는다', async () => {
    for (const stray of [board({ _id: ID.b }), board({ _id: undefined }), board({ _id: 'abc' }), board({ _id: [ID.a] })]) {
      findsMany([board(), stray]);
      await expect(loadWorkboards(member, [ID.a], 'open')).rejects.toThrow('물은 식별자에 붙지 않는 작업판');
    }
    // 식별자가 대문자 글로 저장된 문서도 그 판이다
    const upperStored = board({ _id: ID.a.toUpperCase() });
    findsMany([upperStored]);
    expect((await loadWorkboards(member, [ID.a], 'open')).of(ID.a)).toEqual({ id: ID.a, workboard: upperStored, block: null });
  });

  test('of — 묻지 않은 식별자 · 식별자로 읽히지 않는 값은 없는 판이고, 읽은 식별자가 없다 (목록으로 감싼 식별자도)', async () => {
    findsMany([board()]);
    const judged = await loadWorkboards(member, [ID.a, [ID.b]], 'open');
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [ID.a] } });
    for (const other of [ID.b, [ID.a], [ID.b], 'nope', '', null, undefined, { $ne: null }, 7, { _id: [ID.a] }]) {
      expect(judged.of(other)).toEqual({ id: null, workboard: null, block: 'missing' });
    }
  });

  test('읽을 식별자가 없으면 조회하지 않는다', async () => {
    expect((await loadWorkboards(member, [], 'open')).all).toEqual([]);
    expect((await loadWorkboards(member, undefined, 'open')).all).toEqual([]);
    expect((await loadWorkboards(member, 'not-a-list', 'open')).all).toEqual([]);
    expect((await loadWorkboards(member, ID.a, 'open')).all).toEqual([]);
    expect((await loadWorkboards(member, ['x', null, [ID.a], { _id: [ID.a] }], 'open')).all).toEqual([]);
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('읽는 방법은 하나를 읽을 때와 같다 — 칸 · 서버 · lean', async () => {
    const chain = findsMany([board()]);
    await loadWorkboards(member, [ID.a], 'run', { fields: 'name', serverFields: 'name', lean: true });
    expect(chain.calls).toEqual({ select: ['name isActive allowedGroupIds serverId'], populate: [['serverId', 'name isActive']], lean: 1 });
  });

  test('사용자마다 답이 다르다', async () => {
    const docs = [board(), board({ _id: ID.b, allowedGroupIds: ['g9'] }), board({ _id: ID.c, allowedGroupIds: [] })];
    const blocks = async (user) => {
      findsMany(docs);
      const judged = await loadWorkboards(user, [ID.a, ID.b, ID.c], 'open');
      return [ID.a, ID.b, ID.c].map((id) => judged.of(id).block);
    };
    expect(await blocks(member)).toEqual([null, 'no_access', 'no_access']);
    expect(await blocks(stranger)).toEqual(['no_access', null, 'no_access']);
    expect(await blocks(loner)).toEqual(['no_access', 'no_access', 'no_access']);
    expect(await blocks(admin)).toEqual([null, null, null]);
  });
});

describe('대기열에 넣기 직전 — 상태만 다시 본다', () => {
  const STATES = [
    ['쓸 수 있는 판', board(), null],
    ['없는 판', null, 'missing'],
    ['꺼진 판', board({ isActive: false }), 'inactive'],
    ['서버가 없는 판', board({ serverId: null }), 'server_missing'],
    ['서버 칸이 없는 판', board({ serverId: undefined }), 'server_missing'],
    ['서버가 꺼진 판', board({ serverId: server({ isActive: false }) }), 'server_inactive'],
    ['접근 그룹이 빈 판 — 여기서는 접근을 보지 않는다', board({ allowedGroupIds: [] }), null],
  ];

  test.each(STATES)('%s', async (_name, doc, expected) => {
    const chain = findsOne(doc);
    expect(await loadWorkboardForQueue(ID.a)).toEqual({ workboard: doc, block: expected });
    // 통째로 읽는다 — 칸을 골라 읽지 않는다
    expect(chain.calls).toEqual({ select: [], populate: [['serverId']], lean: 0 });
  });
});

// 요청이 없는 자리와 재시도는 사용자 값을 넘기지 않고 저장된 주인의 식별자를 넘긴다 (#1452). 판정 파일이 부를 때마다 그 주인을 읽는다 —
// 판정한 뒤에 그룹에서 빠졌거나 계정이 꺼진 사람이 옛 값으로 통과하지 않는다
describe('저장된 주인의 이름으로 — 부를 때마다 주인을 지금 읽어 판정한다 (#1452)', () => {
  const OWNER = '6e0000000000000000000001';
  const OWNER_FIELDS = '_id isAdmin groupIds isActive approvalStatus';
  // 지금 요청을 낼 수 있는 계정 — 켜져 있고 승인됐다
  const account = (extra = {}) => ({ _id: OWNER, isAdmin: false, groupIds: ['g1'], isActive: true, approvalStatus: 'approved', ...extra });
  const judgedAs = (extra = {}) => ({ _id: OWNER, isAdmin: false, groupIds: ['g1'], ...extra });

  test('부를 때마다 주인을 읽는다 — 받은 식별자로, 판정에 쓰는 세 칸과 계정 상태 두 칸을 골라, 판보다 먼저', async () => {
    const reads = readsOwner(account());
    for (let n = 1; n <= 3; n += 1) {
      findsOne(board());
      expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).block).toBeNull();
      expect(User.findById).toHaveBeenCalledTimes(n);
      expect(Workboard.findById).toHaveBeenCalledTimes(n);
    }
    expect(reads).toEqual([{ id: OWNER, fields: OWNER_FIELDS }, { id: OWNER, fields: OWNER_FIELDS }, { id: OWNER, fields: OWNER_FIELDS }]);
    User.findById.mock.invocationCallOrder.forEach((order, index) => {
      expect(order).toBeLessThan(Workboard.findById.mock.invocationCallOrder[index]);
    });
    // 저장된 문서의 주인 칸은 ObjectId 다 — 받은 값 그대로 찾는다
    const stored = new ObjectId(OWNER);
    findsOne(board());
    await loadWorkboardForOwner(stored, ID.a, 'run');
    expect(User.findById).toHaveBeenLastCalledWith(stored);
  });

  test('두 호출 사이에 주인의 그룹 · 관리자 칸이 바뀌면 다음 답이 달라진다 — 앞서 읽은 값을 쓰지 않는다', async () => {
    readsOwner(account(), account({ groupIds: ['g9'] }), account(), account({ groupIds: [], isAdmin: true }), account({ groupIds: [] }));
    const doc = board();
    const answers = [];
    for (let n = 0; n < 5; n += 1) {
      findsOne(doc);
      answers.push(await loadWorkboardForOwner(OWNER, ID.a, 'run'));
    }
    expect(answers).toEqual([
      { workboard: doc, block: null, owner: judgedAs() },
      { workboard: null, block: 'no_access', owner: judgedAs({ groupIds: ['g9'] }) },   // 그룹에서 빠졌다
      { workboard: doc, block: null, owner: judgedAs() },                                // 다시 들어왔다
      { workboard: doc, block: null, owner: judgedAs({ groupIds: [], isAdmin: true }) }, // 관리자가 됐다
      { workboard: null, block: 'no_access', owner: judgedAs({ groupIds: [] }) },        // 관리자가 아니게 됐다
    ]);
    expect(User.findById).toHaveBeenCalledTimes(5);
  });

  test('두 호출 사이에 계정이 꺼지거나 승인이 풀리거나 지워지면 다음 답은 주인 없음이다', async () => {
    readsOwner(account(), account({ approvalStatus: 'rejected' }), account(), account({ isActive: false }), account(), null);
    const blocks = [];
    for (let n = 0; n < 6; n += 1) {
      findsOne(board());
      const { block, owner } = await loadWorkboardForOwner(OWNER, ID.a, 'run');
      blocks.push([block, owner === null ? '주인 없음' : '주인']);
    }
    expect(blocks).toEqual([
      [null, '주인'], ['no_access', '주인 없음'], [null, '주인'], ['no_access', '주인 없음'], [null, '주인'], ['no_access', '주인 없음'],
    ]);
    // 주인이 없던 세 번은 판을 읽지 않았다
    expect(Workboard.findById).toHaveBeenCalledTimes(3);
  });

  // 지금 요청을 낼 수 없는 계정 — 요청이었다면 인증에서 막혔을 계정이다. 손으로 적은 표다
  const NOT_OWNERS = [
    ['계정이 없다', null],
    ['승인을 기다리는 계정', account({ approvalStatus: 'pending' })],
    ['승인이 거절된 계정', account({ approvalStatus: 'rejected' })],
    ['꺼진 계정', account({ isActive: false })],
    ['꺼지고 승인도 기다리는 계정', account({ isActive: false, approvalStatus: 'pending' })],
    ['꺼진 관리자 계정', account({ isAdmin: true, isActive: false })],
    ['승인이 거절된 관리자 계정', account({ isAdmin: true, approvalStatus: 'rejected' })],
  ];
  test.each(NOT_OWNERS)('지금 요청을 낼 수 없는 계정은 주인이 아니다 — %s: 판을 읽지 않고 접근 없음으로 답한다', async (_name, stored) => {
    for (const use of ['reference', 'open', 'run']) {
      // 판이 없든 식별자 꼴이 틀리든 답은 같다 — 판을 읽지 않으므로 그 사정을 답하지 않는다
      for (const boardId of [ID.a, ID.gone, 'not-an-id', null]) {
        readsOwner(stored);
        findsOne(board());
        expect(await loadWorkboardForOwner(OWNER, boardId, use)).toEqual({ workboard: null, block: 'no_access', owner: null });
      }
    }
    expect(User.findById).toHaveBeenCalledTimes(12);
    expect(Workboard.findById).not.toHaveBeenCalled();
    // 같은 계정이 켜져 있고 승인돼 있으면 통과한다 — 위의 답이 "누구에게나 접근 없음"이어서가 아니다
    readsOwner(account({ isAdmin: !!(stored && stored.isAdmin) }));
    findsOne(board());
    expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).block).toBeNull();
    expect(Workboard.findById).toHaveBeenCalledTimes(1);
  });

  test('주인의 식별자가 비어 있으면 주인도 판도 읽지 않는다', async () => {
    readsOwner(account());
    for (const empty of [undefined, null, '', 0, false]) {
      findsOne(board());
      expect(await loadWorkboardForOwner(empty, ID.a, 'run')).toEqual({ workboard: null, block: 'no_access', owner: null });
    }
    expect(User.findById).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled();
  });

  test('주인이 있으면 판의 사정은 그대로 답한다 — 식별자 꼴이 틀린 판은 주인을 읽은 뒤 없는 판으로 읽는다', async () => {
    readsOwner(account());
    for (const bad of ['not-an-id', null, undefined, [ID.a], { $ne: null }]) {
      expect(await loadWorkboardForOwner(OWNER, bad, 'run')).toEqual({ workboard: null, block: 'missing', owner: judgedAs() });
    }
    expect(User.findById).toHaveBeenCalledTimes(5);
    expect(Workboard.findById).not.toHaveBeenCalled();
    findsOne(null);
    expect(await loadWorkboardForOwner(OWNER, ID.gone, 'run')).toEqual({ workboard: null, block: 'missing', owner: judgedAs() });
    expect(Workboard.findById).toHaveBeenLastCalledWith(ID.gone);
  });

  test('관리자인 주인 — 접근 그룹과 무관하게 지나지만 판 · 서버의 활성은 관리자에게도 같다', async () => {
    const owner = judgedAs({ isAdmin: true, groupIds: [] });
    // [읽힌 문서, 막힌 이유]
    const CASES = [
      [board({ allowedGroupIds: [] }), null],
      [board({ allowedGroupIds: ['g9'] }), null],
      [board({ allowedGroupIds: [], isActive: false }), 'inactive'],
      [board({ allowedGroupIds: [], serverId: server({ isActive: false }) }), 'server_inactive'],
      [board({ allowedGroupIds: [], serverId: null }), 'server_missing'],
    ];
    for (const [doc, block] of CASES) {
      readsOwner(account({ isAdmin: true, groupIds: [] }));
      findsOne(doc);
      // 접근할 수 있는 판이라 막혀도 문서는 읽힌 대로 돌아온다
      expect(await loadWorkboardForOwner(OWNER, ID.a, 'run')).toEqual({ workboard: doc, block, owner });
    }
    // 같은 판이 관리자가 아닌 주인에게는 접근 없음이다
    readsOwner(account());
    findsOne(board({ allowedGroupIds: [] }));
    expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).block).toBe('no_access');
  });

  // 워커가 꺼낸 작업을 다시 확인할 때의 읽기 그대로다 — 판의 식별자와 판정에 쓰는 칸, 서버의 식별자와 활성 칸만 읽는다
  test('그 서버의 판인가(onServer)까지 본다 — 판이 다른 서버로 옮겨졌으면 막히고, 앞의 이유가 먼저다', async () => {
    const QUEUED_READ = { fields: '_id', serverFields: '_id' };
    const judge = (doc, onServer) => { findsOne(doc); return loadWorkboardForOwner(OWNER, ID.a, 'run', { ...QUEUED_READ, onServer }); };
    readsOwner(account());
    const chain = findsOne(board());
    const passed = await loadWorkboardForOwner(OWNER, ID.a, 'run', { ...QUEUED_READ, onServer: ID.server });
    expect(chain.calls).toEqual({ select: ['_id isActive allowedGroupIds serverId'], populate: [['serverId', '_id isActive']], lean: 0 });
    // 읽힌 문서에는 고른 칸뿐이다 — 판의 이름 · 서버의 주소가 없다
    expect(passed).toEqual({
      workboard: { _id: ID.a, isActive: true, allowedGroupIds: ['g1'], serverId: { _id: ID.server, isActive: true } }, block: null, owner: judgedAs(),
    });
    expect((await judge(board(), new ObjectId(ID.server))).block).toBeNull();
    expect((await judge(board(), ID.otherServer)).block).toBe('other_server');
    expect((await judge(board({ serverId: server({ _id: ID.otherServer }) }), ID.server)).block).toBe('other_server');   // 넣은 뒤에 판의 서버를 바꿨다
    expect((await judge(board(), 'not-an-id')).block).toBe('other_server');
    // 앞의 이유가 먼저다: 꺼진 판 · 서버 없음 · 꺼진 서버는 서버가 달라도 그 이유로 답한다
    expect((await judge(board({ isActive: false }), ID.otherServer)).block).toBe('inactive');
    expect((await judge(board({ serverId: null }), ID.server)).block).toBe('server_missing');
    expect((await judge(board({ serverId: server({ _id: ID.otherServer, isActive: false }) }), ID.server)).block).toBe('server_inactive');
    readsOwner(account({ groupIds: ['g9'] }));
    expect(await judge(board(), ID.otherServer)).toEqual({ workboard: null, block: 'no_access', owner: judgedAs({ groupIds: ['g9'] }) });
    readsOwner(account({ isActive: false }));
    expect(await judge(board(), ID.otherServer)).toEqual({ workboard: null, block: 'no_access', owner: null });
  });

  test('주인이 접근할 수 없는 판의 문서는 돌려주지 않는다 — 이유와 주인 값뿐이다', async () => {
    const marked = () => board({
      name: '표식-이름', description: '표식-설명', additionalInputFields: [{ name: '표식-칸' }],
      serverId: server({ name: '표식-서버', serverUrl: 'http://comfy.invalid/표식' }),
    });
    readsOwner(account({ groupIds: ['g9'] }));
    for (const use of ['reference', 'open', 'run']) {
      findsOne(marked());
      const answer = await loadWorkboardForOwner(OWNER, ID.a, use);
      expect(answer).toEqual({ workboard: null, block: 'no_access', owner: judgedAs({ groupIds: ['g9'] }) });
      expect(JSON.stringify(answer)).not.toContain('표식');
    }
    // 같은 문서가 접근할 수 있는 주인에게는 읽힌 대로 간다
    readsOwner(account());
    const doc = marked();
    findsOne(doc);
    expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).workboard).toBe(doc);
  });

  // 같은 사용자 값이면 loadWorkboard 와 답이 같다 — 막힌 이유마다 한 줄. 기대값은 손으로 적었다 (판정 코드로 계산하지 않는다)
  const SAME = [
    // [설명, 계정의 칸, 읽힌 문서, 쓰임, 읽기 옵션, 막힌 이유]
    ['쓸 수 있다', {}, () => board(), 'run', undefined, null],
    ['없는 판 (missing)', {}, () => null, 'run', undefined, 'missing'],
    ['접근 그룹이 다르다 (no_access)', { groupIds: ['g9'] }, () => board(), 'run', undefined, 'no_access'],
    ['그룹이 없다 (no_access)', { groupIds: [] }, () => board(), 'reference', undefined, 'no_access'],
    ['꺼진 판 (inactive)', {}, () => board({ isActive: false }), 'open', undefined, 'inactive'],
    ['꺼진 판 · 적기 — 막히지 않는다', {}, () => board({ isActive: false }), 'reference', undefined, null],
    ['서버가 없다 (server_missing)', {}, () => board({ serverId: null }), 'run', undefined, 'server_missing'],
    ['서버가 꺼졌다 (server_inactive)', {}, () => board({ serverId: server({ isActive: false }) }), 'run', undefined, 'server_inactive'],
    ['다른 서버의 판 (other_server)', {}, () => board(), 'run', { onServer: ID.otherServer }, 'other_server'],
    ['고른 칸으로 읽어도 같다', {}, () => board({ isActive: false }), 'run', { fields: '_id', serverFields: '_id', lean: true }, 'inactive'],
    ['관리자 · 접근 그룹이 빈 판', { isAdmin: true, groupIds: [] }, () => board({ allowedGroupIds: [] }), 'run', undefined, null],
    ['관리자 · 꺼진 판 (inactive)', { isAdmin: true, groupIds: [] }, () => board({ isActive: false }), 'run', undefined, 'inactive'],
  ];
  test.each(SAME)('같은 사용자 값으로 한 loadWorkboard 와 답이 같다 — %s', async (_name, fields, make, use, options, expected) => {
    const user = judgedAs(fields);
    const doc = make();
    findsOne(doc);
    const direct = await loadWorkboard(user, ID.a, use, options);
    readsOwner(account(fields));
    const chain = findsOne(doc);
    const { owner, ...judged } = await loadWorkboardForOwner(OWNER, ID.a, use, options);
    expect(direct.block).toBe(expected);
    expect(judged).toEqual(direct);
    expect(owner).toEqual(user);
    // 읽는 방법도 받은 옵션 그대로 넘어간다
    expect(chain.calls.lean).toBe(options && options.lean ? 1 : 0);
  });

  test('막힌 이유의 표는 이유 여섯을 모두 지난다', () => {
    expect([...new Set(SAME.map((row) => row[5]).filter(Boolean))].sort()).toEqual([...BLOCK_REASONS].sort());
  });

  test('돌려주는 주인 값은 세 칸뿐이다 — 판정에 쓴 값이고, 계정의 다른 칸은 싣지 않는다', async () => {
    const stored = account({ nickname: '표식-이름', password: '표식-비밀', favoriteWorkboards: ['표식-즐겨찾기'], preferences: { note: '표식-설정' } });
    // 조회가 계정을 통째로 돌려줘도(고른 칸만 남기는 흉내를 지나지 않게 한다) 세 칸만 나온다
    User.findById.mockImplementation(() => ({ select: () => Promise.resolve(stored) }));
    findsOne(board());
    const answer = await loadWorkboardForOwner(OWNER, ID.a, 'run');
    expect(Object.keys(answer).sort()).toEqual(['block', 'owner', 'workboard']);
    expect(Object.keys(answer.owner).sort()).toEqual(['_id', 'groupIds', 'isAdmin']);
    expect(answer.owner).toEqual(judgedAs());
    expect(JSON.stringify(answer.owner)).not.toContain('표식');
    // 그룹 목록은 옮겨 담은 새 목록이다 — 돌려받은 쪽이 고쳐도 읽은 계정이 달라지지 않는다
    expect(answer.owner.groupIds).not.toBe(stored.groupIds);
    answer.owner.groupIds.push('g9');
    expect(stored.groupIds).toEqual(['g1']);
  });

  test('주인 값의 꼴 — 관리자 칸은 참 · 거짓이고, 그룹 칸이 없거나 null 이면 빈 목록이다', async () => {
    for (const groupIds of [undefined, null]) {
      User.findById.mockImplementation(() => ({ select: () => Promise.resolve({ _id: OWNER, isActive: true, approvalStatus: 'approved', groupIds }) }));
      findsOne(board());
      const answer = await loadWorkboardForOwner(OWNER, ID.a, 'run');
      expect(answer).toEqual({ workboard: null, block: 'no_access', owner: { _id: OWNER, isAdmin: false, groupIds: [] } });
      expect(answer.owner.isAdmin).toBe(false);
    }
  });

  test('모르는 쓰임 · 틀린 읽기 옵션은 주인을 읽기 전에 던진다 — 주인이 없는 자리에서도 드러난다', async () => {
    readsOwner(null);
    for (const ownerId of [OWNER, null]) {
      for (const use of ['view', undefined, 'constructor']) {
        await expect(loadWorkboardForOwner(ownerId, ID.a, use)).rejects.toThrow('모르는 쓰임');
      }
      await expect(loadWorkboardForOwner(ownerId, ID.a, 'run', { populate: 'serverId' })).rejects.toThrow('모르는 읽기 옵션이다');
      await expect(loadWorkboardForOwner(ownerId, ID.a, 'run', { fields: '-isActive' })).rejects.toThrow('workboardUse: fields 는');
      await expect(loadWorkboardForOwner(ownerId, ID.a, 'run', { serverFields: '' })).rejects.toThrow('workboardUse: serverFields 는');
      await expect(loadWorkboardForOwner(ownerId, ID.a, 'run', { lean: 1 })).rejects.toThrow('lean 은 참 · 거짓으로');
      await expect(loadWorkboardForOwner(ownerId, ID.a, 'run', null)).rejects.toThrow('읽기 옵션은 객체로');
    }
    expect(User.findById).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled();
  });

  test('주인으로 한 실행 판정을 지난 문서는 "실행 판정을 통과한 그 문서"다 — 막힌 문서는 아니다', async () => {
    readsOwner(account());
    const doc = board();
    findsOne(doc);
    const { workboard } = await loadWorkboardForOwner(OWNER, ID.a, 'run');
    expect(workboard).toBe(doc);
    expect(wasJudgedRunnable(workboard)).toBe(true);
    const off = board({ isActive: false });
    findsOne(off);
    expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).block).toBe('inactive');
    expect(wasJudgedRunnable(off)).toBe(false);
    // 같은 문서 객체가 접근할 수 없는 주인으로 다시 판정되면 더는 아니다
    readsOwner(account({ groupIds: ['g9'] }));
    findsOne(doc);
    expect((await loadWorkboardForOwner(OWNER, ID.a, 'run')).block).toBe('no_access');
    expect(wasJudgedRunnable(doc)).toBe(false);
  });

  // 주인은 문서로 읽는다 (lean 이 아니다) — 계정 상태 칸이 없는 옛 문서에 스키마의 기본값이 채워져, 요청의 인증이 읽는 값과 같아진다.
  // 실제 사용자 스키마로, 판정 파일이 고른 칸 그대로 읽은 문서를 넘겨 본다 (고른 칸에서 계정 상태 칸이 빠지면 기본값도 채워지지 않는다)
  describe('실제 스키마로 읽은 계정', () => {
    const RealUser = jest.requireActual('../models/User');
    const group = '6d0000000000000000000001';
    const projection = (fields) => Object.fromEntries(fields.split(' ').map((name) => [name, 1]));
    const storedAs = (raw) => (fields) => RealUser.hydrate({ _id: new ObjectId(OWNER), ...raw }, projection(fields));
    const groupBoard = (extra = {}) => board({ allowedGroupIds: [new ObjectId(group)], ...extra });

    test('활성 칸이 없는 옛 문서 — 스키마 기본값(켜짐)으로 읽혀, 승인된 계정이면 주인이다', async () => {
      const reads = readsOwner(storedAs({ approvalStatus: 'approved', groupIds: [new ObjectId(group)] }));
      const doc = groupBoard();
      findsOne(doc);
      const answer = await loadWorkboardForOwner(new ObjectId(OWNER), ID.a, 'run');
      expect(reads.map((read) => read.fields)).toEqual([OWNER_FIELDS]);
      expect({ workboard: answer.workboard, block: answer.block }).toEqual({ workboard: doc, block: null });
      // 돌려준 값은 읽은 문서가 아니라 세 칸을 옮겨 담은 값이다
      expect(Object.keys(answer.owner).sort()).toEqual(['_id', 'groupIds', 'isAdmin']);
      expect({ id: String(answer.owner._id), isAdmin: answer.owner.isAdmin, groupIds: answer.owner.groupIds.map(String) })
        .toEqual({ id: OWNER, isAdmin: false, groupIds: [group] });
    });

    test('승인 칸도 없는 옛 문서 — 스키마 기본값(승인 대기)으로 읽혀 주인이 아니다', async () => {
      readsOwner(storedAs({ groupIds: [new ObjectId(group)] }));
      findsOne(groupBoard());
      expect(await loadWorkboardForOwner(OWNER, ID.a, 'run')).toEqual({ workboard: null, block: 'no_access', owner: null });
      expect(Workboard.findById).not.toHaveBeenCalled();
    });

    test.each([
      ['꺼진 계정', { isActive: false, approvalStatus: 'approved' }],
      ['거절된 계정', { isActive: true, approvalStatus: 'rejected' }],
      ['승인을 기다리는 계정', { isActive: true, approvalStatus: 'pending' }],
    ])('%s으로 저장된 문서는 주인이 아니다', async (_name, state) => {
      readsOwner(storedAs({ ...state, groupIds: [new ObjectId(group)] }));
      findsOne(groupBoard());
      expect(await loadWorkboardForOwner(OWNER, ID.a, 'run')).toEqual({ workboard: null, block: 'no_access', owner: null });
      expect(Workboard.findById).not.toHaveBeenCalled();
    });

    test('관리자로 저장된 문서 — 그룹이 없어도 접근 그룹이 빈 판을 지난다', async () => {
      readsOwner(storedAs({ isAdmin: true, approvalStatus: 'approved' }));
      const doc = board({ allowedGroupIds: [] });
      findsOne(doc);
      const answer = await loadWorkboardForOwner(OWNER, ID.a, 'run');
      expect({ workboard: answer.workboard, block: answer.block, isAdmin: answer.owner.isAdmin, groupIds: answer.owner.groupIds }).toEqual({
        workboard: doc, block: null, isAdmin: true, groupIds: [],
      });
    });

    test('그룹이 다른 계정으로 저장된 문서 — 접근 없음이고 주인 값은 돌아온다', async () => {
      readsOwner(storedAs({ approvalStatus: 'approved', groupIds: [new ObjectId('6d0000000000000000000009')] }));
      findsOne(groupBoard());
      const answer = await loadWorkboardForOwner(OWNER, ID.a, 'run');
      expect({ workboard: answer.workboard, block: answer.block, groupIds: answer.owner.groupIds.map(String) }).toEqual({
        workboard: null, block: 'no_access', groupIds: ['6d0000000000000000000009'],
      });
    });
  });
});

// 실행하는 자리(글 모델을 부르는 함수)가 받은 문서를 쓰기 전에 본다. 문서의 내용을 판정하지 않는다 —
// 이 파일이 실행 판정으로 읽어 통과시킨 그 문서 객체인지만 안다
describe('실행 판정을 통과한 그 문서인가', () => {
  test('실행 판정으로 읽어 막히지 않은 문서다 — 하나를 읽든 여럿을 읽든', async () => {
    const doc = board();
    findsOne(doc);
    const { workboard } = await loadWorkboard(member, ID.a, 'run');
    expect(workboard).toBe(doc);
    expect(wasJudgedRunnable(workboard)).toBe(true);

    findsMany([board(), board({ _id: ID.b })]);
    const judged = await loadWorkboards(admin, [ID.a, ID.b], 'run');
    expect(judged.all.map((row) => [row.block, wasJudgedRunnable(row.workboard)])).toEqual([[null, true], [null, true]]);
  });

  test.each([
    ['꺼진 판', board({ isActive: false }), 'inactive'],
    ['서버가 꺼진 판', board({ serverId: server({ isActive: false }) }), 'server_inactive'],
    ['서버가 없는 판', board({ serverId: null }), 'server_missing'],
    ['접근할 수 없는 판', board({ allowedGroupIds: ['g9'] }), 'no_access'],
  ])('막힌 문서는 아니다 — %s', async (_name, doc, expected) => {
    // 접근할 수 없는 판은 문서가 돌아오지 않는다 — 읽힌 그 문서 객체(doc)로 묻는다
    const returned = expected === 'no_access' ? null : doc;
    findsOne(doc);
    const one = await loadWorkboard(member, ID.a, 'run');
    expect(one).toEqual({ workboard: returned, block: expected });
    expect(wasJudgedRunnable(doc)).toBe(false);
    findsMany([doc]);
    const many = await loadWorkboards(member, [ID.a], 'run');
    expect(many.of(ID.a)).toEqual({ id: ID.a, workboard: returned, block: expected });
    expect(wasJudgedRunnable(doc)).toBe(false);
  });

  test('다른 서버의 판이라 막힌 문서도 아니다', async () => {
    const doc = board();
    findsOne(doc);
    expect((await loadWorkboard(member, ID.a, 'run', { onServer: ID.otherServer })).block).toBe('other_server');
    expect(wasJudgedRunnable(doc)).toBe(false);
  });

  test('실행이 아닌 쓰임으로 읽은 문서는 아니다 — 통과했어도', async () => {
    for (const use of ['reference', 'open']) {
      const doc = board();
      findsOne(doc);
      expect((await loadWorkboard(member, ID.a, use)).block).toBeNull();
      expect(wasJudgedRunnable(doc)).toBe(false);
      const listed = board();
      findsMany([listed]);
      expect((await loadWorkboards(member, [ID.a], use)).of(ID.a).block).toBeNull();
      expect(wasJudgedRunnable(listed)).toBe(false);
    }
  });

  test('대기열 입구가 읽은 문서는 아니다 — 접근을 보지 않은 읽기다', async () => {
    const doc = board({ allowedGroupIds: [] });
    findsOne(doc);
    expect((await loadWorkboardForQueue(ID.a)).block).toBeNull();
    expect(wasJudgedRunnable(doc)).toBe(false);
  });

  test('다른 데서 읽은 문서 · 옮겨 담은 사본은 내용이 같아도 아니다', async () => {
    const doc = board();
    findsOne(doc);
    const { workboard } = await loadWorkboard(member, ID.a, 'run');
    expect(wasJudgedRunnable(workboard)).toBe(true);
    expect(wasJudgedRunnable({ ...workboard })).toBe(false);
    expect(wasJudgedRunnable(JSON.parse(JSON.stringify(workboard)))).toBe(false);
    expect(wasJudgedRunnable(board())).toBe(false);
    for (const notDoc of [null, undefined, '', ID.a, 0, true, [], {}, () => {}]) {
      expect(wasJudgedRunnable(notDoc)).toBe(false);
    }
  });

  test('같은 문서 객체가 다시 판정돼 막히면 더는 아니다 — 마지막 판정을 따른다', async () => {
    const doc = board();
    findsOne(doc);
    await loadWorkboard(member, ID.a, 'run');
    expect(wasJudgedRunnable(doc)).toBe(true);
    findsOne(doc);
    expect((await loadWorkboard(stranger, ID.a, 'run')).block).toBe('no_access');
    expect(wasJudgedRunnable(doc)).toBe(false);
    findsOne(doc);
    await loadWorkboard(member, ID.a, 'run');
    expect(wasJudgedRunnable(doc)).toBe(true);
    findsOne(doc);
    expect((await loadWorkboard(member, ID.a, 'open')).block).toBeNull();
    expect(wasJudgedRunnable(doc)).toBe(false);
  });
});

// 읽을 칸을 어떻게 고르든 판정은 같아야 한다. 이 테스트의 조회 흉내는 고른 칸만 남기므로, 읽기에서 판정에 쓰는 칸이
// 빠지면(판의 활성 · 접근 그룹 · 서버, 서버의 활성) 아래 표의 막힌 판이 통과로 읽혀 깨진다
describe('읽을 칸을 어떻게 고르든 판정은 같다', () => {
  const READS = [
    ['고르지 않음', undefined],
    ['판의 칸만', { fields: 'name' }],
    ['판 · 서버의 칸', { fields: 'name outputFormat', serverFields: 'name serverType' }],
    ['서버의 칸만', { serverFields: 'serverType' }],
    ['lean', { fields: 'name', serverFields: 'name', lean: true }],
  ];
  // [문서, 사용자, 쓰임, 판정]
  const JUDGED = [
    [() => board(), member, 'reference', null],
    [() => board(), member, 'open', null],
    [() => board(), member, 'run', null],
    [() => board({ allowedGroupIds: ['g9'] }), member, 'reference', 'no_access'],
    [() => board({ allowedGroupIds: [] }), member, 'open', 'no_access'],
    [() => board({ allowedGroupIds: ['g9'], isActive: false }), member, 'run', 'no_access'],
    [() => board({ isActive: false }), member, 'open', 'inactive'],
    [() => board({ isActive: false }), admin, 'run', 'inactive'],
    [() => board({ serverId: null }), member, 'run', 'server_missing'],
    [() => board({ serverId: server({ isActive: false }) }), member, 'run', 'server_inactive'],
    [() => board({ serverId: server({ isActive: false }) }), admin, 'run', 'server_inactive'],
  ];

  test.each(READS)('%s', async (_name, options) => {
    for (const [make, user, use, expected] of JUDGED) {
      findsOne(make());
      expect((await loadWorkboard(user, ID.a, use, options)).block).toBe(expected);
      findsMany([make()]);
      expect((await loadWorkboards(user, [ID.a], use, options)).of(ID.a).block).toBe(expected);
      // 그 서버의 판인지까지 물어도 같다 — 표의 통과하는 판은 모두 그 서버의 판이고, 앞의 이유가 먼저다
      findsOne(make());
      expect((await loadWorkboard(user, ID.a, use, { ...options, onServer: ID.server })).block).toBe(expected);
    }
  });

  test('이 테스트의 조회 흉내는 고른 칸만 남긴다 (위 표가 기대는 전제)', async () => {
    const off = board({ isActive: false, serverId: server({ isActive: false, serverUrl: 'http://comfy.invalid' }) });
    const selected = query(off);
    selected.select('name');
    expect(await selected).toEqual({ _id: ID.a, name: '판' });
    const attached = query(off);
    attached.select('name serverId').populate('serverId', 'name');
    expect(await attached).toEqual({ _id: ID.a, name: '판', serverId: { _id: ID.server, name: '서버' } });
    const whole = query(off);
    whole.populate('serverId');
    expect(await whole).toBe(off);
  });
});

describe('목록 — 같은 판정을 조회 조건으로', () => {
  // 조회 조건을 문서 하나에 대어 보는 작은 흉내. 이 파일의 조건에 나오는 꼴만 안다 (다른 꼴이 나오면 던진다)
  function matches(doc, filter) {
    return Object.entries(filter).every(([field, condition]) => {
      const value = doc[field];
      if (condition === null) return value === null || value === undefined;
      if (typeof condition !== 'object') return value === condition;
      const ops = Object.keys(condition);
      if (ops.length !== 1) throw new Error(`모르는 조건: ${JSON.stringify(condition)}`);
      if (ops[0] === '$ne') return value !== condition.$ne;
      if (ops[0] === '$in') {
        const wanted = condition.$in.map(String);
        return (Array.isArray(value) ? value : [value]).map(String).some((v) => wanted.includes(v));
      }
      throw new Error(`모르는 조건: ${ops[0]}`);
    });
  }

  const both = { _id: 'u4', isAdmin: false, groupIds: ['g1', 'g2'] };
  const USERS = { admin, member, stranger, loner, both, nobody: null };
  const DOCS = {
    open: board(),
    off: board({ _id: ID.b, isActive: false }),
    noActiveField: (() => { const doc = board({ _id: ID.c }); delete doc.isActive; return doc; })(),
    adminOnly: board({ _id: '6b0000000000000000000004', allowedGroupIds: [] }),
    otherGroup: board({ _id: '6b0000000000000000000005', allowedGroupIds: ['g2'] }),
    twoGroups: board({ _id: '6b0000000000000000000006', allowedGroupIds: ['g2', 'g1'] }),
    offOtherGroup: board({ _id: '6b0000000000000000000007', isActive: false, allowedGroupIds: ['g2'] }),
  };

  // 손으로 적은 표 — 사용자마다 열 수 있는 판
  const OPENABLE = {
    admin: ['open', 'noActiveField', 'adminOnly', 'otherGroup', 'twoGroups'],
    member: ['open', 'noActiveField', 'twoGroups'],
    stranger: [],
    loner: [],
    both: ['open', 'noActiveField', 'otherGroup', 'twoGroups'],
    nobody: [],
  };

  test.each(Object.keys(USERS))('%s — 조회 조건과 문서 하나의 판정이 같은 판을 고른다', async (who) => {
    const user = USERS[who];
    const names = Object.keys(DOCS);
    const filter = openableWorkboardFilter(user);
    const byFilter = names.filter((name) => matches(DOCS[name], filter));
    findsMany(Object.values(DOCS));
    const judged = await loadWorkboards(user, names.map((name) => DOCS[name]._id), 'open');
    const byJudgment = names.filter((name) => judged.of(DOCS[name]._id).block === null);
    expect(byFilter).toEqual(OPENABLE[who]);
    expect(byJudgment).toEqual(OPENABLE[who]);
  });

  test('조건의 꼴 — 꺼진 것만 빼고(칸이 없는 옛 문서는 남긴다), 접근 조건은 middleware/auth 의 것 그대로', () => {
    expect(openableWorkboardFilter(admin)).toEqual({ isActive: { $ne: false } });
    expect(openableWorkboardFilter(member)).toEqual({ isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    expect(openableWorkboardFilter(loner)).toEqual({ isActive: { $ne: false }, _id: null });
    expect(openableWorkboardFilter(null)).toEqual({ isActive: { $ne: false }, _id: null });
  });

  test('꺼진 판까지 싣는 목록은 관리자가 청하고, 넘겨받은 값이 true 일 때뿐이다', () => {
    expect(listedWorkboardFilter(admin, true)).toEqual({});
    expect(listedWorkboardFilter(admin, false)).toEqual({ isActive: { $ne: false } });
    for (const notTrue of [undefined, null, 'true', 1, {}]) {
      expect(listedWorkboardFilter(admin, notTrue)).toEqual({ isActive: { $ne: false } });
    }
  });

  test('관리자가 아니면 넘겨받은 값이 무엇이든 열 수 있는 판의 조건이다 — 부르는 쪽이 확인하고 왔는지에 기대지 않는다', () => {
    for (const user of [member, stranger, loner, null, undefined]) {
      for (const value of [true, false, 'true', undefined]) {
        expect(listedWorkboardFilter(user, value)).toEqual(openableWorkboardFilter(user));
      }
    }
    expect(listedWorkboardFilter(member, true)).toEqual({ isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    expect(listedWorkboardFilter(loner, true)).toEqual({ isActive: { $ne: false }, _id: null });
  });
});

describe('목록을 넓히는 요청 값', () => {
  test('넓히지 않으면 누구든 false', () => {
    for (const user of [admin, member, null]) {
      for (const raw of [undefined, null, '', 'false', false, '1', 1, 'TRUE', 'yes', ['true'], { a: 1 }]) {
        expect(inactiveIncluded(user, raw)).toBe(false);
      }
    }
  });

  test('넓히는 것은 관리자만 — 그 밖에는 조용히 좁히지 않고 거절(null)이다', () => {
    for (const raw of ['true', true]) {
      expect(inactiveIncluded(admin, raw)).toBe(true);
      expect(inactiveIncluded(member, raw)).toBeNull();
      expect(inactiveIncluded(loner, raw)).toBeNull();
      expect(inactiveIncluded(null, raw)).toBeNull();
      expect(inactiveIncluded({ _id: 'x', isAdmin: false, groupIds: ['g1'] }, raw)).toBeNull();
    }
  });
});

describe('그 서버에 열 수 있는 판이 있는가', () => {
  test('관리자는 조회 없이 된다', async () => {
    expect(await hasOpenableWorkboardOn(admin, ID.server)).toBe(true);
    expect(Workboard.exists).not.toHaveBeenCalled();
  });

  test('일반 사용자는 그 서버에 걸린, 열 수 있는 판을 찾는다', async () => {
    Workboard.exists.mockResolvedValue({ _id: ID.a });
    expect(await hasOpenableWorkboardOn(member, ID.server)).toBe(true);
    expect(Workboard.exists).toHaveBeenCalledWith({ serverId: ID.server, isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    Workboard.exists.mockResolvedValue(null);
    expect(await hasOpenableWorkboardOn(member, ID.server)).toBe(false);
  });

  test('그룹이 없는 사용자는 찾을 것이 없는 조건으로 조회한다', async () => {
    Workboard.exists.mockResolvedValue(null);
    expect(await hasOpenableWorkboardOn(loner, ID.server)).toBe(false);
    expect(Workboard.exists).toHaveBeenCalledWith({ serverId: ID.server, isActive: { $ne: false }, _id: null });
  });

  test('사용자가 없거나 서버 식별자로 읽히지 않는 값이면 조회하지 않고 아니다', async () => {
    expect(await hasOpenableWorkboardOn(null, ID.server)).toBe(false);
    for (const bad of [undefined, null, 'abc', { $ne: null }, [ID.server], { _id: [ID.server] }, '']) {
      expect(await hasOpenableWorkboardOn(member, bad)).toBe(false);
    }
    expect(Workboard.exists).not.toHaveBeenCalled();
  });

  test('서버 식별자는 어느 꼴로 받아도 소문자 글로 조회한다', async () => {
    Workboard.exists.mockResolvedValue({ _id: ID.a });
    for (const form of [ID.server.toUpperCase(), { _id: ID.server.toUpperCase() }]) {
      expect(await hasOpenableWorkboardOn(member, form)).toBe(true);
      expect(Workboard.exists).toHaveBeenLastCalledWith({ serverId: ID.server, isActive: { $ne: false }, allowedGroupIds: { $in: ['g1'] } });
    }
  });
});

describe('막힌 이유를 알리는 말', () => {
  test('이유는 여섯이고, 이유마다 응답과 한 줄 글이 있다', () => {
    expect(BLOCK_REASONS).toEqual(['missing', 'no_access', 'inactive', 'server_missing', 'server_inactive', 'other_server']);
    expect(BLOCK_REASONS.map((block) => refusalOf(block).status)).toEqual([404, 403, 403, 400, 400, 400]);
    for (const block of BLOCK_REASONS) {
      expect(refusalOf(block).message).toEqual(expect.any(String));
      expect(describeBlock(block)).not.toBe(block);
    }
  });

  test('라우트가 쓰던 상태 코드 · 문구로 덮어쓸 수 있다 — 적은 것만', () => {
    const overrides = { missing: { message: 'Workboard not found' }, inactive: { status: 400 } };
    expect(refusalOf('missing', overrides)).toEqual({ status: 404, message: 'Workboard not found' });
    expect(refusalOf('inactive', overrides)).toEqual({ status: 400, message: '비활성 작업판입니다.' });
    expect(refusalOf('no_access', overrides)).toEqual({ status: 403, message: '이 작업판에 접근할 권한이 없습니다.' });
  });

  test('모르는 이유를 응답으로 바꾸지 않는다', () => {
    expect(() => refusalOf('nope')).toThrow('모르는 이유');
    expect(() => refusalOf(null)).toThrow('모르는 이유');
    expect(() => refusalOf('constructor')).toThrow('모르는 이유');
    expect(describeBlock('nope')).toBe('nope');
  });
});

describe('실제 스키마로 — 칸을 빼고 읽은 문서가 어떻게 읽히는지', () => {
  const RealWorkboard = jest.requireActual('../models/Workboard');
  const { userHasWorkboardAccess } = require('../middleware/auth');

  test('통째로 읽은 문서는 스키마 기본값이 채워진다 (켜져 있음 · 접근 그룹 빈 목록)', () => {
    const doc = RealWorkboard.hydrate({ _id: ID.a, name: '판' });
    expect(doc.isActive).toBe(true);
    expect(Array.from(doc.allowedGroupIds)).toEqual([]);
  });

  test('접근 그룹을 빼고 읽은 문서는 그룹이 맞는 사용자에게도 "접근 없음"으로 읽힌다 — 그래서 이 파일이 칸을 더한다', () => {
    const group = '6d0000000000000000000001';
    const user = { _id: 'u', isAdmin: false, groupIds: [group] };
    const whole = RealWorkboard.hydrate({ _id: ID.a, name: '판', allowedGroupIds: [group] });
    const partial = RealWorkboard.hydrate({ _id: ID.a, name: '판' }, { name: 1 });
    expect(userHasWorkboardAccess(user, whole)).toBe(true);
    expect(partial.allowedGroupIds).toBeUndefined();
    expect(userHasWorkboardAccess(user, partial)).toBe(false);
  });

  test('활성 칸을 빼고 읽은 꺼진 판은 켜진 판으로 읽힌다 — 그래서 빼는 꼴을 받지 않는다', () => {
    const off = { _id: ID.a, name: '판', isActive: false };
    expect(RealWorkboard.hydrate(off).isActive).toBe(false);
    expect(RealWorkboard.hydrate({ _id: ID.a, name: '판' }, { name: 1 }).isActive).toBeUndefined();
  });

  // 실제 문서의 식별자는 ObjectId 다 — 글로 흉내 낸 값이 아니라 그 꼴로 판정 파일을 지나 본다
  test('ObjectId 로 든 식별자 — 판 · 서버 · 접근 그룹 모두', async () => {
    const group = '6d0000000000000000000001';
    const user = { _id: new ObjectId(), isAdmin: false, groupIds: [new ObjectId(group)] };
    const raw = () => ({ _id: new ObjectId(ID.a), name: '판', allowedGroupIds: [new ObjectId(group)], serverId: new ObjectId(ID.server) });
    for (const doc of [RealWorkboard.hydrate(raw()), raw()]) {
      findsOne(doc);
      expect((await loadWorkboard(user, new ObjectId(ID.a), 'open', { onServer: ID.server.toUpperCase() })).block).toBeNull();
      expect(Workboard.findById).toHaveBeenLastCalledWith(ID.a);
      findsOne(doc);
      expect((await loadWorkboard(user, ID.a, 'open', { onServer: new ObjectId(ID.otherServer) })).block).toBe('other_server');
      findsMany([doc]);
      const judged = await loadWorkboards(user, [new ObjectId(ID.a)], 'open');
      expect(judged.of(ID.a.toUpperCase())).toEqual({ id: ID.a, workboard: doc, block: null });
      expect(judged.of(doc)).toEqual({ id: ID.a, workboard: doc, block: null });
      expect(judged.all).toEqual([{ id: ID.a, workboard: doc, block: null }]);
    }
  });
});
