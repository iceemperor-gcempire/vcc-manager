const User = require('../models/User');
const { val } = require('../utils/logError');
const { adminEmailList, isListedAdminEmail } = require('../utils/adminEmails');
const Group = require('../models/Group');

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
 * 지정 목록(`ADMIN_EMAILS`)에 없는 계정의 관리자 표시를 끈다 (#1454). 서버를 올릴 때와 백업을 복원한 뒤에 돈다.
 *
 * 관리자 여부는 계정 문서에 적혀 있고 요청마다 그 문서에서 읽는다. 목록에서 주소를 빼도, 그 계정이 다시 로그인하기 전에는
 * 적힌 값이 그대로였다 — 로그인하지 않는 쓰임(API 키)에는 기한이 없었다. 그래서 서버를 올릴 때도 맞춘다.
 *
 * - 끄기만 한다. 켜는 것은 그 계정이 로그인 · 가입할 때다 (User.updateAdminStatus — 목록에 있고 메일이 확인된 계정)
 * - 목록과 견주는 법은 로그인 때와 같다 (같은 함수 — utils/adminEmails 의 isListedAdminEmail)
 * - 목록이 비어 있으면 관리자가 없는 것이다 (로그인 때의 판정과 같다) — 관리자 표시가 모두 꺼진다
 * - 바꾸는 것은 관리자 표시와 기본 그룹이다. 계정 · 승인 상태 · 키는 그대로다 (꺼진 계정은 일반 사용자로 남는다)
 * - 꺼진 계정은 기본 그룹에 넣는다 (#1460) — 가입한 일반 사용자가 기본 그룹에 들어가는 것과 같다. **표시를 끄는 그 쓰기에서** 넣는다
 *   (기본 그룹이 아직 없으면 넣지 않는다 — 서버가 기본 그룹을 만들 때 그때의 일반 사용자를 모두 넣는다). 로그인 때 꺼지는 계정도 같다 (User.updateAdminStatus)
 * 실패하면 던진다.
 */
async function demoteUnlistedAdmins() {
  const listed = adminEmailList();
  const admins = await User.find({ isAdmin: true }).select('_id email').lean();
  const unlisted = admins.filter((user) => !isListedAdminEmail(user.email)).map((user) => user._id);
  let demoted = 0;
  if (unlisted.length > 0) {
    // 읽은 뒤에 관리자 표시가 꺼졌거나 주소가 목록의 주소로 바뀐 계정은 건드리지 않는다 — 두 조건을 쓰기에 다시 건다
    // 꺼지는 계정을 같은 쓰기에서 기본 그룹에 넣는다 (#1460). 기본 그룹이 아직 없는 설치에서는 표시만 끈다
    const change = { $set: { isAdmin: false } };
    const defaultGroup = await Group.findDefault();
    if (defaultGroup) change.$addToSet = { groupIds: defaultGroup._id };
    demoted = (await User.updateMany({ _id: { $in: unlisted }, isAdmin: true, email: { $nin: listed } }, change)).modifiedCount;
  }
  console.log(`[Migration] 관리자 지정 목록 맞추기: 목록의 주소 ${val(listed.length)} · 관리자 표시가 켜진 계정 ${val(admins.length)} · 목록에 없는 계정 ${val(unlisted.length)} · 끈 수 ${val(demoted)}`);
  if (listed.length === 0) console.warn('[Migration] 관리자 지정 목록(ADMIN_EMAILS)이 비어 있다 — 관리자 계정 없이 뜬다. 목록에 주소를 적고 서버를 다시 올린 뒤 그 계정으로 로그인하면 관리자가 된다');
  return { listed: listed.length, admins: admins.length, unlisted: unlisted.length, demoted };
}

/**
 * 백업을 복원한 뒤, 들어온 사용자 문서의 관리자 상태를 지금 설정에 맞춘다 (#1413).
 * - 백업의 관리자는 확인된 것으로 넘긴다 (서버를 올릴 때와 같다 — 넘기지 않으면 다음 로그인에서 권한을 잃는다)
 * - 지금의 ADMIN_EMAILS 에 없는 계정의 관리자 표시는 끈다 (백업 때의 목록이 지금과 다를 수 있다) — 서버를 올릴 때와 같은 함수다
 * 복원 전에 발급한 로그인 토큰은 사용자 문서를 넣는 쓰기에서 끊고(restoreService 의 복원 세대), 넣지 않은 계정은 여기서 끊는다.
 * 실패하면 던진다 — 복원이 끝난 것으로 보이면 안 된다. 다음 서버 시작 때 두 정리(확인으로 넘기기 · 목록에 없는 표시 끄기)가 다시 돌고,
 * 목록에 없는 관리자 표시는 그 계정이 로그인할 때도 꺼진다
 */
async function reconcileAdminsAfterRestore(sessionEpoch) {
  // 먼저 로그인을 끊는다: 복원이 넣지 않은 계정(백업에 없던 계정 · 병합에서 건너뛴 계정)에도 이번 복원의 세대를 적는다.
  // DB 를 복원했으면 그 전의 로그인은 계정을 가리지 않고 전부 끊는다. 넣은 계정은 넣을 때 이미 적었다.
  // 뒤의 관리자 정리가 실패해도 로그인은 이미 끊겨 있다
  let stamped = 0;
  if (typeof sessionEpoch === 'string' && sessionEpoch) {
    stamped = (await User.updateMany({ sessionEpoch: { $ne: sessionEpoch } }, { $set: { sessionEpoch } })).modifiedCount;
  }
  const verified = await verifyExistingAdmins();
  const { demoted } = await demoteUnlistedAdmins();
  console.log(`[복원] 관리자 상태 맞추기: 남은 계정의 로그인 끊음 ${val(stamped)} · 확인으로 넘김 ${val(verified.updated)} · 목록에 없어 끔 ${val(demoted)}`);
  return { verified: verified.updated, demoted, stamped };
}

/**
 * 세대 번호가 없는 옛 계정 문서에 0 을 적어 둔다 (#1413). 번호가 없는 문서를 읽어 둔 저장이 뒤늦게 도착하면
 * 기본값 0 을 함께 써서, 그 사이에 올린 번호를 되돌릴 수 있다.
 */
async function ensureTokenVersion() {
  const version = await User.updateMany({ tokenVersion: { $exists: false } }, { $set: { tokenVersion: 0 } });
  // 복원 세대도 같다 — 값이 없는 문서를 읽어 둔 저장이 뒤늦게 빈 값을 써서, 복원이 적은 세대를 지우지 않게
  const epoch = await User.updateMany({ sessionEpoch: { $exists: false } }, { $set: { sessionEpoch: '' } });
  console.log(`[Migration] 로그인 토큰 세대 채우기: 번호 ${val(version.modifiedCount)} · 복원 세대 ${val(epoch.modifiedCount)}`);
  return version.modifiedCount + epoch.modifiedCount;
}

module.exports = verifyExistingAdmins;
module.exports.ensureTokenVersion = ensureTokenVersion;
module.exports.reconcileAdminsAfterRestore = reconcileAdminsAfterRestore;
module.exports.demoteUnlistedAdmins = demoteUnlistedAdmins;
