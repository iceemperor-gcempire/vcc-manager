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

const TEXT_WB_ID = 'a'.repeat(24);
const GROUP_A = 'g'.repeat(24);
const GROUP_SHARED = 's'.repeat(24);
const OWNER = 'owner-1';
const READER = 'reader-1';
const PROJECT_ID = 'p'.repeat(24);
const PROJECT_TAG = 'tag-project';
const OWNER_WORLDVIEW_TAG = 'tag-owner-worldview';

// 표식 — 본문이 어디까지 갔는지 이것으로 센다
const OWNER_PRIVATE = 'CANARY_OWNER_PRIVATE_DOC';
const OWNER_PRIVATE_SP = 'CANARY_OWNER_PRIVATE_SYSTEM_PROMPT';
const OWNER_LINKED = 'CANARY_OWNER_PROJECT_WORLDVIEW';
const READER_OWN = 'CANARY_READER_OWN_DOC';
const READER_OWN_SP = 'CANARY_READER_OWN_SYSTEM_PROMPT';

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
  Tag.docs = [{ _id: OWNER_WORLDVIEW_TAG, userId: OWNER, name: BUILTIN_TAG_NAMES.WORLDVIEW }];
  UploadedText.docs = [
    // 주인의 문서 — 프로젝트에 걸지 않은 것
    { _id: 'doc-owner-private', userId: OWNER, title: '비공개', content: OWNER_PRIVATE, tags: [] },
    { _id: 'doc-owner-private-sp', userId: OWNER, title: '비공개 지침', content: OWNER_PRIVATE_SP, tags: [] },
    // 주인이 프로젝트에 걸어 둔 세계관 문서 (프로젝트 태그 + 세계관 태그)
    { _id: 'doc-owner-linked', userId: OWNER, title: '세계관', content: OWNER_LINKED, tags: [PROJECT_TAG, OWNER_WORLDVIEW_TAG] },
    // 요청한 사람의 문서
    { _id: 'doc-reader-own', userId: READER, title: '내 메모', content: READER_OWN, tags: [] },
    { _id: 'doc-reader-own-sp', userId: READER, title: '내 지침', content: READER_OWN_SP, tags: [] },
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
    const res = await generatePrompt({ projectId: PROJECT_ID, contextDocIds: ['doc-owner-private'] });
    expect(res.status).toBe(200);
    expect(savedText()).not.toContain(OWNER_PRIVATE);
    expect(sentText()).not.toContain(OWNER_PRIVATE);
    expect(ConversationJob.create.mock.calls[0][0].worldviewContext).toBeUndefined();
  });

  test('읽을 수 있는 프로젝트를 함께 보내도 주인의 문서는 들어가지 않는다 (systemPromptDocId)', async () => {
    const res = await generatePrompt({ projectId: PROJECT_ID, systemPromptDocId: 'doc-owner-private-sp' });
    expect(res.status).toBe(200);
    expect(savedText()).not.toContain(OWNER_PRIVATE_SP);
    expect(sentText()).not.toContain(OWNER_PRIVATE_SP);
    // 판의 기본 지침으로 돈다
    expect(ConversationJob.create.mock.calls[0][0].workboardSystemPrompt).toBe('판의 기본 지침');
  });

  test('주인이 프로젝트에 걸어 둔 문서라도 식별자로 고르면 풀리지 않는다 — 그 길은 useWorldview 다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: ['doc-owner-linked'] });
    expect(savedText()).not.toContain(OWNER_LINKED);
    expect(sentText()).not.toContain(OWNER_LINKED);
  });

  test('섞어 보내면 내 문서만 들어간다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: ['doc-owner-private', 'doc-reader-own'] });
    expect(sentText()).toContain(READER_OWN);
    expect(sentText()).not.toContain(OWNER_PRIVATE);
    expect(ConversationJob.create.mock.calls[0][0].worldviewContext).toContain(READER_OWN);
  });

  test('내 문서는 프로젝트 없이도 들어간다', async () => {
    await generatePrompt({ contextDocIds: ['doc-reader-own'], systemPromptDocId: 'doc-reader-own-sp' });
    expect(sentText()).toContain(READER_OWN);
    expect(sentText()).toContain(READER_OWN_SP);
    expect(ConversationJob.create.mock.calls[0][0].workboardSystemPrompt).toContain(READER_OWN_SP);
  });

  test('풀지 못한 식별자는 개수와 사유를 로그에 남긴다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: ['doc-owner-private', 'doc-gone'] });
    const line = logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.includes('job contextDocs'));
    expect(line).toContain('asked=2 found=0');
    expect(line).toContain('reason=owner_not_allowed');
    expect(line).toContain('reason=not_found');
  });

  test('문서 조회에 걸리는 소유자 조건은 언제나 요청한 사람 한 명이다', async () => {
    await generatePrompt({ projectId: PROJECT_ID, contextDocIds: ['doc-owner-private'], systemPromptDocId: 'doc-owner-private-sp' });
    // 사유 분류용 조회(소유자 조건 없이 _id 만 보고 userId 만 읽는다)를 빼면, 본문을 읽는 조회는 전부 요청자 범위다
    const bodyReads = [...UploadedText.find.mock.calls, ...UploadedText.findOne.mock.calls]
      .map((c) => c[0]).filter((f) => f.userId !== undefined);
    expect(bodyReads.length).toBe(2);
    for (const filter of bodyReads) expect(filter.userId).toEqual({ $in: [READER] });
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
