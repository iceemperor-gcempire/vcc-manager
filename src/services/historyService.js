// 히스토리 줄 쓰기 · 지우기 · 맞추기 (#1348).
//
// DB 가 단독 구성이라 원본과 히스토리 줄을 한 번에 쓰지 못한다. 그래서 순서로 안전한 쪽을 고른다.
//
//   만들 때: 줄 먼저 → 원본.   지울 때: 원본 먼저 → 줄.
//
// 중간에 죽으면 "원본 없는 줄"이 남는다. 목록은 원본이 안 붙는 줄을 버리고, 맞추기가 지운다 — 해가 없다.
// 반대(줄 없는 원본)는 돌고 있는데 목록에 안 보이는 작업이라 만들지 않는다.
//
// 줄 쓰기가 실패해도 원본 작업은 막지 않는다 (생성이 히스토리 때문에 실패하면 안 된다). 원본을 만든 뒤 한 번 더 쓰고,
// 그래도 빠진 줄은 그 원본을 고칠 때(refresh)나 다음 맞추기가 채운다.

const HistoryEntry = require('../models/HistoryEntry');
const { KINDS, ROW_VERSION, kindsOfModel, kindOfDoc } = require('./historyKinds');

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
      occurredAt: (kind.occurredAt ? kind.occurredAt(doc) : doc.createdAt) || new Date(),
      searchText: described.searchText || '',
      hidden: !!described.hidden,
      v: ROW_VERSION,
    },
    unclassified: !!described.unclassified,
  };
}

/**
 * 줄을 만드는 데 다른 컬렉션에서 읽을 것. 호출하는 쪽이 이미 다 넘겼으면 조회하지 않는다 (작업 등록을 늦추지 않는다).
 * 조회가 실패해도 던지지 않는다 — 이름 없이 기본 줄을 쓰고, 빠진 글은 그 원본을 고칠 때나 규칙이 바뀔 때 채워진다
 */
async function lookUp(kind, doc, ctx) {
  if (!kind.context) return {};
  const given = ctx || {};
  if ((kind.contextKeys || []).length && kind.contextKeys.every((key) => key in given)) return {};
  try {
    return (await kind.context([doc])).get(String(doc._id)) || {};
  } catch (error) {
    console.error(`⚠️ 히스토리 줄에 넣을 이름을 읽지 못했다 ${kind.kind}:${doc._id}: ${error.message}`);
    return {};
  }
}

/** 문서 하나의 줄을 쓴다 (이미 있으면 두지 않는다). 실패해도 던지지 않는다 */
async function record(modelName, doc, ctx) {
  const kind = kindOfDoc(modelName, doc);
  if (!kind) return false;
  try {
    // 다른 컬렉션에서 읽는 것(작업판 이름 등)은 맞추기와 같은 함수로 읽는다 — 만들 때와 다시 만들 때 줄이 같게.
    // 호출하는 쪽이 준 값이 있으면 그것이 먼저다
    const { fields } = entryFields(kind, doc, { ...(await lookUp(kind, doc, ctx)), ...(ctx || {}) });
    await HistoryEntry.updateOne({ kind: kind.kind, refId: doc._id }, { $setOnInsert: fields }, { upsert: true });
    return true;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 쓰기 실패 ${kind.kind}:${doc._id}: ${error.message}`);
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
  let created;
  try {
    created = await Model.create(doc);
  } catch (error) {
    // 원본이 저장되지 않았다 — 방금 쓴 줄을 거둔다. 못 거둬도 원본 없는 줄이라 해가 없다
    if (recorded) await forget(Model.modelName, [doc._id]);
    throw error;
  }
  // 줄을 못 썼으면 원본이 생긴 지금 한 번 더 쓴다 — 줄 없는 원본은 목록에 안 보이는 작업이다
  if (!recorded) await record(Model.modelName, doc, ctx);
  return created;
}

/**
 * 지우려는 원본의 id 를 미리 읽어 둔다 (조건으로 묶어 지우는 삭제용). 읽지 못해도 던지지 않는다 —
 * 히스토리 때문에 삭제가 실패하지 않는다. 남은 줄은 원본 없는 줄이라 해가 없고 맞추기가 지운다.
 */
async function idsOf(Model, filter) {
  try {
    return await Model.find(filter).distinct('_id');
  } catch (error) {
    console.error(`⚠️ 히스토리 줄을 거둘 원본 id 를 읽지 못했다 ${Model.modelName}: ${error.message}`);
    return [];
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

/**
 * 줄을 원본대로 고치는 갱신문. 주인 · 시각 · 글 · 숨김은 원본을 따른다.
 * **탭 기준 종류(mediaType)는 줄을 처음 쓸 때만 정한다** — 만들 때의 사실이라, 작업판의 출력 종류를 나중에 바꿔도
 * 옛 작업의 종류가 따라 바뀌지 않는다.
 */
function rewriteUpdate(fields) {
  const { mediaType, kind, refId, ...follow } = fields;
  return { $set: follow, $setOnInsert: { mediaType } };
}

/**
 * 원본을 다시 읽어 줄을 원본대로 고친다 (메모 수정 · 제목 변경 뒤). 줄이 빠져 있었으면 만든다.
 * 실패해도 던지지 않는다
 */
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
    await HistoryEntry.updateOne({ kind: kind.kind, refId: doc._id }, rewriteUpdate(fields), { upsert: true });
    return true;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 고치기 실패 ${modelName}:${id}: ${error.message}`);
    return false;
  }
}

/** 문서들의 줄 내용 — { rows, unclassified } */
async function rowsFor(kind, docs) {
  const ctxById = kind.context ? await kind.context(docs) : new Map();
  let unclassified = 0;
  const rows = docs.map((doc) => {
    const made = entryFields(kind, doc, ctxById.get(String(doc._id)));
    if (made.unclassified) unclassified++;
    return made.fields;
  });
  return { rows, unclassified };
}

/** 줄 없는 원본의 줄을 넣는다. 다른 쪽이 먼저 쓴 줄(유일 색인)은 넘기고, 그 밖의 실패는 센다 */
async function insertMissing(kind, docs, counts) {
  if (!docs.length) return;
  const { rows, unclassified } = await rowsFor(kind, docs);
  counts.unclassified += unclassified;
  try {
    const done = await HistoryEntry.insertMany(rows, { ordered: false });
    counts.inserted += done.length;
  } catch (error) {
    const writeErrors = Array.isArray(error?.writeErrors) ? error.writeErrors : null;
    if (!writeErrors && error?.code !== 11000) throw error;
    const errors = writeErrors || [error];
    const raced = errors.filter((e) => (e.code ?? e.err?.code) === 11000).length;
    const failed = errors.length - raced;
    counts.inserted += Math.max(0, rows.length - errors.length);
    counts.failed += failed;
    if (failed) console.error(`⚠️ 히스토리 줄 ${kind.kind} ${failed}건을 넣지 못했다: ${error.message}`);
  }
}

/** 원본대로 줄을 다시 쓴다 (없으면 만든다) — 주인 · 시각 · 글 · 숨김. 탭 기준 종류는 새 줄에만 정한다 */
async function rewriteAll(kind, docs, counts) {
  if (!docs.length) return;
  const { rows, unclassified } = await rowsFor(kind, docs);
  counts.unclassified += unclassified;
  // 시각 필드를 직접 다룬다 — mongoose 에 맡기면 내용이 같아도 updatedAt 이 매번 바뀌어 "다시 씀"으로 세어진다
  const stamp = new Date();
  const result = await HistoryEntry.bulkWrite(rows.map((row) => ({
    updateOne: {
      filter: { kind: row.kind, refId: row.refId },
      update: { $set: rewriteUpdate(row).$set, $setOnInsert: { mediaType: row.mediaType, createdAt: stamp, updatedAt: stamp } },
      upsert: true,
      timestamps: false,
    },
  })), { ordered: false });
  counts.inserted += result?.upsertedCount || 0;
  counts.rewritten += result?.modifiedCount || 0;
}

async function reconcileKind(kind, { now, full }) {
  const Model = kind.load();
  const counts = { kind: kind.kind, sources: 0, inserted: 0, rewritten: 0, removed: 0, unclassified: 0, failed: 0 };

  // 1) 줄 없는 원본에 줄을 만든다. 먼저 id 와 주인만 읽어 빠진 것을 가리고, 줄을 만들 문서만 본문을 읽는다
  let lastId = null;
  for (;;) {
    const page = await Model.find({ ...kind.filter, ...(lastId ? { _id: { $gt: lastId } } : {}) })
      .select(kind.occurredAt ? '_id userId createdAt updatedAt' : '_id userId').sort({ _id: 1 }).limit(BATCH).lean();
    if (!page.length) break;
    lastId = page[page.length - 1]._id;
    counts.sources += page.length;
    const ids = page.map((d) => d._id);
    if (full) {
      // 복원 뒤: 같은 id 의 원본이 다른 주인 · 다른 내용으로 바뀌었을 수 있다 — 전부 원본대로 다시 쓴다
      await rewriteAll(kind, await Model.find({ ...kind.filter, _id: { $in: ids } }).select(kind.select).lean(), counts);
    } else {
      const have = new Map((await HistoryEntry.find({ kind: kind.kind, refId: { $in: ids } }).select('refId userId v occurredAt').lean())
        .map((e) => [String(e.refId), e]));
      // 다시 쓸 줄: 주인이 원본과 다르다 · 옛 규칙으로 만들었다 · 자리(시각)가 원본과 다르다(자리를 따로 정하는 종류만 —
      // 턴 도중 서버가 내려가 마지막 갱신을 못 쓴 채팅)
      const stale = (doc) => {
        const row = have.get(String(doc._id));
        if (!row) return false;
        if (String(row.userId) !== String(doc.userId) || row.v !== ROW_VERSION) return true;
        if (!kind.occurredAt) return false;
        const at = kind.occurredAt(doc);
        return !!at && new Date(row.occurredAt).getTime() !== new Date(at).getTime();
      };
      const missing = page.filter((d) => !have.has(String(d._id))).map((d) => d._id);
      if (missing.length) await insertMissing(kind, await Model.find({ ...kind.filter, _id: { $in: missing } }).select(kind.select).lean(), counts);
      // 줄의 주인이 원본과 다르거나 옛 규칙으로 만든 줄이면 원본대로 다시 쓴다 —
      // 복원이 맞추기 전에 끊겼을 때 남의 줄로 남지 않게, 규칙을 바꾼 뒤 옛 줄이 남지 않게
      const misowned = page.filter(stale).map((d) => d._id);
      if (misowned.length) await rewriteAll(kind, await Model.find({ ...kind.filter, _id: { $in: misowned } }).select(kind.select).lean(), counts);
    }
    if (page.length < BATCH) break;
  }

  // 2) 원본 없는 줄을 지운다. 방금 쓴 줄은 두고 본다 — 원본 저장을 기다리는 중일 수 있다.
  //    복원 뒤에도 같다: 복원은 새 요청만 막고, 이미 들어와 도는 요청과 워커를 기다리지 않는다
  const settled = new Date(now.getTime() - ORPHAN_GRACE_MS);
  let lastRef = null;
  for (;;) {
    const page = await HistoryEntry.find({ kind: kind.kind, ...(lastRef ? { refId: { $gt: lastRef } } : {}) })
      .select('refId createdAt').sort({ refId: 1 }).limit(BATCH).lean();
    if (!page.length) break;
    lastRef = page[page.length - 1].refId;
    const alive = new Set((await Model.find({ ...kind.filter, _id: { $in: page.map((e) => e.refId) } }).distinct('_id')).map(String));
    const orphans = page
      .filter((e) => !alive.has(String(e.refId)) && e.createdAt < settled)
      .map((e) => e._id);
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
 * 기존 기록을 히스토리로 옮기는 일도 이것이 한다. 언제 도는지는 ensureBuilt · rebuild 를 본다.
 * 한 종류가 실패해도 나머지는 계속한다. 0건이어도 건수를 남긴다.
 *
 * @param {object} [options]
 * @param {boolean} [options.full] 이미 있는 줄도 원본대로 다시 쓴다 (복원 뒤). 평소에는 빠진 줄을 채우고
 *   주인이 어긋난 줄만 고친다
 * @returns {Promise<Array<{kind, sources, inserted, rewritten, removed, unclassified, failed, error?}>>}
 */
async function reconcile({ now = new Date(), log = console.log, full = false } = {}) {
  const results = [];
  // 유일 색인(kind + refId)이 선 뒤에 쓴다 — 없으면 동시에 돈 맞추기가 같은 줄을 둘 만든다
  try {
    await HistoryEntry.init();
  } catch (error) {
    console.error(`⚠️ 히스토리 색인을 확인하지 못해 맞추기를 건너뛴다: ${error.message}`);
    return results;
  }
  for (const kind of KINDS) {
    try {
      results.push(await reconcileKind(kind, { now, full }));
    } catch (error) {
      console.error(`⚠️ 히스토리 맞추기 실패 ${kind.kind}: ${error.message}`);
      results.push({ kind: kind.kind, sources: 0, inserted: 0, rewritten: 0, removed: 0, unclassified: 0, failed: 0, error: error.message });
    }
  }
  log(`🧾 히스토리 맞추기${full ? ' (전체 다시 쓰기)' : ''}: ${results.map((r) => (r.error
    ? `${r.kind} 실패`
    : `${r.kind} 원본 ${r.sources} · 줄 추가 ${r.inserted} · 줄 삭제 ${r.removed}`
      + `${r.rewritten ? ` · 다시 씀 ${r.rewritten}` : ''}${r.unclassified ? ` · 종류 추정 ${r.unclassified}` : ''}${r.failed ? ` · 넣지 못함 ${r.failed}` : ''}`)).join(' | ')}`);
  return results;
}

/** 맞추기가 빠짐없이 끝났는가 — 모든 종류가 돌았고 실패 · 넣지 못한 것이 없다 */
const isComplete = (results) => results.length === KINDS.length && results.every((r) => !r.error && !r.failed);

/** 히스토리를 어느 판까지 만들어 두었는지 설정에 적는다 */
async function markBuilt() {
  const SystemSettings = require('../models/SystemSettings');
  await SystemSettings.updateOne({ key: 'global' }, { $set: { 'history.builtVersion': ROW_VERSION } }, { upsert: true });
}

/**
 * 히스토리를 원본에 맞추고, 빠짐없이 끝났으면 판을 적는다. 복원 뒤(full)와 관리자의 수동 실행이 쓴다.
 * @returns {Promise<{ results: Array, complete: boolean }>}
 */
async function rebuild({ full = false, log = console.log, now } = {}) {
  const results = await reconcile({ full, log, ...(now ? { now } : {}) });
  const complete = isComplete(results);
  if (complete) await markBuilt();
  else log('🧾 히스토리 맞추기가 다 끝나지 않았다 — 판을 적지 않는다 (다음 서버 시작 때 다시 맞춘다)');
  return { results, complete };
}

/**
 * 서버가 뜰 때: 히스토리가 지금 판까지 만들어져 있으면 아무것도 하지 않는다.
 *
 * 새 버전은 원본을 만들 때 반드시 기록을 쓰므로(create) 정상 경로에서는 어긋나지 않는다. 그래서 켤 때마다 전체를
 * 훑지 않는다 — 기록이 수십만 건이면 그것만으로 시작이 몇 초씩 늦어진다. 전체 맞추기가 도는 때는
 * 기존 기록을 처음 옮길 때와, 줄을 만드는 규칙이 바뀐 배포의 첫 시작뿐이다 (복원 뒤는 rebuild 가 따로 돈다).
 * 원본 없는 기록은 목록이 만났을 때 지우고(historyList), 드물게 빠진 기록은 관리자가 수동으로 다시 맞춘다.
 *
 * @returns {Promise<{ ran: boolean, complete: boolean, results: Array }>}
 */
async function ensureBuilt({ log = console.log } = {}) {
  const SystemSettings = require('../models/SystemSettings');
  const settings = await SystemSettings.getGlobal();
  const built = settings?.history?.builtVersion || 0;
  if (built === ROW_VERSION) {
    log(`🧾 히스토리 맞추기 건너뜀: 판 ${ROW_VERSION} 까지 만들어져 있다`);
    return { ran: false, complete: true, results: [] };
  }
  log(`🧾 히스토리를 판 ${built} → ${ROW_VERSION} 로 맞춘다 (기존 기록 이전 · 규칙 변경)`);
  return { ran: true, ...(await rebuild({ log })) };
}

module.exports = { create, record, forget, refresh, reconcile, rebuild, ensureBuilt, idsOf, ORPHAN_GRACE_MS, ROW_VERSION };
