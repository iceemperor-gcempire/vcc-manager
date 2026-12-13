#!/usr/bin/env node
/**
 * 문서용 스크린샷 캡처 (#604)
 *
 * 실행 중인 인스턴스에 로그인해 문서에 쓰는 화면을 docs/images/ 로 캡처한다.
 * 관리자 말고, 문서에 보여도 되는 작업판만 쓸 수 있는 일반 계정으로 찍는다 — 화면에 그 계정이
 * 쓸 수 있는 작업판 · 서버 이름이 나온다. 찍은 뒤 한 장씩 열어 내부 주소 · 머신 이름이 없는지 본다.
 * 비밀번호는 스크립트에 박지 않고 런타임 환경변수로 전달한다.
 *
 *   SHOT_EMAIL=demo@example.com SHOT_PASSWORD='...' \
 *   SHOT_BASE_URL=http://localhost:8136 \
 *   node scripts/capture-docs-screenshots.js
 *
 * 의존: @playwright/test (chromium 설치 필요 — npx playwright install chromium)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('@playwright/test');

const BASE = process.env.SHOT_BASE_URL || 'http://localhost:8136';
const EMAIL = process.env.SHOT_EMAIL;
const PASSWORD = process.env.SHOT_PASSWORD;
const OUT_DIR = path.resolve(__dirname, '..', 'docs', 'images');

// 로그인하면 서버가 쿠키를 심는다 (#1417) — 그 쿠키의 이름 · 값을 그대로 쓴다 (https 설치본은 이름이 다르다)
async function signIn() {
  const res = await fetch(`${BASE}/api/auth/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-VCC-Request': '1' },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
  });
  if (!res.ok) throw new Error(`signin 실패 (${res.status})`);
  const line = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).find((item) => /vcc_session=/.test(item));
  if (!line) throw new Error('signin 응답에 로그인 쿠키 없음');
  const [pair] = line.split(';');
  const at = pair.indexOf('=');
  return { name: pair.slice(0, at), value: pair.slice(at + 1) };
}

async function listProjectIds(session) {
  try {
    const res = await fetch(`${BASE}/api/projects`, { headers: { Cookie: `${session.name}=${session.value}`, 'X-VCC-Request': '1' } });
    if (!res.ok) return [];
    const json = await res.json();
    const items = json?.data?.projects || json?.data?.items || json?.projects || [];
    return items.map((p) => p._id).filter(Boolean);
  } catch { return []; }
}

async function listChatSessionIds(session) {
  try {
    const res = await fetch(`${BASE}/api/chat/sessions`, { headers: { Cookie: `${session.name}=${session.value}`, 'X-VCC-Request': '1' } });
    if (!res.ok) return [];
    const json = await res.json();
    const items = json?.data?.sessions || json?.sessions || [];
    return items.map((c) => c._id || c.id).filter(Boolean);
  } catch { return []; }
}

async function main() {
  if (!EMAIL || !PASSWORD) {
    console.error('SHOT_EMAIL / SHOT_PASSWORD 환경변수가 필요합니다.');
    process.exit(2);
  }
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const session = await signIn();
  const projectIds = await listProjectIds(session);
  const chatIds = await listChatSessionIds(session);

  // 문서에 쓰는 화면만 찍는다 (#1373). 대시보드는 그 설치본의 서버 이름을 모두 보여 주고,
  // 프로젝트 목록은 공용 프로젝트를 보여 줘서 문서에 싣지 않는다 — 찍을 계정의 그룹을 좁혀도 남는다
  const shots = [
    { name: 'workboards', path: '/workboards' },
  ];
  // 채팅은 가장 최근 대화를 연다 — 대화가 없으면 빈 채팅 화면
  shots.push({ name: 'chat', path: chatIds[0] ? `/chat/${chatIds[0]}` : '/chat' });
  if (projectIds[0]) shots.push({ name: 'pipeline', path: `/projects/${projectIds[0]}` });

  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const url = new URL(BASE);
  // 서버가 심은 것과 같은 경로로 넣는다 (https 는 /, http 는 /api)
  const secure = url.protocol === 'https:';
  await context.addCookies([{ ...session, domain: url.hostname, path: secure ? '/' : '/api', httpOnly: true, secure, sameSite: 'Lax' }]);

  const page = await context.newPage();
  const done = [];
  for (const shot of shots) {
    try {
      await page.goto(`${BASE}${shot.path}`, { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForTimeout(1500); // 차트/이미지 로드 여유
      const file = path.join(OUT_DIR, `${shot.name}.png`);
      await page.screenshot({ path: file });
      done.push(`${shot.name} → docs/images/${shot.name}.png`);
      console.log(`✅ ${shot.name}`);
    } catch (e) {
      console.error(`⚠️ ${shot.name} 캡처 실패: ${e.message}`);
    }
  }

  await browser.close();
  console.log(`\n캡처 완료 (${done.length}/${shots.length}):\n  ${done.join('\n  ')}`);
}

main().catch((e) => { console.error(`ERR ${e.message}`); process.exit(1); });
