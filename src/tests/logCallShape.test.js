const fs = require('fs');
const path = require('path');
const { ROOT, THE_ONE_PLACE, THE_ONE_PLACE_MIRROR, isTheOnePlace, listSourceFiles, findLogCallViolations } = require('../../scripts/log-call-rule');
const mirror = require('../../scripts/sync-log-error-mirror');

// 로그 호출 규칙 (#1410) — 소스를 읽어 확인한다. 규칙의 본문은 scripts/log-call-rule.js.
// 어긋난 호출이 있으면: 오류는 logError(글, err), 여러 값은 logFields({ 이름: 값 }) 로 옮긴다.
// 한꺼번에 옮기려면 `node scripts/convert-log-calls.js --write`.

describe('로그 호출은 글 하나만 받는다', () => {
  const files = listSourceFiles();

  test('검사할 파일을 찾았다', () => {
    // 0개면 "어긋난 것이 없다"가 아니라 "아무것도 안 봤다"다
    expect(files.length).toBeGreaterThan(150);
    expect(files.some((f) => f.includes(`${path.sep}mcp-server${path.sep}`))).toBe(true);
  });

  test('src/ 와 mcp-server/src/ 에 어긋난 호출이 없다', () => {
    const violations = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (isTheOnePlace(rel)) continue;
      for (const v of findLogCallViolations(fs.readFileSync(file, 'utf8'))) {
        violations.push(`${rel}:${v.line} ${v.reason} — ${v.text}`);
      }
    }
    expect(violations).toEqual([]);
  });

  test('오류를 찍는 한 곳만 만들어 둔 글을 변수로 넘긴다 — 그 밖의 예외는 없다', () => {
    const code = fs.readFileSync(path.join(ROOT, THE_ONE_PLACE), 'utf8');
    const own = findLogCallViolations(code).map((v) => v.text);
    expect(own).toEqual(['console.error(line(message, err))', 'console.warn(line(message, err))']);
    expect(findLogCallViolations(fs.readFileSync(path.join(ROOT, THE_ONE_PLACE_MIRROR), 'utf8')).map((v) => v.text)).toEqual(own);
  });

  test('MCP 서버용 사본이 백엔드 파일과 같다 — 어긋나면 node scripts/sync-log-error-mirror.js', () => {
    expect(mirror.TARGET.split(path.sep).join('/').endsWith(THE_ONE_PLACE_MIRROR)).toBe(true);
    expect(fs.readFileSync(mirror.TARGET, 'utf8')).toBe(mirror.render());
  });
});

describe('일괄 변환 스크립트', () => {
  test('지금 소스에서는 바꿀 것도 남은 것도 없다 (쓰지 않는 모드)', () => {
    const { spawnSync } = require('child_process');
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/convert-log-calls.js')], { encoding: 'utf8' });
    expect(run.stdout).toContain('바뀐 파일 0개');
    expect(run.stdout).toContain('사람이 옮길 것 0건');
    expect(run.status).toBe(0);
  });
});

describe('규칙이 잡는 것 · 넘기는 것', () => {
  const reasons = (code) => findLogCallViolations(code).map((v) => v.reason);

  test.each([
    ["console.log('글');"],
    ['console.error(`작업 ${id} 실패: ${errorMessage(error)}`);'],
    ["console.log('앞 ' + count + '건');"],
    ['console.log(`앞 ${a}` + (flag ? ` 뒤 ${b}` : \' 없음\'));'],
    ['console.log();'],
    ['console.warn(`값: ${logFields({ id, count })}`);'],
    ["logError('작업 실패:', error);"],
    ['const o = { console: 1 }; o.console;'],
    ['function run({ log = console.log } = {}) { log(`끝 ${n}`); }'],
    ['console.error(`실패: ${errorMessage(error)}`);'],
    ['console.error(`실패: ${logFields({ error: job.error.message, code })}`);'],
    ["function other() { const log = (id, r, tail) => id; log(a, b, 'c'); }"],
  ])('넘긴다: %s', (code) => {
    expect(reasons(code)).toEqual([]);
  });

  test.each([
    ["console.error('실패:', error);", '인자가 2개'],
    ['console.log(error);', '인자가 글이 아니다'],
    ['console.log(req.body);', '인자가 글이 아니다'],
    ['console.log({ a: 1 });', '인자가 글이 아니다'],
    ['console.log(format(x));', '인자가 글이 아니다'],
    ['console.log(a + b);', '인자가 글이 아니다'],
    ['console.log(...parts);', '인자가 글이 아니다'],
    ['console.log(`본문: ${JSON.stringify(body)}`);', '객체를 통째로'],
    ["console.log('본문: ' + JSON.stringify(body));", '객체를 통째로'],
    ['console.log(`값: ${util.inspect(v)}`);', '객체를 통째로'],
    ['console.log(`값: ${inspect(v)}`);', '객체를 통째로'],
    ["console.log(`값: ${util.format('%j', v)}`);", '객체를 통째로'],
    ['console.dir(obj);', 'console.dir 은 쓰지 않는다'],
    ['console.table(rows);', 'console.table 은 쓰지 않는다'],
    ["console.trace('x');", 'console.trace 은 쓰지 않는다'],
    ["console['log']('a', b);", '인자가 2개'],
    ['console[method](x);', '쓰지 않는다'],
    ["console?.log('a', b);", '인자가 2개'],
    ['const log = console.log; log(error);', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['const c = console; c.log(error);', 'console 을 값으로 쓴다'],
    ['items.forEach(console.log);', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['run({ logger: console });', 'console 을 값으로 쓴다'],
    ['const { log } = console; log(error);', 'console 을 값으로 쓴다'],
    ['console.log.bind(console)(error);', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['function run({ log = console.log } = {}) { log("실패", error); }', '인자가 2개'],
    ['function run({ log = console.log } = {}) { log(error); }', '인자가 글이 아니다'],
    ['function run({ out = console.log } = {}) { out(error); }', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['function run({ log = console.dir } = {}) { log(`x`); }', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['let log; log = console.log;', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['console.error(`실패: ${error.message}`);', '.message 을 글에 직접 넣는다'],
    ['console.error(`실패: ${e?.message}`);', '.message 을 글에 직접 넣는다'],
    ["console.error('실패: ' + err.stack);", '.stack 을 글에 직접 넣는다'],
    ['console.error(`실패: ${other({ error: e.message })}`);', '.message 을 글에 직접 넣는다'],
    ['function run({ log = console.log } = {}) { log(`실패 ${e.message}`); }', '.message 을 글에 직접 넣는다'],
  ])('잡는다: %s', (code, expected) => {
    const got = reasons(code);
    expect(got.length).toBeGreaterThan(0);
    expect(got.some((r) => r.includes(expected))).toBe(true);
  });

  test('어긋난 줄 번호를 알려 준다', () => {
    const [v] = findLogCallViolations("const a = 1;\n\nconsole.log('x', a);\n");
    expect(v.line).toBe(3);
  });
});
