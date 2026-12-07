// 작업을 실행할 때 읽는 것은 작업 문서다 (#1422).
//
// 대기열 항목의 데이터(Bull 의 `data`)는 작업의 식별자 하나다. 워커는 시작을 승인받으며 돌려받은 **그 작업 문서**에서 실행할 것을 읽는다 —
// 재시도 · 계속하기 · 작업 상세 화면이 읽는 바로 그 문서다. 워커가 끝내며 돌려주는 값(결과물의 식별자 · 작업 주인의 식별자 · 사용량과 비용)은
// Bull 이 대기열에 적어 둔다 — 완료 이벤트가 읽는 값이다.
//
//   - **입력** (`storedInputOf`): 문서의 `inputData` 를 JSON 으로 바꾼 값에 작업 주인의 식별자(`userId`)를 붙인 것이다.
//     스키마를 거쳐 저장된 값이라 넣는 쪽이 넘긴 값과 꼴이 다를 수 있다 (달라지는 꼴의 견본 표: jobRun.test.js)
//   - **판의 사본** (`storedSpecOf`): 만들 때 적어 둔 워크플로 본문(`workflowData`)과 실행 명세(`runSpec`) — 넣을 때의 판이다.
//     넣은 뒤에 판을 고쳐도 대기 중인 작업은 넣을 때의 판으로 돈다. 서버의 종류 · 주소 · 키는 여기 없다 —
//     실행하는 자리에서 서버 문서에서 읽는다 (jobConnection, #1411)
//   - **첨부를 읽을 수 있는 소유자 범위**: 범위를 정하는 것은 넣는 쪽이다 (생성 요청 · 재시도 · 실행 루프). 대기열 입구가 넘겨받은 값을
//     한 가지 꼴로 읽어(`resolveAttachmentOwners` — 가리지 않는 범위 `'any'`, 또는 식별자의 목록) 명세에 적고, 워커는 명세의 그 값을
//     같은 함수로 읽는다: `'any'` 는 그대로, 목록은 식별자 꼴인 것만, 하나도 없으면 작업 주인 한 사람
//
// 이 파일의 함수를 부르는 자리: 명세를 적는 `writeRunSpec` 은 대기열 입구, 읽는 `storedInputOf` · `storedSpecOf` 는 워커다
// (jobRun.test.js 가 소스를 읽어 적어 둔다). 재시도는 옛 작업의 명세를 읽지 않는다 — 대기열 입구가 지금의 판으로 새 작업을 만든다.
// 백업 · 복원은 작업 문서를 통째로 다룬다 (이 파일의 함수를 부르지 않는다).
//
// **워커가 읽는 칸은 작업 문서를 만들 때 적힌다.** 입력 · 판의 사본 · 주인을 적는 곳은 대기열 입구가 작업 문서를 만드는 호출이다.
// 만든 뒤에 그 칸에 쓰는 코드는 태그 정리와 백업 복원이다 — 태그를 지울 때 입력의 태그 목록에서 그 태그를 떼고 (tagCleanup),
// 복원은 백업 파일의 문서를 작업 문서로 쓴다 (restoreService).
// 그 밖의 쓰기는 상태와 그에 딸린 값 · 메모 · 대화의 식별자 · 입력을 채워 만든 워크플로 · 재시도 횟수를 적는다.
// 작업 모델을 쓰는 자리는 jobRun.test.js 가 표로 적어 둔다 (모델을 넘겨받은 쪽이 그 이름으로 하는 쓰기는 그 표가 읽지 않는다) —
// 줄이 생기면 그 쓰기가 대기 중인 작업의 입력 · 판의 사본 · 주인을 바꾸는지부터 본다. 대기 중인 작업의 입력을 바꾸는 일은 대기열 입구를
// 다시 지나는 새 작업으로 한다.

const RUN_RECORD_MISSING = '이 작업에는 실행에 필요한 기록이 없습니다 (이 버전으로 올리기 전에 대기열에 들어간 작업입니다). 다시 시도해 주세요';

/**
 * 작업 문서의 실행 명세가 없거나, 객체를 적은 글로 읽히지 않는다. 이 구조를 넣기 전에 대기열에 들어간 작업의 문서에는 그 칸이 없다.
 * 문구는 고정된 안내 하나다
 */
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
 * @param {'any'|string[]} attachmentOwners 대기열 입구가 한 가지 꼴로 읽은 허용 소유자 (attachmentOwnership.resolveAttachmentOwners 의 결과)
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
