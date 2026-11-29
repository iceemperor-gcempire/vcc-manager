// 히스토리 줄 쓰기 · 지우기 · 맞추기 (#1348).
//
// DB 가 단독 구성이라 원본과 히스토리 줄을 한 번에 쓰지 못한다. 그래서 순서로 안전한 쪽을 고른다.
//
//   만들 때: 줄 먼저 → 원본.   지울 때: 원본 먼저 → 줄.
//
// 중간에 죽으면 "원본 없는 줄"이 남는다. 목록은 원본이 안 붙는 줄을 버리고, 맞추기가 지운다 — 해가 없다.
// 반대(줄 없는 원본)는 돌고 있는데 목록에 안 보이는 작업이라 만들지 않는다.
//
// 줄 쓰기가 실패해도 원본 작업은 막지 않는다 (생성이 히스토리 때문에 실패하면 안 된다). 빠진 줄은 다음 맞추기가 채운다.

const HistoryEntry = require('../models/HistoryEntry');
const { KINDS, kindsOfModel, kindOfDoc } = require('./historyKinds');

const BATCH = 500;
// 맞추기가 "원본 없는 줄"로 보고 지우기까지 두는 여유. 줄을 먼저 쓰고 원본을 저장하는 사이의 줄을 지우지 않는다
const ORPHAN_GRACE_MS = 10 * 60 * 1000;

const mongoose = require('mongoose');

function entryFields(kind, doc, ctx) {
  const described = kind.describe(doc, ctx || {});
  return {
    fields: {
      userId: doc.userId,
      kind: kind.kind,
      refId: doc._id,
      mediaType: described.mediaType,
      occurredAt: doc.createdAt || new Date(),
      searchText: described.searchText || '',
      hidden: !!described.hidden,
    },
    unclassified: !!described.unclassified,
  };
}

/** 문서 하나의 줄을 쓴다 (이미 있으면 두지 않는다). 실패해도 던지지 않는다 */
async function record(modelName, doc, ctx) {
  const kind = kindOfDoc(modelName, doc);
  if (!kind) return false;
  try {
    const { fields } = entryFields(kind, doc, ctx);
    await HistoryEntry.updateOne({ kind: kind.kind, refId: doc._id }, { $setOnInsert: fields }, { upsert: true });
    return true;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 쓰기 실패 ${kind.kind}:${doc._id} — 다음 맞추기가 채운다: ${error.message}`);
    return false;
  }
}

/**
 * 새 원본 문서를 만든다 — 줄 먼저, 원본 나중.
 * 히스토리에 나오는 네 모델의 문서는 이 함수로만 만든다 (historyWriteSites.test.js 가 고정한다).
 *
 * id 와 생성 시각을 여기서 정해 줄과 원본에 같은 값을 쓴다 (mongoose 는 이미 있는 createdAt 을 그대로 둔다).
 * 호출하는 쪽이 id 를 먼저 알아야 하면(대기열 항목 id 등) `fields._id` 로 넘긴다.
 *
 * @param {import('mongoose').Model} Model 원본 모델
 * @param {object} fields 문서 내용
 * @param {object} [ctx] 줄을 만드는 데 덧붙일 정보 (생성 작업의 `outputFormat` 등)
 * @returns {Promise<import('mongoose').Document>}
 */
async function create(Model, fields, ctx) {
  const doc = { ...fields, _id: fields._id || new mongoose.Types.ObjectId(), createdAt: fields.createdAt || new Date() };
  const recorded = await record(Model.modelName, doc, ctx);
  try {
    return await Model.create(doc);
  } catch (error) {
    // 원본이 저장되지 않았다 — 방금 쓴 줄을 거둔다. 못 거둬도 원본 없는 줄이라 해가 없다
    if (recorded) await forget(Model.modelName, [doc._id]);
    throw error;
  }
}

/**
 * 지워진 원본의 줄을 지운다. **원본이 아직 있는 id 의 줄은 지우지 않는다** — 조건부 삭제가 건너뛴 것,
 * 잘못 넘어온 id 로 줄만 사라지는 일이 없다. 실패해도 던지지 않는다 (원본은 이미 지워졌다).
 *
 * @param {string} modelName 원본 모델 이름
 * @param {Array} ids 지우려던 원본 id
 * @returns {Promise<number>} 지운 줄 수
 */
async function forget(modelName, ids) {
  const kinds = kindsOfModel(modelName);
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean).map(String))];
  if (!kinds.length || !wanted.length) return 0;
  try {
    const Model = kinds[0].load();
    const alive = new Set((await Model.find({ _id: { $in: wanted } }).distinct('_id')).map(String));
    const gone = wanted.filter((id) => !alive.has(id));
    if (!gone.length) return 0;
    const result = await HistoryEntry.deleteMany({ kind: { $in: kinds.map((k) => k.kind) }, refId: { $in: gone } });
    return result?.deletedCount || 0;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 지우기 실패 ${modelName} ${wanted.length}건 — 다음 맞추기가 지운다: ${error.message}`);
    return 0;
  }
}

/** 원본에서 검색용 글 · 숨김을 다시 읽어 줄에 적는다 (메모 수정 · 제목 변경 뒤). 실패해도 던지지 않는다 */
async function refresh(modelName, id) {
  const kinds = kindsOfModel(modelName);
  if (!kinds.length || !id) return false;
  try {
    const Model = kinds[0].load();
    const select = [...new Set(kinds.flatMap((k) => k.select.split(' ')))].join(' ');
    const doc = await Model.findById(id).select(select).lean();
    if (!doc) return false;
    const kind = kinds.find((k) => k.matches(doc));
    const ctx = kind.context ? (await kind.context([doc])).get(String(doc._id)) : undefined;
    const { fields } = entryFields(kind, doc, ctx);
    await HistoryEntry.updateOne({ kind: kind.kind, refId: doc._id }, { $set: { searchText: fields.searchText, hidden: fields.hidden } });
    return true;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 고치기 실패 ${modelName}:${id}: ${error.message}`);
    return false;
  }
}

async function insertMissing(kind, docs) {
  if (!docs.length) return { inserted: 0, unclassified: 0 };
  const ctxById = kind.context ? await kind.context(docs) : new Map();
  let unclassified = 0;
  const rows = docs.map((doc) => {
    const made = entryFields(kind, doc, ctxById.get(String(doc._id)));
    if (made.unclassified) unclassified++;
    return made.fields;
  });
  try {
    const done = await HistoryEntry.insertMany(rows, { ordered: false });
    return { inserted: done.length, unclassified };
  } catch (error) {
    // 같은 줄을 다른 쪽이 먼저 썼을 때(유일 색인)만 넘긴다 — 나머지는 들어갔다
    if (error && (error.code === 11000 || Array.isArray(error.writeErrors))) {
      const failed = Array.isArray(error.writeErrors) ? error.writeErrors.length : 1;
      return { inserted: Math.max(0, rows.length - failed), unclassified };
    }
    throw error;
  }
}

async function reconcileKind(kind, { now }) {
  const Model = kind.load();
  const counts = { kind: kind.kind, sources: 0, inserted: 0, removed: 0, unclassified: 0 };

  // 1) 줄 없는 원본에 줄을 만든다
  let lastId = null;
  for (;;) {
    const page = await Model.find({ ...kind.filter, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .select(kind.select).sort({ _id: 1 }).limit(BATCH).lean();
    if (!page.length) break;
    lastId = page[page.length - 1]._id;
    counts.sources += page.length;
    const have = new Set((await HistoryEntry.find({ kind: kind.kind, refId: { $in: page.map((d) => d._id) } }).distinct('refId')).map(String));
    const made = await insertMissing(kind, page.filter((d) => !have.has(String(d._id))));
    counts.inserted += made.inserted;
    counts.unclassified += made.unclassified;
    if (page.length < BATCH) break;
  }

  // 2) 원본 없는 줄을 지운다. 방금 쓴 줄(원본 저장을 기다리는 중일 수 있다)은 두고 본다
  const settled = new Date(now.getTime() - ORPHAN_GRACE_MS);
  lastId = null;
  for (;;) {
    const page = await HistoryEntry.find({ kind: kind.kind, createdAt: { $lt: settled }, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .select('refId').sort({ _id: 1 }).limit(BATCH).lean();
    if (!page.length) break;
    lastId = page[page.length - 1]._id;
    const alive = new Set((await Model.find({ ...kind.filter, _id: { $in: page.map((e) => e.refId) } }).distinct('_id')).map(String));
    const orphans = page.filter((e) => !alive.has(String(e.refId))).map((e) => e._id);
    if (orphans.length) {
      const result = await HistoryEntry.deleteMany({ _id: { $in: orphans }, kind: kind.kind });
      counts.removed += result?.deletedCount || 0;
    }
    if (page.length < BATCH) break;
  }
  return counts;
}

/**
 * 히스토리를 원본에 맞춘다 — 줄 없는 원본에 줄을 만들고, 원본 없는 줄을 지운다. 몇 번 돌려도 같다.
 * 서버가 뜰 때와 복원이 끝났을 때 돈다. 기존 기록을 히스토리로 옮기는 일도 이것이 한다.
 * 한 종류가 실패해도 나머지는 계속한다. 0건이어도 건수를 남긴다.
 *
 * @returns {Promise<Array<{kind, sources, inserted, removed, unclassified, error?}>>}
 */
async function reconcile({ now = new Date(), log = console.log } = {}) {
  const results = [];
  for (const kind of KINDS) {
    try {
      results.push(await reconcileKind(kind, { now }));
    } catch (error) {
      console.error(`⚠️ 히스토리 맞추기 실패 ${kind.kind}: ${error.message}`);
      results.push({ kind: kind.kind, sources: 0, inserted: 0, removed: 0, unclassified: 0, error: error.message });
    }
  }
  log(`🧾 히스토리 맞추기: ${results.map((r) => (r.error
    ? `${r.kind} 실패`
    : `${r.kind} 원본 ${r.sources} · 줄 추가 ${r.inserted} · 줄 삭제 ${r.removed}${r.unclassified ? ` · 종류 추정 ${r.unclassified}` : ''}`)).join(' | ')}`);
  return results;
}

module.exports = { create, record, forget, refresh, reconcile, ORPHAN_GRACE_MS };
