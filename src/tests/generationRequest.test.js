/**
 * submitGenerationRequest (#1269) — 라우트 밖에서 직접 불러도 같은 검증을 거친다.
 *
 * 라우트를 거친 검증 내용은 jobsAttachmentOwnership · jobsModelFolders · jobsLoraFolders 가 이미 고정한다
 * (그 테스트들이 이 서비스를 지나간다). 여기서는 서비스의 계약 — 상태 코드가 실린 오류, 검증에 걸리면
 * 작업을 만들지 않는다, 통과하면 작업 문서를 돌려준다 — 를 본다.
 */
let mockHasAccess = true;

jest.mock('../middleware/auth', () => ({ userHasWorkboardAccess: () => mockHasAccess }));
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
  // 소유 확인만 흉내 낸다 — 값에서 id 를 꺼내는 함수 등 나머지는 실제 것을 쓴다 (#1422)
  ...jest.requireActual('../services/attachmentOwnership'),
  findUnusableAttachments: jest.fn(async () => []),
  recordReferenceImages: jest.fn(async () => 0),
  describeUnusableAttachments: jest.fn(() => ''),
}));

const Workboard = require('../models/Workboard');
const { addImageGenerationJob } = require('../services/queueService');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { findUnusableAttachments, recordReferenceImages, ANY_OWNER } = require('../services/attachmentOwnership');
const { submitGenerationRequest, GenerationRequestError } = require('../services/generationRequest');

const user = { _id: 'user-1', isAdmin: false };
const WB = 'b1b1b1b1b1b1b1b1b1b1b1b1';
const MISSING = 'c1c1c1c1c1c1c1c1c1c1c1c1';
const board = (over = {}) => ({
  _id: WB, isActive: true, outputFormat: 'image', additionalInputFields: [], serverId: { _id: 'srv-1', isActive: true }, ...over,
});
// 실행 판정은 서버를 붙여 읽는다 (#1431) — 조회 결과를 쿼리 꼴로 돌려준다
const finds = (doc) => Workboard.findById.mockReturnValue({ populate: async () => doc });

const rejection = async (body) => {
  try {
    await submitGenerationRequest({ user, body });
  } catch (e) {
    return e;
  }
  throw new Error('검증에 걸려야 하는데 통과했다');
};

beforeEach(() => {
  jest.clearAllMocks();
  mockHasAccess = true;
  finds(board());
});

describe('submitGenerationRequest — 검증 실패는 상태 코드가 실린 오류, 작업은 만들지 않는다', () => {
  test.each([
    ['workboardId 없음', {}, () => {}, 400, /Missing required fields/],
    ['없는 작업판', { workboardId: MISSING, prompt: 'p' }, () => finds(null), 404, /Workboard not found/],
    ['식별자 꼴이 아닌 값', { workboardId: 'x', prompt: 'p' }, () => {}, 404, /Workboard not found/],
    ['접근 권한 없음', { workboardId: WB, prompt: 'p' }, () => { mockHasAccess = false; }, 403, /접근할 권한/],
    ['프롬프트 없음', { workboardId: WB }, () => {}, 400, /Missing required fields/],
    ['텍스트 작업판', { workboardId: WB, prompt: 'p' }, () => finds(board({ outputFormat: 'text' })), 400, /generate-prompt/],
    ['필수 첨부 누락', { workboardId: WB, prompt: 'p' },
      () => finds(board({ additionalInputFields: [{ name: 'start', label: '시작 이미지', type: 'image', required: true }] })),
      400, /필수 첨부가 누락되었습니다: 시작 이미지/],
    ['무음 영상 가드', { workboardId: WB, prompt: 'p' }, () => findSilentVideoViolation.mockResolvedValueOnce('소리가 없는 영상입니다'), 400, /소리가 없는 영상/],
    ['베이스 모델 칸은 있는데 값 없음', { workboardId: WB, prompt: 'p' },
      () => finds(board({ additionalInputFields: [{ name: 'base_model', label: '모델', type: 'baseModel' }] })),
      400, /베이스 모델이 지정되지 않았습니다/],
    // #1163 — 값 검사는 라우트가 아니라 서비스에 있어야 채팅 도구의 생성 요청도 걸린다
    ['선택지 밖 값', { workboardId: WB, prompt: 'p', additionalParams: { length: '362' } },
      () => finds(board({ additionalInputFields: [{ name: 'length', label: '길이', type: 'select', options: [{ value: '124' }, { value: '244' }] }] })),
      400, /지원하지 않는 값입니다: 길이 = 362/],
    ['범위 밖 숫자', { workboardId: WB, prompt: 'p', additionalParams: { cfg: 9 } },
      () => finds(board({ additionalInputFields: [{ name: 'cfg', label: 'CFG', type: 'number', validation: { min: 1, max: 5 } }] })),
      400, /지원하지 않는 값입니다: CFG = 9/],
  ])('%s', async (_name, body, arrange, status, message) => {
    arrange();
    const e = await rejection(body);
    expect(e).toBeInstanceOf(GenerationRequestError);
    expect(e.status).toBe(status);
    expect(e.message).toMatch(message);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });
});

describe('submitGenerationRequest — 통과', () => {
  test('작업을 등록하고 작업 문서를 돌려준다. 안 보낸 부정 프롬프트는 판 기본값', async () => {
    finds(board({ defaultNegativePrompt: 'blurry' }));
    const job = await submitGenerationRequest({ user, body: { workboardId: WB, prompt: '  고양이  ', tags: 'not-array' } });
    expect(job._id).toBe('job-new');
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    const [userId, workboardId, inputData] = addImageGenerationJob.mock.calls[0];
    expect(userId).toBe('user-1');
    expect(workboardId).toBe(WB);
    expect(inputData).toMatchObject({ prompt: '고양이', negativePrompt: 'blurry', referenceImages: [], additionalParams: {}, tags: [] });
  });

  // #1422 — 검사하는 값과 실행되는 값이 따로면 검사한 것과 다른 것이 실행된다. 대기열에 넣을 입력을 한 번 만들고 모두가 그 객체를 읽는다
  test('소유 확인 · 사전 검사 · 대기열 · 참조 기록이 같은 객체 하나와 같은 허용 소유자를 받는다', async () => {
    await submitGenerationRequest({
      user, body: { workboardId: WB, prompt: 'p', referenceImages: [{ imageId: 'img-1' }], additionalParams: { start: [{ imageId: 'img-2' }] }, start: 'top-level-only' },
    });
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(findUnusableAttachments.mock.calls[0][0].inputData).toBe(queued);
    expect(findSilentVideoViolation.mock.calls[0][1]).toBe(queued);
    expect(findOrientationViolation.mock.calls[0][1]).toBe(queued);
    expect(recordReferenceImages.mock.calls[0][0].inputData).toBe(queued);
    // 본문 최상위의 임의 칸은 그 객체에 없다
    expect(Object.keys(queued).sort()).toEqual([
      'additionalParams', 'aiModel', 'imageSize', 'negativePrompt', 'prompt', 'randomSeed', 'referenceImageMethod', 'referenceImages',
      'seed', 'stylePreset', 'tags', 'upscaleMethod',
    ]);
    const owners = ['user-1'];
    expect(findUnusableAttachments.mock.calls[0][0].ownerIds).toEqual(owners);
    expect(findSilentVideoViolation.mock.calls[0][2]).toEqual(owners);
    expect(findOrientationViolation.mock.calls[0][2]).toEqual(owners);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: owners });
    expect(recordReferenceImages.mock.calls[0][0].ownerIds).toEqual(owners);
  });

  test('참조 기록은 작업을 만든 뒤에, 그 작업의 id 로 맡긴다', async () => {
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', referenceImages: [{ imageId: 'img-1' }, { imageId: 'img-2' }] } });
    expect(recordReferenceImages).toHaveBeenCalledTimes(1);
    expect(recordReferenceImages.mock.calls[0][0].jobId).toBe('job-new');
    expect(addImageGenerationJob.mock.invocationCallOrder[0]).toBeLessThan(recordReferenceImages.mock.invocationCallOrder[0]);
  });

  test("관리자의 요청은 참조 기록도 가리지 않는 범위('any')로 맡긴다 (소유 확인은 하지 않는다)", async () => {
    await submitGenerationRequest({ user: { _id: 'admin-1', isAdmin: true }, body: { workboardId: WB, prompt: 'p', referenceImages: [{ imageId: 'img-1' }] } });
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(recordReferenceImages.mock.calls[0][0].ownerIds).toBe(ANY_OWNER);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: ANY_OWNER });
  });

  test('작업을 만들지 못하면 참조 기록을 맡기지 않는다', async () => {
    addImageGenerationJob.mockRejectedValueOnce(new Error('queue down'));
    await expect(submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', referenceImages: [{ imageId: 'img-1' }] } })).rejects.toThrow('queue down');
    expect(recordReferenceImages).not.toHaveBeenCalled();
  });

  // 태그를 푸는 일(거르기 · 꼴 보기)은 대기열에 넣는 자리가 한다 (#1428) — 여기서는 받은 목록을 손대지 않고 넘겨야 그 자리가 본다
  test('요청의 태그 목록은 그대로 대기열에 넣는 자리로 넘긴다 — 꼴이 틀린 원소도 빼거나 고치지 않는다', async () => {
    // 보낸 목록과 기대하는 목록을 따로 만든다 — 같은 배열을 가리키면 코드가 그 배열을 고쳐도(순서를 뒤집는 등) 함께 바뀌어 같아 보인다
    const sent = () => ['aaaaaaaaaaaaaaaaaaaaaaaa', 'not-a-tag-id', { _id: 'bbbbbbbbbbbbbbbbbbbbbbbb', name: 'x' }, null, 'AAAAAAAAAAAAAAAAAAAAAAAA', 7];
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', tags: sent() } });
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(addImageGenerationJob.mock.calls[0][2].tags).toEqual(sent());
  });

  test.each([['없음', undefined], ['null', null], ['글', 'aaaaaaaaaaaaaaaaaaaaaaaa'], ['객체', { 0: 'aaaaaaaaaaaaaaaaaaaaaaaa' }], ['숫자', 7]])(
    '목록이 아닌 태그 값(%s)은 빈 목록으로 넘긴다', async (name, tags) => {
      await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', tags } });
      expect(addImageGenerationJob.mock.calls[0][2].tags).toEqual([]);
    });

  test('대기열에 넣는 자리가 태그 값의 꼴을 받지 않으면 검증 실패(400)로 돌려준다 (#1428) — 채팅 도구도 검증 실패로 다룬다', async () => {
    const { TagShapeError } = require('../services/tagAccess');
    addImageGenerationJob.mockRejectedValueOnce(new TagShapeError());
    const e = await rejection({ workboardId: WB, prompt: 'p', tags: ['not-a-tag-id'] });
    expect(e).toBeInstanceOf(GenerationRequestError);
    expect(e.status).toBe(400);
    expect(e.message).toBe('태그 값의 형식이 올바르지 않습니다');
    expect(recordReferenceImages).not.toHaveBeenCalled();
  });

  test('큐 등록 실패 같은 그 밖의 오류는 GenerationRequestError 가 아니다 (라우트가 예전처럼 400 으로 답한다)', async () => {
    addImageGenerationJob.mockRejectedValueOnce(new Error('queue down'));
    const e = await rejection({ workboardId: WB, prompt: 'p' });
    expect(e).not.toBeInstanceOf(GenerationRequestError);
    expect(e.message).toBe('queue down');
  });
});
