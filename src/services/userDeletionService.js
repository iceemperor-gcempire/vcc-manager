/**
 * User 삭제 + 개인 콘텐츠 cascade 정리 (#660).
 *
 * 사용자 본인 삭제(routes/users.js DELETE /account)와 관리자 삭제(routes/admin.js
 * DELETE /users/:id)가 각자 삭제 목록을 하드코딩하다 drift 가 생겨, 나중에 추가된
 * 영상/대화/텍스트/업로드텍스트/파이프라인실행이 누락돼 orphan 이 남았다. 단일 헬퍼로 통합.
 *
 * 정책:
 * - User 삭제 시 개인 소유 콘텐츠(userId 기준)는 무조건 전체 삭제 (preferences 미반영).
 * - 구조 리소스(Project/Workboard/Pipeline/Sequence/SequenceDoc/Tag/Server/Group — createdBy)는
 *   소유권 이전 정책이 별개라 여기 포함하지 않음. 작업 절차는 소유자가 없어 이전도 필요 없다 (#952).
 * - 새 "개인 콘텐츠" 모델 추가 시 USER_CONTENT_MODELS 에 반드시 추가
 *   (userDeletionService.test.js 의 modelName 대조 테스트가 누락을 잡아준다).
 */
const User = require('../models/User');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedText = require('../models/GeneratedText');
const UploadedImage = require('../models/UploadedImage');
const UploadedVideo = require('../models/UploadedVideo');
const UploadedAudio = require('../models/UploadedAudio');
const GeneratedAudio = require('../models/GeneratedAudio');
const UploadedText = require('../models/UploadedText');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const ApiKey = require('../models/ApiKey');
const HistoryEntry = require('../models/HistoryEntry');
const { deleteMediaFilesFor } = require('./mediaFileCleanup');
const { cancelActiveJobsOf } = require('./jobDeletionService');
const Project = require('../models/Project');
const { errorMessage, val } = require('../utils/logError');

// userId 로 소유자를 참조하는 개인 콘텐츠/작업 모델 — User 삭제 시 함께 제거.
const USER_CONTENT_MODELS = [
  ImageGenerationJob,
  ConversationJob,
  GeneratedImage,
  GeneratedVideo,
  GeneratedAudio,
  GeneratedText,
  UploadedImage,
  UploadedVideo,
  UploadedAudio,
  UploadedText,
  PipelineRun,
  SequenceRun,
  HistoryEntry,
  ApiKey,
];

/**
 * 사용자와 그 개인 콘텐츠를 모두 삭제.
 *
 * 순서: **진행 중인 작업 취소 → 디스크 파일 → 콘텐츠 문서 → User 문서.**
 * 파일을 먼저 지우는 이유는 문서가 사라지면 경로를 알 수 없어 영구 고아가 되기 때문이다 (#806).
 * 예전에는 `deleteMany` 만 호출해 문서만 지웠고, 계정을 삭제해도 그 사람이 만든
 * 이미지·영상·오디오가 디스크에 그대로 남았다 — 용량 누적이자 탈퇴 처리의 불완전함이었다.
 *
 * @returns {Promise<{ filesNotDeleted: number }>} 지우지 못해 디스크에 남은 미디어 파일의 수
 */
async function deleteUserAndContent(userId) {
  // 공용(서버 범위) 프로젝트 소유자는 지울 수 없다 (#924) — 파이프라인·문서가 그 계정 소유라
  // 같이 사라진다. 소유권 이전 뒤에 다시 시도해야 한다. 어떤 프로젝트 때문인지 이름을 남긴다.
  const serverProjects = await Project.find({ userId, scope: 'server' }).select('name').lean();
  if (serverProjects.length > 0) {
    const err = new Error(`공용 프로젝트 소유자라 삭제할 수 없습니다 — 먼저 소유권을 이전하세요: ${serverProjects.map((p) => p.name).join(', ')}`);
    err.status = 409;
    err.code = 'SERVER_PROJECT_OWNER';
    throw err;
  }
  // 진행 중인 작업을 먼저 멈춘다 (#1316). 기록만 지우면 생성은 끝까지 돌고 — ComfyUI 는 계속 돌고
  // 유료 API 는 과금된다 — 결과는 저장 직전에야 버려진다. 취소가 실패한 것이 있어도 삭제는 계속한다
  // (워커의 저장 전 확인이 지워진 작업의 결과를 버린다)
  await cancelActiveJobsOf(userId);
  // 지우지 못한 파일이 있어도 삭제는 계속한다 (mediaFileCleanup 의 순서 설명) — 그 수를 로그와 돌려주는 값에 남긴다 (#1460)
  const files = await deleteMediaFilesFor({ userId });
  const filesNotDeleted = files?.failed || 0;
  if (filesNotDeleted > 0) {
    console.error(`⚠️ 계정 삭제 (사용자 ${val(userId)}): 미디어 파일 ${val(filesNotDeleted)}개를 지우지 못했다 — 문서를 지우면 디스크에 문서 없이 남는다`);
  }
  // 히스토리 줄은 원본을 다 지운 뒤에 지운다 (#1348). 함께 지우면, 원본 삭제가 하나라도 실패해 계정이 남을 때
  // 살아 있는 원본의 줄만 사라진다
  await Promise.all(USER_CONTENT_MODELS.filter((Model) => Model !== HistoryEntry).map((Model) => Model.deleteMany({ userId })));
  await HistoryEntry.deleteMany({ userId });
  await User.findByIdAndDelete(userId);

  // 지우는 사이에 새로 들어온 작업을 한 번 더 훑는다 (#1316). 계정이 사라진 뒤에는 새 요청이 인증에서 막히므로
  // 여기서 남는 것은 "지우기 시작한 뒤, 계정이 사라지기 전에" 등록된 것뿐이다. 여기서 실패해도 계정 삭제는 끝난 것이다
  try {
    const late = await cancelActiveJobsOf(userId);
    const historyService = require('./historyService');
    const lateJobIds = await historyService.idsOf(ImageGenerationJob, { userId });
    const swept = await ImageGenerationJob.deleteMany({ userId });
    // 방금 지운 작업의 줄만 거둔다 — 주인의 줄을 통째로 지우면, 그 사이 들어와 남은 다른 원본의 줄까지 사라진다
    await historyService.forget('ImageGenerationJob', lateJobIds);
    if (late.found || swept.deletedCount) {
      console.log(`🧹 계정 삭제 중에 들어온 작업: 취소 ${val(late.cancelled)} · 기록 삭제 ${val(swept.deletedCount || 0)}`);
    }
  } catch (error) {
    console.error(`⚠️ 계정 삭제 뒤 남은 작업 정리 실패 (사용자 ${val(userId)}): ${errorMessage(error)}`);
  }
  return { filesNotDeleted };
}

module.exports = { deleteUserAndContent, USER_CONTENT_MODELS };
