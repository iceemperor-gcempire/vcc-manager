/**
 * 첨부한 미디어는 허용된 소유자의 것만 읽는다 (#1422) — 실제 queueService 코드를 Bull 만 흉내 내어 돌린다.
 *
 * - 넣을 때: 작업을 만드는 길이 여럿이지만 모두 addImageGenerationJob 을 지난다. 거기서 **대기열에 들어갈 그 입력으로** 다시 확인한다
 * - 실행할 때: 워커는 파일을 읽기 직전에 허용 소유자 범위로 다시 찾는다. 확인을 거치지 않은 입력이 대기열에 있어도 남의 파일을 읽지 않는다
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
jest.mock('../models/ImageGenerationJob', () => {
  const ctor = jest.fn();
  ctor.create = jest.fn(async (fields) => ({ ...fields, status: 'pending', save: jest.fn() }));
  ctor.transitionStatus = jest.fn(async () => ({ status: 'processing' }));
  ctor.updateOne = jest.fn(async () => ({ modifiedCount: 1 }));
  ctor.findById = jest.fn();
  ctor.findByIdAndUpdate = jest.fn();
  return ctor;
});
jest.mock('../services/comfyUIService', () => ({ uploadImage: jest.fn() }));
// 미디어 저장소를 흉내 낸다 — 조회 조건(_id · 소유자 범위)을 실제로 따진다
jest.mock('../models/mediaModels', () => {
  const docs = {}; // `${종류}:${id}` → 문서
  const makeModel = (kind) => ({
    findById: jest.fn((id) => ({ select: () => ({ lean: async () => docs[`${kind}:${id}`] || null }) })),
    findOne: jest.fn(async (query) => {
      const doc = docs[`${kind}:${query._id}`];
      if (!doc) return null;
      if (query.userId && !query.userId.$in.includes(String(doc.userId))) return null;
      return doc;
    }),
  });
  const uploaded = { image: makeModel('up-image'), video: makeModel('up-video'), audio: makeModel('up-audio') };
  const generated = { image: makeModel('gen-image'), video: makeModel('gen-video'), audio: makeModel('gen-audio') };
  return { UPLOADED_MEDIA_MODELS_BY_TYPE: uploaded, GENERATED_MEDIA_MODELS_BY_TYPE: generated, BY_NAME: {}, __docs: docs };
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const comfyUIService = require('../services/comfyUIService');
const mediaModels = require('../models/mediaModels');
const { ANY_OWNER, AttachmentRefusedError } = require('../services/attachmentOwnership');
const queueService = require('../services/queueService');

const ME = 'a1'.repeat(12);
const SOMEONE = 'c3'.repeat(12);
const PROJECT_OWNER = 'd4'.repeat(12);
const BOARD_ID = '5f0000000000000000000002';
const SERVER_ID = '5f0000000000000000000001';
const id = (digit) => String(digit).repeat(24);
const MINE = { image: id(1), video: id(2), audio: id(3) };
const THEIRS = { image: id(4), video: id(5), audio: id(6) };
const OWNERS_IMAGE = id(7);

const FIELDS = [
  { name: 'start_image', label: '시작 이미지', type: 'image' },
  { name: 'ref_video', label: '참조 영상', type: 'video' },
  { name: 'ref_audio', label: '참조 오디오', type: 'audio' },
];

let dir;
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-attach-${process.pid}-`));
  const put = (kind, docId, owner, body) => {
    const file = path.join(dir, `${kind}-${docId}.bin`);
    fs.writeFileSync(file, body);
    mediaModels.__docs[`${kind}:${docId}`] = { _id: docId, userId: owner, path: file, filename: path.basename(file), mimeType: 'application/octet-stream' };
  };
  put('up-image', MINE.image, ME, 'my-image');
  put('up-video', MINE.video, ME, 'my-video');
  put('gen-audio', MINE.audio, ME, 'my-audio');
  put('up-image', THEIRS.image, SOMEONE, 'their-image');
  put('gen-video', THEIRS.video, SOMEONE, 'their-video');
  put('up-audio', THEIRS.audio, SOMEONE, 'their-audio');
  put('up-image', OWNERS_IMAGE, PROJECT_OWNER, 'owner-image');
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  mockQueue.added.length = 0;
  mockQueue.add.mockClear();
  ImageGenerationJob.create.mockClear();
  comfyUIService.uploadImage.mockReset().mockImplementation(async (url, buffer, filename) => ({ name: `comfy-${filename}`, sent: buffer.toString() }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const board = () => ({
  _id: BOARD_ID, isActive: true, workflowData: '{}', outputFormat: 'video',
  serverId: { _id: SERVER_ID, serverType: 'ComfyUI' },
  additionalInputFields: FIELDS,
  incrementUsage: jest.fn(async () => {}),
});
const enqueue = (inputData, marker) => {
  Workboard.findById.mockReturnValue({ populate: async () => board() });
  return queueService.addImageGenerationJob(ME, BOARD_ID, inputData, marker);
};

describe('넣을 때 — 대기열에 들어갈 그 입력으로 다시 확인한다', () => {
  test('내 미디어면 들어가고, 허용 소유자(작업 주인)가 입력과 따로 실린다', async () => {
    await enqueue({ prompt: 'p', additionalParams: { start_image: { imageId: MINE.image }, ref_video: { videoId: MINE.video }, ref_audio: MINE.audio } });
    expect(mockQueue.added).toHaveLength(1);
    expect(ImageGenerationJob.create).toHaveBeenCalledTimes(1);   // 아래 거절 테스트의 "만들지 않는다"가 헛돌지 않게
    const { data } = mockQueue.added[0];
    expect(data.attachmentOwnerIds).toEqual([ME]);
    expect(data.inputData.attachmentOwnerIds).toBeUndefined();
    // 대기열 데이터의 맨 위 칸은 이 넷이다 — 칸이 늘면 무엇을 싣는지 여기서 본다
    expect(Object.keys(data).sort()).toEqual(['attachmentOwnerIds', 'inputData', 'jobId', 'workboardData']);
  });

  // 작업을 만드는 길이 확인을 빠뜨렸다고 치고, 문제의 입력을 그대로 넣어 본다
  test.each([
    ['영상 칸에 imageId 로', { ref_video: { imageId: THEIRS.video } }],
    ['영상 칸에 배열로', { ref_video: [{ imageId: THEIRS.video }] }],
    ['오디오 칸에 imageId 로', { ref_audio: { imageId: THEIRS.audio } }],
    ['이미지 칸에 글로', { start_image: THEIRS.image }],
    ['이미지 칸에 _id 로', { start_image: { _id: THEIRS.image } }],
    ['영상 칸에 id 로', { ref_video: { id: THEIRS.video } }],
  ])('남의 미디어를 %s 넣으면 거절한다 — 작업 기록도, 대기열 항목도 만들지 않는다', async (name, additionalParams) => {
    await expect(enqueue({ prompt: 'p', additionalParams })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/^쓸 수 없는 첨부가 있습니다/) });
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
  });

  test('참조 이미지(referenceImages)도 같다', async () => {
    await expect(enqueue({ prompt: 'p', referenceImages: [{ imageId: THEIRS.image }] })).rejects.toMatchObject({ status: 400 });
    await expect(enqueue({ prompt: 'p', referenceImages: [{ imageId: MINE.image }, { imageId: THEIRS.image, method: 'm' }] })).rejects.toMatchObject({ status: 400 });
    expect(mockQueue.added).toHaveLength(0);
  });

  // 호출자(생성 요청 · 재시도 · 파이프라인)가 종류로 알아보고 검증 실패로 다룬다 — 상태 값이나 문구로 가려내지 않게
  test('거절은 정해 둔 오류 종류로 던진다', async () => {
    const refused = await enqueue({ prompt: 'p', additionalParams: { ref_video: { imageId: THEIRS.video } } }).catch((error) => error);
    expect(refused).toBeInstanceOf(AttachmentRefusedError);
    expect(refused.status).toBe(400);
    expect(refused.message).toBe('쓸 수 없는 첨부가 있습니다: 참조 영상');
  });

  test('거절 문구에 사유(없음 · 남의 것)를 싣지 않는다 — 둘이 같은 문구다', async () => {
    const missing = await enqueue({ prompt: 'p', additionalParams: { ref_video: id(9) } }).catch((error) => error);
    const theirs = await enqueue({ prompt: 'p', additionalParams: { ref_video: THEIRS.video } }).catch((error) => error);
    expect(missing).toBeInstanceOf(AttachmentRefusedError);
    expect(missing.message).toBe(theirs.message);
  });

  test('최상위에 넣어도 같다 (additionalParams 가 비었을 때 읽는 자리)', async () => {
    await expect(enqueue({ prompt: 'p', ref_video: { imageId: THEIRS.video } })).rejects.toMatchObject({ status: 400 });
  });

  test('호출하는 쪽이 범위를 넓혀 주면(공유 프로젝트의 주인) 그 사람의 미디어까지 들어간다', async () => {
    await expect(enqueue({ prompt: 'p', additionalParams: { start_image: OWNERS_IMAGE } })).rejects.toMatchObject({ status: 400 });
    await enqueue({ prompt: 'p', additionalParams: { start_image: OWNERS_IMAGE } }, { attachmentOwnerIds: [ME, PROJECT_OWNER] });
    expect(mockQueue.added[0].data.attachmentOwnerIds).toEqual([ME, PROJECT_OWNER]);
  });

  test("관리자가 넣는 작업('any')은 가리지 않고, 그 표시가 그대로 실린다", async () => {
    await enqueue({ prompt: 'p', additionalParams: { ref_video: { imageId: THEIRS.video } } }, { attachmentOwnerIds: ANY_OWNER });
    expect(mockQueue.added[0].data.attachmentOwnerIds).toBe(ANY_OWNER);
  });

  test('입력에 허용 소유자를 적어 보내도 쓰이지 않는다 — 범위는 서버가 정한다', async () => {
    await expect(enqueue({ prompt: 'p', attachmentOwnerIds: ANY_OWNER, additionalParams: { ref_video: { imageId: THEIRS.video }, attachmentOwnerIds: ANY_OWNER } }))
      .rejects.toMatchObject({ status: 400 });
    await enqueue({ prompt: 'p', attachmentOwnerIds: ANY_OWNER, additionalParams: { start_image: MINE.image } });
    expect(mockQueue.added[0].data.attachmentOwnerIds).toEqual([ME]);
  });
});

describe('실행할 때 — 파일을 읽기 직전에 허용 소유자 범위로 다시 찾는다', () => {
  const { loadImageInputs, uploadImageFieldsToComfyUI, uploadVideoFieldsToComfyUI, uploadAudioFieldsToComfyUI } = queueService.attachmentReaders;
  const sentBodies = () => comfyUIService.uploadImage.mock.calls.map((call) => call[1].toString());

  test('내 미디어는 읽어 보낸다 (세 종류)', async () => {
    const input = { additionalParams: { start_image: { imageId: MINE.image }, ref_video: { videoId: MINE.video }, ref_audio: { audioId: MINE.audio } } };
    const images = await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME]);
    const videos = await uploadVideoFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME]);
    const audios = await uploadAudioFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME]);
    expect(Object.keys(images)).toEqual(['start_image']);
    expect(Object.keys(videos)).toEqual(['ref_video']);
    expect(Object.keys(audios)).toEqual(['ref_audio']);
    expect(sentBodies()).toEqual(['my-image', 'my-video', 'my-audio']);
  });

  // 확인을 거치지 않은 입력이 대기열에 있다고 치고(확인을 빠뜨린 길 · 이 변경 전에 들어간 작업), 워커의 읽는 자리를 직접 부른다
  test.each([
    ['영상 칸 { imageId }', uploadVideoFieldsToComfyUI, { ref_video: { imageId: THEIRS.video } }],
    ['영상 칸 { videoId }', uploadVideoFieldsToComfyUI, { ref_video: { videoId: THEIRS.video } }],
    ['영상 칸 글', uploadVideoFieldsToComfyUI, { ref_video: THEIRS.video }],
    ['영상 칸 배열', uploadVideoFieldsToComfyUI, { ref_video: [{ imageId: THEIRS.video }] }],
    ['오디오 칸 { imageId }', uploadAudioFieldsToComfyUI, { ref_audio: { imageId: THEIRS.audio } }],
    ['오디오 칸 { audioId }', uploadAudioFieldsToComfyUI, { ref_audio: { audioId: THEIRS.audio } }],
  ])('남의 미디어 — %s: 읽지 않고, 밖으로 보내지 않는다', async (name, upload, additionalParams) => {
    const map = await upload('http://comfy.example.com', FIELDS, { additionalParams }, [ME]);
    expect(map).toEqual({});
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });

  test('남의 이미지 — 읽지 않는다 (보낸 것 가운데 남의 내용이 없다)', async () => {
    for (const value of [{ imageId: THEIRS.image }, THEIRS.image, [{ imageId: THEIRS.image }], { _id: THEIRS.image }]) {
      comfyUIService.uploadImage.mockClear();
      const map = await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, { additionalParams: { start_image: value } }, [ME]);
      expect(map).toEqual({});
      expect(sentBodies()).not.toContain('their-image');
    }
  });

  test('모델 서버로 보내는 이미지 입력(loadImageInputs)도 같다 — 참조 이미지와 이미지 칸', async () => {
    const mine = await loadImageInputs(FIELDS, { referenceImages: [{ imageId: MINE.image }], additionalParams: { start_image: [MINE.image] } }, [ME]);
    expect(mine.map((image) => image.buffer.toString())).toEqual(['my-image', 'my-image']);
    const theirs = await loadImageInputs(FIELDS, { referenceImages: [{ imageId: THEIRS.image }, THEIRS.image], additionalParams: { start_image: [{ imageId: THEIRS.image }] } }, [ME]);
    expect(theirs).toEqual([]);
  });

  // 참조 이미지는 저장되는 꼴 `{ imageId }` 만 읽는다. 다른 꼴은 저장될 때 사라지거나 다른 값이 되어, 보낼 때와 재시도 때 읽히는 것이 달라진다
  test('참조 이미지를 저장되지 않는 꼴(글 · `id` · `_id`)로 넣으면 내 것이어도 읽지 않는다', async () => {
    const loaded = await loadImageInputs([], { referenceImages: [MINE.image, { id: MINE.image }, { _id: MINE.image }] }, [ME]);
    expect(loaded).toEqual([]);
    const canonical = await loadImageInputs([], { referenceImages: [{ imageId: MINE.image }] }, [ME]);
    expect(canonical.map((image) => image.buffer.toString())).toEqual(['my-image']);
  });

  test('허용 범위에 든 소유자(공유 프로젝트의 주인)의 미디어는 읽는다. 범위 밖이면 읽지 않는다', async () => {
    const input = { additionalParams: { start_image: OWNERS_IMAGE } };
    expect(Object.keys(await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME, PROJECT_OWNER]))).toEqual(['start_image']);
    expect(sentBodies()).toEqual(['owner-image']);
    comfyUIService.uploadImage.mockClear();
    expect(await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME])).toEqual({});
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });

  test("가리지 않는 작업('any')은 누구의 미디어든 읽는다 — 관리자가 넣은 작업", async () => {
    const map = await uploadVideoFieldsToComfyUI('http://comfy.example.com', FIELDS, { additionalParams: { ref_video: { videoId: THEIRS.video } } }, ANY_OWNER);
    expect(Object.keys(map)).toEqual(['ref_video']);
    expect(sentBodies()).toEqual(['their-video']);
  });

  test('허용 소유자를 받지 못하면 아무것도 읽지 않는다', async () => {
    const input = { additionalParams: { start_image: MINE.image, ref_video: MINE.video, ref_audio: MINE.audio } };
    for (const owners of [undefined, null, [], 'everyone']) {
      expect(await uploadVideoFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).toEqual({});
      expect(await uploadAudioFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).toEqual({});
      expect(await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).toEqual({});
    }
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });
});
