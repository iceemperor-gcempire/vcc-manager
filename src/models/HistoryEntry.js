const mongoose = require('mongoose');

// 작업 히스토리의 한 줄 (#1348).
//
// 히스토리는 독립된 한 컬렉션이고, 각 줄은 원본(생성 작업 · 대화 · 실행)을 참조한다. 여기에는
// **목록을 거르고 · 정렬하고 · 세고 · 찾는 데 필요한 것만** 둔다. 화면에 보이는 나머지(상태, 결과물, 진행률 …)는
// 원본에서 붙인다 — 상태를 여기 복제하지 않는다 (바뀌는 곳이 스무 곳 남짓이라 복제하면 어긋난다).
//
// 줄은 원본에서 언제든 다시 만들 수 있다 (services/historyService 의 reconcile). 백업에 넣지 않는다.

const HISTORY_KINDS = Object.freeze(['generation', 'conversation', 'chat', 'pipelineRun', 'sequenceRun']);
const HISTORY_MEDIA_TYPES = Object.freeze(['image', 'video', 'audio', 'text', 'pipeline']);

const historyEntrySchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  kind: { type: String, enum: HISTORY_KINDS, required: true },
  // 원본 문서의 id. 어느 컬렉션인지는 kind 가 정한다 (services/historyKinds)
  refId: { type: mongoose.Schema.Types.ObjectId, required: true },
  // 탭과 건수의 기준. 생성 작업은 작업판의 출력 종류로 만들 때 정한다 — 결과물로 판정하지 않는다
  mediaType: { type: String, enum: HISTORY_MEDIA_TYPES, required: true },
  // 원본의 생성 시각. 목록의 정렬 기준
  occurredAt: { type: Date, required: true },
  // 검색용 글 (프롬프트 · 메모 · 제목 …). 원본에서 고쳐지는 곳은 메모 수정과 채팅 제목 변경뿐이다
  searchText: { type: String, default: '' },
  // 다른 줄에 딸린 것이라 목록에 내지 않는다 (작업 절차 단계의 작업 · 대화)
  hidden: { type: Boolean, default: false },
  // 이 줄을 만든 규칙의 판 (services/historyKinds 의 ROW_VERSION). 규칙이 바뀌면 맞추기가 옛 판의 줄을 다시 쓴다
  v: { type: Number, default: 0 },
}, { timestamps: true });

historyEntrySchema.index({ kind: 1, refId: 1 }, { unique: true });
historyEntrySchema.index({ userId: 1, hidden: 1, occurredAt: -1, _id: -1 });
historyEntrySchema.index({ userId: 1, hidden: 1, mediaType: 1, occurredAt: -1, _id: -1 });

module.exports = mongoose.model('HistoryEntry', historyEntrySchema);
module.exports.HISTORY_KINDS = HISTORY_KINDS;
module.exports.HISTORY_MEDIA_TYPES = HISTORY_MEDIA_TYPES;
