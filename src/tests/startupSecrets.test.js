/**
 * 서버를 켜기 전에 보는 비밀 값 (#1409)
 *
 * 암호화 키가 없거나 형식이 틀리면, JWT 키가 없거나 예시 값이거나 짧으면 서버를 켜지 않는다.
 */
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { startupSecretProblems, jwtSecretProblem, EXAMPLE_JWT_SECRETS, MIN_JWT_SECRET_LENGTH, STARTUP_SECRET_HELP } = require('../config/startupSecrets');
const { encryptionKeyProblem } = require('../utils/secretCrypto');

const KEY = 'ab'.repeat(32);
const JWT = 'j'.repeat(40);
const ROOT = path.join(__dirname, '..', '..');

describe('암호화 키', () => {
  test.each([
    ['CONFIG 키가 있다', { CONFIG_ENCRYPTION_KEY: KEY }, null],
    ['BACKUP 키만 있다', { BACKUP_ENCRYPTION_KEY: KEY }, null],
    ['대문자 hex', { BACKUP_ENCRYPTION_KEY: KEY.toUpperCase() }, null],
    ['둘 다 없다', {}, 'missing'],
    ['둘 다 빈 값이다', { CONFIG_ENCRYPTION_KEY: '', BACKUP_ENCRYPTION_KEY: '' }, 'missing'],
    ['예시 파일의 자리 표시 글이다', { BACKUP_ENCRYPTION_KEY: 'CHANGE_THIS_TO_64_HEX_CHARS_KEY' }, 'malformed'],
    ['63자리다', { BACKUP_ENCRYPTION_KEY: KEY.slice(1) }, 'malformed'],
    ['65자리다', { BACKUP_ENCRYPTION_KEY: `${KEY}a` }, 'malformed'],
    ['CONFIG 키가 틀리면 BACKUP 키가 맞아도 틀린 것으로 본다 (CONFIG 키가 먼저다)', { CONFIG_ENCRYPTION_KEY: 'nope', BACKUP_ENCRYPTION_KEY: KEY }, 'malformed'],
  ])('%s → %p', (_name, env, expected) => {
    expect(encryptionKeyProblem(env)).toBe(expected);
  });
});

describe('JWT 키', () => {
  test('예시 설정 파일 두 개의 값이 목록에 있다', () => {
    const exampleValue = (file) => /^JWT_SECRET=(.*)$/m.exec(fs.readFileSync(path.join(ROOT, file), 'utf8'))[1].trim();
    expect(EXAMPLE_JWT_SECRETS).toContain(exampleValue('.env.example'));
    expect(EXAMPLE_JWT_SECRETS).toContain(exampleValue('.env.production.example'));
  });

  test('문서에 `JWT_SECRET=값` 으로 적힌 예시는 모두 서버가 거절하는 값이다', () => {
    const docs = ['README.md', ...fs.readdirSync(path.join(ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => path.join('docs', name))];
    const examples = [];
    for (const file of docs) {
      for (const found of fs.readFileSync(path.join(ROOT, file), 'utf8').matchAll(/^JWT_SECRET=(.*)$/gm)) examples.push([file, found[1].trim()]);
    }
    // 검사가 실제로 예시를 찾는지만 본다 — 문서를 정리하며 예시 줄이 줄었다 (#1373). README 의 환경 변수 예시가 남는다
    expect(examples.length).toBeGreaterThanOrEqual(1);
    for (const [file, value] of examples) {
      if (value.startsWith('$(')) continue;   // 값을 만드는 명령을 적은 줄 (예: $(openssl rand …))
      expect([file, jwtSecretProblem({ JWT_SECRET: value })]).not.toEqual([file, null]);
    }
  });

  test.each([
    ['충분히 긴 값', JWT, null],
    [`정확히 ${MIN_JWT_SECRET_LENGTH}자`, 'k'.repeat(MIN_JWT_SECRET_LENGTH), null],
    ['없다', undefined, 'missing'],
    ['빈 값', '', 'missing'],
    ['예시 값 (.env.example)', 'your_jwt_secret_key', 'example'],
    ['예시 값 (.env.production.example)', 'CHANGE_THIS_TO_SECURE_32_CHAR_SECRET', 'example'],
    ['예시 값 (배포 문서, 34자)', 'production_jwt_secret_min_32_chars', 'example'],
    [`${MIN_JWT_SECRET_LENGTH - 1}자`, 'k'.repeat(MIN_JWT_SECRET_LENGTH - 1), 'short'],
  ])('%s → %p', (_name, secret, expected) => {
    expect(jwtSecretProblem({ JWT_SECRET: secret })).toBe(expected);
  });
});

describe('서버를 켤 수 없는 까닭의 목록', () => {
  test('둘 다 맞으면 비어 있다', () => {
    expect(startupSecretProblems({ BACKUP_ENCRYPTION_KEY: KEY, JWT_SECRET: JWT })).toEqual([]);
  });

  test.each([
    ['암호화 키가 없다', { JWT_SECRET: JWT }, [/암호화 키가 없습니다/]],
    ['암호화 키의 형식이 틀렸다', { BACKUP_ENCRYPTION_KEY: 'x', JWT_SECRET: JWT }, [/암호화 키의 형식이 틀렸습니다/]],
    ['JWT 키가 예시 값이다', { BACKUP_ENCRYPTION_KEY: KEY, JWT_SECRET: 'your_jwt_secret_key' }, [/JWT_SECRET 이 예시 설정 파일의 값 그대로입니다/]],
    ['JWT 키가 짧다', { BACKUP_ENCRYPTION_KEY: KEY, JWT_SECRET: 'short' }, [/JWT_SECRET 이 너무 짧습니다/]],
    ['둘 다 없다', {}, [/암호화 키가 없습니다/, /JWT_SECRET 이 없습니다/]],
  ])('%s', (_name, env, patterns) => {
    const problems = startupSecretProblems(env);
    expect(problems).toHaveLength(patterns.length);
    patterns.forEach((pattern, i) => expect(problems[i]).toMatch(pattern));
  });

  test('글에 값이 들어가지 않고, 로그 한 줄에 잘리지 않는 길이다', () => {
    const problems = startupSecretProblems({ BACKUP_ENCRYPTION_KEY: 'this-is-not-hex-SECRETVALUE', JWT_SECRET: 'short-SECRETVALUE' });
    for (const text of [...problems, ...STARTUP_SECRET_HELP]) {
      expect(text).not.toContain('SECRETVALUE');
      expect(text.length).toBeLessThanOrEqual(200);
    }
  });
});

describe('서버 프로세스 — DB 에 붙기 전에 멈춘다', () => {
  // 빈 폴더에서 띄운다 — 저장소의 .env 를 읽지 않게 (dotenv 는 실행한 폴더의 .env 를 읽는다)
  const os = require('os');
  let emptyDir;
  beforeAll(() => { emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-startup-check-')); });
  afterAll(() => fs.rmSync(emptyDir, { recursive: true, force: true }));
  const start = (env) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
    cwd: emptyDir, encoding: 'utf8', timeout: 30000,
    env: { PATH: process.env.PATH, NODE_ENV: 'production', MONGODB_URI: 'mongodb://127.0.0.1:1/none', ...env },
  });

  test.each([
    ['암호화 키가 없다', { JWT_SECRET: JWT }, '암호화 키가 없습니다'],
    ['암호화 키의 형식이 틀렸다', { JWT_SECRET: JWT, BACKUP_ENCRYPTION_KEY: 'CHANGE_THIS_TO_64_HEX_CHARS_KEY' }, '암호화 키의 형식이 틀렸습니다'],
    ['JWT 키가 예시 값이다', { JWT_SECRET: 'your_jwt_secret_key', BACKUP_ENCRYPTION_KEY: KEY }, 'JWT_SECRET 이 예시 설정 파일의 값 그대로입니다'],
  ])('%s → 종료 코드 1, 까닭과 고치는 법을 적고, DB 에 붙으려 하지 않는다', (_name, env, text) => {
    const run = start(env);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('서버를 시작하지 않습니다');
    expect(run.stderr).toContain(text);
    expect(run.stderr).toContain('openssl rand -hex 32');
    expect(run.stdout).not.toContain('Connecting to MongoDB');
  }, 40000);
});
