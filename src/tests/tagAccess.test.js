/**
 * 요청으로 받은 태그 식별자를 푸는 규칙 (#1428) — src/services/tagAccess.js.
 *
 * 달 수 있는 태그는 "그 문서 주인의 태그 + 주인이 읽을 수 있는 프로젝트의 태그"다. 태그 · 프로젝트 · 사용자 모델은 조회 조건을
 * 평가하는 메모리 모델(setup/memoryModel)이고, 프로젝트를 읽을 수 있는지는 실제 규칙(buildProjectAccessFilter)이 정한다 —
 * "어떤 조건을 만들었나"가 아니라 "그 조건으로 어느 태그가 남는가"를 본다. 실제 Mongo 의 조건 평가는 알파의 DB 로 따로 확인한다.
 */
const mongoose = require('mongoose');

jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));

const Tag = require('../models/Tag');
const Project = require('../models/Project');
const User = require('../models/User');
const {
  usableTagIds, usableTagIdsForUserId, resolveTagChange, resolveTagChangeForUserId, TagShapeError,
} = require('../services/tagAccess');

const hex = (pair) => pair.repeat(12);
const ME = hex('a1');
const OWNER = hex('b2');        // 프로젝트를 가진 다른 사용자
const STRANGER = hex('c3');     // 아무 관계 없는 사용자
const ADMIN = hex('d4');
const GROUP_MINE = hex('e5');
const GROUP_OTHER = hex('e6');

// 식별자마다 16진 글자(a–f)가 들어 있다 — 대문자로 바꾸면 다른 글자가 되어야 대소문자 처리를 볼 수 있다
const T = {
  mine: hex('0a'),              // 내 태그
  mineToo: hex('0b'),
  strangers: hex('0c'),         // 남의 개인 태그
  publicProject: hex('0d'),     // 공개 프로젝트의 태그 (주인은 OWNER)
  sharedProject: hex('0e'),     // 내 그룹에 공유된 프로젝트의 태그
  otherGroupProject: hex('0f'), // 다른 그룹에만 공유된 프로젝트의 태그
  privateProject: hex('1a'),    // 공유하지 않은 프로젝트의 태그
  adminsOwn: hex('1b'),         // 관리자의 개인 태그
  missing: hex('1c'),           // 없는 태그
};

const me = () => ({ _id: ME, isAdmin: false, groupIds: [GROUP_MINE] });
const admin = () => ({ _id: ADMIN, isAdmin: true, groupIds: [] });

let logSpy;
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  Tag.docs = [
    { _id: T.mine, userId: ME, name: 'mine' },
    { _id: T.mineToo, userId: ME, name: 'mine-too' },
    { _id: T.strangers, userId: STRANGER, name: 'strangers' },
    { _id: T.publicProject, userId: OWNER, name: 'public-project', isProjectTag: true },
    { _id: T.sharedProject, userId: OWNER, name: 'shared-project', isProjectTag: true },
    { _id: T.otherGroupProject, userId: OWNER, name: 'other-group-project', isProjectTag: true },
    { _id: T.privateProject, userId: OWNER, name: 'private-project', isProjectTag: true },
    { _id: T.adminsOwn, userId: ADMIN, name: 'admins-own' },
  ];
  Project.docs = [
    { _id: hex('f1'), userId: OWNER, tagId: T.publicProject, isPublic: true, allowedGroupIds: [] },
    { _id: hex('f2'), userId: OWNER, tagId: T.sharedProject, isPublic: false, allowedGroupIds: [GROUP_MINE] },
    { _id: hex('f3'), userId: OWNER, tagId: T.otherGroupProject, isPublic: false, allowedGroupIds: [GROUP_OTHER] },
    { _id: hex('f4'), userId: OWNER, tagId: T.privateProject, isPublic: false, allowedGroupIds: [] },
  ];
  User.docs = [
    { _id: ME, isAdmin: false, groupIds: [GROUP_MINE] },
    { _id: OWNER, isAdmin: false, groupIds: [] },
    { _id: STRANGER, isAdmin: false, groupIds: [] },
    { _id: ADMIN, isAdmin: true, groupIds: [] },
  ];
});
afterEach(() => jest.restoreAllMocks());

describe('usableTagIds — 내 태그와, 내가 읽을 수 있는 프로젝트의 태그만 남는다', () => {
  test.each([
    ['내 태그', T.mine, true],
    ['남의 개인 태그', T.strangers, false],
    ['공개 프로젝트의 태그', T.publicProject, true],
    ['내 그룹에 공유된 프로젝트의 태그', T.sharedProject, true],
    ['다른 그룹에만 공유된 프로젝트의 태그', T.otherGroupProject, false],
    ['공유하지 않은 프로젝트의 태그', T.privateProject, false],
    ['관리자의 개인 태그', T.adminsOwn, false],
    ['없는 태그', T.missing, false],
  ])('%s', async (name, tagId, usable) => {
    expect(await usableTagIds(me(), [tagId], 'test')).toEqual(usable ? [tagId] : []);
  });

  test('섞어 보내면 달 수 있는 것만, 보낸 순서대로 남는다', async () => {
    const asked = [T.strangers, T.sharedProject, T.privateProject, T.mine, T.missing, T.publicProject, T.otherGroupProject, T.mineToo];
    expect(await usableTagIds(me(), asked, 'test')).toEqual([T.sharedProject, T.mine, T.publicProject, T.mineToo]);
  });

  test('프로젝트 주인은 자기 프로젝트의 태그를 전부 단다 — 공유 여부와 무관하다', async () => {
    const owner = { _id: OWNER, isAdmin: false, groupIds: [] };
    const asked = [T.publicProject, T.sharedProject, T.otherGroupProject, T.privateProject, T.mine];
    expect(await usableTagIds(owner, asked, 'test')).toEqual([T.publicProject, T.sharedProject, T.otherGroupProject, T.privateProject]);
  });

  test('관리자는 어느 프로젝트의 태그든 달지만(프로젝트를 다 읽는다), 남의 개인 태그는 달지 못한다', async () => {
    const asked = [T.privateProject, T.otherGroupProject, T.mine, T.strangers, T.adminsOwn];
    expect(await usableTagIds(admin(), asked, 'test')).toEqual([T.privateProject, T.otherGroupProject, T.adminsOwn]);
  });

  test('공유가 풀리면 그 프로젝트의 태그를 새로 달 수 없다', async () => {
    expect(await usableTagIds(me(), [T.sharedProject], 'test')).toEqual([T.sharedProject]);
    Project.docs.find((project) => project.tagId === T.sharedProject).allowedGroupIds = [];
    expect(await usableTagIds(me(), [T.sharedProject], 'test')).toEqual([]);
  });

  test('프로젝트가 지워져 태그만 남았으면 주인만 단다', async () => {
    Project.docs = Project.docs.filter((project) => project.tagId !== T.publicProject);
    expect(await usableTagIds(me(), [T.publicProject], 'test')).toEqual([]);
    expect(await usableTagIds({ _id: OWNER, groupIds: [] }, [T.publicProject], 'test')).toEqual([T.publicProject]);
  });

  test('사용자가 없으면 아무것도 달 수 없다', async () => {
    for (const nobody of [null, undefined, {}]) expect(await usableTagIds(nobody, [T.mine, T.publicProject], 'test')).toEqual([]);
  });

  describe('받는 꼴', () => {
    test('견주는 식별자는 대문자로 바꾸면 다른 글자가 된다', () => {
      for (const id of Object.values(T)) expect(id.toUpperCase()).not.toBe(id);
    });

    test('ObjectId · 대문자 · 태그 문서({ _id, name })로 와도 같은 태그다 — 소문자 글자로 돌려준다', async () => {
      const asked = [new mongoose.Types.ObjectId(T.mine), T.mineToo.toUpperCase(), { _id: T.sharedProject.toUpperCase(), name: 'x', color: '#000' }, { _id: new mongoose.Types.ObjectId(T.publicProject) }];
      expect(await usableTagIds(me(), asked, 'test')).toEqual([T.mine, T.mineToo, T.sharedProject, T.publicProject]);
    });

    // 스키마가 태그 칸에 저장할 수 있는 원소는 식별자와 빈 값이다 (tagStoredShape.test.js) — 저장된 목록을 그대로 다시 보내는 길이 있다
    test('목록 안의 빈 원소(null · undefined)는 없는 것으로 읽는다 — 나머지는 그대로 푼다', async () => {
      expect(await usableTagIds(me(), [null, T.mine, undefined, T.strangers, null, T.mineToo], 'test')).toEqual([T.mine, T.mineToo]);
      expect(Tag.find.mock.calls.map((call) => call[0])).toEqual([{ _id: { $in: [T.mine, T.strangers, T.mineToo] } }]);
    });

    test('빈 원소뿐인 목록은 태그 없음이다 — 조회도 하지 않는다', async () => {
      for (const empty of [[null], [undefined], [null, undefined, null]]) expect(await usableTagIds(me(), empty, 'test')).toEqual([]);
      expect(Tag.find).not.toHaveBeenCalled();
    });

    test('같은 태그를 여러 번 보내도 한 번만 남는다', async () => {
      expect(await usableTagIds(me(), [T.mine, T.mine.toUpperCase(), { _id: T.mine }, T.mineToo], 'test')).toEqual([T.mine, T.mineToo]);
    });

    test.each([
      ['undefined', undefined], ['null', null], ['빈 글', ''], ['글', T.mine], ['쉼표로 이은 글', `${T.mine},${T.mineToo}`],
      ['숫자', 7], ['객체', { 0: T.mine, length: 1 }], ['태그 문서 하나', { _id: T.mine }], ['빈 목록', []],
    ])('목록이 아닌 값(%s)은 태그 없음이다 — 조회도 하지 않는다', async (name, value) => {
      expect(await usableTagIds(me(), value, 'test')).toEqual([]);
      expect(Tag.find).not.toHaveBeenCalled();
      expect(Project.find).not.toHaveBeenCalled();
    });

    test.each([
      ['식별자가 아닌 글', 'not-an-id'], ['12글자 글', 'abcdefghijkl'], ['23글자', T.mine.slice(1)], ['25글자', `${T.mine}0`],
      ['16진수가 아닌 24글자', 'z'.repeat(24)], ['숫자', 12345], ["글자 'null'", 'null'], ['빈 글', ''],
      ['빈 객체', {}], ['_id 가 식별자가 아닌 문서', { _id: 'nope' }], ['_id 가 객체인 문서', { _id: { $ne: null } }],
      ['조건 객체', { $in: [T.strangers] }], ['목록 속 목록', [T.mine]], ['참', true],
    ])('목록 안에 %s 이 섞여 있으면 받지 않는다 — 나머지만 달고 넘어가지 않는다', async (name, bad) => {
      await expect(usableTagIds(me(), [T.mine, bad, T.mineToo], 'test')).rejects.toBeInstanceOf(TagShapeError);
      await expect(usableTagIds(me(), [bad], 'test')).rejects.toMatchObject({ status: 400, message: '태그 값의 형식이 올바르지 않습니다' });
      expect(Tag.find).not.toHaveBeenCalled();
    });
  });

  describe('로그 — 0 일 때도 남긴다', () => {
    const lines = () => logSpy.mock.calls.map((call) => call[0]).filter((line) => line.startsWith('[tagAccess]'));

    test('물은 수 · 달 수 있는 수 · 걸러진 수와 걸러진 식별자', async () => {
      await usableTagIds(me(), [T.mine, T.strangers, T.missing], 'image upload');
      expect(lines()).toEqual([`[tagAccess] image upload: asked=3 usable=1 dropped=2 droppedIds=${T.strangers},${T.missing}`]);
    });

    test('걸러진 것이 없어도 한 줄', async () => {
      await usableTagIds(me(), [T.mine], 'video tags');
      expect(lines()).toEqual(['[tagAccess] video tags: asked=1 usable=1 dropped=0 droppedIds=']);
    });

    test('걸러진 식별자는 열 개까지만 적는다 (개수는 전부)', async () => {
      const many = Array.from({ length: 14 }, (_, i) => i.toString(16).padStart(2, '0').repeat(12).replace(/^../, '7f'));
      await usableTagIds(me(), many, 'test');
      const [line] = lines();
      expect(line).toContain('asked=14 usable=0 dropped=14');
      expect(line.split('droppedIds=')[1].split(',').filter(Boolean).length).toBeLessThanOrEqual(10);
    });
  });
});

describe('usableTagIdsForUserId — 주인의 식별자만 아는 자리 (대기열 입구 · 워커)', () => {
  test('그 사용자를 읽어 같은 규칙으로 푼다 — 그룹 공유도 반영된다', async () => {
    const asked = [T.mine, T.sharedProject, T.otherGroupProject, T.strangers, T.publicProject];
    expect(await usableTagIdsForUserId(ME, asked, 'enqueue')).toEqual([T.mine, T.sharedProject, T.publicProject]);
    expect(await usableTagIdsForUserId(new mongoose.Types.ObjectId(ME), asked, 'enqueue')).toEqual([T.mine, T.sharedProject, T.publicProject]);
  });

  test('주인의 그룹이 바뀌면 결과도 바뀐다 — 요청한 사람이 아니라 저장된 주인을 본다', async () => {
    User.docs.find((user) => user._id === ME).groupIds = [GROUP_OTHER];
    expect(await usableTagIdsForUserId(ME, [T.sharedProject, T.otherGroupProject], 'enqueue')).toEqual([T.otherGroupProject]);
  });

  test('관리자 계정의 작업이면 관리자 규칙이다', async () => {
    expect(await usableTagIdsForUserId(ADMIN, [T.privateProject, T.mine, T.adminsOwn], 'enqueue')).toEqual([T.privateProject, T.adminsOwn]);
  });

  test('없는 사용자 · 빈 식별자면 아무것도 달 수 없다', async () => {
    expect(await usableTagIdsForUserId(hex('99'), [T.mine, T.publicProject], 'enqueue')).toEqual([]);
    expect(await usableTagIdsForUserId(undefined, [T.mine, T.publicProject], 'enqueue')).toEqual([]);
  });

  test('태그가 없으면 사용자도 읽지 않는다', async () => {
    for (const none of [undefined, null, [], 'x']) expect(await usableTagIdsForUserId(ME, none, 'enqueue')).toEqual([]);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('꼴이 틀리면 받지 않는다', async () => {
    await expect(usableTagIdsForUserId(ME, [T.mine, 'nope'], 'enqueue')).rejects.toBeInstanceOf(TagShapeError);
  });

  // 메모리 모델은 스키마를 모른다 (글자와 ObjectId 를 같은 값으로 본다) — 조회에 쓰는 칸의 꼴과, 푸는 곳이 실제로 만든 조건을
  // 진짜 스키마가 어떻게 받는지는 여기서 본다
  describe('실제 스키마', () => {
    const RealUser = jest.requireActual('../models/User');
    const RealProject = jest.requireActual('../models/Project');
    const RealTag = jest.requireActual('../models/Tag');
    const kindOf = (Model, field) => {
      const type = Model.schema.path(field);
      return type.instance === 'Array' ? `${(type.caster || type.$embeddedSchemaType).instance}[]` : type.instance;
    };
    const isId = (value) => value instanceof mongoose.Types.ObjectId;

    test('조회에 쓰는 칸의 꼴', () => {
      expect(['_id', 'isAdmin', 'groupIds'].map((field) => kindOf(RealUser, field))).toEqual(['ObjectId', 'Boolean', 'ObjectId[]']);
      expect(['_id', 'userId'].map((field) => kindOf(RealTag, field))).toEqual(['ObjectId', 'ObjectId']);
      expect(['tagId', 'userId', 'isPublic', 'allowedGroupIds'].map((field) => kindOf(RealProject, field))).toEqual(['ObjectId', 'ObjectId', 'Boolean', 'ObjectId[]']);
    });

    test('푸는 곳이 만든 조건은 진짜 스키마를 지나고, 글자 식별자는 ObjectId 로 바뀐다 (대문자 글자도)', async () => {
      await usableTagIdsForUserId(ME, [T.mine.toUpperCase(), T.sharedProject, T.strangers], 'test');

      expect(String(RealUser.findById(User.findById.mock.calls[0][0]).cast()._id)).toBe(ME);

      const tagFilter = RealTag.find(Tag.find.mock.calls[0][0]).cast();
      expect(tagFilter._id.$in.every(isId)).toBe(true);
      expect(tagFilter._id.$in.map(String)).toEqual([T.mine, T.sharedProject, T.strangers]);

      // 남의 태그 둘 — 읽을 수 있는 프로젝트의 태그인가
      const projectFilter = RealProject.find(Project.find.mock.calls[0][0]).cast();
      expect(projectFilter.tagId.$in.every(isId)).toBe(true);
      expect(projectFilter.tagId.$in.map(String).sort()).toEqual([T.strangers, T.sharedProject].sort());
      expect(projectFilter.$or).toHaveLength(3);
      expect(isId(projectFilter.$or[0].userId) && String(projectFilter.$or[0].userId)).toBe(ME);
      expect(projectFilter.$or[1]).toEqual({ isPublic: true });
      expect(projectFilter.$or[2].allowedGroupIds.$in.every(isId)).toBe(true);
      expect(projectFilter.$or[2].allowedGroupIds.$in.map(String)).toEqual([GROUP_MINE]);
    });
  });
});

describe('resolveTagChange — 문서의 태그를 고칠 때는 새로 다는 것만 확인한다', () => {
  test('새로 다는 태그는 달 수 있는 것만 들어간다', async () => {
    const change = await resolveTagChange(me(), [T.mine], [T.mine, T.strangers, T.sharedProject, T.privateProject], 'test');
    expect(change).toEqual({ next: [T.mine, T.sharedProject], added: [T.sharedProject], removed: [] });
  });

  test('이미 달려 있던 태그는 지금 달 수 없는 것이어도 그대로 둘 수 있다 (공유가 풀린 프로젝트의 태그 등)', async () => {
    const change = await resolveTagChange(me(), [T.privateProject, T.strangers, T.mine], [T.strangers, T.privateProject, T.mine, T.mineToo], 'test');
    expect(change).toEqual({ next: [T.strangers, T.privateProject, T.mine, T.mineToo], added: [T.mineToo], removed: [] });
  });

  test('보내지 않은 태그는 뗀다 — 지금 달 수 없는 것도 뗄 수 있고, 한 번 떼면 다시 달 수 없다', async () => {
    const dropped = await resolveTagChange(me(), [T.privateProject, T.mine], [T.mine], 'test');
    expect(dropped).toEqual({ next: [T.mine], added: [], removed: [T.privateProject] });
    const again = await resolveTagChange(me(), dropped.next, [T.mine, T.privateProject], 'test');
    expect(again).toEqual({ next: [T.mine], added: [], removed: [] });
  });

  test('빈 목록 · 목록이 아닌 값이면 전부 뗀다 (전부터 그랬다)', async () => {
    for (const none of [[], null, 'x']) {
      expect(await resolveTagChange(me(), [T.mine, T.privateProject], none, 'test')).toEqual({ next: [], added: [], removed: [T.mine, T.privateProject] });
    }
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('문서의 태그가 ObjectId · 태그 문서 꼴이어도 같은 태그로 본다', async () => {
    const current = [new mongoose.Types.ObjectId(T.privateProject), { _id: new mongoose.Types.ObjectId(T.mine), name: 'mine' }];
    const change = await resolveTagChange(me(), current, [T.privateProject.toUpperCase(), { _id: T.mine }, T.mineToo], 'test');
    expect(change).toEqual({ next: [T.privateProject, T.mine, T.mineToo], added: [T.mineToo], removed: [] });
    // 이미 달린 것은 조회하지 않는다 — 새로 다는 것만 묻는다
    expect(Tag.find.mock.calls.map((call) => call[0])).toEqual([{ _id: { $in: [T.mineToo] } }]);
  });

  test('꼴이 틀린 값이 있으면 던진다 — 일부만 반영하지 않는다', async () => {
    await expect(resolveTagChange(me(), [T.mine], [T.mineToo, 'nope'], 'test')).rejects.toBeInstanceOf(TagShapeError);
    expect(Tag.find).not.toHaveBeenCalled();
  });

  // 저장된 목록에는 빈 원소가 있을 수 있다 — 떨어지는 태그로 세면 횟수를 내리는 조건이 깨진다 (tagStoredShape.test.js)
  test('문서의 태그에 빈 원소가 있어도 견줄 수 있다 — 빈 원소는 남기지도, 떨어진 것으로 세지도 않는다', async () => {
    expect(await resolveTagChange(me(), [null, T.mine, undefined], [T.mine], 'test')).toEqual({ next: [T.mine], added: [], removed: [] });
    expect(await resolveTagChange(me(), [null, T.mine], [], 'test')).toEqual({ next: [], added: [], removed: [T.mine] });
    expect(await resolveTagChange(me(), [null], [T.mineToo, null], 'test')).toEqual({ next: [T.mineToo], added: [T.mineToo], removed: [] });
    expect(await resolveTagChange(me(), null, [T.mine], 'test')).toEqual({ next: [T.mine], added: [T.mine], removed: [] });
  });

  test('문서에 같은 태그가 두 번 달려 있어도 한 번으로 센다', async () => {
    expect(await resolveTagChange(me(), [T.mine, new mongoose.Types.ObjectId(T.mine), T.mineToo], [T.mineToo], 'test'))
      .toEqual({ next: [T.mineToo], added: [], removed: [T.mine] });
  });

  test('횟수에 쓰는 값: added 는 새로 달린 것만, removed 는 문서에 있던 것만', async () => {
    // 요청에 남의 태그를 넣었다 뺐다 해도 그 태그는 added · removed 어디에도 나오지 않는다
    const first = await resolveTagChange(me(), [], [T.strangers, T.mine], 'test');
    expect(first).toEqual({ next: [T.mine], added: [T.mine], removed: [] });
    const second = await resolveTagChange(me(), first.next, [], 'test');
    expect(second).toEqual({ next: [], added: [], removed: [T.mine] });
  });
});

describe('resolveTagChangeForUserId — 고치는 사람이 아니라 문서 주인 기준이다', () => {
  test('주인의 태그는 달리고, 고치는 사람(관리자)의 개인 태그는 달리지 않는다', async () => {
    const change = await resolveTagChangeForUserId(ME, [], [T.mine, T.adminsOwn, T.sharedProject, T.privateProject], 'test');
    expect(change).toEqual({ next: [T.mine, T.sharedProject], added: [T.mine, T.sharedProject], removed: [] });
  });

  test('전부 뗄 때는 주인을 읽지 않는다', async () => {
    expect(await resolveTagChangeForUserId(ME, [T.mine], [], 'test')).toEqual({ next: [], added: [], removed: [T.mine] });
    expect(User.findById).not.toHaveBeenCalled();
  });

  // 제목 · 본문만 고치며 태그를 그대로 다시 보내는 요청이 주인 조회에 기대지 않는다
  test('달려 있던 태그를 두거나 떼기만 하면 주인도 태그도 읽지 않는다 — 지금은 달 수 없는 태그가 섞여 있어도', async () => {
    const current = [T.mine, T.privateProject, T.strangers];
    expect(await resolveTagChangeForUserId(ME, current, [T.strangers.toUpperCase(), { _id: T.mine }, T.privateProject], 'test'))
      .toEqual({ next: [T.strangers, T.mine, T.privateProject], added: [], removed: [] });
    expect(await resolveTagChangeForUserId(ME, current, [T.mine], 'test')).toEqual({ next: [T.mine], added: [], removed: [T.privateProject, T.strangers] });
    expect(User.findById).not.toHaveBeenCalled();
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('새로 다는 태그가 있으면 주인을 한 번 읽고, 새 태그만 묻는다', async () => {
    expect(await resolveTagChangeForUserId(ME, [T.privateProject], [T.privateProject, T.mine, T.adminsOwn], 'test'))
      .toEqual({ next: [T.privateProject, T.mine], added: [T.mine], removed: [] });
    expect(User.findById).toHaveBeenCalledTimes(1);
    expect(Tag.find.mock.calls.map((call) => call[0])).toEqual([{ _id: { $in: [T.mine, T.adminsOwn] } }]);
  });

  test('꼴이 틀린 값이 있으면 주인을 읽기 전에 던진다', async () => {
    await expect(resolveTagChangeForUserId(ME, [T.mine], [T.mineToo, 'nope'], 'test')).rejects.toBeInstanceOf(TagShapeError);
    expect(User.findById).not.toHaveBeenCalled();
  });

  test('없는 주인이면 새 태그는 달리지 않는다 (이미 달린 것은 남는다)', async () => {
    expect(await resolveTagChangeForUserId(hex('99'), [T.mine], [T.mine, T.mineToo], 'test')).toEqual({ next: [T.mine], added: [], removed: [] });
  });
});
