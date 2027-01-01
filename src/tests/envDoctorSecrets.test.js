/**
 * 설정 점검 스크립트(scripts/env-doctor.js)가 서버를 켤 수 있는 설정을 만든다 (#1409)
 *
 * 서버는 암호화 키가 없거나 JWT 키가 예시 값 그대로면 켜지지 않는다. 문서는 예시 설정 파일을 복사한 뒤
 * `env-doctor --fix --generate-secrets` 를 돌리라고 안내한다 — 그 길로 만든 설정으로 서버가 켜져야 한다.
 * 스크립트는 직접 넣은 값을 바꾸지 않는다.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { startupSecretProblems } = require('../config/startupSecrets');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'scripts', 'env-doctor.js');
const HEX64 = /^[0-9a-f]{64}$/;

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-env-doctor-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const envOf = (file) => {
  const env = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const eq = t.indexOf('=');
    if (eq > 0) env[t.slice(0, eq).trim()] = t.slice(eq + 1).trim();
  }
  return env;
};
const copyOf = (example) => {
  const target = path.join(dir, '.env');
  fs.copyFileSync(path.join(ROOT, example), target);
  return target;
};
const run = (example, target, ...flags) => spawnSync(process.execPath, [SCRIPT, '--example', path.join(ROOT, example), '--file', target, ...flags], { encoding: 'utf8', timeout: 30000 });
/** 값이 달라진 키 */
const changedKeys = (before, after) => Object.keys({ ...before, ...after }).filter((key) => before[key] !== after[key]).sort();

describe.each([
  ['.env.example'],
  ['.env.production.example'],
])('%s 을 복사해 문서대로 돌린다', (example) => {
  test('복사만 한 설정으로는 서버가 켜지지 않는다 — 진단은 종료 코드 1 과 까닭을 낸다', () => {
    const target = copyOf(example);
    expect(startupSecretProblems(envOf(target)).length).toBeGreaterThan(0);
    const result = run(example, target);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('이대로는 서버가 켜지지 않습니다');
    expect(result.stdout).toContain('--fix --generate-secrets');
  });

  test('--fix --generate-secrets 뒤에는 서버가 켜지는 설정이다. 바뀐 것은 두 값뿐이고, 원래 파일은 .bak 에 남는다', () => {
    const target = copyOf(example);
    const original = fs.readFileSync(target, 'utf8');
    const before = envOf(target);

    const result = run(example, target, '--fix', '--generate-secrets');
    expect(result.status).toBe(0);
    const after = envOf(target);

    expect(startupSecretProblems(after)).toEqual([]);
    expect(after.JWT_SECRET).toMatch(HEX64);
    expect(after.BACKUP_ENCRYPTION_KEY).toMatch(HEX64);
    expect(after.JWT_SECRET).not.toBe(after.BACKUP_ENCRYPTION_KEY);
    expect(changedKeys(before, after)).toEqual(['BACKUP_ENCRYPTION_KEY', 'JWT_SECRET']);
    expect(fs.readFileSync(`${target}.bak`, 'utf8')).toBe(original);
    // 새로 만든 값을 화면에 내지 않는다
    expect(result.stdout).not.toContain(after.JWT_SECRET);
    expect(result.stdout).not.toContain(after.BACKUP_ENCRYPTION_KEY);
    // 줄 수와 주석은 그대로다
    expect(fs.readFileSync(target, 'utf8').split('\n').length).toBe(original.split('\n').length);
    expect(fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.trim().startsWith('#'))).toEqual(original.split('\n').filter((line) => line.trim().startsWith('#')));
  });

  test('--fix 만으로는 값을 만들지 않는다', () => {
    const target = copyOf(example);
    const before = envOf(target);
    const result = run(example, target, '--fix');
    expect(changedKeys(before, envOf(target))).toEqual([]);
    expect(result.status).toBe(1);
  });
});

describe('직접 넣은 값은 바꾸지 않는다', () => {
  const withValues = (values) => {
    const target = copyOf('.env.example');
    const text = fs.readFileSync(target, 'utf8').split('\n').map((line) => {
      const key = line.split('=')[0].trim();
      return Object.prototype.hasOwnProperty.call(values, key) && !line.trim().startsWith('#') ? `${key}=${values[key]}` : line;
    }).join('\n');
    fs.writeFileSync(target, text);
    return target;
  };

  test('두 값이 모두 맞으면 파일을 건드리지 않는다', () => {
    const target = withValues({ JWT_SECRET: 'my-own-long-secret-value-0123456789abcdef', BACKUP_ENCRYPTION_KEY: 'cd'.repeat(32) });
    const before = fs.readFileSync(target, 'utf8');
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    expect(result.status).toBe(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(before);
    expect(fs.existsSync(`${target}.bak`)).toBe(false);
  });

  test('직접 넣은 JWT 키가 짧으면 바꾸지 않고, 종료 코드 1 과 까닭을 낸다 — 값은 화면에 내지 않는다', () => {
    const target = withValues({ JWT_SECRET: 'mine-but-short', BACKUP_ENCRYPTION_KEY: 'cd'.repeat(32) });
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    expect(envOf(target).JWT_SECRET).toBe('mine-but-short');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('JWT_SECRET 이 너무 짧습니다');
    expect(result.stdout).not.toContain('mine-but-short');
  });

  test('직접 넣은 암호화 키의 형식이 틀리면 바꾸지 않는다 (잃으면 되살릴 수 없는 키다)', () => {
    const target = withValues({ JWT_SECRET: 'my-own-long-secret-value-0123456789abcdef', BACKUP_ENCRYPTION_KEY: 'not-hex-but-mine' });
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    expect(envOf(target).BACKUP_ENCRYPTION_KEY).toBe('not-hex-but-mine');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('암호화 키의 형식이 틀렸습니다');
  });

  test('한 값만 예시 그대로면 그 값만 새로 만든다', () => {
    const key = 'cd'.repeat(32);
    const target = withValues({ BACKUP_ENCRYPTION_KEY: key });
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    const after = envOf(target);
    expect(result.status).toBe(0);
    expect(after.BACKUP_ENCRYPTION_KEY).toBe(key);
    expect(after.JWT_SECRET).toMatch(HEX64);
  });

  test('주석으로 막아 둔 줄은 건드리지 않는다', () => {
    const target = copyOf('.env.example');
    fs.appendFileSync(target, '\n# JWT_SECRET=your_jwt_secret_key\n# BACKUP_ENCRYPTION_KEY=\n');
    run('.env.example', target, '--fix', '--generate-secrets');
    const text = fs.readFileSync(target, 'utf8');
    expect(text).toContain('# JWT_SECRET=your_jwt_secret_key');
    expect(text).toContain('# BACKUP_ENCRYPTION_KEY=\n');
  });

  test('같은 키가 두 번 적혀 있으면 마지막 줄만 바꾼다 — 앞줄에 적힌 값은 그대로 남는다', () => {
    const target = copyOf('.env.example');
    const realKey = 'ef'.repeat(32);
    // 앞줄에 직접 넣은 값, 그 뒤에 빈 줄이 한 번 더 — 실제로 쓰이는 것은 마지막(빈) 줄이다
    fs.writeFileSync(target, `BACKUP_ENCRYPTION_KEY=${realKey}\n${fs.readFileSync(target, 'utf8')}`);
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    expect(result.status).toBe(0);
    const lines = fs.readFileSync(target, 'utf8').split('\n').filter((line) => line.startsWith('BACKUP_ENCRYPTION_KEY='));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(`BACKUP_ENCRYPTION_KEY=${realKey}`);
    expect(lines[1].split('=')[1]).toMatch(HEX64);
    expect(lines[1]).not.toBe(lines[0]);
  });

  test('마지막 줄에 직접 넣은 값이 있으면, 앞줄이 비어 있어도 아무것도 바꾸지 않는다', () => {
    const target = withValues({ JWT_SECRET: 'my-own-long-secret-value-0123456789abcdef' });
    const realKey = 'ef'.repeat(32);
    fs.appendFileSync(target, `\nBACKUP_ENCRYPTION_KEY=${realKey}\n`);
    const before = fs.readFileSync(target, 'utf8');
    const result = run('.env.example', target, '--fix', '--generate-secrets');
    expect(result.status).toBe(0);
    expect(fs.readFileSync(target, 'utf8')).toBe(before);
  });

  test('줄 끝이 CRLF 인 파일은 바꾼 줄도 CRLF 로 끝난다', () => {
    const target = copyOf('.env.example');
    fs.writeFileSync(target, fs.readFileSync(target, 'utf8').replace(/\n/g, '\r\n'));
    run('.env.example', target, '--fix', '--generate-secrets');
    const text = fs.readFileSync(target, 'utf8');
    expect(text.split('\n').filter((line) => line && !line.endsWith('\r'))).toEqual([]);
    expect(startupSecretProblems(envOf(target))).toEqual([]);
  });

  test('기준 파일에 실제 값이 들어 있어도 시크릿 키의 값은 화면에 내지 않는다', () => {
    const example = path.join(dir, 'real.env');
    fs.writeFileSync(example, 'JWT_SECRET=REAL-SECRET-IN-EXAMPLE-0123456789abcdef\nBACKUP_ENCRYPTION_KEY=\nPORT=3000\n');
    const target = path.join(dir, '.env');
    fs.writeFileSync(target, 'JWT_SECRET=\nBACKUP_ENCRYPTION_KEY=\nPORT=\n');
    const result = spawnSync(process.execPath, [SCRIPT, '--example', example, '--file', target], { encoding: 'utf8', timeout: 30000 });
    expect(result.stdout).not.toContain('REAL-SECRET-IN-EXAMPLE');
    expect(result.stdout).toContain('3000');   // 시크릿이 아닌 키의 예시 값은 전과 같이 보여 준다
  });
});
