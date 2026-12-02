const crypto = require('crypto');
const User = require('../models/User');
const { val } = require('../utils/logError');

// 관리자 지정에 "메일 소유 확인"을 요구하게 되면서(#1413), 이미 관리자인 계정을 확인된 것으로 넘긴다.
// 넘기지 않으면 지금의 관리자가 다음 로그인에서 권한을 잃는다 — 메일 서버 없이 운영하는 설치는 되찾을 길도 없다.
// 다시 돌려도 결과가 같다: 이 변경 뒤로는 확인되지 않은 계정이 관리자가 될 수 없으므로 대상이 생기지 않는다.
async function verifyExistingAdmins() {
  const filter = { isAdmin: true, isEmailVerified: { $ne: true } };
  const found = await User.countDocuments(filter);
  if (found === 0) {
    console.log('[Migration] 관리자 메일 확인 넘기기: 대상 없음 (찾은 수 0)');
    return { found: 0, updated: 0 };
  }
  const result = await User.updateMany(filter, { $set: { isEmailVerified: true } });
  console.log(`[Migration] 관리자 메일 확인 넘기기: 찾은 수 ${val(found)} · 고친 수 ${val(result.modifiedCount)}`);
  return { found, updated: result.modifiedCount };
}

/**
 * 백업을 복원한 뒤, 들어온 사용자 문서의 관리자 상태를 지금 설정에 맞춘다 (#1413).
 * - 백업의 관리자는 확인된 것으로 넘긴다 (서버를 올릴 때와 같다 — 넘기지 않으면 다음 로그인에서 권한을 잃는다)
 * - 지금의 ADMIN_EMAILS 에 없는 계정의 관리자 표시는 끈다 (백업 때의 목록이 지금과 다를 수 있다)
 * - 복원 전에 발급한 로그인 토큰은 전부 끊는다 — 같은 id 의 계정이 다른 사람의 것으로 바뀌었을 수 있다.
 *   세대 번호는 백업 시점의 값으로 돌아가므로 번호를 올려서는 끊기지 않는다(올린 값이 옛 토큰의 번호와 같아질 수 있다).
 *   복원할 때마다 새로 만든 무작위 값(복원 세대)을 모든 계정에 적는다
 * 하나라도 실패하면 던진다 — 복원이 끝난 것으로 보이면 안 된다
 */
async function reconcileAdminsAfterRestore() {
  const verified = await verifyExistingAdmins();
  const adminEmails = (process.env.ADMIN_EMAILS || '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean);
  const demoted = await User.updateMany({ isAdmin: true, email: { $nin: adminEmails } }, { $set: { isAdmin: false } });
  const revoked = await User.updateMany({}, { $set: { sessionEpoch: crypto.randomUUID() } });
  console.log(`[복원] 관리자 상태 맞추기: 확인으로 넘김 ${val(verified.updated)} · 목록에 없어 끔 ${val(demoted.modifiedCount)} · 로그인 토큰 끊음 ${val(revoked.modifiedCount)}`);
  return { verified: verified.updated, demoted: demoted.modifiedCount, revoked: revoked.modifiedCount };
}

/**
 * 세대 번호가 없는 옛 계정 문서에 0 을 적어 둔다 (#1413). 번호가 없는 문서를 읽어 둔 저장이 뒤늦게 도착하면
 * 기본값 0 을 함께 써서, 그 사이에 올린 번호를 되돌릴 수 있다.
 */
async function ensureTokenVersion() {
  const result = await User.updateMany({ tokenVersion: { $exists: false } }, { $set: { tokenVersion: 0 } });
  console.log(`[Migration] 로그인 토큰 세대 채우기: 고친 수 ${val(result.modifiedCount)}`);
  return result.modifiedCount;
}

module.exports = verifyExistingAdmins;
module.exports.ensureTokenVersion = ensureTokenVersion;
module.exports.reconcileAdminsAfterRestore = reconcileAdminsAfterRestore;
