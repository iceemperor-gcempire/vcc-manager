// 단위 테스트의 기본 히스토리 서비스 (#1348).
//
// 히스토리 줄은 실제 DB 에 쓴다. 모델을 모의 객체로 바꿔 도는 단위 테스트에서 진짜 서비스를 부르면
// 연결 없는 mongoose 가 기한까지 기다린다. 그래서 기본은 "줄은 쓰지 않고 원본만 만든다"로 둔다.
// 히스토리 자체를 보는 테스트는 `jest.unmock('../services/historyService')` 로 진짜를 쓴다.
// 호출을 확인하려면 `require('../services/historyService')` 의 jest.fn 을 본다.
jest.mock('../../services/historyService', () => ({
  create: jest.fn((Model, fields) => Model.create(fields)),
  // 저장될 꼴을 만들어 보는 함수는 DB 를 쓰지 않는다 — 진짜를 그대로 부른다 (부를 때 읽어 온다)
  storedFormOf: (Model, fields) => jest.requireActual('../../services/historyService').storedFormOf(Model, fields),
  record: jest.fn(async () => true),
  forget: jest.fn(async () => 0),
  idsOf: jest.fn(async () => []),
  refresh: jest.fn(async () => true),
  reconcile: jest.fn(async () => []),
  rebuild: jest.fn(async () => ({ results: [], complete: true })),
  ensureBuilt: jest.fn(async () => ({ ran: 'recent', complete: true, results: [] })),
  requireFullRebuild: jest.fn(async () => {}),
  forgetEntries: jest.fn(async () => 0),
  ORPHAN_GRACE_MS: 10 * 60 * 1000,
}));
