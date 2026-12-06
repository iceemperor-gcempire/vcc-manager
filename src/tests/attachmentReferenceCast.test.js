/**
 * 보낸 입력과 저장된 입력에서 같은 첨부 id 가 읽힌다 (#1422) — 실제 작업 스키마로 확인한다 (DB 는 쓰지 않는다).
 *
 * 첨부 확인과 워커는 **보낸 입력**에서 id 를 꺼내고, 재시도는 **저장된 작업 문서**에서 꺼낸다.
 * 참조 이미지(inputData.referenceImages)는 `{ imageId, method, strength }` 하위 문서 배열이라 저장할 때 꼴이 바뀐다:
 * 모르는 칸(`id`)은 사라지고, 항목마다 `_id` 가 새로 붙는다. 꺼내는 쪽이 그런 칸까지 읽으면 보낼 때는 A 를 확인하고
 * 재시도 때는 새로 붙은 `_id` 를 미디어 id 로 읽게 된다. 그래서 참조 이미지는 저장되는 칸(`imageId`)만 읽는다.
 *
 * 작업판 첨부 칸(additionalParams)은 꼴을 정하지 않은 칸(Mixed)이라 보낸 그대로 저장된다.
 */
const mongoose = require('mongoose');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { referenceImageIdsOf, attachmentIdsOf, attachmentIdOf } = require('../services/attachmentOwnership');

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const ID_RE = /^[a-f0-9]{24}$/i;

const jobWith = (inputData) => new ImageGenerationJob({
  userId: new mongoose.Types.ObjectId(),
  workboardId: new mongoose.Types.ObjectId(),
  inputData: { prompt: 'p', ...inputData },
});

// 다시 읽어 온 문서와 같은 꼴 — 저장된 값(BSON 으로 바뀐 것)에서 다시 만든다
const reloaded = (job) => ImageGenerationJob.hydrate(job.toObject());

describe('참조 이미지 — 보낸 입력과 저장된 입력', () => {
  const shapes = [
    ['정해 둔 꼴', [{ imageId: A }]],
    ['방식 · 세기와 함께', [{ imageId: A, method: 'm', strength: 0.5 }, { imageId: B }]],
    ['ObjectId 로', [{ imageId: new mongoose.Types.ObjectId(A) }]],
    ['`id` 칸으로', [{ id: A }]],
    ['`_id` 칸으로', [{ _id: A }]],
    ['빈 객체', [{}]],
    ['빈 항목', [null]],
    ['섞어서', [{ imageId: A }, { id: B }, null, {}, { _id: B }]],
    ['빈 값(null)', [{ imageId: null }]],
    ['빈 글', [{ imageId: '' }]],
    ['다른 종류의 칸 이름', [{ videoId: A }, { audioId: A }]],
    ['글로', [A]],
    ['수로', [7]],
    ['배열 안의 배열', [[{ imageId: A }]]],
    ['id 꼴이 아닌 글', [{ imageId: 'not-an-id' }]],
    ['12글자 글 (저장 쪽은 id 로 바꿔 읽는다)', [{ imageId: 'abcdefghijkl' }]],
    ['문서를 통째로', [{ imageId: { _id: A, url: '/uploads/reference/x.png' } }]],
    ['조건 객체', [{ imageId: { $ne: null } }]],
  ];

  test.each(shapes)('%s', (name, raw) => {
    const rawIds = referenceImageIdsOf({ referenceImages: raw });
    const job = jobWith({ referenceImages: raw });
    const saves = !job.validateSync();
    const acceptedByCheck = rawIds.every((id) => ID_RE.test(id));   // id 꼴이 아닌 것이 하나라도 있으면 확인이 요청을 거절한다

    if (!saves || !acceptedByCheck) return;   // 저장되지 않거나 확인이 거절하는 입력 — 아래 테스트가 따로 본다

    // 확인이 받아들이고 저장도 되는 입력: 저장 전후에 읽히는 id 가 같다
    expect(referenceImageIdsOf(job.inputData)).toEqual(rawIds);
    expect(referenceImageIdsOf(job.toObject().inputData)).toEqual(rawIds);
    expect(referenceImageIdsOf(reloaded(job).inputData)).toEqual(rawIds);
  });

  test('위 꼴들 가운데 실제로 견준 것이 있다 — 전부 건너뛰는 검사가 되지 않게', () => {
    const compared = shapes.filter(([, raw]) => {
      const rawIds = referenceImageIdsOf({ referenceImages: raw });
      return !jobWith({ referenceImages: raw }).validateSync() && rawIds.every((id) => ID_RE.test(id));
    }).map(([name]) => name);
    expect(compared).toEqual([
      '정해 둔 꼴', '방식 · 세기와 함께', 'ObjectId 로', '`id` 칸으로', '`_id` 칸으로', '빈 객체', '빈 항목', '섞어서',
      '빈 값(null)', '다른 종류의 칸 이름', '배열 안의 배열',
    ]);
  });

  test('저장할 때 붙는 하위 문서 `_id` 를 미디어 id 로 읽지 않는다', () => {
    const job = jobWith({ referenceImages: [{ id: A }, {}, { imageId: B }] });
    const stored = job.toObject().inputData.referenceImages;
    expect(stored.every((entry) => entry._id)).toBe(true);          // 항목마다 _id 가 붙었다
    expect(stored[0].imageId).toBeUndefined();                       // `id` 로 보낸 값은 사라졌다
    expect(referenceImageIdsOf(job.inputData)).toEqual([B]);
    expect(referenceImageIdsOf(reloaded(job).inputData)).toEqual([B]);
    // 읽히는 id 가운데 새로 붙은 _id 는 없다
    const subdocIds = stored.map((entry) => String(entry._id));
    for (const id of referenceImageIdsOf(reloaded(job).inputData)) expect(subdocIds).not.toContain(id);
  });

  test('글 · 수 항목은 저장되지 않는다 — 읽는 쪽도 읽지 않는다', () => {
    for (const raw of [[A], [7]]) {
      expect(referenceImageIdsOf({ referenceImages: raw })).toEqual([]);
      expect(jobWith({ referenceImages: raw }).validateSync()).toBeTruthy();
    }
  });

  test('배열 항목은 id 없는 항목으로 저장된다 — 보낼 때도 저장한 뒤에도 읽히는 id 가 없다', () => {
    const job = jobWith({ referenceImages: [[{ imageId: A }]] });
    expect(job.validateSync()).toBeUndefined();
    expect(referenceImageIdsOf({ referenceImages: [[{ imageId: A }]] })).toEqual([]);
    expect(referenceImageIdsOf(reloaded(job).inputData)).toEqual([]);
  });

  test('확인이 거절하는 꼴(id 자리에 문서 · 12글자 글)은 저장 쪽이 다른 id 로 읽을 수 있다 — 그래서 id 꼴이 아니면 거절해야 한다', () => {
    // 저장 쪽(Mongoose)은 `{ _id }` 를 그 _id 로, 12글자 글을 바이트로 읽어 id 를 만든다. 보낸 입력에서 꺼낸 값은 id 꼴이 아니다
    for (const raw of [[{ imageId: { _id: A } }], [{ imageId: 'abcdefghijkl' }]]) {
      const [rawId] = referenceImageIdsOf({ referenceImages: raw });
      expect(rawId).not.toMatch(ID_RE);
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
    const rawIds = attachmentIdsOf({ additionalParams: { slot: value } }, field);
    const job = jobWith({ additionalParams: { slot: value } });
    expect(job.validateSync()).toBeUndefined();
    expect(attachmentIdsOf(job.inputData, field)).toEqual(rawIds);
    expect(attachmentIdsOf(job.toObject().inputData, field)).toEqual(rawIds);
    expect(attachmentIdsOf(reloaded(job).inputData, field)).toEqual(rawIds);
  });

  test('저장된 값의 ObjectId 도 같은 id 로 읽힌다', () => {
    const job = jobWith({ additionalParams: { slot: [{ imageId: new mongoose.Types.ObjectId(A) }] } });
    expect(attachmentIdOf(reloaded(job).inputData.additionalParams.slot[0], 'image')).toBe(A);
  });
});
