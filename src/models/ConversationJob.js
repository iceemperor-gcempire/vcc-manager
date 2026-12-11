const mongoose = require('mongoose');

// LLM 텍스트 작업판의 대화 히스토리 (#373).
// Phase 1 은 단문 Q&A 만 저장하지만 messages: [] 구조로 향후 멀티턴 호환.

// 'tool' 은 도구 결과 메시지 (#1282)
const CONVERSATION_MESSAGE_ROLES = ['system', 'user', 'assistant', 'tool'];
// 'prompt' — 텍스트 작업판·AI 프롬프트 생성의 대화 (기본). 'chat' — 채팅 화면의 대화 (#1267): 도구 메시지가 섞인다
const CONVERSATION_KINDS = ['prompt', 'chat'];

const conversationMessageSchema = new mongoose.Schema({
  role: {
    type: String,
    enum: CONVERSATION_MESSAGE_ROLES,
    required: true,
  },
  content: {
    type: String,
    default: '',
  },
  // 도구 호출 (#1282) — 채팅 대화(kind: 'chat')에서만 쓴다. 꼴은 services/llmToolLoop 의 내부 형식과 같다.
  // assistant 메시지: 모델이 요청한 도구 호출 목록 (arguments 는 JSON 문자열 그대로)
  // tool 메시지: 어느 호출의 결과인지(toolCallId)와 도구 이름. 결과 본문은 content
  // ⚠️ assistant(toolCalls) 와 그 id 전부의 tool 메시지는 한 묶음으로 저장한다 — 짝이 깨지면 다음 호출을 LLM 서버가 거절한다
  // 모델이 이 답 앞에 한 생각 (#1406) — Gemini Interactions API 가 주는 생각 단계를 받은 그대로 둔다
  // ({ type: 'thought', signature, … }). 뜻을 알 수 없는 암호화된 값이고, 다음 요청에 그대로 돌려보낸다 — 고치지 않는다
  thoughts: { type: [mongoose.Schema.Types.Mixed], default: undefined },
  toolCalls: {
    type: [new mongoose.Schema({
      id: { type: String, required: true },
      name: { type: String, required: true },
      arguments: { type: String, default: '{}' },
      // 옛 generateContent 경로가 호출과 함께 저장한 서명 (#769). #1406 뒤로는 쓰지도 읽지도 않는다 — 옛 대화의 값이 저장할 때 떨어지지 않게 칸만 둔다
      thoughtSignature: String,
    }, { _id: false })],
    default: undefined,
  },
  toolCallId: String,
  name: String,
  // 이 메시지를 올린 전송 요청의 id (#1297) — 같은 요청이 다시 오면 한 번만 받는다. 채팅 대화의 사용자 메시지에만 있다
  requestId: String,
  // 비전 LLM 첨부 이미지 (#517). imageId 참조 + 표시용 url 스냅샷.
  // LLM 호출 시엔 imageId 로 원본을 읽어 base64 로 변환해 전송, 다시보기는 url 로 표시.
  attachments: [new mongoose.Schema({
    imageId: { type: mongoose.Schema.Types.ObjectId, ref: 'UploadedImage' },
    url: String,
  }, { _id: false })],
  createdAt: {
    type: Date,
    default: Date.now,
  },
}, { _id: false });
// 생각 단계는 API 응답에 싣지 않는다 (#1406) — 화면이 쓰지 않는 암호화된 값이고, 메시지마다 수백~수천 자다.
// lean() 으로 읽은 객체는 이 변환을 거치지 않는다 — 그쪽은 utils/conversationView 의 withoutThoughts 로 뺀다
conversationMessageSchema.set('toJSON', { transform: (doc, ret) => { delete ret.thoughts; return ret; } });

const conversationJobSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  workboardId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workboard',
    required: true,
  },
  // 새 채팅 대화를 만든 전송 요청의 id (#1297). 아래 색인 참고
  chatRequestId: String,
  // 채팅 화면의 대화인지 (#1282). 필드가 없는 옛 문서는 'prompt' 로 읽는다 — lean() 결과에는 기본값이
  // 안 붙으므로 판정은 utils/conversationView 의 isChatConversation 으로 한다.
  kind: {
    type: String,
    enum: CONVERSATION_KINDS,
    default: 'prompt',
  },
  // 대화 제목 — 채팅 화면의 대화 목록에 쓴다
  title: { type: String, trim: true, maxlength: 200 },
  serverType: String,
  model: String,
  // 채팅 대화를 시작할 때 판이 붙어 있던 서버 (#1397) — 판이 다른 서버로 옮겨지면 이 대화의 모델을 그 서버에서 다시 확인한다
  chatServerId: { type: mongoose.Schema.Types.ObjectId, ref: 'Server' },
  // 지금 이 대화의 턴을 돌리는 실행의 표 (#1397) — 턴을 잡을 때마다 새로 찍는다. 넘겨받기 당한 옛 실행이 쓰지 못하게 한다
  turnToken: String,
  // 프로젝트 컨텍스트 (#396). 실행 시 사용자가 지정한 프로젝트 ID. null 가능.
  // 프로젝트 작업 히스토리 / 사전 컨텍스트 표시에 사용. (#397 후속 — tags 와 함께 보존)
  projectId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project',
  },
  // 태그 기반 필터링 (이미지 작업과 동일 메커니즘으로 통일). projectId 가 있으면 자동으로 프로젝트 태그 주입.
  tags: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tag',
  }],
  // 작업 절차 실행의 단계로 만들어진 대화 (#952). 일반 대화 히스토리 목록에서 빠지고
  // 작업 절차 실행 기록 안에서 보인다 (utils/historyFilters).
  sequenceRunId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SequenceRun',
  },
  // 합성 전 원본을 분리 저장해 display / audit 용도로 사용 (#396).
  // 실제 LLM 호출엔 둘을 합쳐 system 메시지 1개로 전송하지만, 보존은 분리.
  workboardSystemPrompt: String,
  // AI 프롬프트 생성을 연 이미지·영상 판과, 그때 적용된 그 판의 지침 (#1109). 판 지침이 나중에 바뀌어도
  // 이 대화가 어떤 지침으로 만들어졌는지 남는다.
  targetWorkboardId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workboard',
  },
  targetWorkboardInstructions: String,
  worldviewContext: String,
  messages: [conversationMessageSchema],
  status: {
    type: String,
    enum: ['pending', 'processing', 'completed', 'failed'],
    default: 'pending',
  },
  error: {
    message: String,
    code: String,
  },
  // 향후 Phase 3 에서 채움 (#373)
  usage: {
    promptTokens: Number,
    completionTokens: Number,
    totalTokens: Number,
    // 입력(promptTokens) 가운데 캐시에서 읽은 것 (#1406) — 알려 주는 서버의 대화에만 쌓인다
    cachedTokens: Number,
  },
  costEstimate: {
    amount: Number,
    currency: String,
    pricingVersion: String,
  },
  completedAt: Date,
}, { timestamps: true });

conversationJobSchema.index({ userId: 1, createdAt: -1 });
// 새 채팅 대화를 만든 전송 요청의 id (#1297) — 같은 요청이 다시 와도 대화가 하나만 생긴다.
// 필드가 있는 문서만 묶는다 (옛 대화 · 프롬프트 대화는 필드가 없다)
conversationJobSchema.index(
  { userId: 1, chatRequestId: 1 },
  { unique: true, partialFilterExpression: { chatRequestId: { $type: 'string' } } },
);
// 채팅 대화 목록 — 최근에 쓴 순으로 읽고, 마지막 항목의 (갱신 시각, id)부터 이어 읽는다 (#1342)
conversationJobSchema.index({ userId: 1, kind: 1, updatedAt: -1, _id: -1 });
conversationJobSchema.index({ workboardId: 1, createdAt: -1 });
conversationJobSchema.index({ projectId: 1, createdAt: -1 });

const ConversationJob = mongoose.model('ConversationJob', conversationJobSchema);

module.exports = ConversationJob;
module.exports.CONVERSATION_MESSAGE_ROLES = CONVERSATION_MESSAGE_ROLES;
module.exports.CONVERSATION_KINDS = CONVERSATION_KINDS;
