// 대기열에서 꺼낸 작업의 판정(#1452)이 부르는 조회의 대역 — 사용자와 판.
//
// 워커는 꺼낸 작업을 실행하기 전에 판정 파일(services/workboardUse 의 loadWorkboardForOwner)에 묻고, 그 판정은 둘을 읽는다:
//   User.findById(주인).select('…')                                 — 문서로 (lean 이 아니다)
//   Workboard.findById(판).select('…').populate('serverId', '…')    — 고른 칸만
// 대기열 입구(loadWorkboardForQueue)는 같은 모델을 `Workboard.findById(판).populate('serverId')` 로 통째로 읽는다.
//
// 여기의 대역은 그 꼴들을 한 사슬로 받고 **고른 칸만 남긴 값**을 돌려준다 — 판정에 쓰는 칸을 고르지 않은 읽기는 실제 조회처럼 그 칸이 없는
// 문서로 판정된다 (본보기: workboardUse.test.js 의 조회 흉내). 무엇을 골라 읽고 붙였는지는 조회마다 적어 둔다 (`.reads`).
// 실제 Mongo 의 조건 평가 · Mongoose 의 캐스팅과 기본값 채우기를 대신하지 않는다 — 견본에 적은 값이 그대로 읽힌다.
//
// 쓰는 법 (모델은 파일 맨 위에서 `jest.mock('../models/User', () => ({ findById: jest.fn() }))` 꼴로 바꿔 끼운다):
//   User.findById.mockImplementation(ownerReads((id) => ownerRow(id)));
//   Workboard.findById.mockImplementation(boardReads(() => 판 견본));

/** 견본 주인이 드는 그룹 — 판 견본의 접근 그룹(`allowedGroupIds`)에 이 값을 적으면 견본 주인이 그 판에 접근한다 */
const RECHECK_GROUP = 'e9'.repeat(12);

/** 꺼낸 작업의 판정을 지나는 주인 견본 — 켜져 있고 승인된, 관리자가 아닌 계정이다. 판의 접근 그룹(RECHECK_GROUP)에 든다 */
const ownerRow = (id, over = {}) => ({ _id: id, isAdmin: false, groupIds: [RECHECK_GROUP], isActive: true, approvalStatus: 'approved', ...over });

// 고른 칸만 남긴다 — `_id` 는 고르지 않아도 남는다 (Mongoose 의 select 와 같다). 점으로 이은 경로는 맨 위 칸을 통째로 남긴다
const only = (doc, fields) => {
  const kept = new Set(['_id', ...String(fields).split(' ').filter(Boolean).map((name) => name.split('.')[0])]);
  return Object.fromEntries(Object.entries(doc).filter(([key]) => kept.has(key)));
};
// 붙여 읽은 문서인가 — 식별자(글 · ObjectId) · null 은 아니다
const isDoc = (value) => !!value && typeof value === 'object' && !value._bsontype;

/**
 * 판 조회의 대역 — `Workboard.findById.mockImplementation(boardReads(…))`.
 * 칸을 고르지 않고 서버를 통째로 붙이는 읽기(대기열 입구)는 견본을 그대로 돌려주고, 칸을 고른 읽기(워커의 판정)는 고른 칸만 남긴다.
 * @param {(id: *) => object|null} find 식별자로 판 견본을 찾는다 (없는 판이면 null)
 * @param {{ serverOf?: (id: *) => object|null }} [options] `serverOf` 를 주면 판 견본의 `serverId` 를 **식별자**로 읽고, 붙여 읽을 때 그
 *   함수로 서버 견본을 찾는다 — 없으면 null 이 붙는다 (지워진 서버를 붙여 읽은 꼴). 안 주면 견본의 `serverId` 에 적힌 값을 붙여 읽은 서버로 본다
 * @returns {Function & { reads: Array<{ id: *, select: string[], populate: Array<Array>, lean: number }> }} 부른 조회마다 한 줄을 `reads` 에 적는다
 */
function boardReads(find, { serverOf } = {}) {
  const reads = [];
  const findById = (id) => {
    const calls = { id, select: [], populate: [], lean: 0 };
    reads.push(calls);
    const result = () => {
      let doc = find(id);
      if (!doc) return null;
      for (const fields of calls.select) doc = only(doc, fields);
      for (const [path, fields] of calls.populate) {
        if (path !== 'serverId') throw new Error(`queueRecheckDoubles: 붙여 읽는 경로는 serverId 만 흉내 낸다 — ${String(path)}`);
        const attached = !serverOf ? doc.serverId : doc.serverId == null ? doc.serverId : serverOf(doc.serverId);
        const narrowed = isDoc(attached) && fields !== undefined ? only(attached, fields) : attached;
        if (narrowed !== doc.serverId) doc = { ...doc, serverId: narrowed };
      }
      return doc;
    };
    const chain = {
      calls,
      select: (fields) => { calls.select.push(fields); return chain; },
      populate: (...args) => { calls.populate.push(args); return chain; },
      lean: () => { calls.lean += 1; return chain; },
      then: (resolve, reject) => Promise.resolve().then(result).then(resolve, reject),
    };
    return chain;
  };
  findById.reads = reads;
  return findById;
}

/**
 * 사용자 조회의 대역 — `User.findById.mockImplementation(ownerReads(…))`. `User.findById(id).select('…')` 를 기다리면 고른 칸만 남긴
 * 사용자 견본이 나온다 (없는 계정이면 null).
 * @param {(id: *) => object|null} find 식별자로 사용자 견본을 찾는다
 * @returns {Function & { reads: Array<{ id: *, select: string[], lean: number }> }}
 */
function ownerReads(find) {
  const reads = [];
  const findById = (id) => {
    const calls = { id, select: [], lean: 0 };
    reads.push(calls);
    const result = () => {
      let doc = find(id);
      if (!doc) return null;
      for (const fields of calls.select) doc = only(doc, fields);
      return doc;
    };
    const chain = {
      calls,
      select: (fields) => { calls.select.push(fields); return chain; },
      lean: () => { calls.lean += 1; return chain; },
      then: (resolve, reject) => Promise.resolve().then(result).then(resolve, reject),
    };
    return chain;
  };
  findById.reads = reads;
  return findById;
}

module.exports = { boardReads, ownerReads, ownerRow, RECHECK_GROUP };
