// 판정한 뒤에 사정이 바뀐 작업을 실행 직전에 멈출 때의 말 (#1452).
//
// 작업판을 쓸 수 있는지는 요청을 받을 때 판정한다. 판정한 뒤 실제로 쓰기까지 시간이 있는 자리에서는 그 사이에 사정이 바뀔 수 있다 —
// 주인이 접근 그룹에서 빠진다 · 판이나 서버가 꺼진다 · 판이 다른 서버로 옮겨진다 · 계정의 승인이 풀린다. 그래서
// **저장된 주인의 이름으로 실행되는 자리는, 외부 서버를 부르거나 남의 것을 읽기 직전에 저장된 주인을 지금 다시 읽어 판정한다**
// (판정은 services/workboardUse 의 loadWorkboardForOwner 하나다). 그 자리는 셋이다:
//   - 재시도 (routes/jobs) — 판정에 막히면 새 작업을 만들지 않고 거절한다. 그 거절은 재시도 횟수를 쓰지 않는다
//   - 대기열에서 꺼낸 작업 (queueService 의 워커) — 막히면 아래의 오류를 던져 작업을 실패로 끝낸다
//   - 도는 실행의 단계 직전 (pipelineRunService 의 단계 루프 — 단계의 판, 그리고 프롬프트를 늘려 쓰는 판) — 막히면 그 단계를 실패로 끝낸다
// 채팅의 한 턴도 모델을 부르기 직전마다 같은 판정을 한다 (#1480, chatService — 안내는 그 파일의 고정된 글이다).
// 판정하는 때는 외부 서버에 넘기기 전이다 — 넘긴 뒤의 실행은 이 판정의 대상이 아니다.
//
// 이 파일에는 판정이 없다. 워커가 남기는 사유의 글과 코드, 그리고 그 사유를 알아보는 함수가 있다.

const RECHECK_CODE = 'WORKBOARD_UNUSABLE';

// 막힌 이유마다의 안내 — 고정된 글이다. 판의 이름 · 설정을 싣지 않는다 (판정은 판의 식별자와 판정에 쓰는 칸만 읽는다)
const QUEUED_BLOCK_TEXT = Object.freeze({
  missing: '작업을 넣은 뒤 작업판이 삭제되어 실행하지 않았습니다.',
  no_access: '작업을 넣은 뒤 이 작업판을 쓸 수 없게 되어 실행하지 않았습니다.',
  inactive: '작업을 넣은 뒤 작업판이 비활성으로 바뀌어 실행하지 않았습니다.',
  server_missing: '작업을 넣은 뒤 작업판의 서버를 쓸 수 없게 되어 실행하지 않았습니다.',
  server_inactive: '작업을 넣은 뒤 작업판의 서버를 쓸 수 없게 되어 실행하지 않았습니다.',
  other_server: '작업을 넣은 뒤 작업판의 서버 연결이 바뀌어 실행하지 않았습니다. 다시 시도하면 지금의 연결로 실행합니다.',
});

/** 대기열에서 꺼낸 작업이 판정에 막혔다. 문구는 이유마다 고정된 안내 하나다 */
class RecheckBlockedError extends Error {
  constructor(block) {
    if (!Object.prototype.hasOwnProperty.call(QUEUED_BLOCK_TEXT, block)) {
      throw new Error(`recheckOnUse: 모르는 이유다 — ${String(block)}`);
    }
    super(QUEUED_BLOCK_TEXT[block]);
    this.name = 'RecheckBlockedError';
    this.code = RECHECK_CODE;
    this.block = block;
  }
}

/**
 * 실패한 작업의 사유가 위의 안내인가 — 실행 루프가 단계 작업의 실패 사유를 실행 기록으로 옮길 때 묻는다.
 * 코드가 맞고 글이 위의 표에 있는 글일 때만 그 글을 돌려준다. 다른 사유(외부 서버가 돌려준 오류 글 등)는 옮기지 않는다.
 * @param {{ error?: { message?: string, code?: string } }|null} job 작업 문서 (lean 이어도 된다)
 * @returns {string|null}
 */
function recheckGuideOf(job) {
  const error = job && job.error;
  if (!error || error.code !== RECHECK_CODE) return null;
  return Object.values(QUEUED_BLOCK_TEXT).includes(error.message) ? error.message : null;
}

module.exports = { RecheckBlockedError, recheckGuideOf, RECHECK_CODE, QUEUED_BLOCK_TEXT };
