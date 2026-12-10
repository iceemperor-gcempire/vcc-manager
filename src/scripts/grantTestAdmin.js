#!/usr/bin/env node
/**
 * 테스트 계정을 승인된 관리자로 만든다 — 개발 · e2e 테스트용 (#1413).
 *
 *   docker compose exec -T -e ALLOW_TEST_ADMIN=1 backend node src/scripts/grantTestAdmin.js <메일 주소> --apply
 *
 * 가입 요청에 딸린 헤더로 관리자를 만들던 방식을 없애고 이 명령으로 바꿨다. 네트워크로는 부를 수 없고,
 * 서버에서 명령을 실행할 수 있는 사람만 쓸 수 있다.
 *
 * - 주소가 @example.com 으로 끝나는 계정만 받는다. 이 도메인은 문서 · 테스트용으로 예약돼 있어 실제 사람의 계정일 수 없다.
 * - 관리자 권한은 그 계정의 다음 로그인 때, 그리고 서버를 다시 올릴 때 ADMIN_EMAILS 기준으로 다시 정해진다 (#1454 —
 *   목록에 없는 테스트 계정의 관리자 표시는 백엔드를 다시 띄우면 꺼진다). 그래서 테스트는 로그인 화면을 거치지 않고
 *   서버에서 그 계정의 로그인을 발급해 쓴다 (e2e/helpers/auth.js 의 loginViaAPI).
 * - ALLOW_TEST_ADMIN=1 을 명령에 붙여야 돈다 — 운영 중인 서버에서 실수로 돌리지 않게.
 * - 운영 중인 서버에서 쓰지 않는다. 실제 관리자는 docs/INSTALLATION.md 의 "첫 관리자 만들기"를 따른다.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { logError, val } = require('../utils/logError');
const User = require('../models/User');

const TEST_DOMAIN = '@example.com';

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const email = (args.find((a) => !a.startsWith('--')) || '').trim().toLowerCase();
  if (process.env.ALLOW_TEST_ADMIN !== '1') {
    console.log('테스트용 명령이다 — ALLOW_TEST_ADMIN=1 을 붙여야 돈다 (운영 중인 서버에서는 쓰지 않는다)');
    process.exitCode = 2;
    return;
  }
  // 주소의 꼴도 본다: 평범한 이름@example.com
  if (!/^[a-z0-9._+-]{1,64}@example\.com$/.test(email)) {
    console.log('테스트 계정(@example.com)만 받는다');
    process.exitCode = 2;
    return;
  }
  await mongoose.connect(process.env.MONGODB_URI);
  const users = await User.find({ email }).select('email isAdmin approvalStatus isEmailVerified groupIds');
  console.log(`찾은 계정 ${val(users.length)}개`);
  if (users.length !== 1) { process.exitCode = 1; return; }
  if (!apply) { console.log('바꾸지 않았다 — 적용하려면 --apply 를 붙인다'); return; }
  const [user] = users;
  user.isAdmin = true;
  user.isEmailVerified = true;
  user.approvalStatus = 'approved';
  user.approvedAt = new Date();
  user.groupIds = [];   // 관리자는 그룹과 무관하다 (가입 경로와 같게)
  await user.save();
  console.log('테스트 관리자로 만들었다');
}

main()
  .catch((err) => { logError('테스트 관리자 지정 실패:', err); process.exitCode = 1; })
  .finally(() => mongoose.disconnect().catch(() => {}));
