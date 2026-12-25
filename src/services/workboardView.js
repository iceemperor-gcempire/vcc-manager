// 일반 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드의 꼴 (#1437)
//
// 일반 사용자용 응답에 싣는 칸은 이 파일에 이름으로 적힌 것뿐이다. 문서를 통째로 싣고 몇 칸을 빼는 식으로 만들지 않는다 —
// 스키마에 칸이 새로 생겨도 여기 적기 전에는 나가지 않는다. 스키마의 칸은 모두 "싣는다"(꼴) 와 "싣지 않는다"(사유) 둘 중
// 하나에 적혀 있어야 한다 (workboardView.test.js 가 스키마를 읽어 견준다 — 칸을 새로 만들면 어느 쪽인지 정해야 지난다).
//
// 안쪽에 칸이 있는 값(입력 칸의 정의 · 묶인 칸 · 붙여 읽은 문서)은 안쪽의 칸도 이름으로 적는다. 값을 그대로 싣는 칸(WHOLE)은
// 글 · 수 · 날짜 · 식별자와 그 목록처럼 안쪽이 없는 값에만 쓴다 (테스트가 스키마의 종류와 견준다). 다른 것은 하나다 —
// 입력 칸의 기본값(defaultValue)은 스키마가 꼴을 정하지 않은 값이라 관리자가 적은 그대로 나간다. 라우트가 계산해 얹는 값
// (BOARD_DERIVED)은 스키마에 없는 칸이라, 같은 테스트가 만드는 함수의 실제 결과와 견준다.
//
// 꼴은 칸을 고르기만 한다. 이름을 바꾸지 않고, 없는 칸을 채워 넣지 않는다 (읽지 않은 칸은 응답에도 없다).
// 붙여 읽은 문서(서버 · 가이드)는 그 문서의 꼴로 다시 고르고, 붙이지 않은 식별자는 그대로 둔다.
//
// 다루는 값의 범위는 스키마를 거쳐 저장된 문서를 읽은 값이다 (문서 그대로, 또는 평범한 객체로 바꾼 것). 안쪽 꼴이 놓인 자리
// 가운데 문서가 붙지 않는 자리(입력 칸의 정의와 그 안의 설정 · 서버의 점검 상태)에는 객체가 놓인다 — 모델의 쓰기(만들기 ·
// 칸에 넣기 · 목록 바꾸기)는 그 자리의 객체가 아닌 값을 버리거나 받지 않는다 (workboardView.test.js 가 실제 스키마로 써 본 표).
// 그래서 그 자리의 값이 객체인지를 여기서 다시 가리지 않는다. 모델을 거치지 않고 적힌 값이 놓여 있다면, 식별자 꼴의 글은
// 붙이지 않은 식별자처럼 그대로 나가고 그 밖의 값은 실리지 않는다. 그런 꼴을 근거로 분기를 더하기 전에, 제품의 쓰기로
// 생길 수 있는지부터 실행해 확인한다.
//
// 관리자에게 싣는 응답은 이 파일의 일이 아니다 — 관리 화면 · 구성 스크립트가 문서의 나머지 칸을 읽는다. 누구에게 싣는지는
// 라우트가 요청한 사용자를 보고 정하고, 관리자가 아닌 사용자에게는 여기의 함수를 거쳐 싣는다.
//
// 문서는 응답으로 나갈 꼴(toJSON)로 바꿔 읽는다. 문서마다 스키마가 정한 것 — 사용자 문서는 인증에 쓰는 칸을, 서버 문서는
// 저장된 키를 뺀다 — 이 붙여 읽은 문서에도 그대로 걸린다 (toObject 로 바꾸면 걸리지 않는다). 관리자에게도 싣지 않는 그 칸들은
// 그래서 이 파일이 아니라 그 스키마가 지킨다.

const mongoose = require('mongoose');

// 값을 그대로 싣는 칸
const WHOLE = true;

// ── 서버 ─────────────────────────────────────────────────────
// 표시 — 판에 붙는 서버, 서버 목록의 한 줄이 함께 쓴다
const SERVER_LABEL = { _id: WHOLE, name: WHOLE, serverType: WHOLE };
// 상태 — 서버 목록 (헤더 · 대시보드의 상태 표시)
const SERVER_STATUS = { ...SERVER_LABEL, healthCheck: { status: WHOLE, responseTime: WHOLE } };
// 싣지 않는 칸과 사유 (스키마 경로)
const SERVER_NOT_SHOWN = {
  description: '관리자가 적은 메모',
  serverUrl: '서버 주소',
  isActive: '일반 사용자의 목록에는 켜진 서버만 실린다',
  'configuration.apiKey': '저장된 키 — 관리자에게도 싣지 않는다 (서버 스키마가 응답으로 나갈 꼴에서 뺀다)',
  'configuration.timeout': '연결 설정',
  'healthCheck.lastChecked': '읽는 화면이 없다',
  'healthCheck.errorMessage': '점검이 남긴 오류 글',
  createdBy: '등록한 사람',
  createdAt: '읽는 화면이 없다',
  updatedAt: '읽는 화면이 없다',
  __v: '저장 판 번호',
};

// ── 프롬프트 가이드 ───────────────────────────────────────────
// 표시 — 판에 붙는 가이드("가이드 적용됨"), 가이드 목록 · 단건
const GUIDE_LABEL = { _id: WHOLE, title: WHOLE, isActive: WHOLE };
const GUIDE_NOT_SHOWN = {
  description: '관리 화면이 읽는다',
  content: '가이드 본문 — 모델에 보내는 글이고, 판을 통해서만 적용된다',
  targetModel: '관리 화면이 읽는다',
  'source.url': '관리 화면이 읽는다',
  'source.ref': '관리 화면이 읽는다',
  createdBy: '만든 사람',
  createdAt: '관리 화면이 읽는다',
  updatedAt: '관리 화면이 읽는다',
  __v: '저장 판 번호',
};

// ── 작업판 ───────────────────────────────────────────────────
// 입력 칸의 정의 — 생성 화면 · MCP 도구가 입력 폼을 만드는 데 읽는다
const INPUT_FIELD = {
  name: WHOLE,
  label: WHOLE,
  type: WHOLE,
  required: WHOLE,
  options: { key: WHOLE, value: WHOLE },
  activeWhen: { field: WHOLE, oneOf: WHOLE },
  defaultValue: WHOLE,
  placeholder: WHOLE,
  description: WHOLE,
  validation: { min: WHOLE, max: WHOLE, maxLength: WHOLE, pattern: WHOLE },
  audioOfVideoField: WHOLE,
  anchorSizeField: WHOLE,
  anchorFitField: WHOLE,
  imageConfig: { maxImages: WHOLE },
  videoConfig: { maxVideos: WHOLE },
  audioConfig: { maxAudios: WHOLE },
};
// 입력 칸의 정의에서 싣지 않는 칸과 사유 (정의 안의 경로)
const INPUT_FIELD_NOT_SHOWN = {
  formatString: '워크플로에 값을 끼워 넣는 자리의 이름 — 입력 폼이 아니라 워크플로 쪽의 것이다 (관리 화면이 읽는다)',
};

// 카드 — 목록의 한 줄, 즐겨찾기, 프로젝트에 걸린 판, 대시보드
const BOARD_CARD = {
  _id: WHOLE,
  name: WHOLE,
  description: WHOLE,
  workboardType: WHOLE,
  outputFormat: WHOLE,
  isActive: WHOLE,
  serverId: SERVER_LABEL,
  additionalInputFields: INPUT_FIELD,
  // 모델 고르기 안내 — MCP 의 작업판 도구가 읽는다. 걸러진 목록 자체는 서버의 모델 목록 응답이 싣는다
  allowedModelTypes: WHOLE,
  allowedModelFolders: WHOLE,
  modelExposurePolicy: WHOLE,
  modelWhitelist: WHOLE,
  promptGuideIds: GUIDE_LABEL,
  defaultPrompt: WHOLE,
  defaultNegativePrompt: WHOLE,
  version: WHOLE,
  usageCount: WHOLE,
  createdAt: WHOLE,
  updatedAt: WHOLE,
};
// 라우트가 워크플로에서 계산해 상세에 얹는 값 — 스키마에 없는 칸이다
const BOARD_DERIVED = {
  // 조건에 따라 빠지는 입력 칸의 이름들 (getOmitConditionedFieldNames)
  omitConditionedFields: WHOLE,
  // 워크플로가 쓰는 내장 입력 — 참 · 거짓 (getSupportedBuiltinInputs)
  supportedInputs: { prompt: WHOLE, negativePrompt: WHOLE, seed: WHOLE, lora: WHOLE },
};
// 상세 — 판을 여는 화면. 카드에 더해 지침과, 계산해 얹는 값
const BOARD_DETAIL = {
  ...BOARD_CARD,
  promptGeneratorInstructions: WHOLE,
  ...BOARD_DERIVED,
};
// ── 다른 문서에 붙여 싣는 작업판 ──
// 정의 · 기록에 적힌 판의 식별자 자리에 붙여 싣는 꼴이다. 누구의 판정으로 붙이는지 · 접근할 수 없는 판은 무엇을 싣는지는
// attachedBoards.js 가 정하고, 여기는 접근할 수 있는 판에서 고를 칸만 적는다. 셋 다 상세(BOARD_DETAIL)의 일부다 —
// 붙여 싣는 판에만 실리는 칸은 없다 (테스트가 견준다)
// 표시 — 기록(작업 · 대화 · 저장한 글 · 실행 기록의 단계)에 붙는 판
const BOARD_LABEL = { _id: WHOLE, name: WHOLE, workboardType: WHOLE, outputFormat: WHOLE };
// 단계 — 파이프라인 목록의 단계에 붙는 판 (켜져 있는지 · 어느 서버인지를 함께 그린다)
const BOARD_STEP = { ...BOARD_LABEL, description: WHOLE, isActive: WHOLE, serverId: SERVER_LABEL };
// 단계의 입력 폼 — 파이프라인 상세의 단계에 붙는 판 (편집기 · 실행 화면이 그 판의 입력을 그린다)
const BOARD_STEP_FORM = { ...BOARD_STEP, additionalInputFields: INPUT_FIELD, promptGeneratorInstructions: WHOLE };

// 싣지 않는 칸과 사유 (스키마의 맨 위 칸)
const BOARD_NOT_SHOWN = {
  workflowData: '워크플로 본문 — 관리 화면이 읽는다',
  serverUrl: '서버 주소의 사본',
  createdBy: '만든 사람',
  allowedGroupIds: '접근 그룹',
  llmExtraParams: '모델 서버에 보내는 설정',
  // LoRA 목록을 거르는 설정 셋 — 걸러진 목록과 무엇으로 걸렀는지는 판의 LoRA 목록 응답이 싣는다. 판의 응답에서 읽는 화면은 관리 화면뿐이다
  loraExposurePolicy: 'LoRA 목록을 거르는 설정',
  loraWhitelist: 'LoRA 목록을 거르는 설정',
  allowedLoraFolders: 'LoRA 목록을 거르는 설정',
  tags: '읽는 화면이 없다',
  __v: '저장 판 번호',
};

// ── 고르기 ───────────────────────────────────────────────────
const OBJECT_ID = /^[a-f0-9]{24}$/i;
// 붙여 읽지 않은 칸의 값 — 식별자
const isId = (value) => value instanceof mongoose.Types.ObjectId || (typeof value === 'string' && OBJECT_ID.test(value));
// 문서는 응답으로 나갈 꼴로 바꿔 읽는다 — JSON 으로 실릴 때 불리는 것(toJSON)을 같게 부른다.
// Mongoose 문서는 붙여 읽은 문서까지 함께 바뀌고, 문서마다 스키마의 toJSON 설정이 걸린다
const plainOf = (value) => (typeof value.toJSON === 'function' ? value.toJSON() : value);

/**
 * 꼴에 적힌 칸만 고른다.
 *   빈 값(null · undefined) · 식별자 → 그대로 / 목록 → 원소마다 / 객체 → 꼴에 적힌 이름만 / 그 밖의 값 → 싣지 않는다 (목록에서는 뺀다)
 * @param {*} value 문서 · 평범한 객체 · 식별자 · 그것들의 목록
 * @param {Object} shape 이름 → WHOLE(값 그대로) 또는 그 칸의 꼴
 */
function shaped(value, shape) {
  if (value === null || value === undefined || isId(value)) return value;
  if (Array.isArray(value)) return value.map((item) => shaped(item, shape)).filter((item) => item !== undefined);
  if (typeof value !== 'object') return undefined;
  const source = plainOf(value);
  // 응답으로 나갈 꼴이 객체가 아닌 값(날짜는 글로 나간다)은 칸을 고를 것이 없다
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return undefined;
  const out = {};
  for (const name of Object.keys(shape)) {
    if (!Object.prototype.hasOwnProperty.call(source, name) || source[name] === undefined) continue;
    const picked = shape[name] === WHOLE ? source[name] : shaped(source[name], shape[name]);
    if (picked !== undefined) out[name] = picked;
  }
  return out;
}

/** 작업판 카드 — 목록의 한 줄 · 즐겨찾기 · 프로젝트에 걸린 판 · 대시보드 */
const boardCard = (workboard) => shaped(workboard, BOARD_CARD);
/** 작업판 상세 — 판을 여는 화면. 계산한 값(BOARD_DERIVED)은 부르는 쪽이 문서에 얹어 넘긴다 */
const boardDetail = (workboard) => shaped(workboard, BOARD_DETAIL);
/** 기록에 붙는 판의 표시 */
const boardLabel = (workboard) => shaped(workboard, BOARD_LABEL);
/** 파이프라인 목록의 단계에 붙는 판 */
const boardStep = (workboard) => shaped(workboard, BOARD_STEP);
/** 파이프라인 상세의 단계에 붙는 판 — 입력 폼까지 */
const boardStepForm = (workboard) => shaped(workboard, BOARD_STEP_FORM);
/** 서버 목록의 한 줄 — 이름 · 종류 · 상태 */
const serverStatus = (server) => shaped(server, SERVER_STATUS);
/** 프롬프트 가이드의 표시 — 제목 · 켜짐 */
const guideLabel = (guide) => shaped(guide, GUIDE_LABEL);

/** 문서의 칸을 그대로 받는 사용자인가 — 관리자 */
const seesWhole = (user) => !!(user && user.isAdmin);
/**
 * 요청한 사용자에게 실을 값 — 관리자에게는 읽은 그대로, 다른 사용자에게는 꼴을 거쳐.
 * 관리자와 다른 사용자가 같은 주소를 쓰는 응답은 싣는 줄에서 이 함수를 부른다.
 * @param {Object} user 요청한 사용자
 * @param {*} value 읽은 문서 (또는 그 목록)
 * @param {Function} view 이 파일의 꼴 함수
 */
const shownTo = (user, value, view) => (seesWhole(user) ? value : view(value));

// 조회가 읽을 칸 — 꼴에 적힌 이름과 같다 (`_id` 는 늘 읽힌다). 안쪽 꼴은 점으로 이은 경로로 적는다
const fieldsOf = (shape, prefix = '') => Object.keys(shape)
  .filter((name) => prefix || name !== '_id')
  .flatMap((name) => (shape[name] === WHOLE ? [`${prefix}${name}`] : fieldsOf(shape[name], `${prefix}${name}.`)))
  .join(' ');
const SERVER_LABEL_FIELDS = fieldsOf(SERVER_LABEL);
const SERVER_STATUS_FIELDS = fieldsOf(SERVER_STATUS);
const GUIDE_LABEL_FIELDS = fieldsOf(GUIDE_LABEL);
// 붙여 싣는 판에서 읽을 칸 — 꼴의 맨 위 이름이다. 안쪽에 칸이 있는 값(입력 칸의 정의 · 서버)은 그 칸째로 읽고 꼴이 안쪽을 고른다
const boardFieldsOf = (shape) => Object.keys(shape).filter((name) => name !== '_id').join(' ');
const BOARD_LABEL_FIELDS = boardFieldsOf(BOARD_LABEL);
const BOARD_STEP_FIELDS = boardFieldsOf(BOARD_STEP);
const BOARD_STEP_FORM_FIELDS = boardFieldsOf(BOARD_STEP_FORM);

module.exports = {
  boardCard,
  boardDetail,
  boardLabel,
  boardStep,
  boardStepForm,
  serverStatus,
  guideLabel,
  seesWhole,
  shownTo,
  SERVER_LABEL_FIELDS,
  SERVER_STATUS_FIELDS,
  GUIDE_LABEL_FIELDS,
  BOARD_LABEL_FIELDS,
  BOARD_STEP_FIELDS,
  BOARD_STEP_FORM_FIELDS,
  // 꼴과 분류 — 테스트가 스키마와 견준다
  SHAPES: {
    BOARD_CARD, BOARD_DETAIL, BOARD_DERIVED, BOARD_NOT_SHOWN, INPUT_FIELD, INPUT_FIELD_NOT_SHOWN,
    BOARD_LABEL, BOARD_STEP, BOARD_STEP_FORM,
    SERVER_LABEL, SERVER_STATUS, SERVER_NOT_SHOWN,
    GUIDE_LABEL, GUIDE_NOT_SHOWN,
  },
};
