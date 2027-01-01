/**
 * 첨부한 미디어는 허용된 소유자의 것만 읽는다 (#1422) — 실제 queueService 코드를 돌린다. 이 파일 맨 위에 jest.mock 으로 적은 모듈
 * (대기열 · Redis · 판 · 서버 · 사용자의 조회 · 작업 모델의 저장소 · 기동 때의 작업 정리 · ComfyUI 를 부르는 함수 · 미디어 모델)은 흉내다.
 *
 * - 넣을 때: 작업을 만드는 길이 여럿이지만 모두 addImageGenerationJob 을 지난다. 거기서 **작업으로 만들 그 입력으로** 다시 확인하고,
 *   허용 소유자를 작업 문서의 실행 명세에 적는다. 대기열 항목에는 작업의 식별자만 싣는다
 * - 실행할 때: 워커는 작업 문서에서 입력과 허용 소유자를 읽고, 파일을 읽기 직전에 그 범위로 다시 찾는다.
 *   확인을 거치지 않은 입력이 작업 문서에 있어도 그 범위 밖의 파일을 읽지 않는다
 * - 입력에 적힌 첨부를 읽지 못하면 (#1427): 그 첨부를 빼고 돌리지 않는다 — 읽는 자리가 던지고, 작업은 그 사유로 실패한다
 *
 * 작업 모델도 jest.mock 으로 바꿔 끼운다 — 실제 스키마에 저장소만 흉내 낸 것이다 (setup/storedJobs): 입구가 만든 문서가 저장 형식을 지나
 * 워커에게 간다.
 * "워커가 받는 값"은 워커를 실제로 돌려 처리기가 받은 값이다 (workerSees).
 * 워커는 처리기에 넘기기 전에 꺼낸 작업을 판정한다 (#1452 — 작업 주인이 지금 그 판을 실행할 수 있는가). 이 파일의 견본은 그 판정을 지난다:
 * 켜져 있고 승인된 주인이 판의 접근 그룹에 들고, 판은 넣을 때의 서버에 연결돼 있다 (setup/queueRecheckDoubles). 넣을 때 정해 명세에 적은
 * 허용 소유자는 그 판정과 무관하게 그대로 쓰인다. 판정에 막히는 경우는 queueRecheckOnStart.test.js 가 본다.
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
// 워커의 판정(#1452)이 읽는 작업 주인 — 실제 모델로 DB 없이 조회하면 기다리다 끝난다
jest.mock('../models/User', () => ({ findById: jest.fn() }));
// 작업 모델은 실제 스키마를 쓴다 — 저장될 꼴(바뀌는 값 · 받지 않는 값)은 진짜가 정하고, 저장하는 일만 흉내 낸다 (setup/storedJobs).
// 스키마가 받지 않는 입력으로 "들어갔다"고 통과하는 테스트가 되지 않게
jest.mock('../models/ImageGenerationJob', () => jest.requireActual('./setup/storedJobs').storedJobModel());
// 시작할 때의 작업 정리는 여기서 보지 않는다 — 실제 모델로 DB 없이 조회하면 기다리다 끝난다
jest.mock('../services/jobReconcileService', () => ({ failInterruptedOnStartup: jest.fn(async () => {}), markInterrupted: jest.fn(async () => {}) }));
jest.mock('../services/comfyUIService', () => ({ uploadImage: jest.fn(), submitWorkflow: jest.fn() }));
// 미디어 저장소를 흉내 낸다 — 조회 조건(_id · 소유자 범위)을 실제로 따진다
jest.mock('../models/mediaModels', () => {
  const docs = {}; // `${종류}:${id}` → 문서
  const makeModel = (kind) => ({
    findById: jest.fn((id) => ({ select: () => ({ lean: async () => docs[`${kind}:${String(id).toLowerCase()}`] || null }) })),
    findOne: jest.fn(async (query) => {
      const doc = docs[`${kind}:${String(query._id).toLowerCase()}`];   // id 는 대소문자를 가리지 않는다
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
const Server = require('../models/Server');
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const comfyUIService = require('../services/comfyUIService');
const mongoose = require('mongoose');
const mediaModels = require('../models/mediaModels');
const {
  ANY_OWNER, SERVER_ADDED_INPUT_KEYS, AttachmentRefusedError, AttachmentUnreadableError, AttachmentUploadError, RetiredInputError, RETIRED_REFERENCE_INPUT_GUIDE, collectAttachmentRefs,
} = require('../services/attachmentOwnership');
const { storedInputOf } = require('../services/jobRun');
const { handlerArgsOf } = require('./setup/storedJobs');
const { boardReads, ownerReads, ownerRow, RECHECK_GROUP } = require('./setup/queueRecheckDoubles');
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
const MINE_LETTERS = 'ab'.repeat(12);   // 글자가 든 id — 대문자로 보내도 같은 문서다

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
  put('up-image', MINE_LETTERS, ME, 'my-image-letters');
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  mockQueue.added.length = 0;
  mockQueue.add.mockClear();
  ImageGenerationJob.resetStore();
  seenByJob.clear();
  // 워커가 실행하는 자리에서 읽는 서버 문서 (#1411)
  Server.findById.mockReset().mockReturnValue({ select: async () => ({ serverType: 'ComfyUI', serverUrl: 'http://comfy.example.com', configuration: {} }) });
  // 워커가 꺼낸 작업을 판정할 때 읽는 주인과 판 (#1452) — 넣은 뒤 달라진 것이 없는 견본이다. 사례가 판을 따로 놓으면(enqueue) 그 판이 읽힌다
  User.findById.mockReset().mockImplementation(ownerReads((id) => ownerRow(id)));
  Workboard.findById.mockReset().mockImplementation(boardReads(() => board()));
  comfyUIService.submitWorkflow.mockReset();
  comfyUIService.uploadImage.mockReset().mockImplementation(async (url, buffer, filename) => ({ name: `comfy-${filename}`, sent: buffer.toString() }));
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

const board = (fields = FIELDS) => ({
  _id: BOARD_ID, isActive: true, allowedGroupIds: [RECHECK_GROUP], workflowData: '{}', outputFormat: 'video',
  serverId: { _id: SERVER_ID, serverType: 'ComfyUI' },
  additionalInputFields: fields,
  incrementUsage: jest.fn(async () => {}),
});
const enqueue = (inputData, marker, fields) => {
  // 대기열 입구(통째로)와 워커의 판정(고른 칸만)이 이 판을 읽는다
  Workboard.findById.mockImplementation(boardReads(() => board(fields)));
  return queueService.addImageGenerationJob(ME, BOARD_ID, inputData, marker);
};

const REF_FIELD = { name: 'referenceImages', label: '참조 이미지 칸', type: 'image' };
const END_FIELD = { name: 'end_image', label: '끝 이미지', type: 'image' };
// 읽히는 그대로 — 칸 · 종류 · id 를 읽는 순서대로. 줄이거나 다시 세우지 않는다 (같은 것이 두 번 읽히면 두 번 나온다)
const readsOf = (fields, input) => collectAttachmentRefs({ additionalInputFields: fields }, input).map((ref) => [ref.field, ref.type, ref.id.toLowerCase()].join(':'));
// 실제로 읽는 쪽에 넣어 본다 — 모델 서버로 가는 이미지 입력(이미지 칸 전부)과 ComfyUI 로 올리는 칸별 파일
/** 입력에 적힌 첨부를 읽지 못했을 때 작업에 남는 사유 (#1427) — 어느 칸인지만 적힌다 */
const UNREADABLE = (label) => `첨부한 파일을 읽지 못했습니다: ${label}. 파일이 지워졌거나 이 작업에서 쓸 수 없는 파일입니다. 다시 첨부해 주세요`;
// 읽는 쪽 넷을 하나씩 돌린다. 입력에 적힌 첨부를 읽지 못해 멈춘 쪽(#1427)은 `refused` 에 적는다 — 그 밖의 오류는 그대로 던진다.
// 멈추기 전에 올린 파일도 `uploadedBodies` 에 남는다 (ComfyUI 로 올린 것은 모의 함수의 호출 기록에서 읽는다)
const consumedFrom = async (fields, input, owners) => {
  const { loadImageInputs, uploadImageFieldsToComfyUI, uploadVideoFieldsToComfyUI, uploadAudioFieldsToComfyUI } = queueService.attachmentReaders;
  const refused = [];
  const run = async (reader, read, nothing) => {
    try { return await read(); } catch (error) {
      if (!(error instanceof AttachmentUnreadableError)) throw error;
      refused.push(reader);
      return nothing;
    }
  };
  const modelImages = (await run('model', () => loadImageInputs(fields, input, owners), [])).map((image) => image.buffer.toString());
  comfyUIService.uploadImage.mockClear();
  const uploadedFields = {
    image: Object.keys(await run('image', () => uploadImageFieldsToComfyUI('http://comfy.example.com', fields, input, owners), {})),
    video: Object.keys(await run('video', () => uploadVideoFieldsToComfyUI('http://comfy.example.com', fields, input, owners), {})),
    audio: Object.keys(await run('audio', () => uploadAudioFieldsToComfyUI('http://comfy.example.com', fields, input, owners), {})),
  };
  const uploadedBodies = comfyUIService.uploadImage.mock.calls.map((call) => call[1].toString());
  return { modelImages, uploadedFields, uploadedBodies, refused };
};
// 워커가 받는 값 — 방금 대기열에 넣은 항목으로 워커를 실제로 돌려, 처리기가 받은 값을 본다 (입력 · 허용 소유자 · 판의 사본).
// 워커는 그 값을 작업 문서에서 읽는다. 한 작업은 한 번만 시작되므로 본 값을 작업마다 적어 둔다
const seenByJob = new Map();
const workerSees = async () => {
  const data = JSON.parse(JSON.stringify(mockQueue.added[mockQueue.added.length - 1].data));   // 대기열 저장소를 지난 꼴
  if (!seenByJob.has(data.jobId)) seenByJob.set(data.jobId, await handlerArgsOf(queueService, data, 'ComfyUI:video'));
  return seenByJob.get(data.jobId);
};
const workerInput = async () => (await workerSees()).inputData;
const workerOwners = async () => (await workerSees()).attachmentOwners;
// 다시 읽어 온 작업 문서의 입력 (저장 직렬화를 지난 것) — 재시도가 다시 넣는 값이다
const reloaded = (doc) => {
  const { BSON } = mongoose.mongo;
  return ImageGenerationJob.hydrate(BSON.deserialize(BSON.serialize(doc.toObject(), { ignoreUndefined: false }))).inputData;
};
const reloadedInput = () => reloaded(ImageGenerationJob.created[0]);

describe('넣을 때 — 작업으로 만들 그 입력으로 다시 확인한다', () => {
  test('내 미디어면 들어간다 — 대기열에는 작업의 식별자만 싣고, 허용 소유자(작업 주인)는 입력과 따로 실행 명세에 적는다', async () => {
    await enqueue({ prompt: 'p', additionalParams: { start_image: { imageId: MINE.image }, ref_video: { videoId: MINE.video }, ref_audio: MINE.audio } });
    expect(mockQueue.added).toHaveLength(1);
    expect(ImageGenerationJob.create).toHaveBeenCalledTimes(1);   // 아래 거절 테스트의 "만들지 않는다"가 헛돌지 않게
    const job = ImageGenerationJob.created[0];
    expect(mockQueue.added[0].data).toEqual({ jobId: String(job._id) });
    const row = ImageGenerationJob.storedRow(job._id);
    const spec = JSON.parse(row.runSpec);
    expect(spec.attachmentOwnerIds).toEqual([ME]);
    expect(row.inputData.attachmentOwnerIds).toBeUndefined();
    // 실행 명세의 칸은 이 넷이다 — 칸이 늘면 무엇을 적는지 여기서 본다
    expect(Object.keys(spec).sort()).toEqual(['additionalInputFields', 'attachmentOwnerIds', 'outputFormat', 'serverId']);
    // 워커는 그 범위를, 입력과 따로 받는다
    const seen = await workerSees();
    expect(seen.attachmentOwners).toEqual([ME]);
    expect(seen.inputData.attachmentOwnerIds).toBeUndefined();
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
    expect(mockQueue.added).toHaveLength(0);
  });

  test('호출하는 쪽이 범위를 넓혀 주면(공유 프로젝트의 주인) 그 사람의 미디어까지 들어간다', async () => {
    await expect(enqueue({ prompt: 'p', additionalParams: { start_image: OWNERS_IMAGE } })).rejects.toMatchObject({ status: 400 });
    await enqueue({ prompt: 'p', additionalParams: { start_image: OWNERS_IMAGE } }, { attachmentOwnerIds: [ME, PROJECT_OWNER] });
    expect(await workerOwners()).toEqual([ME, PROJECT_OWNER]);
  });

  // 채팅 도구가 만든 작업 (#1342) — 등록 직후 서버가 내려가도 대화가 그 작업을 찾도록, 만든 뒤에 따로 쓰지 않는다
  test('호출하는 쪽이 넘긴 대화 연결(conversationId)은 작업을 만들 때 함께 적힌다 — 넘기지 않으면 적히지 않는다', async () => {
    const CONV = 'd4'.repeat(12);
    await enqueue({ prompt: 'p' }, { conversationId: CONV, attachmentOwnerIds: [ME] });
    expect(String(ImageGenerationJob.created[0].conversationId)).toBe(CONV);
    ImageGenerationJob.created.length = 0;
    await enqueue({ prompt: 'p' }, { attachmentOwnerIds: [ME] });
    expect(ImageGenerationJob.created[0].conversationId).toBeUndefined();
  });

  test("관리자가 넣는 작업('any')은 가리지 않고, 그 표시가 그대로 적혀 워커에게 간다", async () => {
    await enqueue({ prompt: 'p', additionalParams: { ref_video: { imageId: THEIRS.video } } }, { attachmentOwnerIds: ANY_OWNER });
    expect(JSON.parse(ImageGenerationJob.storedRow(ImageGenerationJob.created[0]._id).runSpec).attachmentOwnerIds).toBe(ANY_OWNER);
    expect(await workerOwners()).toBe(ANY_OWNER);
  });

  test('입력에 허용 소유자를 적어 보내도 쓰이지 않는다 — 범위는 서버가 정한다', async () => {
    await expect(enqueue({ prompt: 'p', attachmentOwnerIds: ANY_OWNER, additionalParams: { ref_video: { imageId: THEIRS.video }, attachmentOwnerIds: ANY_OWNER } }))
      .rejects.toMatchObject({ status: 400 });
    await enqueue({ prompt: 'p', attachmentOwnerIds: ANY_OWNER, additionalParams: { start_image: MINE.image, attachmentOwnerIds: ANY_OWNER } });
    expect(await workerOwners()).toEqual([ME]);
  });
});

// 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀐다. 확인은 받은 값으로 하고, 워커 · 재시도 · 계속하기는 저장된 값을 읽는다 —
// 꼴마다 규칙을 두지 않고, 받은 값과 실제 스키마로 바꿔 본 값에서 읽히는 첨부가 다르면 받지 않는다 (저장 형식을 지나 다시 읽어 온 문서에서
// 읽히는 첨부는 아래 "값이 어느 길을 지나든"이 워커를 돌려 본다)
describe('넣을 때 — 스키마로 바꿔 본 값에서 읽히는 첨부가 보낸 값과 같아야 한다', () => {
  test('스키마에 없는 최상위 칸의 첨부는 저장되지 않는다 — 내 것이어도, 관리자가 넣어도 받지 않는다', async () => {
    for (const marker of [undefined, { attachmentOwnerIds: ANY_OWNER }]) {
      const refused = await enqueue({ prompt: 'p', ref_video: { videoId: MINE.video } }, marker).catch((error) => error);
      expect(refused).toBeInstanceOf(AttachmentRefusedError);
      expect(refused.message).toBe('쓸 수 없는 첨부가 있습니다: 참조 영상');
    }
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
  });

  test('같은 이미지가 두 칸에 있고 한 칸이 저장되지 않는 자리(최상위)에 있으면 받지 않는다 — 남은 칸에 같은 id 가 있어도', async () => {
    const fields = [...FIELDS, END_FIELD];
    for (const marker of [undefined, { attachmentOwnerIds: ANY_OWNER }]) {
      const refused = await enqueue({ prompt: 'p', end_image: { imageId: MINE.image }, additionalParams: { start_image: { imageId: MINE.image } } }, marker, fields).catch((error) => error);
      expect(refused).toBeInstanceOf(AttachmentRefusedError);
      expect(refused.message).toBe('쓸 수 없는 첨부가 있습니다: 끝 이미지');
    }
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
    // 두 칸 모두 저장되는 자리에 있으면 받는다 — 같은 이미지를 두 칸에 쓰는 것 자체는 막지 않는다
    await enqueue({ prompt: 'p', additionalParams: { start_image: { imageId: MINE.image }, end_image: { imageId: MINE.image } } }, undefined, fields);
    expect(readsOf(fields, reloadedInput())).toEqual([`start_image:image:${MINE.image}`, `end_image:image:${MINE.image}`]);
  });

  test('id 를 대문자로 보내도 같은 첨부다 — 받는다', async () => {
    await enqueue({ prompt: 'p', additionalParams: { start_image: MINE_LETTERS.toUpperCase() } });
    expect(mockQueue.added).toHaveLength(1);
    expect(readsOf(FIELDS, reloadedInput())).toEqual([`start_image:image:${MINE_LETTERS}`]);
    expect(readsOf(FIELDS, await workerInput())).toEqual(readsOf(FIELDS, reloadedInput()));
  });

  test('견준 결과를 한 줄 남긴다 — 다를 때는 어느 칸의 어느 쪽인지 (id 는 싣지 않는다)', async () => {
    const lines = [];
    console.log.mockImplementation((line) => { lines.push(String(line)); });
    await enqueue({ prompt: 'p', additionalParams: { start_image: MINE.image } });
    await enqueue({ prompt: 'p', ref_video: { videoId: MINE.video } }).catch(() => {});
    const shape = lines.filter((line) => line.includes('enqueue-shape:'));
    expect(shape).toEqual([
      '[attachmentOwnership] enqueue-shape: sent=1 stored=1 differ=0',
      '[attachmentOwnership] enqueue-shape: sent=1 stored=0 differ=1 field=ref_video type=video side=sent',
    ]);
    expect(shape.join('\n')).not.toContain(MINE.image);
    expect(shape.join('\n')).not.toContain(MINE.video);
  });

  // 실제로 오가는 꼴들 — 화면 · MCP · 채팅 도구 · 파이프라인 · 재시도. 받아들이고, 보낸 값(확인한 값) · 워커가 받는 값 · 다시 읽어 온 작업 문서에서 같은 첨부가 읽힌다
  const storedInput = (referenceImages) => ImageGenerationJob.hydrate(new ImageGenerationJob({
    userId: ME, workboardId: BOARD_ID,
    inputData: { prompt: 'p', referenceImages, additionalParams: { start_image: [{ imageId: MINE.image }], ref_video: [{ videoId: MINE.video }] } },
  }).toObject()).inputData;
  test.each([
    ['화면: 칸마다 객체 배열', () => ({ prompt: 'p', additionalParams: { start_image: [{ imageId: MINE.image, image: { url: '/uploads/reference/x.png' } }], ref_video: [{ videoId: MINE.video }], ref_audio: [{ audioId: MINE.audio, audioType: 'generated' }] } }), FIELDS],
    ['옛 화면: 없어진 입력의 칸에 빈 목록을 함께 보낸다', () => ({ prompt: 'p', referenceImages: [], additionalParams: { start_image: [{ imageId: MINE.image }] } }), FIELDS],
    ['MCP: 이미지는 객체 하나, 영상 · 오디오는 글', () => ({ prompt: 'p', additionalParams: { start_image: { imageId: MINE.image }, ref_video: MINE.video, ref_audio: MINE.audio } }), FIELDS],
    ['파이프라인: 단계 입력을 통째로 additionalParams 에 (이름이 referenceImages 인 이미지 칸이 있는 판)', () => {
      const step = { prompt: 'p', referenceImages: [{ imageId: MINE.image }], start_image: [{ imageId: MINE_LETTERS }] };
      return { prompt: 'p', additionalParams: step, tags: [] };
    }, [...FIELDS, REF_FIELD]],
    ['이름이 referenceImages 인 이미지 칸에 `{ id }` 로 (칸은 그 꼴도 읽는다)', () => ({ prompt: 'p', additionalParams: { referenceImages: [{ id: MINE.image }, { _id: MINE_LETTERS }] } }), [...FIELDS, REF_FIELD]],
    ['재시도: 저장된 작업 문서의 입력 그대로 (그 칸은 빈 목록으로 저장돼 있다)', () => storedInput(undefined), FIELDS],
    ['재시도: 그 칸이 null 로 저장된 작업 문서', () => storedInput(null), FIELDS],
    ['같은 이미지를 두 칸에 (모두 저장되는 자리)', () => ({ prompt: 'p', additionalParams: { start_image: [{ imageId: MINE.image }, { imageId: MINE.image }], end_image: MINE.image } }), [...FIELDS, END_FIELD]],
    ['첨부 없음', () => ({ prompt: 'p' }), FIELDS],
  ])('%s → 받는다. 보낸 값 · 워커가 받는 값 · 저장된 값에서 같은 첨부가 같은 순서로 읽힌다', async (name, make, fields) => {
    const input = make();
    const sent = readsOf(fields, input);
    await enqueue(input, undefined, fields);
    expect(mockQueue.added).toHaveLength(1);
    expect(readsOf(fields, await workerInput())).toEqual(sent);
    expect(readsOf(fields, reloadedInput())).toEqual(sent);
    // 워커가 받는 판의 칸은 넣을 때의 판의 칸이다
    expect((await workerSees()).workboardData.additionalInputFields).toEqual(fields);
    // 읽는 쪽에 실제로 넣어도 같다 — 나가는 파일과 그 순서
    const consumed = await consumedFrom(fields, await workerInput(), await workerOwners());
    expect(await consumedFrom(fields, reloadedInput(), await workerOwners())).toEqual(consumed);

    // 재시도는 저장된 작업 문서의 입력을 그대로 다시 넣는다 — 그것도 받고, 같은 것이 읽힌다
    const again = reloadedInput();
    mockQueue.added.length = 0;
    ImageGenerationJob.created.length = 0;
    await enqueue(again, undefined, fields);
    expect(mockQueue.added).toHaveLength(1);
    expect(readsOf(fields, await workerInput())).toEqual(sent);
    expect(readsOf(fields, reloadedInput())).toEqual(sent);
    expect(await consumedFrom(fields, await workerInput(), await workerOwners())).toEqual(consumed);
  });

  test('위에서 "같다"고 본 것이 헛돌지 않는다 — 내 파일이 실제로 나간다', async () => {
    const fields = [...FIELDS, END_FIELD];
    await enqueue({ prompt: 'p', additionalParams: { start_image: [{ imageId: MINE_LETTERS }], end_image: MINE.image, ref_video: MINE.video, ref_audio: MINE.audio } }, undefined, fields);
    expect(await consumedFrom(fields, await workerInput(), await workerOwners())).toEqual({
      modelImages: ['my-image-letters', 'my-image'],
      uploadedFields: { image: ['start_image', 'end_image'], video: ['ref_video'], audio: ['ref_audio'] },
      uploadedBodies: ['my-image-letters', 'my-image', 'my-video', 'my-audio'],
      refused: [],
    });
  });

  // 판의 이미지 칸에 어떤 꼴을 넣어 보내든: 받지 않거나, 받았다면 보낸 값(확인한 값) · 워커가 받는 값 · 저장된 값에서 같은 첨부가 읽힌다.
  // 꼴을 하나씩 아는 척하지 않고 결과만 본다 — 모르는 꼴이 새로 생겨도 이 성질은 같아야 한다
  const A = MINE.image;
  const L = MINE_LETTERS;
  const SHAPES = [
    [{ imageId: A }], [{ imageId: A, method: 'm', strength: 1 }, { imageId: L }], [{ imageId: new mongoose.Types.ObjectId(A) }],
    [{ id: A }], [{ _id: A }], [{}], [null], [{ imageId: A }, { id: L }, null, {}, { _id: L }], [{ imageId: null }], [{ imageId: '' }],
    [{ videoId: A }, { audioId: A }], [A], [7], [[{ imageId: A }]], [{ imageId: 'not-an-id' }], [{ imageId: 'abcdefghijkl' }],
    [{ imageId: { _id: A, url: '/uploads/reference/x.png' } }], [{ imageId: { $ne: null } }], [{ imageId: [A] }], [{ imageId: L.toUpperCase() }],
    { imageId: A }, { id: A }, { _id: A }, A, 7, true, {}, '', null, undefined, { 0: { imageId: A }, length: 1 }, [[A]], [[[{ imageId: A }]]], [],
  ];
  // [이름, 판의 칸, 꼴을 넣는 칸] — 여느 이름의 이미지 칸과, 없어진 입력과 이름이 같은 이미지 칸
  const BOARDS = [['끝 이미지 칸', [...FIELDS, END_FIELD], 'end_image'], ['이름이 referenceImages 인 이미지 칸', [...FIELDS, REF_FIELD], 'referenceImages']];
  const OWNERS = [['작업 주인', undefined], ['관리자', { attachmentOwnerIds: ANY_OWNER }]];
  const cases = BOARDS.flatMap(([boardName, fields, slot]) => OWNERS.flatMap(([ownerName, marker]) => SHAPES.map((shape, index) => [`${boardName} · ${ownerName} · 꼴 ${index}`, fields, slot, marker, shape])));

  let accepted = 0;
  let refusedCount = 0;
  test.each(cases)('%s', async (name, fields, slot, marker, shape) => {
    // 다른 칸에도 같은 id 를 둔다 — 같은 id 가 다른 자리에 있다고 그 칸의 차이가 가려지면 안 된다
    const input = { prompt: 'p', additionalParams: { start_image: [{ imageId: A }], [slot]: shape } };
    const sent = readsOf(fields, input);
    const outcome = await enqueue(input, marker, fields).then(() => 'accepted', (error) => error);
    if (outcome !== 'accepted') {
      // 받지 않았다 — 정해 둔 거절이다. 대기열에는 아무것도 없다
      expect(outcome).toBeInstanceOf(AttachmentRefusedError);
      expect(mockQueue.added).toHaveLength(0);
      refusedCount += 1;
      return;
    }
    accepted += 1;
    const worker = readsOf(fields, await workerInput());
    // 확인한 첨부와 실행되는 첨부가 같다 — 그리고 재시도가 다시 넣을 값에서도 같다
    expect(worker).toEqual(sent);
    expect(readsOf(fields, reloadedInput())).toEqual(worker);
    // 작업 주인의 것으로 받았다면 읽히는 것은 전부 id 꼴이다 (가리지 않는 작업은 소유 확인을 지나지 않는다 — 꼴이 틀린 id 는 읽는 자리가 찾지 못한다)
    if (!marker) for (const read of worker) expect(read).toMatch(/^[A-Za-z_]+:image:[a-f0-9]{24}$/);
    // 읽는 쪽에 실제로 넣어도 같다
    expect(await consumedFrom(fields, reloadedInput(), await workerOwners())).toEqual(await consumedFrom(fields, await workerInput(), await workerOwners()));
  });

  test('위 꼴들 가운데 받은 것도, 받지 않은 것도 있다 — 한쪽으로만 도는 검사가 되지 않게', () => {
    expect(accepted + refusedCount).toBe(cases.length);
    expect(accepted).toBeGreaterThan(20);
    expect(refusedCount).toBeGreaterThan(0);
  });
});

// #1422 (v5) — 작업 입력 최상위의 참조 이미지 칸은 없앤 입력이다. 작업을 만드는 길마다 먼저 보고 오지만, 모두가 지나는 이 자리에서도 본다
describe('넣을 때 — 없어진 입력(최상위 참조 이미지)에 값이 실린 입력은 받지 않는다', () => {
  const A = MINE.image;
  const mediaLookups = () => [...Object.values(mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE), ...Object.values(mediaModels.GENERATED_MEDIA_MODELS_BY_TYPE)]
    .reduce((sum, Model) => sum + Model.findOne.mock.calls.length + Model.findById.mock.calls.length, 0);
  const clearMediaLookups = () => {
    for (const Model of [...Object.values(mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE), ...Object.values(mediaModels.GENERATED_MEDIA_MODELS_BY_TYPE)]) {
      Model.findOne.mockClear();
      Model.findById.mockClear();
    }
  };
  const BOARDS = [['그 이름의 칸이 없는 판', FIELDS], ['이름이 referenceImages 인 이미지 칸이 있는 판', [...FIELDS, REF_FIELD]]];
  const OWNERS = [['작업 주인', undefined], ['관리자', { attachmentOwnerIds: ANY_OWNER }]];
  const REFUSED = [
    ['저장되는 꼴의 목록 (내 이미지)', [{ imageId: A }]],
    ['방식 · 세기가 붙은 목록', [{ imageId: A, method: 'm', strength: 0.5 }, { imageId: MINE_LETTERS }]],
    ['남의 이미지', [{ imageId: THEIRS.image }]],
    ['없는 이미지', [{ imageId: id(9) }]],
    ['`{ id }` 의 목록', [{ id: A }]],
    ['글 id 의 목록', [A]],
    ['배열이 아닌 객체 하나', { imageId: A }],
    ['id 자리에 문서를 통째로', [{ imageId: { _id: A } }]],
    ['글', A],
    ['빈 글', ''],
    ['0', 0],
    ['false', false],
    ['true', true],
    ['빈 객체', {}],
    ['읽을 id 가 없는 목록', [null]],
    ['빈 객체가 든 목록', [{}]],
    ['id 꼴이 아닌 값', [{ imageId: 'not-an-id' }]],
  ];
  const refusedCases = BOARDS.flatMap(([boardName, fields]) => OWNERS.flatMap(([ownerName, marker]) => REFUSED.map(([shapeName, value]) => [`${boardName} · ${ownerName} · ${shapeName}`, fields, marker, value])));

  test.each(refusedCases)('%s → 안내와 함께 거절한다. 작업 기록도, 대기열 항목도 만들지 않는다', async (name, fields, marker, referenceImages) => {
    clearMediaLookups();
    const refused = await enqueue({ prompt: 'p', referenceImages, additionalParams: { start_image: [{ imageId: A }] } }, marker, fields).catch((error) => error);
    expect(refused).toBeInstanceOf(RetiredInputError);
    expect(refused.status).toBe(400);
    expect(refused.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
    // 첨부 확인보다 먼저다 — 그 칸에 적힌 것도, 다른 칸의 첨부도 찾아보지 않는다
    expect(mediaLookups()).toBe(0);
  });

  // 같은 이름을 additionalParams 에도 실은 입력(옛 파이프라인이 만들던 꼴) — 최상위에 값이 있으면 받지 않는다
  test.each(OWNERS)('최상위와 additionalParams 양쪽에 실은 입력 (%s) → 받지 않는다', async (ownerName, marker) => {
    const step = { prompt: 'p', referenceImages: [{ imageId: A }] };
    for (const fields of [FIELDS, [...FIELDS, REF_FIELD]]) {
      const refused = await enqueue({ prompt: 'p', referenceImages: step.referenceImages, additionalParams: step, tags: [] }, marker, fields).catch((error) => error);
      expect(refused).toBeInstanceOf(RetiredInputError);
    }
    expect(mockQueue.added).toHaveLength(0);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
  });

  test('다른 칸에 남의 미디어가 있어도 안내로 답한다 — 첨부 거절 문구가 아니다', async () => {
    const refused = await enqueue({ prompt: 'p', referenceImages: [{ imageId: A }], additionalParams: { ref_video: { imageId: THEIRS.video } } }).catch((error) => error);
    expect(refused).toBeInstanceOf(RetiredInputError);
    expect(refused).not.toBeInstanceOf(AttachmentRefusedError);
  });

  test.each([
    ['칸이 없다', {}, []],
    ['null', { referenceImages: null }, null],
    ['빈 목록', { referenceImages: [] }, []],
  ])('받는 값(%s) → 넣는다. 작업 문서의 그 칸에는 값이 없다', async (name, extra, storedValue) => {
    for (const [, fields] of BOARDS) {
      mockQueue.added.length = 0;
      ImageGenerationJob.created.length = 0;
      clearMediaLookups();
      await enqueue({ prompt: 'p', ...extra, additionalParams: { start_image: [{ imageId: A }] } }, undefined, fields);
      expect(mockQueue.added).toHaveLength(1);
      // 위 거절 테스트의 "찾아보지 않는다"가 헛돌지 않게 — 받는 입력은 첨부를 찾아본다
      expect(mediaLookups()).toBeGreaterThan(0);
      expect(ImageGenerationJob.created[0].toObject().inputData.referenceImages).toEqual(storedValue);
      // 워커가 받는 값 · 다시 읽어 온 작업 문서에서 읽히는 첨부는 판의 칸 하나다
      expect(readsOf(fields, await workerInput())).toEqual([`start_image:image:${A}`]);
      expect(readsOf(fields, reloadedInput())).toEqual([`start_image:image:${A}`]);
    }
  });

  // 이름이 같은 판의 칸은 작업판 칸이다 — additionalParams 로 온 값은 그 칸의 값으로 한 번 읽힌다
  test('이름이 referenceImages 인 이미지 칸의 값(additionalParams)은 받고, 한 번 읽힌다', async () => {
    const fields = [...FIELDS, REF_FIELD];
    await enqueue({ prompt: 'p', additionalParams: { referenceImages: [{ imageId: A }] } }, undefined, fields);
    expect(mockQueue.added).toHaveLength(1);
    expect(readsOf(fields, await workerInput())).toEqual([`referenceImages:image:${A}`]);
    expect(readsOf(fields, reloadedInput())).toEqual([`referenceImages:image:${A}`]);
    expect((await consumedFrom(fields, await workerInput(), await workerOwners())).modelImages).toEqual(['my-image']);
  });

  // 남의 이미지를 그 칸에 넣은 것은 여느 칸과 같게 첨부 거절이다
  test('이름이 referenceImages 인 이미지 칸에 남의 이미지를 넣으면 첨부 거절이다', async () => {
    const refused = await enqueue({ prompt: 'p', additionalParams: { referenceImages: [{ imageId: THEIRS.image }] } }, undefined, [...FIELDS, REF_FIELD]).catch((error) => error);
    expect(refused).toBeInstanceOf(AttachmentRefusedError);
    expect(refused.message).toBe('쓸 수 없는 첨부가 있습니다: 참조 이미지 칸');
  });
});

// 작업 입력은 작업 문서(스키마 · 저장 형식)를 지나 워커에게 JSON 으로 가고, 재시도는 다시 읽어 온 문서의 입력을 넣는다 — 지나는 길마다
// 꼴이 달라질 수 있고, 그러면 읽히는 자리도 달라질 수 있다. 그 값들이 서로 같다는 데 기대지 않는다.
// 지키는 것은 하나다: **어느 값에서 읽히든, 읽는 자리의 조회가 허용 소유자 밖의 문서를 주지 않는다**
describe('값이 어느 길을 지나든 — 허용 소유자 밖의 미디어는 나가지 않는다', () => {
  const NAMED = { $ref: 'media', $id: 'x' };   // 저장 직렬화가 다른 종류의 값으로 읽는 꼴
  // [이름, 판의 칸, 입력, 남의 것으로 넣었을 때 처음 · 다시 넣을 때 받는가]
  const SHAPES = [
    ['이름표가 붙은 꼴의 항목', FIELDS,
      (ids) => ({ prompt: 'p', additionalParams: { start_image: { ...NAMED, imageId: ids.image }, ref_video: [{ ...NAMED, videoId: ids.video }], ref_audio: { ...NAMED, audioId: ids.audio } } }),
      ['refused']],
    ['이름표가 붙은 꼴의 additionalParams', FIELDS,
      (ids) => ({ prompt: 'p', additionalParams: { ...NAMED, start_image: { imageId: ids.image }, ref_video: ids.video, ref_audio: [{ audioId: ids.audio }] } }),
      ['refused']],
    ['JSON 에서 비는 값이 가리고 있는 최상위 값', FIELDS,
      (ids) => ({ prompt: 'p', start_image: { imageId: ids.image }, ref_video: ids.video, ref_audio: { audioId: ids.audio }, additionalParams: { start_image: Infinity, ref_video: Infinity, ref_audio: Infinity } }),
      ['accepted', 'accepted']],
    ['JSON 에서 비는 값이 가리고 있는 최상위 값 — 없어진 입력의 자리, 같은 이름의 이미지 칸이 있는 판', [...FIELDS, REF_FIELD],
      (ids) => ({ prompt: 'p', referenceImages: [{ imageId: ids.image }], additionalParams: { referenceImages: Infinity } }),
      ['refused']],
    // 서버가 덧붙이는 최상위의 그 값은 첨부로 읽지 않는다 (#1427) — 이 꼴에서는 어느 값에서도 읽히는 첨부가 없다
    ['서버가 덧붙이는 칸과 이름이 같은 첨부 칸', [...FIELDS, { name: 'userId', label: '칸 하나', type: 'image' }],
      () => ({ prompt: 'p' }),
      ['accepted', 'accepted'], 'never-read'],
    ['작업 문서의 속성과 이름이 같은 첨부 칸', [...FIELDS, { name: '_doc', label: '칸 둘', type: 'image' }, { name: '$__parent', label: '칸 셋', type: 'image' }],
      () => ({ prompt: 'p' }),
      ['accepted', 'refused']],
  ];
  // 미디어 저장소에 문서를 더한다 — 지우는 함수를 돌려준다
  const added = [];
  const putDoc = (docId, owner, body) => {
    const file = path.join(dir, `extra-${added.length}-${docId}.bin`);
    fs.writeFileSync(file, body);
    mediaModels.__docs[`up-image:${docId}`] = { _id: docId, userId: owner, path: file, filename: path.basename(file), mimeType: 'application/octet-stream' };
    added.push(`up-image:${docId}`);
  };
  afterEach(() => { for (const key of added.splice(0)) delete mediaModels.__docs[key]; });

  const FIXTURES = ['my-image', 'my-video', 'my-audio', 'their-image', 'their-video', 'their-audio', 'owner-image', 'my-image-letters', 'under-user-id', 'under-job-id'];
  /** 그 값을 읽는 쪽 넷에 넣었을 때 나가는 파일 (빈 이미지 칸을 채우는 흰 이미지는 뺀다) */
  const sentFrom = async (fields, input, owners = [ME]) => {
    const { modelImages, uploadedBodies } = await consumedFrom(fields, input, owners);
    return [...modelImages, ...uploadedBodies].filter((body) => FIXTURES.includes(body));
  };
  /**
   * 한 입력이 지나는 값들: 보낸 값 · 그것을 JSON 으로 바꾼 것(요청 본문으로 오가는 꼴)에 주인을 붙인 것 ·
   * 다시 읽어 온 작업 문서의 입력(재시도가 넣는 값) · 워커가 그 문서에서 읽는 값 (services/jobRun)
   */
  const formsOf = (input, owner) => {
    const doc = new ImageGenerationJob({ userId: ME, workboardId: BOARD_ID, inputData: input });
    putDoc(String(doc._id), owner, 'under-job-id');
    const { BSON } = mongoose.mongo;
    const read = ImageGenerationJob.hydrate(BSON.deserialize(BSON.serialize(doc.toObject(), { ignoreUndefined: false })));
    return [input, JSON.parse(JSON.stringify({ ...input, userId: ME })), read.inputData, storedInputOf(read)];
  };
  // 받지 않는 것은 정해 둔 두 종류다 — 쓸 수 없는 첨부, 없어진 입력에 실린 값
  const outcomeOf = (promise) => promise.then(() => 'accepted', (error) => {
    expect([AttachmentRefusedError, RetiredInputError].some((kind) => error instanceof kind)).toBe(true);
    return 'refused';
  });

  test.each(SHAPES)('%s — 남의 미디어는 어느 값에서 읽혀도 나가지 않는다', async (name, fields, make, doors) => {
    putDoc(ME, SOMEONE, 'under-user-id');
    // 확인을 거치지 않고 작업 문서에 들어가 있다고 치고, 값마다 읽는 쪽에 넣는다
    for (const form of formsOf(make(THEIRS), SOMEONE)) {
      const got = await consumedFrom(fields, form, [ME]);
      expect([...got.modelImages, ...got.uploadedBodies].filter((body) => FIXTURES.includes(body))).toEqual([]);
      // 그 값에서 읽히는 첨부가 있으면 읽는 쪽이 멈춘다 (#1427) — 남의 것을 빼고 나머지로 진행하지 않는다
      expect(got.refused.length > 0).toBe(readsOf(fields, form).length > 0);
    }

    // 대기열에 넣는 자리를 실제로 지난다 — 받지 않거나, 받았다면 워커가 받는 값 · 다시 읽어 온 값에서도 나가지 않는다
    const seen = [await outcomeOf(enqueue(make(THEIRS), undefined, fields))];
    if (seen[0] === 'accepted') {
      const first = ImageGenerationJob.created[0];
      putDoc(String(first._id), SOMEONE, 'under-job-id');
      expect(await sentFrom(fields, await workerInput(), await workerOwners())).toEqual([]);
      expect(await sentFrom(fields, reloaded(first), await workerOwners())).toEqual([]);
      // 재시도는 다시 읽어 온 작업 문서의 입력을 그대로 넣는다
      mockQueue.added.length = 0;
      ImageGenerationJob.created.length = 0;
      seen.push(await outcomeOf(enqueue(reloaded(first), undefined, fields)));
      if (seen[1] === 'accepted') {
        expect(await sentFrom(fields, await workerInput(), await workerOwners())).toEqual([]);
        expect(await sentFrom(fields, reloadedInput(), await workerOwners())).toEqual([]);
      } else {
        expect(mockQueue.added).toHaveLength(0);
      }
    } else {
      expect(mockQueue.added).toHaveLength(0);
      expect(ImageGenerationJob.create).not.toHaveBeenCalled();
    }
    expect(seen).toEqual(doors);
  });

  // 위 검사가 "아무것도 읽히지 않아서" 통과하는 것이 아님을 본다 — 같은 꼴에 내 미디어를 넣으면 읽혀 나가는 값이 있다
  // 줄마다 원소 수가 다르다 — 인자를 이름으로 받지 않는다 (받는 인자가 줄의 원소보다 많으면 jest 가 끝내는 함수를 넘긴다)
  test.each(SHAPES)('%s — 같은 꼴에 내 미디어를 넣으면 읽혀 나가는 값이 있다 (읽히는 첨부가 없는 꼴은 아무것도 나가지 않는다)', async (...shape) => {
    const [, fields, make, , kind] = shape;
    putDoc(ME, ME, 'under-user-id');
    const sent = [];
    for (const form of formsOf(make(MINE), ME)) sent.push(...await sentFrom(fields, form));
    if (kind === 'never-read') expect(sent).toEqual([]);
    else expect(sent.length).toBeGreaterThan(0);
    expect(sent.filter((body) => body.startsWith('their') || body === 'owner-image')).toEqual([]);
  });

  test('남의 미디어가 읽히게 된 값은 다시 넣을 때 받지 않는다', async () => {
    const fields = [...FIELDS, { name: '_doc', label: '칸 둘', type: 'image' }];
    await enqueue({ prompt: 'p' }, undefined, fields);
    const first = ImageGenerationJob.created[0];
    putDoc(String(first._id), SOMEONE, 'under-job-id');
    mockQueue.added.length = 0;
    const refused = await enqueue(reloaded(first), undefined, fields).catch((error) => error);
    expect(refused).toBeInstanceOf(AttachmentRefusedError);
    expect(refused.message).toBe('쓸 수 없는 첨부가 있습니다: 칸 둘');
    expect(mockQueue.added).toHaveLength(0);
  });
});

// 워커를 처리기까지 실제로 돌린다 (ComfyUI 판) — 첨부를 올리고, 워크플로를 보내는 자리에서 멈춘다
describe('실행할 때 — 워커는 작업 문서에 적힌 입력과 허용 소유자로 읽는다', () => {
  const STOP = new Error('보내기 직전까지만 본다');
  const FIXTURES = ['my-image', 'my-video', 'my-audio', 'their-image', 'their-video', 'their-audio', 'owner-image', 'my-image-letters'];
  /** 워커를 돌렸을 때 ComfyUI 로 올라간 파일 (빈 이미지 칸을 채우는 흰 이미지는 뺀다) */
  const uploadedBy = async (data) => {
    comfyUIService.submitWorkflow.mockRejectedValue(STOP);
    await expect(queueService.processImageGeneration({ id: 'q', data, progress: jest.fn() })).rejects.toBe(STOP);
    return comfyUIService.uploadImage.mock.calls.map((call) => call[1].toString()).filter((body) => FIXTURES.includes(body));
  };
  /** 워커가 입력에 적힌 첨부를 읽지 못해 멈춘 경우 — 던진 오류와, 그때까지 ComfyUI 로 올라간 파일 */
  const stoppedBy = async (data) => {
    comfyUIService.submitWorkflow.mockReset().mockRejectedValue(STOP);
    const error = await queueService.processImageGeneration({ id: 'q', data, progress: jest.fn() }).then(() => null, (thrown) => thrown);
    expect(error).toBeInstanceOf(AttachmentUnreadableError);
    expect(comfyUIService.submitWorkflow).not.toHaveBeenCalled();
    return { error, bodies: comfyUIService.uploadImage.mock.calls.map((call) => call[1].toString()).filter((body) => FIXTURES.includes(body)) };
  };
  const SPEC = { serverId: SERVER_ID, outputFormat: 'video', additionalInputFields: FIELDS };
  const MIXED = { prompt: 'p', additionalParams: { start_image: THEIRS.image, ref_video: { videoId: THEIRS.video }, ref_audio: MINE.audio } };
  const ALL_MINE = { prompt: 'p', additionalParams: { start_image: MINE.image, ref_video: { videoId: MINE.video }, ref_audio: MINE.audio } };

  test('넣은 작업의 첨부를, 넣을 때 정한 범위로 읽어 보낸다', async () => {
    await enqueue({ prompt: 'p', additionalParams: { start_image: OWNERS_IMAGE, ref_video: MINE.video } }, { attachmentOwnerIds: [ME, PROJECT_OWNER] });
    expect(await uploadedBy(mockQueue.added[0].data)).toEqual(['owner-image', 'my-video']);
  });

  // 대기열 항목에 값이 더 실려 있어도(이 구조를 넣기 전의 꼴) 워커가 읽는 것은 작업 문서다 — 범위를 넓히지도, 입력을 바꾸지도 못한다
  test('대기열 항목에 더 넓은 범위 · 다른 입력 · 다른 판이 실려 있어도 읽지 않는다', async () => {
    await enqueue({ prompt: 'p', additionalParams: { start_image: MINE.image } });
    const carried = {
      ...mockQueue.added[0].data,
      attachmentOwnerIds: ANY_OWNER,
      inputData: { prompt: 'p', userId: SOMEONE, additionalParams: { start_image: THEIRS.image, ref_video: THEIRS.video, ref_audio: THEIRS.audio } },
      workboardData: { serverType: 'ComfyUI', outputFormat: 'video', serverId: SERVER_ID, workflowData: '{}', additionalInputFields: [...FIELDS, END_FIELD] },
    };
    expect(await uploadedBy(carried)).toEqual(['my-image']);
  });

  test('작업 문서에 남의 미디어가 적혀 있어도(확인을 거치지 않았다고 치고) 읽지 않는다 — 명세의 범위가 작업 주인이면. 그 첨부를 뺀 채 돌리지도 않는다', async () => {
    const jobId = ImageGenerationJob.put({ userId: ME, inputData: MIXED, spec: { ...SPEC, attachmentOwnerIds: [ME] } });
    const { error, bodies } = await stoppedBy({ jobId });
    expect(error.message).toBe(UNREADABLE('시작 이미지'));
    expect(bodies).toEqual([]);
  });

  // 읽는 순서는 이미지 → 영상 → 오디오다. 뒤쪽 칸의 남의 미디어에서도 멈추고, 그 앞에 읽은 내 것만 올라가 있다
  test.each([
    ['영상', { start_image: MINE.image, ref_video: { videoId: THEIRS.video }, ref_audio: MINE.audio }, '참조 영상', ['my-image']],
    ['오디오', { start_image: MINE.image, ref_video: { videoId: MINE.video }, ref_audio: THEIRS.audio }, '참조 오디오', ['my-image', 'my-video']],
  ])('남의 미디어가 %s 칸에만 있어도 그 칸에서 멈춘다 — 남의 내용은 나가지 않는다', async (_name, additionalParams, label, sentBefore) => {
    const jobId = ImageGenerationJob.put({ userId: ME, inputData: { prompt: 'p', additionalParams }, spec: { ...SPEC, attachmentOwnerIds: [ME] } });
    const { error, bodies } = await stoppedBy({ jobId });
    expect(error.message).toBe(UNREADABLE(label));
    expect(bodies).toEqual(sentBefore);
  });

  // 명세에 범위가 없거나 읽을 수 없는 꼴이면 작업 주인 한 사람이다 — 가리지 않는 범위로 넓어지지 않는다
  test.each([
    ['없다', undefined], ['null', null], ['빈 목록', []], ['id 꼴이 아닌 글의 목록', ['everyone']], ['다른 글', 'everyone'], ['객체', { $ne: null }], ['true', true],
  ])('명세의 허용 소유자가 %s → 작업 주인의 미디어만 읽는다', async (_name, attachmentOwnerIds) => {
    // 작업 주인의 것은 읽는다
    const mine = ImageGenerationJob.put({ userId: ME, inputData: ALL_MINE, spec: { ...SPEC, attachmentOwnerIds } });
    expect(await uploadedBy({ jobId: mine })).toEqual(['my-image', 'my-video', 'my-audio']);
    // 남의 것이 섞인 입력은 그것을 읽지 못해 멈춘다 — 남의 내용은 나가지 않는다
    comfyUIService.uploadImage.mockClear();
    const mixed = ImageGenerationJob.put({ userId: ME, inputData: MIXED, spec: { ...SPEC, attachmentOwnerIds } });
    expect((await stoppedBy({ jobId: mixed })).bodies).toEqual([]);
  });

  test("명세의 범위가 가리지 않음('any')이면 누구의 미디어든 읽는다 — 관리자가 넣은 작업", async () => {
    const jobId = ImageGenerationJob.put({ userId: ME, inputData: MIXED, spec: { ...SPEC, attachmentOwnerIds: ANY_OWNER } });
    expect(await uploadedBy({ jobId })).toEqual(['their-image', 'their-video', 'my-audio']);
  });

  // 주인은 문서의 주인이다 — 입력 안에 다른 사람의 식별자를 적어 두어도 쓰이지 않는다
  test('입력에 적힌 userId · 허용 소유자는 쓰이지 않는다', async () => {
    const jobId = ImageGenerationJob.put({
      userId: ME,
      inputData: { prompt: 'p', userId: SOMEONE, attachmentOwnerIds: ANY_OWNER, additionalParams: { ...MIXED.additionalParams, userId: SOMEONE, attachmentOwnerIds: ANY_OWNER } },
      spec: { ...SPEC, attachmentOwnerIds: undefined },
    });
    // 입력에 적힌 값이 쓰였다면 남의 이미지가 읽혀 나갔을 것이다 — 작업 주인의 범위로 읽어, 남의 이미지에서 멈춘다
    const { error, bodies } = await stoppedBy({ jobId });
    expect(error.message).toBe(UNREADABLE('시작 이미지'));
    expect(bodies).toEqual([]);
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

  // 확인을 거치지 않은 입력이 작업 문서에 있다고 치고(확인을 빠뜨린 길), 워커의 읽는 자리를 직접 부른다
  test.each([
    ['영상 칸 { imageId }', uploadVideoFieldsToComfyUI, { ref_video: { imageId: THEIRS.video } }],
    ['영상 칸 { videoId }', uploadVideoFieldsToComfyUI, { ref_video: { videoId: THEIRS.video } }],
    ['영상 칸 글', uploadVideoFieldsToComfyUI, { ref_video: THEIRS.video }],
    ['영상 칸 배열', uploadVideoFieldsToComfyUI, { ref_video: [{ imageId: THEIRS.video }] }],
    ['오디오 칸 { imageId }', uploadAudioFieldsToComfyUI, { ref_audio: { imageId: THEIRS.audio } }],
    ['오디오 칸 { audioId }', uploadAudioFieldsToComfyUI, { ref_audio: { audioId: THEIRS.audio } }],
  ])('남의 미디어 — %s: 읽지 않고, 밖으로 보내지 않는다 (읽는 자리가 멈춘다)', async (name, upload, additionalParams) => {
    await expect(upload('http://comfy.example.com', FIELDS, { additionalParams }, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });

  test('남의 이미지 — 읽지 않는다 (읽는 자리가 멈추고, 보낸 것이 없다)', async () => {
    for (const value of [{ imageId: THEIRS.image }, THEIRS.image, [{ imageId: THEIRS.image }], { _id: THEIRS.image }]) {
      comfyUIService.uploadImage.mockClear();
      await expect(uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, { additionalParams: { start_image: value } }, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
      expect(sentBodies()).toEqual([]);
    }
  });

  test('모델 서버로 보내는 이미지 입력(loadImageInputs)도 같다 — 판의 이미지 칸', async () => {
    const mine = await loadImageInputs(FIELDS, { additionalParams: { start_image: [MINE.image, { imageId: MINE_LETTERS }] } }, [ME]);
    expect(mine.map((image) => image.buffer.toString())).toEqual(['my-image', 'my-image-letters']);
    await expect(loadImageInputs(FIELDS, { additionalParams: { start_image: [{ imageId: THEIRS.image }, THEIRS.image] } }, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
  });

  // 없어진 입력(작업 입력 최상위의 참조 이미지)은 모델에 보낼 이미지로 읽지 않는다 — 그 값이 든 작업은 이 자리까지 오지 않는다 (입구 · 워커가 멈춘다)
  test('모델 서버로 보내는 이미지 입력은 판의 이미지 칸에서만 읽는다 — 최상위의 참조 이미지 값은 내 것이어도 읽지 않는다', async () => {
    expect(await loadImageInputs([], { referenceImages: [{ imageId: MINE.image }] }, [ME])).toEqual([]);
    const withField = await loadImageInputs(FIELDS, { referenceImages: [{ imageId: MINE.image }], additionalParams: { start_image: [MINE_LETTERS] } }, [ME]);
    expect(withField.map((image) => image.buffer.toString())).toEqual(['my-image-letters']);
  });

  test('허용 범위에 든 소유자(공유 프로젝트의 주인)의 미디어는 읽는다. 범위 밖이면 읽지 않는다', async () => {
    const input = { additionalParams: { start_image: OWNERS_IMAGE } };
    expect(Object.keys(await uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME, PROJECT_OWNER]))).toEqual(['start_image']);
    expect(sentBodies()).toEqual(['owner-image']);
    comfyUIService.uploadImage.mockClear();
    await expect(uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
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
      await expect(uploadVideoFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).rejects.toBeInstanceOf(AttachmentUnreadableError);
      await expect(uploadAudioFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).rejects.toBeInstanceOf(AttachmentUnreadableError);
      await expect(uploadImageFieldsToComfyUI('http://comfy.example.com', FIELDS, input, owners)).rejects.toBeInstanceOf(AttachmentUnreadableError);
      await expect(loadImageInputs(FIELDS, input, owners)).rejects.toBeInstanceOf(AttachmentUnreadableError);
    }
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });
});

// #1427 — 입력에 적힌 첨부를 읽지 못하면 그 첨부를 빼고 진행하지 않는다. 읽는 자리가 던지고, 작업은 그 사유로 실패한다.
// 칸이 비어 있는 것(첨부를 적지 않았다)은 다른 일이다 — 전과 같이 돈다
describe('입력에 적힌 첨부를 읽지 못하면 작업을 실패로 끝낸다 (#1427)', () => {
  const { loadImageInputs, uploadImageFieldsToComfyUI, uploadVideoFieldsToComfyUI, uploadAudioFieldsToComfyUI } = queueService.attachmentReaders;
  const URL = 'http://comfy.example.com';
  const GONE = id(9);   // 어느 저장소에도 없는 id
  // [읽는 자리, 부르는 법, 그 칸의 이름표, 그 칸에 값을 넣는 법]
  const READERS = [
    ['모델 서버로 보내는 이미지', (input, owners) => loadImageInputs(FIELDS, input, owners), '시작 이미지', (value) => ({ start_image: value }), 'image'],
    ['ComfyUI 로 올리는 이미지', (input, owners) => uploadImageFieldsToComfyUI(URL, FIELDS, input, owners), '시작 이미지', (value) => ({ start_image: value }), 'image'],
    ['ComfyUI 로 올리는 영상', (input, owners) => uploadVideoFieldsToComfyUI(URL, FIELDS, input, owners), '참조 영상', (value) => ({ ref_video: value }), 'video'],
    ['ComfyUI 로 올리는 오디오', (input, owners) => uploadAudioFieldsToComfyUI(URL, FIELDS, input, owners), '참조 오디오', (value) => ({ ref_audio: value }), 'audio'],
  ];
  /** 저장소의 문서를 잠시 바꾼다 — 끝나면 되돌린다 */
  const withDoc = async (key, change, run) => {
    const kept = mediaModels.__docs[key];
    if (change === null) delete mediaModels.__docs[key]; else mediaModels.__docs[key] = { ...kept, ...change };
    try { return await run(); } finally { mediaModels.__docs[key] = kept; }
  };
  const KEY = { image: `up-image:${MINE.image}`, video: `up-video:${MINE.video}`, audio: `gen-audio:${MINE.audio}` };

  describe.each(READERS)('%s', (_reader, read, label, at, type) => {
    const mine = () => ({ additionalParams: at(MINE[type]) });

    test('읽을 수 있는 첨부는 읽는다', async () => {
      await expect(read(mine(), [ME])).resolves.toBeDefined();
    });

    test.each([
      ['어디에도 없는 id', () => read({ additionalParams: at(GONE) }, [ME])],
      ['남의 것', () => read({ additionalParams: at(THEIRS[type]) }, [ME])],
      ['id 의 형식이 아닌 글', () => read({ additionalParams: at('not-an-id') }, ANY_OWNER)],
      ['넣은 뒤에 지워진 문서', () => withDoc(KEY[type], null, () => read(mine(), [ME]))],
      ['문서는 있고 파일이 없다', () => withDoc(KEY[type], { path: path.join(os.tmpdir(), `vcc-none-${process.pid}.bin`) }, () => read(mine(), [ME]))],
      ['문서에 파일 경로가 없다', () => withDoc(KEY[type], { path: undefined }, () => read(mine(), [ME]))],
      ['파일 경로가 폴더다 (읽다가 실패한다)', () => withDoc(KEY[type], { path: os.tmpdir() }, () => read(mine(), [ME]))],
    ])('%s → 멈춘다. 사유에는 칸 이름만 적힌다', async (_case, run) => {
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const error = await run().then(() => null, (thrown) => thrown);
      expect(error).toBeInstanceOf(AttachmentUnreadableError);
      expect(error.message).toBe(UNREADABLE(label));
      expect(error.code).toBe('ATTACHMENT_UNREADABLE');
      expect(error.message).not.toMatch(/[a-f0-9]{24}|not-an-id|vcc-none|tmp/);
      expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
    });
  });

  test('칸이 비어 있으면 멈추지 않는다 — 이미지 칸은 흰 이미지로 채우고, 영상 · 오디오 칸은 올리지 않는다', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const input of [{ prompt: 'p' }, { additionalParams: {} }, { additionalParams: { start_image: [], ref_video: null, ref_audio: '' } }]) {
      comfyUIService.uploadImage.mockClear();
      await expect(loadImageInputs(FIELDS, input, [ME])).resolves.toEqual([]);
      const images = await uploadImageFieldsToComfyUI(URL, FIELDS, input, [ME]);
      expect(Object.keys(images)).toEqual(['start_image']);
      expect(images.start_image).toMatch(/^comfy-vcc_blank_white_/);
      await expect(uploadVideoFieldsToComfyUI(URL, FIELDS, input, [ME])).resolves.toEqual({});
      await expect(uploadAudioFieldsToComfyUI(URL, FIELDS, input, [ME])).resolves.toEqual({});
    }
  });

  test('멈추는 것은 워커가 실제로 읽는 첨부다 — ComfyUI 칸은 첫 첨부만(세 종류 모두), 모델 서버로 보내는 이미지는 칸의 전부', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const input = { additionalParams: {
      start_image: [{ imageId: MINE.image }, { imageId: GONE }], ref_video: [{ videoId: MINE.video }, { videoId: GONE }], ref_audio: [{ audioId: MINE.audio }, { audioId: GONE }],
    } };
    expect(Object.keys(await uploadImageFieldsToComfyUI(URL, FIELDS, input, [ME]))).toEqual(['start_image']);
    expect(Object.keys(await uploadVideoFieldsToComfyUI(URL, FIELDS, input, [ME]))).toEqual(['ref_video']);
    expect(Object.keys(await uploadAudioFieldsToComfyUI(URL, FIELDS, input, [ME]))).toEqual(['ref_audio']);
    expect(comfyUIService.uploadImage.mock.calls.map((call) => call[1].toString())).toEqual(['my-image', 'my-video', 'my-audio']);
    await expect(loadImageInputs(FIELDS, input, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
    // 첫 첨부를 읽지 못하면 둘째가 읽을 수 있는 것이어도 멈춘다
    const firstGone = { additionalParams: { ref_video: [{ videoId: GONE }, { videoId: MINE.video }], ref_audio: [{ audioId: GONE }, { audioId: MINE.audio }] } };
    await expect(uploadVideoFieldsToComfyUI(URL, FIELDS, firstGone, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
    await expect(uploadAudioFieldsToComfyUI(URL, FIELDS, firstGone, [ME])).rejects.toBeInstanceOf(AttachmentUnreadableError);
  });

  test('조건부로 생략하는 빈 이미지 칸은 흰 이미지로 채우지 않는다 (#786) — 멈추지도 않는다', async () => {
    const images = await uploadImageFieldsToComfyUI(URL, FIELDS, { prompt: 'p' }, [ME], new Set(['start_image']));
    expect(images).toEqual({});
    expect(comfyUIService.uploadImage).not.toHaveBeenCalled();
  });

  test('문서를 찾다가 난 오류도 같은 사유로 끝난다 — 오류의 글은 사유에 실리지 않는다', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const [, read, label, at, type] of READERS) {
      mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE[type].findOne.mockRejectedValueOnce(new Error('connect ECONNREFUSED mongodb://db.example.com:27017/vcc'));
      const error = await read({ additionalParams: at(MINE[type]) }, [ME]).then(() => null, (thrown) => thrown);
      expect(error).toBeInstanceOf(AttachmentUnreadableError);
      expect(error.message).toBe(UNREADABLE(label));
    }
    // 사유는 로그에 남는다 — 어느 칸의 어떤 종류인지와 까닭
    expect(console.warn.mock.calls.map(([line]) => line).join('\n')).toMatch(/입력에 적힌 첨부를 읽지 못했다 — .*field=start_image.*문서를 찾지 못했다/);
  });

  // 서버가 처리기에 넘기는 입력의 최상위에 덧붙이는 이름(작업 주인) — 같은 이름의 첨부 칸이 있어도 그 값은 첨부가 아니다
  describe('서버가 덧붙이는 이름과 같은 이름의 첨부 칸', () => {
    const USER_FIELD = { name: 'userId', label: '칸 하나', type: 'image' };
    const fields = [...FIELDS, USER_FIELD];

    test('서버가 처리기에 넘기는 입력에 덧붙이는 이름은 적어 둔 그것뿐이다', () => {
      const doc = new ImageGenerationJob({ userId: ME, workboardId: BOARD_ID, inputData: {} });
      expect(Object.keys(storedInputOf(doc)).filter((key) => !(key in JSON.parse(JSON.stringify(doc.toObject().inputData))))).toEqual([...SERVER_ADDED_INPUT_KEYS]);
      expect([...SERVER_ADDED_INPUT_KEYS]).toEqual(['userId']);
    });

    test('최상위의 그 값은 첨부로 읽지 않는다 — 칸에 넣어 보낸 값(additionalParams)은 읽는다', () => {
      expect(readsOf(fields, { prompt: 'p', userId: MINE.image })).toEqual([]);
      expect(readsOf(fields, { prompt: 'p', userId: MINE.image, additionalParams: { userId: null } })).toEqual([]);
      expect(readsOf(fields, { prompt: 'p', userId: ME, additionalParams: { userId: { imageId: MINE.image } } })).toEqual([`userId:image:${MINE.image}`]);
      // 다른 이름의 칸은 전과 같이 최상위에서도 읽는다
      expect(readsOf(fields, { prompt: 'p', start_image: MINE.image })).toEqual([`start_image:image:${MINE.image}`]);
    });

    test('그 칸을 비워 둔 작업은 워커에서도 첨부가 없는 작업이다 — 멈추지 않고 모델 서버까지 간다', async () => {
      const STOP = new Error('보내기 직전까지만 본다');
      for (const input of [{ prompt: 'p' }, { prompt: 'p', additionalParams: { userId: null } }, { prompt: 'p', additionalParams: { userId: '' } }]) {
        mockQueue.added.length = 0;
        await enqueue(input, undefined, fields);
        const data = JSON.parse(JSON.stringify(mockQueue.added[0].data));
        comfyUIService.submitWorkflow.mockReset().mockRejectedValue(STOP);
        await expect(queueService.processImageGeneration({ id: 'q', data, progress: jest.fn() })).rejects.toBe(STOP);
      }
    });
  });

  test('읽은 첨부를 올리지 못하면 멈춘다 — 사유에는 칸 이름만 적히고 올리다 난 오류의 글은 싣지 않는다', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    comfyUIService.uploadImage.mockRejectedValue(new Error('connect ECONNREFUSED http://comfy.example.com/upload'));
    for (const [, read, label, at, type] of READERS.slice(1)) {
      const error = await read({ additionalParams: at(MINE[type]) }, [ME]).then(() => null, (thrown) => thrown);
      expect(error).toBeInstanceOf(AttachmentUploadError);
      expect(error.message).toBe(`첨부한 파일을 모델 서버에 올리지 못했습니다: ${label}. 잠시 뒤 다시 시도해 주세요`);
      expect(error.code).toBe('ATTACHMENT_UPLOAD_FAILED');
    }
  });

  // 워커를 끝까지 돌린다 — 대기열에 넣을 때는 쓸 수 있던 첨부가, 꺼낼 때는 읽히지 않는 경우
  describe('대기열에 들어간 뒤에 첨부가 달라진 작업', () => {
    const run = async (data) => {
      comfyUIService.submitWorkflow.mockReset();
      const job = { id: 'q', data, progress: jest.fn() };
      const error = await queueService.processImageGeneration(job).then(() => null, (thrown) => thrown);
      if (error) await mockQueue.handlers.failed(job, error);   // Bull 이 실패한 작업에 부르는 처리기 — 작업 문서에 사유를 적는다
      return { error, stored: ImageGenerationJob.storedRow(data.jobId) };
    };
    beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}); jest.spyOn(console, 'error').mockImplementation(() => {}); });

    test.each([
      ['첨부가 지워졌다', { key: KEY.image, change: null }, '시작 이미지', { start_image: MINE.image }],
      ['첨부의 파일이 없어졌다', { key: KEY.video, change: { path: path.join(os.tmpdir(), `vcc-none-${process.pid}.bin`) } }, '참조 영상', { ref_video: MINE.video }],
      ['첨부의 주인이 바뀌었다 (허용 범위 밖이 됐다)', { key: KEY.audio, change: { userId: SOMEONE } }, '참조 오디오', { ref_audio: MINE.audio }],
    ])('%s → 모델 서버에 보내지 않고, 작업 문서에 실패와 사유가 적힌다', async (_case, { key, change }, label, additionalParams) => {
      await enqueue({ prompt: 'p', additionalParams });
      const data = JSON.parse(JSON.stringify(mockQueue.added[0].data));
      const { error, stored } = await withDoc(key, change, () => run(data));
      expect(error).toBeInstanceOf(AttachmentUnreadableError);
      expect(comfyUIService.submitWorkflow).not.toHaveBeenCalled();
      expect(stored.status).toBe('failed');
      expect(stored.error).toEqual({ message: UNREADABLE(label), code: 'ATTACHMENT_UNREADABLE' });
    });

    test('읽은 첨부를 올리지 못한 작업 → 작업 문서에 실패와 그 사유가 적힌다 (올리다 난 오류의 글은 싣지 않는다)', async () => {
      await enqueue({ prompt: 'p', additionalParams: { ref_video: MINE.video } });
      const data = JSON.parse(JSON.stringify(mockQueue.added[0].data));
      comfyUIService.uploadImage.mockImplementation(async (url, buffer, filename) => {
        if (filename.includes('ref_video')) throw new Error('connect ECONNREFUSED http://comfy.example.com/upload/image');
        return { name: `comfy-${filename}` };
      });
      const { error, stored } = await run(data);
      expect(error).toBeInstanceOf(AttachmentUploadError);
      expect(comfyUIService.submitWorkflow).not.toHaveBeenCalled();
      expect(stored.status).toBe('failed');
      expect(stored.error).toEqual({ message: '첨부한 파일을 모델 서버에 올리지 못했습니다: 참조 영상. 잠시 뒤 다시 시도해 주세요', code: 'ATTACHMENT_UPLOAD_FAILED' });
    });

    test('첨부가 그대로면 모델 서버까지 간다', async () => {
      const STOP = new Error('보내기 직전까지만 본다');
      await enqueue({ prompt: 'p', additionalParams: { start_image: MINE.image, ref_video: MINE.video, ref_audio: MINE.audio } });
      comfyUIService.submitWorkflow.mockReset().mockRejectedValue(STOP);
      const data = JSON.parse(JSON.stringify(mockQueue.added[0].data));
      await expect(queueService.processImageGeneration({ id: 'q', data, progress: jest.fn() })).rejects.toBe(STOP);
      expect(comfyUIService.submitWorkflow).toHaveBeenCalledTimes(1);
    });
  });
});

describe('작업을 적기 직전 현재 판으로 재검사 (#1456)', () => {
  test('사전 검사 뒤 선택지가 바뀌었으면 거절한다', async () => {
    await expect(enqueue({ additionalParams: { style: 'old' } }, {}, [
      { type: 'select', name: 'style', options: [{ value: 'new' }] },
    ])).rejects.toThrow(/style/);
  });
  test('실행 단계도 필수 입력이 비면 작업을 만들지 않는다', async () => {
    await expect(enqueue({}, {}, [{ ...END_FIELD, required: true }])).rejects.toThrow(/필수 첨부/);
  });
});
