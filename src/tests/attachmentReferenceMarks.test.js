/**
 * 참조 이미지의 "이 작업이 참조함" 기록 (#1422) — 적는 것도 거두는 것도 첨부 조회와 같은 문서에만 한다.
 *
 * 작업 입력의 첨부 id 로 미디어 문서를 **고쳐 쓰는** 자리는 이 기록뿐이다. 읽는 쪽(확인 · 워커)이 허용 소유자 범위의 조회로 문서를 고르므로,
 * 쓰는 쪽도 같은 조회가 준 문서에만 쓰고, 거둘 때는 이 작업의 기록이 실제로 적힌 문서에만 손댄다.
 *
 * 실제 모델(스키마)로 만든 문서를 쓰고, 조회 · 갱신만 메모리에서 흉내 낸다 — 조건(_id · 소유자 · 기록)을 실제로 따지고 갱신을 문서에 적용한다.
 */
const mongoose = require('mongoose');
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { ANY_OWNER, recordReferenceImages, releaseReferenceImages } = require('../services/attachmentOwnership');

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
    if (key === 'userId') return (cond && cond.$in ? cond.$in.map(String) : [String(cond)]).includes(String(doc.userId));
    if (key === 'referencedBy.jobId') return (doc.referencedBy || []).some((ref) => String(ref.jobId) === String(cond));
    if (key === 'referencedBy' && cond && typeof cond.$size === 'number') return (doc.referencedBy || []).length === cond.$size;
    throw new Error(`테스트 대역이 모르는 조건: ${key}`);
  });
}

function install(Model) {
  const store = { rows: [], writes: [] };
  stores.set(Model, store);
  jest.spyOn(Model, 'findOne').mockImplementation(async (filter) => store.rows.find((doc) => matches(doc, filter)) || null);
  jest.spyOn(Model, 'findById').mockImplementation(() => { throw new Error('소유자 조건 없는 조회를 쓰지 않는다'); });
  jest.spyOn(Model, 'findByIdAndUpdate').mockImplementation(() => { throw new Error('id 만으로 고쳐 쓰지 않는다'); });
  jest.spyOn(Model, 'updateOne').mockImplementation(async (filter, update) => {
    const doc = store.rows.find((candidate) => matches(candidate, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    for (const [op, body] of Object.entries(update)) {
      for (const [path, value] of Object.entries(body)) {
        if (op === '$push') doc[path].push(value);
        else if (op === '$pull') doc.set(path, doc[path].filter((item) => !Object.entries(value).every(([k, v]) => String(item[k]) === String(v))));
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
const record = (inputData, ownerIds = [String(ME)]) => recordReferenceImages({ inputData, ownerIds, jobId: JOB });

describe('recordReferenceImages — 조회가 준 그 문서에만 적는다', () => {
  test('내 업로드 이미지 → 그 문서에 이 작업의 기록이 남고 표시가 켜진다', async () => {
    expect(await record(refs(MINE_UP))).toBe(1);
    expect(marksOf(MINE_UP)).toEqual([String(JOB)]);
    expect(row(UploadedImage, MINE_UP).isReferenced).toBe(true);
    // 조건은 조회가 준 문서의 _id 하나다
    expect(writesTo(UploadedImage).map((write) => write.filter)).toEqual([{ _id: row(UploadedImage, MINE_UP)._id }]);
  });

  test('내 생성 이미지를 참조로 쓰면 적지 않는다 — 참조 기록은 업로드 이미지에만 둔다', async () => {
    expect(await record(refs(MINE_GEN))).toBe(0);
    expect(writesTo(UploadedImage)).toEqual([]);
    expect(writesTo(GeneratedImage)).toEqual([]);
  });

  // 조회는 허용 소유자 범위에서 내 생성물을 고른다. 같은 id 의 남의 업로드본은 조회가 고른 문서가 아니다
  test('같은 id 가 남의 업로드본과 내 생성물에 함께 있으면 남의 업로드본에 적지 않는다', async () => {
    expect(await record(refs(BOTH_SIDES))).toBe(0);
    expect(row(UploadedImage, BOTH_SIDES).referencedBy).toHaveLength(0);
    expect(row(UploadedImage, BOTH_SIDES).isReferenced).toBe(false);
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('남의 업로드 이미지 · 없는 id · id 꼴이 아닌 값 → 적지 않고, 던지지 않는다', async () => {
    expect(await record(refs(THEIRS_UP, MISSING, 'not-an-id', 'abcdefghijkl'))).toBe(0);
    expect(writesTo(UploadedImage)).toEqual([]);
    expect(row(UploadedImage, THEIRS_UP).referencedBy).toHaveLength(0);
  });

  test('섞여 있으면 조회가 준 업로드 이미지에만 적는다', async () => {
    expect(await record(refs(THEIRS_UP, MINE_UP, MINE_GEN, BOTH_SIDES, MISSING))).toBe(1);
    expect(writesTo(UploadedImage).map((write) => write.id)).toEqual([MINE_UP]);
  });

  test('허용 범위에 든 소유자(공유 프로젝트의 주인)의 업로드 이미지에는 적는다. 범위 밖이면 적지 않는다', async () => {
    expect(await record(refs(OWNERS_UP))).toBe(0);
    expect(await record(refs(OWNERS_UP), [String(ME), String(PROJECT_OWNER)])).toBe(1);
    expect(marksOf(OWNERS_UP)).toEqual([String(JOB)]);
  });

  test("가리지 않는 범위('any', 관리자가 넣은 작업)는 누구의 업로드 이미지든 적는다 — 실제로 그 이미지가 쓰인다", async () => {
    expect(await record(refs(THEIRS_UP), ANY_OWNER)).toBe(1);
    expect(marksOf(THEIRS_UP)).toEqual([String(JOB)]);
  });

  test.each([[undefined], [null], [[]], ['everyone'], [['not-an-id']]])('허용 소유자를 받지 못하면(%j) 아무것도 적지 않는다', async (owners) => {
    expect(await recordReferenceImages({ inputData: refs(MINE_UP), ownerIds: owners, jobId: JOB })).toBe(0);
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('저장되지 않는 꼴(글 · `id` · `_id` · 배열이 아닌 값)은 참조 이미지로 읽지 않는다 — 적지도 않는다', async () => {
    for (const referenceImages of [[MINE_UP], [{ id: MINE_UP }], [{ _id: MINE_UP }], { imageId: MINE_UP }, MINE_UP, [null, {}, []]]) {
      expect(await record({ referenceImages })).toBe(0);
    }
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('작업판 칸(additionalParams)의 첨부에는 적지 않는다 — 기록은 참조 이미지에만 남긴다', async () => {
    expect(await record({ additionalParams: { start_image: [{ imageId: MINE_UP }] }, start_image: MINE_UP })).toBe(0);
    expect(writesTo(UploadedImage)).toEqual([]);
  });

  test('참조 이미지가 없어도 한 줄 남긴다 — 물어본 수와 적은 수', async () => {
    await record({});
    await record(refs(MINE_UP, THEIRS_UP));
    const lines = logSpy.mock.calls.map(([line]) => line).filter((line) => line.includes('reference-marks:'));
    expect(lines).toEqual(['[attachmentOwnership] reference-marks: asked=0 recorded=0', '[attachmentOwnership] reference-marks: asked=2 recorded=1']);
  });
});

describe('releaseReferenceImages — 이 작업의 기록이 적힌 문서에만 손댄다', () => {
  const job = (inputData, id = JOB) => ({ _id: id, inputData });
  const mark = (id, ...jobIds) => {
    const doc = row(UploadedImage, id);
    for (const jobId of jobIds) doc.referencedBy.push({ jobId });
    doc.isReferenced = true;
  };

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

describe('적은 것과 거두는 것이 같은 문서다', () => {
  test('적었다가 거두면 처음 상태로 돌아온다 — 다른 문서는 한 번도 바뀌지 않는다', async () => {
    const snapshot = () => JSON.stringify(rowsOf(UploadedImage).map((doc) => doc.toObject()));
    const before = snapshot();
    const inputData = refs(MINE_UP, THEIRS_UP, BOTH_SIDES, MINE_GEN, MISSING);
    expect(await record(inputData)).toBe(1);
    expect(await releaseReferenceImages({ _id: JOB, inputData })).toBe(1);
    expect(snapshot()).toBe(before);
    expect([...new Set(writesTo(UploadedImage).map((write) => write.id))]).toEqual([MINE_UP]);
  });
});
