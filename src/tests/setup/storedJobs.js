// 작업 모델을 DB 없이 — 실제 스키마로 만들고, 저장 형식(BSON)을 지나게 한 뒤 다시 읽은 문서로 돌려준다 (#1422).
//
// 대기열 입구가 만든 작업 문서를 워커가 읽는 것을 저장소 하나로 잇는다: create 로 들어간 값이 스키마와 저장 형식을 지나고,
// 시작 승인(transitionStatus — 실제 코드다)이 돌려주는 문서로 나온다. 그래서 "입구가 저장한 것을 워커가 읽는다"를 테스트가 실제로 지난다.
// 실제 Mongo 의 조건 평가를 대신하지 않는다 — 갱신 조건은 식별자와 지금 상태(`status: { $in }`)만 본다.
//
// 쓰는 법 (파일 맨 위에서):
//   jest.mock('../models/ImageGenerationJob', () => jest.requireActual('./setup/storedJobs').storedJobModel());
// 그 뒤 `ImageGenerationJob.put({ … })` 로 저장된 작업을 하나 놓거나, 대기열 입구(addImageGenerationJob)로 만든다.

const mongoose = require('mongoose');

const DEFAULT_USER = 'a1'.repeat(12);
const DEFAULT_BOARD = '5f0000000000000000000002';
const DEFAULT_SERVER = '5f0000000000000000000001';

function storedJobModel() {
  const Real = jest.requireActual('../../models/ImageGenerationJob');
  const { BSON } = mongoose.mongo;
  const rows = new Map();   // 식별자 글 → 저장 형식을 지난 평범한 객체

  // 저장할 때의 꼴(스키마가 다듬은 값)을 저장 형식에 넣었다 꺼낸다 — 드라이버는 undefined 를 null 로 적는다
  const throughStorage = (doc) => BSON.deserialize(BSON.serialize(doc.toObject({ depopulate: true }), { ignoreUndefined: false }));
  const keyOf = (id) => String(id?._id ?? id).toLowerCase();
  const read = (id) => { const row = rows.get(keyOf(id)); return row ? Real.hydrate(BSON.deserialize(BSON.serialize(row))) : null; };
  const write = (id, set) => { const row = rows.get(keyOf(id)); if (row) Object.assign(row, BSON.deserialize(BSON.serialize(set, { ignoreUndefined: false }))); return row; };
  const statusMatches = (row, filter) => !filter.status || !filter.status.$in || filter.status.$in.includes(row.status);

  /** 만든 작업 문서들 (create 가 돌려준 문서 그대로, 만든 순서) */
  Real.created = [];
  Real.create = jest.fn(async (fields) => {
    const doc = new Real(fields);
    const invalid = doc.validateSync();
    if (invalid) throw invalid;
    rows.set(keyOf(doc._id), throughStorage(doc));
    Real.created.push(doc);
    return doc;
  });

  // 상태 전이는 실제 코드가 돈다 — 그 코드가 부르는 조건부 갱신만 저장소에 잇는다
  const realTransition = Real.transitionStatus;
  Real.transitionStatus = jest.fn((...args) => realTransition.apply(Real, args));
  Real.findOneAndUpdate = jest.fn(async (filter, update) => {
    const row = rows.get(keyOf(filter._id));
    if (!row || !statusMatches(row, filter)) return null;
    write(filter._id, update.$set || {});
    return read(filter._id);
  });
  Real.updateOne = jest.fn(async (filter, update) => {
    const row = rows.get(keyOf(filter._id));
    if (!row || !statusMatches(row, filter)) return { modifiedCount: 0 };
    write(filter._id, update.$set || {});
    return { modifiedCount: 1 };
  });
  Real.findByIdAndUpdate = jest.fn(async (id, update) => {
    if (!rows.has(keyOf(id))) return null;
    write(id, update.$set || update);
    return read(id);
  });
  // 읽기 — 워커 · 취소 확인이 쓰는 꼴만: findById(id).select(…).lean(), 그리고 기다리면 문서
  Real.findById = jest.fn((id) => {
    const chain = {
      select: () => chain,
      lean: async () => { const row = rows.get(keyOf(id)); return row ? BSON.deserialize(BSON.serialize(row)) : null; },
      then: (resolve, reject) => Promise.resolve(read(id)).then(resolve, reject),
    };
    return chain;
  });
  // 기동 때의 작업 정리가 훑는 조회 — 여기서는 하다 만 작업이 없다고 답한다
  Real.find = jest.fn(() => { const chain = { select: () => chain, lean: async () => [] }; return chain; });

  /**
   * 저장된 작업 하나를 놓는다 (대기열 입구를 거치지 않고). 실행 명세는 객체로 주면 JSON 글로 적는다.
   * `spec: null` 이면 명세 없이 놓는다 — 이 구조를 넣기 전에 만들어진 작업이다.
   * @returns {string} 작업의 식별자 글
   */
  Real.put = ({ userId = DEFAULT_USER, workboardId = DEFAULT_BOARD, inputData = { prompt: 'p' }, workflowData = '{}', spec = {}, ...rest } = {}) => {
    const filled = spec === null ? null : {
      serverId: DEFAULT_SERVER, outputFormat: 'image', additionalInputFields: [], attachmentOwnerIds: [String(userId)], ...spec,
    };
    const doc = new Real({
      userId, workboardId, inputData, workflowData,
      ...(filled ? { runSpec: JSON.stringify(filled) } : {}),
      ...rest,
    });
    const invalid = doc.validateSync();
    if (invalid) throw invalid;
    rows.set(keyOf(doc._id), throughStorage(doc));
    return String(doc._id);
  };
  /** 저장된 그대로 (평범한 객체) — 없으면 null */
  Real.storedRow = (id) => { const row = rows.get(keyOf(id)); return row ? BSON.deserialize(BSON.serialize(row)) : null; };
  /** 저장소에서 지운다 — 대기 중에 지워진 작업 */
  Real.drop = (id) => rows.delete(keyOf(id));
  /** 저장소를 비우고 호출 기록을 지운다 */
  Real.resetStore = () => {
    rows.clear();
    Real.created.length = 0;
    for (const name of ['create', 'transitionStatus', 'findOneAndUpdate', 'updateOne', 'findByIdAndUpdate', 'findById', 'find']) Real[name].mockClear();
  };
  return Real;
}

/**
 * 워커를 실제로 돌려 처리기가 받는 값을 본다 — 워커가 작업 문서에서 읽어 넘기는 입력(`inputData`) · 허용 소유자(`attachmentOwners`) ·
 * 판의 사본과 서버 연결(`workboardData`). 처리기 자리에 "받은 값을 적고 멈추는" 함수를 잠시 놓는다 — 처리기는 돌지 않는다.
 * 한 작업은 한 번만 시작된다: 같은 작업으로 두 번 부르면 둘째는 시작 승인을 받지 못한다 (부르는 쪽이 본 값을 적어 둔다).
 * @param {object} queueService 테스트가 불러온 queueService
 * @param {object} data 대기열 항목의 데이터
 * @param {string} key 그 작업이 갈 처리기의 키 (`서버 종류:출력 종류`)
 */
async function handlerArgsOf(queueService, data, key) {
  const SEEN = new Error('처리기까지만 본다');
  const handler = queueService.SERVICE_MAP[key];
  let seen = null;
  queueService.SERVICE_MAP[key] = async (args) => { seen = args; throw SEEN; };
  try {
    const outcome = await queueService.processImageGeneration({ id: 'q', data, progress: () => {} }).then((result) => ({ result }), (error) => ({ error }));
    if (outcome.error !== SEEN) throw outcome.error || new Error(`워커가 처리기(${key})를 부르지 않고 끝났다`);
  } finally {
    queueService.SERVICE_MAP[key] = handler;
  }
  return seen;
}

module.exports = { storedJobModel, handlerArgsOf, DEFAULT_USER, DEFAULT_BOARD, DEFAULT_SERVER };
