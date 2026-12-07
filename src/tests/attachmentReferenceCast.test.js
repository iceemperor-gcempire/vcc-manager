/**
 * 작업 입력이 저장될 때의 꼴 (#1422) — 실제 작업 스키마로 확인한다 (DB 는 쓰지 않는다).
 *
 * 첨부 확인은 **보낸 입력**에서 id 를 꺼내고, 워커 · 재시도 · 계속하기는 **저장된 작업 문서**의 입력에서 꺼낸다.
 * 두 값에서 읽히는 첨부는 같아야 한다. 그래서 대기열에 넣는 자리는 실제 스키마로 바꿔 본 값과 견주어,
 * 읽히는 첨부가 다르면 받지 않는다 (findStoredAttachmentMismatch).
 *
 * 작업 입력 최상위의 참조 이미지 칸(inputData.referenceImages — `{ imageId, method, strength }` 하위 문서 배열)은 v5 에서 없앴다.
 * 새 작업은 그 칸에 값을 갖지 않고, 값이 실린 입력은 받지 않는다 (carriesRetiredReferenceInput). 옛 작업에는 값이 저장돼 있다.
 *
 * 여기는 꼴마다 실제 스키마가 어떻게 하는지를 적어 둔 표다. Mongoose 를 올려 동작이 달라지면 이 표가 깨진다
 * (대기열에 넣는 자리의 동작은 queueAttachmentOwners.test.js 가 본다).
 *
 * 작업판 첨부 칸(additionalParams)은 꼴을 정하지 않은 칸(Mixed)이라 보낸 그대로 저장된다.
 */
const mongoose = require('mongoose');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { GENERATED_MEDIA_MODELS_BY_TYPE, UPLOADED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const {
  referenceImageIdsOf, carriesRetiredReferenceInput, attachmentIdsOf, attachmentIdOf, findStoredAttachmentMismatch,
} = require('../services/attachmentOwnership');

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);

const jobWith = (inputData) => new ImageGenerationJob({
  userId: new mongoose.Types.ObjectId(),
  workboardId: new mongoose.Types.ObjectId(),
  inputData: { prompt: 'p', ...inputData },
});

// 다시 읽어 온 문서와 같은 꼴 — 저장된 값(BSON 으로 바뀐 것)에서 다시 만든다
const reloaded = (job) => ImageGenerationJob.hydrate(job.toObject());

let logSpy;
beforeEach(() => { logSpy = jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => logSpy.mockRestore());

describe('없어진 입력(최상위 참조 이미지) — 꼴마다의 판정과, 옛 작업에 저장된 꼴', () => {
  // 판정:
  //   accepted = 받는다 (칸이 없다 · null · 빈 목록)
  //   refused  = 값이 실렸다 — 받지 않는다
  // 저장:
  //   stored   = 스키마가 저장한다 — 이 칸을 없애기 전에는 이 꼴로 보낸 작업이 만들어졌다 (옛 작업에 남아 있을 수 있는 꼴이다)
  //   unsaved  = 스키마가 받지 않는다 (작업 기록이 만들어지지 않았다)
  // [이름, 보낸 값, 판정, 저장, 저장된 값에서 거둘 id]
  const ABSENT = Symbol('칸을 적지 않는다');
  const inputOf = (raw) => (raw === ABSENT ? {} : { referenceImages: raw });
  const shapes = [
    ['칸이 없다', ABSENT, 'accepted', 'stored', []],
    ['undefined 로 적었다 — 칸이 없는 것과 같다 (JSON 에는 실리지 않는 값이다)', undefined, 'accepted', 'stored', []],
    ['null', null, 'accepted', 'stored', []],
    ['빈 목록', [], 'accepted', 'stored', []],

    ['정해 둔 꼴', [{ imageId: A }], 'refused', 'stored', [A]],
    ['방식 · 세기와 함께', [{ imageId: A, method: 'm', strength: 0.5 }, { imageId: B }], 'refused', 'stored', [A, B]],
    ['ObjectId 로', [{ imageId: new mongoose.Types.ObjectId(A) }], 'refused', 'stored', [A]],
    ['대문자로 — 저장하면 소문자가 된다', [{ imageId: A.toUpperCase() }], 'refused', 'stored', [A]],
    ['`id` 칸으로 — 읽지 않는 칸이다', [{ id: A }], 'refused', 'stored', []],
    ['`_id` 칸으로 — 읽지 않는 칸이다', [{ _id: A }], 'refused', 'stored', []],
    ['빈 객체가 든 목록', [{}], 'refused', 'stored', []],
    ['빈 항목이 든 목록', [null], 'refused', 'stored', []],
    ['섞어서', [{ imageId: A }, { id: B }, null, {}, { _id: B }], 'refused', 'stored', [A]],
    ['빈 값(null)이 든 꼴', [{ imageId: null }], 'refused', 'stored', []],
    ['다른 종류의 칸 이름', [{ videoId: A }, { audioId: A }], 'refused', 'stored', []],
    ['배열 안의 배열', [[{ imageId: A }]], 'refused', 'stored', []],
    ['id 자리에 문서 — 그 문서의 _id 로 저장된다', [{ imageId: { _id: A, url: '/uploads/reference/x.png' } }], 'refused', 'stored', [A]],
    ['목록이 아닌 객체 — 저장될 때 목록으로 싸인다', { imageId: A }, 'refused', 'stored', [A]],
    ['빈 글 — 항목 하나짜리 목록으로 저장된다', '', 'refused', 'stored', []],
    ['0 — 항목 하나짜리 목록으로 저장된다', 0, 'refused', 'stored', []],
    ['false — 항목 하나짜리 목록으로 저장된다', false, 'refused', 'stored', []],
    ['빈 객체 — 항목 하나짜리 목록으로 저장된다', {}, 'refused', 'stored', []],

    ['빈 글이 든 꼴', [{ imageId: '' }], 'refused', 'unsaved', null],
    ['글 항목', [A], 'refused', 'unsaved', null],
    ['수 항목', [7], 'refused', 'unsaved', null],
    ['목록이 아닌 글', A, 'refused', 'unsaved', null],
    ['id 꼴이 아닌 글', [{ imageId: 'not-an-id' }], 'refused', 'unsaved', null],
    ['12글자 글 — id 로 바뀌지 않는다', [{ imageId: 'abcdefghijkl' }], 'refused', 'unsaved', null],
    ['조건 객체', [{ imageId: { $ne: null } }], 'refused', 'unsaved', null],
    ['true', true, 'refused', 'unsaved', null],
  ];
  const verdictOf = (inputData) => (carriesRetiredReferenceInput(inputData) ? 'refused' : 'accepted');

  test.each(shapes)('%s', (name, raw, verdict, storage, storedIds) => {
    expect(verdictOf({ prompt: 'p', ...inputOf(raw) })).toBe(verdict);
    const job = jobWith(inputOf(raw));
    expect(job.validateSync() ? 'unsaved' : 'stored').toBe(storage);
    if (storage !== 'stored') return;

    // 저장된 값 — 문서에서 꺼낸 것, 문서 그 자체, 다시 읽어 온 문서
    const forms = [job.toObject().inputData, job.inputData, reloaded(job).inputData];
    // **판정은 저장을 지나도 같다.** 받은 입력은 저장된 뒤에도 받는다 — 저장된 입력을 다시 넣는 길(재시도)이 이 판정에 막히지 않는다.
    // 값이 실린 채 저장된 옛 작업은 저장된 값으로도 "값이 실렸다"로 읽힌다 — 다시 돌리지 않는다
    for (const form of forms) expect(verdictOf(form)).toBe(verdict);
    // 옛 작업의 참조 기록을 거둘 id — 어느 꼴에서 꺼내도 같다
    for (const form of forms) expect(referenceImageIdsOf(form)).toEqual(storedIds);
    // 저장된 값이 응답(JSON)으로 나간 꼴은 목록이거나 null 이고, "값이 실렸다"는 거기서 "항목이 있는 목록"과 같다
    // — 화면의 계속하기 알림이 그렇게 읽는다 (frontend/src/utils/retiredReferenceInput.js 의 retiredReferenceNotice)
    const sentOut = JSON.parse(JSON.stringify(job.toObject().inputData)).referenceImages;
    expect(sentOut === null || Array.isArray(sentOut)).toBe(true);
    expect(Array.isArray(sentOut) && sentOut.length > 0 ? 'refused' : 'accepted').toBe(verdict);
  });

  test('결과별 개수 — 표에서 꼴이 빠지지 않게', () => {
    const count = (column, value) => shapes.filter((row) => row[column] === value).length;
    expect({ accepted: count(2, 'accepted'), refused: count(2, 'refused') }).toEqual({ accepted: 4, refused: 26 });
    expect({ stored: count(3, 'stored'), unsaved: count(3, 'unsaved') }).toEqual({ stored: 22, unsaved: 8 });
    // 받는 값은 모두 저장되고, 거둘 id 가 없다
    for (const [name, , verdict, storage, storedIds] of shapes) {
      if (verdict === 'accepted') expect(`${name}: ${storage} ${JSON.stringify(storedIds)}`).toBe(`${name}: stored []`);
    }
  });

  test('받는 값이 저장되는 꼴 — 없으면 빈 목록, null 은 null 그대로', () => {
    expect(jobWith({}).toObject().inputData.referenceImages).toEqual([]);
    expect(jobWith({ referenceImages: [] }).toObject().inputData.referenceImages).toEqual([]);
    expect(jobWith({ referenceImages: null }).toObject().inputData.referenceImages).toBeNull();
  });

  test('저장할 때 붙는 하위 문서 `_id` 를 미디어 id 로 읽지 않는다', () => {
    const job = jobWith({ referenceImages: [{ id: A }, {}, { imageId: B }] });
    const stored = job.toObject().inputData.referenceImages;
    expect(stored.every((entry) => entry._id)).toBe(true);          // 항목마다 _id 가 붙었다
    expect(stored[0].imageId).toBeUndefined();                       // `id` 로 보낸 값은 저장되지 않았다
    expect(referenceImageIdsOf(job.inputData)).toEqual([B]);
    expect(referenceImageIdsOf(reloaded(job).inputData)).toEqual([B]);
    // 읽히는 id 가운데 새로 붙은 _id 는 없다
    const subdocIds = stored.map((entry) => String(entry._id));
    for (const id of referenceImageIdsOf(reloaded(job).inputData)) expect(subdocIds).not.toContain(id);
  });

  test('그 칸은 첨부로 읽히지 않는다 — 판에 그 이름의 칸이 없으면 보낸 값과 저장된 값을 견줄 것이 없다', () => {
    for (const raw of [[{ imageId: A }], { imageId: A }, [{ imageId: { _id: A } }]]) {
      const stored = jobWith({ referenceImages: raw }).toObject().inputData;
      expect(findStoredAttachmentMismatch({ workboard: { additionalInputFields: [] }, inputData: { referenceImages: raw }, storedInputData: stored })).toEqual([]);
    }
  });
});

describe('작업판 첨부 칸 — 보낸 그대로 저장된다', () => {
  const cases = [
    ['image', [{ imageId: A, image: { _id: A, url: '/uploads/reference/x.png' } }]],
    ['image', { imageId: A }],
    ['image', A],
    ['image', [A, { imageId: B }, null, {}, { id: B }, { _id: A }]],
    ['video', [{ videoId: A, video: { url: '/uploads/videos/x.mp4' } }]],
    ['video', [{ imageId: A }]],
    ['video', A],
    ['audio', [{ audioId: A, audio: { url: '/uploads/audios/x.mp3' }, audioType: 'uploaded' }]],
    ['audio', [{ imageId: A }]],
    ['image', [{ imageId: { _id: A } }]],
    ['image', []],
    ['image', null],
  ];

  test.each(cases)('%s 칸의 %j', (type, value) => {
    const field = { name: 'slot', type };
    const sent = { additionalParams: { slot: value } };
    const rawIds = attachmentIdsOf(sent, field);
    const job = jobWith({ additionalParams: { slot: value } });
    expect(job.validateSync()).toBeUndefined();
    expect(attachmentIdsOf(job.inputData, field)).toEqual(rawIds);
    expect(attachmentIdsOf(job.toObject().inputData, field)).toEqual(rawIds);
    expect(attachmentIdsOf(reloaded(job).inputData, field)).toEqual(rawIds);
    expect(findStoredAttachmentMismatch({ workboard: { additionalInputFields: [field] }, inputData: sent, storedInputData: job.toObject().inputData })).toEqual([]);
  });

  test('저장된 값의 ObjectId 도 같은 id 로 읽힌다', () => {
    const job = jobWith({ additionalParams: { slot: [{ imageId: new mongoose.Types.ObjectId(A) }] } });
    expect(attachmentIdOf(reloaded(job).inputData.additionalParams.slot[0], 'image')).toBe(A);
  });

  test('대문자로 적은 id 는 대문자 그대로 저장되고, 조회는 소문자로 적은 것과 같은 문서를 찾는다', () => {
    const C = 'abcdef0123456789abcdef01';
    const field = { name: 'slot', type: 'image' };
    const job = jobWith({ additionalParams: { slot: [{ imageId: C.toUpperCase() }] } });
    expect(attachmentIdsOf(reloaded(job).inputData, field)).toEqual([C.toUpperCase()]);
    // 첨부를 찾는 조회가 쓰는 모델 전부 — 종류마다 올린 것 · 만든 것
    const models = ['image', 'video', 'audio'].flatMap((type) => [UPLOADED_MEDIA_MODELS_BY_TYPE[type], GENERATED_MEDIA_MODELS_BY_TYPE[type]]);
    expect(models).toHaveLength(6);
    for (const Model of models) {
      const lookedUp = (id) => String(Model.findOne({ _id: id }).cast()._id);
      expect(lookedUp(C)).toBe(C);
      expect(lookedUp(C.toUpperCase())).toBe(C);
    }
  });
});

describe('최상위 칸 — 스키마에 있는 칸만 저장된다', () => {
  const field = (name) => ({ name, type: 'image' });

  test('스키마에 없는 이름의 최상위 칸은 저장되지 않는다 — 보낸 값에서만 읽힌다', () => {
    const sent = { prompt: 'p', start_image: [{ imageId: A }] };
    const stored = jobWith({ start_image: [{ imageId: A }] }).toObject().inputData;
    expect(stored.start_image).toBeUndefined();
    expect(attachmentIdsOf(sent, field('start_image'))).toEqual([A]);
    expect(attachmentIdsOf(stored, field('start_image'))).toEqual([]);
    const mismatched = findStoredAttachmentMismatch({ workboard: { additionalInputFields: [field('start_image')] }, inputData: sent, storedInputData: stored });
    expect(mismatched.map(({ field: name, id }) => `${name}:${id}`)).toEqual([`start_image:${A}`]);
  });

  test('같은 칸을 additionalParams 로 보내면 그대로 저장된다', () => {
    const sent = { prompt: 'p', additionalParams: { start_image: [{ imageId: A }] } };
    const stored = jobWith({ additionalParams: { start_image: [{ imageId: A }] } }).toObject().inputData;
    expect(attachmentIdsOf(stored, field('start_image'))).toEqual([A]);
    expect(findStoredAttachmentMismatch({ workboard: { additionalInputFields: [field('start_image')] }, inputData: sent, storedInputData: stored })).toEqual([]);
  });

  test.each(['aiModel', 'imageSize', 'referenceImageMethod', 'stylePreset', 'upscaleMethod', 'seed'])(
    '꼴을 정하지 않은 최상위 칸(%s)은 보낸 그대로 저장된다',
    (name) => {
      const sent = { prompt: 'p', [name]: [{ imageId: A }] };
      const stored = jobWith({ [name]: [{ imageId: A }] }).toObject().inputData;
      expect(attachmentIdsOf(stored, field(name))).toEqual([A]);
      expect(findStoredAttachmentMismatch({ workboard: { additionalInputFields: [field(name)] }, inputData: sent, storedInputData: stored })).toEqual([]);
    },
  );
});
