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

/** 대기열에서 끝난 지 이만큼 지났는데도 작업이 pending 이면, 끝 기록이 유실된 것으로 본다 */
const FINISH_RECORD_GRACE_MS = 60 * 1000;

const RETRY = { ok: false, status: 409, reason: 'Cannot delete job right now: it could not be removed from the queue (it may have just started or just finished). Try again shortly' };

/**
 * 대기 중인 작업을 지우기 전에 대기열에서 뺀다 (#1325). 빼지 않으면 기록만 사라지고 생성은 그대로 돈다.
 *
 * 지워도 되는 경우는 **안전하다고 확인된 것뿐**이다 (#1333). 모르면 지우지 않는다.
 * - 대기열에서 뺐다
 * - 대기열에 그 항목이 없음을 확인했다 (`null`), 또는 그 번호가 다른 작업의 것이다 (`mismatch`)
 * - 대기열에서 끝난 지 한참 됐다 (`completed` · `failed` + 끝난 시각). 워커의 끝 기록이 유실된 작업이
 *   영영 지워지지 않는 것을 막는다
 *
 * 지우지 않는 경우:
 * - `active` — 워커가 이미 가져갔다. 처리 중인 작업과 같게 다룬다
 * - `error` — 빼기가 실패했다. 대기 중으로 읽은 직후 워커가 가져가 잠근 경우가 여기로 온다
 * - 방금 끝났다 — 워커가 결과를 작업 기록에 쓰는 중일 수 있다. 지금 지우면 읽어 둔 (빈) 결과 목록으로
 *   정리해서 결과물이 작업과 끊긴 채 남는다
 * - `unavailable` · 상태 값 없음 · 처음 보는 상태 — 확인하지 못했다
 *
 * 대기 중이 아닌 작업, 대기열 번호가 없는 작업(번호를 적기 전 방식의 옛 기록)은 아무것도 하지 않는다.
 * @returns {Promise<{ ok: true } | { ok: false, status: number, reason: string }>}
 */
async function dequeueIfPending(job, { now = Date.now() } = {}) {
  if (job.status !== 'pending' || !job.queueJobId) return { ok: true };
  // queueService 는 무거운 모듈이라 쓸 때 불러온다
  const { cancelQueueJob } = require('./queueService');
  const { removed, state, finishedOn } = await cancelQueueJob(job.queueJobId, { expectedJobId: job._id });
  console.log(`🗑️  대기 중인 작업 ${job._id} 삭제 — 대기열: ${removed === true ? '뺐음' : String(state)}`);
  if (removed === true) return { ok: true };
  if (state === null || state === 'mismatch') return { ok: true };
  if (state === 'active') {
    return { ok: false, status: 400, reason: 'Cannot delete job that is currently processing' };
  }
  if (state === 'completed' || state === 'failed') {
    const settled = typeof finishedOn === 'number' && finishedOn > 0 && now - finishedOn >= FINISH_RECORD_GRACE_MS;
    return settled ? { ok: true } : RETRY;
  }
  return RETRY;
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

module.exports = { deleteJobRecord, checkDeletable, dequeueIfPending, CONTENT_KINDS, FINISH_RECORD_GRACE_MS };
