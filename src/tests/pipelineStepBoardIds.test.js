/**
 * 파이프라인 정의에 적는 작업판 (#802 · #1431) — 저장되는 식별자는 판정이 읽은 그 값이다.
 *
 * 요청이 보낸 식별자는 두 번 읽힌다: 판정이 한 번, 저장할 때 스키마가 한 번. 둘이 같은 값을 다르게 읽으면
 * 판정을 지나지 않은 판이 정의에 남는다. 그래서 스키마가 식별자로 받아 주는 꼴을 **실제 스키마로** 하나씩 넣어 본다.
 * 조회 모의도 실제 조회처럼 식별자를 스키마의 방식으로 읽는다 (대소문자 · 목록 · 문서 꼴) — 글을 그대로 견주는
 * 모의는 이 차이를 가린다.
 *
 * 접근 판정과 판정 파일은 실물이고, 일반 사용자로 본다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;
let mockProject;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../middleware/projectAccess', () => ({
  loadProjectForRead: () => async () => mockProject,
  loadProjectForManage: () => async () => mockProject,
}));
// 저장만 흉내 낸다 — 문서는 실제 스키마로 만든다 (스키마가 식별자를 어떻게 읽는지가 이 테스트의 대상이다)
jest.mock('../models/Pipeline', () => {
  const Real = jest.requireActual('../models/Pipeline');
  return { create: jest.fn(), findOne: jest.fn(), Real };
});
jest.mock('../models/Project', () => ({}));
jest.mock('../models/Workboard', () => ({ find: jest.fn() }));

const Pipeline = require('../models/Pipeline');
const Workboard = require('../models/Workboard');

const oid = (hex) => new mongoose.Types.ObjectId(hex);
// 16진 글자가 섞인 식별자 — 숫자만으로 된 식별자는 대문자로 바꿔도 같은 글이라 대소문자 차이를 드러내지 못한다
const GROUP = 'aaaaaaaaaaaaaaaaaaaaaa01';
const OTHER_GROUP = 'aaaaaaaaaaaaaaaaaaaaaa02';
const OPEN_VIDEO = 'abcdef0123456789abcdef01';
const OPEN_IMAGE = 'abcdef0123456789abcdef02';
const OPEN_TEXT = 'abcdef0123456789abcdef03';
const HIDDEN_VIDEO = 'abcdef0123456789abcdef04';
const HIDDEN_TEXT = 'abcdef0123456789abcdef05';
const ADMIN_ONLY = 'abcdef0123456789abcdef06';
const GONE = 'abcdef0123456789abcdef0f';
const PROJECT_ID = 'bbbbbbbbbbbbbbbbbbbbbb01';
const USER_ID = 'cccccccccccccccccccccc01';
const PIPELINE_ID = 'dddddddddddddddddddddd01';

// lean 으로 읽힌 문서의 꼴 — 식별자 · 접근 그룹은 ObjectId 다
const BOARDS = [
  { _id: oid(OPEN_VIDEO), name: '열린 영상 판', outputFormat: 'video', allowedGroupIds: [oid(GROUP)] },
  { _id: oid(OPEN_IMAGE), name: '열린 이미지 판', outputFormat: 'image', allowedGroupIds: [oid(GROUP)] },
  { _id: oid(OPEN_TEXT), name: '열린 글 판', outputFormat: 'text', allowedGroupIds: [oid(GROUP)] },
  { _id: oid(HIDDEN_VIDEO), name: '남의 영상 판', outputFormat: 'video', allowedGroupIds: [oid(OTHER_GROUP)] },
  { _id: oid(HIDDEN_TEXT), name: '남의 글 판', outputFormat: 'text', allowedGroupIds: [oid(OTHER_GROUP)] },
  { _id: oid(ADMIN_ONLY), name: '관리자만 보는 판', outputFormat: 'image', allowedGroupIds: [] },
];
const HIDDEN_IDS = [HIDDEN_VIDEO, HIDDEN_TEXT, ADMIN_ONLY];

// 스키마가 식별자를 읽는 그 함수 — 조회 조건의 식별자도 실제 조회는 이것으로 읽는다. 못 읽으면 던진다 (실제 조회도 그렇다)
const schemaCast = mongoose.Schema.Types.ObjectId.cast();
const hexOf = (value) => String(schemaCast(value));

// 스키마가 한 판의 식별자로 받아 주는 꼴. readable — 판정 파일이 식별자로 읽는 꼴인가 (글 · ObjectId · `_id` 를 가진 문서)
const SPELLINGS = [
  ['소문자 글', (id) => id, true],
  ['대문자 글', (id) => id.toUpperCase(), true],
  ['대소문자가 섞인 글', (id) => id.slice(0, 12).toUpperCase() + id.slice(12), true],
  ['_id 를 가진 객체', (id) => ({ _id: id }), true],
  ['_id 가 대문자인 객체', (id) => ({ _id: id.toUpperCase(), name: '이름' }), true],
  ['원소가 하나인 목록', (id) => [id], false],
  ['겹친 목록', (id) => [[id]], false],
  ['_id 가 목록인 객체', (id) => ({ _id: [id] }), false],
];

// 스키마가 식별자로 받아 주지 않는 값
const JUNK = [
  ['식별자 꼴이 아닌 글', 'not-an-id'],
  ['12글자 글', 'abcdefghijkl'],
  ['앞뒤에 공백이 붙은 식별자', ` ${OPEN_IMAGE} `],
  ['숫자', 12345],
  ['조회 연산자를 흉내 낸 객체', { $ne: null }],
  ['빈 객체', {}],
  ['원소가 둘인 목록', [OPEN_IMAGE, OPEN_IMAGE]],
];

let saved;

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/projects/:projectId/pipelines', require('../routes/pipelines')); // eslint-disable-line global-require
  return app;
}

// 실제 문서를 만들어 스키마 검사까지 한 것만 "저장됐다"
const persist = (doc) => {
  const invalid = doc.validateSync();
  if (invalid) throw invalid;
  saved.push(doc);
  return doc;
};
const existingPipeline = () => {
  const doc = new Pipeline.Real({
    _id: PIPELINE_ID, userId: USER_ID, projectId: PROJECT_ID, name: '있던 파이프라인', steps: [{ workboardId: OPEN_IMAGE }],
  });
  doc.save = jest.fn(async () => persist(doc));
  return doc;
};

// 두 저장 경로 — 만들기와 고치기. 같은 표를 둘 다에 돌린다
const VERBS = [
  ['POST', (app, steps) => request(app).post(`/api/projects/${PROJECT_ID}/pipelines`).send({ name: '새 파이프라인', steps }), 201],
  ['PATCH', (app, steps) => request(app).patch(`/api/projects/${PROJECT_ID}/pipelines/${PIPELINE_ID}`).send({ steps }), 200],
];

const storedBoardIds = () => saved.flatMap((doc) => doc.steps.map((step) => String(step.workboardId)));
const storedEnhancerIds = () => saved.flatMap((doc) => doc.steps
  .map((step) => step.promptEnhance && step.promptEnhance.workboardId)
  .filter(Boolean)
  .map(String));

describe('파이프라인 정의에 적는 작업판 — 저장되는 식별자', () => {
  let app;
  beforeAll(() => { app = createApp(); });
  beforeEach(() => {
    jest.resetAllMocks();
    saved = [];
    mockCurrentUser = { _id: oid(USER_ID), isAdmin: false, groupIds: [oid(GROUP)] };
    mockProject = { _id: oid(PROJECT_ID), userId: oid(USER_ID) };
    // 조회 흉내는 아는 조건만 받는다 — 판을 찾는 조건에 다른 것(활성 등)이 끼면 접근할 수 없는 판이 "없는 판"으로 읽혀
    // 판정을 지나지 않는다. 그런 조건이 생기면 여기서 던져 요청이 500 이 된다
    Workboard.find.mockImplementation((filter) => {
      if (Object.keys(filter).join() !== '_id' || Object.keys(filter._id).join() !== '$in') {
        throw new Error(`조회 흉내: 모르는 조건 ${Object.keys(filter).join()}`);
      }
      const wanted = filter._id.$in.map(hexOf);
      return { lean: async () => BOARDS.filter((board) => wanted.includes(String(board._id))) };
    });
    Pipeline.create.mockImplementation(async (fields) => persist(new Pipeline.Real(fields)));
    // 고칠 파이프라인은 그 프로젝트의 것만 찾는다
    Pipeline.findOne.mockImplementation(async (filter) => {
      if (Object.keys(filter).sort().join() !== '_id,projectId') throw new Error(`조회 흉내: 모르는 조건 ${Object.keys(filter).join()}`);
      return hexOf(filter._id) === PIPELINE_ID && hexOf(filter.projectId) === PROJECT_ID ? existingPipeline() : null;
    });
  });

  describe.each(VERBS)('%s', (_verb, send, okStatus) => {
    test('본보기 — 열린 판만 적으면 저장되고, 적은 순서대로 남는다', async () => {
      const res = await send(app, [{ workboardId: OPEN_VIDEO }, { workboardId: OPEN_IMAGE }]);
      expect(res.status).toBe(okStatus);
      expect(storedBoardIds()).toEqual([OPEN_VIDEO, OPEN_IMAGE]);
    });

    test.each(SPELLINGS)('접근할 수 없는 판은 어떤 꼴로 적어도 저장되지 않는다 — %s', async (_name, spell) => {
      for (const hidden of [HIDDEN_VIDEO, ADMIN_ONLY]) {
        saved = [];
        const res = await send(app, [{ workboardId: OPEN_VIDEO }, { workboardId: spell(hidden) }]);
        expect(res.status).toBe(400);
        expect(saved).toEqual([]);
      }
    });

    test.each(SPELLINGS)('접근할 수 없는 판은 단계가 그것 하나여도 저장되지 않는다 — %s', async (_name, spell) => {
      const res = await send(app, [{ workboardId: spell(HIDDEN_VIDEO) }]);
      expect(res.status).toBe(400);
      expect(saved).toEqual([]);
    });

    test.each(SPELLINGS)('열린 판 — 판정이 읽는 꼴이면 그 판으로 저장되고, 읽지 않는 꼴이면 받지 않는다: %s', async (_name, spell, readable) => {
      const res = await send(app, [{ workboardId: OPEN_VIDEO }, { workboardId: spell(OPEN_IMAGE) }]);
      if (readable) {
        expect(res.status).toBe(okStatus);
        expect(storedBoardIds()).toEqual([OPEN_VIDEO, OPEN_IMAGE]);
      } else {
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('각 단계에 workboardId 필수');
        expect(saved).toEqual([]);
      }
    });

    test.each(SPELLINGS.filter(([, , readable]) => readable))('열린 판 하나만 적어도 같은 답이다 — %s', async (_name, spell) => {
      const res = await send(app, [{ workboardId: spell(OPEN_IMAGE) }]);
      expect(res.status).toBe(okStatus);
      expect(storedBoardIds()).toEqual([OPEN_IMAGE]);
    });

    test.each(JUNK)('식별자가 아닌 값은 열린 판 옆에 적어도 받지 않는다 — %s', async (_name, junk) => {
      const res = await send(app, [{ workboardId: OPEN_VIDEO }, { workboardId: junk }]);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('각 단계에 workboardId 필수');
      expect(saved).toEqual([]);
      // 식별자로 읽히지 않는 값은 조회 조건으로도 넘어가지 않는다
      for (const [filter] of Workboard.find.mock.calls) {
        expect(filter._id.$in.every((id) => typeof id === 'string' && /^[a-f0-9]{24}$/.test(id))).toBe(true);
      }
    });

    // 예전부터의 동작 — 지워진 판이 적힌 정의도 고쳐 저장할 수 있다 (실행할 때 그 단계가 막힌다). 전부 없을 때만 막는다
    test('없는 판은 다른 판 옆이면 저장되고, 판정이 조회한 그 식별자로 남는다', async () => {
      const res = await send(app, [{ workboardId: OPEN_VIDEO }, { workboardId: GONE.toUpperCase() }]);
      expect(res.status).toBe(okStatus);
      expect(storedBoardIds()).toEqual([OPEN_VIDEO, GONE]);
      expect(Workboard.find.mock.calls.map(([filter]) => filter._id.$in)).toEqual([[OPEN_VIDEO, GONE]]);
    });

    test('단계의 판이 전부 없으면 400', async () => {
      const res = await send(app, [{ workboardId: GONE }]);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('존재하지 않는 작업판이 있습니다');
      expect(saved).toEqual([]);
    });

    test('관리자는 접근 그룹과 무관하게 적는다 — 저장되는 것은 역시 판정이 읽은 식별자다', async () => {
      mockCurrentUser = { _id: oid(USER_ID), isAdmin: true, groupIds: [] };
      const res = await send(app, [{ workboardId: HIDDEN_VIDEO.toUpperCase() }, { workboardId: { _id: ADMIN_ONLY } }]);
      expect(res.status).toBe(okStatus);
      expect(storedBoardIds()).toEqual([HIDDEN_VIDEO, ADMIN_ONLY]);
    });

    test('그룹이 없는 사용자는 어느 꼴로도 적지 못한다', async () => {
      mockCurrentUser = { _id: oid(USER_ID), isAdmin: false, groupIds: [] };
      for (const [, spell] of SPELLINGS) {
        saved = [];
        const res = await send(app, [{ workboardId: spell(OPEN_VIDEO) }]);
        expect(res.status).toBe(400);
        expect(saved).toEqual([]);
      }
    });

    describe('AI 프롬프트 늘려 쓰기의 글 판', () => {
      const withEnhancer = (workboardId, enabled = true) => [{ workboardId: OPEN_VIDEO, promptEnhance: { enabled, workboardId } }];

      test.each(SPELLINGS)('접근할 수 없는 글 판은 어떤 꼴로 적어도 저장되지 않는다 (꺼 둔 설정도) — %s', async (_name, spell) => {
        for (const enabled of [true, false]) {
          saved = [];
          const res = await send(app, withEnhancer(spell(HIDDEN_TEXT), enabled));
          expect(res.status).toBe(400);
          expect(saved).toEqual([]);
        }
      });

      test.each(SPELLINGS)('열린 글 판 — 판정이 읽는 꼴이면 그 판으로 저장되고, 읽지 않는 꼴이면 받지 않는다: %s', async (_name, spell, readable) => {
        const res = await send(app, withEnhancer(spell(OPEN_TEXT)));
        if (readable) {
          expect(res.status).toBe(okStatus);
          expect(storedBoardIds()).toEqual([OPEN_VIDEO]);
          expect(storedEnhancerIds()).toEqual([OPEN_TEXT]);
        } else {
          expect(res.status).toBe(400);
          expect(saved).toEqual([]);
        }
      });

      test.each(JUNK)('식별자가 아닌 값은 받지 않는다 — %s', async (_name, junk) => {
        const res = await send(app, withEnhancer(junk));
        expect(res.status).toBe(400);
        expect(saved).toEqual([]);
      });

      test('없는 글 판은 400', async () => {
        const res = await send(app, withEnhancer(GONE));
        expect(res.status).toBe(400);
        expect(res.body.message).toContain('찾을 수 없습니다');
        expect(saved).toEqual([]);
      });
    });

    // 표 전체를 한 번에 — 무엇을 보내든, 저장된 정의에 접근할 수 없는 판이 남지 않는다
    test('어떤 조합으로 보내도 저장된 정의에는 접근할 수 없는 판이 없다', async () => {
      const everySpelling = (id) => SPELLINGS.map(([, spell]) => spell(id));
      const attempts = [];
      for (const hidden of HIDDEN_IDS) {
        for (const spelled of everySpelling(hidden)) {
          attempts.push([{ workboardId: OPEN_VIDEO }, { workboardId: spelled }]);
          attempts.push([{ workboardId: spelled }, { workboardId: OPEN_VIDEO }]);
          attempts.push([{ workboardId: GONE }, { workboardId: spelled }, { workboardId: OPEN_IMAGE }]);
          attempts.push([{ workboardId: OPEN_VIDEO, promptEnhance: { enabled: false, workboardId: spelled } }]);
          attempts.push([{ workboardId: OPEN_VIDEO, promptEnhance: { enabled: true, workboardId: { _id: spelled } } }]);
        }
      }
      saved = [];
      const statuses = [];
      for (const steps of attempts) statuses.push((await send(app, steps)).status);
      expect(attempts.length).toBe(HIDDEN_IDS.length * SPELLINGS.length * 5);
      // 접근할 수 없는 판이 든 요청은 모두 거절(400)이다 — 오류(500)로 끝나 저장되지 않은 것을 "남지 않았다"로 읽지 않는다
      expect([...new Set(statuses)]).toEqual([400]);
      expect(saved).toEqual([]);

      // 같은 길로 보낸 열린 판은 저장된다 — 위의 거절이 "무엇을 보내도 거절"이어서가 아니다
      const readable = SPELLINGS.filter(([, , isReadable]) => isReadable);
      for (const [, spell] of readable) {
        const res = await send(app, [{ workboardId: spell(OPEN_VIDEO), promptEnhance: { enabled: true, workboardId: spell(OPEN_TEXT) } }, { workboardId: GONE }]);
        expect(res.status).toBe(okStatus);
      }
      expect(saved.length).toBe(readable.length);
      expect(storedBoardIds().filter((id) => HIDDEN_IDS.includes(id))).toEqual([]);
      expect(storedEnhancerIds().filter((id) => HIDDEN_IDS.includes(id))).toEqual([]);
      expect([...new Set(storedBoardIds())].sort()).toEqual([GONE, OPEN_VIDEO].sort());
      expect([...new Set(storedEnhancerIds())]).toEqual([OPEN_TEXT]);
    });
  });

  // 스키마가 다시 읽기 전의 값 — 라우트가 저장에 넘기는 것은 판정이 읽은 식별자 그 자체다 (요청이 보낸 꼴이 아니다).
  // 지금은 두 읽기가 같은 답을 내는 꼴이라도, 저장되는 값이 판정의 읽기에서 나오지 않으면 둘이 갈라질 때 막을 것이 없다
  describe('저장에 넘기는 값', () => {
    const READABLE = SPELLINGS.filter(([, , readable]) => readable);
    const steps = (spell) => [
      { workboardId: spell(OPEN_VIDEO), promptEnhance: { enabled: true, workboardId: spell(OPEN_TEXT) } },
      { workboardId: spell(OPEN_IMAGE), promptEnhance: { enabled: false, workboardId: { _id: spell(OPEN_TEXT), name: '이름' } } },
      { workboardId: spell(GONE) },
    ];
    const expected = [
      { workboardId: OPEN_VIDEO, enhancer: OPEN_TEXT },
      { workboardId: OPEN_IMAGE, enhancer: OPEN_TEXT },
      { workboardId: GONE, enhancer: undefined },
    ];
    const handedOver = (stepDocs) => stepDocs.map((step) => ({
      workboardId: step.workboardId,
      enhancer: step.promptEnhance ? step.promptEnhance.workboardId : undefined,
    }));

    test.each(READABLE.filter(([name]) => !name.includes('객체')))('POST — %s', async (_name, spell) => {
      const res = await VERBS[0][1](app, steps(spell));
      expect(res.status).toBe(201);
      expect(handedOver(Pipeline.create.mock.calls[0][0].steps)).toEqual(expected);
    });

    test.each(READABLE.filter(([name]) => !name.includes('객체')))('PATCH — %s', async (_name, spell) => {
      // 스키마가 없는 평범한 객체 — 라우트가 넣은 값이 그대로 남는다
      const plain = { steps: [], markModified: jest.fn(), save: jest.fn(async () => plain) };
      Pipeline.findOne.mockImplementation(async () => plain);
      const res = await VERBS[1][1](app, steps(spell));
      expect(res.status).toBe(200);
      expect(handedOver(plain.steps)).toEqual(expected);
      expect(plain.save).toHaveBeenCalledTimes(1);
    });

    test('단계의 판을 객체로 적어도 같다 (글 판은 객체 안의 `_id` 를 한 번 더 감싸지 않는다)', async () => {
      const res = await VERBS[0][1](app, [
        { workboardId: { _id: OPEN_VIDEO.toUpperCase(), name: '이름' }, promptEnhance: { enabled: true, workboardId: { _id: OPEN_TEXT.toUpperCase() } } },
      ]);
      expect(res.status).toBe(201);
      expect(handedOver(Pipeline.create.mock.calls[0][0].steps)).toEqual([{ workboardId: OPEN_VIDEO, enhancer: OPEN_TEXT }]);
    });

    test('글 판을 고르지 않은 단계에는 글 판 식별자가 생기지 않는다', async () => {
      const res = await VERBS[0][1](app, [{ workboardId: OPEN_VIDEO }, { workboardId: OPEN_IMAGE, promptEnhance: { enabled: false } }]);
      expect(res.status).toBe(201);
      const stored = Pipeline.create.mock.calls[0][0].steps;
      expect(stored.map((step) => step.promptEnhance)).toEqual([undefined, undefined]);
    });
  });

  // 이 표가 스키마의 실제 동작과 같은지 — Mongoose 를 올려 읽는 꼴이 달라지면 여기서 깨진다
  describe('스키마가 식별자로 읽는 꼴 (이 테스트의 전제)', () => {
    const storedAs = (value) => {
      const doc = new Pipeline.Real({ userId: USER_ID, projectId: PROJECT_ID, name: 'x', steps: [{ workboardId: value }] });
      return doc.validateSync() ? null : String(doc.steps[0].workboardId);
    };

    test.each(SPELLINGS)('%s — 그 판의 식별자로 저장된다', (_name, spell) => {
      expect(storedAs(spell(OPEN_IMAGE))).toBe(OPEN_IMAGE);
      expect(hexOf(spell(OPEN_IMAGE))).toBe(OPEN_IMAGE);
    });

    test.each(JUNK)('%s — 저장되지 않는다', (_name, junk) => {
      expect(storedAs(junk)).toBeNull();
      expect(() => hexOf(junk)).toThrow();
    });
  });
});
