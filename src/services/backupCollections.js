/**
 * 백업 / 복원 대상 컬렉션 — 단일 소스 (#588)
 *
 * backupService 와 restoreService 가 각자 목록을 하드코딩하다 drift 가 생겨
 * (초기 이미지 중심 목록에 머물러 Project/세계관/파이프라인/대화 등 누락) 데이터 유실
 * 위험이 있었음. 이 모듈을 단일 소스로 사용한다.
 *
 * 순서: 복원 시 의존성(참조 대상) 우선으로 배치. 복원은 _id 보존 create 라 순서가
 *       참조 무결성에 결정적이진 않지만 가독성/안전 차원에서 정렬.
 *
 * 제외 대상:
 * - 운영성: BackupJob / RestoreJob (백업 작업 기록 자체)
 * - 캐시성(재생성 가능): LoraCache / ServerLoraCache / ServerModelCache
 *   → 서버 동기화로 다시 채워지므로 백업 불필요 (이전엔 LoraCache 만 백업돼 우선순위 역전)
 *
 * 필드 처리:
 * - sensitiveFields: 백업 시 제외 (복원 불가). 평문 민감정보 중 복원이 무의미/위험한 것.
 * - encryptFields:  백업 시 AES-256-GCM 암호화, 복원 시 동일 키로 복호화. 평문 secret 보존용.
 *
 * 비밀값 저장 형태 메모:
 * - User.password        : bcrypt 해시 (단방향) → 그대로 백업·복원해도 안전 + 로그인 동작
 * - User.googleId        : Google 계정 번호 (비밀 값 아님, Google 로그인을 거쳐야만 쓰인다) → 그대로 백업 (#1506)
 * - ApiKey.keyHash       : SHA-256 해시 (단방향) → 그대로 백업해도 안전 + 키 검증 동작
 * - Server.configuration.apiKey, SystemSettings.*.civitaiApiKey : #594 이후 DB 에 at-rest
 *   암호화(enc:v1:) 문자열로 저장됨. backup encryptFields 는 그대로 두어 백업 안에서 한 번 더
 *   감싸지만, 복원 시 정확히 round-trip 되고 구버전(평문) 백업도 호환됨 (#594 PR 설명 참고).
 */

const { GENERATED_MEDIA_DIRS, UPLOAD_MEDIA_DIR } = require('../constants/mediaTypes');
const User = require('../models/User');
const Group = require('../models/Group');
const PromptGuide = require('../models/PromptGuide');
const ModelLicense = require('../models/ModelLicense');
const Tag = require('../models/Tag');
const Server = require('../models/Server');
const Project = require('../models/Project');
const Workboard = require('../models/Workboard');
const SequenceDoc = require('../models/SequenceDoc');
const Sequence = require('../models/Sequence');
const UploadedText = require('../models/UploadedText');
const UploadedImage = require('../models/UploadedImage');
const UploadedVideo = require('../models/UploadedVideo');
const UploadedAudio = require('../models/UploadedAudio');
const GeneratedAudio = require('../models/GeneratedAudio');
const PromptData = require('../models/PromptData');
const Pipeline = require('../models/Pipeline');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedText = require('../models/GeneratedText');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const ApiKey = require('../models/ApiKey');
const SystemSettings = require('../models/SystemSettings');
// 백업 비대상 캐시 컬렉션 (재생성 가능) — 완전 교체 복원 시 비워 새 DB 와의 불일치 방지 (#650)
const LoraCache = require('../models/LoraCache');
const ServerLoraCache = require('../models/ServerLoraCache');
const ServerModelCache = require('../models/ServerModelCache');

const BACKUP_COLLECTIONS = [
  // 참조 대상 (사용자 / 그룹 / 태그 / 서버)
  // sessionEpoch(복원 세대)는 백업하지 않는다 — 복원할 때마다 새 값을 적는다 (#1413)
  // googleId 는 백업한다 (#1506) — Google 계정을 가리키는 번호일 뿐 그것만으로 로그인되지 않는다. 빼면 완전 교체 복원 뒤
  // Google 로 가입한 계정이 자기 계정을 찾지 못해 로그인할 수 없다 (예전 백업에는 없다 — 그 계정은 비밀번호 재설정 메일로 되찾는다)
  { name: 'User', model: User, sensitiveFields: ['sessionEpoch'] },
  { name: 'Group', model: Group },
  // Workboard.promptGuideIds 의 참조 대상 — Workboard 보다 앞에 둔다 (#766)
  { name: 'PromptGuide', model: PromptGuide },
  { name: 'Tag', model: Tag },
  { name: 'Server', model: Server, encryptFields: ['configuration.apiKey'] },
  // 모델 라이선스 (#1073) — 사람이 판단해 적은 것이라 모델 목록 캐시와 달리 백업한다
  { name: 'ModelLicense', model: ModelLicense },
  // 워크스페이스 / 작업판 / 문서
  { name: 'Project', model: Project },
  { name: 'Workboard', model: Workboard },
  // 작업 절차 (#952) — 단계가 Workboard 와 SequenceDoc 을 참조한다
  { name: 'SequenceDoc', model: SequenceDoc },
  { name: 'Sequence', model: Sequence },
  { name: 'UploadedText', model: UploadedText },
  { name: 'UploadedImage', model: UploadedImage },
  { name: 'UploadedVideo', model: UploadedVideo },
  { name: 'UploadedAudio', model: UploadedAudio },
  { name: 'PromptData', model: PromptData },
  { name: 'Pipeline', model: Pipeline },
  // 작업 / 생성 결과
  { name: 'ImageGenerationJob', model: ImageGenerationJob },
  { name: 'ConversationJob', model: ConversationJob },
  { name: 'GeneratedImage', model: GeneratedImage },
  { name: 'GeneratedVideo', model: GeneratedVideo },
  { name: 'GeneratedAudio', model: GeneratedAudio },
  { name: 'GeneratedText', model: GeneratedText },
  { name: 'PipelineRun', model: PipelineRun },
  { name: 'SequenceRun', model: SequenceRun },
  // 인증 / 시스템 설정
  { name: 'ApiKey', model: ApiKey },
  { name: 'SystemSettings', model: SystemSettings, encryptFields: ['external.civitaiApiKey', 'lora.civitaiApiKey'] },
];

// 백업 비대상 캐시 컬렉션 (#650). 완전 교체(cleanRestore) 복원 시에만 비운다.
// 서버 모델/LoRA 동기화로 재생성되며, 옛 캐시가 복원된 새 Server 와 불일치하는 것을 방지.
const CACHE_COLLECTIONS = [
  { name: 'LoraCache', model: LoraCache },
  { name: 'ServerLoraCache', model: ServerLoraCache },
  { name: 'ServerModelCache', model: ServerModelCache },
];

// 백업 대상 파일 디렉토리 (#805).
//
// backupService 와 restoreService 가 각자 배열을 하드코딩하고 있어서, 오디오 축(#805)을
// 추가할 때 collections 만 챙기고 파일 디렉토리를 놓쳤다. 문서는 백업되는데 파일은 빠져
// **복원 시 오디오가 전부 깨지는** 상태였다. 목록을 여기 하나로 모은다.
const BACKUP_FILE_DIRS = Object.freeze([
  ...new Set([...Object.values(GENERATED_MEDIA_DIRS), UPLOAD_MEDIA_DIR]),
]);

module.exports = {
  BACKUP_FILE_DIRS, BACKUP_COLLECTIONS, CACHE_COLLECTIONS };
