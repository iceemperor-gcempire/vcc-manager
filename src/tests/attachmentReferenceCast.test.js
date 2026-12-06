/**
 * 작업 입력이 저장될 때의 꼴 (#1422) — 실제 작업 스키마로 확인한다 (DB 는 쓰지 않는다).
 *
 * 첨부 확인과 워커는 **보낸 입력**에서 id 를 꺼내고, 재시도 · 계속하기는 **저장된 작업 문서**에서 꺼낸다.
 * 두 값에서 읽히는 첨부는 같아야 한다. 그래서
 *   - 참조 이미지(inputData.referenceImages — `{ imageId, method, strength }` 하위 문서 배열)는 저장되는 칸(`imageId`)만 읽고,
 *   - 대기열에 넣는 자리는 실제 스키마로 바꿔 본 값과 견주어, 읽히는 첨부가 다르면 받지 않는다 (findStoredAttachmentMismatch).
 *
 * 여기는 꼴마다 실제 스키마가 어떻게 하는지를 적어 둔 표다. Mongoose 를 올려 동작이 달라지면 이 표가 깨진다 —
 * 그때도 위의 견주기는 그대로 지켜진다 (대기열에 넣는 자리의 동작은 queueAttachmentOwners.test.js 가 본다).
 *
 * 작업판 첨부 칸(additionalParams)은 꼴을 정하지 않은 칸(Mixed)이라 보낸 그대로 저장된다.
 */
const mongoose = require('mongoose');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const {
  referenceImageIdsOf, attachmentIdsOf, attachmentIdOf, findStoredAttachmentMismatch,
} = require('../services/attachmentOwnership');

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const NO_FIELDS = { additionalInputFields: [] };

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

describe('참조 이미지 — 보낸 입력과 저장될 입력', () => {
  // 결과:
  //   same    = 저장되고, 보낸 값과 저장된 값에서 같은 id 가 읽힌다
  //   differ  = 저장되지만 다르게 읽힌다 — 대기열에 넣는 자리가 받지 않는다
  //   unsaved = 스키마가 받지 않는다 (작업 기록이 만들어지지 않는다)
  // [이름, 보낸 값, 결과, 보낸 값에서 읽히는 id, 저장된 값에서 읽히는 id]
  const shapes = [
    ['정해 둔 꼴', [{ imageId: A }], 'same', [A], [A]],
    ['방식 · 세기와 함께', [{ imageId: A, method: 'm', strength: 0.5 }, { imageId: B }], 'same', [A, B], [A, B]],
    ['ObjectId 로', [{ imageId: new mongoose.Types.ObjectId(A) }], 'same', [A], [A]],
    ['대문자로 — 저장하면 소문자가 된다 (같은 id 다)', [{ imageId: A.toUpperCase() }], 'same', [A.toUpperCase()], [A]],
    ['`id` 칸으로 — 읽지 않는 칸이다', [{ id: A }], 'same', [], []],
    ['`_id` 칸으로 — 읽지 않는 칸이다', [{ _id: A }], 'same', [], []],
    ['빈 객체', [{}], 'same', [], []],
    ['빈 항목', [null], 'same', [], []],
    ['섞어서', [{ imageId: A }, { id: B }, null, {}, { _id: B }], 'same', [A], [A]],
    ['빈 값(null)', [{ imageId: null }], 'same', [], []],
    ['다른 종류의 칸 이름', [{ videoId: A }, { audioId: A }], 'same', [], []],
    ['배열 안의 배열', [[{ imageId: A }]], 'same', [], []],
    ['빈 배열', [], 'same', [], []],
    ['없음(null)', null, 'same', [], []],
    ['없음(undefined)', undefined, 'same', [], []],

    ['id 자리에 문서 — 저장 쪽은 그 문서의 _id 로 읽는다', [{ imageId: { _id: A, url: '/uploads/reference/x.png' } }], 'differ', ['[object Object]'], [A]],
    ['배열이 아닌 객체 — 저장될 때 배열로 싸인다', { imageId: A }, 'differ', [], [A]],

    ['빈 글', [{ imageId: '' }], 'unsaved', [], []],
    ['글 항목', [A], 'unsaved', [], []],
    ['수 항목', [7], 'unsaved', [], []],
    ['배열이 아닌 글', A, 'unsaved', [], []],
    ['id 꼴이 아닌 글', [{ imageId: 'not-an-id' }], 'unsaved', ['not-an-id'], []],
    ['12글자 글 — id 로 바뀌지 않는다', [{ imageId: 'abcdefghijkl' }], 'unsaved', ['abcdefghijkl'], []],
    ['조건 객체', [{ imageId: { $ne: null } }], 'unsaved', ['[object Object]'], []],
  ];

  test.each(shapes)('%s', (name, raw, expected, sentIds, storedIds) => {
    const sent = { prompt: 'p', referenceImages: raw };
    const job = jobWith({ referenceImages: raw });
    const stored = job.toObject().inputData;
    const mismatched = findStoredAttachmentMismatch({ workboard: NO_FIELDS, inputData: sent, storedInputData: stored });
    const outcome = job.validateSync() ? 'unsaved' : (mismatched.length > 0 ? 'differ' : 'same');

    expect(outcome).toBe(expected);
    expect(referenceImageIdsOf(sent)).toEqual(sentIds);
    // 저장된 값에서 읽히는 id — 문서에서 꺼내도, 다시 읽어 온 문서에서 꺼내도 같다
    expect(referenceImageIdsOf(stored)).toEqual(storedIds);
    expect(referenceImageIdsOf(job.inputData)).toEqual(storedIds);
    expect(referenceImageIdsOf(reloaded(job).inputData)).toEqual(storedIds);
    // 저장된 값을 다시 넣어도(재시도) 같은 값으로 저장된다
    expect(referenceImageIdsOf(jobWith({ referenceImages: reloaded(job).inputData.referenceImages }).toObject().inputData)).toEqual(storedIds);
  });

  test('결과별 개수 — 표에서 꼴이 빠지지 않게', () => {
    const count = (outcome) => shapes.filter(([, , expected]) => expected === outcome).length;
    expect({ same: count('same'), differ: count('differ'), unsaved: count('unsaved') }).toEqual({ same: 15, differ: 2, unsaved: 7 });
  });

  test('저장되고 같게 읽히는 꼴은 읽히는 id 가 대소문자만 다를 수 있다', () => {
    for (const [name, , expected, sentIds, storedIds] of shapes) {
      if (expected !== 'same') continue;
      expect(`${name}: ${sentIds.map((id) => id.toLowerCase())}`).toBe(`${name}: ${storedIds}`);
    }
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

  test('다르게 읽히는 꼴은 어느 쪽에서 읽혔는지와 함께 돌려준다 — 대기열에 넣는 자리가 그것으로 거절한다', () => {
    const wrapped = jobWith({ referenceImages: { imageId: A } });
    expect(Array.isArray(wrapped.toObject().inputData.referenceImages)).toBe(true);
    const onlyStored = findStoredAttachmentMismatch({
      workboard: NO_FIELDS, inputData: { referenceImages: { imageId: A } }, storedInputData: wrapped.toObject().inputData,
    });
    expect(onlyStored.map(({ field, type, id }) => ({ field, type, id }))).toEqual([{ field: 'referenceImages', type: 'image', id: A }]);

    const raw = [{ imageId: { _id: A } }];
    const both = findStoredAttachmentMismatch({
      workboard: NO_FIELDS, inputData: { referenceImages: raw }, storedInputData: jobWith({ referenceImages: raw }).toObject().inputData,
    });
    expect(both.map(({ field, id }) => `${field}:${id}`)).toEqual(['referenceImages:[object Object]', `referenceImages:${A}`]);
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
