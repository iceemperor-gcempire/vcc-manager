const { GenerationInputError } = require('./generationGuard');
// 생성 요청의 검증과 작업 등록 (#1269).
//
// `POST /api/jobs/generate` 핸들러 안에 있던 것을 그대로 옮겼다. 생성 작업을 만드는 경로가
// 라우트 말고도 생기므로(채팅 도구 #1267), 검증을 한 곳에 둔다 — 큐 함수(addImageGenerationJob)를
// 직접 부르는 경로도 입구에서 저장될 값과 판을 다시 검사한다.
//
// 검증에 걸리면 GenerationRequestError(status, message) 를 던진다. 호출자가 상태 코드와 문구를
// 그대로 돌려준다. 그 밖의 오류는 그대로 올라간다 (라우트는 예전처럼 400 으로 답한다).

const Project = require('../models/Project');
const { buildProjectAccessFilter } = require('../middleware/auth');
const { isPromptOptional } = require('../utils/workflowDirectives');
const { loadWorkboard, refusalOf } = require('./workboardUse');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { addImageGenerationJob } = require('./queueService');
const { reverseUploadUrls } = require('../utils/signedUrl');
const { jobValuesOf, activeParamsOf } = require('./jobFieldValues');
const { findSilentVideoViolation } = require('./videoAudioGuard');
const { findOrientationViolation } = require('./imageOrientationGuard');
const { findModelFolderViolation } = require('./modelFolderGuard');
const { findLoraFolderViolation, findLoraFieldViolation } = require('./loraFolderGuard');
const { findFieldValueViolation } = require('./fieldValueGuard');
const {
  ANY_OWNER, attachmentIdsOf, findUnusableAttachments, describeUnusableAttachments, AttachmentRefusedError,
  carriesRetiredReferenceInput, RETIRED_REFERENCE_INPUT_GUIDE,
} = require('./attachmentOwnership');
const { logFields, val, errorMessage } = require('../utils/logError');
const { TagShapeError, TAG_SHAPE_MESSAGE } = require('./tagAccess');

// 첨부 거절 문구의 뒷부분 — 확인하는 자리가 둘(아래 확인 · 대기열에 넣는 자리)이라 한 곳에 둔다
const OWN_MEDIA_ONLY = '내가 올리거나 만든 미디어만 첨부할 수 있습니다';

// 실행할 수 없는 판일 때의 답 — 이 길이 예전부터 쓰던 문구다. 나머지는 판정 파일의 기본값을 쓴다
const RUN_REFUSALS = { missing: { message: 'Workboard not found' } };

class GenerationRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'GenerationRequestError';
    this.status = status;
  }
}

/**
 * 생성 요청을 검증하고 작업을 등록한다.
 *
 * @param {Object} args
 * @param {Object} args.user 요청자 (권한·첨부 소유 판정의 기준)
 * @param {Object} args.body `POST /api/jobs/generate` 의 요청 본문과 같은 꼴
 * @param {Object} [args.marker] 작업 문서에 함께 적을 표시 — 요청 본문에서 받지 않는다 (호출자가 정한다). 채팅 도구의 { conversationId }
 * @returns {Promise<Object>} 등록된 작업 문서
 * @throws {GenerationRequestError} 검증 실패 (status 400/403/404)
 */
async function submitGenerationRequest({ user, body, marker }) {
  const {
    workboardId,
    projectId,
    prompt: rawPrompt,
    negativePrompt,
    referenceImageMethod,
    stylePreset,
    upscaleMethod,
    additionalParams,
    aiModel: topLevelModel,
    imageSize: topLevelSize,
    seed,
    randomSeed,
    tags
  } = body;

  if (!workboardId) {
    throw new GenerationRequestError(400, 'Missing required fields: workboardId, prompt');
  }
  // 프롬프트 · 부정 프롬프트는 글이다 (#1460) — 목록 · 객체 · 수로 온 값은 받지 않는다 (비워 보낸 것은 아래에서 따로 본다)
  for (const [label, value] of [['프롬프트', rawPrompt], ['부정 프롬프트', negativePrompt]]) {
    if (value !== undefined && value !== null && typeof value !== 'string') {
      throw new GenerationRequestError(400, `${label}는 글이어야 합니다.`);
    }
  }

  // 실행할 수 있는 판인가 (#198 · #1431) — 있는가 · 접근 그룹 · 판의 활성 · 서버의 활성. 아래 검사들은 판정을 통과한 판만 읽는다.
  // 이 뒤로 판의 식별자는 요청이 보낸 값(workboardId)이 아니라 판정이 돌려준 문서의 것(wb._id)을 쓴다
  const { workboard: wb, block } = await loadWorkboard(user, workboardId, 'run');
  if (block) {
    const { status, message } = refusalOf(block, RUN_REFUSALS);
    throw new GenerationRequestError(status, message);
  }

  // 프롬프트는 필수 — 워크플로가 프롬프트를 쓰지 않는 ComfyUI 판만 비워도 된다 (#1035)
  if (!rawPrompt && !isPromptOptional(wb)) {
    throw new GenerationRequestError(400, 'Missing required fields: workboardId, prompt');
  }
  const prompt = rawPrompt || '';

  // 텍스트 작업판은 작업 큐에 처리기가 없다 — 작업을 만들어 비동기로 실패시키지 말고 바로 알린다 (#1015)
  if (wb.outputFormat === 'text') {
    throw new GenerationRequestError(400, '텍스트 작업판은 이 경로로 실행할 수 없습니다. POST /api/jobs/generate-prompt 를 쓰세요 (MCP 는 generate_text).');
  }

  // 없어진 입력 (#1422, v5) — 값이 실려 있으면 받지 않고 대신 쓸 자리를 알린다. **받은 본문 그대로**를 본다:
  // 아래에서 만드는 작업 입력에는 그 칸을 싣지 않으므로, 여기서 보지 않으면 값이 조용히 빠진 채 작업이 돈다.
  // 첨부 확인보다 먼저다 — 그 칸에 적힌 것이 누구의 미디어인지는 따지지 않는다
  if (carriesRetiredReferenceInput(body)) {
    throw new GenerationRequestError(400, RETIRED_REFERENCE_INPUT_GUIDE);
  }

  // 프로젝트를 명시한 요청은 태그 없이 조용히 실행하지 않는다. 태그의 최종 검사는 대기열 입구가 한다.
  const requestedTags = Array.isArray(tags) ? [...tags] : [];
  if (projectId !== undefined) {
    if (typeof projectId !== 'string' || !/^[a-f0-9]{24}$/i.test(projectId)) {
      throw new GenerationRequestError(400, '프로젝트 ID가 올바르지 않습니다.');
    }
    const project = await Project.findOne({ _id: projectId, ...buildProjectAccessFilter(user) }).select('tagId').lean();
    if (!project?.tagId) throw new GenerationRequestError(404, '사용할 수 있는 프로젝트를 찾지 못했습니다.');
    requestedTags.push(String(project.tagId));
  }

  // 작업으로 만들 입력 (#1422 · #1435) — 여기서 한 번 만든다. 본문에서 옮겨 싣는 것은 이 목록의 칸이 전부다 (본문 최상위의 다른 칸은
  // 실리지 않는다). 아래의 검사들(필수 첨부 · 소유 · 무음 영상 · 방향 · 모델 폴더 · LoRA · 칸 값)과 대기열에 넣는 자리가 **이 값 하나**를 읽는다 —
  // 요청 본문을 따로 읽는 검사를 두면 검사한 값과 실행되는 값이 어긋난다.
  // 첨부 주소는 서명을 떼고 /uploads 경로로 저장한다 (#966) — 응답에서 다시 서명하므로 만료가 남지 않는다
  const ap = activeParamsOf(wb, additionalParams || {});
  const received = reverseUploadUrls({
    prompt: prompt.trim(),
    // 빈 문자열은 "없음" 으로 보낸 것이라 그대로 둔다
    negativePrompt: (negativePrompt === undefined || negativePrompt === null) ? undefined : negativePrompt.trim(),
    aiModel: topLevelModel,
    imageSize: topLevelSize,
    referenceImageMethod,
    stylePreset,
    upscaleMethod,
    additionalParams: ap,
    seed,
    randomSeed,
    tags: requestedTags
  });
  // 칸마다 값 하나 (#1435) — 모델 · 크기 · 부정 프롬프트는 실행기가 쓸 그 값을 기록한다: 모델은 칸 값이 먼저이고 비었으면 `aiModel` (#1174),
  // 크기는 빠지면 판 기본값 (#1221), 부정 프롬프트는 안 보냈으면 판의 기본 부정 프롬프트 (#1262 — 계속하기가 그대로 이어받는다).
  // 워커는 저장된 이 입력을 같은 함수로 읽는다
  const sent = jobValuesOf(wb, received);
  const aiModel = sent.modelSent;
  const imageSize = sent.imageSize;
  const queued = { ...received, aiModel, imageSize, negativePrompt: sent.negativePrompt };

  // required 이미지/비디오/오디오 필드 검증 (#758, #772) — 프론트 rules 를 우회하는 API/MCP 경로 커버.
  // (일반 필드의 required 는 프론트 CustomFieldControl 이 강제 — 여기서는 첨부형만 본다)
  // "첨부했는가"는 값이 있는지가 아니라 id 가 나오는지로 본다 — 읽는 쪽(워커)이 쓰는 그 함수로 (#1422)
  for (const field of (wb.additionalInputFields || [])) {
    if (!sent.fieldEnabled(field) || !field.required || !ATTACHMENT_FIELD_TYPES.includes(field.type)) continue;
    if (attachmentIdsOf(queued, field).length === 0) {
      throw new GenerationRequestError(400, `필수 첨부가 누락되었습니다: ${field.label || field.name}`);
    }
  }

  // 이 요청이 첨부로 쓸 수 있는 미디어의 소유자 (#1422) — 아래 확인 · 첨부의 내용을 읽는 사전 검사 · 대기열에 넣는 자리가 **같은 값**을 쓴다.
  // 관리자만 가리지 않는다
  const attachmentOwners = user.isAdmin ? ANY_OWNER : [user._id];

  // 첨부 참조 검증 (#959) — 첨부 메타데이터를 읽는 아래 사전 검사들보다 먼저 한다
  if (attachmentOwners !== ANY_OWNER) {
    const unusable = await findUnusableAttachments({ workboard: wb, inputData: queued, ownerIds: attachmentOwners, label: 'generate' });
    if (unusable.length > 0) {
      throw new GenerationRequestError(400, `${describeUnusableAttachments(unusable)} — ${OWN_MEDIA_ONLY}`);
    }
  }

  // 무음 영상 + "소리도 참조" 차단 (#859) — 통과시키면 ComfyUI 에서 원인불명 실패가 된다
  const silentViolation = await findSilentVideoViolation(wb, queued, attachmentOwners);
  if (silentViolation) {
    throw new GenerationRequestError(400, silentViolation);
  }

  // 이미지·영상 방향 불일치 차단 (#862) — 늘리기 모드의 세로↔가로 조합은 시작 프레임을 뭉갠다
  const orientationViolation = await findOrientationViolation(wb, queued, attachmentOwners);
  if (orientationViolation) {
    throw new GenerationRequestError(400, orientationViolation);
  }

  console.log(`🔍 Extracted fields: ${logFields({
    workboardId: wb._id,
    promptLength: prompt?.length,
    aiModel,
    imageSize,
    seed,
    randomSeed,
    additionalParamsKeys: Object.keys(ap).join(',')
  })}`);

  // 베이스 모델 필드가 없는 유틸리티 작업판(픽셀 업스케일 등, #871)은 aiModel 없이 허용.
  // 필드가 있는데 값이 없는 경우만 사용자 실수로 본다.
  const hasBaseModelField = (wb.additionalInputFields || []).some((f) => f.type === 'baseModel');
  if (!aiModel && hasBaseModelField) {
    console.error('❌ aiModel 추출 실패 — workboard customField (type=baseModel) 또는 inputData 확인 필요');
    throw new GenerationRequestError(400, '베이스 모델이 지정되지 않았습니다. 작업판 \"입력 양식\" 에 베이스 모델 타입 필드가 있는지, 사용자 페이지에서 모델을 선택했는지 확인하세요.');
  }

  // 판의 모델 폴더 밖이면 막는다 (#1086) — API·MCP 는 모델 선택 목록을 거치지 않는다
  const folderViolation = findModelFolderViolation(wb, queued);
  if (folderViolation) {
    throw new GenerationRequestError(400, folderViolation);
  }
  // 판의 LoRA 폴더 밖 LoRA 태그(#1099)와 LoRA 선택 칸 값(#1157)도 막는다
  const loraViolation = await findLoraFolderViolation(wb, queued.prompt) || findLoraFieldViolation(wb, queued);
  if (loraViolation) {
    throw new GenerationRequestError(400, loraViolation);
  }

  // 선택지 밖 값 · 범위 밖 숫자를 막는다 (#1163) — API·MCP·채팅 도구는 화면의 선택 칸을 거치지 않는다
  const valueViolation = findFieldValueViolation(wb, queued);
  if (valueViolation) {
    throw new GenerationRequestError(400, valueViolation);
  }

  console.log(`📦 Prepared inputData for job creation: keys=${val(Object.keys(queued || {}).join(','))}`);

  // 호출자가 정한 표시(채팅 도구의 대화 연결)는 conversationId 만 옮긴다 (#1342) — 그 밖의 값, 특히 허용 소유자는 호출자가 정하지 못한다
  const chatLink = marker && marker.conversationId ? { conversationId: marker.conversationId } : {};
  // 허용 소유자도 함께 넘긴다 (#1422) — 대기열에 넣는 자리와 워커가 같은 범위로 다시 확인한다
  let job;
  try {
    job = await addImageGenerationJob(user._id, wb._id, queued, { ...chatLink, attachmentOwnerIds: attachmentOwners });
  } catch (error) {
    // 대기열에 넣는 자리의 첨부 거절도 검증 실패다 (위의 확인 뒤에 첨부가 지워진 경우 등) — 호출자(라우트 · 채팅 도구)가 검증 실패로 다루게 한다
    if (error instanceof GenerationInputError) throw new GenerationRequestError(400, errorMessage(error));
    if (error instanceof AttachmentRefusedError) {
      throw new GenerationRequestError(400, `${describeUnusableAttachments(error.unusable)} — ${OWN_MEDIA_ONLY}`);
    }
    // 태그 값의 꼴이 틀린 것도 검증 실패다 (#1428)
    if (error instanceof TagShapeError) throw new GenerationRequestError(400, TAG_SHAPE_MESSAGE);
    throw error;
  }

  console.log(`✅ Job created successfully: ${logFields({
    jobId: job._id,
    status: job.status,
    createdAt: job.createdAt
  })}`);

  return job;
}

module.exports = { submitGenerationRequest, GenerationRequestError };
