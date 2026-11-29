// 히스토리 종류 등록표 (#1348).
//
// 히스토리에 나오는 것의 종류를 여기 한 곳에 둔다. 새 종류는 여기에 등록만 한다 — 목록 · 검색 · 삭제를
// 종류마다 따로 만들지 않는다.
//
// 종류 하나가 정하는 것:
//   kind       히스토리 줄의 kind
//   modelName  원본 모델 이름. 모델은 필요할 때 부른다 (순환 require 회피)
//   filter     그 모델의 문서 가운데 이 종류에 드는 것 (한 모델을 두 종류가 나눠 쓸 때)
//   matches    문서 하나가 이 종류인지 — filter 와 같은 뜻이어야 한다
//   select     줄을 만드는 데 읽는 필드
//   context    (문서들) → Map(id → 덧붙일 정보). 다른 컬렉션을 봐야 할 때만
//   contextKeys context 가 채우는 값의 이름. 줄을 만드는 쪽이 이 값들을 이미 넘겼으면 다시 조회하지 않는다
//   describe   (문서, 덧붙일 정보) → { mediaType, searchText, hidden, unclassified? }
//   occurredAt (문서) → 목록에서의 자리(정렬 시각). 없으면 원본의 생성 시각
//   remove     (id, 사용자, 옵션) → { ok, reason? }. 히스토리에서 고른 것을 지우는 법 — 본인 것만 지운다.
//              규칙은 services/historyDeletion 한 곳에 있고, 종류별 삭제 라우트도 같은 함수를 쓴다
//   listed     통합 목록(/history)에 내는가
//   hydrate    (원본 id 들, 주인) → 목록 항목들. 화면이 종류별 목록 API 에서 받던 것과 같은 모양이다.
//              **주인 조건을 함께 건다** — 줄의 주인과 원본의 주인이 어긋나 있어도 남의 원본을 싣지 않는다

// 프롬프트는 수천 자가 넘기도 한다 — 짧게 자르면 뒤쪽 글로는 찾지 못한다 (옛 작업 검색은 프롬프트 전체를 봤다).
// 채팅 메시지 하나의 상한(2만 자)에 맞춘다
const SEARCH_TEXT_MAX = 20000;

// 줄을 만드는 규칙의 판. 검색용 글에 넣는 것 · 자리(시각)를 정하는 법을 바꾸면 올린다 —
// 서버가 뜰 때의 맞추기가 옛 판의 줄을 원본에서 다시 쓴다.
//   1: 프롬프트 · 메모 · 첫 질문 · 제목, 자리는 만든 시각
//   2: 작업판 이름 · 모델 이름을 더함, 채팅의 자리는 마지막으로 쓴 시각 (#1374)
const ROW_VERSION = 2;

/** 검색용 글 — 빈 것을 빼고 줄바꿈으로 잇는다 */
function joinSearchText(parts) {
  return parts
    .filter((p) => typeof p === 'string' && p.trim())
    .map((p) => p.trim())
    .join('\n')
    .slice(0, SEARCH_TEXT_MAX);
}

const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : '');
const hasItems = (v) => Array.isArray(v) && v.length > 0;
const GENERATION_OUTPUTS = ['image', 'video', 'audio'];

/**
 * 모델 이름 — 검색용. 생성 작업의 aiModel 은 문자열이거나 { key, value } 다 (직접 고른 모델은 value 에 파일 이름).
 */
function modelNameOf(aiModel) {
  if (typeof aiModel === 'string') return aiModel;
  if (!aiModel || typeof aiModel !== 'object') return '';
  return [aiModel.key === 'UserSelected' ? '' : aiModel.key, aiModel.value].filter((v) => typeof v === 'string' && v).join(' ');
}

/** 문서들의 작업판 이름 · 출력 종류 — Map(문서 id → { workboardName, outputFormat }) */
async function workboardContext(docs) {
  const Workboard = require('../models/Workboard');
  const ids = [...new Set(docs.map((d) => idOf(d.workboardId)).filter(Boolean))];
  const boards = ids.length ? await Workboard.find({ _id: { $in: ids } }).select('name outputFormat').lean() : [];
  const byId = new Map(boards.map((b) => [String(b._id), b]));
  return new Map(docs.map((d) => {
    const board = byId.get(idOf(d.workboardId));
    return [String(d._id), { workboardName: board?.name, outputFormat: board?.outputFormat }];
  }));
}

/** 대화의 첫 질문 */
function firstUserText(messages) {
  const first = (Array.isArray(messages) ? messages : []).find((m) => m && m.role === 'user');
  return first && typeof first.content === 'string' ? first.content : '';
}

/** 대화 · 채팅의 목록 항목 */
async function hydrateConversations(ids, userId) {
  const { withConversationListFields, toConversationItems } = require('./historyItems');
  return toConversationItems(await withConversationListFields(require('../models/ConversationJob').find({ _id: { $in: ids }, userId })));
}

/** 종류의 삭제 함수 — 필요할 때 부른다 (historyDeletion 이 이 모듈을 쓴다) */
const remover = (kind) => (...args) => require('./historyDeletion').removers[kind](...args);

const KINDS = Object.freeze([
  {
    kind: 'generation',
    remove: remover('generation'),
    modelName: 'ImageGenerationJob',
    load: () => require('../models/ImageGenerationJob'),
    filter: {},
    matches: () => true,
    select: 'userId workboardId sequenceRunId inputData.prompt inputData.aiModel memo resultImages resultVideos resultAudios createdAt',
    listed: true,
    hydrate: (ids, userId) => {
      const { withJobListFields } = require('./historyItems');
      return withJobListFields(require('../models/ImageGenerationJob').find({ _id: { $in: ids }, userId }));
    },
    // 종류는 작업판의 출력 종류다. 결과물로 판정하면 실패 · 취소된 영상 작업이 이미지로 보인다
    context: workboardContext,
    contextKeys: ['workboardName', 'outputFormat'],
    describe: (doc, ctx = {}) => {
      let mediaType = GENERATION_OUTPUTS.includes(ctx.outputFormat) ? ctx.outputFormat : null;
      // 작업판이 지워진 옛 기록은 결과물로 본다
      if (!mediaType) {
        if (hasItems(doc.resultAudios)) mediaType = 'audio';
        else if (hasItems(doc.resultVideos)) mediaType = 'video';
        else if (hasItems(doc.resultImages)) mediaType = 'image';
      }
      return {
        mediaType: mediaType || 'image',
        unclassified: !mediaType,
        // 작업판 이름과 모델 이름을 먼저 — 프롬프트 · 메모보다 이것으로 찾는 일이 많다 (#1348 결정 7)
        searchText: joinSearchText([ctx.workboardName, modelNameOf(doc.inputData && doc.inputData.aiModel), doc.inputData && doc.inputData.prompt, doc.memo]),
        hidden: !!doc.sequenceRunId,
      };
    },
  },
  {
    kind: 'conversation',
    remove: remover('conversation'),
    modelName: 'ConversationJob',
    load: () => require('../models/ConversationJob'),
    // 옛 문서에는 kind 가 없다 — 채팅이 아닌 것 전부
    filter: { kind: { $ne: 'chat' } },
    matches: (doc) => doc.kind !== 'chat',
    select: 'userId kind workboardId model sequenceRunId messages.role messages.content createdAt',
    listed: true,
    hydrate: hydrateConversations,
    context: workboardContext,
    contextKeys: ['workboardName', 'outputFormat'],
    describe: (doc, ctx = {}) => ({
      mediaType: 'text',
      searchText: joinSearchText([ctx.workboardName, doc.model, firstUserText(doc.messages)]),
      hidden: !!doc.sequenceRunId,
    }),
  },
  {
    kind: 'chat',
    remove: remover('chat'),
    modelName: 'ConversationJob',
    load: () => require('../models/ConversationJob'),
    filter: { kind: 'chat' },
    matches: (doc) => doc.kind === 'chat',
    select: 'userId kind workboardId model title createdAt updatedAt',
    listed: true,
    hydrate: hydrateConversations,
    context: workboardContext,
    contextKeys: ['workboardName', 'outputFormat'],
    // 채팅은 마지막으로 쓴 시각이 자리다 — 오래 이어 온 대화가 아래에 묻히지 않게 (#1348 결정 4, 채팅 화면과 같다)
    occurredAt: (doc) => doc.updatedAt || doc.createdAt,
    describe: (doc, ctx = {}) => ({ mediaType: 'text', searchText: joinSearchText([ctx.workboardName, doc.model, doc.title]), hidden: false }),
  },
  {
    kind: 'pipelineRun',
    remove: remover('pipelineRun'),
    modelName: 'PipelineRun',
    load: () => require('../models/PipelineRun'),
    filter: {},
    matches: () => true,
    select: 'userId pipelineId initialPrompt createdAt',
    listed: true,
    hydrate: async (ids, userId) => {
      const { withRunListFields, toRunItem } = require('./historyItems');
      return (await withRunListFields(require('../models/PipelineRun').find({ _id: { $in: ids }, userId }))).map(toRunItem);
    },
    context: async (docs) => {
      const Pipeline = require('../models/Pipeline');
      const ids = [...new Set(docs.map((d) => idOf(d.pipelineId)).filter(Boolean))];
      const pipelines = ids.length ? await Pipeline.find({ _id: { $in: ids } }).select('name').lean() : [];
      const byId = new Map(pipelines.map((p) => [String(p._id), p.name]));
      return new Map(docs.map((d) => [String(d._id), { pipelineName: byId.get(idOf(d.pipelineId)) }]));
    },
    contextKeys: ['pipelineName'],
    describe: (doc, ctx = {}) => ({
      mediaType: 'pipeline',
      searchText: joinSearchText([ctx.pipelineName, doc.initialPrompt]),
      hidden: false,
    }),
  },
  {
    kind: 'sequenceRun',
    remove: remover('sequenceRun'),
    modelName: 'SequenceRun',
    load: () => require('../models/SequenceRun'),
    filter: {},
    matches: () => true,
    select: 'userId sequenceName initialPrompt createdAt',
    // 작업 히스토리는 모든 작업을 보는 곳이다 (#1348 결정 2)
    listed: true,
    hydrate: async (ids, userId) => {
      const { toSequenceRunItem } = require('./historyItems');
      const runs = await require('../models/SequenceRun').find({ _id: { $in: ids }, userId })
        .select('sequenceName status steps.status initialPrompt targetProjectId startedAt createdAt')
        .populate('targetProjectId', 'name').lean();
      return runs.map(toSequenceRunItem);
    },
    describe: (doc) => ({
      mediaType: 'pipeline',
      searchText: joinSearchText([doc.sequenceName, doc.initialPrompt]),
      hidden: false,
    }),
  },
]);

/** 통합 목록에 내는 종류 이름 */
const LISTED_KINDS = Object.freeze(KINDS.filter((k) => k.listed).map((k) => k.kind));

const HISTORY_MODEL_NAMES = Object.freeze([...new Set(KINDS.map((k) => k.modelName))]);

/** 그 모델을 쓰는 종류들 */
function kindsOfModel(modelName) {
  return KINDS.filter((k) => k.modelName === modelName);
}

/** 문서 하나의 종류. 히스토리에 나오지 않는 모델이면 null */
function kindOfDoc(modelName, doc) {
  return kindsOfModel(modelName).find((k) => k.matches(doc)) || null;
}

module.exports = { ROW_VERSION, modelNameOf, KINDS, LISTED_KINDS, HISTORY_MODEL_NAMES, kindsOfModel, kindOfDoc, joinSearchText, SEARCH_TEXT_MAX };
