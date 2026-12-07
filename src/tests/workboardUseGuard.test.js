/**
 * "지금 이 작업판을 쓸 수 있는가"는 한 파일이 판정한다 (#1431) — 소스를 읽어 그 구조를 고정한다.
 *
 * 판정은 src/services/workboardUse.js 가 한다: 있는가 · 접근 그룹 · 판의 활성 · 서버의 활성. 그 구조가 기대는 것:
 *   - 접근을 판정하는 함수(접근 미들웨어 파일의 둘)는 판정 파일만 부른다
 *   - 판정 함수는 이름으로 가져와 부르고, 쓰임('reference' · 'open' · 'run')은 그 자리에 글로 적는다 — 누구를, 어느 식별자로,
 *     무슨 쓰임으로 판정하는지가 표에 적힌다
 *   - **판의 식별자를 저장하거나 다음 자리로 넘길 때는 받은 값이 아니라 판정이 돌려준 값을 쓴다** — 요청이 고른 식별자가
 *     들어오는 자리, 식별자 칸(`workboardId`)에 값을 적는 자리, 대기열 입구에 넘기는 자리를 표로 적는다
 *   - 작업판 · 서버 모델을 판정 파일 밖에서 직접 읽는 자리는 관리자 전용 라우트이거나, 표에 사유와 함께 적힌 자리다
 *   - 서버에 딸린 것을 읽는 라우트는 서버 문서를 읽기 전에 문을 지난다
 *   - 활성 칸(`isActive`)을 따로 읽어 판정하는 자리가 늘지 않는다 — 그 이름이 나오는 자리를 표로 적는다
 *   - 꺼진 것까지 싣는 목록(`includeInactive`)은 판정 파일의 함수 하나가 정한다
 *   - 사용자 문서의 즐겨찾기 칸은 src/services/favorites.js 만 읽고 쓴다
 *
 * **이 검사가 보는 것과 못 보는 것.** src/ 의 코드(테스트 제외 — src/scripts/ 포함)를 문법 트리로 읽고, **이름을 그대로 적은
 * 코드**를 본다. 실행해 보는 검사가 아니다 — 소스에 적힌 꼴과 순서를 본다.
 *   - 판의 식별자가 들어오는 자리: 요청의 부분(`req.body` · `req.query` · `req.params`, 그리고 `body` · `query` · `params` 라는
 *     이름의 값)에서 바로 읽는 줄과, `…workboardId` 라는 이름으로 풀어 받는(구조 분해) 모든 줄. 풀어 받는 쪽은 무엇에서 푸는지를
 *     가리지 않고 적고, 그 이름을 쓰는 자리마다 한 줄씩 적는다. 함수를 건너 값의 출처를 따라가지는 않는다
 *   - 서버 라우트의 문: 처리기 안에서 문의 이름과 서버 모델의 이름이 **소스에 처음 나오는 순서**를 견준다. 문이 실제로
 *     실행되는지는 길마다의 테스트가 본다
 *   - 판정 · 즐겨찾기 함수: 파일 맨 위에서 이름 그대로 풀어 가져온 것을 따라간다 — 다른 꼴로 가져오면 그 자체가 문제로 적힌다.
 *     가져온 함수를 부르지 않고 값으로 쓰는 것도 문제로 적힌다 (상수는 값으로 쓴 자리를 줄로 적는다)
 *   - 작업판 · 서버 모델: `const 이름 = require('…/models/…')` 로 담은 이름을 따라간다 (이름은 무엇이든). 다른 꼴로 들이면
 *     문제로 적힌다. 적는 것은 어느 라우트에서 어느 메서드를 부르는가까지다 — 조회 조건에 든 값이 어디서 왔는지는 보지 않는다
 *   - 활성 칸(`isActive`): 그 낱말이 나오는 자리 — 식별자 · 속성 이름 · 글 안의 낱말(붙여 읽는 칸 목록에 적은 것 포함)
 * 못 보는 것: 계산해 만든 이름(`obj[name]`), 펼쳐 넣는 객체(`{ ...body }`), 요청의 값을 다른 이름의 변수에 옮겨 담은 뒤의 흐름
 * (옮겨 담는 줄까지만 적힌다), 요청에서 오지 않은 식별자를 인자의 자리로 넘기는 것(`f(userId, job.workboardId)` — 대기열 입구만
 * 따로 적는다), 응답에 무엇을 싣는가. 저장소 맨 위의 scripts/ 는 서버가 받는 요청을 다루지 않아 읽지 않는다.
 *
 * **채팅 탭의 파일**(CHAT_FILES)은 다른 작업 줄기에서 고치는 중이다. 줄을 적는 표(splitChat 을 지나는 표)는 그 파일들의 줄을
 * 고정하지 않고 어느 파일에 그런 자리가 있는지만 적는다 — 새 파일에 같은 자리가 생기면 깨진다. 가져오는 꼴의 검사와
 * 목록 선택지(`includeInactive`)의 검사는 그 파일들도 똑같이 본다.
 *
 * 동작은 workboardUse.test.js 와 길마다의 테스트(generationRequestRun · pipelinePromptEnhance · pipelineStepBoardIds ·
 * projectWorkboards · serverListAccess · sequenceRoutes · favorites · generatedTextBoardRef …)가 본다. 여기는 **새 길이 생겼을 때
 * 알리는 자리**다. 깨지면 표에 한 줄 더하기 전에 **그 자리가 판정 파일을 지나는지, 적는 식별자가 판정이 돌려준 값인지**부터
 * 본다 — 아니면 표가 아니라 코드를 고친다.
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse, importedFrom } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');

const HOME = 'src/services/workboardUse.js';
const AUTH = 'src/middleware/auth.js';
const FAVORITES = 'src/services/favorites.js';
const SERVERS = 'src/routes/servers.js';
const RUNS = 'src/services/pipelineRunService.js';
// 채팅 탭의 파일 — 줄을 고정하지 않는다 (파일 머리말)
const CHAT_FILES = ['src/routes/chat.js', 'src/services/chatService.js', 'src/services/chatTools.js', 'src/services/generationParams.js'];

// ── 수집기 ── 글자가 아니라 문법 트리의 구조를 견준다 (띄어쓰기 · 줄바꿈 · 따옴표의 종류 · `?.` 에 따라 달라지지 않는다)
const parsed = new Map();
const ast = (code) => { if (!parsed.has(code)) parsed.set(code, parse(code)); return parsed.get(code); };
const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
const literal = (node) => (node.type === 'StringLiteral' ? node.value
  : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null);
const isMember = (node) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
const isCall = (node) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
// 이름을 그대로 적은 칸. 계산해 만든 이름은 null 이다 (이 검사가 보지 못한다)
const memberName = (node) => (node.computed ? literal(node.property) : node.property.name);
const keyName = (node) => (node.computed ? literal(node.key) : node.key.type === 'Identifier' ? node.key.name : literal(node.key));
// 글 안의 낱말 — 앞뒤가 이름에 쓰는 글자가 아니다 (`'$isActive'` 같은 꼴도 그 낱말이다)
const wordIn = (name) => new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`);

// 이름이 나오는 횟수 — 식별자 · 속성 이름 · 글(템플릿 포함) 안의 낱말
function mentions(code, names) {
  if (!names.some((name) => code.includes(name))) return 0;
  let count = 0;
  const inText = (text) => names.some((name) => wordIn(name).test(text));
  traverse(ast(code), {
    Identifier(at) { if (names.includes(at.node.name)) count += 1; },
    StringLiteral(at) { if (inText(at.node.value)) count += 1; },
    TemplateElement(at) { if (inText(at.node.value.raw)) count += 1; },
  });
  return count;
}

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
const where = (at, fromRel) => {
  const route = routeAround(at);
  return { admin: isAdminRoute(route, fromRel), name: routeName(route) };
};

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

// 한 모듈에서 가져온 이름이 나오는 자리 — 줄로 적는다. show(가져온 이름, 호출 노드 또는 null, code) 가 null 을 주면 문제다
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
      const row = show(from.imported, call, code);
      if (row === null) problems.push(`${call ? '적을 수 없는 호출' : '부르지 않고 쓴다'}: ${flat(code, parent)}`);
      else rows.push(row);
    },
  });
  return { rows, problems };
}
const argsText = (call, code) => call.arguments.map((arg) => flat(code, arg)).join(', ');

// 모델을 쓰는 자리. 모델은 `const X = require('…/models/<모델>')` 로 담은 이름으로 따라간다 (어느 깊이에서 담든).
// 관리자 전용 라우트 안의 자리는 세기만 하고(free), 그 밖의 자리는 줄로 적는다(pinned).
// 이름에 담지 않고 들이는 꼴은 problems 로, 등록만 하는 꼴(`require('…');` 한 줄)은 registers 로 돌려준다
function modelUses(code, fromRel, modelFile) {
  const out = { free: [], pinned: [], problems: [], registers: 0 };
  if (!code.includes(`models/${modelFile}`)) return out;
  const pattern = new RegExp(`(^|/)models/${modelFile}(\\.js)?$`);
  const bindings = new Set();
  traverse(ast(code), {
    ImportDeclaration(at) { if (pattern.test(at.node.source.value)) out.problems.push(`import 문: ${flat(code, at.node)}`); },
    CallExpression(at) {
      const { node } = at;
      if (node.callee.type !== 'Identifier' || node.callee.name !== 'require' || node.arguments.length !== 1) return;
      const source = literal(node.arguments[0]);
      if (source === null || !pattern.test(source)) return;
      const parent = at.parentPath;
      if (parent.isExpressionStatement()) { out.registers += 1; return; }
      if (parent.isVariableDeclarator() && parent.node.init === node && parent.node.id.type === 'Identifier' && parent.parentPath.node.kind === 'const') {
        bindings.add(at.scope.getBinding(parent.node.id.name));
      } else {
        out.problems.push(`들이는 꼴: ${flat(code, parent.node)}`);
      }
    },
  });
  if (bindings.size === 0) return out;
  traverse(ast(code), {
    Identifier(at) {
      if (!at.isReferencedIdentifier() || !bindings.has(at.scope.getBinding(at.node.name))) return;
      const parent = at.parentPath.node;
      let row;
      if (isMember(parent) && parent.object === at.node) {
        const grand = at.parentPath.parentPath.node;
        row = isCall(grand) && grand.callee === parent ? `${modelFile}.${memberName(parent)}(…)` : `${modelFile}.${memberName(parent)}`;
      } else if (parent.type === 'NewExpression' && parent.callee === at.node) {
        row = `new ${modelFile}(…)`;
      } else {
        row = `${modelFile} (값으로): ${flat(code, parent)}`;
      }
      const place = where(at, fromRel);
      if (place.admin) out.free.push(row); else out.pinned.push(`${row} @ ${place.name}`);
    },
  });
  return out;
}

// 칸 이름이 나오는 자리 (식별자 · 속성 이름 · 글 안의 낱말). 그 이름이 든 가장 작은 식을 적는다
function fieldMentions(code, fromRel, name) {
  const out = { free: [], pinned: [] };
  if (!code.includes(name)) return out;
  const word = wordIn(name);
  const rowFor = (at) => {
    let cur = at;
    while (cur.parentPath && isMember(cur.parentPath.node)) cur = cur.parentPath;
    const up = cur.parentPath && cur.parentPath.node;
    const small = up && ['UnaryExpression', 'BinaryExpression', 'AssignmentExpression', 'ObjectProperty', 'LogicalExpression'].includes(up.type);
    return flat(code, small ? up : cur.node);
  };
  const put = (at, row) => {
    const place = where(at, fromRel);
    if (place.admin) out.free.push(row); else out.pinned.push(`${row} @ ${place.name}`);
  };
  traverse(ast(code), {
    Identifier(at) { if (at.node.name === name) put(at, rowFor(at)); },
    StringLiteral(at) { if (word.test(at.node.value)) put(at, flat(code, at.node)); },
    TemplateElement(at) { if (word.test(at.node.value.raw)) put(at, flat(code, at.parentPath.node)); },
  });
  return out;
}

// 객체를 누가 받는가 — 그 객체를 인자로 받는 호출 · 담는 이름 · 돌려주는 자리
function receiverOf(code, objectPath) {
  for (let at = objectPath; at.parentPath; at = at.parentPath) {
    const parent = at.parentPath;
    if (isCall(parent.node) || parent.isNewExpression()) return `${parent.isNewExpression() ? 'new ' : ''}${flat(code, parent.node.callee)}(…)`;
    if (parent.isVariableDeclarator()) return `${flat(code, parent.node.id)} =`;
    if (parent.isAssignmentExpression()) return `${flat(code, parent.node.left)} =`;
    if (parent.isReturnStatement() || parent.isArrowFunctionExpression()) return 'return';
  }
  return '?';
}

// 이름이 name 인 칸에 값을 적는 자리 — `{ name: 값 }`(줄여 쓴 `{ name }` 포함)과 `x.name = 값`. 그 객체를 누가 받는지 함께 적는다
function slotRows(code, name) {
  if (!code.includes(name)) return [];
  const rows = [];
  traverse(ast(code), {
    ObjectProperty(at) {
      if (keyName(at.node) !== name || at.parentPath.isObjectPattern()) return;
      rows.push(`${receiverOf(code, at.parentPath)} ← ${name}: ${flat(code, at.node.value)}`);
    },
    AssignmentExpression(at) {
      const { left, operator, right } = at.node;
      if (isMember(left) && memberName(left) === name) rows.push(`${flat(code, left)} ${operator} ${flat(code, right)}`);
    },
  });
  return rows;
}

// 요청이 고른 판의 식별자가 들어오는 자리와 **그 값이 가는 자리** — 줄 하나가 값이 닿는 자리 하나다.
// 요청 객체에서 그 이름의 칸을 읽는 것(`req.body.workboardId` — 넘겨받은 `body` · `query` · `params` 에서 읽는 것도 같다)은 그것을 감싼 식을,
// 그 이름으로 풀어 받는 것(`const { workboardId } = …` · 함수의 인자 `({ workboardId })`)은 풀어 받은 이름을 쓰는 자리마다 감싼 식을 적는다
const BOARD_ID_NAME = /[wW]orkboardId$/;
const REQUEST_PART = /^(req\??\.)?(body|query|params)$/;
function boardIdEntries(code) {
  if (!/orkboardId/.test(code)) return [];
  const rows = [];
  // 값을 쓰는 자리를 적는다 — 객체에 넣으면 그 객체를 누가 받는지까지
  const goesTo = (use) => {
    const parent = use.parentPath;
    if (parent.isObjectProperty() && parent.node.value === use.node && !parent.parentPath.isObjectPattern()) {
      return `${receiverOf(code, parent.parentPath)} ← ${flat(code, parent.node)}`;
    }
    return flat(code, parent.node);
  };
  traverse(ast(code), {
    'MemberExpression|OptionalMemberExpression'(at) {
      const name = memberName(at.node);
      if (!name || !BOARD_ID_NAME.test(name) || !REQUEST_PART.test(flat(code, at.node.object))) return;
      rows.push(`${flat(code, at.node)} → ${goesTo(at)}`);
    },
    ObjectPattern(at) {
      const parent = at.parentPath.node;
      const from = parent.type === 'VariableDeclarator' && parent.init ? flat(code, parent.init) : '(함수의 인자)';
      for (const prop of at.node.properties) {
        if (prop.type !== 'ObjectProperty') continue;
        const name = keyName(prop);
        if (!name || !BOARD_ID_NAME.test(name)) continue;
        const entry = `{ ${name} } = ${from}`;
        const local = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
        const binding = local.type === 'Identifier' ? at.scope.getBinding(local.name) : null;
        if (!binding) { rows.push(`${entry} → (따라갈 수 없다: ${flat(code, prop.value)})`); continue; }
        if (binding.referencePaths.length === 0) rows.push(`${entry} → (쓰지 않는다)`);
        for (const use of binding.referencePaths) rows.push(`${entry} → ${goesTo(use)}`);
        for (const write of binding.constantViolations) rows.push(`${entry} → (다시 담는다) ${flat(code, write.node)}`);
      }
    },
  });
  return rows;
}

// 이름으로 부르는 호출의 인자 — `name(…)` · `x.name(…)`
function callsNamed(code, name) {
  if (!code.includes(name)) return [];
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee } = at.node;
      const called = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
      if (called === name) rows.push(`${name}(${argsText(at.node, code)})`);
    },
  });
  return rows;
}

// 라우트마다: 앞에 건 미들웨어와, 처리기 안에서 문(gates 의 이름)과 모델(model 로 담은 이름)이 처음 나오는 순서.
// 관리자 전용이 아닌데 문보다 모델이 먼저 나오면 unguarded 에 든다
function routeGates(code, fromRel, { gates, model }) {
  const rows = []; const unguarded = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { node } = at;
      if (!isMember(node.callee) || !ROUTE_VERBS.has(memberName(node.callee)) || flat(code, node.callee.object) !== 'router') return;
      const handler = node.arguments[node.arguments.length - 1];
      if (!handler || !/Function/.test(handler.type)) return;
      const route = { verb: memberName(node.callee), path: literal(node.arguments[0]), guards: node.arguments.slice(1, -1), scope: at.scope };
      const guards = route.guards.map((arg) => (isCall(arg) ? `${flat(code, arg.callee)}(…)` : flat(code, arg)));
      const firsts = new Map();
      at.get(`arguments.${node.arguments.length - 1}`).traverse({
        Identifier(inner) {
          if (!inner.isReferencedIdentifier()) return;
          const name = inner.node.name;
          if ((gates.includes(name) || name === model) && !firsts.has(name)) firsts.set(name, inner.node.start);
        },
      });
      const order = [...firsts.entries()].sort((a, b) => a[1] - b[1]).map(([name]) => name);
      const admin = isAdminRoute(route, fromRel);
      rows.push(`${routeName(route)} — ${guards.join(' · ')}${admin || order.length === 0 ? '' : ` — ${order.join(' → ')}`}`);
      if (!admin && order.includes(model) && !gates.includes(order[0])) unguarded.push(routeName(route));
    },
  });
  return { rows, unguarded };
}

// 함수 안에서 그 이름을 처음 쓰는 자리가 `if (!guard(이름)) throw …` 인가
function guardedFirstUse(code, functionName, paramName, guardName) {
  let verdict = '함수를 찾지 못했다';
  traverse(ast(code), {
    FunctionDeclaration(at) {
      if (!at.node.id || at.node.id.name !== functionName) return;
      const uses = [];
      at.get('body').traverse({ Identifier(inner) { if (inner.node.name === paramName && inner.isReferencedIdentifier()) uses.push(inner); } });
      uses.sort((a, b) => a.node.start - b.node.start);
      if (uses.length === 0) { verdict = '그 이름을 쓰지 않는다'; return; }
      const call = uses[0].parentPath;
      const not = call.parentPath;
      const test = not && not.parentPath;
      const ok = isCall(call.node) && call.node.callee.type === 'Identifier' && call.node.callee.name === guardName && call.node.arguments.length === 1
        && not.isUnaryExpression({ operator: '!' }) && test.isIfStatement() && test.node.test === not.node
        && test.get('consequent').isThrowStatement() && test.parentPath === at.get('body');
      verdict = ok ? 'ok' : `처음 쓰는 자리: ${flat(code, (test && test.isIfStatement() ? test : call).node)}`;
    },
  });
  return verdict;
}

// 파일마다 collect(code, 파일) 가 돌려준 줄을 모은다 — 파일 → 줄 목록 (정렬). 겹치는 줄도 그대로 둔다: 같은 꼴이 하나 더 생기면 드러난다
function tableOf(collect, only = () => true) {
  const table = {};
  for (const file of files) {
    if (!only(rel(file))) continue;
    const rows = collect(read(file), rel(file));
    if (rows.length > 0) table[rel(file)] = [...rows].sort();
  }
  return table;
}
// ── 수집기 끝 ──

// 표에서 채팅 탭의 파일을 떼어 낸다 — { ours: 나머지 표, chat: 그런 자리가 있는 채팅 파일 }
function splitChat(table) {
  const ours = {}; const chat = [];
  for (const [file, rows] of Object.entries(table)) {
    if (CHAT_FILES.includes(file)) chat.push(file); else ours[file] = rows;
  }
  return { ours, chat: chat.sort() };
}
// 검사 대조군에 쓰는 파일 이름 — 라우트 파일의 자리에서 가져오기 경로를 푼다
const SAMPLE = 'src/routes/example.js';

test('검사할 파일을 찾았다', () => {
  // 채팅 탭의 파일은 줄이 아니라 파일 이름으로 남는다 — 새 채팅 파일에 같은 자리가 생기면 그 목록이 달라진다
  expect(splitChat({ 'src/services/chatTools.js': ['x'], 'src/routes/a.js': ['y'], 'src/routes/chat.js': ['z', 'z'] })).toEqual({
    ours: { 'src/routes/a.js': ['y'] }, chat: ['src/routes/chat.js', 'src/services/chatTools.js'],
  });
  expect(files.length).toBeGreaterThan(150);
  for (const file of [HOME, AUTH, FAVORITES, SERVERS, RUNS, ...CHAT_FILES]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
  expect(files.filter((file) => rel(file).startsWith('src/routes/')).length).toBeGreaterThan(20);
});

describe('접근을 판정하는 함수는 판정 파일만 부른다', () => {
  const ACCESS = ['userHasWorkboardAccess', 'buildWorkboardAccessFilter'];

  test('그 이름이 나오는 파일은 정해져 있다', () => {
    const named = Object.keys(tableOf((code) => (mentions(code, ACCESS) > 0 ? ['나온다'] : [])));
    expect(named).toEqual([
      AUTH,                         // 정의하는 곳
      'src/routes/chat.js',         // 채팅 탭 — 판 목록 · 대화 시작 (다른 작업 줄기)
      'src/services/chatTools.js',  // 채팅 탭 — 판을 찾고 여는 도구 (다른 작업 줄기)
      HOME,
    ]);
  });

  test('검사가 그 이름을 실제로 잡는다', () => {
    for (const bad of [
      "const { userHasWorkboardAccess } = require('../middleware/auth');",
      'if (!auth.userHasWorkboardAccess(req.user, workboard)) throw new Error("no");',
      "const filter = auth['buildWorkboardAccessFilter'](req.user);",
      'const filter = { ...buildWorkboardAccessFilter(user), isActive: true };',
    ]) expect(mentions(bad, ACCESS)).toBeGreaterThan(0);
    for (const fine of [
      'if (!userHasProjectAccess(req.user, project)) throw new Error("no");',
      "const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open');",
    ]) expect(mentions(fine, ACCESS)).toBe(0);
  });
});

describe('판정 파일이 내보내는 것', () => {
  test('내보내는 이름은 정해져 있다 — 판정된 문서를 받는 함수는 하나뿐이고, 그 함수는 판정하지 않는다', () => {
    const source = read(HOME);
    const exported = /module\.exports = \{([^}]*)\}/.exec(source)[1].split(',').map((entry) => entry.split(':')[0].trim()).filter(Boolean).sort();
    expect(exported).toEqual([
      'BLOCK_REASONS',            // 막힌 이유의 값 목록
      'INACTIVE_LIST_REFUSAL',    // 꺼진 것까지 싣는 목록을 일반 사용자가 청했을 때의 답
      'describeBlock',            // 막힌 이유 → 실행 기록에 적는 글
      'hasOpenableWorkboardOn',   // 그 서버에 연결된, 열 수 있는 판이 있는가
      'inactiveIncluded',         // 꺼진 것까지 싣는 목록을 청할 수 있는가
      'listedWorkboardFilter',    // 목록 조건
      'loadWorkboard',            // 하나를 읽어 판정
      'loadWorkboardForQueue',    // 대기열 입구 — 판과 서버의 상태만
      'loadWorkboards',           // 여럿을 읽어 판정
      'openableWorkboardFilter',  // 열 수 있는 판의 조회 조건
      'refusalOf',                // 막힌 이유 → 응답
      'wasJudgedRunnable',        // 실행 판정으로 읽어 통과시킨 그 문서인가 (판정하지 않는다)
    ]);
    // 함수가 받는 것 — 식별자를 받아 스스로 읽는다 (식별자 자리에 문서를 건네도 `_id` 만 읽고 문서는 다시 읽는다).
    // 판정된 문서 그 자체를 받는 것은 wasJudgedRunnable 하나다
    const signatures = [];
    traverse(ast(source), {
      FunctionDeclaration(at) {
        if (at.parentPath.isProgram() && exported.includes(at.node.id.name)) signatures.push(`${at.node.id.name}(${at.node.params.map((param) => flat(source, param)).join(', ')})`);
      },
    });
    expect(signatures.sort()).toEqual([
      'describeBlock(block)',
      'hasOpenableWorkboardOn(user, serverId)',
      'inactiveIncluded(user, raw)',
      'listedWorkboardFilter(user, includeInactive)',
      'loadWorkboard(user, id, use, options)',
      'loadWorkboardForQueue(id)',
      'loadWorkboards(user, ids, use, options)',
      'openableWorkboardFilter(user)',
      'refusalOf(block, overrides = {})',
      'wasJudgedRunnable(workboard)',
    ]);
  });

  test('받은 문서의 상태를 판정해 주던 함수는 없다', () => {
    expect(Object.keys(tableOf((code) => (mentions(code, ['runStateBlock']) > 0 ? ['나온다'] : [])))).toEqual([]);
  });
});

describe('판정 함수를 부르는 자리', () => {
  const HOME_MODULE = /(^|\/)workboardUse(\.js)?$/;
  const VALUES = ['INACTIVE_LIST_REFUSAL', 'BLOCK_REASONS'];
  const READS = ['loadWorkboard', 'loadWorkboards'];
  // 판정 파일에서 가져온 이름이 나오는 자리를 줄로 적는다. 읽어 판정하는 함수는 쓰임을 그 자리에 글로 적어야 한다
  const judgeRow = (name, call, code) => {
    if (VALUES.includes(name)) return call === null ? `${name} (값)` : null;
    if (call === null) return null; // 함수를 부르지 않고 값으로 넘긴다
    if (READS.includes(name) && (!call.arguments[2] || literal(call.arguments[2]) === null)) return null;
    return `${name}(${argsText(call, code)})`;
  };
  const collect = (code, file) => importedUses(code, file, HOME, judgeRow);

  test('판정 파일은 이름으로 가져온다 — 통째로 담거나 이름을 바꿔 담지 않는다', () => {
    expect(tableOf((code) => importProblems(code, HOME_MODULE))).toEqual({});
  });

  test('가져온 판정 함수는 부르기만 한다 — 값으로 넘기지 않고, 쓰임은 글로 적는다', () => {
    expect(tableOf((code, file) => (file === HOME ? [] : collect(code, file).problems))).toEqual({});
  });

  // 줄마다: 누구를(첫 인자) · 어느 식별자로(둘째) · 무슨 쓰임으로(셋째) · 어떻게 읽어(넷째) 판정하는가.
  // 새 줄이 생기면 — 쓰임이 맞는가(적기만 하면 reference, 열면 open, 실행하면 run), 그 뒤에 쓰는 식별자가 판정이 돌려준 값인가를 본다
  test('부르는 자리는 정해져 있다', () => {
    const { ours, chat } = splitChat(tableOf((code, file) => (file === HOME ? [] : collect(code, file).rows)));
    expect(chat).toEqual([]); // 채팅 탭은 아직 판정 파일을 쓰지 않는다 — 쓰게 되면 이 줄을 고친다
    expect(ours).toEqual({
      'src/routes/dashboard.js': [
        'openableWorkboardFilter(req.user)',  // 대시보드의 판 사용량 — 열 수 있는 판만
      ],
      'src/routes/jobs.js': [
        "loadWorkboard(req.user, workboardId, 'run')",  // 프롬프트 생성 — 글 판을 실행한다
        'refusalOf(block, PROMPT_RUN_REFUSALS)',
      ],
      'src/routes/pipelines.js': [
        // 정의에 적는 단계의 판 · 프롬프트 늘려 쓰기의 판 — 적는 것은 접근할 수 있는 판만
        "loadWorkboards(user, [...ids, ...enhancerIds], 'reference', { lean: true })",
      ],
      'src/routes/projects.js': [
        "loadWorkboard(req.user, req.params.workboardId, 'open', { fields: '_id', lean: true })",  // 프로젝트에 새로 건다
        // 걸린 판의 목록 — 접근할 수 있는 판을 꺼진 것까지 싣는다
        "loadWorkboards(req.user, project.workboardIds || [], 'reference', { fields: PROJECT_WORKBOARD_FIELDS, serverFields: SERVER_LABEL_FIELDS, })",
        'refusalOf(block, ATTACH_REFUSALS)',
      ],
      'src/routes/promptGuides.js': [
        'INACTIVE_LIST_REFUSAL (값)',
        'INACTIVE_LIST_REFUSAL (값)',
        'inactiveIncluded(req.user, req.query.includeInactive)',
      ],
      'src/routes/sequenceRuns.js': [
        // 실행 기록 상세 — 실행 입력의 표시 이름을 단계 판의 입력 칸에서 읽는다. 지금 접근할 수 있는 판의 것만 (#1437)
        "loadWorkboards(req.user, (run.steps || []).map((step) => step.workboardId), 'reference', { fields: 'outputFormat additionalInputFields', lean: true, })",
        // 실행 시작 — 단계의 판을 모두 실행 판정으로
        "loadWorkboards(req.user, sequence.steps.map((s) => s.workboardId), 'run', { fields: 'name outputFormat additionalInputFields', serverFields: '_id', lean: true, })",
      ],
      'src/routes/sequences.js': [
        'describeBlock(blocked)',
        // 사용자 보기 — 단계마다 실행할 수 있는지 (user 는 부르는 라우트의 req.user)
        "loadWorkboards(user, ids, 'run', { fields: withFields ? `${STEP_BOARD_FIELDS} ${STEP_BOARD_INPUT_FIELDS}` : STEP_BOARD_FIELDS, serverFields: 'name serverType', lean: true, })",
      ],
      [SERVERS]: [
        'INACTIVE_LIST_REFUSAL (값)',
        'INACTIVE_LIST_REFUSAL (값)',
        'hasOpenableWorkboardOn(req.user, req.params.id)',  // 모델 동기화 상태
        'hasOpenableWorkboardOn(req.user, req.params.id)',  // LoRA 동기화 상태
        'inactiveIncluded(req.user, req.query.includeInactive)',
        // 서버에 딸린 모델 · LoRA 목록 — 일반 사용자는 그 서버에 연결된, 열 수 있는 판을 통해서
        "loadWorkboard(req.user, workboardId, 'open', { onServer: req.params.id })",
        // 관리자가 준 판 — 문이 아니라 목록을 거르는 기준이다 (그 서버의, 있는 판이면 꺼져 있어도 된다)
        "loadWorkboard(req.user, workboardId, 'reference', { onServer: req.params.id })",
        'refusalOf(block)',
      ],
      'src/routes/texts.js': [
        "loadWorkboard(user, raw, 'reference', { fields: '_id', lean: true })",  // 저장하는 글에 적는 판 (user 는 req.user)
      ],
      'src/routes/workboards.js': [
        'INACTIVE_LIST_REFUSAL (값)',
        'INACTIVE_LIST_REFUSAL (값)',
        'inactiveIncluded(req.user, req.query.includeInactive)',
        'listedWorkboardFilter(req.user, includeInactive)',
        "loadWorkboard(req.user, req.params.id, 'open', { serverFields: 'name serverType serverUrl', })",           // 판의 LoRA 목록
        "loadWorkboard(req.user, req.params.id, 'open', { serverFields: 'name serverType serverUrl', })",           // 판의 서버 LoRA 동기화를 시작한다 (관리자)
        "loadWorkboard(req.user, req.params.id, 'open', { serverFields: whole ? 'name serverType serverUrl isActive' : SERVER_LABEL_FIELDS, })",  // 판 열기
        'refusalOf(block, OPEN_REFUSALS)',
        'refusalOf(block, OPEN_REFUSALS)',
        'refusalOf(block, OPEN_REFUSALS)',
      ],
      'src/services/attachedBoards.js': [
        // 다른 문서에 붙여 싣는 판 (#1437) — 요청한 사용자의 적기 판정으로 읽는다 (user 는 부르는 라우트의 req.user)
        "loadWorkboards(user, written, 'reference', read)",
      ],
      [FAVORITES]: [
        "loadWorkboard(user, id, 'open', { fields: WORKBOARD_JUDGED })",            // 즐겨찾기에 넣어도 되는가
        "loadWorkboards(user, ids, 'open', read || { fields: WORKBOARD_JUDGED })",  // 지금 보이는 즐겨찾기
      ],
      'src/services/generationRequest.js': [
        "loadWorkboard(user, workboardId, 'run')",  // 생성 요청 — 다른 검사보다 먼저
        'refusalOf(block, RUN_REFUSALS)',
      ],
      [RUNS]: [
        'describeBlock(block)',
        "loadWorkboard(ctx.runner || null, pe.workboardId, 'run')",  // 프롬프트 늘려 쓰기의 글 판 — 실행 주인으로
        "loadWorkboard(runner, runStep.workboardId, 'run')",         // 단계의 판 — 실행 주인으로, 단계를 돌리기 직전에
        'wasJudgedRunnable(textWorkboard)',                          // 글 모델을 부르는 자리의 확인
      ],
      'src/services/queueService.js': [
        'describeBlock(block)',
        'loadWorkboardForQueue(workboardId)',  // 대기열 입구 — 판과 서버의 상태
      ],
      'src/services/targetWorkboardInstructions.js': [
        // 프롬프트를 맞춰 쓸 대상 판의 지침 — 열 수 있는 판만
        "loadWorkboard(user, targetWorkboardId, 'open', { fields: 'name promptGeneratorInstructions', lean: true, })",
        'refusalOf(block, TARGET_REFUSALS)',
      ],
      'src/utils/sequenceSteps.js': [
        'describeBlock(b.reason)',
      ],
    });
  });

  test('검사가 어긋난 꼴을 실제로 잡는다', () => {
    const imported = "const { loadWorkboard, loadWorkboards, refusalOf, INACTIVE_LIST_REFUSAL } = require('../services/workboardUse');\n";
    // 가져오는 꼴
    for (const bad of [
      "const use = require('../services/workboardUse');",
      "const { loadWorkboard: load } = require('../services/workboardUse');",
      "let { loadWorkboard } = require('../services/workboardUse');",
      "function f() { const { loadWorkboard } = require('../services/workboardUse'); return loadWorkboard; }",
      "const load = require('../services/workboardUse').loadWorkboard;",
      "import { loadWorkboard } from '../services/workboardUse.js';",
      "const use = await import('../services/workboardUse.js');",
    ]) expect(importProblems(bad, HOME_MODULE)).toHaveLength(1);
    expect(importProblems(imported, HOME_MODULE)).toEqual([]);
    // 부르는 꼴
    for (const bad of [
      `${imported}const judged = await Promise.all(ids.map(loadWorkboard));`,          // 값으로 넘긴다
      `${imported}const load = loadWorkboard;`,                                         // 다른 이름에 담는다
      `${imported}module.exports = { loadWorkboard };`,                                 // 다시 내보낸다
      `${imported}const { workboard } = await loadWorkboard(req.user, id, use);`,       // 쓰임이 글이 아니다
      `${imported}const { workboard } = await loadWorkboard(req.user, id);`,            // 쓰임이 없다
      `${imported}const judged = await loadWorkboards(req.user, ids, mode, {});`,
      `${imported}const refusal = INACTIVE_LIST_REFUSAL();`,                            // 값인 것을 부른다
    ]) expect(collect(bad, SAMPLE).problems).toHaveLength(1);
    const fine = collect(`${imported}async function handler(req, res) {\n  const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open', { lean: true });\n  if (block) return refusalOf(block);\n  return res.status(INACTIVE_LIST_REFUSAL.status).json(workboard);\n}`, SAMPLE);
    expect(fine.problems).toEqual([]);
    expect(fine.rows).toEqual(["loadWorkboard(req.user, req.params.id, 'open', { lean: true })", 'refusalOf(block)', 'INACTIVE_LIST_REFUSAL (값)']);
    // 이름만 같은 다른 함수는 판정 파일의 것이 아니다
    expect(collect("const loadWorkboard = (id) => id;\nloadWorkboard(1);", SAMPLE)).toEqual({ rows: [], problems: [] });
  });
});

describe('판의 식별자 — 저장하거나 넘기는 값은 판정이 돌려준 값이다', () => {
  // 요청이 고른 판의 식별자가 들어오는 자리와 그 값이 가는 자리 — 줄 하나가 값이 닿는 자리 하나다.
  // 값이 가는 곳은 셋뿐이다: 있는지 · 꼴만 보는 자리, 판정 파일을 부르는 자리, 판을 읽지 않는 자리(프로젝트에서 떼어 내기).
  // 새 줄이 생기면 — 받은 값이 판정을 지나지 않고 저장되거나, 조회 조건이 되거나, 다음 자리로 넘어가는가를 본다
  test('요청에서 판의 식별자를 읽는 자리와 그 값이 가는 자리는 정해져 있다', () => {
    const { ours, chat } = splitChat(tableOf((code) => boardIdEntries(code)));
    expect(chat).toEqual(['src/routes/chat.js', 'src/services/chatTools.js']);
    expect(ours).toEqual({
      'src/routes/jobs.js': [
        // 프롬프트 생성 — 대상 판은 그 지침을 읽는 함수로(아래 targetWorkboardInstructions), 돌릴 글 판은 실행 판정으로
        '{ targetWorkboardId } = req.body → loadTargetWorkboardInstructions(…) ← targetWorkboardId',
        '{ workboardId } = req.body → !workboardId',
        "{ workboardId } = req.body → loadWorkboard(req.user, workboardId, 'run')",
      ],
      'src/routes/projects.js': [
        "req.params.workboardId → loadWorkboard(req.user, req.params.workboardId, 'open', { fields: '_id', lean: true })",  // 새로 건다
        'req.params.workboardId → wbId = req.params.workboardId',  // 떼어 낸다 — 판을 읽지 않고, 목록에서 그 식별자를 뺀다
      ],
      [SERVERS]: [
        // 서버에 딸린 목록의 작업판 맥락 — 일반 사용자는 여는 판정으로. 관리자에게 판은 목록을 거르는 기준이라
        // 적는 판정으로 읽는다 (관리자는 판 없이도 읽는다 — 꺼진 판의 제한으로도 거를 수 있어야 한다)
        '{ workboardId } = req.query → !workboardId',
        "{ workboardId } = req.query → loadWorkboard(req.user, workboardId, 'open', { onServer: req.params.id })",
        "{ workboardId } = req.query → loadWorkboard(req.user, workboardId, 'reference', { onServer: req.params.id })",
      ],
      'src/routes/texts.js': [
        'req.body.workboardId → referableWorkboardId(req.user, req.body.workboardId)',  // 저장하는 글에 적는 판 — 적는 판정으로 간다
      ],
      'src/services/generationRequest.js': [
        // 생성 요청 — 실행 판정으로. 그 뒤로는 판정이 읽은 문서(wb)만 쓴다
        '{ workboardId } = body → !workboardId',
        "{ workboardId } = body → loadWorkboard(user, workboardId, 'run')",
      ],
      'src/services/targetWorkboardInstructions.js': [
        // 위 프롬프트 생성이 넘긴 값 — 꼴을 보고, 여는 판정으로
        '{ targetWorkboardId } = (함수의 인자) → !targetWorkboardId',
        "{ targetWorkboardId } = (함수의 인자) → loadWorkboard(user, targetWorkboardId, 'open', { fields: 'name promptGeneratorInstructions', lean: true, })",
        '{ targetWorkboardId } = (함수의 인자) → mongoose.isValidObjectId(targetWorkboardId)',
      ],
    });
  });

  // 식별자 칸에 값을 적는 자리 — 문서에 저장되는 자리마다 값이 어디서 왔는지 적는다.
  // 판정이 돌려준 값(`workboard._id` · `wb._id` · `boards.step` · `judged.of(…).id`)이거나, 서버가 만든 문서 · 저장된 정의의 값이다
  test('식별자 칸(workboardId)에 값을 적는 자리는 정해져 있다', () => {
    const { ours, chat } = splitChat(tableOf((code) => slotRows(code, 'workboardId'), (file) => !file.startsWith('src/models/')));
    expect(chat).toEqual(['src/routes/chat.js', 'src/services/chatTools.js']);
    expect(ours).toEqual({
      'src/routes/jobs.js': [
        'historyService.create(…) ← workboardId: workboard._id',  // 프롬프트 생성의 대화 — 판정이 읽은 문서
        'logFields(…) ← workboardId: workboard._id',              // 로그
      ],
      'src/routes/pipelineRuns.js': [
        'return ← workboardId: s.workboardId',  // 실행 기록의 단계 — 저장된 정의의 값 (실행기가 단계마다 다시 판정한다)
      ],
      'src/routes/pipelines.js': [
        'return ← workboardId: boards.enhancer || undefined',  // 정의에 저장 — 판정이 읽은 식별자
        'return ← workboardId: boards.step',                   // 정의에 저장 — 판정이 읽은 식별자
      ],
      'src/routes/projects.js': [
        // 프로젝트 가져오기 — 이 요청이 방금 만든 판의 문서
        'normalizePromptEnhance(…) ← workboardId: created.workboards[st.promptEnhance.workboardIndex]._id',
        'return ← workboardId: created.workboards[st.workboardIndex]._id',
      ],
      'src/routes/sequenceRuns.js': [
        'return ← workboardId: judged.of(s.workboardId).id',  // 실행 기록의 단계 — 판정이 읽은 식별자
      ],
      'src/routes/sequences.js': [
        'return ← workboardId: idOf(s?.workboardId)',  // 편집 미리보기 — 입력 출처를 계산할 임시 단계 (저장하지 않는다)
      ],
      'src/routes/texts.js': [
        // 저장하는 글 — 직접 보낸 내용이면 판정이 읽은 문서의 식별자(referableWorkboardId), 대화의 메시지면 그 대화에 적힌 판
        'GeneratedText.create(…) ← workboardId: workboardId || undefined',
      ],
      'src/routes/workboards.js': [
        // 관리자의 판 통계 · 삭제 전 확인 — 조회 조건 (저장하지 않는다)
        'ImageGenerationJob.aggregate(…) ← workboardId: mongoose.Types.ObjectId(req.params.id)',
        'ImageGenerationJob.countDocuments(…) ← workboardId: req.params.id',
        'ImageGenerationJob.countDocuments(…) ← workboardId: req.params.id',
        'ImageGenerationJob.find(…) ← workboardId: req.params.id',
      ],
      'src/services/generationRequest.js': [
        'logFields(…) ← workboardId: wb._id',  // 로그 — 판정이 읽은 문서
      ],
      [RUNS]: [
        "require('./historyService').create(…) ← workboardId: workboard._id",  // 글 단계의 대화 — 실행 판정을 통과한 문서
      ],
      'src/services/queueService.js': [
        // 대기열 입구 — 입구가 읽은 문서의 식별자를 작업에 적는다 (저장될 꼴 확인 · 작업 문서)
        "require('./historyService').create(…) ← workboardId: workboard._id",
        "require('./historyService').storedFormOf(…) ← workboardId: workboard._id",
      ],
      'src/utils/promptEnhance.js': [
        'return ← workboardId: workboardId || undefined',  // 받은 꼴을 다듬는다 — 저장하는 쪽(pipelines)이 판정이 읽은 식별자로 바꿔 적는다
      ],
      'src/utils/sequenceSteps.js': [
        // 관리 보기의 그룹별 점검(computeGroupCoverage) — 문제가 있는 단계의 식별자를 결과에 싣는다 (판이 없는 단계도 싣는다)
        'out.push(…) ← workboardId: workboardId',
        'out.push(…) ← workboardId: workboardId',
        // 작업 절차의 정의를 다듬는다(normalizeSequenceSteps — 관리자만 만든다) — 판이 있는지 본 식별자
        'step = ← workboardId: workboardId',
      ],
    });
  });

  test('대기열 입구에 넘기는 판의 식별자는 판정이 읽은 문서의 것이다', () => {
    expect(tableOf((code) => callsNamed(code, 'addImageGenerationJob'))).toEqual({
      'src/routes/jobs.js': [
        // 재시도 — 저장된 작업에 적힌 식별자를 그대로 넘긴다 (입구가 그 식별자로 판을 다시 읽는다)
        'addImageGenerationJob(job.userId, job.workboardId, job.inputData, { attachmentOwnerIds: retryOwners })',
      ],
      'src/services/generationRequest.js': [
        'addImageGenerationJob(user._id, wb._id, queued, { attachmentOwnerIds: attachmentOwners })',
      ],
      [RUNS]: [
        'addImageGenerationJob(userId, workboard._id, jobInput, { ...(ctx.jobMarker || {}), attachmentOwnerIds })',
      ],
    });
  });

  test('글 모델을 부르는 함수는 받은 판을 쓰기 전에 실행 판정을 통과한 문서인지 본다', () => {
    const source = read(RUNS);
    expect(guardedFirstUse(source, 'callTextWorkboard', 'textWorkboard', 'wasJudgedRunnable')).toBe('ok');
    // 그 함수를 부르는 자리 — 넘기는 판은 그 자리에서 실행 판정으로 읽은 문서다
    expect(callsNamed(source, 'callTextWorkboard').sort()).toEqual([
      'callTextWorkboard({ userId, run, textWorkboard: enhancer, inputData: enhancerInputs, definitionStep, targetWorkboard: stepWorkboard, userContent: imageNote ? `${request}\\n\\n${imageNote}` : request, images, ctx, })',
      'callTextWorkboard({ userId, run, textWorkboard: workboard, inputData, definitionStep, userContent: inputData.userPrompt, images: stepImages, ctx, })',
    ]);
    expect(Object.keys(tableOf((code) => callsNamed(code, 'callTextWorkboard')))).toEqual([RUNS]);
  });

  test('검사가 그 자리를 실제로 잡는다', () => {
    expect(boardIdEntries('const board = await Workboard.findById(req.body.workboardId);')).toEqual([
      'req.body.workboardId → Workboard.findById(req.body.workboardId)',
    ]);
    expect(boardIdEntries('await Job.create({ userId, workboardId: req.body.workboardId });')).toEqual([
      'req.body.workboardId → Job.create(…) ← workboardId: req.body.workboardId',
    ]);
    // 풀어 받은 이름은 쓰는 자리마다 줄이 생긴다 — 판정을 지나지 않고 가는 자리가 드러난다
    expect(boardIdEntries('const { workboardId, prompt } = req.query;\nconst job = await Job.create({ userId, workboardId });\nawait enqueue(userId, workboardId);')).toEqual([
      '{ workboardId } = req.query → Job.create(…) ← workboardId',
      '{ workboardId } = req.query → enqueue(userId, workboardId)',
    ]);
    expect(boardIdEntries('const { workboardId } = req.query;')).toEqual(['{ workboardId } = req.query → (쓰지 않는다)']);
    expect(boardIdEntries('async function run({ user, targetWorkboardId }) { return find(targetWorkboardId); }')).toEqual([
      '{ targetWorkboardId } = (함수의 인자) → find(targetWorkboardId)',
    ]);
    // 다른 이름에 담거나 기본값을 주어도 따라가고, 다시 담는 자리도 적는다. 더 풀어 받으면 따라갈 수 없다고 적는다
    expect(boardIdEntries('const { workboardId: id = null } = req.body;\nuse(id);')).toEqual(['{ workboardId } = req.body → use(id)']);
    expect(boardIdEntries('let { workboardId } = req.body;\nworkboardId = String(workboardId);')).toEqual([
      '{ workboardId } = req.body → String(workboardId)',
      '{ workboardId } = req.body → (다시 담는다) workboardId = String(workboardId)',
    ]);
    expect(boardIdEntries('const { workboardId: { _id } } = req.body;')).toEqual(['{ workboardId } = req.body → (따라갈 수 없다: { _id })']);
    expect(boardIdEntries("const id = req.params['workboardId'];")).toEqual(["req.params['workboardId'] → id = req.params['workboardId']"]);
    expect(boardIdEntries('const id = req?.body?.workboardId;')).toHaveLength(1);
    expect(boardIdEntries('async function submit({ user, body }) { return find(body.workboardId); }')).toEqual(['body.workboardId → find(body.workboardId)']);
    expect(boardIdEntries('const id = job.workboardId;')).toEqual([]); // 저장된 문서의 칸 — 요청이 고른 값이 아니다

    expect(slotRows('await Job.create({ userId, workboardId: req.body.workboardId });', 'workboardId')).toEqual(['Job.create(…) ← workboardId: req.body.workboardId']);
    expect(slotRows('await Job.create({ userId, workboardId });', 'workboardId')).toEqual(['Job.create(…) ← workboardId: workboardId']);
    expect(slotRows("const fields = { 'workboardId': id };", 'workboardId')).toEqual(['fields = ← workboardId: id']);
    expect(slotRows('job.workboardId = req.body.workboardId;', 'workboardId')).toEqual(['job.workboardId = req.body.workboardId']);
    expect(slotRows('const { workboardId } = req.body;', 'workboardId')).toEqual([]); // 풀어 받는 것은 적는 것이 아니다

    expect(callsNamed('await queue.addImageGenerationJob(userId, req.body.workboardId, input);', 'addImageGenerationJob')).toEqual([
      'addImageGenerationJob(userId, req.body.workboardId, input)',
    ]);
    // 판을 먼저 쓰고 나중에 확인하면 잡는다
    const late = 'async function callTextWorkboard({ textWorkboard }) {\n  const server = textWorkboard.serverId;\n  if (!wasJudgedRunnable(textWorkboard)) throw new Error("x");\n  return server;\n}';
    expect(guardedFirstUse(late, 'callTextWorkboard', 'textWorkboard', 'wasJudgedRunnable')).toBe('처음 쓰는 자리: textWorkboard.serverId');
    const soft = 'async function callTextWorkboard({ textWorkboard }) {\n  if (!wasJudgedRunnable(textWorkboard)) console.warn("x");\n  return textWorkboard.serverId;\n}';
    expect(guardedFirstUse(soft, 'callTextWorkboard', 'textWorkboard', 'wasJudgedRunnable')).not.toBe('ok');
    const nested = 'async function callTextWorkboard({ textWorkboard, ctx }) {\n  if (ctx.strict) { if (!wasJudgedRunnable(textWorkboard)) throw new Error("x"); }\n  return textWorkboard.serverId;\n}';
    expect(guardedFirstUse(nested, 'callTextWorkboard', 'textWorkboard', 'wasJudgedRunnable')).not.toBe('ok');
  });
});

describe('작업판 · 서버 모델을 판정 파일 밖에서 직접 읽는 자리', () => {
  const usesOf = (model) => {
    const pinned = {}; const free = {}; const problems = {}; const registers = {};
    for (const file of files) {
      const found = modelUses(read(file), rel(file), model);
      if (found.pinned.length > 0) pinned[rel(file)] = [...found.pinned].sort();
      if (found.free.length > 0) free[rel(file)] = found.free.length;
      if (found.problems.length > 0) problems[rel(file)] = found.problems;
      if (found.registers > 0) registers[rel(file)] = found.registers;
    }
    return { ...splitChat(pinned), free: Object.keys(free), problems, registers };
  };

  // 관리자 전용 라우트는 판을 있는 그대로 읽고 고친다 (관리 화면) — 줄을 적지 않는다. 그 밖의 자리는 전부 적는다.
  // 새 줄이 생기면: 그 자리가 요청한 사람에게 판을 쓰게(읽게 · 열게 · 실행하게) 하는가? 그렇다면 직접 읽지 말고 판정 파일을 부른다
  test('작업판 모델', () => {
    const found = usesOf('Workboard');
    expect(found.problems).toEqual({});
    expect(found.registers).toEqual({}); // 붙여 읽을 모델을 등록만 하는 파일 — 지금은 없다 (기록에 적힌 판은 붙이는 함수가 판정으로 읽는다, #1437)
    expect(found.chat).toEqual(['src/routes/chat.js', 'src/services/chatTools.js']);
    expect(found.free).toEqual([
      'src/routes/admin.js', 'src/routes/groups.js', 'src/routes/projects.js', 'src/routes/promptGuides.js', SERVERS, 'src/routes/workboards.js',
    ]);
    expect(found.ours).toEqual({
      // 기동 때 도는 이관 — 요청을 받지 않는다
      'src/migrations/assignDefaultGroupToWorkboards.js': ['Workboard.updateMany(…) @ (라우트 밖)'],
      'src/migrations/backfillCustomFieldRoles.js': ['Workboard.collection @ (라우트 밖)'],
      'src/migrations/dropBaseInputFieldsSchema.js': ['Workboard.collection @ (라우트 밖)', 'Workboard.collection @ (라우트 밖)'],
      'src/migrations/dropWorkboardApiFormat.js': ['Workboard.collection @ (라우트 밖)'],
      'src/migrations/repairDanglingGroupRefs.js': ['Workboard.find(…) @ (라우트 밖)', 'Workboard.updateOne(…) @ (라우트 밖)'],
      // 대시보드의 판 사용량 — 조회 조건은 판정 파일의 것 그대로다 (openableWorkboardFilter)
      'src/routes/dashboard.js': ['Workboard.find(…) @ get /workboard-usage'],
      // 재시도 — 작업의 주인(또는 관리자)인지 본 뒤, 저장된 작업의 판을 읽어 첨부 · 모델 · 입력값을 다시 확인한다.
      // 판과 서버의 상태는 대기열 입구가 다시 본다
      'src/routes/jobs.js': ['Workboard.findById(…) @ post /:id/retry'],
      // 관리 보기 · 편집 미리보기(loadStepWorkboards)와 정의 저장(prepareSteps) — 부르는 자리는 관리자만 지난다
      'src/routes/sequences.js': ['Workboard.find(…) @ (라우트 밖)', 'Workboard.find(…) @ (라우트 밖)'],
      // 판 목록 — 누구에게 무엇을 싣는가(접근 그룹 · 활성)는 판정 파일의 조건이다 (listedWorkboardFilter).
      // 라우트는 거기에 출력 종류 · 서버 종류 · 판 종류 · 검색 거름만 더한다
      'src/routes/workboards.js': ['Workboard.countDocuments(…) @ get /', 'Workboard.find(…) @ get /'],
      // 백업 · 복원 · 무결성 점검이 다루는 모델 표 — 부르는 라우트는 관리자 전용이고, 무결성 점검은 명령줄(src/scripts)에서도 돈다
      'src/services/backupCollections.js': ['Workboard (값으로): model: Workboard @ (라우트 밖)'],
      'src/services/integrityService.js': ['Workboard (값으로): Model: Workboard @ (라우트 밖)', 'Workboard (값으로): Model: Workboard @ (라우트 밖)'],
      // 히스토리 색인에 적어 둘 판의 이름 · 출력 종류 — 넘겨받은 작업 기록들에 적힌 판을 읽는다 (보는 사람을 받지 않는다)
      'src/services/historyKinds.js': ['Workboard.find(…) @ (라우트 밖)'],
      // 작업 절차 재시도 — 앞 단계 판의 출력 종류를 읽어 입력 출처를 정한다. 돌릴 단계의 판은 따로 실행 판정을 지난다
      [RUNS]: ['Workboard.findById(…) @ (라우트 밖)'],
      // 판정 파일 — 읽어서 판정하는 곳
      [HOME]: ['Workboard.exists(…) @ (라우트 밖)', 'Workboard.find(…) @ (라우트 밖)', 'Workboard.findById(…) @ (라우트 밖)', 'Workboard.findById(…) @ (라우트 밖)'],
    });
  });

  test('서버 모델', () => {
    const found = usesOf('Server');
    expect(found.problems).toEqual({});
    expect(found.registers).toEqual({});
    expect(found.chat).toEqual([]);
    expect(found.free).toEqual(['src/routes/projects.js', SERVERS, 'src/routes/workboards.js']);
    expect(found.ours).toEqual({
      // 기동 때 도는 이관
      'src/migrations/encryptExistingSecrets.js': ['Server.find(…) @ (라우트 밖)'],
      'src/migrations/migrateServerTypeToOpenAI.js': ['Server.updateMany(…) @ (라우트 밖)', 'Server.updateMany(…) @ (라우트 밖)'],
      // 서버 라우트 — 문을 지난 뒤에 읽는다 (아래 "서버 라우트의 문")
      [SERVERS]: [
        'Server.find(…) @ get /',
        'Server.findById(…) @ get /:id/loras',
        'Server.findById(…) @ get /:id/loras/status',
        'Server.findById(…) @ get /:id/models',
        'Server.findById(…) @ get /:id/models/status',
      ],
      // 판 목록을 서버 종류로 거를 때 — 그 종류인 서버의 식별자만 읽는다
      'src/routes/workboards.js': ['Server.find(…) @ get /'],
      // 백업 · 복원 · 무결성 점검이 다루는 모델 표
      'src/services/backupCollections.js': ['Server (값으로): model: Server @ (라우트 밖)'],
      'src/services/integrityService.js': ['Server (값으로): Model: Server @ (라우트 밖)'],
      // 워커가 작업의 서버 주소를 읽는다 — 대기열에서 꺼낸 작업
      'src/services/jobConnection.js': ['Server.findById(…) @ (라우트 밖)'],
    });
  });

  test('검사가 그 자리를 실제로 잡는다', () => {
    const head = "const { requireAuth, requireAdmin } = require('../middleware/auth');\nconst Workboard = require('../models/Workboard');\n";
    const inRoute = (guard, body) => `${head}router.get('/x/:id', ${guard}, async (req, res) => { ${body} });`;
    // 일반 라우트에서 직접 읽으면 줄이 생긴다
    expect(modelUses(inRoute('requireAuth', 'const wb = await Workboard.findById(req.params.id);'), SAMPLE, 'Workboard')).toMatchObject({
      pinned: ['Workboard.findById(…) @ get /x/:id'], free: [], problems: [],
    });
    // 관리자 전용 라우트 안은 적지 않는다
    expect(modelUses(inRoute('requireAdmin', 'const wb = await Workboard.findById(req.params.id);'), SAMPLE, 'Workboard')).toMatchObject({
      pinned: [], free: ['Workboard.findById(…)'],
    });
    expect(modelUses(inRoute('requireAdmin', 'const wb = new Workboard({ name: req.body.name });'), SAMPLE, 'Workboard').free).toEqual(['new Workboard(…)']);
    // 라우트 밖의 함수 · 값으로 넘기는 자리 · 속성만 읽는 자리도 적는다
    expect(modelUses(`${head}async function load(id) { return Workboard.findOne({ _id: id }); }`, SAMPLE, 'Workboard').pinned).toEqual(['Workboard.findOne(…) @ (라우트 밖)']);
    expect(modelUses(`${head}const models = [Workboard];`, SAMPLE, 'Workboard').pinned).toEqual(['Workboard (값으로): [Workboard] @ (라우트 밖)']);
    expect(modelUses(`${head}const raw = Workboard.collection;`, SAMPLE, 'Workboard').pinned).toEqual(['Workboard.collection @ (라우트 밖)']);
    // 이름만 requireAdmin 인 다른 함수를 건 라우트는 관리자 전용이 아니다
    const fake = "const requireAdmin = (req, res, next) => next();\nconst Workboard = require('../models/Workboard');\nrouter.get('/x', requireAdmin, async (req, res) => { await Workboard.find({}); });";
    expect(modelUses(fake, SAMPLE, 'Workboard').pinned).toEqual(['Workboard.find(…) @ get /x']);
    // 처리기 안에서 다시 담은 이름도 따라간다
    expect(modelUses("router.get('/x', requireAuth, async (req, res) => { const Board = require('../models/Workboard'); await Board.find({}); });", SAMPLE, 'Workboard').pinned)
      .toEqual(['Workboard.find(…) @ get /x']);
    // 이름에 담지 않고 들이면 따라갈 수 없다 — 문제로 알린다
    for (const bad of [
      "const found = await require('../models/Workboard').findById(id);",
      "const { findById } = require('../models/Workboard');",
      "let Workboard = require('../models/Workboard');",
      "import Workboard from '../models/Workboard.js';",
    ]) expect(modelUses(bad, SAMPLE, 'Workboard').problems).toHaveLength(1);
    expect(modelUses("require('../models/Workboard');", SAMPLE, 'Workboard')).toMatchObject({ registers: 1, problems: [], pinned: [] });
    // 다른 모델은 이 모델이 아니다
    expect(modelUses("const Server = require('../models/Server');\nServer.find({});", SAMPLE, 'Workboard')).toMatchObject({ pinned: [], free: [], problems: [] });
  });
});

describe('서버 라우트의 문', () => {
  const GATES = ['listWorkboardOf', 'hasOpenableWorkboardOn', 'inactiveIncluded'];
  const gatesOf = (code) => routeGates(code, SERVERS, { gates: GATES, model: 'Server' });

  // 줄마다: 앞에 건 미들웨어 — 처리기 안에서 문과 서버 모델이 처음 나오는 순서. 관리자 전용은 미들웨어가 문이다
  test('라우트마다 무엇이 문인지 정해져 있고, 서버 문서는 문을 지난 뒤에 읽는다', () => {
    const { rows, unguarded } = gatesOf(read(SERVERS));
    expect(unguarded).toEqual([]);
    expect(rows).toEqual([
      // 목록 — 켜진 서버는 로그인한 사용자에게 싣고, 꺼진 것까지 싣는 것은 관리자만 (응답에 싣는 칸은 여기서 보지 않는다)
      'get / — requireAuth — inactiveIncluded → Server',
      'get /:id — requireAdmin',
      'post / — requireAdmin · validateBody(…)',
      'put /:id — requireAdmin · validateBody(…)',
      'post /:id/health-check — requireAdmin',
      'post /health-check/all — requireAdmin',
      'get /:id/models — requireAuth — listWorkboardOf → Server',            // 그 서버에 연결된, 열 수 있는 판을 통해서 (기본 모드는 관리자만)
      'get /:id/loras — requireAuth — listWorkboardOf → Server',
      'post /:id/models/sync — requireAdmin',
      'get /:id/models/status — requireAuth — hasOpenableWorkboardOn → Server',  // 일반 사용자는 그 서버에 연결된 판을 열 수 있어야 한다 (관리자는 그대로 지난다)
      'delete /:id/models/cache — requireAdmin',
      'post /:id/loras/sync — requireAdmin',
      'get /:id/loras/status — requireAuth — hasOpenableWorkboardOn → Server',
      'delete /:id/loras/cache — requireAdmin',
      'post /:id/loras/sync/reset — requireAdmin',
      'post /:id/models/sync/reset — requireAdmin',
      'delete /:id — requireAdmin',
    ]);
  });

  test('검사가 문 없이 읽는 라우트를 실제로 잡는다', () => {
    const head = "const { requireAuth, requireAdmin } = require('../middleware/auth');\nconst Server = require('../models/Server');\n";
    const early = `${head}router.get('/:id/loras', requireAuth, async (req, res) => { const server = await Server.findById(req.params.id); const context = await listWorkboardOf(req, 'x'); });`;
    expect(gatesOf(early)).toEqual({ rows: ['get /:id/loras — requireAuth — Server → listWorkboardOf'], unguarded: ['get /:id/loras'] });
    const none = `${head}router.get('/:id/queue', requireAuth, async (req, res) => { res.json(await Server.findById(req.params.id)); });`;
    expect(gatesOf(none)).toEqual({ rows: ['get /:id/queue — requireAuth — Server'], unguarded: ['get /:id/queue'] });
    const admin = `${head}router.delete('/:id', requireAdmin, async (req, res) => { await Server.findByIdAndDelete(req.params.id); });`;
    expect(gatesOf(admin)).toEqual({ rows: ['delete /:id — requireAdmin'], unguarded: [] });
    const gated = `${head}router.get('/:id/loras', requireAuth, async (req, res) => { const context = await listWorkboardOf(req, 'x'); const server = await Server.findById(req.params.id); });`;
    expect(gatesOf(gated).unguarded).toEqual([]);
  });
});

describe('활성 칸(isActive) 이름이 나오는 자리', () => {
  // 작업판 · 서버 · 작업 절차 · 가이드 · 사용자 문서가 모두 같은 이름의 칸을 쓴다 — 이름만으로는 가를 수 없어 전부 적는다.
  // 관리자 전용 라우트 안(켜고 끄는 화면)은 적지 않는다. 모델 파일은 스키마 정의라 보지 않는다.
  // 새 줄이 생기면: 작업판이나 서버가 켜져 있는지를 여기서 따로 읽어 판정하는가? 그렇다면 판정 파일을 부른다
  test('그 자리는 정해져 있다', () => {
    const pinned = {}; const free = [];
    for (const file of files) {
      if (rel(file).startsWith('src/models/')) continue;
      const found = fieldMentions(read(file), rel(file), 'isActive');
      if (found.pinned.length > 0) pinned[rel(file)] = [...found.pinned].sort();
      if (found.free.length > 0) free.push(rel(file));
    }
    const { ours, chat } = splitChat(pinned);
    expect(chat).toEqual(['src/routes/chat.js', 'src/services/chatService.js', 'src/services/chatTools.js']);
    expect(free).toEqual(['src/routes/admin.js', 'src/routes/projects.js', 'src/routes/promptGuides.js', 'src/routes/sequences.js', SERVERS, 'src/routes/workboards.js']);
    expect(ours).toEqual({
      [AUTH]: [
        '!user.isActive @ (라우트 밖)',  // 사용자 계정 — 로그인 · 키 인증 (셋)
        '!user.isActive @ (라우트 밖)',
        '!user.isActive @ (라우트 밖)',
        'isActive: true @ (라우트 밖)',                  // 작업 절차의 접근 조건
        'sequence.isActive === false @ (라우트 밖)',     // 작업 절차의 접근 판정
      ],
      'src/routes/auth.js': [
        '!user.isActive @ get /google/callback',  // 사용자 계정
        '!user.isActive @ post /signin',
      ],
      'src/routes/projects.js': [
        // 프로젝트에 걸린 판의 목록에 싣는 칸 — 판정 파일에 넘긴다
        "'name description workboardType outputFormat isActive serverId additionalInputFields' @ (라우트 밖)",
      ],
      'src/routes/promptGuides.js': [
        'isActive: true @ get /',  // 가이드 목록의 조건
      ],
      'src/routes/sequenceRuns.js': [
        "'name isActive allowedGroupIds' @ get /:runId",  // 작업 절차 문서의 칸 (접근 판정에 쓴다)
      ],
      'src/routes/sequences.js': [
        // 관리 보기가 읽는 판의 칸 (부르는 자리는 관리자만 지난다)
        "`${STEP_BOARD_FIELDS} isActive allowedGroupIds serverId${withFields ? ` ${STEP_BOARD_INPUT_FIELDS}` : ''}` @ (라우트 밖)",
        'isActive: seq.isActive @ (라우트 밖)',  // 작업 절차의 활성을 응답에 싣는다 (둘)
        'isActive: seq.isActive @ (라우트 밖)',
        'isActive: true @ get /',                // 작업 절차 목록의 조건
      ],
      [SERVERS]: [
        'filter.isActive = true @ get /',  // 서버 목록의 조건
      ],
      'src/routes/workboards.js': [
        // 판정 파일에 넘기는 읽을 칸 · 관리자의 응답에 붙여 싣는 서버의 칸 (판정하지 않는다)
        "'name description outputFormat workboardType serverId version usageCount isActive allowedGroupIds updatedAt' @ (라우트 밖)",
        "'name serverType serverUrl isActive' @ get /",
        "'name serverType serverUrl isActive' @ get /:id",
      ],
      [FAVORITES]: [
        "'isActive allowedGroupIds' @ (라우트 밖)",  // 판정 파일에 넘기는 읽을 칸
      ],
      'src/services/promptGuideService.js': [
        'isActive: true @ (라우트 밖)',  // 켜진 가이드만 적용한다
      ],
      [HOME]: [
        "'isActive' @ (라우트 밖)",                      // 판정에 쓰는 칸은 늘 더해 읽는다 (판 · 서버)
        "'isActive' @ (라우트 밖)",
        'isActive: { $ne: false } @ (라우트 밖)',        // 열 수 있는 판의 조회 조건
        'server.isActive === false @ (라우트 밖)',       // 판정
        'workboard.isActive === false @ (라우트 밖)',    // 판정
      ],
      'src/services/workboardView.js': [
        // 일반 사용자에게 싣는 꼴에 적힌 칸 이름 · 싣지 않는 칸의 사유 (판정하지 않는다)
        "isActive: '일반 사용자의 목록에는 켜진 서버만 실린다' @ (라우트 밖)",
        'isActive: WHOLE @ (라우트 밖)',
        'isActive: WHOLE @ (라우트 밖)',
        'isActive: WHOLE @ (라우트 밖)',  // 정의의 단계에 붙여 싣는 판 — 화면이 "비활성"을 표시한다
      ],
      'src/utils/sequenceSteps.js': [
        'wb.isActive === false @ (라우트 밖)',  // 관리 화면의 안내 — 이 그룹이 단계의 판을 쓸 수 없는 까닭 (실행은 판정 파일이 정한다)
      ],
      'src/utils/validation.js': [
        'isActive: Joi.boolean() @ (라우트 밖)',  // 요청 본문의 꼴 (서버 만들기 · 고치기)
        'isActive: Joi.boolean() @ (라우트 밖)',
      ],
    });
  });

  test('검사가 그 이름을 실제로 잡는다', () => {
    const head = "const { requireAuth, requireAdmin } = require('../middleware/auth');\n";
    const inRoute = (guard, body) => `${head}router.get('/x', ${guard}, async (req, res) => { ${body} });`;
    const pinnedOf = (code) => fieldMentions(code, SAMPLE, 'isActive').pinned;
    expect(pinnedOf(inRoute('requireAuth', 'if (!workboard.isActive) return res.status(403).end();'))).toEqual(['!workboard.isActive @ get /x']);
    expect(pinnedOf(inRoute('requireAuth', 'if (wb.serverId?.isActive === false) return;'))).toEqual(['wb.serverId?.isActive === false @ get /x']);
    expect(pinnedOf(inRoute('requireAuth', "const on = workboard['isActive'];"))).toEqual(["'isActive' @ get /x"]);
    expect(pinnedOf('const filter = { serverId, isActive: true };')).toEqual(['isActive: true @ (라우트 밖)']);
    expect(pinnedOf("query.select('name isActive');")).toEqual(["'name isActive' @ (라우트 밖)"]);
    expect(pinnedOf("const stage = { $match: { on: '$isActive' } };")).toEqual(["'$isActive' @ (라우트 밖)"]);
    expect(pinnedOf('query.select(`name isActive ${extra}`);')).toEqual(['`name isActive ${extra}` @ (라우트 밖)']);
    expect(pinnedOf('const { isActive } = workboard;')).toHaveLength(2); // 줄여 쓴 칸은 이름과 값 두 자리다
    // 관리자 전용 라우트 안은 적지 않는다
    expect(fieldMentions(inRoute('requireAdmin', 'workboard.isActive = false;'), SAMPLE, 'isActive')).toEqual({ free: ['workboard.isActive = false'], pinned: [] });
    // 다른 이름은 그 이름이 아니다
    expect(pinnedOf("query.select('name isActiveNow');\nconst wasActive = doc.isActiveBefore;")).toEqual([]);
  });
});

describe('꺼진 것까지 싣는 목록은 판정 파일의 함수가 정한다', () => {
  const rowsOf = (name) => tableOf((code, file) => {
    const found = fieldMentions(code, file, name);
    return [...found.pinned, ...found.free.map((row) => `${row} @ (관리자 전용 라우트)`)];
  });

  // 요청의 값(`req.query.includeInactive`)은 inactiveIncluded 에 넘기는 자리에서만 읽고, 그 뒤로는 그 함수가 돌려준 값을 쓴다
  test('includeInactive 가 나오는 자리는 정해져 있다', () => {
    const route = [
      'includeInactive === null @ get /',   // 일반 사용자가 청했다 → 거절
      'includeInactive @ get /',            // 함수가 돌려준 값을 담는다
      'includeInactive @ get /',            // 그 값으로 조건을 만든다
      'req.query.includeInactive @ get /',  // inactiveIncluded 의 인자
    ];
    expect(rowsOf('includeInactive')).toEqual({
      'src/routes/promptGuides.js': route,
      [SERVERS]: ['!includeInactive @ get /', 'includeInactive === null @ get /', 'includeInactive @ get /', 'req.query.includeInactive @ get /'],
      'src/routes/workboards.js': route,
      [HOME]: ['includeInactive === true @ (라우트 밖)', 'includeInactive @ (라우트 밖)'],  // 목록 조건 함수의 인자
    });
  });

  test('요청의 includeInactive 는 inactiveIncluded 의 인자로만 읽는다', () => {
    const offenders = [];
    for (const file of files) {
      const code = read(file);
      if (!code.includes('includeInactive')) continue;
      traverse(ast(code), {
        'MemberExpression|OptionalMemberExpression'(at) {
          if (memberName(at.node) !== 'includeInactive') return;
          const call = at.parentPath.node;
          const from = isCall(call) && call.callee.type === 'Identifier' ? importedFrom(at.scope, call.callee.name, rel(file)) : null;
          const ok = !!from && from.module === HOME && from.imported === 'inactiveIncluded' && call.arguments[1] === at.node;
          if (!ok) offenders.push(`${rel(file)}: ${flat(code, call)}`);
        },
        ObjectPattern(at) {
          if (at.node.properties.some((prop) => prop.type === 'ObjectProperty' && keyName(prop) === 'includeInactive')) offenders.push(`${rel(file)}: ${flat(code, at.parentPath.node)}`);
        },
      });
    }
    expect(offenders).toEqual([]);
  });

  // includeAll 은 옛 판 종류(workboardType) 거름을 끌 뿐이다 — 누구에게나 같고, 접근 그룹 · 활성 조건은 넓히지 않는다
  test('includeAll 이 나오는 자리는 정해져 있다', () => {
    expect(rowsOf('includeAll')).toEqual({
      'src/routes/workboards.js': ["includeAll === 'true' @ get /", 'includeAll @ get /', 'includeAll @ get /'],
    });
  });
});

describe('즐겨찾기 칸은 한 파일만 읽고 쓴다', () => {
  const FIELDS = ['favoriteProjects', 'favoriteWorkboards'];
  const FAVORITES_MODULE = /(^|\/)favorites(\.js)?$/;
  const collect = (code, file) => importedUses(code, file, FAVORITES, (name, call, source) => (call ? `${name}(${argsText(call, source)})` : null));

  test('사용자 문서의 즐겨찾기 칸 이름이 나오는 파일은 정해져 있다', () => {
    expect(Object.keys(tableOf((code) => (mentions(code, FIELDS) > 0 ? ['나온다'] : [])))).toEqual([
      'src/models/User.js',  // 스키마
      FAVORITES,
    ]);
  });

  test('즐겨찾기 함수를 부르는 자리는 정해져 있다', () => {
    expect(tableOf((code) => importProblems(code, FAVORITES_MODULE))).toEqual({});
    expect(tableOf((code, file) => (file === FAVORITES ? [] : collect(code, file).problems))).toEqual({});
    expect(tableOf((code, file) => (file === FAVORITES ? [] : collect(code, file).rows))).toEqual({
      'src/routes/projects.js': [
        "favoriteIdsOf(req.user, 'project')",                    // 목록 · 상세의 별 표시
        "favoriteIdsOf(req.user, 'project')",
        "forgetFavorite('project', project._id)",                // 프로젝트를 지울 때
        "listFavorites(req.user, 'project', { listed: true })",
        "toggleFavorite(req.user, 'project', req.params.id)",
      ],
      'src/routes/workboards.js': [
        "forgetFavorite('workboard', workboard._id)",            // 판을 지울 때
        "listFavorites(req.user, 'workboard', { fields: FAVORITE_WORKBOARD_FIELDS, serverFields: SERVER_LABEL_FIELDS, })",
        "toggleFavorite(req.user, 'workboard', req.params.id)",
      ],
    });
  });

  test('검사가 그 이름을 실제로 잡는다', () => {
    for (const bad of [
      'user.favoriteWorkboards.push(workboard._id);',
      "await User.updateOne({ _id: id }, { $pull: { favoriteProjects: projectId } });",
      "const user = await User.findById(id).select('favoriteWorkboards');",
      'const { favoriteProjects = [] } = user;',
    ]) expect(mentions(bad, FIELDS)).toBeGreaterThan(0);
    expect(mentions("const { items } = await listFavorites(req.user, 'workboard');", FIELDS)).toBe(0);
    const imported = "const { toggleFavorite } = require('../services/favorites');\n";
    expect(collect(`${imported}const toggle = toggleFavorite;`, SAMPLE).problems).toHaveLength(1);
    expect(collect(`${imported}await toggleFavorite(req.user, 'workboard', req.params.id);`, SAMPLE)).toEqual({
      rows: ["toggleFavorite(req.user, 'workboard', req.params.id)"], problems: [],
    });
  });
});
