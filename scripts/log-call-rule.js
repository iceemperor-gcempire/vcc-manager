// 로그 호출 규칙 (#1410) — 검사와 변환이 함께 쓰는 한 곳.
//
// 규칙: console.* 에는 글 하나만 넘긴다.
//   - 인자는 하나, 문자열 · 템플릿 · 그것들을 + 로 이은 것
//   - 객체를 통째로 글로 바꾸지 않는다 (JSON.stringify · inspect · util.format)
//   - console.dir · console.table 처럼 값을 펼쳐 찍는 메서드는 쓰지 않는다
//   - 오류 문구(.message · .stack)를 글에 직접 넣지 않는다
// 오류는 logError / logWarn / errorMessage, 여러 값은 logFields({ 이름: 값 }) 로 남긴다 (src/utils/logError.js).
//
// 로그 함수를 밖에서 받는 자리(테스트에서 바꿔 끼우려고)는 기본값으로만 `log = console.log` 를 쓸 수 있고,
// 그렇게 받은 log(…) 호출도 같은 규칙을 지킨다.
//
// 검사 대상은 서버로 도는 코드다 (src/, mcp-server/src/). scripts/ 는 운영자가 터미널에서 돌리는 도구라 대상이 아니다.

const fs = require('fs');
const path = require('path');
const parser = require('@babel/parser');
const traverse = require('@babel/traverse').default;

const ROOT = path.join(__dirname, '..');
const CHECKED_DIRS = ['src', 'mcp-server/src'];
const ALLOWED_METHODS = new Set(['log', 'info', 'warn', 'error', 'debug']);
/** 오류를 찍는 한 곳과 그 사본 — 여기만 만들어 둔 글을 변수로 넘긴다 */
const THE_ONE_PLACE = 'src/utils/logError.js';
const THE_ONE_PLACE_MIRROR = 'mcp-server/src/utils/logError.js';
const isTheOnePlace = (rel) => rel === THE_ONE_PLACE || rel === THE_ONE_PLACE_MIRROR;
const DUMPERS = /\bJSON\s*\.\s*stringify\b|\binspect\s*\(|\butil\s*\.\s*format\b/;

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
  return out.filter((f) => !isTestFile(path.relative(root, f).split(path.sep).join('/')));
}

const parse = (code) => parser.parse(code, { sourceType: 'unambiguous', plugins: ['jsx'] });

/** 글 하나로 볼 수 있는 식인가 — 문자열 · 템플릿 · 그 둘을 + 로 이은 것 */
const isTextExpression = (node) => {
  if (node.type === 'StringLiteral' || node.type === 'TemplateLiteral') return true;
  if (node.type === 'BinaryExpression' && node.operator === '+') return isTextExpression(node.left) || isTextExpression(node.right);
  return false;
};

/** console.<메서드>(…) 호출이면 메서드 이름, 아니면 null. console['log'] 처럼 돌려 쓴 것도 잡는다 */
const consoleMethod = (callee) => {
  if (callee.type !== 'MemberExpression' && callee.type !== 'OptionalMemberExpression') return null;
  if (callee.object.type !== 'Identifier' || callee.object.name !== 'console') return null;
  if (!callee.computed && callee.property.type === 'Identifier') return callee.property.name;
  if (callee.property.type === 'StringLiteral') return callee.property.value;
  return '(계산된 이름)';
};

/**
 * 소스 한 벌에서 규칙에 어긋나는 로그 호출을 찾는다.
 * @param {string} code
 * @returns {Array<{ line: number, reason: string, text: string }>}
 */
function findLogCallViolations(code) {
  const found = [];
  const ast = parse(code);
  const report = (node, reason) => {
    found.push({
      line: node.loc.start.line,
      reason,
      text: code.slice(node.start, node.end).replace(/\s+/g, ' ').slice(0, 120),
    });
  };
  const injectedIn = new Set();
  traverse(ast, {
    // console 을 다른 이름에 담거나 통째로 넘기면 호출 검사를 빠져나간다
    Identifier(p) {
      if (p.node.name !== 'console') return;
      const parent = p.parent;
      const isObjectOfMember = (parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.object === p.node;
      if (isObjectOfMember) {
        const grand = p.parentPath.parent;
        const isCallee = (grand.type === 'CallExpression' || grand.type === 'OptionalCallExpression') && grand.callee === parent;
        // 기본값으로 받는 자리만 허용: ({ log = console.log }) — 호출은 아래에서 같은 규칙으로 본다
        const isDefault = grand.type === 'AssignmentPattern' && grand.right === parent && grand.left.type === 'Identifier' && grand.left.name === 'log'
          && !parent.computed && parent.property.type === 'Identifier' && ALLOWED_METHODS.has(parent.property.name);
        if (isDefault) injectedIn.add(p.getFunctionParent()?.node);
        if (!isCallee && !isDefault) report(parent, 'console 의 메서드를 호출하지 않고 값으로 쓴다');
        return;
      }
      if (parent.type === 'ObjectProperty' && parent.key === p.node && !parent.computed) return;
      if ((parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') && parent.property === p.node && !parent.computed) return;
      report(p.node, 'console 을 값으로 쓴다');
    },
    'CallExpression|OptionalCallExpression'(p) {
      // console 을 기본값으로 받은 log 만 본다 — 이름만 같은 다른 함수는 대상이 아니다
      const injected = p.node.callee.type === 'Identifier' && p.node.callee.name === 'log'
        && injectedIn.has(p.scope.getBinding('log')?.scope.block);
      const method = injected ? 'log' : consoleMethod(p.node.callee);
      if (method === null) return;
      if (!ALLOWED_METHODS.has(method)) return report(p.node, `console.${method} 은 쓰지 않는다`);
      const args = p.node.arguments;
      if (args.length === 0) return;
      if (args.length > 1) return report(p.node, `인자가 ${args.length}개다 — 글 하나로 합치거나 logError · logFields 를 쓴다`);
      const [arg] = args;
      if (arg.type === 'SpreadElement' || !isTextExpression(arg)) return report(p.node, '인자가 글이 아니다');
      if (DUMPERS.test(code.slice(arg.start, arg.end))) report(p.node, '객체를 통째로 글로 바꾼다 (JSON.stringify · inspect)');
      // 오류 문구를 직접 넣으면 길이 제한과 "글이 아닌 문구" 처리를 건너뛴다
      p.get('arguments.0').traverse({
        'MemberExpression|OptionalMemberExpression'(m) {
          const prop = m.node.property;
          // logFields({ 이름: x.message }) 는 된다 — 값의 종류를 보고 길이를 자른다
          const holder = m.parentPath;
          const inFields = holder.isObjectProperty() && holder.node.value === m.node
            && holder.parentPath.parentPath.isCallExpression() && holder.parentPath.parentPath.node.callee.name === 'logFields';
          if (inFields) return;
          if (!m.node.computed && prop.type === 'Identifier' && (prop.name === 'message' || prop.name === 'stack')) {
            report(m.node, `.${prop.name} 을 글에 직접 넣는다 — errorMessage(err) · logError(글, err) 를 쓴다`);
          }
        },
      });
    },
  });
  return found;
}

module.exports = { ROOT, CHECKED_DIRS, THE_ONE_PLACE, THE_ONE_PLACE_MIRROR, isTheOnePlace, listSourceFiles, findLogCallViolations, parse };
