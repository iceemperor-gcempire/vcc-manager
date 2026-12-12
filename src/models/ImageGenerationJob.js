const mongoose = require('mongoose');

const imageGenerationJobSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  workboardId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workboard',
    required: true
  },
  // 작업 절차 실행의 단계로 만들어진 작업 (#952). 일반 작업 히스토리 목록에서 빠지고
  // 작업 절차 실행 기록 안에서 보인다 (utils/historyFilters).
  sequenceRunId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'SequenceRun'
  },
  // 채팅 대화에서 만든 작업 (#1282). 작업 히스토리에는 보통 작업으로 보이고, 채팅 화면이 이 연결로
  // 진행·결과를 읽는다. 대화를 지워도 작업은 남는다 — 생성물은 사용자 것이다.
  conversationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'ConversationJob'
  },
  status: {
    type: String,
    enum: ['pending', 'processing', 'completed', 'failed', 'cancelled'],
    default: 'pending'
  },
  priority: {
    type: Number,
    default: 0
  },
  inputData: {
    // 프롬프트를 쓰는 판은 라우트(/jobs/generate)가 필수로 검사한다. 쓰지 않는 ComfyUI 판(H3 업샘플러 업스케일 등)은 빈 문자열 (#1035)
    prompt: {
      type: String,
      default: ''
    },
    negativePrompt: String,
    aiModel: mongoose.Schema.Types.Mixed, // 키-값 객체 또는 문자열 지원
    imageSize: mongoose.Schema.Types.Mixed, // 키-값 객체 또는 문자열 지원
    // 없어진 입력 (#1422, v5) — 새 작업은 이 칸에 값을 갖지 않는다 (칸 없이 만든 작업은 빈 목록으로, null 로 적은 입력은 null 로 저장된다). 옛 작업의 기록으로만 남아 있고,
    // 실행에 쓰지 않는다. 이 칸에 값이 실린 입력을 받지 않는 판정은 services/attachmentOwnership 에 있다
    referenceImages: [{
      imageId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'UploadedImage'
      },
      method: String,
      strength: Number
    }],
    referenceImageMethod: mongoose.Schema.Types.Mixed, // 키-값 객체 또는 문자열 지원
    stylePreset: mongoose.Schema.Types.Mixed, // 키-값 객체 또는 문자열 지원
    upscaleMethod: mongoose.Schema.Types.Mixed, // 키-값 객체 또는 문자열 지원
    additionalParams: mongoose.Schema.Types.Mixed,
    seed: mongoose.Schema.Types.Mixed, // 시드 값 추가
    randomSeed: Boolean, // 랜덤 시드 여부 추가
    tags: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Tag' }]
  },
  workflowData: {
    type: String,
    default: ''
  },
  resolvedWorkflowData: {
    type: String,
    required: false
  },
  // 실행 명세 (#1422) — 대기열에 넣을 때 적어 두는 JSON 글: 넣을 때의 판의 입력 칸 정의 · 출력 종류 · 서버의 식별자,
  // 그리고 첨부를 읽을 수 있는 소유자 범위. 대기열 항목의 데이터는 작업의 식별자 하나이고, 워커가 이 칸을 읽는다.
  // 적는 함수와 읽는 함수는 services/jobRun 에 있다 (백업 · 복원은 문서를 통째로 다룬다). 응답으로 나갈 꼴에는 싣지 않는다 (아래 toJSON)
  runSpec: String,
  comfyJobId: String,
  // Bull 큐 잡 ID — 취소 시 큐에서 제거하기 위해 보존 (#521)
  queueJobId: String,
  progress: {
    type: Number,
    min: 0,
    max: 100,
    default: 0
  },
  resultImages: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'GeneratedImage'
  }],
  resultVideos: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'GeneratedVideo'
  }],
  resultAudios: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'GeneratedAudio'
  }],
  error: {
    message: String,
    code: String,
    details: mongoose.Schema.Types.Mixed
  },
  // 사용자가 작업 후 남기는 한 줄 메모 (#879). 길이 상한·정규화는 constants/jobMemo.js.
  memo: { type: String, default: '', maxlength: 100, trim: true },
  estimatedTime: Number,
  actualTime: Number,
  startedAt: Date,
  completedAt: Date,
  // provider 가 반환한 토큰 사용량 (#364). 현재 OpenAI 이미지 생성만 채움.
  usage: {
    inputTokens: Number,
    inputTextTokens: Number,
    inputImageTokens: Number,
    outputTokens: Number,
    totalTokens: Number,
    // GPT Image 2.6 SVG 의 작성 모델 토큰 (#1132). 단가를 몰라 costEstimate 에는 넣지 않는다
    svgAuthoringTokens: Number,
  },
  // 자체 가격표 (src/utils/pricing.js) 로 산출한 비용 추정 (#364)
  costEstimate: {
    amount: Number,
    currency: String,
    pricingVersion: String,
    breakdown: {
      inputText: Number,
      inputImage: Number,
      output: Number,
    },
  },
  retryCount: {
    type: Number,
    default: 0
  },
  maxRetries: {
    type: Number,
    default: 3
  }
}, {
  timestamps: true,
  // 작업을 만들 때 적어 둔 판의 워크플로 본문(`workflowData`)은 응답으로 나갈 꼴에 싣지 않는다 (#1437).
  // 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸이다 (services/workboardView) — 그 사본도 작업의 응답으로 나가지 않게
  // 모델에서 막는다. 작업을 직접 싣든 다른 문서(생성물 · 실행 기록)에 붙여 싣든 같다 (싣는 줄마다 빼지 않는다).
  // 문서 자체와 toObject(), lean() 조회 · 백업(lean 커서)은 그대로다 — lean 으로 읽어 내보내는 곳은 이름으로 고른 칸만 읽는다.
  // 입력을 채워 만든 워크플로(`resolvedWorkflowData`)는 작업 상세 화면이 작업 주인에게 보여 주는 값이라 싣는다.
  // 판의 워크플로에 입력을 채운 것이라, 그 칸을 읽는 사람은 판의 워크플로를 읽는다 — 여기서 빼는 것은 만들 때마다 적어 두는 사본이다.
  // 그 칸에 적는 자리와 때는 jobStoredWorkflow.test.js 가 고정한다 (자리는 표로, 때는 워커의 처리기를 돌려서)
  // 실행 명세(`runSpec`)도 같은 식으로 뺀다 (#1422) — 판의 입력 칸 정의의 사본과 첨부의 허용 소유자가 들어 있다. 실행할 때 워커가 읽는
  // 값이고, 화면과 MCP 서버의 소스에는 그 칸의 이름이 없다 (jobRun.test.js)
  toJSON: {
    transform(doc, ret) {
      delete ret.workflowData;
      delete ret.runSpec;
      return ret;
    },
  },
});

/**
 * 상태마다 "어느 상태에서 올 수 있는가" (#1328).
 *
 * - 끝난 상태(completed · failed · cancelled)는 어디로도 가지 않는다
 * - `processing` 은 `pending` 에서만 온다. 워커의 '시작' 기록이 '끝' 기록보다 늦게 도착해도 끝난 작업을
 *   처리 중으로 되돌리지 못한다 (되돌아가면 지울 수도 없는 작업이 된다)
 * - 끝 상태는 `pending` 에서도 온다 — '시작' 기록이 아직 안 쓰였을 수 있다
 */
const STATUS_FROM = Object.freeze({
  processing: ['pending'],
  completed: ['pending', 'processing'],
  failed: ['pending', 'processing'],
  cancelled: ['pending', 'processing'],
});

/** 상태 전이와 함께 쓸 수 있는 값 */
const TRANSITION_DATA_FIELDS = ['progress', 'error', 'comfyJobId', 'resultImages', 'resultVideos', 'resultAudios', 'usage', 'costEstimate'];

/**
 * 작업 상태를 바꾼다 — **DB 에 있는 지금 상태가 허용될 때만**, 한 번의 갱신으로 (#1328).
 *
 * 문서를 읽고 → 고치고 → 저장하면, 그 사이 다른 쪽(취소 라우트 · 워커의 시작/완료/실패 기록)이 쓴 상태를
 * 덮어쓴다. 취소한 작업이 failed 가 되거나, 실패한 작업을 취소가 덮는다. 조건을 갱신 쿼리에 넣어 DB 가 판정하게 한다.
 *
 * @param {object} [data] 함께 쓸 값. `startedAt` 은 끝 상태에서만, 시작 기록이 아직 없을 때의 대신 값이다
 * @param {{ from?: string[] }} [options] 출발 상태를 더 좁힌다 (넓히지는 못한다). 예: 대기 중일 때만 취소
 * @returns {Promise<object|null>} 바뀐 문서. 지금 상태에서 갈 수 없으면(또는 문서가 없으면) null — 아무것도 쓰지 않는다
 */
imageGenerationJobSchema.statics.transitionStatus = async function(jobId, status, data = {}, { from: narrowed } = {}) {
  const allowed = STATUS_FROM[status];
  if (!allowed) throw new Error(`transitionStatus: 갈 수 없는 상태 '${status}'`);
  let from = allowed;
  if (narrowed !== undefined) {
    if (!Array.isArray(narrowed) || narrowed.length === 0 || narrowed.some((f) => !allowed.includes(f))) {
      throw new Error(`transitionStatus: '${status}' 의 출발 상태를 넓힐 수 없다 (${JSON.stringify(narrowed)})`);
    }
    from = narrowed;
  }

  const now = new Date();
  const set = { status };
  if (status === 'processing') set.startedAt = now;
  if (status === 'completed' || status === 'failed') set.completedAt = now;
  for (const field of TRANSITION_DATA_FIELDS) {
    const value = data[field];
    // updateStatus 와 같은 규칙: progress 는 0 도 쓰고, 나머지는 값이 있을 때만
    if (field === 'progress' ? value !== undefined : Boolean(value)) set[field] = value;
  }

  // 완료는 언제나 진행률 100 이다 — 100 기록이 완료 기록보다 늦게 와도, 호출자가 다른 값을 줘도
  if (status === 'completed') set.progress = 100;
  else if ('progress' in set && !(typeof set.progress === 'number' && set.progress >= 0 && set.progress <= 100)) delete set.progress;

  const doc = await this.findOneAndUpdate({ _id: jobId, status: { $in: from } }, { $set: set }, { new: true });
  if (!doc) return null;

  if (set.completedAt) {
    // 워커의 시작 기록이 끝 기록보다 늦으면 시작 시각이 비어 있다 — 대기열이 준 시작 시각으로 메운다
    const fallback = data.startedAt instanceof Date && !Number.isNaN(data.startedAt.getTime()) ? data.startedAt : null;
    const startedAt = doc.startedAt || fallback;
    if (startedAt) {
      const extra = { actualTime: Math.max(0, set.completedAt - startedAt) };
      if (!doc.startedAt) extra.startedAt = startedAt;
      await this.updateOne({ _id: doc._id }, { $set: extra });
      Object.assign(doc, extra);
    }
  }
  return doc;
};

imageGenerationJobSchema.statics.STATUS_FROM = STATUS_FROM;

/**
 * @deprecated 상태를 바꾸는 데 쓰지 않는다 — 읽고-고치고-저장이라 다른 쪽이 쓴 상태를 덮어쓴다 (#1328).
 * 상태 전이는 `transitionStatus` 로 한다. 이 메서드를 이름 그대로 적어 부르는 호출이 소스에 생기면 `jobStatusAtomic.test.js` 가 실패한다.
 */
imageGenerationJobSchema.methods.updateStatus = function(status, data = {}) {
  // cancelled 는 종결 상태 — worker 의 active/completed/failed 이벤트가 덮어쓰지 않음 (#521)
  if (this.status === 'cancelled' && status !== 'cancelled') {
    return this;
  }

  this.status = status;

  if (status === 'processing') {
    this.startedAt = new Date();
  } else if (status === 'completed' || status === 'failed') {
    this.completedAt = new Date();
    if (this.startedAt) {
      this.actualTime = this.completedAt - this.startedAt;
    }
  }
  
  if (data.progress !== undefined) {
    this.progress = data.progress;
  }
  
  if (data.error) {
    this.error = data.error;
  }
  
  if (data.comfyJobId) {
    this.comfyJobId = data.comfyJobId;
  }

  if (data.queueJobId) {
    this.queueJobId = String(data.queueJobId);
  }

  if (data.resultImages) {
    this.resultImages = data.resultImages;
  }

  if (data.resultVideos) {
    this.resultVideos = data.resultVideos;
  }
  if (data.resultAudios) {
    this.resultAudios = data.resultAudios;
  }

  // 비용 추정 (#364) — OpenAI 이미지 생성 worker 가 채움. 다른 provider 는 일단 null.
  if (data.usage) {
    this.usage = data.usage;
  }
  if (data.costEstimate) {
    this.costEstimate = data.costEstimate;
  }

  return this.save();
};

imageGenerationJobSchema.methods.incrementRetry = function() {
  this.retryCount += 1;
  return this.save();
};

imageGenerationJobSchema.methods.canRetry = function() {
  return this.retryCount < this.maxRetries;
};

imageGenerationJobSchema.index({ userId: 1, createdAt: -1 });
imageGenerationJobSchema.index({ status: 1, priority: -1, createdAt: 1 });
imageGenerationJobSchema.index({ workboardId: 1 });
// 채팅 화면이 대화의 작업을 읽는다 (#1282). 대부분의 작업에는 이 필드가 없다
imageGenerationJobSchema.index({ conversationId: 1, createdAt: -1 }, { sparse: true });

module.exports = mongoose.model('ImageGenerationJob', imageGenerationJobSchema);