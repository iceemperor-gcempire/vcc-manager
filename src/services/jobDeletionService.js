// 작업 삭제 공통 로직 (#902). DELETE /jobs/:id 와 POST /jobs/bulk-delete 가 같은 규칙을 쓴다.
//
// - 라우트는 먼저 claimPendingForDeletion 으로 대기 중인 작업을 취소로 잡는다 (#1325, #1333)
// - 참조 이미지에 적어 둔 "이 작업이 참조함" 기록을 거둔다 (attachmentOwnership — 이 작업의 기록이 적힌 문서에만 손댄다)
// - deleteContent=true 면 결과 이미지·영상·오디오의 파일과 레코드를 지우고, 아니면 jobId 만 끊는다
//   (히스토리 삭제 시 콘텐츠 보존 — GeneratedImage/Video/Audio 의 jobId 가 required:false 인 이유)
// - 마지막에 작업 레코드 삭제
//
// 예전 단건 라우트는 오디오를 빠뜨려 오디오 작업을 지우면 GeneratedAudio.jobId 가 사라진 작업을
// 가리킨 채 남았다. 여기로 모으면서 세 종류를 같은 방식으로 다룬다.

const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { deleteFile } = require('../utils/fileUpload');
const { deleteMediaFilesFor } = require('./mediaFileCleanup');
const { decrementTagCounts } = require('../utils/tagUsage');
const { errorMessage, val } = require('../utils/logError');
const { releaseReferenceImages } = require('./attachmentOwnership');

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
    console.log(`🗑️  대기 중인 작업 ${val(job._id)} 삭제 — 취소로 잡음 (대기열: ${val(queue)}, 중단 신호: ${val(aborted)})`);
    return { ok: true, job };
  }

  const fresh = await ImageGenerationJob.findById(job._id).populate('resultImages').populate('resultVideos').populate('resultAudios');
  console.log(`🗑️  대기 중이던 작업 ${val(job._id)} — 그 사이 상태가 바뀌었다: ${val(fresh ? fresh.status : '기록 없음')}`);
  if (!fresh) return { ok: false, status: 404, reason: 'Job not found' };
  if (fresh.status === 'pending' || fresh.status === 'processing') return BUSY;
  return { ok: true, job: fresh };
}

/** "방금 저장한 것"으로 치는 시간. 이보다 오래된 결과는 버리지 않는다 */
const DISCARD_FRESH_MS = 10 * 60 * 1000;

/** 워커가 돌려준 결과 목록의 키 → 그 종류의 모델 */
const SAVED_KEYS = [
  ['images', GeneratedImage],
  ['videos', GeneratedVideo],
  ['audios', GeneratedAudio],
];

/**
 * 취소 · 삭제된 작업이 그 순간 저장해 버린 결과를 버린다 (#1337).
 *
 * 워커는 저장 직전에 작업이 취소 · 삭제됐는지 확인한다. 그 확인을 통과한 직후에 취소가 들어오면 결과가 저장된다.
 * 작업은 취소로 남고 완료 기록은 거절되므로, 그 결과는 작업 기록에 연결되지 않은 채 내 콘텐츠에 나타난다 —
 * 취소했는데 결과가 생긴 것이다. 그 결과를 지운다.
 *
 * **이 작업이 방금 만들었고, 아무도 손대지 않은 것만 지운다.** 아래가 모두 맞아야 한다:
 * - 워커가 돌려준 id 다 (종류별로 — 이미지 id 로 영상을 지우지 않는다)
 * - `jobId` 가 이 작업이고 주인이 그 작업의 사용자다
 * - 만든 지 10분이 안 됐다 — 같은 완료 기록이 한참 뒤에 다시 와도, 이미 쓰이고 있는 옛 결과를 지우지 않는다
 * - 만든 뒤로 바뀐 적이 없다 (`updatedAt` = `createdAt`) — 저장되자마자 사용자가 태그를 달거나 고쳤으면 남긴다
 *
 * 하나라도 어긋나면 그 문서는 남긴다. 작업 id · 사용자 · 결과 id 가 없으면 아무것도 하지 않는다.
 * 순서는 파일 → 문서 → 태그 횟수다 (문서를 먼저 지우면 파일 경로를 잃는다. 태그 횟수는 실제로 지워진 만큼만 내린다).
 *
 * @param {*} jobId
 * @param {{ images?: Array, videos?: Array, audios?: Array }} saved 워커가 저장했다고 돌려준 id 들
 * @param {{ userId: *, now?: number }} owner 그 작업의 사용자
 * @returns {Promise<{ deleted: number, kept: number }>} `kept` 는 조건에 맞지 않아 남긴 수
 */
async function discardJobResults(jobId, saved = {}, { userId, now = Date.now() } = {}) {
  const groups = SAVED_KEYS.map(([key, Model]) => {
    const list = Array.isArray(saved?.[key]) ? saved[key] : [];
    return { Model, ids: [...new Set(list.filter(Boolean).map((item) => String(item?._id ?? item)))] };
  }).filter((g) => g.ids.length);
  const requested = groups.reduce((n, g) => n + g.ids.length, 0);
  if (!jobId || !userId || !requested) return { deleted: 0, kept: 0 };

  const filterFor = (ids) => ({
    _id: { $in: ids },
    jobId,
    userId,
    createdAt: { $gte: new Date(now - DISCARD_FRESH_MS) },
    $expr: { $eq: ['$createdAt', '$updatedAt'] },
  });

  let deleted = 0;
  for (const { Model, ids } of groups) {
    const filter = filterFor(ids);
    const docs = await Model.find(filter).select('tags').lean();
    if (!docs.length) continue;
    // 찾은 문서로 범위를 다시 좁힌다 — 파일 삭제와 문서 삭제가 같은 대상을 본다
    const exact = { ...filter, _id: { $in: docs.map((d) => d._id) } };
    await deleteMediaFilesFor(exact);
    const result = await Model.deleteMany(exact);
    const count = result?.deletedCount || 0;
    deleted += count;
    if (!count) continue;
    // 태그 횟수는 **실제로 지워진 문서**의 것만 내린다. 찾은 뒤 지우기 전에 사용자가 손댄 문서는 조건에서 빠져 남는다 —
    // 남은 것을 다시 읽어 그만큼은 세지 않는다. 한 문서에 같은 태그가 두 번 있어도 한 번만 센다
    const survivors = count < docs.length
      ? new Set((await Model.find({ _id: { $in: docs.map((d) => d._id) } }).select('_id').lean()).map((d) => String(d._id)))
      : new Set();
    await decrementTagCounts(docs
      .filter((d) => !survivors.has(String(d._id)))
      .map((d) => ({ tags: [...new Set((d.tags || []).map(String))] })));
  }
  const kept = requested - deleted;
  console.log(`🧹 취소 · 삭제된 작업 ${val(jobId)} 가 저장해 버린 결과: 요청 ${val(requested)} → 삭제 ${val(deleted)} · 남김 ${val(kept)}${val(kept ? ' (이 작업의 것이 아니거나, 오래됐거나, 사용자가 손댄 것)' : '')}`);
  return { deleted, kept };
}

/** 작업 기록을 지워도 되는 상태 — 끝난 작업뿐이다 */
const FINISHED_STATUSES = Object.freeze(['completed', 'failed', 'cancelled']);

/**
 * 콘텐츠를 지우면서 "딸린 작업 기록도" 지울 때 쓴다 (#1336).
 *
 * **그 사용자의, 끝난 작업의 기록만 지운다.**
 * - 대기 중 · 처리 중인 작업의 기록은 남긴다 — 그 작업은 아직 돌고 있고 결과를 더 저장할 수 있다.
 *   기록을 지우면 워커가 멈추지도 않은 채 나머지 결과가 주인 없이 쌓인다
 * - 콘텐츠의 `jobId` 가 남의 작업을 가리키고 있어도(복원 데이터 등) 그 작업은 지우지 않는다
 * - 판정은 삭제 쿼리의 조건이 한다 (읽고 나서 지우지 않는다) — 그 사이 상태가 바뀌어도 어긋나지 않는다
 *
 * @param {Array} jobIds 지우려는 콘텐츠들의 jobId (겹쳐도 되고, 빈 값이 섞여도 된다)
 * @param {{ userId: * }} owner 콘텐츠 주인. 없으면 아무것도 지우지 않는다
 * @returns {Promise<{ deleted: number, kept: number }>} `kept` 는 아직 끝나지 않아 남긴 작업 수
 *   (세지 못했으면 0 — 콘텐츠 삭제를 막지 않는다)
 */
async function deleteFinishedJobRecords(jobIds, { userId } = {}) {
  const ids = [...new Set((Array.isArray(jobIds) ? jobIds : []).filter(Boolean).map(String))];
  if (!ids.length || !userId) return { deleted: 0, kept: 0 };
  const result = await ImageGenerationJob.deleteMany({ _id: { $in: ids }, userId, status: { $in: FINISHED_STATUSES } });
  const deleted = result?.deletedCount || 0;
  // 지워진 작업의 히스토리 줄을 거둔다 — 남긴 작업(진행 중 · 남의 것)의 줄은 그대로다 (#1348)
  if (deleted) await require('./historyService').forget('ImageGenerationJob', ids);
  // 지워지지 않은 것 가운데 이 사용자의 진행 중인 작업 = 남긴 작업 (이미 없던 기록 · 남의 작업은 세지 않는다)
  let kept = 0;
  if (deleted < ids.length) {
    try {
      kept = await ImageGenerationJob.countDocuments({ _id: { $in: ids }, userId, status: { $nin: FINISHED_STATUSES } });
    } catch (error) {
      console.error(`⚠️ 남긴 작업 수를 세지 못했다: ${errorMessage(error)}`);
    }
  }
  console.log(`🗑️  콘텐츠에 딸린 작업 기록: 요청 ${val(ids.length)} → 삭제 ${val(deleted)} · 진행 중이라 남김 ${val(kept)}`);
  return { deleted, kept };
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
    console.log(`🛑 사용자 ${val(userId)} 의 진행 중인 작업 0건 — 취소할 것이 없다`);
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
      console.error(`⚠️ 작업 ${val(job._id)} 취소 실패: ${errorMessage(error)}`);
    }
  }

  // 2) 대기열에서 빼는 것은 한꺼번에, 전체에 시간 상한을 둔다. 빼지 못해도 취소된 작업은 워커가 시작하지 않는다
  if (toDequeue.length) {
    let timer;
    const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), QUEUE_CLEANUP_TIMEOUT_MS); timer.unref?.(); });
    const all = Promise.allSettled(toDequeue.map((job) => cancelQueueJob(job.queueJobId, { expectedJobId: job._id })));
    const outcome = await Promise.race([all, timedOut]).finally(() => clearTimeout(timer));
    if (outcome === 'timeout') console.warn(`⚠️ 대기열 정리가 ${val(QUEUE_CLEANUP_TIMEOUT_MS)}ms 안에 끝나지 않았다 (${val(toDequeue.length)}건) — 취소 상태는 이미 기록됐다`);
  }
  console.log(`🛑 사용자 ${val(userId)} 의 진행 중인 작업: 찾음 ${val(result.found)} · 취소 ${val(result.cancelled)} · 그 사이 끝남 ${val(result.found - result.cancelled - result.failed)} · 실패 ${val(result.failed)}`);
  return result;
}

/**
 * @param {Object} job — userId와 결과 목록을 포함한 ImageGenerationJob (결과는 id 또는 문서)
 * @param {{ deleteContent: boolean }} opts
 * @returns {Promise<{deletedImagesCount:number, deletedVideosCount:number, deletedAudiosCount:number}>}
 */
async function deleteJobRecord(job, { deleteContent = false } = {}) {
  // #1380 작업의 결과 목록은 복원 등으로 어긋날 수 있다. 소유자를 모르면 삭제를 시작하지 않는다.
  if (!job?._id || !job.userId) throw new Error('Job id and owner are required for deletion');
  // 참조 이미지에 적어 둔 기록을 거둔다 — 입력의 id 로 미디어 문서를 여기서 직접 찾거나 고치지 않는다 (#1422).
  // 실패하면 던진다: 기록을 남긴 채 작업만 지우지 않는다
  await releaseReferenceImages(job);
  const scope = { userId: job.userId, jobId: job._id };

  const counts = { deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 };
  for (const kind of CONTENT_KINDS) {
    const items = (job[kind.field] || []).filter(Boolean);
    if (items.length === 0) continue;
    if (deleteContent) {
      for (const item of items) {
        const id = item._id || item;
        // 조건이 맞아 실제로 삭제한 문서의 경로만 사용한다. 옛 jobId 없는 자료도 남는다.
        const removed = await kind.Model.findOneAndDelete({ _id: id, ...scope });
        if (!removed) continue;
        try {
          if (removed.path) await deleteFile(removed.path);
        } catch (fileError) {
          console.error(`⚠️  ${val(kind.label)} 파일 삭제 실패 ${val(id)}: ${errorMessage(fileError)}`);
        }
        counts[kind.countKey]++;
      }
    } else {
      await kind.Model.updateMany({ ...scope, _id: { $in: items.map((i) => i._id || i) } }, { $unset: { jobId: 1 } });
    }
  }

  await ImageGenerationJob.findByIdAndDelete(job._id);
  await require('./historyService').forget('ImageGenerationJob', [job._id]);
  return counts;
}

module.exports = { deleteJobRecord, checkDeletable, claimPendingForDeletion, cancelActiveJobsOf, discardJobResults, deleteFinishedJobRecords, CONTENT_KINDS, FINISHED_STATUSES, QUEUE_CLEANUP_TIMEOUT_MS };
