/**
 * 생성 요청의 실행 판정 (#1431) — submitGenerationRequest 는 다른 검사보다 먼저 "실행할 수 있는 판인가"를 판정한다:
 * 있는가 · 접근 그룹 · 판의 활성 · 서버의 활성. 막히면 뒤의 검사도, 대기열도 타지 않는다.
 *
 * 접근 판정과 판정 파일은 실물을 쓴다 — 관리자는 접근 검사를 건너뛰므로 일반 사용자로 본다.
 * (요청 검증의 나머지는 generationRequest.test.js 가 본다.)
 */
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(async () => ({ _id: 'job-new', status: 'pending', progress: 0, createdAt: new Date() })),
}));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../services/videoAudioGuard', () => ({ findSilentVideoViolation: jest.fn(async () => null) }));
jest.mock('../services/imageOrientationGuard', () => ({ findOrientationViolation: jest.fn(async () => null) }));
jest.mock('../services/loraFolderGuard', () => ({
  findLoraFolderViolation: jest.fn(async () => null),
  findLoraFieldViolation: jest.fn(() => null),
}));
jest.mock('../services/attachmentOwnership', () => ({
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
  recordReferenceImages: jest.fn(async () => 0),
  describeUnusableAttachments: jest.fn(() => ''),
}));

const Workboard = require('../models/Workboard');
const { addImageGenerationJob } = require('../services/queueService');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findUnusableAttachments } = require('../services/attachmentOwnership');
const { submitGenerationRequest, GenerationRequestError } = require('../services/generationRequest');

const WB = 'b1b1b1b1b1b1b1b1b1b1b1b1';
const member = { _id: 'u1', isAdmin: false, groupIds: ['g1'] };
const stranger = { _id: 'u2', isAdmin: false, groupIds: ['g9'] };
const loner = { _id: 'u3', isAdmin: false, groupIds: [] };
const admin = { _id: 'a1', isAdmin: true, groupIds: [] };

const server = (over = {}) => ({ _id: 'srv-1', serverType: 'ComfyUI', isActive: true, ...over });
const board = (over = {}) => ({
  _id: WB, name: '이미지 판', isActive: true, allowedGroupIds: ['g1'], outputFormat: 'image', additionalInputFields: [], serverId: server(), ...over,
});

// Mongoose 쿼리 흉내 — 무엇을 붙여 읽었는지 적어 둔다
function finds(doc) {
  const calls = { select: [], populate: [] };
  const chain = {
    calls,
    select: (arg) => { calls.select.push(arg); return chain; },
    populate: (...args) => { calls.populate.push(args); return chain; },
    then: (resolve, reject) => Promise.resolve(doc).then(resolve, reject),
  };
  Workboard.findById.mockReturnValue(chain);
  return chain;
}

const submit = (user, body = {}) => submitGenerationRequest({ user, body: { workboardId: WB, prompt: '고양이', ...body } });
const rejection = async (user, body) => {
  try {
    await submit(user, body);
  } catch (e) {
    return e;
  }
  throw new Error('막혀야 하는데 통과했다');
};

beforeEach(() => {
  jest.clearAllMocks();
  Workboard.findById.mockReset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('실행할 수 없는 판 — 뒤의 검사도 대기열도 타지 않는다', () => {
  test.each([
    ['없는 판', member, null, 404, 'Workboard not found'],
    ['접근 그룹에 들지 않은 사용자', stranger, board(), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['그룹이 없는 사용자', loner, board(), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['접근 그룹이 빈 판 (관리자 전용)', member, board({ allowedGroupIds: [] }), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['꺼진 판', member, board({ isActive: false }), 403, '비활성 작업판입니다.'],
    // 접근할 수 없는 사람에게는 그 판이 켜져 있는지, 서버가 어떤지를 알려 주지 않는다
    ['꺼져 있고 접근도 할 수 없는 판', stranger, board({ isActive: false }), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['서버가 꺼져 있고 접근도 할 수 없는 판', stranger, board({ serverId: server({ isActive: false }) }), 403, '이 작업판에 접근할 권한이 없습니다.'],
    ['관리자 — 꺼진 판', admin, board({ isActive: false }), 403, '비활성 작업판입니다.'],
    ['서버가 꺼진 판', member, board({ serverId: server({ isActive: false }) }), 400, '작업판에 연결된 서버를 쓸 수 없습니다.'],
    ['관리자 — 서버가 꺼진 판', admin, board({ serverId: server({ isActive: false }) }), 400, '작업판에 연결된 서버를 쓸 수 없습니다.'],
    ['연결된 서버가 없는 판', member, board({ serverId: null }), 400, '작업판에 연결된 서버를 쓸 수 없습니다.'],
    // 판이 꺼진 것이 서버보다 먼저다
    ['꺼져 있고 서버도 꺼진 판', member, board({ isActive: false, serverId: server({ isActive: false }) }), 403, '비활성 작업판입니다.'],
  ])('%s', async (_name, user, doc, status, message) => {
    finds(doc);
    const e = await rejection(user);
    expect(e).toBeInstanceOf(GenerationRequestError);
    expect({ status: e.status, message: e.message }).toEqual({ status, message });
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(findSilentVideoViolation).not.toHaveBeenCalled();
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('막힌 요청은 프롬프트가 없어도 판정의 답을 받는다 — 판의 설정(프롬프트 필수 여부)을 먼저 드러내지 않는다', async () => {
    finds(board());
    const e = await rejection(stranger, { prompt: undefined });
    expect(e.status).toBe(403);
  });

  test.each([['글', 'not-an-id'], ['조회 연산자 꼴의 객체', { $ne: null }], ['배열', [WB]]])(
    '식별자 꼴이 아닌 값(%s)은 조회하지 않고 404', async (_name, workboardId) => {
      const e = await rejection(member, { workboardId });
      expect(e).toBeInstanceOf(GenerationRequestError);
      expect(e.status).toBe(404);
      expect(Workboard.findById).not.toHaveBeenCalled();
      expect(addImageGenerationJob).not.toHaveBeenCalled();
    });
});

describe('실행할 수 있는 판', () => {
  test('서버를 붙여 한 번 읽고, 판정한 그 문서로 뒤의 검사를 한다', async () => {
    const doc = board();
    const chain = finds(doc);
    await submit(member);
    expect(Workboard.findById).toHaveBeenCalledTimes(1);
    expect(Workboard.findById).toHaveBeenCalledWith(WB);
    expect(chain.calls).toEqual({ select: [], populate: [['serverId']] });
    expect(findUnusableAttachments.mock.calls[0][0].workboard).toBe(doc);
    expect(findSilentVideoViolation.mock.calls[0][0]).toBe(doc);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(addImageGenerationJob.mock.calls[0].slice(0, 2)).toEqual(['u1', WB]);
  });

  // 판정한 판과 대기열에 들어가는 판이 같아야 한다 — 요청이 보낸 값을 그대로 넘기면, 뒤의 자리가 그 값을 다르게 읽을 때 둘이 갈린다
  test('대기열에는 요청이 보낸 값이 아니라 판정이 읽은 문서의 식별자를 넘긴다 — 어떤 꼴로 보내든', async () => {
    const readId = new (require('mongoose').Types.ObjectId)(WB); // 읽힌 문서가 가진 식별자 — 같은 객체가 넘어가는지 본다
    for (const sent of [WB, WB.toUpperCase(), { _id: WB.toUpperCase() }, { _id: WB, _bsontype: 'ObjectId' }]) {
      addImageGenerationJob.mockClear();
      finds(board({ _id: readId }));
      await submit(member, { workboardId: sent });
      expect(Workboard.findById).toHaveBeenLastCalledWith(WB);
      expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
      expect(addImageGenerationJob.mock.calls[0][1]).toBe(readId);
    }
  });

  test('관리자는 접근 그룹과 무관하게 실행한다', async () => {
    finds(board({ allowedGroupIds: [] }));
    await submit(admin);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });

  test('활성 칸이 없는 옛 문서(판 · 서버)는 켜져 있는 것으로 읽는다', async () => {
    const old = board({ serverId: { _id: 'srv-1', serverType: 'ComfyUI' } });
    delete old.isActive;
    finds(old);
    await submit(member);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
  });
});
