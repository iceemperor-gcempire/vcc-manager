const mongoose = require('mongoose');

// 히스토리 기록을 어디까지 만들어 두었는가 (#1348).
//
// **백업에 넣지 않는다** (backupCollections 에 없다). 히스토리 기록도 백업에 없으므로, 이 표시가 백업에 들어가면
// "기록은 없는데 다 만들었다고 적힌" DB 가 복원된다. 복원이 덮어쓸 수 없는 곳에 둔다.
const historyStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, default: 'build' },
  // 이 판(services/historyKinds 의 ROW_VERSION)까지 만들어져 있다
  builtVersion: { type: Number, default: 0 },
  // 원본이 통째로 바뀌었다(복원) — 있는 기록까지 원본대로 다시 써야 한다. 다시 쓰기가 끝나면 내린다
  needsFull: { type: Boolean, default: false },
}, { timestamps: true });

module.exports = mongoose.model('HistoryState', historyStateSchema);
