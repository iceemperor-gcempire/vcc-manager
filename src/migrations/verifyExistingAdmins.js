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

module.exports = verifyExistingAdmins;
