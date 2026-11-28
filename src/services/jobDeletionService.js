// 작업 삭제 공통 로직 (#902). DELETE /jobs/:id 와 POST /jobs/bulk-delete 가 같은 규칙을 쓴다.
//
// - 라우트는 먼저 dequeueIfPending 으로 대기 중인 작업을 대기열에서 뺀다 (#1325)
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

/** 대기열에서 빼지 못했을 때, 작업 기록을 지워도 되는 대기열 상태 */
const SAFE_TO_DELETE_WHEN_NOT_REMOVED = new Set([
  null,          // 대기열에 그 항목이 없다 (복원 뒤 비워졌거나 이미 정리됨)
  'mismatch',    // 그 번호의 항목이 다른 작업의 것이다 — 이 작업은 대기열에 없다
  'completed',   // 대기열에서는 끝났다. 워커가 다시 가져가지 않는다
  'failed',
]);

/**
 * 대기 중인 작업을 지우기 전에 대기열에서 뺀다 (#1325). 빼지 않으면 기록만 사라지고 생성은 그대로 돈다.
 *
 * 지워도 되는 경우는 둘뿐이다: **대기열에서 뺐다**, 또는 **워커가 가져갈 수 없는 상태임을 확인했다**.
 * 그 밖에는 지우지 않는다 (#1333):
 * - `active` — 워커가 이미 가져갔다. 처리 중인 작업과 같게 다룬다
 * - `error` — 빼기가 실패했다. 대기 중으로 읽은 직후 워커가 가져가 잠근 경우가 여기로 온다
 *   (Bull 은 잠긴 작업을 빼지 않고 실패시킨다). 대기열에 닿지 못한 경우도 같다 — 모르면 지우지 않는다
 * - 처음 보는 상태 — 안전하다고 확인된 것만 통과시킨다
 *
 * 대기 중이 아닌 작업은 아무것도 하지 않는다.
 * @returns {Promise<{ ok: true } | { ok: false, status: number, reason: string }>}
 */
async function dequeueIfPending(job) {
  if (job.status !== 'pending' || !job.queueJobId) return { ok: true };
  // queueService 는 무거운 모듈이라 쓸 때 불러온다
  const { cancelQueueJob } = require('./queueService');
  const { removed, state } = await cancelQueueJob(job.queueJobId, { expectedJobId: job._id });
  const queueState = state === undefined ? null : state;
  console.log(`🗑️  대기 중인 작업 ${job._id} 삭제 — 대기열: ${removed ? '뺐음' : (queueState || '없음')}`);
  if (removed || SAFE_TO_DELETE_WHEN_NOT_REMOVED.has(queueState)) return { ok: true };
  if (queueState === 'active') {
    return { ok: false, status: 400, reason: 'Cannot delete job that is currently processing' };
  }
  return { ok: false, status: 409, reason: 'Cannot delete job right now: it could not be removed from the queue (it may have just started). Try again shortly' };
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

module.exports = { deleteJobRecord, checkDeletable, dequeueIfPending, CONTENT_KINDS };
