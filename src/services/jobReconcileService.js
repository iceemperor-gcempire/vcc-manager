/**
 * 실행할 주체가 없어진 작업을 실패로 정리한다 (#1338).
 *
 * 작업 기록(DB)과 대기열(Redis)은 함께 바뀌지 않는다. 백엔드가 죽거나 복원이 대기열을 비우면
 * 작업 기록은 "대기 중 · 처리 중"으로 남는데 그것을 실행할 주체가 없다. 그런 작업은 끝나지 않고,
 * 처리 중인 작업은 지울 수도 없어서 사용자가 정리하지 못한다.
 *
 * 그래서 두 시점에 한 번씩 훑어 **실패로 바꾼다** (사용자 결정 2026-11-29: 다시 돌리지 않는다).
 * - 백엔드가 뜰 때: 이 프로세스는 방금 떴으므로 "처리 중"인 작업은 모두 앞선 프로세스가 하다 만 것이다
 * - 복원이 끝났을 때: 대기열이 비워졌으므로 "대기 중 · 처리 중"인 작업은 모두 실행될 길이 없다
 *
 * 다시 돌리지 않는 이유: 하다 만 작업을 처음부터 다시 돌리면 같은 생성이 한 번 더 제출된다 —
 * ComfyUI 는 앞의 것도 끝까지 돌고, 유료 API 는 두 번 과금된다.
 *
 * 상태 전이는 조건부 갱신(transitionStatus)으로 한다. 그 사이 끝난 작업은 건드리지 않는다.
 * 백엔드 인스턴스가 하나라는 전제다 (대기열의 중단 신호도 같은 전제 — queueService).
 */
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { errorMessage, val } = require('../utils/logError');

const INTERRUPTED_CODE = 'INTERRUPTED';
const MESSAGES = Object.freeze({
  startup: '백엔드가 다시 시작되면서 중단된 작업입니다. 다시 시도해 주세요',
  notQueued: '대기열에 없는 작업입니다 (백엔드 재시작 또는 복원으로 사라짐). 다시 시도해 주세요',
  restore: '백업을 복원하면서 중단된 작업입니다. 다시 시도해 주세요',
  redelivered: '실행 도중 중단돼 대기열이 다시 넘긴 작업입니다. 같은 생성을 두 번 하지 않도록 실패로 끝냅니다. 다시 시도해 주세요',
});

/** 대기열에서 아직 차례를 기다리고 있다고 볼 상태 */
const QUEUED_STATES = new Set(['waiting', 'delayed', 'paused']);

async function markInterrupted(jobId, message) {
  const updated = await ImageGenerationJob.transitionStatus(jobId, 'failed', { error: { message, code: INTERRUPTED_CODE } });
  return !!updated;
}

/**
 * 백엔드가 뜰 때 한 번.
 * - 처리 중 → 실패 (앞선 프로세스가 하다 만 것). 대기열에 남은 항목은 빼 본다
 * - 대기 중인데 대기열에서 기다리고 있지 않음 → 실패. 대기열에서 기다리는 것은 그대로 둔다 (곧 실행된다)
 * - 대기열 상태를 확인하지 못한 대기 중 작업은 건드리지 않는다
 * @param {{ inspect: Function, discard: Function }} queue queueService 의 inspectQueueJob · discardQueueJob
 * @returns {Promise<{ processing: number, failedProcessing: number, pending: number, failedPending: number, keptPending: number, unknown: number }>}
 */
async function failInterruptedOnStartup(queue) {
  const result = { processing: 0, failedProcessing: 0, pending: 0, failedPending: 0, keptPending: 0, unknown: 0 };
  const active = await ImageGenerationJob.find({ status: { $in: ['pending', 'processing'] } }).select('_id status queueJobId').lean();

  for (const job of active) {
    try {
      if (job.status === 'processing') {
        result.processing += 1;
        if (await markInterrupted(job._id, MESSAGES.startup)) result.failedProcessing += 1;
        // 대기열이 이 항목을 다시 넘기지 않게 빼 본다. 못 빼도 워커가 "이미 실패"를 보고 시작하지 않는다
        if (job.queueJobId) await queue.discard(job.queueJobId, { expectedJobId: job._id });
        continue;
      }
      result.pending += 1;
      const state = job.queueJobId ? await queue.inspect(job.queueJobId, { expectedJobId: job._id }) : null;
      if (QUEUED_STATES.has(state) || state === 'active') { result.keptPending += 1; continue; }
      if (state === 'error') { result.unknown += 1; continue; }
      if (await markInterrupted(job._id, MESSAGES.notQueued)) result.failedPending += 1;
    } catch (error) {
      result.unknown += 1;
      console.error(`⚠️ 작업 ${val(job._id)} 정리 실패: ${errorMessage(error)}`);
    }
  }
  console.log(`🩹 시작 시 작업 정리: 처리 중 ${val(result.processing)} → 실패 ${val(result.failedProcessing)} · 대기 중 ${val(result.pending)} → 실패 ${val(result.failedPending)} · 그대로 ${val(result.keptPending)} · 확인 못 함 ${val(result.unknown)}`);
  return result;
}

/**
 * 복원이 끝났고 **대기열을 비우는 데 성공한 뒤에** 한 번. 복원 전에 만들어진 대기 중 · 처리 중 작업은
 * 실행될 길이 없다 → 실패.
 *
 * `before` 보다 나중에 만들어진 작업은 건드리지 않는다. 복원이 도는 사이에 들어온 작업
 * (잠금 전에 통과한 요청, 돌고 있던 파이프라인이 만든 다음 단계)은 비운 뒤의 대기열에 살아 있다.
 * @param {{ before: Date }} options 복원을 시작한 시각. 없으면 아무것도 하지 않는다
 * @returns {Promise<{ found: number, failed: number }>}
 */
async function failInterruptedAfterRestore({ before } = {}) {
  if (!(before instanceof Date) || Number.isNaN(before.getTime())) {
    console.log('🩹 복원 뒤 작업 정리: 기준 시각이 없어 건너뛴다');
    return { found: 0, failed: 0 };
  }
  const active = await ImageGenerationJob.find({ status: { $in: ['pending', 'processing'] }, createdAt: { $lt: before } }).select('_id').lean();
  let failed = 0;
  for (const job of active) {
    try {
      if (await markInterrupted(job._id, MESSAGES.restore)) failed += 1;
    } catch (error) {
      console.error(`⚠️ 작업 ${val(job._id)} 정리 실패: ${errorMessage(error)}`);
    }
  }
  console.log(`🩹 복원 뒤 작업 정리: 복원 전에 만들어진 대기 중 · 처리 중 ${val(active.length)} → 실패 ${val(failed)}`);
  return { found: active.length, failed };
}

module.exports = { failInterruptedOnStartup, failInterruptedAfterRestore, markInterrupted, INTERRUPTED_CODE, MESSAGES };
