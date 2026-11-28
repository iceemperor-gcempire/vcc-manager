const express = require('express');
const { isPromptOptional } = require('../utils/workflowDirectives');
const { requireAuth, userHasWorkboardAccess, userHasProjectAccess } = require('../middleware/auth');
const { loadContextDocs, loadSystemPromptDoc, resolveProjectTag } = require('../services/containerDocAccess');
const { loadTargetWorkboardInstructions } = require('../services/targetWorkboardInstructions');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { addImageGenerationJob, getQueueStats, cancelQueueJob, abortActiveJob } = require('../services/queueService');
const openAIChatService = require('../services/openAIChatService');
const geminiService = require('../services/geminiService');
const { deleteFile } = require('../utils/fileUpload');
const { reverseUploadUrls } = require('../utils/signedUrl');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const Workboard = require('../models/Workboard');
const { escapeRegex } = require('../utils/escapeRegex');
const Server = require('../models/Server');
const { getFieldValueByRole, getImageSizeValue, getModelValue } = require('../utils/customFieldHelpers');
const { FIELD_ROLES } = require('../constants/fieldRoles');
const { computeOpenAITextCost, computeGeminiTextCost } = require('../utils/pricing');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const UploadedText = require('../models/UploadedText');
const { loadVisionImages } = require('../utils/visionImages');
const { decryptSecret } = require('../utils/secretCrypto');
const { findSilentVideoViolation } = require('../services/videoAudioGuard');
const { findOrientationViolation } = require('../services/imageOrientationGuard');
const { findModelFolderViolation } = require('../services/modelFolderGuard');
const { findLoraFolderViolation, findLoraFieldViolation } = require('../services/loraFolderGuard');
const { findFieldValueViolation } = require('../services/fieldValueGuard');
const { normalizeJobMemo } = require('../constants/jobMemo');
const { deleteJobRecord, checkDeletable, claimPendingForDeletion } = require('../services/jobDeletionService');
const { readBodyFlag, readQueryFlag, misplacedFlag } = require('../utils/booleanFlag');
const { excludeSequenceStepJobs } = require('../utils/historyFilters');
const { findUnusableAttachments, describeUnusableAttachments } = require('../services/attachmentOwnership');

// 세계관 (사전 컨텍스트) + 작업 지침 → 단일 system 메시지로 합성 (#396).
// system prompt = LLM 의 역할 / 작업 방침 (작업판 admin 정의)
// worldview = 프로젝트의 사실 / 컨텍스트 (사용자가 보유)
// composeSystemPrompt 는 utils/promptComposition 으로 이관 (#766) — pipelineRunService 와
// 중복 정의돼 있어 한쪽만 고치면 파이프라인에서만 층이 빠지는 사고가 났다.
const { composeSystemPrompt, joinDocs } = require('../utils/promptComposition');
const { loadGuidesForWorkboard } = require('../services/promptGuideService');

// 프로젝트의 세계관 UploadedText 들 로드 (#396 → #400 일반화).
// 더 이상 flag (isWorldviewTag) 가 아닌 name 으로 세계관 태그를 조회 — 일반화된 태그 시스템.
const { BUILTIN_TAG_NAMES } = require('../constants/builtinTags');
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
  console.log(`[containerDocAccess] worldview(project ${project._id}): found=${texts.length}`);
  return texts;
}
const router = express.Router();

router.post('/generate', requireAuth, async (req, res) => {
  try {
    console.log('🎯 Image generation request received');
    console.log('📋 Request body:', JSON.stringify(req.body, null, 2));
    
    const {
      workboardId,
      prompt: rawPrompt,
      negativePrompt,
      referenceImages,
      referenceImageMethod,
      stylePreset,
      upscaleMethod,
      additionalParams,
      seed,
      randomSeed,
      tags
    } = req.body;

    if (!workboardId) {
      return res.status(400).json({ message: 'Missing required fields: workboardId, prompt' });
    }

    // 작업판 접근 권한 검사 (#198)
    const wb = await Workboard.findById(workboardId);
    if (!wb) {
      return res.status(404).json({ message: 'Workboard not found' });
    }
    if (!userHasWorkboardAccess(req.user, wb)) {
      return res.status(403).json({ message: '이 작업판에 접근할 권한이 없습니다.' });
    }

    // 프롬프트는 필수 — 워크플로가 프롬프트를 쓰지 않는 ComfyUI 판만 비워도 된다 (#1035)
    if (!rawPrompt && !isPromptOptional(wb)) {
      return res.status(400).json({ message: 'Missing required fields: workboardId, prompt' });
    }
    const prompt = rawPrompt || '';

    // 텍스트 작업판은 작업 큐에 처리기가 없다 — 작업을 만들어 비동기로 실패시키지 말고 바로 알린다 (#1015)
    if (wb.outputFormat === 'text') {
      return res.status(400).json({
        message: '텍스트 작업판은 이 경로로 실행할 수 없습니다. POST /api/jobs/generate-prompt 를 쓰세요 (MCP 는 generate_text).',
      });
    }

    // required 이미지/비디오/오디오 필드 검증 (#758, #772) — 프론트 rules 를 우회하는 API/MCP 경로 커버.
    // (일반 필드의 required 는 프론트 CustomFieldControl 이 강제 — 여기서는 첨부형만 본다)
    const ap0 = additionalParams || {};
    for (const field of (wb.additionalInputFields || [])) {
      if (!field.required || !ATTACHMENT_FIELD_TYPES.includes(field.type)) continue;
      const v = ap0[field.name] !== undefined ? ap0[field.name] : req.body[field.name];
      const empty = Array.isArray(v) ? v.length === 0 : !v;
      if (empty) {
        return res.status(400).json({
          message: `필수 첨부가 누락되었습니다: ${field.label || field.name}`
        });
      }
    }

    // 첨부 참조 검증 (#959) — 첨부 메타데이터를 읽는 아래 사전 검사들보다 먼저 한다
    if (!req.user.isAdmin) {
      const unusable = await findUnusableAttachments({
        workboard: wb, inputData: { ...req.body, additionalParams: ap0 }, ownerIds: [req.user._id], label: 'generate',
      });
      if (unusable.length > 0) {
        return res.status(400).json({
          message: `${describeUnusableAttachments(unusable)} — 내가 올리거나 만든 미디어만 첨부할 수 있습니다`,
        });
      }
    }

    // 무음 영상 + "소리도 참조" 차단 (#859) — 통과시키면 ComfyUI 에서 원인불명 실패가 된다
    const silentViolation = await findSilentVideoViolation(wb, { ...req.body, additionalParams: ap0 });
    if (silentViolation) {
      return res.status(400).json({ message: silentViolation });
    }

    // 이미지·영상 방향 불일치 차단 (#862) — 늘리기 모드의 세로↔가로 조합은 시작 프레임을 뭉갠다
    const orientationViolation = await findOrientationViolation(wb, { ...req.body, additionalParams: ap0 });
    if (orientationViolation) {
      return res.status(400).json({ message: orientationViolation });
    }

    // 모델 / 이미지 크기 추출 — customField 이름이 임의일 수 있어 schema-aware lookup.
    // 작업판의 additionalInputFields 에서 type='baseModel' 인 필드 (없으면 well-known name fallback) 의
    // name 으로 inputData (top-level 또는 additionalParams) 에서 값 조회.
    const ap = additionalParams || {};
    const lookupInput = { ...req.body, additionalParams: ap };
    // 칸 값이 먼저, 비었으면 top-level aiModel·imageSize (#1174) — 실행(queueService)·폴더 검사와 같은 값을 기록한다
    const aiModel = getModelValue(wb, lookupInput);
    const imageSize = getImageSizeValue(wb, lookupInput);   // 빠지면 판 기본값 — 실행과 같은 값을 기록한다 (#1221)

    console.log('🔍 Extracted fields:', {
      workboardId,
      prompt: prompt?.substring(0, 50) + '...',
      aiModel,
      imageSize,
      seed,
      randomSeed,
      additionalParamsKeys: Object.keys(ap)
    });

    // 베이스 모델 필드가 없는 유틸리티 작업판(픽셀 업스케일 등, #871)은 aiModel 없이 허용.
    // 필드가 있는데 값이 없는 경우만 사용자 실수로 본다.
    const hasBaseModelField = (wb.additionalInputFields || []).some((f) => f.type === 'baseModel');
    if (!aiModel && hasBaseModelField) {
      console.error('❌ aiModel 추출 실패 — workboard customField (type=baseModel) 또는 inputData 확인 필요');
      return res.status(400).json({
        message: '베이스 모델이 지정되지 않았습니다. 작업판 \"입력 양식\" 에 베이스 모델 타입 필드가 있는지, 사용자 페이지에서 모델을 선택했는지 확인하세요.'
      });
    }

    // 판의 모델 폴더 밖이면 막는다 (#1086) — API·MCP 는 모델 선택 목록을 거치지 않는다
    const folderViolation = findModelFolderViolation(wb, lookupInput);
    if (folderViolation) {
      return res.status(400).json({ message: folderViolation });
    }
    // 판의 LoRA 폴더 밖 LoRA 태그(#1099)와 LoRA 선택 칸 값(#1157)도 막는다
    const loraViolation = await findLoraFolderViolation(wb, prompt) || findLoraFieldViolation(wb, lookupInput);
    if (loraViolation) {
      return res.status(400).json({ message: loraViolation });
    }

    // 선택지 밖 값 · 범위 밖 숫자를 막는다 (#1163) — API·MCP 는 화면의 선택 칸을 거치지 않는다
    const valueViolation = findFieldValueViolation(wb, lookupInput);
    if (valueViolation) {
      return res.status(400).json({ message: valueViolation });
    }

    const inputData = {
      prompt: prompt.trim(),
      // 안 보냈으면 판의 기본 부정 프롬프트 (#1262) — 실행(queueService)과 같은 값을 기록해 계속하기가 그대로 이어받는다.
      // 빈 문자열은 "없음" 으로 보낸 것이라 그대로 둔다
      negativePrompt: (negativePrompt === undefined || negativePrompt === null)
        ? (wb.defaultNegativePrompt || undefined)
        : negativePrompt.trim(),
      aiModel,
      imageSize,
      referenceImages: referenceImages || [],
      referenceImageMethod,
      stylePreset,
      upscaleMethod,
      additionalParams: additionalParams || {},
      seed,
      randomSeed,
      tags: Array.isArray(tags) ? tags : []
    };
    
    console.log('📦 Prepared inputData for job creation:', JSON.stringify(inputData, null, 2));
    
    // 첨부 주소는 서명을 떼고 /uploads 경로로 저장한다 (#966) — 응답에서 다시 서명하므로 만료가 남지 않는다.
    const job = await addImageGenerationJob(req.user._id, workboardId, reverseUploadUrls(inputData));
    
    console.log('✅ Job created successfully:', {
      jobId: job._id,
      status: job.status,
      createdAt: job.createdAt
    });
    
    if (referenceImages && referenceImages.length > 0) {
      for (const refImg of referenceImages) {
        await UploadedImage.findByIdAndUpdate(refImg.imageId, {
          $push: { referencedBy: { jobId: job._id } },
          isReferenced: true
        });
      }
    }
    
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
    res.status(400).json({ message: error.message });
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
    
    const jobs = await ImageGenerationJob.find(filter)
      .select('-resolvedWorkflowData -workflowData')
      .populate('workboardId', 'name')
      .populate('resultImages')
      .populate('resultVideos')
      .populate('resultAudios')
      .populate('inputData.tags', 'name color isProjectTag')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));
    
    const total = await ImageGenerationJob.countDocuments(filter);
    
    res.json({
      jobs,
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  try {
    const job = await ImageGenerationJob.findById(req.params.id)
      .populate('workboardId', 'name')
      .populate('resultImages')
      .populate('resultVideos')
      .populate('resultAudios')
      .populate('inputData.referenceImages.imageId');
    
    if (!job) {
      return res.status(404).json({ message: 'Job not found' });
    }
    
    if (job.userId.toString() !== req.user._id.toString() && !req.user.isAdmin) {
      return res.status(403).json({ message: 'Access denied' });
    }
    
    res.json({ job });
  } catch (error) {
    res.status(500).json({ message: error.message });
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
    console.error('Job deletion error:', error);
    res.status(500).json({ message: error.message });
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
      let job = null;
      try {
        job = await ImageGenerationJob.findById(id).populate('resultImages').populate('resultVideos').populate('resultAudios');
      } catch (e) {
        results.push({ id, status: 'skipped', reason: 'invalid id' });
        totals.skipped++;
        continue;
      }
      const check = checkDeletable(job, req.user);
      if (!check.ok) {
        results.push({ id, status: 'skipped', reason: check.reason });
        totals.skipped++;
        continue;
      }
      const claim = await claimPendingForDeletion(job);
      if (!claim.ok) {
        results.push({ id, status: 'skipped', reason: claim.reason });
        totals.skipped++;
        continue;
      }
      const counts = await deleteJobRecord(claim.job, { deleteContent });
      results.push({ id, status: 'deleted', ...counts });
      totals.deleted++;
      totals.deletedImagesCount += counts.deletedImagesCount;
      totals.deletedVideosCount += counts.deletedVideosCount;
      totals.deletedAudiosCount += counts.deletedAudiosCount;
    }

    console.log(`🗑️  bulk-delete (#902): 요청 ${ids.length} → 삭제 ${totals.deleted} · 건너뜀 ${totals.skipped}` + (deleteContent ? ` · 콘텐츠 ${totals.deletedImagesCount}/${totals.deletedVideosCount}/${totals.deletedAudiosCount}` : ' · 콘텐츠 보존'));
    res.json({ message: `${totals.deleted}개 삭제${totals.skipped ? `, ${totals.skipped}개 건너뜀` : ''}`, ...totals, results });
  } catch (error) {
    console.error('Bulk job deletion error:', error);
    res.status(500).json({ message: error.message });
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

    // 무음 영상 + "소리도 참조" 조합의 재시도는 반드시 같은 이유로 죽는다 — 여기서 사유를 알린다 (#859)
    const retryWb = await Workboard.findById(job.workboardId).lean();
    if (retryWb) {
      // 첨부 참조는 작업 주인 기준 (#959) — 저장된 입력이 재시도로 검증을 비켜가지 않게
      const unusable = await findUnusableAttachments({
        workboard: retryWb, inputData: job.inputData || {}, ownerIds: [job.userId], label: 'retry',
      });
      if (unusable.length > 0) {
        return res.status(400).json({ message: describeUnusableAttachments(unusable) });
      }
      const silentViolation = await findSilentVideoViolation(retryWb, job.inputData || {});
      if (silentViolation) {
        return res.status(400).json({ message: silentViolation });
      }
      const orientationViolation = await findOrientationViolation(retryWb, job.inputData || {});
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
    }

    await job.incrementRetry();
    
    const newJob = await addImageGenerationJob(
      job.userId,
      job.workboardId,
      job.inputData
    );
    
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
    res.json({ job: { _id: job._id, memo } });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get('/queue/stats', requireAuth, async (req, res) => {
  try {
    const stats = await getQueueStats();
    res.json({ stats });
  } catch (error) {
    res.status(500).json({ message: error.message });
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
    console.log(`🚫 Job ${job._id} cancelled (queue: ${removed ? 'removed' : state || 'not found'}, http aborted: ${aborted})`);

    res.json({ message: 'Job cancelled successfully', queueRemoved: removed, httpAborted: aborted });
  } catch (error) {
    res.status(500).json({ message: error.message });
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

    const workboard = await Workboard.findById(workboardId).populate('serverId');
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }

    // 작업판 접근 권한 검사 (#198)
    if (!userHasWorkboardAccess(req.user, workboard)) {
      return res.status(403).json({ message: '이 작업판에 접근할 권한이 없습니다.' });
    }

    if (workboard.outputFormat !== 'text' && workboard.workboardType !== 'prompt') {
      return res.status(400).json({ message: 'This workboard is not a prompt workboard' });
    }

    const server = workboard.serverId;
    if (!server || !server.isActive) {
      return res.status(400).json({ message: 'Server is not available' });
    }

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

    console.log('Prompt generation request:', {
      workboardId,
      model,
      temperature,
      serverUrl: server.serverUrl,
      hasApiKey: !!server.configuration?.apiKey,
      isContinuation: !!conversationId,
    });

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
      if (Array.isArray(v)) collectedImageIds.push(...v.filter(Boolean));
      else if (v) collectedImageIds.push(v);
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
      // 우선순위:
      //   1. 명시적 doc IDs (파이프라인 단계가 보낸 contextDocIds / systemPromptDocId)
      //   2. useWorldview + projectId → 프로젝트의 모든 세계관 문서 (단일샷 fallback)
      // 문서는 컨테이너(프로젝트) 기준으로 읽는다 (#923) — pipelineRunService 와 같은 헬퍼.
      const project = projectId ? await Project.findById(projectId).lean() : null;
      let worldviewTexts = [];
      let resolvedSystemPrompt = systemPrompt; // 작업판 customField 의 system_prompt 가 기본
      if (Array.isArray(contextDocIds) && contextDocIds.length > 0) {
        worldviewTexts = await loadContextDocs({ docIds: contextDocIds, viewer: req.user, project, label: 'job contextDocs' });
      } else if (useWorldview) {
        worldviewTexts = await getProjectWorldview(req.user, project);
      }
      const spDoc = await loadSystemPromptDoc({ docId: systemPromptDocId, viewer: req.user, project, label: 'job systemPromptDoc' });
      if (spDoc) {
        // 문서의 title + content 를 합쳐서 system prompt 로 사용 (title 은 헤더로)
        resolvedSystemPrompt = spDoc.title ? `## ${spDoc.title}\n${spDoc.content || ''}` : (spDoc.content || '');
      }
      const worldviewContext = worldviewTexts.length > 0
        ? joinDocs(worldviewTexts)
        : '';
      // 작업판에 연결된 프롬프트 가이드 (#766) — 전역 문서라 요청자 필터 없음.
      // 접근 통제는 위의 userHasWorkboardAccess 검사가 이미 끝냈다.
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
      // 프로젝트 작업 시 자동으로 프로젝트 태그 주입 (이미지 작업과 통일된 필터 메커니즘, #397 후속)
      // 프로젝트 태그 — 독자도 읽을 수 있는 프로젝트면 붙는다 (#923)
      const destTagId = resolveProjectTag({ viewer: req.user, project });
      const projectTagIds = destTagId ? [destTagId] : [];
      conversation = await ConversationJob.create({
        userId: req.user._id,
        workboardId: workboard._id,
        projectId: projectId || undefined,
        tags: projectTagIds,
        serverType: server.serverType,
        model,
        workboardSystemPrompt: resolvedSystemPrompt || undefined,
        targetWorkboardId: target.workboard?._id,
        targetWorkboardInstructions: target.instructions || undefined,
        worldviewContext: worldviewContext || undefined,
        messages: messages.map((m) => ({ ...m, createdAt: new Date() })),
        status: 'processing',
      });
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
    const serverApiKey = decryptSecret(server.configuration?.apiKey); // at-rest 복호화 (#594)
    try {
      if (server.serverType === 'Gemini') {
        // Gemini 는 스트리밍 미구현 — 헤더는 이미 flush 됐으니 TTFB 는 확보됨.
        // 결과를 단일 token 이벤트로 전송해 프론트 SSE 처리 경로를 통일.
        ({ content: result, usage } = await geminiService.complete(
          server.serverUrl,
          serverApiKey,
          messages,
          { model, temperature, timeout: server.configuration?.timeout || 60000, extraParams: workboard.llmExtraParams }
        ));
        if (result) sse('token', { delta: result });
      } else {
        ({ content: result, usage } = await openAIChatService.completeStream(
          server.serverUrl,
          serverApiKey,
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
    console.error('Prompt generation error:', error);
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