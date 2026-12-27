/**
 * submitGenerationRequest (#1269) — 라우트 밖에서 직접 불러도 같은 검증을 거친다.
 *
 * 라우트를 거친 검증 내용은 jobsAttachmentOwnership · jobsModelFolders · jobsLoraFolders 가 이미 고정한다
 * (그 테스트들이 이 서비스를 지나간다). 여기서는 서비스의 계약 — 상태 코드가 실린 오류, 검증에 걸리면
 * 작업을 만들지 않는다, 통과하면 작업 문서를 돌려준다 — 를 본다.
 */
let mockHasAccess = true;

jest.mock('../middleware/auth', () => ({ userHasWorkboardAccess: () => mockHasAccess, buildProjectAccessFilter: (user) => ({ userId: user._id }) }));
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
  describeUnusableAttachments: jest.fn(() => ''),
}));

const Workboard = require('../models/Workboard');
const { addImageGenerationJob } = require('../services/queueService');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { findUnusableAttachments, ANY_OWNER, RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');
const { submitGenerationRequest, GenerationRequestError } = require('../services/generationRequest');

const user = { _id: 'user-1', isAdmin: false };
const WB = 'b1b1b1b1b1b1b1b1b1b1b1b1';
const MISSING = 'c1c1c1c1c1c1c1c1c1c1c1c1';
const board = (over = {}) => ({
  _id: WB, isActive: true, outputFormat: 'image', additionalInputFields: [], serverId: { _id: 'srv-1', isActive: true }, ...over,
});
// 실행 판정은 서버를 붙여 읽는다 (#1431) — 조회 결과를 쿼리 꼴로 돌려준다
const finds = (doc) => Workboard.findById.mockReturnValue({ populate: async () => doc });

// 생성 요청이 대기열에 넘기는 작업 입력의 칸 — 이 목록이 전부다
const QUEUED_KEYS = [
  'additionalParams', 'aiModel', 'imageSize', 'negativePrompt', 'prompt', 'randomSeed', 'referenceImageMethod',
  'seed', 'stylePreset', 'tags', 'upscaleMethod',
];

const rejection = async (body, as = user) => {
  try {
    await submitGenerationRequest({ user: as, body });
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

describe('프로젝트 지정 생성', () => {
  const Project = require('../models/Project');
  afterEach(() => jest.restoreAllMocks());
  const withProject = (doc) => jest.spyOn(Project, 'findOne').mockReturnValue({ select: () => ({ lean: async () => doc }) });
  const body = { workboardId: WB, prompt: 'p', tags: [WB], projectId: MISSING };
  test('읽을 수 있는 프로젝트 태그와 기존 태그를 함께 대기열에 보낸다', async () => {
    const find = withProject({ tagId: MISSING });
    await submitGenerationRequest({ user, body });
    expect(find).toHaveBeenCalledWith({ _id: MISSING, userId: user._id });
    expect(addImageGenerationJob.mock.calls[0][2].tags).toEqual([WB, MISSING]);
    expect(body.tags).toEqual([WB]);
  });
  test('잘못된 식별자와 접근할 수 없는 프로젝트는 등록하지 않는다', async () => {
    const find = withProject(null);
    expect((await rejection({ ...body, projectId: {} })).message).toMatch(/프로젝트 ID/);
    expect(find).not.toHaveBeenCalled();
    expect((await rejection(body)).message).toMatch(/프로젝트/);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });
});

describe('submitGenerationRequest — 검증 실패는 상태 코드가 실린 오류, 작업은 만들지 않는다', () => {
  test.each([
    ['workboardId 없음', {}, () => {}, 400, /Missing required fields/],
    ['없는 작업판', { workboardId: MISSING, prompt: 'p' }, () => finds(null), 404, /Workboard not found/],
    ['식별자 꼴이 아닌 값', { workboardId: 'x', prompt: 'p' }, () => {}, 404, /Workboard not found/],
    ['접근 권한 없음', { workboardId: WB, prompt: 'p' }, () => { mockHasAccess = false; }, 403, /접근할 권한/],
    ['프롬프트 없음', { workboardId: WB }, () => {}, 400, /Missing required fields/],
    // #1460 — 프롬프트 · 부정 프롬프트는 글이다. 목록 · 객체 · 수로 온 값은 받지 않는다
    ['프롬프트가 목록', { workboardId: WB, prompt: ['1', 0] }, () => {}, 400, /^프롬프트는 글이어야 합니다\.$/],
    ['프롬프트가 객체', { workboardId: WB, prompt: { text: 'p' } }, () => {}, 400, /^프롬프트는 글이어야 합니다\.$/],
    ['프롬프트가 수', { workboardId: WB, prompt: 7 }, () => {}, 400, /^프롬프트는 글이어야 합니다\.$/],
    ['부정 프롬프트가 목록', { workboardId: WB, prompt: 'p', negativePrompt: ['1', 0] }, () => {}, 400, /^부정 프롬프트는 글이어야 합니다\.$/],
    ['부정 프롬프트가 객체', { workboardId: WB, prompt: 'p', negativePrompt: { a: 1 } }, () => {}, 400, /^부정 프롬프트는 글이어야 합니다\.$/],
    ['프롬프트가 참거짓', { workboardId: WB, prompt: true }, () => {}, 400, /^프롬프트는 글이어야 합니다\.$/],
    ['부정 프롬프트가 수', { workboardId: WB, prompt: 'p', negativePrompt: 7 }, () => {}, 400, /^부정 프롬프트는 글이어야 합니다\.$/],
    ['부정 프롬프트가 참거짓', { workboardId: WB, prompt: 'p', negativePrompt: false }, () => {}, 400, /^부정 프롬프트는 글이어야 합니다\.$/],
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
    expect(inputData).toMatchObject({ prompt: '고양이', negativePrompt: 'blurry', additionalParams: {}, tags: [] });
  });

  test('호출자가 준 marker 에서는 conversationId 만 작업 등록에 넘긴다 — 요청 본문의 같은 이름은 표시가 되지 않는다 (#1342)', async () => {
    // 허용 소유자는 호출자가 정하지 못한다 — marker 에 넣어도 여기서 정한 값이 간다
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', conversationId: 'from-body' }, marker: { conversationId: 'conv-1', attachmentOwnerIds: 'any', other: 'x' } });
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ conversationId: 'conv-1', attachmentOwnerIds: ['user-1'] });
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', conversationId: 'from-body', marker: { conversationId: 'x' } } });
    expect(addImageGenerationJob.mock.calls[1][3]).toEqual({ attachmentOwnerIds: ['user-1'] });
    expect(addImageGenerationJob.mock.calls[1][2].conversationId).toBeUndefined();
  });

  // #1422 — 검사하는 값과 실행되는 값이 따로면 검사한 것과 다른 것이 실행된다. 대기열에 넣을 입력을 한 번 만들고 모두가 그 객체를 읽는다
  test('소유 확인 · 사전 검사 · 대기열이 같은 객체 하나와 같은 허용 소유자를 받는다', async () => {
    await submitGenerationRequest({
      user, body: { workboardId: WB, prompt: 'p', additionalParams: { start: [{ imageId: 'img-2' }] }, start: 'top-level-only' },
    });
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(findUnusableAttachments.mock.calls[0][0].inputData).toBe(queued);
    expect(findSilentVideoViolation.mock.calls[0][1]).toBe(queued);
    expect(findOrientationViolation.mock.calls[0][1]).toBe(queued);
    // 본문 최상위의 임의 칸은 그 객체에 없다
    expect(Object.keys(queued).sort()).toEqual(QUEUED_KEYS);
    const owners = ['user-1'];
    expect(findUnusableAttachments.mock.calls[0][0].ownerIds).toEqual(owners);
    expect(findSilentVideoViolation.mock.calls[0][2]).toEqual(owners);
    expect(findOrientationViolation.mock.calls[0][2]).toEqual(owners);
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: owners });
  });

  test("관리자의 요청은 가리지 않는 범위('any')로 대기열에 넘긴다 (소유 확인은 하지 않는다)", async () => {
    await submitGenerationRequest({ user: { _id: 'admin-1', isAdmin: true }, body: { workboardId: WB, prompt: 'p', additionalParams: { start: [{ imageId: 'img-1' }] } } });
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(addImageGenerationJob.mock.calls[0][3]).toEqual({ attachmentOwnerIds: ANY_OWNER });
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
  });

  test('큐 등록 실패 같은 그 밖의 오류는 GenerationRequestError 가 아니다 (라우트가 예전처럼 400 으로 답한다)', async () => {
    addImageGenerationJob.mockRejectedValueOnce(new Error('queue down'));
    const e = await rejection({ workboardId: WB, prompt: 'p' });
    expect(e).not.toBeInstanceOf(GenerationRequestError);
    expect(e.message).toBe('queue down');
  });
});

// #1422 (v5) — 작업 입력 최상위의 참조 이미지 칸은 없앤 입력이다. 값이 실린 요청은 받지 않고 대신 쓸 자리를 알린다
describe('submitGenerationRequest — 없어진 입력(최상위 참조 이미지)', () => {
  const IMG = 'a'.repeat(24);
  const admin = { _id: 'admin-1', isAdmin: true };
  const imageBoard = (over = {}) => board({ additionalInputFields: [{ name: 'start', label: '시작 이미지', type: 'image', ...over }] });

  test.each([
    ['id 가 든 목록', [{ imageId: IMG }]],
    ['글 id 의 목록', [IMG]],
    ['목록이 아닌 객체 하나', { imageId: IMG }],
    ['글', IMG],
    ['빈 글', ''],
    ['false', false],
    ['0', 0],
    ['빈 객체', {}],
    ['읽을 id 가 없는 목록', [null]],
  ])('값이 실린 요청(%s) → 400 과 안내, 작업은 만들지 않는다', async (_name, referenceImages) => {
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages });
    expect(e).toBeInstanceOf(GenerationRequestError);
    expect(e.status).toBe(400);
    expect(e.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('관리자의 요청에도 같다', async () => {
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages: [{ imageId: IMG }] }, admin);
    expect(e.status).toBe(400);
    expect(e.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  // 안내가 먼저다 — 그 칸에 적힌 것이 누구의 미디어인지, 판의 다른 칸이 채워졌는지는 따지지 않는다
  test('첨부 확인 · 사전 검사보다 먼저 답한다 — 그 검사들을 부르지 않는다', async () => {
    findUnusableAttachments.mockResolvedValue([{ field: 'start', label: '시작 이미지', type: 'image', id: IMG, reason: 'not_owned' }]);
    finds(imageBoard());
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages: [{ imageId: IMG }], additionalParams: { start: [{ imageId: IMG }] } });
    expect(e.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(findUnusableAttachments).not.toHaveBeenCalled();
    expect(findSilentVideoViolation).not.toHaveBeenCalled();
    expect(findOrientationViolation).not.toHaveBeenCalled();
    findUnusableAttachments.mockResolvedValue([]);
  });

  test('필수 첨부가 빈 판에 그 입력으로 이미지를 보낸 요청 → "필수 첨부 누락"이 아니라 안내로 답한다', async () => {
    finds(imageBoard({ required: true }));
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages: [{ imageId: IMG }] });
    expect(e.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
  });

  // 앞선 거절이 먼저다 — 판 판정 → 프롬프트 → 글 작업판. 그 사유로 답하고 안내는 내지 않는다
  test('접근할 수 없는 판에는 안내가 아니라 403 이다', async () => {
    mockHasAccess = false;
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages: [{ imageId: IMG }] });
    expect(e.status).toBe(403);
    expect(e.message).not.toBe(RETIRED_REFERENCE_INPUT_GUIDE);
  });

  test('프롬프트가 빈 요청에는 안내가 아니라 프롬프트 누락으로 답한다', async () => {
    const e = await rejection({ workboardId: WB, referenceImages: [{ imageId: IMG }] });
    expect(e.status).toBe(400);
    expect(e.message).toBe('Missing required fields: workboardId, prompt');
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test('글 작업판에는 안내가 아니라 글 작업판의 사유로 답한다', async () => {
    finds(board({ outputFormat: 'text' }));
    const e = await rejection({ workboardId: WB, prompt: 'p', referenceImages: [{ imageId: IMG }] });
    expect(e.status).toBe(400);
    expect(e.message).toMatch(/^텍스트 작업판은 이 경로로 실행할 수 없습니다/);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
  });

  test.each([
    ['칸이 없다', {}],
    ['null', { referenceImages: null }],
    ['빈 목록 (옛 화면이 보내는 값)', { referenceImages: [] }],
  ])('받는 값(%s) → 작업을 만들고, 대기열에 넘기는 입력에는 그 칸이 없다', async (_name, extra) => {
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', ...extra } });
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(Object.keys(queued).sort()).toEqual(QUEUED_KEYS);
    expect('referenceImages' in queued).toBe(false);
  });

  // 이름이 같은 판의 칸은 작업판 칸이다 — additionalParams 로 온 값은 그 칸의 값으로 넘어간다
  test('additionalParams 안의 같은 이름은 없어진 입력이 아니다', async () => {
    finds(board({ additionalInputFields: [{ name: 'referenceImages', label: '참조 이미지', type: 'image' }] }));
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', additionalParams: { referenceImages: [{ imageId: IMG }] } } });
    const queued = addImageGenerationJob.mock.calls[0][2];
    expect(queued.additionalParams).toEqual({ referenceImages: [{ imageId: IMG }] });
    expect(Object.keys(queued).sort()).toEqual(QUEUED_KEYS);
  });
});

describe('조건이 붙은 첨부 칸', () => {
  beforeEach(() => finds(board({ additionalInputFields: [
    { name: 'mode', type: 'select', defaultValue: 'text', options: [{ value: 'text' }, { value: 'image' }] },
    { name: 'source', type: 'image', required: true, activeWhen: { field: 'mode', oneOf: ['image'] } },
  ] })));

  test('숨긴 이미지는 대기열에 보내지 않는다', async () => {
    await submitGenerationRequest({ user, body: { workboardId: WB, prompt: 'p', additionalParams: { source: [{ imageId: WB }] } } });
    expect(addImageGenerationJob.mock.calls[0][2].additionalParams).toEqual({});
  });

  test('이미지 모드에서는 필수 첨부를 확인한다', async () => {
    const error = await rejection({ workboardId: WB, prompt: 'p', additionalParams: { mode: { value: 'image' } } });
    expect(error.message).toMatch(/필수 첨부/);
  });
});
