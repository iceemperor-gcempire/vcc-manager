/**
 * 요청으로 받은 식별자는 부른 사람이 쓸 수 있는 범위에서만 풀린다 (#1428) — 소스를 읽어 그 구조를 고정한다.
 *
 * **문서.** 푸는 범위는 식별자가 어디서 왔는지가 정한다 (src/services/containerDocAccess.js):
 *   - 요청이 고른 식별자 → 요청한 사람의 문서 (loadRequesterContextDocs · loadRequesterSystemPromptDoc)
 *   - 정의에 적힌 식별자 → 컨테이너 범위 (createProjectDocSource — 파이프라인 단계, #923)
 * 컨테이너 범위를 요청이 고른 식별자에 쓰면 "프로젝트를 읽을 수 있다"가 "주인의 문서를 고를 수 있다"가 된다.
 *
 * **태그.** 문서에 다는 태그는 그 문서 주인의 태그와 주인이 읽을 수 있는 프로젝트의 태그뿐이고, 그것을 정하는 곳은 하나다
 * (src/services/tagAccess.js):
 *   - **태그 칸(`tags` · `inputData.tags`)에 쓰는 값은 전부 그 파일의 함수가 돌려준 값이다 — 어디서 온 값이든.** 요청이 보낸 태그,
 *     프로젝트에서 읽은 태그(새 대화 · 파이프라인의 글 단계 · 기동 때 도는 이관), 가져오기가 이름으로 찾았거나 만든 태그 모두 같다.
 *     "서버가 정한 값이라 그대로 쓴다"는 자리를 두지 않는다 — 판정하는 곳이 둘이면 둘이 어긋난다
 *   - 그 밖에 태그 칸 이름이 나오는 자리는 셋이다: 빈 목록으로 만드는 자리, 대기열 입구에 넘기는 자리(입구가 푼다), 그리고 문서에
 *     쓰지 않는 자리(조회 조건 · 응답). 태그를 지울 때 문서에서 떼는 것(`$pull`, tagCleanup)은 넣는 것이 아니다
 *   - 태그 사용 횟수를 바꾸는 코드는 src/utils/tagUsage.js 에만 있고, 올릴 때는 풀려 나온 값만 넘긴다
 *   - "읽을 수 있는 프로젝트의 태그"가 성립하려면 프로젝트의 태그 칸이 요청 값으로 쓰이지 않아야 하고, 프로젝트의 태그는 그 프로젝트를
 *     만든 사람의 것이어야 한다 — 쓰는 자리 둘을 고정한다
 *   - **이 규칙 밖**: 백업 복원 (관리자 · 로그인 세션 전용). 문서를 파일에 적힌 대로 통째로 되돌리는 일이라 태그 · 횟수 · 프로젝트의
 *     태그 칸도 파일의 값 그대로 쓴다. 필드 이름이 코드에 드러나지 않아 아래 검사에도 걸리지 않는다
 *
 * **이 검사가 보는 것과 못 보는 것.** src/ 와 scripts/ 의 코드(테스트 제외)를 문법 트리로 읽고, **이름을 그대로 적은 코드**를 본다
 * (띄어쓰기 · 줄바꿈 · 따옴표의 종류 · `?.` 에 따라 달라지지 않는다):
 *   - 칸에 값을 넣는 자리 — `{ tags: 값 }` · `{ 'inputData.tags': 값 }` · `x.tags = 값`(다른 대입 연산자도). 전부 표에 적고, 같은 줄이
 *     둘이면 둘 다 적는다
 *   - 칸에 닿는 다른 꼴 — `x.tags.무엇` · `x.tags[…]` · 풀어 넣는 대입(`[x.tags] = …`) · `delete x.tags` · `.set('tags', 값)`. 하나도 없다
 *   - 푸는 함수 · 횟수 함수를 부르는 자리(푸는 함수는 그 이름이 나오는 파일까지), 풀려 나온 값을 담는 변수와 대기열 입구에 넘기는
 *     입력을 담는 변수가 나오는 자리 전부
 *   - 태그 · 프로젝트 모델로 만들고 고치고 지우는 호출, 그 모델을 들이는 파일에서 문서에 값을 통째로 얹거나 조건으로 고치는 호출
 *     (`Object.assign` · `.set(객체)` · `updateOne` …), 모델 파일에서 저장에 끼어드는 호출(pre · post · plugin)
 *   - 파일과 무관하게: `$inc` 로 횟수 칸을 고치는 자리, 이름이 `tag` · `project` 인 문서에 통째로 얹거나 그 문서를 조건으로 고치는 호출
 * 못 보는 것: 이름을 계산해 만든 칸(`obj[name] = …` · `{ [name]: … }`), 펼쳐 넣는 객체(`{ ...body }`), 다른 이름에 옮겨 담은 함수 ·
 * 모델 · 값(별칭 — `const list = doc.tags; list.push(…)` · `(doc.tags || []).push(…)` 도 여기 든다). **태그 칸에는 그런 꼴을 쓰지
 * 않는다** — 쓰면 이 검사는 조용히 통과하고, 저장되는 값을 보는 동작 테스트가 그 길을 지날 때만 잡힌다. 대기열 입구는 입력을 통째로
 * 넘기고 그 위에 태그 칸을 덮어쓰는데, 덮어쓴 값이 저장되는 것은 queueTagAccess.test.js 가 실제 스키마로 본다. 태그를 지울 때 문서에서
 * 떼는 자리(tagCleanup)는 칸 이름을 표에서 읽어 계산한 이름으로 쓴다 — 그 파일은 따로 고정한다. MCP 서버(mcp-server/)는 DB 에 닿지
 * 않고 백엔드 API 를 부르므로 읽지 않는다.
 *
 * 동작은 containerDocAccess.test.js · jobsGeneratePromptDocs.test.js · tagAccess.test.js · tagIntakeRoutes.test.js ·
 * queueTagAccess.test.js · pipelineProjectTags.test.js · projectImportTags.test.js · backfillConversationTags.test.js 가 본다.
 * 여기는 **새 길이 생겼을 때 알리는 자리**다 — 범위를 넓히는 함수를 부르는 파일이 늘거나, 문서 본문을 읽는 파일이 늘거나, 태그 칸
 * 이름이 나오는 자리가 늘면 깨진다. 깨지면 목록에 한 줄 더하기 전에 **그 값이 푸는 곳에서 나온 값인지**부터 본다 — 아니면 목록이
 * 아니라 코드를 고친다.
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src', 'scripts']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');
const filesWith = (pattern) => files.filter((file) => pattern.test(read(file))).map(rel).sort();

// ── 문법 트리로 읽는 도우미 — 글자가 아니라 구조를 견준다 ──
const parsed = new Map();
const ast = (code) => { if (!parsed.has(code)) parsed.set(code, parse(code)); return parsed.get(code); };
const flat = (code, node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
const literal = (node) => (node.type === 'StringLiteral' ? node.value
  : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null);
const isMember = (node) => node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression';
const isCall = (node) => node.type === 'CallExpression' || node.type === 'OptionalCallExpression';
// 이름을 그대로 적은 칸 — `x.name` · `x['name']` / `{ name: … }` · `{ 'name': … }` · `{ ['name']: … }`.
// 계산해 만든 이름은 null 이다 (이 검사가 보지 못한다)
const memberName = (node) => (node.computed ? literal(node.property) : node.property.name);
const keyName = (node) => (node.computed ? literal(node.key) : node.key.type === 'Identifier' ? node.key.name : literal(node.key));
// 파일마다 collect(code) 가 돌려준 줄을 모은다 — 파일 → 줄 목록 (정렬). **겹치는 줄도 그대로 둔다**: 같은 꼴이 하나 더 생기면 드러난다
function tableOf(collect, only = () => true) {
  const table = {};
  for (const file of files) {
    if (!only(rel(file))) continue;
    const rows = collect(read(file));
    if (rows.length > 0) table[rel(file)] = [...rows].sort();
  }
  return table;
}

const DOC_HOME = 'src/services/containerDocAccess.js';
const RUNS = 'src/services/pipelineRunService.js';

test('검사할 파일을 찾았다', () => {
  expect(files.length).toBeGreaterThan(150);
  for (const file of [DOC_HOME, RUNS]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
  expect(files.filter((file) => rel(file).startsWith('src/routes/')).length).toBeGreaterThan(20);
  expect(files.filter((file) => rel(file).startsWith('scripts/')).length).toBeGreaterThan(5);
});

describe('문서 — 컨테이너 범위는 정의에 적힌 식별자에만 쓴다', () => {
  // 범위를 넓히는 길: 로더 묶음을 만드는 함수와, 넓힌 소유자 목록을 계산하는 함수
  const CONTAINER_SCOPE = /\b(createProjectDocSource|loadVisionImagesForContainer|allowedOwnerIds)\b/;

  test('문서 접근 모듈이 내보내는 이름은 정해져 있다 — 소유자 범위를 인자로 받는 로더는 내보내지 않는다', () => {
    const exported = /module\.exports = \{([^}]*)\}/.exec(read(DOC_HOME))[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
    expect(exported).toEqual([
      'allowedOwnerIds',                // 컨테이너 범위의 소유자 목록 — 로더 묶음과 그 테스트가 쓴다
      'createProjectDocSource',         // 컨테이너 범위 — 정의에 적힌 식별자
      'createSequenceDocSource',        // 작업 절차 문서 (소유자 없음) + 실행자 본인의 이미지
      'loadRequesterContextDocs',       // 요청자 범위 — 요청이 고른 식별자
      'loadRequesterSystemPromptDoc',
      'loadSequenceContextDocs',
      'loadSequenceSystemPromptDoc',
      'loadVisionImagesForContainer',
    ]);
    // 범위를 받는 로더는 파일 안에서만 쓴다
    expect(read(DOC_HOME)).toMatch(/async function loadContextDocsWithin\(owners, /);
    expect(read(DOC_HOME)).toMatch(/async function loadSystemPromptDocWithin\(owners, /);
  });

  test('요청자 범위 함수는 프로젝트를 받지 않는다 — 소유자 목록을 project: null 로 계산한다', () => {
    const source = read(DOC_HOME);
    for (const name of ['loadRequesterContextDocs', 'loadRequesterSystemPromptDoc']) {
      const body = new RegExp(`function ${name}\\(\\{([^}]*)\\}[^)]*\\) \\{\\n([^\\n]*)\\n\\}`).exec(source);
      expect(body).not.toBeNull();
      expect(body[1]).not.toMatch(/\bproject\b/);
      expect(body[2]).toContain('allowedOwnerIds({ viewer, project: null })');
    }
  });

  test('컨테이너 범위로 푸는 함수를 말하는 파일은 정해져 있다', () => {
    expect(filesWith(CONTAINER_SCOPE)).toEqual([
      DOC_HOME,
      RUNS,   // 파이프라인 · 작업 절차의 단계 실행 — 식별자는 정의에서 온다
    ]);
  });

  test('라우트는 컨테이너 범위 함수를 부르지 않는다 — 라우트가 받는 식별자는 요청이 고른 것이다', () => {
    const offenders = files.filter((file) => rel(file).startsWith('src/routes/') && CONTAINER_SCOPE.test(read(file))).map(rel);
    expect(offenders).toEqual([]);
  });

  test('검사가 그 이름을 실제로 잡는다', () => {
    for (const bad of [
      'const docs = createProjectDocSource({ viewer: req.user, project });',
      'const owners = allowedOwnerIds({ viewer: req.user, project });',
      'await loadVisionImagesForContainer({ imageIds, viewer, project });',
    ]) expect(CONTAINER_SCOPE.test(bad)).toBe(true);
    for (const fine of [
      "worldviewTexts = await loadRequesterContextDocs({ docIds: contextDocIds, viewer: req.user, label: 'job contextDocs' });",
      "const projectTagIds = await usableTagIds(req.user, project?.tagId ? [project.tagId] : [], 'conversation project tag');",
    ]) expect(CONTAINER_SCOPE.test(fine)).toBe(false);
  });

  // 문서 본문에 닿는 파일 — 새 파일이 걸리면, 식별자로 읽는가 · 누구의 문서로 좁히는가를 보고 한 줄 더한다
  test('사용자 문서 모델(UploadedText)을 들이는 파일은 정해져 있다', () => {
    // 경로 글자를 본다 — require 로 바로 들이는 곳과, 모델 경로를 표에 적어 두고 들이는 곳(tagCleanup) 모두 걸린다
    expect(filesWith(/['"][^'"\n]*\/models\/UploadedText(\.js)?['"]/)).toEqual([
      'src/routes/jobs.js',                     // 프로젝트에 걸린 세계관 문서 — 주인의 문서를 주인의 태그로 찾는다 (식별자를 받지 않는다)
      'src/routes/projects.js',                 // 프로젝트 내보내기 · 삭제 — 요청한 사람의 문서
      'src/routes/texts.js',                    // 내 문서 목록 · 수정 · 삭제 — 소유자 확인
      'src/services/backupCollections.js',      // 백업 대상 표
      DOC_HOME,
      'src/services/tagCleanup.js',             // 태그를 지울 때 문서에서 뗀다
      'src/services/userDeletionService.js',    // 계정 삭제
    ]);
  });
});

/**
 * 이름이 `names` 인 칸에 값을 넣는 자리 — 객체에 적는 것(`{ tags: 값 }` · `{ 'inputData.tags': 값 }`)과 대입(`x.tags = 값`).
 * 객체에 적은 것은 **그 객체를 누가 받는지**를 함께 적는다 (부르는 함수 이름, 또는 담는 변수 이름). 대입은 연산자까지 적는다.
 * 보지 못하는 꼴은 파일 머리말에 적혀 있다 (계산한 이름 · 펼친 객체 · 별칭). 대입이 아닌 다른 꼴로 칸에 닿는 자리는 아래의
 * slotTouches · setsByName 이 따로 본다 — 하나도 없어야 한다.
 * @returns {{ row: string, operator: string, value: object }[]} 나온 순서대로. 겹치는 줄도 그대로다.
 *   row 는 표에 적는 줄, value 는 값 자리의 식(문법 트리), operator 는 대입 연산자다 (객체에 적은 것은 ':')
 */
function slotEntries(code, names) {
  if (!names.some((name) => code.includes(name))) return [];
  const entries = [];
  const receiverOf = (objectPath) => {
    for (let at = objectPath; at.parentPath; at = at.parentPath) {
      const parent = at.parentPath;
      if (isCall(parent.node) || parent.isNewExpression()) return `${parent.isNewExpression() ? 'new ' : ''}${flat(code, parent.node.callee)}(…)`;
      if (parent.isVariableDeclarator()) return `${flat(code, parent.node.id)} =`;
      if (parent.isAssignmentExpression()) return `${flat(code, parent.node.left)} =`;
      if (parent.isReturnStatement() || parent.isArrowFunctionExpression()) return 'return';
    }
    return '?';
  };
  traverse(ast(code), {
    ObjectProperty(at) {
      const name = keyName(at.node);
      if (!names.includes(name) || at.parentPath.isObjectPattern()) return;
      entries.push({ row: `${receiverOf(at.parentPath)} ← ${name}: ${flat(code, at.node.value)}`, operator: ':', value: at.node.value });
    },
    AssignmentExpression(at) {
      const { left, operator, right } = at.node;
      if (isMember(left) && names.includes(memberName(left))) entries.push({ row: `${flat(code, left)} ${operator} ${flat(code, right)}`, operator, value: right });
    },
  });
  return entries;
}
const slotRows = (code, names) => slotEntries(code, names).map((entry) => entry.row);

/**
 * 파일마다 모은 표. 모델 파일(src/models)은 따로 본다 — 스키마 정의에 칸 이름이 나오기 때문이다 (`models: true` 면 모델 파일만 본다).
 * 기동 때 도는 이관 스크립트(src/migrations)는 본다 — 거기서도 문서에 태그를 쓴다.
 * @returns {Record<string, string[]>} 파일 → 자리 목록 (정렬, 겹치는 줄도 그대로)
 */
const slotWrites = (names, { models = false } = {}) => tableOf((code) => slotRows(code, names), (file) => file.startsWith('src/models/') === models);

/**
 * 대입의 왼쪽에 바로 적는 것(위의 표)이 아닌 다른 꼴로 칸에 닿는 자리 — 하나도 없어야 한다.
 *   - 목록 안에 닿는다: `x.tags.push(…)` · `x.tags[0] = …` · `x.tags?.length` (읽는 것도 여기 걸린다 — 목록은 통째로 읽고 통째로 바꾼다)
 *   - 대입의 다른 꼴: 풀어 넣는 대입(`[x.tags] = …` · `({ a: x.tags } = …)`) · `x.tags++` · `delete x.tags` · `for (x.tags of …)`
 */
function slotTouches(code, names) {
  if (!names.some((name) => code.includes(name))) return [];
  const rows = [];
  traverse(ast(code), {
    'MemberExpression|OptionalMemberExpression'(at) {
      if (!names.includes(memberName(at.node))) return;
      const parent = at.parentPath;
      const { node } = parent;
      const row = (what) => rows.push(`${what}: ${flat(code, node)}`);
      if (isMember(node) && node.object === at.node) row('목록 안');
      else if (parent.isArrayPattern() || parent.isRestElement() || (parent.isAssignmentPattern() && node.left === at.node)) row('풀어 넣는 대입');
      else if (parent.isObjectProperty() && node.value === at.node && parent.parentPath.isObjectPattern()) row('풀어 넣는 대입');
      else if (parent.isUpdateExpression()) row('증감');
      else if (parent.isUnaryExpression({ operator: 'delete' })) row('delete');
      else if ((parent.isForOfStatement() || parent.isForInStatement()) && node.left === at.node) row('for 의 왼쪽');
    },
  });
  return rows;
}

// 칸 이름을 글자로 넘겨 쓰는 꼴 — `doc.set('tags', 값)` · `doc.$set('inputData.tags', 값)`. 주인 칸 · 프로젝트 태그 표시 · 횟수도 같이 본다
const SLOT_PATH = /^(?:tags|inputData(?:\..*)?|tagId|usageCount|userId|isProjectTag)$/;
function setsByName(code) {
  if (!code.includes('set')) return [];
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee, arguments: args } = at.node;
      if (!isMember(callee) || !['set', '$set'].includes(memberName(callee)) || args.length === 0) return;
      const name = literal(args[0]);
      if (name !== null && SLOT_PATH.test(name)) rows.push(flat(code, at.node));
    },
  });
  return rows;
}

// ── 푸는 곳(src/services/tagAccess.js)이 내보내는 함수 — 목록을 돌려주는 둘, 문서의 태그를 바꿀 때 쓰는 둘 ──
const LIST_RESOLVERS = ['usableTagIds', 'usableTagIdsForUserId'];
const CHANGE_RESOLVERS = ['resolveTagChange', 'resolveTagChangeForUserId'];
const awaitsOneOf = (node, names) => Boolean(node) && node.type === 'AwaitExpression'
  && node.argument.type === 'CallExpression' && node.argument.callee.type === 'Identifier' && names.includes(node.argument.callee.name);
// 값의 전부가 푸는 호출 하나인가 — `await usableTagIds(…)` · `(await resolveTagChange(…)).next`.
// 호출에 무엇을 이으면(`.concat(…)` · `.then(…)` · `[...값, 다른 것]`) 아니다
const isResolvedValue = (node) => awaitsOneOf(node, LIST_RESOLVERS)
  || (Boolean(node) && node.type === 'MemberExpression' && !node.computed && node.property.name === 'next' && awaitsOneOf(node.object, CHANGE_RESOLVERS));
const expressionOf = (text) => {
  try { return ast(`async () => (\n${text}\n)`).program.body[0].expression.body; } catch (error) { return null; }
};

/**
 * 풀려 나온 값을 담는 변수 — 파일 안에서 그 이름이 나오는 자리 **전부**를, 무엇을 하는 자리인지로 적는다.
 * 받는 자리는 값의 전부가 푸는 호출 하나일 때만 `await 함수(…)` 로 적는다 — 뒤에 무엇을 이었으면 식을 통째로 적는다 (표와 달라진다).
 * 칸을 읽는 자리는 끝까지 적는다: `change.next` · `change.next.push(…)` · `change.next = 값` 은 서로 다른 줄이다.
 * 아는 꼴이 아니면 감싼 식을 통째로 적는다 (다른 변수에 옮겨 담기 · 펼치기 · 돌려주기 — 표에 없는 줄이 된다).
 */
function holderUses(code, names) {
  if (!names.some((name) => code.includes(name))) return [];
  const rows = [];
  const from = (value) => (!value ? '(값 없음)'
    : awaitsOneOf(value, [...LIST_RESOLVERS, ...CHANGE_RESOLVERS]) ? `await ${value.argument.callee.name}(…)`
    : flat(code, value));
  traverse(ast(code), {
    Identifier(at) {
      const { name } = at.node;
      if (!names.includes(name)) return;
      const parent = at.parentPath;
      const { node } = parent;
      // 다른 것의 칸 이름으로 적힌 것은 이 변수가 아니다 (`x.usable` · `{ usable: 다른 값 }` 의 왼쪽). 어느 자리에 적혔는지(at.key)로 가른다 —
      // `{ usable }` 처럼 줄여 적은 것은 이름 자리와 값 자리에 한 번씩 나오고, 값 자리만 센다
      if (isMember(node) && at.key === 'property' && !node.computed) return;
      if (parent.isObjectProperty() && at.key === 'key' && !node.computed) return;
      let use;
      if (parent.isVariableDeclarator() && at.key === 'id') use = `받는다 ← ${from(node.init)}`;
      else if (parent.isAssignmentExpression() && at.key === 'left') use = `받는다${node.operator === '=' ? '' : `(${node.operator})`} ← ${from(node.right)}`;
      else if (isMember(node) && at.key === 'object') {
        let member = node;              // 가장 바깥의 칸 읽기까지 올라간다
        let top = parent.parentPath;
        let chain = `.${memberName(node) ?? '[…]'}`;
        while (isMember(top.node) && top.node.object === member) { chain += `.${memberName(top.node) ?? '[…]'}`; member = top.node; top = top.parentPath; }
        const called = isCall(top.node) && top.node.callee === member;
        const written = (top.isAssignmentExpression() && top.node.left === member) || top.isUpdateExpression() || top.isUnaryExpression({ operator: 'delete' });
        use = `${chain}${called ? '(…)' : ''}${written ? ' ← 쓴다' : ''}`;
      } else if (parent.isObjectProperty() && at.key === 'value' && !parent.parentPath.isObjectPattern()) use = `{ ${keyName(node) ?? '[…]'}: 값 }`;
      else if (isCall(node) && at.listKey === 'arguments') use = `${flat(code, node.callee)}(${node.arguments.map((arg) => (arg === at.node ? '값' : '…')).join(', ')})`;
      else use = `${node.type} — ${flat(code, node)}`;
      rows.push(`${name}: ${use}`);
    },
  });
  return rows;
}

// 저장에 끼어드는 호출 — 스키마의 pre · post, 그리고 plugin. 부르는 이름으로 본다 (띄어쓰기 · 인자의 꼴과 무관하다)
function hookCalls(code, names = ['pre', 'post', 'plugin']) {
  if (!names.some((name) => code.includes(name))) return [];
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee, arguments: args } = at.node;
      if (isMember(callee) && names.includes(memberName(callee))) rows.push(`${flat(code, callee)}(${args.length > 0 ? flat(code, args[0]) : ''}${args.length > 1 ? ', …' : ''})`);
    },
  });
  return rows;
}

// 스키마 객체에 닿는 자리 (`Model.schema.…`)
function schemaTouches(code) {
  if (!code.includes('schema')) return [];
  const rows = [];
  traverse(ast(code), {
    'MemberExpression|OptionalMemberExpression'(at) { if (memberName(at.node) === 'schema') rows.push(flat(code, at.parentPath.node)); },
  });
  return rows;
}

/**
 * 모델에 부르는 것 가운데 읽기가 아닌 것 전부 — 만들기 · 고치기 · 지우기, 그리고 모델의 다른 칸에 닿는 것(`Tag.collection` 등).
 * 만드는 호출은 이름만 적고 (넣는 값은 칸 이름 표가 본다), 나머지는 인자까지 통째로 적는다 — 어느 문서의 어느 칸을 고치는지가 줄에 드러난다.
 * 모델을 `Tag` · `Project` 라는 이름에 담아 쓰는 코드만 본다 (다른 이름에 담는 코드가 없는 것은 modelBindings 가 본다).
 */
const MODEL_READS = ['find', 'findOne', 'findById', 'countDocuments', 'exists', 'distinct'];
function modelWrites(code, models) {
  if (!models.some((name) => code.includes(name))) return [];
  const rows = [];
  traverse(ast(code), {
    NewExpression(at) {
      if (at.node.callee.type === 'Identifier' && models.includes(at.node.callee.name)) rows.push(`new ${at.node.callee.name}(…)`);
    },
    'MemberExpression|OptionalMemberExpression'(at) {
      const { object } = at.node;
      if (object.type !== 'Identifier' || !models.includes(object.name)) return;
      const method = memberName(at.node);
      const call = isCall(at.parentPath.node) && at.parentPath.node.callee === at.node ? at.parentPath.node : null;
      if (call && MODEL_READS.includes(method)) return;
      rows.push(call && method === 'create' ? `${object.name}.create(…)` : flat(code, call || at.node));
    },
  });
  return rows;
}

// 모델 파일을 들이는 자리 가운데 `const Tag = require('…/models/Tag')` 꼴이 아닌 것 — 다른 이름에 담거나, 담지 않고 바로 쓰는 자리
function modelBindings(code, models) {
  if (!code.includes('/models/')) return [];
  const rows = [];
  traverse(ast(code), {
    CallExpression(at) {
      const { callee, arguments: args } = at.node;
      if (callee.type !== 'Identifier' || callee.name !== 'require' || args.length !== 1) return;
      const model = (/\/models\/(\w+)(?:\.js)?$/.exec(literal(args[0]) || '') || [])[1];
      if (!models.includes(model)) return;
      const parent = at.parentPath;
      const plain = parent.isVariableDeclarator() && parent.node.init === at.node && parent.node.id.type === 'Identifier' && parent.node.id.name === model;
      if (!plain) rows.push(flat(code, parent.node));
    },
  });
  return rows;
}

// 모델을 파일로 들이지 않고 이름으로 꺼내 쓰는 자리 — `mongoose.model('Tag')` · `connection.models.Tag` · `models['Tag']`.
// 스키마를 함께 넘기는 `mongoose.model('Tag', tagSchema)` 는 모델을 정의하는 자리다 (꺼내 쓰는 것이 아니다)
function modelLookups(code, models) {
  if (!models.some((name) => code.includes(name))) return [];
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee, arguments: args } = at.node;
      const name = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
      if (name === 'model' && args.length === 1 && models.includes(literal(args[0]))) rows.push(flat(code, at.node));
    },
    'MemberExpression|OptionalMemberExpression'(at) {
      const { object } = at.node;
      if (models.includes(memberName(at.node)) && isMember(object) && memberName(object) === 'models') rows.push(flat(code, at.node));
    },
  });
  return rows;
}

// 문서에 값을 통째로 얹거나 조건으로 고치는 호출 — **받는 쪽의 이름과 무관하게** 부르는 이름으로 본다: `Object.assign(문서, …)` ·
// `문서.set(객체)` · `문서.overwrite(…)` · `무엇.updateOne(…)` · `조회.updateMany(…)` … (글자로 칸 이름을 넘기는 `.set('이름', 값)` 은
// setsByName 이 본다). 태그 · 프로젝트 모델을 들이는 파일에서 이 호출이 나오는 자리를 전부 적는다
const BULK_WRITES = ['assign', 'overwrite', 'set', '$set', 'updateOne', 'updateMany', 'findOneAndUpdate', 'findByIdAndUpdate', 'findOneAndReplace', 'replaceOne', 'bulkWrite', 'insertMany'];
function bulkWrites(code) {
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee, arguments: args } = at.node;
      if (!isMember(callee) || !BULK_WRITES.includes(memberName(callee))) return;
      if (['set', '$set'].includes(memberName(callee)) && args.length > 0 && literal(args[0]) !== null) return;
      rows.push(`${flat(code, callee)}(…)`);
    },
  });
  return rows;
}

// 위의 bulkWrites 는 모델을 들이는 파일만 본다. 여기는 **파일과 무관하게**, 문서를 담은 변수의 이름으로 본다 — 이름이 `names` 인 변수나
// 칸(`tag` · `created.tag` · `tag.meta`)에 값을 통째로 얹거나(`Object.assign(tag, …)` · `tag.set(…)` · `tag.overwrite(…)`) 그 문서를
// 조건으로 고치는(`tag.updateOne(…)` · `tag.replaceOne(…)`) 호출. 모델을 들이지 않고 문서만 건네받는 파일에서도 걸린다
function docWrites(code, names) {
  if (!names.some((name) => code.includes(name))) return [];
  const mentions = (node) => (node.type === 'Identifier' ? names.includes(node.name) : isMember(node) && (names.includes(memberName(node)) || mentions(node.object)));
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee, arguments: args } = at.node;
      if (!isMember(callee)) return;
      const method = memberName(callee);
      const assigns = method === 'assign' && callee.object.type === 'Identifier' && callee.object.name === 'Object' && args.length > 0 && mentions(args[0]);
      const onDoc = ['set', '$set', 'overwrite', 'updateOne', 'replaceOne'].includes(method) && mentions(callee.object);
      if (assigns) rows.push(`Object.assign(${flat(code, args[0])}, …)`);
      else if (onDoc) rows.push(`${flat(code, callee)}(…)`);
    },
  });
  return rows;
}

// 이름으로 부르는 호출 전부 — `fn(…)` · `무엇.fn(…)`. 호출을 통째로 적는다 (다른 이름에 옮겨 담아 부르는 것은 보지 못한다)
function callsNamed(code, names) {
  if (!names.some((name) => code.includes(name))) return [];
  const rows = [];
  traverse(ast(code), {
    'CallExpression|OptionalCallExpression'(at) {
      const { callee } = at.node;
      const name = callee.type === 'Identifier' ? callee.name : isMember(callee) ? memberName(callee) : null;
      if (names.includes(name)) rows.push(flat(code, at.node));
    },
  });
  return rows;
}

// 표를 적을 때 쓰는 도우미 — 줄은 뜻대로 묶어 적고 정렬은 견줄 때 한다. 같은 줄이 여럿이면 repeat 로 적는다
const sorted = (table) => Object.fromEntries(Object.entries(table).map(([file, rows]) => [file, [...rows].sort()]));
const repeat = (n, row) => Array(n).fill(row);

describe('태그 — 문서에는 풀려 나온 태그만 쓴다', () => {
  const TAG_HOME = 'src/services/tagAccess.js';
  const TAG_COUNTS = 'src/utils/tagUsage.js';
  const TAG_CLEANUP = 'src/services/tagCleanup.js';
  const TAG_MODEL = 'src/models/Tag.js';
  const TAGS_ROUTE = 'src/routes/tags.js';
  const IMAGES = 'src/routes/images.js';
  const JOBS = 'src/routes/jobs.js';
  const PROJECTS = 'src/routes/projects.js';
  const PROMPT_DATA = 'src/routes/promptData.js';
  const TEXTS = 'src/routes/texts.js';
  const QUEUE = 'src/services/queueService.js';
  const REQUEST = 'src/services/generationRequest.js';
  const BACKFILL = 'src/migrations/backfillConversationTags.js';
  const RESOLVER_NAMES = [...LIST_RESOLVERS, ...CHANGE_RESOLVERS];
  const TAG_SLOTS = ['tags', 'inputData.tags'];

  test('검사할 파일을 찾았다', () => {
    for (const file of [TAG_HOME, TAG_COUNTS, TAG_CLEANUP, TAG_MODEL, TAGS_ROUTE, IMAGES, JOBS, PROJECTS, PROMPT_DATA, TEXTS, QUEUE, REQUEST, BACKFILL]) {
      expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    }
    expect(files.filter((file) => rel(file).startsWith('src/migrations/')).length).toBeGreaterThan(10);
    expect(files.filter((file) => rel(file).startsWith('src/models/')).length).toBeGreaterThan(30);
  });

  // 자리마다 무엇으로 푸는지 — 호출을 통째로 적는다. 한 자리가 빠지거나, 늘거나, 다른 기준(요청한 사람 ↔ 문서 주인)으로 바뀌면 깨진다
  test('푸는 함수를 부르는 자리는 정해져 있다 — 주인이 요청한 사람이 아닐 수 있는 자리는 주인의 식별자로 푼다', () => {
    const calls = tableOf((code) => callsNamed(code, RESOLVER_NAMES));
    // 그 이름이 나오는 파일도 부르는 파일이 전부다 — 부르지 않고 들이기만 하는 파일, 다른 이름에 옮겨 담는 파일이 생기면 드러난다
    expect(filesWith(new RegExp(`\\b(?:${RESOLVER_NAMES.join('|')})\\b`))).toEqual(Object.keys(calls).sort());
    expect(calls).toEqual(sorted({
      [BACKFILL]: [
        // 기동 때 대화에 프로젝트 태그를 채운다 — 대화 주인 기준 (대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이다)
        "usableTagIdsForUserId(group.userId, [group.tagId], 'conversation tag backfill')",
      ],
      [IMAGES]: [
        // 업로드 셋 — 폼 값을 한 함수로 읽어 넘긴다 (쉼표로 이은 글을 자를 뿐, 꼴을 보는 규칙은 푸는 곳에만 있다)
        "usableTagIds(req.user, formTagList(tags), 'audio upload')",
        "usableTagIds(req.user, formTagList(tags), 'image upload')",
        "usableTagIds(req.user, formTagList(tags), 'video upload')",
        // 콘텐츠 태그 고치기 넷
        "resolveTagChange(req.user, audio.tags, tags, 'audio tags')",
        "resolveTagChange(req.user, image.tags, tags, 'generated image tags')",
        "resolveTagChange(req.user, image.tags, tags, 'uploaded image tags')",
        "resolveTagChange(req.user, video.tags, tags, 'video tags')",
      ],
      [JOBS]: [
        // 프로젝트에서 읽은 태그도 같은 곳이 정한다 — 새 대화는 요청한 사람 기준
        "usableTagIds(req.user, project?.tagId ? [project.tagId] : [], 'conversation project tag')",
      ],
      [PROJECTS]: [
        // 가져오기가 이름으로 찾았거나 만든 태그 — 가져오는 사람 기준
        "usableTagIds(req.user, docTagIds, 'project import document')",
      ],
      [PROMPT_DATA]: [
        "usableTagIds(req.user, tags, 'prompt data')",
        "resolveTagChange(req.user, promptData.tags, tags, 'prompt data tags')",
      ],
      [TEXTS]: [
        "usableTagIds(req.user, tags, 'generated text')",
        "usableTagIds(req.user, tags, 'uploaded text')",
        // 관리자가 남의 글을 고칠 수 있다 — 글 주인 기준
        "resolveTagChangeForUserId(item.userId, item.tags, tags, 'generated text tags')",
        "resolveTagChangeForUserId(item.userId, item.tags, tags, 'uploaded text tags')",
      ],
      [RUNS]: [
        // 파이프라인 · 작업 절차의 글 단계가 남기는 대화 — 실행한 사람 기준
        "usableTagIdsForUserId(userId, destProject?.tagId ? [destProject.tagId] : [], 'pipeline conversation project tag')",
      ],
      [QUEUE]: [
        // 작업 주인 기준 — 재시도는 누가 누르든 주인이고, 워커는 작업 문서의 주인을 읽는다
        "usableTagIdsForUserId(userId, inputData.tags, 'enqueue')",
        "usableTagIdsForUserId(inputData.userId, inputData.tags, 'job result')",
      ],
      [TAG_HOME]: [
        // 푸는 곳 안 — 주인의 식별자로 받는 둘은 주인을 읽어 같은 함수로 넘기고, 태그를 고칠 때는 새로 다는 것만 푼다
        'usableTagIds(await ownerOf(userId), requested, label)',
        'usableTagIds(await ownerOf(userId), plan.fresh, label)',
        'usableTagIds(user, plan.fresh, label)',
      ],
    }));
    const exported = /module\.exports = \{([^}]*)\}/.exec(read(TAG_HOME))[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
    expect(exported).toEqual(['TAG_SHAPE_MESSAGE', 'TagShapeError', 'resolveTagChange', 'resolveTagChangeForUserId', 'usableTagIds', 'usableTagIdsForUserId']);
    // 업로드 폼의 태그 글을 목록으로 읽는 함수는 하나이고, 자르는 코드는 거기뿐이다
    expect(read(IMAGES)).toContain("const formTagList = (value) => (typeof value === 'string' ? value.split(',').map((tag) => tag.trim()).filter((tag) => tag) : value);");
    expect(callsNamed(read(IMAGES), ['split'])).toEqual(["value.split(',')"]);
    expect(callsNamed(read(IMAGES), ['formTagList'])).toEqual(repeat(3, 'formTagList(tags)'));
    // 검사가 실제로 잡는다 — 띄어쓰기 · 줄바꿈 · `?.` 와 무관하다
    expect(callsNamed("const a = await usableTagIds (req.user,\n  tags, 'x'); const b = await access?.resolveTagChange(req.user, doc.tags, tags, 'y');", RESOLVER_NAMES))
      .toEqual(["usableTagIds (req.user, tags, 'x')", "access?.resolveTagChange(req.user, doc.tags, tags, 'y')"]);
  });

  // 풀려 나온 값을 담는 변수 — 아래 "태그 칸 이름이 나오는 자리"의 값 자리에 적히는 이름이다. 파일마다 그 이름이 나오는 자리 **전부**를
  // 고정한다: 푸는 호출로 받고 · 태그 칸에 쓰고 · 횟수에 넘기고 · 개수를 읽는 것이 전부다. 다른 값을 넣거나, 목록을 고치거나
  // (`usable.push(…)`), 호출 뒤에 무엇을 잇거나, 다른 변수에 옮겨 담으면 표에 없는 줄이 생긴다
  const LIST_HOLDERS = {
    [IMAGES]: ['parsedTags'], [JOBS]: ['projectTagIds'], [PROMPT_DATA]: ['newTags'], [RUNS]: ['projectTagIds'], [QUEUE]: ['usableTags', 'mediaTags'], [BACKFILL]: ['usable'],
  };
  // 문서의 태그를 고치는 자리의 결과 — next(바꾼 뒤의 목록)를 문서에 쓰고, 통째로 횟수에 넘긴다
  const CHANGE_HOLDERS = { [IMAGES]: ['change'], [PROMPT_DATA]: ['change'] };
  const holdersOf = (file) => [...(LIST_HOLDERS[file] || []), ...(CHANGE_HOLDERS[file] || [])];
  const holderTable = () => Object.fromEntries(Object.keys(LIST_HOLDERS).map((file) => [file, holderUses(read(file), holdersOf(file)).sort()]));

  test('풀려 나온 값을 담은 변수는 받아서 쓰기만 한다 — 나오는 자리가 전부 정해져 있다', () => {
    expect(holderTable()).toEqual(sorted({
      [IMAGES]: [
        // 업로드 셋 × (받는다 · 문서에 쓴다 · 개수를 읽는다 · 횟수를 올린다)
        ...repeat(3, 'parsedTags: 받는다 ← await usableTagIds(…)'),
        ...repeat(3, 'parsedTags: { tags: 값 }'),
        ...repeat(3, 'parsedTags: .length'),
        ...repeat(3, 'parsedTags: incrementTagCounts(값)'),
        // 태그 고치기 넷 × (받는다 · next 를 문서에 쓴다 · 횟수에 넘긴다)
        ...repeat(4, 'change: 받는다 ← await resolveTagChange(…)'),
        ...repeat(4, 'change: .next'),
        ...repeat(4, 'change: applyTagCountChange(값)'),
      ],
      [JOBS]: ['projectTagIds: 받는다 ← await usableTagIds(…)', 'projectTagIds: { tags: 값 }'],
      [PROMPT_DATA]: [
        'newTags: 받는다 ← await usableTagIds(…)', 'newTags: { tags: 값 }', 'newTags: incrementTagCounts(값)',
        'change: 받는다 ← await resolveTagChange(…)', 'change: .next', 'change: applyTagCountChange(값)',
      ],
      [RUNS]: ['projectTagIds: 받는다 ← await usableTagIdsForUserId(…)', 'projectTagIds: { tags: 값 }'],
      [QUEUE]: [
        // 입구 — 받는다 · 작업 문서에 쓴다 (대기열에는 작업의 식별자만 싣는다, #1422)
        'usableTags: 받는다 ← await usableTagIdsForUserId(…)', 'usableTags: { inputData.tags: 값 }',
        // 워커 — 빈 목록으로 시작한다 (풀지 못하면 태그 없이 저장한다) · 받는다 · 결과물에 쓴다 · 개수를 읽는다 둘 · 횟수를 올린다
        'mediaTags: 받는다 ← []', 'mediaTags: 받는다 ← await usableTagIdsForUserId(…)', 'mediaTags: { tags: 값 }',
        ...repeat(2, 'mediaTags: .length'), 'mediaTags: incrementTagCounts(값, …)',
      ],
      [BACKFILL]: ['usable: 받는다 ← await usableTagIdsForUserId(…)', 'usable: .length', 'usable: { tags: 값 }'],
    }));
    // 받는 자리는 전부 푸는 호출이다 — 목록을 담는 변수는 목록을 돌려주는 함수, 변화를 담는 변수는 변화를 돌려주는 함수
    for (const [file, rows] of Object.entries(holderTable())) {
      for (const row of rows.filter((line) => line.includes(': 받는다'))) {
        const name = row.slice(0, row.indexOf(':'));
        const resolvers = (CHANGE_HOLDERS[file] || []).includes(name) ? CHANGE_RESOLVERS : LIST_RESOLVERS;
        const fine = resolvers.some((fn) => row === `${name}: 받는다 ← await ${fn}(…)`) || (file === QUEUE && row === 'mediaTags: 받는다 ← []');
        expect(`${file} — ${row} → ${fine ? '푸는 호출' : '다른 값'}`).toBe(`${file} — ${row} → 푸는 호출`);
      }
    }
  });

  test('검사가 변수의 다른 쓰임을 실제로 잡는다 — 표에 없는 줄이 된다', () => {
    const uses = (code) => holderUses(code, ['ids', 'change']);
    // 푸는 호출 뒤에 무엇을 잇는다 · 다른 값을 넣는다
    expect(uses("const ids = (await usableTagIds(user, tags, 'x')).concat(extra);")).toEqual(["ids: 받는다 ← (await usableTagIds(user, tags, 'x')).concat(extra)"]);
    expect(uses("const ids = await usableTagIds(user, tags, 'x').then((list) => [...list, extra]);")).toEqual(["ids: 받는다 ← await usableTagIds(user, tags, 'x').then((list) => [...list, extra])"]);
    expect(uses("let ids = await usableTagIds (user,\n  tags, 'x'); ids = req.body.tags; ids ||= extra;"))
      .toEqual(['ids: 받는다 ← await usableTagIds(…)', 'ids: 받는다 ← req.body.tags', 'ids: 받는다(||=) ← extra']);
    // 목록을 고친다
    expect(uses('ids.push(extra); ids[0] = extra; ids.length = 0; ids?.splice(0, 1); delete ids[0];'))
      .toEqual(['ids: .push(…)', 'ids: .[…] ← 쓴다', 'ids: .length ← 쓴다', 'ids: .splice(…)', 'ids: .[…] ← 쓴다']);
    expect(uses('change.next.push(extra); change.next = req.body.tags; change.added;')).toEqual(['change: .next.push(…)', 'change: .next ← 쓴다', 'change: .added']);
    // 다른 이름에 옮겨 담는다 · 펼친다 · 돌려준다 · 돈다
    expect(uses('const copy = ids; const [first] = ids; const all = [...ids, extra]; for (const id of ids) use(id);'))
      .toEqual(['ids: VariableDeclarator — copy = ids', 'ids: VariableDeclarator — [first] = ids', 'ids: SpreadElement — ...ids', 'ids: ForOfStatement — for (const id of ids) use(id);']);
    expect(uses('function f() { return ids; }')).toEqual(['ids: ReturnStatement — return ids;']);
    // 줄여 적은 것은 값 자리로 한 번 센다. 다른 것의 칸 이름으로 적힌 것은 이 변수가 아니다
    expect(uses('const doc = new Model({ ids }); save(ids, 1); save(1, ids);')).toEqual(['ids: { ids: 값 }', 'ids: save(값, …)', 'ids: save(…, 값)']);
    expect(uses('other.ids = 1; const o = { ids: 2 }; o?.ids;')).toEqual([]);
  });

  // 태그 칸 이름이 나오는 자리 전부를 넷으로 나눈다. **문서의 태그 칸에 값을 쓰는 자리는 RESOLVED 뿐이고, 전부 푸는 곳이 돌려준 값이다.**
  // 새 자리가 걸리면 넷 가운데 어디인지 본다 — "풀지 않은 값을 문서에 쓴다"는 칸은 없다. 그런 자리는 표가 아니라 코드를 고친다.
  // 같은 줄이 둘이면 둘 다 적는다 — 이미 있는 줄과 똑같이 생긴 자리가 하나 더 생겨도 드러난다
  const RESOLVED = {
    [BACKFILL]: [
      'ConversationJob.updateMany(…) ← tags: usable',
    ],
    [IMAGES]: [
      'new UploadedAudio(…) ← tags: parsedTags',
      'new UploadedImage(…) ← tags: parsedTags',
      'new UploadedVideo(…) ← tags: parsedTags',
      'audio.tags = change.next',
      ...repeat(2, 'image.tags = change.next'),               // 만든 이미지 · 올린 이미지
      'video.tags = change.next',
    ],
    [JOBS]: [
      'historyService.create(…) ← tags: projectTagIds',         // 새 대화 — 프로젝트의 태그
    ],
    [PROJECTS]: [
      "UploadedText.create(…) ← tags: await usableTagIds(req.user, docTagIds, 'project import document')",   // 가져온 문서
    ],
    [PROMPT_DATA]: [
      'new PromptData(…) ← tags: newTags',
      'promptData.tags = change.next',
    ],
    [TEXTS]: [
      "GeneratedText.create(…) ← tags: await usableTagIds(req.user, tags, 'generated text')",
      "UploadedText.create(…) ← tags: await usableTagIds(req.user, tags, 'uploaded text')",
      "item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'generated text tags')).next",
      "item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'uploaded text tags')).next",
    ],
    [RUNS]: [
      "require('./historyService').create(…) ← tags: projectTagIds",    // 글 단계가 남기는 대화 — 프로젝트의 태그
    ],
    [QUEUE]: [
      'generatedData = ← tags: mediaTags',                      // 워커 — 결과물
      "require('./historyService').create(…) ← inputData.tags: usableTags",   // 입구 — 작업 문서
    ],
  };
  // 빈 목록으로 만든다 (작업판 — 가져오기 · 만들기)
  const EMPTY = {
    [PROJECTS]: ['Workboard.create(…) ← tags: []'],
    'src/routes/workboards.js': ['new Workboard(…) ← tags: []'],
  };
  // 대기열 입구에 넘긴다 — 문서에 쓰지 않는다. 입구가 작업 주인 기준으로 전부 푼다 (QUEUE 의 두 자리).
  // 넘기는 입력을 담은 변수가 어디로 가는지는 아래 "입구에 넘기는 입력"이 고정한다
  const HANDED = {
    [REQUEST]: ['reverseUploadUrls(…) ← tags: Array.isArray(tags) ? tags : []'],   // 생성 요청의 태그
    [RUNS]: ['jobInput = ← tags: handedTags'],                  // 단계에 적힌 태그 뒤에 결과가 귀속되는 프로젝트의 태그 — 단계는 붙이기만 한다
  };
  // 문서에 쓰지 않는 자리 — 조회 조건 · 응답 · 표
  const NOT_WRITES = {
    [BACKFILL]: [
      'return ← tags: { $exists: false }',                      // 대상 조건 — 태그 칸이 없거나 빈 목록인 대화 (찾을 때와 쓸 때 같은 조건)
      'return ← tags: { $size: 0 }',
    ],
    [IMAGES]: [
      // 목록 여섯 — 조건을 확인하고 · 만들고 · 읽는다. 조건으로 지우는 삭제가 쓰는 도우미가 확인과 만들기를 한 번씩 더 한다
      ...repeat(7, 'validateListCondition(…) ← tags: tags'),
      ...repeat(7, 'buildMediaListFilter(…) ← tags: tags'),
      ...repeat(6, 'listMediaPage(…) ← tags: tags'),
    ],
    [JOBS]: [
      'UploadedText.find(…) ← tags: { $all: [project.tagId, worldviewTag._id] }',
    ],
    [PROJECTS]: [
      'UploadedText.find(…) ← tags: project.tagId._id',
      'excludeSequenceStepJobs(…) ← inputData.tags: project.tagId',
      'excludeSequenceStepJobs(…) ← tags: project.tagId',
      ...repeat(2, 'filter = ← tags: project.tagId'),          // 프로젝트의 콘텐츠 목록 둘
    ],
    [TAGS_ROUTE]: [
      'GeneratedImage.find(…) ← tags: { $in: tagIds }',         // 내 콘텐츠
      'PromptData.find(…) ← tags: { $in: tagIds }',
      'UploadedImage.find(…) ← tags: { $in: tagIds }',
      ...repeat(2, 'res.json(…) ← tags: tags'),                 // 응답 — 내 태그 목록
    ],
    [TEXTS]: [
      'filter.tags = tagList[0]',
      'filter.tags = { $all: tagList }',
    ],
    'src/services/jobDeletionService.js': [
      'return ← tags: [...new Set((d.tags || []).map(String))]',   // 지운 문서에 달려 있던 태그 — 횟수를 내릴 때
    ],
    'src/services/workboardView.js': [
      "BOARD_NOT_SHOWN = ← tags: '읽는 화면이 없다'",           // 일반 사용자용 응답에 싣지 않는 칸과 사유를 적은 표 (#1437)
    ],
    'src/utils/mediaSearchFilter.js': [
      ...repeat(6, 'SEARCH_SCOPE = ← tags: true'),             // 종류마다 검색이 태그 이름을 보는지 적은 표
      'filter.tags = { $in: ids }',
      'or.push(…) ← tags: { $in: matched.map((t) => t._id) }',
    ],
    'src/utils/projectCounts.js': [
      'GeneratedAudio.countDocuments(…) ← tags: tagId',
      'GeneratedImage.countDocuments(…) ← tags: tagId',
      'GeneratedVideo.countDocuments(…) ← tags: tagId',
      'ImageGenerationJob.countDocuments(…) ← inputData.tags: tagId',
      'PromptData.countDocuments(…) ← tags: tagId',
    ],
  };

  test('태그 칸 이름이 나오는 자리는 정해져 있다', () => {
    const expected = {};
    for (const part of [RESOLVED, EMPTY, HANDED, NOT_WRITES]) {
      for (const [file, rows] of Object.entries(part)) expected[file] = [...(expected[file] || []), ...rows];
    }
    expect(slotWrites(TAG_SLOTS)).toEqual(sorted(expected));
  });

  // 위의 표에서 "쓰는 자리"로 적은 줄마다 값 자리의 식을 본다 — 푸는 호출 하나가 값의 전부이거나, 푸는 호출로만 채우는 변수다.
  // 통째로 바꾸는 대입(`=`)과 객체에 적은 것만 "쓴다"로 친다 (`+=` · `||=` 는 풀려 나온 값으로 바꾸는 것이 아니다)
  const judge = (file, { value, operator }) => {
    if (operator !== ':' && operator !== '=') return '풀지 않은 값';
    if (isResolvedValue(value)) return '풀려 나온 값';
    if (value.type === 'Identifier' && (LIST_HOLDERS[file] || []).includes(value.name)) return '풀려 나온 값';
    const next = value.type === 'MemberExpression' && !value.computed && value.property.name === 'next' && value.object.type === 'Identifier';
    return next && (CHANGE_HOLDERS[file] || []).includes(value.object.name) ? '풀려 나온 값' : '풀지 않은 값';
  };

  test('문서의 태그 칸에 쓰는 값은 전부 푸는 곳이 돌려준 값이다', () => {
    expect(Object.values(RESOLVED).flat().length).toBe(19);
    for (const [file, rows] of Object.entries(RESOLVED)) {
      const entries = slotEntries(read(file), TAG_SLOTS).filter((entry) => rows.includes(entry.row));
      expect([file, entries.length]).toEqual([file, rows.length]);
      for (const entry of entries) expect(`${file}: ${entry.row} → ${judge(file, entry)}`).toBe(`${file}: ${entry.row} → 풀려 나온 값`);
    }
    // 판정이 실제로 가른다
    const judged = (file, text, operator = ':') => judge(file, { value: expressionOf(text), operator });
    for (const fine of [
      "await usableTagIds(req.user, tags, 'x')",
      "await usableTagIds (req.user,\n  tags, 'x')",
      "await usableTagIdsForUserId(group.userId, [group.tagId], 'x')",
      "(await resolveTagChangeForUserId(item.userId, item.tags, tags, 'x')).next",
      'parsedTags',          // 그 파일의 변수
      'change.next',
    ]) expect([fine, judged(IMAGES, fine)]).toEqual([fine, '풀려 나온 값']);
    for (const bad of [
      'tags', 'docTagIds', '[project.tagId]', 'req.body.tags', '[]',
      "[...await usableTagIds(req.user, tags, 'x'), extra]",
      "(await usableTagIds(req.user, tags, 'x')).concat(extra)",
      "await usableTagIds(req.user, tags, 'x').then((ids) => [...ids, extra])",
      "await access.usableTagIds(req.user, tags, 'x')",      // 다른 것의 칸에 든 같은 이름의 함수
      "usableTagIds(req.user, tags, 'x')",                    // 기다리지 않은 약속
      "(await resolveTagChange(req.user, doc.tags, tags, 'x')).next.concat(extra)",
      "(await resolveTagChange(req.user, doc.tags, tags, 'x')).added",
      "(await usableTagIds(req.user, tags, 'x')).next",
      'usable',              // 다른 파일의 변수 이름
      'change.added', 'change', 'other.next', 'parsedTags.slice(1)',
    ]) expect([bad, judged(IMAGES, bad)]).toEqual([bad, '풀지 않은 값']);
    expect(judged(IMAGES, 'parsedTags', '=')).toBe('풀려 나온 값');
    for (const operator of ['+=', '||=', '??=']) expect([operator, judged(IMAGES, 'parsedTags', operator)]).toEqual([operator, '풀지 않은 값']);
    expect(judged(JOBS, 'change.next')).toBe('풀지 않은 값');    // 그 파일에는 변화를 담는 변수가 없다
  });

  // 대기열 입구에 넘기는 입력을 담은 변수 — 나오는 자리 전부. 사전 검사와 입구에 넘길 뿐이다. 그 입력을 모델에 바로 쓰는 자리가 생기면
  // (입구를 거치지 않고 작업 문서를 만든다) 줄이 늘어난다
  test('입구에 넘기는 입력은 사전 검사와 입구에만 넘긴다', () => {
    const uses = (file, names, long) => holderUses(read(file), names)
      .map((row) => (long.some((name) => row.startsWith(`${name}: 받는다 ← `)) ? `${row.slice(0, row.indexOf(' ← '))} ← (…)` : row)).sort();
    expect(uses(RUNS, ['stepTags', 'handedTags', 'jobInput'], ['jobInput'])).toEqual([
      'stepTags: 받는다 ← Array.isArray(inputData.tags) ? inputData.tags : []',     // 단계에 적힌 태그 — 목록이 아니면 없는 것
      ...repeat(2, 'stepTags: SpreadElement — ...stepTags'),
      'handedTags: 받는다 ← destTagId ? [...stepTags, destTagId] : [...stepTags]',   // 그 뒤에 프로젝트의 태그
      'handedTags: { tags: 값 }',
      'jobInput: 받는다 ← (…)',
      'jobInput: { inputData: 값 }',                              // 첨부 확인
      'jobInput: findModelFolderViolation(…, 값)',
      'jobInput: .prompt',
      'jobInput: findLoraFieldViolation(…, 값)',
      'jobInput: findFieldValueViolation(…, 값)',
      'jobInput: queueService.addImageGenerationJob(…, …, 값, …)',   // 입구
    ].sort());
    // 생성 요청은 본문에서 옮겨 실은 값(received)으로 내장 입력을 읽어 작업 입력(queued)을 만든다 (#1435) — 사전 검사는 모두 queued 를 받는다
    expect(uses(REQUEST, ['received', 'queued'], ['received', 'queued'])).toEqual([
      'received: 받는다 ← (…)',
      'received: jobValuesOf(…, 값)',                             // 내장 입력(모델 · 크기 · 부정 프롬프트)을 읽는다
      'received: SpreadElement — ...received',                    // 작업 입력을 만든다
      'queued: 받는다 ← (…)',
      'queued: attachmentIdsOf(값, …)',                           // 필수 첨부
      'queued: { inputData: 값 }',                                // 첨부 확인
      'queued: findSilentVideoViolation(…, 값, …)',
      'queued: findOrientationViolation(…, 값, …)',
      'queued: findModelFolderViolation(…, 값)',
      'queued: .prompt',                                          // 프롬프트의 LoRA 태그 검사
      'queued: findLoraFieldViolation(…, 값)',
      'queued: findFieldValueViolation(…, 값)',
      'queued: LogicalExpression — queued || {}',                 // 로그 — 칸 이름만
      'queued: addImageGenerationJob(…, …, 값, …)',               // 입구
    ].sort());
  });

  // 칸 이름을 글자로 넘겨 쓰는 꼴 — 위의 표가 보지 못하므로 통째로 막는다 (모델 파일 · scripts 까지). 주인 · 표시 · 횟수 칸도 같이 본다
  test("칸 이름을 글자로 넘기는 `.set('tags', …)` 꼴이 없다", () => {
    expect(tableOf(setsByName)).toEqual({});
    for (const bad of [
      "this.set('tags', ids)", 'doc.set("inputData.tags", ids);', "job.set('inputData', body)", "tag.set('usageCount', 7)", 'project.set(`tagId`, id)',
      "doc.set ('tags', ids)", "doc\n  .set(\n    'tags', ids)", "doc?.set('tags', ids)", "doc.$set('tags', ids)", "doc['set']('tags', ids)",
      "tag.set('userId', other)", "tag.set('isProjectTag', true)",
    ]) expect([bad, setsByName(bad).length]).toEqual([bad, 1]);
    for (const fine of ["res.set('Cache-Control', 'no-store')", 'itemByKey.set(`${kindName}:${item._id}`, item)', 'groups.set(key, { userId, tagId, ids: [] })']) {
      expect([fine, setsByName(fine)]).toEqual([fine, []]);
    }
  });

  // 모델 파일은 위의 표에서 뺐다 (스키마 정의에 칸 이름이 나온다). 거기서는 정의와 색인 말고는 칸 이름이 나오지 않게 하고,
  // 저장할 때 끼어드는 코드(훅 · 플러그인)가 태그 칸이 있는 모델에 생기면 알린다
  test('모델 파일에서 태그 칸 이름이 나오는 자리는 스키마 정의와 색인뿐이다 — 저장에 끼어드는 훅도 없다', () => {
    const LIST = "new mongoose.Schema(…) ← tags: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Tag' }]";
    const LIST_COMMA = "new mongoose.Schema(…) ← tags: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Tag', }]";
    expect(slotWrites([...TAG_SLOTS, 'tagId'], { models: true })).toEqual(sorted({
      'src/models/ConversationJob.js': [LIST_COMMA],
      'src/models/GeneratedAudio.js': [LIST, 'generatedAudioSchema.index(…) ← tags: 1'],
      'src/models/GeneratedImage.js': [LIST, 'generatedImageSchema.index(…) ← tags: 1'],
      'src/models/GeneratedText.js': [LIST_COMMA, 'generatedTextSchema.index(…) ← tags: 1'],
      'src/models/GeneratedVideo.js': [LIST, 'generatedVideoSchema.index(…) ← tags: 1'],
      'src/models/ImageGenerationJob.js': [LIST],                 // inputData 안의 tags
      'src/models/Project.js': ["new mongoose.Schema(…) ← tagId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tag', required: true, unique: true }"],
      'src/models/PromptData.js': [LIST],
      'src/models/UploadedAudio.js': [LIST],
      'src/models/UploadedImage.js': [LIST],
      'src/models/UploadedText.js': [LIST_COMMA, 'uploadedTextSchema.index(…) ← tags: 1'],
      'src/models/UploadedVideo.js': [LIST],
      'src/models/Workboard.js': [LIST],
    }));
    // 훅을 다는 모델 — 태그 칸이 있는 모델은 여기 없다. 플러그인을 다는 코드는 어디에도 없고, 모델 파일 밖에서 스키마에 닿는 코드도 없다
    expect(tableOf((code) => hookCalls(code), (file) => file.startsWith('src/models/'))).toEqual({
      'src/models/Group.js': ["groupSchema.pre('save', …)"],
      'src/models/User.js': ["userSchema.pre('save', …)", "userSchema.pre('validate', …)"],
    });
    expect(tableOf((code) => hookCalls(code, ['plugin']))).toEqual({});
    expect(tableOf(schemaTouches, (file) => !file.startsWith('src/models/'))).toEqual({});
    // 검사가 실제로 잡는다 — 띄어쓰기 · 줄바꿈 · 인자의 꼴과 무관하다
    expect(hookCalls("schema.pre ('save', function () {}); uploadedImageSchema\n  .post(\"save\", fn); schema.pre(['save', 'validate'], fn); schema.pre(/^find/, fn); schema?.plugin(tagPlugin);"))
      .toEqual(["schema.pre('save', …)", 'uploadedImageSchema .post("save", …)', "schema.pre(['save', 'validate'], …)", 'schema.pre(/^find/, …)', 'schema?.plugin(tagPlugin)']);
    expect(schemaTouches("UploadedImage.schema.pre('save', fn); const s = Model?.schema;")).toEqual(['UploadedImage.schema.pre', 's = Model?.schema']);
  });

  test('태그 목록 안에 닿거나 대입이 아닌 꼴로 칸을 바꾸는 코드가 없다 — 목록은 통째로 읽고, 풀려 나온 값으로 통째로 바꾼다', () => {
    expect(tableOf((code) => slotTouches(code, ['tags']))).toEqual({});
    const touches = (code) => slotTouches(code, ['tags']);
    expect(touches('image.tags.push(tagId); doc.tags[0] = id; doc.tags?.length; doc.tags .addToSet(id); doc["tags"].splice(0, 1);'))
      .toEqual(['목록 안: image.tags.push', '목록 안: doc.tags[0]', '목록 안: doc.tags?.length', '목록 안: doc.tags .addToSet', '목록 안: doc["tags"].splice']);
    expect(touches('[doc.tags] = [ids]; ({ a: doc.tags } = src); [...doc.tags] = ids; [doc.tags = []] = src;'))
      .toEqual(['풀어 넣는 대입: [doc.tags]', '풀어 넣는 대입: a: doc.tags', '풀어 넣는 대입: ...doc.tags', '풀어 넣는 대입: doc.tags = []']);
    expect(touches('delete doc.tags; doc.tags++; for (doc.tags of lists) {}')).toEqual(['delete: delete doc.tags', '증감: doc.tags++', 'for 의 왼쪽: for (doc.tags of lists) {}']);
    // 통째로 읽는 것 · 통째로 바꾸는 것은 여기 걸리지 않는다 (바꾸는 것은 위의 표가 본다)
    expect(touches("const before = doc.tags; await resolveTagChange(user, doc.tags, tags, 'x'); doc.tags = next; const n = (doc.tags || []).length;")).toEqual([]);
  });

  test('검사가 그 꼴을 실제로 잡는다 — 요청 값을 그대로 쓰면 목록에 없는 자리가 된다', () => {
    const rows = (code) => slotRows(code, TAG_SLOTS);
    expect(rows('const { tags } = req.body; const doc = new UploadedImage({ userId, tags });')).toEqual(['new UploadedImage(…) ← tags: tags']);   // 줄여 적은 것
    expect(rows('image.tags = Array.isArray(tags) ? tags : [];')).toEqual(['image.tags = Array.isArray(tags) ? tags : []']);
    expect(rows('const { search, tags = 1 } = req.query; function list({ tags }) {}')).toEqual([]);     // 풀어 받는 자리는 쓰는 자리가 아니다
    // 따옴표 · 대괄호로 적은 이름, 다른 대입 연산자, 줄바꿈
    expect(rows("const a = { 'tags': ids, ['tags']: ids, 'inputData.tags': ids, [`inputData.tags`]: ids };"))
      .toEqual(['a = ← tags: ids', 'a = ← tags: ids', 'a = ← inputData.tags: ids', 'a = ← inputData.tags: ids']);
    expect(rows("doc['tags'] = ids; doc\n  .tags = ids; doc.tags ||= ids; doc.tags ??= ids; doc.tags += ids;"))
      .toEqual(["doc['tags'] = ids", 'doc .tags = ids', 'doc.tags ||= ids', 'doc.tags ??= ids', 'doc.tags += ids']);
    // 객체를 누가 받는지가 줄에 적힌다 — 문서에 통째로 얹는 호출 · 조건 갱신 · 목록에 더하는 연산자도 표에 없는 줄이 된다
    expect(rows('doc.set({ tags: ids }); Object.assign(doc, { tags: ids }); const pick = () => ({ tags: ids });')).toEqual(['doc.set(…) ← tags: ids', 'Object.assign(…) ← tags: ids', 'return ← tags: ids']);
    expect(rows("await Model.updateOne({ _id }, { $addToSet: { tags: tagId } }); await Job.updateMany(filter, { $push: { 'inputData.tags': id } });"))
      .toEqual(['Model.updateOne(…) ← tags: tagId', 'Job.updateMany(…) ← inputData.tags: id']);
    // 같은 줄이 둘이면 둘 다 나온다
    expect(rows('a.tags = ids; a.tags = ids;')).toEqual(repeat(2, 'a.tags = ids'));
    // 보지 못하는 꼴 — 머리말에 적은 그대로다 (계산한 이름 · 펼친 객체 · 별칭). 태그 칸에는 쓰지 않는다
    expect(rows('doc[name] = ids; const a = { [name]: ids, ...req.body }; const list = doc.tags; list.push(id); updateMany(filter, { $pull: { [tagField]: tagId } });')).toEqual([]);
  });

  // 태그를 지울 때 문서에서 떼는 자리 — 칸 이름을 표에서 읽어 계산한 이름으로 쓰므로 위의 표에 걸리지 않는다. 여기서 따로 고정한다:
  // 그 파일이 모델을 손에 넣는 자리는 하나이고, 거기서 하는 일은 떼는 것($pull) 하나다
  test('태그를 지울 때 문서에서 떼는 자리는 하나이고, 떼기만 한다', () => {
    const code = read(TAG_CLEANUP);
    expect(code).toContain('const pullFrom = (modelPath, filter, tagField, tagId) => require(modelPath).updateMany(filter, { $pull: { [tagField]: tagId } });');
    expect(callsNamed(code, ['require'])).toEqual(['require(modelPath)']);
    expect(bulkWrites(code)).toEqual(['require(modelPath).updateMany(…)']);
    expect(slotRows(code, ['$pull', '$pullAll', '$pop', '$set', '$push', '$addToSet', '$unset', '$inc', '$rename']))
      .toEqual(['require(modelPath).updateMany(…) ← $pull: { [tagField]: tagId }']);
    expect(slotRows(code, TAG_SLOTS)).toEqual([]);
  });

  describe('사용 횟수', () => {
    // 태그 문서에 닿을 수 있는 파일 — 새 파일이 걸리면, 태그 문서를 쓰는가 · 횟수를 건드리는가를 보고 한 줄 더한다
    const TAG_MODEL_USERS = [
      'src/migrations/alignTagColorsV2.js',     // 색을 새 팔레트로 맞춘다 (조건 갱신 — 색 칸만)
      'src/migrations/ensureWorldviewTag.js',   // 사용자마다 세계관 태그를 만든다
      JOBS,                                     // 세계관 태그를 이름으로 찾는다 (읽기)
      PROJECTS,                                 // 프로젝트 전용 태그를 만들고 지운다
      TAGS_ROUTE,                               // 내 태그 목록 · 만들기 · 이름과 색 고치기 · 지우기
      'src/services/backupCollections.js',      // 백업 대상 표
      'src/services/historyItems.js',           // populate 가 쓸 수 있게 모델을 올려 둔다
      'src/services/integrityService.js',       // 주인 없는 문서 찾기 표
      RUNS,
      TAG_HOME,                                 // 읽기 — 누구의 태그인가
      'src/utils/mediaSearchFilter.js',         // 내 태그를 이름으로 찾는다 (읽기)
      TAG_COUNTS,                               // 횟수
    ];
    const usesTagOrProject = (file) => /['"`][^'"`\n]*\/models\/(?:Tag|Project)(?:\.js)?['"`]/.test(read(file));

    test('태그 모델을 들이는 파일은 정해져 있다 — 모델은 제 이름(`Tag` · `Project`)에 담아 쓴다', () => {
      // 경로 글자를 본다 — 확장자를 붙였거나(`Tag.js`) 앞 경로가 달라도(`/app/src/models/Tag`) 걸리고, 경로를 표에 적어 두고 들이는 곳도 걸린다
      expect(filesWith(/['"`][^'"`\n]*\/models\/Tag(\.js)?['"`]/)).toEqual(TAG_MODEL_USERS);
      // 다른 이름에 담거나 담지 않고 쓰는 자리 — 올려 두기만 하는 둘뿐이다. 아래의 "모델에 부르는 것" 표는 제 이름에 담긴 모델만 본다
      expect(tableOf((code) => modelBindings(code, ['Tag', 'Project']))).toEqual({
        'src/services/historyItems.js': ["require('../models/Project');", "require('../models/Tag');"],
      });
      // 이름으로 꺼내 쓰는 길도 없다
      expect(tableOf((code) => modelLookups(code, ['Tag', 'Project']))).toEqual({});
      expect(modelBindings("const T = require('../models/Tag'); const { updateOne } = require('./models/Project.js'); require('../models/Tag').updateOne(a, b); const Tag = require('../models/Tag');", ['Tag', 'Project']))
        .toEqual(["T = require('../models/Tag')", "{ updateOne } = require('./models/Project.js')", "require('../models/Tag').updateOne"]);
      expect(modelLookups("mongoose.model('Tag').updateOne(a, b); mongoose .model (`Project`); connection.models.Tag; mongoose?.models['Project']; mongoose.model('Tag', tagSchema);", ['Tag', 'Project']))
        .toEqual(["mongoose.model('Tag')", 'mongoose .model (`Project`)', 'connection.models.Tag', "mongoose?.models['Project']"]);
    });

    // 태그 · 프로젝트 모델에 부르는 것 가운데 읽기가 아닌 것 전부. 고치는 호출은 인자까지 적는다 — 어느 칸을 고치는지가 줄에 드러난다:
    // 태그 문서를 조건으로 고치는 것은 색을 맞추는 이관 하나(색 칸만)와 횟수뿐이고, 프로젝트 문서를 조건으로 고치는 호출은 없다
    test('횟수를 바꾸는 코드는 한 파일에만 있다 — 태그 · 프로젝트 모델로 만들고 고치고 지우는 호출 전부', () => {
      expect(tableOf((code) => modelWrites(code, ['Tag', 'Project']))).toEqual(sorted({
        'src/migrations/alignTagColorsV2.js': ['Tag.updateMany({ color: from }, { $set: { color: to } })'],
        'src/migrations/ensureWorldviewTag.js': ['Tag.create(…)'],
        [PROJECTS]: [
          'new Tag(…)', 'new Project(…)',                                                    // 만들기 — 프로젝트 태그 · 프로젝트
          ...repeat(2, 'Tag.create(…)'), 'Project.create(…)',                                // 가져오기 — 프로젝트 태그 · 분류 태그 · 프로젝트
          'Tag.deleteOne({ _id: created.tag._id })', 'Project.deleteOne({ _id: created.project._id })',   // 가져오기가 실패하면 방금 만든 것을 거둔다
          'Tag.findByIdAndDelete(tagId)', 'Project.findByIdAndDelete(project._id)',          // 프로젝트 지우기
        ],
        [TAGS_ROUTE]: ['Tag.create(…)', 'new Tag(…)', 'Tag.findByIdAndDelete(req.params.id)'],
        [TAG_COUNTS]: [
          'Tag.updateMany({ _id: { $in: tagIds } }, { $inc: { usageCount: times } })',
          'Tag.updateMany({ _id: { $in: removed } }, { $inc: { usageCount: -1 } })',
          'Tag.updateOne({ _id: tagId }, { $inc: { usageCount: -count } })',
        ],
      }));
      // `$inc` 로 횟수 칸을 고치는 자리 — 받는 쪽의 이름 · 파일과 무관하게 전부 (모델 파일 · scripts 까지). 위의 표는 `Tag` 라는 이름에 부르는
      // 호출만 본다: 모델을 들이지 않는 파일이 다른 길(`collection('tags')` · 건네받은 모델)로 올리고 내리는 것은 여기서 걸린다
      const countIncs = (code) => slotEntries(code, ['$inc']).filter((entry) => flat(code, entry.value).includes('usageCount')).map((entry) => entry.row);
      expect(tableOf(countIncs)).toEqual({
        [TAG_COUNTS]: ['Tag.updateMany(…) ← $inc: { usageCount: -1 }', 'Tag.updateMany(…) ← $inc: { usageCount: times }', 'Tag.updateOne(…) ← $inc: { usageCount: -count }'],
      });
      expect(countIncs("await Model.updateOne(f, { $inc: { usageCount: 1 } }); await db.collection('tags').updateMany({}, { '$inc': { 'usageCount': -1 } }); await Model.updateOne(f, { $inc: { views: 1 } });"))
        .toEqual(['Model.updateOne(…) ← $inc: { usageCount: 1 }', "db.collection('tags').updateMany(…) ← $inc: { 'usageCount': -1 }"]);
      expect(modelWrites("await Tag.updateOne({ _id }, { $set: { userId: other } }); await Tag\n  .findOneAndUpdate(a, b); Tag?.bulkWrite(ops); const raw = Tag.collection; new Tag({ name }); await Tag.find({ userId }).lean(); Tag.findOne(a); Project.insertMany(list);", ['Tag', 'Project']))
        .toEqual(['Tag.updateOne({ _id }, { $set: { userId: other } })', 'Tag .findOneAndUpdate(a, b)', 'Tag?.bulkWrite(ops)', 'Tag.collection', 'new Tag(…)', 'Project.insertMany(list)']);
    });

    // 읽어 온 문서에 값을 통째로 얹거나(`Object.assign(tag, body)` · `tag.set(body)`) 조회에 이어 고치는(`Tag.find(…).updateMany(…)`) 호출은
    // 위의 표에 걸리지 않는다. 태그 · 프로젝트 모델을 들이는 파일에서 그런 이름의 호출이 나오는 자리를 전부 적는다
    test('태그 · 프로젝트 모델을 들이는 파일에서 문서에 값을 통째로 얹거나 조건으로 고치는 호출은 정해져 있다', () => {
      expect(tableOf(bulkWrites, usesTagOrProject)).toEqual(sorted({
        'src/migrations/alignTagColorsV2.js': ['Tag.updateMany(…)'],
        [BACKFILL]: ['ConversationJob.updateMany(…)', 'groups.set(…)'],       // 대화의 태그 칸 (위에서 고정) · 묶음 표(Map)
        [JOBS]: ['ImageGenerationJob.updateOne(…)'],                          // 작업의 메모
        [PROJECTS]: ['docIndexById.set(…)', 'tagCache.set(…)', 'wbIndexById.set(…)'],   // 가져오기의 표(Map) 셋
        'src/services/favorites.js': ['User.updateMany(…)', ...repeat(3, 'User.updateOne(…)')],   // 사용자 문서의 즐겨찾기 칸 — 넣기 · 빼기 · 지워진 것 거두기 (#1431)
        [TAG_COUNTS]: [...repeat(2, 'Tag.updateMany(…)'), 'Tag.updateOne(…)'],
      }));
      // 모델을 들이지 않는 파일까지 — 태그 · 프로젝트 문서를 담는 이름(`tag` · `project`)에 통째로 얹거나 그 문서를 조건으로 고치는 호출이 없다
      expect(tableOf((code) => docWrites(code, ['tag', 'project']))).toEqual({});
      expect(docWrites("Object.assign(tag, req.body); Object.assign(created.project, body); Object.assign(tag.meta, body); tag.set('color', c); tag .set(body); created.tag.overwrite(body); await project?.updateOne({ $set: body }); project.replaceOne(body); Object.assign(target, tag); map.set(key, tag); tag.save();", ['tag', 'project']))
        .toEqual(['Object.assign(tag, …)', 'Object.assign(created.project, …)', 'Object.assign(tag.meta, …)', 'tag.set(…)', 'tag .set(…)', 'created.tag.overwrite(…)', 'project?.updateOne(…)', 'project.replaceOne(…)']);
      expect(bulkWrites("Object.assign(tag, req.body); tag.set(req.body); project.overwrite(body); await tag.updateOne({ $set: body }); Tag.find(filter)\n  .updateMany(change); doc.$set({ userId }); res.set('X', '1'); map.set(key, value);"))
        .toEqual(['Object.assign(…)', 'tag.set(…)', 'project.overwrite(…)', 'tag.updateOne(…)', 'Tag.find(filter) .updateMany(…)', 'doc.$set(…)', 'map.set(…)']);
    });

    // 문서를 읽어 와 횟수 칸을 고치고 저장하는 꼴 (`doc.usageCount += 1` · `doc.usageCount = n` · `doc.usageCount++`).
    // 태그의 횟수는 이렇게 고치지 않는다 — 걸리는 자리는 각자 자기 문서의 횟수를 올리는 다른 모델의 메서드 둘뿐이다
    test('횟수 칸에 대입하는 코드는 정해져 있다 — 태그의 것은 없다', () => {
      const assigned = (code) => slotEntries(code, ['usageCount']).filter((entry) => entry.operator !== ':').map((entry) => entry.row);
      expect(tableOf(assigned)).toEqual({
        'src/models/PromptData.js': ['this.usageCount += 1'],   // 프롬프트 데이터를 쓴 횟수
        'src/models/Workboard.js': ['this.usageCount += 1'],    // 작업판을 쓴 횟수
      });
      expect(tableOf((code) => slotTouches(code, ['usageCount']))).toEqual({});
      expect(assigned('tag.usageCount = 0; tag.usageCount -= 1; const o = { usageCount: 1 };')).toEqual(['tag.usageCount = 0', 'tag.usageCount -= 1']);
      expect(slotTouches('tag.usageCount++; --tag.usageCount;', ['usageCount'])).toEqual(['증감: tag.usageCount++', '증감: --tag.usageCount']);
    });

    // 태그 모델 — 스키마에 하는 일은 정의와 색인뿐이다. 횟수 · 주인 · 표시를 고치는 메서드도, 저장에 끼어드는 훅도 없다
    test('태그 모델에는 메서드도 훅도 없다 — 스키마는 정의와 색인뿐이다', () => {
      const code = read(TAG_MODEL);
      const uses = holderUses(code, ['tagSchema']).map((row) => (row.startsWith('tagSchema: 받는다 ← new mongoose.Schema(') ? 'tagSchema: 받는다 ← new mongoose.Schema(…)' : row));
      expect(uses.sort()).toEqual(['tagSchema: 받는다 ← new mongoose.Schema(…)', ...repeat(2, 'tagSchema: .index(…)'), 'tagSchema: mongoose.model(…, 값)'].sort());
      expect(slotWrites(['userId', 'usageCount', 'isProjectTag'], { models: true })[TAG_MODEL]).toEqual([
        'new mongoose.Schema(…) ← isProjectTag: { type: Boolean, default: false }',
        'new mongoose.Schema(…) ← usageCount: { type: Number, default: 0 }',
        "new mongoose.Schema(…) ← userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true }",
        'tagSchema.index(…) ← usageCount: -1',
        ...repeat(2, 'tagSchema.index(…) ← userId: 1'),
      ].sort());
      expect(holderUses("tagSchema.methods.bump = function () { this.usageCount += 1; }; tagSchema.statics.own = fn; tagSchema.pre('save', fn); tagSchema.virtual('x');", ['tagSchema']))
        .toEqual(['tagSchema: .methods.bump ← 쓴다', 'tagSchema: .statics.own ← 쓴다', 'tagSchema: .pre(…)', 'tagSchema: .virtual(…)']);
    });

    // 태그 모델을 들이는 파일에서 객체에 횟수 칸을 적는 자리 전부 (만들 때 값을 넣는 꼴 · 조건 갱신 · 정렬)
    test('태그 모델을 들이는 파일에서 횟수 칸을 적는 자리는 정해져 있다 — 태그를 만드는 자리는 횟수를 적지 않는다', () => {
      const table = slotWrites(['usageCount']);
      expect(Object.fromEntries(TAG_MODEL_USERS.filter((file) => table[file]).map((file) => [file, table[file]]))).toEqual(sorted({
        [PROJECTS]: [
          'Workboard.create(…) ← usageCount: 0',                // 작업판 가져오기 — 작업판의 횟수
        ],
        [TAGS_ROUTE]: [
          'Tag.find(filter) .sort(…) ← usageCount: -1',         // 정렬 조건
          'Tag.find({ userId: req.user._id }) .sort(…) ← usageCount: -1',
        ],
        [TAG_COUNTS]: [
          'Tag.updateMany(…) ← usageCount: -1',                 // 횟수 — 이 파일의 일
          'Tag.updateMany(…) ← usageCount: times',
          'Tag.updateOne(…) ← usageCount: -count',
        ],
      }));
    });

    // 횟수 함수를 부르는 자리 전부 — 호출을 통째로 적는다
    test('올릴 때는 풀려 나온 값만 넘기고, 내릴 때는 문서에 달려 있던 태그만 넘긴다', () => {
      const table = tableOf((code) => callsNamed(code, ['incrementTagCounts', 'applyTagCountChange', 'decrementTagCounts']));
      expect(table).toEqual(sorted({
        [IMAGES]: [
          ...repeat(3, 'incrementTagCounts(parsedTags)'),                         // 업로드 셋 — 풀려 나온 값
          ...repeat(4, 'applyTagCountChange(change)'),                            // 태그 고치기 넷 — 푸는 곳이 돌려준 변화
          'applyTagCountChange({ removed: audio.tags || [] })',                   // 단건 삭제 넷 — 그 문서에 달려 있던 태그
          ...repeat(2, 'applyTagCountChange({ removed: image.tags || [] })'),
          'applyTagCountChange({ removed: video.tags || [] })',
          'decrementTagCounts(docs)',                                             // 일괄 삭제 — 지운 문서들에 달려 있던 태그
        ],
        [PROMPT_DATA]: [
          'incrementTagCounts(newTags)', 'applyTagCountChange(change)', 'applyTagCountChange({ removed: promptData.tags || [] })',
        ],
        'src/services/jobDeletionService.js': [
          'decrementTagCounts(docs .filter((d) => !survivors.has(String(d._id))) .map((d) => ({ tags: [...new Set((d.tags || []).map(String))] })))',
        ],
        [QUEUE]: ['incrementTagCounts(mediaTags, savedItems.length)'],            // 워커 — 저장한 결과물 수만큼
        [TAG_COUNTS]: ['incrementTagCounts(added)'],                              // 변화를 받는 함수 안 — 새로 단 것
      }));
      // 올리는 호출에 넘기는 것은 그 파일의 풀려 나온 값을 담은 변수뿐이다
      for (const [file, rows] of Object.entries(table)) {
        if (file === TAG_COUNTS) continue;
        for (const row of rows) {
          const raised = /^incrementTagCounts\((\w+)[,)]/.exec(row);
          const changed = /^applyTagCountChange\((\w+)\)$/.exec(row);
          const fine = row.startsWith('incrementTagCounts(') ? Boolean(raised) && (LIST_HOLDERS[file] || []).includes(raised[1])
            : changed ? (CHANGE_HOLDERS[file] || []).includes(changed[1])
              : /^applyTagCountChange\(\{ removed: \w+\.tags \|\| \[\] \}\)$/.test(row) || row.startsWith('decrementTagCounts(');
          expect(`${file} — ${row} → ${fine ? '맞다' : '다른 값'}`).toBe(`${file} — ${row} → 맞다`);
        }
      }
    });
  });

  // "읽을 수 있는 프로젝트의 태그"의 전제 — 프로젝트의 태그 칸은 서버가 방금 만든 태그로만 채운다
  describe('프로젝트의 태그 칸은 요청 값으로 쓰이지 않는다', () => {
    test('태그 칸에 값을 넣는 자리는 둘이다 — 만들기와 가져오기, 둘 다 방금 만든 내 태그', () => {
      expect(slotWrites(['tagId'])).toEqual(sorted({
        [BACKFILL]: [
          'groups.set(…) ← tagId: tagId',                       // 묶음 표 — 프로젝트에서 읽은 태그를 들고 있다 (프로젝트에 쓰지 않는다)
        ],
        [PROJECTS]: [
          'Project.create(…) ← tagId: created.tag._id',         // 가져오기 — 방금 만든 태그
          'Project.findOne(…) ← tagId: req.params.tagId',       // 조회 조건
          'new Project(…) ← tagId: tag._id',                    // 만들기 — 방금 만든 태그
        ],
        [TEXTS]: [
          'Project.find(…) ← tagId: { $in: tagList }',          // 조회 조건
        ],
        [TAG_HOME]: [
          'Project.find(…) ← tagId: { $in: others }',           // 조회 조건
        ],
      }));
    });

    // 푸는 곳은 "문서 주인의 태그"를 프로젝트를 보지 않고 받는다. 프로젝트의 태그가 프로젝트를 만든 사람의 것이 아니면 그 둘이 갈린다 —
    // 태그를 만드는 자리마다 주인은 만드는 사람 자신이고, 프로젝트 태그 표시는 프로젝트를 만드는 두 자리에서만 붙는다
    test('태그는 만드는 사람의 것으로 만들고, 프로젝트의 태그와 프로젝트는 같은 사람의 것이다', () => {
      const made = tableOf((code) => slotRows(code, ['userId', 'isProjectTag']).filter((row) => /^(?:new Tag|Tag\.create|new Project|Project\.create)\(…\) ← /.test(row)));
      expect(made).toEqual(sorted({
        'src/migrations/ensureWorldviewTag.js': [
          'Tag.create(…) ← userId: user._id',                  // 사용자마다 세계관 태그 — 그 사용자의 것
        ],
        [PROJECTS]: [
          'Project.create(…) ← userId: req.user._id',          // 가져오기 — 프로젝트
          'Tag.create(…) ← isProjectTag: true',                // 가져오기 — 프로젝트 태그
          ...repeat(2, 'Tag.create(…) ← userId: req.user._id'),   // 가져오기 — 프로젝트 태그 · 분류 태그 (둘 다 가져오는 사람의 것)
          'new Project(…) ← userId: req.user._id',             // 만들기 — 프로젝트
          'new Tag(…) ← isProjectTag: true',                   // 만들기 — 프로젝트 태그
          'new Tag(…) ← userId: req.user._id',
        ],
        [TAGS_ROUTE]: [
          'Tag.create(…) ← userId: userId',                    // 기본 태그를 이름으로 찾거나 만든다 — 부른 사람의 것
          'new Tag(…) ← userId: req.user._id',                 // 내 태그 만들기
        ],
      }));
      // 만드는 호출마다 주인을 적는다 — 만드는 호출의 수와 주인을 적은 줄의 수가 같다 (만드는 호출 전부는 "횟수" 쪽의 표가 고정한다)
      const writes = tableOf((code) => modelWrites(code, ['Tag', 'Project']));
      for (const model of ['Tag', 'Project']) {
        const creates = Object.fromEntries(Object.entries(writes).map(([file, rows]) => [file, rows.filter((row) => row === `new ${model}(…)` || row === `${model}.create(…)`).length]).filter(([, n]) => n > 0));
        const owners = Object.fromEntries(Object.entries(made).map(([file, rows]) => [file, rows.filter((row) => new RegExp(`^(?:new ${model}|${model}\\.create)\\(…\\) ← userId: `).test(row)).length]).filter(([, n]) => n > 0));
        expect([model, owners]).toEqual([model, creates]);
      }
    });

    test('태그의 주인 · 프로젝트 태그 표시는 만든 뒤에 바꾸지 않는다', () => {
      // 프로젝트 태그 표시가 나오는 자리 전부 — 프로젝트를 만드는 두 자리와 스키마 정의
      expect(tableOf((code) => slotRows(code, ['isProjectTag']))).toEqual({
        [TAG_MODEL]: ['new mongoose.Schema(…) ← isProjectTag: { type: Boolean, default: false }'],
        [PROJECTS]: ['Tag.create(…) ← isProjectTag: true', 'new Tag(…) ← isProjectTag: true'],
      });
      // 주인 칸에 대입하는 자리 전부 — 조회 조건을 만드는 셋뿐이다. 읽어 온 문서의 주인을 바꾸는 대입이 없다
      expect(tableOf((code) => slotEntries(code, ['userId']).filter((entry) => entry.operator !== ':').map((entry) => entry.row))).toEqual({
        'src/routes/admin.js': ['filter.userId = userId'],
        [TEXTS]: ['filter.userId = { $in: [req.user._id, ...ownerIds] }'],
        'src/services/historyList.js': ['filter.userId = new mongoose.Types.ObjectId(String(userId))'],
      });
      // 대입이 아닌 꼴(풀어 넣는 대입 · delete · 증감)로 주인 · 표시 · 프로젝트의 태그 칸을 바꾸는 코드도 없다.
      // 조건으로 고치는 호출 · 통째로 얹는 호출 · 글자로 이름을 넘기는 꼴은 위에서 고정했다
      expect(tableOf((code) => slotTouches(code, ['userId', 'isProjectTag', 'tagId']).filter((row) => !row.startsWith('목록 안: ')))).toEqual({});
      expect(slotTouches('[tag.userId] = [other]; delete project.tagId; ({ flag: tag.isProjectTag } = body); tag.userId.toString();', ['userId', 'isProjectTag', 'tagId']))
        .toEqual(['풀어 넣는 대입: [tag.userId]', 'delete: delete project.tagId', '풀어 넣는 대입: flag: tag.isProjectTag', '목록 안: tag.userId.toString']);
    });
  });
});
