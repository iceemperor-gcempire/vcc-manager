/**
 * 작업 첨부 참조 검증 (#959).
 */
jest.mock('../models/mediaModels', () => {
  const owners = {}; // id → userId (없으면 문서 없음)
  const makeModel = (kind) => ({
    kind,
    findById: jest.fn((id) => ({
      select: () => ({
        lean: async () => {
          const entry = owners[`${kind}:${id}`];
          return entry ? { _id: id, userId: entry } : null;
        },
      }),
    })),
    // 읽기 직전 조회(loadAttachmentDoc) — 조건의 _id 와 소유자 범위를 실제로 따진다
    findOne: jest.fn(async (query) => {
      const entry = owners[`${kind}:${query._id}`];
      if (!entry) return null;
      if (query.userId && !query.userId.$in.includes(entry)) return null;
      return { _id: query._id, userId: entry, kind };
    }),
  });
  const models = {
    UPLOADED_MEDIA_MODELS_BY_TYPE: { image: makeModel('uploaded'), video: makeModel('uploaded'), audio: makeModel('uploaded') },
    GENERATED_MEDIA_MODELS_BY_TYPE: { image: makeModel('generated'), video: makeModel('generated'), audio: makeModel('generated') },
    __owners: owners,
  };
  return models;
});

const mediaModels = require('../models/mediaModels');
const {
  ANY_OWNER, attachmentIdOf, attachmentEntriesOf, attachmentIdsOf, referenceImageIdsOf,
  collectAttachmentRefs, findUnusableAttachments, resolveAttachmentOwners, loadAttachmentDoc, describeUnusableAttachments,
} = require('../services/attachmentOwnership');

const MINE_UP = 'a'.repeat(24);
const MINE_GEN = 'b'.repeat(24);
const OTHERS = 'c'.repeat(24);
const MISSING = 'd'.repeat(24);
const PROJECT_OWNER_IMG = 'e'.repeat(24);

const workboard = {
  additionalInputFields: [
    { name: 'start_image', label: '시작 이미지', type: 'image' },
    { name: 'ref_video', label: '참조 영상', type: 'video' },
    { name: 'voice', type: 'audio' },
    { name: 'steps', type: 'number' },
  ],
};

beforeAll(() => {
  Object.assign(mediaModels.__owners, {
    [`uploaded:${MINE_UP}`]: 'me',
    [`generated:${MINE_GEN}`]: 'me',
    [`uploaded:${OTHERS}`]: 'someone',
    [`uploaded:${PROJECT_OWNER_IMG}`]: 'owner',
  });
});

let logSpy;
beforeEach(() => { logSpy = jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => logSpy.mockRestore());

// 값에서 id 를 꺼내는 규칙은 하나다 (#1422) — 확인하는 쪽 · 사전 검사 · 워커가 모두 이 함수를 쓴다.
// 워커가 받던 꼴은 전부 여기서도 id 로 읽혀야 한다: 읽히지 않는 꼴을 워커가 따로 받으면 확인을 지나친 id 가 읽힌다
describe('attachmentIdOf — 값에서 id 를 꺼내는 한 가지 규칙', () => {
  const X = '1'.repeat(24);
  const Y = '2'.repeat(24);

  test.each([
    ['image', X, X],
    ['image', { imageId: X }, X],
    ['image', { _id: X }, X],
    ['image', { id: X }, X],
    ['image', { imageId: X, _id: Y }, X],
    ['video', { videoId: X }, X],
    ['video', { videoId: X, imageId: Y }, X],
    ['audio', { audioId: X }, X],
    ['audio', { audioId: X, imageId: Y }, X],
  ])('%s 칸의 %j → %s', (type, entry, expected) => {
    expect(attachmentIdOf(entry, type)).toBe(expected);
  });

  // 워커는 영상 · 오디오 칸에서 imageId 도 받았고, 확인하는 쪽은 그 칸을 몰라 "첨부 없음"으로 보았다 — 그 자리로 남의 파일이 읽혔다
  test.each(['video', 'audio'])('%s 칸에 imageId 로 넣어 보낸 값도 id 로 읽는다 (옛 화면이 보내던 꼴)', (type) => {
    expect(attachmentIdOf({ imageId: X }, type)).toBe(X);
  });

  test('다른 종류의 칸 이름은 읽지 않는다 — 이미지 칸의 videoId', () => {
    expect(attachmentIdOf({ videoId: X }, 'image')).toBeNull();
    expect(attachmentIdOf({ audioId: X }, 'video')).toBeNull();
  });

  test.each([null, undefined, '', 0, 7, true, [], [X], {}, { imageId: null }, { imageId: '' }, { url: '/uploads/generated/x.png' }, () => X])(
    '첨부가 아닌 값 %j → null', (entry) => {
      for (const type of ['image', 'video', 'audio']) expect(attachmentIdOf(entry, type)).toBeNull();
    });

  test('id 자리에 객체가 들어 있으면 id 꼴이 아닌 글이 된다 — 확인하는 쪽이 거절하고 읽는 쪽은 찾지 못한다', () => {
    const id = attachmentIdOf({ imageId: { $ne: null } }, 'image');
    expect(typeof id).toBe('string');
    expect(id).not.toMatch(/^[a-f0-9]{24}$/i);
  });

  test('저장된 입력의 ObjectId 도 읽는다', () => {
    const mongoose = require('mongoose');
    const oid = new mongoose.Types.ObjectId(X);
    expect(attachmentIdOf(oid, 'image')).toBe(X);
    expect(attachmentIdOf({ videoId: oid }, 'video')).toBe(X);
  });
});

describe('attachmentEntriesOf · attachmentIdsOf · referenceImageIdsOf', () => {
  const X = '1'.repeat(24);
  const Y = '2'.repeat(24);

  test('additionalParams 가 먼저, 비었으면 최상위. 하나만 와도 배열로', () => {
    expect(attachmentEntriesOf({ additionalParams: { a: X }, a: Y }, 'a')).toEqual([X]);
    expect(attachmentEntriesOf({ additionalParams: { a: null }, a: Y }, 'a')).toEqual([Y]);
    expect(attachmentEntriesOf({ additionalParams: { a: [X, Y] } }, 'a')).toEqual([X, Y]);
    expect(attachmentEntriesOf({}, 'a')).toEqual([]);
    expect(attachmentEntriesOf(null, 'a')).toEqual([]);
  });

  test('칸의 종류로 id 를 꺼내고, 첨부가 아닌 값은 뺀다', () => {
    const field = { name: 'ref_video', type: 'video' };
    expect(attachmentIdsOf({ additionalParams: { ref_video: [null, { imageId: X }, {}, { videoId: Y }] } }, field)).toEqual([X, Y]);
  });

  test('참조 이미지 — 글 · 객체 모두', () => {
    expect(referenceImageIdsOf({ referenceImages: [{ imageId: X }, Y, null, {}] })).toEqual([X, Y]);
    expect(referenceImageIdsOf({ referenceImages: 'not-a-list' })).toEqual([]);
  });
});

describe('collectAttachmentRefs', () => {
  test('참조 이미지 + 첨부 필드, additionalParams 우선·최상위 대체, 모든 값 모양', () => {
    const refs = collectAttachmentRefs(workboard, {
      referenceImages: [{ imageId: MINE_UP }],
      additionalParams: { start_image: [{ imageId: MINE_GEN, image: {} }, OTHERS], ref_video: { videoId: MISSING } },
      voice: [{ audioId: MINE_UP }],
      steps: 8,
    });
    expect(refs.map((r) => [r.field, r.type, r.id])).toEqual([
      ['referenceImages', 'image', MINE_UP],
      ['start_image', 'image', MINE_GEN],
      ['start_image', 'image', OTHERS],
      ['ref_video', 'video', MISSING],
      ['voice', 'audio', MINE_UP],
    ]);
  });

  test('첨부가 없으면 빈 배열', () => {
    expect(collectAttachmentRefs(workboard, { additionalParams: { start_image: [] } })).toEqual([]);
    expect(collectAttachmentRefs(null, {})).toEqual([]);
  });
});

describe('findUnusableAttachments', () => {
  test('내 업로드·생성물은 통과, 로그는 0건도 남긴다', async () => {
    const out = await findUnusableAttachments({
      workboard, inputData: { additionalParams: { start_image: [MINE_UP, MINE_GEN] } }, ownerIds: ['me'], label: 't',
    });
    expect(out).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith('[attachmentOwnership] t: asked=2 unusable=0');
  });

  test('남의 것·없는 것·형식 오류는 각각 사유와 함께', async () => {
    const out = await findUnusableAttachments({
      workboard,
      inputData: { additionalParams: { start_image: [OTHERS], ref_video: [MISSING] }, referenceImages: [{ imageId: '../x' }] },
      ownerIds: ['me'],
    });
    expect(out.map((u) => [u.field, u.reason])).toEqual([
      ['referenceImages', 'invalid'],
      ['start_image', 'not_owned'],
      ['ref_video', 'not_found'],
    ]);
  });

  test('허용 소유자가 여럿이면 그중 하나면 통과 — 공유 프로젝트 소유자 첨부 (#923)', async () => {
    const out = await findUnusableAttachments({
      workboard, inputData: { start_image: [PROJECT_OWNER_IMG] }, ownerIds: ['me', 'owner'],
    });
    expect(out).toEqual([]);
  });

  // #1422 — 영상 · 오디오 칸에 `{ imageId: 남의 미디어 }` 를 넣으면 확인을 지나쳤다
  test.each([
    ['ref_video', 'video', { imageId: OTHERS }],
    ['ref_video', 'video', [{ imageId: OTHERS }]],
    ['voice', 'audio', { imageId: OTHERS }],
    ['ref_video', 'video', { _id: OTHERS }],
    ['ref_video', 'video', { id: OTHERS }],
    ['ref_video', 'video', OTHERS],
  ])('%s(%s) 칸에 남의 미디어를 %j 꼴로 넣어도 거절된다', async (name, type, value) => {
    const out = await findUnusableAttachments({ workboard, inputData: { additionalParams: { [name]: value } }, ownerIds: ['me'] });
    expect(out.map((u) => [u.field, u.type, u.id, u.reason])).toEqual([[name, type, OTHERS, 'not_owned']]);
  });

  test('허용 소유자가 없으면 전부 거절', async () => {
    const out = await findUnusableAttachments({ workboard, inputData: { start_image: [MINE_UP] }, ownerIds: [] });
    expect(out).toHaveLength(1);
  });
});

describe('describeUnusableAttachments', () => {
  test('라벨만, 중복 없이 — 사유는 싣지 않는다', () => {
    const message = describeUnusableAttachments([
      { label: '시작 이미지', reason: 'not_owned' },
      { label: '시작 이미지', reason: 'not_found' },
      { label: '참조 영상', reason: 'invalid' },
    ]);
    expect(message).toBe('쓸 수 없는 첨부가 있습니다: 시작 이미지, 참조 영상');
    expect(message).not.toMatch(/not_|invalid|존재|소유|남의/);
  });
});

describe('resolveAttachmentOwners — 대기열에 넣는 작업이 들고 갈 허용 소유자', () => {
  const U = 'a1'.repeat(12);
  const P = 'b2'.repeat(12);

  test('정해 주지 않으면 작업 주인 한 사람', () => {
    expect(resolveAttachmentOwners(undefined, U)).toEqual([U]);
    expect(resolveAttachmentOwners(null, U)).toEqual([U]);
    expect(resolveAttachmentOwners([], U)).toEqual([U]);
    expect(resolveAttachmentOwners('everyone', U)).toEqual([U]);
    expect(resolveAttachmentOwners({ $ne: null }, U)).toEqual([U]);
  });

  test('정해 준 범위 — id 꼴인 것만, 겹치지 않게', () => {
    expect(resolveAttachmentOwners([U, P, U, 'x', null, { $ne: 1 }], U)).toEqual([U, P]);
  });

  test("관리자가 넣는 작업은 가리지 않는다 ('any') — 정확히 그 값일 때만", () => {
    expect(resolveAttachmentOwners(ANY_OWNER, U)).toBe(ANY_OWNER);
    expect(resolveAttachmentOwners(['any'], U)).toEqual([U]);
    expect(resolveAttachmentOwners('ANY', U)).toEqual([U]);
  });
});

describe('loadAttachmentDoc — 파일을 읽기 직전의 조회', () => {
  const ME = 'a1'.repeat(12);
  const SOMEONE = 'c3'.repeat(12);
  const MY_VIDEO = '4'.repeat(24);
  const THEIR_VIDEO = '5'.repeat(24);
  beforeAll(() => {
    Object.assign(mediaModels.__owners, { [`uploaded:${MY_VIDEO}`]: ME, [`generated:${THEIR_VIDEO}`]: SOMEONE });
  });
  beforeEach(() => {
    for (const group of [mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE, mediaModels.GENERATED_MEDIA_MODELS_BY_TYPE]) {
      for (const model of Object.values(group)) model.findOne.mockClear();
    }
  });

  test('허용된 소유자의 미디어면 문서를 준다', async () => {
    expect((await loadAttachmentDoc('video', MY_VIDEO, [ME]))._id).toBe(MY_VIDEO);
    expect((await loadAttachmentDoc('video', THEIR_VIDEO, [ME, SOMEONE]))._id).toBe(THEIR_VIDEO);
  });

  test('남의 미디어는 없는 것과 같다 — 조회 조건에 소유자가 들어간다', async () => {
    expect(await loadAttachmentDoc('video', THEIR_VIDEO, [ME])).toBeNull();
    const query = mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE.video.findOne.mock.calls[0][0];
    expect(query).toEqual({ _id: THEIR_VIDEO, userId: { $in: [ME] } });
  });

  test("가리지 않는 작업('any')은 소유자 조건 없이 찾는다", async () => {
    expect((await loadAttachmentDoc('video', THEIR_VIDEO, ANY_OWNER))._id).toBe(THEIR_VIDEO);
    expect(mediaModels.GENERATED_MEDIA_MODELS_BY_TYPE.video.findOne.mock.calls[0][0]).toEqual({ _id: THEIR_VIDEO });
  });

  test.each([
    ['id 꼴이 아닌 값', 'video', '../x', [ME]],
    ['객체', 'video', { $ne: null }, [ME]],
    ['빈 값', 'video', '', [ME]],
    ['모르는 종류', 'document', MY_VIDEO, [ME]],
    ['허용 소유자 없음', 'video', MY_VIDEO, []],
    ['허용 소유자가 id 꼴이 아님', 'video', MY_VIDEO, ['me', { $ne: null }]],
    ['허용 소유자가 배열도 any 도 아님', 'video', MY_VIDEO, 'everyone'],
  ])('%s → 조회하지 않고 null', async (name, type, id, owners) => {
    expect(await loadAttachmentDoc(type, id, owners)).toBeNull();
    for (const group of [mediaModels.UPLOADED_MEDIA_MODELS_BY_TYPE, mediaModels.GENERATED_MEDIA_MODELS_BY_TYPE]) {
      for (const model of Object.values(group)) expect(model.findOne).not.toHaveBeenCalled();
    }
  });
});
