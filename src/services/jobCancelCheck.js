/**
 * 워커가 결과를 저장하기 전에 보는 "이 작업을 계속해도 되는가" (#521, #1325).
 *
 * 취소된 작업뿐 아니라 **지워진 작업**도 멈춘다. 작업 기록을 지웠는데 대기열에 남아 있던 작업이
 * 그대로 돌면 비용이 나가고, 결과물이 작업 기록 없이 내 콘텐츠에 나타난다.
 *
 * 상태를 읽지 못하면 다시 읽는다 (#1460). 정해 둔 횟수만큼 읽지 못하면 던진다 — 취소 · 삭제됐을지 모르는 작업의 결과를 저장하지 않는다.
 */
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { errorMessage, val } = require('../utils/logError');

const READ_ATTEMPTS = 3;
const READ_RETRY_WAIT_MS = 500;

/** 작업의 상태를 읽지 못했다 (#1460) — 결과를 저장하지 않고 작업을 실패로 끝낸다 */
class JobStateUnreadableError extends Error {
  constructor() {
    super('작업의 상태를 확인하지 못해 결과를 저장하지 않았습니다. 다시 시도해 주세요');
    this.name = 'JobStateUnreadableError';
    this.code = 'JOB_STATE_UNREADABLE';
  }
}

/**
 * @returns {Promise<false | 'cancelled' | 'deleted'>} 계속해도 되면 false
 * @throws {JobStateUnreadableError} 상태를 READ_ATTEMPTS 번 읽지 못했다
 */
async function jobStopReason(jobId) {
  for (let attempt = 1; attempt <= READ_ATTEMPTS; attempt += 1) {
    try {
      const doc = await ImageGenerationJob.findById(jobId).select('status').lean();
      if (!doc) return 'deleted';
      return doc.status === 'cancelled' ? 'cancelled' : false;
    } catch (error) {
      console.error(`Error checking cancel state for ${val(jobId)} (${val(attempt)}/${val(READ_ATTEMPTS)}): ${errorMessage(error)}`);
      if (attempt < READ_ATTEMPTS) await new Promise((resolve) => { setTimeout(resolve, READ_RETRY_WAIT_MS); });
    }
  }
  throw new JobStateUnreadableError();
}

module.exports = { jobStopReason, JobStateUnreadableError, READ_ATTEMPTS, READ_RETRY_WAIT_MS };
