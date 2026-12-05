// e2e 테스트용 회원가입 / 로그인 helper (#359).
// 매 실행마다 unique email 로 사용자 자동 생성 — DB 격리 환경 없이도 충돌 없음.

function uniqueEmail(prefix = 'e2e') {
  const ts = Date.now();
  const rnd = Math.random().toString(36).slice(2, 8);
  // .test 등 일부 TLD 는 joi email 검증에서 reject — example.com 사용
  return `${prefix}-${ts}-${rnd}@example.com`;
}

function uniqueNickname(prefix = 'e2e') {
  const ts = Date.now().toString().slice(-6);
  const rnd = Math.random().toString(36).slice(2, 6);
  return `${prefix}_${ts}${rnd}`;
}

const { execFileSync } = require('child_process');
const path = require('path');

/**
 * 백엔드 컨테이너에서 테스트 관리자 지정 명령을 실행한다 (src/scripts/grantTestAdmin.js).
 * 다른 방식으로 띄운 백엔드라면 E2E_BACKEND_EXEC 에 "컨테이너 안에서 명령을 실행하는 앞부분"을 적는다
 * (기본: docker compose exec -T -e ALLOW_TEST_ADMIN=1 backend). 원격 서버를 대상으로 돌릴 때는 그 서버의 백엔드를 가리켜야 한다.
 */
function grantTestAdmin(email) {
  const prefix = (process.env.E2E_BACKEND_EXEC || 'docker compose exec -T -e ALLOW_TEST_ADMIN=1 backend').split(/\s+/).filter(Boolean);
  execFileSync(prefix[0], [...prefix.slice(1), 'node', 'src/scripts/grantTestAdmin.js', email, '--apply'], {
    cwd: path.join(__dirname, '..', '..'),
    stdio: 'pipe',
    timeout: 30000,
  });
}

// 화면이 붙이는 헤더 — 키 없이 보내는 쓰기 요청에 필요하다 (#1417)
const BROWSER_HEADER = { 'X-VCC-Request': '1' };

/**
 * API 직접 호출로 회원가입. UI signup 페이지보다 빠르고 안정적.
 * 가입은 로그인이 아니다 — 로그인은 loginViaAPI 로 따로 한다.
 * 반환: { email, password, nickname, user }
 */
async function signupViaAPI(request, overrides = {}) {
  const email = overrides.email || uniqueEmail();
  const password = overrides.password || 'TestPass!23';
  const nickname = overrides.nickname || uniqueNickname();
  const response = await request.post('/api/auth/signup', {
    headers: BROWSER_HEADER,
    data: { email, password, confirmPassword: password, nickname },
  });
  if (!response.ok()) {
    const body = await response.text();
    throw new Error(`Signup failed (${response.status()}): ${body}`);
  }
  const json = await response.json();
  // 가입한 계정을 승인된 관리자로 만든다 (#1413) — 백엔드 컨테이너에서 테스트용 명령을 실행한다.
  if (overrides.admin !== false) grantTestAdmin(email);
  return { email, password, nickname, user: json.user, signupBody: json };
}

/** 백엔드 컨테이너에서 명령을 실행하는 앞부분 (grantTestAdmin 과 같은 설정을 쓴다) */
const backendExec = () => (process.env.E2E_BACKEND_EXEC || 'docker compose exec -T -e ALLOW_TEST_ADMIN=1 backend').split(/\s+/).filter(Boolean);

const MINT_SESSION = `const mongoose=require('mongoose');const User=require('./src/models/User');const {generateJWT}=require('./src/middleware/auth');
(async()=>{await mongoose.connect(process.env.MONGODB_URI);const u=await User.findOne({email:process.argv[1]});if(!u)process.exit(3);
process.stdout.write(generateJWT(u));await mongoose.disconnect();})().catch(()=>process.exit(1));`;

/**
 * 브라우저 컨텍스트를 그 계정으로 로그인한 상태로 만든다 (#1417).
 *
 * 로그인 화면(또는 /auth/signin)을 거치지 않는다 — 로그인하면 관리자 여부가 ADMIN_EMAILS 기준으로 다시 정해져
 * 테스트 관리자가 풀린다. 대신 백엔드 컨테이너에서 그 계정의 로그인을 발급해, 서버가 심는 것과 같은 쿠키로 넣는다.
 * 서버에서 명령을 실행할 수 있어야 하는 테스트용 경로다. 로그인 화면 자체를 보려면 signinViaUI 를 쓴다.
 */
async function loginViaAPI(context, { email }, baseURL) {
  const prefix = backendExec();
  const token = execFileSync(prefix[0], [...prefix.slice(1), 'node', '-e', MINT_SESSION, email], {
    cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000,
  }).trim();
  if (token.split('.').length !== 3) throw new Error('로그인을 발급하지 못했다');
  const url = new URL(baseURL || process.env.E2E_BASE_URL || 'http://localhost:8136');
  const secure = url.protocol === 'https:';
  // 서버가 심는 쿠키와 같은 이름 · 경로 · 속성 (src/middleware/sessionCookie.js) — 경로가 다르면 서버의 로그아웃이 지우지 못하고,
  // 서버가 새로 심은 쿠키와 겹쳐 인증이 거절된다
  await context.addCookies([{
    name: secure ? '__Host-vcc_session' : 'vcc_session', value: token, domain: url.hostname, path: secure ? '/' : '/api',
    httpOnly: true, secure, sameSite: 'Lax',
  }]);
}

/**
 * UI 로 로그인 — signin 페이지의 input 필드 클릭/타이핑.
 * 시간이 더 걸리므로, 화면 흐름 자체를 보려는 것이 아니면 loginViaAPI 를 쓴다.
 */
async function signinViaUI(page, { email, password }) {
  await page.goto('/login');
  await page.getByLabel(/이메일|email/i).fill(email);
  await page.getByLabel(/비밀번호|password/i).first().fill(password);
  await page.getByRole('button', { name: /로그인|sign\s*in/i }).click();
  await page.waitForURL(/\/(dashboard|workboards|$)/);
}

/**
 * 회원가입 + 로그인 — page 의 컨텍스트를 로그인 상태로 만든다.
 */
async function authenticatedSession(page, request, baseURL) {
  const account = await signupViaAPI(request);
  await loginViaAPI(page.context(), account, baseURL);
  return account;
}

module.exports = {
  grantTestAdmin,
  uniqueEmail,
  uniqueNickname,
  BROWSER_HEADER,
  signupViaAPI,
  loginViaAPI,
  signinViaUI,
  authenticatedSession,
};
