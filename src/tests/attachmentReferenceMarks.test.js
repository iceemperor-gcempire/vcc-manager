/**
 * 옛 작업이 업로드 이미지에 남긴 "이 작업이 참조함" 기록을 거두는 일 (#1422).
 *
 * 그 기록은 작업 입력 최상위의 참조 이미지 칸(v5 에서 없앤 입력)으로 이미지를 넣은 작업이 적어 둔 것이다.
 * 작업을 지울 때 그 작업의 기록이 실제로 적힌 문서에서만 거둔다 — 조건은 문서 id 와 이 작업의 기록 둘이다.
 *
 * 실제 모델(스키마)로 만든 문서를 쓰고, 갱신만 메모리에서 흉내 낸다 — 조건(_id · 기록)을 실제로 따지고 갱신을 문서에 적용한다.
 * 대역은 거두는 일이 쓰는 조건(_id · 이 작업의 기록 · 남은 기록 수)과 갱신($pull · $set)만 안다. 그 밖의 것을 받으면 던진다.
 */
const mongoose = require('mongoose');
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { releaseReferenceImages } = require('../services/attachmentOwnership');

const oid = (hex) => new mongoose.Types.ObjectId(hex.repeat(24 / hex.length));
const ME = oid('0a');
const SOMEONE = oid('0b');
const PROJECT_OWNER = oid('0c');
const JOB = oid('71');
const OTHER_JOB = oid('72');

const MINE_UP = 'a'.repeat(24);
const MINE_GEN = 'b'.repeat(24);
const THEIRS_UP = 'c'.repeat(24);
const OWNERS_UP = 'e'.repeat(24);
const BOTH_SIDES = 'f'.repeat(24);   // 같은 id: 업로드본은 남의 것, 생성물은 내 것
const MISSING = 'd'.repeat(24);

const stores = new Map();   // 모델 → { rows, writes }
const rowsOf = (Model) => stores.get(Model).rows;
const writesTo = (Model) => stores.get(Model).writes;
const row = (Model, id) => rowsOf(Model).find((doc) => String(doc._id) === String(id));
const marksOf = (id) => row(UploadedImage, id).referencedBy.map((ref) => String(ref.jobId));

function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '_id') return String(doc._id) === String(cond);
    if (key === 'referencedBy.jobId') return (doc.referencedBy || []).some((ref) => String(ref.jobId) === String(cond));
    if (key === 'referencedBy' && cond && typeof cond.$size === 'number') return (doc.referencedBy || []).length === cond.$size;
    throw new Error(`테스트 대역이 모르는 조건: ${key}`);
  });
}

function install(Model) {
  const store = { rows: [], writes: [] };
  stores.set(Model, store);
  jest.spyOn(Model, 'findOne').mockImplementation(() => { throw new Error('거두는 일은 문서를 읽어 오지 않는다 — 조건을 건 갱신으로만 한다'); });
  jest.spyOn(Model, 'findById').mockImplementation(() => { throw new Error('거두는 일은 문서를 읽어 오지 않는다 — 조건을 건 갱신으로만 한다'); });
  jest.spyOn(Model, 'findByIdAndUpdate').mockImplementation(() => { throw new Error('id 만으로 고쳐 쓰지 않는다'); });
  jest.spyOn(Model, 'updateOne').mockImplementation(async (filter, update) => {
    const doc = store.rows.find((candidate) => matches(candidate, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    for (const [op, body] of Object.entries(update)) {
      for (const [path, value] of Object.entries(body)) {
        if (op === '$pull') doc.set(path, doc[path].filter((item) => !Object.entries(value).every(([k, v]) => String(item[k]) === String(v))));
        else if (op === '$set') doc.set(path, value);
        else throw new Error(`테스트 대역이 모르는 갱신: ${op}`);
      }
    }
    store.writes.push({ id: String(doc._id), filter, update });
    return { matchedCount: 1, modifiedCount: 1 };
  });
}

let logSpy;
beforeEach(() => {
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  install(UploadedImage);
  install(GeneratedImage);
  rowsOf(UploadedImage).push(
    new UploadedImage({ _id: MINE_UP, userId: ME }),
    new UploadedImage({ _id: THEIRS_UP, userId: SOMEONE }),
    new UploadedImage({ _id: OWNERS_UP, userId: PROJECT_OWNER }),
    new UploadedImage({ _id: BOTH_SIDES, userId: SOMEONE }),
  );
  rowsOf(GeneratedImage).push(
    new GeneratedImage({ _id: MINE_GEN, userId: ME }),
    new GeneratedImage({ _id: BOTH_SIDES, userId: ME }),
  );
});
afterEach(() => jest.restoreAllMocks());

const refs = (...ids) => ({ referenceImages: ids.map((imageId) => ({ imageId })) });
const job = (inputData, id = JOB) => ({ _id: id, inputData });
// 옛 작업이 남긴 기록을 그 문서에 놓는다
const mark = (id, ...jobIds) => {
  const doc = row(UploadedImage, id);
  for (const jobId of jobIds) doc.referencedBy.push({ jobId });
  doc.isReferenced = true;
};

describe('releaseReferenceImages — 이 작업의 기록이 적힌 문서에만 손댄다', () => {
  test('이 작업이 적은 기록을 거두고, 남은 기록이 없으면 표시를 내린다', async () => {
    mark(MINE_UP, JOB);
    expect(await releaseReferenceImages(job(refs(MINE_UP)))).toBe(1);
    expect(marksOf(MINE_UP)).toEqual([]);
    expect(row(UploadedImage, MINE_UP).isReferenced).toBe(false);
  });

  test('다른 작업의 기록이 남아 있으면 그 기록과 표시는 그대로다', async () => {
    mark(MINE_UP, JOB, OTHER_JOB);
    expect(await releaseReferenceImages(job(refs(MINE_UP)))).toBe(1);
    expect(marksOf(MINE_UP)).toEqual([String(OTHER_JOB)]);
    expect(row(UploadedImage, MINE_UP).isReferenced).toBe(true);
  });

  // 입력에 적힌 id 의 문서라도 이 작업의 기록이 없으면 건드리지 않는다 — 남의 것이든 내 것이든
  test('이 작업의 기록이 없는 문서에는 쓰지 않는다 (다른 작업의 기록만 있는 남의 업로드본)', async () => {
    mark(THEIRS_UP, OTHER_JOB);
    const before = JSON.stringify(row(UploadedImage, THEIRS_UP).toObject());
    expect(await releaseReferenceImages(job(refs(THEIRS_UP)))).toBe(0);
    expect(JSON.stringify(row(UploadedImage, THEIRS_UP).toObject())).toBe(before);
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('기록이 하나도 없는데 표시만 켜져 있는 문서도 고치지 않는다 — 이 작업이 적은 것이 아니다', async () => {
    row(UploadedImage, BOTH_SIDES).isReferenced = true;
    expect(await releaseReferenceImages(job(refs(BOTH_SIDES, MINE_UP)))).toBe(0);
    expect(row(UploadedImage, BOTH_SIDES).isReferenced).toBe(true);
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('거두는 조건에는 늘 이 작업의 기록이 들어 있다', async () => {
    mark(MINE_UP, JOB);
    mark(OWNERS_UP, JOB);
    await releaseReferenceImages(job(refs(MINE_UP, OWNERS_UP, THEIRS_UP, MISSING)));
    const pulls = UploadedImage.updateOne.mock.calls.filter(([, update]) => update.$pull);
    expect(pulls).toHaveLength(4);
    for (const [filter, update] of pulls) {
      expect(Object.keys(filter).sort()).toEqual(['_id', 'referencedBy.jobId']);
      expect(filter['referencedBy.jobId']).toBe(JOB);
      expect(update).toEqual({ $pull: { referencedBy: { jobId: JOB } } });
    }
    // 표시를 내리는 갱신은 기록을 거둔 문서에만, 남은 기록이 없다는 조건으로 한다
    const lowers = UploadedImage.updateOne.mock.calls.filter(([, update]) => update.$set);
    expect(lowers.map(([filter]) => filter)).toEqual([
      { _id: MINE_UP, referencedBy: { $size: 0 } },
      { _id: OWNERS_UP, referencedBy: { $size: 0 } },
    ]);
  });

  test('같은 이미지를 두 번 참조한 작업 → 그 작업의 기록을 모두 거둔다', async () => {
    mark(MINE_UP, JOB, JOB, OTHER_JOB);
    expect(await releaseReferenceImages(job(refs(MINE_UP, MINE_UP)))).toBe(1);
    expect(marksOf(MINE_UP)).toEqual([String(OTHER_JOB)]);
  });

  test('저장된 입력의 id 가 ObjectId 여도 같다 (다시 읽어 온 작업 문서)', async () => {
    mark(MINE_UP, JOB);
    const stored = { referenceImages: [{ _id: oid('99'), imageId: new mongoose.Types.ObjectId(MINE_UP) }] };
    expect(await releaseReferenceImages(job(stored))).toBe(1);
    expect(marksOf(MINE_UP)).toEqual([]);
  });

  test.each([
    ['참조 이미지가 없는 작업', {}],
    ['입력이 없는 작업', undefined],
    ['id 가 없는 항목뿐', { referenceImages: [null, {}, { _id: oid('98') }] }],
    ['id 꼴이 아닌 값', { referenceImages: [{ imageId: 'not-an-id' }, { imageId: 'abcdefghijkl' }] }],
  ])('%s → 아무 문서도 조회 · 갱신하지 않고, 던지지 않는다', async (name, inputData) => {
    expect(await releaseReferenceImages(job(inputData))).toBe(0);
    expect(UploadedImage.updateOne).not.toHaveBeenCalled();
    expect(UploadedImage.findOne).not.toHaveBeenCalled();
  });

  test('생성 이미지 모델은 건드리지 않는다', async () => {
    mark(MINE_UP, JOB);
    await releaseReferenceImages(job(refs(MINE_UP, MINE_GEN, BOTH_SIDES)));
    expect(GeneratedImage.updateOne).not.toHaveBeenCalled();
    expect(writesTo(GeneratedImage)).toEqual([]);
  });

  test('갱신이 실패하면 던진다 — 호출자가 기록을 남긴 채 작업만 지우지 않게', async () => {
    mark(MINE_UP, JOB);
    UploadedImage.updateOne.mockRejectedValueOnce(new Error('db down'));
    await expect(releaseReferenceImages(job(refs(MINE_UP)))).rejects.toThrow('db down');
  });

  test('거둔 것이 없어도 한 줄 남긴다 — 물어본 수와 거둔 수', async () => {
    mark(MINE_UP, JOB);
    await releaseReferenceImages(job({}));
    await releaseReferenceImages(job(refs(MINE_UP, THEIRS_UP)));
    const lines = logSpy.mock.calls.map(([line]) => line).filter((line) => line.includes('reference-marks-release:'));
    expect(lines).toEqual(['[attachmentOwnership] reference-marks-release: asked=0 released=0', '[attachmentOwnership] reference-marks-release: asked=2 released=1']);
  });
});

describe('거두면 기록이 놓이기 전으로 돌아온다', () => {
  test('옛 작업의 기록을 거두면 그 문서는 기록이 없던 상태가 된다 — 다른 문서는 한 번도 바뀌지 않는다', async () => {
    const snapshot = () => JSON.stringify(rowsOf(UploadedImage).map((doc) => doc.toObject()));
    const before = snapshot();
    mark(MINE_UP, JOB);
    expect(snapshot()).not.toBe(before);
    expect(await releaseReferenceImages(job(refs(MINE_UP, THEIRS_UP, BOTH_SIDES, MINE_GEN, MISSING)))).toBe(1);
    expect(snapshot()).toBe(before);
    expect([...new Set(writesTo(UploadedImage).map((write) => write.id))]).toEqual([MINE_UP]);
  });
});
