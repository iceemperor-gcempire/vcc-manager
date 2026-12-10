// 채팅의 새 대화가 쓸 모델 정하기 (#1385).
//
// 기본은 판의 기본 모델이다. 사용자가 고른 모델은 "그 판의 모델 선택 목록에 실제로 나오는 모델"일 때만 받는다 —
// 목록(GET /servers/:id/models?workboardId=…)과 같은 제한 · 같은 판정을 쓴다. 임의의 모델 이름이 유료 서버로
// 가지 않게 하고, "목록에는 없는데 대화는 된다"가 생기지 않게 한다.

const modelMetadataService = require('./modelMetadataService');
const { findModelFolderViolation } = require('./modelFolderGuard');
const { buildWorkboardModelFilters } = require('../utils/workboardModelFilters');
const { getFieldByRole } = require('../utils/customFieldHelpers');
const { FIELD_ROLES } = require('../constants/fieldRoles');
const { val } = require('../utils/logError');

const MAX_MODEL_NAME_CHARS = 300;
/** 목록 조회 한 번에 읽는 수 — 이름으로 좁힌 뒤의 수라 넉넉하다. 넘으면 다음 쪽을 읽는다 */
const PAGE = 500;

/** 판에 서버 모델 목록에서 고르는 모델 칸이 있는가 — 있어야 채팅에서도 고를 수 있다 */
function hasModelPicker(workboard) {
  const field = getFieldByRole(workboard, FIELD_ROLES.MODEL);
  return !!field && field.type === 'baseModel';
}

/** 그 판의 모델 선택 목록에 이 이름의 모델이 있는가 */
async function isListedModel(workboard, server, model) {
  const { allowedBaseModels, allowedFolders, whitelist, source } = buildWorkboardModelFilters(workboard, server.serverType);
  for (let page = 1; ; page += 1) {
    const result = await modelMetadataService.searchServerModels(server._id, {
      search: model, allowedBaseModels, allowedFolders, whitelist, source,
      outputFormat: workboard.outputFormat, serverType: server.serverType, page, limit: PAGE,
    });
    if ((result.models || []).some((m) => m && m.filename === model)) return true;
    if (page >= (result.pagination?.pages || 0)) return false;
  }
}

/**
 * @param {Object} workboard 대화 상대 판 (serverId populate)
 * @param {*} requested 요청 본문의 model — 없거나 빈 문자열이면 기본 모델
 * @param {string} defaultModel 판의 기본 모델 ('' 가능)
 * @returns {Promise<{ model: string } | { error: string }>}
 */
async function resolveChatModel(workboard, requested, defaultModel, { log = console.log } = {}) {
  if (requested === undefined || requested === null || requested === '') {
    if (defaultModel) return { model: defaultModel };
    return { error: hasModelPicker(workboard) ? '모델을 골라 주세요 — 이 작업판에는 기본 모델이 정해져 있지 않습니다.' : '작업판에 기본 모델이 정해져 있지 않습니다.' };
  }
  // 배열 · 객체 · 숫자는 받지 않는다 — 문자열로 바뀌며 판정을 비켜 갈 수 있다
  if (typeof requested !== 'string' || requested.length > MAX_MODEL_NAME_CHARS) {
    return { error: '모델 값의 형식이 올바르지 않습니다. 모델 선택 목록에서 고른 이름을 그대로 보내 주세요.' };
  }
  // 기본 모델의 이름을 그대로 보낸 것은 안 보낸 것과 같다 — 판이 정한 값이라 목록을 보지 않는다
  if (requested === defaultModel) return { model: defaultModel };
  if (!hasModelPicker(workboard)) return { error: '이 작업판은 모델을 고를 수 없습니다. 기본 모델로 대화합니다.' };

  // 생성 작업의 입력 꼴로 넘긴다 — 모델 칸의 값은 최상위 aiModel 에서 읽힌다 (services/jobFieldValues). 다른 이름으로 넘기면
  // 그 값은 읽히지 않고 판의 기본 모델이 검사된다.
  // 채팅은 판의 모델 칸 하나만 쓴다 — 그 칸만 든 판으로 묻는다. 생성 작업의 검사는 종류가 baseModel 인 칸을 모두 보므로,
  // 판을 그대로 넘기면 채팅이 쓰지 않는 다른 모델 칸의 기본값 때문에 고를 수 있는 모델이 거절된다
  const modelFieldOnly = {
    allowedModelFolders: workboard.allowedModelFolders,
    modelExposurePolicy: workboard.modelExposurePolicy,
    modelWhitelist: workboard.modelWhitelist,
    additionalInputFields: [getFieldByRole(workboard, FIELD_ROLES.MODEL)],
  };
  const violation = findModelFolderViolation(modelFieldOnly, { aiModel: requested });
  if (violation) return { error: violation };
  const listed = await isListedModel(workboard, workboard.serverId, requested);
  log(`[chat] model choice workboard=${val(workboard._id)} listed=${val(listed)}`);
  if (!listed) return { error: '이 작업판에서 고를 수 없는 모델입니다. 모델 선택 목록에서 다시 골라 주세요.' };
  return { model: requested };
}

module.exports = { resolveChatModel, hasModelPicker, isListedModel, MAX_MODEL_NAME_CHARS };
