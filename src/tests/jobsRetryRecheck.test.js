/**
 * 재시도는 작업 주인이 지금 그 판을 실행할 수 있는지를 다시 판정한다 (#1452) — POST /api/jobs/:id/retry
 *
 * 작업을 만든 뒤에 사정이 바뀔 수 있다: 주인이 접근 그룹에서 빠진다 · 판이나 서버가 꺼진다 · 계정의 승인이 풀린다.
 * 재시도는 저장된 주인의 이름으로 새 작업을 만드는 자리라, 사전 검사와 대기열 입구보다 먼저 저장된 주인을 지금 읽어 판정한다.
 *
 * 판정 파일(services/workboardUse) · 접근과 계정 상태의 함수(middleware/auth) · 사전 검사 여섯은 실물로 돈다.
 * 대역은 모델(작업판 · 사용자 · 작업 · 미디어 · LoRA 캐시)과 대기열 입구다. 보는 것:
 *  - 막힌 이유마다의 상태 코드와 문구. 막힌 재시도가 사전 검사의 조회 · 대기열 입구 · 재시도 횟수에 닿지 않는 것
 *  - 판정의 주체가 누르는 사람이 아니라 저장된 작업 주인인 것 (관리자가 눌러도)
 *  - 재시도 횟수를 대기열 입구가 받아들인 뒤에 쓰는 것, 입구에 넘기는 판 식별자가 판정이 읽은 문서의 것인 것
 *
 * 사전 검사마다의 판정(어떤 값이 걸리는가)은 jobsAttachmentOwnership · jobsModelFolders · jobsLoraFolders · jobsFieldValues 가,
 * 판정 파일이 식별자 · 읽는 칸을 다루는 법은 workboardUse.test.js 가 본다.
 * 모델 · LoRA 파일 이름은 지어낸 것이다 (gpt-x · gpt-test).
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(),
  getQueueStats: jest.fn(),
  cancelQueueJob: jest.fn(),
  abortActiveJob: jest.fn(),
}));
jest.mock('../models/Workboard', () => ({ findById: jest.fn() }));
jest.mock('../models/User', () => ({ findById: jest.fn() }));
jest.mock('../models/ImageGenerationJob', () => ({ findById: jest.fn(), find: jest.fn(), countDocuments: jest.fn() }));
jest.mock('../models/ServerLoraCache', () => ({ findOne: jest.fn() }));
jest.mock('../models/mediaModels', () => {
  const uploaded = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() };
  const generated = { findOne: jest.fn(), findById: jest.fn(), updateOne: jest.fn() };
  return {
    UPLOADED_MEDIA_MODELS_BY_TYPE: { image: uploaded, video: uploaded, audio: uploaded },
    GENERATED_MEDIA_MODELS_BY_TYPE: { image: generated, video: generated, audio: generated },
  };
});

const Workboard = require('../models/Workboard');
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ServerLoraCache = require('../models/ServerLoraCache');
const { UPLOADED_MEDIA_MODELS_BY_TYPE, GENERATED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const { addImageGenerationJob } = require('../services/queueService');
const { RETIRED_REFERENCE_INPUT_GUIDE } = require('../services/attachmentOwnership');

const { ObjectId } = mongoose.Types;
const oid = (hex) => new ObjectId(hex);

const ID = {
  owner: '1a'.repeat(12),
  other: '2b'.repeat(12),
  admin: '3c'.repeat(12),
  group: '4d'.repeat(12),
  otherGroup: '5e'.repeat(12),
  board: 'b1'.repeat(12),
  server: 'c1'.repeat(12),
  job: 'd1'.repeat(12),
  myImage: 'a1'.repeat(12),
  othersImage: 'a2'.repeat(12),
  silentVideo: 'a3'.repeat(12),
};

// 판정에 막혔을 때의 답 — 응답에 나가는 글자 그대로 적는다 (운영 코드의 상수를 가져오지 않는다)
const TEXT = {
  missing: '작업판을 찾을 수 없습니다.',
  ownerCannotUse: '작업 주인이 지금 이 작업판을 쓸 수 없어 다시 시도할 수 없습니다.',
  inactive: '비활성 작업판입니다.',
  server: '작업판에 연결된 서버를 쓸 수 없습니다.',
};

// 판 견본에 심는 표식 값 — 사전 검사의 거절 문구에 실리는 판의 설정(허용 폴더 · 칸의 표시 이름)과, 판의 이름이다.
// 판정에 막힌 재시도의 응답에는 이 값이 하나도 없어야 한다
const MARK = {
  name: '표식-판이름',
  modelFolder: 'mark-model-folder/',
  loraFolder: 'mark-lora-folder/',
  imageLabel: '표식-이미지칸',
  sizeLabel: '표식-크기칸',
  videoLabel: '표식-영상칸',
  switchLabel: '표식-소리칸',
  loraLabel: '표식-로라칸',
  lengthLabel: '표식-길이칸',
};

// 사전 검사 여섯이 저마다 볼 것이 있는 판: 첨부 칸(이미지 · 영상) · 소리 참조 스위치 · 방향을 견줄 크기 칸 · 모델 폴더 · LoRA 폴더 · 선택지
function boardDoc() {
  return {
    _id: oid(ID.board),
    name: MARK.name,
    isActive: true,
    allowedGroupIds: [oid(ID.group)],
    outputFormat: 'video',
    serverId: { _id: oid(ID.server), isActive: true },
    allowedModelFolders: [MARK.modelFolder],
    allowedLoraFolders: [MARK.loraFolder],
    additionalInputFields: [
      { name: 'base_model', label: '베이스 모델', type: 'baseModel' },
      { name: 'start_image', label: MARK.imageLabel, type: 'image', anchorSizeField: 'image_size' },
      { name: 'image_size', label: MARK.sizeLabel, type: 'select', options: [{ key: '세로', value: '768x1344' }, { key: '가로', value: '1344x768' }] },
      { name: 'ref_video', label: MARK.videoLabel, type: 'video' },
      { name: 'use_audio', label: MARK.switchLabel, type: 'boolean', audioOfVideoField: 'ref_video' },
      { name: 'style_lora', label: MARK.loraLabel, type: 'lora' },
      { name: 'length', label: MARK.lengthLabel, type: 'select', options: [{ key: '5초', value: '124' }] },
    ],
  };
}

// 사전 검사를 다 지나는 입력. 첨부(이미지)와 LoRA 태그가 들어 있어, 사전 검사에 닿으면 미디어와 LoRA 캐시를 읽는다
const passingInput = () => ({
  prompt: '고양이 <lora:gpt-test:1>',
  additionalParams: {
    base_model: `${MARK.modelFolder}gpt-x.safetensors`,
    start_image: [{ imageId: ID.myImage }],
    image_size: '768x1344',
    length: '124',
  },
});
const inputWith = (over = {}) => {
  const base = passingInput();
  return { ...base, ...over, additionalParams: { ...base.additionalParams, ...(over.additionalParams || {}) } };
};

// 사전 검사 하나씩에 걸리는 입력과, 그때 거절 문구에 실리는 판의 값
const VIOLATIONS = [
  { check: '첨부의 소유', over: { additionalParams: { start_image: [{ imageId: ID.othersImage }] } }, carries: [MARK.imageLabel] },
  { check: '무음 영상', over: { additionalParams: { ref_video: [{ videoId: ID.silentVideo }], use_audio: true } }, carries: [MARK.videoLabel, MARK.switchLabel] },
  { check: '이미지 방향', over: { additionalParams: { image_size: '1344x768' } }, carries: [MARK.imageLabel, MARK.sizeLabel] },
  { check: '모델 폴더', over: { additionalParams: { base_model: 'elsewhere/gpt-x.safetensors' } }, carries: [MARK.modelFolder] },
  { check: 'LoRA 태그의 폴더', over: { prompt: '고양이 <lora:gpt-x:1>' }, carries: [MARK.loraFolder] },
  { check: 'LoRA 칸의 폴더', over: { additionalParams: { style_lora: 'elsewhere/gpt-x.safetensors' } }, carries: [MARK.loraLabel, MARK.loraFolder] },
  { check: '칸의 선택지', over: { additionalParams: { length: '362' } }, carries: [MARK.lengthLabel] },
];
const INPUTS = [{ check: '걸릴 것이 없다', over: {} }, ...VIOLATIONS];

const LORA_FILES = [`${MARK.loraFolder}gpt-test.safetensors`, 'elsewhere/gpt-x.safetensors'];

// 미디어 — 주인의 이미지(세로) · 남의 이미지 · 주인의 소리 없는 영상
const MEDIA = {
  [ID.myImage]: { userId: ID.owner, metadata: { width: 768, height: 1344 } },
  [ID.othersImage]: { userId: ID.other, metadata: { width: 768, height: 1344 } },
  [ID.silentVideo]: { userId: ID.owner, metadata: { hasAudio: false } },
};

// 지금 DB 에 있는 것 — 사례마다 "작업을 만든 뒤에 바뀐 사정"을 여기에 적는다
let accounts;   // 사용자 식별자 → 저장된 계정
let boardNow;   // 작업에 적힌 판 (지워졌으면 null)
let presser;    // 요청에 실린 사용자 (누르는 사람)

const account = (id, over = {}) => ({
  _id: oid(id), isAdmin: false, groupIds: [oid(ID.group)], isActive: true, approvalStatus: 'approved', ...over,
});

function failedJob(over = {}) {
  return {
    _id: oid(ID.job),
    userId: oid(ID.owner),
    workboardId: oid(ID.board),
    status: 'failed',
    inputData: passingInput(),
    canRetry: () => true,
    incrementRetry: jest.fn(async () => {}),
    ...over,
  };
}

const uploaded = UPLOADED_MEDIA_MODELS_BY_TYPE.image;
const generated = GENERATED_MEDIA_MODELS_BY_TYPE.image;
// 사전 검사가 첨부를 찾는 조회의 횟수 (읽는 쪽의 조회 · 사유를 가르는 조회, 올린 것 · 만든 것)
const mediaReads = () => [uploaded.findOne, uploaded.findById, generated.findOne, generated.findById]
  .reduce((count, fn) => count + fn.mock.calls.length, 0);

function createApp() {
  const app = express();
  app.use(express.json());
  // 전역 인증이 하는 일 — 요청에 사용자를 싣는다. 라우트의 인증 검사(requireAuth)는 실물이 그 값을 읽는다
  app.use((req, res, next) => { req.user = presser; next(); });
  app.use('/api/jobs', require('../routes/jobs'));
  return app;
}

let app;
let logSpy;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});

  accounts = {
    [ID.owner]: account(ID.owner),
    [ID.admin]: account(ID.admin, { isAdmin: true, groupIds: [] }),
  };
  boardNow = boardDoc();
  presser = account(ID.owner);

  // 사용자 조회 — **고른 칸만 든 값을 돌려준다** (실제 조회처럼). 판정에 쓰는 칸을 고르지 않으면 그 칸은 없는 값이 된다
  User.findById.mockImplementation((id) => ({
    select: async (fields) => {
      const found = accounts[String(id)];
      if (!found) return null;
      const names = new Set(['_id', ...String(fields).split(' ')]);
      return Object.fromEntries(Object.entries(found).filter(([name]) => names.has(name)));
    },
  }));
  // 작업판 조회 — 식별자는 DB 가 읽듯 꼴을 가리지 않고 견준다 (글 · ObjectId · 대소문자). 서버는 붙은 채로 읽힌다
  Workboard.findById.mockImplementation((id) => {
    const found = boardNow && String(boardNow._id) === String(id).toLowerCase() ? boardNow : null;
    const query = {
      select: () => query,
      populate: () => query,
      lean: () => query,
      then: (resolve, reject) => Promise.resolve(found).then(resolve, reject),
    };
    return query;
  });
  // 첨부 조회 — 식별자와 소유자 범위를 따진다
  uploaded.findOne.mockImplementation(async (query) => {
    const found = MEDIA[query._id];
    if (!found) return null;
    if (query.userId && !query.userId.$in.includes(found.userId)) return null;
    return { _id: query._id, ...found };
  });
  uploaded.findById.mockImplementation((id) => ({ select: () => ({ lean: async () => (MEDIA[id] ? { _id: id } : null) }) }));
  generated.findOne.mockResolvedValue(null);
  generated.findById.mockImplementation(() => ({ select: () => ({ lean: async () => null }) }));
  ServerLoraCache.findOne.mockImplementation(() => ({
    select: () => ({ lean: async () => ({ loraModels: LORA_FILES.map((filename) => ({ filename })) }) }),
  }));
  addImageGenerationJob.mockImplementation(async () => ({ _id: 'job-new', status: 'pending', progress: 0, createdAt: new Date(0) }));
});
afterEach(() => logSpy.mockRestore());

function retryOf(job) {
  ImageGenerationJob.findById.mockResolvedValue(job);
  return request(app).post(`/api/jobs/${ID.job}/retry`);
}

// 판정에서 멈춘 재시도 — 고정된 답 하나만 나가고, 사전 검사의 조회 · 대기열 입구 · 재시도 횟수에 닿지 않는다
function expectStoppedAtJudgment(res, job, { status, message }) {
  expect([res.status, res.body]).toEqual([status, { message }]);
  expect(mediaReads()).toBe(0);
  expect(ServerLoraCache.findOne).not.toHaveBeenCalled();
  expect(addImageGenerationJob).not.toHaveBeenCalled();
  expect(job.incrementRetry).not.toHaveBeenCalled();
}

describe('POST /api/jobs/:id/retry — 막히지 않은 재시도 (#1452)', () => {
  // 아래 사례들의 "조회 0 · 입구 0 · 횟수 0"이 뜻을 가지려면, 같은 견본이 막히지 않았을 때 그 셋에 닿아야 한다
  test('주인이 지금도 판을 실행할 수 있으면 사전 검사가 첨부와 LoRA 목록을 읽고, 대기열에 넣고, 그 뒤에 횟수를 한 번 쓴다', async () => {
    const job = failedJob();
    const res = await retryOf(job);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: 'Job retry initiated successfully',
      job: { id: 'job-new', status: 'pending', progress: 0, createdAt: new Date(0).toISOString() },
    });
    expect(uploaded.findOne).toHaveBeenCalled();
    expect(ServerLoraCache.findOne).toHaveBeenCalledTimes(1);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(job.incrementRetry).toHaveBeenCalledTimes(1);
    // 횟수는 대기열 입구를 부른 뒤에 쓴다
    expect(addImageGenerationJob.mock.invocationCallOrder[0]).toBeLessThan(job.incrementRetry.mock.invocationCallOrder[0]);
  });

  test('판정은 작업에 적힌 주인을 한 번 읽어서 한다 — 누른 사람이 주인일 때', async () => {
    const job = failedJob();
    expect((await retryOf(job)).status).toBe(200);
    expect(User.findById.mock.calls).toEqual([[job.userId]]);
    expect(Workboard.findById.mock.calls).toEqual([[ID.board]]);
  });

  // 지났을 때도 한 줄 남긴다 — 막혔을 때만 찍으면 "지났다"와 "판정이 돌지 않았다"를 로그로 가를 수 없다
  test('판정의 결과를 한 줄 남긴다 — 지났으면 ok, 막혔으면 그 이유', async () => {
    const retryLines = () => logSpy.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith('[retry]'));
    await retryOf(failedJob());
    expect(retryLines()).toEqual([`[retry] job ${ID.job}: 판정 ok`]);

    logSpy.mockClear();
    accounts[ID.owner] = account(ID.owner, { groupIds: [] });
    await retryOf(failedJob());
    expect(retryLines()).toEqual([`[retry] job ${ID.job}: 판정 no_access`]);
  });
});

// 판정이 답을 내지 못한 경우 — 조회가 오류로 끝났다. 확인할 수 없으면 받지 않는다 (통과로 읽지 않는다)
describe('POST /api/jobs/:id/retry — 판정에 쓰는 조회가 실패했을 때 (#1452)', () => {
  test.each([
    ['주인 조회', () => User.findById.mockImplementation(() => ({ select: async () => { throw new Error('조회가 실패했다'); } }))],
    ['판 조회', () => Workboard.findById.mockImplementation(() => { throw new Error('조회가 실패했다'); })],
  ])('%s가 실패하면 400 이고, 사전 검사 · 대기열 입구 · 재시도 횟수에 닿지 않는다', async (_name, arrange) => {
    arrange();
    const job = failedJob();
    const res = await retryOf(job);
    // 멈춘 까닭이 그 조회의 실패다 (다른 까닭의 400 이 아니다)
    expect([res.status, res.body]).toEqual([400, { message: '조회가 실패했다' }]);
    expect(mediaReads()).toBe(0);
    expect(ServerLoraCache.findOne).not.toHaveBeenCalled();
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    expect(job.incrementRetry).not.toHaveBeenCalled();
  });
});

// 요청에 실린 사용자 값(presser)에는 접근 그룹을 남겨 둔다 — 판정이 그 값이 아니라 저장된 주인을 지금 읽은 값으로
// 이뤄지는지를 가른다 (실제 요청에서는 인증도 계정을 지금 읽는다)
const BLOCKED = [
  {
    name: '주인이 접근 그룹에서 빠졌다 (다른 그룹만 남았다)',
    arrange: () => { accounts[ID.owner].groupIds = [oid(ID.otherGroup)]; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  {
    name: '주인에게 남은 그룹이 없다',
    arrange: () => { accounts[ID.owner].groupIds = []; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  {
    name: '판의 접근 그룹이 다른 그룹으로 바뀌었다',
    arrange: () => { boardNow.allowedGroupIds = [oid(ID.otherGroup)]; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  {
    name: '판의 접근 그룹이 비었다 (관리자만 쓰는 판이 됐다)',
    arrange: () => { boardNow.allowedGroupIds = []; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  // 접근할 수 없는 사람에게는 판 · 서버의 사정을 알려 주지 않는다 — 접근의 문구로 답한다
  {
    name: '주인이 접근 그룹에서 빠졌고 판도 꺼졌다',
    arrange: () => { accounts[ID.owner].groupIds = []; boardNow.isActive = false; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  {
    name: '주인이 접근 그룹에서 빠졌고 서버도 꺼졌다',
    arrange: () => { accounts[ID.owner].groupIds = []; boardNow.serverId.isActive = false; },
    status: 403, message: TEXT.ownerCannotUse,
  },
  { name: '판이 삭제됐다', arrange: () => { boardNow = null; }, status: 404, message: TEXT.missing },
  { name: '판이 꺼졌다', arrange: () => { boardNow.isActive = false; }, status: 403, message: TEXT.inactive },
  { name: '판에서 서버 연결이 빠졌다', arrange: () => { boardNow.serverId = null; }, status: 400, message: TEXT.server },
  { name: '판의 서버가 꺼졌다', arrange: () => { boardNow.serverId.isActive = false; }, status: 400, message: TEXT.server },
];

describe('POST /api/jobs/:id/retry — 작업을 만든 뒤에 사정이 바뀌었다 (#1452)', () => {
  describe.each(BLOCKED)('$name → $status', ({ arrange, status, message }) => {
    // 저장된 입력이 사전 검사 어느 것에 걸리든 답은 판정의 것이다 — 사전 검사가 판정보다 먼저 돌면 그 검사의 문구가 나간다
    test.each(INPUTS)('저장된 입력: $check — 고정 문구로 답하고 사전 검사의 조회 · 대기열 입구 · 횟수에 닿지 않는다', async ({ over }) => {
      arrange();
      const job = failedJob({ inputData: inputWith(over) });
      const res = await retryOf(job);
      expectStoppedAtJudgment(res, job, { status, message });
      // 판에 심은 표식 값(이름 · 허용 폴더 · 칸의 표시 이름)이 응답 본문에 없다
      for (const value of Object.values(MARK)) expect(res.text).not.toContain(value);
    });
  });

  test('한 번 재시도한 뒤 주인이 접근 그룹에서 빠지면 다음 재시도는 403 이다 — 누를 때마다 주인을 다시 읽는다', async () => {
    const job = failedJob();
    expect((await retryOf(job)).status).toBe(200);
    accounts[ID.owner].groupIds = [];
    const second = await retryOf(job);
    expect([second.status, second.body]).toEqual([403, { message: TEXT.ownerCannotUse }]);
    expect(User.findById).toHaveBeenCalledTimes(2);
    // 막힌 둘째 재시도는 대기열 입구와 횟수에 닿지 않았다 — 첫 재시도의 한 번씩이 그대로다
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(job.incrementRetry).toHaveBeenCalledTimes(1);
  });
});

describe('POST /api/jobs/:id/retry — 관리자가 눌러도 판정의 주체는 작업 주인이다 (#1452)', () => {
  beforeEach(() => { presser = account(ID.admin, { isAdmin: true, groupIds: [] }); });

  test('남의 작업 · 주인이 판을 쓸 수 있다 → 200. 판정은 주인을 읽고, 대기열 입구는 주인의 이름과 주인의 첨부 범위로 부른다', async () => {
    const job = failedJob();
    const res = await retryOf(job);
    expect(res.status).toBe(200);
    // 읽은 사용자는 작업 주인 하나다 (누른 관리자를 읽지 않는다)
    expect(User.findById.mock.calls).toEqual([[job.userId]]);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    const args = addImageGenerationJob.mock.calls[0];
    expect(args).toHaveLength(4);
    expect(args[0]).toBe(job.userId);
    expect(args[1]).toBe(boardNow._id);
    expect(args[2]).toBe(job.inputData);
    expect(args[3]).toEqual({ attachmentOwnerIds: [job.userId] });
    expect(args[3].attachmentOwnerIds[0]).toBe(job.userId);
    expect(job.incrementRetry).toHaveBeenCalledTimes(1);
  });

  // 관리자 자신은 접근 그룹과 무관하게 이 판을 쓸 수 있다 — 그래도 주인이 쓸 수 없으면 주인의 이름으로 새 작업을 만들지 않는다
  test.each([
    ['주인이 접근 그룹에서 빠졌다', () => { accounts[ID.owner].groupIds = []; }],
    ['판의 접근 그룹이 비었다', () => { boardNow.allowedGroupIds = []; }],
  ])('남의 작업 · %s → 403 이고 주인이 눌렀을 때와 같은 문구다', async (_name, arrange) => {
    arrange();
    const job = failedJob();
    const res = await retryOf(job);
    expectStoppedAtJudgment(res, job, { status: 403, message: TEXT.ownerCannotUse });
    expect(User.findById.mock.calls).toEqual([[job.userId]]);
  });

  test('관리자 자신의 작업 · 접근 그룹이 빈 판 → 200 (저장된 주인이 관리자다)', async () => {
    boardNow.allowedGroupIds = [];
    // 견본의 이미지는 다른 사용자(ID.owner)의 것이라 관리자의 작업에는 싣지 않는다
    const job = failedJob({ userId: oid(ID.admin), inputData: inputWith({ additionalParams: { start_image: [] } }) });
    const res = await retryOf(job);
    expect(res.status).toBe(200);
    expect(User.findById.mock.calls).toEqual([[job.userId]]);
    expect(addImageGenerationJob.mock.calls[0][0]).toBe(job.userId);
    expect(job.incrementRetry).toHaveBeenCalledTimes(1);
  });

  // 활성 · 서버 조건은 관리자에게도 같다
  test.each([
    { name: '꺼진 판', arrange: () => { boardNow.isActive = false; }, status: 403, message: TEXT.inactive },
    { name: '서버가 꺼진 판', arrange: () => { boardNow.serverId.isActive = false; }, status: 400, message: TEXT.server },
  ])('관리자 자신의 작업 · $name → $status', async ({ arrange, status, message }) => {
    arrange();
    const job = failedJob({ userId: oid(ID.admin) });
    const res = await retryOf(job);
    expectStoppedAtJudgment(res, job, { status, message });
  });
});

// 주인이 지금 요청을 낼 수 없는 계정이면 그 이름으로 새 작업을 만들지 않는다. 그 주인은 인증에서 막혀 누를 수 없으니, 누르는 사람은 관리자다.
// 주인에게는 판의 접근 그룹이 그대로 있다 — 막는 것은 계정의 상태 하나다
describe('POST /api/jobs/:id/retry — 주인 계정이 지금 요청을 낼 수 없다 (#1452)', () => {
  beforeEach(() => { presser = account(ID.admin, { isAdmin: true, groupIds: [] }); });

  test.each([
    ['계정이 없다 (삭제됐다)', () => { delete accounts[ID.owner]; }],
    ['승인이 거절로 바뀌었다', () => { accounts[ID.owner].approvalStatus = 'rejected'; }],
    ['승인 대기로 돌아갔다', () => { accounts[ID.owner].approvalStatus = 'pending'; }],
    ['계정이 꺼졌다', () => { accounts[ID.owner].isActive = false; }],
    ['관리자였던 주인의 계정이 꺼졌다', () => { accounts[ID.owner].isAdmin = true; accounts[ID.owner].isActive = false; }],
  ])('%s → 403 · 접근의 문구이고, 판을 읽지 않는다', async (_name, arrange) => {
    arrange();
    const job = failedJob();
    const res = await retryOf(job);
    expectStoppedAtJudgment(res, job, { status: 403, message: TEXT.ownerCannotUse });
    expect(User.findById.mock.calls).toEqual([[job.userId]]);
    expect(Workboard.findById).not.toHaveBeenCalled();
  });
});

describe('POST /api/jobs/:id/retry — 판정을 지난 뒤의 거절은 재시도 횟수를 쓰지 않는다 (#1452)', () => {
  // 판정을 지난 사람에게는 사전 검사의 문구가 나가고, 거기에는 판의 값이 실린다 — 위 사례들의 "표식 값이 없다"의 대조군이다
  test.each(VIOLATIONS)('사전 검사($check)의 거절 → 400 이고 문구에 판의 값이 실린다. 대기열에 넣지 않고 횟수를 쓰지 않는다', async ({ over, carries }) => {
    const job = failedJob({ inputData: inputWith(over) });
    const res = await retryOf(job);
    expect(res.status).toBe(400);
    for (const value of carries) expect(res.body.message).toContain(value);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    expect(job.incrementRetry).not.toHaveBeenCalled();
  });

  test('대기열 입구가 받지 않으면(던지면) → 400 · 그 사유이고 횟수를 쓰지 않는다', async () => {
    addImageGenerationJob.mockRejectedValueOnce(new Error('대기열 입구의 거절'));
    const job = failedJob();
    const res = await retryOf(job);
    expect([res.status, res.body]).toEqual([400, { message: '대기열 입구의 거절' }]);
    expect(addImageGenerationJob).toHaveBeenCalledTimes(1);
    expect(job.incrementRetry).not.toHaveBeenCalled();
  });
});

// 판정은 앞서 있던 거절(누를 수 없는 사람 · 재시도할 수 없는 작업 · 없앤 입력) 뒤에 놓인다 — 그 거절로 끝나는 요청은 주인도 판도 읽지 않고,
// 판의 사정(삭제 · 접근 · 꺼짐)으로 답하지 않는다. 판은 꺼 두어, 판정이 먼저 돌면 답이 달라지게 한다
describe('POST /api/jobs/:id/retry — 판정보다 먼저 멈추는 요청 (#1452)', () => {
  const retired = () => failedJob({ inputData: { ...passingInput(), referenceImages: [{ imageId: ID.myImage }] } });

  test.each([
    ['없앤 입력(최상위 참조 이미지)이 실린 작업 · 주인이 누름', () => account(ID.owner), retired, 400, RETIRED_REFERENCE_INPUT_GUIDE],
    ['없앤 입력(최상위 참조 이미지)이 실린 작업 · 관리자가 누름', () => account(ID.admin, { isAdmin: true, groupIds: [] }), retired, 400, RETIRED_REFERENCE_INPUT_GUIDE],
    ['남의 작업을 관리자가 아닌 사용자가 누름', () => account(ID.other), () => failedJob(), 403, 'Access denied'],
    ['실패하지 않은 작업', () => account(ID.owner), () => failedJob({ status: 'completed' }), 400, 'Only failed jobs can be retried'],
    ['횟수를 다 쓴 작업', () => account(ID.owner), () => failedJob({ canRetry: () => false }), 400, 'Maximum retry attempts reached'],
  ])('%s → 그 사유로 답하고 사용자 · 작업판을 읽지 않는다', async (_name, who, makeJob, status, message) => {
    presser = who();
    boardNow.isActive = false;
    const job = makeJob();
    const res = await retryOf(job);
    expect([res.status, res.body]).toEqual([status, { message }]);
    expect(User.findById).not.toHaveBeenCalled();
    expect(Workboard.findById).not.toHaveBeenCalled();
    expect(mediaReads()).toBe(0);
    expect(addImageGenerationJob).not.toHaveBeenCalled();
    expect(job.incrementRetry).not.toHaveBeenCalled();
  });
});

// 판의 식별자를 다음 자리로 넘길 때는 받은 값이 아니라 판정이 돌려준 값을 쓴다 (docs/CODE_INVARIANTS.md 11절)
describe('POST /api/jobs/:id/retry — 대기열 입구에 넘기는 판 식별자 (#1452)', () => {
  test.each([
    ['ObjectId (작업 문서에 저장되는 꼴)', () => oid(ID.board)],
    ['대문자로 적힌 글', () => ID.board.toUpperCase()],
  ])('작업에 적힌 값이 %s 여도 입구가 받는 것은 판정이 읽은 문서의 _id 다', async (_name, stored) => {
    const job = failedJob({ workboardId: stored() });
    expect((await retryOf(job)).status).toBe(200);
    // 판정은 한 가지 꼴(소문자 16진 글)로 읽은 식별자로 판을 찾는다
    expect(Workboard.findById.mock.calls).toEqual([[ID.board]]);
    const passed = addImageGenerationJob.mock.calls[0][1];
    expect(passed).toBe(boardNow._id);
    expect(passed).not.toBe(job.workboardId);
  });
});
