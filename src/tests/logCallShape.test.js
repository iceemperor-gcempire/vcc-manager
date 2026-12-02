const fs = require('fs');
const path = require('path');
const { ROOT, FORMATTERS, THE_ONE_PLACE, THE_ONE_PLACE_MIRROR, isTheOnePlace, listSourceFiles, findLogCallViolations } = require('../../scripts/log-call-rule');
const mirror = require('../../scripts/sync-log-error-mirror');

// 로그 호출 규칙 (#1410) — 소스를 읽어 확인한다. 규칙의 본문은 scripts/log-call-rule.js.
// 규칙은 하나다: 로그 글에 끼워 넣는 값은 정해 둔 함수를 거친다.
// 어긋난 호출이 있으면: 값은 val(값), 오류는 errorMessage(err) · logError(글, err), 여러 값은 logFields({ 이름: 값 }).

describe('로그 글에 끼워 넣는 값은 정해 둔 함수를 거친다', () => {
  const files = listSourceFiles();

  test('검사할 파일을 찾았다', () => {
    // 0개면 "어긋난 것이 없다"가 아니라 "아무것도 안 봤다"다
    expect(files.length).toBeGreaterThan(150);
    expect(files.some((f) => f.includes(`${path.sep}mcp-server${path.sep}`))).toBe(true);
    expect(files.some((f) => f.endsWith(path.join('mcp-server', 'index.js')))).toBe(true);   // 폴더 밖의 실행 진입점
  });

  test('src/ 와 mcp-server/src/ 에 어긋난 호출이 없다', () => {
    const violations = [];
    for (const file of files) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      if (isTheOnePlace(rel)) continue;
      for (const v of findLogCallViolations(fs.readFileSync(file, 'utf8'), rel)) {
        violations.push(`${rel}:${v.line} ${v.reason} — ${v.text}`);
      }
    }
    expect(violations).toEqual([]);
  });

  test('오류를 찍는 한 곳만 만들어 둔 글을 변수로 넘긴다 — 그 밖의 예외는 없다', () => {
    const own = findLogCallViolations(fs.readFileSync(path.join(ROOT, THE_ONE_PLACE), 'utf8'), THE_ONE_PLACE).map((v) => v.text);
    expect(own).toEqual(['console.error(line(message, err))', 'console.warn(line(message, err))']);
    expect(findLogCallViolations(fs.readFileSync(path.join(ROOT, THE_ONE_PLACE_MIRROR), 'utf8'), THE_ONE_PLACE_MIRROR).map((v) => v.text)).toEqual(own);
  });

  test('정해 둔 함수는 실제로 그 모듈이 내보낸다', () => {
    expect(Object.keys(FORMATTERS).sort()).toEqual([THE_ONE_PLACE_MIRROR, THE_ONE_PLACE].sort());
    const exported = require('../utils/logError');
    for (const names of Object.values(FORMATTERS)) {
      for (const name of names) expect(typeof exported[name]).toBe('function');
    }
  });

  test('MCP 서버용 사본이 백엔드 파일과 같고, 다른 모듈을 불러오지 않는다 — 어긋나면 node scripts/sync-log-error-mirror.js', () => {
    expect(mirror.TARGET.split(path.sep).join('/').endsWith(THE_ONE_PLACE_MIRROR)).toBe(true);
    const copy = fs.readFileSync(mirror.TARGET, 'utf8');
    expect(copy).toBe(mirror.render());
    // 사본은 ESM 이다 — require 가 한 군데라도 있으면 MCP 서버가 뜨지 못한다
    expect(/\brequire\s*\(/.test(copy.replace(/^\s*\/\/.*$/gm, ''))).toBe(false);
    expect(/^export \{[^}]+\};$/m.test(copy)).toBe(true);
  });
});

describe('규칙이 잡는 것 · 넘기는 것', () => {
  const HEAD = "const { val, errorMessage, logFields, logKeys, logError, logWarn } = require('../utils/logError');\nconst { describeConnectionTarget } = require('../utils/connectionTarget');\n";
  const reasons = (code) => findLogCallViolations(HEAD + code).map((v) => v.reason);

  test.each([
    ["console.log('글');"],
    ['console.log();'],
    ['console.log(`작업 ${val(id)} 끝`);'],
    ['console.error(`작업 ${val(id)} 실패: ${errorMessage(error)}`);'],
    ['console.warn(`값: ${logFields({ id, count })} 이름: ${logKeys(body)}`);'],
    ["console.log(`목록: ${val(items.map((c) => logFields({ id: c.id })).join(' | '))}`);"],
    ['console.log(`값: ${logFields({ logFields: record.logFields })}`);'],
    ['console.log(`붙는 곳: ${val(describeConnectionTarget(url))}`);'],
    ["console.log(`건수 ${val(items.length)} ${val(flag ? `뒤 ${b}` : '없음')}`);"],
    ["logError('작업 실패:', error);"],
    ['logWarn(`작업 ${val(id)} 넘어감:`, error);'],
    ['function run({ log = console.log } = {}) { log(`끝 ${val(n)}`); }'],
    ['function f(window, console) { window.console.log(body); }'],
    ['const o = { console: 1 }; o.console;'],
    ['function f(console) { console.log(x, y); }'],
    ["const text = 'JSON.stringify 는 쓰지 않는다'; console.log('JSON.stringify(x)');"],
  ])('넘긴다: %s', (code) => {
    expect(reasons(code)).toEqual([]);
  });

  test.each([
    // 값을 직접 끼워 넣는다
    ['console.log(`작업 ${id} 끝`);', '값을 글에 직접 끼워 넣는다'],
    ['console.error(`실패: ${error.message}`);', '값을 글에 직접 끼워 넣는다'],
    ['console.error(`실패: ${error}`);', '값을 글에 직접 끼워 넣는다'],
    ['console.log(`본문: ${req.body}`);', '값을 글에 직접 끼워 넣는다'],
    ['console.log(`값: ${String(obj)}`);', '값을 글에 직접 끼워 넣는다'],
    ['console.log(`값: ${obj.toString()}`);', '값을 글에 직접 끼워 넣는다'],
    ["console.log(`목록: ${items.join(',')}`);", '값을 글에 직접 끼워 넣는다'],
    ["console.log(`조건: ${flag ? a : b}`);", '값을 글에 직접 끼워 넣는다'],
    ['logError(`작업 ${id} 실패:`, error);', '값을 글에 직접 끼워 넣는다'],
    ['function run({ log = console.log } = {}) { log(`실패 ${e.message}`); }', '값을 글에 직접 끼워 넣는다'],
    // 이름만 같은 다른 함수
    ['function f() { const val = (x) => JSON.stringify(x); console.log(`값 ${val(body)}`); }', '값을 글에 직접 끼워 넣는다'],
    ['function f(errorMessage) { console.log(`값 ${errorMessage(e)}`); }', '값을 글에 직접 끼워 넣는다'],
    ['console.log(`값 ${other.val(x)}`);', '값을 글에 직접 끼워 넣는다'],
    ['console.log(`붙는 곳: ${describeConnectionTarget(url)}`);', '값을 글에 직접 끼워 넣는다'],
    // 글이 아닌 인자
    ["console.error('실패:', error);", '인자가 2개'],
    ['console.log(error);', '인자가 글이 아니다'],
    ['console.log(req.body);', '인자가 글이 아니다'],
    ['console.log({ a: 1 });', '인자가 글이 아니다'],
    ['console.log(val(x));', '인자가 글이 아니다'],
    ["console.log('앞 ' + count);", '인자가 글이 아니다'],
    ['console.log(...parts);', '인자가 글이 아니다'],
    ['const text = `x ${id}`; console.log(text);', '인자가 글이 아니다'],
    ['logError(label, error);', '인자가 글이 아니다'],
    ['logError();', '첫 인자가 글이 아니다'],
    ["const le = require('../utils/logError').logError; le(payload, err);", '인자가 글이 아니다'],
    // 객체를 통째로 글로
    ['console.log(`본문: ${val(JSON.stringify(body))}`);', '객체를 통째로'],
    ["console.log(`본문: ${val(JSON['stringify'](body))}`);", '객체를 통째로'],
    ['console.log(`값: ${val(util.inspect(v))}`);', '객체를 통째로'],
    ['console.log(`값: ${val(inspect(v))}`);', '객체를 통째로'],
    ["console.log(`값: ${val(util.format('%j', v))}`);", '객체를 통째로'],
    ['console.log(`값: ${logFields({ body: JSON.stringify(body) })}`);', '객체를 통째로'],
    ['console.log(`본문: ${logFields(req.body)}`);', 'logFields 에 객체를 통째로 넘긴다'],
    ['console.log(`값: ${logFields({ ...req.body })}`);', 'logFields 에 객체를 통째로 넘긴다'],
    ['console.log(`값: ${logFields({ [key]: 1 })}`);', 'logFields 에 객체를 통째로 넘긴다'],
    ["console.log(`목록: ${val(items.map(logFields).join(' | '))}`);", 'logFields 에 객체를 통째로 넘긴다'],
    // 다른 메서드 · 다른 진입점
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
    ['run({ console });', 'console 을 값으로 쓴다'],
    ['const { log } = console; log(error);', 'console 을 값으로 쓴다'],
    ['console.log.bind(console)(error);', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['globalThis.console.log(error);', 'console 을 전역 객체에서 꺼내 쓴다'],
    ['global.console.log(error);', 'console 을 전역 객체에서 꺼내 쓴다'],
    ["const c = require('console'); c.log(error);", 'console 모듈을 가져온다'],
    ["const { log } = require('node:console'); log(error);", 'console 모듈을 가져온다'],
    ['process.stdout.write(text);', 'process.stdout · stderr 에 직접 쓴다'],
    ['process.stderr.write(`x ${e.message}\\n`);', 'process.stdout · stderr 에 직접 쓴다'],
    ['const out = process.stderr; out.write(x);', 'process.stdout · stderr 에 직접 쓴다'],
    ['process?.stderr.write(x);', 'process.stdout · stderr 에 직접 쓴다'],
    ['function run({ log = console.log } = {}) { log("실패", error); }', '인자가 2개'],
    ['function run({ log = console.log } = {}) { log(error); }', '인자가 글이 아니다'],
    ['const { log = console.log } = opts; log(`id=${id}`);', '값을 글에 직접 끼워 넣는다'],
    ['function report() { log(body); } const { log = console.log } = opts; report();', '인자가 글이 아니다'],
    ["function other() { const log = (id, r, tail) => id; log(a, b, 'c'); }", '인자가 3개'],
    ['({ log = console.log } = opts); log(body);', '인자가 글이 아니다'],
    ["let { val: v } = require('../utils/logError'); v = JSON.stringify; console.log(`본문 ${v(body)}`);", '값을 글에 직접 끼워 넣는다'],
    ["var { val: w } = require('../utils/logError'); console.log(`본문 ${w(body)}`);", '값을 글에 직접 끼워 넣는다'],
    ["const le3 = require(`../utils/logError`).logError; le3(body, err);", '인자가 글이 아니다'],
    ['const c2 = require(`node:console`); c2.error(body);', 'console 모듈을 가져온다'],
    ['const { logError: le2 } = require(`../utils/logError`); le2(`본문 ${body}`, err);', '값을 글에 직접 끼워 넣는다'],
    ['function f(console) { globalThis.console.log(body); }', 'console 을 전역 객체에서 꺼내 쓴다'],
    ['function run(opts) { if (opts) { const { log = console.log } = opts; log(`id=${id}`); } }', '값을 글에 직접 끼워 넣는다'],
    ['function run({ out = console.log } = {}) { out(error); }', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['function run({ log = console.dir } = {}) { log(`x`); }', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
    ['let log; log = console.log;', 'console 의 메서드를 호출하지 않고 값으로 쓴다'],
  ])('잡는다: %s', (code, expected) => {
    const got = reasons(code);
    expect(got.length).toBeGreaterThan(0);
    expect(got.some((r) => r.includes(expected))).toBe(true);
  });

  test('ESM 가져오기도 어디서 왔는지를 본다', () => {
    const esm = (from) => findLogCallViolations(`import { val } from '${from}';\nconsole.log(\`값 \${val(x)}\`);\n`).map((v) => v.reason);
    expect(esm('../utils/logError.js')).toEqual([]);
    expect(esm('./other.js').some((r) => r.includes('값을 글에 직접 끼워 넣는다'))).toBe(true);
    expect(esm('logError').some((r) => r.includes('값을 글에 직접 끼워 넣는다'))).toBe(true);   // 패키지 이름처럼 쓴 것은 우리 파일이 아니다
    expect(findLogCallViolations("import c from 'node:console';\n").map((v) => v.reason)).toEqual(['console 모듈을 가져온다']);
  });

  test('가져온 파일이 정확히 그 파일이어야 한다 — 이름이 같은 다른 파일 · 다른 폴더는 아니다', () => {
    const from = (source, rel) => findLogCallViolations(`const { val } = require('${source}');\nconsole.log(\`값 \${val(x)}\`);\n`, rel).length;
    expect(from('../utils/logError', 'src/services/a.js')).toBe(0);
    expect(from('./utils/logError', 'src/server.js')).toBe(0);
    expect(from('../utils/logError.js', 'src/services/a.js')).toBe(0);
    expect(from('../utils/other', 'src/services/a.js')).toBe(1);
    expect(from('../legacy/logError', 'src/services/a.js')).toBe(1);
    expect(from('./barrel/logError', 'src/services/a.js')).toBe(1);
    expect(from('../utils/logError.cjs', 'src/services/a.js')).toBe(1);
    expect(from('../utils/logError', 'src/a.js')).toBe(1);                      // src/a.js 에서 ../utils 는 저장소 맨 위의 utils 다 (src/utils 가 아니다)
    expect(from('../utils/logError', 'mcp-server/src/tools/a.js')).toBe(1);       // ESM 에서 확장자 없는 경로는 불러오지 못한다
    expect(from('../utils/logError.js', 'mcp-server/src/tools/a.js')).toBe(0);    // MCP 서버는 자기 사본을, 확장자까지 적어 쓴다
    expect(from('../../../src/utils/logError.js', 'mcp-server/src/tools/a.js')).toBe(1);   // 백엔드 파일은 MCP 이미지에 없다
    expect(from('../../mcp-server/src/utils/logError', 'src/services/a.js')).toBe(1);
  });

  test('로그 함수인지는 넓게 본다 — 다른 쪽 파일에서 가져왔든 let 으로 가져왔든 첫 인자를 검사한다', () => {
    const call = (decl, body, rel) => findLogCallViolations(`${decl}\n${body}\n`, rel).map((v) => v.reason.split(' — ')[0]);
    const bad = 'logError(`본문 ${payload}`, err);';
    expect(call("let { logError } = require('../utils/logError');", bad, 'src/services/a.js')).toEqual(['값을 글에 직접 끼워 넣는다']);
    expect(call("var { logError } = require('../utils/logError');", bad, 'src/services/a.js')).toEqual(['값을 글에 직접 끼워 넣는다']);
    expect(call("import { logError } from '../../../src/utils/logError.js';", bad, 'mcp-server/src/tools/a.js')).toEqual(['다른 쪽의 logError.js 를 가져왔다', '값을 글에 직접 끼워 넣는다']);
    expect(call("const { logWarn } = require('../../mcp-server/src/utils/logError.js');", "logWarn('고정 문구', err);", 'src/services/a.js')).toEqual(['다른 쪽의 logError.js 를 가져왔다']);
    expect(call("const { logError } = require('../utils/logError');", "logError('고정 문구', err);", 'src/services/a.js')).toEqual([]);
  });

  test('다른 이름으로 가져온 logFields 에도 같은 규칙을 적용한다', () => {
    const cjs = "const { logFields: fields, val } = require('../utils/logError');\nconsole.log(`값 ${val(fields(body))}`);\n";
    const esm = "import { logFields as fields, val } from '../utils/logError.js';\nconsole.log(`값 ${val(fields(body))}`);\n";
    const named = "const { logFields: fields } = require('../utils/logError');\nconsole.log(`값 ${fields({ id })}`);\n";
    expect(findLogCallViolations(cjs).map((v) => v.reason.split(' — ')[0])).toEqual(['logFields 에 객체를 통째로 넘긴다']);
    expect(findLogCallViolations(esm).map((v) => v.reason.split(' — ')[0])).toEqual(['logFields 에 객체를 통째로 넘긴다']);
    expect(findLogCallViolations(named)).toEqual([]);
    const optional = "const { logFields: fields, val } = require('../utils/logError');\nconsole.log(`값 ${val(fields?.({ id }))}`);\n";
    expect(findLogCallViolations(optional)).toEqual([]);
    const direct = "const { logFields: fields } = require('../utils/logError');\nconsole.log(`값 ${fields?.({ id })}`);\n";
    expect(findLogCallViolations(direct)).toEqual([]);
  });

  test('어긋난 줄 번호를 알려 준다', () => {
    const [v] = findLogCallViolations("const a = 1;\n\nconsole.log('x', a);\n");
    expect(v.line).toBe(3);
  });
});
