/**
 * 즐겨찾기의 규칙 (#1216 · #1431) — src/services/favorites.js
 *
 * 작업판과 프로젝트가 같은 규칙을 쓴다: 지금 볼 수 있는 것만 싣는다 · 빼기는 늘 된다 · 넣는 것은 볼 수 있는 것만이고
 * 개수 제한은 보이는 것으로 센다. 같은 표의 경우를 두 종류에 돌려, 한쪽에만 규칙이 빠지는 일이 없게 한다.
 * 접근 판정(작업판 · 프로젝트)과 작업판 판정 파일은 실물을 쓰고, 일반 사용자로 본다.
 * 모델은 메모리에 둔 문서로 흉내 낸다 — 조회는 조건에 적힌 식별자로 찾고, 갱신은 실제로 적용해 결과 상태를 본다.
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';

jest.mock('../models/User', () => ({ findById: jest.fn(), updateOne: jest.fn(), updateMany: jest.fn() }));
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn(), exists: jest.fn() }));
jest.mock('../models/Project', () => ({ find: jest.fn(), findById: jest.fn() }));

const User = require('../models/User');
const Workboard = require('../models/Workboard');
const Project = require('../models/Project');
const { listFavorites, toggleFavorite, favoriteIdsOf, forgetFavorite } = require('../services/favorites');

const hex = (n) => `6f${String(n).padStart(22, '0')}`;
const ID = { a: hex(1), b: hex(2), c: hex(3), d: hex(4), gone: hex(9) };

const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

// ── 메모리 모델 ──
let users;   // 사용자 문서들 — { _id, favoriteWorkboards, favoriteProjects }
let items;   // 종류별 문서들 — Map<Model, 문서[]>

const chain = (result) => {
  const c = { selected: [], populated: [] };
  c.select = (arg) => { c.selected.push(arg); return c; };
  c.populate = (...args) => { c.populated.push(args); return c; };
  c.lean = () => c;
  c.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return c;
};

function applyUpdate(doc, update) {
  for (const [op, spec] of Object.entries(update)) {
    for (const [field, value] of Object.entries(spec)) {
      const list = (doc[field] || []).map(String);
      if (op === '$pull') {
        const drop = value && typeof value === 'object' && Array.isArray(value.$in) ? value.$in.map(String) : [String(value)];
        doc[field] = list.filter((entry) => !drop.includes(entry));
      } else if (op === '$addToSet') {
        doc[field] = list.includes(String(value)) ? list : [...list, String(value)];
      } else {
        throw new Error(`메모리 모델: 모르는 연산 ${op}`);
      }
    }
  }
}

function modelOf(Model) {
  Model.find.mockImplementation((filter) => {
    const wanted = (filter._id.$in || []).map(String);
    return chain(items.get(Model).filter((doc) => wanted.includes(String(doc._id))));
  });
  Model.findById.mockImplementation((id) => chain(items.get(Model).find((doc) => String(doc._id) === String(id)) || null));
}

beforeEach(() => {
  jest.clearAllMocks();
  users = [{ _id: 'u1', favoriteWorkboards: [], favoriteProjects: [] }, { _id: 'a1', favoriteWorkboards: [], favoriteProjects: [] }];
  items = new Map([[Workboard, []], [Project, []]]);
  modelOf(Workboard);
  modelOf(Project);
  User.findById.mockImplementation((id) => chain(users.find((user) => user._id === id) || null));
  User.updateOne.mockImplementation(async (filter, update) => {
    const doc = users.find((user) => user._id === filter._id);
    if (doc) applyUpdate(doc, update);
    return { matchedCount: doc ? 1 : 0 };
  });
  User.updateMany.mockImplementation(async (filter, update) => {
    const [[field, value]] = Object.entries(filter);
    const matched = users.filter((user) => (user[field] || []).map(String).includes(String(value)));
    matched.forEach((doc) => applyUpdate(doc, update));
    return { matchedCount: matched.length };
  });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

// 종류마다: 저장하는 칸 · 개수 제한 · 볼 수 있는 문서 · 볼 수 없는 문서들
const KINDS = [
  {
    kind: 'workboard', field: 'favoriteWorkboards', max: 12, Model: Workboard,
    visible: (id) => ({ _id: id, name: `판 ${id.slice(-2)}`, isActive: true, allowedGroupIds: ['g1'] }),
    hidden: [
      ['접근 그룹이 바뀐 판', (id) => ({ _id: id, isActive: true, allowedGroupIds: ['g9'] })],
      ['꺼진 판', (id) => ({ _id: id, isActive: false, allowedGroupIds: ['g1'] })],
      ['접근 그룹이 빈 판', (id) => ({ _id: id, isActive: true, allowedGroupIds: [] })],
    ],
  },
  {
    kind: 'project', field: 'favoriteProjects', max: 3, Model: Project,
    visible: (id) => ({ _id: id, name: `프로젝트 ${id.slice(-2)}`, userId: 'u1', isPublic: false, allowedGroupIds: [] }),
    hidden: [
      ['공유가 거둬진 프로젝트', (id) => ({ _id: id, userId: 'u2', isPublic: false, allowedGroupIds: ['g9'] })],
      ['남의 개인 프로젝트', (id) => ({ _id: id, userId: 'u2', isPublic: false, allowedGroupIds: [] })],
    ],
  },
];

describe.each(KINDS)('즐겨찾기 — $kind', ({ kind, field, max, Model, visible, hidden }) => {
  const me = () => users.find((user) => user._id === 'u1');
  const save = (...ids) => { me()[field] = ids; };
  const put = (...docs) => { items.get(Model).push(...docs); };
  const stored = () => me()[field].map(String);
  const noItemRead = () => {
    expect(Model.find).not.toHaveBeenCalled();
    expect(Model.findById).not.toHaveBeenCalled();
  };
  const noWrite = () => {
    expect(User.updateOne).not.toHaveBeenCalled();
    expect(User.updateMany).not.toHaveBeenCalled();
  };

  describe('목록', () => {
    test('저장한 것이 없으면 문서를 찾지 않는다', async () => {
      expect(await listFavorites(member, kind)).toEqual({ items: [], ids: [] });
      noItemRead();
      noWrite();
    });

    test('사용자 문서가 없으면 빈 목록', async () => {
      expect(await listFavorites({ _id: 'nobody', isAdmin: false, groupIds: ['g1'] }, kind)).toEqual({ items: [], ids: [] });
      noItemRead();
    });

    test('저장한 순서대로 싣는다', async () => {
      save(ID.c, ID.a, ID.b);
      put(visible(ID.a), visible(ID.b), visible(ID.c));
      const { items: listed, ids } = await listFavorites(member, kind);
      expect(ids).toEqual([ID.c, ID.a, ID.b]);
      expect(listed.map((doc) => doc._id)).toEqual([ID.c, ID.a, ID.b]);
      noWrite();
    });

    test.each(hidden)('%s 은 싣지 않고, 저장 목록에는 남겨 둔다 — 다시 볼 수 있게 되면 돌아온다', async (_name, hide) => {
      save(ID.a, ID.b, ID.c);
      put(visible(ID.a), hide(ID.b), visible(ID.c));
      expect((await listFavorites(member, kind)).ids).toEqual([ID.a, ID.c]);
      expect(stored()).toEqual([ID.a, ID.b, ID.c]);
      noWrite();

      // 다시 볼 수 있게 됐다
      items.get(Model).splice(1, 1, visible(ID.b));
      expect((await listFavorites(member, kind)).ids).toEqual([ID.a, ID.b, ID.c]);
    });

    test('지워진 것은 저장 목록에서도 뺀다 — 볼 수 없는 것은 그대로 둔다', async () => {
      save(ID.a, ID.gone, ID.b);
      put(visible(ID.a), hidden[0][1](ID.b));
      expect((await listFavorites(member, kind)).ids).toEqual([ID.a]);
      expect(User.updateOne).toHaveBeenCalledTimes(1);
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $pull: { [field]: { $in: [ID.gone] } } });
      expect(stored()).toEqual([ID.a, ID.b]);
    });

    test('남의 저장 목록을 읽지도 고치지도 않는다', async () => {
      save(ID.a);
      users.find((user) => user._id === 'a1')[field] = [ID.b, ID.gone];
      put(visible(ID.a), visible(ID.b));
      expect((await listFavorites(member, kind)).ids).toEqual([ID.a]);
      expect(users.find((user) => user._id === 'a1')[field]).toEqual([ID.b, ID.gone]);
      // 읽은 사용자 문서는 요청한 사람의 것 하나다. 남의 목록에 든 것(ID.b)은 문서로도 찾지 않는다
      expect(User.findById.mock.calls).toEqual([['u1']]);
      expect(Model.find.mock.calls).toEqual([[{ _id: { $in: [ID.a] } }]]);
      noWrite();
    });
  });

  describe('빼기 — 늘 된다', () => {
    test.each([
      ['볼 수 있는 것', (id) => put(visible(id))],
      ...hidden.map(([name, hide]) => [name, (id) => put(hide(id))]),
      ['지워진 것', () => {}],
    ])('%s 을 뺀다 — 판정하지 않는다 (문서를 찾지 않는다)', async (_name, arrange) => {
      save(ID.a, ID.b);
      arrange(ID.a);
      expect(await toggleFavorite(member, kind, ID.a)).toEqual({ outcome: 'removed', favoriteCount: 1 });
      expect(stored()).toEqual([ID.b]);
      expect(User.updateOne).toHaveBeenCalledTimes(1);
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $pull: { [field]: ID.a } });
      noItemRead();
    });

    test('대문자로 적은 식별자도 저장된 것으로 알아본다 — 넣기로 읽지 않는다', async () => {
      const upper = `6F${ID.a.slice(2)}`;
      save(ID.a);
      put(visible(ID.a));
      expect(await toggleFavorite(member, kind, upper)).toEqual({ outcome: 'removed', favoriteCount: 0 });
      expect(stored()).toEqual([]);
    });
  });

  describe('넣기 — 볼 수 있는 것만', () => {
    test('볼 수 있는 것을 넣는다 — 한 번의 갱신으로', async () => {
      save(ID.b);
      put(visible(ID.a), visible(ID.b));
      expect(await toggleFavorite(member, kind, ID.a)).toEqual({ outcome: 'added', favoriteCount: 2 });
      expect(stored()).toEqual([ID.b, ID.a]);
      expect(User.updateOne).toHaveBeenCalledTimes(1);
      expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $addToSet: { [field]: ID.a } });
    });

    test.each([['없는 것', null], ...hidden])('%s 은 넣지 않는다 — 없는 것과 볼 수 없는 것을 가르지 않는다', async (_name, hide) => {
      if (hide) put(hide(ID.a));
      expect(await toggleFavorite(member, kind, ID.a)).toEqual({ outcome: 'not_found' });
      expect(stored()).toEqual([]);
      noWrite();
    });

    test('식별자 꼴이 아닌 값은 아무것도 읽지 않고 거절한다', async () => {
      for (const bad of ['abc', 'abcdefghijkl', '', undefined, null, 7, [ID.a], { $ne: null }, { _id: ID.a }, `${ID.a}0`]) {
        expect(await toggleFavorite(member, kind, bad)).toEqual({ outcome: 'not_found' });
      }
      expect(User.findById).not.toHaveBeenCalled();
      noItemRead();
      noWrite();
    });

    test('사용자 문서가 없으면 넣지 않는다', async () => {
      put(visible(ID.a));
      expect(await toggleFavorite({ _id: 'nobody', isAdmin: false, groupIds: ['g1'] }, kind, ID.a)).toEqual({ outcome: 'no_user' });
      noItemRead();
      noWrite();
    });
  });

  describe(`개수 제한 (${max}개) — 지금 보이는 것으로 센다`, () => {
    const full = Array.from({ length: max }, (_, i) => hex(100 + i));

    test('보이는 것이 다 찼으면 넣지 않는다', async () => {
      save(...full);
      put(...full.map(visible), visible(ID.a));
      expect(await toggleFavorite(member, kind, ID.a)).toEqual({ outcome: 'full', max });
      expect(stored()).toEqual(full);
      noWrite();
    });

    test.each(hidden)('저장된 것 중 하나가 %s 이면 칸을 차지하지 않는다', async (_name, hide) => {
      save(...full);
      put(hide(full[0]), ...full.slice(1).map(visible), visible(ID.a));
      expect(await toggleFavorite(member, kind, ID.a)).toEqual({ outcome: 'added', favoriteCount: max + 1 });
      expect(stored()).toEqual([...full, ID.a]);
    });

    test('저장된 것 중 하나가 지워졌으면 칸을 차지하지 않는다', async () => {
      save(...full);
      put(...full.slice(1).map(visible), visible(ID.a));
      expect((await toggleFavorite(member, kind, ID.a)).outcome).toBe('added');
    });

    test('다 차 있어도 빼기는 된다', async () => {
      save(...full);
      put(...full.map(visible));
      expect(await toggleFavorite(member, kind, full[0])).toEqual({ outcome: 'removed', favoriteCount: max - 1 });
    });

    test('칸이 남아 있으면 저장된 것을 세러 가지 않는다', async () => {
      save(...full.slice(1));
      put(...full.slice(1).map(visible), visible(ID.a));
      expect((await toggleFavorite(member, kind, ID.a)).outcome).toBe('added');
      expect(Model.find).not.toHaveBeenCalled();
    });
  });

  test('저장된 식별자 — 별 표시에 쓴다. 볼 수 있는지는 가리지 않는다', async () => {
    save(ID.a, ID.b);
    put(visible(ID.a), hidden[0][1](ID.b));
    expect(await favoriteIdsOf(member, kind)).toEqual([ID.a, ID.b]);
    expect(await favoriteIdsOf({ _id: 'nobody' }, kind)).toEqual([]);
    noItemRead();
  });

  test('그것이 지워질 때 — 모든 사용자의 저장 목록에서 뺀다. 다른 것은 남는다', async () => {
    save(ID.a, ID.b);
    users.find((user) => user._id === 'a1')[field] = [ID.b, ID.a];
    await forgetFavorite(kind, ID.a);
    expect(User.updateMany).toHaveBeenCalledWith({ [field]: ID.a }, { $pull: { [field]: ID.a } });
    expect(users.map((user) => user[field].map(String))).toEqual([[ID.b], [ID.b]]);
    // 다른 종류의 칸은 건드리지 않는다
    const other = field === 'favoriteWorkboards' ? 'favoriteProjects' : 'favoriteWorkboards';
    expect(users.map((user) => user[other])).toEqual([[], []]);
  });
});

// 저장 목록에서 빼는 것은 되돌릴 수 없다 — 권한이 돌아와도 즐겨찾기는 돌아오지 않는다. 그래서 "지워졌다"는 판정의 이유로만
// 읽는다 (#1437): 작업판 판정은 접근할 수 없는 판의 문서를 내주지 않으므로, 문서가 없다는 것만으로는 지워진 판이 아니다
describe('작업판: 저장 목록에서 빼는 것은 지워진 판뿐이다', () => {
  const gone2 = hex(8);
  const off = hex(5);
  const adminOnly = hex(6);
  const boards = () => [
    { _id: ID.a, name: '보이는 판', isActive: true, allowedGroupIds: ['g1'] },
    { _id: ID.b, name: '접근 그룹이 바뀐 판', isActive: true, allowedGroupIds: ['g9'] },
    { _id: off, name: '꺼진 판', isActive: false, allowedGroupIds: ['g1'] },
    { _id: adminOnly, name: '관리자만 보는 판', isActive: true, allowedGroupIds: [] },
    { _id: ID.c, name: '접근할 수 없고 꺼진 판', isActive: false, allowedGroupIds: ['g9'] },
  ];
  const everything = [ID.a, ID.gone, ID.b, off, adminOnly, gone2, ID.c];
  const kept = [ID.a, ID.b, off, adminOnly, ID.c];
  const storedOf = (id) => users.find((user) => user._id === id).favoriteWorkboards.map(String);

  test('지워진 판만 빼고, 볼 수 없는 판은 이유가 무엇이든 남긴다 — 저장한 순서도 그대로다', async () => {
    users[0].favoriteWorkboards = [...everything];
    items.get(Workboard).push(...boards());
    expect((await listFavorites(member, 'workboard')).ids).toEqual([ID.a]);
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $pull: { favoriteWorkboards: { $in: [ID.gone, gone2] } } });
    expect(storedOf('u1')).toEqual(kept);
    // 다시 읽어도 더 빠지지 않는다
    expect((await listFavorites(member, 'workboard')).ids).toEqual([ID.a]);
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    expect(storedOf('u1')).toEqual(kept);
  });

  test.each([
    ['그룹이 없는 사용자', { _id: 'u1', isAdmin: false, groupIds: [] }],
    ['그룹 칸이 없는 사용자', { _id: 'u1', isAdmin: false }],
    ['그룹이 전부 다른 사용자', { _id: 'u1', isAdmin: false, groupIds: ['g7'] }],
  ])('%s — 아무 판도 보이지 않아도 저장 목록은 그대로다', async (_name, user) => {
    users[0].favoriteWorkboards = [...kept];
    items.get(Workboard).push(...boards());
    expect(await listFavorites(user, 'workboard')).toEqual({ items: [], ids: [] });
    expect(storedOf('u1')).toEqual(kept);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test('권한이 돌아오면 그대로 돌아온다 — 볼 수 없던 동안 빠지지 않았다', async () => {
    users[0].favoriteWorkboards = [ID.b, ID.a];
    items.get(Workboard).push(...boards());
    expect((await listFavorites(member, 'workboard')).ids).toEqual([ID.a]);
    expect((await listFavorites({ ...member, groupIds: ['g1', 'g9'] }, 'workboard')).ids).toEqual([ID.b, ID.a]);
    expect(User.updateOne).not.toHaveBeenCalled();
  });

  test('볼 수 없는 판의 문서는 목록에 실리지 않는다 — 실리는 것은 볼 수 있는 판의 문서뿐이다', async () => {
    users[0].favoriteWorkboards = [...kept];
    items.get(Workboard).push(...boards());
    const { items: listed } = await listFavorites(member, 'workboard', { fields: 'name' });
    expect(listed.map((doc) => doc.name)).toEqual(['보이는 판']);
  });

  test('넣을 때 칸을 세는 길은 저장 목록을 고치지 않는다 — 볼 수 없는 판 · 지워진 판이 섞여 있어도', async () => {
    const filler = Array.from({ length: 12 - everything.length }, (_, i) => hex(200 + i));
    const full = [...everything, ...filler];
    users[0].favoriteWorkboards = [...full];
    items.get(Workboard).push(...boards(), ...filler.map((id) => ({ _id: id, isActive: true, allowedGroupIds: ['g1'] })), { _id: ID.d, isActive: true, allowedGroupIds: ['g1'] });
    expect(await toggleFavorite(member, 'workboard', ID.d)).toEqual({ outcome: 'added', favoriteCount: 13 });
    // 넣은 것 하나만 늘었다 — 빠진 것이 없다
    expect(storedOf('u1')).toEqual([...full, ID.d]);
    expect(User.updateOne).toHaveBeenCalledTimes(1);
    expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $addToSet: { favoriteWorkboards: ID.d } });
  });

  test('판을 읽다 실패하면 아무것도 빼지 않는다', async () => {
    users[0].favoriteWorkboards = [...everything];
    Workboard.find.mockImplementation(() => chain(Promise.reject(new Error('조회 실패'))));
    await expect(listFavorites(member, 'workboard')).rejects.toThrow('조회 실패');
    expect(User.updateOne).not.toHaveBeenCalled();
    expect(storedOf('u1')).toEqual(everything);
  });

  test('남의 저장 목록은 건드리지 않는다 — 같은 지워진 판이 들어 있어도', async () => {
    users[0].favoriteWorkboards = [ID.a, ID.gone];
    users[1].favoriteWorkboards = [ID.gone, ID.b];
    items.get(Workboard).push(...boards());
    await listFavorites(member, 'workboard');
    expect(storedOf('u1')).toEqual([ID.a]);
    expect(storedOf('a1')).toEqual([ID.gone, ID.b]);
  });
});

describe('종류마다 다른 것 — 볼 수 있는가의 판정', () => {
  test('작업판: 관리자는 접근 그룹과 무관하게 보지만, 꺼진 판은 관리자에게도 싣지 않는다', async () => {
    users.find((user) => user._id === 'a1').favoriteWorkboards = [ID.a, ID.b, ID.c];
    items.get(Workboard).push(
      { _id: ID.a, isActive: true, allowedGroupIds: ['g9'] },
      { _id: ID.b, isActive: false, allowedGroupIds: ['g1'] },
      { _id: ID.c, isActive: true, allowedGroupIds: [] },
    );
    expect((await listFavorites(admin, 'workboard')).ids).toEqual([ID.a, ID.c]);
    expect(await toggleFavorite(admin, 'workboard', ID.b)).toEqual({ outcome: 'removed', favoriteCount: 2 });
    expect(await toggleFavorite(admin, 'workboard', ID.b)).toEqual({ outcome: 'not_found' });
  });

  test('작업판: 목록에 실을 칸을 받아 읽고, 판정에 쓰는 칸은 늘 읽는다', async () => {
    users[0].favoriteWorkboards = [ID.a];
    items.get(Workboard).push({ _id: ID.a, isActive: true, allowedGroupIds: ['g1'] });
    await listFavorites(member, 'workboard', { fields: 'name', serverFields: 'name serverType' });
    const query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([['serverId', 'name serverType']]);
  });

  test('작업판: 넣을 때 · 셀 때는 판정에 쓰는 칸만 읽는다', async () => {
    // 저장된 것이 제한만큼 있어야 세러 간다 — 하나는 꺼진 판이라 칸이 남는다
    const full = Array.from({ length: 12 }, (_, i) => hex(100 + i));
    users[0].favoriteWorkboards = full;
    items.get(Workboard).push(
      { _id: ID.a, isActive: true, allowedGroupIds: ['g1'] },
      { _id: full[0], isActive: false, allowedGroupIds: ['g1'] },
      ...full.slice(1).map((id) => ({ _id: id, isActive: true, allowedGroupIds: ['g1'] })),
    );
    expect((await toggleFavorite(member, 'workboard', ID.a)).outcome).toBe('added');
    // 넣어도 되는지 볼 때
    expect(Workboard.findById).toHaveBeenCalledTimes(1);
    expect(Workboard.findById.mock.results[0].value.selected).toEqual(['isActive allowedGroupIds serverId']);
    expect(Workboard.findById.mock.results[0].value.populated).toEqual([]);
    // 셀 때
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find.mock.results[0].value.selected).toEqual(['isActive allowedGroupIds serverId']);
    expect(Workboard.find.mock.results[0].value.populated).toEqual([]);
  });

  test('프로젝트: 내 것 · 공개된 것 · 내 그룹에 공유된 것이 보인다. 관리자는 전부 본다', async () => {
    const docs = [
      { _id: ID.a, userId: 'u1', isPublic: false, allowedGroupIds: [] },
      { _id: ID.b, userId: 'u2', isPublic: true, allowedGroupIds: [] },
      { _id: ID.c, userId: 'u2', isPublic: false, allowedGroupIds: ['g1'] },
      { _id: ID.d, userId: 'u2', isPublic: false, allowedGroupIds: [] },
    ];
    items.get(Project).push(...docs);
    users[0].favoriteProjects = [ID.a, ID.b, ID.c, ID.d];
    users[1].favoriteProjects = [ID.a, ID.b, ID.c, ID.d];
    expect((await listFavorites(member, 'project')).ids).toEqual([ID.a, ID.b, ID.c]);
    expect((await listFavorites(admin, 'project')).ids).toEqual([ID.a, ID.b, ID.c, ID.d]);
  });

  test('프로젝트: 목록은 문서를 통째로 읽어 태그의 이름 · 색을 붙이고, 넣을 때 · 셀 때는 판정에 쓰는 칸만 읽는다', async () => {
    items.get(Project).push({ _id: ID.a, userId: 'u1' }, { _id: ID.b, userId: 'u1' }, { _id: ID.c, userId: 'u1' }, { _id: ID.d, userId: 'u1' });
    users[0].favoriteProjects = [ID.a, ID.b, ID.c];
    await listFavorites(member, 'project', { listed: true });
    expect(Project.find.mock.results[0].value.selected).toEqual([]);
    expect(Project.find.mock.results[0].value.populated).toEqual([['tagId', 'name color']]);

    await toggleFavorite(member, 'project', ID.d);
    expect(Project.findById.mock.results[0].value.selected).toEqual(['userId isPublic allowedGroupIds']);
    expect(Project.find.mock.results[1].value.selected).toEqual(['userId isPublic allowedGroupIds']);
    expect(Project.find.mock.results[1].value.populated).toEqual([]);
  });
});

test('모르는 종류는 받지 않는다', async () => {
  await expect(listFavorites(member, 'sequence')).rejects.toThrow(/모르는 종류/);
  await expect(toggleFavorite(member, 'constructor', ID.a)).rejects.toThrow(/모르는 종류/);
  await expect(forgetFavorite('toString', ID.a)).rejects.toThrow(/모르는 종류/);
  expect(User.updateMany).not.toHaveBeenCalled();
});
