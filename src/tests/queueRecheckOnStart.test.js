/**
 * 대기열에서 꺼낸 작업의 다시 확인 (#1452) — 실제 queueService · 판정 파일(services/workboardUse) · 접근 함수(middleware/auth)의 코드를 돌린다.
 *
 * 작업판을 쓸 수 있는지는 작업을 넣을 때 판정한다. 넣은 뒤 워커가 꺼내기까지 사정이 바뀔 수 있다 — 주인이 접근 그룹에서 빠진다 · 판이나 서버가
 * 꺼진다 · 판이 다른 서버로 옮겨진다 · 계정의 승인이 풀린다. 그래서 워커는 꺼낸 작업을 실행하기 전에 **작업 주인이 지금 그 판을 실행할 수
 * 있는지**를 판정 파일에 묻고(주인은 판정 파일이 그때 읽는다), 막히면 서버의 연결을 읽기 전에 멈춘다. 여기서 고정하는 것:
 *   1. 넣은 뒤의 변화마다 — 처리기를 부르지 않고, 서버의 연결(주소 · 키)을 읽지 않고, 그 이유의 고정된 안내와 코드로 실패한다.
 *      실패 이벤트를 지난 작업 기록의 사유가 그 안내와 코드다
 *   2. 지금 요청을 낼 수 없는 주인(없다 · 꺼졌다 · 승인되지 않았다)의 작업은 판을 읽지 않고 멈춘다
 *   3. 접근할 수 없게 된 판은 꺼져 있어도 "쓸 수 없다"로만 답한다 — 사유 · 로그에 판의 이름이 없다
 *   4. 관리자 주인은 접근 그룹과 무관하게 지나지만, 판과 서버의 상태 · 계정의 상태는 관리자에게도 같다
 *   5. 달라진 것이 없으면 실행한다 — 판정은 판의 식별자와 판정에 쓰는 칸만 읽고, 처리기는 넣을 때 적어 둔 사본을 받는다
 *   6. 판정보다 먼저 멈추는 작업(시작 승인을 받지 못했다 · 없어진 입력 · 실행 명세가 없다 · 명세의 서버 식별자 꼴이 틀렸다)은
 *      전부터 있던 문구로 끝나고, 사용자도 판도 읽지 않는다
 *
 * 흉내는 이 파일 맨 위에 jest.mock 으로 적은 모듈이다: 대기열 · Redis, 판 · 서버 · 사용자 모델(아래 `now` 에 적어 둔 지금의 값을 조회마다
 * 읽어 준다 — setup/queueRecheckDoubles), 작업 모델의 저장소(setup/storedJobs — 스키마는 실제다). 처리기 자리에는 받은 값을 적고 멈추는
 * 함수를 놓는다 — 모델 서버 · ComfyUI 는 불리지 않는다. 사례는 대기열 입구로 작업을 넣고, `now` 를 고친 뒤, 워커를 돌린다.
 * 안내의 글 자체는 recheckOnUse.test.js 가 고정한다 — 여기서는 어느 변화가 어느 이유인지와, 사유가 그 이유의 안내인지를 본다.
 * **못 보는 것**: 실제 Mongo 의 조회(조건 평가 · 서버를 붙여 읽는 일)와 Mongoose 가 문서에 채우는 기본값 — 견본에 적은 값이 그대로 읽힌다.
 * 계정 상태 칸이 없는 옛 사용자 문서가 어떻게 읽히는지, 재시도와 실행 루프의 같은 판정은 이 파일이 보지 않는다.
 */
const mockQueue = {
  handlers: {},
  added: [],
  process: jest.fn(),
  on(event, fn) { this.handlers[event] = fn; },
  add: jest.fn(async (name, data, opts) => { mockQueue.added.push({ name, data, opts }); return { id: opts.jobId }; }),
  getJob: jest.fn(async () => null),
};
jest.mock('bull', () => jest.fn(() => mockQueue));
jest.mock('redis', () => ({ createClient: () => ({ connect: async () => {}, on: () => {} }) }));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/Server', () => ({ findById: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => jest.requireActual('./setup/storedJobs').storedJobModel());

const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { DEFAULT_USER: OWNER, DEFAULT_BOARD: BOARD, DEFAULT_SERVER: SERVER } = require('./setup/storedJobs');
const { boardReads, ownerReads, ownerRow, RECHECK_GROUP: GROUP } = require('./setup/queueRecheckDoubles');
const { RecheckBlockedError, QUEUED_BLOCK_TEXT } = require('../services/recheckOnUse');
const { RetiredInputError, RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');
const { RunRecordMissingError, RUN_RECORD_MISSING } = require('../services/jobRun');
const queueService = require('../services/queueService');

const hex = (pair) => pair.repeat(12);
const MATE = hex('b2');          // 같은 그룹의 다른 사용자
const ADMIN = hex('d4');
const OTHER_GROUP = hex('e1');
const OTHER_SERVER = '5f00000000000000000000ff';
const MODEL_URL = 'http://model.example.com';
const OTHER_URL = 'http://other.example.com';
// 판의 이름에 심어 둔 표식 — 사유 · 로그 어디에도 나오면 안 된다
const MARK = 'zz-board-name-must-not-leak-zz';
const FIELD = { name: 'steps', label: '스텝', type: 'number', formatString: '{{##steps##}}', defaultValue: 20 };
const WORKFLOW_WHEN_QUEUED = '{"1":{"넣을 때":"{{##steps##}}"}}';
const SERVER_ID_GUIDE = '작업을 실행할 서버 정보를 찾을 수 없습니다. 작업판에 서버가 연결돼 있는지 확인하세요.';

// 지금의 값 — 사례가 작업을 넣은 뒤에 고친다. 판 · 서버 · 사용자의 조회 흉내가 부를 때마다 여기서 읽는다.
// 판의 `serverId` 는 저장된 꼴대로 식별자다: 붙여 읽을 때 `servers` 에서 찾고, 없으면 null 이 붙는다
let now;
let owners;   // 사용자 조회의 기록
let boards;   // 판 조회의 기록
// 처리기가 받은 값 — 처리기 자리에 놓은 함수가 적는다
let handled;
let realHandlers;
const SEEN = new Error('처리기까지만 본다');

beforeAll(async () => {
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
beforeEach(() => {
  now = {
    users: {
      [OWNER]: ownerRow(OWNER),
      [MATE]: ownerRow(MATE),
      [ADMIN]: ownerRow(ADMIN, { isAdmin: true, groupIds: [] }),
    },
    boards: {
      [BOARD]: {
        _id: BOARD, name: `판 ${MARK}`, isActive: true, allowedGroupIds: [GROUP], serverId: SERVER,
        workflowData: WORKFLOW_WHEN_QUEUED, outputFormat: 'image', additionalInputFields: [FIELD],
        incrementUsage: jest.fn(async () => {}),
      },
    },
    servers: {
      [SERVER]: { _id: SERVER, name: '서버', serverType: 'Gemini', serverUrl: MODEL_URL, isActive: true, configuration: {} },
      [OTHER_SERVER]: { _id: OTHER_SERVER, name: '다른 서버', serverType: 'Gemini', serverUrl: OTHER_URL, isActive: true, configuration: {} },
    },
  };
  owners = ownerReads((id) => now.users[String(id)] || null);
  boards = boardReads((id) => now.boards[String(id)] || null, { serverOf: (id) => now.servers[String(id)] || null });
  User.findById.mockReset().mockImplementation(owners);
  Workboard.findById.mockReset().mockImplementation(boards);
  // 워커가 판정을 지난 뒤에 읽는 서버의 연결 (#1411) — 판정이 서버를 붙여 읽는 것은 판 조회의 일이라 이 함수를 지나지 않는다
  Server.findById.mockReset().mockImplementation((id) => ({ select: async () => now.servers[String(id)] || null }));

  mockQueue.added.length = 0;
  mockQueue.add.mockClear();
  ImageGenerationJob.resetStore();
  handled = [];
  realHandlers = { ...queueService.SERVICE_MAP };
  for (const key of Object.keys(queueService.SERVICE_MAP)) {
    queueService.SERVICE_MAP[key] = async (args) => { handled.push({ key, ...args }); throw SEEN; };
  }
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  Object.assign(queueService.SERVICE_MAP, realHandlers);
  jest.restoreAllMocks();
});

/** 세어 둔 조회 · 로그를 비운다 — 이 뒤로 세는 것은 워커의 것이다 */
const forgetReads = () => {
  for (const model of [User, Workboard, Server]) model.findById.mockClear();
  owners.reads.length = 0;
  boards.reads.length = 0;
  for (const spy of [console.log, console.warn, console.error]) spy.mockClear();
};
/** 대기열 입구로 작업을 넣는다 (지금의 판으로 사본과 명세가 적힌다). 넣는 동안의 조회는 세지 않는다 */
const enqueue = async (userId = OWNER, inputData = { prompt: '넣은 프롬프트' }) => {
  const job = await queueService.addImageGenerationJob(userId, BOARD, inputData);
  forgetReads();
  return String(job._id);
};
/** 워커를 부른다 — 대기열이 넘기는 꼴. extra 는 대기열 항목에 더 실려 온 값이다 */
const work = (jobId, extra = {}) => queueService.processImageGeneration({ id: 'q', data: { jobId, ...extra }, progress: jest.fn() });
/** 워커를 돌려 던진 오류를 받는다 — 던지지 않고 끝났으면 그 결과를 싼 값이 나온다 (오류가 아니다) */
const failureOf = (jobId, extra) => work(jobId, extra).then((result) => ({ finishedWith: result }), (error) => error);
/** 판정에 막혀 멈췄다 — 던진 오류의 종류 · 이유 · 코드 · 글, 그리고 처리기와 서버의 연결에 닿지 않았다 */
const expectBlocked = (failure, block) => {
  expect(failure).toBeInstanceOf(RecheckBlockedError);
  expect([failure.block, failure.code, failure.message]).toEqual([block, 'WORKBOARD_UNUSABLE', QUEUED_BLOCK_TEXT[block]]);
  expect(handled).toEqual([]);
  expect(Server.findById).not.toHaveBeenCalled();
};
/** 실패 이벤트를 지난 작업 기록 */
const failedRow = async (jobId, failure) => {
  await mockQueue.handlers.failed({ id: 'q', data: { jobId } }, failure);
  return ImageGenerationJob.storedRow(jobId);
};
const logged = () => [console.log, console.warn, console.error].flatMap((spy) => spy.mock.calls.flat()).map(String);

describe('넣은 뒤에 사정이 바뀐 작업 — 실행하지 않고, 그 이유의 고정된 안내로 실패한다', () => {
  // [이름, 넣은 뒤의 변화, 막힌 이유] — 손으로 적은 표다
  const CHANGES = [
    ['주인이 판의 접근 그룹에서 빠지고 다른 그룹에 들었다', () => { now.users[OWNER].groupIds = [OTHER_GROUP]; }, 'no_access'],
    ['주인이 어느 그룹에도 들지 않게 됐다', () => { now.users[OWNER].groupIds = []; }, 'no_access'],
    ['판의 접근 그룹이 바뀌었다 — 주인의 그룹이 빠졌다', () => { now.boards[BOARD].allowedGroupIds = [OTHER_GROUP]; }, 'no_access'],
    ['판의 접근 그룹이 비었다', () => { now.boards[BOARD].allowedGroupIds = []; }, 'no_access'],
    ['판이 꺼졌다', () => { now.boards[BOARD].isActive = false; }, 'inactive'],
    ['서버가 꺼졌다', () => { now.servers[SERVER].isActive = false; }, 'server_inactive'],
    ['판에서 서버가 떨어졌다', () => { now.boards[BOARD].serverId = null; }, 'server_missing'],
    ['서버 문서가 지워졌다', () => { delete now.servers[SERVER]; }, 'server_missing'],
    ['판이 다른 서버로 옮겨졌다', () => { now.boards[BOARD].serverId = OTHER_SERVER; }, 'other_server'],
    ['판이 지워졌다', () => { delete now.boards[BOARD]; }, 'missing'],
  ];

  test('표의 변화가 닿는 이유는 안내의 표에 있는 이유 여섯이다 — 사례가 없는 이유가 없다', () => {
    const reached = [...new Set(CHANGES.map(([, , block]) => block))].sort();
    expect(reached).toEqual(['inactive', 'missing', 'no_access', 'other_server', 'server_inactive', 'server_missing']);
    expect(reached).toEqual(Object.keys(QUEUED_BLOCK_TEXT).sort());
  });

  test.each(CHANGES)('%s → 처리기를 부르지 않고 서버의 연결도 읽지 않는다. 작업 기록의 사유는 그 이유의 안내와 코드다', async (_name, change, block) => {
    const jobId = await enqueue();
    change();

    const failure = await failureOf(jobId);
    expectBlocked(failure, block);
    // 시작은 승인받았다 — 취소로 끝난 것이 아니라 판정에서 멈춘 것이다
    expect(ImageGenerationJob.storedRow(jobId).status).toBe('processing');
    // 주인과 판을 한 번씩 읽었다
    expect([owners.reads.map((read) => String(read.id)), boards.reads.map((read) => read.id)]).toEqual([[OWNER], [BOARD]]);

    const row = await failedRow(jobId, failure);
    expect([row.status, row.error]).toEqual(['failed', { message: QUEUED_BLOCK_TEXT[block], code: 'WORKBOARD_UNUSABLE' }]);
  });

  // 위 표가 "넣은 작업이 어차피 돌지 않아서" 통과하는 것이 아님을 본다 — 같은 길로 넣고 아무것도 바꾸지 않으면 처리기까지 간다
  test('헛돌지 않게 — 같은 길로 넣고 아무것도 바꾸지 않은 작업은 처리기까지 간다', async () => {
    const jobId = await enqueue();
    await expect(work(jobId)).rejects.toBe(SEEN);
    expect(handled).toHaveLength(1);
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
  });

  test('작업마다 그 작업의 주인으로 판정한다 — 같은 판에 넣은 두 사람 가운데 그룹에서 빠진 사람의 작업만 멈춘다', async () => {
    const mine = await enqueue(OWNER);
    const mates = await enqueue(MATE);
    now.users[OWNER].groupIds = [];

    expectBlocked(await failureOf(mine), 'no_access');
    await expect(work(mates)).rejects.toBe(SEEN);
    expect(handled.map((args) => args.inputData.userId)).toEqual([MATE]);
    expect(owners.reads.map((read) => String(read.id))).toEqual([OWNER, MATE]);
  });

  // 대기열 항목에 다른 값이 실려 있어도(이 구조를 넣기 전의 꼴) 판정의 주체 · 판 · 서버는 작업 문서의 것이다
  test('대기열 항목에 실려 온 사용자 · 판 · 서버는 판정에 쓰이지 않는다', async () => {
    const jobId = await enqueue();
    now.users[OWNER].groupIds = [];
    const carried = {
      userId: ADMIN, workboardId: hex('77'),
      inputData: { prompt: 'p', userId: ADMIN },
      workboardData: { serverId: OTHER_SERVER, serverType: 'Gemini', outputFormat: 'image', additionalInputFields: [] },
    };
    expectBlocked(await failureOf(jobId, carried), 'no_access');
    expect([owners.reads.map((read) => String(read.id)), boards.reads.map((read) => read.id)]).toEqual([[OWNER], [BOARD]]);
  });

  test('판정의 결과를 한 줄 남긴다 — 막혔으면 그 이유, 지났으면 ok', async () => {
    const blocked = await enqueue();
    now.boards[BOARD].isActive = false;
    await failureOf(blocked);
    expect(logged().filter((line) => line.includes('[recheck]'))).toEqual([`[recheck] job ${blocked} 꺼낸 뒤의 판정: inactive`]);

    now.boards[BOARD].isActive = true;
    const passed = await enqueue();
    await expect(work(passed)).rejects.toBe(SEEN);
    expect(logged().filter((line) => line.includes('[recheck]'))).toEqual([`[recheck] job ${passed} 꺼낸 뒤의 판정: ok`]);
  });

  // 판정이 답을 내지 못한 경우 — 조회가 오류로 끝났다. 확인할 수 없으면 실행하지 않는다 (통과로 읽지 않는다)
  test.each([
    ['주인 조회', () => User.findById.mockImplementation(() => { throw new Error('조회가 실패했다'); })],
    ['판 조회', () => Workboard.findById.mockImplementation(() => { throw new Error('조회가 실패했다'); })],
  ])('%s가 실패하면 처리기를 부르지 않고 서버의 연결도 읽지 않는다 — 작업은 실패로 끝난다', async (_name, arrange) => {
    const jobId = await enqueue();
    arrange();
    const failure = await failureOf(jobId);
    // 멈춘 까닭이 그 조회의 실패다 (판정이 막았다는 안내가 아니다)
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(RecheckBlockedError);
    expect(failure.message).toBe('조회가 실패했다');
    expect(handled).toEqual([]);
    expect(Server.findById).not.toHaveBeenCalled();
    expect((await failedRow(jobId, failure)).status).toBe('failed');
  });

  // 안내가 "다시 시도하면 지금의 연결로 실행합니다"라고 말하는 근거 — 새로 넣는 작업의 명세에는 지금의 서버가 적힌다
  test('판이 다른 서버로 옮겨진 뒤에 새로 넣은 작업은 지금의 서버로 실행된다', async () => {
    const before = await enqueue();
    now.boards[BOARD].serverId = OTHER_SERVER;
    const after = await enqueue();

    expectBlocked(await failureOf(before), 'other_server');
    await expect(work(after)).rejects.toBe(SEEN);
    expect(Server.findById.mock.calls).toEqual([[OTHER_SERVER]]);
    expect(handled.map((args) => [args.workboardData.serverId, args.workboardData.serverUrl])).toEqual([[OTHER_SERVER, OTHER_URL]]);
  });
});

describe('지금 요청을 낼 수 없는 주인의 작업 — 판을 읽지 않고 멈춘다', () => {
  // [이름, 작업 주인, 넣은 뒤의 변화]
  const ACCOUNTS = [
    ['계정이 지워졌다', OWNER, () => { delete now.users[OWNER]; }],
    ['계정이 꺼졌다', OWNER, () => { now.users[OWNER].isActive = false; }],
    ['승인이 풀렸다 (거절)', OWNER, () => { now.users[OWNER].approvalStatus = 'rejected'; }],
    ['승인을 기다리는 상태로 돌아갔다', OWNER, () => { now.users[OWNER].approvalStatus = 'pending'; }],
    ['관리자 주인의 계정이 꺼졌다', ADMIN, () => { now.users[ADMIN].isActive = false; }],
    ['관리자 주인의 승인이 풀렸다', ADMIN, () => { now.users[ADMIN].approvalStatus = 'rejected'; }],
  ];

  test.each(ACCOUNTS)('%s → 쓸 수 없게 됐다는 안내로 실패하고, 판 · 서버를 읽지 않는다', async (_name, owner, change) => {
    const jobId = await enqueue(owner);
    change();

    const failure = await failureOf(jobId);
    expectBlocked(failure, 'no_access');
    expect(owners.reads.map((read) => String(read.id))).toEqual([owner]);
    expect(Workboard.findById).not.toHaveBeenCalled();

    const row = await failedRow(jobId, failure);
    expect([row.status, row.error]).toEqual(['failed', { message: QUEUED_BLOCK_TEXT.no_access, code: 'WORKBOARD_UNUSABLE' }]);
  });

  // 주인이 없으면 판의 사정을 답하지 않는다 — 판이 지워졌다는 안내가 아니다
  test('주인의 계정도 판도 지워졌다 → 판이 지워졌다는 안내가 아니라 쓸 수 없게 됐다는 안내다', async () => {
    const jobId = await enqueue();
    delete now.users[OWNER];
    delete now.boards[BOARD];

    const failure = await failureOf(jobId);
    expectBlocked(failure, 'no_access');
    expect(failure.message).not.toBe(QUEUED_BLOCK_TEXT.missing);
    expect(Workboard.findById).not.toHaveBeenCalled();
  });
});

describe('접근할 수 없게 된 판 — 판의 다른 사정과 이름을 알려 주지 않는다', () => {
  test.each([
    ['판이 꺼지기도 했다', () => { now.boards[BOARD].isActive = false; }, 'inactive'],
    ['서버가 꺼지기도 했다', () => { now.servers[SERVER].isActive = false; }, 'server_inactive'],
    ['판이 다른 서버로 옮겨지기도 했다', () => { now.boards[BOARD].serverId = OTHER_SERVER; }, 'other_server'],
  ])('주인이 그룹에서 빠졌고 %s → 쓸 수 없게 됐다는 안내다', async (_name, alsoChange, otherwise) => {
    const jobId = await enqueue();
    now.users[OWNER].groupIds = [OTHER_GROUP];
    alsoChange();

    const failure = await failureOf(jobId);
    expectBlocked(failure, 'no_access');
    expect(failure.message).not.toBe(QUEUED_BLOCK_TEXT[otherwise]);
  });

  test('접근할 수 없고 꺼지기도 한 판 → 사유 · 작업 기록 · 로그에 판의 이름이 없다', async () => {
    const jobId = await enqueue();
    now.users[OWNER].groupIds = [OTHER_GROUP];
    now.boards[BOARD].isActive = false;
    // 헛돌지 않게 — 지금의 판에는 표식이 든 이름이 적혀 있다
    expect(now.boards[BOARD].name).toContain(MARK);

    const failure = await failureOf(jobId);
    expectBlocked(failure, 'no_access');
    const row = await failedRow(jobId, failure);
    for (const text of [failure.message, String(failure.stack), JSON.stringify(row), ...logged()]) expect(text).not.toContain(MARK);
    // 로그는 실제로 남았다 (판정의 결과 한 줄과 실패 한 줄)
    expect(logged().some((line) => line.includes('[recheck]'))).toBe(true);
  });

  // 꺼졌지만 접근할 수 있는 판도 같다 — 안내는 이유마다 고정된 글이다
  test('접근할 수 있지만 꺼진 판 → 사유 · 작업 기록 · 로그에 판의 이름이 없다', async () => {
    const jobId = await enqueue();
    now.boards[BOARD].isActive = false;

    const failure = await failureOf(jobId);
    expectBlocked(failure, 'inactive');
    const row = await failedRow(jobId, failure);
    for (const text of [failure.message, String(failure.stack), JSON.stringify(row), ...logged()]) expect(text).not.toContain(MARK);
  });
});

describe('관리자가 주인인 작업 — 접근 그룹은 보지 않고, 판과 서버의 상태는 같게 본다', () => {
  test.each([
    ['접근 그룹이 빈 판', () => { now.boards[BOARD].allowedGroupIds = []; }],
    ['접근 그룹이 다른 그룹뿐인 판', () => { now.boards[BOARD].allowedGroupIds = [OTHER_GROUP]; }],
  ])('%s → 실행된다', async (_name, change) => {
    const jobId = await enqueue(ADMIN);
    change();
    await expect(work(jobId)).rejects.toBe(SEEN);
    expect(handled.map((args) => args.inputData.userId)).toEqual([ADMIN]);
  });

  test.each([
    ['판이 꺼졌다', () => { now.boards[BOARD].isActive = false; }, 'inactive'],
    ['서버가 꺼졌다', () => { now.servers[SERVER].isActive = false; }, 'server_inactive'],
    ['판에서 서버가 떨어졌다', () => { now.boards[BOARD].serverId = null; }, 'server_missing'],
    ['판이 다른 서버로 옮겨졌다', () => { now.boards[BOARD].serverId = OTHER_SERVER; }, 'other_server'],
    ['판이 지워졌다', () => { delete now.boards[BOARD]; }, 'missing'],
  ])('%s → 관리자 주인의 작업도 실행하지 않는다', async (_name, change, block) => {
    const jobId = await enqueue(ADMIN);
    change();
    expectBlocked(await failureOf(jobId), block);
  });

  // 판정은 넣을 때의 주인이 아니라 지금 읽은 주인으로 한다
  test('넣을 때는 관리자였지만 지금은 아닌 주인 · 접근 그룹이 빈 판 → 실행하지 않는다', async () => {
    const jobId = await enqueue(ADMIN);
    now.boards[BOARD].allowedGroupIds = [];
    now.users[ADMIN].isAdmin = false;
    expectBlocked(await failureOf(jobId), 'no_access');
  });
});

describe('달라진 것이 없는 작업 — 판은 판정에만 읽고, 실행은 넣을 때의 사본으로 한다', () => {
  test('주인과 판을 한 번씩, 판정에 쓰는 칸만 골라 읽는다 — 주인 → 판 → 서버의 연결 순서다', async () => {
    const jobId = await enqueue();
    await expect(work(jobId)).rejects.toBe(SEEN);
    expect(handled).toHaveLength(1);

    // 주인: 판정에 쓰는 세 칸과 계정 상태 두 칸. 문서로 읽는다 (lean 이 아니다)
    expect(owners.reads.map((read) => ({ ...read, id: String(read.id) }))).toEqual([{ id: OWNER, select: ['_id isAdmin groupIds isActive approvalStatus'], lean: 0 }]);
    // 판: 식별자와 판정에 쓰는 칸(활성 · 접근 그룹 · 서버), 서버는 식별자와 활성 칸 — 이름 · 워크플로 · 입력 칸 · 서버의 주소와 키는 고르지 않는다
    expect(boards.reads).toEqual([{ id: BOARD, select: ['_id isActive allowedGroupIds serverId'], populate: [['serverId', '_id isActive']], lean: 0 }]);
    // 서버의 연결(주소 · 키)은 판정을 지난 뒤에, 명세에 적힌 식별자로 읽는다
    expect(Server.findById.mock.calls).toEqual([[SERVER]]);
    const order = [User, Workboard, Server].map((model) => model.findById.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(3);
  });

  test('지금의 판에 다른 워크플로 · 입력 칸 · 출력 종류 · 이름이 적혀 있어도 처리기는 작업 문서의 사본을 받는다', async () => {
    const jobId = await enqueue(OWNER, { prompt: '넣은 프롬프트', additionalParams: { steps: 7 } });
    Object.assign(now.boards[BOARD], {
      name: '고친 이름', workflowData: '{"1":{"고친 뒤":1}}', outputFormat: 'video',
      additionalInputFields: [{ name: 'other', label: '고친 칸', type: 'string' }],
    });

    await expect(work(jobId)).rejects.toBe(SEEN);
    expect(handled).toHaveLength(1);
    const [{ key, workboardData, inputData, attachmentOwners }] = handled;
    // 처리기는 넣을 때의 출력 종류로 골랐다
    expect(key).toBe('Gemini:image');
    expect(workboardData).toEqual({
      // 작업 문서의 사본 — 넣을 때의 판
      workflowData: WORKFLOW_WHEN_QUEUED, outputFormat: 'image', additionalInputFields: [FIELD], serverId: SERVER,
      // 지금의 서버 문서에서 읽은 연결 (#1411)
      serverType: 'Gemini', serverUrl: MODEL_URL, apiKey: undefined, timeout: undefined,
    });
    expect([inputData.prompt, inputData.additionalParams, inputData.userId]).toEqual(['넣은 프롬프트', { steps: 7 }, OWNER]);
    expect(attachmentOwners).toEqual([OWNER]);
    // 고친 값은 처리기가 받은 값 어디에도 없다
    const received = JSON.stringify({ workboardData, inputData });
    for (const changed of ['고친', 'video', 'other']) expect(received).not.toContain(changed);
  });

  // 바뀌었지만 주인이 여전히 그 판을 그 서버로 실행할 수 있다 — 막는 이유가 아니다
  test.each([
    ['주인이 다른 그룹에도 들었다', () => { now.users[OWNER].groupIds = [OTHER_GROUP, GROUP]; }],
    ['판의 접근 그룹에 다른 그룹이 더해졌다', () => { now.boards[BOARD].allowedGroupIds = [OTHER_GROUP, GROUP]; }],
    ['이 판이 쓰지 않는 다른 서버가 꺼졌다', () => { now.servers[OTHER_SERVER].isActive = false; }],
  ])('%s → 실행된다', async (_name, change) => {
    const jobId = await enqueue();
    change();
    await expect(work(jobId)).rejects.toBe(SEEN);
    expect(handled).toHaveLength(1);
  });
});

// 판정에 닿았다면 막혔을 상태로 둔다 (주인의 계정이 꺼졌고 판도 꺼졌다) — 남는 문구가 판정의 안내가 아니라 전부터 있던 것임을 본다
describe('판정보다 먼저 멈추는 작업 — 전부터 있던 문구로 끝나고, 사용자도 판도 읽지 않는다', () => {
  const IMG = 'a'.repeat(24);
  beforeEach(() => {
    now.users[OWNER].isActive = false;
    now.boards[BOARD].isActive = false;
  });
  const expectUntouched = () => {
    expect(User.findById).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(Server.findById).not.toHaveBeenCalled();
    expect(handled).toEqual([]);
    expect(logged().filter((line) => line.includes('[recheck]'))).toEqual([]);
  };

  test('헛돌지 않게 — 이 상태에서 멀쩡한 작업은 판정에 막힌다', async () => {
    expectBlocked(await failureOf(ImageGenerationJob.put()), 'no_access');
    expect(User.findById).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['없다', undefined], ['식별자 꼴이 아닌 글이다', 'not-an-id; zz-raw-input-zz'], ['객체다', { $ne: null }], ['수다', 42], ['null 이다', null],
    ['식별자 꼴의 글이 든 목록이다', [SERVER]],
  ])('명세의 서버 식별자가 %s → 서버 정보를 찾을 수 없다는 문구가 먼저다', async (_name, serverId) => {
    const failure = await failureOf(ImageGenerationJob.put({ spec: { serverId } }));
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(RecheckBlockedError);
    expect([failure.message, failure.code]).toEqual([SERVER_ID_GUIDE, undefined]);
    expectUntouched();
  });

  test("명세가 빈 객체를 적은 글(`{}`)인 작업 → 같은 문구가 먼저다", async () => {
    const failure = await failureOf(ImageGenerationJob.put({ spec: null, runSpec: '{}' }));
    expect(failure).not.toBeInstanceOf(RecheckBlockedError);
    expect(failure.message).toBe(SERVER_ID_GUIDE);
    expectUntouched();
  });

  test.each([
    ['명세가 없다', { spec: null }],
    ['명세가 객체로 읽히지 않는다', { spec: null, runSpec: '[]' }],
  ])('실행 명세를 읽지 못하는 작업(%s) → 다시 시도하라는 안내가 먼저다', async (_name, job) => {
    const failure = await failureOf(ImageGenerationJob.put(job));
    expect(failure).toBeInstanceOf(RunRecordMissingError);
    expect([failure.message, failure.code]).toEqual([RUN_RECORD_MISSING, 'RUN_RECORD_MISSING']);
    expectUntouched();
  });

  test.each([
    ['실행 명세가 멀쩡하다', {}],
    ['실행 명세도 없다', { spec: null }],
  ])('없어진 입력에 값이 실린 작업(%s) → 옮기는 법의 안내가 먼저다', async (_name, job) => {
    const failure = await failureOf(ImageGenerationJob.put({ ...job, inputData: { prompt: 'p', referenceImages: [{ imageId: IMG }] } }));
    expect(failure).toBeInstanceOf(RetiredInputError);
    expect(failure.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expectUntouched();
  });

  // 시작 승인을 받지 못한 작업은 실패가 아니라 정상 종료다 — 판정에 닿지 않고, 판정의 안내가 사유로 남지 않는다
  test.each([
    ['지워진 작업', null],
    ['취소된 작업', 'cancelled'],
    ['이미 끝난 작업', 'completed'],
    ['하다 만 작업을 대기열이 다시 넘겼다', 'processing'],
  ])('시작 승인을 받지 못한 작업(%s) → 판정에 닿지 않는다', async (_name, status) => {
    const reconcile = require('../services/jobReconcileService');
    const interrupted = jest.spyOn(reconcile, 'markInterrupted').mockResolvedValue(undefined);
    const jobId = ImageGenerationJob.put(status ? { status } : {});
    if (!status) ImageGenerationJob.drop(jobId);

    await expect(work(jobId)).resolves.toEqual({ cancelled: true });
    expectUntouched();
    expect(ImageGenerationJob.storedRow(jobId)?.status ?? null).toBe(status);
    expect(ImageGenerationJob.storedRow(jobId)?.error ?? null).toBeNull();
    expect(interrupted.mock.calls).toEqual(status === 'processing' ? [[jobId, reconcile.MESSAGES.redelivered]] : []);
  });
});
