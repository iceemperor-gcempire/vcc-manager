// 접속 주소를 로그에 남길 때 비밀번호가 따라가지 않는다 (#1400).
const fs = require('fs');
const path = require('path');
const util = require('util');
const { describeConnectionTarget, parseRedisUrl } = require('../utils/connectionTarget');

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

describe('describeConnectionTarget — 주소가 아닌 글', () => {
  test('모르는 프로토콜 · 호스트 없는 글은 표기하지 않는다 — 비밀번호가 프로토콜 자리로 읽히지 않게', () => {
    for (const notUrl of [`${SECRET}:rest`, `${SECRET}://host`, `x-${SECRET}:6379`, 'redis://']) {
      const out = describeConnectionTarget(notUrl);
      expect(out).toBe('(읽을 수 없는 주소)');
      expect(out.toLowerCase()).not.toContain(SECRET.toLowerCase());
    }
  });
});

describe('parseRedisUrl — 읽지 못하는 주소의 오류에 주소가 담기지 않는다', () => {
  // 오류를 console 에 넘기면 찍히는 전부 — 문구 · 스택 · 붙어 있는 속성(input 등)
  const printed = (error) => util.inspect(error, { depth: 6, showHidden: true }) + JSON.stringify(error, Object.getOwnPropertyNames(error));

  test.each([
    [`redis://:${SECRET}@[::1:6379`, '닫지 않은 IPv6 괄호'],
    [`redis://:${SECRET}@redis:99999`, '범위 밖의 포트'],
    [`redis://:${SECRET}@`, '비밀번호만 있고 호스트가 없음 — URL 로 읽히지 않는다'],
    [`http://user:${SECRET}@redis:6379`, 'redis 주소가 아님'],
    [`${SECRET}`, '주소가 아닌 글'],
  ])('%s (%s)', (url) => {
    let error = null;
    try { parseRedisUrl(url); } catch (e) { error = e; }
    expect(error).toBeInstanceOf(Error);
    expect(printed(error)).not.toContain(SECRET);
    expect(error.message).toContain('REDIS_URL');
  });

  test('고치기 전의 방식(new URL)은 같은 주소에서 원문을 오류에 담는다 — 이 테스트가 보는 것이 실제 문제다', () => {
    let error = null;
    try { new URL(`redis://:${SECRET}@[::1:6379`); } catch (e) { error = e; }
    expect(printed(error)).toContain(SECRET);
  });

  test('읽을 수 있는 주소는 전과 같은 값을 준다', () => {
    expect(parseRedisUrl(`redis://:${SECRET}@redis:6379`)).toEqual({ host: 'redis', port: 6379, password: SECRET });
    expect(parseRedisUrl('redis://localhost')).toEqual({ host: 'localhost', port: 6379, password: undefined });
    expect(parseRedisUrl('rediss://cache.example.com:6380/1')).toEqual({ host: 'cache.example.com', port: 6380, password: undefined });
    // 호스트를 생략한 주소는 전처럼 받는다 — 빈 호스트를 그대로 넘기고 클라이언트가 localhost 로 붙는다.
    // 거절하면 그렇게 쓰던 설치가 시작하지 못한다
    expect(parseRedisUrl('redis://')).toEqual({ host: '', port: 6379, password: undefined });
    expect(parseRedisUrl('redis:///0')).toEqual({ host: '', port: 6379, password: undefined });
    // 프로토콜은 대소문자를 가리지 않는다. 호스트는 적힌 그대로다 (전과 같다)
    expect(parseRedisUrl('REDIS://Cache.Example.com')).toEqual({ host: 'Cache.Example.com', port: 6379, password: undefined });
    // 주소에 적힌 그대로 — 풀어 읽지 않는다 (전과 같다)
    expect(parseRedisUrl('redis://:p%40ss@redis:6379').password).toBe('p%40ss');
  });
});

describe('대기열 초기화 — 잘못된 주소로 시작해도 로그에 비밀번호가 없다', () => {
  let before;
  beforeEach(() => { before = process.env.REDIS_URL; });
  afterEach(() => { if (before === undefined) delete process.env.REDIS_URL; else process.env.REDIS_URL = before; jest.restoreAllMocks(); jest.resetModules(); });

  test.each([
    ['queueService', (m) => m.initializeQueues()],
    ['pipelineRunService', (m) => m.initPipelineRunQueue()],
  ])('%s', async (name, start) => {
    process.env.REDIS_URL = `redis://:${SECRET}@[::1:6379`;
    const lines = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      jest.spyOn(console, level).mockImplementation((...args) => { lines.push(args.map((a) => (typeof a === 'string' ? a : util.inspect(a, { depth: 6, showHidden: true }))).join(' ')); });
    }
    let thrown = null;
    jest.isolateModules(() => {
      const mod = require(`../services/${name}`);
      thrown = Promise.resolve().then(() => start(mod)).then(() => null, (e) => e);
    });
    const error = await thrown;
    expect(error).toBeInstanceOf(Error); // 시작은 실패한다 — 조용히 넘어가지 않는다
    expect(error.message).toContain('REDIS_URL'); // 다른 이유로 실패한 것이 아니라 주소를 읽지 못해서다
    // 서버 시작 코드는 이 오류도 그대로 찍는다
    lines.push(util.inspect(error, { depth: 6, showHidden: true }));
    expect(lines.join('\n')).not.toContain(SECRET);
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
        const unwrapped = outside.replace(/describeConnectionTarget\([^()]*\)/g, '');
        if (RAW.test(unwrapped)) offenders.push(`${path.relative(SRC, file)}:${i + 1}`);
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
