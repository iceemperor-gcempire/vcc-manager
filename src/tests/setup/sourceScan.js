/**
 * 소스 검사가 같이 쓰는 읽기 도구 — 문법 트리에서 이름 · 호출 · 라우트 등록 · 가져오는 꼴을 읽는다.
 *
 * workboardUseGuard · responseShapeGuard · attachedBoardsGuard · serverStoredKey 와 setup/leanReads.js 가 쓴다. 검사마다 같은
 * 코드를 따로 적어 두면 한쪽만 고쳐져 "라우트" · "관리자 전용"의 뜻이 검사마다 달라진다.
 * 글자가 아니라 문법 트리의 구조를 읽는다 (띄어쓰기 · 줄바꿈 · 따옴표의 종류 · `?.` 에 따라 달라지지 않는다).
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, importedFrom, parse } = require('../../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
/** 테스트가 아닌 백엔드 소스 파일 */
const sourceFiles = () => listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');

const AUTH = 'src/middleware/auth.js';
// 채팅 탭의 파일 — 다른 작업 줄기에서 고치는 중이라, 줄을 적는 표는 이 파일들의 줄을 고정하지 않는다
const CHAT_FILES = ['src/routes/chat.js', 'src/services/chatService.js', 'src/services/chatTools.js', 'src/services/generationParams.js'];

// 같은 소스는 한 번만 문법 트리로 읽는다
const parsed = new Map();
const ast = (code) => { if (!parsed.has(code)) parsed.set(code, parse(code)); return parsed.get(code); };

const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
const literal = (node) => (node.type === 'StringLiteral' ? node.value
  : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null);
const isMember = (node) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
const isCall = (node) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
// 이름을 그대로 적은 칸. 계산해 만든 이름은 null 이다 (검사가 보지 못한다)
const memberName = (node) => (node.computed ? literal(node.property) : node.property.name);

// 이 자리를 감싼 라우트 등록 — `router.get('/x', 미들웨어…, 처리기)` 의 처리기 안이면 그 등록을 돌려준다
const ROUTE_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'use']);
function routeAround(at) {
  for (let fn = at.getFunctionParent(); fn; fn = fn.getFunctionParent()) {
    const reg = fn.parentPath;
    if (reg && isCall(reg.node) && isMember(reg.node.callee) && ROUTE_VERBS.has(memberName(reg.node.callee)) && reg.node.arguments.includes(fn.node)) {
      const first = reg.node.arguments[0];
      return {
        verb: memberName(reg.node.callee),
        path: first && first !== fn.node ? literal(first) : null,
        guards: reg.node.arguments.slice(1, reg.node.arguments.indexOf(fn.node)),
        scope: reg.scope,
        handler: fn,
      };
    }
  }
  return null;
}
const routeName = (route) => (route ? `${route.verb} ${route.path === null ? '?' : route.path}` : '(라우트 밖)');
// 관리자 전용 라우트인가 — 앞에 건 미들웨어에 접근 미들웨어 파일의 requireAdmin 이 있다 (이름만 같은 다른 함수는 아니다)
function isAdminRoute(route, fromRel) {
  if (!route) return false;
  return route.guards.some((arg) => {
    if (arg.type !== 'Identifier' || arg.name !== 'requireAdmin') return false;
    const from = importedFrom(route.scope, 'requireAdmin', fromRel);
    return !!from && from.module === AUTH && from.imported === 'requireAdmin';
  });
}

// 한 모듈에서 이름을 가져오는 꼴 — 파일 맨 위에서 `const { a, b } = require('…')` 로만, 이름을 바꾸지 않고.
// 통째로 담거나(`const use = require(…)`) 이름을 바꿔 담으면 부르는 자리를 따라갈 수 없다. 어긋난 꼴을 글로 돌려준다
function importProblems(code, modulePattern) {
  const problems = [];
  traverse(ast(code), {
    ImportDeclaration(at) { if (modulePattern.test(at.node.source.value)) problems.push(`import 문: ${flat(code, at.node)}`); },
    CallExpression(at) {
      const { node } = at;
      const isRequire = node.callee.type === 'Identifier' && node.callee.name === 'require';
      if ((!isRequire && node.callee.type !== 'Import') || node.arguments.length !== 1) return;
      const source = literal(node.arguments[0]);
      if (source === null || !modulePattern.test(source)) return;
      const parent = at.parentPath.node;
      const ok = isRequire && parent.type === 'VariableDeclarator' && parent.init === node && parent.id.type === 'ObjectPattern'
        && parent.id.properties.every((prop) => prop.type === 'ObjectProperty' && !prop.computed && prop.key.type === 'Identifier'
          && prop.value.type === 'Identifier' && prop.key.name === prop.value.name)
        && at.parentPath.parentPath.node.kind === 'const' && at.getFunctionParent() === null;
      if (!ok) problems.push(`가져오는 꼴: ${flat(code, at.parentPath.parentPath.isVariableDeclaration() ? parent : at.parentPath.node)}`);
    },
  });
  return problems;
}

// 한 모듈에서 가져온 이름이 나오는 자리 — 줄로 적는다. show(가져온 이름, 호출 노드 또는 null, code, 그 자리) 가 null 을 주면 문제다
// (부르지 않고 값으로 넘기는 자리는 호출 노드가 null 이다)
function importedUses(code, fromRel, home, show) {
  const rows = []; const problems = [];
  traverse(ast(code), {
    Identifier(at) {
      if (!at.isReferencedIdentifier()) return;
      const from = importedFrom(at.scope, at.node.name, fromRel);
      if (!from || from.module !== home) return;
      const parent = at.parentPath.node;
      const call = isCall(parent) && parent.callee === at.node ? parent : null;
      const row = show(from.imported, call, code, at);
      if (row === null) problems.push(`${call ? '적을 수 없는 호출' : '부르지 않고 쓴다'}: ${flat(code, parent)}`);
      else rows.push(row);
    },
  });
  return { rows, problems };
}

module.exports = {
  rel, sourceFiles, read, AUTH, CHAT_FILES, ast, flat, literal, isMember, isCall, memberName, ROUTE_VERBS, routeAround, routeName, isAdminRoute,
  importProblems, importedUses,
};
