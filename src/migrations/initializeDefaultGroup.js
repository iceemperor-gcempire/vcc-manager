const Group = require('../models/Group');
const User = require('../models/User');
const { logError, val } = require('../utils/logError');

// 기본 그룹 (#198 · #1460).
//
// 기본 그룹이 없으면 하나 만들고, **서버가 만든 그 그룹에 한 번만** 그때 있던 일반 사용자 전원을 넣는다.
// 그 뒤로는 서버를 시작해도 구성원을 건드리지 않는다 — 관리자가 기본 그룹에서 뺀 사용자는 빠진 채로 남는다.
//
// 한 번인지는 그룹 문서의 `membersSeeded` 가 정한다: 만들 때 false, 다 넣은 뒤 true.
// 넣다가 실패하거나 서버가 멈추면 false 로 남아 다음 시작 때 다시 넣는다.
// 그 칸이 없는 그룹(관리자가 기본으로 지정한 그룹 · 이 칸이 생기기 전에 만들어진 기본 그룹)에는 넣지 않는다.
//
// 일반 사용자가 기본 그룹에 들어가는 때는 셋이다: 여기(서버가 기본 그룹을 만들 때), 가입할 때(routes/auth.js · config/passport.js),
// 관리자 표시가 꺼질 때(models/User 의 updateAdminStatus · migrations/verifyExistingAdmins 의 demoteUnlistedAdmins — 표시를 끄는 그 쓰기에서 넣는다).
//
// 따로 하나: **그룹 목록(`groupIds`)이 아예 없는 일반 사용자 문서**는 시작할 때마다 `[기본 그룹]` 으로 맞춘다.
// 그룹이 생기기 전의 문서다 (옛 백업에서 복원한 계정 등). 관리자가 뺀 사용자의 문서에는 목록이 있다(빈 목록이거나 다른 그룹) — 여기에 닿지 않는다.
// 작업판의 같은 규칙은 assignDefaultGroupToWorkboards 에 있다 (접근 그룹 칸이 없는 작업판만 채운다)
const NO_GROUP_LIST = { isAdmin: { $ne: true }, $expr: { $in: [{ $type: '$groupIds' }, ['missing', 'null']] } };
async function initializeDefaultGroup() {
  try {
    let defaultGroup = await Group.findDefault();
    if (!defaultGroup) {
      defaultGroup = await Group.create({
        name: '기본',
        description: '신규 사용자가 자동으로 가입되는 기본 그룹. 마이그레이션 시점의 모든 작업판도 이 그룹에 자동 할당됨.',
        permissions: [],
        isDefault: true,
        membersSeeded: false,
        createdBy: null
      });
      console.log(`[Migration] 기본 그룹 생성 (id: ${val(defaultGroup._id)})`);
    }

    // 그룹 목록이 없는 옛 문서를 먼저 맞춘다 — 아래의 채우기($addToSet)는 목록이 null 인 문서에서 실패한다
    const legacy = await User.updateMany(NO_GROUP_LIST, { $set: { groupIds: [defaultGroup._id] } });
    if (legacy.modifiedCount > 0) console.log(`[Migration] 그룹 목록이 없던 일반 사용자 문서를 기본 그룹으로 맞춤: ${val(legacy.modifiedCount)}명`);

    if (defaultGroup.membersSeeded !== false) {
      console.log(`[Migration] 기본 그룹 이미 존재 (id: ${val(defaultGroup._id)}) — 구성원은 그대로 둔다`);
      return { created: false, joined: 0, legacy: legacy.modifiedCount };
    }

    const result = await User.updateMany(
      { isAdmin: { $ne: true }, groupIds: { $ne: defaultGroup._id } },
      { $addToSet: { groupIds: defaultGroup._id } }
    );
    await Group.updateOne({ _id: defaultGroup._id, membersSeeded: false }, { $set: { membersSeeded: true } });
    console.log(`[Migration] 기본 그룹에 그때 있던 일반 사용자를 넣음: ${val(result.modifiedCount)}명`);
    return { created: true, joined: result.modifiedCount, legacy: legacy.modifiedCount };
  } catch (error) {
    logError(`[Migration] 기본 그룹 초기화 오류:`, error);
    return { created: false, joined: 0, legacy: 0, failed: true };
  }
}

module.exports = initializeDefaultGroup;
