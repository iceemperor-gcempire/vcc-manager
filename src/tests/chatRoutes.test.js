/**
 * 채팅 API (#1284) — /api/chat
 * 대화는 본인 것만, 채팅 대화만. 메시지 보내기는 검증을 JSON 으로 끝낸 뒤 SSE 로 넘어간다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => ({
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  userHasWorkboardAccess: jest.requireActual('../middleware/auth').userHasWorkboardAccess,
  buildWorkboardAccessFilter: jest.requireActual('../middleware/auth').buildWorkboardAccessFilter,
}));
jest.mock('../models/Workboard', () => ({ find: jest.fn(), findById: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ find: jest.fn(), init: jest.fn(async () => {}), findOne: jest.fn(async () => null), findById: jest.fn(), findOneAndUpdate: jest.fn(), countDocuments: jest.fn(), create: jest.fn(), updateOne: jest.fn(async () => ({})), deleteOne: jest.fn(async () => ({ deletedCount: 1 })) }));
jest.mock('../models/ImageGenerationJob', () => ({ find: jest.fn(), updateMany: jest.fn(async () => ({ modifiedCount: 2 })) }));
jest.mock('../utils/visionImages', () => ({ MAX_IMAGES: 4 }));
jest.mock('../models/UploadedImage', () => ({ find: jest.fn() }));
jest.mock('../models/GeneratedImage', () => ({ find: jest.fn() }));
jest.mock('../models/ServerModelCache', () => ({ findOne: jest.fn(async () => ({ models: [{ filename: 'board-model' }, { filename: 'other-model' }] })) }));
jest.mock('../services/chatService', () => ({
  ...jest.requireActual('../services/chatService'),
  runChatTurn: jest.fn(),
}));
// 판정 파일은 실물이다 — 무엇을 어떤 쓰임으로 물었는지만 엿본다 (#1480)
jest.mock('../services/workboardUse', () => {
  const actual = jest.requireActual('../services/workboardUse');
  return { ...actual, loadWorkboard: jest.fn(actual.loadWorkboard) };
});

const Workboard = require('../models/Workboard');
const ConversationJob = require('../models/ConversationJob');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { runChatTurn, CHAT_SYSTEM_PROMPT } = require('../services/chatService');

const hex = (c) => c.charCodeAt(0).toString(16).padStart(2, '0').repeat(12);
const ME = hex('u');
const GROUP = hex('g');
const WB = hex('w');
const CONV = hex('c');
const IMG = hex('i');

const textBoard = (extra = {}) => ({
  _id: WB, name: '채팅 판', description: '', isActive: true, outputFormat: 'text', usageCount: 5, allowedGroupIds: [GROUP],
  serverId: { _id: hex('s'), name: 'Local', isActive: true, serverType: 'OpenAI Compatible', serverUrl: 'http://llm.invalid', configuration: {} },
  additionalInputFields: [{ name: 'base_model', type: 'baseModel', defaultValue: 'board-model' }, { name: 'input_images', type: 'image' }],
  ...extra,
});

const chatDoc = (extra = {}) => {
  const doc = {
    _id: CONV, userId: ME, workboardId: WB, kind: 'chat', title: '제목', status: 'completed', updatedAt: new Date(),
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }, { role: 'assistant', content: 'yo' }],
    save: jest.fn(async () => {}), deleteOne: jest.fn(async () => {}), populate: jest.fn(async () => {}),
    ...extra,
  };
  doc.toJSON = () => { const { save, deleteOne, populate, toJSON, ...plain } = doc; return plain; };
  return doc;
};

const chain = (result) => { const c = {}; for (const m of ['select', 'sort', 'skip', 'limit', 'populate']) c[m] = () => c; c.lean = async () => result; c.then = (res, rej) => Promise.resolve(result).then(res, rej); return c; };
const boardChain = (doc) => ({ populate: async () => doc });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/chat', require('../routes/chat'));
  return app;
}

const sseEvents = (text) => [...text.matchAll(/event: (\w+)\ndata: (.*)\n/g)].map((m) => [m[1], JSON.parse(m[2])]);

let app;
let logSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  mockCurrentUser = { _id: ME, isAdmin: false, groupIds: [GROUP] };
  Workboard.findById.mockImplementation(() => boardChain(textBoard()));
  // 응답에 붙이는 판의 조회 (attachBoards) — 기본은 대화 상대 판 하나. 앞 테스트가 정한 값에 기대지 않는다
  Workboard.find.mockReturnValue(chain([textBoard()]));
  ConversationJob.findOne.mockImplementation(async () => null);
  runChatTurn.mockImplementation(async ({ emit }) => { emit('token', { delta: '네' }); emit('done', { content: '네' }); return { ok: true }; });
  UploadedImage.find.mockReturnValue(chain([]));
  GeneratedImage.find.mockReturnValue(chain([]));
});
afterEach(() => logSpy.mockRestore());

describe('GET /workboards', () => {
  test('접근 가능한 텍스트 판 중 대화 상대로 쓸 수 있는 것만 — 전체 텍스트 판 수도 함께', async () => {
    Workboard.find.mockReturnValue(chain([
      textBoard(),
      textBoard({ _id: hex('x'), name: 'Gemini 판', usageCount: 3, serverId: { name: 'G', isActive: true, serverType: 'Gemini' } }),
      textBoard({ _id: hex('z'), name: '도구 호출 경로가 없는 서버', serverId: { name: 'D', isActive: true, serverType: 'd-ice-all' } }),
      textBoard({ _id: hex('y'), name: '꺼진 서버', serverId: { name: 'S', isActive: false, serverType: 'OpenAI' } }),
      textBoard({ _id: hex('v'), name: '기본 모델 없음', additionalInputFields: [{ name: 'base_model', type: 'baseModel' }] }),
    ]));
    const res = await request(app).get('/api/chat/workboards');
    expect(res.status).toBe(200);
    // 열 수 있는 판의 조건은 판정 파일의 것이다 — 켜짐 칸은 false 만 꺼진 것으로 읽는다 (#1480)
    expect(Workboard.find).toHaveBeenCalledWith({ allowedGroupIds: { $in: [GROUP] }, isActive: { $ne: false }, outputFormat: 'text' });
    expect(res.body.data.textWorkboards).toBe(5);
    expect(res.body.data.workboards).toEqual([
      { _id: WB, name: '채팅 판', description: '', usageCount: 5, model: 'board-model', canChooseModel: true, server: { _id: hex('s'), name: 'Local', serverType: 'OpenAI Compatible' }, acceptsImages: true },
      // Gemini 서버의 판도 대화 상대가 된다 (#769)
      { _id: hex('x'), name: 'Gemini 판', description: '', usageCount: 3, model: 'board-model', canChooseModel: true, server: { name: 'G', serverType: 'Gemini' }, acceptsImages: true },
      // 기본 모델이 없어도 모델을 고를 수 있는 판이면 나온다 — 새 대화에서 골라야 시작된다 (#1385)
      { _id: hex('v'), name: '기본 모델 없음', description: '', usageCount: 5, model: '', canChooseModel: true, server: { _id: hex('s'), name: 'Local', serverType: 'OpenAI Compatible' }, acceptsImages: false },
    ]);
  });

  test('기본 모델도 없고 모델을 고르는 칸도 없는 판은 나오지 않는다. 고르는 칸이 서버 목록형이 아니면 canChooseModel 은 false', async () => {
    Workboard.find.mockReturnValue(chain([
      textBoard({ _id: hex('v'), name: '모델 칸 없음', additionalInputFields: [] }),
      textBoard({ _id: hex('z'), name: '고정 선택지', additionalInputFields: [{ name: 'base_model', type: 'select', role: 'model', defaultValue: 'board-model' }] }),
    ]));
    const res = await request(app).get('/api/chat/workboards');
    expect(res.body.data.workboards.map((w) => [w.name, w.canChooseModel])).toEqual([['고정 선택지', false]]);
  });

  test('없으면 빈 목록 (화면이 만들라고 안내한다)', async () => {
    Workboard.find.mockReturnValue(chain([]));
    const res = await request(app).get('/api/chat/workboards');
    expect(res.body.data).toEqual({ workboards: [], textWorkboards: 0 });
  });
});

describe('대화 목록·상세·제목·삭제', () => {
  test('GET /sessions — 내 채팅 대화만 묻는다', async () => {
    ConversationJob.find.mockReturnValue(chain([{ _id: CONV, title: '제목' }]));
    ConversationJob.countDocuments.mockResolvedValue(1);
    const res = await request(app).get('/api/chat/sessions');
    expect(res.status).toBe(200);
    expect(ConversationJob.find).toHaveBeenCalledWith({ userId: ME, kind: 'chat' });
    expect(res.body.data.sessions).toEqual([{ _id: CONV, title: '제목', turnInProgress: false }]);
    expect(res.body.data.pagination).toEqual({ current: 1, pages: 1, total: 1 });
  });

  test.each([['-1000', 1], ['0', 30], ['5000', 100], ['abc', 30]])('GET /sessions — limit=%s 은 %s 로 읽는다 (음수로 상한을 넘기지 못한다)', async (given, used) => {
    const seen = {};
    const c = chain([]); c.limit = (n) => { seen.limit = n; return c; }; c.skip = (n) => { seen.skip = n; return c; };
    ConversationJob.find.mockReturnValue(c);
    ConversationJob.countDocuments.mockResolvedValue(0);
    await request(app).get(`/api/chat/sessions?limit=${given}&page=2`);
    expect(seen).toEqual({ limit: used, skip: used });
  });

  describe('GET /sessions — 이어 읽기 (#1342)', () => {
    const capture = () => {
      const seen = {};
      const c = chain([]); c.limit = (n) => { seen.limit = n; return c; }; c.skip = (n) => { seen.skip = n; return c; }; c.sort = (o) => { seen.sort = o; return c; };
      ConversationJob.find.mockImplementation((f) => { seen.filter = f; return c; });
      ConversationJob.countDocuments.mockResolvedValue(250);
      return seen;
    };
    const AT = '2026-11-01T00:00:00.000Z';

    test('before + beforeId — 그 항목보다 오래된 내 채팅 대화만, 건너뛰기 없이', async () => {
      const seen = capture();
      const res = await request(app).get(`/api/chat/sessions?before=${AT}&beforeId=${CONV}&limit=30&page=4`);
      expect(res.status).toBe(200);
      expect(seen.skip).toBe(0); // page 는 무시한다
      expect(seen.sort).toEqual({ updatedAt: -1, _id: -1 });
      expect(seen.filter.userId).toBe(ME);
      expect(seen.filter.kind).toBe('chat');
      expect(seen.filter.$or[0]).toEqual({ updatedAt: { $lt: new Date(AT) } });
      expect(seen.filter.$or[1].updatedAt).toEqual(new Date(AT));
      expect(String(seen.filter.$or[1]._id.$lt)).toBe(CONV);
      // 전체 수는 이어 읽기 조건 없이 센다 — 화면이 더 있는지 판단한다
      expect(ConversationJob.countDocuments).toHaveBeenCalledWith({ userId: ME, kind: 'chat' });
      expect(res.body.data.pagination.total).toBe(250);
    });

    test('beforeId 없이 before 만 — 그 시각보다 앞선 것만', async () => {
      const seen = capture();
      await request(app).get(`/api/chat/sessions?before=${AT}`);
      expect(seen.filter.$or).toEqual([{ updatedAt: { $lt: new Date(AT) } }]);
    });

    test.each([['before=어제', /before/], [`before=${AT}&beforeId=abc`, /beforeId/]])('틀린 값 %s 은 400 — 조건 없이 전부 읽지 않는다', async (query, message) => {
      capture();
      const res = await request(app).get(`/api/chat/sessions?${encodeURI(query)}`);
      expect(res.status).toBe(400);
      expect(res.body.message).toMatch(message);
      expect(ConversationJob.find).not.toHaveBeenCalled();
    });

    test('before 가 없으면 예전처럼 page 로 읽는다', async () => {
      const seen = capture();
      const res = await request(app).get('/api/chat/sessions?limit=30&page=2');
      expect(seen.skip).toBe(30);
      expect(seen.filter).toEqual({ userId: ME, kind: 'chat' });
      expect(res.body.data.pagination).toEqual({ current: 2, pages: 9, total: 250 });
    });
  });

  test('GET /sessions/:id — 대화와 그 대화에서 만든 내 작업', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: hex('j'), status: 'completed' }]));
    const res = await request(app).get(`/api/chat/sessions/${CONV}`);
    expect(res.status).toBe(200);
    expect(ImageGenerationJob.find).toHaveBeenCalledWith({ conversationId: CONV, userId: ME });
    expect(res.body.data.session.messages).toHaveLength(3);
    expect(res.body.data.jobs).toEqual([{ _id: hex('j'), status: 'completed' }]);
  });

  test('GET /sessions/:id/jobs — 그 대화에서 만든 내 작업만, 메시지는 싣지 않는다 (#1342)', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: hex('j'), status: 'processing' }]));
    const res = await request(app).get(`/api/chat/sessions/${CONV}/jobs`);
    expect(res.status).toBe(200);
    expect(ImageGenerationJob.find).toHaveBeenCalledWith({ conversationId: CONV, userId: ME });
    expect(res.body.data).toEqual({ jobs: [{ _id: hex('j'), status: 'processing' }] });
  });

  test('작업 오류 문구의 서버 주소는 가려서 보낸다 — 대화 상세와 작업 조회 둘 다 (#1342)', async () => {
    const failed = () => chain([{ _id: hex('j'), status: 'failed', error: { message: 'connect ECONNREFUSED 192.0.2.20:8188', code: 'X' } }, { _id: hex('k'), status: 'completed' }]);
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ImageGenerationJob.find.mockReturnValue(failed());
    const jobsOnly = await request(app).get(`/api/chat/sessions/${CONV}/jobs`);
    expect(jobsOnly.body.data.jobs[0].error).toEqual({ message: 'connect ECONNREFUSED [주소 가림]', code: 'X' });
    expect(jobsOnly.body.data.jobs[1].error).toBeUndefined();
    ImageGenerationJob.find.mockReturnValue(failed());
    const detail = await request(app).get(`/api/chat/sessions/${CONV}`);
    expect(detail.body.data.jobs[0].error.message).toBe('connect ECONNREFUSED [주소 가림]');
  });

  test.each([
    ['남의 대화', () => chatDoc({ userId: hex('9') })],
    ['채팅이 아닌 대화', () => chatDoc({ kind: undefined })],
    ['없는 대화', () => null],
  ])('GET /sessions/:id/jobs — %s 는 404, 작업을 읽지 않는다', async (_n, doc) => {
    ConversationJob.findById.mockResolvedValue(doc());
    const res = await request(app).get(`/api/chat/sessions/${CONV}/jobs`);
    expect(res.status).toBe(404);
    expect(ImageGenerationJob.find).not.toHaveBeenCalled();
  });

  describe('응답에 붙는 대화 상대 작업판 (#1444) — 지금의 접근 판정으로 붙는다', () => {
    const LABEL = { _id: WB, name: '채팅 판', outputFormat: 'text' };
    const jobOn = (workboardId) => ({ _id: hex('j'), status: 'completed', workboardId });
    const sessionsOf = (rows) => { const c = chain(rows); c.populate = jest.fn(() => c); ConversationJob.find.mockReturnValue(c); ConversationJob.countDocuments.mockResolvedValue(rows.length); return c; };
    const jobsOf = (rows) => { const c = chain(rows); c.populate = jest.fn(() => c); ImageGenerationJob.find.mockReturnValue(c); return c; };

    test('접근할 수 있는 판은 이름표로 — 조회에서 판을 붙여 읽지 않는다', async () => {
      const sessions = sessionsOf([{ _id: CONV, title: '제목', workboardId: WB }]);
      const list = await request(app).get('/api/chat/sessions');
      expect(list.body.data.sessions[0].workboardId).toEqual(LABEL);
      expect(sessions.populate).not.toHaveBeenCalled();

      const doc = chatDoc();
      ConversationJob.findById.mockResolvedValue(doc);
      const jobs = jobsOf([jobOn(WB)]);
      const one = await request(app).get(`/api/chat/sessions/${CONV}`);
      expect(one.body.data.session.workboardId).toEqual(LABEL);
      expect(one.body.data.jobs[0].workboardId).toEqual(LABEL);
      expect(doc.populate).not.toHaveBeenCalled();
      // 작업의 결과물은 붙여 읽는다 — 판은 아니다
      expect(jobs.populate.mock.calls.map(([path]) => path)).toEqual(['resultImages', 'resultVideos', 'resultAudios']);
      // 판은 요청한 식별자로 묻는다
      expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB] } });
    });

    test('접근 그룹에서 빠진 판은 식별자만 — 내 대화 · 내 작업이어도 이름을 싣지 않는다', async () => {
      mockCurrentUser = { _id: ME, isAdmin: false, groupIds: [] };
      sessionsOf([{ _id: CONV, title: '제목', workboardId: WB }]);
      expect((await request(app).get('/api/chat/sessions')).body.data.sessions[0].workboardId).toEqual({ _id: WB });

      ConversationJob.findById.mockResolvedValue(chatDoc());
      jobsOf([jobOn(WB)]);
      const one = await request(app).get(`/api/chat/sessions/${CONV}`);
      expect(one.status).toBe(200);
      expect(one.body.data.session.workboardId).toEqual({ _id: WB });
      expect(one.body.data.jobs[0].workboardId).toEqual({ _id: WB });
      expect(JSON.stringify(one.body)).not.toContain('채팅 판');
      // 대화 자체는 그대로 읽힌다
      expect(one.body.data.session.messages).toHaveLength(3);
    });

    test('지워진 판은 null', async () => {
      Workboard.find.mockReturnValue(chain([]));
      sessionsOf([{ _id: CONV, title: '제목', workboardId: WB }]);
      expect((await request(app).get('/api/chat/sessions')).body.data.sessions[0].workboardId).toBeNull();

      ConversationJob.findById.mockResolvedValue(chatDoc());
      jobsOf([jobOn(WB)]);
      const one = await request(app).get(`/api/chat/sessions/${CONV}`);
      expect(one.body.data.session.workboardId).toBeNull();
      expect(one.body.data.jobs[0].workboardId).toBeNull();
    });

    test('관리자는 접근 그룹과 무관하게 이름표를 받는다', async () => {
      mockCurrentUser = { _id: ME, isAdmin: true, groupIds: [] };
      sessionsOf([{ _id: CONV, title: '제목', workboardId: WB }]);
      expect((await request(app).get('/api/chat/sessions')).body.data.sessions[0].workboardId).toEqual(LABEL);
    });

    test('남의 대화는 404 — 판을 읽지 않는다', async () => {
      ConversationJob.findById.mockResolvedValue(chatDoc({ userId: hex('o') }));
      const res = await request(app).get(`/api/chat/sessions/${CONV}`);
      expect(res.status).toBe(404);
      expect(Workboard.find).not.toHaveBeenCalled();
    });
  });

  test('응답을 받는 중인지는 서버가 알려 준다 — 오래 멈춘 processing 은 아니다 (#1288)', async () => {
    ImageGenerationJob.find.mockReturnValue(chain([]));
    ConversationJob.findById.mockResolvedValue(chatDoc({ status: 'processing', updatedAt: new Date() }));
    expect((await request(app).get(`/api/chat/sessions/${CONV}`)).body.data.turnInProgress).toBe(true);
    ConversationJob.findById.mockResolvedValue(chatDoc({ status: 'processing', updatedAt: new Date(Date.now() - 11 * 60 * 1000) }));
    expect((await request(app).get(`/api/chat/sessions/${CONV}`)).body.data.turnInProgress).toBe(false);
    ConversationJob.find.mockReturnValue(chain([{ _id: CONV, status: 'processing', updatedAt: new Date() }]));
    ConversationJob.countDocuments.mockResolvedValue(1);
    expect((await request(app).get('/api/chat/sessions')).body.data.sessions[0].turnInProgress).toBe(true);
  });

  test.each([
    ['남의 대화', () => chatDoc({ userId: hex('o') })],
    ['채팅이 아닌 대화', () => chatDoc({ kind: 'prompt' })],
    ['없는 대화', () => null],
  ])('%s 는 404 — 상세·제목·삭제 모두', async (_, make) => {
    ConversationJob.findById.mockImplementation(async () => make());
    expect((await request(app).get(`/api/chat/sessions/${CONV}`)).status).toBe(404);
    expect((await request(app).patch(`/api/chat/sessions/${CONV}`).send({ title: 'x' })).status).toBe(404);
    expect((await request(app).delete(`/api/chat/sessions/${CONV}`)).status).toBe(404);
    expect(ConversationJob.updateOne).not.toHaveBeenCalled();
    expect(ImageGenerationJob.updateMany).not.toHaveBeenCalled();
  });

  test('형식이 틀린 id 는 DB 를 묻지 않고 404', async () => {
    expect((await request(app).get('/api/chat/sessions/all')).status).toBe(404);
    expect(ConversationJob.findById).not.toHaveBeenCalled();
  });

  test('PATCH — 제목만 바꾼다 (문서 전체를 저장하지 않는다)', async () => {
    const doc = chatDoc();
    ConversationJob.findById.mockResolvedValue(doc);
    const res = await request(app).patch(`/api/chat/sessions/${CONV}`).send({ title: '  새 제목  ' });
    expect(res.status).toBe(200);
    expect(ConversationJob.updateOne).toHaveBeenCalledWith({ _id: CONV }, { $set: { title: '새 제목' } }, { timestamps: false });
    expect(doc.save).not.toHaveBeenCalled();
    expect((await request(app).patch(`/api/chat/sessions/${CONV}`).send({ title: '   ' })).status).toBe(400);
    expect((await request(app).patch(`/api/chat/sessions/${CONV}`).send({ title: 'a'.repeat(201) })).status).toBe(400);
  });

  test('DELETE — 대화를 지우고 작업은 연결만 끊는다', async () => {
    const doc = chatDoc();
    ConversationJob.findById.mockResolvedValue(doc);
    const res = await request(app).delete(`/api/chat/sessions/${CONV}`);
    expect(res.status).toBe(200);
    expect(ConversationJob.deleteOne).toHaveBeenCalledWith(expect.objectContaining({ _id: doc._id, $or: expect.any(Array) }));
    // 그 대화 주인의 작업만 연결을 끊는다 (#1378)
    expect(ImageGenerationJob.updateMany).toHaveBeenCalledWith({ conversationId: doc._id, userId: doc.userId }, { $unset: { conversationId: 1 } });
  });

  test('DELETE — 형식이 틀린 id 는 404 (조회가 던져 500 이 되지 않는다)', async () => {
    ConversationJob.findById.mockClear();
    const res = await request(app).delete('/api/chat/sessions/abc');
    expect(res.status).toBe(404);
    expect(ConversationJob.findById).not.toHaveBeenCalled();
  });

  test('DELETE — 응답을 받는 중이면 409', async () => {
    const doc = chatDoc({ status: 'processing', updatedAt: new Date() });
    ConversationJob.findById.mockResolvedValue(doc);
    expect((await request(app).delete(`/api/chat/sessions/${CONV}`)).status).toBe(409);
    expect(ConversationJob.deleteOne).not.toHaveBeenCalled();
  });
});

describe('DELETE /sessions/:id — 경합 (#1288)', () => {
  test('조건 삭제가 0건 — 대화가 남아 있으면 409, 이미 없으면 404', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ConversationJob.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
    ConversationJob.countDocuments.mockResolvedValueOnce(1);
    expect((await request(app).delete(`/api/chat/sessions/${CONV}`)).status).toBe(409);
    ConversationJob.deleteOne.mockResolvedValueOnce({ deletedCount: 0 });
    ConversationJob.countDocuments.mockResolvedValueOnce(0);
    expect((await request(app).delete(`/api/chat/sessions/${CONV}`)).status).toBe(404);
    expect(ImageGenerationJob.updateMany).not.toHaveBeenCalled();
  });

  test('작업 연결 끊기가 실패해도 삭제는 성공이다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ImageGenerationJob.updateMany.mockRejectedValueOnce(new Error('db down'));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    expect((await request(app).delete(`/api/chat/sessions/${CONV}`)).status).toBe(200);
    errSpy.mockRestore();
  });
});

describe('idleTurnFilter 는 isTurnInProgress 의 정확한 부정이다 (#1288)', () => {
  const { isTurnInProgress, idleTurnFilter, STALE_TURN_MS } = require('../utils/conversationView');
  // 이 조건에 쓰인 연산자만 아는 작은 판정기 — null 은 Mongo 처럼 없는 필드도 맞는다
  const matches = (doc, q) => Object.entries(q).every(([k, v]) => {
    if (k === '$or') return v.some((sub) => matches(doc, sub));
    const val = doc[k];
    if (v === null) return val === null || val === undefined;
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$ne' in v) return val !== v.$ne;
      if ('$lte' in v) return val instanceof Date && val.getTime() <= v.$lte.getTime();
    }
    return val === v;
  });
  const now = Date.UTC(2026, 10, 23);
  const at = (ms) => new Date(now - ms);
  test.each([
    ['끝난 대화', { status: 'completed', updatedAt: at(0) }],
    ['status 없음', { updatedAt: at(0) }],
    ['방금 잡힌 턴', { status: 'processing', updatedAt: at(1000) }],
    ['경계 바로 안', { status: 'processing', updatedAt: at(STALE_TURN_MS - 1) }],
    ['경계', { status: 'processing', updatedAt: at(STALE_TURN_MS) }],
    ['오래 멈춘 턴', { status: 'processing', updatedAt: at(STALE_TURN_MS + 1) }],
    ['updatedAt 없음, createdAt 최근', { status: 'processing', createdAt: at(1000) }],
    ['updatedAt 없음, createdAt 오래됨', { status: 'processing', createdAt: at(STALE_TURN_MS * 2) }],
    ['시각이 둘 다 없음', { status: 'processing' }],
  ])('%s', (_, doc) => {
    expect(matches(doc, idleTurnFilter(now))).toBe(!isTurnInProgress(doc, now));
  });
});

describe('POST /messages', () => {
  const send = (body) => request(app).post('/api/chat/messages').send(body);

  describe('새 대화의 모델 고르기 (#1385)', () => {
    beforeEach(() => ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc })));

    test('그 판의 선택 목록에 있는 모델을 고르면 그 모델로 대화가 만들어진다', async () => {
      const res = await send({ workboardId: WB, text: 'hi', model: 'other-model' });
      expect(res.status).toBe(200);
      expect(ConversationJob.create.mock.calls[0][0].model).toBe('other-model');
    });

    test.each([
      ['목록에 없는 모델', 'no-such-model'],
      ['배열', ['other-model']],
      ['객체', { value: 'other-model' }],
      ['숫자', 7],
    ])('%s 은(는) 400 — 대화를 만들지 않고 턴도 돌지 않는다', async (_, model) => {
      const res = await send({ workboardId: WB, text: 'hi', model });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('CHAT_MODEL_REJECTED'); // 화면이 기억해 둔 낡은 선택을 지우는 신호
      expect(ConversationJob.create).not.toHaveBeenCalled();
      expect(runChatTurn).not.toHaveBeenCalled();
    });

    test('기본 모델이 없는 판은 모델을 골라야 시작된다', async () => {
      Workboard.findById.mockImplementation(() => boardChain(textBoard({ additionalInputFields: [{ name: 'base_model', type: 'baseModel' }] })));
      const none = await send({ workboardId: WB, text: 'hi' });
      expect(none.status).toBe(400);
      expect(none.body.message).toContain('모델을 골라 주세요');
      expect((await send({ workboardId: WB, text: 'hi', model: 'other-model' })).status).toBe(200);
      expect(ConversationJob.create.mock.calls[0][0].model).toBe('other-model');
    });

    test('이어가는 대화에 model 을 보내도 대화의 모델은 바뀌지 않는다 — 검증도 하지 않는다', async () => {
      const existing = chatDoc({ model: 'board-model' });
      ConversationJob.findOne.mockImplementation(async () => existing);
      ConversationJob.findOneAndUpdate.mockImplementation(async () => existing);
      const res = await send({ sessionId: CONV, text: 'hi', model: 'no-such-model' });
      expect(res.status).toBe(200);
      expect(ConversationJob.create).not.toHaveBeenCalled();
      const update = ConversationJob.findOneAndUpdate.mock.calls[0][1];
      expect(JSON.stringify(update)).not.toContain('no-such-model');
      expect(runChatTurn.mock.calls[0][0].conversation.model).toBe('board-model');
    });
  });

  test('새 대화 — 채팅 대화로 만들고 SSE 로 session → 턴 이벤트', async () => {
    ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc }));
    const res = await send({ workboardId: WB, text: '  고양이 그려 줘  ' });

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    const created = ConversationJob.create.mock.calls[0][0];
    expect(created).toMatchObject({ userId: ME, workboardId: WB, kind: 'chat', title: '고양이 그려 줘', model: 'board-model', serverType: 'OpenAI Compatible', status: 'processing' });
    expect(created.messages.map((m) => [m.role, m.content])).toEqual([['system', CHAT_SYSTEM_PROMPT], ['user', '고양이 그려 줘']]);
    expect(sseEvents(res.text)).toEqual([
      ['session', { sessionId: CONV, title: '고양이 그려 줘' }],
      ['token', { delta: '네' }],
      ['done', { content: '네' }],
    ]);
    expect(runChatTurn.mock.calls[0][0]).toMatchObject({ user: mockCurrentUser });
  });

  test('이어가기 — 턴 잡기와 메시지 붙이기를 한 번의 갱신으로. 판은 대화에 저장된 것', async () => {
    const doc = chatDoc({ status: 'failed', error: { message: 'x' } });
    const claimed = chatDoc({ status: 'processing' });
    ConversationJob.findById.mockResolvedValue(doc);
    ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
    const res = await send({ sessionId: CONV, workboardId: hex('z'), text: '하나 더' });
    expect(res.status).toBe(200);
    expect(Workboard.findById).toHaveBeenCalledWith(WB);
    const [filter, update, options] = ConversationJob.findOneAndUpdate.mock.calls[0];
    expect(filter._id).toBe(CONV);
    // 주인도 조건이다 — 턴 안의 판정은 이 갱신이 돌려준 문서의 주인으로 한다 (#1480)
    expect(filter.userId).toBe(ME);
    expect(filter.$or[0]).toEqual({ status: { $ne: 'processing' } });
    expect(filter.$or[1].updatedAt.$lte).toBeInstanceOf(Date);
    expect(update.$push.messages).toMatchObject({ role: 'user', content: '하나 더', attachments: [] });
    expect(update.$set).toEqual({ status: 'processing', turnToken: expect.any(String) });
    // 그 표를 턴에 넘긴다 — 넘겨받기 당한 실행을 가려낸다 (#1397)
    expect(runChatTurn.mock.calls[0][0].turnToken).toBe(update.$set.turnToken);
    expect(update.$unset).toEqual({ error: 1 });
    expect(options).toEqual({ new: true });
    expect(doc.save).not.toHaveBeenCalled();
    expect(runChatTurn.mock.calls[0][0].conversation).toBe(claimed); // 갱신된 문서로 턴을 돌린다
    expect(ConversationJob.create).not.toHaveBeenCalled();
  });

  test('동시에 온 요청이 턴을 먼저 잡았으면 409 (검사는 통과했어도 갱신이 못 잡는다)', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ConversationJob.findOneAndUpdate.mockResolvedValue(null);
    const res = await send({ sessionId: CONV, text: '하나 더' });
    expect(res.status).toBe(409);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('이미지 첨부 — 올린 것·만든 것 모두 내 것만, 받은 순서대로 id 와 주소를 남긴다', async () => {
    const GEN = hex('k');
    UploadedImage.find.mockReturnValue(chain([{ _id: IMG, url: '/uploads/a.png' }]));
    GeneratedImage.find.mockReturnValue(chain([{ _id: GEN, url: '/uploads/generated/b.png' }]));
    ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc }));
    const res = await send({ workboardId: WB, text: '이걸 영상으로', imageIds: [GEN, IMG] });
    expect(res.status).toBe(200);
    expect(UploadedImage.find).toHaveBeenCalledWith({ _id: { $in: [GEN, IMG] }, userId: ME });
    expect(GeneratedImage.find).toHaveBeenCalledWith({ _id: { $in: [GEN, IMG] }, userId: ME });
    expect(ConversationJob.create.mock.calls[0][0].messages[1].attachments).toEqual([
      { imageId: GEN, url: '/uploads/generated/b.png' }, { imageId: IMG, url: '/uploads/a.png' },
    ]);
  });

  test('내 것이 아닌 이미지가 섞이면 400 — 조용히 빼지 않는다', async () => {
    UploadedImage.find.mockReturnValue(chain([{ _id: IMG, url: '/uploads/a.png' }]));
    const res = await send({ workboardId: WB, text: '이걸 영상으로', imageIds: [IMG, hex('q')] });
    expect(res.status).toBe(400);
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['빈 메시지', { workboardId: WB, text: '   ' }],
    ['너무 긴 메시지', { workboardId: WB, text: 'a'.repeat(20001) }],
    ['새 대화인데 판이 없음', { text: 'hi' }],
    ['이미지 5장', { workboardId: WB, text: 'hi', imageIds: [IMG, IMG, IMG, IMG, IMG] }],
    ['형식이 틀린 이미지 id', { workboardId: WB, text: 'hi', imageIds: ['img-1'] }],
  ])('%s → 400, 턴을 돌리지 않는다', async (_, body) => {
    const res = await send(body);
    expect(res.status).toBe(400);
    expect(runChatTurn).not.toHaveBeenCalled();
    expect(ConversationJob.create).not.toHaveBeenCalled();
  });

  test('같은 대화에 턴이 돌고 있으면 409 — 메시지를 붙이지 않는다', async () => {
    const doc = chatDoc({ status: 'processing', updatedAt: new Date() });
    ConversationJob.findById.mockResolvedValue(doc);
    const res = await send({ sessionId: CONV, text: '하나 더' });
    expect(res.status).toBe(409);
    expect(ConversationJob.findOneAndUpdate).not.toHaveBeenCalled();
  });

  test('오래 processing 에 머문 대화(죽은 턴)는 다시 받는다', async () => {
    const doc = chatDoc({ status: 'processing', updatedAt: new Date(Date.now() - 11 * 60 * 1000) });
    ConversationJob.findById.mockResolvedValue(doc);
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
    expect((await send({ sessionId: CONV, text: '하나 더' })).status).toBe(200);
  });

  test('남의 대화·채팅이 아닌 대화로는 못 잇는다 (404)', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc({ userId: hex('o') }));
    expect((await send({ sessionId: CONV, text: 'hi' })).status).toBe(404);
    ConversationJob.findById.mockResolvedValue(chatDoc({ kind: undefined }));
    expect((await send({ sessionId: CONV, text: 'hi' })).status).toBe(404);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['권한 없는 판', () => textBoard({ allowedGroupIds: [hex('n')] }), 404],
    ['없는 판', () => null, 404],
    ['이미지 판', () => textBoard({ outputFormat: 'image' }), 400],
    ['도구 호출 경로가 없는 서버의 판', () => textBoard({ serverId: { isActive: true, serverType: 'd-ice-all' } }), 400],
    ['꺼진 판', () => textBoard({ isActive: false }), 400],
    // 판정 파일의 실행 판정을 지난다 (#1480) — 서버가 꺼졌거나 없는 판도 대화 상대가 못 된다
    ['서버가 꺼진 판', () => textBoard({ serverId: { name: 'Local', isActive: false, serverType: 'OpenAI Compatible' } }), 400],
    ['서버가 없는 판', () => textBoard({ serverId: null }), 400],
  ])('대화 상대로 못 쓰는 판: %s', async (_, make, status) => {
    Workboard.findById.mockImplementation(() => boardChain(make()));
    const res = await send({ workboardId: WB, text: 'hi' });
    expect(res.status).toBe(status);
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('대화 상대의 확인은 판정 파일의 실행 판정이다 — 요청한 사용자로, 새 대화는 고른 판 · 이어가기는 대화에 저장된 판 (#1480)', async () => {
    const { loadWorkboard } = require('../services/workboardUse');
    await send({ workboardId: WB, text: 'hi' });
    expect(loadWorkboard.mock.calls.map(([who, wbId, use]) => [who, String(wbId), use])).toEqual([[mockCurrentUser, WB, 'run']]);
    loadWorkboard.mockClear();
    ConversationJob.findById.mockResolvedValue(chatDoc({ workboardId: hex('s') }));
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing', workboardId: hex('s') }));
    // 판정이 읽은 그 문서(서버를 붙여 읽은 것)가 그대로 턴으로 간다 — 턴은 그 서버를 기준으로 돈다. 읽을 때마다 다른 객체를 주어
    // 판정 뒤에 판을 다시 읽어 넘기는 회귀를 가른다
    const reads = [];
    Workboard.findById.mockImplementation(() => { const doc = textBoard({ _id: hex('s') }); reads.push(doc); return boardChain(doc); });
    runChatTurn.mockClear();
    await send({ sessionId: CONV, workboardId: WB, text: 'hi' });
    expect(loadWorkboard.mock.calls.map(([who, wbId, use]) => [who, String(wbId), use])).toEqual([[mockCurrentUser, hex('s'), 'run']]);
    expect(reads).toHaveLength(1);
    expect(runChatTurn.mock.calls[0][0].workboard).toBe(reads[0]);
  });

  test('이어가기 — 대화에 저장된 판에 접근할 수 없게 됐으면 400, 턴을 돌리지 않는다 (#1480)', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    Workboard.findById.mockImplementation(() => boardChain(textBoard({ allowedGroupIds: [hex('n')] })));
    const res = await send({ sessionId: CONV, text: 'hi' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('대화 상대 작업판을 쓸 수 없습니다.');
    expect(ConversationJob.findOneAndUpdate).not.toHaveBeenCalled();
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('판에 기본 모델이 없으면 400', async () => {
    Workboard.findById.mockImplementation(() => boardChain(textBoard({ additionalInputFields: [] })));
    const res = await send({ workboardId: WB, text: 'hi' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/기본 모델/);
  });

  test('턴이 던져도 스트림을 error 이벤트로 닫는다', async () => {
    ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc }));
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    runChatTurn.mockRejectedValue(new Error('unexpected'));
    const res = await send({ workboardId: WB, text: 'hi' });
    errSpy.mockRestore();
    expect(res.status).toBe(200);
    const events = sseEvents(res.text);
    expect(events[events.length - 1]).toEqual(['error', { message: 'unexpected' }]);
  });
});

describe('POST /messages — 같은 전송 요청은 한 번만 받는다 (#1297)', () => {
  const send = (body) => request(app).post('/api/chat/messages').send(body);
  const RID = '3f0c9a52-7b1e-4d7a-9a51-0c2f6f1f9b10';
  const duplicateOf = (sessionId, title = '제목') => [['session', { sessionId, title }], ['duplicate', { sessionId }]];
  const nothingDone = () => {
    expect(runChatTurn).not.toHaveBeenCalled();
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(ConversationJob.findOneAndUpdate).not.toHaveBeenCalled();
  };

  test('새 대화 — 요청 id 를 대화와 사용자 메시지에 남긴다', async () => {
    ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc }));
    const res = await send({ workboardId: WB, text: '고양이', requestId: RID });
    expect(res.status).toBe(200);
    expect(ConversationJob.findOne).toHaveBeenCalledWith({ userId: ME, kind: 'chat', chatRequestId: RID }); // 내 것 안에서만 찾는다
    // 색인이 준비된 뒤에 찾고 만든다 — 배포 직후 색인 없이 동시에 온 같은 요청이 둘 다 통과하지 않게
    expect(ConversationJob.init.mock.invocationCallOrder[0]).toBeLessThan(ConversationJob.findOne.mock.invocationCallOrder[0]);
    const created = ConversationJob.create.mock.calls[0][0];
    expect(created.chatRequestId).toBe(RID);
    expect(created.messages[1]).toMatchObject({ role: 'user', requestId: RID });
    expect(created.messages[0]).not.toHaveProperty('requestId');
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  test('새 대화 — 같은 요청이 다시 오면 이미 만든 대화를 돌려주고, 대화도 턴(생성 작업)도 다시 만들지 않는다', async () => {
    ConversationJob.findOne.mockResolvedValue(chatDoc({ chatRequestId: RID }));
    const res = await send({ workboardId: WB, text: '고양이', requestId: RID });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/event-stream/);
    expect(sseEvents(res.text)).toEqual(duplicateOf(CONV));
    nothingDone();
  });

  test('새 대화 — 동시에 온 같은 요청: 만들기가 색인에 걸리면 먼저 만든 대화를 돌려준다', async () => {
    ConversationJob.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(chatDoc({ chatRequestId: RID }));
    ConversationJob.create.mockRejectedValue(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));
    const res = await send({ workboardId: WB, text: '고양이', requestId: RID });
    expect(res.status).toBe(200);
    expect(sseEvents(res.text)).toEqual(duplicateOf(CONV));
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('새 대화 — 만들기가 다른 이유로 실패하면 중복으로 읽지 않는다', async () => {
    ConversationJob.create.mockRejectedValue(new Error('db down'));
    const res = await send({ workboardId: WB, text: '고양이', requestId: RID });
    expect(res.status).toBe(500);
    // 요청 id 없이 온 중복 키 오류도 마찬가지 — 돌려줄 대화를 특정할 수 없다
    ConversationJob.create.mockRejectedValue(Object.assign(new Error('E11000'), { code: 11000 }));
    expect((await send({ workboardId: WB, text: '고양이' })).status).toBe(500);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('이어가기 — 그 요청의 메시지가 이미 있으면 다시 붙이지 않는다. 턴이 아직 돌고 있어도 409 가 아니다', async () => {
    const withIt = (extra) => chatDoc({ messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '하나 더', requestId: RID }], ...extra });
    for (const state of [{ status: 'completed' }, { status: 'processing', updatedAt: new Date() }, { status: 'failed' }]) {
      jest.clearAllMocks();
      ConversationJob.findById.mockResolvedValue(withIt(state));
      const res = await send({ sessionId: CONV, text: '하나 더', requestId: RID });
      expect(res.status).toBe(200);
      expect(sseEvents(res.text)).toEqual(duplicateOf(CONV));
      nothingDone();
    }
  });

  test('이어가기 — 새 요청은 "그 요청 id 의 메시지가 없을 때만" 붙는 조건으로 턴을 잡는다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
    const res = await send({ sessionId: CONV, text: '하나 더', requestId: RID });
    expect(res.status).toBe(200);
    const [filter, update] = ConversationJob.findOneAndUpdate.mock.calls[0];
    expect(filter['messages.requestId']).toEqual({ $ne: RID });
    expect(filter.$or).toBeDefined(); // 턴 조건도 그대로
    expect(update.$push.messages.requestId).toBe(RID);
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  test('이어가기 — 동시에 온 같은 요청: 갱신을 못 잡았고 그 요청의 메시지가 올라가 있으면 중복, 아니면 409', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ConversationJob.findOneAndUpdate.mockResolvedValue(null);
    ConversationJob.findOne.mockResolvedValueOnce(chatDoc());
    const dup = await send({ sessionId: CONV, text: '하나 더', requestId: RID });
    expect(sseEvents(dup.text)).toEqual(duplicateOf(CONV));
    expect(ConversationJob.findOne).toHaveBeenCalledWith({ _id: CONV, userId: ME, 'messages.requestId': RID });

    const busy = await send({ sessionId: CONV, text: '하나 더', requestId: RID }); // findOne → null: 다른 요청이 턴을 잡은 것
    expect(busy.status).toBe(409);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('다른 요청 id 면 같은 글이어도 새 메시지다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc({ messages: [{ role: 'user', content: '하나 더', requestId: 'other-request-1' }] }));
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
    const res = await send({ sessionId: CONV, text: '하나 더', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
  });

  test('요청 id 없이 보내면 예전과 같다 — 조건도 표식도 붙지 않는다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc());
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
    await send({ sessionId: CONV, text: '하나 더' });
    const [filter, update] = ConversationJob.findOneAndUpdate.mock.calls[0];
    expect(filter).not.toHaveProperty('messages.requestId');
    expect(update.$push.messages).not.toHaveProperty('requestId');
    expect(ConversationJob.findOne).not.toHaveBeenCalled();
  });

  test.each([
    ['숫자', 12345678], ['객체', { $ne: null }], ['배열', ['a']], ['빈 글자', ''], ['짧음', 'abc'], ['긴 것', 'a'.repeat(65)], ['허용 밖 글자', 'abc def 123 $'], ['null', null],
  ])('형식이 틀린 요청 id (%s) 는 400 — 조회 조건에 넣지 않는다', async (_n, requestId) => {
    const res = await send({ workboardId: WB, text: '고양이', requestId });
    expect(res.status).toBe(400);
    expect(ConversationJob.findOne).not.toHaveBeenCalled();
    nothingDone();
  });

  test('남의 대화로는 요청 id 가 같아도 404 — 중복 응답으로 대화가 있는지 알려 주지 않는다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc({ userId: hex('9'), messages: [{ role: 'user', content: 'x', requestId: RID }] }));
    const res = await send({ sessionId: CONV, text: '하나 더', requestId: RID });
    expect(res.status).toBe(404);
    nothingDone();
  });
});

describe('POST /messages — 메시지만 올라가고 턴이 죽은 요청을 다시 보내면 그 턴을 이어 돌린다 (#1297)', () => {
  const send = (body) => request(app).post('/api/chat/messages').send(body);
  const RID = '3f0c9a52-7b1e-4d7a-9a51-0c2f6f1f9b10';
  const LONG_AGO = new Date(Date.now() - 60 * 60 * 1000);
  const dead = (extra = {}) => chatDoc({
    status: 'processing', updatedAt: LONG_AGO, chatRequestId: RID,
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이', requestId: RID }],
    ...extra,
  });

  test('이어가기 — 메시지를 다시 붙이지 않고 죽은 턴만 넘겨받아 돌린다', async () => {
    const claimed = dead({ updatedAt: new Date() });
    ConversationJob.findById.mockResolvedValue(dead());
    ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
    const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
    const [filter, update] = ConversationJob.findOneAndUpdate.mock.calls[0];
    expect(filter).toMatchObject({ _id: CONV, userId: ME, status: 'processing' });
    expect(filter.$or).toBeDefined(); // 아직 죽은 턴일 때만
    expect(update).not.toHaveProperty('$push');
    expect(runChatTurn.mock.calls[0][0].conversation).toBe(claimed);
  });

  test('새 대화로 다시 온 경우에도 이미 만든 대화의 죽은 턴을 이어 돌린다 — 대화를 또 만들지 않는다', async () => {
    ConversationJob.findOne.mockResolvedValue(dead());
    ConversationJob.findOneAndUpdate.mockResolvedValue(dead({ updatedAt: new Date() }));
    const res = await send({ workboardId: hex('z'), text: '고양이', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
    expect(Workboard.findById).toHaveBeenCalledWith(WB); // 판은 대화에 저장된 것
    expect(ConversationJob.create).not.toHaveBeenCalled();
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  describe('그 턴이 이미 작업을 등록해 뒀으면 LLM 을 다시 부르지 않는다 (#1342)', () => {
    const SENT_AT = new Date(Date.now() - 50 * 60 * 1000);
    const withSentAt = (extra = {}) => dead({
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이', requestId: RID, createdAt: SENT_AT }],
      ...extra,
    });
    const JOB = hex('j');

    test('등록된 작업을 알리고 턴을 닫는다 — 같은 생성을 한 번 더 등록하지 않는다', async () => {
      const claimed = withSentAt({ updatedAt: new Date() });
      ConversationJob.findById.mockResolvedValue(withSentAt());
      ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
      ImageGenerationJob.find.mockReturnValue(chain([{ _id: JOB, status: 'processing' }]));
      const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
      const events = sseEvents(res.text);
      expect(events.map((e) => e[0])).toEqual(['session', 'job', 'token', 'done']);
      // 작업판은 싣지 않는다 — 화면은 작업 조회로 지금의 판정이 붙은 작업판을 받는다 (#1444)
      expect(events[1][1]).toEqual({ jobId: JOB, status: 'processing', workboard: null });
      expect(events[3][1].jobIds).toEqual([JOB]);
      expect(runChatTurn).not.toHaveBeenCalled();
      // 그 턴의 사용자 메시지 뒤에 이 대화에서 만든 내 작업만 본다
      expect(ImageGenerationJob.find).toHaveBeenCalledWith({ conversationId: CONV, userId: ME, createdAt: { $gte: SENT_AT } });
      const last = claimed.messages[claimed.messages.length - 1];
      expect(last).toMatchObject({ role: 'assistant' });
      expect(last.content).toMatch(/이미 등록된 생성 작업 1건/);
      expect(claimed.status).toBe('completed');
      expect(claimed.save).toHaveBeenCalledTimes(1);
    });

    test('등록된 작업이 없으면 예전처럼 턴을 다시 돌린다', async () => {
      ConversationJob.findById.mockResolvedValue(withSentAt());
      ConversationJob.findOneAndUpdate.mockResolvedValue(withSentAt({ updatedAt: new Date() }));
      ImageGenerationJob.find.mockReturnValue(chain([]));
      const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
      expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
      expect(runChatTurn).toHaveBeenCalledTimes(1);
    });

    // 도구 라운드를 몇 개 저장한 뒤 죽은 턴 — 마지막 메시지는 tool 이다. 이것도 넘겨받는다 (안 받으면 대화가 응답 중에 갇힌다)
    const SAVED_JOB = hex('k');
    const withSavedRound = (extra = {}) => dead({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '고양이', requestId: RID, createdAt: SENT_AT },
        { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'generate', arguments: '{}' }] },
        { role: 'tool', toolCallId: 't1', name: 'generate', content: JSON.stringify({ jobId: SAVED_JOB, status: 'pending' }) },
      ],
      ...extra,
    });

    test('도구 라운드가 저장된 뒤 죽은 턴 — 그 턴이 작업을 등록했으면 (대화에 적힌 것이어도) 턴을 닫는다', async () => {
      const claimed = withSavedRound({ updatedAt: new Date() });
      ConversationJob.findById.mockResolvedValue(withSavedRound());
      ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
      ImageGenerationJob.find.mockReturnValue(chain([
        { _id: SAVED_JOB, status: 'completed', workboardId: { _id: WB, name: '그림 판', outputFormat: 'image' } },
        { _id: JOB, status: 'processing', workboardId: { _id: WB, name: '그림 판', outputFormat: 'image' } },
      ]));
      const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
      const events = sseEvents(res.text);
      expect(events.map((e) => e[0])).toEqual(['session', 'job', 'job', 'token', 'done']);
      // 마지막 메시지(tool)가 아니라 그 턴의 사용자 메시지 시각이 기준이다
      expect(ImageGenerationJob.find).toHaveBeenCalledWith({ conversationId: CONV, userId: ME, createdAt: { $gte: SENT_AT } });
      // 대화에 적힌 작업도 센다 — 이어 돌리면 기록을 본 모델이 같은 생성을 다시 부를 수 있다
      expect(events[4][1].jobIds).toEqual([SAVED_JOB, JOB]);
      expect(claimed.messages[claimed.messages.length - 1].content).toMatch(/이미 등록된 생성 작업 2건/);
      expect(claimed.status).toBe('completed');
      expect(runChatTurn).not.toHaveBeenCalled();
    });

    test('도구 라운드가 저장된 뒤 죽은 턴 — 그 턴이 등록한 작업이 없으면 (찾아보기만 한 턴) 이어 돌린다', async () => {
      const lookedUp = (extra = {}) => withSavedRound({
        messages: [
          { role: 'system', content: 'sys' },
          { role: 'user', content: '고양이', requestId: RID, createdAt: SENT_AT },
          { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'find_workboards', arguments: '{}' }] },
          { role: 'tool', toolCallId: 't1', name: 'find_workboards', content: '{"workboards":[]}' },
        ],
        ...extra,
      });
      const claimed = lookedUp({ updatedAt: new Date() });
      ConversationJob.findById.mockResolvedValue(lookedUp());
      ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
      ImageGenerationJob.find.mockReturnValue(chain([]));
      const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
      expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
      expect(ConversationJob.findOneAndUpdate.mock.calls[0][1]).not.toHaveProperty('$push'); // 메시지를 다시 붙이지 않는다
      expect(runChatTurn.mock.calls[0][0].conversation).toBe(claimed);
    });

    test('대화에 적힌 생성 작업을 사용자가 지웠어도 그 턴은 다시 돌리지 않는다 — 작업 줄이 없어도 생성은 이미 한 것이다 (#1397)', async () => {
      const claimed = withSavedRound({ updatedAt: new Date() });
      ConversationJob.findById.mockResolvedValue(withSavedRound());
      ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
      ImageGenerationJob.find.mockReturnValue(chain([])); // 지워져서 남은 작업이 없다
      const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
      const events = sseEvents(res.text);
      expect(events.map((e) => e[0])).toEqual(['session', 'token', 'done']);
      expect(events[2][1].jobIds).toEqual([]);
      expect(claimed.messages[claimed.messages.length - 1].content).toMatch(/이미 등록된 생성 작업 1건/);
      expect(claimed.status).toBe('completed');
      expect(runChatTurn).not.toHaveBeenCalled();
    });

    test('넘겨받을 때 턴 표를 새로 찍고, 이어 돌리는 턴에 그 표를 넘긴다 (#1397)', async () => {
      ConversationJob.findById.mockResolvedValue(withSentAt());
      ConversationJob.findOneAndUpdate.mockResolvedValue(withSentAt({ updatedAt: new Date() }));
      ImageGenerationJob.find.mockReturnValue(chain([]));
      await send({ sessionId: CONV, text: '고양이', requestId: RID });
      const token = ConversationJob.findOneAndUpdate.mock.calls[0][1].$set.turnToken;
      expect(token).toEqual(expect.any(String));
      expect(runChatTurn.mock.calls[0][0].turnToken).toBe(token);
    });

    test('이어 돌리기가 아닌 보통 전송에서는 작업을 찾아보지 않는다', async () => {
      ConversationJob.findById.mockResolvedValue(chatDoc());
      ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
      await send({ sessionId: CONV, text: '하나 더', requestId: RID });
      expect(ImageGenerationJob.find).not.toHaveBeenCalled();
      expect(runChatTurn).toHaveBeenCalledTimes(1);
    });
  });

  test('같이 온 다른 재시도가 먼저 넘겨받았으면 "이미 받았다" 로 답한다 — 턴은 한 번만 돈다', async () => {
    ConversationJob.findById.mockResolvedValue(dead());
    ConversationJob.findOneAndUpdate.mockResolvedValue(null);
    const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'duplicate']);
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['턴이 아직 살아 있다', { updatedAt: new Date() }],
    ['턴이 끝났다', { status: 'completed' }],
    ['턴이 실패로 끝났다', { status: 'failed' }],
    ['그 요청의 답이 이미 저장됐다', { messages: [{ role: 'user', content: '고양이', requestId: RID }, { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'generate' }] }, { role: 'tool', content: '{}', toolCallId: 't' }, { role: 'assistant', content: '만들었어요' }] }],
    ['그 뒤에 다른 메시지가 올라갔다', { messages: [{ role: 'user', content: '고양이', requestId: RID }, { role: 'user', content: '다른 것', requestId: 'another-req-1' }] }],
  ])('이어 돌리지 않는 경우 — %s', async (_n, extra) => {
    ConversationJob.findById.mockResolvedValue(dead(extra));
    const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'duplicate']);
    expect(ConversationJob.findOneAndUpdate).not.toHaveBeenCalled();
    expect(runChatTurn).not.toHaveBeenCalled();
  });
});

describe('POST /messages — 답 없이 죽은 턴 뒤에 새 요청이 오면 그 턴을 먼저 닫는다 (#1397)', () => {
  const send = (body) => request(app).post('/api/chat/messages').send(body);
  const LONG_AGO = new Date(Date.now() - 60 * 60 * 1000);
  const SENT_AT = new Date(Date.now() - 50 * 60 * 1000);
  const JOB = hex('j');
  const deadOpen = (extra = {}) => chatDoc({
    status: 'processing', updatedAt: LONG_AGO,
    messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이', requestId: 'old-request-1', createdAt: SENT_AT }],
    ...extra,
  });

  test('그 턴이 등록해 둔 작업을 대화에 적고 새 메시지를 붙인다 — 한 번의 갱신으로', async () => {
    ConversationJob.findById.mockResolvedValue(deadOpen());
    ConversationJob.findOneAndUpdate.mockResolvedValue(deadOpen({ updatedAt: new Date() }));
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: JOB, status: 'processing', workboardId: { _id: WB, name: '그림 판', outputFormat: 'image' } }]));
    const res = await send({ sessionId: CONV, text: '고양이', requestId: 'new-request-2' });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'token', 'done']);
    expect(ImageGenerationJob.find).toHaveBeenCalledWith({ conversationId: CONV, userId: ME, createdAt: { $gte: SENT_AT } });
    const pushed = ConversationJob.findOneAndUpdate.mock.calls[0][1].$push.messages.$each;
    expect(pushed.map((m) => m.role)).toEqual(['assistant', 'user']);
    expect(pushed[0].content).toMatch(/생성 작업 1건이 이미 등록됐습니다/);
    expect(pushed[0].content).toContain(JOB); // 모델이 그 작업을 알아보게
    expect(pushed[1]).toMatchObject({ content: '고양이', requestId: 'new-request-2' });
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  test('닫는 말은 그 턴이 지금도 죽어 있을 때만 붙는다 — 그사이 끝났으면 메시지만 붙인다 (정상 답 뒤에 "중단됐다"가 붙지 않게)', async () => {
    ConversationJob.findById.mockResolvedValue(deadOpen());
    ConversationJob.findOneAndUpdate.mockResolvedValueOnce(null).mockResolvedValueOnce(chatDoc({ status: 'processing' }));
    ImageGenerationJob.find.mockReturnValue(chain([]));
    const res = await send({ sessionId: CONV, text: '고양이', requestId: 'new-request-2' });
    expect(res.status).toBe(200);
    const [first, second] = ConversationJob.findOneAndUpdate.mock.calls;
    // 첫 시도: 읽은 그대로일 때만 (여전히 processing, 메시지 수 그대로)
    expect(first[0]).toMatchObject({ _id: CONV, status: 'processing', messages: { $size: 2 } });
    expect(first[1].$push.messages.$each).toHaveLength(2);
    // 둘째 시도: 닫는 말 없이
    expect(second[0]).not.toHaveProperty('messages');
    expect(second[1].$push.messages).toMatchObject({ role: 'user', content: '고양이' });
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  test('등록된 작업이 없어도 앞 턴이 답하지 못했다는 말은 남긴다 — 대화의 짝이 맞게', async () => {
    ConversationJob.findById.mockResolvedValue(deadOpen());
    ConversationJob.findOneAndUpdate.mockResolvedValue(deadOpen({ updatedAt: new Date() }));
    ImageGenerationJob.find.mockReturnValue(chain([]));
    await send({ sessionId: CONV, text: '다른 것', requestId: 'new-request-2' });
    const pushed = ConversationJob.findOneAndUpdate.mock.calls[0][1].$push.messages.$each;
    expect(pushed[0]).toMatchObject({ role: 'assistant', content: '앞선 요청은 서버가 중단되어 답하지 못했습니다.' });
  });

  test('도구 라운드를 저장한 뒤 죽은 턴도 닫는다 — 대화에 적힌 작업은 지워졌어도 센다', async () => {
    const withRound = (extra = {}) => deadOpen({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '고양이', requestId: 'old-request-1', createdAt: SENT_AT },
        { role: 'assistant', content: '', toolCalls: [{ id: 't1', name: 'generate', arguments: '{}' }] },
        { role: 'tool', toolCallId: 't1', name: 'generate', content: JSON.stringify({ jobId: JOB, status: 'pending' }) },
      ],
      ...extra,
    });
    ConversationJob.findById.mockResolvedValue(withRound());
    ConversationJob.findOneAndUpdate.mockResolvedValue(withRound({ updatedAt: new Date() }));
    ImageGenerationJob.find.mockReturnValue(chain([]));
    await send({ sessionId: CONV, text: '고양이', requestId: 'new-request-2' });
    const pushed = ConversationJob.findOneAndUpdate.mock.calls[0][1].$push.messages.$each;
    expect(pushed[0].content).toMatch(/생성 작업 1건이 이미 등록됐습니다/);
  });

  test.each([
    ['앞 턴이 답으로 끝난 보통 대화', {}],
    ['앞 턴이 실패로 끝난 대화', { status: 'failed', messages: [{ role: 'user', content: 'hi' }] }],
  ])('닫을 턴이 없으면 메시지만 붙인다 — %s', async (_n, extra) => {
    ConversationJob.findById.mockResolvedValue(chatDoc(extra));
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing' }));
    await send({ sessionId: CONV, text: '하나 더', requestId: 'new-request-2' });
    expect(ConversationJob.findOneAndUpdate.mock.calls[0][1].$push.messages).toMatchObject({ role: 'user', content: '하나 더' });
    expect(ImageGenerationJob.find).not.toHaveBeenCalled();
  });
});

describe('POST /messages — 대화를 시작한 뒤 판이 다른 서버로 옮겨진 경우 (#1397)', () => {
  const send = (body) => request(app).post('/api/chat/messages').send(body);
  const OLD_SERVER = hex('o');

  test('이 대화의 모델을 새 서버에서 고를 수 없으면 받지 않는다 — 새 대화를 시작하라고 알린다', async () => {
    ConversationJob.findById.mockResolvedValue(chatDoc({ chatServerId: OLD_SERVER, model: 'no-such-model' }));
    const res = await send({ sessionId: CONV, text: '하나 더' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/다른 서버로 옮겨져/);
    expect(ConversationJob.findOneAndUpdate).not.toHaveBeenCalled();
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test.each([
    ['새 서버의 목록에 있는 모델', { chatServerId: OLD_SERVER, model: 'other-model' }],
    ['판의 기본 모델', { chatServerId: OLD_SERVER, model: 'board-model' }],
    ['서버가 그대로인 대화', { chatServerId: hex('s'), model: 'no-such-model' }],
    ['시작할 때의 서버를 적어 두지 않은 옛 대화', { model: 'no-such-model' }],
  ])('이어 간다 — %s', async (_n, extra) => {
    ConversationJob.findById.mockResolvedValue(chatDoc(extra));
    ConversationJob.findOneAndUpdate.mockResolvedValue(chatDoc({ status: 'processing', ...extra }));
    const res = await send({ sessionId: CONV, text: '하나 더' });
    expect(res.status).toBe(200);
    expect(runChatTurn).toHaveBeenCalledTimes(1);
  });

  test('죽은 턴을 넘겨받는 요청은 돌려보내지 않는다 — 넘겨받아 실패로 닫는다 (돌려보내면 응답 중에 갇힌다)', async () => {
    const RID = 'moved-request-1';
    const dead = (extra = {}) => chatDoc({
      status: 'processing', updatedAt: new Date(Date.now() - 60 * 60 * 1000), chatServerId: OLD_SERVER, model: 'no-such-model',
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이', requestId: RID, createdAt: new Date(Date.now() - 50 * 60 * 1000) }],
      ...extra,
    });
    const claimed = dead({ updatedAt: new Date() });
    ConversationJob.findById.mockResolvedValue(dead());
    ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
    ImageGenerationJob.find.mockReturnValue(chain([]));
    const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
    expect(res.status).toBe(200);
    const events = sseEvents(res.text);
    expect(events.map((e) => e[0])).toEqual(['session', 'error']);
    expect(events[1][1].message).toMatch(/다른 서버로 옮겨져/);
    expect(claimed.status).toBe('failed');
    expect(claimed.save).toHaveBeenCalledTimes(1);
    expect(claimed.$where).toMatchObject({ status: 'processing', turnToken: expect.any(String) }); // 표가 맞을 때만 저장
    expect(runChatTurn).not.toHaveBeenCalled();
  });

  test('넘겨받은 턴이 작업을 등록해 뒀으면 판이 옮겨졌어도 그 턴을 닫는다 — 모델을 부르지 않으니 모델을 따질 일이 없다', async () => {
    const RID = 'moved-request-2';
    const SENT = new Date(Date.now() - 50 * 60 * 1000);
    const dead = (extra = {}) => chatDoc({
      status: 'processing', updatedAt: new Date(Date.now() - 60 * 60 * 1000), chatServerId: OLD_SERVER, model: 'no-such-model',
      messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이', requestId: RID, createdAt: SENT }],
      ...extra,
    });
    const claimed = dead({ updatedAt: new Date() });
    ConversationJob.findById.mockResolvedValue(dead());
    ConversationJob.findOneAndUpdate.mockResolvedValue(claimed);
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: hex('j'), status: 'processing', workboardId: { _id: WB, name: '그림 판', outputFormat: 'image' } }]));
    const res = await send({ sessionId: CONV, text: '고양이', requestId: RID });
    expect(sseEvents(res.text).map((e) => e[0])).toEqual(['session', 'job', 'token', 'done']);
    expect(claimed.status).toBe('completed');
  });

  test('새 대화에는 시작할 때의 서버를 적어 둔다', async () => {
    ConversationJob.create.mockImplementation(async (doc) => ({ _id: CONV, ...doc }));
    await send({ workboardId: WB, text: '고양이 그려 줘' });
    const created = ConversationJob.create.mock.calls[0][0];
    expect(created).toMatchObject({ chatServerId: hex('s'), turnToken: expect.any(String) });
    expect(runChatTurn.mock.calls[0][0].turnToken).toBe(created.turnToken);
  });
});

describe('ConversationJob — 요청 id 색인 (#1297)', () => {
  test('사용자별로 유일하고, 요청 id 가 있는 문서만 묶는다', () => {
    const Real = jest.requireActual('../models/ConversationJob');
    const found = Real.schema.indexes().find(([keys]) => keys.chatRequestId);
    expect(found[0]).toEqual({ userId: 1, chatRequestId: 1 });
    expect(found[1]).toMatchObject({ unique: true, partialFilterExpression: { chatRequestId: { $type: 'string' } } });
    expect(Real.schema.path('messages').schema.path('requestId')).toBeDefined(); // 스키마에 없으면 저장할 때 떨어져 나간다
  });
});
