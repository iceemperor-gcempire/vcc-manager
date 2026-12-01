// 접속 주소를 로그에 남길 때 비밀번호가 따라가지 않는다 (#1400).
const fs = require('fs');
const path = require('path');
const { describeConnectionTarget } = require('../utils/connectionTarget');

const SECRET = 's3cr3t-Pa55word';

describe('describeConnectionTarget — 어디에 붙는지만 남긴다', () => {
  test.each([
    [`redis://:${SECRET}@redis:6379`, 'redis://redis:6379'],
    [`redis://user:${SECRET}@cache.example.com:6380/2`, 'redis://cache.example.com:6380'],
    [`rediss://:${SECRET}@cache.example.com`, 'rediss://cache.example.com'],
    [`mongodb://admin:${SECRET}@mongodb:27017/app?authSource=admin`, 'mongodb://mongodb:27017'],
    ['redis://localhost:6379', 'redis://localhost:6379'],
  ])('%s', (url, expected) => {
    const out = describeConnectionTarget(url);
    expect(out).toBe(expected);
    expect(out).not.toContain(SECRET);
  });

  test('쿼리 · 경로에 든 값도 남기지 않는다', () => {
    const out = describeConnectionTarget(`redis://redis:6379/0?password=${SECRET}`);
    expect(out).toBe('redis://redis:6379');
  });

  test('읽지 못하는 주소는 원문을 돌려주지 않는다 — 원문에 비밀번호가 있을 수 있다', () => {
    for (const bad of [`${SECRET}@redis`, `://:${SECRET}@`, `redis//${SECRET}`]) {
      expect(describeConnectionTarget(bad)).not.toContain(SECRET);
    }
    for (const empty of [undefined, null, '', 0, {}, []]) expect(describeConnectionTarget(empty)).toBe('(주소 없음)');
  });
});

describe('시작 로그 — 접속 주소를 그대로 찍는 곳이 없다', () => {
  const SRC = path.join(__dirname, '..');
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'tests' || e.name === 'node_modules' ? [] : files(full);
    return e.name.endsWith('.js') ? [full] : [];
  });
  // 접속 주소 · 비밀을 담는 이름 — 로그 호출의 인자로 그대로 넘기지 않는다
  const RAW = /\b(redisUrl|REDIS_URL|mongoUri|MONGODB_URI|MONGO_URI|REDIS_PASSWORD|JWT_SECRET|ENCRYPTION_KEY)\b/;
  const LOG = /console\.(log|info|warn|error|debug)\s*\(/;

  test('console 호출에 접속 주소 · 비밀 변수를 그대로 넘기지 않는다', () => {
    const offenders = [];
    for (const file of files(SRC)) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (!LOG.test(line)) return;
        const args = line.slice(line.search(LOG));
        // 문자열 안에서 이름만 말하는 것(안내 문구)은 값이 아니다 — 따옴표 · 백틱 밖의 식별자만 본다
        const outside = args.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '""').replace(/`(?:\\.|\$\{[^}]*\}|[^`\\])*`/g, (t) => (t.match(/\$\{[^}]*\}/g) || []).join(' '));
        if (RAW.test(outside) && !/describeConnectionTarget\(/.test(outside)) offenders.push(`${path.relative(SRC, file)}:${i + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  test('검사가 실제로 잡는다 — 고치기 전의 줄', () => {
    const line = "    console.log('Connecting to Redis:', redisUrl);";
    const args = line.slice(line.search(LOG));
    const outside = args.replace(/(['"])(?:\\.|(?!\1).)*\1/g, '""');
    expect(RAW.test(outside)).toBe(true);
  });
});
