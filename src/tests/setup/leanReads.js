/**
 * 소스에서 "모델에서 한 식으로 이어 쓴 조회 가운데 lean 을 부른 것"을 찾는다 (#1437).
 *
 * lean 으로 읽은 값은 스키마의 응답으로 나갈 꼴(toJSON)을 지나지 않는다 — 스키마가 그 꼴에서 빼는 칸(서버의 저장된 키 ·
 * 작업에 적어 둔 판의 워크플로 본문)이 그대로 들어 있다. 그런 읽기를 serverStoredKey.test.js · jobStoredWorkflow.test.js 가
 * 표로 적어 둔다.
 *
 * **못 보는 것.** 모델을 담은 이름(`const 이름 = require('…/models/<모델>')`)이나 그 자리에서 불러온 모델
 * (`require('…/models/<모델>').find(…)`)에서 **한 식으로 이어 쓴** 조회만 본다. 조회를 변수에 담았다가 lean 을 부른 것,
 * 계산한 이름으로 부른 것(`모델[이름](…)`), 모델을 다른 이름에 넘겨받아 하는 조회, 다른 문서를 lean 으로 읽으며 붙여 읽은
 * 문서(`populate(…)`)는 따라가지 않는다.
 * 이어 쓴 `lean()` 만 본다 — 조회의 선택지로 준 lean(`find(조건, null, { lean: true })` · `setOptions({ lean: true })` ·
 * `populate({ path, options: { lean: true } })`)은 lean 으로 보지 못한다. 그런 자리가 없다는 것은 lean 을 값으로 주는 자리
 * (leanOptionsOf)를 attachedBoardsGuard.test.js 가 표로 적어 고정한다.
 */
const traverse = require('@babel/traverse').default;
const { parse } = require('../../../scripts/log-call-rule');
const { rel, sourceFiles, ast, flat, literal, isMember, isCall, memberName } = require('./sourceScan');

const isChain = (node) => isCall(node) || isMember(node);

const modelSource = (modelName) => new RegExp(`(^|/)models/${modelName}(\\.js)?$`);
/** `require('…/models/<모델>')` 인가 */
function isModelRequire(node, modelName) {
  if (!node || node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== 'require') return false;
  const source = node.arguments.length === 1 && node.arguments[0].type === 'StringLiteral' ? node.arguments[0].value : '';
  return modelSource(modelName).test(source);
}

/** 그 모델을 담은 이름들 — `const 이름 = require('…/models/<모델>')` */
function modelBindings(tree, modelName) {
  const models = new Set();
  traverse(tree, {
    VariableDeclarator(at) {
      const { id, init } = at.node;
      if (id.type === 'Identifier' && isModelRequire(init, modelName)) models.add(at.scope.getBinding(id.name));
    },
  });
  return models;
}

/** 한 파일에서, 그 모델에서 이어 쓴 조회 가운데 lean 을 부른 것 — 소스에 적힌 그대로 */
function leanReadsOf(code, modelName) {
  const tree = parse(code);
  const models = modelBindings(tree, modelName);
  const rows = [];
  traverse(tree, {
    enter(at) {
      if (!isCall(at.node)) return;
      // 이어 쓴 식의 맨 바깥에서 한 번만 본다
      if (isChain(at.parent) && (at.parent.object === at.node || at.parent.callee === at.node)) return;
      const names = [];
      let root = at.node;
      while (isChain(root) && !isModelRequire(root, modelName)) {
        if (isMember(root)) { names.push(root.computed ? null : root.property.name); root = root.object; } else root = root.callee;
      }
      const fromModel = isModelRequire(root, modelName) || (root.type === 'Identifier' && models.has(at.scope.getBinding(root.name)));
      if (!fromModel || !names.includes('lean')) return;
      rows.push(flat(code, at.node));
    },
  });
  return rows;
}

/**
 * 한 파일에서, lean 을 **값으로 주는** 자리 — 객체에 적은 칸(`{ lean: … }`)과 칸에 적는 줄(`x.lean = …`).
 * 그 객체를 인자로 받는 호출이 있으면 그 호출의 이름과 함께 적는다. 칸의 이름을 계산해 적은 것(`{ [이름]: true }`)은 보지 못한다.
 */
function leanOptionsOf(code) {
  const rows = [];
  if (!code.includes('lean')) return rows;
  traverse(ast(code), {
    ObjectProperty(at) {
      if (!at.parentPath.isObjectExpression()) return;
      const { key, computed } = at.node;
      if ((!computed && key.type === 'Identifier' ? key.name : literal(key)) !== 'lean') return;
      const holder = at.parentPath;
      const call = holder.parentPath;
      const given = isCall(call.node) && call.node.arguments.includes(holder.node) ? flat(code, call.node.callee) : '(호출의 인자가 아니다)';
      rows.push(`${given} — ${flat(code, at.node)}`);
    },
    AssignmentExpression(at) {
      const { left } = at.node;
      if (isMember(left) && memberName(left) === 'lean') rows.push(`(칸에 적는다) — ${flat(code, at.node)}`);
    },
  });
  return rows;
}

/** 백엔드 소스 전체에서 — 파일마다의 줄 */
function leanReadTable(modelName, read) {
  const table = {};
  for (const file of sourceFiles()) {
    const rows = leanReadsOf(read(file), modelName);
    if (rows.length > 0) table[rel(file)] = rows;
  }
  return table;
}

module.exports = { modelBindings, leanReadsOf, leanReadTable, leanOptionsOf };
