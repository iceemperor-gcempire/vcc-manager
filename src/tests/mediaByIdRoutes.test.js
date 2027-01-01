/**
 * id 로 적힌 미디어를 응답에 싣는 길 (#1419) — src/services/mediaById.js 와 그것을 부르는 라우트
 *
 *   프로젝트의 표지               GET /api/projects · /favorites · /:id, POST /api/projects, PUT /api/projects/:id
 *   저장한 프롬프트의 대표 이미지    GET · POST /api/prompt-data, GET · PUT /api/prompt-data/:id, POST /api/prompt-data/:id/use,
 *                                GET /api/projects/:id/prompt-data, GET /api/tags/search
 *   첨부를 id 로 다시 읽기         GET /api/images/attachments
 *   올린 이미지 한 건              GET /api/images/uploaded/:id — 참조 기록에 적힌 작업은 id 그대로 싣는다
 *
 * 고정하는 것:
 *   1. 응답에 실리는 주소는 응답할 때 푼 이미지 문서의 것이다. 문서에 적혀 있던 주소 글은 응답에 실리지 않는다
 *   2. 푸는 범위 — 표지는 걸어 둔 사람(적혀 있지 않으면 프로젝트 주인)의 이미지, 대표 이미지는 그 글을 만든 사람의 이미지,
 *      조회는 요청한 사람이 작업에 첨부할 수 있는 미디어다. 풀리지 않는 것은 싣지 않는다
 *   3. 거는 값 — 요청한 사람 자신의 이미지만 건다 (관리자도 같다). 적는 것은 찾은 이미지의 id 와 종류, 표지는 건 사람까지다
 *
 * 모델은 실물이다. 미디어 여섯 모델의 `findOne` 만 흉내 내어, 받은 조건(`_id` · `userId.$in`)을 이 파일의 문서 모음에 적용한다 —
 * 그 둘이 아닌 칸이 든 조건은 던진다. 프로젝트 · 저장한 프롬프트는 DB 에서 읽은 문서로 만든다 (hydrate): 옛 문서의 주소 글(`url`)은
 * 스키마에 없는 칸으로 문서에 들어 있고, 문서를 글로 바꾸면 그 칸이 나온다 (첫 테스트가 확인한다).
 * **이 파일의 모든 요청은 `ask` 를 지나고, 거기서 옛 주소 글과 건 사람 칸(`setBy`)이 응답에 없는지 센다.**
 *
 * **못 보는 것.** 프로젝트 · 저장한 프롬프트의 조회는 조건을 평가하지 않는다 — 누가 그 문서를 읽고 고칠 수 있는지는 그 길의 테스트가 본다.
 * 저장은 흉내다: 저장하려던 변경(getChanges)이나 새 문서의 값을 적어 둔다. 실제 조회 · 저장과 화면은 알파에서 본다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;
let mockFavoriteProjects = [];

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    requireAuth: (req, res, next) => (req.user ? next() : res.status(401).json({ message: 'Authentication required' })),
  };
});
jest.mock('../utils/projectCounts', () => ({ buildProjectCounts: jest.fn(async () => ({ images: 0 })) }));
jest.mock('../services/favorites', () => ({
  ...jest.requireActual('../services/favorites'),
  listFavorites: jest.fn(async () => ({ items: mockFavoriteProjects })),
  favoriteIdsOf: jest.fn(async () => []),
}));
jest.mock('../utils/fileUpload', () => ({
  upload: { single: () => (req, res, next) => next() },
  processAndSaveImage: jest.fn(), deleteFile: jest.fn(async () => true), validateImageDimensions: jest.fn(),
}));
jest.mock('../utils/videoUpload', () => ({ videoUpload: { single: () => (req, res, next) => next() }, processUploadedVideo: jest.fn() }));
jest.mock('../utils/audioUpload', () => ({ audioUpload: { single: () => (req, res, next) => next() }, processUploadedAudio: jest.fn() }));

const Project = require('../models/Project');
const PromptData = require('../models/PromptData');
const Tag = require('../models/Tag');
const { GENERATED_MEDIA_MODELS, UPLOADED_MEDIA_MODELS } = require('../constants/mediaTypes');
const { BY_NAME } = require('../models/mediaModels');
const { signedResponses } = require('../utils/mediaAddress');
const { LOOKUP_LIMIT, LOOKUP_FIELDS } = require('../services/mediaById');
const { fullDoc, sent, marksIn, keysNamed } = require('./setup/fullDocument');
const { liveFor, liveAddressesIn } = require('./setup/signedAddress');

const MEDIA_MODEL_NAMES = [...UPLOADED_MEDIA_MODELS, ...GENERATED_MEDIA_MODELS];
const oid = () => new mongoose.Types.ObjectId();
const count = (text, needle) => text.split(needle).length - 1;

const owner = { _id: oid(), isAdmin: false, groupIds: [] };
const reader = { _id: oid(), isAdmin: false, groupIds: [] };
const admin = { _id: oid(), isAdmin: true, groupIds: [] };
const PEOPLE = { owner, reader, admin };

// 옛 문서에 적혀 있던 주소 글 — 파일 이름의 머리(LEGACY)로 응답에서 찾는다. 뒤의 것은 서명째 저장돼 있던 글이다
const LEGACY = 'LEGACY-';
const LEGACY_COVER = `/uploads/reference/${LEGACY}cover.png`;
const LEGACY_IMAGE = `/api/files/generated/${LEGACY}image.png?expires=1700000000&sig=00000000`;
const COVER_OWN_ONLY = '표지는 내가 올리거나 만든 이미지로만 정할 수 있습니다';
const IMAGE_OWN_ONLY = '대표 이미지는 내가 올리거나 만든 이미지로만 정할 수 있습니다';

// Mongoose 조회 흉내 — 무엇을 부르든 이어지고, 기다리면 result 를 준다
function queryOf(result) {
  const chain = new Proxy({}, {
    get(_target, name) {
      if (name === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return () => chain;
    },
  });
  return chain;
}

let media;          // 미디어 문서 모음 — 미디어 조회 흉내가 여기서 찾는다
let mediaQueries;   // 미디어 조회가 받은 것 — [모델 이름, 조건]
let saves;          // 저장하려던 것 — 고친 문서는 변경(getChanges), 새 문서는 그 값

/** 미디어 문서 하나를 모음에 넣는다 — 스키마의 모든 칸을 채우고(표식), 주인과 저장 경로를 적는다 */
function mediaOf(modelName, person, file) {
  const Model = BY_NAME[modelName];
  const doc = fullDoc(Model);
  doc.userId = person._id;
  doc.url = `/uploads/${file}`;
  if (Model.schema.path('thumbnailUrl')) doc.thumbnailUrl = `/uploads/${file}.thumb.jpg`;
  media.push(doc);
  return doc;
}
/** 미디어 조회가 물은 소유자 범위 — 같은 것은 한 번. 가리지 않은 조회는 'any' */
const askedOwners = () => [...new Set(mediaQueries.map(([, filter]) => (filter.userId ? filter.userId.$in.join(',') : 'any')))];

const stamps = { createdAt: new Date(86400000), updatedAt: new Date(86400000), __v: 0 };
/** DB 에서 읽은 프로젝트 문서 */
function projectOf(person, coverImage, extra = {}) {
  return Project.hydrate({
    _id: oid(), name: '프로젝트', description: '', tagId: oid(), userId: person._id,
    workboardIds: [], allowedGroupIds: [], scope: 'personal', isPublic: false,
    ...(coverImage ? { coverImage } : {}), ...stamps, ...extra,
  });
}
/** DB 에서 읽은 저장한 프롬프트 문서 */
function promptOf(person, representativeImage, extra = {}) {
  return PromptData.hydrate({
    _id: oid(), name: '저장한 프롬프트', memo: '', prompt: '프롬프트', negativePrompt: '', usageCount: 0, tags: [],
    createdBy: person._id, ...(representativeImage ? { representativeImage } : {}), ...stamps, ...extra,
  });
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  app.use('/api', signedResponses);   // 서버가 /api 에 거는 것과 같다
  /* eslint-disable global-require */
  app.use('/api/projects', require('../routes/projects'));
  app.use('/api/prompt-data', require('../routes/promptData'));
  app.use('/api/tags', require('../routes/tags'));
  app.use('/api/images', require('../routes/images'));
  /* eslint-enable global-require */
  return app;
}

let app;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  mockCurrentUser = owner;
  mockFavoriteProjects = [];
  media = [];
  mediaQueries = [];
  saves = [];
  for (const name of MEDIA_MODEL_NAMES) {
    jest.spyOn(BY_NAME[name], 'findOne').mockImplementation(async (filter) => {
      const others = Object.keys(filter).filter((key) => key !== '_id' && key !== 'userId');
      if (others.length > 0 || typeof filter._id !== 'string') throw new Error(`미디어 조회 흉내가 모르는 조건이다: ${Object.keys(filter)}`);
      mediaQueries.push([name, filter]);
      const owners = filter.userId === undefined ? null : filter.userId.$in.map(String);
      return media.find((doc) => doc.constructor.modelName === name
        && String(doc._id) === filter._id
        && (owners === null || owners.includes(String(doc.userId)))) || null;
    });
  }
  for (const Model of [Project, PromptData]) {
    jest.spyOn(Model.prototype, 'save').mockImplementation(async function save() {
      saves.push(sent(this.isNew ? this.toObject() : this.getChanges()));
      return this;
    });
    jest.spyOn(Model.prototype, 'populate').mockImplementation(async function populate() { return this; });
  }
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/**
 * 요청을 보내고, 어느 응답에도 실리지 않는 것을 센 뒤 응답을 돌려준다 — 이 파일의 모든 요청이 여기를 지난다.
 *   - 옛 문서에 적혀 있던 주소 글 (파일 이름의 머리로 찾는다 — 저장 경로로도, 서명 주소로도 실리지 않는다)
 *   - 표지를 건 사람 칸
 */
async function ask(method, url, body) {
  const pending = request(app)[method](url);
  const res = await (body === undefined ? pending : pending.send(body));
  const text = JSON.stringify(res.body);
  expect({ url, legacy: count(text, LEGACY), setBy: keysNamed(res.body, ['setBy']) }).toEqual({ url, legacy: 0, setBy: [] });
  return res;
}

/** 응답에 실린 "건 이미지" 값이 그 문서의 것인가 — 칸은 셋이고, 주소는 그 문서의 저장 경로에 대한 서명 주소다 */
function expectPin(pin, doc, imageType) {
  expect(Object.keys(pin).sort()).toEqual(['imageId', 'imageType', 'url']);
  expect({ imageId: pin.imageId, imageType: pin.imageType }).toEqual({ imageId: String(doc._id), imageType });
  expect(liveFor(pin.url, doc.url)).toBe(true);
}

describe('견본 — 옛 문서에는 주소 글이 들어 있다', () => {
  test('문서를 글로 바꾸면 적혀 있던 주소 글이 나온다 (응답에서 빠지는 것은 싣는 함수가 하는 일이다)', () => {
    const image = mediaOf('UploadedImage', owner, 'reference/own.png');
    const project = projectOf(owner, { url: LEGACY_COVER, imageId: image._id, imageType: 'uploaded' });
    const prompt = promptOf(owner, { url: LEGACY_IMAGE, imageId: image._id, imageType: 'UploadedImage' });
    expect(JSON.stringify(project)).toContain(LEGACY_COVER);
    expect(JSON.stringify(prompt)).toContain(LEGACY_IMAGE);
    expect(project.toJSON().coverImage.url).toBe(LEGACY_COVER);
  });
});

describe('프로젝트의 표지 — 읽을 때마다 걸어 둔 사람의 이미지로 푼다', () => {
  let ownUploaded;
  let ownGenerated;
  let readersOwn;
  let adminsOwn;
  beforeEach(() => {
    ownUploaded = mediaOf('UploadedImage', owner, 'reference/owner-uploaded.png');
    ownGenerated = mediaOf('GeneratedImage', owner, 'generated/owner-made.png');
    readersOwn = mediaOf('UploadedImage', reader, 'reference/reader-own.png');
    adminsOwn = mediaOf('UploadedImage', admin, 'reference/admin-own.png');
  });

  // [이름, 저장된 표지, 실리는 것(이미지 문서 · 종류) 또는 null, 조회가 물은 소유자]
  const ROWS = [
    ['건 사람이 적히지 않은 옛 표지 · 프로젝트 주인의 이미지 → 싣는다',
      () => ({ url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded' }), () => [ownUploaded, 'uploaded'], () => owner],
    ['건 사람이 적히지 않은 옛 표지 · 주인이 만든 이미지 → 싣는다 (종류는 찾은 문서의 것이다 — 적힌 종류가 달라도)',
      () => ({ url: LEGACY_COVER, imageId: ownGenerated._id, imageType: 'uploaded' }), () => [ownGenerated, 'generated'], () => owner],
    ['건 사람이 적히지 않은 옛 표지 · 다른 사람의 이미지 → 싣지 않는다',
      () => ({ url: LEGACY_COVER, imageId: readersOwn._id, imageType: 'uploaded' }), () => null, () => owner],
    ['건 사람이 적히지 않은 옛 표지 · 관리자의 이미지 → 싣지 않는다',
      () => ({ url: LEGACY_COVER, imageId: adminsOwn._id, imageType: 'uploaded' }), () => null, () => owner],
    ['관리자가 건 표지 · 관리자의 이미지 → 싣는다',
      () => ({ imageId: adminsOwn._id, imageType: 'uploaded', setBy: admin._id }), () => [adminsOwn, 'uploaded'], () => admin],
    ['관리자가 건 표지 · 프로젝트 주인의 이미지 → 싣지 않는다',
      () => ({ url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded', setBy: admin._id }), () => null, () => admin],
    ['주인이 건 표지 · 주인의 이미지 → 싣는다',
      () => ({ imageId: ownUploaded._id, imageType: 'uploaded', setBy: owner._id }), () => [ownUploaded, 'uploaded'], () => owner],
    ['없는 이미지 → 싣지 않는다',
      () => ({ url: LEGACY_COVER, imageId: oid(), imageType: 'generated' }), () => null, () => owner],
  ];

  test.each(ROWS)('%s — 읽는 사람이 주인이든 다른 사람이든 관리자든 같다', async (_name, storedOf, shownOf, askedOf) => {
    const project = projectOf(owner, storedOf());
    jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
    const shown = shownOf();
    for (const person of Object.values(PEOPLE)) {
      mockCurrentUser = person;
      mediaQueries = [];
      const res = await ask('get', `/api/projects/${project._id}`);
      expect(res.status).toBe(200);
      if (shown) {
        expectPin(res.body.data.project.coverImage, ...shown);
        expect(liveAddressesIn(res.body)).toEqual({ 'data.project.coverImage.url': shown[0].url });
      } else {
        expect(res.body.data.project).not.toHaveProperty('coverImage');
        expect(liveAddressesIn(res.body)).toEqual({});
      }
      // 푸는 범위는 건 사람 한 사람이다 — 읽는 사람이 관리자여도 넓어지지 않는다
      expect(askedOwners()).toEqual([String(askedOf()._id)]);
    }
  });

  test('이미지의 id 가 적히지 않은 옛 표지 · 표지가 없는 프로젝트 → 싣지 않고, 미디어를 찾지도 않는다', async () => {
    for (const stored of [{ url: LEGACY_COVER }, { url: LEGACY_COVER, imageType: 'uploaded' }, undefined]) {
      const project = projectOf(owner, stored);
      jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
      const res = await ask('get', `/api/projects/${project._id}`);
      expect(res.status).toBe(200);
      expect(res.body.data.project).not.toHaveProperty('coverImage');
    }
    expect(mediaQueries).toEqual([]);
  });

  test('표지 밖의 칸은 문서 그대로 실린다', async () => {
    const project = projectOf(owner, { url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded' }, { description: '설명' });
    jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
    const res = await ask('get', `/api/projects/${project._id}`);
    const { coverImage: _stored, ...rest } = sent(project.toJSON());
    const { coverImage: _shown, counts, isFavorite, ...sentRest } = res.body.data.project;
    expect(sentRest).toEqual(rest);
    expect({ counts, isFavorite }).toEqual({ counts: { images: 0 }, isFavorite: false });
  });

  describe('프로젝트를 싣는 응답 다섯 — 모두 같은 함수를 지난다', () => {
    let project;
    beforeEach(() => {
      project = projectOf(owner, { url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded' });
      jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
      jest.spyOn(Project, 'find').mockImplementation(() => queryOf([project, projectOf(owner)]));
      mockFavoriteProjects = [project];
      mockCurrentUser = reader;
    });

    test('GET /api/projects — 목록', async () => {
      const res = await ask('get', '/api/projects');
      expect(res.status).toBe(200);
      expectPin(res.body.data.projects[0].coverImage, ownUploaded, 'uploaded');
      expect(res.body.data.projects[1]).not.toHaveProperty('coverImage');
      expect(liveAddressesIn(res.body)).toEqual({ 'data.projects[0].coverImage.url': ownUploaded.url });
    });

    test('GET /api/projects/favorites — 즐겨찾기', async () => {
      const res = await ask('get', '/api/projects/favorites');
      expect(res.status).toBe(200);
      expectPin(res.body.data.projects[0].coverImage, ownUploaded, 'uploaded');
      expect(liveAddressesIn(res.body)).toEqual({ 'data.projects[0].coverImage.url': ownUploaded.url });
    });

    // 목록은 프로젝트마다 표지 · 접근 구분 · 개수를 따로 구해 한 건으로 묶는다 — 다른 프로젝트의 것과 섞이지 않는다
    describe('여러 건의 목록 — 프로젝트마다 제 표지 · 접근 구분 · 개수가 실린다', () => {
      // eslint-disable-next-line global-require
      const { buildProjectCounts } = require('../utils/projectCounts');
      let list;
      beforeEach(() => {
        const mine = projectOf(reader, { imageId: readersOwn._id, imageType: 'uploaded', setBy: reader._id }, { name: '내 것' });
        const open = projectOf(owner, null, { name: '공개', isPublic: true });
        list = [project, mine, open];
        // 개수는 그 프로젝트의 태그로 센다 — 태그마다 다른 수를 돌려준다
        buildProjectCounts.mockImplementation(async (_userId, tagId) => ({ images: 10 + list.findIndex((one) => String(one.tagId) === String(tagId)) }));
      });
      afterEach(() => buildProjectCounts.mockImplementation(async () => ({ images: 0 })));
      const rowsOf = (res) => res.body.data.projects.map((one) => [one.name, one.access, one.counts, one.coverImage ? one.coverImage.imageId : null]);

      test('GET /api/projects', async () => {
        jest.spyOn(Project, 'find').mockImplementation(() => queryOf(list));
        const res = await ask('get', '/api/projects');
        expect(res.status).toBe(200);
        expect(rowsOf(res)).toEqual([
          ['프로젝트', 'shared', { images: 10 }, String(ownUploaded._id)],
          ['내 것', 'owner', { images: 11 }, String(readersOwn._id)],
          ['공개', 'public', { images: 12 }, null],
        ]);
        expect(liveAddressesIn(res.body)).toEqual({
          'data.projects[0].coverImage.url': ownUploaded.url, 'data.projects[1].coverImage.url': readersOwn.url,
        });
      });

      test('GET /api/projects/favorites', async () => {
        mockFavoriteProjects = [list[2], list[1], list[0]];
        const res = await ask('get', '/api/projects/favorites');
        expect(res.status).toBe(200);
        expect(rowsOf(res)).toEqual([
          ['공개', undefined, { images: 12 }, null],
          ['내 것', undefined, { images: 11 }, String(readersOwn._id)],
          ['프로젝트', undefined, { images: 10 }, String(ownUploaded._id)],
        ]);
      });
    });

    test('GET /api/projects/:id — 상세', async () => {
      const res = await ask('get', `/api/projects/${project._id}`);
      expect(res.status).toBe(200);
      expectPin(res.body.data.project.coverImage, ownUploaded, 'uploaded');
    });

    test('PUT /api/projects/:id — 고친 뒤의 응답 (표지를 보내지 않은 수정)', async () => {
      mockCurrentUser = owner;
      const res = await ask('put', `/api/projects/${project._id}`, { name: '새 이름' });
      expect(res.status).toBe(200);
      expect(res.body.data.project.name).toBe('새 이름');
      expectPin(res.body.data.project.coverImage, ownUploaded, 'uploaded');
      expect(saves).toEqual([{ $set: { name: '새 이름' } }]);
    });

    test('POST /api/projects — 만든 뒤의 응답. 만들 때 보낸 표지 값은 읽지 않는다', async () => {
      mockCurrentUser = owner;
      jest.spyOn(Tag, 'findOne').mockImplementation(() => queryOf(null));
      jest.spyOn(Tag.prototype, 'save').mockImplementation(async function save() { return this; });
      const res = await ask('post', '/api/projects', {
        name: '새 프로젝트', tagName: 'new-project-tag', coverImage: { imageId: String(ownUploaded._id), imageType: 'uploaded', url: LEGACY_COVER },
      });
      expect(res.status).toBe(201);
      expect(res.body.data.project).not.toHaveProperty('coverImage');
      expect(saves).toHaveLength(1);
      expect(saves[0]).not.toHaveProperty('coverImage');
      expect(res.body.data.project).toEqual(saves[0]);
      expect(mediaQueries).toEqual([]);
    });
  });
});

describe('PUT /api/projects/:id — 표지로 걸 수 있는 것은 요청한 사람 자신의 이미지다', () => {
  let ownUploaded;
  let ownGenerated;
  let readersOwn;
  let adminsOwn;
  let project;
  const put = (body) => ask('put', `/api/projects/${project._id}`, body);
  beforeEach(() => {
    ownUploaded = mediaOf('UploadedImage', owner, 'reference/owner-uploaded.png');
    ownGenerated = mediaOf('GeneratedImage', owner, 'generated/owner-made.png');
    readersOwn = mediaOf('UploadedImage', reader, 'reference/reader-own.png');
    adminsOwn = mediaOf('GeneratedImage', admin, 'generated/admin-made.png');
    project = projectOf(owner);
    jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
  });

  test('내가 올린 이미지 — 찾은 이미지의 id · 종류와 건 사람을 적는다. 요청의 주소 · 종류 글은 읽지 않는다', async () => {
    const res = await put({ coverImage: { imageId: String(ownUploaded._id), imageType: 'generated', url: `/uploads/reference/${LEGACY}sent.png` } });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $set: { coverImage: { imageId: String(ownUploaded._id), imageType: 'uploaded', setBy: String(owner._id) } } }]);
    expectPin(res.body.data.project.coverImage, ownUploaded, 'uploaded');
    expect(liveAddressesIn(res.body)).toEqual({ 'data.project.coverImage.url': ownUploaded.url });
  });

  test('내가 만든 이미지 — 종류는 찾은 문서가 정한다. id 의 대소문자는 가리지 않는다', async () => {
    const res = await put({ coverImage: { imageId: String(ownGenerated._id).toUpperCase() } });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $set: { coverImage: { imageId: String(ownGenerated._id), imageType: 'generated', setBy: String(owner._id) } } }]);
    expectPin(res.body.data.project.coverImage, ownGenerated, 'generated');
  });

  test('다른 사람의 이미지 · 없는 이미지 — 같은 답으로 받지 않고, 저장하지 않는다', async () => {
    for (const imageId of [readersOwn._id, adminsOwn._id, oid()]) {
      const res = await put({ name: '바꾸려던 이름', coverImage: { imageId: String(imageId), imageType: 'uploaded' } });
      expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { success: false, message: COVER_OWN_ONLY } });
    }
    expect(saves).toEqual([]);
    expect(askedOwners()).toEqual([String(owner._id)]);
  });

  test.each([
    ['빈 객체', {}],
    ['id 가 글이 아니다 — 수', { imageId: 7 }],
    ['id 가 글이 아니다 — 객체', { imageId: { $ne: null } }],
    ['id 가 글이 아니다 — 목록', { imageId: ['a'] }],
    ['id 꼴이 아닌 글', { imageId: 'not-an-id' }],
    ['주소만 보냈다', { url: '/uploads/reference/sent.png' }],
  ])('꼴이 틀린 값 (%s) — 같은 답으로 받지 않고, 미디어를 찾지 않고, 저장하지 않는다', async (_name, coverImage) => {
    const res = await put({ coverImage });
    expect({ status: res.status, body: res.body }).toEqual({ status: 400, body: { success: false, message: COVER_OWN_ONLY } });
    expect({ mediaQueries, saves }).toEqual({ mediaQueries: [], saves: [] });
  });

  test.each([['글', 'text'], ['수', 5], ['목록', [{ imageId: 'a' }]], ['참', true]])('객체가 아닌 값 (%s) — 요청 검사에서 400, 저장하지 않는다', async (_name, coverImage) => {
    const res = await put({ coverImage });
    expect(res.status).toBe(400);
    expect({ mediaQueries, saves }).toEqual({ mediaQueries: [], saves: [] });
  });

  test('관리자가 남의 프로젝트에 — 관리자 자신의 이미지는 걸리고(건 사람은 관리자), 프로젝트 주인의 이미지는 걸리지 않는다', async () => {
    mockCurrentUser = admin;
    const refused = await put({ coverImage: { imageId: String(ownUploaded._id) } });
    expect({ status: refused.status, message: refused.body.message }).toEqual({ status: 400, message: COVER_OWN_ONLY });
    expect(saves).toEqual([]);

    const res = await put({ coverImage: { imageId: String(adminsOwn._id) } });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $set: { coverImage: { imageId: String(adminsOwn._id), imageType: 'generated', setBy: String(admin._id) } } }]);
    expectPin(res.body.data.project.coverImage, adminsOwn, 'generated');
  });

  describe('지금 걸린 것과 같은 id 를 다시 보낸 요청 — 걸린 값을 그대로 둔다', () => {
    test('주인이 건 표지를 관리자가 다시 보내며 이름을 고친다 — 표지는 건드리지 않는다', async () => {
      project = projectOf(owner, { imageId: ownUploaded._id, imageType: 'uploaded', setBy: owner._id });
      mockCurrentUser = admin;
      const res = await put({ name: '관리자가 고친 이름', coverImage: { imageId: String(ownUploaded._id), imageType: 'uploaded', url: '/uploads/reference/sent.png' } });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $set: { name: '관리자가 고친 이름' } }]);
      expectPin(res.body.data.project.coverImage, ownUploaded, 'uploaded');
    });

    test('걸린 이미지가 지워진 뒤에도 다른 수정이 된다 — 표지는 그대로 두고, 응답에는 싣지 않는다', async () => {
      const gone = oid();
      project = projectOf(owner, { url: LEGACY_COVER, imageId: gone, imageType: 'uploaded' });
      const res = await put({ description: '새 설명', coverImage: { imageId: String(gone) } });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $set: { description: '새 설명' } }]);
      expect(res.body.data.project).not.toHaveProperty('coverImage');
    });
  });

  test('null — 표지를 뗀다', async () => {
    project = projectOf(owner, { url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded' });
    const res = await put({ coverImage: null });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $unset: { coverImage: 1 } }]);
    expect(res.body.data.project).not.toHaveProperty('coverImage');
    expect(mediaQueries).toEqual([]);
  });

  test('보내지 않았다 — 표지를 건드리지 않는다', async () => {
    project = projectOf(owner, { imageId: ownUploaded._id, imageType: 'uploaded', setBy: owner._id });
    const res = await put({ description: '설명만' });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $set: { description: '설명만' } }]);
    expectPin(res.body.data.project.coverImage, ownUploaded, 'uploaded');
  });

  test('다른 이미지로 바꾼다 — 옛 표지 값은 통째로 새 값으로 바뀐다', async () => {
    project = projectOf(owner, { url: LEGACY_COVER, imageId: ownUploaded._id, imageType: 'uploaded' });
    const res = await put({ coverImage: { imageId: String(ownGenerated._id) } });
    expect(res.status).toBe(200);
    expect(saves).toEqual([{ $set: { coverImage: { imageId: String(ownGenerated._id), imageType: 'generated', setBy: String(owner._id) } } }]);
    expect(sent(project.toObject().coverImage)).toEqual({ imageId: String(ownGenerated._id), imageType: 'generated', setBy: String(owner._id) });
    expectPin(res.body.data.project.coverImage, ownGenerated, 'generated');
  });
});

describe('저장한 프롬프트의 대표 이미지 — 읽을 때마다 만든 사람의 이미지로 푼다', () => {
  let ownUploaded;
  let ownGenerated;
  let readersOwn;
  beforeEach(() => {
    ownUploaded = mediaOf('UploadedImage', owner, 'reference/owner-uploaded.png');
    ownGenerated = mediaOf('GeneratedImage', owner, 'generated/owner-made.png');
    readersOwn = mediaOf('GeneratedImage', reader, 'generated/reader-made.png');
  });

  test.each([
    ['내가 만든 이미지 → 싣는다', () => ({ url: LEGACY_IMAGE, imageId: ownGenerated._id, imageType: 'GeneratedImage' }), () => [ownGenerated, 'GeneratedImage']],
    ['내가 올린 이미지 → 싣는다 (종류는 찾은 문서의 것이다 — 적힌 종류가 달라도)', () => ({ url: LEGACY_IMAGE, imageId: ownUploaded._id, imageType: 'GeneratedImage' }), () => [ownUploaded, 'UploadedImage']],
    ['다른 사람의 이미지 → 싣지 않는다', () => ({ url: LEGACY_IMAGE, imageId: readersOwn._id, imageType: 'GeneratedImage' }), () => null],
    ['없는 이미지 → 싣지 않는다', () => ({ url: LEGACY_IMAGE, imageId: oid(), imageType: 'GeneratedImage' }), () => null],
    ['이미지의 id 가 적히지 않은 옛 값 → 싣지 않는다', () => ({ url: LEGACY_IMAGE }), () => null],
    ['대표 이미지가 없다 → 싣지 않는다', () => undefined, () => null],
  ])('%s', async (_name, storedOf, shownOf) => {
    const prompt = promptOf(owner, storedOf());
    jest.spyOn(PromptData, 'findOne').mockImplementation(() => queryOf(prompt));
    const res = await ask('get', `/api/prompt-data/${prompt._id}`);
    expect(res.status).toBe(200);
    const shown = shownOf();
    if (shown) {
      expectPin(res.body.data.promptData.representativeImage, ...shown);
      expect(liveAddressesIn(res.body)).toEqual({ 'data.promptData.representativeImage.url': shown[0].url });
    } else {
      expect(res.body.data.promptData).not.toHaveProperty('representativeImage');
      expect(liveAddressesIn(res.body)).toEqual({});
    }
    const { representativeImage: _stored, ...rest } = sent(prompt.toJSON());
    const { representativeImage: _shown, ...sentRest } = res.body.data.promptData;
    expect(sentRest).toEqual(rest);
    // 푸는 범위는 그 글을 만든 사람(요청한 사람) 한 사람이다
    expect(askedOwners().every((asked) => asked === String(owner._id))).toBe(true);
  });

  test('관리자가 만든 글에 남의 이미지가 적혀 있어도 싣지 않는다 — 관리자의 범위도 자기 이미지다', async () => {
    mockCurrentUser = admin;
    const prompt = promptOf(admin, { url: LEGACY_IMAGE, imageId: ownGenerated._id, imageType: 'GeneratedImage' });
    jest.spyOn(PromptData, 'findOne').mockImplementation(() => queryOf(prompt));
    const res = await ask('get', `/api/prompt-data/${prompt._id}`);
    expect(res.status).toBe(200);
    expect(res.body.data.promptData).not.toHaveProperty('representativeImage');
    expect(askedOwners()).toEqual([String(admin._id)]);
  });

  describe('저장한 프롬프트를 싣는 응답 일곱 — 모두 같은 함수를 지난다', () => {
    let prompt;
    let plain;
    beforeEach(() => {
      prompt = promptOf(owner, { url: LEGACY_IMAGE, imageId: ownGenerated._id, imageType: 'GeneratedImage' });
      plain = promptOf(owner);
      jest.spyOn(PromptData, 'findOne').mockImplementation(() => queryOf(prompt));
      jest.spyOn(PromptData, 'find').mockImplementation(() => queryOf([prompt, plain]));
      jest.spyOn(PromptData, 'countDocuments').mockResolvedValue(2);
    });

    test('GET /api/prompt-data — 목록', async () => {
      const res = await ask('get', '/api/prompt-data');
      expect(res.status).toBe(200);
      expectPin(res.body.data.promptDataList[0].representativeImage, ownGenerated, 'GeneratedImage');
      expect(res.body.data.promptDataList[1]).not.toHaveProperty('representativeImage');
      expect(liveAddressesIn(res.body)).toEqual({ 'data.promptDataList[0].representativeImage.url': ownGenerated.url });
    });

    test('GET /api/prompt-data/:id — 한 건', async () => {
      const res = await ask('get', `/api/prompt-data/${prompt._id}`);
      expectPin(res.body.data.promptData.representativeImage, ownGenerated, 'GeneratedImage');
    });

    test('PUT /api/prompt-data/:id — 고친 뒤의 응답 (대표 이미지를 보내지 않은 수정)', async () => {
      const res = await ask('put', `/api/prompt-data/${prompt._id}`, { memo: '새 메모' });
      expect(res.status).toBe(200);
      expectPin(res.body.data.promptData.representativeImage, ownGenerated, 'GeneratedImage');
      expect(saves).toEqual([{ $set: { memo: '새 메모' } }]);
    });

    test('POST /api/prompt-data/:id/use — 쓴 횟수를 올린 뒤의 응답', async () => {
      const res = await ask('post', `/api/prompt-data/${prompt._id}/use`);
      expect(res.status).toBe(200);
      expect(res.body.data.promptData.usageCount).toBe(1);
      expectPin(res.body.data.promptData.representativeImage, ownGenerated, 'GeneratedImage');
    });

    test('POST /api/prompt-data — 만든 뒤의 응답', async () => {
      const res = await ask('post', '/api/prompt-data', { name: '새 글', prompt: '프롬프트', representativeImage: { imageId: String(ownUploaded._id) } });
      expect(res.status).toBe(201);
      expectPin(res.body.data.promptData.representativeImage, ownUploaded, 'UploadedImage');
      expect(liveAddressesIn(res.body)).toEqual({ 'data.promptData.representativeImage.url': ownUploaded.url });
    });

    test('GET /api/projects/:id/prompt-data — 프로젝트의 저장한 프롬프트', async () => {
      const project = projectOf(owner);
      jest.spyOn(Project, 'findOne').mockImplementation(() => queryOf(project));
      const res = await ask('get', `/api/projects/${project._id}/prompt-data`);
      expect(res.status).toBe(200);
      expectPin(res.body.data.promptDataList[0].representativeImage, ownGenerated, 'GeneratedImage');
      expect(res.body.data.promptDataList[1]).not.toHaveProperty('representativeImage');
      expect(liveAddressesIn(res.body)).toEqual({ 'data.promptDataList[0].representativeImage.url': ownGenerated.url });
    });

    test('GET /api/tags/search — 태그로 찾은 것. 함께 실리는 이미지 문서의 주소는 그 문서의 것이다', async () => {
      jest.spyOn(BY_NAME.GeneratedImage, 'find').mockImplementation(() => queryOf([ownGenerated]));
      jest.spyOn(BY_NAME.UploadedImage, 'find').mockImplementation(() => queryOf([ownUploaded]));
      const res = await ask('get', `/api/tags/search?tags=${oid()}`);
      expect(res.status).toBe(200);
      expectPin(res.body.results.promptData[0].representativeImage, ownGenerated, 'GeneratedImage');
      expect(res.body.results.promptData[1]).not.toHaveProperty('representativeImage');
      expect(liveAddressesIn(res.body)).toEqual({
        'results.promptData[0].representativeImage.url': ownGenerated.url,
        'results.generatedImages[0].url': ownGenerated.url,
        'results.uploadedImages[0].url': ownUploaded.url,
      });
    });
  });
});

describe('POST · PUT /api/prompt-data — 대표 이미지로 걸 수 있는 것은 요청한 사람 자신의 이미지다', () => {
  let ownUploaded;
  let ownGenerated;
  let readersOwn;
  beforeEach(() => {
    ownUploaded = mediaOf('UploadedImage', owner, 'reference/owner-uploaded.png');
    ownGenerated = mediaOf('GeneratedImage', owner, 'generated/owner-made.png');
    readersOwn = mediaOf('GeneratedImage', reader, 'generated/reader-made.png');
  });
  const post = (representativeImage) => ask('post', '/api/prompt-data', { name: '새 글', prompt: '프롬프트', ...(representativeImage === undefined ? {} : { representativeImage }) });

  test('만들 때 — 찾은 이미지의 id 와 종류만 적는다. 요청의 주소 · 종류 글은 읽지 않는다', async () => {
    const res = await post({ imageId: String(ownGenerated._id), imageType: 'UploadedImage', url: `/uploads/generated/${LEGACY}sent.png` });
    expect(res.status).toBe(201);
    expect(saves).toHaveLength(1);
    expect(saves[0].representativeImage).toEqual({ imageId: String(ownGenerated._id), imageType: 'GeneratedImage' });
    expectPin(res.body.data.promptData.representativeImage, ownGenerated, 'GeneratedImage');
  });

  test('만들 때 — 보내지 않았거나 null 이면 대표 이미지 없이 만든다', async () => {
    for (const sentValue of [undefined, null]) {
      const res = await post(sentValue);
      expect(res.status).toBe(201);
      expect(res.body.data.promptData).not.toHaveProperty('representativeImage');
    }
    expect(saves).toHaveLength(2);
    for (const saved of saves) expect(saved).not.toHaveProperty('representativeImage');
    expect(mediaQueries).toEqual([]);
  });

  test('만들 때 — 다른 사람의 이미지 · 없는 이미지 · 꼴이 틀린 값은 같은 답으로 받지 않고, 만들지 않는다', async () => {
    const refusedValues = [
      { imageId: String(readersOwn._id), imageType: 'GeneratedImage' }, { imageId: String(oid()) },
      {}, { imageId: 7 }, { imageId: { $ne: null } }, { imageId: 'not-an-id' }, { url: '/uploads/generated/sent.png' }, 'text', 5, [{ imageId: 'a' }], true,
    ];
    for (const sentValue of refusedValues) {
      const res = await post(sentValue);
      expect({ sentValue, status: res.status, body: res.body }).toEqual({ sentValue, status: 400, body: { success: false, message: IMAGE_OWN_ONLY } });
    }
    expect(saves).toEqual([]);
    // 미디어를 찾은 것은 id 꼴이 맞는 둘뿐이고, 요청한 사람의 범위로 찾았다
    expect(new Set(mediaQueries.map(([, filter]) => filter._id)).size).toBe(2);
    expect(askedOwners()).toEqual([String(owner._id)]);
  });

  test('관리자도 자기 이미지만 건다', async () => {
    mockCurrentUser = admin;
    const res = await post({ imageId: String(ownGenerated._id) });
    expect({ status: res.status, message: res.body.message }).toEqual({ status: 400, message: IMAGE_OWN_ONLY });
    expect(saves).toEqual([]);
    expect(askedOwners()).toEqual([String(admin._id)]);
  });

  describe('고칠 때', () => {
    let prompt;
    const put = (body) => ask('put', `/api/prompt-data/${prompt._id}`, body);
    beforeEach(() => {
      prompt = promptOf(owner, { url: LEGACY_IMAGE, imageId: ownGenerated._id, imageType: 'GeneratedImage' });
      jest.spyOn(PromptData, 'findOne').mockImplementation(() => queryOf(prompt));
    });

    test('내 다른 이미지로 바꾼다 — 옛 값은 통째로 새 값으로 바뀐다', async () => {
      const res = await put({ representativeImage: { imageId: String(ownUploaded._id), imageType: 'GeneratedImage', url: LEGACY_IMAGE } });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $set: { representativeImage: { imageId: String(ownUploaded._id), imageType: 'UploadedImage' } } }]);
      expectPin(res.body.data.promptData.representativeImage, ownUploaded, 'UploadedImage');
    });

    test('다른 사람의 이미지 · 없는 이미지 · 꼴이 틀린 값 — 같은 답으로 받지 않고, 저장하지 않는다', async () => {
      for (const sentValue of [{ imageId: String(readersOwn._id) }, { imageId: String(oid()) }, {}, { imageId: 'not-an-id' }, 'text', 5]) {
        const res = await put({ memo: '바꾸려던 메모', representativeImage: sentValue });
        expect({ sentValue, status: res.status, body: res.body }).toEqual({ sentValue, status: 400, body: { success: false, message: IMAGE_OWN_ONLY } });
      }
      expect(saves).toEqual([]);
    });

    test('지금 걸린 것과 같은 id 를 다시 보낸다 — 걸린 값을 그대로 둔다 (걸린 이미지가 지워진 뒤에도 다른 수정이 된다)', async () => {
      const gone = oid();
      prompt = promptOf(owner, { url: LEGACY_IMAGE, imageId: gone, imageType: 'GeneratedImage' });
      const res = await put({ memo: '새 메모', representativeImage: { imageId: String(gone), imageType: 'GeneratedImage', url: '/uploads/generated/sent.png' } });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $set: { memo: '새 메모' } }]);
      expect(res.body.data.promptData).not.toHaveProperty('representativeImage');
    });

    test('null — 대표 이미지를 뗀다', async () => {
      const res = await put({ representativeImage: null });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $unset: { representativeImage: 1 } }]);
      expect(res.body.data.promptData).not.toHaveProperty('representativeImage');
    });

    test('보내지 않았다 — 건드리지 않는다', async () => {
      const res = await put({ name: '새 이름' });
      expect(res.status).toBe(200);
      expect(saves).toEqual([{ $set: { name: '새 이름' } }]);
      expectPin(res.body.data.promptData.representativeImage, ownGenerated, 'GeneratedImage');
    });
  });
});

describe('GET /api/images/attachments — 첨부를 id 로 다시 읽는다', () => {
  const lookup = (type, ids) => ask('get', `/api/images/attachments?type=${type}&ids=${[].concat(ids).map(String).join(',')}`);
  const ids = (items) => items.map((item) => item._id);

  test('내 이미지 — 올린 것과 만든 것을, 청한 순서로. 싣는 칸은 이름으로 적힌 것뿐이고 주소는 서명 주소다', async () => {
    const uploaded = mediaOf('UploadedImage', owner, 'reference/own-uploaded.png');
    const generated = mediaOf('GeneratedImage', owner, 'generated/own-made.png');
    const res = await lookup('image', [generated._id, uploaded._id]);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.type).toBe('image');
    expect(ids(res.body.data.items)).toEqual([String(generated._id), String(uploaded._id)]);
    for (const [index, doc] of [generated, uploaded].entries()) {
      const item = res.body.data.items[index];
      const { url, ...rest } = item;
      expect(liveFor(url, doc.url)).toBe(true);
      // 주소 밖의 칸은 문서에 든 값 그대로다
      const whole = sent(doc.toJSON());
      expect(rest).toEqual({ _id: whole._id, originalName: whole.originalName, mimeType: whole.mimeType, metadata: whole.metadata });
    }
    // 문서의 다른 칸(파일 경로 · 생성 값 · 태그 등)의 표식은 응답에 없다
    const allowed = /^(UploadedImage|GeneratedImage):(originalName|mimeType|metadata\.[A-Za-z]+)$/;
    expect(marksIn(res.body).filter((found) => !allowed.test(found))).toEqual([]);
    expect(liveAddressesIn(res.body)).toEqual({ 'data.items[0].url': generated.url, 'data.items[1].url': uploaded.url });
    expect(askedOwners()).toEqual([String(owner._id)]);
  });

  test.each([
    ['video', 'UploadedVideo', 'GeneratedVideo', 'videos/own'],
    ['audio', 'UploadedAudio', 'GeneratedAudio', 'audios/own'],
  ])('%s — 올린 것과 만든 것. 싣는 칸의 이름은 정해 둔 목록 안이다', async (type, uploadedName, generatedName, file) => {
    const uploaded = mediaOf(uploadedName, owner, `${file}-uploaded.bin`);
    const generated = mediaOf(generatedName, owner, `${file}-made.bin`);
    const res = await lookup(type, [uploaded._id, generated._id]);
    expect(res.status).toBe(200);
    expect(ids(res.body.data.items)).toEqual([String(uploaded._id), String(generated._id)]);
    const live = {};
    for (const [index, doc] of [uploaded, generated].entries()) {
      const item = res.body.data.items[index];
      expect(Object.keys(item).filter((name) => !LOOKUP_FIELDS.includes(name))).toEqual([]);
      expect(liveFor(item.url, doc.url)).toBe(true);
      live[`data.items[${index}].url`] = doc.url;
      if (doc.thumbnailUrl) {
        expect(liveFor(item.thumbnailUrl, doc.thumbnailUrl)).toBe(true);
        live[`data.items[${index}].thumbnailUrl`] = doc.thumbnailUrl;
      }
      expect(item.metadata).toEqual(sent(doc.toJSON()).metadata);
    }
    expect(liveAddressesIn(res.body)).toEqual(live);
  });

  test('다른 사람의 미디어 · 없는 id 는 빠진다 — 둘의 답이 같다', async () => {
    const mine = mediaOf('UploadedImage', owner, 'reference/own.png');
    const theirs = mediaOf('UploadedImage', reader, 'reference/theirs.png');
    const theirsMade = mediaOf('GeneratedImage', admin, 'generated/admins.png');
    const res = await lookup('image', [theirs._id, mine._id, oid(), theirsMade._id]);
    expect(res.status).toBe(200);
    expect(ids(res.body.data.items)).toEqual([String(mine._id)]);
    expect(liveAddressesIn(res.body)).toEqual({ 'data.items[0].url': mine.url });

    const none = await lookup('image', [theirs._id, oid()]);
    expect(none.body).toEqual({ success: true, data: { type: 'image', items: [] } });
    expect(askedOwners()).toEqual([String(owner._id)]);
  });

  test('종류가 다른 id 는 빠진다 — 이미지의 id 를 영상으로 청하면 없는 것이다', async () => {
    const image = mediaOf('UploadedImage', owner, 'reference/own.png');
    const res = await lookup('video', [image._id]);
    expect(res.body).toEqual({ success: true, data: { type: 'video', items: [] } });
    expect(mediaQueries.map(([name]) => name).sort()).toEqual(['GeneratedVideo', 'UploadedVideo']);
  });

  test('관리자는 소유자를 가리지 않는다 — 생성 요청이 첨부를 받는 범위와 같다', async () => {
    const theirs = mediaOf('GeneratedImage', owner, 'generated/owners.png');
    mockCurrentUser = admin;
    const res = await lookup('image', [theirs._id]);
    expect(ids(res.body.data.items)).toEqual([String(theirs._id)]);
    expect(liveFor(res.body.data.items[0].url, theirs.url)).toBe(true);
    expect(askedOwners()).toEqual(['any']);
  });

  test('같은 id 를 여러 번 적으면 한 번 싣는다. id 의 대소문자는 가리지 않는다', async () => {
    const mine = mediaOf('UploadedImage', owner, 'reference/own.png');
    const res = await lookup('image', [mine._id, String(mine._id).toUpperCase(), mine._id]);
    expect(ids(res.body.data.items)).toEqual([String(mine._id)]);
  });

  test(`한 번에 ${LOOKUP_LIMIT}개까지 받는다`, async () => {
    const mine = mediaOf('UploadedImage', owner, 'reference/own.png');
    const many = Array.from({ length: LOOKUP_LIMIT - 1 }, () => oid());
    const ok = await lookup('image', [...many, mine._id]);
    expect(ok.status).toBe(200);
    expect(ids(ok.body.data.items)).toEqual([String(mine._id)]);

    mediaQueries = [];
    const over = await lookup('image', [...many, mine._id, oid()]);
    expect({ status: over.status, success: over.body.success }).toEqual({ status: 400, success: false });
    expect(mediaQueries).toEqual([]);
  });

  test.each([
    ['종류가 없다', `ids=${oid()}`],
    ['모르는 종류', `type=text&ids=${oid()}`],
    ['종류를 둘 적었다', `type=image&type=video&ids=${oid()}`],
    ['id 가 없다', 'type=image'],
    ['id 가 빈 글이다', 'type=image&ids='],
    ['id 칸을 둘 적었다', `type=image&ids=${oid()}&ids=${oid()}`],
    ['id 칸이 객체다', `type=image&ids[a]=${oid()}`],
    ['id 꼴이 아닌 원소', `type=image&ids=${oid()},not-an-id`],
    ['빈 원소 (끝의 쉼표)', `type=image&ids=${oid()},`],
    ['앞뒤에 공백이 붙은 원소', `type=image&ids=${oid()},%20${oid()}`],
  ])('꼴이 틀린 요청 (%s) — 400 이고 미디어를 찾지 않는다', async (_name, query) => {
    mediaOf('UploadedImage', owner, 'reference/own.png');
    const res = await ask('get', `/api/images/attachments?${query}`);
    expect({ status: res.status, success: res.body.success, message: typeof res.body.message }).toEqual({ status: 400, success: false, message: 'string' });
    expect(res.body).not.toHaveProperty('data');
    expect(mediaQueries).toEqual([]);
  });

  test('로그인하지 않은 요청은 받지 않는다', async () => {
    mockCurrentUser = undefined;
    const res = await lookup('image', [oid()]);
    expect(res.status).toBe(401);
    expect(mediaQueries).toEqual([]);
  });
});

describe('GET /api/images/uploaded/:id — 올린 이미지 한 건', () => {
  // 조회 흉내는 문서를 바로 준다 (조회 객체가 아니다) — 라우트가 그 뒤에 붙여 읽기를 이어 부르면 요청이 실패한다
  const found = (doc) => jest.spyOn(BY_NAME.UploadedImage, 'findById').mockImplementation(async () => doc);

  test('"이 작업이 참조함" 기록에 적힌 작업은 저장된 id 그대로 실린다 — 그 작업의 문서를 붙여 읽지 않는다', async () => {
    const image = mediaOf('UploadedImage', owner, 'reference/own.png');
    const jobIds = [oid(), oid()];
    image.referencedBy = jobIds.map((jobId) => ({ jobId }));
    found(image);
    const res = await ask('get', `/api/images/uploaded/${image._id}`);
    expect(res.status).toBe(200);
    expect(res.body.image.referencedBy.map((ref) => ref.jobId)).toEqual(jobIds.map(String));
    expect(liveAddressesIn(res.body)).toEqual({ 'image.url': '/uploads/reference/own.png' });
  });

  test('다른 사람의 이미지는 403 이고 문서를 싣지 않는다', async () => {
    const image = mediaOf('UploadedImage', reader, 'reference/others.png');
    image.referencedBy = [{ jobId: oid() }];
    found(image);
    const res = await ask('get', `/api/images/uploaded/${image._id}`);
    expect(res.status).toBe(403);
    expect(res.body).not.toHaveProperty('image');
  });
});
