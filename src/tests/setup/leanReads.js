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
 */
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
const isChain = (node) => ['CallExpression', 'OptionalCallExpression', 'MemberExpression', 'OptionalMemberExpression'].includes(node.type);
const isMember = (node) => ['MemberExpression', 'OptionalMemberExpression'].includes(node.type);
/** 테스트가 아닌 백엔드 소스 파일 */
const sourceFiles = () => listSourceFiles(['src']).filter((found) => !rel(found).startsWith('src/tests/'));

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
      if (!['CallExpression', 'OptionalCallExpression'].includes(at.node.type)) return;
      // 이어 쓴 식의 맨 바깥에서 한 번만 본다
      if (isChain(at.parent) && (at.parent.object === at.node || at.parent.callee === at.node)) return;
      const names = [];
      let root = at.node;
      while (isChain(root) && !isModelRequire(root, modelName)) {
        if (root.type.endsWith('MemberExpression')) { names.push(root.computed ? null : root.property.name); root = root.object; } else root = root.callee;
      }
      const fromModel = isModelRequire(root, modelName) || (root.type === 'Identifier' && models.has(at.scope.getBinding(root.name)));
      if (!fromModel || !names.includes('lean')) return;
      rows.push(flat(code, at.node));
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

module.exports = { rel, flat, isChain, isMember, sourceFiles, modelBindings, leanReadsOf, leanReadTable };
