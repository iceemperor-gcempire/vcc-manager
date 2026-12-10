/**
 * 프로젝트 가져오기가 만드는 문서의 태그 (#1428) — POST /api/projects/import.
 *
 * 가져온 문서에는 방금 만든 프로젝트 태그와, 파일에 적힌 분류 태그 이름으로 찾았거나 새로 만든 태그가 달린다. 전부 가져오는 사람의
 * 태그다. 그래도 문서에 쓰는 값은 다른 자리와 같은 곳(services/tagAccess)을 지난다 — 태그 칸에 쓰는 값에 예외를 두지 않는다.
 *
 * 태그 · 프로젝트 · 문서는 조회 조건을 평가하는 메모리 모델이다. 새로 만든 태그의 식별자는 실제처럼 ObjectId 로 둔다 —
 * 푸는 곳이 돌려준 값(글자)과 구분된다.
 *
 * 가져온 파이프라인의 단계 입력 · 늘려 쓰기의 입력에 든 서명 주소를 저장 경로로 되돌려 적는 것도 여기서 본다 (#1419) — 가져오기를 끝까지 도는 틀이 이 파일에 있다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;

jest.mock('../middleware/auth', () => ({
  ...jest.requireActual('../middleware/auth'),
  requireAuth: (req, res, next) => { req.user = mockCurrentUser; next(); },
  requireAdmin: (req, res, next) => {
    if (!mockCurrentUser?.isAdmin) return res.status(403).json({ success: false, message: '관리자 권한이 필요합니다.' });
    req.user = mockCurrentUser; return next();
  },
}));
jest.mock('../models/Tag', () => require('./setup/memoryModel').mockModel('Tag'));
jest.mock('../models/Project', () => require('./setup/memoryModel').mockModel('Project'));
jest.mock('../models/UploadedText', () => require('./setup/memoryModel').mockModel('UploadedText'));
jest.mock('../models/User', () => require('./setup/memoryModel').mockModel('User'));
jest.mock('../models/Server', () => ({ find: jest.fn() }));
jest.mock('../models/Group', () => ({ findDefault: jest.fn(async () => null) }));
jest.mock('../models/Workboard', () => ({ create: jest.fn(), deleteMany: jest.fn() }));
jest.mock('../models/Pipeline', () => ({ create: jest.fn(), deleteMany: jest.fn() }));
jest.mock('../models/GeneratedImage', () => ({}));
jest.mock('../models/GeneratedVideo', () => ({}));
jest.mock('../models/GeneratedAudio', () => ({}));
jest.mock('../models/PromptData', () => ({}));
jest.mock('../models/ImageGenerationJob', () => ({}));
jest.mock('../models/PipelineRun', () => ({}));

const Tag = require('../models/Tag');
const Project = require('../models/Project');
const UploadedText = require('../models/UploadedText');
const Server = require('../models/Server');
const Workboard = require('../models/Workboard');
const Pipeline = require('../models/Pipeline');
const { BUILTIN_TAG_NAMES } = require('../constants/builtinTags');

const hex = (pair) => pair.repeat(12);
const IMPORTER = hex('d4');     // 가져오는 사람 (관리자)
const OTHER = hex('b2');        // 다른 사용자
const T = { importerMemo: hex('0a'), otherMemo: hex('0b') };

// 메모리 모델의 원래 구현 — 테스트가 바꿔 끼운 구현이 다음 테스트로 넘어가지 않게 매번 되돌린다
const original = { tagCreate: Tag.create.getMockImplementation(), tagFindOne: Tag.findOne.getMockImplementation(), projectCreate: Project.create.getMockImplementation() };

function createApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/projects', require('../routes/projects'));
  return app;
}

let app;
let logSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  mockCurrentUser = { _id: IMPORTER, isAdmin: true, groupIds: [] };
  Tag.docs = [
    { _id: T.importerMemo, userId: IMPORTER, name: '메모' },
    { _id: T.otherMemo, userId: OTHER, name: '남의 분류' },
  ];
  Project.docs = [];
  UploadedText.docs = [];
  Tag.findOne.mockReset(); Tag.findOne.mockImplementation(original.tagFindOne);
  // 새 태그의 식별자는 실제처럼 ObjectId, 새 프로젝트는 저장할 수 있는 문서
  Tag.create.mockReset(); Tag.create.mockImplementation((fields) => original.tagCreate({ _id: new mongoose.Types.ObjectId(), ...fields }));
  Project.create.mockReset();
  Project.create.mockImplementation(async (fields) => { const doc = await original.projectCreate(fields); doc.save = jest.fn(async () => doc); return doc; });
  Server.find.mockReturnValue({ select: () => ({ lean: async () => [] }) });
});
afterEach(() => jest.restoreAllMocks());

const importProject = (documents, extra = {}) => request(app).post('/api/projects/import').send({
  tagName: '가져온 것',
  data: { projectExportVersion: 1, project: { name: '가져온 프로젝트' }, workboards: [], documents, pipelines: [] },
  ...extra,
});
const tagNamed = (name, userId = IMPORTER) => Tag.docs.find((tag) => tag.name === name && String(tag.userId) === userId);
const idOf = (tag) => String(tag._id);
const tagLines = () => logSpy.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[tagAccess]'));

describe('가져온 문서의 태그 — 가져오는 사람의 태그이고, 푸는 곳이 돌려준 값이다', () => {
  test('프로젝트 태그 + 분류 태그(있던 것은 찾고, 없던 것은 만든다)가 적힌 순서대로 달린다', async () => {
    const res = await importProject([{ title: '설정', content: '본문', tagNames: [BUILTIN_TAG_NAMES.WORLDVIEW, '메모'] }]);
    expect(res.status).toBe(201);

    const projectTag = tagNamed('가져온 것');
    const worldview = tagNamed(BUILTIN_TAG_NAMES.WORLDVIEW);
    expect([projectTag.isProjectTag, String(Project.docs[0].tagId)]).toEqual([true, idOf(projectTag)]);
    expect(UploadedText.docs).toHaveLength(1);
    // 글자다 — 방금 만든 태그의 식별자(ObjectId)를 그대로 쓴 것이 아니다
    expect(UploadedText.docs[0].tags).toStrictEqual([idOf(projectTag), idOf(worldview), T.importerMemo]);
    expect(String(UploadedText.docs[0].userId)).toBe(IMPORTER);
    expect(tagLines()).toEqual(['[tagAccess] project import document: asked=3 usable=3 dropped=0 droppedIds=']);
  });

  test('문서마다 한 번씩 푼다. 분류 태그가 없는 문서에는 프로젝트 태그만, 같은 이름을 두 번 적어도 한 번만 달린다', async () => {
    const res = await importProject([
      { title: '하나', content: 'a' },
      { title: '둘', content: 'b', tagNames: ['메모', '메모', '새 분류'] },
      { title: '셋', content: 'c', tagNames: ['새 분류'] },
    ]);
    expect(res.status).toBe(201);
    const projectTag = idOf(tagNamed('가져온 것'));
    const fresh = idOf(tagNamed('새 분류'));
    expect(UploadedText.docs.map((doc) => doc.tags)).toStrictEqual([[projectTag], [projectTag, T.importerMemo, fresh], [projectTag, fresh]]);
    expect(Tag.docs.filter((tag) => tag.name === '새 분류')).toHaveLength(1);
    expect(tagLines()).toEqual([
      '[tagAccess] project import document: asked=1 usable=1 dropped=0 droppedIds=',
      '[tagAccess] project import document: asked=3 usable=3 dropped=0 droppedIds=',
      '[tagAccess] project import document: asked=2 usable=2 dropped=0 droppedIds=',
    ]);
  });

  test('남이 같은 이름의 태그를 갖고 있어도 그 태그는 쓰지 않는다 — 가져오는 사람의 태그를 새로 만든다', async () => {
    const res = await importProject([{ title: '설정', content: '본문', tagNames: ['남의 분류'] }]);
    expect(res.status).toBe(201);
    const mine = tagNamed('남의 분류');
    expect(mine).toBeDefined();
    expect(UploadedText.docs[0].tags).toStrictEqual([idOf(tagNamed('가져온 것')), idOf(mine)]);
    expect(UploadedText.docs[0].tags).not.toContain(T.otherMemo);
  });

  test('달리는 태그는 전부 가져오는 사람의 것이다', async () => {
    await importProject([{ title: '하나', content: 'a', tagNames: ['메모', '남의 분류', BUILTIN_TAG_NAMES.WORLDVIEW] }]);
    const owners = UploadedText.docs[0].tags.map((id) => String(Tag.docs.find((tag) => String(tag._id) === id).userId));
    expect(owners).toEqual([IMPORTER, IMPORTER, IMPORTER, IMPORTER]);
  });

  // "읽을 수 있는 프로젝트의 태그"는 프로젝트가 가리키는 태그다. 분류 태그에 프로젝트 태그 표시가 붙거나 남의 것으로 만들어지면 그 전제가 흔들린다
  test('만드는 태그는 전부 가져오는 사람의 것이고, 프로젝트 태그 표시는 프로젝트의 태그 하나에만 붙는다', async () => {
    const res = await importProject([{ title: '설정', content: '본문', tagNames: [BUILTIN_TAG_NAMES.WORLDVIEW, '메모', '새 분류'] }]);
    expect(res.status).toBe(201);
    const made = Tag.create.mock.calls.map((call) => call[0]);
    expect(made.map((fields) => fields.name).sort()).toEqual([BUILTIN_TAG_NAMES.WORLDVIEW, '가져온 것', '새 분류'].sort());
    expect(made.map((fields) => String(fields.userId))).toEqual([IMPORTER, IMPORTER, IMPORTER]);
    expect(made.filter((fields) => fields.isProjectTag).map((fields) => fields.name)).toEqual(['가져온 것']);
    // 가져오기가 끝난 뒤의 태그로 봐도 같다 — 있던 태그(메모)에도 표시가 붙지 않고, 만든 뒤에 주인이 바뀐 태그도 없다
    // (메모리 모델은 스키마의 기본값을 채우지 않는다 — 표시를 적지 않은 태그는 칸이 없다)
    expect(Tag.docs.filter((tag) => tag.isProjectTag).map((tag) => tag.name)).toEqual(['가져온 것']);
    expect(Tag.docs.filter((tag) => String(tag.userId) !== IMPORTER).map((tag) => tag.name)).toEqual(['남의 분류']);
    expect(String(Project.docs[0].tagId)).toBe(idOf(tagNamed('가져온 것')));
  });

  // 이름으로 찾은 태그가 가져오는 사람의 것이 아니게 되더라도(찾는 조건이 달라지는 등) 문서에는 달리지 않는다 — 정하는 곳은 푸는 곳이다
  test('찾아 온 태그가 남의 개인 태그면 달리지 않고, 걸러진 수가 로그에 남는다', async () => {
    Tag.findOne.mockImplementation((filter) => (filter.name === '남의 분류'
      ? { then: (ok, fail) => Promise.resolve(Tag.docs.find((tag) => tag._id === T.otherMemo)).then(ok, fail) }
      : original.tagFindOne(filter)));
    const res = await importProject([{ title: '설정', content: '본문', tagNames: ['남의 분류', '메모'] }]);
    expect(res.status).toBe(201);
    expect(UploadedText.docs[0].tags).toStrictEqual([idOf(tagNamed('가져온 것')), T.importerMemo]);
    expect(tagLines()).toEqual([`[tagAccess] project import document: asked=3 usable=2 dropped=1 droppedIds=${T.otherMemo}`]);
  });
});

// 가져온 파이프라인의 단계 입력 (#1419) — 파일에 서명 주소가 적혀 있어도 저장 경로로 되돌려 적는다 (파이프라인을 저장하는 길과 같다)
describe('가져온 파이프라인의 단계 입력에 든 서명 주소', () => {
  test('서명 주소는 저장 경로로 적고, 그 밖의 값은 파일에 적힌 그대로 적는다 — 단계의 입력과 늘려 쓰기의 입력', async () => {
    const SERVER = hex('5e');
    const IMAGE = hex('1a');
    Server.find.mockReturnValue({ select: () => ({ lean: async () => [{ _id: SERVER, name: '서버', serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid' }] }) });
    Workboard.create.mockImplementation(async (fields) => ({ _id: new mongoose.Types.ObjectId(), ...fields }));
    Pipeline.create.mockImplementation(async (fields) => ({ _id: new mongoose.Types.ObjectId(), ...fields }));
    const res = await importProject([], {
      data: {
        projectExportVersion: 1,
        project: { name: '가져온 프로젝트' },
        workboards: [{ server: { name: '서버', serverType: 'ComfyUI' }, workboard: { name: '판', outputFormat: 'image' } }],
        documents: [],
        pipelines: [{
          name: '파이프라인',
          steps: [{
            workboardIndex: 0,
            inputs: {
              reference: [{ imageId: IMAGE, image: { url: '/api/files/reference/sent.png?expires=1900000000&sig=abcdef0123456789' } }],
              kept: '/uploads/reference/already-stored.png',
              note: '주소가 아닌 글',
            },
            promptEnhance: {
              enabled: true,
              workboardIndex: 0,
              inputs: { hint: '/api/files/reference/hint.png?expires=1900000000&sig=abcdef0123456789', note: '주소가 아닌 글' },
            },
          }],
        }],
      },
    });
    expect(res.status).toBe(201);
    expect(Pipeline.create).toHaveBeenCalledTimes(1);
    expect(Pipeline.create.mock.calls[0][0].steps[0].inputs).toEqual({
      reference: [{ imageId: IMAGE, image: { url: '/uploads/reference/sent.png' } }],
      kept: '/uploads/reference/already-stored.png',
      note: '주소가 아닌 글',
    });
    expect(Pipeline.create.mock.calls[0][0].steps[0].promptEnhance.inputs).toEqual({ hint: '/uploads/reference/hint.png', note: '주소가 아닌 글' });
  });
});

describe('가져오지 않는 경우', () => {
  test('관리자가 아니면 403 — 태그 · 프로젝트 · 문서를 만들지 않는다', async () => {
    mockCurrentUser = { _id: OTHER, isAdmin: false, groupIds: [] };
    const res = await importProject([{ title: '설정', content: '본문', tagNames: ['메모'] }]);
    expect(res.status).toBe(403);
    expect([Tag.create, Project.create, UploadedText.create].map((fn) => fn.mock.calls.length)).toEqual([0, 0, 0]);
    expect(tagLines()).toEqual([]);
  });
});
