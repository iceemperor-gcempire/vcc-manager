/**
 * 글 생성 요청에 들어가는 문서 — 식별자가 어디서 왔는지에 따라 푸는 범위가 다르다 (#1428).
 *
 *   - 요청이 식별자로 고른 문서 (contextDocIds · systemPromptDocId) → 요청한 사람의 문서
 *   - useWorldview + projectId → 프로젝트 주인이 그 프로젝트에 걸어 둔 세계관 문서 (#923)
 *
 * 문서 · 프로젝트 · 태그 모델은 조회 조건을 평가하는 메모리 모델(setup/memoryModel)이다 — 조건의 모양만이 아니라
 * "어느 문서가 나오는가"를 본다. 본문에는 표식 문자열을 넣고, 그 표식이 LLM 호출과 저장되는 대화에 실리는지로 판정한다.
 * 실제 Mongo 의 조건 평가를 대신하지는 않는다 — 알파의 실제 DB 로 따로 확인한다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    // 판정 규칙은 실물 — 프로젝트를 읽을 수 있는지가 이 테스트의 갈림길이다
    userHasWorkboardAccess: actual.userHasWorkboardAccess,
    userHasProjectAccess: actual.userHasProjectAccess,
    buildProjectAccessFilter: actual.buildProjectAccessFilter,
  };
});
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(), getQueueStats: jest.fn(), cancelQueueJob: jest.fn(), abortActiveJob: jest.fn(),
}));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ create: jest.fn(), findById: jest.fn() }));
jest.mock('../services/promptGuideService', () => ({ loadGuidesForWorkboard: jest.fn(async () => []) }));
jest.mock('../services/openAIChatService', () => ({
  completeStream: jest.fn(async () => ({ content: 'ok', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } })),
}));
jest.mock('../services/geminiService', () => ({}));

jest.mock('../models/UploadedText', () => require('./setup/memoryModel').mockModel('UploadedText'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));

const Workboard = require('../models/Workboard');
const ConversationJob = require('../models/ConversationJob');
const UploadedText = require('../models/UploadedText');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const openAIChatService = require('../services/openAIChatService');
const { BUILTIN_TAG_NAMES } = require('../constants/builtinTags');

// 식별자는 전부 실제 스키마가 받는 꼴(24글자 16진)이다 — 메모리 모델은 글자를 그대로 견주지만 진짜 조회는 꼴이 틀리면 던진다.
// 아래 "이 테스트가 쓰는 식별자는 …" 가 조회 조건을 진짜 모델에 넣어 본다
const hex = (pair) => pair.repeat(12);
const TEXT_WB_ID = hex('a0');
const GROUP_A = hex('e1');
const GROUP_SHARED = hex('e2');
const OWNER = hex('b1');
const READER = hex('c1');
const ADMIN = hex('c9');
const PROJECT_ID = hex('f1');
const PROJECT_TAG = hex('0a');
const OWNER_WORLDVIEW_TAG = hex('0b');
const DOC = {
  ownerPrivate: hex('d1'), ownerPrivateSp: hex('d2'), ownerLinked: hex('d3'), readerOwn: hex('d4'), readerOwnSp: hex('d5'), adminOwn: hex('d6'), adminOwnSp: hex('d7'), gone: hex('d9'),
};

// 표식 — 본문이 어디까지 갔는지 이것으로 센다
const OWNER_PRIVATE = 'CANARY_OWNER_PRIVATE_DOC';
const OWNER_PRIVATE_SP = 'CANARY_OWNER_PRIVATE_SYSTEM_PROMPT';
const OWNER_LINKED = 'CANARY_OWNER_PROJECT_WORLDVIEW';
const READER_OWN = 'CANARY_READER_OWN_DOC';
const READER_OWN_SP = 'CANARY_READER_OWN_SYSTEM_PROMPT';
const ADMIN_OWN = 'CANARY_ADMIN_OWN_DOC';
const ADMIN_OWN_SP = 'CANARY_ADMIN_OWN_SYSTEM_PROMPT';

const textWorkboard = () => ({
  _id: TEXT_WB_ID,
  name: '글 판',
  isActive: true,
  outputFormat: 'text',
  workboardType: 'prompt',
  allowedGroupIds: [GROUP_A],
  serverId: { _id: 'srv', isActive: true, serverType: 'OpenAI', serverUrl: 'https://llm.invalid', configuration: {} },
  additionalInputFields: [
    { name: 'base_model', type: 'string' },
    { name: 'system_prompt', type: 'string' },
  ],
  incrementUsage: jest.fn(async () => {}),
});

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/jobs', require('../routes/jobs'));
  return app;
}

let app;
let logSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  // 요청하는 사람은 공유 프로젝트의 독자다 (프로젝트 그룹에 속함, 주인은 아님)
  mockCurrentUser = { _id: READER, isAdmin: false, groupIds: [GROUP_A, GROUP_SHARED] };
  Project.docs = [{ _id: PROJECT_ID, userId: OWNER, tagId: PROJECT_TAG, allowedGroupIds: [GROUP_SHARED], isPublic: false }];
  Tag.docs = [
    { _id: OWNER_WORLDVIEW_TAG, userId: OWNER, name: BUILTIN_TAG_NAMES.WORLDVIEW },
    { _id: PROJECT_TAG, userId: OWNER, name: '프로젝트', isProjectTag: true },
  ];
  UploadedText.docs = [
    // 주인의 문서 — 프로젝트에 걸지 않은 것
    { _id: DOC.ownerPrivate, userId: OWNER, title: '비공개', content: OWNER_PRIVATE, tags: [] },
    { _id: DOC.ownerPrivateSp, userId: OWNER, title: '비공개 지침', content: OWNER_PRIVATE_SP, tags: [] },
    // 주인이 프로젝트에 걸어 둔 세계관 문서 (프로젝트 태그 + 세계관 태그)
    { _id: DOC.ownerLinked, userId: OWNER, title: '세계관', content: OWNER_LINKED, tags: [PROJECT_TAG, OWNER_WORLDVIEW_TAG] },
    // 요청한 사람의 문서
    { _id: DOC.readerOwn, userId: READER, title: '내 메모', content: READER_OWN, tags: [] },
    { _id: DOC.readerOwnSp, userId: READER, title: '내 지침', content: READER_OWN_SP, tags: [] },
  ];
  const doc = textWorkboard();
  Workboard.findById.mockImplementation(() => {
    const chain = { populate: () => chain, select: () => chain, lean: async () => ({ ...doc }), then: (r, j) => Promise.resolve(doc).then(r, j) };
    return chain;
  });
  ConversationJob.create.mockImplementation(async (fields) => ({ _id: 'conv-1', ...fields, save: jest.fn(async () => {}) }));
});
afterEach(() => logSpy.mockRestore());

const generatePrompt = (body) => request(app)
  .post('/api/jobs/generate-prompt')
  .send({ workboardId: TEXT_WB_ID, inputData: { userPrompt: '고양이', base_model: 'gpt-x', system_prompt: '판의 기본 지침' }, ...body });

// 저장되는 대화와 LLM 에 넘어간 메시지를 통째로 글로 — 표식이 어느 칸에 있든 잡힌다
const savedText = () => JSON.stringify(ConversationJob.create.mock.calls[0][0]);
const sentText = () => JSON.stringify(openAIChatService.completeStream.mock.calls[0][2]);

describe('요청이 식별자로 고른 문서 — 요청한 사람의 문서로만 풀린다', () => {
  test('읽을 수 있는 프로젝트를 함께 보내도 주인의 문서는 들어가지 않는다 (contextDocIds)', async () => {
    const res = await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate] });
    expect(res.status).toBe(200);
    expect(savedText()).not.toContain(OWNER_PRIVATE);
    expect(sentText()).not.toContain(OWNER_PRIVATE);
    expect(ConversationJob.create.mock.calls[0][0].worldviewContext).toBeUndefined();
  });

  test('읽을 수 있는 프로젝트를 함께 보내도 주인의 문서는 들어가지 않는다 (systemPromptDocId)', async () => {
    const res = await generatePrompt({ projectId: PROJECT_ID, systemPromptDocId: DOC.ownerPrivateSp });
    expect(res.status).toBe(200);
    expect(savedText()).not.toContain(OWNER_PRIVATE_SP);
    expect(sentText()).not.toContain(OWNER_PRIVATE_SP);
    // 판의 기본 지침으로 돈다
    expect(ConversationJob.create.mock.calls[0][0].workboardSystemPrompt).toBe('판의 기본 지침');
  });

  test('주인이 프로젝트에 걸어 둔 문서라도 식별자로 고르면 풀리지 않는다 — 그 길은 useWorldview 다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerLinked] });
    expect(savedText()).not.toContain(OWNER_LINKED);
    expect(sentText()).not.toContain(OWNER_LINKED);
  });

  test('섞어 보내면 내 문서만 들어간다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate, DOC.readerOwn] });
    expect(sentText()).toContain(READER_OWN);
    expect(sentText()).not.toContain(OWNER_PRIVATE);
    expect(ConversationJob.create.mock.calls[0][0].worldviewContext).toContain(READER_OWN);
  });

  test('내 문서는 프로젝트 없이도 들어간다', async () => {
    await generatePrompt({ contextDocIds: [DOC.readerOwn], systemPromptDocId: DOC.readerOwnSp });
    expect(sentText()).toContain(READER_OWN);
    expect(sentText()).toContain(READER_OWN_SP);
    expect(ConversationJob.create.mock.calls[0][0].workboardSystemPrompt).toContain(READER_OWN_SP);
  });

  test('풀지 못한 식별자는 개수와 사유를 로그에 남긴다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate, DOC.gone] });
    const line = logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes('job contextDocs'));
    expect(line).toContain('asked=2 found=0');
    expect(line).toContain('reason=owner_not_allowed');
    expect(line).toContain('reason=not_found');
  });

  test('문서 조회에 걸리는 소유자 조건은 언제나 요청한 사람 한 명이다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate], systemPromptDocId: DOC.ownerPrivateSp });
    // 사유 분류용 조회(소유자 조건 없이 _id 만 보고 userId 만 읽는다)를 빼면, 본문을 읽는 조회는 전부 요청자 범위다
    const bodyReads = [...UploadedText.find.mock.calls, ...UploadedText.findOne.mock.calls]
      .map((c) => c[0]).filter((f) => f.userId !== undefined);
    expect(bodyReads.length).toBe(2);
    for (const filter of bodyReads) expect(filter.userId).toEqual({ $in: [READER] });
  });

  // 관리자는 프로젝트를 다 읽는다. 그래도 식별자로 고른 문서의 범위는 넓어지지 않는다 — 요청한 사람이 누구든 그 사람의 문서다
  test('관리자가 요청해도 같다 — 프로젝트 주인의 문서로 넓어지지 않고, 관리자 자신의 문서는 들어간다', async () => {
    mockCurrentUser = { _id: ADMIN, isAdmin: true, groupIds: [] };
    UploadedText.docs.push({ _id: DOC.adminOwn, userId: ADMIN, title: '관리자 메모', content: ADMIN_OWN, tags: [] });
    const res = await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate, DOC.adminOwn], systemPromptDocId: DOC.ownerPrivateSp });
    expect(res.status).toBe(200);
    for (const text of [sentText(), savedText()]) {
      expect(text).toContain(ADMIN_OWN);
      expect(text).not.toContain(OWNER_PRIVATE);
      expect(text).not.toContain(OWNER_PRIVATE_SP);
    }
    expect(ConversationJob.create.mock.calls[0][0].workboardSystemPrompt).toBe('판의 기본 지침');
    expect(ConversationJob.create.mock.calls[0][0].worldviewContext).toContain(ADMIN_OWN);
    const bodyReads = [...UploadedText.find.mock.calls, ...UploadedText.findOne.mock.calls]
      .map((c) => c[0]).filter((f) => f.userId !== undefined);
    expect(bodyReads.length).toBe(2);
    for (const filter of bodyReads) expect(filter.userId).toEqual({ $in: [ADMIN] });
    // 대화의 주인도 관리자 자신이다
    expect(String(ConversationJob.create.mock.calls[0][0].userId)).toBe(ADMIN);

    // 관리자 자신의 지침 문서도 다른 사람의 것과 같이 쓰인다 — 관리자라고 요청자 범위의 조회가 달라지지 않는다
    UploadedText.docs.push({ _id: DOC.adminOwnSp, userId: ADMIN, title: '관리자 지침', content: ADMIN_OWN_SP, tags: [] });
    jest.clearAllMocks();
    const own = await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.adminOwn], systemPromptDocId: DOC.adminOwnSp });
    expect(own.status).toBe(200);
    for (const text of [sentText(), savedText()]) {
      expect(text).toContain(ADMIN_OWN);
      expect(text).toContain(ADMIN_OWN_SP);
    }
  });
});

// 메모리 모델은 식별자의 꼴을 보지 않는다. 위의 요청들이 만든 조회 조건을 진짜 모델에 넣어, 실제로도 던지지 않는 조건인지 본다
describe('이 테스트가 쓰는 식별자는 실제 스키마가 받는 꼴이다', () => {
  const REAL = {
    UploadedText: jest.requireActual('../models/UploadedText'),
    Project: jest.requireActual('../models/Project'),
    Tag: jest.requireActual('../models/Tag'),
  };
  const castAll = () => {
    let checked = 0;
    for (const [Mock, Real] of [[UploadedText, REAL.UploadedText], [Project, REAL.Project], [Tag, REAL.Tag]]) {
      for (const [filter] of [...Mock.find.mock.calls, ...Mock.findOne.mock.calls]) { Real.find(filter).cast(); checked += 1; }
      for (const [id] of Mock.findById.mock.calls) { Real.findById(id).cast(); checked += 1; }
    }
    return checked;
  };

  test('요청이 고른 문서 · 프로젝트의 세계관 — 조회 조건이 진짜 스키마를 지난다', async () => {
    expect((await generatePrompt({ projectId: PROJECT_ID, contextDocIds: [DOC.ownerPrivate, DOC.readerOwn, DOC.gone], systemPromptDocId: DOC.ownerPrivateSp })).status).toBe(200);
    expect(castAll()).toBeGreaterThanOrEqual(4);   // 프로젝트 · 고른 문서 · 못 찾은 문서의 사유 · 지침 문서
    jest.clearAllMocks();
    expect((await generatePrompt({ projectId: PROJECT_ID, useWorldview: true })).status).toBe(200);
    expect(castAll()).toBeGreaterThanOrEqual(3);   // 프로젝트 · 세계관 태그 · 세계관 문서
  });

  test('꼴이 틀린 식별자는 진짜 조회에서 던져진다 — 그래서 이 파일은 그런 식별자를 쓰지 않는다', () => {
    expect(() => REAL.UploadedText.find({ _id: { $in: ['doc-owner-private'] } }).cast()).toThrow(/Cast to ObjectId failed/);
    expect(() => REAL.Project.findById('p'.repeat(24)).cast()).toThrow(/Cast to ObjectId failed/);
  });
});

describe('프로젝트에 걸린 문서 — 주인이 걸어 둔 것은 독자의 요청에도 들어간다 (#923)', () => {
  test('useWorldview + 읽을 수 있는 프로젝트 → 프로젝트에 걸린 세계관 문서만', async () => {
    const res = await generatePrompt({ projectId: PROJECT_ID, useWorldview: true });
    expect(res.status).toBe(200);
    expect(sentText()).toContain(OWNER_LINKED);
    expect(sentText()).not.toContain(OWNER_PRIVATE);
    const saved = ConversationJob.create.mock.calls[0][0];
    expect(String(saved.projectId)).toBe(PROJECT_ID);
    expect(saved.tags.map(String)).toEqual([PROJECT_TAG]);
  });

  test('주인 자신이 요청해도 같다', async () => {
    mockCurrentUser = { _id: OWNER, isAdmin: false, groupIds: [GROUP_A] };
    await generatePrompt({ projectId: PROJECT_ID, useWorldview: true });
    expect(sentText()).toContain(OWNER_LINKED);
  });
});

// 대화에 다는 프로젝트의 태그도 다른 자리와 같은 곳이 정한다 (services/tagAccess) — 요청한 사람이 달 수 있는 태그일 때만 달린다
describe('새 대화에 달리는 프로젝트의 태그', () => {
  const saved = () => ConversationJob.create.mock.calls[0][0];
  const tagLines = () => logSpy.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith('[tagAccess]'));

  test('읽을 수 있는 프로젝트 → 그 프로젝트의 태그 하나. 푸는 곳을 한 번 지난다', async () => {
    expect((await generatePrompt({ projectId: PROJECT_ID })).status).toBe(200);
    expect(saved().tags).toEqual([PROJECT_TAG]);
    expect(tagLines()).toEqual(['[tagAccess] conversation project tag: asked=1 usable=1 dropped=0 droppedIds=']);
  });

  test('주인 자신이 요청해도 같다', async () => {
    mockCurrentUser = { _id: OWNER, isAdmin: false, groupIds: [GROUP_A] };
    expect((await generatePrompt({ projectId: PROJECT_ID })).status).toBe(200);
    expect(saved().tags).toEqual([PROJECT_TAG]);
  });

  test('프로젝트가 가리키는 태그 문서가 없으면 프로젝트는 남고 태그는 달리지 않는다', async () => {
    Tag.docs = Tag.docs.filter((tag) => tag._id !== PROJECT_TAG);
    expect((await generatePrompt({ projectId: PROJECT_ID })).status).toBe(200);
    expect(String(saved().projectId)).toBe(PROJECT_ID);
    expect(saved().tags).toEqual([]);
    expect(tagLines()).toEqual([`[tagAccess] conversation project tag: asked=1 usable=0 dropped=1 droppedIds=${PROJECT_TAG}`]);
  });

  test('태그 칸이 빈 프로젝트 · 프로젝트 없는 요청 → 태그 없음. 푸는 곳은 조회하지 않는다', async () => {
    Project.docs[0].tagId = null;
    expect((await generatePrompt({ projectId: PROJECT_ID })).status).toBe(200);
    expect((await generatePrompt({})).status).toBe(200);
    expect(ConversationJob.create.mock.calls.map(([fields]) => fields.tags)).toEqual([[], []]);
    expect(tagLines()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
  });

  test('요청 본문에 적은 태그는 대화에 달리지 않는다 — 이 요청이 받는 태그 칸은 없다', async () => {
    expect((await generatePrompt({ projectId: PROJECT_ID, tags: [OWNER_WORLDVIEW_TAG], inputData: { userPrompt: '고양이', base_model: 'gpt-x', tags: [OWNER_WORLDVIEW_TAG] } })).status).toBe(200);
    expect(saved().tags).toEqual([PROJECT_TAG]);
  });
});

describe('읽을 수 없는 프로젝트', () => {
  beforeEach(() => { mockCurrentUser = { _id: READER, isAdmin: false, groupIds: [GROUP_A] }; });   // 프로젝트 그룹에서 빠짐

  test('세계관이 들어가지 않고, 프로젝트 id · 태그도 대화에 남지 않는다', async () => {
    const res = await generatePrompt({ projectId: PROJECT_ID, useWorldview: true });
    expect(res.status).toBe(200);
    expect(sentText()).not.toContain(OWNER_LINKED);
    const saved = ConversationJob.create.mock.calls[0][0];
    expect(saved.projectId).toBeUndefined();
    expect(saved.tags).toEqual([]);
    expect(savedText()).not.toContain(PROJECT_ID);
  });

  test('없는 프로젝트도 같다', async () => {
    const res = await generatePrompt({ projectId: 'f'.repeat(24), useWorldview: true });
    expect(res.status).toBe(200);
    expect(ConversationJob.create.mock.calls[0][0].projectId).toBeUndefined();
  });
});
