/**
 * 기동 때 대화에 프로젝트 태그를 채우는 이관 (#397 · #1428) — src/migrations/backfillConversationTags.js.
 *
 * 대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이다. 그 값만 보고 프로젝트의 태그를 달면 "요청에 프로젝트 id 를
 * 적었다"가 "그 프로젝트의 태그를 달 수 있다"가 된다. 다른 자리와 같은 규칙으로 푼다 — **대화 주인이 지금 그 프로젝트를 읽을 수
 * 있을 때만** 달린다 (services/tagAccess).
 *
 * 대화 · 프로젝트 · 태그 · 사용자는 조회 조건을 평가하는 메모리 모델이고, 프로젝트를 읽을 수 있는지는 실제 규칙이 정한다.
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
const OWNER = hex('b2');        // 프로젝트 주인
const READER = hex('c3');       // 공유 그룹의 독자
const OUTSIDER = hex('c4');     // 아무 관계 없는 사용자
const ADMIN = hex('d4');
const GONE_USER = hex('d9');    // 지워진 사용자
const GROUP = hex('e5');

const P = { shared: hex('f1'), priv: hex('f2'), pub: hex('f3'), gone: hex('f9') };
const T = { shared: hex('0a'), priv: hex('0b'), pub: hex('0c'), personal: hex('0d') };

let logSpy;
const lines = (prefix) => logSpy.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith(prefix));
const conv = (id, userId, projectId, extra = {}) => ({ _id: hex(id), userId, projectId, tags: [], ...extra });
const tagsOf = (id) => ConversationJob.docs.find((doc) => doc._id === hex(id)).tags;

beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  User.docs = [
    { _id: OWNER, isAdmin: false, groupIds: [] },
    { _id: READER, isAdmin: false, groupIds: [GROUP] },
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
    { _id: P.shared, userId: OWNER, tagId: T.shared, isPublic: false, allowedGroupIds: [GROUP] },
    { _id: P.priv, userId: OWNER, tagId: T.priv, isPublic: false, allowedGroupIds: [] },
    { _id: P.pub, userId: OWNER, tagId: T.pub, isPublic: true, allowedGroupIds: [] },
  ];
  ConversationJob.docs = [];
});
afterEach(() => jest.restoreAllMocks());

describe('대화 주인이 그 프로젝트를 읽을 수 있을 때만 태그가 달린다', () => {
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

  test('섞여 있어도 대화마다 그 주인 기준이다 — 같은 프로젝트라도 읽을 수 있는 사람의 대화에만 달린다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv), conv('12', READER, P.priv), conv('13', READER, P.shared), conv('14', OUTSIDER, P.shared),
      conv('15', OUTSIDER, P.pub), conv('16', OWNER, P.gone), conv('17', GONE_USER, P.shared),
    ];
    await backfillConversationTags();
    expect(Object.fromEntries(ConversationJob.docs.map((doc) => [doc._id.slice(0, 2), doc.tags]))).toEqual({
      11: [T.priv], 12: [], 13: [T.shared], 14: [], 15: [T.pub], 16: [], 17: [],
    });
  });

  test('달리는 값은 그 프로젝트의 태그 하나다 — 다른 태그가 섞이지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', OWNER, P.pub)];
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], [T.pub]]);
  });
});

describe('대상 — projectId 가 있고 태그가 빈 대화만', () => {
  test('이미 태그가 있는 대화 · 프로젝트가 없는 대화는 건드리지 않는다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv, { tags: [T.personal] }),          // 이미 태그가 있다
      { _id: hex('12'), userId: OWNER, tags: [] },                 // projectId 칸이 없다
      conv('13', OWNER, null),                                     // projectId 가 비어 있다
      { _id: hex('14'), userId: OWNER, projectId: P.priv },        // tags 칸이 없다 — 대상이다
      conv('15', OWNER, P.priv),
    ];
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.personal], [], [], [T.priv], [T.priv]]);
    expect(lines('[Migration]')).toEqual(['[Migration] ConversationJob tags backfill: candidates=2 tagged=2 notUsable=0 noProjectTag=0']);
  });

  test('다시 돌려도 같다 — 달린 대화는 대상에서 빠지고, 달리지 못한 대화는 남는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.shared), conv('12', READER, P.priv)];
    await backfillConversationTags();
    await backfillConversationTags();
    expect(ConversationJob.docs.map((doc) => doc.tags)).toEqual([[T.shared], []]);
    expect(lines('[Migration]')).toEqual([
      '[Migration] ConversationJob tags backfill: candidates=2 tagged=1 notUsable=1 noProjectTag=0',
      '[Migration] ConversationJob tags backfill: candidates=1 tagged=0 notUsable=1 noProjectTag=0',
    ]);
  });

  test('남아 있던 대화는 주인이 프로젝트를 읽게 된 뒤의 기동에서 달린다 — 그 전에는 달리지 않는다', async () => {
    ConversationJob.docs = [conv('11', READER, P.priv)];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([]);
    Project.docs.find((project) => project._id === P.priv).allowedGroupIds = [GROUP];
    await backfillConversationTags();
    expect(tagsOf('11')).toEqual([T.priv]);
  });
});

describe('로그 — 0 일 때도 남긴다', () => {
  test('대상이 없으면 조회 한 번으로 끝나고 한 줄 남긴다', async () => {
    await backfillConversationTags();
    expect(lines('[Migration]')).toEqual(['[Migration] ConversationJob tags backfill: candidates=0 tagged=0 notUsable=0 noProjectTag=0']);
    expect(Project.find).not.toHaveBeenCalled();
    expect(User.findById).not.toHaveBeenCalled();
    expect(ConversationJob.updateMany).not.toHaveBeenCalled();
  });

  test('달린 수 · 달지 못한 수 · 프로젝트가 없는 수를 나눠 적는다', async () => {
    ConversationJob.docs = [
      conv('11', OWNER, P.priv), conv('12', READER, P.priv), conv('13', OUTSIDER, P.priv), conv('14', OWNER, P.gone), conv('15', READER, P.shared),
    ];
    await backfillConversationTags();
    expect(lines('[Migration]')).toEqual(['[Migration] ConversationJob tags backfill: candidates=5 tagged=2 notUsable=2 noProjectTag=1']);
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
    expect(lines('[Migration]')).toEqual(['[Migration] ConversationJob tags backfill: candidates=6 tagged=4 notUsable=2 noProjectTag=0']);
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
    expect(Real.find(filter).cast()._id.$in.every(isId)).toBe(true);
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
