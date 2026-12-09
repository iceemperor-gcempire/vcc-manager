#!/usr/bin/env node
/**
 * env-doctor (#600)
 *
 * .env.example 을 기준 스키마로 실제 .env 를 진단/보정한다.
 *
 *   node scripts/env-doctor.js                 # 진단만 (dev: .env.example → .env)
 *   node scripts/env-doctor.js --prod          # 진단만 (.env.production.example → .env.production)
 *   node scripts/env-doctor.js --fix           # 누락 키를 .env 끝에 추가(기존값 보존, .env.bak 백업)
 *   node scripts/env-doctor.js --fix --generate-secrets   # 누락 키를 추가하면서 빈 시크릿(*_SECRET/*_ENCRYPTION_KEY)을 만들고,
 *                                                         # 서버가 켤 때 요구하는 두 값(JWT_SECRET · BACKUP_ENCRYPTION_KEY)은
 *                                                         # 파일에 이미 있어도 비어 있거나 예시 값 그대로면 새로 만든다 (#1409)
 *   node scripts/env-doctor.js --example <path> --file <path>   # 경로 직접 지정
 *
 * 원칙: 기존 값/주석은 건드리지 않는다. 알 수 없는 키는 삭제하지 않고 경고만 한다.
 * 예외는 하나다 — `--fix --generate-secrets` 일 때, 위의 두 값이 비어 있거나 예시 값 그대로인 줄 (직접 넣은 값은 짧아도 바꾸지 않는다).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const valOf = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

const isProd = has('--prod');
const doFix = has('--fix');
const genSecrets = has('--generate-secrets');

const root = path.resolve(__dirname, '..');
const examplePath = valOf('--example') || path.join(root, isProd ? '.env.production.example' : '.env.example');
const targetPath = valOf('--file') || path.join(root, isProd ? '.env.production' : '.env');

const SECRET_RE = /(_SECRET|_ENCRYPTION_KEY)$/i;

// 서버가 켤 때 보는 값과 같은 기준으로 본다 (src/config/startupSecrets.js)
const { startupSecretProblems, jwtSecretProblem } = require('../src/config/startupSecrets');
// 예시 설정 파일에 적혀 있는 암호화 키의 자리 표시 글
const EXAMPLE_ENCRYPTION_KEYS = ['CHANGE_THIS_TO_64_HEX_CHARS_KEY'];
// 그 값을 새로 만들어도 되는가 — 비어 있거나 예시 값 그대로일 때만. 직접 넣은 값은 바꾸지 않는다
const REPLACEABLE = {
  JWT_SECRET: (value) => ['missing', 'example'].includes(jwtSecretProblem({ JWT_SECRET: value })),
  BACKUP_ENCRYPTION_KEY: (value) => value === '' || EXAMPLE_ENCRYPTION_KEYS.includes(value),
};

const C = { red: '\x1b[31m', yellow: '\x1b[33m', dim: '\x1b[2m', green: '\x1b[32m', cyan: '\x1b[36m', reset: '\x1b[0m', bold: '\x1b[1m' };
const paint = (c, s) => `${c}${s}${C.reset}`;

// KEY=VALUE 라인을 파싱 (주석/빈 줄 제외). 값에 = 가 있어도 첫 = 만 분리.
function parseEnvKeys(content) {
  const map = new Map();
  for (const line of content.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq < 0) continue;
    const key = t.slice(0, eq).trim();
    const value = t.slice(eq + 1).trim();
    if (key) map.set(key, value);
  }
  return map;
}

// example 을 순서대로 파싱해 각 키에 직전 주석 블록을 붙인다.
function parseExample(content) {
  const entries = [];
  let comments = [];
  for (const line of content.split('\n')) {
    const t = line.trim();
    if (t.startsWith('#')) { comments.push(line); continue; }
    if (!t) { comments = []; continue; }
    const eq = t.indexOf('=');
    if (eq < 0) { comments = []; continue; }
    const key = t.slice(0, eq).trim();
    const exampleValue = t.slice(eq + 1).trim();
    entries.push({ key, exampleValue, comments });
    comments = [];
  }
  return entries;
}

function main() {
  if (!fs.existsSync(examplePath)) {
    console.error(paint(C.red, `❌ 기준 파일이 없습니다: ${examplePath}`));
    process.exit(2);
  }
  const exampleEntries = parseExample(fs.readFileSync(examplePath, 'utf8'));
  const exampleKeys = new Set(exampleEntries.map((e) => e.key));

  const targetExists = fs.existsSync(targetPath);
  const targetContent = targetExists ? fs.readFileSync(targetPath, 'utf8') : '';
  const targetMap = parseEnvKeys(targetContent);

  console.log(paint(C.bold, `\nenv-doctor — 기준: ${path.basename(examplePath)} / 대상: ${path.basename(targetPath)}${targetExists ? '' : ' (없음)'}\n`));

  const missing = exampleEntries.filter((e) => !targetMap.has(e.key));
  const emptyRequired = exampleEntries.filter((e) => targetMap.has(e.key) && targetMap.get(e.key) === '' && e.exampleValue !== '');
  const unknown = [...targetMap.keys()].filter((k) => !exampleKeys.has(k));
  const emptySecrets = exampleEntries.filter(
    (e) => SECRET_RE.test(e.key) && (!targetMap.has(e.key) || targetMap.get(e.key) === '')
  );

  if (missing.length) {
    console.log(paint(C.red, `🔴 누락된 키 (${missing.length})`));
    missing.forEach((e) => console.log(`   ${e.key}`));
  }
  if (emptyRequired.length) {
    console.log(paint(C.yellow, `🟡 비어 있는데 기본값이 있던 키 (${emptyRequired.length}) — 확인 필요`));
    // 시크릿 키의 예시 값은 화면에 내지 않는다 — 기준 파일로 실제 설정 파일을 준 경우에 값이 찍히지 않게
    emptyRequired.forEach((e) => console.log(`   ${e.key}${SECRET_RE.test(e.key) ? '' : `  ${paint(C.dim, `(예시값: ${e.exampleValue})`)}`}`));
  }
  if (unknown.length) {
    console.log(paint(C.dim, `⚪ 기준에 없는 키 (${unknown.length}) — 오타/구 변수일 수 있음 (삭제 안 함)`));
    unknown.forEach((k) => console.log(paint(C.dim, `   ${k}`)));
  }
  if (emptySecrets.length) {
    console.log(paint(C.cyan, `🔑 비어 있는 시크릿 키 (${emptySecrets.length}) — \`openssl rand -hex 32\` 또는 --generate-secrets`));
    emptySecrets.forEach((e) => console.log(`   ${e.key}`));
  }
  if (!missing.length && !emptyRequired.length && !unknown.length && !emptySecrets.length) {
    console.log(paint(C.green, '✅ .env 가 기준 스키마와 일치합니다.'));
  }

  // 이 값으로 서버가 켜지는가 (#1409) — 값은 출력하지 않는다
  const startupProblems = targetExists ? startupSecretProblems(Object.fromEntries(targetMap)) : [];
  if (startupProblems.length) {
    console.log(paint(C.red, `⛔ 이대로는 서버가 켜지지 않습니다 (${startupProblems.length})`));
    startupProblems.forEach((text) => console.log(`   ${text}`));
  }
  // 파일에 이미 있는데 비어 있거나 예시 값 그대로인 두 값 — --fix --generate-secrets 가 새로 만든다
  const replaceable = Object.keys(REPLACEABLE).filter((key) => targetMap.has(key) && REPLACEABLE[key](targetMap.get(key)));

  if (!doFix) {
    if (startupProblems.length) {
      console.log(paint(C.dim, `\n→ 비어 있거나 예시 값 그대로인 값을 새로 만들려면: node scripts/env-doctor.js${isProd ? ' --prod' : ''} --fix --generate-secrets\n`));
      process.exit(1);
    }
    if (missing.length) {
      console.log(paint(C.dim, `\n→ 누락 키를 추가하려면: node scripts/env-doctor.js${isProd ? ' --prod' : ''} --fix${emptySecrets.length ? ' --generate-secrets' : ''}\n`));
      process.exit(1);
    }
    console.log('');
    return;
  }

  // --fix: 누락 키를 추가한다 (기존 값/주석 보존). --generate-secrets 면 위의 두 값도 새로 만든다
  const regenerate = genSecrets ? replaceable : [];
  if (!missing.length && !regenerate.length) {
    console.log(paint(C.green, '\n추가할 누락 키가 없습니다.\n'));
    if (startupProblems.length) process.exit(1);
    return;
  }

  if (targetExists) {
    fs.copyFileSync(targetPath, targetPath + '.bak');
    console.log(paint(C.dim, `\n백업: ${path.basename(targetPath)}.bak`));
  }

  // 이미 있는 줄의 값을 바꾼다 — 그 키를 정하는 마지막 줄(주석이 아닌 것) 하나만. 같은 키의 앞줄 · 다른 줄 · 줄 끝 문자는 그대로 둔다.
  // 같은 키가 두 번 적혀 있으면 실제로 쓰이는 것은 마지막 줄이다 (위에서 판정한 값도 그 줄의 값이다)
  if (regenerate.length) {
    const fileLines = targetContent.split('\n');
    const keyOfLine = (line) => {
      const t = line.trim();
      if (!t || t.startsWith('#')) return '';
      const eq = t.indexOf('=');
      return eq < 0 ? '' : t.slice(0, eq).trim();
    };
    for (const key of regenerate) {
      let last = -1;
      fileLines.forEach((line, index) => { if (keyOfLine(line) === key) last = index; });
      if (last < 0) continue;
      const ending = fileLines[last].endsWith('\r') ? '\r' : '';
      fileLines[last] = `${key}=${crypto.randomBytes(32).toString('hex')}${ending}`;
    }
    fs.writeFileSync(targetPath, fileLines.join('\n'));
    console.log(paint(C.green, `✅ 새로 만든 값 ${regenerate.length}개: ${regenerate.join(', ')}`));
    console.log(paint(C.cyan, '   BACKUP_ENCRYPTION_KEY 는 따로 보관하세요 — 잃어버리면 암호화된 API 키와 백업을 되살릴 수 없습니다.'));
  }
  if (!missing.length) { console.log(''); return; }
  const contentNow = regenerate.length ? fs.readFileSync(targetPath, 'utf8') : targetContent;

  const lines = [];
  const ts = new Date().toISOString().slice(0, 10);
  lines.push('', `# --- env-doctor 추가 (${ts}) ---`);
  let generated = 0;
  for (const e of missing) {
    if (e.comments.length) lines.push(...e.comments);
    let value = e.exampleValue;
    if (genSecrets && SECRET_RE.test(e.key) && (value === '' || /CHANGE/i.test(value))) {
      value = crypto.randomBytes(32).toString('hex');
      generated++;
    }
    lines.push(`${e.key}=${value}`);
  }

  const prefix = contentNow && !contentNow.endsWith('\n') ? '\n' : '';
  fs.appendFileSync(targetPath, prefix + lines.join('\n') + '\n');
  console.log(paint(C.green, `✅ ${missing.length}개 키 추가 완료${generated ? ` (시크릿 ${generated}개 생성)` : ''} → ${path.basename(targetPath)}`));
  if (!genSecrets && emptySecrets.length) {
    console.log(paint(C.cyan, `   남은 시크릿 키는 직접 채우거나 --generate-secrets 로 생성하세요.`));
  }
  console.log('');
}

main();
