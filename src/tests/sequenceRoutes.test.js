/**
 * 작업 절차 API (#952) — 권한 판정, 사용자 응답의 운영 정보 제외, 실행 시작 점검, 실행 기록 삭제.
 *
 * 단계의 작업판은 판정 파일의 실행 판정으로 본다 (#1431) — 판정 파일과 접근 판정은 실물을 쓰고, 일반 사용자로 본다.
 */
const express = require('express');
const request = require('supertest');

let mockCurrentUser;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
    requireAdmin: (req, res, next) => {
      req.user = mockCurrentUser;
      if (!req.user?.isAdmin) return res.status(403).json({ message: 'Admin access required' });
      return next();
    },
  };
});
jest.mock('../models/Sequence', () => ({ find: jest.fn(), findById: jest.fn(), create: jest.fn(), findByIdAndDelete: jest.fn() }));
jest.mock('../models/SequenceDoc', () => ({ find: jest.fn(), findById: jest.fn(), create: jest.fn(), findByIdAndDelete: jest.fn(), aggregate: jest.fn() }));
jest.mock('../models/SequenceRun', () => ({ find: jest.fn(), findOne: jest.fn(), create: jest.fn(), countDocuments: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../models/Workboard', () => ({ find: jest.fn() }));
jest.mock('../models/Group', () => ({ find: jest.fn() }));
jest.mock('../models/Project', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ find: jest.fn() }));
jest.mock('../models/ConversationJob', () => ({ deleteMany: jest.fn() }));
jest.mock('../services/pipelineRunService', () => ({ startSequenceRun: jest.fn(), retrySequenceRun: jest.fn() }));
jest.mock('../services/jobDeletionService', () => ({ deleteJobRecord: jest.fn() }));
jest.mock('../services/attachmentOwnership', () => ({
  // 소유 확인만 흉내 낸다 — 값에서 id 를 꺼내는 함수 등 나머지는 실제 것을 쓴다 (#1422)
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
  describeUnusableAttachments: jest.fn((list) => `쓸 수 없는 첨부가 있습니다: ${list.map((u) => u.label).join(', ')}`),
}));

const Sequence = require('../models/Sequence');
const SequenceDoc = require('../models/SequenceDoc');
const SequenceRun = require('../models/SequenceRun');
const Workboard = require('../models/Workboard');
const Group = require('../models/Group');
const Project = require('../models/Project');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const { startSequenceRun } = require('../services/pipelineRunService');
const { deleteJobRecord } = require('../services/jobDeletionService');

// Mongoose 쿼리 흉내 — 무엇을 골라 읽고 무엇을 붙였는지 적어 둔다
function chain(result) {
  const q = { selected: [], populated: [], leaned: 0 };
  ['sort', 'skip', 'limit'].forEach((m) => { q[m] = () => q; });
  q.select = (arg) => { q.selected.push(arg); return q; };
  q.populate = (...args) => { q.populated.push(args); return q; };
  q.lean = () => { q.leaned += 1; return q; };
  q.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return q;
}

const G1 = '1'.repeat(24);
const G2 = '2'.repeat(24);
const WB_TEXT = 'a'.repeat(24);
const WB_IMAGE = 'b'.repeat(24);
const SEQ = 'e'.repeat(24);
const RUN = 'f'.repeat(24);
const DOC = 'd'.repeat(24);

const member = { _id: 'u1', groupIds: [G1] };
const admin = { _id: 'adm', isAdmin: true, groupIds: [] };

const SERVER = { _id: 'c'.repeat(24), name: '서버', serverType: 'ComfyUI', isActive: true };
const WORKBOARDS = [
  { _id: WB_TEXT, name: 'LLM', outputFormat: 'text', isActive: true, allowedGroupIds: [G1], serverId: SERVER },
  { _id: WB_IMAGE, name: '이미지', outputFormat: 'image', isActive: true, allowedGroupIds: [G2], serverId: SERVER, additionalInputFields: [{ name: 'ref', type: 'image' }] },
];
// 두 판 모두 G1 에 열려 있는 꼴. 둘째 판(이미지)의 상태만 바꿔 쓴다
const openBoards = (imageState = {}) => WORKBOARDS.map((w) => ({ ...w, allowedGroupIds: [G1], ...(w._id === WB_IMAGE ? imageState : {}) }));
const sequenceDoc = (overrides = {}) => ({
  _id: SEQ,
  name: '썸네일 절차',
  description: '',
  isActive: true,
  allowedGroupIds: [G1],
  steps: [
    { _id: 's1', workboardId: WB_TEXT, inputs: { tone: '차분' }, contextDocIds: [DOC], systemPromptDocId: DOC },
    { _id: 's2', workboardId: WB_IMAGE, inputs: {} },
  ],
  ...overrides,
});

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/sequences', require('../routes/sequences'));
  app.use('/api/sequence-runs', require('../routes/sequenceRuns'));
  app.use('/api/sequence-docs', require('../routes/sequenceDocs'));
  return app;
}

let app;
let errorSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  Workboard.find.mockReturnValue(chain(WORKBOARDS));
});
afterEach(() => errorSpy.mockRestore());

describe('GET /api/sequences — 사용자 목록', () => {
  test('그룹·활성 조건으로 조회하고, 운영 정보는 싣지 않으며, 막힌 단계를 표시', async () => {
    mockCurrentUser = member;
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));

    const res = await request(app).get('/api/sequences');

    expect(res.status).toBe(200);
    expect(Sequence.find).toHaveBeenCalledWith({ isActive: true, allowedGroupIds: { $in: [G1] } });
    const [seq] = res.body.data.sequences;
    expect(seq).not.toHaveProperty('allowedGroupIds');
    expect(seq.steps[0]).not.toHaveProperty('inputs');
    expect(seq.steps[0]).not.toHaveProperty('contextDocIds');
    expect(seq.steps[0]).toMatchObject({ docCount: 2, blocked: null, blockedText: null, workboard: { name: 'LLM' } });
    expect(seq.steps[0].workboard).not.toHaveProperty('allowedGroupIds');
    expect(seq.steps[1].blocked).toBe('no_access');
    expect(seq.steps[1].blockedText).toBe('작업판 접근 권한 없음');
    expect(seq.runnable).toBe(false);
    // 판정에 쓴 칸은 응답에 실리지 않는다. 접근할 수 없는 판(둘째 단계)은 식별자만 싣는다 (#1437)
    expect(seq.steps[0].workboard).toEqual({ _id: WB_TEXT, name: 'LLM', outputFormat: 'text' });
    expect(seq.steps[1].workboard).toEqual({ _id: WB_IMAGE });
  });

  // 접근할 수 없는 판의 내용은 사용자 보기 어디에도 실리지 않는다 (#1437) — 목록과 실행 화면용 상세 둘 다.
  // 판정 파일이 그 판의 문서를 내주지 않으므로, 이 라우트가 읽을 수 있는 것은 막힌 이유와 식별자뿐이다
  test('접근할 수 없는 판의 단계에는 식별자만 싣는다 — 이름 · 설명 · 입력 칸 · 서버 · 모델 종류가 어디에도 없다', async () => {
    mockCurrentUser = member;
    const HIDDEN_SERVER = '9'.repeat(24);
    const marked = {
      _id: WB_IMAGE, name: '표식-이름', description: '표식-설명', outputFormat: 'image', isActive: true, allowedGroupIds: [G2],
      allowedModelTypes: ['표식-모델종류'],
      // 실행 화면에 드러나는 칸(첨부)과, 작성자 값으로 잠겨 개수만 실리는 칸(선택)
      additionalInputFields: [
        { name: '표식-칸', label: '표식-라벨', type: 'image', description: '표식-칸설명', placeholder: '표식-자리글' },
        { name: '표식-선택칸', label: '표식-선택라벨', type: 'select', options: [{ key: '표식-선택지', value: '표식-값' }], defaultValue: '표식-기본값' },
      ],
      serverId: { ...SERVER, _id: HIDDEN_SERVER, name: '표식-서버', serverType: '표식-종류' },
    };
    const blockedStep = {
      _id: 's2', workboard: { _id: WB_IMAGE }, note: '', autoInject: true, docCount: 0, blocked: 'no_access', blockedText: '작업판 접근 권한 없음',
    };
    Workboard.find.mockReturnValue(chain([WORKBOARDS[0], marked]));
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));
    const list = await request(app).get('/api/sequences');
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    const detail = await request(app).get(`/api/sequences/${SEQ}`);
    for (const res of [list, detail]) {
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain('표식');
      expect(JSON.stringify(res.body)).not.toContain(HIDDEN_SERVER);
    }
    expect(list.body.data.sequences[0].steps[1]).toEqual(blockedStep);
    // 실행 화면용 상세도 같다 — 그 단계의 입력 칸과 잠긴 칸의 수를 싣지 않는다
    expect(detail.body.data.sequence.steps[1]).toEqual(blockedStep);

    // 첫 단계가 접근할 수 없는 판이어도 같다 — 뒤 단계의 입력 칸은 실리되, 앞 단계 판의 내용은 없다
    Workboard.find.mockReturnValue(chain([{ ...marked, _id: WB_TEXT, outputFormat: 'text' }, { ...WORKBOARDS[1], allowedGroupIds: [G1] }]));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    const first = await request(app).get(`/api/sequences/${SEQ}`);
    expect(JSON.stringify(first.body)).not.toContain('표식');
    expect(first.body.data.sequence.steps[0]).toEqual({ ...blockedStep, _id: 's1', workboard: { _id: WB_TEXT }, docCount: 2 });
    expect(first.body.data.sequence.steps[1].workboard).toMatchObject({ _id: WB_IMAGE, name: '이미지' });
    expect(first.body.data.sequence.steps[1].blocked).toBeNull();

    // 같은 판이 접근할 수 있는 사람에게는 실린다 — 위가 "누구에게나 빈 답"이어서가 아니다
    mockCurrentUser = { _id: 'u2', groupIds: [G1, G2] };
    Workboard.find.mockReturnValue(chain([WORKBOARDS[0], marked]));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    const open = await request(app).get(`/api/sequences/${SEQ}`);
    expect(open.body.data.sequence.steps[1].workboard).toMatchObject({ _id: WB_IMAGE, name: '표식-이름', serverId: HIDDEN_SERVER });
    expect(open.body.data.sequence.steps[1].fields.map((f) => f.name)).toContain('표식-칸');
    // 잠긴 칸은 개수로만 실린다 — 선택 칸과, 이미지 판의 암묵 입력 둘(부정 프롬프트 · 시드)
    expect(open.body.data.sequence.steps[1].lockedCount).toBe(3);
  });

  test('단계의 판은 판정 파일이 실행 판정으로 읽는다 — 목록에 싣는 칸에 판정에 쓰는 칸과 서버의 활성을 더해 읽는다', async () => {
    mockCurrentUser = member;
    Sequence.find.mockReturnValue(chain([sequenceDoc(), sequenceDoc({ _id: '9'.repeat(24), steps: [{ _id: 's9', workboardId: WB_TEXT }] })]));
    await request(app).get('/api/sequences');
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB_TEXT, WB_IMAGE] } });
    const query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name description outputFormat isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([['serverId', 'name serverType isActive']]);
    expect(query.leaned).toBe(1);
  });

  test.each([
    ['꺼진 판', { isActive: false }, 'inactive', '작업판이 비활성'],
    ['서버가 연결되지 않은 판', { serverId: null }, 'server_missing', '작업판에 연결된 서버가 없음'],
    ['서버가 꺼진 판', { serverId: { ...SERVER, isActive: false } }, 'server_inactive', '작업판의 서버가 비활성'],
  ])('접근할 수 있는 %s 은 그 이유로 막힌 단계가 된다', async (_name, state, reason, text) => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards(state)));
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));
    const res = await request(app).get('/api/sequences');
    const [seq] = res.body.data.sequences;
    expect(seq.runnable).toBe(false);
    expect(seq.steps.map((st) => [st.blocked, st.blockedText])).toEqual([[null, null], [reason, text]]);
  });

  test('접근할 수 없는 판은 꺼져 있어도 접근이 이유다 — 판의 상태를 알려 주지 않는다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(WORKBOARDS.map((w) => (w._id === WB_IMAGE ? { ...w, isActive: false, serverId: { ...SERVER, isActive: false } } : w))));
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));
    const res = await request(app).get('/api/sequences');
    expect(res.body.data.sequences[0].steps[1]).toMatchObject({ blocked: 'no_access', blockedText: '작업판 접근 권한 없음' });
  });

  test('지워진 판의 단계는 판 없이 싣는다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain([WORKBOARDS[0]]));
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));
    const res = await request(app).get('/api/sequences');
    expect(res.body.data.sequences[0].steps[1]).toMatchObject({ workboard: null, blocked: 'missing', blockedText: '작업판이 삭제됨' });
  });

  test('모든 단계를 실행할 수 있으면 runnable', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards()));
    Sequence.find.mockReturnValue(chain([sequenceDoc()]));
    const res = await request(app).get('/api/sequences');
    expect(res.body.data.sequences[0]).toMatchObject({ runnable: true, steps: [{ blocked: null }, { blocked: null }] });
  });

  test('관리 보기는 admin 전용', async () => {
    mockCurrentUser = member;
    const res = await request(app).get('/api/sequences?view=manage');
    expect(res.status).toBe(403);
    expect(Sequence.find).not.toHaveBeenCalled();
  });

  test('관리 보기 — 작업판이 그룹을 덮지 않는 단계를 알려준다', async () => {
    mockCurrentUser = admin;
    Sequence.find.mockReturnValue(chain([sequenceDoc({ allowedGroupIds: [{ _id: G1, name: '팀A' }] })]));
    const res = await request(app).get('/api/sequences?view=manage');
    expect(res.status).toBe(200);
    expect(res.body.data.sequences[0].coverage).toEqual([
      expect.objectContaining({ stepIndex: 1, workboardName: '이미지', missingGroups: [{ _id: G1, name: '팀A' }] }),
    ]);
    // 관리 보기는 판을 있는 그대로 읽는다 (어느 그룹에 열려 있는지 보여 주는 화면이다) — 서버를 붙이지 않는다
    const query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name description outputFormat isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([]);
    expect(res.body.data.sequences[0].steps[1].workboard).toMatchObject({ name: '이미지', allowedGroupIds: [G2] });
    expect(res.body.data.sequences[0].steps[1]).not.toHaveProperty('blocked');
  });
});

describe('GET /api/sequences/:id', () => {
  test('그룹 밖이면 없는 것과 같은 404', async () => {
    mockCurrentUser = member;
    Sequence.findById.mockReturnValue(chain(sequenceDoc({ allowedGroupIds: [G2] })));
    const res = await request(app).get(`/api/sequences/${SEQ}`);
    expect(res.status).toBe(404);
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('실행 화면용 — 입력 칸까지 읽되 판정은 목록과 같다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards({ serverId: { ...SERVER, isActive: false } })));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));

    const res = await request(app).get(`/api/sequences/${SEQ}`);

    expect(res.status).toBe(200);
    const query = Workboard.find.mock.results[0].value;
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB_TEXT, WB_IMAGE] } });
    expect(query.selected).toEqual(['name description outputFormat additionalInputFields allowedModelTypes isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([['serverId', 'name serverType isActive']]);
    const { sequence } = res.body.data;
    expect(sequence.runnable).toBe(false);
    expect(sequence.steps.map((st) => [st.blocked, st.blockedText])).toEqual([[null, null], ['server_inactive', '작업판의 서버가 비활성']]);
    // 실행 화면이 쓰는 것: 서버의 식별자 · 종류, 허용 모델 종류, 입력 칸
    expect(sequence.steps[0].workboard).toEqual({
      _id: WB_TEXT, name: 'LLM', outputFormat: 'text', serverId: SERVER._id, serverType: 'ComfyUI', allowedModelTypes: [],
    });
    // 입력 칸은 판의 정의에서 나온다 — 이미지 판의 첨부 칸(ref)이 실리고, 앞 단계가 채우는 칸은 그렇게 표시된다
    expect(sequence.steps[0].fields.map((f) => [f.name, f.type, f.mode])).toEqual([['prompt', 'string', 'exposed']]);
    expect(sequence.steps[1].fields.map((f) => [f.name, f.type, f.mode])).toEqual([
      ['prompt', 'string', 'previous'],
      ['ref', 'image', 'exposed'],
    ]);
    expect(sequence.steps[1].fields[1]).toMatchObject({ maxItems: 1, defaultValue: [] });
    expect(sequence).not.toHaveProperty('allowedGroupIds');
  });

  test('관리 보기는 admin 전용 — 일반 사용자는 절차도 판도 읽기 전에 거절된다', async () => {
    mockCurrentUser = member;
    const res = await request(app).get(`/api/sequences/${SEQ}?view=manage`);
    expect(res.status).toBe(403);
    expect(Sequence.findById).not.toHaveBeenCalled();
    expect(Workboard.find).not.toHaveBeenCalled();
  });

  test('관리 보기는 판정하지 않고 판을 있는 그대로 싣는다', async () => {
    mockCurrentUser = admin;
    Sequence.findById.mockReturnValue(chain(sequenceDoc({ allowedGroupIds: [{ _id: G1, name: '팀A' }] })));
    const res = await request(app).get(`/api/sequences/${SEQ}?view=manage`);
    expect(res.status).toBe(200);
    const query = Workboard.find.mock.results[0].value;
    expect(query.populated).toEqual([['serverId', 'name serverType']]);
    expect(res.body.data.sequence.steps[1].workboard).toMatchObject({ name: '이미지', allowedGroupIds: [G2] });
    expect(res.body.data.sequence.steps[1]).not.toHaveProperty('blocked');
  });
});

describe('POST /api/sequences — 관리자 생성', () => {
  test('일반 사용자는 403', async () => {
    mockCurrentUser = member;
    const res = await request(app).post('/api/sequences').send({ name: 'x' });
    expect(res.status).toBe(403);
    expect(Sequence.create).not.toHaveBeenCalled();
  });

  test('미디어 사전 입력과 없는 그룹은 저장하지 않고 경고로 돌려준다', async () => {
    mockCurrentUser = admin;
    SequenceDoc.find.mockReturnValue(chain([]));
    Group.find.mockReturnValue(chain([{ _id: G1 }]));
    Sequence.create.mockImplementation(async (doc) => ({ _id: SEQ, ...doc }));

    const res = await request(app).post('/api/sequences').send({
      name: '  새 절차  ',
      steps: [{ workboardId: WB_IMAGE, inputs: { ref: ['img'], steps: 4 } }],
      allowedGroupIds: [G1, G2],
    });

    expect(res.status).toBe(201);
    const created = Sequence.create.mock.calls[0][0];
    expect(created).toMatchObject({ name: '새 절차', allowedGroupIds: [G1], createdBy: 'adm', isActive: true });
    expect(created.steps[0].inputs).toEqual({ steps: 4 });
    expect(res.body.data.warnings).toHaveLength(2);
  });

  test('없는 작업판이면 400', async () => {
    mockCurrentUser = admin;
    Workboard.find.mockReturnValue(chain([]));
    SequenceDoc.find.mockReturnValue(chain([]));
    const res = await request(app).post('/api/sequences').send({ name: 'x', steps: [{ workboardId: WB_TEXT }] });
    expect(res.status).toBe(400);
    expect(Sequence.create).not.toHaveBeenCalled();
  });
});

// 판을 있는 그대로 읽는 길(편집 미리보기 · 수정)은 관리자만 지난다 — 일반 사용자의 요청은 아무것도 읽지 않고 끝난다
describe('관리자 전용 길 — 일반 사용자', () => {
  const nothingTouched = () => {
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(Sequence.findById).not.toHaveBeenCalled();
    expect(Sequence.create).not.toHaveBeenCalled();
    expect(Sequence.findByIdAndDelete).not.toHaveBeenCalled();
    expect(SequenceDoc.find).not.toHaveBeenCalled();
    expect(Group.find).not.toHaveBeenCalled();
  };

  test.each([
    ['입력 출처 미리보기', () => request(app).post('/api/sequences/preview-inputs').send({ steps: [{ workboardId: WB_IMAGE }] })],
    ['수정', () => request(app).patch(`/api/sequences/${SEQ}`).send({ steps: [{ workboardId: WB_IMAGE }], allowedGroupIds: [G1] })],
    ['삭제', () => request(app).delete(`/api/sequences/${SEQ}`)],
  ])('%s 은 403 — 판 · 절차를 읽지 않는다', async (_name, send) => {
    mockCurrentUser = member;
    const res = await send();
    expect(res.status).toBe(403);
    expect(res.body).not.toHaveProperty('data');
    nothingTouched();
  });

  test('관리자의 입력 출처 미리보기는 고른 판의 입력 칸을 읽는다 (같은 요청이 관리자에게는 된다)', async () => {
    mockCurrentUser = admin;
    const res = await request(app).post('/api/sequences/preview-inputs').send({ steps: [{ workboardId: WB_IMAGE }] });
    expect(res.status).toBe(200);
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB_IMAGE] } });
    expect(res.body.data.steps[0].fieldModes.map((f) => f.name)).toContain('ref');
  });
});

describe('POST /api/sequence-runs — 실행 시작', () => {
  test('작업 절차 그룹 밖이면 404', async () => {
    mockCurrentUser = member;
    Sequence.findById.mockReturnValue(chain(sequenceDoc({ allowedGroupIds: [G2] })));
    const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ });
    expect(res.status).toBe(404);
    expect(SequenceRun.create).not.toHaveBeenCalled();
  });

  test('단계 작업판 접근이 없으면 어느 단계인지 알려주고 시작하지 않는다 (#802)', async () => {
    mockCurrentUser = member;
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: 'x' });
    expect(res.status).toBe(400);
    // 접근할 수 없는 판의 이름은 거절에 싣지 않는다 (#1437)
    expect(res.body.message).toBe('실행할 수 없는 단계가 있습니다 — 2단계: 작업판 접근 권한 없음');
    expect(res.body.data.blockedSteps).toEqual([{ stepIndex: 1, reason: 'no_access', workboardName: null }]);
    expect(JSON.stringify(res.body)).not.toContain('이미지');
    expect(SequenceRun.create).not.toHaveBeenCalled();
    expect(startSequenceRun).not.toHaveBeenCalled();
  });

  test.each([
    ['꺼진 판', { isActive: false }, 'inactive', '작업판이 비활성'],
    ['서버가 연결되지 않은 판', { serverId: null }, 'server_missing', '작업판에 연결된 서버가 없음'],
    ['서버가 꺼진 판', { serverId: { ...SERVER, isActive: false } }, 'server_inactive', '작업판의 서버가 비활성'],
  ])('%s 이 단계에 있으면 시작하지 않는다 — 접근할 수 있는 사람도, 관리자도', async (_name, state, reason, text) => {
    for (const user of [member, admin]) {
      jest.clearAllMocks();
      mockCurrentUser = user;
      Workboard.find.mockReturnValue(chain(openBoards(state)));
      Sequence.findById.mockReturnValue(chain(sequenceDoc()));
      const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(`실행할 수 없는 단계가 있습니다 — 2단계 (이미지): ${text}`);
      expect(res.body.data.blockedSteps).toEqual([{ stepIndex: 1, reason, workboardName: '이미지' }]);
      expect(SequenceRun.create).not.toHaveBeenCalled();
      expect(startSequenceRun).not.toHaveBeenCalled();
    }
  });

  test('지워진 판이 단계에 있으면 시작하지 않는다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain([WORKBOARDS[0]]));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: 'x' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('실행할 수 없는 단계가 있습니다 — 2단계: 작업판이 삭제됨');
    expect(SequenceRun.create).not.toHaveBeenCalled();
  });

  test('단계의 판은 판정 파일이 실행 판정으로 읽는다 — 서버는 활성 여부만 붙인다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards()));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    SequenceRun.create.mockImplementation(async (doc) => ({ _id: RUN, ...doc }));
    await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: '고양이' });
    expect(Workboard.find).toHaveBeenCalledTimes(1);
    expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB_TEXT, WB_IMAGE] } });
    const query = Workboard.find.mock.results[0].value;
    expect(query.selected).toEqual(['name outputFormat additionalInputFields isActive allowedGroupIds serverId']);
    expect(query.populated).toEqual([['serverId', '_id isActive']]);
    expect(query.leaned).toBe(1);
  });

  test('성공 — 실행 시점 이름과 단계별 작업판을 기록하고 큐에 넣는다', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards()));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    SequenceRun.create.mockImplementation(async (doc) => ({ _id: RUN, ...doc }));

    const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: '고양이' });

    expect(res.status).toBe(201);
    expect(SequenceRun.create.mock.calls[0][0]).toMatchObject({
      userId: 'u1',
      sequenceId: SEQ,
      sequenceName: '썸네일 절차',
      initialPrompt: '고양이',
      steps: [{ workboardId: WB_TEXT, status: 'pending' }, { workboardId: WB_IMAGE, status: 'pending' }],
    });
    expect(startSequenceRun).toHaveBeenCalledWith(RUN);
  });

  test('결과 프로젝트에 접근할 수 없으면 400', async () => {
    mockCurrentUser = member;
    Workboard.find.mockReturnValue(chain(openBoards()));
    Sequence.findById.mockReturnValue(chain(sequenceDoc()));
    Project.findById.mockResolvedValue({ _id: 'p9', userId: 'someone', allowedGroupIds: [] });
    const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, initialPrompt: 'x', targetProjectId: '9'.repeat(24) });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('결과를 담을 프로젝트를 찾을 수 없습니다');
    expect(SequenceRun.create).not.toHaveBeenCalled();
  });

  describe('실행 입력 (#953)', () => {
    const openWorkboards = () => Workboard.find.mockReturnValue(chain(openBoards()));
    const IMG = 'a'.repeat(24);

    test('앞 단계에서 받는 입력을 보내면 400 — 어느 단계·필드인지', async () => {
      mockCurrentUser = member;
      openWorkboards();
      Sequence.findById.mockReturnValue(chain(sequenceDoc()));
      const res = await request(app).post('/api/sequence-runs').send({
        sequenceId: SEQ, inputs: { s1: { prompt: '고양이' }, s2: { prompt: '덮어쓰기' } },
      });
      expect(res.status).toBe(400);
      expect(res.body.data.errors).toEqual(['2단계 프롬프트: 실행할 때 바꿀 수 없는 입력입니다']);
      expect(SequenceRun.create).not.toHaveBeenCalled();
    });

    test('노출 입력을 정규화해 저장하고, 첫 단계 프롬프트를 목록 표시용으로 쓴다', async () => {
      mockCurrentUser = member;
      openWorkboards();
      Sequence.findById.mockReturnValue(chain(sequenceDoc()));
      SequenceRun.create.mockImplementation(async (doc) => ({ _id: RUN, ...doc }));
      const { findUnusableAttachments } = require('../services/attachmentOwnership');

      const res = await request(app).post('/api/sequence-runs').send({
        sequenceId: SEQ, inputs: { s1: { prompt: '고양이' }, s2: { ref: [{ imageId: IMG, image: { url: 'x' } }] } },
      });

      expect(res.status).toBe(201);
      expect(SequenceRun.create.mock.calls[0][0]).toMatchObject({
        initialPrompt: '고양이',
        runInputs: { s1: { prompt: '고양이' }, s2: { ref: [{ imageId: IMG }] } },
        steps: [{ stepId: 's1' }, { stepId: 's2' }],
      });
      expect(findUnusableAttachments).toHaveBeenCalledWith(expect.objectContaining({ ownerIds: ['u1'] }));
      // 첨부를 확인하는 판은 실행 판정을 지난 그 문서다
      const passed = await Workboard.find.mock.results[0].value;
      const checkedBoards = findUnusableAttachments.mock.calls.map(([arg]) => arg.workboard);
      expect(checkedBoards).toHaveLength(2);
      expect(checkedBoards[0]).toBe(passed[0]);
      expect(checkedBoards[1]).toBe(passed[1]);
    });

    // 정의에 적힌 식별자를 라우트가 따로 글로 바꿔 찾으면, 판정이 읽은 판과 첨부를 확인하는 판 · 기록되는 판이 갈린다
    test.each([
      ['ObjectId (저장된 정의의 꼴)', (id) => new (require('mongoose').Types.ObjectId)(id)],
      ['문서 (판을 붙여 읽은 정의의 꼴)', (id) => ({ _id: id })],
    ])('단계의 판은 판정에 물어 찾는다 — 정의의 식별자가 %s 여도 첨부 확인과 실행 기록이 판정이 읽은 판을 쓴다', async (_name, spell) => {
      mockCurrentUser = member;
      openWorkboards();
      const definition = sequenceDoc();
      definition.steps = definition.steps.map((step) => ({ ...step, workboardId: spell(step.workboardId) }));
      Sequence.findById.mockReturnValue(chain(definition));
      SequenceRun.create.mockImplementation(async (doc) => ({ _id: RUN, ...doc }));
      const { findUnusableAttachments } = require('../services/attachmentOwnership');

      const res = await request(app).post('/api/sequence-runs').send({ sequenceId: SEQ, inputs: { s1: { prompt: '고양이' } } });

      expect(res.status).toBe(201);
      expect(Workboard.find).toHaveBeenCalledWith({ _id: { $in: [WB_TEXT, WB_IMAGE] } });
      const passed = await Workboard.find.mock.results[0].value;
      // 입력이 있는 단계(첫 단계)의 첨부 확인에 넘긴 판은 판정이 읽은 그 문서다 — 찾지 못해 빈 값으로 넘기지 않는다
      expect(findUnusableAttachments.mock.calls.map(([arg]) => arg.workboard)).toEqual([passed[0]]);
      expect(findUnusableAttachments.mock.calls[0][0].workboard).toBe(passed[0]);
      // 실행 기록에는 판정이 읽은 식별자를 적는다
      expect(SequenceRun.create.mock.calls[0][0].steps.map((step) => step.workboardId)).toEqual([WB_TEXT, WB_IMAGE]);
    });

    test('실행자 것이 아닌 첨부는 400 (#959)', async () => {
      mockCurrentUser = member;
      openWorkboards();
      Sequence.findById.mockReturnValue(chain(sequenceDoc()));
      const { findUnusableAttachments } = require('../services/attachmentOwnership');
      findUnusableAttachments.mockResolvedValueOnce([]).mockResolvedValueOnce([{ label: 'ref' }]);

      const res = await request(app).post('/api/sequence-runs').send({
        sequenceId: SEQ, inputs: { s1: { prompt: '고양이' }, s2: { ref: [IMG] } },
      });

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('2단계 쓸 수 없는 첨부가 있습니다: ref');
      expect(SequenceRun.create).not.toHaveBeenCalled();
    });
  });
});

describe('GET /api/sequence-runs', () => {
  test('본인 기록만, 알 수 없는 상태 값은 무시', async () => {
    mockCurrentUser = member;
    SequenceRun.find.mockReturnValue(chain([]));
    SequenceRun.countDocuments.mockResolvedValue(0);
    await request(app).get('/api/sequence-runs?status=hacked');
    expect(SequenceRun.find).toHaveBeenCalledWith({ userId: 'u1' });
  });
});

describe('DELETE /api/sequence-runs/:runId', () => {
  test('진행 중이면 400', async () => {
    mockCurrentUser = member;
    SequenceRun.findOne.mockResolvedValue({ _id: RUN, status: 'running' });
    const res = await request(app).delete(`/api/sequence-runs/${RUN}`);
    expect(res.status).toBe(400);
    expect(SequenceRun.deleteOne).not.toHaveBeenCalled();
  });

  test('단계 작업 레코드를 콘텐츠는 남기고 함께 지운다', async () => {
    mockCurrentUser = member;
    SequenceRun.findOne.mockResolvedValue({ _id: RUN, status: 'completed' });
    const jobs = [{ _id: 'j1', status: 'completed' }, { _id: 'j2', status: 'failed' }];
    ImageGenerationJob.find.mockReturnValue(chain(jobs));
    ConversationJob.deleteMany.mockResolvedValue({ deletedCount: 1 });
    require('../services/historyService').idsOf.mockResolvedValueOnce(['c1']);
    SequenceRun.deleteOne.mockResolvedValueOnce({ deletedCount: 1 });

    const res = await request(app).delete(`/api/sequence-runs/${RUN}`);

    expect(res.status).toBe(200);
    expect(ImageGenerationJob.find).toHaveBeenCalledWith({ sequenceRunId: RUN, userId: 'u1' });
    expect(deleteJobRecord).toHaveBeenCalledTimes(2);
    expect(deleteJobRecord).toHaveBeenCalledWith(jobs[0], { deleteContent: false });
    expect(ConversationJob.deleteMany).toHaveBeenCalledWith({ sequenceRunId: RUN, userId: 'u1' });
    // 지운 단계 대화와 실행의 히스토리 줄을 거둔다 (#1348) — 읽어 둔 id 는 같은 조건으로 읽은 것이다
    const historyService = require('../services/historyService');
    expect(historyService.idsOf).toHaveBeenCalledWith(ConversationJob, { sequenceRunId: RUN, userId: 'u1' });
    expect(historyService.forget).toHaveBeenCalledWith('ConversationJob', ['c1']);
    expect(historyService.forget).toHaveBeenCalledWith('SequenceRun', [RUN]);
    // 지우는 조건에 주인과 "진행 중이 아님"이 들어간다 (#1378)
    expect(SequenceRun.deleteOne).toHaveBeenCalledWith({ _id: RUN, userId: 'u1', status: { $nin: ['pending', 'running'] } });
    // 실행 기록을 먼저 지워 확보한 뒤에 단계 기록을 지운다 — 그 사이 다시 실행된 것을 지우지 않는다
    expect(SequenceRun.deleteOne.mock.invocationCallOrder[0]).toBeLessThan(deleteJobRecord.mock.invocationCallOrder[0]);
    expect(res.body.data).toEqual({ deletedImageJobs: 2, deletedConversations: 1 });
  });

  test('확인한 뒤에 다시 실행됐으면(조건 삭제가 0건) 아무것도 지우지 않는다 — 단계 작업 · 대화도 (#1378)', async () => {
    mockCurrentUser = member;
    SequenceRun.findOne.mockResolvedValue({ _id: RUN, status: 'completed' });
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: 'j1', status: 'completed' }]));
    SequenceRun.deleteOne.mockResolvedValueOnce({ deletedCount: 0 }); // 그 사이 상태가 대기 · 진행으로 바뀌었다
    SequenceRun.countDocuments.mockResolvedValueOnce(1);
    deleteJobRecord.mockClear(); ConversationJob.deleteMany.mockClear();

    const res = await request(app).delete(`/api/sequence-runs/${RUN}`);

    expect(res.status).toBe(400);
    expect(deleteJobRecord).not.toHaveBeenCalled();
    expect(ConversationJob.deleteMany).not.toHaveBeenCalled();
  });

  test('생성 큐에서 아직 도는 단계 작업이 있으면 지우지 않는다', async () => {
    mockCurrentUser = member;
    SequenceRun.findOne.mockResolvedValue({ _id: RUN, status: 'failed' });
    ImageGenerationJob.find.mockReturnValue(chain([{ _id: 'j1', status: 'processing' }]));
    const res = await request(app).delete(`/api/sequence-runs/${RUN}`);
    expect(res.status).toBe(400);
    expect(deleteJobRecord).not.toHaveBeenCalled();
    expect(SequenceRun.deleteOne).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/sequence-docs/:id', () => {
  test('작업 절차가 쓰는 문서는 지우지 않고 어디서 쓰는지 알려준다', async () => {
    mockCurrentUser = admin;
    SequenceDoc.findById.mockReturnValue(chain({ _id: DOC }));
    Sequence.find.mockReturnValue(chain([{ _id: SEQ, name: '썸네일 절차' }]));
    const res = await request(app).delete(`/api/sequence-docs/${DOC}`);
    expect(res.status).toBe(400);
    expect(res.body.data.linkedSequences).toEqual([{ _id: SEQ, name: '썸네일 절차' }]);
    expect(SequenceDoc.findByIdAndDelete).not.toHaveBeenCalled();
  });

  test('일반 사용자는 문서 목록도 볼 수 없다', async () => {
    mockCurrentUser = member;
    const res = await request(app).get('/api/sequence-docs');
    expect(res.status).toBe(403);
  });
});
