// 채팅 화면의 LLM 에게 주는 도구 (#1284, 에픽 #1267).
//
// 도구는 요청자 권한으로 실행한다. 모델이 주는 id·값은 전부 미검증 입력이다 — 작업판은 접근 권한을,
// 작업은 소유자를 매번 다시 본다. 판은 능력(출력 종류, 받는 입력)과 사용량으로만 고른다. 판·모델 이름을
// 코드에 적지 않는다.
//
// 도구 결과에는 id 만 싣는다. 미디어 주소는 서명이 필요한데(utils/signedUrl) 서명은 res.json 응답에만
// 붙는다 — 화면은 id 로 JSON 엔드포인트를 다시 읽는다.

const { findModels } = require('./chatModelSearch');
const mongoose = require('mongoose');
const Project = require('../models/Project');
const { buildProjectListFilter } = require('../middleware/auth');
const { escapeRegex } = require('../utils/escapeRegex');
const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const { hideAddresses } = require('../utils/hideAddresses');
const ConversationJob = require('../models/ConversationJob');
const { isBackupInProgress, isRestoreInProgress } = require('../middleware/backupLock');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const { loadWorkboardForOwner, openableWorkboardFilter } = require('./workboardUse');
const { ATTACHMENT_FIELD_TYPES } = require('../constants/mediaTypes');
const { checkWorkboardReadiness } = require('./workboardReadiness');
const { submitGenerationRequest, GenerationRequestError } = require('./generationRequest');
const { normalizeGenerationParams, attachmentLimit, MAX_LISTED_OPTIONS } = require('./generationParams');
const { isPromptOptional } = require('../utils/workflowDirectives');
const { errorMessage, val } = require('../utils/logError');

/** 채팅으로 만들 수 있는 출력 종류 — 텍스트 판은 대화 상대이지 생성 대상이 아니다 */
const GENERATION_OUTPUTS = ['image', 'video', 'audio'];
/** find_workboards 가 돌려주는 판 수 */
const MAX_FOUND_WORKBOARDS = 6;
/** 한 턴(사용자 메시지 하나)에 등록할 수 있는 생성 작업 수. 라운드 상한과 따로 둔다 — 생성은 분 단위로 GPU 를 쓴다 */
const MAX_GENERATIONS_PER_TURN = 2;

const TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'find_projects',
    description: 'Look up accessible project ids when the user wants to save a generation to a project. Ask if the name is ambiguous.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Part of the project name.' } },
      required: [],
    },
  },
  {
    name: 'find_workboards',
    description: 'List workboards (generation presets) the user can run, most used first. Call this before generate to pick a workboard. Use needsImageInput=true when the user attached an image that must be used as input (e.g. image-to-video, image edit).',
    parameters: {
      type: 'object',
      properties: {
        output: { type: 'string', enum: GENERATION_OUTPUTS, description: 'What the workboard produces.' },
        name: { type: 'string', description: 'Optional part of a workboard name. Use when the user names a workboard.' },
        needsImageInput: { type: 'boolean', description: 'true: only workboards that accept an input image. false or omitted: only workboards that can run without one.' },
      },
      required: ['output'],
    },
  },
  {
    name: 'get_workboard',
    description: 'Show one workboard: its input fields with types, allowed options and defaults. Call before generate and follow promptInstructions for the prompt. Check which field takes each attachment.',
    parameters: {
      type: 'object',
      properties: { workboardId: { type: 'string', description: 'id from find_workboards' } },
      required: ['workboardId'],
    },
  },
  {
    name: 'find_models',
    description: 'List or search base models allowed on this workboard. Use the user’s model name as query. Pass match unchanged to generate in params[field]. When match is null, ask the user to choose from models or refine the query. Never guess a path.',
    parameters: {
      type: 'object',
      properties: {
        workboardId: { type: 'string', description: 'id from find_workboards' },
        query: { type: 'string', description: 'Model name or filename. Omit to list all available models.' },
        page: { type: 'integer', description: '1-based page, 10 results per page.' },
      },
      required: ['workboardId'],
    },
  },
  {
    name: 'generate',
    description: `Start a generation job on a workboard. Returns a job id immediately; the job runs in the background for seconds to minutes and the user sees progress and results in the side panel, so do not wait or poll. Fields you omit use the workboard defaults. At most ${MAX_GENERATIONS_PER_TURN} jobs per user message.`,
    parameters: {
      type: 'object',
      properties: {
        workboardId: { type: 'string', description: 'id from find_workboards' },
        projectId: { type: 'string', description: 'Optional project id from find_projects. Only when requested.' },
        prompt: { type: 'string', description: 'The generation prompt. For images, positive content only. Never append a negative prompt. Follow the workboard description if it says how prompts should be written.' },
        negativePrompt: { type: 'string', description: 'Negative prompt only, without a label. Omit to use the workboard default.' },
        params: { type: 'object', description: 'Optional input field values by field name (see get_workboard). Attachment fields take the attachment id, or an array of ids.' },
      },
      required: ['workboardId'],
    },
  },
  {
    name: 'get_job',
    description: 'Check a generation job started in this chat: status, progress, error and result ids. Use it only when the user asks about a job.',
    parameters: {
      type: 'object',
      properties: { jobId: { type: 'string', description: 'id returned by generate' } },
      required: ['jobId'],
    },
  },
]);

const valueOf = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);
const isObjectId = (v) => typeof v === 'string' && mongoose.isValidObjectId(v) && v.length === 24;
const attachmentFields = (wb, type) => (wb.additionalInputFields || []).filter((f) => f && f.type === type);

// #1613 별도 줄로 복사된 부정 칸 전체만 제거한다. 본문 속 단어나 일부 태그는 유지한다.
function withoutRepeatedNegative(prompt, negative) {
  const suffix = typeof negative === 'string' ? negative.trim() : '';
  if (!suffix || typeof prompt !== 'string') return prompt;
  const text = prompt.trimEnd();
  if (!text.endsWith(suffix)) return prompt;
  const prefix = text.slice(0, -suffix.length);
  const body = prefix.trimEnd();
  return body && prefix.slice(body.length).includes('\n') ? body : prompt;
}

// 제목도 없고 별도 칸과도 다른 태그는 임의로 버리지 않는다. 모델이 다시 구분하도록 한다.
const negativeTags = new Set([
  'worst quality', 'low quality', 'bad quality', 'lowres', 'low res', 'jpeg artifacts',
  'bad anatomy', 'bad hands', 'extra fingers', 'missing fingers', 'extra limbs',
  'poorly drawn hands', 'poorly drawn face', 'malformed limbs', 'mutated hands',
  'watermark', 'blurry', 'deformed', 'disfigured', 'signature',
]);
function hasNegativeTagLine(prompt) {
  const text = prompt.trimEnd();
  const start = text.lastIndexOf('\n');
  if (start < 0) return false;
  const tags = text.slice(start + 1).toLowerCase().split(',').map(tag =>
    tag.trim().replace(/^\(+|(?::[\d.]+)?\)+$/g, '').trim());
  return negativeTags.has(tags[0]) && new Set(tags.filter(tag => negativeTags.has(tag))).size >= 2;
}

// #1613 모델이 두 칸을 한 인자에 쓴 경우 새 줄의 명시적 제목만 분리한다.
// 일반 문장, 그림 속 문구, 영상 대사나 가사는 추측해서 바꾸지 않는다.
function generationPrompts(wb, prompt, negativePrompt) {
  const positive = typeof prompt === 'string' ? prompt : '';
  const negative = typeof negativePrompt === 'string' ? negativePrompt : undefined;
  if (wb.outputFormat === 'image') {
    const header = /\n[ \t]*(?:\*\*)?(?:negative[ _-]*prompt|(?:네거티브|부정)[ \t]*프롬프트)(?:\*\*)?[ \t]*[:：](?:\*\*)?/i.exec(positive);
    if (header) {
      const body = positive.slice(0, header.index).trimEnd();
      const tail = positive.slice(header.index + header[0].length).trim();
      if (body && tail) return { prompt: body, negativePrompt: negative ?? tail };
    }
    // 모델이 별도 인자나 작업판의 기본값을 본문 끝에 복사할 수 있다.
    // 생략과 명시적 빈 값은 등록 단계에서 다르게 처리하므로 원래 인자를 그대로 넘긴다.
    const clean = withoutRepeatedNegative(positive, negative);
    return {
      prompt: clean === positive ? withoutRepeatedNegative(positive, wb.defaultNegativePrompt) : clean,
      negativePrompt: negative,
    };
  }
  return { prompt: positive, negativePrompt: negative };
}

/** 판 한 줄 요약 — find_workboards 결과 */
function summarizeWorkboard(wb) {
  const imageFields = attachmentFields(wb, 'image');
  return {
    id: String(wb._id),
    name: wb.name,
    ...(wb.description ? { description: wb.description } : {}),
    output: wb.outputFormat,
    usageCount: wb.usageCount || 0,
    imageInputs: imageFields.map((f) => ({ field: f.name, required: Boolean(f.required), ...(f.activeWhen && { activeWhen: f.activeWhen }), max: attachmentLimit(f) })),
    ...(attachmentFields(wb, 'video').length > 0 ? { videoInputs: attachmentFields(wb, 'video').map((f) => ({ field: f.name, required: Boolean(f.required) })) } : {}),
    ...(attachmentFields(wb, 'audio').length > 0 ? { audioInputs: attachmentFields(wb, 'audio').map((f) => ({ field: f.name, required: Boolean(f.required) })) } : {}),
  };
}

/** 판 상세 — get_workboard 결과. 워크플로·서버 주소·그룹은 내보내지 않는다 */
function describeWorkboard(wb) {
  const fields = (wb.additionalInputFields || []).filter(Boolean).map((f) => {
    const out = { name: f.name, type: f.type, required: Boolean(f.required) };
    if (f.activeWhen) out.activeWhen = f.activeWhen;
    if (f.label && f.label !== f.name) out.label = f.label;
    if (f.description) out.description = f.description;
    if (ATTACHMENT_FIELD_TYPES.includes(f.type)) {
      out.max = attachmentLimit(f);
      return out;
    }
    const def = valueOf(f.defaultValue);
    if (def !== undefined && def !== null && def !== '') out.default = def;
    let options = null;
    if (f.type === 'select') options = (f.options || []).map((o) => o.value);
    else if (f.type === 'baseModel' && wb.modelExposurePolicy === 'whitelist' && (wb.modelWhitelist || []).length > 0) options = wb.modelWhitelist;
    if (options) {
      out.options = options.slice(0, MAX_LISTED_OPTIONS);
      if (options.length > MAX_LISTED_OPTIONS) out.moreOptions = options.length - MAX_LISTED_OPTIONS;
    }
    return out;
  });
  return {
    id: String(wb._id),
    name: wb.name,
    ...(wb.description ? { description: wb.description } : {}),
    output: wb.outputFormat,
    promptRequired: !isPromptOptional(wb),
    ...(wb.promptGeneratorInstructions ? { promptInstructions: wb.promptGeneratorInstructions } : {}),
    ...(wb.defaultNegativePrompt ? { defaultNegativePrompt: wb.defaultNegativePrompt } : {}),
    fields,
  };
}

/**
 * 준비 상태로 거른다 (services/workboardReadiness). 문제가 확인된 판만 뺀다 — 서버에 못 닿아 확인하지 못한
 * 판은 남긴다 ("확인 못 함"을 "쓸 수 없음"으로 뭉개지 않는다).
 */
async function filterReady(workboards, log) {
  const kept = [];
  const dropped = [];
  const unchecked = [];
  await Promise.all(workboards.map(async (wb) => {
    try {
      const r = await checkWorkboardReadiness({ workboard: wb, server: wb.serverId });
      // 워크플로를 JSON 으로 못 읽는 판은 "확인 못 함"이다. 따옴표 없는 자리표시(숫자 칸의 {{##seed##}} 등)를 쓴
      // 워크플로는 값을 채우기 전에는 JSON 이 아니어서 준비 검사가 읽지 못하지만 실행은 된다 (실호출에서 확인 —
      // 사용량 3위 판이 이 사유로 빠졌다)
      const real = r.issues.filter((i) => i.code !== 'WORKFLOW_PARSE_FAILED');
      if (real.length > 0) {
        dropped.push(`${wb.name}: ${real[0].code}`);
        return;
      }
      if (r.issues.length > 0) unchecked.push(`${wb.name}: ${r.issues[0].code}`);
      else if (r.unavailable) unchecked.push(r.unavailable);
    } catch (e) {
      unchecked.push(e.message);
    }
    kept.push(wb);
  }));
  const order = new Map(workboards.map((wb, i) => [wb, i]));
  kept.sort((a, b) => order.get(a) - order.get(b));
  log(`[chatTools] readiness asked=${val(workboards.length)} kept=${val(kept.length)} unchecked=${val(unchecked.length)}${val(unchecked.length ? ` (${String(unchecked[0]).slice(0, 120)})` : '')} dropped=${val(dropped.length)}${val(dropped.length ? ` (${dropped.slice(0, 5).join('; ')})` : '')}`);
  return kept;
}


// 작업이 가리키는 생성물 중 아직 있는 것의 id (작업에 적힌 순서대로)
async function existingIds(Model, ids) {
  const wanted = (ids || []).filter(Boolean).map(String); // 복원된 작업에는 빈 칸이 섞여 있을 수 있다
  if (wanted.length === 0) return [];
  const found = new Set((await Model.find({ _id: { $in: wanted } }).select('_id').lean()).map((d) => String(d._id)));
  return wanted.filter((x) => found.has(x));
}

/**
 * @param {Object} ctx
 * @param {Object} ctx.user 요청자
 * @param {Object} ctx.conversation 지금 대화 (만든 작업을 여기에 잇는다). 판을 여는 판정은 이 대화의 주인(`userId`)으로 한다
 * @param {Function} ctx.partnerNow async () => { block, owner, checkFailed? } — 대화 상대를 지금 판정한다 (services/chatService 의
 *   partnerNow — 모델을 부르기 직전의 판정과 같은 것). 도구는 부를 때마다 이것부터 지난다
 * @param {Function} [ctx.onJob] (job, workboard) => void — 작업이 등록된 직후 (화면에 알리는 용도)
 * @param {Function} [ctx.log]
 * @returns {{ tools: Array, handlers: Object, state: { generations: number, jobIds: string[] } }}
 */
function createChatTools({ user, conversation, partnerNow, onJob, deadlineAt = Infinity, turnToken, log = console.log }) {
  if (typeof partnerNow !== 'function') throw new Error('createChatTools: partnerNow 가 필요하다');
  const state = { generations: 0, jobIds: [] };

  // 턴은 분 단위로 돈다. 그사이 그룹에서 빠지거나 계정이 꺼졌거나 승인이 풀렸으면 반영한다 — 요청을 받을 때의 user 로
  // 판정하지 않는다 (#1340). 도구는 부를 때마다 대화 상대를 판정하고(모델을 부르기 직전과 같은 판정), 판을 여는 도구는 그 판도
  // 대화의 주인으로 판정한다 (#1480). 주인은 판정 파일이 지금 읽는다 — 계정의 상태(켜짐 · 승인, 요청의 인증과 같은 기준)도 그쪽이 본다
  const NO_ACCOUNT = { error: '계정을 쓸 수 없습니다.' };
  const PARTNER_GONE = { error: '대화 상대 작업판을 더는 쓸 수 없어 이 대화를 이어갈 수 없습니다.' };
  const CHECK_FAILED = { error: '지금은 대화 상대 작업판을 확인할 수 없습니다. 사용자에게 잠시 뒤 다시 요청해 달라고 알리세요.' };
  const BOARD_CHECK_FAILED = { error: '지금은 이 작업판을 확인할 수 없습니다. 사용자에게 잠시 뒤 다시 요청해 달라고 알리세요.' };

  /**
   * 이 턴이 아직 이어질 수 있는가 — 대화 상대의 판정. owner 는 그 판정에 쓴 바로 그 사용자 값이다 (판 찾기의 조건이 이 값을 쓴다).
   * @returns {Promise<{ owner: Object|null, error?: Object }>}
   */
  async function turnOwner() {
    const judged = await partnerNow();
    if (judged.checkFailed) return { owner: null, error: CHECK_FAILED };
    if (!judged.owner) return { owner: null, error: NO_ACCOUNT };
    if (judged.block) return { owner: null, error: PARTNER_GONE };
    return { owner: judged.owner };
  }

  /**
   * 실행할 수 있는 생성용 판 하나. 못 쓰면 도구 결과로 돌려줄 오류 객체.
   * 대화 상대를 판정한 뒤, 그 판을 판정 파일로 판정한다 (#1480) — 대화 주인을 지금 읽어 접근 그룹 · 판의 켜짐 · 서버의 켜짐을 본다.
   * owner 는 그 판정에 쓴 바로 그 사용자 값이다 — 생성 요청도 이 값으로 낸다.
   */
  async function openGenerationBoard(workboardId) {
    if (!isObjectId(workboardId)) return { error: 'workboardId 가 올바르지 않습니다. find_workboards 가 준 id 를 쓰세요.' };
    const turn = await turnOwner();
    if (turn.error) return turn.error;
    let judged;
    try {
      judged = await loadWorkboardForOwner(conversation.userId, workboardId, 'run');
    } catch (e) {
      // 조회 오류의 글은 도구 결과(대화에 저장되고 모델에 다시 실린다)에 싣지 않는다 — 로그에만
      log(`[chatTools] 작업판 판정 조회 실패 conversation=${val(conversation._id)}: ${errorMessage(e)}`);
      return BOARD_CHECK_FAILED;
    }
    const { workboard: wb, block, owner } = judged;
    if (!owner) return NO_ACCOUNT;
    // 없는 판과 권한 없는 판을 같은 말로 답한다 — id 로 판의 존재를 캐지 못하게.
    // 서버가 꺼진 판도 못 쓴다 — find_workboards 는 이미 거르지만 예전에 받은 id 로 바로 부를 수 있다 (#1340)
    if (block) return { error: '쓸 수 없는 작업판입니다. find_workboards 로 다시 찾으세요.' };
    if (!GENERATION_OUTPUTS.includes(wb.outputFormat)) return { error: '이 작업판은 생성용이 아닙니다 (텍스트 작업판).' };
    return { wb, owner };
  }

  const handlers = {
    async find_projects({ name } = {}) {
      const { owner, error } = await turnOwner();
      if (error) return error;
      const filter = buildProjectListFilter(owner);
      const query = typeof name === 'string' ? name.trim().slice(0, 100) : '';
      if (query) filter.name = { $regex: escapeRegex(query), $options: 'i' };
      const docs = await Project.find(filter).select('_id name').sort({ name: 1, _id: 1 }).limit(21).lean();
      return { projects: docs.slice(0, 20).map((p) => ({ id: String(p._id), name: p.name })), more: docs.length > 20 };
    },

    async find_workboards({ output, needsImageInput, name } = {}) {
      if (!GENERATION_OUTPUTS.includes(output)) return { error: `output 은 ${GENERATION_OUTPUTS.join(', ')} 중 하나여야 합니다.` };
      const { owner, error } = await turnOwner();
      if (error) return error;
      // 열 수 있는 판의 조건은 판정 파일의 것을 쓴다 — 켜짐 칸이 비어 있는 판을 다른 목록 · 판정과 같게 읽는다 (#1480)
      const all = await Workboard.find({ ...openableWorkboardFilter(owner), outputFormat: output })
        .sort({ usageCount: -1, name: 1 })
        .populate('serverId');
      // 서버의 켜짐도 판정과 같게 읽는다 — 꺼진 것은 false 뿐이다
      const usable = all.filter((wb) => wb.serverId && wb.serverId.isActive !== false);
      const wantsImage = needsImageInput === true;
      const namePart = typeof name === 'string' ? name.trim().toLowerCase() : '';
      const matched = usable.filter((wb) => {
        if (namePart && !wb.name.toLowerCase().includes(namePart)) return false;
        const fields = (wb.additionalInputFields || []).filter(Boolean);
        // 영상·오디오 첨부가 필수인 판(영상 업스케일 등)은 채팅에서 줄 방법이 없다 — 붙일 수 있는 것은 이미지뿐이다
        if (fields.some((f) => f.required && (f.type === 'video' || f.type === 'audio'))) return false;
        const imageFields = fields.filter((f) => f.type === 'image');
        // 이미지를 써야 하면 받는 칸이 있는 판만, 아니면 이미지 없이 돌 수 있는 판만
        return wantsImage ? imageFields.length > 0 : !imageFields.some((f) => f.required && !f.activeWhen);
      });
      const ready = await filterReady(matched.slice(0, MAX_FOUND_WORKBOARDS * 2), log);
      const picked = ready.slice(0, MAX_FOUND_WORKBOARDS);
      log(`[chatTools] find_workboards output=${val(output)} needsImageInput=${val(wantsImage)} accessible=${val(all.length)} serverActive=${val(usable.length)} matched=${val(matched.length)} returned=${val(picked.length)}`);
      return {
        workboards: picked.map(summarizeWorkboard),
        ...(picked.length === 0 ? { note: wantsImage ? '이미지를 입력으로 받는 작업판이 없습니다.' : '조건에 맞는 작업판이 없습니다. 관리자가 작업판을 만들어야 합니다.' } : {}),
        ...(matched.length > picked.length ? { more: matched.length - picked.length } : {}),
      };
    },

    async get_workboard({ workboardId } = {}) {
      const { wb, error } = await openGenerationBoard(workboardId);
      if (error) return { error };
      return describeWorkboard(wb);
    },

    async find_models({ workboardId, query, page } = {}) {
      const { wb, error } = await openGenerationBoard(workboardId);
      if (error) return { error };
      return findModels(wb, { query, page });
    },

    async generate({ workboardId, projectId, prompt, negativePrompt, params } = {}) {
      if (state.generations >= MAX_GENERATIONS_PER_TURN) {
        log(`[chatTools] generate 거절 — 턴당 상한 ${val(MAX_GENERATIONS_PER_TURN)} 도달`);
        return { error: `한 번에 ${MAX_GENERATIONS_PER_TURN}개까지만 만들 수 있습니다. 더 만들려면 사용자에게 다시 요청받으세요.` };
      }
      // 백업·복원 중에는 데이터를 바꾸지 않는다. 요청은 잠금 전에 들어왔어도 이 호출은 지금 일어난다 (#1340)
      if (isBackupInProgress() || isRestoreInProgress()) {
        log(`[chatTools] generate 거절 — 백업·복원 진행 중 conversation=${val(conversation._id)}`);
        return { error: '서버가 백업 또는 복원 중이라 지금은 만들 수 없습니다. 사용자에게 잠시 뒤 다시 요청해 달라고 알리세요.' };
      }
      // 이 턴이 아직 이 대화의 턴인가 — 너무 오래 돈 턴은 죽은 턴으로 보여 대화가 지워졌거나 다른 요청이 넘겨받았을 수 있다
      const turnGone = async () => {
        // turnToken — 다른 요청이 이 턴을 넘겨받았으면 표가 바뀌어 있다. 상태만 보면 넘겨받은 쪽의 processing 에 속는다 (#1397)
        if (Date.now() <= deadlineAt && (await ConversationJob.exists({ _id: conversation._id, status: 'processing', ...(turnToken ? { turnToken } : {}) }))) return null;
        log(`[chatTools] generate 거절 — 턴이 더는 유효하지 않다 conversation=${val(conversation._id)}`);
        return { error: '이 대화의 요청이 더는 유효하지 않습니다 (너무 오래 걸렸거나 대화가 지워졌습니다). 만들지 않았습니다.' };
      };
      const goneEarly = await turnGone();
      if (goneEarly) return goneEarly;
      const { wb, owner, error } = await openGenerationBoard(workboardId);
      if (error) return { error };

      // 모델이 검색을 생략하거나 경로 구분자를 잘못 써도 등록 직전에 같은 목록으로 확인한다.
      const field = (wb.additionalInputFields || []).find(f => f?.type === 'baseModel');
      const query = field && valueOf(params?.[field.name]);
      let selectedModel;
      if (query !== undefined && query !== null && query !== '') {
        const result = await findModels(wb, { query });
        if (result.error) return result;
        if (!result.match) {
          return { ...result, error: '모델 하나를 확정할 수 없습니다. find_models로 다시 찾거나 사용자에게 모델명을 확인하세요.' };
        }
        selectedModel = result.match;
        params = { ...params, [field.name]: selectedModel };
      }
      const normalized = normalizeGenerationParams(wb, params);
      if (normalized.errors.length > 0) {
        log(`[chatTools] generate 입력 오류 workboard=${val(wb._id)} errors=${val(normalized.errors.length)}`);
        return { error: '입력 값이 작업판과 맞지 않습니다.', details: normalized.errors };
      }

      const prompts = generationPrompts(wb, prompt, negativePrompt);
      if (wb.outputFormat === 'image' && hasNegativeTagLine(prompts.prompt)) {
        return { error: '본문 마지막 줄에 부정 태그가 있습니다. prompt에는 원하는 그림만 쓰고, 제외할 내용은 negativePrompt로 분리해 generate를 다시 호출하세요. 기본값을 쓰려면 negativePrompt를 생략하세요.' };
      }

      // 등록 직전에 한 번 더 본다 (#1342) — 위 검사 뒤 판 조회 · 입력 검사에 걸린 시간만큼 틈이 있다
      const goneLate = await turnGone();
      if (goneLate) return goneLate;

      let job;
      try {
        // 요청자는 위의 판정이 지금 읽은 값으로 넘긴다 — 턴을 시작할 때의 user 가 아니다 (그룹 · 관리자 여부가 첨부 범위를 정한다)
        job = await submitGenerationRequest({
          user: owner,
          body: {
            workboardId: String(wb._id),
            ...(projectId !== undefined && { projectId }),
            ...prompts,
            additionalParams: normalized.additionalParams,
            randomSeed: true,
          },
          // 대화와의 연결을 등록과 함께 적는다 (#1342) — 따로 적으면 그 사이 서버가 내려갔을 때 대화가 이 작업을 모른다
          marker: { conversationId: conversation._id },
        });
      } catch (e) {
        // 검증 실패는 모델이 고쳐 다시 부를 수 있게 문구 그대로. 그 밖의 오류는 루프(runToolCall)가 handler_error 로 돌려준다
        if (e instanceof GenerationRequestError) {
          log(`[chatTools] generate 검증 거절 workboard=${val(wb._id)} status=${val(e.status)}`);
          return { error: e.message };
        }
        // 대기열에 넣은 뒤에 난 오류일 수 있다 — 등록됐을지 모르는 시도도 상한에 센다 (#1340)
        state.generations += 1;
        throw e;
      }

      state.generations += 1;
      state.jobIds.push(String(job._id));
      log(`[chatTools] generate 등록 job=${val(job._id)} workboard=${val(wb._id)} filledDefaults=${val(normalized.filled.length)} turnGenerations=${val(state.generations)}`);
      if (typeof onJob === 'function') onJob(job, wb);
      return {
        jobId: String(job._id),
        status: job.status,
        ...(selectedModel && { model: selectedModel }),
        workboard: { id: String(wb._id), name: wb.name, output: wb.outputFormat },
        note: '작업이 등록됐습니다. 진행과 결과는 화면의 작업 패널에 나타납니다. 기다리지 말고 사용자에게 무엇을 시작했는지 알려 주세요.',
      };
    },

    async get_job({ jobId } = {}) {
      if (!isObjectId(jobId)) return { error: 'jobId 가 올바르지 않습니다.' };
      // 다른 도구처럼 부를 때마다 판정한다 (#1480)
      const { error } = await turnOwner();
      if (error) return error;
      const job = await ImageGenerationJob.findById(jobId).lean();
      // 남의 작업과 없는 작업을 같은 말로 답한다
      // 이 대화에서 만든 작업만 — 내 다른 작업의 상태·결과가 이 대화의 기록에 섞이지 않게 (#1340)
      if (!job || String(job.userId) !== String(user._id) || String(job.conversationId || '') !== String(conversation._id)) return { error: '작업을 찾을 수 없습니다.' };
      return {
        jobId: String(job._id),
        status: job.status,
        progress: job.progress || 0,
        // 작업 오류 문구에는 생성 서버 주소가 들어 있을 수 있다 — 대화에 저장되고 LLM 에게도 가므로 가린다 (#1342)
        ...(job.error?.message ? { error: hideAddresses(job.error.message) } : {}),
        // 작업에는 지운 생성물의 id 도 남아 있다 — 지금 있는 것만 돌려준다 (#1331)
        resultImageIds: await existingIds(GeneratedImage, job.resultImages),
        resultVideoIds: await existingIds(GeneratedVideo, job.resultVideos),
        resultAudioIds: await existingIds(GeneratedAudio, job.resultAudios),
      };
    },
  };

  return { tools: TOOL_DEFINITIONS, handlers, state };
}

module.exports = {
  createChatTools,
  summarizeWorkboard,
  describeWorkboard,
  TOOL_DEFINITIONS,
  GENERATION_OUTPUTS,
  MAX_FOUND_WORKBOARDS,
  MAX_GENERATIONS_PER_TURN,
};
