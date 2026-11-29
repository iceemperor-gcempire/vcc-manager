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
//   describe   (문서, 덧붙일 정보) → { mediaType, searchText, hidden, unclassified? }

const SEARCH_TEXT_MAX = 4000;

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

/** 대화의 첫 질문 */
function firstUserText(messages) {
  const first = (Array.isArray(messages) ? messages : []).find((m) => m && m.role === 'user');
  return first && typeof first.content === 'string' ? first.content : '';
}

const KINDS = Object.freeze([
  {
    kind: 'generation',
    modelName: 'ImageGenerationJob',
    load: () => require('../models/ImageGenerationJob'),
    filter: {},
    matches: () => true,
    select: 'userId workboardId sequenceRunId inputData.prompt memo resultImages resultVideos resultAudios createdAt',
    // 종류는 작업판의 출력 종류다. 결과물로 판정하면 실패 · 취소된 영상 작업이 이미지로 보인다
    context: async (docs) => {
      const Workboard = require('../models/Workboard');
      const ids = [...new Set(docs.map((d) => idOf(d.workboardId)).filter(Boolean))];
      const boards = ids.length ? await Workboard.find({ _id: { $in: ids } }).select('outputFormat').lean() : [];
      const byId = new Map(boards.map((b) => [String(b._id), b.outputFormat]));
      return new Map(docs.map((d) => [String(d._id), { outputFormat: byId.get(idOf(d.workboardId)) }]));
    },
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
        searchText: joinSearchText([doc.inputData && doc.inputData.prompt, doc.memo]),
        hidden: !!doc.sequenceRunId,
      };
    },
  },
  {
    kind: 'conversation',
    modelName: 'ConversationJob',
    load: () => require('../models/ConversationJob'),
    // 옛 문서에는 kind 가 없다 — 채팅이 아닌 것 전부
    filter: { kind: { $ne: 'chat' } },
    matches: (doc) => doc.kind !== 'chat',
    select: 'userId kind sequenceRunId messages.role messages.content createdAt',
    describe: (doc) => ({
      mediaType: 'text',
      searchText: joinSearchText([firstUserText(doc.messages)]),
      hidden: !!doc.sequenceRunId,
    }),
  },
  {
    kind: 'chat',
    modelName: 'ConversationJob',
    load: () => require('../models/ConversationJob'),
    filter: { kind: 'chat' },
    matches: (doc) => doc.kind === 'chat',
    select: 'userId kind title createdAt',
    describe: (doc) => ({ mediaType: 'text', searchText: joinSearchText([doc.title]), hidden: false }),
  },
  {
    kind: 'pipelineRun',
    modelName: 'PipelineRun',
    load: () => require('../models/PipelineRun'),
    filter: {},
    matches: () => true,
    select: 'userId pipelineId initialPrompt createdAt',
    context: async (docs) => {
      const Pipeline = require('../models/Pipeline');
      const ids = [...new Set(docs.map((d) => idOf(d.pipelineId)).filter(Boolean))];
      const pipelines = ids.length ? await Pipeline.find({ _id: { $in: ids } }).select('name').lean() : [];
      const byId = new Map(pipelines.map((p) => [String(p._id), p.name]));
      return new Map(docs.map((d) => [String(d._id), { pipelineName: byId.get(idOf(d.pipelineId)) }]));
    },
    describe: (doc, ctx = {}) => ({
      mediaType: 'pipeline',
      searchText: joinSearchText([ctx.pipelineName, doc.initialPrompt]),
      hidden: false,
    }),
  },
  {
    kind: 'sequenceRun',
    modelName: 'SequenceRun',
    load: () => require('../models/SequenceRun'),
    filter: {},
    matches: () => true,
    select: 'userId sequenceName initialPrompt createdAt',
    describe: (doc) => ({
      mediaType: 'pipeline',
      searchText: joinSearchText([doc.sequenceName, doc.initialPrompt]),
      hidden: false,
    }),
  },
]);

const HISTORY_MODEL_NAMES = Object.freeze([...new Set(KINDS.map((k) => k.modelName))]);

/** 그 모델을 쓰는 종류들 */
function kindsOfModel(modelName) {
  return KINDS.filter((k) => k.modelName === modelName);
}

/** 문서 하나의 종류. 히스토리에 나오지 않는 모델이면 null */
function kindOfDoc(modelName, doc) {
  return kindsOfModel(modelName).find((k) => k.matches(doc)) || null;
}

module.exports = { KINDS, HISTORY_MODEL_NAMES, kindsOfModel, kindOfDoc, joinSearchText, SEARCH_TEXT_MAX };
