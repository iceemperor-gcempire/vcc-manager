/**
 * 기동 때 대화에 프로젝트 태그를 채우는 이관 (#397 · #1428) — src/migrations/backfillConversationTags.js.
 *
 * 대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이다. 그 값만 보고 프로젝트의 태그를 달면 "요청에 프로젝트 id 를
 * 적었다"가 "그 프로젝트의 태그를 달 수 있다"가 된다. 다른 자리와 같은 곳이 판정한다 (services/tagAccess) —
 * **대화 주인이 달 수 있는 태그일 때만** 달린다: 주인의 태그이거나, 주인이 지금 읽을 수 있는 프로젝트의 태그.
 *
 * 대화 · 프로젝트 · 태그 · 사용자는 조회 조건을 평가하는 메모리 모델이고, 프로젝트를 읽을 수 있는지는 실제 규칙이 정한다.
 * 프로젝트 · 대화의 식별자 칸은 실제 조회(lean)가 돌려주는 꼴(ObjectId)로 둔다 — 푼 값(글자)과 읽은 값이 섞이면 드러나게.
 * 실제 DB 에서의 동작은 알파에서 따로 본다 (예전 판이 만든 대화를 두고 새 판을 띄운다).
 */
const mongoose = require('mongoose');

jest.mock('../models/ConversationJob', () => require('./setup/memoryModel').mockModel('ConversationJob'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));

const ConversationJob = require('../models/ConversationJob');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const User = require('../models/User');
const backfillConversationTags = require('../migrations/backfillConversationTags');

const hex = (pair) => pair.repeat(12);
const oid = (text) => new mongoose.Types.ObjectId(text);
const OWNER = hex('b2');        // 프로젝트 주인
const READER = hex('c3');       // 공유 그룹의 독자
const OUTSIDER = hex('c4');     // 아무 관계 없는 사용자
const ADMIN = hex('d4');
const GONE_USER = hex('d9');    // 지워진 사용자
const GROUP = hex('e5');

const P = { shared: hex('f1'), priv: hex('f2'), pub: hex('f3'), gone: hex('f9') };
const T = { shared: hex('0a'), priv: hex('0b'), pub: hex('0c'), personal: hex('0d') };

let logSpy;
let errorSpy;
const lines = (prefix) => logSpy.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith(prefix));
const conv = (id, userId, projectId, extra = {}) => ({ _id: oid(hex(id)), userId: oid(userId), projectId: projectId && oid(projectId), tags: [], ...extra });
const find = (id) => ConversationJob.docs.find((doc) => String(doc._id) === hex(id));
const tagsOf = (id) => find(id).tags;
const summary = (counts) => `[Migration] ConversationJob tags backfill: ${Object.entries({ candidates: 0, tagged: 0, notUsable: 0, noProjectTag: 0, changed: 0, failed: 0, ...counts }).map(([key, value]) => `${key}=${value}`).join(' ')}`;
// 요약 줄의 다섯 수를 더하면 candidates 다
const summed = () => lines('[Migration]').map((line) => {
  const n = Object.fromEntries([...line.matchAll(/(\w+)=(\d+)/g)].map(([, key, value]) => [key, Number(value)]));
  return n.candidates === n.tagged + n.notUsable + n.noProjectTag + n.changed + n.failed;
});

// 테스트가 바꿔 끼운 구현(한 번짜리 포함)이 다음 테스트로 넘어가지 않게, 메모리 모델의 원래 구현으로 되돌린다
const swappable = [User.findById, ConversationJob.find, ConversationJob.updateMany, Project.find].map((fn) => [fn, fn.getMockImplementation()]);

beforeEach(() => {
  jest.clearAllMocks();
  for (const [fn, original] of swappable) { fn.mockReset(); fn.mockImplementation(original); }
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  User.docs = [
    { _id: OWNER, isAdmin: false, groupIds: [] },
    { _id: READER, isAdmin: false, groupIds: [oid(GROUP)] },
    { _id: OUTSIDER, isAdmin: false, groupIds: [] },
    { _id: ADMIN, isAdmin: true, groupIds: [] },
  ];
  Tag.docs = [
    { _id: T.shared, userId: OWNER, isProjectTag: true },
    { _id: T.priv, userId: OWNER, isProjectTag: true },
    { _id: T.pub, userId: OWNER, isProjectTag: true },
    { _id: T.personal, userId: OUTSIDER },
  ];
  Project.docs = [
    { _id: P.shared, userId: oid(OWNER), tagId: oid(T.shared), isPublic: false, allowedGroupIds: [oid(GROUP)] },
    { _id: P.priv, userId: oid(OWNER), tagId: oid(T.priv), isPublic: false, allowedGroupIds: [] },
    { _id: P.pub, userId: oid(OWNER), tagId: oid(T.pub), isPublic: true, allowedGroupIds: [] },
  ];
  ConversationJob.docs = [];
});
afterEach(() => {
  expect(summed().every(Boolean)).toBe(true);
  jest.restoreAllMocks();
});

describe('대화 주인이 달 수 있는 태그일 때만 달린다', () => {
  test.each([
    ['프로젝트 주인의 대화 (공유하지 않은 프로젝트)', OWNER, P.priv, [T.priv]],
    ['공유 그룹 독자의 대화', READER, P.shared, [T.shared]],
    ['공개 프로젝트 — 누구의 대화든', OUTSIDER, P.pub, [T.pub]],
    ['관리자의 대화 (프로젝트를 다 읽는다)', ADMIN, P.priv, [T.priv]],
    ['공유받지 않은 사람의 대화 (공유 그룹 프로젝트)', OUTSIDER, P.shared, []],
    ['공유받지 않은 사람의 대화 (공유하지 않은 프로젝트)', READER, P.priv, []],
    ['지워진 사용자의 대화', GONE_USER, P.pub, []],
    ['지워진 프로젝트를 가리키는 대화', OWNER, P.gone, []],
  ])('%s', async (name, userId, projectId, expected) => {
    ConversationJob.docs = [conv('11', userId, projectId)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual(expected);
  });

  test('섞여 있어도 대화마다 그 주인 기준이다 — 같은 프로젝트라도 달 수 있는 사람의 대화에만 달린다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv), conv('12', READER, P.priv), conv('13', READER, P.shared), conv('14', OUTSIDER, P.shared),
      conv('15', OUTSIDER, P.pub), conv('16', OWNER, P.gone), conv('17', GONE_USER, P.shared),
    ];
    await backfillConversationTags();
    expect(Object.fromEntries(ConversationJob.docs.map((doc) => [String(doc._id).slice(0, 2), doc.tags]))).toEqual({
      11: [T.priv], 12: [], 13: [T.shared], 14: [], 15: [T.pub], 16: [], 17: [],
    });
  });

  test('달리는 값은 푸는 곳이 돌려준 값이다 — 프로젝트에서 읽은 값을 그대로 쓰지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OWNER, P.pub)];
    await backfillConversationTags();
    // 프로젝트 문서의 tagId 는 ObjectId 이고 푸는 곳이 돌려주는 값은 글자다 — 글자여야 한다
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], [T.pub]]);
    for (const [, update] of ConversationJob.updateMany.mock.calls) expect(update.$set.tags.map((tag) => typeof tag)).toEqual(['string']);
  });

  test('프로젝트가 가리키는 태그 문서가 없으면 달리지 않는다', async () => {
    Tag.docs = Tag.docs.filter((tag) => tag._id !== T.priv);
    ConversationJob.docs = [conv('11', OWNER, P.priv)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 1, notUsable: 1 })]);
  });

  // 판정은 다른 자리와 같다: 대화 주인의 태그면 달린다 — 그 사람이 자기 문서에 스스로 달 수 있는 태그다.
  // 프로젝트의 태그는 프로젝트 주인의 것으로 만들어지므로(requestIdsGuard 가 쓰는 자리를 고정한다) 정상 자료에서는 이 둘이 갈리지 않는다
  test('프로젝트의 태그가 대화 주인의 태그면, 그 프로젝트를 읽을 수 없어도 달린다', async () => {
    Tag.docs.find((tag) => tag._id === T.priv).userId = OUTSIDER;
    ConversationJob.docs = [conv('11', OUTSIDER, P.priv), conv('12', READER, P.priv)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([T.priv]);
    expect(tagsOf('12')).toEqual([]);
  });
});

describe('대상 — projectId 가 있고 태그 칸이 없거나 빈 목록인 대화', () => {
  test('이미 태그가 있는 대화 · 프로젝트가 없는 대화는 건드리지 않는다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv, { tags: [T.personal] }),          // 이미 태그가 있다
      { _id: oid(hex('12')), userId: oid(OWNER), tags: [] },      // projectId 칸이 없다
      conv('13', OWNER, null),                                     // projectId 가 비어 있다
      { _id: oid(hex('14')), userId: oid(OWNER), projectId: oid(P.priv) },   // tags 칸이 없다 — 대상이다
      conv('15', OWNER, P.priv),
    ];
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.personal], [], [], [T.priv], [T.priv]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 2, tagged: 2 })]);
  });

  test('다시 돌려도 같다 — 달린 대화는 대상에서 빠지고, 달리지 못한 대화는 남는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.priv)];
    await backfillConversationTags();
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], []]);
    expect(lines('[Migration]')).toEqual([
      summary({ candidates: 2, tagged: 1, notUsable: 1 }),
      summary({ candidates: 1, notUsable: 1 }),
    ]);
  });

  test('남아 있던 대화는 주인이 프로젝트를 읽게 된 뒤의 기동에서 달린다 — 그 전에는 달리지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.priv)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([]);
    Project.docs.find((project) => project._id === P.priv).allowedGroupIds = [oid(GROUP)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([T.priv]);
  });
});

// 찾을 때와 쓸 때 사이에 달라진 대화 — 푸는 동안(주인을 읽는 순간) 다른 쪽에서 고친 것으로 흉내 낸다
describe('찾은 뒤에 달라진 대화는 건드리지 않는다', () => {
  const duringResolve = (change) => {
    const original = User.findById.getMockImplementation();
    User.findById.mockImplementationOnce((id) => { change(); return original(id); });
  };

  test('그 사이 태그가 달린 대화는 덮어쓰지 않고, 달린 수에 세지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.shared), conv('13', READER, P.shared)];
    duringResolve(() => { find('12').tags = [T.personal]; });
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], [T.personal], [T.shared]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 3, tagged: 2, changed: 1 })]);
  });

  test('그 사이 지워진 대화 · 프로젝트가 바뀐 대화 · 주인이 바뀐 대화도 같다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.shared), conv('13', READER, P.shared), conv('14', READER, P.shared)];
    duringResolve(() => {
      ConversationJob.docs = ConversationJob.docs.filter((doc) => String(doc._id) !== hex('11'));
      find('12').projectId = oid(P.priv);
      find('13').userId = oid(OUTSIDER);
    });
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], [], [T.shared]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 4, tagged: 1, changed: 3 })]);
  });

  test('쓰는 조건은 찾은 조건에 그 묶음의 대화 · 주인 · 프로젝트를 더한 것이다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared)];
    await backfillConversationTags();
    const [filter] = ConversationJob.updateMany.mock.calls[0];
    expect(Object.keys(filter).sort()).toEqual(['$or', '_id', 'projectId', 'userId']);
    expect(filter.$or).toEqual(ConversationJob.find.mock.calls[0][0].$or);
    expect([filter._id.$in.map(String), String(filter.userId), String(filter.projectId)]).toEqual([[hex('11')], READER, P.shared]);
  });
});

describe('이 이관은 기동을 멈추지 않는다 — 어디서 실패하든 던지지 않고 한 줄 남긴다', () => {
  // 조회는 만들다 던질 수도(저장된 식별자의 꼴이 틀려 조건을 만들지 못한다), 기다리는 동안 거부될 수도(연결이 끊긴다) 있다 — 둘 다 받는다
  const throwsAtOnce = () => { throw new Error('읽기 실패'); };
  const rejectsLater = () => ({ select: () => ({ lean: () => Promise.reject(new Error('읽기 실패')) }) });
  test.each([
    ['대화를 읽지 못한다 (조회를 만들다 던진다)', () => ConversationJob.find, throwsAtOnce],
    ['대화를 읽지 못한다 (기다리는 동안 거부된다)', () => ConversationJob.find, rejectsLater],
    ['프로젝트를 읽지 못한다 (조회를 만들다 던진다)', () => Project.find, throwsAtOnce],
    ['프로젝트를 읽지 못한다 (기다리는 동안 거부된다)', () => Project.find, rejectsLater],
  ])('%s → 던지지 않고, 아무것도 쓰지 않는다', async (name, pick, fail) => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OWNER, P.priv)];
    pick().mockImplementationOnce(fail);
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], []]);
    expect(ConversationJob.updateMany).not.toHaveBeenCalled();
    expect(lines('[Migration]')).toEqual([]);
    expect(errorSpy.mock.calls.map((call) => String(call[0]))).toEqual([
      '[Migration] ConversationJob tags backfill: 끝까지 돌지 못했다 — 다음 기동 때 다시 본다: Error: 읽기 실패',
    ]);
  });

  // 조회가 아닌 자리의 실패 — 읽어 온 값을 묶다가 던진다 (묶음마다 받는 자리의 밖이다). 글자로 바꿀 수 없는 값이 주인 칸에 든 대화
  test('읽어 온 값을 다루다 던져도 같다 — 던지지 않고, 아무것도 쓰지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), { ...conv('12', OWNER, P.priv), userId: Object.create(null) }];
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], []]);
    expect(ConversationJob.updateMany).not.toHaveBeenCalled();
    expect(lines('[Migration]')).toEqual([]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toMatch(/^\[Migration\] ConversationJob tags backfill: 끝까지 돌지 못했다 — 다음 기동 때 다시 본다: TypeError: /);
  });

  test('다음 기동에서는 다시 본다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared)];
    ConversationJob.find.mockImplementationOnce(() => { throw new Error('읽기 실패'); });
    await backfillConversationTags();
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([T.shared]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 1, tagged: 1 })]);
  });
});

describe('한 묶음이 실패해도 멈추지 않는다 — 세고 넘어간다', () => {
  test('주인을 읽다 실패한 묶음은 failed 로 세고, 나머지 묶음은 그대로 달린다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.shared), conv('13', OWNER, P.priv), conv('14', OUTSIDER, P.pub)];
    const original = User.findById.getMockImplementation();
    User.findById.mockImplementation((id) => { if (String(id) === READER) throw new Error('조회 실패'); return original(id); });
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], [], [T.priv], [T.pub]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 4, tagged: 2, failed: 2 })]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toBe('[Migration] ConversationJob tags backfill: 실패한 묶음이 있다 — 첫 오류: Error: 조회 실패');
  });

  test('쓰다 실패한 묶음도 같다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OWNER, P.priv)];
    const original = ConversationJob.updateMany.getMockImplementation();
    ConversationJob.updateMany.mockImplementationOnce(async () => { throw new Error('쓰기 실패'); });
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.updateMany.getMockImplementation()).toBe(original);
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], [T.priv]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 2, tagged: 1, failed: 1 })]);
  });

  test('프로젝트의 태그 칸에 식별자가 아닌 값이 들어 있어도 그 묶음만 실패한다', async () => {
    Project.docs.find((project) => project._id === P.shared).tagId = 'not-an-id';
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OWNER, P.priv)];
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], [T.priv]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 2, tagged: 1, failed: 1 })]);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  test('실패한 묶음이 여럿이어도 끝까지 본다 — 뒤의 묶음은 그대로 달리고, 오류 줄은 첫 오류 한 줄이다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OUTSIDER, P.pub), conv('13', ADMIN, P.priv), conv('14', OWNER, P.priv), conv('15', OWNER, P.pub)];
    const original = User.findById.getMockImplementation();
    let calls = 0;
    User.findById.mockImplementation((id) => { calls += 1; if (String(id) !== OWNER) throw new Error(`조회 실패 ${calls}`); return original(id); });
    await expect(backfillConversationTags()).resolves.toBeUndefined();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[], [], [], [T.priv], [T.pub]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 5, tagged: 2, failed: 3 })]);
    expect(errorSpy.mock.calls.map((call) => String(call[0]))).toEqual(['[Migration] ConversationJob tags backfill: 실패한 묶음이 있다 — 첫 오류: Error: 조회 실패 1']);
  });

  test('실패가 없으면 오류 줄이 없다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.priv)];
    await backfillConversationTags();
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

describe('로그 — 0 일 때도 남긴다', () => {
  test('대상이 없으면 조회 한 번으로 끝나고 한 줄 남긴다', async () => {
    await backfillConversationTags();
    expect(lines('[Migration]')).toEqual([summary({})]);
    expect(lines('[Migration]')[0]).toBe('[Migration] ConversationJob tags backfill: candidates=0 tagged=0 notUsable=0 noProjectTag=0 changed=0 failed=0');
    expect(Project.find).not.toHaveBeenCalled();
    expect(User.findById).not.toHaveBeenCalled();
    expect(ConversationJob.updateMany).not.toHaveBeenCalled();
  });

  test('달린 수 · 달지 못한 수 · 프로젝트가 없는 수를 나눠 적는다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv), conv('12', READER, P.priv), conv('13', OUTSIDER, P.priv), conv('14', OWNER, P.gone), conv('15', READER, P.shared),
    ];
    await backfillConversationTags();
    expect(lines('[Migration]')).toEqual([summary({ candidates: 5, tagged: 2, notUsable: 2, noProjectTag: 1 })]);
  });
});

describe('주인 · 프로젝트가 같은 대화는 한 번만 푼다', () => {
  test('대화가 많아도 푸는 횟수는 (주인, 프로젝트) 쌍의 수다', async () => {
    ConversationJob.docs = [
      conv('11', READER, P.shared), conv('12', READER, P.shared), conv('13', READER, P.shared),
      conv('14', READER, P.priv), conv('15', READER, P.priv), conv('16', OWNER, P.shared),
    ];
    await backfillConversationTags();
    expect(lines('[tagAccess] conversation tag backfill')).toHaveLength(3);
    expect(User.findById).toHaveBeenCalledTimes(3);
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], [T.shared], [T.shared], [], [], [T.shared]]);
    expect(lines('[Migration]')).toEqual([summary({ candidates: 6, tagged: 4, notUsable: 2 })]);
  });
});

// 메모리 모델은 스키마를 모른다 — 이관이 만든 조건과 쓰는 값을 진짜 스키마가 받는지 본다
describe('실제 스키마', () => {
  const Real = jest.requireActual('../models/ConversationJob');
  const isId = (value) => value instanceof mongoose.Types.ObjectId;

  test('대상을 찾는 조건 · 고치는 조건 · 쓰는 값이 진짜 스키마를 지난다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared)];
    await backfillConversationTags();

    const findFilter = ConversationJob.find.mock.calls[0][0];
    expect(findFilter).toEqual({ projectId: { $ne: null, $exists: true }, $or: [{ tags: { $exists: false } }, { tags: { $size: 0 } }] });
    expect(() => Real.find(findFilter).cast()).not.toThrow();

    const [filter, update] = ConversationJob.updateMany.mock.calls[0];
    const cast = Real.find(filter).cast();
    expect(cast._id.$in.every(isId)).toBe(true);
    expect([isId(cast.userId), isId(cast.projectId)]).toEqual([true, true]);
    expect(cast.$or).toEqual([{ tags: { $exists: false } }, { tags: { $size: 0 } }]);
    expect(Object.keys(update)).toEqual(['$set']);
    expect(Object.keys(update.$set)).toEqual(['tags']);
    // 쓰는 값은 스키마가 식별자로 저장한다
    const doc = new Real({ tags: update.$set.tags });
    expect(doc.validateSync(['tags'])).toBeUndefined();
    expect([...doc.tags].every(isId)).toBe(true);
    expect([...doc.tags].map(String)).toEqual([T.shared]);
  });

  test('이관이 읽는 칸은 실제 스키마의 칸이다', () => {
    expect(['userId', 'projectId'].map((field) => Real.schema.path(field).instance)).toEqual(['ObjectId', 'ObjectId']);
    expect((Real.schema.path('tags').caster || Real.schema.path('tags').$embeddedSchemaType).options.ref).toBe('Tag');
  });
});
