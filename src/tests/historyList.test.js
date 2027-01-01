// 통합 히스토리의 목록 · 건수 (#1348)
jest.mock('../models/HistoryEntry', () => {
  const M = require('./setup/memoryModel').mockModel('HistoryEntry');
  M.HISTORY_MEDIA_TYPES = ['image', 'video', 'audio', 'text', 'pipeline'];
  M.aggregate = jest.fn();
  return M;
});
const mockHydrated = { calls: [], docs: {} };
jest.mock('../services/historyKinds', () => {
  const kind = (name, listed = true) => ({
    kind: name,
    listed,
    hydrate: jest.fn(async (ids, userId) => {
      mockHydrated.calls.push({ kind: name, ids: ids.map(String), userId });
      return (mockHydrated.docs[name] || []).filter((d) => ids.map(String).includes(String(d._id)) && d.userId === userId);
    }),
  });
  const KINDS = [kind('generation'), kind('conversation'), kind('chat'), kind('pipelineRun'), kind('sequenceRun', false)];
  KINDS.forEach((k) => { k.modelName = { generation: 'ImageGenerationJob', conversation: 'ConversationJob', chat: 'ConversationJob', pipelineRun: 'PipelineRun', sequenceRun: 'SequenceRun' }[k.kind]; });
  return { KINDS, LISTED_KINDS: KINDS.filter((k) => k.listed).map((k) => k.kind) };
});

let mockBusy = { backup: false, restore: false };
jest.mock('../middleware/backupLock', () => ({ isBackupInProgress: () => mockBusy.backup, isRestoreInProgress: () => mockBusy.restore }));

const mongoose = require('mongoose');
const HistoryEntry = require('../models/HistoryEntry');
const historyService = require('../services/historyService');
const { listHistory, countHistory, parseListQuery, cursorOf, HistoryQueryError, MAX_LIMIT } = require('../services/historyList');

const oid = () => new mongoose.Types.ObjectId();
const ME = String(oid());
const OTHER = String(oid());
const T0 = new Date('2026-06-01T00:00:00Z').getTime();
let seq = 0;
/** 줄 하나와 그 원본 */
function put({ userId = ME, kind = 'generation', mediaType = 'image', minutesAgo = 0, searchText = '', hidden = false, source = true, sourceOwner, writtenAt = new Date(Date.now() - 3600e3) } = {}) {
  seq += 1;
  const refId = String(oid());
  const entry = { _id: String(new mongoose.Types.ObjectId(seq.toString(16).padStart(24, '0'))), userId, kind, refId, mediaType, occurredAt: new Date(T0 - minutesAgo * 60000), searchText, hidden, createdAt: writtenAt };
  HistoryEntry.docs.push(entry);
  if (source) (mockHydrated.docs[kind] = mockHydrated.docs[kind] || []).push({ _id: refId, userId: sourceOwner || userId, label: `${kind}#${seq}` });
  return entry;
}
const list = (params = {}) => listHistory(ME, parseListQuery(params));
const refs = (result) => result.items.map((i) => String(i.item._id));

beforeEach(() => {
  HistoryEntry.reset(); HistoryEntry.find.mockClear(); HistoryEntry.aggregate.mockReset();
  mockHydrated.calls = []; mockHydrated.docs = {}; seq = 0;
});
afterEach(() => jest.restoreAllMocks());

describe('parseListQuery — 형식이 틀리면 조건 없음으로 읽지 않고 거절한다', () => {
  test('아무것도 없으면 기본값', () => {
    expect(parseListQuery({})).toEqual({ type: null, q: null, before: null, limit: 20 });
    expect(parseListQuery({ type: 'all', q: '', before: '', limit: '' })).toEqual({ type: null, q: null, before: null, limit: 20 });
    expect(parseListQuery(undefined)).toEqual({ type: null, q: null, before: null, limit: 20 });
  });

  test('올바른 값', () => {
    const id = String(oid());
    const parsed = parseListQuery({ type: 'video', q: '  고양이 ', before: `${T0}_${id}`, limit: '50' });
    expect(parsed).toMatchObject({ type: 'video', q: '고양이', limit: 50 });
    expect(parsed.before.at.getTime()).toBe(T0);
    expect(String(parsed.before.id)).toBe(id);
  });

  test.each([
    ['type 이 모르는 값', { type: 'movie' }],
    ['type 이 배열', { type: ['image', 'video'] }],
    ['type 이 객체', { type: { $ne: 'image' } }],
    ['q 가 배열', { q: ['a'] }],
    ['q 가 객체', { q: { $regex: '.*' } }],
    ['q 가 너무 김', { q: 'a'.repeat(201) }],
    ['before 가 숫자만', { before: '12345' }],
    ['before 의 시각이 날짜 범위 밖', { before: `9999999999999999_${'a'.repeat(24)}` }],
    ['q 에 NUL', { q: 'a\0b' }],
    ['before 의 id 가 짧음', { before: `${T0}_abc` }],
    ['before 가 객체', { before: { $gt: '' } }],
    ['before 가 배열', { before: [`${T0}_${'a'.repeat(24)}`] }],
    ['limit 이 0', { limit: '0' }],
    ['limit 이 상한 초과', { limit: String(MAX_LIMIT + 1) }],
    ['limit 이 글자', { limit: 'ten' }],
    ['limit 이 음수', { limit: '-1' }],
    ['limit 이 배열', { limit: ['10'] }],
    ['limit 이 객체', { limit: { $gt: 0 } }],
  ])('%s → 400', (_label, query) => {
    expect(() => parseListQuery(query)).toThrow(HistoryQueryError);
    try { parseListQuery(query); } catch (e) { expect(e.status).toBe(400); }
  });

  test('공백뿐인 검색어는 검색어 없음이다', () => {
    expect(parseListQuery({ q: '   ' }).q).toBeNull();
  });
});

describe('listHistory', () => {
  test('최근 것부터, 종류가 섞여도 시각 순서 하나로 준다', async () => {
    const a = put({ kind: 'generation', minutesAgo: 3 });
    const b = put({ kind: 'chat', mediaType: 'text', minutesAgo: 1 });
    const c = put({ kind: 'pipelineRun', mediaType: 'pipeline', minutesAgo: 2 });
    const result = await list();
    expect(refs(result)).toEqual([b.refId, c.refId, a.refId]);
    expect(result.items.map((i) => [i.kind, i.mediaType])).toEqual([['chat', 'text'], ['pipelineRun', 'pipeline'], ['generation', 'image']]);
    expect(result.items[0].occurredAt).toBe(b.occurredAt);
    expect(result).toMatchObject({ hasMore: false, nextBefore: null });
  });

  test('남의 줄은 나오지 않는다', async () => {
    const mine = put({ minutesAgo: 1 });
    put({ userId: OTHER, minutesAgo: 0 });
    expect(refs(await list())).toEqual([mine.refId]);
    expect(mockHydrated.calls.every((c) => c.userId === ME)).toBe(true);
  });

  test('줄은 내 것인데 원본이 남의 것이면 싣지 않는다 (원본을 붙일 때도 주인을 건다)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const ok = put({ minutesAgo: 2 });
    put({ minutesAgo: 1, sourceOwner: OTHER });
    expect(refs(await list())).toEqual([ok.refId]);
  });

  test('숨김 줄과 목록에 내지 않는 종류는 나오지 않는다', async () => {
    const shown = put({ minutesAgo: 3 });
    put({ minutesAgo: 2, hidden: true });
    put({ kind: 'sequenceRun', mediaType: 'pipeline', minutesAgo: 1 });
    expect(refs(await list())).toEqual([shown.refId]);
  });

  test('종류로 거른다', async () => {
    put({ mediaType: 'image', minutesAgo: 4 });
    const v = put({ mediaType: 'video', minutesAgo: 3 });
    put({ kind: 'conversation', mediaType: 'text', minutesAgo: 2 });
    expect(refs(await list({ type: 'video' }))).toEqual([v.refId]);
  });

  test('검색어는 글자 그대로 찾는다 — 정규식 기호가 뜻을 갖지 않고, 대소문자는 가리지 않는다', async () => {
    const a = put({ searchText: 'A cat (studio).', minutesAgo: 3 });
    put({ searchText: 'a dog', minutesAgo: 2 });
    const c = put({ searchText: '고양이 메모', minutesAgo: 1 });
    expect(refs(await list({ q: 'CAT (studio).' }))).toEqual([a.refId]);
    expect(refs(await list({ q: '고양이' }))).toEqual([c.refId]);
    expect(refs(await list({ q: '.*' }))).toEqual([]);
  });

  test('이어 받기: 쪽을 넘겨도 겹치거나 빠지지 않는다 — 같은 시각의 줄이 여럿이어도', async () => {
    const all = [];
    for (let i = 0; i < 7; i++) all.push(put({ minutesAgo: i < 5 ? 1 : 2 })); // 다섯 줄이 같은 시각
    const seen = [];
    let before;
    for (let guard = 0; guard < 10; guard++) {
      const result = await list({ limit: '3', ...(before ? { before } : {}) });
      seen.push(...refs(result));
      if (!result.hasMore) { expect(result.nextBefore).toBeNull(); break; }
      before = result.nextBefore;
    }
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect([...seen].sort()).toEqual(all.map((e) => e.refId).sort());
  });

  test('받는 사이 새 줄이 생겨도 다음 쪽은 이어진다 (쪽 번호가 아니라 위치로 넘긴다)', async () => {
    const old = [put({ minutesAgo: 5 }), put({ minutesAgo: 4 }), put({ minutesAgo: 3 }), put({ minutesAgo: 2 })];
    const first = await list({ limit: '2' });
    put({ minutesAgo: 0 }); put({ minutesAgo: 0 });
    const second = await list({ limit: '2', before: first.nextBefore });
    expect([...refs(first), ...refs(second)]).toEqual([old[3].refId, old[2].refId, old[1].refId, old[0].refId]);
  });

  test('원본이 없는 줄은 빼고, 다음 쪽 위치는 줄 기준이라 이어 받기가 멈추지 않는다', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const a = put({ minutesAgo: 1 });
    put({ minutesAgo: 2, source: false });
    const gone2 = put({ minutesAgo: 3, source: false });
    const d = put({ minutesAgo: 4 });
    const first = await list({ limit: '3' });
    expect(refs(first)).toEqual([a.refId]);
    expect(first.hasMore).toBe(true);
    expect(first.nextBefore).toBe(cursorOf(gone2));
    expect(refs(await list({ limit: '3', before: first.nextBefore }))).toEqual([d.refId]);
    expect(warn).toHaveBeenCalled();
  });

  test('원본이 붙지 않은 기록은 그 자리에서 정리를 맡긴다 — 종류의 모델별로 한 번, 읽은 기록 · 내 것 · 유예 시각과 함께', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    historyService.forgetEntries.mockClear();
    put({ minutesAgo: 1 });
    const goneJob = put({ minutesAgo: 2, source: false });
    const goneChat = put({ kind: 'chat', mediaType: 'text', minutesAgo: 3, source: false });
    const goneConv = put({ kind: 'conversation', mediaType: 'text', minutesAgo: 4, source: false });
    await list();
    const calls = Object.fromEntries(historyService.forgetEntries.mock.calls.map(([model, entries]) => [model, entries.map((e) => String(e.refId)).sort()]));
    expect(calls).toEqual({ ImageGenerationJob: [goneJob.refId], ConversationJob: [goneChat.refId, goneConv.refId].sort() });
    for (const [, , scope] of historyService.forgetEntries.mock.calls) {
      expect(scope.userId).toBe(ME);
      expect(Date.now() - scope.before.getTime()).toBeGreaterThanOrEqual(historyService.ORPHAN_GRACE_MS);
    }
  });

  test.each([['복원', { restore: true }], ['백업', { backup: true }]])('%s 중에는 원본 없는 기록을 지우지 않는다 (복원이 원본을 비웠다 다시 채우는 사이일 수 있다)', async (_label, busy) => {
    historyService.forgetEntries.mockClear();
    mockBusy = { backup: false, restore: false, ...busy };
    put({ minutesAgo: 2, source: false });
    const result = await list();
    mockBusy = { backup: false, restore: false };
    expect(result.items).toEqual([]);
    expect(historyService.forgetEntries).not.toHaveBeenCalled();
  });

  test('원본이 다 붙으면 정리를 부르지 않는다', async () => {
    historyService.forgetEntries.mockClear();
    put({ minutesAgo: 1 }); put({ kind: 'chat', mediaType: 'text', minutesAgo: 2 });
    await list();
    expect(historyService.forgetEntries).not.toHaveBeenCalled();
  });

  test('종류마다 원본 조회는 한 번이다 (줄마다 조회하지 않는다)', async () => {
    for (let i = 0; i < 6; i++) put({ kind: i % 2 ? 'generation' : 'conversation', mediaType: i % 2 ? 'image' : 'text', minutesAgo: i });
    await list();
    expect(mockHydrated.calls.map((c) => [c.kind, c.ids.length]).sort()).toEqual([['conversation', 3], ['generation', 3]]);
  });

  test('줄에서 검색용 글은 읽지 않는다 (응답에 쓰지 않는 큰 필드)', async () => {
    put({ searchText: 'x'.repeat(100) });
    const selected = [];
    const realFind = HistoryEntry.find.getMockImplementation();
    HistoryEntry.find.mockImplementationOnce((filter) => {
      const q = realFind(filter);
      const select = q.select;
      q.select = (fields) => { selected.push(fields); return select(fields); };
      return q;
    });
    await list();
    expect(selected).toEqual(['kind refId mediaType occurredAt createdAt']);
  });

  test('아무것도 없으면 빈 목록', async () => {
    expect(await list()).toEqual({ items: [], nextBefore: null, hasMore: false });
    expect(mockHydrated.calls).toEqual([]);
  });

  test('주인 없이 부르면 던진다 — 조건 없는 조회가 되지 않는다', async () => {
    await expect(listHistory(undefined, parseListQuery({}))).rejects.toThrow('userId');
    await expect(listHistory(null, parseListQuery({}))).rejects.toThrow('userId');
    expect(HistoryEntry.find).not.toHaveBeenCalled();
  });
});

describe('countHistory', () => {
  test('탭마다 0 을 채우고 합계를 낸다. 조건에 주인 · 숨김 · 목록 종류가 들어간다', async () => {
    HistoryEntry.aggregate.mockResolvedValue([{ _id: 'image', n: 5 }, { _id: 'text', n: 2 }]);
    expect(await countHistory(ME, { q: null })).toEqual({ all: 7, image: 5, video: 0, audio: 0, text: 2, pipeline: 0 });
    const [{ $match }] = HistoryEntry.aggregate.mock.calls[0][0];
    expect(String($match.userId)).toBe(ME);
    expect($match.userId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect($match).toMatchObject({ hidden: false, kind: { $in: ['generation', 'conversation', 'chat', 'pipelineRun'] } });
    expect($match.searchText).toBeUndefined();
  });

  test('검색어가 있으면 그 안에서 센다', async () => {
    HistoryEntry.aggregate.mockResolvedValue([]);
    await countHistory(ME, { q: 'a.b' });
    expect(HistoryEntry.aggregate.mock.calls[0][0][0].$match.searchText).toEqual({ $regex: 'a\\.b', $options: 'i' });
  });

  test('주인 없이 부르면 던진다', async () => {
    await expect(countHistory(undefined, {})).rejects.toThrow('userId');
    expect(HistoryEntry.aggregate).not.toHaveBeenCalled();
  });
});
