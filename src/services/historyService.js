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
const { errorMessage, val } = require('../utils/logError');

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
    console.error(`⚠️ 히스토리 줄에 넣을 이름을 읽지 못했다 ${val(kind.kind)}:${val(doc._id)}: ${errorMessage(error)}`);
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
    console.error(`⚠️ 히스토리 줄 쓰기 실패 ${val(kind.kind)}:${val(doc._id)}: ${errorMessage(error)}`);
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
 * 그 값을 스키마로 바꿔 본 꼴 — 스키마에 맞춰 바꿔 보기만 한다. 저장하지 않고, 히스토리 줄도 쓰지 않는다.
 * 저장하기 전에 "보낸 값과 스키마로 바꿔 본 값에서 같은 것이 읽히는가"를 볼 때 쓴다 (#1422). create 와 같은 길(모델의 생성자)로 바꾼
 * 값이다. 저장 형식(BSON)을 지나 다시 읽어 온 문서의 꼴은 여기서 만들지 않는다. 값이 스키마에 맞지 않아도 던지지 않는다 — 받을지 말지는 create 의 검증이 정한다
 */
function storedFormOf(Model, fields) {
  return new Model(fields).toObject();
}

/**
 * 지우려는 원본의 id 를 미리 읽어 둔다 (조건으로 묶어 지우는 삭제용). 읽지 못해도 던지지 않는다 —
 * 히스토리 때문에 삭제가 실패하지 않는다. 남은 줄은 원본 없는 줄이라 해가 없고 맞추기가 지운다.
 */
async function idsOf(Model, filter) {
  try {
    return await Model.find(filter).distinct('_id');
  } catch (error) {
    console.error(`⚠️ 히스토리 줄을 거둘 원본 id 를 읽지 못했다 ${val(Model.modelName)}: ${errorMessage(error)}`);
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
    console.error(`⚠️ 히스토리 줄 지우기 실패 ${val(modelName)} ${val(wanted.length)}건 — 다음 맞추기가 지운다: ${errorMessage(error)}`);
    return 0;
  }
}

/**
 * 목록이 만난 "원본이 붙지 않은 기록"을 지운다. forget 보다 좁다 — **넘겨받은 그 기록만**, 그 주인의 것만,
 * 원본이 정말 없을 때만, 방금 쓴 것이 아닐 때만 지운다. 실패해도 던지지 않는다.
 *
 * @param {string} modelName 원본 모델 이름
 * @param {Array<{ _id, refId }>} entries 목록이 읽은 기록
 * @param {{ userId: *, before: Date }} scope 주인과, 이 시각보다 먼저 쓴 기록만
 */
async function forgetEntries(modelName, entries, { userId, before } = {}) {
  const kinds = kindsOfModel(modelName);
  const list = (Array.isArray(entries) ? entries : []).filter((e) => e && e._id && e.refId);
  if (!kinds.length || !list.length || !userId || !before) return 0;
  try {
    const Model = kinds[0].load();
    const alive = new Set((await Model.find({ _id: { $in: list.map((e) => e.refId) } }).distinct('_id')).map(String));
    const gone = list.filter((e) => !alive.has(String(e.refId))).map((e) => e._id);
    if (!gone.length) return 0;
    const result = await HistoryEntry.deleteMany({ _id: { $in: gone }, userId, kind: { $in: kinds.map((k) => k.kind) }, createdAt: { $lt: before } });
    return result?.deletedCount || 0;
  } catch (error) {
    console.error(`⚠️ 원본 없는 히스토리 기록 정리 실패 ${val(modelName)} ${val(list.length)}건: ${errorMessage(error)}`);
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
    const result = await HistoryEntry.updateOne({ kind: kind.kind, refId: doc._id }, rewriteUpdate(fields), { upsert: true });
    // 줄을 새로 만들었으면 원본이 아직 있는지 다시 본다 — 원본을 읽은 뒤 삭제가 원본과 줄을 지웠다면,
    // 방금 만든 줄은 지운 것을 되살린 것이다 (#1388)
    if (result?.upsertedCount && !(await Model.exists({ _id: doc._id }))) {
      await HistoryEntry.deleteOne({ kind: kind.kind, refId: doc._id });
      return false;
    }
    return true;
  } catch (error) {
    console.error(`⚠️ 히스토리 줄 고치기 실패 ${val(modelName)}:${val(id)}: ${errorMessage(error)}`);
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
    // 검증에 걸린 줄은 오류 없이 빠진다 — 들어간 수가 모자라면 "넣지 못함"으로 센다 (판을 적지 않게)
    if (done.length < rows.length) {
      counts.failed += rows.length - done.length;
      console.error(`⚠️ 히스토리 줄 ${val(kind.kind)} ${val(rows.length - done.length)}건이 검증에 걸려 들어가지 않았다`);
    }
  } catch (error) {
    const writeErrors = Array.isArray(error?.writeErrors) ? error.writeErrors : null;
    if (!writeErrors && error?.code !== 11000) throw error;
    const errors = writeErrors || [error];
    const raced = errors.filter((e) => (e.code ?? e.err?.code) === 11000).length;
    const failed = errors.length - raced;
    counts.inserted += Math.max(0, rows.length - errors.length);
    counts.failed += failed;
    if (failed) console.error(`⚠️ 히스토리 줄 ${val(kind.kind)} ${val(failed)}건을 넣지 못했다: ${errorMessage(error)}`);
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

async function reconcileKind(kind, { now, full, since, settledBefore }) {
  const Model = kind.load();
  const counts = { kind: kind.kind, sources: 0, inserted: 0, rewritten: 0, removed: 0, unclassified: 0, failed: 0 };

  // 1) 줄 없는 원본에 줄을 만든다. 먼저 id 와 주인만 읽어 빠진 것을 가리고, 줄을 만들 문서만 본문을 읽는다
  // since 가 있으면 그 뒤에 만든 원본만 본다 (ObjectId 는 만든 시각 순이다)
  let lastId = since ? mongoose.Types.ObjectId.createFromTime(Math.floor(since.getTime() / 1000)) : null;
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

  // 최근 것만 볼 때는 원본 없는 줄을 훑지 않는다 (목록이 만났을 때 지운다)
  if (since) return counts;

  // 2) 원본 없는 줄을 지운다. 방금 쓴 줄은 두고 본다 — 원본 저장을 기다리는 중일 수 있다.
  //    복원은 새 요청만 막고 이미 들어와 도는 요청과 워커를 기다리지 않으므로, 복원을 시작한 뒤에 쓴 줄도 두고 본다.
  //    settledBefore(복원을 시작한 시각)보다 먼저 쓴 줄은 기다릴 원본이 없으므로 두고 보지 않는다 (#1388)
  const graced = new Date(now.getTime() - ORPHAN_GRACE_MS);
  const settled = settledBefore && settledBefore > graced ? settledBefore : graced;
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
 * @param {Date} [options.settledBefore] 이 시각보다 먼저 쓴 원본 없는 줄은 유예 없이 지운다. **복원만 쓴다**
 *   (복원을 시작한 시각) — 관리자의 수동 맞추기에 주면 만드는 중인 작업의 줄이 지워진다
 * @param {boolean} [options.full] 이미 있는 줄도 원본대로 다시 쓴다 (복원 뒤). 평소에는 빠진 줄을 채우고
 *   주인이 어긋난 줄만 고친다
 * @returns {Promise<Array<{kind, sources, inserted, rewritten, removed, unclassified, failed, error?}>>}
 */
async function reconcile({ now = new Date(), log = console.log, full = false, since = null, settledBefore = null } = {}) {
  const results = [];
  // 유일 색인(kind + refId)이 선 뒤에 쓴다 — 없으면 동시에 돈 맞추기가 같은 줄을 둘 만든다
  try {
    await HistoryEntry.init();
  } catch (error) {
    console.error(`⚠️ 히스토리 색인을 확인하지 못해 맞추기를 건너뛴다: ${errorMessage(error)}`);
    return results;
  }
  for (const kind of KINDS) {
    try {
      results.push(await reconcileKind(kind, { now, full, since, settledBefore }));
    } catch (error) {
      console.error(`⚠️ 히스토리 맞추기 실패 ${val(kind.kind)}: ${errorMessage(error)}`);
      results.push({ kind: kind.kind, sources: 0, inserted: 0, rewritten: 0, removed: 0, unclassified: 0, failed: 0, error: error.message });
    }
  }
  log(`🧾 히스토리 맞추기${val(full ? ' (전체 다시 쓰기)' : '')}: ${val(results.map((r) => (r.error
    ? `${r.kind} 실패`
    : `${r.kind} 원본 ${r.sources} · 줄 추가 ${r.inserted} · 줄 삭제 ${r.removed}`
      + `${r.rewritten ? ` · 다시 씀 ${r.rewritten}` : ''}${r.unclassified ? ` · 종류 추정 ${r.unclassified}` : ''}${r.failed ? ` · 넣지 못함 ${r.failed}` : ''}`)).join(' | '))}`);
  return results;
}

/** 맞추기가 빠짐없이 끝났는가 — 모든 종류가 돌았고 실패 · 넣지 못한 것이 없다 */
const isComplete = (results) => results.length === KINDS.length && results.every((r) => !r.error && !r.failed);

const STATE_KEY = { key: 'build' };
// 서버가 뜰 때 최근 원본만 훑는 범위 — 그 사이 기록 쓰기가 실패했거나 쓰는 도중 서버가 내려간 작업을 채운다
const RECENT_CHECK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 히스토리를 지금 판까지 만들었다고 적는다.
 * clearFull: "전부 다시 써야 한다" 표시도 내린다 — 전체 다시 쓰기가, 도는 동안 새 복원이 끼어들지 않고 끝났을 때만
 */
async function markBuilt({ clearFull }) {
  const HistoryState = require('../models/HistoryState');
  await HistoryState.updateOne(STATE_KEY, { $set: { builtVersion: ROW_VERSION, ...(clearFull ? { needsFull: false } : {}) } }, { upsert: true });
}

/**
 * 원본이 통째로 바뀌려 한다(복원) — 있는 기록까지 다시 써야 한다고 적어 둔다. **원본을 쓰기 전에** 부른다.
 * 복원이 도중에 죽거나 다시 쓰기가 실패해도 이 표시가 남아, 다음 서버 시작이 전체를 다시 쓴다.
 * (판 표시는 백업에 들어가지 않는 컬렉션에 있어 복원이 덮어쓰지 못한다)
 */
async function requireFullRebuild() {
  fullDemands += 1;
  const HistoryState = require('../models/HistoryState');
  await HistoryState.updateOne(STATE_KEY, { $set: { needsFull: true } }, { upsert: true });
}

let rebuilding = false;
// 복원이 "전부 다시 써야 한다"고 적은 횟수. 맞추기가 도는 동안 이 값이 바뀌었으면 그 맞추기는 복원 전의 원본을
// 읽었을 수 있다 — 끝나도 표시를 내리지 않는다 (#1388: 수동 맞추기가 도는 중에 복원이 원본을 갈아 끼운 경우)
let fullDemands = 0;

/**
 * 히스토리를 원본에 맞추고, 빠짐없이 끝났으면 판을 적는다. 복원 뒤(full) · 관리자의 수동 실행 · 첫 이전이 쓴다.
 * 한 번에 하나만 돈다 — 도는 중에 또 부르면 409 로 던진다 (전체를 두 번 훑지 않는다).
 * @returns {Promise<{ results: Array, complete: boolean }>}
 */
async function rebuild({ full = false, log = console.log, now, settledBefore = null } = {}) {
  if (rebuilding) throw Object.assign(new Error('히스토리 맞추기가 이미 돌고 있습니다. 끝난 뒤 다시 시도하세요.'), { status: 409 });
  rebuilding = true;
  try {
    const demandsAtStart = fullDemands;
    const results = await reconcile({ full, log, settledBefore, ...(now ? { now } : {}) });
    const complete = isComplete(results);
    const undisturbed = demandsAtStart === fullDemands;
    if (complete) await markBuilt({ clearFull: full && undisturbed });
    else log('🧾 히스토리 맞추기가 다 끝나지 않았다 — 판을 적지 않는다 (다음 서버 시작 때 다시 맞춘다)');
    if (complete && !undisturbed) log('🧾 히스토리 맞추기 도중 복원이 시작됐다 — 전체 다시 쓰기 표시를 남긴다 (다음 서버 시작 때 다시 쓴다)');
    return { results, complete };
  } finally {
    rebuilding = false;
  }
}

/**
 * 서버가 뜰 때: 히스토리가 지금 판까지 만들어져 있으면 전체를 훑지 않는다.
 *
 * 새 버전은 원본을 만들 때 반드시 기록을 쓰므로(create) 정상 경로에서는 어긋나지 않는다. 그래서 켤 때마다 전체를
 * 훑지 않는다 — 기록이 수십만 건이면 그것만으로 시작이 몇 초씩 늦어진다. 전체 맞추기가 도는 때는
 *   - 기존 기록을 처음 옮길 때, 줄을 만드는 규칙이 바뀐 배포의 첫 시작 (판이 다르다)
 *   - 복원이 끝나지 못했을 때 (needsFull 이 남아 있다) — 있는 기록까지 다시 쓴다
 * 그 밖에는 **최근 원본만** 본다: 기록 쓰기가 실패했거나 쓰는 도중 서버가 내려간 작업은 최근 것이다.
 * 원본 없는 기록은 목록이 만났을 때 지우고(historyList), 더 오래된 어긋남은 관리자가 수동으로 다시 맞춘다.
 *
 * @returns {Promise<{ ran: 'full'|'build'|'recent', complete: boolean, results: Array }>}
 */
async function ensureBuilt({ log = console.log, now = new Date() } = {}) {
  const HistoryState = require('../models/HistoryState');
  const state = (await HistoryState.findOne(STATE_KEY).lean()) || {};
  const built = state.builtVersion || 0;
  if (state.needsFull) {
    log('🧾 복원 뒤의 히스토리 다시 쓰기가 끝나지 않았다 — 전체를 다시 쓴다');
    return { ran: 'full', ...(await rebuild({ full: true, log })) };
  }
  if (built !== ROW_VERSION) {
    log(`🧾 히스토리를 판 ${val(built)} → ${val(ROW_VERSION)} 로 맞춘다 (기존 기록 이전 · 규칙 변경)`);
    return { ran: 'build', ...(await rebuild({ log })) };
  }
  // 판이 같다 — 최근 것만 본다. 0건이어도 한 줄 남긴다
  const since = new Date(now.getTime() - RECENT_CHECK_MS);
  const results = await reconcile({ now, since, log: () => {} });
  const added = results.reduce((n, r) => n + (r.inserted || 0), 0);
  const fixed = results.reduce((n, r) => n + (r.rewritten || 0), 0);
  const failed = results.filter((r) => r.error).map((r) => r.kind);
  log(`🧾 히스토리 확인 (판 ${val(ROW_VERSION)}, 최근 ${val(RECENT_CHECK_MS / 86400000)}일): 원본 ${val(results.reduce((n, r) => n + (r.sources || 0), 0))} · 빠진 기록 추가 ${val(added)} · 고침 ${val(fixed)}${val(failed.length ? ` · 실패 ${failed.join(',')}` : '')}`);
  return { ran: 'recent', complete: isComplete(results), results };
}

module.exports = { create, storedFormOf, record, forget, forgetEntries, refresh, reconcile, rebuild, ensureBuilt, requireFullRebuild, idsOf, ORPHAN_GRACE_MS, RECENT_CHECK_MS, ROW_VERSION };
