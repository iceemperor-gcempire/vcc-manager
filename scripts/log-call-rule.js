// 로그 호출 규칙 (#1410) — 서버로 도는 코드(src/, mcp-server/src/)의 로그 호출을 소스에서 확인한다.
//
// 규칙은 하나다: **로그 글에 끼워 넣는 값은 정해 둔 함수를 거친다.**
//   - 로그 호출: console.log/info/warn/error/debug(글), log(글) — 이름이 log 인 함수는 모두 로그 함수로 본다, logError(글, err) · logWarn(글, err)
//   - 글: 문자열, 또는 `${…}` 자리가 전부 정해 둔 함수 호출인 템플릿
//   - 정해 둔 함수: FORMATTERS 의 모듈에서 가져온 이름 (이름이 같은 다른 함수는 안 된다 — 어디서 가져왔는지를 본다)
// 값을 글로 바꾸는 일을 호출하는 쪽이 하지 않으므로, 무엇이 얼마나 찍히는지는 그 함수들이 정한다.
//
// 그 밖에 막는 것은 규칙을 통째로 비켜 가는 길뿐이다:
//   - console 을 다른 이름으로 손에 넣는 것 (별칭 · 구조 분해 · globalThis.console · require('console'))
//   - process.stdout / process.stderr 에 직접 쓰는 것
//   - 로그 글 안에서 객체를 통째로 글로 바꾸는 것 (JSON.stringify · inspect · util.format)
//
// 이 검사는 **실수로** 값이 새는 것을 막는다. 작정하고 돌아가는 코드까지 따라가지는 않는다 — 예를 들어
// console 을 계산된 이름으로 꺼내는 것, 값을 먼저 글로 바꿔 val 에 넣는 것(그래도 val 이 한 줄 · 길이 제한은 건다),
// 로그 함수를 다른 객체에 담아 부르는 것. 그런 코드는 리뷰에서 본다.
//
// 알고서 받아들인 것 (리뷰에서 나왔고, 실수로 쓸 법하지 않아 규칙을 더 넓히지 않았다):
//   - process 를 모듈로 가져와(require('process')) 스트림에 쓰는 것, 전역 객체를 거쳐 process 를 꺼내는 것
//   - 같은 이름을 var 로 두 번 선언해 뒤에서 로그 함수를 넣는 것, let 으로 가져온 로그 함수를 다른 함수로 바꿔 부르는 것(잘못 잡힌다)
//   - 로그 함수를 log 가 아닌 다른 변수에 다시 담아 부르는 것, 쓰지 않는 가져오기만 남긴 것
//   - Windows 의 역슬래시 경로
// 새 꼴을 막고 싶어지면 이 목록에 하나 더하는 대신, 위의 한 가지 규칙으로 설명되는지부터 본다.
// scripts/ 는 운영자가 터미널에서 돌리는 도구라 대상이 아니다.

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const ROOT = path.join(__dirname, '..');
const CHECKED_DIRS = ['src', 'mcp-server/src'];
/** 폴더 밖에 있는 실행 진입점 */
const CHECKED_FILES = ['mcp-server/index.js'];
const LOG_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug']);

/** 값을 로그 글로 바꿔도 되는 함수 — 파일(저장소 기준 경로) → 내보낸 이름. 모두 "던지지 않고, 한 줄 · 정해 둔 길이 안"을 지킨다 */
const FORMATTERS = {
  'src/utils/logError.js': ['val', 'errorMessage', 'logFields', 'logKeys'],
  'mcp-server/src/utils/logError.js': ['val', 'errorMessage', 'logFields', 'logKeys'],
};
/** 글을 받는 로그 함수 — 첫 인자가 글이어야 한다 */
const LOG_FUNCTIONS = {
  'src/utils/logError.js': ['logError', 'logWarn'],
  'mcp-server/src/utils/logError.js': ['logError', 'logWarn'],
};

/** 오류를 찍는 한 곳과 그 사본 — 여기만 만들어 둔 글을 변수로 넘긴다 */
const THE_ONE_PLACE = 'src/utils/logError.js';
const THE_ONE_PLACE_MIRROR = 'mcp-server/src/utils/logError.js';
const isTheOnePlace = (rel) => rel === THE_ONE_PLACE || rel === THE_ONE_PLACE_MIRROR;

const isTestFile = (rel) => /(^|\/)tests\//.test(rel) || /\.test\.[cm]?js$/.test(rel);

function listSourceFiles(dirs = CHECKED_DIRS, root = ROOT) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.[cm]?js$/.test(entry.name)) out.push(full);
    }
  };
  dirs.forEach((d) => walk(path.join(root, d)));
  if (dirs === CHECKED_DIRS) CHECKED_FILES.forEach((f) => out.push(path.join(root, f)));
  return out.filter((f) => !isTestFile(path.relative(root, f).split(path.sep).join('/')));
}

const parse = (code) => parser.parse(code, { sourceType: 'unambiguous', plugins: ['jsx'] });

/** 가져오기 경로가 가리키는 파일 (저장소 기준). 상대 경로만 본다 — 패키지 이름은 우리 파일이 아니다 */
const moduleName = (source, fromRel) => {
  if (typeof source !== 'string' || !/^\.{1,2}\//.test(source) || !fromRel) return null;
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), source));
  if (/\.[cm]?js$/.test(target)) return target;
  // 확장자를 뺀 경로는 CommonJS 에서만 그 파일을 가리킨다 — ESM(MCP 서버)에서는 불러오지 못한다
  return fromRel.startsWith('mcp-server/') ? null : `${target}.js`;
};

/** 문자열 또는 끼워 넣는 자리가 없는 템플릿의 글. 아니면 null */
const plainString = (node) => {
  if (node.type === 'StringLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
};

/**
 * 이 이름이 어느 모듈의 무엇을 가리키는가 — `const { a } = require('./x')` 나 `import { a } from './x.js'` 로 가져온 것만 답한다.
 * @returns {{ module: string, imported: string } | null}
 */
function importedFrom(scope, name, fromRel, { allowMutable = false } = {}) {
  const binding = scope.getBinding(name);
  if (!binding) return null;
  const node = binding.path.node;
  if (binding.path.isImportSpecifier()) {
    const mod = moduleName(binding.path.parent.source.value, fromRel);
    const imported = node.imported.type === 'Identifier' ? node.imported.name : node.imported.value;
    return mod ? { module: mod, imported } : null;
  }
  // const logError = require('./x').logError;
  const settled = allowMutable || binding.kind === 'const';
  if (binding.path.isVariableDeclarator() && settled && node.id.type === 'Identifier' && node.init
    && node.init.type === 'MemberExpression' && !node.init.computed && node.init.property.type === 'Identifier'
    && node.init.object.type === 'CallExpression' && node.init.object.callee.type === 'Identifier' && node.init.object.callee.name === 'require'
    && !binding.path.scope.getBinding('require') && node.init.object.arguments.length === 1 && plainString(node.init.object.arguments[0]) !== null) {
    const mod = moduleName(plainString(node.init.object.arguments[0]), fromRel);
    return mod ? { module: mod, imported: node.init.property.name } : null;
  }
  // 정해 둔 함수로는 const 로 가져온 것만 믿는다 — let · var 는 뒤에서 다른 함수로 바뀔 수 있다.
  // (로그 함수인지 가릴 때는 넓게 본다: allowMutable)
  if (binding.path.isVariableDeclarator() && settled && node.id.type === 'ObjectPattern') {
    const init = node.init;
    const isRequire = init && init.type === 'CallExpression' && init.callee.type === 'Identifier' && init.callee.name === 'require'
      && !binding.path.scope.getBinding('require') && init.arguments.length === 1 && plainString(init.arguments[0]) !== null;
    if (!isRequire) return null;
    const prop = node.id.properties.find((p) => p.type === 'ObjectProperty' && p.value.type === 'Identifier' && p.value.name === name);
    const mod = moduleName(plainString(init.arguments[0]), fromRel);
    if (!prop || prop.computed || prop.key.type !== 'Identifier' || !mod) return null;
    return { module: mod, imported: prop.key.name };
  }
  return null;
}

/** 이 파일이 그 모듈의 함수를 쓸 수 있는가 — MCP 서버는 자기 사본만 쓴다 (백엔드 파일은 MCP 이미지에 없다) */
const sameArea = (fromRel, mod) => fromRel.startsWith('mcp-server/') === mod.startsWith('mcp-server/');
const isListed = (table, from, fromRel) => !!from && sameArea(fromRel, from.module) && Array.isArray(table[from.module]) && table[from.module].includes(from.imported);

/**
 * 소스 한 벌에서 규칙에 어긋나는 로그 호출을 찾는다.
 * @param {string} code
 * @param {string} rel 이 소스의 저장소 기준 경로 — 가져오기 경로가 어느 파일을 가리키는지 풀 때 쓴다
 * @returns {Array<{ line: number, reason: string, text: string }>}
 */
function findLogCallViolations(code, rel = 'src/services/example.js') {
  const found = [];
  const ast = parse(code);
  const report = (node, reason) => {
    found.push({ line: node.loc.start.line, reason, text: code.slice(node.start, node.end).replace(/\s+/g, ' ').slice(0, 120) });
  };
  const isFormatterCall = (path_) => {
    const node = path_.node;
    return (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') && node.callee.type === 'Identifier'
      && isListed(FORMATTERS, importedFrom(path_.scope, node.callee.name, rel), rel);
  };

  /** 글인가 — 문자열, 또는 끼워 넣는 자리가 전부 정해 둔 함수 호출인 템플릿 */
  const checkText = (argPath, call) => {
    const arg = argPath.node;
    if (arg.type === 'StringLiteral') return;
    if (arg.type !== 'TemplateLiteral') { report(call, '인자가 글이 아니다 — 문자열이나 템플릿 하나를 넘긴다'); return; }
    argPath.get('expressions').forEach((expr) => {
      if (!isFormatterCall(expr)) report(expr.node, '값을 글에 직접 끼워 넣는다 — val(값) · errorMessage(err) · logFields({ 이름: 값 }) 를 거친다');
    });
    // 정해 둔 함수 안에 넣더라도 객체를 통째로 글로 바꿔 넘기지 않는다
    argPath.traverse({
      Identifier(i) {
        // logFields 는 호출하는 쪽이 이름을 댄 값만 적는 함수다 — logFields(req.body) 나 .map(logFields) 처럼 객체를 통째로 넘기지 않는다
        // 이름이 아니라 무엇을 가리키는지를 본다 — 다른 이름으로 가져온 logFields 도, 철자만 같은 객체 키도 가린다
        if (!i.isReferencedIdentifier()) return;
        const from = importedFrom(i.scope, i.node.name, rel);
        if (!isListed(FORMATTERS, from, rel) || from.imported !== 'logFields') return;
        const call = i.parent;
        const isCall = call.type === 'CallExpression' || call.type === 'OptionalCallExpression';
        const named = isCall && call.callee === i.node && call.arguments.length === 1
          && call.arguments[0].type === 'ObjectExpression' && call.arguments[0].properties.every((prop) => prop.type === 'ObjectProperty' && !prop.computed);
        if (!named) report(isCall ? call : i.node, 'logFields 에 객체를 통째로 넘긴다 — logFields({ 이름: 값 }) 로 이름을 댄다');
      },
      CallExpression(c) {
        const callee = c.node.callee;
        const name = callee.type === 'Identifier' ? callee.name
          : (callee.type === 'MemberExpression' && (callee.property.type === 'Identifier' || callee.property.type === 'StringLiteral')
            ? `${callee.object.type === 'Identifier' ? callee.object.name : '?'}.${callee.property.name || callee.property.value}` : '');
        if (/^(JSON\.stringify|inspect|util\.inspect|util\.format|util\.formatWithOptions|format)$/.test(name)) {
          report(c.node, '객체를 통째로 글로 바꾼다 (JSON.stringify · inspect · format)');
        }
      },
    });
  };

  traverse(ast, {
    Identifier(p) {
      if (p.node.name !== 'console') return;
      const parent = p.parent;
      const isMember = parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression';
      // globalThis.console · global.console · window.console — 같은 이름의 지역 변수가 있어도 전역의 것이다
      if (isMember && parent.property === p.node && !parent.computed) {
        if (parent.object.type === 'Identifier' && /^(globalThis|global|window|self)$/.test(parent.object.name) && !p.scope.getBinding(parent.object.name)) report(parent, 'console 을 전역 객체에서 꺼내 쓴다');
        return;
      }
      if (p.scope.getBinding('console')) return;   // 같은 이름의 지역 변수는 대상이 아니다
      if (isMember && parent.object === p.node) {
        const grand = p.parentPath.parent;
        const isCallee = (grand.type === 'CallExpression' || grand.type === 'OptionalCallExpression') && grand.callee === parent;
        // 기본값으로 받는 자리만 허용: ({ log = console.log }) — log(…) 호출은 아래에서 모두 로그 호출로 본다
        const isDefault = grand.type === 'AssignmentPattern' && grand.right === parent && grand.left.type === 'Identifier' && grand.left.name === 'log'
          && !parent.computed && parent.property.type === 'Identifier' && LOG_METHODS.has(parent.property.name);
        if (!isCallee && !isDefault) report(parent, 'console 의 메서드를 호출하지 않고 값으로 쓴다');
        return;
      }
      if (parent.type === 'ObjectProperty' && parent.key === p.node && !parent.computed && parent.value !== p.node) return;
      report(p.node, 'console 을 값으로 쓴다');
    },
    ImportDeclaration(p) {
      if (/^(node:)?console$/.test(p.node.source.value)) report(p.node, 'console 모듈을 가져온다');
    },
    'MemberExpression|OptionalMemberExpression'(p) {
      // process.stdout · process.stderr — 다른 이름에 담아 쓰는 것까지 막으려고 꺼내는 것 자체를 본다
      const n = p.node;
      const name = !n.computed && n.property.type === 'Identifier' ? n.property.name : (n.property.type === 'StringLiteral' ? n.property.value : '');
      if (n.object.type === 'Identifier' && n.object.name === 'process' && /^(stdout|stderr)$/.test(name) && !p.scope.getBinding('process')) {
        report(n, 'process.stdout · stderr 에 직접 쓴다');
      }
    },
    'CallExpression|OptionalCallExpression'(p) {
      const callee = p.node.callee;
      if (callee.type === 'Identifier' && callee.name === 'require' && !p.scope.getBinding('require')
        && p.node.arguments[0] && p.node.arguments[0].type !== 'SpreadElement' && /^(node:)?console$/.test(plainString(p.node.arguments[0]) ?? '')) {
        report(p.node, 'console 모듈을 가져온다');
        return;
      }
      const args = p.get('arguments');
      // logError(글, err) · logWarn(글, err)
      // 로그 함수인지는 넓게 본다 — 어느 쪽 파일에서 가져왔든, let 으로 가져왔든 첫 인자는 글이어야 한다.
      // (정해 둔 함수로 믿는 것은 좁게: const 로, 자기 쪽 파일에서 가져온 것만)
      const logFn = callee.type === 'Identifier' ? importedFrom(p.scope, callee.name, rel, { allowMutable: true }) : null;
      if (logFn && Array.isArray(LOG_FUNCTIONS[logFn.module]) && LOG_FUNCTIONS[logFn.module].includes(logFn.imported)) {
        if (!sameArea(rel, logFn.module)) report(p.node, '다른 쪽의 logError.js 를 가져왔다 — 백엔드는 src/, MCP 서버는 자기 사본을 쓴다');
        if (args.length === 0 || args[0].node.type === 'SpreadElement') { report(p.node, '첫 인자가 글이 아니다'); return; }
        checkText(args[0], p.node);
        return;
      }
      // log(…) 는 무엇을 가리키든 로그 호출로 본다 — 밖에서 받은 것인지 따라가지 않는다 (다른 용도의 함수에는 이 이름을 쓰지 않는다)
      const injected = callee.type === 'Identifier' && callee.name === 'log';
      let method = null;
      if (injected) method = 'log';
      else if ((callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression')
        && callee.object.type === 'Identifier' && callee.object.name === 'console' && !p.scope.getBinding('console')) {
        if (!callee.computed && callee.property.type === 'Identifier') method = callee.property.name;
        else if (callee.property.type === 'StringLiteral') method = callee.property.value;
        else method = '(계산된 이름)';
      }
      if (method === null) return;
      if (!LOG_METHODS.has(method)) { report(p.node, `console.${method} 은 쓰지 않는다`); return; }
      if (args.length === 0) return;
      if (args.length > 1) { report(p.node, `인자가 ${args.length}개다 — 글 하나로 합치거나 logError(글, err) 를 쓴다`); return; }
      if (args[0].node.type === 'SpreadElement') { report(p.node, '인자가 글이 아니다 — 문자열이나 템플릿 하나를 넘긴다'); return; }
      checkText(args[0], p.node);
    },
  });
  return found;
}

module.exports = {
  ROOT, CHECKED_DIRS, FORMATTERS, LOG_FUNCTIONS, THE_ONE_PLACE, THE_ONE_PLACE_MIRROR, isTheOnePlace,
  listSourceFiles, findLogCallViolations, parse, importedFrom,
};
