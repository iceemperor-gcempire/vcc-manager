// 히스토리 줄 쓰기 · 지우기 · 맞추기 (#1348).
// 원본과 줄을 한 번에 쓰지 못하므로 순서와 "지워지면 안 되는 줄"을 고정한다.
jest.unmock('../services/historyService');

jest.mock('../models/HistoryEntry', () => require('./setup/memoryModel').mockModel('HistoryEntry', { uniqueKey: (d) => `${d.kind}:${d.refId}` }));
jest.mock('../models/ImageGenerationJob', () => require('./setup/memoryModel').mockModel('ImageGenerationJob'));
jest.mock('../models/ConversationJob', () => require('./setup/memoryModel').mockModel('ConversationJob'));
jest.mock('../models/PipelineRun', () => require('./setup/memoryModel').mockModel('PipelineRun'));
jest.mock('../models/SequenceRun', () => require('./setup/memoryModel').mockModel('SequenceRun'));
jest.mock('../models/Workboard', () => require('./setup/memoryModel').mockModel('Workboard'));
jest.mock('../models/Pipeline', () => require('./setup/memoryModel').mockModel('Pipeline'));
jest.mock('../models/HistoryState', () => {
  const M = require('./setup/memoryModel').mockModel('HistoryState');
  const find = M.find;
  M.findOne = jest.fn((filter) => { const q = find(filter); const exec = q.exec; q.exec = async () => (await exec())[0] || null; return q; });
  return M;
});

const HistoryEntry = require('../models/HistoryEntry');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const Workboard = require('../models/Workboard');
const Pipeline = require('../models/Pipeline');
const HistoryState = require('../models/HistoryState');
const { nextId } = require('./setup/memoryModel');
const historyService = require('../services/historyService');

const ME = nextId();
const OTHER = nextId();
const ALL = [HistoryEntry, ImageGenerationJob, ConversationJob, PipelineRun, SequenceRun, Workboard, Pipeline, HistoryState];
const OLD = new Date('2026-01-01T00:00:00Z');
const NOW = new Date('2026-06-01T00:00:00Z');
const rows = (filter = {}) => HistoryEntry.docs.filter((d) => Object.entries(filter).every(([k, v]) => String(d[k]) === String(v)));
const quiet = () => jest.spyOn(console, 'error').mockImplementation(() => {});

beforeEach(() => {
  ALL.forEach((M) => { M.reset(); Object.values(M).forEach((f) => f && f.mockClear && f.mockClear()); M.now = () => NOW; });
});
afterEach(() => jest.restoreAllMocks());

describe('create — 줄 먼저, 원본 나중', () => {
  test('줄을 먼저 쓰고 원본을 만든다. 둘의 id 와 시각이 같다', async () => {
    const order = [];
    // 첫 호출만 순서를 적고, 실제 쓰기는 기본 구현에 넘긴다
    HistoryEntry.updateOne.mockImplementationOnce(async (...a) => { order.push('entry'); return HistoryEntry.updateOne(...a); });
    ImageGenerationJob.create.mockImplementationOnce(async (fields) => { order.push('source'); ImageGenerationJob.docs.push(fields); return fields; });

    const job = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: 'wb', inputData: { prompt: '고양이' }, memo: '메모' }, { outputFormat: 'video' });

    expect(order).toEqual(['entry', 'source']);
    expect(rows()).toHaveLength(1);
    const [row] = rows();
    expect(String(row.refId)).toBe(String(job._id));
    expect(row.occurredAt).toBe(job.createdAt);
    expect(row).toMatchObject({ userId: ME, kind: 'generation', mediaType: 'video', hidden: false, searchText: '고양이\n메모' });
  });

  test('id 를 먼저 정해 넘기면 그 id 를 쓴다 (대기열 항목 id)', async () => {
    const _id = nextId();
    const job = await historyService.create(ImageGenerationJob, { _id, userId: ME, inputData: {} }, { outputFormat: 'image' });
    expect(job._id).toBe(_id);
    expect(String(rows()[0].refId)).toBe(_id);
  });

  test('작업 절차 단계의 작업 · 대화는 숨김 줄이다', async () => {
    await historyService.create(ImageGenerationJob, { userId: ME, sequenceRunId: nextId(), inputData: {} }, { outputFormat: 'image' });
    await historyService.create(ConversationJob, { userId: ME, sequenceRunId: nextId(), messages: [] });
    expect(rows().map((r) => r.hidden)).toEqual([true, true]);
  });

  test('대화는 종류가 둘이다 — 채팅과 그 밖', async () => {
    await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '여행 계획' });
    await historyService.create(ConversationJob, { userId: ME, messages: [{ role: 'system', content: '지침' }, { role: 'user', content: '첫 질문' }] });
    expect(rows().map((r) => [r.kind, r.mediaType, r.searchText])).toEqual([['chat', 'text', '여행 계획'], ['conversation', 'text', '첫 질문']]);
  });

  test('실행은 파이프라인 종류다 — 작업 절차는 이름을 글에 넣는다', async () => {
    await historyService.create(PipelineRun, { userId: ME, pipelineId: nextId(), initialPrompt: '시작 글' });
    await historyService.create(SequenceRun, { userId: ME, sequenceName: '표지 만들기', initialPrompt: '봄' });
    expect(rows().map((r) => [r.kind, r.mediaType, r.searchText])).toEqual([['pipelineRun', 'pipeline', '시작 글'], ['sequenceRun', 'pipeline', '표지 만들기\n봄']]);
  });

  test('원본 만들기가 실패하면 방금 쓴 줄을 거두고 오류를 그대로 올린다', async () => {
    ConversationJob.create.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    await expect(historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 't' })).rejects.toMatchObject({ code: 11000 });
    expect(rows()).toHaveLength(0);
  });

  test('원본 만들기가 실패해도 다른 줄은 건드리지 않는다', async () => {
    const kept = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '남는 대화' });
    ConversationJob.create.mockRejectedValueOnce(new Error('db down'));
    await expect(historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 't' })).rejects.toThrow('db down');
    expect(rows().map((r) => String(r.refId))).toEqual([String(kept._id)]);
  });

  test('줄 쓰기가 실패해도 원본은 만든다 — 히스토리 때문에 생성이 실패하지 않는다', async () => {
    const err = quiet();
    HistoryEntry.updateOne.mockRejectedValueOnce(new Error('history down')).mockRejectedValueOnce(new Error('history down'));
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    expect(ImageGenerationJob.docs).toHaveLength(1);
    expect(job.userId).toBe(ME);
    expect(rows()).toHaveLength(0);
    expect(err).toHaveBeenCalled();
  });

  test('줄 쓰기가 한 번 실패했으면 원본을 만든 뒤 다시 쓴다 — 줄 없는 원본을 남기지 않는다', async () => {
    quiet();
    HistoryEntry.updateOne.mockRejectedValueOnce(new Error('history down'));
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } }, { outputFormat: 'video' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ kind: 'generation', mediaType: 'video', occurredAt: job.createdAt });
    expect(String(rows()[0].refId)).toBe(String(job._id));
  });

  test('원본 만들기가 실패했으면 다시 쓰지 않는다', async () => {
    quiet();
    HistoryEntry.updateOne.mockRejectedValueOnce(new Error('history down'));
    ImageGenerationJob.create.mockRejectedValueOnce(new Error('db down'));
    await expect(historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' })).rejects.toThrow('db down');
    expect(rows()).toHaveLength(0);
    expect(HistoryEntry.updateOne).toHaveBeenCalledTimes(1);
  });

  test('같은 원본의 줄을 두 번 쓰지 않는다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    await historyService.record('ImageGenerationJob', job, { outputFormat: 'video' });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].mediaType).toBe('image');
  });

  test('히스토리에 나오지 않는 모델이면 줄을 쓰지 않는다', async () => {
    expect(await historyService.record('Workboard', { _id: nextId(), userId: ME })).toBe(false);
    expect(rows()).toHaveLength(0);
  });
});

describe('forget — 지워진 원본의 줄만 지운다', () => {
  async function seed() {
    const mine = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const mine2 = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const theirs = await historyService.create(ImageGenerationJob, { userId: OTHER, inputData: {} }, { outputFormat: 'image' });
    return { mine, mine2, theirs };
  }
  const drop = (Model, id) => { Model.docs = Model.docs.filter((d) => String(d._id) !== String(id)); };

  test('원본이 지워진 id 의 줄만 지운다 — 같은 종류의 다른 내 줄 · 남의 줄은 남는다', async () => {
    const { mine, mine2, theirs } = await seed();
    drop(ImageGenerationJob, mine._id);
    expect(await historyService.forget('ImageGenerationJob', [mine._id])).toBe(1);
    expect(rows().map((r) => String(r.refId)).sort()).toEqual([String(mine2._id), String(theirs._id)].sort());
  });

  test('원본이 아직 있는 id 는 넘겨도 줄을 지우지 않는다 (조건부 삭제가 건너뛴 작업)', async () => {
    const { mine, mine2 } = await seed();
    drop(ImageGenerationJob, mine._id);
    expect(await historyService.forget('ImageGenerationJob', [mine._id, mine2._id])).toBe(1);
    expect(rows({ refId: mine2._id })).toHaveLength(1);
  });

  test('원본이 전부 살아 있으면 삭제를 부르지도 않는다', async () => {
    const { mine, theirs } = await seed();
    expect(await historyService.forget('ImageGenerationJob', [mine._id, theirs._id])).toBe(0);
    expect(HistoryEntry.deleteMany).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
  });

  test('다른 종류의 같은 id 줄은 남는다', async () => {
    const shared = nextId();
    await historyService.record('PipelineRun', { _id: shared, userId: ME, createdAt: OLD });
    await historyService.record('ImageGenerationJob', { _id: shared, userId: ME, createdAt: OLD, inputData: {} }, { outputFormat: 'image' });
    expect(await historyService.forget('ImageGenerationJob', [shared])).toBe(1);
    expect(rows().map((r) => r.kind)).toEqual(['pipelineRun']);
  });

  test('대화 모델은 채팅과 그 밖의 줄을 함께 본다', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    const prompt = await historyService.create(ConversationJob, { userId: ME, messages: [] });
    ConversationJob.docs = [];
    expect(await historyService.forget('ConversationJob', [chat._id, prompt._id])).toBe(2);
    expect(rows()).toHaveLength(0);
  });

  test.each([
    ['빈 배열', []],
    ['undefined', undefined],
    ['null', null],
    ['문자열 하나', '000000000000000000000001'],
    ['객체', { $ne: null }],
    ['빈 값만 든 배열', [null, undefined, '']],
  ])('id 가 %s 이면 아무것도 지우지 않는다', async (_label, ids) => {
    await seed();
    ImageGenerationJob.docs = [];
    expect(await historyService.forget('ImageGenerationJob', ids)).toBe(0);
    expect(HistoryEntry.deleteMany).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(3);
  });

  test('히스토리에 나오지 않는 모델 이름이면 아무것도 지우지 않는다', async () => {
    const { mine } = await seed();
    ImageGenerationJob.docs = [];
    expect(await historyService.forget('Workboard', [mine._id])).toBe(0);
    expect(await historyService.forget(undefined, [mine._id])).toBe(0);
    expect(rows()).toHaveLength(3);
  });

  test('원본이 남았는지 확인하지 못하면 지우지 않고, 던지지도 않는다', async () => {
    const err = quiet();
    const { mine } = await seed();
    ImageGenerationJob.find.mockImplementationOnce(() => { throw new Error('db down'); });
    expect(await historyService.forget('ImageGenerationJob', [mine._id])).toBe(0);
    expect(rows()).toHaveLength(3);
    expect(err).toHaveBeenCalled();
  });
});

describe('refresh — 검색용 글을 원본에서 다시 읽는다', () => {
  test('메모를 고치면 줄의 글이 바뀐다. 종류 · 시각 · 주인은 그대로다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '고양이' } }, { outputFormat: 'video' });
    ImageGenerationJob.docs[0].memo = '좋은 결과';
    expect(await historyService.refresh('ImageGenerationJob', job._id)).toBe(true);
    expect(rows()[0]).toMatchObject({ searchText: '고양이\n좋은 결과', mediaType: 'video', userId: ME, occurredAt: job.createdAt });
  });

  test('채팅 제목을 바꾸면 줄의 글이 바뀐다 — 다른 대화의 줄은 그대로다', async () => {
    const a = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '옛 제목' });
    await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '다른 대화' });
    ConversationJob.docs[0].title = '새 제목';
    await historyService.refresh('ConversationJob', a._id);
    expect(rows().map((r) => r.searchText)).toEqual(['새 제목', '다른 대화']);
  });

  test('원본이 없으면 아무것도 고치지 않는다 — 있던 줄도 그대로다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '고양이' } }, { outputFormat: 'image' });
    HistoryEntry.updateOne.mockClear();
    const before = JSON.stringify(rows());
    expect(await historyService.refresh('ImageGenerationJob', nextId())).toBe(false);
    expect(await historyService.refresh('Workboard', job._id)).toBe(false);
    expect(await historyService.refresh('ImageGenerationJob', undefined)).toBe(false);
    expect(HistoryEntry.updateOne).not.toHaveBeenCalled();
    expect(JSON.stringify(rows())).toBe(before);
  });

  test('줄이 빠져 있던 원본이면 줄을 만든다 (쓰기가 실패했던 작업)', async () => {
    const board = { _id: nextId(), outputFormat: 'audio' }; Workboard.docs.push(board);
    const job = { _id: nextId(), userId: ME, workboardId: board._id, createdAt: OLD, inputData: { prompt: 'p' }, memo: 'm' };
    ImageGenerationJob.docs.push(job);
    expect(await historyService.refresh('ImageGenerationJob', job._id)).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ userId: ME, kind: 'generation', mediaType: 'audio', occurredAt: OLD, searchText: 'p\nm', hidden: false });
  });

  test('줄의 주인이 원본과 어긋나 있었으면 원본의 주인으로 고친다 (남의 줄에 내 글이 적히지 않는다)', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } }, { outputFormat: 'video' });
    ImageGenerationJob.docs[0].userId = OTHER; // 복원이 같은 id 를 남의 작업으로 덮었고, 맞추기가 돌기 전이다
    ImageGenerationJob.docs[0].memo = 'm';
    await historyService.refresh('ImageGenerationJob', job._id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ userId: OTHER, searchText: 'p\nm' });
  });

  test('탭 기준 종류는 처음 값 그대로다 — 작업판의 출력 종류를 나중에 바꿔도 옛 작업은 따라 바뀌지 않는다', async () => {
    const board = { _id: nextId(), outputFormat: 'video' }; Workboard.docs.push(board);
    const job = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'p' } }, { outputFormat: 'video' });
    board.outputFormat = 'image';
    await historyService.refresh('ImageGenerationJob', job._id);
    expect(rows()[0].mediaType).toBe('video');
    await historyService.reconcile({ now: NOW, log: jest.fn(), full: true });
    expect(rows()[0].mediaType).toBe('video');
  });
});

describe('refresh — 지운 것을 되살리지 않는다 (#1388)', () => {
  test('원본을 읽은 뒤 삭제가 원본과 줄을 지웠으면, 고치기가 만든 줄은 남지 않는다', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '지울 대화' });
    const other = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '남을 대화' });
    // 고치기가 줄을 쓰기 직전에 삭제가 끼어든다: 원본 → 줄 순서로 지운다
    const write = HistoryEntry.updateOne.getMockImplementation();
    HistoryEntry.updateOne.mockImplementationOnce(async (...args) => {
      ConversationJob.docs = ConversationJob.docs.filter((d) => String(d._id) !== String(chat._id));
      await historyService.forget('ConversationJob', [chat._id]);
      return write(...args);
    });

    expect(await historyService.refresh('ConversationJob', chat._id)).toBe(false);

    expect(rows().map((r) => String(r.refId))).toEqual([String(other._id)]);
  });

  test('줄이 빠져 있던 살아 있는 원본은 지금처럼 줄을 만든다', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '대화' });
    HistoryEntry.reset();
    expect(await historyService.refresh('ConversationJob', chat._id)).toBe(true);
    expect(rows().map((r) => String(r.refId))).toEqual([String(chat._id)]);
  });

  test('줄이 이미 있으면 원본을 다시 묻지 않고, 다른 줄을 지우지 않는다', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: '대화' });
    await historyService.create(ConversationJob, { userId: OTHER, kind: 'chat', title: '남의 대화' });
    ConversationJob.exists.mockClear();
    const before = HistoryEntry.deleteOne.mock.calls.length;
    expect(await historyService.refresh('ConversationJob', chat._id)).toBe(true);
    expect(ConversationJob.exists).not.toHaveBeenCalled();
    expect(HistoryEntry.deleteOne.mock.calls.length).toBe(before);
    expect(rows()).toHaveLength(2);
  });
});

describe('reconcile — 히스토리를 원본에 맞춘다', () => {
  const at = (M, fields) => { const d = { _id: nextId(), createdAt: OLD, ...fields }; M.docs.push(d); return d; };
  const run = () => historyService.reconcile({ now: NOW, log: jest.fn() });
  const byKind = (results) => Object.fromEntries(results.map((r) => [r.kind, r]));

  test('줄 없는 원본에 줄을 만든다 — 다섯 종류 모두, 시각은 원본의 생성 시각', async () => {
    const board = at(Workboard, { outputFormat: 'video' });
    const pipeline = at(Pipeline, { name: '표지 파이프라인' });
    at(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'p' } });
    at(ConversationJob, { userId: ME, messages: [{ role: 'user', content: 'q' }] });
    at(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    at(PipelineRun, { userId: ME, pipelineId: pipeline._id, initialPrompt: '글' });
    at(SequenceRun, { userId: OTHER, sequenceName: '절차', initialPrompt: '' });

    const results = byKind(await run());

    expect(Object.values(results).map((r) => [r.kind, r.sources, r.inserted, r.removed])).toEqual([
      ['generation', 1, 1, 0], ['conversation', 1, 1, 0], ['chat', 1, 1, 0], ['pipelineRun', 1, 1, 0], ['sequenceRun', 1, 1, 0],
    ]);
    expect(rows().map((r) => [r.kind, r.mediaType, r.searchText, String(r.userId)])).toEqual([
      ['generation', 'video', 'p', ME], ['conversation', 'text', 'q', ME], ['chat', 'text', 't', ME],
      ['pipelineRun', 'pipeline', '표지 파이프라인\n글', ME], ['sequenceRun', 'pipeline', '절차', OTHER],
    ]);
    expect(rows().every((r) => r.occurredAt === OLD)).toBe(true);
  });

  test('다시 돌려도 달라지지 않는다', async () => {
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    await run();
    const before = JSON.stringify(rows());
    const again = await run();
    expect(again.map((r) => [r.inserted, r.removed])).toEqual([[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]]);
    expect(JSON.stringify(rows())).toBe(before);
  });

  test('작업판이 없는 옛 작업은 결과물로 종류를 본다 — 그것도 없으면 이미지로 두고 건수를 남긴다', async () => {
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultVideos: ['v'], resultImages: ['i'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultAudios: ['a'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: [], resultVideos: [] });
    const { generation } = byKind(await run());
    expect(rows().map((r) => r.mediaType)).toEqual(['video', 'audio', 'image', 'image']);
    expect(generation.unclassified).toBe(1);
  });

  test('작업판의 출력 종류가 결과물보다 먼저다 (실패한 영상 작업은 영상이다)', async () => {
    const board = at(Workboard, { outputFormat: 'video' });
    at(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: {}, resultImages: [] });
    const { generation } = byKind(await run());
    expect(rows()[0].mediaType).toBe('video');
    expect(generation.unclassified).toBe(0);
  });

  test('원본 없는 줄을 지운다 — 원본이 있는 줄, 다른 종류의 같은 id 줄은 남는다', async () => {
    const job = at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    HistoryEntry.now = () => OLD;
    const gone = nextId();
    await historyService.record('ImageGenerationJob', { _id: gone, userId: ME, createdAt: OLD, inputData: {} }, { outputFormat: 'image' });
    await historyService.record('ImageGenerationJob', job, { outputFormat: 'image' });
    const run2 = at(PipelineRun, { _id: gone, userId: ME });

    const results = byKind(await run());

    expect(results.generation.removed).toBe(1);
    expect(results.pipelineRun).toMatchObject({ inserted: 1, removed: 0 });
    expect(rows().map((r) => [r.kind, String(r.refId)]).sort()).toEqual([['generation', String(job._id)], ['pipelineRun', String(run2._id)]].sort());
  });

  test('방금 쓴 줄은 원본이 없어도 두고 본다 (원본 저장을 기다리는 중일 수 있다)', async () => {
    HistoryEntry.now = () => new Date(NOW.getTime() - historyService.ORPHAN_GRACE_MS + 1000);
    await historyService.record('ImageGenerationJob', { _id: nextId(), userId: ME, createdAt: NOW, inputData: {} }, { outputFormat: 'image' });
    HistoryEntry.now = () => new Date(NOW.getTime() - historyService.ORPHAN_GRACE_MS - 1000);
    await historyService.record('ImageGenerationJob', { _id: nextId(), userId: ME, createdAt: OLD, inputData: {} }, { outputFormat: 'image' });

    const { generation } = byKind(await run());

    expect(generation.removed).toBe(1);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].occurredAt).toBe(NOW);
  });

  test('채팅 대화의 줄을 "그 밖의 대화" 쪽에서 원본 없는 줄로 보고 지우지 않는다', async () => {
    HistoryEntry.now = () => OLD;
    const chat = at(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    await historyService.record('ConversationJob', chat);
    const results = byKind(await run());
    expect(results.chat.removed + results.conversation.removed).toBe(0);
    expect(rows().map((r) => r.kind)).toEqual(['chat']);
  });

  test('한 번에 읽는 양보다 많아도 전부 채운다', async () => {
    for (let i = 0; i < 1203; i++) at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    const { generation } = byKind(await run());
    expect(generation).toMatchObject({ sources: 1203, inserted: 1203 });
    expect(rows()).toHaveLength(1203);
    expect(new Set(rows().map((r) => String(r.refId))).size).toBe(1203);
  });

  test('원본 없는 줄이 한 번에 읽는 양보다 많아도 전부 지우고, 사이에 낀 살아 있는 줄은 남긴다', async () => {
    HistoryEntry.now = () => OLD;
    const alive = [];
    for (let i = 0; i < 1203; i++) {
      const _id = nextId();
      if (i % 400 === 7) alive.push(at(ImageGenerationJob, { _id, userId: ME, inputData: {}, resultImages: ['i'] }));
      await historyService.record('ImageGenerationJob', { _id, userId: ME, createdAt: OLD, inputData: {} }, { outputFormat: 'image' });
    }
    const { generation } = byKind(await run());
    expect(generation.removed).toBe(1203 - alive.length);
    expect(rows().map((r) => String(r.refId)).sort()).toEqual(alive.map((d) => String(d._id)).sort());
  });

  test('넣다가 유일 색인이 아닌 이유로 실패한 줄은 "넣지 못함"으로 센다', async () => {
    const err = quiet();
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    // 첫 줄은 검증에 걸리고 둘째 줄만 실제로 들어간다
    const realInsert = HistoryEntry.insertMany.getMockImplementation();
    HistoryEntry.insertMany.mockImplementationOnce(async (rowsToInsert) => {
      await realInsert(rowsToInsert.slice(1));
      throw Object.assign(new Error('validation'), { writeErrors: [{ index: 0, code: 121 }] });
    });
    const { generation } = byKind(await run());
    expect(generation).toMatchObject({ inserted: 1, failed: 1 });
    expect(rows()).toHaveLength(1);
    expect(err).toHaveBeenCalled();
  });

  test('색인을 확인하지 못하면 아무것도 쓰지 않는다', async () => {
    const err = quiet();
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    HistoryEntry.init.mockRejectedValueOnce(new Error('index build failed'));
    expect(await run()).toEqual([]);
    expect(rows()).toHaveLength(0);
    expect(err).toHaveBeenCalled();
  });

  test('다른 쪽이 먼저 쓴 줄(유일 색인)은 넘기고 나머지를 넣는다', async () => {
    const a = at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    // 확인과 넣기 사이에 a 의 줄이 생긴 경우
    const realFind = HistoryEntry.find.getMockImplementation();
    HistoryEntry.find.mockImplementationOnce((filter) => {
      const q = realFind(filter);
      HistoryEntry.docs.push({ _id: nextId(), kind: 'generation', refId: a._id, userId: ME, createdAt: NOW });
      return { ...q, distinct: async () => [] };
    });
    const { generation } = byKind(await run());
    expect(generation.inserted).toBe(1);
    expect(rows()).toHaveLength(2);
  });

  test('한 종류가 실패해도 나머지는 맞춘다', async () => {
    const err = quiet();
    at(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    at(ImageGenerationJob, { userId: ME, inputData: {} });
    ImageGenerationJob.find.mockImplementationOnce(() => { throw new Error('db down'); });
    const results = byKind(await run());
    expect(results.generation.error).toBe('db down');
    expect(results.chat.inserted).toBe(1);
    expect(err).toHaveBeenCalled();
  });

  test('아무것도 없어도 종류마다 건수를 로그에 남긴다', async () => {
    const log = jest.fn();
    await historyService.reconcile({ now: NOW, log });
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0][0];
    for (const kind of ['generation', 'conversation', 'chat', 'pipelineRun', 'sequenceRun']) {
      expect(line).toContain(`${kind} 원본 0 · 줄 추가 0 · 줄 삭제 0`);
    }
  });
});

describe('reconcile({ full }) — 복원 뒤: 원본대로 전부 다시 쓴다', () => {
  const at = (M, fields) => { const d = { _id: nextId(), createdAt: OLD, ...fields }; M.docs.push(d); return d; };
  const full = () => historyService.reconcile({ now: NOW, log: jest.fn(), full: true });
  const byKind = (results) => Object.fromEntries(results.map((r) => [r.kind, r]));

  test('같은 id 의 원본이 다른 주인 · 다른 내용으로 바뀌었으면 줄도 그 주인 · 그 내용이 된다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '옛 글' } }, { outputFormat: 'image' });
    // 복원이 같은 id 로 남의 작업을 덮어썼다
    Object.assign(ImageGenerationJob.docs[0], { userId: OTHER, createdAt: OLD, inputData: { prompt: '새 글' }, resultVideos: ['v'] });

    const { generation } = byKind(await full());

    expect(rows()).toHaveLength(1);
    // 종류는 처음 쓴 값(이미지) 그대로다 — 결과물이 달라졌다고 바꾸지 않는다
    expect(rows()[0]).toMatchObject({ userId: OTHER, occurredAt: OLD, searchText: '새 글', mediaType: 'image' });
    expect(String(rows()[0].refId)).toBe(String(job._id));
    expect(generation).toMatchObject({ rewritten: 1, inserted: 0, removed: 0 });
  });

  test('평소 맞추기는 주인이 어긋난 줄만 고친다 — 주인이 맞는 줄은 글이 달라도 그대로 둔다', async () => {
    await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '옛 글' } }, { outputFormat: 'image' });
    await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '둘째' } }, { outputFormat: 'image' });
    Object.assign(ImageGenerationJob.docs[0], { userId: OTHER, inputData: { prompt: '남의 글' } }); // 복원이 맞추기 전에 끊겼다
    Object.assign(ImageGenerationJob.docs[1], { inputData: { prompt: '글만 바뀜' } });
    const { generation } = byKind(await historyService.reconcile({ now: NOW, log: jest.fn() }));
    expect(rows().map((r) => [r.userId, r.searchText])).toEqual([[OTHER, '남의 글'], [ME, '둘째']]);
    expect(generation).toMatchObject({ rewritten: 1, inserted: 0, removed: 0 });
  });

  test('종류가 바뀐 대화는 옛 종류의 줄을 지우고 새 종류의 줄 하나만 남긴다', async () => {
    HistoryEntry.now = () => OLD;
    const conv = await historyService.create(ConversationJob, { userId: ME, messages: [{ role: 'user', content: 'q' }] });
    Object.assign(ConversationJob.docs[0], { kind: 'chat', title: '복원된 채팅' });

    const results = byKind(await full());

    expect(rows().map((r) => [r.kind, String(r.refId), r.searchText])).toEqual([['chat', String(conv._id), '복원된 채팅']]);
    expect(results.conversation.removed).toBe(1);
    expect(results.chat.inserted).toBe(1);
  });

  test('원본이 없어진 줄을 지운다. 원본이 있는 줄 · 남의 줄은 남는다', async () => {
    HistoryEntry.now = () => OLD;
    const kept = await historyService.create(ImageGenerationJob, { userId: OTHER, inputData: {} }, { outputFormat: 'image' });
    const gone = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    ImageGenerationJob.docs = ImageGenerationJob.docs.filter((d) => d._id !== gone._id);
    const { generation } = byKind(await full());
    expect(generation.removed).toBe(1);
    expect(rows().map((r) => [String(r.refId), r.userId])).toEqual([[String(kept._id), OTHER]]);
  });

  test('복원 뒤에도 방금 쓴 줄은 원본이 없어도 둔다 — 복원은 이미 도는 요청 · 워커를 기다리지 않는다', async () => {
    // 줄을 쓰고 원본 저장을 기다리는 생성이 있는 채로 복원 뒤 맞추기가 돈다
    await historyService.record('ImageGenerationJob', { _id: nextId(), userId: ME, createdAt: NOW, inputData: {} }, { outputFormat: 'image' });
    const { generation } = byKind(await full());
    expect(generation.removed).toBe(0);
    expect(rows()).toHaveLength(1);
  });

  test('줄이 하나도 없던 DB(옛 백업)도 전부 채운다', async () => {
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(PipelineRun, { userId: ME, initialPrompt: 'p' });
    const results = byKind(await full());
    expect([results.generation.inserted, results.pipelineRun.inserted]).toEqual([1, 1]);
    expect(rows()).toHaveLength(2);
  });

  test('다시 돌려도 달라지지 않는다', async () => {
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    await full();
    const before = JSON.stringify(rows());
    const again = byKind(await full());
    expect(again.generation).toMatchObject({ inserted: 0, rewritten: 0, removed: 0 });
    expect(JSON.stringify(rows())).toBe(before);
  });
});

describe('작업판 이름 · 채팅의 자리 (#1348 결정 4 · 7)', () => {
  test('만들 때 작업판 이름을 읽어 검색용 글에 넣는다 — 맞추기가 만드는 줄과 같다', async () => {
    const board = { _id: nextId(), name: '스케치 판', outputFormat: 'image' }; Workboard.docs.push(board);
    const job = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'p', aiModel: 'model-a' } });
    const made = JSON.stringify(rows()[0]);
    expect(rows()[0]).toMatchObject({ searchText: '스케치 판\nmodel-a\np', mediaType: 'image' });
    // 줄을 지우고 맞추기로 다시 만들어도 같은 글 · 같은 종류다
    HistoryEntry.docs = [];
    await historyService.reconcile({ now: NOW, log: jest.fn() });
    expect(rows()[0]).toMatchObject({ searchText: JSON.parse(made).searchText, mediaType: 'image', refId: job._id });
  });

  test('호출하는 쪽이 준 값이 읽은 값보다 먼저다', async () => {
    const board = { _id: nextId(), name: '판', outputFormat: 'image' }; Workboard.docs.push(board);
    await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: {} }, { outputFormat: 'video' });
    expect(rows()[0].mediaType).toBe('video');
  });

  test('채팅 줄의 자리는 마지막으로 쓴 시각이다 — 턴이 끝나 다시 읽으면 맨 위로 온다', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 't', createdAt: OLD, updatedAt: OLD });
    const other = await historyService.create(ConversationJob, { userId: ME, messages: [], createdAt: OLD });
    expect(rows().map((r) => r.occurredAt)).toEqual([OLD, OLD]);
    ConversationJob.docs.forEach((d) => { d.updatedAt = NOW; }); // 둘 다 방금 고쳐졌다
    await historyService.refresh('ConversationJob', chat._id);
    await historyService.refresh('ConversationJob', other._id);
    expect(rows({ kind: 'chat' })[0].occurredAt).toBe(NOW);
    // 채팅이 아닌 대화는 만든 시각 그대로다
    expect(rows({ kind: 'conversation' })[0].occurredAt).toBe(OLD);
  });
});

describe('이름을 읽는 조회 — 줄 쓰기를 막지 않는다', () => {
  test('호출하는 쪽이 이름을 다 넘겼으면 작업판을 다시 조회하지 않는다', async () => {
    Workboard.find.mockClear();
    await historyService.create(ImageGenerationJob, { userId: ME, workboardId: nextId(), inputData: { prompt: 'p' } }, { outputFormat: 'image', workboardName: '넘긴 이름' });
    expect(Workboard.find).not.toHaveBeenCalled();
    expect(rows()[0].searchText).toBe('넘긴 이름\np');
  });

  test('일부만 넘겼으면 조회해서 채운다', async () => {
    const board = { _id: nextId(), name: '읽은 이름', outputFormat: 'video' }; Workboard.docs.push(board);
    await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'p' } }, { outputFormat: 'image' });
    expect(rows()[0]).toMatchObject({ searchText: '읽은 이름\np', mediaType: 'image' });
  });

  test('조회가 실패해도 이름 없는 기본 줄을 쓴다 — 줄 없는 원본을 만들지 않는다', async () => {
    const err = quiet();
    Workboard.find.mockImplementationOnce(() => { throw new Error('db slow'); });
    const job = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: nextId(), inputData: { prompt: 'p' } });
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ searchText: 'p', refId: job._id });
    expect(err).toHaveBeenCalled();
  });
});

describe('채팅 줄의 자리가 원본과 어긋났으면 평소 맞추기가 고친다', () => {
  test('턴 도중 서버가 내려가 마지막 갱신을 못 쓴 채팅 — 다음 시작에서 원본의 갱신 시각으로', async () => {
    const chat = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 't', createdAt: OLD, updatedAt: OLD });
    const quiet2 = await historyService.create(ConversationJob, { userId: ME, kind: 'chat', title: 'u', createdAt: OLD, updatedAt: OLD });
    ConversationJob.docs[0].updatedAt = NOW; // 하트비트 · 중간 저장으로 원본만 앞서갔다
    const results = await historyService.reconcile({ now: NOW, log: jest.fn() });
    expect(rows({ refId: chat._id })[0].occurredAt).toBe(NOW);
    expect(rows({ refId: quiet2._id })[0].occurredAt).toBe(OLD);
    expect(results.find((r) => r.kind === 'chat')).toMatchObject({ rewritten: 1, inserted: 0, removed: 0 });
  });

  test('자리를 따로 정하지 않는 종류는 갱신 시각이 달라도 다시 쓰지 않는다', async () => {
    await historyService.create(ImageGenerationJob, { userId: ME, inputData: {}, createdAt: OLD });
    ImageGenerationJob.docs[0].updatedAt = NOW;
    const results = await historyService.reconcile({ now: NOW, log: jest.fn() });
    expect(results.find((r) => r.kind === 'generation').rewritten).toBe(0);
  });
});

describe('줄을 만드는 규칙이 바뀌면 옛 줄을 다시 쓴다', () => {
  test('옛 판의 줄은 평소 맞추기가 원본대로 다시 쓴다 — 지금 판의 줄은 그대로 둔다', async () => {
    const board = { _id: nextId(), name: '판', outputFormat: 'image' }; Workboard.docs.push(board);
    const stale = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'p' } });
    const fresh = await historyService.create(ImageGenerationJob, { userId: ME, workboardId: board._id, inputData: { prompt: 'q' } });
    // 옛 규칙으로 만든 줄: 판 번호가 낮고 글에 작업판 이름이 없다
    Object.assign(HistoryEntry.docs[0], { v: 1, searchText: 'p' });
    HistoryEntry.docs[1].searchText = '손대면 안 되는 글';

    const [generation] = await historyService.reconcile({ now: NOW, log: jest.fn() });

    expect(rows({ refId: stale._id })[0]).toMatchObject({ searchText: '판\np', v: 2 });
    expect(rows({ refId: fresh._id })[0].searchText).toBe('손대면 안 되는 글');
    expect(generation).toMatchObject({ rewritten: 1, inserted: 0, removed: 0 });
  });

  test('판 번호가 없는 줄(처음 만든 줄)도 다시 쓴다. 다시 돌리면 더 고치지 않는다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } });
    delete HistoryEntry.docs[0].v;
    const first = await historyService.reconcile({ now: NOW, log: jest.fn() });
    const second = await historyService.reconcile({ now: NOW, log: jest.fn() });
    expect(rows({ refId: job._id })[0].v).toBe(2);
    expect([first[0].rewritten, second[0].rewritten]).toEqual([1, 0]);
  });
});

describe('idsOf — 지우기 전에 원본 id 를 읽어 둔다', () => {
  test('조건에 맞는 id 를 돌려준다', async () => {
    const a = await historyService.create(PipelineRun, { userId: ME, projectId: 'p1' });
    await historyService.create(PipelineRun, { userId: ME, projectId: 'p2' });
    expect((await historyService.idsOf(PipelineRun, { projectId: 'p1' })).map(String)).toEqual([String(a._id)]);
  });

  test('읽지 못하면 빈 목록이다 — 삭제를 막지 않는다', async () => {
    const err = quiet();
    PipelineRun.find.mockImplementationOnce(() => { throw new Error('db down'); });
    expect(await historyService.idsOf(PipelineRun, { projectId: 'p1' })).toEqual([]);
    expect(err).toHaveBeenCalled();
  });
});

describe('ensureBuilt — 서버가 뜰 때', () => {
  const state = () => HistoryState.docs.find((d) => d.key === 'build') || {};
  const at = (M, fields) => { const d = { _id: nextId(), createdAt: OLD, ...fields }; M.docs.push(d); return d; };
  // ObjectId 는 만든 시각 순이다 — 그 시각의 id 를 만든다
  const idAt = (date) => require('mongoose').Types.ObjectId.createFromTime(Math.floor(date.getTime() / 1000)).toString().slice(0, 8) + nextId().slice(8);
  const built = () => HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: historyService.ROW_VERSION, needsFull: false });

  test('처음(판이 적혀 있지 않다): 기존 기록을 전부 옮기고 판을 적는다', async () => {
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ConversationJob, { userId: ME, kind: 'chat', title: 't' });
    const out = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(out).toMatchObject({ ran: 'build', complete: true });
    expect(rows()).toHaveLength(2);
    // 표시는 세운 적이 없다 — 첫 이전(전체 다시 쓰기 아님)은 표시를 건드리지 않는다 (실제 모델은 기본값 false 로 만든다)
    expect(state()).toMatchObject({ builtVersion: historyService.ROW_VERSION });
    expect(state().needsFull).toBeFalsy();
  });

  test('판이 같으면 최근 원본만 본다 — 오래된 원본은 기록이 빠져 있어도 훑지 않는다', async () => {
    built();
    at(ImageGenerationJob, { _id: idAt(OLD), userId: ME, inputData: {}, resultImages: ['i'] }); // 오래전 원본, 기록 없음
    const recent = at(ImageGenerationJob, { _id: idAt(new Date(NOW.getTime() - 3600e3)), userId: ME, inputData: {}, resultImages: ['i'], createdAt: NOW }); // 한 시간 전, 기록 없음
    const log = jest.fn();
    const out = await historyService.ensureBuilt({ log, now: NOW });
    expect(out.ran).toBe('recent');
    expect(rows().map((r) => String(r.refId))).toEqual([String(recent._id)]);
    expect(log.mock.calls[0][0]).toMatch(/최근 7일.*빠진 기록 추가 1/);
  });

  test('최근 것만 볼 때는 원본 없는 기록을 지우지 않는다 (목록이 만났을 때 지운다)', async () => {
    built();
    HistoryEntry.now = () => OLD;
    await historyService.record('ImageGenerationJob', { _id: nextId(), userId: ME, createdAt: OLD, inputData: {} }, { outputFormat: 'image' });
    await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(rows()).toHaveLength(1);
  });

  test('최근 원본이 없어도 한 줄 남긴다 (0건)', async () => {
    built();
    const log = jest.fn();
    await historyService.ensureBuilt({ log, now: NOW });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toContain('원본 0 · 빠진 기록 추가 0 · 고침 0');
  });

  test('판이 낮으면(규칙이 바뀐 배포) 옛 기록을 다시 쓰고 판을 올린다', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } }, { outputFormat: 'image', workboardName: '판' });
    Object.assign(HistoryEntry.docs[0], { v: 1, searchText: 'p' });
    HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: 1 });
    const out = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(out.ran).toBe('build');
    expect(rows({ refId: job._id })[0].v).toBe(historyService.ROW_VERSION);
    expect(state().builtVersion).toBe(historyService.ROW_VERSION);
  });

  test('한 종류라도 실패하면 판을 적지 않는다 — 다음 시작에서 다시 맞춘다', async () => {
    quiet();
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    ImageGenerationJob.find.mockImplementationOnce(() => { throw new Error('db down'); });
    const out = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(out).toMatchObject({ ran: 'build', complete: false });
    expect(state().builtVersion || 0).toBe(0);
    const again = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(again).toMatchObject({ ran: 'build', complete: true });
    expect(rows()).toHaveLength(1);
    expect(state().builtVersion).toBe(historyService.ROW_VERSION);
  });

  test('검증에 걸려 들어가지 않은 줄이 있으면 판을 적지 않는다', async () => {
    quiet();
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    at(ImageGenerationJob, { userId: ME, inputData: {}, resultImages: ['i'] });
    const realInsert = HistoryEntry.insertMany.getMockImplementation();
    HistoryEntry.insertMany.mockImplementationOnce((list) => realInsert(list.slice(1))); // 한 줄이 오류 없이 빠진다
    const out = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(out.complete).toBe(false);
    expect(out.results.find((r) => r.kind === 'generation')).toMatchObject({ inserted: 1, failed: 1 });
    expect(state().builtVersion || 0).toBe(0);
  });
});

describe('맞추기가 도는 동안 복원이 시작되면 "전부 다시 써야 한다" 표시를 내리지 않는다 (#1388)', () => {
  const state = () => HistoryState.docs.find((d) => d.key === 'build') || {};

  test('수동 전체 맞추기 도중 복원이 표시를 세웠으면, 맞추기가 끝나도 표시가 남는다', async () => {
    HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: historyService.ROW_VERSION, needsFull: false });
    await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } }, { outputFormat: 'image' });
    // 맞추기가 원본을 읽는 도중 복원이 시작한다
    const find = ImageGenerationJob.find.getMockImplementation();
    ImageGenerationJob.find.mockImplementationOnce((...args) => { historyService.requireFullRebuild(); return find(...args); });

    const out = await historyService.rebuild({ full: true, log: jest.fn(), now: NOW });

    expect(out.complete).toBe(true);
    expect(state()).toMatchObject({ needsFull: true });
  });

  test('끼어든 복원이 없으면 전체 맞추기가 표시를 내린다. 평소 맞추기(전체 아님)는 표시를 건드리지 않는다', async () => {
    HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: 0, needsFull: true });
    await historyService.rebuild({ log: jest.fn(), now: NOW });
    expect(state()).toMatchObject({ needsFull: true, builtVersion: historyService.ROW_VERSION });
    await historyService.rebuild({ full: true, log: jest.fn(), now: NOW });
    expect(state()).toMatchObject({ needsFull: false });
  });
});

describe('복원 뒤 맞추기 — 복원 전에 쓴 원본 없는 줄은 바로 지운다 (#1388)', () => {
  const START = new Date(NOW.getTime() - 2 * 60 * 1000); // 복원을 2분 전에 시작했다
  const orphanAt = async (when) => {
    HistoryEntry.now = () => when;
    const id = nextId();
    await historyService.record('ImageGenerationJob', { _id: id, userId: ME, createdAt: when, inputData: {} }, { outputFormat: 'image' });
    return String(id);
  };
  const left = () => rows().map((r) => String(r.refId)).sort();

  test('복원 시작 전에 쓴 줄은 10분이 안 됐어도 지운다. 시작 뒤에 쓴 줄은 두고 본다', async () => {
    const before = await orphanAt(new Date(START.getTime() - 60 * 1000));
    const during = await orphanAt(new Date(START.getTime() + 30 * 1000));
    const alive = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: 'p' } }, { outputFormat: 'image' });

    const out = await historyService.rebuild({ full: true, log: jest.fn(), now: NOW, settledBefore: START });

    expect(out.results.find((r) => r.kind === 'generation').removed).toBe(1);
    expect(left()).toEqual([during, String(alive._id)].sort());
    expect(left()).not.toContain(before);
  });

  test('관리자의 수동 맞추기(시각 없음)는 방금 쓴 줄을 지우지 않는다 — 만드는 중인 작업의 줄이다', async () => {
    const fresh = await orphanAt(new Date(NOW.getTime() - 60 * 1000));
    const out = await historyService.rebuild({ full: true, log: jest.fn(), now: NOW });
    expect(out.results.every((r) => r.removed === 0)).toBe(true);
    expect(left()).toEqual([fresh]);
  });

  test('복원 시작 시각이 10분보다 오래됐으면 유예 기준이 그대로다 — 더 넓게 지우지 않는다', async () => {
    const fresh = await orphanAt(new Date(NOW.getTime() - 60 * 1000));
    const old = await orphanAt(new Date(NOW.getTime() - 60 * 60 * 1000));
    await historyService.rebuild({ full: true, log: jest.fn(), now: NOW, settledBefore: new Date(NOW.getTime() - 30 * 60 * 1000) });
    expect(left()).toEqual([fresh]);
    expect(left()).not.toContain(old);
  });

  test('원본이 있는 줄은 언제 썼든 남는다 — 남의 것도', async () => {
    HistoryEntry.now = () => new Date(START.getTime() - 60 * 1000);
    const mine = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const theirs = await historyService.create(ConversationJob, { userId: OTHER, kind: 'chat', title: 't' });
    await historyService.rebuild({ full: true, log: jest.fn(), now: NOW, settledBefore: START });
    expect(left()).toEqual([String(mine._id), String(theirs._id)].sort());
  });
});

describe('복원 — 다시 쓰기가 끝나기 전에는 "다 만들었다"고 남지 않는다', () => {
  const state = () => HistoryState.docs.find((d) => d.key === 'build') || {};
  const at = (M, fields) => { const d = { _id: nextId(), createdAt: OLD, ...fields }; M.docs.push(d); return d; };

  test('복원을 시작하며 표시를 세우고, 다시 쓰기가 끝나면 내린다', async () => {
    HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: historyService.ROW_VERSION, needsFull: false });
    await historyService.requireFullRebuild();
    expect(state()).toMatchObject({ needsFull: true });
    at(PipelineRun, { userId: ME, initialPrompt: 'p' });
    const out = await historyService.rebuild({ full: true, log: jest.fn(), now: NOW });
    expect(out.complete).toBe(true);
    expect(state()).toMatchObject({ needsFull: false, builtVersion: historyService.ROW_VERSION });
  });

  test('복원이 도중에 죽었으면(표시가 남았으면) 다음 시작이 전체를 다시 쓴다 — 판이 지금과 같아도', async () => {
    const job = await historyService.create(ImageGenerationJob, { userId: ME, inputData: { prompt: '옛 글' } }, { outputFormat: 'image' });
    HistoryState.docs.push({ _id: nextId(), key: 'build', builtVersion: historyService.ROW_VERSION, needsFull: false });
    await historyService.requireFullRebuild();
    // 복원이 같은 id 를 남의 작업으로 덮고 죽었다
    Object.assign(ImageGenerationJob.docs[0], { userId: OTHER, inputData: { prompt: '복원된 글' } });
    const out = await historyService.ensureBuilt({ log: jest.fn(), now: NOW });
    expect(out).toMatchObject({ ran: 'full', complete: true });
    expect(rows({ refId: job._id })[0]).toMatchObject({ userId: OTHER, searchText: '복원된 글' });
    expect(state().needsFull).toBe(false);
  });

  test('다시 쓰기가 실패하면 표시가 남는다', async () => {
    quiet();
    await historyService.requireFullRebuild();
    at(ImageGenerationJob, { userId: ME, inputData: {} });
    ImageGenerationJob.find.mockImplementationOnce(() => { throw new Error('db down'); });
    const out = await historyService.rebuild({ full: true, log: jest.fn(), now: NOW });
    expect(out.complete).toBe(false);
    expect(state().needsFull).toBe(true);
  });

  test('도는 중에 또 부르면 거절한다 (전체를 두 번 훑지 않는다)', async () => {
    let release;
    HistoryEntry.init.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const first = historyService.rebuild({ log: jest.fn(), now: NOW });
    await expect(historyService.rebuild({ log: jest.fn(), now: NOW })).rejects.toMatchObject({ status: 409 });
    release();
    await first;
    // 끝난 뒤에는 다시 돌 수 있다
    await expect(historyService.rebuild({ log: jest.fn(), now: NOW })).resolves.toMatchObject({ complete: true });
  });
});

describe('forgetEntries — 목록이 만난 원본 없는 기록만 지운다', () => {
  const before = new Date(NOW.getTime() - historyService.ORPHAN_GRACE_MS);
  const entryOf = (id) => HistoryEntry.docs.find((d) => String(d.refId) === String(id));

  test('넘겨받은 기록 가운데 원본이 없고, 내 것이고, 오래된 것만 지운다', async () => {
    HistoryEntry.now = () => OLD;
    const alive = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const gone = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const notPassed = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const theirs = await historyService.create(ImageGenerationJob, { userId: OTHER, inputData: {} }, { outputFormat: 'image' });
    HistoryEntry.now = () => NOW;
    const fresh = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    ImageGenerationJob.docs = ImageGenerationJob.docs.filter((d) => d._id === alive._id); // 나머지 원본은 전부 사라졌다

    const removed = await historyService.forgetEntries('ImageGenerationJob', [alive, gone, theirs, fresh].map((d) => entryOf(d._id)), { userId: ME, before });

    expect(removed).toBe(1);
    expect(entryOf(gone._id)).toBeUndefined();
    // 원본이 살아 있는 것 · 넘기지 않은 것 · 남의 것 · 방금 쓴 것은 남는다
    for (const kept of [alive, notPassed, theirs, fresh]) expect(entryOf(kept._id)).toBeDefined();
  });

  test.each([
    ['주인 없이', { before }],
    ['기준 시각 없이', { userId: ME }],
    ['아무 조건 없이', undefined],
  ])('%s 부르면 아무것도 지우지 않는다', async (_label, scope) => {
    HistoryEntry.now = () => OLD;
    const gone = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    const entry = entryOf(gone._id);
    ImageGenerationJob.docs = [];
    expect(await historyService.forgetEntries('ImageGenerationJob', [entry], scope)).toBe(0);
    expect(rows()).toHaveLength(1);
  });

  test('모양이 틀린 목록 · 모르는 모델이면 아무것도 지우지 않는다', async () => {
    HistoryEntry.now = () => OLD;
    const gone = await historyService.create(ImageGenerationJob, { userId: ME, inputData: {} }, { outputFormat: 'image' });
    ImageGenerationJob.docs = [];
    for (const list of [undefined, null, 'x', [null, {}, { _id: 'a' }, { refId: gone._id }]]) {
      expect(await historyService.forgetEntries('ImageGenerationJob', list, { userId: ME, before })).toBe(0);
    }
    expect(await historyService.forgetEntries('Workboard', [entryOf(gone._id)], { userId: ME, before })).toBe(0);
    expect(rows()).toHaveLength(1);
  });
});
