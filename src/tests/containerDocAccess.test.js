/**
 * 컨테이너(프로젝트) 기준 문서 주입 로더 (#923).
 *
 * 공유 프로젝트의 독자가 실행할 때 소유자 문서가 주입되는지, 비회원에게는 막히는지,
 * 빠진 문서의 사유가 분류되는지를 검증한다.
 */

jest.mock('../models/UploadedText', () => ({ find: jest.fn(), findOne: jest.fn() }));
jest.mock('../utils/visionImages', () => ({ loadVisionImages: jest.fn().mockResolvedValue([]) }));
// 프로젝트를 읽을 수 있는지는 실제 규칙이 정한다 — 베껴 둔 판정은 실물과 어긋난다 (공개 프로젝트 분기가 빠져 있었다, #1428)
jest.mock('../middleware/auth', () => ({ userHasProjectAccess: jest.requireActual('../middleware/auth').userHasProjectAccess }));

const UploadedText = require('../models/UploadedText');
const { loadVisionImages } = require('../utils/visionImages');
const {
  allowedOwnerIds, loadRequesterContextDocs, loadRequesterSystemPromptDoc, createProjectDocSource,
  loadVisionImagesForContainer, resolveProjectTag,
} = require('../services/containerDocAccess');

// 컨테이너 범위는 로더 묶음으로만 닿는다 (#1428) — 정의에 적힌 식별자에 쓰는 길
const loadContextDocs = ({ docIds, viewer, project, label }) => createProjectDocSource({ viewer, project }).loadContext({ docIds, label });
const loadSystemPromptDoc = ({ docId, viewer, project, label }) => createProjectDocSource({ viewer, project }).loadSystemPrompt({ docId, label });

// 조회가 고른 칸(select)을 호출 순서대로 적어 둔다 — 고르지 않았으면 null (문서를 통째로 읽는다)
const selected = [];
function chainable(result) {
  const chain = {};
  const at = selected.push(null) - 1;
  chain.select = (spec) => { selected[at] = spec; return chain; };
  chain.sort = () => chain;
  chain.lean = () => chain;
  chain.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  return chain;
}

const owner = { _id: 'owner1', groupIds: [] };
const reader = { _id: 'reader1', groupIds: ['g1'] };
const outsider = { _id: 'out1', groupIds: ['g9'] };
const admin = { _id: 'adm', isAdmin: true, groupIds: [] };
const sharedProject = { _id: 'p1', userId: 'owner1', allowedGroupIds: ['g1'], tagId: 'tagP' };
const publicProject = { _id: 'p2', userId: 'owner1', allowedGroupIds: [], isPublic: true, tagId: 'tagPublic' };
const privateProject = { _id: 'p3', userId: 'owner1', allowedGroupIds: [], isPublic: false, tagId: 'tagPrivate' };

beforeEach(() => {
  jest.clearAllMocks();
  selected.length = 0;
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('allowedOwnerIds', () => {
  test('소유자 본인 → 본인만', () => {
    expect(allowedOwnerIds({ viewer: owner, project: sharedProject })).toEqual(['owner1']);
  });
  test('공유 그룹 독자 → 본인 + 프로젝트 소유자', () => {
    expect(allowedOwnerIds({ viewer: reader, project: sharedProject })).toEqual(['reader1', 'owner1']);
  });
  test('비회원 → 본인만 (소유자 문서 차단)', () => {
    expect(allowedOwnerIds({ viewer: outsider, project: sharedProject })).toEqual(['out1']);
  });
  test('admin → 본인 + 소유자', () => {
    expect(allowedOwnerIds({ viewer: admin, project: sharedProject })).toEqual(['adm', 'owner1']);
  });
  test('프로젝트 없음 → 본인만', () => {
    expect(allowedOwnerIds({ viewer: reader, project: null })).toEqual(['reader1']);
  });
  test('공개 프로젝트 → 누구든 본인 + 소유자 (#924)', () => {
    expect(allowedOwnerIds({ viewer: outsider, project: publicProject })).toEqual(['out1', 'owner1']);
    expect(allowedOwnerIds({ viewer: reader, project: publicProject })).toEqual(['reader1', 'owner1']);
  });
  test('공유하지 않은 프로젝트 → 소유자가 아니면 본인만', () => {
    expect(allowedOwnerIds({ viewer: reader, project: privateProject })).toEqual(['reader1']);
    expect(allowedOwnerIds({ viewer: owner, project: privateProject })).toEqual(['owner1']);
    expect(allowedOwnerIds({ viewer: admin, project: privateProject })).toEqual(['adm', 'owner1']);
  });
  test('요청한 사람이 없으면 아무도 없다', () => {
    expect(allowedOwnerIds({ viewer: null, project: publicProject })).toEqual([]);
  });
});

describe('컨테이너 범위 — createProjectDocSource().loadContext', () => {
  test('독자 실행: 소유자 범위로 조회하고 전부 찾으면 skipped 없음', async () => {
    UploadedText.find.mockReturnValue(chainable([{ _id: 'd1', userId: 'owner1' }, { _id: 'd2', userId: 'owner1' }]));
    const docs = await loadContextDocs({ docIds: ['d1', 'd2'], viewer: reader, project: sharedProject });
    expect(docs).toHaveLength(2);
    expect(UploadedText.find).toHaveBeenCalledTimes(1);
    expect(UploadedText.find.mock.calls[0][0]).toEqual({ _id: { $in: ['d1', 'd2'] }, userId: { $in: ['reader1', 'owner1'] } });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('asked=2 found=2'));
  });

  test('비회원 실행: 소유자 문서는 owner_not_allowed 로 분류돼 로그에 남는다', async () => {
    UploadedText.find
      .mockReturnValueOnce(chainable([]))                                   // 본 조회 — 없음
      .mockReturnValueOnce(chainable([{ _id: 'd1', userId: 'owner1' }])); // 사유 분류
    const docs = await loadContextDocs({ docIds: ['d1'], viewer: outsider, project: sharedProject });
    expect(docs).toEqual([]);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('reason=owner_not_allowed'));
    // 본 조회는 비회원 한 사람의 범위다
    expect(UploadedText.find.mock.calls[0][0]).toEqual({ _id: { $in: ['d1'] }, userId: { $in: ['out1'] } });
  });

  // 사유를 가르는 조회는 소유자 조건 없이 식별자만으로 찾는다 — 그래서 본문을 읽지 않아야 한다
  test('사유를 가르는 조회는 식별자와 소유자 칸만 읽는다', async () => {
    UploadedText.find
      .mockReturnValueOnce(chainable([]))
      .mockReturnValueOnce(chainable([{ _id: 'd1', userId: 'owner1' }]));
    await loadContextDocs({ docIds: ['d1'], viewer: outsider, project: sharedProject });
    expect(UploadedText.find.mock.calls[1][0]).toEqual({ _id: { $in: ['d1'] } });
    expect(selected).toEqual([null, '_id userId']);
  });

  test('공개 프로젝트: 비회원 실행에도 소유자 범위로 조회한다', async () => {
    UploadedText.find.mockReturnValue(chainable([{ _id: 'd1', userId: 'owner1' }]));
    expect(await loadContextDocs({ docIds: ['d1'], viewer: outsider, project: publicProject })).toHaveLength(1);
    expect(UploadedText.find.mock.calls[0][0]).toEqual({ _id: { $in: ['d1'] }, userId: { $in: ['out1', 'owner1'] } });
  });

  test('공유하지 않은 프로젝트: 독자 실행은 본인 범위다', async () => {
    UploadedText.find.mockReturnValueOnce(chainable([])).mockReturnValueOnce(chainable([{ _id: 'd1', userId: 'owner1' }]));
    expect(await loadContextDocs({ docIds: ['d1'], viewer: reader, project: privateProject })).toEqual([]);
    expect(UploadedText.find.mock.calls[0][0]).toEqual({ _id: { $in: ['d1'] }, userId: { $in: ['reader1'] } });
  });

  test('삭제된 문서는 not_found', async () => {
    UploadedText.find.mockReturnValueOnce(chainable([])).mockReturnValueOnce(chainable([]));
    await loadContextDocs({ docIds: ['gone'], viewer: owner, project: sharedProject });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('reason=not_found'));
  });

  test('빈 입력 → 조회 없이 []', async () => {
    expect(await loadContextDocs({ docIds: [], viewer: owner, project: sharedProject })).toEqual([]);
    expect(await loadContextDocs({ docIds: null, viewer: owner, project: null })).toEqual([]);
    expect(UploadedText.find).not.toHaveBeenCalled();
  });
});

describe('컨테이너 범위 — createProjectDocSource().loadSystemPrompt', () => {
  test('독자에게 소유자의 시스템 프롬프트 문서가 주입된다', async () => {
    UploadedText.findOne.mockReturnValue(chainable({ _id: 's1', userId: 'owner1', title: 'T', content: 'C' }));
    const doc = await loadSystemPromptDoc({ docId: 's1', viewer: reader, project: sharedProject });
    expect(doc.title).toBe('T');
    expect(UploadedText.findOne.mock.calls[0][0]).toEqual({ _id: 's1', userId: { $in: ['reader1', 'owner1'] } });
  });
  test('docId 없음 → null, 조회 없음', async () => {
    expect(await loadSystemPromptDoc({ docId: undefined, viewer: reader, project: sharedProject })).toBeNull();
    expect(UploadedText.findOne).not.toHaveBeenCalled();
  });
  test('못 찾으면 사유 로그', async () => {
    UploadedText.findOne.mockReturnValue(chainable(null));
    UploadedText.find.mockReturnValue(chainable([]));
    expect(await loadSystemPromptDoc({ docId: 'x', viewer: reader, project: sharedProject })).toBeNull();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('found=0'));
  });
});

// 요청으로 받은 식별자 (#1428) — 프로젝트를 읽을 수 있어도 범위는 요청한 사람 한 명이다
describe('요청자 범위 — loadRequesterContextDocs · loadRequesterSystemPromptDoc', () => {
  test('조회 조건의 소유자는 요청한 사람뿐이다', async () => {
    UploadedText.find.mockReturnValueOnce(chainable([{ _id: 'mine', userId: 'reader1' }])).mockReturnValueOnce(chainable([]));
    const docs = await loadRequesterContextDocs({ docIds: ['mine', 'd1'], viewer: reader });
    expect(docs).toHaveLength(1);
    expect(UploadedText.find.mock.calls[0][0]).toEqual({ _id: { $in: ['mine', 'd1'] }, userId: { $in: ['reader1'] } });
  });

  test('프로젝트 주인의 문서는 풀리지 않고 사유가 로그에 남는다', async () => {
    UploadedText.find
      .mockReturnValueOnce(chainable([]))
      .mockReturnValueOnce(chainable([{ _id: 'd1', userId: 'owner1' }]));
    expect(await loadRequesterContextDocs({ docIds: ['d1'], viewer: reader, label: 'job' })).toEqual([]);
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('asked=1 found=0'));
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('reason=owner_not_allowed'));
  });

  test('project 를 넘겨도 범위는 넓어지지 않는다 — 인자로 받지 않는다', async () => {
    UploadedText.find.mockReturnValue(chainable([]));
    UploadedText.findOne.mockReturnValue(chainable(null));
    await loadRequesterContextDocs({ docIds: ['d1'], viewer: reader, project: sharedProject });
    await loadRequesterSystemPromptDoc({ docId: 's1', viewer: reader, project: sharedProject });
    expect(UploadedText.find.mock.calls[0][0].userId).toEqual({ $in: ['reader1'] });
    expect(UploadedText.findOne.mock.calls[0][0]).toEqual({ _id: 's1', userId: { $in: ['reader1'] } });
  });

  test('요청한 사람을 알 수 없으면 아무 문서도 풀리지 않는다', async () => {
    UploadedText.find.mockReturnValue(chainable([]));
    await loadRequesterContextDocs({ docIds: ['d1'], viewer: null });
    expect(UploadedText.find.mock.calls[0][0].userId).toEqual({ $in: [] });
  });

  test('빈 입력 → 조회 없음', async () => {
    expect(await loadRequesterContextDocs({ docIds: [], viewer: reader })).toEqual([]);
    expect(await loadRequesterSystemPromptDoc({ docId: undefined, viewer: reader })).toBeNull();
    expect(UploadedText.find).not.toHaveBeenCalled();
    expect(UploadedText.findOne).not.toHaveBeenCalled();
  });
});

describe('loadVisionImagesForContainer', () => {
  test('소유자 범위(배열)를 loadVisionImages 에 넘긴다', async () => {
    loadVisionImages.mockResolvedValue([{ imageId: 'i1' }]);
    const out = await loadVisionImagesForContainer({ imageIds: ['i1'], viewer: reader, project: sharedProject });
    expect(out).toHaveLength(1);
    expect(loadVisionImages).toHaveBeenCalledWith(['i1'], ['reader1', 'owner1']);
  });
});

describe('resolveProjectTag', () => {
  test('읽을 수 있는 프로젝트 → tagId (독자 포함)', () => {
    expect(resolveProjectTag({ viewer: reader, project: sharedProject })).toBe('tagP');
    expect(resolveProjectTag({ viewer: owner, project: sharedProject })).toBe('tagP');
  });
  test('비회원 / 프로젝트 없음 → null', () => {
    expect(resolveProjectTag({ viewer: outsider, project: sharedProject })).toBeNull();
    expect(resolveProjectTag({ viewer: reader, project: null })).toBeNull();
  });
  test('공개 프로젝트 → 누구에게든 tagId, 공유하지 않은 프로젝트 → 소유자 · 관리자에게만', () => {
    expect(resolveProjectTag({ viewer: outsider, project: publicProject })).toBe('tagPublic');
    expect(resolveProjectTag({ viewer: outsider, project: privateProject })).toBeNull();
    expect(resolveProjectTag({ viewer: owner, project: privateProject })).toBe('tagPrivate');
    expect(resolveProjectTag({ viewer: admin, project: privateProject })).toBe('tagPrivate');
  });
});
