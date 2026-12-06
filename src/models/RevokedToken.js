const mongoose = require('mongoose');

// 로그아웃한 로그인 토큰의 목록 (#1413).
//
// 로그아웃은 그 브라우저의 토큰 하나만 끊는다. 토큰마다 고유 번호(jti)를 싣고, 로그아웃한 것의 번호를
// 그 토큰이 만료될 때까지 여기에 둔다 — 검증할 때 번호가 여기 있으면 받지 않는다.
// 토큰 자체는 저장하지 않는다. 만료 시각이 지난 문서는 MongoDB 가 지운다.
// 백업 대상이 아니다: 복원하면 복원 전의 토큰은 어차피 전부 끊긴다.
const revokedTokenSchema = new mongoose.Schema({
  _id: { type: String },            // jti
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: Date.now },
}, { versionKey: false });

revokedTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('RevokedToken', revokedTokenSchema);
