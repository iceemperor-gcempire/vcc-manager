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
  collectAttachmentRefs, findUnusableAttachments, findStoredAttachmentMismatch, resolveAttachmentOwners, loadAttachmentDoc, describeUnusableAttachments,
  AttachmentRefusedError,
  carriesRetiredReferenceInput, stepCarriesRetiredReferenceInput, RETIRED_REFERENCE_INPUT_GUIDE, RetiredInputError,
} = require('../services/attachmentOwnership');

const MINE_UP = 'a'.repeat(24);
const MINE_GEN = 'b'.repeat(24);
const OTHERS = 'c'.repeat(24);
const MISSING = 'd'.repeat(24);
const PROJECT_OWNER_IMG = 'e'.repeat(24);
// 같은 id 가 업로드본(남의 것)과 생성물(내 것) 양쪽에 있는 경우
const BOTH_SIDES = 'f'.repeat(24);

// 소유자 id — 읽는 쪽의 조회가 id 꼴인 소유자만 받는다
const ME = '0a'.repeat(12);
const SOMEONE_ELSE = '0b'.repeat(12);
const PROJECT_OWNER = '0c'.repeat(12);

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
    [`uploaded:${MINE_UP}`]: ME,
    [`generated:${MINE_GEN}`]: ME,
    [`uploaded:${OTHERS}`]: SOMEONE_ELSE,
    [`uploaded:${PROJECT_OWNER_IMG}`]: PROJECT_OWNER,
    [`uploaded:${BOTH_SIDES}`]: SOMEONE_ELSE,
    [`generated:${BOTH_SIDES}`]: ME,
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

  // 확인하는 쪽과 읽는 쪽이 같은 칸 목록으로 id 를 꺼낸다 (#1422)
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

  // 화면도 저장된 입력의 첨부에서 id 를 읽는다 — 계속하기에서 그 id 로 미디어를 다시 찾아 폼을 채운다 (#1419).
  // 두 쪽이 같은 사례 표를 읽는다 (frontend/src/utils/attachedMedia.test.js): 한쪽의 규칙만 바뀌면 그쪽이 깨진다.
  // 표의 값은 JSON 으로 적을 수 있는 것이다 — 화면이 받는 저장된 입력이 그렇다
  describe('화면과 함께 읽는 사례 표', () => {
    const cases = require('./fixtures/attachmentIdCases.json');

    test('표가 비어 있지 않고 세 종류를 모두 다룬다', () => {
      expect(cases.length).toBeGreaterThan(20);
      expect([...new Set(cases.map((c) => c.type))].sort()).toEqual(['audio', 'image', 'string', 'video']);
    });

    test.each(cases.map((c) => [c.name, c]))('%s', (_name, c) => {
      expect(attachmentIdOf(c.entry, c.type)).toBe(c.id);
    });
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

  // 옛 작업의 저장된 입력에서 참조 기록을 거둘 id 를 읽는다 — 실행에 쓸 id 를 읽는 함수가 아니다 (없어진 입력, 아래).
  // 작업 문서의 referenceImages 는 `{ imageId, method, strength }` 하위 문서 배열이다. 그 밖의 꼴은 저장될 때 사라지거나 다른 값이 된다
  test('참조 이미지 — 저장되는 꼴 `{ imageId }` 만 읽는다', () => {
    expect(referenceImageIdsOf({ referenceImages: [{ imageId: X }, { imageId: Y, method: 'm', strength: 0.5 }] })).toEqual([X, Y]);
    expect(referenceImageIdsOf({ referenceImages: [Y, { id: Y }, { _id: Y }, { videoId: Y }, null, {}, [X], 7, { imageId: '' }, { imageId: null }] })).toEqual([]);
    expect(referenceImageIdsOf({ referenceImages: 'not-a-list' })).toEqual([]);
    expect(referenceImageIdsOf({ referenceImages: { imageId: X } })).toEqual([]);
    expect(referenceImageIdsOf(null)).toEqual([]);
  });

  test('참조 이미지 — 저장된 입력의 ObjectId 도 읽는다', () => {
    const mongoose = require('mongoose');
    expect(referenceImageIdsOf({ referenceImages: [{ imageId: new mongoose.Types.ObjectId(X) }] })).toEqual([X]);
  });
});

describe('collectAttachmentRefs', () => {
  test('첨부는 작업판의 첨부 칸에서만 읽힌다 — additionalParams 우선·최상위 대체, 모든 값 모양', () => {
    const refs = collectAttachmentRefs(workboard, {
      // 판에 이 이름의 칸이 없다 — 없어진 입력이고, 첨부로 읽히지 않는다
      referenceImages: [{ imageId: MINE_UP }],
      additionalParams: { start_image: [{ imageId: MINE_GEN, image: {} }, OTHERS], ref_video: { videoId: MISSING } },
      voice: [{ audioId: MINE_UP }],
      steps: 8,
    });
    expect(refs.map((r) => [r.field, r.type, r.id])).toEqual([
      ['start_image', 'image', MINE_GEN],
      ['start_image', 'image', OTHERS],
      ['ref_video', 'video', MISSING],
      ['voice', 'audio', MINE_UP],
    ]);
    // 돌려주는 칸은 정해져 있다 — 읽는 쪽을 가르는 칸이 따로 없다
    expect(Object.keys(refs[0]).sort()).toEqual(['field', 'id', 'label', 'type']);
  });

  test('읽는 순서 그대로, 줄이지 않는다 — 같은 것이 두 번 읽히면 두 번 나온다. 이름이 referenceImages 인 칸도 다른 칸과 같게 한 번 읽힌다', () => {
    const wb = { additionalInputFields: [{ name: 'referenceImages', type: 'image' }, { name: 'start_image', type: 'image' }] };
    const refs = collectAttachmentRefs(wb, { additionalParams: { referenceImages: [{ imageId: MINE_UP }, { imageId: MINE_UP }], start_image: [MINE_GEN, MINE_UP, MINE_GEN] } });
    expect(refs.map((r) => [r.field, r.id])).toEqual([
      ['referenceImages', MINE_UP], ['referenceImages', MINE_UP],
      ['start_image', MINE_GEN], ['start_image', MINE_UP], ['start_image', MINE_GEN],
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
      workboard, inputData: { additionalParams: { start_image: [MINE_UP, MINE_GEN] } }, ownerIds: [ME], label: 't',
    });
    expect(out).toEqual([]);
    expect(logSpy).toHaveBeenCalledWith('[attachmentOwnership] t: asked=2 unusable=0');
  });

  test('남의 것·없는 것·형식 오류는 각각 사유와 함께', async () => {
    const out = await findUnusableAttachments({
      workboard,
      inputData: { additionalParams: { start_image: [OTHERS], ref_video: [MISSING], voice: ['../x'] } },
      ownerIds: [ME],
    });
    expect(out.map((u) => [u.field, u.reason])).toEqual([
      ['start_image', 'not_owned'],
      ['ref_video', 'not_found'],
      ['voice', 'invalid'],
    ]);
  });

  test('허용 소유자가 여럿이면 그중 하나면 통과 — 공유 프로젝트 소유자 첨부 (#923)', async () => {
    const out = await findUnusableAttachments({
      workboard, inputData: { start_image: [PROJECT_OWNER_IMG] }, ownerIds: [ME, PROJECT_OWNER],
    });
    expect(out).toEqual([]);
  });

  // 칸의 종류와 id 칸 이름이 어긋난 값도 같은 규칙으로 읽어 확인한다 (#1422)
  test.each([
    ['ref_video', 'video', { imageId: OTHERS }],
    ['ref_video', 'video', [{ imageId: OTHERS }]],
    ['voice', 'audio', { imageId: OTHERS }],
    ['ref_video', 'video', { _id: OTHERS }],
    ['ref_video', 'video', { id: OTHERS }],
    ['ref_video', 'video', OTHERS],
  ])('%s(%s) 칸에 남의 미디어를 %j 꼴로 넣어도 거절된다', async (name, type, value) => {
    const out = await findUnusableAttachments({ workboard, inputData: { additionalParams: { [name]: value } }, ownerIds: [ME] });
    expect(out.map((u) => [u.field, u.type, u.id, u.reason])).toEqual([[name, type, OTHERS, 'not_owned']]);
  });

  test('허용 소유자가 없으면 전부 거절', async () => {
    const out = await findUnusableAttachments({ workboard, inputData: { start_image: [MINE_UP] }, ownerIds: [] });
    expect(out).toHaveLength(1);
  });

  test.each([
    ['id 꼴이 아닌 소유자', ['me']],
    ['배열도 any 도 아닌 값', 'everyone'],
    ['주지 않음', undefined],
  ])('허용 소유자가 %s 이면 전부 거절 — 읽는 쪽이 못 읽는 것은 확인도 통과시키지 않는다', async (name, ownerIds) => {
    const out = await findUnusableAttachments({ workboard, inputData: { start_image: [MINE_UP] }, ownerIds });
    expect(out.map((u) => u.reason)).toEqual(['not_owned']);
  });

  test("가리지 않는 범위('any')로 물으면 있는 미디어는 누구 것이든 통과, 없는 것만 걸린다", async () => {
    const out = await findUnusableAttachments({
      workboard, inputData: { additionalParams: { start_image: [OTHERS, MINE_UP], ref_video: [MISSING] } }, ownerIds: ANY_OWNER,
    });
    expect(out.map((u) => [u.field, u.id, u.reason])).toEqual([['ref_video', MISSING, 'not_found']]);
  });
});

// #1422 — 확인과 읽기가 따로 판정하면 어긋나는 자리가 생긴다. 확인은 "읽는 쪽의 조회가 문서를 주는가"로만 판정한다
describe('확인의 판정 = 읽는 쪽의 조회 결과', () => {
  const field = { name: 'start_image', type: 'image' };
  const ids = [MINE_UP, MINE_GEN, OTHERS, MISSING, PROJECT_OWNER_IMG, BOTH_SIDES];
  const scopes = [[ME], [SOMEONE_ELSE], [ME, PROJECT_OWNER], [PROJECT_OWNER], [], ANY_OWNER];

  test.each(scopes.flatMap((ownerIds) => ids.map((id) => [JSON.stringify(ownerIds), id, ownerIds])))(
    '범위 %s · id %s — 통과 여부가 조회 결과와 같다', async (name, id, ownerIds) => {
      const readable = (await loadAttachmentDoc('image', id, ownerIds)) !== null;
      const unusable = await findUnusableAttachments({ workboard: { additionalInputFields: [field] }, inputData: { start_image: [id] }, ownerIds });
      expect(unusable.length === 0).toBe(readable);
    });

  test('같은 id 가 남의 업로드본과 내 생성물에 함께 있으면 — 읽는 쪽이 내 생성물을 주므로 확인도 통과한다', async () => {
    const doc = await loadAttachmentDoc('image', BOTH_SIDES, [ME]);
    expect(doc).toMatchObject({ kind: 'generated', userId: ME });
    expect(await findUnusableAttachments({ workboard, inputData: { start_image: [BOTH_SIDES] }, ownerIds: [ME] })).toEqual([]);
    // 남의 범위로는 그 사람의 업로드본이 나온다
    expect(await loadAttachmentDoc('image', BOTH_SIDES, [SOMEONE_ELSE])).toMatchObject({ kind: 'uploaded', userId: SOMEONE_ELSE });
  });

  test('소스 — 확인은 읽는 쪽의 조회 함수를 부르고, 소유자를 따로 견주지 않는다', () => {
    const source = require('fs').readFileSync(require.resolve('../services/attachmentOwnership'), 'utf8');
    const check = source.slice(source.indexOf('async function findUnusableAttachments('), source.indexOf('function resolveAttachmentOwners('));
    expect(check).toMatch(/await loadAttachmentDoc\(ref\.type, ref\.id, ownerIds\)/);
    expect(check).not.toMatch(/owners\.has\(|userId/);
  });
});

describe('findStoredAttachmentMismatch — 보낸 값과 저장될 값에서 읽히는 첨부', () => {
  const pairs = (refs) => refs.map(({ field, type, id }) => `${field}:${type}:${id}`);
  const compare = (inputData, storedInputData, wb = workboard) => findStoredAttachmentMismatch({ workboard: wb, inputData, storedInputData });

  test('같은 첨부가 읽히면 []', () => {
    const input = { additionalParams: { start_image: [{ imageId: MINE_GEN }], ref_video: OTHERS, voice: [{ audioId: MINE_UP }] } };
    expect(compare(input, JSON.parse(JSON.stringify(input)))).toEqual([]);
    expect(compare({}, {})).toEqual([]);
  });

  test('id 의 대소문자는 가리지 않는다 — 어느 쪽으로 적든 조회가 같은 문서를 찾는다', () => {
    expect(compare({ additionalParams: { start_image: [{ imageId: MINE_UP.toUpperCase() }] } }, { additionalParams: { start_image: [{ imageId: MINE_UP }] } })).toEqual([]);
  });

  test('보낸 값에서만 읽히는 것 · 저장될 값에서만 읽히는 것을 모두 돌려준다', () => {
    expect(pairs(compare({ start_image: [{ imageId: MINE_UP }] }, {}))).toEqual([`start_image:image:${MINE_UP}`]);
    expect(pairs(compare({}, { start_image: [{ imageId: MINE_UP }] }))).toEqual([`start_image:image:${MINE_UP}`]);
    expect(pairs(compare({ additionalParams: { voice: MINE_UP } }, { additionalParams: { voice: MINE_GEN } })))
      .toEqual([`voice:audio:${MINE_UP}`, `voice:audio:${MINE_GEN}`]);
  });

  test('같은 id 라도 종류가 다르면 다른 첨부다 — 종류마다 찾는 문서가 다르다', () => {
    // 보낸 값에서는 영상 칸의 id 로, 저장될 값에서는 오디오 칸의 id 로 읽힌다
    const sent = { ref_video: [{ videoId: MINE_UP }] };
    const stored = { voice: [{ audioId: MINE_UP }] };
    expect(pairs(compare(sent, stored))).toEqual([`ref_video:video:${MINE_UP}`, `voice:audio:${MINE_UP}`]);
  });

  // 읽히는 그대로 견준다 — 칸 · 순서 · 개수. 모음으로 줄여 견주면 아래 셋이 모두 "같다"가 된다
  const sides = (refs) => refs.map(({ field, id, side }) => `${field}:${id}:${side}`);
  const TWO_IMAGES = { additionalInputFields: [{ name: 'start_image', type: 'image' }, { name: 'end_image', type: 'image' }] };

  test('한 칸에서 읽히는 순서가 다르면 다르다 — 첫 번째 것만 쓰는 쪽이 있다', () => {
    const differ = compare({ additionalParams: { start_image: [MINE_UP, MINE_GEN] } }, { additionalParams: { start_image: [MINE_GEN, MINE_UP] } });
    expect(sides(differ)).toEqual([
      `start_image:${MINE_UP}:sent`, `start_image:${MINE_GEN}:sent`,
      `start_image:${MINE_GEN}:stored`, `start_image:${MINE_UP}:stored`,
    ]);
  });

  test('한 칸에서 읽히는 개수가 다르면 다르다 — 같은 것이 한 번 더 읽혀도', () => {
    const once = { additionalParams: { start_image: [MINE_UP] } };
    const twice = { additionalParams: { start_image: [MINE_UP, MINE_UP] } };
    expect(sides(compare(once, twice))).toEqual([`start_image:${MINE_UP}:sent`, `start_image:${MINE_UP}:stored`, `start_image:${MINE_UP}:stored`]);
    expect(compare(twice, once)).toHaveLength(3);
    expect(compare(twice, JSON.parse(JSON.stringify(twice)))).toEqual([]);
  });

  test('같은 것이 같은 순서로 읽혀도 칸이 다르면 다르다', () => {
    // 두 칸을 이어 놓으면 양쪽 다 [UP, GEN] 이다 — 칸마다 견주어야 드러난다
    const sent = { additionalParams: { start_image: [MINE_UP, MINE_GEN] } };
    const stored = { additionalParams: { start_image: [MINE_UP], end_image: [MINE_GEN] } };
    expect(sides(compare(sent, stored, TWO_IMAGES))).toEqual([
      `start_image:${MINE_UP}:sent`, `start_image:${MINE_GEN}:sent`, `start_image:${MINE_UP}:stored`,
      `end_image:${MINE_GEN}:stored`,
    ]);
    // 같은 이미지가 두 칸에 있다가 한 칸에서 사라진 것도 같다 — 남은 칸에 같은 id 가 있어도 가려지지 않는다
    const both = { end_image: MINE_UP, additionalParams: { start_image: MINE_UP } };
    expect(sides(compare(both, { additionalParams: { start_image: MINE_UP } }, TWO_IMAGES))).toEqual([`end_image:${MINE_UP}:sent`]);
  });

  test('이름이 referenceImages 인 칸도 다른 칸과 같게 견준다 — 그 이름을 따로 읽는 쪽이 없다', () => {
    const wb = { additionalInputFields: [{ name: 'referenceImages', type: 'image' }] };
    const viaField = { additionalParams: { referenceImages: [{ imageId: MINE_UP }] } };
    expect(compare(viaField, JSON.parse(JSON.stringify(viaField)), wb)).toEqual([]);
    expect(sides(compare(viaField, { additionalParams: { referenceImages: [{ imageId: MINE_GEN }] } }, wb)))
      .toEqual([`referenceImages:${MINE_UP}:sent`, `referenceImages:${MINE_GEN}:stored`]);
    // 판에 그 이름의 칸이 없으면 최상위의 값은 첨부로 읽히지 않는다 — 견줄 것이 없다 (그런 입력은 견주기 전에 없어진 입력으로 걸러진다)
    expect(compare({ referenceImages: [{ imageId: MINE_UP }] }, { referenceImages: [] })).toEqual([]);
  });

  test('이름이 같은 칸이 종류만 달라도 종류마다 따로 견준다 — 종류마다 찾는 문서가 다르다', () => {
    const wb = { additionalInputFields: [{ name: 'clip', type: 'video' }, { name: 'clip', type: 'audio' }] };
    // 보낸 값에서는 영상 칸으로만, 저장될 값에서는 오디오 칸으로만 읽힌다 (칸 이름 · 순서 · 개수는 같다)
    const differ = compare({ additionalParams: { clip: { videoId: MINE_UP } } }, { additionalParams: { clip: { audioId: MINE_UP } } }, wb);
    expect(differ.map(({ field, type, side }) => `${field}:${type}:${side}`)).toEqual(['clip:video:sent', 'clip:audio:stored']);
  });

  test('첨부 칸이 아닌 칸은 견주지 않는다', () => {
    expect(compare({ additionalParams: { steps: 20 }, note: 'a' }, { additionalParams: { steps: 30 } })).toEqual([]);
  });

  test('입력이 없어도 던지지 않는다', () => {
    expect(compare(undefined, undefined)).toEqual([]);
    expect(compare(null, { start_image: [{ imageId: MINE_UP }] })).toHaveLength(1);
    expect(findStoredAttachmentMismatch({ workboard: null, inputData: {}, storedInputData: {} })).toEqual([]);
  });

  test('한 줄 남긴다 — 양쪽 개수와 다른 것의 칸 · 종류 · 어느 쪽인지. id 는 싣지 않는다', () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      findStoredAttachmentMismatch({ workboard, inputData: {}, storedInputData: {}, label: 'shape-check' });
      findStoredAttachmentMismatch({ workboard, inputData: { start_image: MINE_UP }, storedInputData: { start_image: OTHERS }, label: 'shape-check' });
      const lines = log.mock.calls.map((args) => args.join(' ')).filter((line) => line.includes('shape-check'));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatch(/sent=0 stored=0 differ=0/);
      expect(lines[1]).toMatch(/sent=1 stored=1 differ=2/);
      expect(lines[1]).toMatch(/start_image/);
      expect(lines[1]).toMatch(/sent/);
      expect(lines[1]).toMatch(/stored/);
      expect(lines[1]).not.toContain(MINE_UP);
      expect(lines[1]).not.toContain(OTHERS);
    } finally {
      log.mockRestore();
    }
  });
});

// 작업 입력 최상위의 참조 이미지 칸은 v5 에서 없앴다 (#1422). 받는 값은 셋(칸이 없다 · null · 빈 목록)이고, 그 밖의 값이 실린 입력은 받지 않는다
describe('없어진 입력 — 작업 입력 최상위의 참조 이미지', () => {
  const X = '1'.repeat(24);

  test.each([
    ['칸이 없다', {}],
    ['undefined', { referenceImages: undefined }],
    ['null', { referenceImages: null }],
    ['빈 목록', { referenceImages: [] }],
    ['입력이 없다(null)', null],
    ['입력이 없다(undefined)', undefined],
    ['다른 칸에 같은 이름 — 작업판 칸의 값이다', { additionalParams: { referenceImages: [{ imageId: X }] } }],
  ])('받는다 — %s', (name, inputData) => {
    expect(carriesRetiredReferenceInput(inputData)).toBe(false);
  });

  test.each([
    ['정해 둔 꼴', [{ imageId: X }]],
    ['목록이 아닌 객체', { imageId: X }],
    ['글', X],
    ['빈 글', ''],
    ['0', 0],
    ['false', false],
    ['true', true],
    ['빈 객체', {}],
    ['빈 항목이 든 목록', [null]],
    ['빈 객체가 든 목록', [{}]],
    ['빈 목록이 든 목록', [[]]],
    ['읽을 id 가 없는 목록', [{ id: X }, { videoId: X }]],
  ])('받지 않는다 — %s', (name, value) => {
    expect(carriesRetiredReferenceInput({ referenceImages: value })).toBe(true);
    // 다른 칸이 무엇이든 같다
    expect(carriesRetiredReferenceInput({ prompt: 'p', additionalParams: { start_image: [X] }, referenceImages: value })).toBe(true);
  });

  test('단계 입력 — 판에 그 이름의 칸이 있으면 그 칸의 값이고, 없으면 없어진 입력이다', () => {
    const named = { additionalInputFields: [{ name: 'start_image', type: 'image' }, { name: 'referenceImages', type: 'image' }] };
    const value = { referenceImages: [{ imageId: X }], prompt: 'p' };
    expect(stepCarriesRetiredReferenceInput(named, value)).toBe(false);
    expect(stepCarriesRetiredReferenceInput(workboard, value)).toBe(true);
    expect(stepCarriesRetiredReferenceInput({ additionalInputFields: [] }, value)).toBe(true);
    expect(stepCarriesRetiredReferenceInput(null, value)).toBe(true);
    // 값이 없으면 어느 판이든 받는다
    for (const empty of [{}, { referenceImages: [] }, { referenceImages: null }, null]) {
      expect(stepCarriesRetiredReferenceInput(workboard, empty)).toBe(false);
      expect(stepCarriesRetiredReferenceInput(named, empty)).toBe(false);
    }
  });

  // 화면의 파이프라인 편집기가 같은 규칙으로 그 값을 폼에서 뺀다 — 두 쪽이 같은 사례 표를 읽는다
  // (frontend/src/utils/retiredReferenceInput.test.js). 표를 고치면 양쪽 테스트가 함께 본다
  describe('단계 입력의 사례 표 — 화면과 함께 읽는다', () => {
    const cases = require('./fixtures/retiredStepInputCases.json');

    test('표의 크기 — 사례가 빠지지 않게', () => {
      expect({ rows: cases.length, carries: cases.filter((row) => row.carries).length }).toEqual({ rows: 17, carries: 11 });
      expect(new Set(cases.map((row) => row.name)).size).toBe(cases.length);
    });

    test.each(cases.map((row) => [row.name, row]))('%s', (name, row) => {
      expect(stepCarriesRetiredReferenceInput({ additionalInputFields: row.fields }, row.inputs)).toBe(row.carries);
    });
  });

  test('거절은 정해 둔 오류 종류이고, 문구는 고정된 안내 하나다 — 대신 쓸 자리를 알린다', () => {
    const error = new RetiredInputError();
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('RetiredInputError');
    expect(error.status).toBe(400);
    expect(error.message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
    // 무엇이 없어졌는지 · 대신 어디에 넣는지 · 칸 이름을 어디서 읽는지 · 칸이 없는 판은 누가 고치는지
    for (const part of ['referenceImages', 'additionalParams', 'imageId', 'GET /api/workboards/:id', 'additionalInputFields', '관리자']) {
      expect(`${part}: ${RETIRED_REFERENCE_INPUT_GUIDE.includes(part)}`).toBe(`${part}: true`);
    }
    // 인자를 받지 않는다 — 받은 값이나 판의 칸 이름이 문구에 실리지 않는다
    expect(RetiredInputError.length).toBe(0);
    expect(new RetiredInputError('남의-값').message).toBe(RETIRED_REFERENCE_INPUT_GUIDE);
  });
});

describe('AttachmentRefusedError — 대기열에 넣는 자리의 거절', () => {
  test('검증 실패(400)이고, 문구에 사유를 싣지 않는다', () => {
    const error = new AttachmentRefusedError([{ label: '시작 이미지', reason: 'not_owned' }]);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AttachmentRefusedError');
    expect(error.status).toBe(400);
    expect(error.message).toBe('쓸 수 없는 첨부가 있습니다: 시작 이미지');
  });

  test('들고 가는 것은 칸뿐이다 — id 와 사유는 싣지 않는다', () => {
    const error = new AttachmentRefusedError([{ field: 'start_image', label: '시작 이미지', type: 'image', id: 'c'.repeat(24), reason: 'not_owned' }]);
    expect(error.unusable).toEqual([{ field: 'start_image', label: '시작 이미지', type: 'image' }]);
    expect(describeUnusableAttachments(error.unusable)).toBe(error.message);
    expect(JSON.stringify({ ...error, message: error.message })).not.toMatch(/not_owned|c{24}/);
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
