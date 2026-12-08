const mongoose = require('mongoose');
const Queue = require('bull');
const Redis = require('redis');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { jobStopReason } = require('./jobCancelCheck');
const sharp = require('sharp');
const comfyUIService = require('./comfyUIService');
const geminiService = require('./geminiService');
const gptImageService = require('./gptImageService');
const dIceAllService = require('./dIceAllService');
const { computeOpenAIImageCost, computeGeminiImageCost } = require('../utils/pricing');
const { applyOmitDirectives, getOmitConditionedFieldNames } = require('../utils/workflowDirectives');
const { ATTACHMENT_FIELD_TYPES, GENERATED_MEDIA_DIRS } = require('../constants/mediaTypes');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const { DEFAULT_IMAGE_SIZE, getFieldValueByRole, getImageSizeValue, getModelValue, getNegativePromptValue } = require('../utils/customFieldHelpers');
const { FIELD_ROLES, WELL_KNOWN_FIELD_NAME_TO_ROLE } = require('../constants/fieldRoles');
const { resolveJobConnection, specServerId } = require('./jobConnection');
const { writeRunSpec, storedInputOf, storedSpecOf } = require('./jobRun');
const {
  ANY_OWNER, attachmentIdsOf, loadAttachmentDoc, carriesRetiredReferenceInput, RetiredInputError,
  findUnusableAttachments, findStoredAttachmentMismatch, resolveAttachmentOwners, AttachmentRefusedError,
} = require('./attachmentOwnership');
const { jsonErrorPlace } = require('../utils/outsideText');
const { describeConnectionTarget, parseRedisUrl } = require('../utils/connectionTarget');
const { errorMessage, logError, logFields, val } = require('../utils/logError');
const { usableTagIdsForUserId } = require('./tagAccess');
const { loadWorkboardForQueue, loadWorkboardForOwner, describeBlock } = require('./workboardUse');
const { RecheckBlockedError } = require('./recheckOnUse');
const { incrementTagCounts } = require('../utils/tagUsage');

let imageGenerationQueue;
let redisClient;

// JSON 문자열에서 안전하게 사용할 수 있도록 값을 이스케이핑하는 함수
const escapeForJsonString = (value) => {
  if (typeof value === 'string') {
    // JSON 문자열에서 안전하게 사용할 수 있도록 특수문자 이스케이핑
    return value
      .replace(/\\/g, '\\\\')  // 역슬래시
      .replace(/"/g, '\\"')    // 큰따옴표
      .replace(/\n/g, '\\n')   // 줄바꿈
      .replace(/\r/g, '\\r')   // 캐리지 리턴
      .replace(/\t/g, '\\t');  // 탭
  }
  return value;
};

const initializeQueues = async () => {
  try {
    // Parse Redis URL or use default
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    // 주소를 그대로 찍지 않는다 — 비밀번호가 주소 안에 있다 (#1400)
    console.log(`Connecting to Redis: ${val(describeConnectionTarget(redisUrl))}`);
    
    // 읽지 못하는 주소면 주소를 담지 않은 오류가 난다 — 아래 catch 와 서버 시작 로그가 오류를 그대로 찍는다 (#1400)
    const parsed = parseRedisUrl(redisUrl);
    const redisConfig = {
      host: parsed.host,
      port: parsed.port,
      password: parsed.password || process.env.REDIS_PASSWORD || undefined
    };

    console.log(`Redis config for Bull queue: ${logFields({
      host: redisConfig.host,
      port: redisConfig.port,
      hasPassword: !!redisConfig.password
    })}`);

    redisClient = Redis.createClient({
      url: redisUrl,
      retryDelayOnFailover: 100,
      maxRetriesPerRequest: 3,
      retryDelayOnClusterDown: 300,
      enableReadyCheck: false,
      maxRetriesPerRequest: 3
    });
    
    await redisClient.connect();
    console.log('Redis connected successfully');

    imageGenerationQueue = new Queue('image generation', {
      redis: redisConfig,
      defaultJobOptions: {
        removeOnComplete: 50,
        removeOnFail: 20,
        // 자동 재시도 없음 (#750): 생성 실패는 대부분 외부의 의도적 중단(ComfyUI interrupt 등)
        // 또는 provider 의 결정적 오류라, 자동 재시도가 무거운 워크플로우를 되살리거나
        // 종량 API 를 이중 과금시킬 수 있다. 복구는 수동 재시도(최대 3회)로 충분.
        attempts: 1
      }
    });

    // 앞선 프로세스가 하다 만 작업을 실패로 정리한다 (#1338).
    // **워커를 붙이기 전에** 한다 — 붙인 뒤에 하면, 방금 정상으로 시작한 작업까지 "하다 만 것"으로 보고 실패시킨다.
    // 정리가 실패해도 대기열은 뜬다
    try {
      await require('./jobReconcileService').failInterruptedOnStartup({ inspect: inspectQueueJob, discard: discardQueueJob });
    } catch (reconcileError) {
      console.error(`시작 시 작업 정리 실패: ${errorMessage(reconcileError)}`);
    }

    imageGenerationQueue.process('generateImage', 5, processImageGeneration);

    imageGenerationQueue.on('waiting', (jobId) => {
      console.log(`Job ${val(jobId)} is waiting`);
    });

    // 상태는 여기서 쓰지 않는다 — 워커가 생성을 시작하기 전에 직접 processing 으로 바꾼다 (claimStart, #1333).
    // 이 이벤트는 워커 함수와 따로 돌아서, 여기서 쓰면 "기록은 pending 인데 생성은 시작된" 틈이 생긴다
    imageGenerationQueue.on('active', (job) => {
      console.log(`Job ${val(job.id)} started processing`);
    });

    imageGenerationQueue.on('completed', async (job, result) => {
      // 취소된 잡은 체크포인트가 빈 결과를 반환 — 상태를 덮어쓰지 않음 (#521)
      if (result?.cancelled) {
        console.log(`🚫 Job ${val(job.id)} finished as cancelled — keeping cancelled status`);
        return;
      }
      console.log(`Job ${val(job.id)} completed successfully`);
      console.log(`ComfyUI result keys: ${val(Object.keys(result || {}).join(', '))}`);
      console.log(`Result images count: ${val(result?.images?.length || 0)}`);
      console.log(`Result videos count: ${val(result?.videos?.length || 0)}`);
      console.log(`Result audios count: ${val(result?.audios?.length || 0)}`);
      await updateJobStatus(job.data.jobId, 'completed', {
        startedAt: bullStartedAt(job),
        resultImages: result.images,
        resultVideos: result.videos,
        resultAudios: result.audios,
        usage: result.usage,
        costEstimate: result.costEstimate
      }, {
        // 저장 직전 확인을 통과한 뒤에 취소 · 삭제된 작업이다. 결과는 이미 저장됐는데 완료 기록은 거절됐다 —
        // 그 결과가 작업 기록 없이 내 콘텐츠에 남지 않게 버린다 (#1337).
        // 취소됐거나 지워진 경우에만 버린다. 이미 completed 인 경우(같은 완료가 두 번 온 것)에는 버리지 않는다
        onRefused: async (currentStatus) => {
          if (currentStatus !== 'cancelled' && currentStatus !== null) return;
          const { discardJobResults } = require('./jobDeletionService');
          // 결과물의 주인은 워커가 결과와 함께 돌려준 값이다 — 대기열 항목의 데이터에는 작업의 식별자만 있고, 지워진 작업은 문서도 없다 (#1422)
          await discardJobResults(
            job.data.jobId,
            { images: result.images, videos: result.videos, audios: result.audios },
            { userId: result.userId }
          );
        },
      });
    });

    imageGenerationQueue.on('failed', async (job, err) => {
      logError(`Job ${val(job.id)} failed:`, err);
      await updateJobStatus(job.data.jobId, 'failed', { 
        startedAt: bullStartedAt(job),
        error: { 
          message: err.message,
          code: err.code || 'PROCESSING_ERROR'
        }
      });
    });

    imageGenerationQueue.on('progress', async (job, progress) => {
      await updateJobProgress(job.data.jobId, progress);
    });

    console.log('Job queue initialized successfully');
  } catch (error) {
    logError(`Failed to initialize queues:`, error);
    throw error;
  }
};

/** 대기열이 기록한 처리 시작 시각 — 작업 기록의 시작 시각이 비었을 때 대신 쓴다 (#1328) */
const bullStartedAt = (job) => (typeof job?.processedOn === 'number' && job.processedOn > 0 ? new Date(job.processedOn) : undefined);

// (serverType, outputFormat) → 핸들러 매핑.
// 신규 provider/capability 추가 시 이 테이블에만 추가하면 됨.
// 핸들러 시그니처: ({ workboardData, inputData, jobId, job }) => Promise<{ images?, videos?, seed? }>
const SERVICE_MAP = {
  'Gemini:image': handleGeminiImage,
  'OpenAI:image': handleOpenAIImage,
  'OpenAI Compatible:image': handleOpenAIImage,
  'ComfyUI:image': handleComfyUIWorkflow,
  'ComfyUI:video': handleComfyUIWorkflow,
  'ComfyUI:audio': handleComfyUIWorkflow,   // #805
  'd-ice-all:image': handleDIceAllImage,
};

const resolveServiceKey = (workboardData) => {
  const serverType = workboardData.serverType;
  const outputFormat = workboardData.outputFormat || 'image';
  return { key: `${serverType}:${outputFormat}`, serverType, outputFormat };
};

async function handleGeminiImage({ workboardData, inputData, job, signal, attachmentOwners }) {
  const geminiImages = await loadImageInputs(
    workboardData.additionalInputFields || [],
    inputData,
    attachmentOwners
  );
  job.progress(20);

  const result = await geminiService.generateImage(
    workboardData.serverUrl,
    workboardData.apiKey,   // 키는 서버 설정에 at-rest 암호화 저장 (#594). env 폴백 제거 (#813)
    buildGeminiPrompt(inputData, workboardData),
    {
      model: getModelValue(workboardData, inputData),
      aspectRatio: deriveAspectRatio(extractOptionValue(getImageSizeValue(workboardData, inputData))),   // 빠지면 판 기본값 (#1221)
      resolution: extractOptionValue(inputData.additionalParams?.resolution),
      images: geminiImages,
      timeout: workboardData.timeout,
      signal,
    }
  );
  job.progress(90);

  // 토큰 사용량 → 비용 추정 (#367)
  let usageNormalized = null;
  let costEstimate = null;
  if (result.usage) {
    usageNormalized = {
      inputTokens: result.usage.promptTokenCount,
      // Gemini 응답은 입력 텍스트/이미지 구분 없음 — input 전체를 inputImage 칸에 보관
      inputTextTokens: 0,
      inputImageTokens: result.usage.promptTokenCount,
      outputTokens: result.usage.candidatesTokenCount,
      totalTokens: result.usage.totalTokenCount,
    };
    costEstimate = computeGeminiImageCost(result.model, result.usage);
  }

  return {
    images: result.images,
    videos: result.videos,
    usage: usageNormalized,
    costEstimate,
  };
}

// d-ice-all 게이트웨이 (Codex ImageGen 경유, 구독 과금) — usage/비용 추정 없음 (#747)
async function handleDIceAllImage({ workboardData, inputData, job, signal }) {
  const result = await dIceAllService.generateImage(
    workboardData.serverUrl,
    workboardData.apiKey,
    buildGeminiPrompt(inputData, workboardData),
    {
      model: getModelValue(workboardData, inputData),
      size: extractOptionValue(getImageSizeValue(workboardData, inputData)),   // 빠지면 판 기본값 (#1221)
      n: extractOptionValue(inputData.additionalParams?.n || inputData.n) || 1,
      timeout: workboardData.timeout,
      signal,
    }
  );
  job.progress(90);

  return {
    images: result.images,
    videos: result.videos,
    usage: null,
    costEstimate: null,
  };
}

async function handleOpenAIImage({ workboardData, inputData, job, signal }) {
  // 호출부가 빠뜨린 칸은 판의 기본값으로 채운다 (#1142). 웹 화면은 모든 칸을 보내지만 API·MCP 는 빠뜨릴 수 있고,
  // 그러면 GIF 판이 png 로, 프레임 크기 대신 1024x1024 로 요청됐다. ComfyUI 경로도 빠진 칸에 판 기본값을 쓴다
  // 빈 문자열은 "일부러 비움" 으로 보고 채우지 않는다 — SVG 작성 모델을 꺼진 계정에서 비워 보내는 경로가 있다
  const fieldDefault = (name) => (workboardData.additionalInputFields || []).find((f) => f.name === name)?.defaultValue;
  const paramOrDefault = (name, value) => (value === undefined || value === null ? fieldDefault(name) : value);

  const result = await gptImageService.generateImage(
    workboardData.serverUrl,
    workboardData.apiKey,   // 위와 동일 (#813)
    buildGeminiPrompt(inputData, workboardData),
    {
      model: getModelValue(workboardData, inputData),
      size: extractOptionValue(paramOrDefault('image_size', getFieldValueByRole(workboardData, inputData, FIELD_ROLES.IMAGE_SIZE))),
      quality: extractOptionValue(paramOrDefault('quality',
        inputData.additionalParams?.quality || inputData.quality
      )),
      n: extractOptionValue(
        inputData.additionalParams?.n || inputData.n
      ) || 1,
      // 필드명은 snake_case(output_format)가 작업판 관례이고 camelCase 는 구 호출부 — 둘 다 받는다 (#943)
      outputFormat: extractOptionValue(paramOrDefault('output_format',
        inputData.additionalParams?.output_format
        || inputData.additionalParams?.outputFormat
        || inputData.outputFormat
      )) || 'png',
      background: extractOptionValue(paramOrDefault('background', inputData.additionalParams?.background)),
      outputCompression: extractOptionValue(paramOrDefault('output_compression', inputData.additionalParams?.output_compression)),
      // GPT Image 2.6 (#1132) — 2.6 판에만 있는 필드라 다른 판에서는 비어 있다
      complexity: extractOptionValue(paramOrDefault('complexity', inputData.additionalParams?.complexity)),
      frameCount: extractOptionValue(paramOrDefault('frame_count', inputData.additionalParams?.frame_count)),
      frameDurationMs: extractOptionValue(paramOrDefault('frame_duration_ms', inputData.additionalParams?.frame_duration_ms)),
      svgModel: extractOptionValue(paramOrDefault('svg_model', inputData.additionalParams?.svg_model)),
      timeout: workboardData.timeout,
      signal,
    }
  );
  job.progress(90);

  // 토큰 사용량 → 비용 추정 (#364)
  let usageNormalized = null;
  let costEstimate = null;
  if (result.usage) {
    usageNormalized = {
      inputTokens: result.usage.input_tokens,
      inputTextTokens: result.usage.input_tokens_details?.text_tokens,
      inputImageTokens: result.usage.input_tokens_details?.image_tokens,
      outputTokens: result.usage.output_tokens,
      totalTokens: result.usage.total_tokens,
    };
    costEstimate = computeOpenAIImageCost(result.model, result.usage);
  }
  // SVG 는 작성 모델 토큰(svg_usage)이 따로 과금되는데 단가를 모른다 (#1132).
  // 이미지 토큰만 센 금액은 실제보다 적으므로 추정을 내지 않고 토큰만 남긴다
  if (result.svgUsage) {
    usageNormalized = { ...(usageNormalized || {}), svgAuthoringTokens: result.svgUsage.total_tokens };
    costEstimate = null;
  }

  return {
    images: result.images,
    videos: result.videos,
    usage: usageNormalized,
    costEstimate,
  };
}

async function handleComfyUIWorkflow({ workboardData, inputData, job, jobId, signal, attachmentOwners }) {
  // 미첨부 시 입력 슬롯이 통째로 제거되는 필드 (#771 `_vcc.omitInputsUnless`).
  // 이 필드들은 흰 PNG 를 올려도 모델에 도달하지 않으므로 업로드 자체를 건너뛴다 (#786).
  const omitConditionedFields = new Set(getOmitConditionedFieldNames(workboardData.workflowData));

  const uploadedImageMap = await uploadImageFieldsToComfyUI(
    workboardData.serverUrl,
    workboardData.additionalInputFields || [],
    inputData,
    attachmentOwners,
    omitConditionedFields
  );
  // 비디오 필드도 같은 필드명→ComfyUI 파일명 맵에 합류 (#753)
  const uploadedVideoMap = await uploadVideoFieldsToComfyUI(
    workboardData.serverUrl,
    workboardData.additionalInputFields || [],
    inputData,
    attachmentOwners
  );
  // 오디오 필드도 동일 (#772)
  const uploadedAudioMap = await uploadAudioFieldsToComfyUI(
    workboardData.serverUrl,
    workboardData.additionalInputFields || [],
    inputData,
    attachmentOwners
  );
  Object.assign(uploadedImageMap, uploadedVideoMap, uploadedAudioMap);
  job.progress(15);

  let workflowJson;
  let actualSeed;
  try {
    ({ workflowJson, actualSeed } = await injectInputsIntoWorkflow(
      workboardData.workflowData,
      inputData,
      workboardData,
      uploadedImageMap
    ));
  } catch (injectError) {
    // 입력을 채워 만든 글이 있으면(JSON 으로 읽히지 않아 실패했다) 그것을 남긴다 — 어디서 읽히지 않았는지 작업 상세에서 본다.
    // 만든 글이 없으면 아무것도 적지 않는다 — 만든 것이 없는 작업에 판의 본문을 "요청한 워크플로"로 남기지 않는다 (#1437).
    // 이 칸은 작업 주인의 응답에 실리고, 만든 글에는 판의 워크플로가 들어 있다 (채울 자리가 없는 본문이면 본문과 같다)
    if (typeof injectError.resolvedWorkflowString === 'string') {
      try {
        await ImageGenerationJob.findByIdAndUpdate(jobId, {
          resolvedWorkflowData: injectError.resolvedWorkflowString,
        });
      } catch (saveError) {
        console.error(`⚠️ Failed to save workflow data for job ${val(jobId)}: ${errorMessage(saveError)}`);
      }
    }
    throw injectError;
  }
  job.progress(20);

  try {
    await ImageGenerationJob.findByIdAndUpdate(jobId, {
      resolvedWorkflowData: JSON.stringify(workflowJson),
    });
  } catch (saveError) {
    console.error(`⚠️ Failed to save resolved workflow data for job ${val(jobId)}: ${errorMessage(saveError)}`);
  }

  console.log(`🚀 Submitting workflow to ComfyUI for job ${val(jobId)} with seed: ${val(actualSeed)}`);
  console.log(`🔗 ComfyUI Server: ${val(describeConnectionTarget(workboardData.serverUrl))}`);
  console.log(`📝 Workflow nodes: ${val(Object.keys(workflowJson || {}).length)}`);

  const result = await comfyUIService.submitWorkflow(
    workboardData.serverUrl,
    workflowJson,
    (progress) => job.progress(20 + (progress * 0.7)),
    workboardData.timeout || 300000,
    { signal }   // 사용자 취소를 ComfyUI 까지 전달 (#1327)
  );
  job.progress(90);

  console.log(`✅ ComfyUI workflow completed for job ${val(jobId)}`);
  console.log(`📊 ComfyUI result: ${logFields({
    hasImages: !!result.images,
    imageCount: result.images?.length || 0,
    hasVideos: !!result.videos,
    videoCount: result.videos?.length || 0,
    resultKeys: Object.keys(result).join(','),
  })}`);

  return { ...result, seed: actualSeed };
}

// 진행 중 잡의 AbortController — 사용자 취소 전용 (#539, #1327)
// 외부 API 는 HTTP 호출을 끊고, ComfyUI 는 넘겨 둔 prompt 만 취소한다.
// **시간 초과 · 서버 종료에서는 부르지 않는다** — 그때는 ComfyUI 작업을 살려 두고 다시 맞춘다 (#755).
// in-memory 라 단일 백엔드 인스턴스 전제.
const activeJobAborters = new Map();

const abortActiveJob = (jobId) => {
  const aborter = activeJobAborters.get(String(jobId));
  if (aborter) {
    aborter.abort();
    console.log(`🚫 Job ${val(jobId)} — in-flight HTTP request aborted`);
    return true;
  }
  return false;
};

/**
 * 워커가 생성을 시작해도 되는지 작업 기록에서 승인받는다 (#1333).
 * 승인되면 그 갱신이 돌려준 작업 문서를 함께 준다 — 워커는 실행할 것을 그 문서에서 읽는다 (#1422)
 * @returns {Promise<{ ok: true, job: object } | { ok: false, reason: string }>}
 *   조회가 실패하면 던진다 (작업은 실패로 끝난다)
 */
const claimStart = async (jobId) => {
  const started = await ImageGenerationJob.transitionStatus(jobId, 'processing');
  if (started) return { ok: true, job: started };
  const current = await ImageGenerationJob.findById(jobId).select('status').lean();
  if (!current) return { ok: false, reason: '기록 없음(지워짐)' };
  // 이미 processing — 하다 만 작업을 대기열이 다시 넘긴 것이다 (백엔드가 죽었거나 잠금이 풀렸다).
  // 처음부터 다시 돌리면 같은 생성이 한 번 더 제출된다: ComfyUI 는 앞의 것도 끝까지 돌고 유료 API 는 두 번 과금된다.
  // 그래서 다시 돌리지 않고 실패로 끝낸다 (#1338, 사용자 결정)
  if (current.status === 'processing') {
    const { markInterrupted, MESSAGES } = require('./jobReconcileService');
    await markInterrupted(jobId, MESSAGES.redelivered);
    return { ok: false, reason: '하다 만 작업 — 다시 돌리지 않고 실패로 끝낸다' };
  }
  return { ok: false, reason: `지금 상태 ${current.status}` };
};

// 취소 · 삭제 여부 확인 — worker 체크포인트용 (#521, #1325). 지워진 작업도 멈춘다
const isJobCancelled = async (jobId) => {
  const reason = await jobStopReason(jobId);
  if (reason === 'deleted') console.log(`🗑️  Job ${val(jobId)} 는 지워진 작업 — 생성 · 저장을 하지 않는다`);
  return !!reason;
};

const processImageGeneration = async (job) => {
  // 대기열에서 읽는 것은 작업의 식별자 하나다 (#1422) — 실행할 것(입력 · 판의 사본 · 허용 소유자)은 아래에서 작업 문서에서 읽는다
  const { jobId } = job.data;

  // 같은 작업을 이 프로세스가 지금 돌리고 있는데 대기열이 한 번 더 넘겼다 (잠금만 풀린 경우).
  // 살아 있는 실행이 끝까지 하게 두고, 이 호출은 아무것도 건드리지 않고 끝낸다 — 작업을 실패로 바꾸지도,
  // 살아 있는 실행의 중단 핸들을 덮어쓰지도 않는다 (#1338)
  if (activeJobAborters.has(String(jobId))) {
    console.warn(`⚠️ Job ${val(jobId)} — 이미 이 프로세스가 실행 중인데 대기열이 다시 넘겼다. 이 호출은 건너뛴다`);
    return { cancelled: true };
  }

  const aborter = new AbortController();
  activeJobAborters.set(String(jobId), aborter);

  try {
    job.progress(5);

    // 시작 승인 — 생성을 시작하기 전에 워커가 직접 작업 기록을 pending → processing 으로 바꾼다 (#1333).
    // 이 갱신과 "대기 중인 작업 삭제 · 취소"의 pending → cancelled 는 같은 조건을 다투므로 둘 중 하나만 이긴다:
    // 워커가 이기면 삭제는 처리 중으로 보고 거절되고, 삭제 · 취소가 이기면 워커는 시작하지 않는다.
    // 기록을 확인하지 못하면(조회 오류) 시작하지 않고 실패로 끝낸다 — 지워졌을지 모르는 작업을 돌리지 않는다.
    // 멈출 때는 throw 하지 않는다 — 취소 · 삭제는 실패가 아닌 정상 종료다 (#521)
    const start = await claimStart(jobId);
    if (!start.ok) {
      console.log(`🚫 Job ${val(jobId)} — 시작하지 않는다 (${val(start.reason)})`);
      return { cancelled: true };
    }

    // 실행할 입력은 방금 시작을 승인받은 그 작업 문서의 것이다 (#1422) — 재시도 · 계속하기 · 작업 상세가 읽는 값과 같은 문서다
    const inputData = storedInputOf(start.job);

    // 없어진 입력 (#1422, v5) 에 값이 실린 작업은 돌리지 않는다 — 그 칸을 없애기 전에 대기열에 들어간 작업이다.
    // 예전에는 그 이미지를 모델에 보냈으므로, 읽지 않고 돌리면 이미지가 빠진 결과가 나온다 (유료 API 면 과금도 된다).
    // 실패로 끝내고, 사유에 대신 쓸 자리를 남긴다. 실행 명세를 읽기 전에 본다 — 그런 작업에는 명세도 없고, 다시 시도해도 이 안내에서 멈춘다
    if (carriesRetiredReferenceInput(inputData)) throw new RetiredInputError();

    // 넣을 때 적어 둔 판의 사본과 허용 소유자 (#1422). 명세가 없거나 객체를 적은 글로 읽히지 않는 문서는 돌리지 않고, 다시 시도하라는
    // 안내를 사유로 실패로 끝낸다 — 이 구조를 넣기 전에 대기열에 들어간 작업의 문서가 그렇다 (대기열 항목에 실려 있는 값으로 돌리지 않는다)
    const { workboardData: queued, attachmentOwnerIds } = storedSpecOf(start.job);

    // 꺼낸 작업의 다시 확인 (#1452) — 넣은 뒤에 사정이 바뀌었을 수 있다 (주인이 접근 그룹에서 빠졌다 · 판이나 서버가 꺼졌다 ·
    // 판이 다른 서버로 옮겨졌다 · 계정의 승인이 풀렸다). 작업 주인이 **지금** 이 판을 실행할 수 있는지를 판정 파일에 묻는다:
    // 주인은 판정 파일이 지금 읽고, 판의 지금 서버가 이 작업이 나갈 서버(명세에 적힌 식별자)여야 한다. 처리기까지 가는 작업은
    // 어느 길로 들어왔든 (생성 · 재시도 · 실행의 단계 · 채팅 도구 · 재시작 뒤 남아 있던 대기 작업) 이 줄을 지난다.
    // 판정에는 판의 식별자와 판정에 쓰는 칸, 서버의 식별자와 활성 칸만 읽는다 — 실행은 넣을 때 적어 둔 사본으로 한다.
    // 막히면 서버의 주소 · 키를 읽기 전에 멈추고, 고정된 안내를 사유로 작업을 실패로 끝낸다.
    // 판정은 여기서 한 번이다 — 이 뒤에 이어지는 읽기와 외부 서버 호출은 다시 판정하지 않는다
    const { block } = await loadWorkboardForOwner(start.job.userId, start.job.workboardId, 'run', { fields: '_id', serverFields: '_id', onServer: specServerId(queued) });
    console.log(`[recheck] job ${val(jobId)} 꺼낸 뒤의 판정: ${val(block || 'ok')}`);
    if (block) throw new RecheckBlockedError(block);

    // 서버 종류 · 주소 · 키는 적어 두지 않는다 — 지금 서버 문서에서 함께 읽어 이 실행 동안만 들고 있는다 (#1411)
    const workboardData = { ...queued, ...(await resolveJobConnection(queued)) };

    const { key, serverType, outputFormat } = resolveServiceKey(workboardData);
    const handler = SERVICE_MAP[key];
    if (!handler) {
      throw new Error(
        `지원하지 않는 서비스 조합입니다: serverType=${serverType ?? '(unknown)'}, outputFormat=${outputFormat}`
      );
    }
    console.log(`[dispatch] job ${val(jobId)} → ${val(key)}`);

    // 첨부를 읽을 수 있는 소유자 — 대기열에 넣을 때 정해 작업 문서에 적어 둔 범위다 (#1422). 처리기는 파일을 읽기 직전에 이 범위로 다시 확인한다.
    // 명세의 그 값을 대기열 입구와 같은 함수로 읽는다: 가리지 않는 범위('any')는 그대로, 목록은 식별자 꼴인 것만, 하나도 없으면 작업 주인 한 사람
    const attachmentOwners = resolveAttachmentOwners(attachmentOwnerIds, inputData.userId);

    const generationResult = await handler({ workboardData, inputData, job, jobId, signal: aborter.signal, attachmentOwners });

    // 취소 체크포인트 2 — 결과 저장 전. 생성은 이미 끝났지만 취소된 잡의 결과는 버린다 (#521)
    if (await isJobCancelled(jobId)) {
      console.log(`🚫 Job ${val(jobId)} cancelled during generation — discarding results`);
      return { cancelled: true };
    }

    const enhancedInputData = generationResult.seed != null
      ? { ...inputData, seed: generationResult.seed }
      : inputData;
    
    const hasImages = generationResult.images && generationResult.images.length > 0;
    const hasVideos = generationResult.videos && generationResult.videos.length > 0;
    const hasAudios = generationResult.audios && generationResult.audios.length > 0;   // #805

    if (!hasImages && !hasVideos && !hasAudios) {
      console.error('❌ No media returned from generation backend!');
      console.error(`🔍 Generation result keys: ${val(Object.keys(generationResult || {}).join(', '))}`);
      throw new Error('No media returned from generation backend');
    }
    
    let savedImages = [];
    let savedVideos = [];
    let savedAudios = [];
    
    if (hasImages) {
      console.log(`💾 Starting to save ${val(generationResult.images.length)} images...`);
      savedImages = await saveGeneratedMedia(jobId, generationResult.images, enhancedInputData, 'image', workboardData);
      console.log(`✅ Saved ${val(savedImages.length)} images successfully`);
    }

    if (hasVideos) {
      console.log(`🎬 Starting to save ${val(generationResult.videos.length)} videos...`);
      savedVideos = await saveGeneratedMedia(jobId, generationResult.videos, enhancedInputData, 'video', workboardData);
      console.log(`✅ Saved ${val(savedVideos.length)} videos successfully`);
    }

    if (hasAudios) {
      console.log(`🔊 Starting to save ${val(generationResult.audios.length)} audios...`);
      savedAudios = await saveGeneratedMedia(jobId, generationResult.audios, enhancedInputData, 'audio', workboardData);
      console.log(`✅ Saved ${val(savedAudios.length)} audios successfully`);
    }
    
    job.progress(100);

    // handler 가 추가 제공한 정보 (usage / costEstimate 등) 보존 (#364)
    return {
      images: savedImages,
      videos: savedVideos,
      audios: savedAudios,   // #805
      // 결과물의 주인 — 완료 기록이 거절되면(그 사이 취소 · 삭제) 완료 처리가 이 값으로 방금 저장한 결과를 거둔다 (#1337 · #1422)
      userId: inputData.userId,
      usage: generationResult.usage,
      costEstimate: generationResult.costEstimate,
    };
  } catch (error) {
    // 취소로 인한 HTTP 중단 — 실패가 아니라 취소 종결 (Bull 재시도 방지) (#539)
    if (aborter.signal.aborted || error.code === 'ERR_CANCELED' || error.name === 'CanceledError') {
      console.log(`🚫 Job ${val(jobId)} — generation aborted by cancel`);
      // 취소와 같은 때 난 다른 오류는 취소에 가려진다 — 진단용으로만 남긴다 (#1327)
      if (error.code !== 'ERR_CANCELED' && error.name !== 'CanceledError') {
        console.warn(`⚠️ Job ${val(jobId)} — 취소 시점에 다른 오류가 있었다: ${errorMessage(error)}`);
      }
      return { cancelled: true };
    }
    logError(`Error processing job ${val(jobId)}:`, error);
    throw error;
  } finally {
    activeJobAborters.delete(String(jobId));
  }
};

const extractOptionValue = (value) => {
  if (value && typeof value === 'object' && value.value !== undefined) {
    return value.value;
  }
  return value;
};

const deriveAspectRatio = (imageSize) => {
  if (!imageSize || typeof imageSize !== 'string') return undefined;

  if (/^\d+:\d+$/.test(imageSize)) return imageSize;

  const match = imageSize.match(/^(\d+)x(\d+)$/i);
  if (!match) return undefined;

  const width = parseInt(match[1], 10);
  const height = parseInt(match[2], 10);
  if (!width || !height) return undefined;

  const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(width, height);
  return `${width / divisor}:${height / divisor}`;
};

const buildGeminiPrompt = (inputData, workboard) => {
  const prompt = getFieldValueByRole(workboard, inputData, FIELD_ROLES.PROMPT);
  const negativePrompt = getNegativePromptValue(workboard, inputData);   // 안 보냈으면 판 기본값 (#1262)
  const segments = [prompt];

  if (negativePrompt) {
    segments.push(`Avoid: ${negativePrompt}`);
  }

  return segments.filter(Boolean).join('\n\n');
};

// 첨부 문서는 attachmentOwnership 의 loadAttachmentDoc 으로만 찾는다 (#1422) — 허용된 소유자의 미디어일 때만 문서가 나온다.
// 값에서 id 를 꺼내는 것도 그쪽 함수로만 한다 — 여기서 따로 꺼내면 확인한 것과 읽는 것이 어긋난다
const loadImageInput = async (imageId, owners) => {
  if (!imageId) return null;

  const imageDoc = await loadAttachmentDoc('image', imageId, owners);
  if (!imageDoc?.path || !fs.existsSync(imageDoc.path)) {
    return null;
  }

  const buffer = await fs.promises.readFile(imageDoc.path);
  return {
    buffer,
    mimeType: imageDoc.mimeType,
    filename: imageDoc.filename || path.basename(imageDoc.path)
  };
};

const loadImageInputs = async (additionalInputFields, inputData, owners) => {
  const loadedImages = [];

  // 모델에 보낼 이미지는 작업판의 이미지 칸에서만 읽는다
  const imageFields = (additionalInputFields || []).filter((field) => field.type === 'image');
  for (const field of imageFields) {
    for (const imageId of attachmentIdsOf(inputData, field)) {
      const loaded = await loadImageInput(imageId, owners);
      if (loaded) {
        loadedImages.push(loaded);
      }
    }
  }

  return loadedImages;
};

// 1024x1024 흰색 PNG 의 메모리 캐시. 첫 호출에서만 sharp 가 raw 픽셀 buffer (~3MB) 를 일시
// 할당하고, 이후엔 캐시된 PNG 버퍼 (5.3KB) 만 재사용. 동시성 N 잡일 때 raw buffer peak 가
// N 배로 증폭되는 위험을 차단.
let blankWhitePngBuffer = null;
const getBlankWhitePngBuffer = async () => {
  if (!blankWhitePngBuffer) {
    blankWhitePngBuffer = await sharp({
      create: {
        width: 1024,
        height: 1024,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    }).png().toBuffer();
  }
  return blankWhitePngBuffer;
};

// 미첨부 이미지 필드용 1024x1024 흰색 PNG 를 ComfyUI 에 업로드 (#230).
// ComfyUI 의 LoadImage 노드는 입력이 없으면 워크플로우 실행 자체가 실패하므로 placeholder 주입 필요.
// 동일 잡 내 여러 빈 이미지 필드는 1회 업로드 후 재사용 (cache 인자로 전달).
const uploadBlankWhitePngToComfyUI = async (serverUrl, cache) => {
  if (cache.blankFilename) return cache.blankFilename;
  const buffer = await getBlankWhitePngBuffer();
  const filename = `vcc_blank_white_${Date.now()}.png`;
  const uploadResult = await comfyUIService.uploadImage(serverUrl, buffer, filename);
  cache.blankFilename = uploadResult.name;
  return uploadResult.name;
};

// 이미지 타입 필드들을 ComfyUI에 업로드하고 파일명 맵 반환
const uploadImageFieldsToComfyUI = async (serverUrl, additionalInputFields, inputData, owners, omitConditionedFields = new Set()) => {
  const uploadedImageMap = {};
  const blankCache = {};

  if (!additionalInputFields || additionalInputFields.length === 0) {
    return uploadedImageMap;
  }

  // 이미지 타입 필드 찾기
  const imageFields = additionalInputFields.filter(field => field.type === 'image');

  for (const field of imageFields) {
    const fieldName = field.name;
    // 여러 개가 와도 첫 번째 이미지만 사용 (단일 이미지 필드)
    const [imageId] = attachmentIdsOf(inputData, field);

    // 미첨부 / imageId 부재 시 흰색 1024x1024 PNG 자동 주입 (#230)
    if (!imageId) {
      // 단, 조건부 생략 필드라면 주입하지 않는다 (#786). 이 필드의 입력 슬롯은
      // applyOmitDirectives 가 곧 제거하므로, 올려둔 흰 PNG 는 고아가 된 LoadImage 만
      // 참조해 모델에 도달하지 않는다 — 순수 낭비였다. R2V 처럼 슬롯이 많은 작업판에서 증폭된다.
      // 맵에 넣지 않으면 치환 단계가 '' 로 채우고, 고아가 된 그 LoadImage 는 applyOmitDirectives 가
      // 요청에서 지운다 (#1102 — 남겨 두면 ComfyUI 캐시 검사가 input 폴더를 열려다 경고를 낸다).
      if (omitConditionedFields.has(fieldName)) {
        console.log(`⏭️ 조건부 생략 필드 "${val(fieldName)}" 미첨부 — 흰 PNG 업로드 생략 (#786)`);
        continue;
      }
      try {
        const blankName = await uploadBlankWhitePngToComfyUI(serverUrl, blankCache);
        uploadedImageMap[fieldName] = blankName;
        console.log(`🔳 Image field "${val(fieldName)}" empty, injected blank white PNG: ${val(blankName)}`);
      } catch (error) {
        console.error(`❌ Failed to inject blank PNG for field "${val(fieldName)}": ${errorMessage(error)}`);
      }
      continue;
    }

    try {
      console.log(`🔍 Looking up image for field "${val(fieldName)}": ${val(imageId)}`);

      // 이미지 정보 조회 (업로드본 또는 생성물) — 허용된 소유자의 것일 때만 나온다
      const imageDoc = await loadAttachmentDoc('image', imageId, owners);

      if (!imageDoc) {
        console.warn(`⚠️ Image not found for field "${val(fieldName)}": ${val(imageId)}`);
        continue;
      }

      // 이미지 파일 읽기
      const imagePath = imageDoc.path;
      if (!fs.existsSync(imagePath)) {
        console.warn(`⚠️ Image file not found: ${val(imagePath)}`);
        continue;
      }

      const imageBuffer = await fs.promises.readFile(imagePath);
      const filename = `vcc_${fieldName}_${Date.now()}_${path.basename(imagePath)}`;

      // ComfyUI에 업로드
      const uploadResult = await comfyUIService.uploadImage(serverUrl, imageBuffer, filename);

      // 업로드된 파일명 저장
      uploadedImageMap[fieldName] = uploadResult.name;
      console.log(`✅ Uploaded image for field "${val(fieldName)}": ${val(uploadResult.name)}`);

    } catch (error) {
      console.error(`❌ Failed to upload image for field "${val(fieldName)}": ${errorMessage(error)}`);
    }
  }

  return uploadedImageMap;
};

// 비디오 타입 필드를 ComfyUI 에 업로드 (#753) — 이미지와 동일한 필드명→파일명 맵 관례.
// 빈 필드에 대한 플레이스홀더 주입(흰 PNG 류)은 없음 — 비디오 필드는 required 로 쓰는 것을 전제.
const uploadVideoFieldsToComfyUI = async (serverUrl, additionalInputFields, inputData, owners) => {
  const uploadedVideoMap = {};

  const videoFields = (additionalInputFields || []).filter(field => field.type === 'video');

  for (const field of videoFields) {
    const fieldName = field.name;
    // 여러 개가 와도 첫 번째 비디오만 사용 (이미지 필드와 동일 관례)
    const [videoId] = attachmentIdsOf(inputData, field);
    if (!videoId) {
      console.warn(`⚠️ Video field "${val(fieldName)}" has no video attached`);
      continue;
    }

    try {
      const videoDoc = await loadAttachmentDoc('video', videoId, owners);
      if (!videoDoc?.path || !fs.existsSync(videoDoc.path)) {
        console.warn(`⚠️ Video not found for field "${val(fieldName)}": ${val(videoId)}`);
        continue;
      }

      const videoBuffer = await fs.promises.readFile(videoDoc.path);
      const filename = `vcc_${fieldName}_${Date.now()}_${path.basename(videoDoc.path)}`;

      const uploadResult = await comfyUIService.uploadImage(
        serverUrl,
        videoBuffer,
        filename,
        videoDoc.mimeType || 'video/mp4'
      );

      uploadedVideoMap[fieldName] = uploadResult.name;
      console.log(`✅ Uploaded video for field "${val(fieldName)}": ${val(uploadResult.name)}`);
    } catch (error) {
      console.error(`❌ Failed to upload video for field "${val(fieldName)}": ${errorMessage(error)}`);
    }
  }

  return uploadedVideoMap;
};

// 오디오 타입 필드를 ComfyUI 에 업로드 (#772) — 이미지·비디오와 동일한 필드명→파일명 맵 관례.
// ComfyUI `/upload/image` 는 input 디렉토리에 저장하는 범용 엔드포인트라 오디오도 같은 경로를 쓴다.
// 미첨부 시 대체 파일 주입은 없다 — 빈 오디오를 넣으면 모델이 무음을 참조로 인식하므로,
// 미첨부는 `_vcc.omitInputsUnless` (#771) 로 입력 키를 제거하는 것이 올바른 처리다.
const uploadAudioFieldsToComfyUI = async (serverUrl, additionalInputFields, inputData, owners) => {
  const uploadedAudioMap = {};

  const audioFields = (additionalInputFields || []).filter(field => field.type === 'audio');

  for (const field of audioFields) {
    const fieldName = field.name;
    // 여러 개가 와도 첫 번째 오디오만 사용 (이미지·비디오 필드와 동일 관례)
    const [audioId] = attachmentIdsOf(inputData, field);
    if (!audioId) {
      console.warn(`⚠️ Audio field "${val(fieldName)}" has no audio attached`);
      continue;
    }

    try {
      const audioDoc = await loadAttachmentDoc('audio', audioId, owners);
      if (!audioDoc?.path || !fs.existsSync(audioDoc.path)) {
        console.warn(`⚠️ Audio not found for field "${val(fieldName)}": ${val(audioId)}`);
        continue;
      }

      const audioBuffer = await fs.promises.readFile(audioDoc.path);
      const filename = `vcc_${fieldName}_${Date.now()}_${path.basename(audioDoc.path)}`;

      const uploadResult = await comfyUIService.uploadImage(
        serverUrl,
        audioBuffer,
        filename,
        audioDoc.mimeType || 'audio/mpeg'
      );

      uploadedAudioMap[fieldName] = uploadResult.name;
      console.log(`✅ Uploaded audio for field "${val(fieldName)}": ${val(uploadResult.name)}`);
    } catch (error) {
      console.error(`❌ Failed to upload audio for field "${val(fieldName)}": ${errorMessage(error)}`);
    }
  }

  return uploadedAudioMap;
};

// 유저 ID를 해시하여 파일명에 안전한 문자열로 변환
const hashUserId = (userId) => {
  if (!userId) return 'anonymous';
  // SHA256 해시 후 처음 8자리만 사용 (파일명 일관성 유지)
  return crypto.createHash('sha256').update(String(userId)).digest('hex').substring(0, 8);
};

// 64비트 부호없는 정수 범위에서 랜덤 시드 생성
const generateRandomSeed = () => {
  // ComfyUI는 64비트 부호없는 정수를 사용 (음수 불가)
  const min = 0; // 0
  const max = 18446744073709551615; // 2^64-1 (UInt64 최대값)
  // JavaScript의 안전한 정수 범위 내에서 생성 (0 ~ Number.MAX_SAFE_INTEGER)
  return Math.floor(Math.random() * (Number.MAX_SAFE_INTEGER + 1));
};

const injectInputsIntoWorkflow = async (workflowTemplate, inputData, workboard = null, uploadedImageMap = {}) => {
  console.log('🔄 Injecting inputs into workflow...');
  console.log(`📝 Input data received: keys=${val(Object.keys(inputData || {}).join(','))}`);
  console.log(`🖼️ Uploaded image fields: ${val(Object.keys(uploadedImageMap || {}).join(', '))}`);
  
  // 값 추출 헬퍼 함수: 키-값 객체에서 값만 추출하거나 문자열 그대로 반환
  const extractValue = (field) => {
    if (typeof field === 'object' && field?.value !== undefined) {
      return field.value;
    }
    return field || '';
  };
  
  // 시드 값 처리: 사용자 지정 또는 랜덤 생성
  let seedValue;
  const seedFromRole = getFieldValueByRole(workboard, inputData, FIELD_ROLES.SEED);
  if (seedFromRole !== undefined && seedFromRole !== null && seedFromRole !== '') {
    // extractValue를 사용하여 키-값 객체에서 값 추출
    const extractedSeed = extractValue(seedFromRole);
    const parsedSeed = parseInt(extractedSeed);
    
    // 유효한 정수인지 확인 및 UInt64 범위 보정
    if (!isNaN(parsedSeed)) {
      // ComfyUI는 음수 seed를 받지 않으므로 절댓값으로 변환
      if (parsedSeed < 0) {
        seedValue = Math.abs(parsedSeed);
        console.log(`🔄 Converted negative seed ${val(parsedSeed)} to positive ${val(seedValue)}`);
      } else {
        seedValue = parsedSeed;
      }
    } else {
      console.warn(`⚠️ Invalid seed value, using random seed: ${logFields({ seed: extractedSeed })}`);
      seedValue = generateRandomSeed();
    }
  } else {
    seedValue = generateRandomSeed();
  }
  
  console.log(`🎲 Processed seed value: ${logFields({ seed: seedValue })}`);
  
  // 이미지 크기 추출 (예: "512x768" 또는 {key: "512x768", value: "512x768"}).
  // 요청에 없으면 판의 크기 칸 기본값, 그것도 없으면 1024x1024 (#1221 — 전에는 512x512 로 떨어졌다)
  const extractedImageSize = extractValue(getImageSizeValue(workboard, inputData)) || DEFAULT_IMAGE_SIZE;
  console.log(`📐 Extracted image size: ${logFields({ size: extractedImageSize })}`);

  const [defaultWidth, defaultHeight] = DEFAULT_IMAGE_SIZE.split('x').map(Number);
  let width = defaultWidth, height = defaultHeight;
  try {
    if (typeof extractedImageSize === 'string' && extractedImageSize.includes('x')) {
      const [w, h] = extractedImageSize.split('x').map((v) => parseInt(v, 10));
      width = w || defaultWidth;
      height = h || defaultHeight;
    }
  } catch (error) {
    console.warn(`⚠️ Error parsing image size, using defaults: ${errorMessage(error)}`);
    width = defaultWidth;
    height = defaultHeight;
  }
  console.log(`📏 Parsed dimensions: ${logFields({ width, height })}`);
  
  // 유저 ID 해시 생성
  const hashedUserId = hashUserId(inputData.userId);

  const promptValue = getFieldValueByRole(workboard, inputData, FIELD_ROLES.PROMPT) || '';
  const negativePromptValue = getNegativePromptValue(workboard, inputData) || '';   // 안 보냈으면 판 기본값 (#1262)
  const modelValue = getModelValue(workboard, inputData);

  // placeholder 키 정의는 src/constants/workflowVariables.js 와 frontend mirror 에 등록.
  // 신규 placeholder 추가 시 세 곳 모두 갱신 필요.
  const replacements = {
    '{{##prompt##}}': { value: promptValue, type: 'string' },
    '{{##negative_prompt##}}': { value: negativePromptValue, type: 'string' },
    '{{##base_model##}}': { value: extractValue(modelValue), type: 'string' },
    '{{##width##}}': { value: width, type: 'number' },
    '{{##height##}}': { value: height, type: 'number' },
    '{{##seed##}}': { value: seedValue, type: 'number' },
    '{{##user_id##}}': { value: hashedUserId, type: 'string' }
  };
  
  console.log(`🔧 Built replacements: ${val(Object.keys(replacements || {}).length)}개`);

  // 칸이 비었을 때 요청의 내장 칸 값 (#1174) — REST 의 top-level `aiModel`·`imageSize` 는 판의 모델 칸·크기 칸으로 받는다.
  // 위 {{##base_model##}}·{{##width##}}/{{##height##}} 는 이미 이 값으로 채워졌다. 칸 반복이 같은 자리를 칸 기본값으로
  // 다시 써서 보낸 모델·크기가 무시되던 것을 막는다. 칸 값이 따로 오면 위에서 그 값이 먼저 잡힌다.
  const builtInSlotValue = (field) => {
    if (field.type === 'baseModel') return modelValue;
    if (WELL_KNOWN_FIELD_NAME_TO_ROLE[field.name] === FIELD_ROLES.IMAGE_SIZE) {
      return getFieldValueByRole(workboard, inputData, FIELD_ROLES.IMAGE_SIZE);
    }
    return undefined;
  };

  // 추가 입력 필드들의 커스톰 형식 문자열 처리
  if (workboard && workboard.additionalInputFields) {
    workboard.additionalInputFields.forEach(field => {
      const fieldName = field.name;
      const formatString = field.formatString || `{{##${fieldName}##}}`;
      
      // additionalParams에서 필드 값 추출
      let rawValue;
      if (inputData.additionalParams && inputData.additionalParams[fieldName] !== undefined) {
        rawValue = inputData.additionalParams[fieldName];
      } else {
        rawValue = inputData[fieldName] || builtInSlotValue(field) || field.defaultValue || '';
      }
      
      // 키-값 객체에서 값 추출
      let value = extractValue(rawValue);
      // 선택 칸에 숫자 0 을 보내면 위에서 빈 값으로 바뀐다 — 선택지 "0" 으로 넣는다 (#1163).
      // 칸 값 검사(fieldValueGuard)가 통과시킨 값과 실제로 들어가는 값이 같아야 한다
      const unwrappedRaw = rawValue && typeof rawValue === 'object' && rawValue.value !== undefined ? rawValue.value : rawValue;
      if (field.type === 'select' && typeof unwrappedRaw === 'number') value = String(unwrappedRaw);
      
      // 필드 타입에 따른 값 변환
      switch (field.type) {
        case 'number':
          value = parseFloat(value) || 0;
          break;
        case 'boolean':
          value = Boolean(value);
          break;
        case 'image':
          // 이미지 필드는 업로드된 파일명 사용
          if (uploadedImageMap[fieldName]) {
            value = uploadedImageMap[fieldName];
            console.log(`🖼️ Using uploaded image for field "${val(fieldName)}": ${val(value)}`);
          } else {
            value = '';
            console.log(`⚠️ No uploaded image found for field "${val(fieldName)}"`);
          }
          break;
        case 'video':
          // 비디오 필드도 ComfyUI 에 업로드된 파일명 사용 (#753) — VHS LoadVideo 등에서 소비
          if (uploadedImageMap[fieldName]) {
            value = uploadedImageMap[fieldName];
            console.log(`🎬 Using uploaded video for field "${val(fieldName)}": ${val(value)}`);
          } else {
            value = '';
            console.log(`⚠️ No uploaded video found for field "${val(fieldName)}"`);
          }
          break;
        case 'audio':
          // 오디오 필드도 ComfyUI 에 업로드된 파일명 사용 (#772) — LoadAudio 등에서 소비
          if (uploadedImageMap[fieldName]) {
            value = uploadedImageMap[fieldName];
            console.log(`🔊 Using uploaded audio for field "${val(fieldName)}": ${val(value)}`);
          } else {
            value = '';
            console.log(`⚠️ No uploaded audio found for field "${val(fieldName)}"`);
          }
          break;
        case 'string':
        case 'select':
        default:
          value = String(value);
          break;
      }

      // 이미지/비디오/오디오 필드는 첨부 여부 플래그도 자동 제공 (#758, #772) —
      // `{{##필드명_attached##}}` 가 1/0 (number) 으로 치환된다. 흰 PNG 자동 주입(#230)과
      // 무관하게 "사용자가 실제로 첨부했는가" 를 나타내므로, VCC Optional Image 노드나
      // 스위치 노드의 분기 입력, `_vcc.omitInputsUnless` (#771) 의 조건으로 사용할 수 있다.
      if (ATTACHMENT_FIELD_TYPES.includes(field.type)) {
        const hasAttachment = Array.isArray(rawValue)
          ? rawValue.length > 0
          : Boolean(extractValue(rawValue));
        replacements[`{{##${fieldName}_attached##}}`] = {
          value: hasAttachment ? 1 : 0,
          type: 'number'
        };
      }

      replacements[formatString] = { value, type: field.type || 'string' };
    });
  }
  
  // JSON 객체로 파싱 후 재귀적으로 치환
  try {
    const workflowObj = JSON.parse(workflowTemplate);
    const replacedObj = replaceInObject(workflowObj, replacements, seedValue);

    // 조건부 입력 생략 (#771) — 치환이 끝난 뒤에 적용해야 조건식이 값으로 평가된다.
    // fallback(문자열 치환) 경로에서는 JSON 구조가 없어 지원하지 않는다.
    const { workflow: prunedObj, omitted, bypassed, pruned } = applyOmitDirectives(replacedObj);
    if (omitted.length > 0) {
      console.log(`✂️ 조건부 입력 생략 (${val(omitted.length)}개): ${val(omitted.map((o) => `#${o.node}.${o.input}`).join(', '))}`);
    }
    if (bypassed && bypassed.length > 0) {
      console.log(`⏭️ 조건부 노드 우회 (${val(bypassed.length)}개): ${val(bypassed.map((b) => `#${b.node} ${b.classType}`).join(', '))}`);
    }
    if (pruned && pruned.length > 0) {
      console.log(`🧹 끊긴 상류 노드 제거 (${val(pruned.length)}개): ${val(pruned.map((p) => `#${p.node} ${p.classType}`).join(', '))}`);
    }

    return {
      workflowJson: prunedObj,
      actualSeed: seedValue
    };
  } catch (error) {
    logError(`Error parsing workflow template as JSON:`, error);
    // fallback: 기존 문자열 치환 방식
    try {
      const fallbackResult = fallbackStringReplacement(workflowTemplate, replacements);
      return {
        workflowJson: fallbackResult,
        actualSeed: seedValue
      };
    } catch (fallbackError) {
      // 치환된 워크플로우 문자열을 에러에 포함
      fallbackError.actualSeed = seedValue;
      throw fallbackError;
    }
  }
};

// JSON 객체 내에서 재귀적으로 값을 치환하는 함수
const replaceInObject = (obj, replacements, seedValue = null) => {
  if (typeof obj === 'string') {
    // 문자열이 완전히 플레이스홀더인 경우 — raw value 반환.
    // 이미 JSON.parse 된 object 의 string field 이므로 backslash 등은 literal 로 들어가야 함;
    // 직렬화는 axios / JSON.stringify 에서 자동 escape.
    const replacement = replacements[obj];
    if (replacement) {
      return replacement.value;
    }

    // 부분 문자열 치환 — 마찬가지로 raw value 사용. escapeForJsonString 적용 시 axios 의 JSON.stringify 가
    // 다시 escape 하여 double-escape 됨 (Windows 경로 `IXL\nova...` 가 ComfyUI 에 `IXL\\nova...` 로 전달).
    let result = obj;
    Object.keys(replacements).forEach(key => {
      if (result.includes(key)) {
        const value = replacements[key].value;
        // String.replace 의 $ 패턴 충돌 방지 위해 replacement 함수 형태 사용 (raw literal substitute)
        result = result.replace(
          new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'),
          () => String(value)
        );
      }
    });
    return result;
  } else if (Array.isArray(obj)) {
    return obj.map(item => replaceInObject(item, replacements, seedValue));
  } else if (obj && typeof obj === 'object') {
    const result = {};
    Object.keys(obj).forEach(key => {
      // seed 키를 발견하면 자동으로 생성된 seedValue로 치환
      if (key === 'seed' && seedValue !== null && typeof obj[key] === 'number') {
        console.log(`🎲 Auto-replacing hardcoded seed ${val(obj[key])} with generated seed ${val(seedValue)}`);
        result[key] = seedValue;
      } else {
        result[key] = replaceInObject(obj[key], replacements, seedValue);
      }
    });
    return result;
  }
  return obj;
};

// 기존 문자열 치환 방식 (fallback) - 역슬래시 자동 이스케이핑 적용
const fallbackStringReplacement = (workflowTemplate, replacements) => {
  let workflowString = workflowTemplate;

  Object.keys(replacements).forEach(key => {
    const { value } = replacements[key];
    // JSON 문자열에서 안전하게 사용할 수 있도록 값을 이스케이핑
    const escapedValue = escapeForJsonString(value);
    workflowString = workflowString.replace(new RegExp(key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'), escapedValue);

    if (value !== escapedValue) {
      console.log(`🔧 Auto-escaped backslashes in value: ${logFields({ key, length: String(value).length, escapedLength: escapedValue.length })}`);
    }
  });

  try {
    return JSON.parse(workflowString);
  } catch (parseError) {
    // JSON.parse 의 문구에는 읽던 원문(프롬프트가 든 워크플로)의 조각이 들어간다 — 위치만 남긴다
    const place = jsonErrorPlace(parseError);
    const error = new Error(`Workflow JSON parse failed${place ? ` (${place})` : ''}`);
    error.resolvedWorkflowString = workflowString;
    throw error;
  }
};

const getExtensionFromMimeType = (mimeType) => {
  const mimeToExt = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg', // GPT Image 2.6 SVG 출력 (#1132)
    'image/bmp': 'bmp',
    'image/tiff': 'tiff',
    'image/apng': 'apng',
    'video/mp4': 'mp4',
    'video/webm': 'webm',
    'video/quicktime': 'mov',
    'video/x-msvideo': 'avi',
    'video/x-matroska': 'mkv',
    // 오디오 (#805) — SaveAudioAdvanced 는 flac / mp3 / opus 를 낸다
    'audio/flac': 'flac',
    'audio/wav': 'wav',
    'audio/mpeg': 'mp3',
    'audio/ogg': 'ogg',
    'audio/opus': 'opus',
    'audio/mp4': 'm4a',
    'audio/aac': 'aac'
  };
  // 모르는 MIME 은 null 을 돌려준다 — 호출부가 원본 파일명 확장자로 넘어갈 수 있도록.
  // 예전에는 'bin' 을 돌려줬는데, truthy 라서 호출부의 `||` 폴백이 죽어 있었다 (#805 에서 발견).
  return mimeToExt[mimeType] || null;
};

const saveGeneratedMedia = async (jobId, mediaItems, inputData, mediaType, workboard = null) => {
  const typeLabel = { video: 'videos', audio: 'audios' }[mediaType] || 'images';
  console.log(`🖼️ Starting to save ${val(mediaItems?.length || 0)} generated ${val(typeLabel)} for job ${val(jobId)}`);
  console.log(`📊 Media items: ${val(Array.isArray(mediaItems) ? mediaItems.length : 0)}`);
  console.log(`📋 Input data for saving: keys=${val(Object.keys(inputData || {}).join(','))}`);
  
  if (!mediaItems || mediaItems.length === 0) {
    console.warn(`⚠️ No ${val(typeLabel)} received from ComfyUI to save!`);
    return [];
  }
  
  const savedItems = [];
  const subDir = GENERATED_MEDIA_DIRS[mediaType] || GENERATED_MEDIA_DIRS.image;

  // 결과물에 다는 태그는 쓰기 직전에 작업 주인 기준으로 다시 푼다 (#1428) — 대기열에서 기다리는 사이 태그가 지워지거나
  // 프로젝트 공유가 풀렸을 수 있다. 풀지 못하면 태그 없이 저장한다 (결과물을 잃지 않는다)
  let mediaTags = [];
  try {
    mediaTags = await usableTagIdsForUserId(inputData.userId, inputData.tags, 'job result');
  } catch (tagError) {
    console.error(`결과물 태그를 풀지 못해 태그 없이 저장한다: ${errorMessage(tagError)}`);
  }
  
  for (let i = 0; i < mediaItems.length; i++) {
    try {
      const itemData = mediaItems[i];
      console.log(`🔍 Processing ${val(mediaType)} ${val(i+1)}: ${logFields({
        hasBuffer: !!itemData.buffer,
        bufferSize: itemData.buffer?.length || 0,
        filename: itemData.filename,
        mimeType: itemData.mimeType,
        mediaType: itemData.mediaType,
        itemDataKeys: Object.keys(itemData).join(',')
      })}`);
      
      if (!itemData.buffer) {
        console.error(`❌ ${val(mediaType)} ${val(i+1)} has no buffer data!`);
        continue;
      }
      
      const ext = getExtensionFromMimeType(itemData.mimeType) || itemData.filename?.split('.').pop()
        || ({ video: 'mp4', audio: 'flac' }[mediaType] || 'png');
      // 작업을 여러 개 함께 처리하므로 시각 · 순번만으로는 이름이 겹칠 수 있다. 겹치면 두 결과가 한 파일을
      // 나눠 갖고, 하나를 지울 때 다른 하나의 파일도 사라진다 — 무작위 조각을 붙인다 (#1314)
      const filename = `generated_${Date.now()}_${i}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
      const targetDir = path.join(process.env.UPLOAD_PATH || './uploads', subDir);
      
      await fs.promises.mkdir(targetDir, { recursive: true });
      console.log(`📁 Directory ensured: ${val(targetDir)}`);
      
      const filePath = path.join(targetDir, filename);
      
      console.log(`💾 Saving ${val(mediaType)} ${val(i+1)}/${val(mediaItems.length)} to ${val(filePath)}`);
      await fs.promises.writeFile(filePath, itemData.buffer);
      console.log(`✅ Successfully wrote file to disk: ${val(filePath)}`);
      
      let metadata = {
        format: ext
      };
      
      if (mediaType === 'image' || itemData.mediaType === 'animated') {
        try {
          const sharpImage = sharp(itemData.buffer);
          const sharpMeta = await sharpImage.metadata();
          metadata = {
            width: sharpMeta.width,
            height: sharpMeta.height,
            format: sharpMeta.format || ext
          };
          console.log(`${val(mediaType)} ${val(i+1)} metadata: ${val(metadata.width)}x${val(metadata.height)} ${val(metadata.format)}`);
        } catch (metadataError) {
          console.warn(`Failed to extract metadata for ${val(mediaType)} ${val(i+1)}: ${errorMessage(metadataError)}`);
          if (itemData.width && itemData.height) {
            metadata.width = itemData.width;
            metadata.height = itemData.height;
          }
        }
      } else {
        if (itemData.width && itemData.height) {
          metadata.width = itemData.width;
          metadata.height = itemData.height;
        }
      }
      
      // 동영상 첫 프레임 썸네일 생성 (#672, best-effort — 실패해도 동영상 저장은 계속)
      // 오디오 메타데이터 (#805) — 업로드 경로(#772)와 같은 ffprobe 헬퍼를 쓴다
      if (mediaType === 'audio') {
        try {
          const { probeAudioMetadata } = require('../utils/audioUpload');
          metadata = await probeAudioMetadata(filePath);
          console.log(`audio ${val(i + 1)} metadata: ${logFields({ duration: metadata?.duration, format: metadata?.format, sampleRate: metadata?.sampleRate, channels: metadata?.channels })}`);
        } catch (audioMetaError) {
          console.warn(`Failed to extract audio metadata for ${val(i + 1)}: ${errorMessage(audioMetaError)}`);
        }
      }

      // 비디오 메타데이터 (#859) — 업로드 경로(#753)와 같은 ffprobe 헬퍼.
      // hasAudio 를 저장해야 생성물을 참조로 재활용할 때 "소리도 참조" 가드가 probe 없이 판정한다.
      if (mediaType === 'video') {
        try {
          const { probeVideoMetadata } = require('../utils/videoUpload');
          const probed = await probeVideoMetadata(filePath);
          metadata = { ...metadata, ...probed };
          console.log(`video ${val(i + 1)} metadata: ${logFields({ duration: metadata?.duration, width: metadata?.width, height: metadata?.height, frameRate: metadata?.frameRate, hasAudio: metadata?.hasAudio })}`);
        } catch (videoMetaError) {
          console.warn(`Failed to extract video metadata for ${val(i + 1)}: ${errorMessage(videoMetaError)}`);
        }
      }

      let thumbnailUrl = null;
      if (mediaType === 'video') {
        try {
          const { generateVideoThumbnail, thumbnailPathFor } = require('../utils/videoThumbnail');
          const thumbPath = thumbnailPathFor(filePath);
          await generateVideoThumbnail(filePath, thumbPath);
          thumbnailUrl = `/uploads/${subDir}/${path.basename(thumbPath)}`;
          console.log(`🖼️ 동영상 썸네일 생성: ${val(thumbnailUrl)}`);
        } catch (thumbErr) {
          console.warn(`동영상 썸네일 생성 실패 (프리뷰는 <video> 첫 프레임으로 fallback): ${errorMessage(thumbErr)}`);
        }
      }

      const generatedData = {
        filename,
        originalName: itemData.filename || filename,
        mimeType: itemData.mimeType || ({ video: 'video/mp4', audio: 'audio/flac' }[mediaType] || 'image/png'),
        size: itemData.buffer.length,
        path: filePath,
        url: `/uploads/${subDir}/${filename}`,
        ...(thumbnailUrl ? { thumbnailUrl } : {}),
        userId: inputData.userId,
        jobId,
        orderIndex: i,
        metadata,
        tags: mediaTags,
        generationParams: {
          prompt: getFieldValueByRole(workboard, inputData, FIELD_ROLES.PROMPT),
          negativePrompt: getNegativePromptValue(workboard, inputData),
          model: getModelValue(workboard, inputData),
          seed: getFieldValueByRole(workboard, inputData, FIELD_ROLES.SEED),
          imageSize: getFieldValueByRole(workboard, inputData, FIELD_ROLES.IMAGE_SIZE),
          stylePreset: getFieldValueByRole(workboard, inputData, FIELD_ROLES.STYLE_PRESET),
          upscaleMethod: getFieldValueByRole(workboard, inputData, FIELD_ROLES.UPSCALE_METHOD),
          referenceImageMethod: getFieldValueByRole(workboard, inputData, FIELD_ROLES.REFERENCE_IMAGE_METHOD),
          additionalParams: inputData.additionalParams
        }
      };
      
      console.log(`💾 Creating Generated${val(mediaType === 'video' ? 'Video' : 'Image')}: ${logFields({ filename: generatedData?.filename, size: generatedData?.size, jobId: generatedData?.jobId })}`);
      
      let savedItem;
      if (mediaType === 'video') {
        savedItem = new GeneratedVideo(generatedData);
      } else if (mediaType === 'audio') {
        savedItem = new GeneratedAudio(generatedData);
      } else {
        savedItem = new GeneratedImage(generatedData);
      }
      
      console.log(`📝 Saving to database...`);
      await savedItem.save();
      
      savedItems.push(savedItem._id);
      console.log(`✅ Successfully saved ${val(mediaType)} ${val(savedItem._id)} to database`);
    } catch (error) {
      logError(`Error saving ${val(mediaType)} ${val(i+1)}:`, error);
    }
  }
  
  // 태그 usageCount 증가 (미디어가 실제로 저장된 경우에만)
  if (savedItems.length > 0 && mediaTags.length > 0) {
    try {
      await incrementTagCounts(mediaTags, savedItems.length);
      console.log(`📊 Incremented usageCount by ${val(savedItems.length)} for ${val(mediaTags.length)} tags`);
    } catch (tagError) {
      console.error(`Failed to update tag usage counts: ${errorMessage(tagError)}`);
    }
  }

  console.log(`Completed saving ${val(savedItems.length)} ${val(typeLabel)} for job ${val(jobId)}`);
  return savedItems;
};

// 워커 이벤트(시작 · 완료 · 실패)가 작업 상태를 쓴다. DB 의 지금 상태가 허용할 때만 바뀐다 (#1328) —
// 취소된 작업을 failed 로 덮거나, 끝난 작업을 처리 중으로 되돌리지 않는다.
// onRefused(지금 상태 | null): 전이가 거절됐고 **지금 상태를 확인했을 때만** 부른다 (null = 기록이 지워짐).
// 확인하지 못했으면(조회 오류) 부르지 않는다 — 모르는 채로 뒷정리를 하지 않는다.
const updateJobStatus = async (jobId, status, data = {}, { onRefused } = {}) => {
  try {
    const updated = await ImageGenerationJob.transitionStatus(jobId, status, data);
    if (!updated) {
      const current = await ImageGenerationJob.findById(jobId).select('status').lean();
      console.log(`↩️  Job ${val(jobId)} 상태를 ${val(status)} 로 바꾸지 않았다 — 지금 상태: ${val(current ? current.status : '기록 없음(지워짐)')}`);
      if (onRefused) await onRefused(current ? current.status : null);
    }
    return updated;
  } catch (error) {
    logError(`Error updating job status for ${val(jobId)}:`, error);
    return null;
  }
};

// 진행률도 조건부 갱신 하나로 쓴다 (#1328): 끝난 작업의 진행률을 늦게 온 기록이 바꾸지 않고, 뒤로 가지도 않는다
const updateJobProgress = async (jobId, progress) => {
  try {
    if (typeof progress !== 'number' || !Number.isFinite(progress) || progress < 0 || progress > 100) return;
    await ImageGenerationJob.updateOne(
      { _id: jobId, status: { $in: ['pending', 'processing'] }, $or: [{ progress: { $lt: progress } }, { progress: { $exists: false } }, { progress: null }] },
      { $set: { progress } }
    );
  } catch (error) {
    logError(`Error updating job progress for ${val(jobId)}:`, error);
  }
};

// marker — 작업이 속한 상위 실행 표시 ({ sequenceRunId }, #952). 일반 히스토리 제외에 쓰인다.
const addImageGenerationJob = async (userId, workboardId, inputData, marker = {}) => {
  try {
    // 대기열에 넣기 직전의 판정 (#1431) — 판이 있고 켜져 있으며, 연결된 서버가 있고 켜져 있어야 한다. 작업을 만드는 길이 여럿이라
    // (생성 · 재시도 · 파이프라인 · 작업 절차 · 채팅 도구) 모두가 지나는 이 자리에서 본다. 접근 그룹은 여기서 보지 않는다 — 넣는 쪽의 일이다.
    // 아래에서 작업에 적는 판의 식별자는 받은 값(workboardId)이 아니라 **여기서 읽은 문서의 `_id`** 다 — 판정한 판과 적히는 판이 같다
    const { workboard, block } = await loadWorkboardForQueue(workboardId);
    if (block) throw new Error(describeBlock(block));

    // 없어진 입력 (#1422, v5) 에 값이 실린 입력은 어느 길로 왔든 받지 않는다 — 작업 기록을 만들기 전, 첨부를 확인하기 전에 본다.
    // 길마다 먼저 보고 오지만(생성 요청 · 재시도 · 단계) 모두가 지나는 이 자리에서 한 번 더 본다: 새 길이 그 칸에 값을 실어 와도 여기서 멈춘다
    if (carriesRetiredReferenceInput(inputData)) throw new RetiredInputError();

    // 첨부를 쓸 수 있는 소유자 (#1422). 작업을 만드는 길이 여럿이라(생성 · 재시도 · 파이프라인 · 작업 절차 · 채팅 도구) 각자 확인하고 오지만,
    // 모두가 지나는 이 자리에서 **작업으로 만들 그 입력으로** 한 번 더 확인한다 — 확인을 빠뜨린 길이 생겨도 허용 범위 밖의 미디어가 실행되지 않는다.
    // 호출하는 쪽이 범위를 정해 주지 않으면 작업 주인 한 사람이다. 가리지 않는 범위('any' — 관리자가 넣는 작업)면 이 확인을 하지 않는다
    const attachmentOwners = resolveAttachmentOwners(marker.attachmentOwnerIds, userId);
    if (attachmentOwners !== ANY_OWNER) {
      const unusable = await findUnusableAttachments({ workboard, inputData, ownerIds: attachmentOwners, label: 'enqueue' });
      if (unusable.length > 0) throw new AttachmentRefusedError(unusable);
    }

    // 스키마로 바꿔 본 값과 견준다 (#1422). 작업 입력은 저장될 때 스키마에 맞춰 꼴이 바뀌고, 워커 · 재시도 · 계속하기는 그 저장된 값을 읽는다.
    // 꼴마다 규칙을 두지 않고, 받은 값과 실제 스키마로 바꿔 본 값에서 읽히는 첨부가 다르면 받지 않는다 — 스키마가 꼴을 바꾸는 입력
    // (저장되지 않는 최상위 칸에 적힌 첨부)을 걸러 내는 문이다. 견주는 것은 그 두 값이다: 아래에서 태그 칸을 덮어 저장하고 저장 형식을 지나
    // 다시 읽어 온 문서는 여기서 만들지 않는다 (attachmentOwnership.findStoredAttachmentMismatch). 소유가 아니라 꼴의 문제라 관리자가 넣는 작업도 같다
    const storedInputData = require('./historyService').storedFormOf(ImageGenerationJob, { userId, workboardId: workboard._id, inputData }).inputData;
    const mismatched = findStoredAttachmentMismatch({ workboard, inputData, storedInputData, label: 'enqueue-shape' });
    if (mismatched.length > 0) throw new AttachmentRefusedError(mismatched);

    // 달 수 있는 태그만 싣는다 (#1428) — 작업 주인 기준이다 (재시도는 누가 누르든 주인). 작업 문서에 이 값을 쓰고,
    // 결과물을 저장할 때 한 번 더 푼다. 받은 입력(inputData)은 고치지 않는다 — 위의 첨부 확인이 받은 값 그대로를 본다
    const usableTags = await usableTagIdsForUserId(userId, inputData.tags, 'enqueue');
    
    // 대기열 항목의 id 를 작업 id 로 정해 **등록 전에** 적어 둔다 (#1333).
    // 등록한 뒤에 받아 적으면, 그 사이 워커가 가져간 작업을 "대기열 번호 없는 대기 작업"으로 보고 지울 수 있다
    const jobId = new mongoose.Types.ObjectId();
    // 히스토리 줄을 먼저 쓰고 작업을 저장한다 (#1348). 종류는 작업판의 출력 종류다
    const job = await require('./historyService').create(ImageGenerationJob, {
      _id: jobId,
      userId,
      workboardId: workboard._id,
      inputData,
      // 입력의 태그 칸만 풀어 낸 값으로 덮는다 (#1428)
      'inputData.tags': usableTags,
      // 워커가 읽을 판의 사본 — 워크플로 본문과, 그 밖의 것(입력 칸 정의 · 출력 종류 · 서버의 식별자)을 적은 실행 명세다 (#1422).
      // 허용 소유자도 명세에 적는다: 워커가 첨부 파일을 읽기 직전에 이 범위로 다시 확인한다. 입력(inputData)과 따로 둔다 — 입력은 사용자가 보낸 것이다
      workflowData: workboard.workflowData,
      runSpec: writeRunSpec(workboard, attachmentOwners),
      queueJobId: jobId.toString(),
      ...(marker.sequenceRunId ? { sequenceRunId: marker.sequenceRunId } : {})
    }, { outputFormat: workboard.outputFormat, workboardName: workboard.name });
    
    try {
    // 대기열에는 작업의 식별자만 싣는다 (#1422) — 실행할 것은 워커가 위에서 저장한 작업 문서에서 읽는다
    await imageGenerationQueue.add('generateImage', {
      jobId: job._id.toString()
    }, {
      priority: inputData.priority || 0,
      jobId: job.queueJobId
    });
    } catch (enqueueError) {
      // 작업 기록은 저장됐는데 대기열에 넣지 못했다. 그대로 두면 실행될 길 없는 "대기 중"으로 남는다 —
      // 실패로 바꾸고 원래 오류를 그대로 올린다 (#1338)
      try {
        await require('./jobReconcileService').markInterrupted(job._id, '작업을 대기열에 넣지 못했습니다. 다시 시도해 주세요');
      } catch (markError) {
        console.error(`⚠️ 대기열 등록 실패 뒤 작업 ${val(job._id)} 를 실패로 바꾸지 못했다: ${errorMessage(markError)}`);
      }
      throw enqueueError;
    }
    // 등록 뒤에 작업 문서를 다시 쓰지 않는다 — 워커가 벌써 가져가 processing 으로 바꿨을 수 있다 (#1328)
    await workboard.incrementUsage();
    
    return job;
  } catch (error) {
    logError(`Error adding image generation job:`, error);
    throw error;
  }
};

const getQueueStats = async () => {
  if (!imageGenerationQueue) {
    console.log('Queue not initialized, returning empty stats');
    return {
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0
    };
  }
  
  try {
    const [waiting, active, completed, failed, delayed] = await Promise.all([
      imageGenerationQueue.getWaiting(),
      imageGenerationQueue.getActive(),
      imageGenerationQueue.getCompleted(),
      imageGenerationQueue.getFailed(),
      imageGenerationQueue.getDelayed()
    ]);
    
    return {
      waiting: waiting.length,
      active: active.length,
      completed: completed.length,
      failed: failed.length,
      delayed: delayed.length
    };
  } catch (error) {
    logError(`Error getting queue stats:`, error);
    // Return empty stats instead of null to prevent frontend errors
    return {
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0
    };
  }
};

// 취소된 잡을 Bull 큐에서 제거 (#521)
// waiting/delayed/paused 면 실행 자체를 차단. active 면 worker 체크포인트가 처리.
// expectedJobId 를 주면 대기열 항목이 그 작업의 것일 때만 뺀다 (#1325).
// 복원 뒤에는 대기열 번호가 처음부터 다시 매겨져, 옛 작업 문서에 적힌 번호가 다른 사람의 새 작업을 가리킬 수 있다.
// 대기열에서 빼는 것은 **최선 시도**다. 작업을 멈추고 지워도 되는지는 작업 기록(DB)의 상태 전이가 정한다 —
// 대기열 상태로 판정하지 않는다 (#1333). 빼지 못해도 워커의 확인 지점이 취소 · 삭제된 작업을 멈춘다.
const cancelQueueJob = async (queueJobId, { expectedJobId } = {}) => {
  if (!imageGenerationQueue || !queueJobId) {
    return { removed: false, state: null };
  }
  try {
    const queueJob = await imageGenerationQueue.getJob(queueJobId);
    if (!queueJob) {
      return { removed: false, state: null };
    }
    if (expectedJobId && String(queueJob.data?.jobId) !== String(expectedJobId)) {
      console.warn(`⚠️ Queue job ${val(queueJobId)} 는 다른 작업(${val(queueJob.data?.jobId)})의 것 — 빼지 않는다 (요청 작업 ${val(expectedJobId)})`);
      return { removed: false, state: 'mismatch' };
    }
    const state = await queueJob.getState();
    if (['waiting', 'delayed', 'paused'].includes(state)) {
      await queueJob.remove();
      console.log(`🚫 Queue job ${val(queueJobId)} removed (state: ${val(state)})`);
      return { removed: true, state };
    }
    return { removed: false, state };
  } catch (error) {
    console.error(`Error removing queue job ${val(queueJobId)}: ${errorMessage(error)}`);
    return { removed: false, state: 'error' };
  }
};

// 대기열 항목의 상태만 본다 — 빼지 않는다 (#1338).
// 돌려주는 값: Bull 의 상태 | null(대기열에 없다 · 그 번호가 다른 작업의 것이다) | 'error'(확인하지 못했다)
const inspectQueueJob = async (queueJobId, { expectedJobId } = {}) => {
  if (!imageGenerationQueue) return 'error';
  if (!queueJobId) return null;
  try {
    const queueJob = await imageGenerationQueue.getJob(queueJobId);
    if (!queueJob) return null;
    if (expectedJobId && String(queueJob.data?.jobId) !== String(expectedJobId)) return null;
    return await queueJob.getState();
  } catch (error) {
    console.error(`Error inspecting queue job ${val(queueJobId)}: ${errorMessage(error)}`);
    return 'error';
  }
};

// 하다 만 작업의 대기열 항목을 치운다 — 다시 넘겨지지 않게 (#1338). 그 번호가 이 작업의 것일 때만.
// 못 치워도 괜찮다: 워커가 작업 기록을 보고 시작하지 않는다.
const discardQueueJob = async (queueJobId, { expectedJobId } = {}) => {
  if (!imageGenerationQueue || !queueJobId) return false;
  try {
    const queueJob = await imageGenerationQueue.getJob(queueJobId);
    if (!queueJob) return false;
    if (expectedJobId && String(queueJob.data?.jobId) !== String(expectedJobId)) return false;
    await queueJob.remove();
    return true;
  } catch (error) {
    console.warn(`⚠️ Queue job ${val(queueJobId)} 를 치우지 못했다: ${errorMessage(error)}`);
    return false;
  }
};

// 종료 시 큐 정리 — active 잡 완료를 기다리지 않음 (잡이 매우 길 수 있어 빠른 종료 우선, #523)
const closeQueues = async () => {
  if (!imageGenerationQueue) return;
  await imageGenerationQueue.close(true);
  console.log('🛑 Image generation queue closed');
};

// 복원 완료 후 큐 전체 비우기 (#650) — 복원 중 전면 차단(backupLock)이라 in-flight 없음.
// 옛 작업/이력이 복원된 새 DB 의 _id 와 안 맞으므로 정리. best-effort.
const clearImageGenerationQueue = async () => {
  if (!imageGenerationQueue) return { cleared: false, reason: 'not-initialized' };
  try {
    await imageGenerationQueue.obliterate({ force: true });
    console.log('🧹 image generation 큐 정리 완료 (복원 후)');
    return { cleared: true };
  } catch (error) {
    console.error(`image generation 큐 정리 실패: ${errorMessage(error)}`);
    return { cleared: false, error: error.message };
  }
};

module.exports = {
  initializeQueues,
  SERVICE_MAP, // capability coverage 테스트용 (#745)
  injectInputsIntoWorkflow, // _attached 플래그 치환 테스트용 (#758)
  addImageGenerationJob,
  getQueueStats,
  cancelQueueJob,
  inspectQueueJob,
  discardQueueJob,
  abortActiveJob,
  claimStart, // 테스트용 (#1333)
  processImageGeneration, // 테스트용 (#1333)
  // 테스트용 (#1422) — 워커가 첨부 파일을 읽는 자리. 허용된 소유자의 미디어만 읽는지 본다
  attachmentReaders: { loadImageInputs, uploadImageFieldsToComfyUI, uploadVideoFieldsToComfyUI, uploadAudioFieldsToComfyUI },
  saveGeneratedMedia, // 테스트용 (#1428) — 결과물에 다는 태그를 쓰기 직전에 다시 푸는지 본다
  closeQueues,
  clearImageGenerationQueue,
  imageGenerationQueue
};
