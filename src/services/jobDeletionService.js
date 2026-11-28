// 작업 삭제 공통 로직 (#902). DELETE /jobs/:id 와 POST /jobs/bulk-delete 가 같은 규칙을 쓴다.
//
// - 라우트는 먼저 claimPendingForDeletion 으로 대기 중인 작업을 취소로 잡는다 (#1325, #1333)
// - 참조 이미지의 referencedBy 에서 이 작업을 뺀다
// - deleteContent=true 면 결과 이미지·영상·오디오의 파일과 레코드를 지우고, 아니면 jobId 만 끊는다
//   (히스토리 삭제 시 콘텐츠 보존 — GeneratedImage/Video/Audio 의 jobId 가 required:false 인 이유)
// - 마지막에 작업 레코드 삭제
//
// 예전 단건 라우트는 오디오를 빠뜨려 오디오 작업을 지우면 GeneratedAudio.jobId 가 사라진 작업을
// 가리킨 채 남았다. 여기로 모으면서 세 종류를 같은 방식으로 다룬다.

const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { deleteFile } = require('../utils/fileUpload');

const CONTENT_KINDS = [
  { field: 'resultImages', Model: GeneratedImage, label: 'image', countKey: 'deletedImagesCount' },
  { field: 'resultVideos', Model: GeneratedVideo, label: 'video', countKey: 'deletedVideosCount' },
  { field: 'resultAudios', Model: GeneratedAudio, label: 'audio', countKey: 'deletedAudiosCount' },
];

/** 삭제 가능 여부 — 라우트가 상태 코드로 옮긴다 */
function checkDeletable(job, user) {
  if (!job) return { ok: false, status: 404, reason: 'Job not found' };
  if (job.userId.toString() !== user._id.toString() && !user.isAdmin) return { ok: false, status: 403, reason: 'Access denied' };
  if (job.status === 'processing') return { ok: false, status: 400, reason: 'Cannot delete job that is currently processing' };
  return { ok: true };
}

/** 잡은 뒤 대기열에서 빼 보는 데 기다리는 시간. 넘기면 빼지 않은 채 지운다 (워커는 취소된 작업을 시작하지 않는다) */
const QUEUE_CLEANUP_TIMEOUT_MS = 5000;

const BUSY = { ok: false, status: 400, reason: 'Cannot delete job that is currently processing' };

/**
 * 대기 중인 작업을 지우기 전에 **작업 기록에서 먼저 잡는다** (#1333).
 *
 * 대기열(Redis)과 작업 기록(DB)은 함께 바뀌지 않는다. 대기열 상태를 보고 "지워도 된다"를 정하면 어떤 규칙이든
 * 틈이 남는다 (대기 중으로 읽은 직후 워커가 가져감 · 방금 끝나 결과를 쓰는 중 · 아직 대기열에 넣는 중).
 * 그래서 판정은 DB 의 조건부 갱신 하나로 한다: **지금도 pending 이면 cancelled 로 바꾼다.**
 *
 * - 잡았다 → 워커가 그 사이 가져갔더라도 취소된 작업이다. 중단 신호를 보내고 대기열에서 빼 본 뒤 지운다.
 *   빼기가 실패해도 지운다 — 워커의 확인 지점이 취소 · 삭제된 작업을 멈춘다
 * - 못 잡았다 → 그 사이 상태가 바뀐 것이다. 기록을 **다시 읽어** 그것으로 판정한다
 *   · 처리 중이면 지우지 않는다
 *   · 끝났으면 다시 읽은 기록(결과 목록 포함)으로 지운다. 먼저 읽어 둔 것은 결과 목록이 비어 있다
 *   · 없으면 이미 지워진 것이다
 *
 * 대기 중이 아닌 작업은 아무것도 하지 않는다.
 * @returns {Promise<{ ok: true, job: object } | { ok: false, status: number, reason: string }>}
 *   `job` 은 지울 때 써야 할 기록 (다시 읽었으면 새 것)
 */
async function claimPendingForDeletion(job) {
  if (job.status !== 'pending') return { ok: true, job };

  const claimed = await ImageGenerationJob.transitionStatus(job._id, 'cancelled', {}, { from: ['pending'] });
  if (claimed) {
    // queueService 는 무거운 모듈이라 쓸 때 불러온다
    const { cancelQueueJob, abortActiveJob } = require('./queueService');
    const aborted = abortActiveJob(job._id);
    let queue = 'no-queue-id';
    if (job.queueJobId) {
      try {
        // 대기열(Redis)이 답하지 않아도 삭제가 멈추지 않게 기다리는 시간을 둔다
        let timer;
        const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve({ removed: false, state: 'timeout' }), QUEUE_CLEANUP_TIMEOUT_MS); timer.unref?.(); });
        const { removed, state } = await Promise.race([cancelQueueJob(job.queueJobId, { expectedJobId: job._id }), timedOut]).finally(() => clearTimeout(timer));
        queue = removed ? 'removed' : String(state);
      } catch (error) {
        queue = `error: ${error.message}`;
      }
    }
    console.log(`🗑️  대기 중인 작업 ${job._id} 삭제 — 취소로 잡음 (대기열: ${queue}, 중단 신호: ${aborted})`);
    return { ok: true, job };
  }

  const fresh = await ImageGenerationJob.findById(job._id).populate('resultImages').populate('resultVideos').populate('resultAudios');
  console.log(`🗑️  대기 중이던 작업 ${job._id} — 그 사이 상태가 바뀌었다: ${fresh ? fresh.status : '기록 없음'}`);
  if (!fresh) return { ok: false, status: 404, reason: 'Job not found' };
  if (fresh.status === 'pending' || fresh.status === 'processing') return BUSY;
  return { ok: true, job: fresh };
}

/**
 * 한 사용자의 진행 중인 작업(대기 · 처리 중)을 모두 취소한다 — 그 사용자의 작업 기록을 한꺼번에 지우기 전에 부른다 (#1316).
 *
 * 기록만 지우면 워커는 멈추지 않는다. 생성은 끝까지 돌고(ComfyUI · 유료 API), 결과는 저장 직전에야 버려진다.
 * 그래서 먼저 작업마다 취소로 바꾸고(조건부 갱신), 중단 신호를 보내고, 대기열에서 빼 본다.
 * 취소로 바뀐 작업은 워커가 시작하지 않고, 돌고 있던 것은 중단 신호로 멈춘다.
 *
 * 하나가 실패해도 나머지는 계속한다. 끝난 작업은 건드리지 않는다.
 * @returns {Promise<{ found: number, cancelled: number, failed: number }>}
 */
async function cancelActiveJobsOf(userId) {
  if (!userId) return { found: 0, cancelled: 0, failed: 0 };
  const active = await ImageGenerationJob.find({ userId, status: { $in: ['pending', 'processing'] } }).select('_id queueJobId').lean();
  const result = { found: active.length, cancelled: 0, failed: 0 };
  if (!active.length) {
    console.log(`🛑 사용자 ${userId} 의 진행 중인 작업 0건 — 취소할 것이 없다`);
    return result;
  }
  // queueService 는 무거운 모듈이라 쓸 때 불러온다
  const { cancelQueueJob, abortActiveJob } = require('./queueService');

  // 1) 먼저 전부 취소로 바꾸고 중단 신호를 보낸다. 대기열(Redis)이 느려도 여기는 늦어지지 않는다 —
  //    작업마다 대기열을 기다리면 뒤쪽 작업은 그동안 시작해 버린다
  const toDequeue = [];
  for (const job of active) {
    try {
      const cancelled = await ImageGenerationJob.transitionStatus(job._id, 'cancelled');
      if (!cancelled) continue;   // 그 사이 끝났다
      result.cancelled += 1;
      abortActiveJob(job._id);
      if (job.queueJobId) toDequeue.push(job);
    } catch (error) {
      result.failed += 1;
      console.error(`⚠️ 작업 ${job._id} 취소 실패: ${error.message}`);
    }
  }

  // 2) 대기열에서 빼는 것은 한꺼번에, 전체에 시간 상한을 둔다. 빼지 못해도 취소된 작업은 워커가 시작하지 않는다
  if (toDequeue.length) {
    let timer;
    const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), QUEUE_CLEANUP_TIMEOUT_MS); timer.unref?.(); });
    const all = Promise.allSettled(toDequeue.map((job) => cancelQueueJob(job.queueJobId, { expectedJobId: job._id })));
    const outcome = await Promise.race([all, timedOut]).finally(() => clearTimeout(timer));
    if (outcome === 'timeout') console.warn(`⚠️ 대기열 정리가 ${QUEUE_CLEANUP_TIMEOUT_MS}ms 안에 끝나지 않았다 (${toDequeue.length}건) — 취소 상태는 이미 기록됐다`);
  }
  console.log(`🛑 사용자 ${userId} 의 진행 중인 작업: 찾음 ${result.found} · 취소 ${result.cancelled} · 그 사이 끝남 ${result.found - result.cancelled - result.failed} · 실패 ${result.failed}`);
  return result;
}

/**
 * @param {Object} job — resultImages/resultVideos/resultAudios 가 populate 된 ImageGenerationJob
 * @param {{ deleteContent: boolean }} opts
 * @returns {Promise<{deletedImagesCount:number, deletedVideosCount:number, deletedAudiosCount:number}>}
 */
async function deleteJobRecord(job, { deleteContent = false } = {}) {
  // 참조 이미지 연결 해제
  const refs = (job.inputData && job.inputData.referenceImages) || [];
  for (const refImg of refs) {
    if (!refImg || !refImg.imageId) continue;
    await UploadedImage.findByIdAndUpdate(refImg.imageId, { $pull: { referencedBy: { jobId: job._id } } });
    const updated = await UploadedImage.findById(refImg.imageId);
    if (updated) {
      updated.isReferenced = (updated.referencedBy || []).length > 0;
      await updated.save();
    }
  }

  const counts = { deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 };
  for (const kind of CONTENT_KINDS) {
    const items = (job[kind.field] || []).filter(Boolean);
    if (items.length === 0) continue;
    if (deleteContent) {
      for (const item of items) {
        const id = item._id || item;
        try {
          if (item.path) await deleteFile(item.path);
        } catch (fileError) {
          // 파일이 이미 없어도 레코드는 지운다 — 고아 레코드가 남는 쪽이 더 나쁘다
          console.error(`⚠️  ${kind.label} 파일 삭제 실패 ${id}: ${fileError.message}`);
        }
        await kind.Model.findByIdAndDelete(id);
        counts[kind.countKey]++;
      }
    } else {
      await kind.Model.updateMany({ _id: { $in: items.map((i) => i._id || i) } }, { $unset: { jobId: 1 } });
    }
  }

  await ImageGenerationJob.findByIdAndDelete(job._id);
  return counts;
}

module.exports = { deleteJobRecord, checkDeletable, claimPendingForDeletion, cancelActiveJobsOf, CONTENT_KINDS, QUEUE_CLEANUP_TIMEOUT_MS };
