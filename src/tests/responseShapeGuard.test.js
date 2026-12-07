/**
 * 일반 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드는 꼴 파일을 거친다 (#1437) — 소스를 읽어 그 구조를 고정한다.
 *
 * 꼴은 src/services/workboardView.js 가 정한다. 그 구조가 기대는 것:
 *   - 관리자 전용이 아닌 응답에 그 문서를 실을 때는 **싣는 줄에서** 꼴 함수를 부른다 —
 *     `res.json({ workboards: boardCard(found) })` · `res.json({ workboard: shownTo(req.user, payload, boardDetail) })`.
 *     꼴 함수는 목록도 받는다 (`found.map(boardCard)` 로 쓰지 않는다 — 이 검사가 그 꼴을 알아보지 못한다)
 *   - 꼴 함수는 넷이다 — `boardCard` · `boardDetail` · `serverStatus` · `guideLabel`. `shownTo(req.user, 값, 꼴)` 은
 *     첫 자리에 그 라우트 처리기가 받은 요청의 사용자(`req.user`)를, 셋째 자리에 그 넷 가운데 하나를 적었을 때만 꼴을 거친 것으로 본다
 *     (다른 값을 사용자 자리에 적으면 누구에게 통째로 나가는지를 그 값이 정한다 — 변수에 옮겨 담은 것도 알아보지 않는다)
 *   - 길마다 싣는 줄에서 부르는 꼴 함수도 표로 적어 둔다 (둘째 표) — 꼴 함수가 다른 것으로 바뀌어도 알 수 있게
 *   - 꼴 함수를 거치지 않고 그 문서에서 온 값이 응답에 실리는 자리는 아래 표에 사유와 함께 적힌 자리뿐이다
 *
 * **이 검사가 보는 것.** src/ 의 코드(테스트 제외)를 문법 트리로 읽는다. 응답을 보내는 호출(`.json(…)` · `.send(…)` · `.write(…)`)의
 * 인자 안에서, "그 문서에서 온 값"을 담은 이름이 꼴 함수의 호출 밖에 나오는 자리를 줄로 적는다. 관리자 전용 라우트는 적지 않는다.
 * "그 문서에서 온 값"은 이렇게 따라간다 (응답을 보내는 호출을 감싼 가장 바깥 함수 안에서):
 *   - 작업판 · 서버 · 가이드 모델을 부른 결과 (`const X = require('…/models/<모델>')` 로 담은 이름)
 *   - 판정 파일이 읽어 준 문서 — `loadWorkboard` · `loadWorkboardForQueue` 의 `workboard`, `loadWorkboards` 의 결과
 *   - 즐겨찾기 목록의 `items`
 *   - 같은 파일에서, 위의 것을 부르는 함수를 부른 결과
 *   - 위의 값에서 만든 값 (그 이름이 나오는 식으로 채운 변수 · 그 이름을 대입한 변수)
 * **못 보는 것** — 아래 꼴로 쓰면 이 검사를 지나친다. 그렇게 쓰지 않는다 (문서는 모델 · 판정 파일에서 읽어 변수에 담고,
 * 응답은 그 라우트의 처리기에서 `res.json(…)` 으로 보낸다):
 *   - 다른 파일의 함수가 돌려준 문서, 함수의 인자로 넘어온 문서, 다른 문서에 붙여 읽은 판(`populate`), 계산해 만든 이름
 *   - 모델을 다른 이름에 다시 담거나(별칭) 다른 파일이 다시 내보낸 것
 *   - 객체의 칸에 넣은 값(`body.extra = found`) — 변수에 담거나 대입한 것만 따라간다
 *   - 콜백 · 이어 부른 then 이 받은 문서, 응답을 대신 보내 주는 함수, 요청 · 응답 객체에 실어 둔 값(`res.locals`)
 *   - `res.json` 을 다른 이름에 담아 부른 것, `res.end(JSON.stringify(…))`
 *   - 꼴 함수에 무엇을 넘겼는지 (꼴 함수는 무엇을 받든 꼴에 적힌 칸만 내보낸다 — 넘긴 값은 보지 않는다)
 *   - 어느 사용자가 어느 줄을 지나는지 — 싣는 줄을 가르는 조건(`if (!seesWhole(req.user)) return …`)과, `req.user` 에 무엇이
 *     담겨 있는지(인증 미들웨어가 채운다)는 읽지 않는다. 사용자마다 무엇이 실리는지는 길마다의 테스트가 응답 본문으로 본다
 *   - 실행 중에 바꿔 끼운 함수 (`require(…).boardCard = …` · 꼴 파일의 내보내는 값을 고친 것)
 *   - 던져진 오류의 문구가 응답에 실리는 것 (`catch (error) { res.json({ message: error.message }) }`) — 문서의 값이 문구에
 *     들어가 있어도 이 검사는 오류 객체를 따라가지 않는다
 * 꼴 함수를 이름 그대로 풀어 가져오지 않은 호출은 꼴 함수로 알아보지 못해 표에 줄이 생긴다.
 * 실행해 보는 검사가 아니다 — 무엇이 실리는지는 responseShapeRoutes.test.js 가 응답 본문 전체를 견주어 본다
 * (판 · 서버 · 가이드를 싣는 응답을 새로 만들면 그 테스트에 길을 더한다).
 *
 * **채팅 탭의 파일**(CHAT_FILES)은 다른 작업 줄기에서 고치는 중이다. 줄을 고정하지 않고 그런 자리가 있는지만 적는다.
 *
 * 여기는 **새 길이 생겼을 때 알리는 자리**다. 깨지면 표에 한 줄 더하기 전에 **그 값이 일반 사용자에게 실려도 되는 칸인지,
 * 꼴 함수를 거치면 되는 자리인지**부터 본다 — 문서를 통째로 싣는 줄(이름만 적힌 줄)은 표가 아니라 코드를 고친다.
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse, importedFrom } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');

const VIEW = 'src/services/workboardView.js';
const USE = 'src/services/workboardUse.js';
const FAVORITES = 'src/services/favorites.js';
const AUTH = 'src/middleware/auth.js';
const CHAT_FILES = ['src/routes/chat.js', 'src/services/chatService.js', 'src/services/chatTools.js', 'src/services/generationParams.js'];

// 꼴 함수 — 이 호출의 인자 안은 보지 않는다
const VIEWS = ['boardCard', 'boardDetail', 'serverStatus', 'guideLabel'];
// 요청한 사용자에 따라 꼴을 거치게 하는 함수 — 첫 인자가 처리기가 받은 요청의 사용자이고 셋째 인자가 꼴 함수일 때만 꼴을 거친 것이다
const SHOWN_TO = 'shownTo';
// 문서를 읽어 주는 함수 — 풀어 받을 때 문서가 담기는 이름 (null 이면 결과가 통째로 문서를 담는다)
const READERS = {
  [USE]: { loadWorkboard: ['workboard'], loadWorkboardForQueue: ['workboard'], loadWorkboards: null },
  [FAVORITES]: { listFavorites: ['items'] },
};
const MODELS = ['Workboard', 'Server', 'PromptGuide'];
// 모델의 메서드 가운데 문서를 돌려주지 않는 것 — 개수 · 있는지 · 고친 결과
const NOT_DOCUMENTS = new Set(['countDocuments', 'estimatedDocumentCount', 'exists', 'updateOne', 'updateMany', 'deleteOne', 'deleteMany']);
const SENDS = new Set(['json', 'send', 'write']);
const ROUTE_VERBS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'use']);

// ── 수집기 ──
const isMember = (node) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
const isCall = (node) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
const literal = (node) => (node.type === 'StringLiteral' ? node.value
  : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null);
const memberName = (node) => (node.computed ? literal(node.property) : node.property.name);
const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
const isFunction = (node) => ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod'].includes(node.type);

// 이 자리를 감싼 라우트 등록 — `router.get('/x', 미들웨어…, 처리기)` 의 처리기 안이면 그 등록을 돌려준다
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

/**
 * 한 파일에서 응답을 보내는 호출을 읽는다 (관리자 전용 라우트 제외). 글로 미리 거르지 않는다 — 문법 트리가 정한다.
 * @returns {{ raw: string[], viewed: string[] }} 소스에 나오는 순서로 —
 *   raw: 꼴 함수 밖에서 문서의 값이 실리는 자리 `라우트 · 실리는 식`
 *   viewed: 싣는 줄에서 부른 꼴 함수 `라우트 · 꼴 함수` (shownTo 는 `shownTo → 꼴 함수`)
 */
function responseRows(code, fromRel) {
  const tree = parse(code);

  // 모델을 담은 이름 — `const X = require('…/models/<모델>')`
  const modelBindings = new Set();
  // 이 파일의 함수 가운데 문서를 읽어 주는 것 (아래에서 채운다)
  const localReaders = new Set();
  traverse(tree, {
    VariableDeclarator(at) {
      const { id, init } = at.node;
      if (id.type !== 'Identifier' || !init || !isCall(init) || init.callee.type !== 'Identifier' || init.callee.name !== 'require') return;
      const source = init.arguments.length === 1 ? literal(init.arguments[0]) : null;
      if (source && MODELS.some((model) => new RegExp(`(^|/)models/${model}(\\.js)?$`).test(source))) modelBindings.add(at.scope.getBinding(id.name));
    },
  });

  // 가져온 이름이 무엇인가
  const imported = (at, name) => importedFrom(at.scope, name, fromRel);
  // 꼴 파일에서 그 이름들 가운데 하나로 가져온 것인가
  const fromView = (at, node, names) => {
    if (!node || node.type !== 'Identifier') return false;
    const from = imported(at, node.name);
    return !!from && from.module === VIEW && names.includes(from.imported);
  };
  // `req.user` 인가 — 이 자리를 감싼 라우트 처리기가 첫 인자로 받은 요청의 `user` 칸을 그대로 적은 것
  const isRequestUser = (at, node) => {
    if (!node || node.type !== 'MemberExpression' || node.computed || node.property.name !== 'user' || node.object.type !== 'Identifier') return false;
    const route = routeAround(at);
    const binding = at.scope.getBinding(node.object.name);
    return !!route && !!binding && binding.kind === 'param' && binding.identifier === route.handler.node.params[0];
  };
  // 꼴을 거치는 호출이면 그 이름 (`boardCard` · `shownTo → boardCard`), 아니면 null
  const viewName = (at) => {
    if (!isCall(at.node)) return null;
    const { callee, arguments: args } = at.node;
    if (fromView(at, callee, VIEWS)) return imported(at, callee.name).imported;
    if (fromView(at, callee, [SHOWN_TO]) && args.length === 3 && isRequestUser(at, args[0]) && fromView(at, args[2], VIEWS)) {
      return `${SHOWN_TO} → ${imported(at, args[2].name).imported}`;
    }
    return null;
  };
  const isViewCall = (at) => viewName(at) !== null;
  // 문서를 읽는 호출이면 그 종류 — { keys: 문서가 담기는 이름들 | null }. 아니면 undefined
  const readerOf = (at) => {
    const { node } = at;
    if (node.type === 'NewExpression' && node.callee.type === 'Identifier' && modelBindings.has(at.scope.getBinding(node.callee.name))) return { keys: null };
    if (!isCall(node)) return undefined;
    if (node.callee.type === 'Identifier') {
      const from = imported(at, node.callee.name);
      if (from && READERS[from.module] && Object.prototype.hasOwnProperty.call(READERS[from.module], from.imported)) {
        // 즐겨찾기는 종류를 글로 적어 부른다 — 작업판이 아닌 종류는 이 검사의 문서가 아니다
        const kind = from.imported === 'listFavorites' && node.arguments[1] ? literal(node.arguments[1]) : null;
        if (kind !== null && kind !== 'workboard') return undefined;
        return { keys: READERS[from.module][from.imported] };
      }
      if (localReaders.has(at.scope.getBinding(node.callee.name))) return { keys: null };
      return undefined;
    }
    // 모델의 메서드를 부른다 (이어 부른 것까지 — `.find().select()`). 문서를 돌려주지 않는 메서드는 뺀다
    let root = node.callee;
    let first = null;
    while (isMember(root) || isCall(root)) {
      if (isMember(root)) { first = memberName(root); root = root.object; } else root = root.callee;
    }
    if (root.type !== 'Identifier' || !modelBindings.has(at.scope.getBinding(root.name))) return undefined;
    return NOT_DOCUMENTS.has(first) ? undefined : { keys: null };
  };

  // 이 파일의 함수 가운데, 안에서 문서를 읽는 것 — 그 함수를 부른 결과도 문서를 담는다
  const namedFunctions = [];
  traverse(tree, {
    FunctionDeclaration(at) { if (at.node.id) namedFunctions.push({ binding: at.scope.parent.getBinding(at.node.id.name), body: at }); },
    VariableDeclarator(at) {
      const init = at.get('init');
      if (at.node.id.type === 'Identifier' && init.node && isFunction(init.node)) namedFunctions.push({ binding: at.scope.getBinding(at.node.id.name), body: init });
    },
  });
  for (let grew = true; grew;) {
    grew = false;
    for (const fn of namedFunctions) {
      if (!fn.binding || localReaders.has(fn.binding)) continue;
      let reads = false;
      fn.body.traverse({ enter(at) { if (!reads && (isCall(at.node) || at.node.type === 'NewExpression') && readerOf(at)) { reads = true; at.stop(); } } });
      if (reads) { localReaders.add(fn.binding); grew = true; }
    }
  }

  // 풀어 받는 자리의 이름들 — [이름, 맨 위에서 풀어 받은 칸 이름 | undefined]
  const boundNames = (pattern, key) => {
    if (pattern.type === 'Identifier') return [[pattern.name, key]];
    if (pattern.type === 'AssignmentPattern') return boundNames(pattern.left, key);
    if (pattern.type === 'RestElement') return boundNames(pattern.argument, key);
    if (pattern.type === 'ArrayPattern') return pattern.elements.filter(Boolean).flatMap((element) => boundNames(element, key));
    if (pattern.type === 'ObjectPattern') {
      return pattern.properties.flatMap((prop) => (prop.type === 'RestElement'
        ? boundNames(prop.argument, key)
        : boundNames(prop.value, key === undefined && !prop.computed && prop.key.type === 'Identifier' ? prop.key.name : key)));
    }
    return [];
  };
  // 식이 곧 문서를 읽는 호출이면 그 종류 (await · 괄호 · 둘로 갈린 식을 벗긴다). 갈린 두 쪽이 다르면 통째로 본다
  const directReader = (at) => {
    if (at.isAwaitExpression()) return directReader(at.get('argument'));
    if (at.node.type === 'ParenthesizedExpression') return directReader(at.get('expression'));
    if (at.isConditionalExpression()) {
      const [a, b] = [directReader(at.get('consequent')), directReader(at.get('alternate'))];
      return a && b && String(a.keys) === String(b.keys) ? a : undefined;
    }
    return readerOf(at);
  };

  // 함수 하나 안에서 "문서에서 온 값"을 담은 이름들
  const taintCache = new Map();
  function taintedIn(fn) {
    if (taintCache.has(fn.node)) return taintCache.get(fn.node);
    const tainted = new Set();
    const carries = (at) => {
      let found = false;
      const check = (inner) => {
        if (found) return;
        if (isViewCall(inner)) { inner.skip(); return; }   // 꼴을 거친 값은 문서가 아니다
        if ((isCall(inner.node) || inner.node.type === 'NewExpression') && readerOf(inner)) found = true;
        else if (inner.isIdentifier() && inner.isReferencedIdentifier() && tainted.has(inner.scope.getBinding(inner.node.name))) found = true;
      };
      check(at);
      if (!found && !isViewCall(at)) at.traverse({ enter(inner) { check(inner); if (found) inner.stop(); } });
      return found;
    };
    const add = (binding) => { if (binding && !tainted.has(binding)) { tainted.add(binding); return true; } return false; };
    for (let grew = true; grew;) {
      grew = false;
      fn.traverse({
        VariableDeclarator(at) {
          const init = at.get('init');
          if (!init.node || isFunction(init.node)) return;
          const direct = directReader(init);
          if (!direct && !carries(init)) return;
          for (const [name, key] of boundNames(at.node.id, undefined)) {
            if (direct && direct.keys && key !== undefined && !direct.keys.includes(key)) continue;
            if (add(at.scope.getBinding(name))) grew = true;
          }
        },
        AssignmentExpression(at) {
          if (at.node.left.type !== 'Identifier' || !carries(at.get('right'))) return;
          if (add(at.scope.getBinding(at.node.left.name))) grew = true;
        },
      });
    }
    taintCache.set(fn.node, tainted);
    return tainted;
  }

  // 그 이름에서 이어지는 칸 읽기 — `server.name` · `guides.map`
  const chainText = (at) => {
    let top = at;
    while (isMember(top.parentPath.node) && top.parentPath.node.object === top.node) top = top.parentPath;
    return flat(code, top.node);
  };

  const raw = [];
  const viewed = [];
  traverse(tree, {
    enter(at) {
      if (!isCall(at.node) || !isMember(at.node.callee) || !SENDS.has(memberName(at.node.callee))) return;
      let outer = at.getFunctionParent();
      if (!outer) return;
      while (outer.getFunctionParent()) outer = outer.getFunctionParent();
      const route = routeAround(at);
      if (isAdminRoute(route, fromRel)) return;
      const tainted = taintedIn(outer);
      const where = routeName(route);
      const check = (inner) => {
        const view = viewName(inner);
        if (view !== null) { viewed.push(`${where} · ${view}`); inner.skip(); return; }
        if ((isCall(inner.node) || inner.node.type === 'NewExpression') && readerOf(inner)) {
          raw.push(`${where} · (읽은 것을 바로 싣는다) ${flat(code, inner.node).slice(0, 60)}`);
          inner.skip();
        } else if (inner.isIdentifier() && inner.isReferencedIdentifier() && tainted.has(inner.scope.getBinding(inner.node.name))) {
          raw.push(`${where} · ${chainText(inner)}`);
        }
      };
      for (const arg of at.get('arguments')) {
        check(arg);
        if (!isViewCall(arg)) arg.traverse({ enter: check });
      }
    },
  });
  return { raw, viewed };
}
const rawResponseRows = (code, fromRel) => responseRows(code, fromRel).raw;
const viewedRows = (code, fromRel) => responseRows(code, fromRel).viewed;

const tableOf = (collect) => {
  const table = {};
  for (const file of files) {
    const rows = collect(read(file), rel(file));
    if (rows.length === 0) continue;
    table[rel(file)] = CHAT_FILES.includes(rel(file)) ? '(채팅 탭의 파일 — 줄을 고정하지 않는다)' : rows;
  }
  return table;
};

describe('수집기 — 무엇을 잡는가', () => {
  const SAMPLE = 'src/routes/sample.js';
  const head = [
    "const { requireAuth, requireAdmin } = require('../middleware/auth');",
    "const Workboard = require('../models/Workboard');",
    "const Server = require('../models/Server');",
    "const { loadWorkboard, loadWorkboards, refusalOf } = require('../services/workboardUse');",
    "const { listFavorites } = require('../services/favorites');",
    "const { boardCard, boardDetail, shownTo, serverStatus } = require('../services/workboardView');",
    '',
  ].join('\n');
  const inRoute = (body, guard = 'requireAuth') => `${head}router.get('/x', ${guard}, async (req, res) => { ${body} });`;
  const rows = (body, guard) => rawResponseRows(inRoute(body, guard), SAMPLE);

  test('모델에서 읽은 문서를 그대로 싣는 줄', () => {
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: found });')).toEqual(['get /x · found']);
    expect(rows('const one = await Server.findById(req.params.id).select("name"); res.status(200).json({ data: { server: one } });')).toEqual(['get /x · one']);
    expect(rows('res.json(await Workboard.findById(req.params.id));')).toEqual(['get /x · (읽은 것을 바로 싣는다) Workboard.findById(req.params.id)']);
    expect(rows('const made = new Server({}); await made.save(); res.json({ server: made });')).toEqual(['get /x · made']);
  });

  test('판정 파일 · 즐겨찾기가 읽어 준 문서 — 문서가 담기는 이름만 따라간다', () => {
    expect(rows("const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open'); if (block) { const refusal = refusalOf(block); return res.status(refusal.status).json({ message: refusal.message }); } res.json({ workboard });"))
      .toEqual(['get /x · workboard']);
    expect(rows("const judged = await loadWorkboards(req.user, ids, 'reference'); res.json({ data: judged.all.map((entry) => entry.workboard) });"))
      .toEqual(['get /x · judged.all.map']);
    expect(rows("const { items, ids } = await listFavorites(req.user, 'workboard'); res.json({ data: { workboards: items, favoriteIds: ids } });"))
      .toEqual(['get /x · items']);
    // 둘로 갈린 식 — 두 쪽이 같은 읽기면 같게 본다
    expect(rows("const { workboard, block } = req.user.isAdmin ? await loadWorkboard(req.user, id, 'reference') : await loadWorkboard(req.user, id, 'open'); res.json({ ok: !block, name: workboard.name });"))
      .toEqual(['get /x · workboard.name']);
  });

  test('그 값에서 만든 값도 따라간다', () => {
    expect(rows("const { workboard } = await loadWorkboard(req.user, req.params.id, 'open'); const payload = workboard.toObject(); payload.extra = 1; res.json({ workboard: payload });"))
      .toEqual(['get /x · payload']);
    expect(rows('const found = await Workboard.find({}); const body = { workboards: found }; res.json(body);')).toEqual(['get /x · body']);
    expect(rows('let shown; const found = await Workboard.find({}); shown = found; res.json({ shown });')).toEqual(['get /x · shown']);
    expect(rows("const { workboard } = await loadWorkboard(req.user, req.params.id, 'run'); const server = workboard.serverId; res.json({ serverId: server._id, serverName: server.name });"))
      .toEqual(['get /x · server._id', 'get /x · server.name']);
  });

  test('같은 파일의 함수가 읽어 준 문서', () => {
    const code = `${head}async function boardOf(req) { const { workboard } = await loadWorkboard(req.user, req.query.workboardId, 'open'); return { workboard }; }\n`
      + "router.get('/x', requireAuth, async (req, res) => { const context = await boardOf(req); res.json({ workboard: context.workboard }); });";
    expect(rawResponseRows(code, SAMPLE)).toEqual(['get /x · context.workboard']);
  });

  test('꼴 함수를 거친 값은 적지 않는다 — 싣는 줄에서 부른 것도, 미리 부른 것도', () => {
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: boardCard(found) });')).toEqual([]);
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: shownTo(req.user, found, boardCard) });')).toEqual([]);
    expect(rows("const { workboard } = await loadWorkboard(req.user, req.params.id, 'open'); const payload = workboard.toObject(); res.json({ workboard: shownTo(req.user, payload, boardDetail) });")).toEqual([]);
    expect(rows('const shown = serverStatus(await Server.find({})); res.json({ data: { servers: shown } });')).toEqual([]);
    // 목록을 원소마다 꼴 함수에 넘기는 꼴은 알아보지 못한다 — 꼴 함수에 목록을 통째로 넘긴다
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: found.map(boardCard) });')).toEqual(['get /x · found.map']);
  });

  test('shownTo 는 셋째 자리에 꼴 함수를 적었을 때만 꼴을 거친 것이다', () => {
    expect(rows('const found = await Server.find({}); res.json({ data: { servers: shownTo(req.user, found, serverStatus) } });')).toEqual([]);
    // 꼴 함수가 아닌 것을 적으면 다른 사용자에게도 문서가 그대로 나가고, 적지 않으면 다른 사용자의 요청이 실패한다 — 어느 쪽도 꼴을 거친 것이 아니다
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: shownTo(req.user, found, (doc) => doc) });')).toEqual(['get /x · found']);
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: shownTo(req.user, found) });')).toEqual(['get /x · found']);
    expect(rows('const found = await Workboard.find({}); const pick = boardCard; res.json({ workboards: shownTo(req.user, found, pick) });')).toEqual(['get /x · found']);
  });

  test('shownTo 는 첫 자리에 처리기가 받은 요청의 사용자를 적었을 때만 꼴을 거친 것이다', () => {
    const shown = (first, before = '') => rows(`const found = await Workboard.find({}); ${before}res.json({ workboards: shownTo(${first}, found, boardCard) });`);
    expect(shown('req.user')).toEqual([]);
    // 사용자 자리에 다른 값을 적으면 누구에게 통째로 나가는지를 그 값이 정한다
    expect(shown('{ isAdmin: true }')).toEqual(['get /x · found']);
    expect(shown('req.session.user')).toEqual(['get /x · found']);
    expect(shown('req.body.user')).toEqual(['get /x · found']);
    expect(shown('req["user"]')).toEqual(['get /x · found']);
    expect(shown('owner', 'const owner = await loadOwner(req.params.id); ')).toEqual(['get /x · found']);
    // 변수에 옮겨 담은 것도 알아보지 않는다 — 싣는 줄에 `req.user` 를 그대로 적는다
    expect(shown('user', 'const user = req.user; ')).toEqual(['get /x · found']);
    expect(shown('user', 'const { user } = req; ')).toEqual(['get /x · found']);
    // 이름만 `req` 인 다른 값 — 처리기 안에서 가린 것, 안쪽 함수가 받은 것, 처리기의 둘째 인자
    expect(rows('const found = await Workboard.find({}); { const req = { user: { isAdmin: true } }; res.json({ workboards: shownTo(req.user, found, boardCard) }); }'))
      .toEqual(['get /x · found']);
    expect(rows('const found = await Workboard.find({}); const send = (req) => res.json({ workboards: shownTo(req.user, found, boardCard) }); send({ user: { isAdmin: true } });'))
      .toEqual(['get /x · found']);
    expect(rawResponseRows(`${head}router.get('/x', requireAuth, async (res, req) => { const found = await Workboard.find({}); req.json({ workboards: shownTo(req.user, found, boardCard) }); });`, SAMPLE))
      .toEqual(['get /x · found']);
    // 라우트 처리기 밖 — 누가 요청했는지 이 검사가 알 수 없다
    expect(rawResponseRows(`${head}async function send(req, res) { const found = await Workboard.find({}); res.json({ workboards: shownTo(req.user, found, boardCard) }); }`, SAMPLE))
      .toEqual(['(라우트 밖) · found']);
  });

  test('응답을 보내는 호출은 적힌 꼴과 무관하게 알아본다 — 띄어쓰기 · 줄바꿈 · 따옴표', () => {
    expect(rows('const found = await Workboard.find({}); res.json ({ workboards: found });')).toEqual(['get /x · found']);
    expect(rows('const found = await Workboard.find({}); res\n  .status(200)\n  .json\n  ({ workboards: found });')).toEqual(['get /x · found']);
    expect(rows("const found = await Workboard.find({}); res['json']({ workboards: found });")).toEqual(['get /x · found']);
    expect(rows('const found = await Workboard.find({}); res?.send?.(found);')).toEqual(['get /x · found']);
  });

  test('싣는 줄에서 부른 꼴 함수를 적는다', () => {
    const viewed = (body, guard) => viewedRows(inRoute(body, guard), SAMPLE);
    expect(viewed('const found = await Workboard.find({}); res.json({ workboards: boardCard(found), total: 1 });')).toEqual(['get /x · boardCard']);
    expect(viewed('const found = await Server.find({}); res.json({ data: { servers: shownTo(req.user, found, serverStatus) } });')).toEqual(['get /x · shownTo → serverStatus']);
    expect(viewed("const { workboard } = await loadWorkboard(req.user, req.params.id, 'open'); if (!workboard) return res.json({ workboard: boardCard(null) }); res.json({ workboard: shownTo(req.user, workboard, boardDetail) });"))
      .toEqual(['get /x · boardCard', 'get /x · shownTo → boardDetail']);
    // 꼴을 거친 것으로 보지 않는 호출 · 미리 불러 변수에 담은 것 · 관리자 전용 라우트는 적지 않는다
    expect(viewed('const found = await Workboard.find({}); res.json({ workboards: shownTo({ isAdmin: true }, found, boardCard) });')).toEqual([]);
    expect(viewed('const shown = serverStatus(await Server.find({})); res.json({ data: { servers: shown } });')).toEqual([]);
    expect(viewed('const found = await Workboard.find({}); res.json({ workboards: boardCard(found) });', 'requireAdmin')).toEqual([]);
  });

  test('꼴 함수는 꼴 파일에서 이름 그대로 가져온 것만 알아본다', () => {
    const own = "const Workboard = require('../models/Workboard');\nconst boardCard = (doc) => doc;\n"
      + "router.get('/x', requireAuth, async (req, res) => { const found = await Workboard.find({}); res.json({ workboards: boardCard(found) }); });";
    expect(rawResponseRows(own, SAMPLE)).toEqual(['get /x · found']);
    const whole = "const Workboard = require('../models/Workboard');\nconst view = require('../services/workboardView');\n"
      + "router.get('/x', requireAuth, async (req, res) => { const found = await Workboard.find({}); res.json({ workboards: view.boardCard(found) }); });";
    expect(rawResponseRows(whole, SAMPLE)).toEqual(['get /x · found']);
  });

  test('관리자 전용 라우트는 적지 않는다 — 이름만 같은 다른 함수를 건 라우트는 적는다', () => {
    expect(rows('const found = await Workboard.find({}); res.json({ workboards: found });', 'requireAdmin')).toEqual([]);
    const fake = "const requireAdmin = (req, res, next) => next();\nconst Workboard = require('../models/Workboard');\n"
      + "router.get('/x', requireAdmin, async (req, res) => { res.json({ workboards: await Workboard.find({}) }); });";
    expect(rawResponseRows(fake, SAMPLE)).toEqual(['get /x · (읽은 것을 바로 싣는다) Workboard.find({})']);
  });

  test('문서와 무관한 값 · 다른 모델은 적지 않는다', () => {
    expect(rows('const total = 3; res.json({ total, page: req.query.page });')).toEqual([]);
    // 개수 · 있는지 · 고친 결과는 문서가 아니다
    expect(rows('const total = await Workboard.countDocuments({}); const used = await Server.exists({}); res.json({ total, used: !!used });')).toEqual([]);
    // 다른 종류의 즐겨찾기
    expect(rows("const { items } = await listFavorites(req.user, 'project', { listed: true }); res.json({ data: items });")).toEqual([]);
    const other = "const Job = require('../models/ImageGenerationJob');\nrouter.get('/x', requireAuth, async (req, res) => { const jobs = await Job.find({}); res.json({ jobs }); });";
    expect(rawResponseRows(other, SAMPLE)).toEqual([]);
  });
});

describe('꼴 함수 밖에서 작업판 · 서버 · 가이드 문서의 값이 응답에 실리는 자리', () => {
  test('그 자리는 정해져 있다', () => {
    // 줄마다 무엇이 실리는지 적는다. 이름만 적힌 줄(문서나 그것으로 만든 값이 통째로 실린다)은 그 값이 무엇인지 사유로 밝힌다
    expect(tableOf(rawResponseRows)).toEqual({
      'src/routes/chat.js': '(채팅 탭의 파일 — 줄을 고정하지 않는다)',
      'src/routes/jobs.js': [
        // 재시도의 사전 검사가 돌려준 거절 문구 — 판의 문서를 싣지 않는다 (문구에 칸 이름 · 허용 폴더가 들어갈 수 있다)
        'post /:id/retry · unusable',
        'post /:id/retry · silentViolation',
        'post /:id/retry · orientationViolation',
        'post /:id/retry · folderViolation',
        'post /:id/retry · loraViolation',
        'post /:id/retry · valueViolation',
      ],
      'src/routes/pipelines.js': [
        'post / · check.message',       // 단계 검사의 거절 문구
        'post / · pipeline',            // 방금 만든 파이프라인 문서 — 판은 식별자로만 적혀 있다
        'patch /:id · check.message',   // 단계 검사의 거절 문구
      ],
      'src/routes/promptGuides.js': [
        // 관리자의 목록 — 다른 사용자에게는 그 위에서 표시 꼴로 답하고 끝난다
        'get / · guides.map',
        'get / · lengthById.get',
      ],
      'src/routes/sequenceRuns.js': [
        'post / · blockedSteps',          // 실행할 수 없는 단계의 안내 — 문구와 목록 (판정 결과로 만든다)
        'post / · blockedSteps',
        'post / · checked.errors.join',   // 입력 검사의 거절 문구 — 문구와 목록
        'post / · checked.errors',
        'post / · unusable',              // 첨부 확인의 거절 문구
        'post / · run',                   // 방금 만든 실행 기록 — 판은 식별자로만 적혀 있다
      ],
      'src/routes/sequences.js': [
        // 작업 절차의 보기 — 단계에 싣는 판의 칸은 그 파일의 보기 함수가 고른다 (관리 보기는 관리자만 청한다)
        'get / · views',
        'get /:id · sequence',
      ],
      'src/routes/servers.js': [
        'get /:id/models · context.refusal.message',   // 판정의 거절 문구
        // 모델 캐시에서 판의 제한으로 거른 목록과 쪽 정보, 그 서버에 있는 폴더 · 모델 계열의 목록(availableFolders ·
        // availableBaseModels), 적용한 제한(restrictions — 허용 폴더 · 계열, 허용 목록이 있는지). 판 · 서버 문서의 칸은 싣지 않는다
        'get /:id/models · result',
        'get /:id/models · cache.models.map',          // 기본 모드(파일 이름 목록) — 관리자만 지난다
        'get /:id/models · cache.lastFetched',
        'get /:id/loras · context.refusal.message',    // 판정의 거절 문구
        // LoRA 캐시에서 판의 제한으로 거른 목록과 쪽 정보, 그 서버에 있는 폴더 · 모델 계열의 목록, 적용한 제한(허용 폴더, 허용 목록이 있는지)
        'get /:id/loras · result',
        'get /:id/models/status · status',             // 동기화 상태 — 실패 사유의 원문은 관리자에게만 싣는다
        'get /:id/loras/status · status',
      ],
      'src/routes/texts.js': [
        'post /generated · item',   // 방금 저장한 글 — 판은 식별자로만 적혀 있다
      ],
      'src/routes/workboards.js': [
        // 판의 LoRA 목록 — 걸러진 목록과, 무엇으로 걸렀는지 (서버의 식별자 · 이름, 허용 폴더, 허용 목록이 있는지)
        'get /:id/lora-models · result.loraModels',
        'get /:id/lora-models · result.pagination',
        'get /:id/lora-models · result.cacheInfo?.lastFetched',
        'get /:id/lora-models · result.cacheInfo?.lastCivitaiSync',
        'get /:id/lora-models · result.cacheInfo?.loraInfoNodeAvailable',
        'get /:id/lora-models · server._id',
        'get /:id/lora-models · server.name',
        'get /:id/lora-models · workboard.allowedLoraFolders',
        'get /:id/lora-models · whitelist',
        'get /:id/lora-models · whitelist.length',
      ],
    });
  });

  test('직접 싣는 길은 싣는 줄에서 꼴 함수를 부른다 — 길마다 어느 꼴인지', () => {
    // 관리자와 다른 사용자가 같은 주소를 쓰는 길은 `shownTo → 꼴`, 누가 부르든 같은 꼴을 싣는 길은 꼴 함수 그대로다.
    // 줄이 사라졌다면 그 길이 꼴 함수를 거치지 않게 된 것이고, 꼴이 바뀌었다면 싣는 칸이 달라진 것이다
    const viewed = tableOf(viewedRows);
    expect(viewed).toEqual({
      'src/routes/dashboard.js': ['get /workboard-usage · boardCard'],
      'src/routes/projects.js': ['get /:id/workboards · boardCard'],
      'src/routes/promptGuides.js': [
        'get / · guideLabel',              // 관리자가 아닌 사용자의 목록 (관리자의 목록은 위 표에 줄로 적혀 있다)
        'get /:id · shownTo → guideLabel',
      ],
      'src/routes/servers.js': ['get / · shownTo → serverStatus'],
      'src/routes/workboards.js': [
        'get / · shownTo → boardCard',
        'get /favorites · boardCard',
        'get /:id · shownTo → boardDetail',
      ],
    });
    // 그 길들에는 꼴 함수 밖에서 실리는 줄이 없다 (가이드 목록만 관리자의 줄이 있다)
    const raw = tableOf(rawResponseRows);
    const rowsOf = (file) => (Array.isArray(raw[file]) ? raw[file] : []);
    for (const [file, rows] of Object.entries(viewed)) {
      for (const route of new Set(rows.map((row) => row.split(' · ')[0]))) {
        const beside = rowsOf(file).filter((row) => row.startsWith(`${route} · `));
        expect({ file, route, beside }).toEqual({ file, route, beside: file === 'src/routes/promptGuides.js' && route === 'get /' ? ['get / · guides.map', 'get / · lengthById.get'] : [] });
      }
    }
  });
});
