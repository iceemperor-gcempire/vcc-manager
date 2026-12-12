// 통합 히스토리의 목록과 건수 (#1348).
//
// 히스토리 줄에서 한 쪽을 뽑고, 종류별로 id 묶음 한 번씩 원본을 붙인다. 종류별 목록을 따로 받아 합치지 않는다.
// 거르기 · 정렬 · 건수 · 검색은 줄에서 하고, 화면에 보이는 것(상태 · 결과물 · 진행률)은 원본에서 온다.

const mongoose = require('mongoose');
const HistoryEntry = require('../models/HistoryEntry');
const { HISTORY_MEDIA_TYPES } = require('../models/HistoryEntry');
const { KINDS, LISTED_KINDS } = require('./historyKinds');
const historyService = require('./historyService');
const { escapeRegex } = require('../utils/escapeRegex');
const { val } = require('../utils/logError');

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_QUERY_CHARS = 200;
const CURSOR = /^(\d{1,16})_([0-9a-f]{24})$/;

class HistoryQueryError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

/** 요청 값을 읽는다. 형식이 틀리면 던진다 — "조건 없음"으로 읽지 않는다 */
function parseListQuery(query = {}) {
  const out = { type: null, q: null, before: null, limit: DEFAULT_LIMIT };

  if (query.type !== undefined && query.type !== '' && query.type !== 'all') {
    if (typeof query.type !== 'string' || !HISTORY_MEDIA_TYPES.includes(query.type)) throw new HistoryQueryError('type 값이 올바르지 않습니다.');
    out.type = query.type;
  }
  if (query.q !== undefined && query.q !== '') {
    if (typeof query.q !== 'string') throw new HistoryQueryError('q 는 문자열이어야 합니다.');
    const q = query.q.trim();
    // NUL 은 Mongo 가 정규식으로 받지 않는다 — 조회까지 가서 500 이 되지 않게 여기서 거절한다
    if (q.includes('\0')) throw new HistoryQueryError('q 에 쓸 수 없는 문자가 있습니다.');
    if (q.length > MAX_QUERY_CHARS) throw new HistoryQueryError(`q 는 ${MAX_QUERY_CHARS}자까지입니다.`);
    out.q = q || null;
  }
  if (query.before !== undefined && query.before !== '') {
    const m = typeof query.before === 'string' ? CURSOR.exec(query.before) : null;
    const at = m ? new Date(Number(m[1])) : null;
    // 자릿수는 맞아도 날짜 범위를 넘는 값이 있다
    if (!m || Number.isNaN(at.getTime())) throw new HistoryQueryError('before 값이 올바르지 않습니다.');
    out.before = { at, id: new mongoose.Types.ObjectId(m[2]) };
  }
  if (query.limit !== undefined && query.limit !== '') {
    const limit = typeof query.limit === 'string' && /^\d{1,4}$/.test(query.limit) ? Number(query.limit) : NaN;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw new HistoryQueryError(`limit 은 1~${MAX_LIMIT} 입니다.`);
    out.limit = limit;
  }
  return out;
}

/** 줄 하나의 위치 — 다음 쪽을 이어 받을 때 before 로 보낸다 */
const cursorOf = (entry) => `${new Date(entry.occurredAt).getTime()}_${entry._id}`;

/** 목록 · 건수가 함께 쓰는 조건. 주인은 언제나 들어간다 */
function baseFilter(userId, { type, q }) {
  if (!userId) throw new Error('historyList: userId 가 없다');
  const filter = { userId, hidden: false, kind: { $in: LISTED_KINDS } };
  if (type) filter.mediaType = type;
  if (q) filter.searchText = { $regex: escapeRegex(q), $options: 'i' };
  return filter;
}

/**
 * 히스토리 한 쪽.
 *
 * @returns {Promise<{ items: Array<{ kind, mediaType, occurredAt, item }>, nextBefore: string|null, hasMore: boolean }>}
 *   `item` 은 종류별 목록 API 가 주던 것과 같은 모양이다. 원본이 없는 줄은 싣지 않는다
 */
async function listHistory(userId, params) {
  const filter = baseFilter(userId, params);
  if (params.before) {
    // 같은 시각의 줄이 여럿이어도 겹치거나 빠지지 않게 시각 + id 로 넘긴다
    filter.$or = [{ occurredAt: { $lt: params.before.at } }, { occurredAt: params.before.at, _id: { $lt: params.before.id } }];
  }
  // 검색용 글은 응답에 쓰지 않는다 — 읽지 않는다 (줄마다 최대 2만 자다)
  const page = await HistoryEntry.find(filter).select('kind refId mediaType occurredAt createdAt')
    .sort({ occurredAt: -1, _id: -1 }).limit(params.limit + 1).lean();
  const hasMore = page.length > params.limit;
  const entries = hasMore ? page.slice(0, params.limit) : page;

  // 종류별로 한 번씩 원본을 붙인다
  const byKind = new Map();
  for (const entry of entries) {
    if (!byKind.has(entry.kind)) byKind.set(entry.kind, []);
    byKind.get(entry.kind).push(entry.refId);
  }
  const itemByKey = new Map();
  await Promise.all([...byKind].map(async ([kindName, ids]) => {
    const kind = KINDS.find((k) => k.kind === kindName);
    for (const item of await kind.hydrate(ids, userId)) itemByKey.set(`${kindName}:${item._id}`, item);
  }));

  const items = [];
  const missing = [];
  for (const entry of entries) {
    const item = itemByKey.get(`${entry.kind}:${entry.refId}`);
    if (!item) { missing.push(entry); continue; }
    items.push({ kind: entry.kind, mediaType: entry.mediaType, occurredAt: entry.occurredAt, item });
  }
  if (missing.length) await sweepMissing(missing, userId);

  return { items, nextBefore: hasMore ? cursorOf(entries[entries.length - 1]) : null, hasMore };
}

/**
 * 원본이 붙지 않은 기록을 그 자리에서 정리한다 — 서버를 켤 때마다 전체를 훑는 대신, 만났을 때 지운다.
 * 지우는 것은 **원본이 정말 없는** 기록뿐이다 (forget 이 확인한다). 주인이 어긋나 붙지 않은 것은 남는다.
 * 방금 쓴 기록(원본 저장을 기다리는 중일 수 있다)은 두고 본다. 실패해도 목록은 그대로 준다
 */
async function sweepMissing(missing, userId) {
  // 복원 · 백업 중에는 지우지 않는다 — 복원이 원본을 비웠다 다시 채우는 사이에 "없다"고 보고 지우게 된다
  const { isBackupInProgress, isRestoreInProgress } = require('../middleware/backupLock');
  if (isBackupInProgress() || isRestoreInProgress()) return;
  const before = new Date(Date.now() - historyService.ORPHAN_GRACE_MS);
  const byModel = new Map();
  for (const entry of missing) {
    const modelName = KINDS.find((k) => k.kind === entry.kind)?.modelName;
    if (!modelName) continue;
    if (!byModel.has(modelName)) byModel.set(modelName, []);
    byModel.get(modelName).push(entry);
  }
  let removed = 0;
  for (const [modelName, entries] of byModel) removed += await historyService.forgetEntries(modelName, entries, { userId, before });
  console.warn(`[history] 원본이 붙지 않은 기록 ${val(missing.length)}건을 목록에서 뺐다 (user=${val(userId)}) — 그중 원본이 없는 오래된 ${val(removed)}건을 지웠다`);
}

/**
 * 탭별 건수 — { all, image, video, audio, text, pipeline }.
 * 히스토리 줄을 센다. 원본이 막 지워졌거나 아직 저장되지 않은 줄이 있으면 잠깐 목록보다 많을 수 있다
 * (그런 줄은 맞추기가 정리한다).
 */
async function countHistory(userId, params) {
  const filter = baseFilter(userId, { q: params.q });
  filter.userId = new mongoose.Types.ObjectId(String(userId)); // aggregate 는 형 변환을 하지 않는다
  const rows = await HistoryEntry.aggregate([{ $match: filter }, { $group: { _id: '$mediaType', n: { $sum: 1 } } }]);
  const counts = Object.fromEntries(HISTORY_MEDIA_TYPES.map((t) => [t, 0]));
  for (const row of rows) if (row._id in counts) counts[row._id] = row.n;
  return { all: Object.values(counts).reduce((a, b) => a + b, 0), ...counts };
}

module.exports = { listHistory, countHistory, parseListQuery, cursorOf, HistoryQueryError, DEFAULT_LIMIT, MAX_LIMIT, MAX_QUERY_CHARS };
