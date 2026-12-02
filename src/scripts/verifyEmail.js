#!/usr/bin/env node
/**
 * 계정의 메일 소유를 서버에서 확인 처리한다 (#1413).
 *
 * 관리자 권한은 ADMIN_EMAILS 에 적힌 주소이고 메일 소유가 확인된 계정에만 주어진다.
 * 메일 서버나 Google 로그인을 쓰지 않는 설치에서는, 서버에 들어올 수 있는 사람이 이 명령으로 확인해 준다:
 *
 *   docker compose exec backend node src/scripts/verifyEmail.js <메일 주소>          # 무엇이 바뀔지 본다
 *   docker compose exec backend node src/scripts/verifyEmail.js <메일 주소> --apply  # 확인 처리한다
 *
 * 그 주소로 가입한 계정이 본인의 것인지 확인한 뒤에 실행한다 — 남이 먼저 그 주소로 가입해 두었을 수 있다.
 * 처리한 뒤 그 계정으로 다시 로그인하면 관리자 권한이 붙는다.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { logError, val, logFields } = require('../utils/logError');
const User = require('../models/User');

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const email = (args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();
  if (!/^[^\s@]{1,64}@[^\s@]{1,255}$/.test(email)) {
    console.log('사용법: node src/scripts/verifyEmail.js <메일 주소> [--apply]');
    process.exitCode = 2;
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI);
  const users = await User.find({ email }).select('email nickname authProvider isEmailVerified isAdmin approvalStatus createdAt');
  console.log(`찾은 계정 ${val(users.length)}개`);
  if (users.length !== 1) {
    if (users.length === 0) console.log('그 주소로 가입한 계정이 없다 — 먼저 가입한다');
    else console.log('같은 주소의 계정이 여럿이다 — 처리하지 않는다');
    process.exitCode = 1;
    return;
  }
  const [user] = users;
  console.log(`계정: ${logFields({ nickname: user.nickname, authProvider: user.authProvider, createdAt: user.createdAt, isEmailVerified: user.isEmailVerified, approvalStatus: user.approvalStatus })}`);
  const inList = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).includes(String(user.email).toLowerCase());
  if (inList) console.log('ADMIN_EMAILS 에 있는 주소다 — 확인 처리하면 다음 로그인부터 관리자다');
  else console.log('ADMIN_EMAILS 에 없는 주소다 — 확인 처리해도 관리자가 되지는 않는다');
  if (user.isEmailVerified === true) { console.log('이미 확인된 계정이다 — 바꿀 것이 없다'); return; }
  if (!apply) { console.log('바꾸지 않았다 — 확인 처리하려면 --apply 를 붙인다'); return; }
  user.isEmailVerified = true;
  await user.save();
  console.log('확인 처리했다');
}

main()
  .catch((err) => { logError('메일 확인 처리 실패:', err); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => {}));
