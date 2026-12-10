const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth, userHasProjectAccess } = require('../middleware/auth');
const { loadWorkboard, loadWorkboardForOwner, refusalOf } = require('../services/workboardUse');
const { attachBoards } = require('../services/attachedBoards');
const { loadRequesterContextDocs, loadRequesterSystemPromptDoc } = require('../services/containerDocAccess');
const { usableTagIds } = require('../services/tagAccess');
const { loadTargetWorkboardInstructions } = require('../services/targetWorkboardInstructions');
const { addImageGenerationJob, getQueueStats, cancelQueueJob, abortActiveJob } = require('../services/queueService');
const openAIChatService = require('../services/openAIChatService');
const geminiService = require('../services/geminiService');
const { deleteFile } = require('../utils/fileUpload');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const { isChatConversation } = require('../utils/conversationView');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const { escapeRegex } = require('../utils/escapeRegex');
const Server = require('../models/Server');
const { getFieldValueByRole } = require('../utils/customFieldHelpers');
const { FIELD_ROLES } = require('../constants/fieldRoles');
const { computeOpenAITextCost, computeGeminiTextCost } = require('../utils/pricing');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const UploadedText = require('../models/UploadedText');
const { loadVisionImages } = require('../utils/visionImages');
const { serverApiKey } = require('../utils/serverSecrets');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { findModelFolderViolation } = require('../services/modelFolderGuard');
const { findLoraFolderViolation, findLoraFieldViolation } = require('../services/loraFolderGuard');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { normalizeJobMemo } = require('../constants/jobMemo');
const { deleteJobRecord, checkDeletable, claimPendingForDeletion } = require('../services/jobDeletionService');
const { deleteJobById } = require('../services/historyDeletion');
const { readBodyFlag, readQueryFlag, misplacedFlag } = require('../utils/booleanFlag');
const { excludeSequenceStepJobs } = require('../utils/historyFilters');
const { submitGenerationRequest, GenerationRequestError } = require('../services/generationRequest');
const {
  findUnusableAttachments, describeUnusableAttachments, attachmentIdOf, carriesRetiredReferenceInput, RETIRED_REFERENCE_INPUT_GUIDE,
} = require('../services/attachmentOwnership');

// 세계관 (사전 컨텍스트) + 작업 지침 → 단일 system 메시지로 합성 (#396).
// system prompt = LLM 의 역할 / 작업 방침 (작업판 admin 정의)
// worldview = 프로젝트의 사실 / 컨텍스트 (사용자가 보유)
// composeSystemPrompt 는 utils/promptComposition 으로 이관 (#766) — pipelineRunService 와
// 중복 정의돼 있어 한쪽만 고치면 파이프라인에서만 층이 빠지는 사고가 났다.
const { composeSystemPrompt, joinDocs } = require('../utils/promptComposition');
const { loadGuidesForWorkboard } = require('../services/promptGuideService');
const historyService = require('../services/historyService');
const { withJobListFields } = require('../services/historyItems');

// 프로젝트의 세계관 UploadedText 들 로드 (#396 → #400 일반화).
// 더 이상 flag (isWorldviewTag) 가 아닌 name 으로 세계관 태그를 조회 — 일반화된 태그 시스템.
const { BUILTIN_TAG_NAMES } = require('../constants/builtinTags');
const { logError, logFields, logKeys, val } = require('../utils/logError');
// 세계관 문서는 **프로젝트 소유자**의 문서다 (#923) — 공유 프로젝트의 독자가 실행해도
// 소유자의 세계관이 주입된다. 접근은 프로젝트가 판정한다 (userHasProjectAccess).
async function getProjectWorldview(viewer, project) {
  if (!project || !project.tagId) return [];
  if (!userHasProjectAccess(viewer, project)) return [];
  const ownerId = project.userId;
  const worldviewTag = await Tag.findOne({ userId: ownerId, name: BUILTIN_TAG_NAMES.WORLDVIEW }).lean();
  if (!worldviewTag) return [];
  const texts = await UploadedText.find({
    userId: ownerId,
    tags: { $all: [project.tagId, worldviewTag._id] },
  }).sort({ createdAt: 1 }).lean();
  console.log(`[containerDocAccess] worldview(project ${val(project._id)}): found=${val(texts.length)}`);
  return texts;
}
const router = express.Router();

// 글 판을 실행할 수 없을 때의 답 — 이 길이 예전부터 쓰던 문구다. 나머지는 판정 파일의 기본값을 쓴다
const PROMPT_RUN_REFUSALS = {
  missing: { message: 'Workboard not found' },
  server_missing: { message: 'Server is not available' },
  server_inactive: { message: 'Server is not available' },
};

// 재시도가 판정에 막혔을 때의 답 (#1452). 판정의 주체는 누르는 사람이 아니라 작업 주인이라, 접근이 없을 때의 문구만 따로 둔다 —
// 관리자가 남의 작업을 눌렀을 때 "내 권한"으로 읽히지 않게. 나머지는 판정 파일의 기본값을 쓴다
const RETRY_REFUSALS = { no_access: { message: '작업 주인이 지금 이 작업판을 쓸 수 없어 다시 시도할 수 없습니다.' } };

router.post('/generate', requireAuth, async (req, res) => {
  try {
    console.log('🎯 Image generation request received');
    console.log(`📋 Request body keys: ${logKeys(req.body)}`);

    // 검증과 작업 등록은 서비스에 있다 (#1269) — 채팅 도구도 같은 함수를 쓴다
    const job = await submitGenerationRequest({ user: req.user, body: req.body });

    res.status(201).json({
      message: 'Image generation job created successfully',
      job: {
        id: job._id,
        status: job.status,
        progress: job.progress,
        createdAt: job.createdAt
      }
    });
  } catch (error) {
    res.status(error instanceof GenerationRequestError ? error.status : 400).json({ message: error.message });
  }
});

router.get('/my', requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 10, status = '', search = '' } = req.query;
    const skip = (page - 1) * limit;
    
    const filter = excludeSequenceStepJobs({ userId: req.user._id });
    if (status) filter.status = status;
    
    // 프롬프트 검색 — 메모도 함께 (#879). 메모는 "이게 뭐였는지" 를 적는 칸이라 검색어가 거기 있을 때가 많다.
    if (search) {
      const re = { $regex: escapeRegex(search), $options: 'i' };
      filter.$or = [{ 'inputData.prompt': re }, { memo: re }];
    }
    
    const jobs = await withJobListFields(ImageGenerationJob.find(filter))
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));
    
    const total = await ImageGenerationJob.countDocuments(filter);
    
    res.json({
      // 작업에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437) — 내 작업이어도 지금 접근할 수 없는 판은 식별자만 실린다
      jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']),
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  try {
    const job = await ImageGenerationJob.findById(req.params.id)
      .populate('resultImages')
      .populate('resultVideos')
      .populate('resultAudios');
    // 입력에 적힌 첨부 id(참조 이미지 등)로 미디어 문서를 붙여 주지 않는다 (#1422) — 입력의 id 는 요청이 적어 보낸 값이고,
    // 그 미디어를 이 사람이 볼 수 있는지는 여기서 따지지 않는다. 결과물(result*)은 서버가 적은 것이라 붙인다.
    // 작업판은 조회에서 붙이지 않고, 싣는 줄에서 요청한 사람의 판정으로 붙인다 (#1437)
    
    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }
    
    if (job.userId.toString() !== req.user._id.toString() && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Access denied' });
    }
    
    res.json({ job: await attachBoards(req.user, job, 'label', ['workboardId']) });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const misplaced = misplacedFlag(req.body, 'deleteContent', '쿼리');
    if (misplaced) return res.status(400).json({ message: misplaced });
    const flag = readQueryFlag(req.query.deleteContent, 'deleteContent');
    if (!flag.ok) return res.status(400).json({ message: flag.message });
    const shouldDeleteContent = flag.value;

    const job = await ImageGenerationJob.findById(req.params.id).populate('resultImages').populate('resultVideos').populate('resultAudios');
    const check = checkDeletable(job, req.user);
    if (!check.ok) {
      return res.status(check.status).json({ message: check.reason });
    }

    // 대기 중이면 작업 기록에서 먼저 취소로 잡는다. 그 사이 처리 중이 됐으면 지우지 않는다 (#1325, #1333)
    const claim = await claimPendingForDeletion(job);
    if (!claim.ok) return res.status(claim.status).json({ message: claim.reason });

    // 삭제 규칙은 jobDeletionService 로 통일 (#902) — bulk-delete 와 같은 코드.
    // claim.job 을 쓴다 — 그 사이 끝난 작업이면 결과 목록이 들어 있는 새 기록이다
    const { deletedImagesCount, deletedVideosCount, deletedAudiosCount } = await deleteJobRecord(claim.job, { deleteContent: shouldDeleteContent });

    const message = shouldDeleteContent
      ? `Job and ${deletedImagesCount} image(s), ${deletedVideosCount} video(s), ${deletedAudiosCount} audio(s) deleted successfully`
      : 'Job deleted successfully (content preserved)';

    res.json({ message, deletedImagesCount, deletedVideosCount, deletedAudiosCount });
  } catch (error) {
    logError(`Job deletion error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

// 선택 삭제 (#902) — body { ids: string[], deleteContent?: boolean }. 건별로 단건과 같은 규칙을
// 적용하고, 못 지운 항목은 사유와 함께 돌려준다 (하나가 막혔다고 전체를 거부하지 않는다).
const BULK_DELETE_MAX = 200;
router.post('/bulk-delete', requireAuth, async (req, res) => {
  try {
    // 형식이 틀린 값은 조용히 걸러 내거나 느슨하게 읽지 않고 거절한다 — 아무것도 지우지 않는다 (#1323)
    const rawIds = req.body && req.body.ids;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ message: 'ids 가 비어 있습니다.' });
    }
    if (!rawIds.every((x) => typeof x === 'string' && /^[0-9a-fA-F]{24}$/.test(x))) {
      return res.status(400).json({ message: 'ids 에 id 형식이 아닌 값이 있습니다.' });
    }
    const misplaced = misplacedFlag(req.query, 'deleteContent', '본문');
    if (misplaced) return res.status(400).json({ message: misplaced });
    const contentFlag = readBodyFlag(req.body.deleteContent, 'deleteContent');
    if (!contentFlag.ok) return res.status(400).json({ message: contentFlag.message });
    const ids = rawIds.map((x) => x.toLowerCase());
    const deleteContent = contentFlag.value;
    if (ids.length > BULK_DELETE_MAX) {
      return res.status(400).json({ message: `한 번에 ${BULK_DELETE_MAX}개까지 삭제할 수 있습니다. (요청 ${ids.length}개)` });
    }

    const results = [];
    const totals = { deleted: 0, skipped: 0, deletedImagesCount: 0, deletedVideosCount: 0, deletedAudiosCount: 0 };
    for (const id of [...new Set(ids)]) {
      const { status, reason, ...counts } = await deleteJobById(id, req.user, { deleteContent });
      if (status !== 'deleted') {
        results.push({ id, status: 'skipped', reason });
        totals.skipped++;
        continue;
      }
      results.push({ id, status: 'deleted', ...counts });
      totals.deleted++;
      totals.deletedImagesCount += counts.deletedImagesCount;
      totals.deletedVideosCount += counts.deletedVideosCount;
      totals.deletedAudiosCount += counts.deletedAudiosCount;
    }

    console.log(`🗑️  bulk-delete (#902): 요청 ${val(ids.length)} → 삭제 ${val(totals.deleted)} · 건너뜀 ${val(totals.skipped)} · 콘텐츠 ${val(deleteContent ? `${totals.deletedImagesCount}/${totals.deletedVideosCount}/${totals.deletedAudiosCount}` : '보존')}`);
    res.json({ message: `${totals.deleted}개 삭제${totals.skipped ? `, ${totals.skipped}개 건너뜀` : ''}`, ...totals, results });
  } catch (error) {
    logError(`Bulk job deletion error:`, error);
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.post('/:id/retry', requireAuth, async (req, res) => {
  try {
    const job = await ImageGenerationJob.findById(req.params.id);
    
    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }
    
    if (job.userId.toString() !== req.user._id.toString() && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Access denied' });
    }
    
    if (job.status !== 'failed') {
      return res.status(400).json({ message: 'Only failed jobs can be retried' });
    }
    
    if (!job.canRetry()) {
      return res.status(400).json({ message: 'Maximum retry attempts reached' });
    }

    // 없어진 입력 (#1422, v5) 에 값이 적힌 옛 작업은 다시 돌리지 않는다 — 그 값을 모델에 보내던 자리가 없어져, 돌리면 이미지가 빠진
    // 다른 결과가 나온다. 재시도 횟수를 올리기 전에 본다 (받지 않은 재시도가 횟수를 쓰지 않게)
    if (carriesRetiredReferenceInput(job.inputData)) {
      return res.status(400).json({ message: RETIRED_REFERENCE_INPUT_GUIDE });
    }

    // 작업 주인이 지금 이 판을 실행할 수 있는가 (#1452) — 생성 요청과 같은 판정이다 (있는가 · 접근 그룹 · 판의 활성 · 서버의 활성).
    // 주체는 누가 누르든(관리자 포함) 작업 주인이다: 새 작업의 주인 · 첨부의 범위 · 태그가 모두 주인 기준이고, 대기열에서 꺼낼 때의
    // 확인도 주인으로 한다. 주인은 판정 파일이 지금 읽는다. 아래 사전 검사들은 판정을 지난 판만 읽는다 — 거절 문구에 실리는
    // 판의 설정(허용 폴더 · 칸의 이름)이 그 판을 쓸 수 없는 사람에게 가지 않는다
    const { workboard: retryWb, block } = await loadWorkboardForOwner(job.userId, job.workboardId, 'run');
    console.log(`[retry] job ${val(job._id)}: 판정 ${val(block || 'ok')}`);
    if (block) {
      const refusal = refusalOf(block, RETRY_REFUSALS);
      return res.status(refusal.status).json({ message: refusal.message });
    }

    // 재시도가 쓸 수 있는 첨부는 작업 주인 한 사람의 것이다 (#959) — 누가 누르든(관리자 포함) 넓히지 않는다.
    // 아래 확인 · 첨부의 내용을 읽는 사전 검사 · 대기열에 넣는 자리가 같은 값을 쓴다 (#1422)
    const retryOwners = [job.userId];
    // 저장된 입력이 재시도로 검증을 비켜가지 않게
    const unusable = await findUnusableAttachments({
      workboard: retryWb, inputData: job.inputData || {}, ownerIds: retryOwners, label: 'retry',
    });
    if (unusable.length > 0) {
      return res.status(400).json({ message: describeUnusableAttachments(unusable) });
    }
    // 무음 영상 + "소리도 참조" 조합의 재시도는 반드시 같은 이유로 죽는다 — 여기서 사유를 알린다 (#859)
    const silentViolation = await findSilentVideoViolation(retryWb, job.inputData || {}, retryOwners);
    if (silentViolation) {
      return res.status(400).json({ message: silentViolation });
    }
    const orientationViolation = await findOrientationViolation(retryWb, job.inputData || {}, retryOwners);
    if (orientationViolation) {
      return res.status(400).json({ message: orientationViolation });
    }
    // 판의 폴더 제한이 나중에 생겼으면 예전 작업의 모델이 밖일 수 있다 (#1086)
    const folderViolation = findModelFolderViolation(retryWb, job.inputData || {});
    if (folderViolation) {
      return res.status(400).json({ message: folderViolation });
    }
    const loraViolation = await findLoraFolderViolation(retryWb, (job.inputData || {}).prompt)
      || findLoraFieldViolation(retryWb, job.inputData || {});
    if (loraViolation) {
      return res.status(400).json({ message: loraViolation });
    }
    // 판의 선택지가 나중에 줄었으면 예전 작업의 값이 밖일 수 있다 (#1163)
    const valueViolation = findFieldValueViolation(retryWb, job.inputData || {});
    if (valueViolation) {
      return res.status(400).json({ message: valueViolation });
    }

    // 입구에는 판정이 돌려준 판의 식별자를 넘긴다 (저장된 값이 아니다)
    const newJob = await addImageGenerationJob(
      job.userId,
      retryWb._id,
      job.inputData,
      { attachmentOwnerIds: retryOwners }
    );

    // 재시도 횟수는 대기열이 받아들인 뒤에 센다 (#1452) — 위의 거절(판정 · 사전 검사 · 입구)은 횟수를 쓰지 않는다
    await job.incrementRetry();

    res.json({
      message: 'Job retry initiated successfully',
      job: {
        id: newJob._id,
        status: newJob.status,
        progress: newJob.progress,
        createdAt: newJob.createdAt
      }
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// 작업 메모 저장 (#879) — 본인 또는 admin. 빈 값/누락은 메모 삭제.
// 검증·정규화는 constants/jobMemo.js (프론트 mirror 와 상한 공유).
router.patch('/:id/memo', requireAuth, async (req, res) => {
  try {
    const { memo, error } = normalizeJobMemo(req.body ? req.body.memo : undefined);
    if (error) {
      return res.status(400).json({ message: error });
    }

    const job = await ImageGenerationJob.findById(req.params.id).select('userId memo');
    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }
    if (job.userId.toString() !== req.user._id.toString() && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Access denied' });
    }

    await ImageGenerationJob.updateOne({ _id: job._id }, { $set: { memo } });
    // 메모는 히스토리 검색 대상이다 (#1348)
    await historyService.refresh('ImageGenerationJob', job._id);
    res.json({ job: { _id: job._id, memo } });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/queue/stats', requireAuth, async (req, res) => {
  try {
    const stats = await getQueueStats();
    res.json({ stats });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.post('/:id/cancel', requireAuth, async (req, res) => {
  try {
    const job = await ImageGenerationJob.findById(req.params.id);
    
    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }
    
    if (job.userId.toString() !== req.user._id.toString() && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Access denied' });
    }
    
    if (!['pending', 'processing'].includes(job.status)) {
      return res.status(400).json({ message: 'Job cannot be cancelled' });
    }

    // DB 상태를 먼저 cancelled 로 — active 잡은 worker 체크포인트가 이 상태를 보고 중단 (#521).
    // DB 의 지금 상태가 pending · processing 일 때만 바뀐다. 그 사이 끝났으면(완료 · 실패) 덮어쓰지 않고,
    // 대기열 · 중단 신호도 건드리지 않는다 (#1328)
    const cancelled = await ImageGenerationJob.transitionStatus(job._id, 'cancelled');
    if (!cancelled) {
      return res.status(400).json({ message: 'Job cannot be cancelled' });
    }

    // active 잡 중단 — 외부 API 는 HTTP 호출을 끊고, ComfyUI 는 넘겨 둔 prompt 만 취소한다 (#539, #1327).
    // 대기열 조회보다 먼저 보낸다 — 대기열(Redis)이 느리거나 실패해도 중단은 늦어지지 않는다 (#1328)
    const aborted = abortActiveJob(job._id);

    // 큐에서 제거 (waiting/delayed 면 실행 자체를 차단). 그 대기열 항목이 이 작업의 것일 때만 뺀다 (#1325).
    // 대기열 번호는 전이 결과에서 읽는다 — 처음 읽은 문서보다 새 값이다
    const { removed, state } = await cancelQueueJob(cancelled.queueJobId || job.queueJobId, { expectedJobId: job._id });
    console.log(`🚫 Job ${val(job._id)} cancelled (queue: ${val(removed ? 'removed' : state || 'not found')}, http aborted: ${val(aborted)})`);

    res.json({ message: 'Job cancelled successfully', queueRemoved: removed, httpAborted: aborted });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.post('/generate-prompt', requireAuth, async (req, res) => {
  let heartbeat = null; // SSE 하트비트 타이머 — 외부 catch 에서도 정리할 수 있도록 try 밖에 선언
  try {
    const { workboardId, inputData, conversationId, projectId, useWorldview, contextDocIds, systemPromptDocId, targetWorkboardId } = req.body;

    if (!workboardId || !inputData?.userPrompt) {
      return res.status(400).json({
        message: 'Missing required fields: workboardId, inputData.userPrompt'
      });
    }

    // 실행할 수 있는 판인가 (#198 · #1431) — 있는가 · 접근 그룹 · 판의 활성 · 서버의 활성을 한 번에 판정한다
    const { workboard, block } = await loadWorkboard(req.user, workboardId, 'run');
    if (block) {
      const refusal = refusalOf(block, PROMPT_RUN_REFUSALS);
      return res.status(refusal.status).json({ message: refusal.message });
    }

    if (workboard.outputFormat !== 'text' && workboard.workboardType !== 'prompt') {
      return res.status(400).json({ message: 'This workboard is not a prompt workboard' });
    }

    const server = workboard.serverId;

    // 대상 작업판 지침 (#1109) — 프롬프트를 받을 이미지·영상 판이 가진 AI 프롬프트 생성 지침.
    // 새 대화의 시스템 메시지에만 들어간다. 이어가기는 저장된 시스템 메시지를 그대로 쓰므로 다시 읽지 않는다.
    // 대상 판도 접근 검사를 거친다 — 스트리밍 전에 JSON 오류로 끊는다.
    const target = conversationId
      ? { instructions: '' }
      : await loadTargetWorkboardInstructions({ targetWorkboardId, user: req.user });
    if (target.error) {
      return res.status(target.error.status).json({ message: target.error.message });
    }

    // role 기반 lookup (#377) — 작업판 customField (`base_model`, `system_prompt`, ...) 가 단일 진입점.
    // legacy baseInputFields fallback 제거됨 — F2 / baseInputFields migration 완료 후 DB 에 잔존 없음.
    const extractOpt = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);
    const systemPrompt = extractOpt(getFieldValueByRole(workboard, inputData, FIELD_ROLES.SYSTEM_PROMPT)) || '';
    const resolvedModel = extractOpt(getFieldValueByRole(workboard, inputData, FIELD_ROLES.MODEL));
    if (!resolvedModel && !conversationId) {
      // 멀티턴(이어가기) 은 inputData 에 model 이 없어도 conversation 에 저장된 model 을 사용
      return res.status(400).json({ message: '작업판에 모델이 선택되지 않았습니다.' });
    }
    const temperatureValue = extractOpt(getFieldValueByRole(workboard, inputData, FIELD_ROLES.TEMPERATURE));
    const temperature = temperatureValue != null ? Number(temperatureValue) : 0.7;
    // maxTokens 는 두 chat 서비스 모두 모델 기본값을 사용하도록 단순화됨 (#391 후속) — 입력 받지 않음.
    // 멀티턴 시 model 은 기존 대화에 저장된 값을 우선 (작업판 변경에도 일관성 유지)
    let model = resolvedModel;

    console.log(`Prompt generation request: ${logFields({
      workboardId: workboard._id,
      model,
      temperature,
      serverId: server._id,
      hasApiKey: !!server.configuration?.apiKey,
      isContinuation: !!conversationId,
    })}`);

    // 비전 첨부 (#517 → #519 통합): 작업판의 image 타입 customField 값(imageId)을 비전 입력으로.
    // 별도 토글 없이 image 필드가 있으면 동작하고, 첨부가 없으면 그냥 일반 채팅으로 진행.
    // turnImages = LLM 전송용 base64, turnAttachments = 대화 저장용 imageId/url 참조.
    let turnImages = [];
    let turnAttachments = [];
    const imageFieldNames = (workboard.additionalInputFields || [])
      .filter((f) => f.type === 'image')
      .map((f) => f.name);
    const collectedImageIds = [];
    for (const fname of imageFieldNames) {
      const v = inputData[fname];
      // 값에서 id 를 꺼내는 규칙은 attachmentOwnership 한 곳에 있다 (#1422). 읽는 쪽(loadVisionImages)은 소유자 조건으로 찾는다
      for (const entry of Array.isArray(v) ? v : [v]) {
        const id = attachmentIdOf(entry, 'image');
        if (id) collectedImageIds.push(id);
      }
    }
    if (collectedImageIds.length > 0) {
      const loaded = await loadVisionImages(collectedImageIds, req.user._id);
      turnImages = loaded.map((v) => ({ base64: v.base64, mimeType: v.mimeType }));
      turnAttachments = loaded.map((v) => ({ imageId: v.imageId, url: v.url }));
    }

    // 멀티턴 (#375): conversationId 가 있으면 기존 대화 로드 후 append.
    // 없으면 신규 대화 생성 (#373 Phase 1 동일 흐름).
    let conversation;
    let messages;
    if (conversationId) {
      conversation = await ConversationJob.findById(conversationId);
      if (!conversation) {
        return res.status(404).json({ message: '대화를 찾을 수 없습니다.' });
      }
      if (String(conversation.userId) !== String(req.user._id) && !req.user.isAdmin) {
        return res.status(403).json({ message: '이 대화에 접근할 권한이 없습니다.' });
      }
      if (String(conversation.workboardId) !== String(workboard._id)) {
        return res.status(400).json({ message: '대화가 다른 작업판에 속해 있습니다.' });
      }
      // 채팅 화면의 대화는 이 경로로 잇지 않는다 (#1282) — 아래에서 메시지를 {role, content} 로만 넘겨
      // 도구 호출과 결과의 짝이 깨지고, LLM 서버가 그 대화를 거절한다.
      if (isChatConversation(conversation)) {
        return res.status(400).json({ message: '채팅 화면의 대화는 채팅 화면에서 이어가세요.' });
      }
      // 멀티턴은 대화에 저장된 model 유지 (#377)
      if (conversation.model) {
        model = conversation.model;
      }
      conversation.messages.push({
        role: 'user',
        content: inputData.userPrompt,
        attachments: turnAttachments,
        createdAt: new Date(),
      });
      conversation.status = 'processing';
      conversation.error = undefined;
      await conversation.save();
      // LLM 에는 전체 시퀀스 전달. 첨부 있는 메시지는 base64 로 로드해 비전 콘텐츠로 전송 (#517).
      messages = await Promise.all(conversation.messages.map(async (m) => {
        const base = { role: m.role, content: m.content };
        if (m.attachments && m.attachments.length > 0) {
          const imgs = await loadVisionImages(m.attachments.map((a) => a.imageId), conversation.userId);
          if (imgs.length > 0) base.images = imgs.map((v) => ({ base64: v.base64, mimeType: v.mimeType }));
        }
        return base;
      }));
    } else {
      // 신규 대화 — 세계관 / 사전 컨텍스트 / 시스템 프롬프트 문서 주입 (#396, #401).
      // 문서가 들어오는 길은 둘이고, 푸는 범위가 다르다 (#1428):
      //   1. 요청이 식별자로 고른 문서 (contextDocIds · systemPromptDocId) — 요청한 사람의 문서로만 풀린다.
      //      프로젝트를 함께 보내도 넓어지지 않는다
      //   2. useWorldview + projectId — 프로젝트 주인이 그 프로젝트에 걸어 둔 세계관 문서 (#923)
      // 프로젝트는 요청한 사람이 읽을 수 있을 때만 쓴다. 읽을 수 없는 프로젝트의 id 는 대화 기록에도 남기지 않는다
      const requestedProject = projectId ? await Project.findById(projectId).lean() : null;
      const project = requestedProject && userHasProjectAccess(req.user, requestedProject) ? requestedProject : null;
      let worldviewTexts = [];
      let resolvedSystemPrompt = systemPrompt; // 작업판 customField 의 system_prompt 가 기본
      if (Array.isArray(contextDocIds) && contextDocIds.length > 0) {
        worldviewTexts = await loadRequesterContextDocs({ docIds: contextDocIds, viewer: req.user, label: 'job contextDocs' });
      } else if (useWorldview) {
        worldviewTexts = await getProjectWorldview(req.user, project);
      }
      const spDoc = await loadRequesterSystemPromptDoc({ docId: systemPromptDocId, viewer: req.user, label: 'job systemPromptDoc' });
      if (spDoc) {
        // 문서의 title + content 를 합쳐서 system prompt 로 사용 (title 은 헤더로)
        resolvedSystemPrompt = spDoc.title ? `## ${spDoc.title}\n${spDoc.content || ''}` : (spDoc.content || '');
      }
      const worldviewContext = worldviewTexts.length > 0
        ? joinDocs(worldviewTexts)
        : '';
      // 작업판에 연결된 프롬프트 가이드 (#766) — 전역 문서라 요청자 필터 없음.
      // 접근 통제는 위의 작업판 판정이 이미 끝냈다.
      const guides = await loadGuidesForWorkboard(workboard);
      const composedSystem = composeSystemPrompt({
        guides,
        targetInstructions: target.instructions,
        systemPrompt: resolvedSystemPrompt,
        worldviewTexts,
      });
      messages = [];
      if (composedSystem) {
        messages.push({ role: 'system', content: composedSystem });
      }
      // 단발: 사용자 메시지에 첨부 이미지 동봉 (#517). attachments 는 영속(스키마), images 는
      // LLM 전송용이라 ConversationJob.create 시 mongoose strict 가 떨궈낸다(스키마 미정의).
      messages.push({
        role: 'user',
        content: inputData.userPrompt,
        attachments: turnAttachments,
        images: turnImages,
      });
      // 프로젝트의 태그를 대화에 단다 (#397 후속 — 태그로 거르는 목록에 이 대화가 나오게). 공유 프로젝트의 독자의 대화에도 달린다 (#923).
      // 달 수 있는 태그인지는 다른 자리와 같은 곳이 정한다 (#1428, services/tagAccess)
      const projectTagIds = await usableTagIds(req.user, project?.tagId ? [project.tagId] : [], 'conversation project tag');
      conversation = await historyService.create(ConversationJob, {
        userId: req.user._id,
        workboardId: workboard._id,
        projectId: project ? project._id : undefined,
        tags: projectTagIds,
        serverType: server.serverType,
        model,
        workboardSystemPrompt: resolvedSystemPrompt || undefined,
        targetWorkboardId: target.workboard?._id,
        targetWorkboardInstructions: target.instructions || undefined,
        worldviewContext: worldviewContext || undefined,
        messages: messages.map((m) => ({ ...m, createdAt: new Date() })),
        status: 'processing',
      }, { workboardName: workboard.name, outputFormat: workboard.outputFormat });
    }

    // ── 여기서부터 SSE 스트리밍 (#490) ──
    // 위의 검증(400/403/404)은 모두 JSON 응답을 유지하고, 생성 단계부터 스트리밍한다.
    // 첫 바이트를 즉시 흘려보내 Cloudflare Tunnel 등 앞단 프록시의 TTFB 타임아웃(100초)을 회피.
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no', // nginx 버퍼링 방지 (proxy_buffering off 와 병행)
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    // TTFB 즉시 확보용 SSE 코멘트
    res.write(': open\n\n');

    // 클라이언트가 중간에 나가도 LLM 스트림은 끝까지 받아 대화를 저장한다 (현재 sync 동작 보존).
    // clientGone 이면 res 쓰기만 멈추고, 저장 로직은 그대로 진행.
    let clientGone = false;
    let finished = false;
    res.on('close', () => { if (!finished) clientGone = true; });
    const sse = (event, data) => {
      if (clientGone || res.writableEnded) return;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch (_) { /* socket 닫힘 */ }
    };

    // 하트비트 — 첫 토큰까지 오래 걸리는(느린 로컬 LLM) 동안 SSE 코멘트를 주기적으로 흘려
    // 앞단 프록시(Cloudflare 등)의 idle 타임아웃을 회피. 클라이언트는 코멘트(:)를 무시.
    heartbeat = setInterval(() => {
      if (clientGone || res.writableEnded) return;
      try { res.write(': ping\n\n'); } catch (_) {}
    }, 15000);

    let result, usage;
    const apiKeyOfServer = serverApiKey(server); // 쓰는 자리에서만 평문 (#594, #1411)
    try {
      if (server.serverType === 'Gemini') {
        // Gemini 는 스트리밍 미구현 — 헤더는 이미 flush 됐으니 TTFB 는 확보됨.
        // 결과를 단일 token 이벤트로 전송해 프론트 SSE 처리 경로를 통일.
        ({ content: result, usage } = await geminiService.complete(
          server.serverUrl,
          apiKeyOfServer,
          messages,
          { model, temperature, timeout: server.configuration?.timeout || 60000, extraParams: workboard.llmExtraParams }
        ));
        if (result) sse('token', { delta: result });
      } else {
        ({ content: result, usage } = await openAIChatService.completeStream(
          server.serverUrl,
          apiKeyOfServer,
          messages,
          { model, temperature, timeout: server.configuration?.timeout || 60000, extraParams: workboard.llmExtraParams },
          (delta) => sse('token', { delta })
        ));
      }
    } catch (chatError) {
      clearInterval(heartbeat);
      // 이미지를 함께 보낸 요청이 실패하면 vision 미지원 모델일 수 있음을 안내 (#666, a안)
      let errorMessage = chatError.message;
      if (turnImages.length > 0) {
        errorMessage += ' (이미지를 함께 보냈습니다 — 선택한 모델이 이미지 입력(vision)을 지원하지 않을 수 있습니다. 모델을 확인하거나 이미지를 빼고 다시 시도해보세요.)';
      }
      conversation.status = 'failed';
      conversation.error = { message: errorMessage };
      conversation.completedAt = new Date();
      await conversation.save();
      sse('error', { message: errorMessage });
      finished = true;
      return res.end();
    }

    if (!result || !String(result).trim()) {
      clearInterval(heartbeat);
      conversation.status = 'failed';
      conversation.error = { message: 'LLM 서버에서 빈 응답을 반환했습니다.' };
      conversation.completedAt = new Date();
      await conversation.save();
      sse('error', { message: 'LLM 서버에서 빈 응답을 반환했습니다.' });
      finished = true;
      return res.end();
    }

    // assistant 응답 + usage + 비용 추정 (#377). usage 누적 (멀티턴 시 직전 턴 토큰 합산).
    conversation.messages.push({
      role: 'assistant',
      content: result,
      createdAt: new Date(),
    });
    const turnUsage = usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
    const prevUsage = conversation.usage || {};
    conversation.usage = {
      promptTokens: (prevUsage.promptTokens || 0) + (turnUsage.promptTokens || 0),
      completionTokens: (prevUsage.completionTokens || 0) + (turnUsage.completionTokens || 0),
      totalTokens: (prevUsage.totalTokens || 0) + (turnUsage.totalTokens || 0),
    };
    const computeCost = server.serverType === 'Gemini'
      ? computeGeminiTextCost
      : computeOpenAITextCost;
    const turnCost = computeCost(model, turnUsage);
    if (turnCost) {
      const prevAmount = conversation.costEstimate?.amount || 0;
      conversation.costEstimate = {
        amount: +(prevAmount + turnCost.amount).toFixed(6),
        currency: turnCost.currency,
        pricingVersion: turnCost.pricingVersion,
      };
    }
    conversation.status = 'completed';
    conversation.completedAt = new Date();
    await conversation.save();

    await workboard.incrementUsage();

    clearInterval(heartbeat);
    // 완료 이벤트 — 프론트는 여기서 conversationId 확보 + 저장된 메시지 refetch
    sse('done', {
      conversationId: conversation._id,
      result,
      usage: turnUsage,
      costEstimate: conversation.costEstimate || null,
      model,
    });
    finished = true;
    res.end();
  } catch (error) {
    logError(`Prompt generation error:`, error);
    if (heartbeat) clearInterval(heartbeat);
    // 헤더가 이미 나갔으면(스트리밍 시작 후) error 이벤트로, 아니면 JSON 으로.
    if (res.headersSent) {
      try { res.write(`event: error\ndata: ${JSON.stringify({ message: error.message })}\n\n`); } catch (_) {}
      return res.end();
    }
    res.status(502).json({ message: error.message });
  }
});

module.exports = router;