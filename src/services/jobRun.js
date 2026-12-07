// 작업을 실행할 때 읽는 것은 작업 문서다 (#1422).
//
// 대기열(Redis)에는 작업의 식별자만 싣는다. 워커는 시작을 승인받으며 돌려받은 **그 작업 문서**에서 실행할 것을 읽는다 —
// 재시도 · 계속하기 · 작업 상세 화면이 읽는 바로 그 문서다. 실행에 쓰는 값을 대기열에 한 벌 더 두지 않는다.
//
//   - **입력** (`storedInputOf`): 문서의 `inputData` 를 JSON 으로 바꾼 값에 작업 주인의 식별자(`userId`)를 붙인 것이다.
//     스키마를 거쳐 저장된 값이라 넣는 쪽이 넘긴 값과 꼴이 다를 수 있다 (달라지는 꼴의 표: jobRun.test.js).
//     재시도가 넘기는 값은 저장된 입력이므로, 처음 도는 작업과 다시 도는 작업의 처리기가 같은 꼴을 받는다
//   - **판의 사본** (`storedSpecOf`): 만들 때 적어 둔 워크플로 본문(`workflowData`)과 실행 명세(`runSpec`) — 넣을 때의 판이다.
//     넣은 뒤에 판을 고쳐도 대기 중인 작업은 넣을 때의 판으로 돈다. 서버의 종류 · 주소 · 키는 여기 없다 —
//     실행하는 자리에서 서버 문서에서 읽는다 (jobConnection, #1411)
//   - **첨부를 읽을 수 있는 소유자 범위**: 넣는 쪽이 정해 준 값을 명세에 그대로 적어 둔다. 실행할 때 다시 계산하지 않는다
//
// 실행 명세를 적는 곳은 대기열 입구 하나, 읽는 곳은 워커 하나다 (jobRun.test.js 가 소스를 읽어 적어 둔다).
// 재시도는 옛 작업의 명세를 읽지 않는다 — 지금의 판으로 새 작업을 만든다.

const RUN_RECORD_MISSING = '이 작업에는 실행에 필요한 기록이 없습니다 (이 버전으로 올리기 전에 대기열에 들어간 작업입니다). 다시 시도해 주세요';

/** 작업 문서에 실행 명세가 없다 — 이 구조를 넣기 전에 대기열에 들어간 작업이다. 문구는 고정된 안내 하나다 */
class RunRecordMissingError extends Error {
  constructor() {
    super(RUN_RECORD_MISSING);
    this.name = 'RunRecordMissingError';
    this.code = 'RUN_RECORD_MISSING';
  }
}

/**
 * 대기열에 넣을 때 작업 문서에 적어 두는 실행 명세 — JSON 글이다 (작업 문서의 `runSpec` 칸).
 * 글로 적는 이유: 판의 입력 칸 정의를 스키마 · 저장 형식이 다시 다듬지 않게, 적은 글 그대로 읽힌다.
 * @param {object} workboard 대기열 입구가 읽은 판 문서 (서버를 붙여 읽은 것)
 * @param {'any'|string[]} attachmentOwners 넣는 쪽이 정한 허용 소유자 (attachmentOwnership.resolveAttachmentOwners 의 결과)
 * @returns {string}
 */
function writeRunSpec(workboard, attachmentOwners) {
  return JSON.stringify({
    // 서버는 식별자만 적는다 — 주소 · 키 · 제한 시간은 실행하는 자리에서 그 식별자로 읽는다 (#1411)
    serverId: workboard.serverId?._id ? String(workboard.serverId._id) : undefined,
    outputFormat: workboard.outputFormat,
    additionalInputFields: workboard.additionalInputFields,
    attachmentOwnerIds: attachmentOwners,
  });
}

/**
 * 처리기가 받는 입력 — 저장된 입력을 JSON 으로 바꾼 값에 작업 주인의 식별자를 붙인다.
 * @param {{ toObject: Function }} job 시작을 승인받으며 돌려받은 작업 문서
 * @returns {object}
 */
function storedInputOf(job) {
  const stored = job.toObject();
  return { ...JSON.parse(JSON.stringify(stored.inputData ?? {})), userId: String(stored.userId) };
}

/**
 * 넣을 때 적어 둔 판의 사본과 허용 소유자.
 * @param {{ toObject: Function }} job 시작을 승인받으며 돌려받은 작업 문서
 * @returns {{ workboardData: { serverId?: string, outputFormat?: string, additionalInputFields?: Array, workflowData?: string }, attachmentOwnerIds: 'any'|string[]|undefined }}
 * @throws {RunRecordMissingError} 명세가 없거나 읽히지 않으면
 */
function storedSpecOf(job) {
  const stored = job.toObject();
  let spec = null;
  if (typeof stored.runSpec === 'string') {
    try { spec = JSON.parse(stored.runSpec); } catch (parseError) { spec = null; }
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new RunRecordMissingError();
  return {
    workboardData: {
      serverId: spec.serverId,
      outputFormat: spec.outputFormat,
      additionalInputFields: spec.additionalInputFields,
      workflowData: stored.workflowData,
    },
    attachmentOwnerIds: spec.attachmentOwnerIds,
  };
}

module.exports = { writeRunSpec, storedInputOf, storedSpecOf, RunRecordMissingError, RUN_RECORD_MISSING };
