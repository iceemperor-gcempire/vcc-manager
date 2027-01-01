/**
 * 생성 작업의 태그 (#1428) — 실제 queueService 코드를 Bull 만 흉내 내어 돌린다.
 *
 * 요청의 태그는 작업 문서에 적히고(목록 응답이 그 태그의 이름 · 색을 붙여 돌려준다), 워커가 그 문서에서 읽어 결과물에 달고, 사용 횟수를 올린다.
 * 작업을 만드는 길(생성 · 재시도 · 파이프라인 · 작업 절차 · 채팅 도구)이 모두 지나는 addImageGenerationJob 에서 작업 주인 기준으로 풀고,
 * 워커는 결과물을 저장하기 직전에 한 번 더 푼다 — 기다리는 사이 지워진 태그 · 풀린 공유를 거른다 (작업 문서에 걸러지지 않은 태그가 적혀 있어도 같다).
 *
 * 작업 모델과 결과물 모델은 실제 스키마다 — **저장되는 꼴**로 판정한다. 만들 때 넘기는 값(fields)에는 요청의 태그가 그대로 들어 있고
 * 그 위에 태그 칸만 덮어쓰므로, 넘긴 값을 보면 틀린 이유로 통과한다. 태그 · 프로젝트 · 사용자는 조건을 평가하는 메모리 모델이다.
 * "워커가 받는 값"은 워커를 실제로 돌려 처리기가 받은 입력이다 (setup/storedJobs 의 handlerArgsOf).
 * 워커는 처리기에 넘기기 전에 꺼낸 작업을 판정한다 (#1452 — 작업 주인이 지금 그 판을 실행할 수 있는가). 그래서 견본의 사용자는 켜져 있고
 * 승인된 계정이고, 작업을 넣는 두 사람(ME · OWNER)은 판의 접근 그룹(GROUP_BOARD)에 든다 — 태그의 판정에 쓰는 그룹(GROUP_MINE)과 따로 둔다.
 * 판 조회의 흉내는 입구의 읽기와 그 판정의 읽기를 함께 받는다 (setup/queueRecheckDoubles). 판정에 막히는 경우는 queueRecheckOnStart.test.js 가 본다.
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
jest.mock('../models/ImageGenerationJob', () => jest.requireActual('./setup/storedJobs').storedJobModel());
jest.mock('../services/jobReconcileService', () => ({ failInterruptedOnStartup: jest.fn(async () => {}), markInterrupted: jest.fn(async () => {}) }));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
// 영상 · 오디오의 부가 정보는 여기서 보지 않는다
jest.mock('../utils/videoUpload', () => ({ probeVideoMetadata: jest.fn(async () => ({})) }));
jest.mock('../utils/videoThumbnail', () => ({ generateVideoThumbnail: jest.fn(async () => {}), thumbnailPathFor: (file) => `${file}.jpg` }));
jest.mock('../utils/audioUpload', () => ({ probeAudioMetadata: jest.fn(async () => ({})) }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const mongoose = require('mongoose');
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { handlerArgsOf } = require('./setup/storedJobs');
const { boardReads } = require('./setup/queueRecheckDoubles');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const Tag = require('../models/Tag');
const Project = require('../models/Project');
const User = require('../models/User');
const { TagShapeError } = require('../services/tagAccess');
const queueService = require('../services/queueService');

const hex = (pair) => pair.repeat(12);
const ME = hex('a1');
const OWNER = hex('b2');
const STRANGER = hex('c3');
const ADMIN = hex('d4');
const GROUP_MINE = hex('e5');
const GROUP_BOARD = hex('e7');   // 판의 접근 그룹 — 프로젝트의 공유 그룹(GROUP_MINE)과 겹치지 않는다
const BOARD_ID = '5f0000000000000000000002';
const SERVER_ID = '5f0000000000000000000001';

const T = {
  mine: hex('01'),
  strangers: hex('03'),
  sharedProject: hex('05'),
  privateProject: hex('07'),
  missing: hex('09'),
};
const MIXED = [T.strangers, T.sharedProject, T.privateProject, T.mine, T.missing];
const USABLE = [T.sharedProject, T.mine];

let dir;
const savedDocs = [];
beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), `vcc-tags-${process.pid}-`));
  process.env.UPLOAD_PATH = dir;
  jest.spyOn(console, 'log').mockImplementation(() => {});
  await queueService.initializeQueues();
});
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => {
  jest.clearAllMocks();
  mockQueue.added.length = 0;
  ImageGenerationJob.resetStore();
  savedDocs.length = 0;
  // 워커가 실행하는 자리에서 읽는 서버 문서 (#1411)
  Server.findById.mockReturnValue({ select: async () => ({ serverType: 'ComfyUI', serverUrl: 'http://comfy.example.com', configuration: {} }) });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const Model of [GeneratedImage, GeneratedVideo, GeneratedAudio]) {
    jest.spyOn(Model.prototype, 'save').mockImplementation(async function save() {
      const invalid = this.validateSync();
      if (invalid) throw invalid;
      savedDocs.push(this);
      return this;
    });
  }
  Tag.docs = [
    { _id: T.mine, userId: ME, name: 'mine', usageCount: 0 },
    { _id: T.strangers, userId: STRANGER, name: 'strangers', usageCount: 0 },
    { _id: T.sharedProject, userId: OWNER, name: 'shared-project', isProjectTag: true, usageCount: 0 },
    { _id: T.privateProject, userId: OWNER, name: 'private-project', isProjectTag: true, usageCount: 0 },
  ];
  Project.docs = [
    { _id: hex('f2'), userId: OWNER, tagId: T.sharedProject, isPublic: false, allowedGroupIds: [GROUP_MINE] },
    { _id: hex('f4'), userId: OWNER, tagId: T.privateProject, isPublic: false, allowedGroupIds: [] },
  ];
  // 계정 상태 칸과 판의 그룹(GROUP_BOARD)은 워커의 판정(#1452)이 읽는다. 태그의 판정은 사용자의 그룹으로 읽을 수 있는 프로젝트를 찾는데,
  // 위 프로젝트들은 GROUP_BOARD 를 공유 그룹으로 두지 않는다 — 그 그룹을 더해도 달 수 있는 태그는 그대로다
  User.docs = [
    { _id: ME, isAdmin: false, groupIds: [GROUP_MINE, GROUP_BOARD], isActive: true, approvalStatus: 'approved' },
    { _id: OWNER, isAdmin: false, groupIds: [GROUP_BOARD], isActive: true, approvalStatus: 'approved' },
    { _id: ADMIN, isAdmin: true, groupIds: [], isActive: true, approvalStatus: 'approved' },
  ];
});
afterEach(() => jest.restoreAllMocks());

const board = () => ({
  _id: BOARD_ID, isActive: true, allowedGroupIds: [GROUP_BOARD], workflowData: '{}', outputFormat: 'image',
  serverId: { _id: SERVER_ID, serverType: 'ComfyUI' },
  additionalInputFields: [],
  incrementUsage: jest.fn(async () => {}),
});
const enqueue = (inputData, userId = ME) => {
  // 대기열 입구(통째로)와 워커의 판정(고른 칸만)이 이 판을 읽는다
  Workboard.findById.mockImplementation(boardReads(() => board()));
  return queueService.addImageGenerationJob(userId, BOARD_ID, inputData);
};
const counts = () => Object.fromEntries(Tag.docs.filter((tag) => tag.usageCount).map((tag) => [tag._id, tag.usageCount]));
// 저장 직렬화를 지난 값 — 다시 읽어 온 작업 문서
const reloaded = (doc) => {
  const { BSON } = mongoose.mongo;
  return ImageGenerationJob.hydrate(BSON.deserialize(BSON.serialize(doc.toObject())));
};
// 저장된 태그를 글자로 — 원소가 식별자(ObjectId)로 들어갔는지도 함께 본다 (글자로만 견주면 꼴이 달라도 같아 보인다)
const idStrings = (list) => [...list].map((tag) => {
  expect(tag).toBeInstanceOf(mongoose.Types.ObjectId);
  return String(tag);
});
const storedTags = () => idStrings(reloaded(ImageGenerationJob.created[0]).inputData.tags);
// 워커가 받는 입력 — 방금 넣은 항목으로 워커를 실제로 돌려 본다. 워커는 그 값을 작업 문서에서 읽는다 (대기열 항목의 데이터에는 식별자뿐이다)
const workerInput = async () => {
  const data = JSON.parse(JSON.stringify(mockQueue.added[mockQueue.added.length - 1].data));   // 대기열 저장소를 지난 꼴
  expect(Object.keys(data)).toEqual(['jobId']);
  return (await handlerArgsOf(queueService, data, 'ComfyUI:image')).inputData;
};

describe('작업을 넣을 때 — 작업 문서에는 작업 주인이 달 수 있는 태그만 적히고, 워커는 그 값을 받는다', () => {
  test('섞어 보내면 달 수 있는 것만 — 저장되는 작업 문서와 워커가 받는 값 둘 다', async () => {
    await enqueue({ prompt: 'p', tags: MIXED });
    expect(storedTags()).toEqual(USABLE);
    const input = await workerInput();
    expect(input.tags).toEqual(USABLE);
    // 나머지 입력은 그대로다. 주인은 작업 문서의 주인이다
    expect(reloaded(ImageGenerationJob.created[0]).inputData.prompt).toBe('p');
    expect(input).toMatchObject({ prompt: 'p', userId: ME });
  });

  test('받은 입력 객체는 고치지 않는다 — 첨부 확인이 받은 값 그대로를 본다', async () => {
    const input = { prompt: 'p', tags: [...MIXED] };
    await enqueue(input);
    expect(input).toEqual({ prompt: 'p', tags: MIXED });
  });

  test('남의 태그만 보내면 태그 없이 들어간다 — 작업은 받는다', async () => {
    await enqueue({ prompt: 'p', tags: [T.strangers, T.privateProject, T.missing] });
    expect(storedTags()).toEqual([]);
    expect((await workerInput()).tags).toEqual([]);
  });

  test('태그를 보내지 않으면 빈 목록이다 — 조회도 하지 않는다', async () => {
    await enqueue({ prompt: 'p' });
    expect(storedTags()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
    expect(User.findById).not.toHaveBeenCalled();
    expect((await workerInput()).tags).toEqual([]);
  });

  test('꼴이 틀린 값이 섞여 있으면 받지 않는다 — 작업 기록도, 대기열 항목도 만들지 않는다', async () => {
    await expect(enqueue({ prompt: 'p', tags: [T.mine, 'not-a-tag-id'] })).rejects.toBeInstanceOf(TagShapeError);
    expect(ImageGenerationJob.create).not.toHaveBeenCalled();
    expect(mockQueue.added).toHaveLength(0);
  });

  test('작업 주인 기준이다 — 같은 태그도 주인이 다르면 달리지 않는다', async () => {
    // 프로젝트 주인이 넣는 작업: 자기 프로젝트의 태그는 둘 다, 남(ME)의 태그는 안 된다
    await enqueue({ prompt: 'p', tags: MIXED }, OWNER);
    expect(storedTags()).toEqual([T.sharedProject, T.privateProject]);
    expect(await workerInput()).toMatchObject({ tags: [T.sharedProject, T.privateProject], userId: OWNER });
  });

  test('공유 프로젝트의 독자는 그 프로젝트의 태그를 단다 (파이프라인이 넣는 프로젝트 태그)', async () => {
    await enqueue({ prompt: 'p', tags: [new mongoose.Types.ObjectId(T.sharedProject)] });
    expect(storedTags()).toEqual([T.sharedProject]);
    expect((await workerInput()).tags).toEqual([T.sharedProject]);
  });

  test('재시도 — 다시 읽어 온 작업 문서의 입력을 넣어도 같은 규칙으로 걸러진다', async () => {
    // 고치기 전에 만들어진 작업이라 치고, 남의 태그가 든 작업 문서를 만든다
    const old = new ImageGenerationJob({ userId: ME, workboardId: BOARD_ID, inputData: { prompt: 'p', tags: MIXED.filter((id) => id !== T.missing) } });
    const oldInput = reloaded(old).inputData;
    expect(idStrings(oldInput.tags)).toEqual([T.strangers, T.sharedProject, T.privateProject, T.mine]);

    await enqueue(oldInput);
    expect(storedTags()).toEqual(USABLE);
    expect((await workerInput()).tags).toEqual(USABLE);
    expect(reloaded(ImageGenerationJob.created[0]).inputData.prompt).toBe('p');
  });

  // 스키마는 태그 목록의 빈 원소를 저장한다 (tagStoredShape.test.js) — 그런 작업도 다시 돌릴 수 있어야 한다
  test('재시도 — 저장된 태그 목록에 빈 원소가 있어도 받는다', async () => {
    const old = new ImageGenerationJob({ userId: ME, workboardId: BOARD_ID, inputData: { prompt: 'p', tags: [null, T.mine, undefined, T.strangers] } });
    expect(old.validateSync()).toBeUndefined();
    const oldInput = reloaded(old).inputData;
    expect([...oldInput.tags].map((tag) => (tag === null ? null : String(tag)))).toEqual([null, T.mine, null, T.strangers]);

    await enqueue(oldInput);
    expect(storedTags()).toEqual([T.mine]);
    expect((await workerInput()).tags).toEqual([T.mine]);
  });

  test('빈 원소뿐인 태그 목록은 태그 없음이다 — 조회도 하지 않는다', async () => {
    await enqueue({ prompt: 'p', tags: [null, undefined] });
    expect(storedTags()).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
    expect(User.findById).not.toHaveBeenCalled();
    expect((await workerInput()).tags).toEqual([]);
  });

  test('입구는 사용 횟수를 올리지 않는다 — 결과물이 저장될 때 오른다', async () => {
    await enqueue({ prompt: 'p', tags: MIXED });
    expect(counts()).toEqual({});
  });
});

// 입구는 받은 입력을 그대로 넘기고 태그 칸만 따로 덮는다. 그 덮어쓰기를 실제 스키마가 어떻게 받는지 여기서 고정한다 —
// Mongoose 를 올려 동작이 달라지면 이 표가 깨진다
describe('작업 문서를 만들 때 입력의 태그 칸만 덮는다 — 실제 스키마', () => {
  const others = { prompt: 'p', negativePrompt: 'n', seed: 7, additionalParams: { a: 1, clip: { videoId: hex('77') } }, referenceImages: [{ imageId: hex('78') }] };
  // 태그를 뺀 나머지 입력 — 참조 이미지 항목에 문서마다 새로 붙는 _id 는 견주지 않는다
  const stripTags = (doc) => {
    const { tags, ...rest } = reloaded(doc).toObject().inputData;
    const plain = JSON.parse(JSON.stringify(rest));
    plain.referenceImages = plain.referenceImages.map(({ _id, ...ref }) => ref);
    return plain;
  };
  const tagsIn = (doc) => idStrings(reloaded(doc).inputData.tags);
  const make = (fields) => new ImageGenerationJob({ userId: ME, workboardId: BOARD_ID, ...fields });
  const nested = () => reloaded(make({ inputData: { ...others, tags: MIXED } })).inputData;   // 다시 읽어 온 작업 문서의 입력

  test.each([
    ['요청이 만든 입력', () => ({ ...others, tags: MIXED })],
    ['태그가 없는 입력', () => ({ ...others })],
    ['다시 읽어 온 작업 문서의 입력', nested],
  ])('%s — 태그는 덮어쓴 값, 나머지는 그대로', (name, input) => {
    const plain = make({ inputData: input() });
    // 견줄 대조군에 나머지 입력이 실제로 들어 있다 — 양쪽에서 함께 빠진 칸을 같다고 보지 않게
    expect(stripTags(plain)).toEqual({
      prompt: 'p', negativePrompt: 'n', seed: 7, additionalParams: { a: 1, clip: { videoId: hex('77') } }, referenceImages: [{ imageId: hex('78') }],
    });
    for (const override of [USABLE, [], [T.mine]]) {
      const doc = make({ inputData: input(), 'inputData.tags': override });
      expect(doc.validateSync()).toBeUndefined();
      expect(tagsIn(doc)).toEqual(override);
      expect(stripTags(doc)).toEqual(stripTags(plain));
    }
  });

  test('칸의 순서가 달라도 덮어쓴 값이 남는다', () => {
    const doc = new ImageGenerationJob({ 'inputData.tags': USABLE, userId: ME, workboardId: BOARD_ID, inputData: { ...others, tags: MIXED } });
    expect(tagsIn(doc)).toEqual(USABLE);
    expect(stripTags(doc)).toEqual(stripTags(make({ inputData: { ...others } })));
  });
});

describe('결과물을 저장할 때 — 쓰기 직전에 작업 주인 기준으로 다시 푼다', () => {
  const item = (n = 0) => ({ buffer: Buffer.from(`media-${n}`), mimeType: 'image/png', filename: `out-${n}.png` });
  const save = (inputData, items = [item()], type = 'image') => queueService.saveGeneratedMedia(new mongoose.Types.ObjectId(), items, inputData, type, { additionalInputFields: [] });
  const tagsOf = (doc) => idStrings(doc.tags);

  test.each([
    ['이미지', 'image', 'GeneratedImage'],
    ['영상', 'video', 'GeneratedVideo'],
    ['음악', 'audio', 'GeneratedAudio'],
  ])('%s: 받은 입력에 걸러지지 않은 태그가 있어도 달 수 있는 것만 달린다', async (name, type, modelName) => {
    const saved = await save({ userId: ME, prompt: 'p', tags: MIXED }, [item(0), item(1)], type);
    expect(saved).toHaveLength(2);
    expect(savedDocs.map((doc) => doc.constructor.modelName)).toEqual([modelName, modelName]);
    for (const doc of savedDocs) expect(tagsOf(doc)).toEqual(USABLE);
    // 횟수는 달린 태그만, 저장된 결과물 수만큼
    expect(counts()).toEqual({ [T.sharedProject]: 2, [T.mine]: 2 });
  });

  test('기다리는 사이 공유가 풀린 프로젝트의 태그 · 지워진 태그는 달리지 않는다', async () => {
    await enqueue({ prompt: 'p', tags: [T.sharedProject, T.mine] });
    const queued = await workerInput();
    expect(queued.tags).toEqual([T.sharedProject, T.mine]);
    Project.docs.find((project) => project.tagId === T.sharedProject).allowedGroupIds = [];
    Tag.docs = Tag.docs.filter((tag) => tag._id !== T.mine);

    await save(queued);
    expect(tagsOf(savedDocs[0])).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('작업 주인 기준이다 — 워커가 넘긴 입력의 userId(작업 문서의 주인)로 푼다', async () => {
    await save({ userId: OWNER, prompt: 'p', tags: MIXED });
    expect(tagsOf(savedDocs[0])).toEqual([T.sharedProject, T.privateProject]);
    expect(String(savedDocs[0].userId)).toBe(OWNER);
  });

  test('태그를 풀지 못하면 태그 없이 저장한다 — 결과물을 잃지 않는다', async () => {
    Tag.find.mockImplementationOnce(() => { throw new Error('db down'); });
    const saved = await save({ userId: ME, prompt: 'p', tags: MIXED });
    expect(saved).toHaveLength(1);
    expect(tagsOf(savedDocs[0])).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('입력의 태그 목록에 빈 원소가 있으면 건너뛰고 나머지를 단다', async () => {
    const saved = await save(JSON.parse(JSON.stringify({ userId: ME, prompt: 'p', tags: [null, T.mine, T.strangers] })));
    expect(saved).toHaveLength(1);
    expect(tagsOf(savedDocs[0])).toEqual([T.mine]);
    expect(counts()).toEqual({ [T.mine]: 1 });
  });

  test('입력의 태그 값이 꼴에 맞지 않아도 결과물은 태그 없이 저장된다', async () => {
    const saved = await save({ userId: ME, prompt: 'p', tags: [T.mine, 'not-a-tag-id'] });
    expect(saved).toHaveLength(1);
    expect(tagsOf(savedDocs[0])).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('저장된 결과물이 없으면 횟수를 올리지 않는다', async () => {
    GeneratedImage.prototype.save.mockRejectedValue(new Error('저장 실패'));
    const saved = await save({ userId: ME, prompt: 'p', tags: [T.mine] });
    expect(saved).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('태그가 없는 작업은 조회 없이 저장한다', async () => {
    await save({ userId: ME, prompt: 'p' });
    expect(tagsOf(savedDocs[0])).toEqual([]);
    expect(Tag.find).not.toHaveBeenCalled();
    expect(Tag.updateMany).not.toHaveBeenCalled();
  });
});
