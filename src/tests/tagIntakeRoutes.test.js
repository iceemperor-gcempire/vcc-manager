/**
 * 요청으로 받은 태그를 문서에 쓰는 라우트 전부 (#1428) — 실제 라우트를 돌려 **무엇이 저장되는가**를 본다.
 *
 * 받는 자리는 열셋이다: 업로드 셋(이미지 · 영상 · 오디오), 콘텐츠 태그 고치기 넷(올린 이미지 · 만든 이미지 · 영상 · 음악),
 * 프롬프트 데이터 둘(만들기 · 고치기), 글 넷(올린 글 · 저장한 글의 만들기 · 고치기). 어느 자리든 같은 규칙이다 —
 * 문서 주인의 태그와 주인이 읽을 수 있는 프로젝트의 태그만 달리고, 사용 횟수도 달린 태그만 바뀐다.
 *
 * 콘텐츠 모델은 실제 스키마다(저장하는 일만 흉내 낸다) — 태그 칸에 들어가는 값은 진짜 스키마가 받아들인 것이다.
 * 태그 · 프로젝트 · 사용자는 조회 조건을 평가하는 메모리 모델이고, 프로젝트를 읽을 수 있는지는 실제 규칙이 정한다.
 * 규칙 자체의 경우들은 tagAccess.test.js 가 본다. 여기는 "모든 자리가 그 규칙을 지나는가"다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;
let mockFile;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return { ...actual, requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); } };
});
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
// 업로드 미들웨어는 파일을 받았다고 치고(req.file), 파일을 다루는 일만 흉내 낸다
jest.mock('../utils/fileUpload', () => ({
  ...jest.requireActual('../utils/fileUpload'),
  upload: { single: () => (req, res, next) => { req.file = mockFile; next(); } },
  processAndSaveImage: jest.fn(),
  validateImageDimensions: jest.fn(() => ({ valid: true })),
  deleteFile: jest.fn(async () => true),
}));
jest.mock('../utils/videoUpload', () => ({
  ...jest.requireActual('../utils/videoUpload'),
  videoUpload: { single: () => (req, res, next) => { req.file = mockFile; next(); } },
  processUploadedVideo: jest.fn(),
}));
jest.mock('../utils/audioUpload', () => ({
  ...jest.requireActual('../utils/audioUpload'),
  audioUpload: { single: () => (req, res, next) => { req.file = mockFile; next(); } },
  processUploadedAudio: jest.fn(),
}));

const Tag = require('../models/Tag');
const Project = require('../models/Project');
const User = require('../models/User');
const UploadedImage = require('../models/UploadedImage');
const UploadedVideo = require('../models/UploadedVideo');
const UploadedAudio = require('../models/UploadedAudio');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const PromptData = require('../models/PromptData');
const UploadedText = require('../models/UploadedText');
const GeneratedText = require('../models/GeneratedText');
const { processAndSaveImage, deleteFile } = require('../utils/fileUpload');
const { processUploadedVideo } = require('../utils/videoUpload');
const { processUploadedAudio } = require('../utils/audioUpload');

const hex = (pair) => pair.repeat(12);
const oid = (pair) => new mongoose.Types.ObjectId(hex(pair));
const ME = hex('a1');
const OWNER = hex('b2');
const STRANGER = hex('c3');
const ADMIN = hex('d4');
const GROUP_MINE = hex('e5');

const T = {
  mine: hex('01'),
  mineToo: hex('02'),
  strangers: hex('03'),        // 남의 개인 태그
  sharedProject: hex('05'),    // 내 그룹에 공유된 프로젝트의 태그
  privateProject: hex('07'),   // 공유하지 않은 남의 프로젝트의 태그
  adminsOwn: hex('08'),
  missing: hex('09'),
};
// 한 번에 보내는 섞인 목록과, 그 가운데 달리는 것
const MIXED = [T.strangers, T.sharedProject, T.privateProject, T.mine, T.missing];
const USABLE = [T.sharedProject, T.mine];

const MODELS = [UploadedImage, UploadedVideo, UploadedAudio, GeneratedImage, GeneratedVideo, GeneratedAudio, PromptData, UploadedText, GeneratedText];
/**
 * 저장된 문서 — `${모델}:${id}` → **저장한 순간의 값**. 문서 객체를 그대로 담아 두지 않는다: 읽어 온 문서를 고치기만 하고 저장하지 않은
 * 것이 저장된 것처럼 보이면 안 된다. 읽을 때마다 그 값으로 새 문서를 만들어 준다
 */
const store = new Map();
const stored = (Model) => [...store.entries()].filter(([key]) => key.startsWith(`${Model.modelName}:`)).map(([, doc]) => doc);
// 저장된 태그 — 원소가 식별자(ObjectId)로 들어갔는지도 함께 본다 (글자로 견주면 꼴이 달라도 같아 보인다)
const tagsOf = (doc) => [...doc.tags].map((tag) => {
  expect(tag).toBeInstanceOf(mongoose.Types.ObjectId);
  return String(tag);
});
const counts = () => Object.fromEntries(Tag.docs.filter((tag) => tag.usageCount).map((tag) => [tag._id, tag.usageCount]));

const found = (doc) => {
  const q = { populate: () => q, select: () => q, lean: () => q, then: (ok, fail) => Promise.resolve(doc).then(ok, fail) };
  return q;
};
function stubPersistence(Model) {
  jest.spyOn(Model.prototype, 'save').mockImplementation(async function save() {
    const invalid = this.validateSync();
    if (invalid) throw invalid;
    store.set(`${Model.modelName}:${this._id}`, this.toObject());
    return this;
  });
  jest.spyOn(Model.prototype, 'populate').mockImplementation(async function populate() { return this; });
  jest.spyOn(Model, 'create').mockImplementation(async (fields) => new Model(fields).save());
  const load = (id) => (store.has(`${Model.modelName}:${id}`) ? Model.hydrate(store.get(`${Model.modelName}:${id}`)) : null);
  jest.spyOn(Model, 'findById').mockImplementation((id) => found(load(id)));
  // 프롬프트 데이터는 소유자 조건을 함께 건다
  jest.spyOn(Model, 'findOne').mockImplementation((filter) => {
    const doc = load(filter._id);
    const owned = doc && (!filter.createdBy || String(doc.createdBy) === String(filter.createdBy));
    return found(owned ? doc : null);
  });
}
/** 이미 저장돼 있는 문서를 만든다 */
const seed = async (Model, fields) => {
  const media = { filename: 'f.bin', originalName: 'f.bin', mimeType: 'application/octet-stream', size: 1, path: '/tmp/f.bin', url: '/uploads/reference/f.bin' };
  const base = Model === PromptData ? { name: 'n', prompt: 'p', createdBy: fields.userId }
    : Model === UploadedText || Model === GeneratedText ? { content: 'c', userId: fields.userId }
      : { ...media, userId: fields.userId };
  return new Model({ ...base, tags: fields.tags || [] }).save();
};

const fileOf = (name) => ({ fieldname: 'file', originalname: name, filename: name, path: `/tmp/upload/${name}`, mimetype: 'application/octet-stream', size: 3, buffer: Buffer.from('abc') });
const processed = (name) => ({ filename: name, originalName: name, mimeType: 'application/octet-stream', size: 3, path: `/tmp/upload/${name}`, url: `/uploads/reference/${name}`, metadata: {} });

let app;
beforeAll(() => {
  app = express();
  app.use(express.json());
  app.use('/api/images', require('../routes/images'));
  app.use('/api/prompt-data', require('../routes/promptData'));
  app.use('/api/texts', require('../routes/texts'));
});
beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  for (const Model of MODELS) stubPersistence(Model);
  mockCurrentUser = { _id: oid('a1'), isAdmin: false, groupIds: [new mongoose.Types.ObjectId(GROUP_MINE)] };
  mockFile = fileOf('up.bin');
  processAndSaveImage.mockImplementation(async () => ({ ...processed('img.png'), filepath: '/tmp/upload/img.png' }));
  // 처리기는 문서에 넣을 값과 디스크에 남긴 파일의 경로를 돌려준다 (#1460). 영상은 썸네일까지 둘이다
  processUploadedVideo.mockImplementation(async (file) => ({ data: processed(file.filename), files: [`/tmp/upload/${file.filename}`, '/tmp/upload/thumb.jpg'] }));
  processUploadedAudio.mockImplementation(async (file) => ({ data: processed(file.filename), files: [`/tmp/upload/${file.filename}`] }));
  Tag.docs = [
    { _id: T.mine, userId: ME, name: 'mine', usageCount: 0 },
    { _id: T.mineToo, userId: ME, name: 'mine-too', usageCount: 0 },
    { _id: T.strangers, userId: STRANGER, name: 'strangers', usageCount: 0 },
    { _id: T.sharedProject, userId: OWNER, name: 'shared-project', isProjectTag: true, usageCount: 0 },
    { _id: T.privateProject, userId: OWNER, name: 'private-project', isProjectTag: true, usageCount: 0 },
    { _id: T.adminsOwn, userId: ADMIN, name: 'admins-own', usageCount: 0 },
  ];
  Project.docs = [
    { _id: hex('f2'), userId: OWNER, tagId: T.sharedProject, isPublic: false, allowedGroupIds: [GROUP_MINE] },
    { _id: hex('f4'), userId: OWNER, tagId: T.privateProject, isPublic: false, allowedGroupIds: [] },
  ];
  User.docs = [
    { _id: ME, isAdmin: false, groupIds: [GROUP_MINE] },
    { _id: ADMIN, isAdmin: true, groupIds: [] },
  ];
});
afterEach(() => jest.restoreAllMocks());

// 만드는 자리 — [이름, 모델, 요청, 사용 횟수를 세는가, 파일을 받는가]
const asList = (tags) => tags;
const asCommaText = (tags) => tags.join(',');   // 업로드는 폼 값이라 쉼표로 이은 글로 온다
const CREATE = [
  ['이미지 업로드', UploadedImage, (tags) => request(app).post('/api/images/upload').send({ tags: asCommaText(tags) }), true, 'memory'],
  ['영상 업로드', UploadedVideo, (tags) => request(app).post('/api/images/upload-video').send({ tags: asCommaText(tags) }), true, 'disk'],
  ['오디오 업로드', UploadedAudio, (tags) => request(app).post('/api/images/upload-audio').send({ tags: asCommaText(tags) }), true, 'disk'],
  ['프롬프트 데이터 만들기', PromptData, (tags) => request(app).post('/api/prompt-data').send({ name: 'n', prompt: 'p', tags: asList(tags) }), true, null],
  ['올린 글 만들기', UploadedText, (tags) => request(app).post('/api/texts/uploaded').send({ title: 't', content: 'c', tags: asList(tags) }), false, null],
  ['저장한 글 만들기', GeneratedText, (tags) => request(app).post('/api/texts/generated').send({ content: 'c', tags: asList(tags) }), false, null],
];
// 고치는 자리 — [이름, 모델, 요청, 사용 횟수를 세는가]
const UPDATE = [
  ['올린 이미지 태그', UploadedImage, (id, tags) => request(app).put(`/api/images/uploaded/${id}`).send({ tags }), true],
  ['만든 이미지 태그', GeneratedImage, (id, tags) => request(app).put(`/api/images/generated/${id}`).send({ tags }), true],
  ['영상 태그', GeneratedVideo, (id, tags) => request(app).put(`/api/images/videos/${id}`).send({ tags }), true],
  ['음악 태그', GeneratedAudio, (id, tags) => request(app).put(`/api/images/audios/${id}`).send({ tags }), true],
  ['프롬프트 데이터 고치기', PromptData, (id, tags) => request(app).put(`/api/prompt-data/${id}`).send({ tags }), true],
  ['올린 글 고치기', UploadedText, (id, tags) => request(app).patch(`/api/texts/uploaded/${id}`).send({ tags }), false],
  ['저장한 글 고치기', GeneratedText, (id, tags) => request(app).patch(`/api/texts/generated/${id}`).send({ tags }), false],
];

test('받는 자리는 열셋이다', () => {
  expect(CREATE.length + UPDATE.length).toBe(13);
});

describe.each(CREATE)('만드는 자리 — %s', (name, Model, send, counted, fileKind) => {
  test('달 수 있는 태그만 달린다 — 남의 태그 · 읽을 수 없는 프로젝트의 태그 · 없는 태그는 빠진다', async () => {
    const res = await send(MIXED);
    expect(res.status).toBe(201);
    const [doc] = stored(Model);
    expect(tagsOf(doc)).toEqual(USABLE);
    // 사용 횟수는 달린 태그만 오른다 (글은 횟수를 세지 않는다)
    expect(counts()).toEqual(counted ? { [T.sharedProject]: 1, [T.mine]: 1 } : {});
  });

  test('남의 태그만 보내면 태그 없이 만들어진다 — 요청은 받는다', async () => {
    const res = await send([T.strangers, T.privateProject]);
    expect(res.status).toBe(201);
    expect(tagsOf(stored(Model)[0])).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('꼴이 틀린 값이 섞여 있으면 400 — 만들지 않고, 횟수도 그대로다', async () => {
    const res = await send([T.mine, 'not-a-tag-id']);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('태그 값의 형식이 올바르지 않습니다');
    expect(stored(Model)).toEqual([]);
    expect(counts()).toEqual({});
    // 파일을 다루기 전에 거절한다
    for (const fn of [processAndSaveImage, processUploadedVideo, processUploadedAudio]) expect(fn).not.toHaveBeenCalled();
    // 디스크로 받은 파일은 지우고, 메모리로 받은 파일은 지울 것이 없다
    expect(deleteFile.mock.calls).toEqual(fileKind === 'disk' ? [[mockFile.path]] : []);
  });

  test('태그를 보내지 않으면 태그 없이 만들어진다', async () => {
    const res = await (name.endsWith('업로드') ? send([]) : send(undefined));
    expect(res.status).toBe(201);
    expect(tagsOf(stored(Model)[0])).toEqual([]);
  });
});

describe.each(UPDATE)('고치는 자리 — %s', (name, Model, send, counted) => {
  test('새로 다는 태그는 달 수 있는 것만 들어간다', async () => {
    const doc = await seed(Model, { userId: ME, tags: [T.mineToo] });
    const res = await send(doc._id, [T.mineToo, ...MIXED]);
    expect(res.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mineToo, ...USABLE]);
    expect(counts()).toEqual(counted ? { [T.sharedProject]: 1, [T.mine]: 1 } : {});
  });

  test('이미 달려 있던 태그는 그대로 둘 수 있고, 빼면 떨어진다 — 떨어진 것만 횟수가 내려간다', async () => {
    // 예전에 달린 남의 태그가 있는 문서
    Tag.docs.find((tag) => tag._id === T.strangers).usageCount = 5;
    Tag.docs.find((tag) => tag._id === T.privateProject).usageCount = 5;
    const doc = await seed(Model, { userId: ME, tags: [T.strangers, T.privateProject, T.mine] });

    const kept = await send(doc._id, [T.strangers, T.privateProject, T.mine]);
    expect(kept.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.strangers, T.privateProject, T.mine]);
    expect(counts()).toEqual({ [T.strangers]: 5, [T.privateProject]: 5 });

    const dropped = await send(doc._id, [T.mine]);
    expect(dropped.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine]);
    expect(counts()).toEqual(counted ? { [T.strangers]: 4, [T.privateProject]: 4 } : { [T.strangers]: 5, [T.privateProject]: 5 });

    // 한 번 뗀 남의 태그는 다시 달리지 않는다
    const again = await send(doc._id, [T.mine, T.strangers]);
    expect(again.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine]);
    expect(counts()).toEqual(counted ? { [T.strangers]: 4, [T.privateProject]: 4 } : { [T.strangers]: 5, [T.privateProject]: 5 });
  });

  test('남의 태그를 넣었다 뺐다 해도 그 태그의 횟수는 바뀌지 않는다', async () => {
    const doc = await seed(Model, { userId: ME, tags: [] });
    for (const tags of [[T.strangers], [], [T.strangers, T.privateProject], []]) expect((await send(doc._id, tags)).status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([]);
    expect(counts()).toEqual({});
  });

  test('꼴이 틀린 값이 섞여 있으면 400 — 문서와 횟수는 그대로다', async () => {
    const doc = await seed(Model, { userId: ME, tags: [T.mineToo] });
    const saves = Model.prototype.save.mock.calls.length;
    const res = await send(doc._id, [T.mine, { $ne: null }]);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('태그 값의 형식이 올바르지 않습니다');
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mineToo]);
    expect(Model.prototype.save.mock.calls.length).toBe(saves);
    expect(counts()).toEqual({});
  });
});

describe('업로드 — 폼의 태그 칸이 어떤 꼴로 와도 푸는 곳의 규칙 하나다', () => {
  const UPLOADS = [
    ['이미지 업로드', UploadedImage, '/api/images/upload', 'memory'],
    ['영상 업로드', UploadedVideo, '/api/images/upload-video', 'disk'],
    ['오디오 업로드', UploadedAudio, '/api/images/upload-audio', 'disk'],
  ];
  const send = (url, tags) => request(app).post(url).send({ tags });

  // 업로드 미들웨어를 흉내 내고 있어서, 폼 해석기가 실제로 무엇을 주는지는 진짜 multer 로 따로 본다
  test('폼 해석기(multer)는 같은 이름의 칸을 여러 번 받으면 목록을, 이름에 [키]가 붙으면 객체를 준다', async () => {
    const multer = require('multer');
    const probe = express();
    probe.post('/probe', multer().single('file'), (req, res) => res.json({ tags: req.body.tags }));
    const one = await request(probe).post('/probe').field('tags', `${T.mine},${T.mineToo}`);
    expect(one.body.tags).toBe(`${T.mine},${T.mineToo}`);
    const repeated = await request(probe).post('/probe').field('tags', T.mine).field('tags', T.mineToo);
    expect(repeated.body.tags).toEqual([T.mine, T.mineToo]);
    const keyed = await request(probe).post('/probe').field('tags[a]', T.mine);
    expect(keyed.body.tags).toEqual({ a: T.mine });
  });

  describe.each(UPLOADS)('%s', (name, Model, url, fileKind) => {
    test('쉼표로 이은 글 — 앞뒤 공백과 빈 조각은 버리고 푼다', async () => {
      const res = await send(url, ` ${T.strangers} , ,${T.sharedProject},, ${T.mine} ,`);
      expect(res.status).toBe(201);
      expect(tagsOf(stored(Model)[0])).toEqual(USABLE);
      expect(counts()).toEqual({ [T.sharedProject]: 1, [T.mine]: 1 });
    });

    test('목록 (같은 이름의 칸을 여러 번 보냈다) — 달 수 있는 것만 달린다', async () => {
      const res = await send(url, MIXED);
      expect(res.status).toBe(201);
      expect(tagsOf(stored(Model)[0])).toEqual(USABLE);
      expect(counts()).toEqual({ [T.sharedProject]: 1, [T.mine]: 1 });
    });

    test.each([
      ['식별자가 아닌 글', [T.mine, 'not-a-tag-id']],
      ['쉼표로 이은 글이 든 목록', [`${T.mine},${T.mineToo}`]],
      ['앞뒤에 공백이 붙은 식별자', [T.mine, ` ${T.mineToo} `]],   // 쉼표로 이은 글의 조각만 다듬는다 — 목록의 원소는 온 그대로 푸는 곳에 간다
      ['빈 글', [T.mine, '']],
      ['객체', [T.mine, { $ne: null }]],
    ])('목록 안에 %s 이 있으면 400 — 만들지 않는다', async (kind, tags) => {
      const res = await send(url, tags);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('태그 값의 형식이 올바르지 않습니다');
      expect(stored(Model)).toEqual([]);
      expect(counts()).toEqual({});
      for (const fn of [processAndSaveImage, processUploadedVideo, processUploadedAudio]) expect(fn).not.toHaveBeenCalled();
      expect(deleteFile.mock.calls).toEqual(fileKind === 'disk' ? [[mockFile.path]] : []);
    });

    test.each([
      ['객체 (이름에 [키]를 붙여 보냈다)', { a: T.mine }],
      ['숫자', 7],
      ['빈 글', ''],
      ['공백과 쉼표뿐인 글', ' , ,'],
    ])('%s 는 태그 없음이다 — 요청은 받는다', async (kind, tags) => {
      const res = await send(url, tags);
      expect(res.status).toBe(201);
      expect(tagsOf(stored(Model)[0])).toEqual([]);
      expect(counts()).toEqual({});
      expect(Tag.find).not.toHaveBeenCalled();
    });
  });
});

describe('저장된 태그 목록에 빈 원소가 있는 문서 — 스키마가 저장할 수 있는 꼴이라 고칠 수 있어야 한다', () => {
  test.each(UPDATE)('%s: 빈 원소는 떨어진 태그로 세지 않고, 고친 뒤에는 남지 않는다', async (name, Model, send, counted) => {
    Tag.docs.find((tag) => tag._id === T.mine).usageCount = 3;
    Tag.docs.find((tag) => tag._id === T.mineToo).usageCount = 3;
    const doc = await seed(Model, { userId: ME, tags: [null, T.mine, T.mineToo] });
    expect([...doc.tags].map((tag) => (tag === null ? null : String(tag)))).toEqual([null, T.mine, T.mineToo]);

    // 달려 있던 것을 그대로 다시 보낸다 (화면이 하는 일) — 빈 원소가 섞여 가도 받는다
    const kept = await send(doc._id, [null, T.mine, T.mineToo]);
    expect(kept.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine, T.mineToo]);
    expect(counts()).toEqual({ [T.mine]: 3, [T.mineToo]: 3 });
  });

  test.each(UPDATE)('%s: 빈 원소가 있는 채로 하나를 떼면 그 태그의 횟수만 내려간다', async (name, Model, send, counted) => {
    Tag.docs.find((tag) => tag._id === T.mine).usageCount = 3;
    Tag.docs.find((tag) => tag._id === T.mineToo).usageCount = 3;
    const doc = await seed(Model, { userId: ME, tags: [null, T.mine, T.mineToo] });
    const res = await send(doc._id, [T.mine]);
    expect(res.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine]);
    expect(counts()).toEqual(counted ? { [T.mine]: 3, [T.mineToo]: 2 } : { [T.mine]: 3, [T.mineToo]: 3 });
    // 횟수를 내리는 조건에 식별자가 아닌 값이 실리지 않는다
    for (const [filter] of Tag.updateMany.mock.calls) for (const id of filter._id.$in) expect(mongoose.isObjectIdOrHexString(id)).toBe(true);
  });
});

describe('글 고치기 — 달려 있던 태그를 그대로 보내면 주인을 읽지 않는다', () => {
  test.each([
    ['올린 글', UploadedText, 'uploaded'],
    ['저장한 글', GeneratedText, 'generated'],
  ])('%s: 제목만 고치며 태그를 그대로 다시 보내는 요청 — 지금은 달 수 없는 태그가 달려 있어도 남는다', async (name, Model, path) => {
    const doc = await seed(Model, { userId: ME, tags: [T.mine, T.privateProject] });
    const res = await request(app).patch(`/api/texts/${path}/${doc._id}`).send({ title: '새 제목', tags: [T.mine, T.privateProject] });
    expect(res.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine, T.privateProject]);
    expect(User.findById).not.toHaveBeenCalled();
    expect(Tag.find).not.toHaveBeenCalled();

    // 새 태그를 달 때는 주인을 읽는다
    const added = await request(app).patch(`/api/texts/${path}/${doc._id}`).send({ tags: [T.mine, T.privateProject, T.mineToo] });
    expect(added.status).toBe(200);
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine, T.privateProject, T.mineToo]);
    expect(User.findById).toHaveBeenCalledTimes(1);
  });
});

describe('글 고치기 — 관리자는 남의 글을 고칠 수 있다. 태그는 글 주인 기준이다', () => {
  test.each([
    ['올린 글', UploadedText, 'uploaded'],
    ['저장한 글', GeneratedText, 'generated'],
  ])('%s: 주인의 태그는 달리고, 관리자의 개인 태그는 달리지 않는다', async (name, Model, path) => {
    const doc = await seed(Model, { userId: ME, tags: [] });
    mockCurrentUser = { _id: oid('d4'), isAdmin: true, groupIds: [] };
    const res = await request(app).patch(`/api/texts/${path}/${doc._id}`).send({ tags: [T.adminsOwn, T.mine, T.sharedProject, T.privateProject] });
    expect(res.status).toBe(200);
    // 주인(ME)이 달 수 있는 것만 — 관리자라서 읽을 수 있는 프로젝트의 태그(privateProject)도 주인의 글에는 달리지 않는다
    expect(tagsOf(store.get(`${Model.modelName}:${doc._id}`))).toEqual([T.mine, T.sharedProject]);
  });
});

describe('이미지 업로드가 실패할 때 — 응답을 돌려주고, 만든 파일만 지운다', () => {
  const upload = (tags = '') => request(app).post('/api/images/upload').send({ tags });

  test('이미지를 처리하지 못하면 400 — 디스크에 쓴 것이 없으니 지울 것도 없다', async () => {
    processAndSaveImage.mockRejectedValue(new Error('읽을 수 없는 이미지'));
    const res = await upload();
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('읽을 수 없는 이미지');
    expect(deleteFile).not.toHaveBeenCalled();
    expect(stored(UploadedImage)).toEqual([]);
  });

  test('파일을 쓴 뒤 문서를 만들지 못하면 그 파일을 지운다', async () => {
    UploadedImage.prototype.save.mockRejectedValue(new Error('저장 실패'));
    const res = await upload(T.mine);
    expect(res.status).toBe(400);
    expect(deleteFile.mock.calls).toEqual([['/tmp/upload/img.png']]);
    expect(counts()).toEqual({});
  });

  test('문서를 만든 뒤에 실패하면 파일은 남긴다 — 문서가 가리키는 파일이다', async () => {
    Tag.updateMany.mockRejectedValueOnce(new Error('횟수 갱신 실패'));
    const res = await upload(T.mine);
    expect(res.status).toBe(400);
    expect(stored(UploadedImage)).toHaveLength(1);
    expect(deleteFile).not.toHaveBeenCalled();
  });
});

describe('영상 · 오디오 업로드가 실패할 때 — 응답을 돌려주고, 문서가 없는 파일만 지운다 (#1460)', () => {
  const DISK = [
    ['영상', UploadedVideo, '/api/images/upload-video', processUploadedVideo, ['/tmp/upload/up.bin', '/tmp/upload/thumb.jpg']],
    ['오디오', UploadedAudio, '/api/images/upload-audio', processUploadedAudio, ['/tmp/upload/up.bin']],
  ];
  const upload = (url, tags = '') => request(app).post(url).send({ tags });

  test.each(DISK)('%s: 처리기가 파일을 읽지 못하면 처리기의 사유로 400 — 받은 파일을 지우고 문서는 만들지 않는다', async (_name, Model, url, processor) => {
    processor.mockRejectedValue(Object.assign(new Error('내용을 읽지 못했습니다'), { status: 400 }));
    const res = await upload(url);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('내용을 읽지 못했습니다');
    expect(deleteFile.mock.calls).toEqual([[mockFile.path]]);
    expect(stored(Model)).toEqual([]);
  });

  test.each(DISK)('%s: 파일을 처리한 뒤 문서를 만들지 못하면 처리기가 남긴 파일을 모두 지운다', async (_name, Model, url, _processor, files) => {
    Model.prototype.save.mockRejectedValue(new Error('저장 실패'));
    const res = await upload(url, T.mine);
    expect(res.status).toBe(400);
    expect(deleteFile.mock.calls).toEqual(files.map((file) => [file]));
    expect(stored(Model)).toEqual([]);
    expect(counts()).toEqual({});
  });

  test.each(DISK)('%s: 문서를 만든 뒤에 실패하면 파일은 남긴다 — 문서가 가리키는 파일이다', async (_name, Model, url) => {
    Tag.updateMany.mockRejectedValueOnce(new Error('횟수 갱신 실패'));
    const res = await upload(url, T.mine);
    expect(res.status).toBe(400);
    expect(stored(Model)).toHaveLength(1);
    expect(deleteFile).not.toHaveBeenCalled();
  });

  test.each(DISK)('%s: 문서에는 처리기가 준 값만 들어간다 — 파일 경로의 목록은 문서에 넣지 않는다', async (_name, Model, url) => {
    const res = await upload(url);
    expect(res.status).toBe(201);
    const [doc] = stored(Model);
    expect(doc.filename).toBe('up.bin');
    expect(doc.files).toBeUndefined();
    expect(doc.data).toBeUndefined();
  });
});

describe('목록을 읽다 서버 안에서 오류가 나면 — 500 이고, 오류의 문구 대신 일반 문구가 실린다 (#1460)', () => {
  test.each([
    ['올린 영상 목록', UploadedVideo, '/api/images/uploaded-videos'],
    ['올린 오디오 목록', UploadedAudio, '/api/images/uploaded-audios'],
  ])('%s', async (_name, Model, url) => {
    const boom = () => { throw new Error('Cast to ObjectId failed for value "x" (type string) at path "_id" for model "Internal"'); };
    Model.find = jest.fn(boom);
    Model.countDocuments = jest.fn(boom);
    const res = await request(app).get(url);
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'Internal Server Error' });
    expect(JSON.stringify(res.body)).not.toContain('Cast to ObjectId');
  });
});

