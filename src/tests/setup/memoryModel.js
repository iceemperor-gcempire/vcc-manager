// 테스트용 메모리 모델 — 히스토리 서비스가 쓰는 조회 모양만 흉내 낸다 (#1348).
// 실제 Mongo 의 조건 평가를 대신하지 않는다. 조건이 실제 데이터에서 맞는지는 알파의 실제 DB 로 확인한다.

let mockSeq = 0;
const nextId = () => (++mockSeq).toString(16).padStart(24, '0');

const comparable = (v) => (v instanceof Date ? v.getTime() : v && v._id ? String(v._id) : v === undefined || v === null ? v : typeof v === 'number' || typeof v === 'boolean' ? v : String(v));
const getPath = (doc, path) => path.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), doc);

const isOperators = (cond) => !!cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond) && Object.keys(cond).some((k) => k.startsWith('$'));

function matchValue(value, cond) {
  // 배열 칸은 Mongo 처럼 "원소 가운데 하나라도 맞으면" 맞는다 (tags: X, allowedGroupIds: { $in: [...] }). 부정 연산자는 "어느 원소도"
  if (Array.isArray(value)) {
    if (isOperators(cond)) {
      return Object.entries(cond).every(([op, arg]) => {
        if (op === '$exists') return Boolean(arg);            // 칸이 있다
        if (op === '$size') return value.length === arg;
        if (op === '$all') return arg.every((want) => value.some((el) => comparable(el) === comparable(want)));
        if (op === '$nin' || op === '$ne') return value.every((el) => matchValue(el, { [op]: arg }));
        return value.some((el) => matchValue(el, { [op]: arg }));
      });
    }
    return value.some((el) => comparable(el) === comparable(cond));
  }
  if (isOperators(cond)) {
    if ('$regex' in cond) return new RegExp(cond.$regex, cond.$options || '').test(String(value ?? ''));
    return Object.entries(cond).every(([op, arg]) => {
      if (op === '$exists') return (value !== undefined) === Boolean(arg);
      if (op === '$size') return false;   // 배열이 아닌 칸은 $size 에 맞지 않는다
      const v = comparable(value);
      if (op === '$in') return arg.map(comparable).includes(v);
      if (op === '$nin') return !arg.map(comparable).includes(v);
      if (op === '$ne') return v !== comparable(arg);
      if (op === '$gt') return v > comparable(arg);
      if (op === '$lt') return v < comparable(arg);
      if (op === '$lte') return v <= comparable(arg);
      if (op === '$gte') return v >= comparable(arg);
      if (op === '$all') return false;   // 배열이 아닌 칸은 $all 에 맞지 않는다
      throw new Error(`memoryModel: 모르는 연산자 ${op}`);
    });
  }
  return comparable(value) === comparable(cond);
}
const matches = (doc, filter = {}) => Object.entries(filter).every(([path, cond]) => (path === '$or'
  ? cond.some((alt) => matches(doc, alt))
  : matchValue(getPath(doc, path), cond)));

// select 에 적은 칸만 남기는 함수 — 'a b' · '-a' · ['a'] · { a: 1 }. 점으로 이은 경로는 맨 위 칸을 통째로 남긴다
function projector(spec) {
  const names = typeof spec === 'string' ? spec.split(/\s+/).filter(Boolean)
    : Array.isArray(spec) ? spec
    : Object.entries(spec || {}).map(([key, on]) => (on ? key : `-${key}`));
  const dropped = names.filter((name) => name.startsWith('-')).map((name) => name.slice(1));
  const kept = names.filter((name) => !name.startsWith('-')).map((name) => name.replace(/^\+/, '').split('.')[0]);
  if (kept.length === 0) return (doc) => Object.fromEntries(Object.entries(doc).filter(([key]) => !dropped.includes(key)));
  return (doc) => Object.fromEntries(Object.entries(doc).filter(([key]) => (key === '_id' ? !dropped.includes('_id') : kept.includes(key))));
}

function query(run) {
  const state = { sort: null, limit: null, lean: false, project: null };
  const q = {
    // lean() 과 함께 쓰인 select 는 실제처럼 고른 칸만 돌려준다 (#1428) — 고르지 않은 칸을 읽는 코드를 테스트가 놓치지 않게.
    // lean 이 아니면 저장된 문서 객체를 그대로 준다: 받은 문서를 고쳐 저장하는 코드가 같은 객체를 써야 한다
    select: (spec) => { state.project = spec ? projector(spec) : null; return q; },
    lean: () => { state.lean = true; return q; },
    populate: () => q,
    sort: (spec) => { state.sort = spec; return q; },
    limit: (n) => { state.limit = n; return q; },
    exec: async () => {
      let rows = run();
      if (state.sort) {
        const keys = Object.entries(state.sort);
        rows = [...rows].sort((a, b) => {
          for (const [field, dir] of keys) {
            const x = comparable(getPath(a, field)); const y = comparable(getPath(b, field));
            if (x !== y) return x > y ? dir : -dir;
          }
          return 0;
        });
      }
      if (state.limit) rows = rows.slice(0, state.limit);
      return state.lean && state.project ? rows.map(state.project) : rows;
    },
    distinct: async (field) => [...new Set((await q.exec()).map((d) => getPath(d, field)))],
    then: (ok, fail) => q.exec().then(ok, fail),
  };
  return q;
}

/**
 * @param {string} modelName
 * @param {{ uniqueKey?: (doc) => string }} [opts] 유일 색인 흉내 — 같은 키가 있으면 11000
 */
function mockModel(modelName, { uniqueKey } = {}) {
  const M = { modelName, docs: [], now: () => new Date() };
  // 실제 Mongo 처럼, 새로 넣을 때는 조건의 등호 값이 문서에 들어간다
  const equalities = (filter) => Object.fromEntries(Object.entries(filter || {}).filter(([k, v]) => !k.startsWith('$') && !(v && typeof v === 'object' && !(v instanceof Date) && Object.keys(v).some((x) => x.startsWith('$')))));
  const dupError = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  const insert = (fields) => {
    const doc = { _id: nextId(), createdAt: M.now(), ...fields };
    if (uniqueKey && M.docs.some((d) => uniqueKey(d) === uniqueKey(doc))) throw dupError();
    M.docs.push(doc);
    return doc;
  };
  M.reset = () => { M.docs = []; };
  M.find = jest.fn((filter) => query(() => M.docs.filter((d) => matches(d, filter))));
  M.findById = jest.fn((id) => {
    const q = query(() => M.docs.filter((d) => String(d._id) === String(id)));
    const exec = q.exec;
    q.exec = async () => (await exec())[0] || null;
    return q;
  });
  M.findOne = jest.fn((filter) => {
    const q = query(() => M.docs.filter((d) => matches(d, filter)));
    const exec = q.exec;
    q.exec = async () => (await exec())[0] || null;
    return q;
  });
  M.exists = jest.fn(async (filter) => { const hit = M.docs.find((d) => matches(d, filter)); return hit ? { _id: hit._id } : null; });
  M.deleteOne = jest.fn(async (filter) => {
    const hit = M.docs.find((d) => matches(d, filter));
    if (hit) M.docs = M.docs.filter((d) => d !== hit);
    return { deletedCount: hit ? 1 : 0 };
  });
  M.updateMany = jest.fn(async (filter, update) => {
    const hits = M.docs.filter((d) => matches(d, filter));
    for (const d of hits) {
      Object.assign(d, update.$set || {});
      for (const key of Object.keys(update.$unset || {})) delete d[key];
      for (const [key, by] of Object.entries(update.$inc || {})) d[key] = (d[key] || 0) + by;
    }
    return { modifiedCount: hits.length };
  });
  M.countDocuments = jest.fn(async (filter) => M.docs.filter((d) => matches(d, filter)).length);
  M.create = jest.fn(async (fields) => insert(fields));
  M.insertMany = jest.fn(async (rows) => {
    const done = []; const writeErrors = [];
    rows.forEach((row, index) => { try { done.push(insert(row)); } catch (e) { writeErrors.push({ index, code: 11000 }); } });
    if (writeErrors.length) throw Object.assign(dupError(), { writeErrors, insertedDocs: done });
    return done;
  });
  M.updateOne = jest.fn(async (filter, update, options = {}) => {
    const hit = M.docs.find((d) => matches(d, filter));
    if (hit) { Object.assign(hit, update.$set || {}); return { matchedCount: 1, upsertedCount: 0 }; }
    if (!options.upsert) return { matchedCount: 0, upsertedCount: 0 };
    insert({ ...equalities(filter), ...(update.$setOnInsert || {}), ...(update.$set || {}) });
    return { matchedCount: 0, upsertedCount: 1 };
  });
  M.init = jest.fn(async () => M);
  M.bulkWrite = jest.fn(async (ops) => {
    let upsertedCount = 0; let modifiedCount = 0;
    for (const { updateOne } of ops) {
      const hit = M.docs.find((d) => matches(d, updateOne.filter));
      if (hit) {
        const before = JSON.stringify(hit);
        Object.assign(hit, updateOne.update.$set || {});
        if (JSON.stringify(hit) !== before) modifiedCount++;
      } else if (updateOne.upsert) { insert({ ...equalities(updateOne.filter), ...(updateOne.update.$setOnInsert || {}), ...(updateOne.update.$set || {}) }); upsertedCount++; }
    }
    return { upsertedCount, modifiedCount };
  });
  M.deleteMany = jest.fn(async (filter) => {
    const before = M.docs.length;
    M.docs = M.docs.filter((d) => !matches(d, filter));
    return { deletedCount: before - M.docs.length };
  });
  return M;
}

module.exports = { mockModel, nextId };
