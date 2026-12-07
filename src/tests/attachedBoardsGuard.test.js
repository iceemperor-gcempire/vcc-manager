/**
 * 다른 문서에 붙여 싣는 작업판 — 소스에 적힌 자리 (#1437)
 *
 * 다른 문서(작업 · 대화 · 저장한 글 · 파이프라인 · 실행 기록)에 적힌 작업판은 조회에서 붙여 읽지(populate) 않고, 응답을 싣는
 * 줄에서 `attachBoards` 로 붙인다 (src/services/attachedBoards.js — 요청한 사용자의 적기 판정). 조회에서 붙여 읽은 판은
 * 판정을 지나지 않는다. 여기서 소스를 읽어 고정하는 것:
 *   1. 작업판을 가리키는 칸 — 스키마에서 읽는다. 새 칸이 생기면 응답에 어떻게 싣는지 정해야 지난다
 *   2. 그 칸을 붙여 읽는 자리 — 관리자 전용 라우트와 채팅 탭의 파일뿐이다
 *   3. `attachBoards` 를 부르는 자리 — 응답을 싣는 줄에서, 처리기가 받은 요청의 사용자(`req.user`)로, 꼴과 경로를 글로 적어
 *   4. 붙여 읽는 경로는 글로 적는다 — 읽지 못하는 자리는 표에 사유와 함께
 *   5. 서버 · 사용자 · 가이드 · 그룹을 붙여 읽을 때는 고른 칸을 적는다 — 통째로 붙이는 자리와, 관리자 전용이 아닌 자리에서
 *      사용자 문서를 붙이는 자리는 표에 사유와 함께
 *   6. 작업을 붙여 읽는 자리 — lean 으로 읽으며 통째로 붙이지 않는다 (작업 스키마의 응답으로 나갈 꼴을 지나지 않는다)
 *
 * **못 보는 것.**
 *   - 실행해 보지 않는다 — 무엇이 실리는지는 attachedBoards.test.js · attachedBoardsRoutes.test.js · attachedBoardsRecords.test.js 가
 *     응답 본문으로 본다
 *   - `populate` 라는 이름으로 부른 호출과, 그 이름의 칸으로 넘겨 준 목록(`populate: [['칸', '고른 칸']]`)만 읽는다. 계산한 이름으로
 *     부른 것, 다른 이름의 칸 · 자리 인자로 넘긴 목록, 스키마에 걸어 둔 자동 붙이기(autopopulate · 가상 칸)는 보지 않는다 —
 *     이 저장소에는 그런 것이 없다
 *   - lean 인지는 그 호출이 놓인 한 식 안에서만 본다. 조회를 변수에 담았다가 뒤에서 lean 을 부른 것, 넘겨받은 목록을 거는 쪽이
 *     lean 으로 읽는 것은 lean 으로 적히지 않는다 (지금 목록을 받는 쪽 — 내 콘텐츠 목록 — 은 문서로 읽는다)
 *   - 경로가 어느 모델의 칸인지는 이름으로 가린다 (같은 이름의 칸이 여러 모델에 있다) — 어느 스키마에도 없는 이름이면 깨진다
 *   - 프로젝트 · 파이프라인 · 태그 · 결과물을 붙여 읽는 자리는 이 검사의 범위가 아니다
 *   - 집계 조회(`aggregate`)가 다른 모음을 붙이는 단계(`$lookup` 등)는 읽지 못한다 — 소스에 그런 단계가 없다는 것만 고정한다
 *   - 기록에 저장해 둔 글(대화가 그때 모델에 보낸 글 · 작업이 실제로 보낸 워크플로)은 붙여 읽는 것이 아니다 — 이 검사가 보지 않고,
 *     attachedBoardsRecords.test.js 가 무엇이 실리는지 적어 둔다
 *
 * **채팅 탭의 파일**(CHAT_FILES)은 다른 작업 줄기에서 고치는 중이다. 줄을 고정하지 않고 그런 자리가 있는 파일만 적는다.
 *
 * 여기는 **새 자리가 생겼을 때 알리는 곳**이다. 깨지면 표에 한 줄 더하기 전에 **그 판이 판정을 지나 실리는지**부터 본다 —
 * 일반 사용자에게 닿는 응답이면 표가 아니라 코드를 고친다 (조회에서 붙이지 않고 `attachBoards` 로).
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const traverse = require('@babel/traverse').default;
const { ROOT } = require('../../scripts/log-call-rule');
const {
  rel, sourceFiles, read, CHAT_FILES, ast, flat, literal, isMember, isCall, memberName, routeAround, routeName, isAdminRoute,
  importProblems, importedUses,
} = require('./setup/sourceScan');
const { ATTACH_KINDS } = require('../services/attachedBoards');

const HOME = 'src/services/attachedBoards.js';
const HOME_MODULE = /(^|\/)attachedBoards(\.js)?$/;
const files = sourceFiles();

// ── 스키마 ── 모델을 전부 올려, 다른 문서를 가리키는 칸을 읽는다
for (const name of fs.readdirSync(path.join(ROOT, 'src/models'))) {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  if (name.endsWith('.js')) require(path.join(ROOT, 'src/models', name));
}
function refPathsOf(schema, prefix = '') {
  const rows = [];
  schema.eachPath((name, type) => {
    const at = prefix ? `${prefix}.${name}` : name;
    if (type.$isMongooseDocumentArray || type.$isSingleNested) { rows.push(...refPathsOf(type.schema, at)); return; }
    const inner = type.$isMongooseArray ? (type.embeddedSchemaType || type.caster) : type;
    const options = (inner && inner.options) || {};
    if (options.ref !== undefined) rows.push({ path: at, ref: typeof options.ref === 'string' ? options.ref : '(계산한 모델)' });
    else if (options.refPath !== undefined) rows.push({ path: at, ref: '(계산한 모델)' });
  });
  return rows;
}
// 칸 이름 → 그 이름의 칸이 가리키는 모델들 (어느 스키마의 칸인지는 가리지 않는다)
const REFS = new Map();
const BOARD_REFS = {};
for (const name of mongoose.modelNames().sort()) {
  for (const { path: at, ref } of refPathsOf(mongoose.model(name).schema)) {
    if (!REFS.has(at)) REFS.set(at, new Set());
    REFS.get(at).add(ref);
    if (ref === 'Workboard') (BOARD_REFS[name] = BOARD_REFS[name] || []).push(at);
  }
}
const BOARD_PATHS = [...new Set(Object.values(BOARD_REFS).flat())];
const pointsTo = (at, model) => REFS.has(at) && REFS.get(at).has(model);

// ── 수집기 ──
const shown = (code, node) => (node === undefined || node === null ? null : (literal(node) !== null ? `'${literal(node)}'` : flat(code, node)));
const keyOf = (prop) => (prop.type !== 'ObjectProperty' || prop.computed ? null : prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key));

/**
 * 붙여 읽기 호출의 인자를 읽는다 — `populate('칸', '고른 칸')` · `populate('칸 칸')` · `populate({ path, select, populate })` · 그 목록.
 * 안쪽 붙이기(`populate:` 선택지)는 붙은 문서에서 다시 붙이는 것이라 따로 한 줄이 된다 (`바깥 › 안`).
 * 읽지 못하면 `{ unreadable }` 로 돌려준다.
 */
function specsOf(code, first, second, outer = '') {
  const named = (at) => (outer ? `${outer} › ${at}` : at);
  if (!first) return [{ unreadable: '(인자 없음)' }];
  if (literal(first) !== null) {
    return literal(first).split(/\s+/).filter(Boolean).map((at) => ({ path: at, label: named(at), select: shown(code, second) }));
  }
  if (first.type === 'ArrayExpression') return first.elements.flatMap((element) => specsOf(code, element, undefined, outer));
  if (first.type === 'ObjectExpression') {
    const props = new Map();
    for (const prop of first.properties) {
      if (keyOf(prop) === null) return [{ unreadable: flat(code, first) }];
      props.set(keyOf(prop), prop.value);
    }
    const at = props.has('path') ? literal(props.get('path')) : null;
    if (at === null) return [{ unreadable: flat(code, first) }];
    const own = { path: at, label: named(at), select: shown(code, props.get('select')) };
    return [own, ...(props.has('populate') ? specsOf(code, props.get('populate'), undefined, named(at)) : [])];
  }
  return [{ unreadable: flat(code, first) }];
}

// 이 호출이 놓인 한 식(이어 쓴 조회)에 적힌 이름들
function chainNames(at) {
  let top = at;
  while (top.parentPath && ((isMember(top.parent) && top.parent.object === top.node) || (isCall(top.parent) && top.parent.callee === top.node))) top = top.parentPath;
  const names = [];
  for (let walk = top.node; isCall(walk) || isMember(walk);) {
    if (isMember(walk)) { names.push(memberName(walk)); walk = walk.object; } else walk = walk.callee;
  }
  return names;
}

/**
 * 한 파일의 붙여 읽기 — 호출(`….populate(…)`)과, 목록으로 넘겨 주는 경로(`populate: [['칸', '고른 칸'], …]`).
 * @returns {Array<{ route, admin, lean, path?, label?, select?, unreadable? }>}
 */
function populates(code, fromRel) {
  const rows = [];
  if (!code.includes('populate')) return rows;
  traverse(ast(code), {
    enter(at) {
      const { node } = at;
      let specs = null;
      let lean = false;
      if (isCall(node) && isMember(node.callee) && memberName(node.callee) === 'populate') {
        const [first, second] = node.arguments;
        specs = first && first.type === 'SpreadElement' ? [{ unreadable: `populate(${flat(code, first)})` }] : specsOf(code, first, second);
        lean = chainNames(at).includes('lean');
      } else if (node.type === 'ObjectProperty' && at.parentPath.isObjectExpression() && keyOf(node) === 'populate'
        && !at.findParent((up) => isCall(up.node) && isMember(up.node.callee) && memberName(up.node.callee) === 'populate')) {
        // 목록으로 넘겨 주는 경로(`populate: [['칸', '고른 칸'], …]`) — 받는 쪽이 `populate(...args)` 로 건다.
        // 목록의 목록을 글로 적은 것만 읽는다. 변수 · 펼친 값으로 넘기면 읽지 못한 자리로 적는다
        // (붙여 읽기 호출 안의 `populate:` 는 안쪽 붙이기다 — 그 호출을 읽을 때 같이 읽는다)
        const listed = node.value.type === 'ArrayExpression' && node.value.elements.every((element) => element && element.type === 'ArrayExpression');
        specs = !listed ? [{ unreadable: `populate: ${flat(code, node.value)}` }] : node.value.elements.flatMap((element) => {
          const [first, second] = element.elements;
          return !first || first.type === 'SpreadElement' ? [{ unreadable: `populate: ${flat(code, element)}` }] : specsOf(code, first, second);
        });
      }
      if (!specs) return;
      const route = routeAround(at);
      for (const spec of specs) rows.push({ ...spec, route: routeName(route), admin: isAdminRoute(route, fromRel), lean });
    },
  });
  return rows;
}
const line = (row) => (row.unreadable !== undefined
  ? `${row.route} — ${row.unreadable}`
  : `${row.route} — ${row.label} ${row.select === null ? '통째로' : row.select}${row.lean ? ' (lean)' : ''}`);

/** 소스 전체에서, 고른 줄만 — 파일마다. 채팅 탭의 파일은 줄을 적지 않고 파일 이름만 모은다 */
function tableOf(pick) {
  const ours = {};
  const chat = [];
  const loose = [];
  for (const file of files) {
    const name = rel(file);
    const rows = populates(read(file), name).filter((row) => pick(row, name));
    if (rows.length === 0) continue;
    if (CHAT_FILES.includes(name)) { chat.push(name); continue; }
    ours[name] = rows.map(line);
    loose.push(...rows.filter((row) => !row.admin).map((row) => `${name}: ${line(row)}`));
  }
  return { ours, chat, loose };
}

/**
 * 한 파일에서, 붙이는 파일(attachedBoards.js)에서 가져온 이름이 나오는 자리.
 * 그 파일은 맨 위에서 이름 그대로 풀어 가져온다 (`const { attachBoards } = require(…)`) — 다른 꼴이면 문제로 적는다.
 * @returns {{ rows: string[], problems: string[] }} problems 는 규칙에서 벗어난 자리
 */
function attachCalls(code, fromRel) {
  if (!code.includes('attachedBoards')) return { rows: [], problems: [] };
  const problems = [];
  const found = importedUses(code, fromRel, HOME, (name, call, source, at) => {
    // 부르지 않고 값으로 넘기거나 다른 이름에 옮겨 담으면 부르는 자리를 따라갈 수 없다
    if (name !== 'attachBoards' || call === null) return null;
    const text = flat(source, call);
    const route = routeAround(at);
    if (!route) { problems.push(`${text} — 라우트의 처리기 밖이다`); return `(라우트 밖) — ${text}`; }
    const [who, docs, kind, paths] = call.arguments;
    const sameBinding = (scope, name2, param) => param && param.type === 'Identifier' && name2 === param.name
      && scope.getBinding(name2) === route.handler.scope.getBinding(param.name);
    // 첫 자리 — 처리기가 받은 요청의 사용자 그대로
    const isRequestUser = who && isMember(who) && !who.computed && who.object.type === 'Identifier' && memberName(who) === 'user'
      && sameBinding(at.scope, who.object.name, route.handler.node.params[0]);
    if (!isRequestUser) problems.push(`${text} — 첫 자리가 처리기가 받은 요청의 사용자(req.user)가 아니다`);
    // 꼴 · 경로 — 글로 적는다
    const kindText = kind ? literal(kind) : null;
    if (!ATTACH_KINDS.includes(kindText)) problems.push(`${text} — 꼴을 글로 적지 않았다`);
    const pathTexts = paths && paths.type === 'ArrayExpression' ? paths.elements.map((element) => (element ? literal(element) : null)) : [null];
    if (pathTexts.length === 0 || pathTexts.includes(null)) problems.push(`${text} — 경로를 글의 목록으로 적지 않았다`);
    // 경로는 작업판을 가리키는 칸이다 (감싼 값 안의 칸이면 그 칸으로 끝난다)
    for (const given of pathTexts.filter(Boolean)) {
      if (!BOARD_PATHS.some((known) => given === known || given.endsWith(`.${known}`))) problems.push(`${text} — '${given}' 는 작업판을 가리키는 칸이 아니다`);
    }
    // 응답을 싣는 줄에서 부른다 — 함수 경계를 넘기 전에 그 처리기의 res.json(…) 에 닿는다
    const sink = at.findParent((up) => up.isFunction() || (isCall(up.node) && isMember(up.node.callee) && memberName(up.node.callee) === 'json'));
    const inJson = sink && isCall(sink.node) && sink.node.callee.object.type === 'Identifier'
      && sameBinding(sink.scope, sink.node.callee.object.name, route.handler.node.params[1]);
    if (!inJson) problems.push(`${text} — 응답을 싣는 줄(res.json) 안이 아니다`);
    return `${routeName(route)}${isAdminRoute(route, fromRel) ? ' (관리자 전용)' : ''} — ${kindText} [${pathTexts.join(', ')}] ← ${docs ? flat(source, docs) : ''}`;
  });
  return { rows: found.rows, problems: [...importProblems(code, HOME_MODULE), ...found.problems, ...problems] };
}

// ── 수집기 자체 ──
describe('수집기', () => {
  const head = "const { requireAuth, requireAdmin } = require('../middleware/auth');\nconst { attachBoards } = require('../services/attachedBoards');\n";
  const inRoute = (body, guard = 'requireAuth') => `${head}router.get('/x', ${guard}, async (req, res) => { ${body} });`;
  const SAMPLE = 'src/routes/sample.js';
  const lines = (code) => populates(code, SAMPLE).map(line);

  test('붙여 읽기 — 글 · 객체 · 목록 · 안쪽 붙이기 · 넘겨 주는 목록을 읽는다', () => {
    expect(lines(inRoute("await Job.find({}).populate('workboardId', 'name').populate('tags');"))).toEqual([
      "get /x — tags 통째로", "get /x — workboardId 'name'",
    ]);
    expect(lines(inRoute("await Job.find({}).populate('workboardId userId', FIELDS).lean();"))).toEqual([
      'get /x — workboardId FIELDS (lean)', 'get /x — userId FIELDS (lean)',
    ]);
    expect(lines(inRoute("await Run.findOne({}).populate({ path: 'steps.imageGenerationJobId', select: 'status', populate: [{ path: 'resultImages', select: 'url' }] }).lean();"))).toEqual([
      "get /x — steps.imageGenerationJobId 'status' (lean)", "get /x — steps.imageGenerationJobId › resultImages 'url' (lean)",
    ]);
    expect(lines(inRoute("await doc.populate([{ path: 'serverId' }, 'createdBy']);"))).toEqual(['get /x — serverId 통째로', 'get /x — createdBy 통째로']);
    expect(lines(inRoute("await list(Model, { populate: [['jobId', 'createdAt'], ['tags']] });"))).toEqual(["get /x — jobId 'createdAt'", 'get /x — tags 통째로']);
    // 띄어쓰기 · 줄바꿈 · `?.` 와 무관하다
    expect(lines(inRoute("await Job.find({})\n  ?.populate ( 'workboardId' ,\n 'name' );"))).toEqual(["get /x — workboardId 'name'"]);
  });

  test('붙여 읽기 — 읽지 못하는 꼴은 그렇다고 적는다', () => {
    expect(lines(inRoute('await Job.find({}).populate(paths);'))).toEqual(['get /x — paths']);
    expect(lines(inRoute('await Job.find({}).populate(...args);'))).toEqual(['get /x — populate(...args)']);
    expect(lines(inRoute("await Job.find({}).populate({ path: name, select: 'a' });"))).toEqual(["get /x — { path: name, select: 'a' }"]);
    expect(lines(inRoute("await Job.find({}).populate({ ...options, path: 'tags' });"))).toEqual(["get /x — { ...options, path: 'tags' }"]);
    // 넘겨 주는 목록 — 목록의 목록을 글로 적은 것만 읽는다
    expect(lines(inRoute('await list(Model, { populate: wanted });'))).toEqual(['get /x — populate: wanted']);
    expect(lines(inRoute('await list(Model, { populate });'))).toEqual(['get /x — populate: populate']);
    expect(lines(inRoute("await list(Model, { populate: [['tags'], ...more] });"))).toEqual(["get /x — populate: [['tags'], ...more]"]);
    expect(lines(inRoute("await list(Model, { populate: ['tags'] });"))).toEqual(["get /x — populate: ['tags']"]);
    expect(lines(inRoute("await list(Model, { populate: [[name, 'a'], [], [...more]] });"))).toEqual(['get /x — name', 'get /x — populate: []', 'get /x — populate: [...more]']);
    expect(lines(inRoute('await list(Model, { populate: [] });'))).toEqual([]);
    // 받는 쪽의 기본값(`{ populate = [] }`)은 넘겨 주는 자리가 아니다
    expect(lines('async function list(Model, { populate = [] }) { return Model.find({}); }')).toEqual([]);
  });

  test('붙여 읽기 — 관리자 전용 라우트와 라우트 밖을 가린다', () => {
    expect(populates(inRoute("await Job.find({}).populate('workboardId');", 'requireAdmin'), SAMPLE)).toMatchObject([{ admin: true, route: 'get /x' }]);
    expect(populates(inRoute("await Job.find({}).populate('workboardId');"), SAMPLE)).toMatchObject([{ admin: false }]);
    expect(populates("function listed(query) { return query.populate('workboardId', 'name'); }", SAMPLE)).toMatchObject([{ admin: false, route: '(라우트 밖)' }]);
    // 이름만 requireAdmin 인 다른 함수를 건 라우트는 관리자 전용이 아니다
    const fake = "const requireAdmin = (req, res, next) => next();\nrouter.get('/x', requireAdmin, async (req, res) => { await Job.find({}).populate('workboardId'); });";
    expect(populates(fake, SAMPLE)).toMatchObject([{ admin: false }]);
  });

  test('attachBoards — 응답을 싣는 줄에서, 요청의 사용자로, 꼴과 경로를 글로 적은 호출', () => {
    const good = inRoute("const jobs = await Job.find({}); res.json({ jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']) });");
    expect(attachCalls(good, SAMPLE)).toEqual({ rows: ["get /x — label [workboardId] ← jobs"], problems: [] });
    const wrapped = inRoute("res.json({ data: { ...data, items: await attachBoards(req.user, data.items, 'label', ['item.workboardId']) } });");
    expect(attachCalls(wrapped, SAMPLE).problems).toEqual([]);
    const steps = inRoute("res.json({ pipelines: await attachBoards(req.user, found, 'step', ['steps.workboardId', 'steps.promptEnhance.workboardId']) });");
    expect(attachCalls(steps, SAMPLE).problems).toEqual([]);
  });

  test('attachBoards — 규칙에서 벗어난 호출을 짚는다', () => {
    const tail = (problems) => problems.map((text) => text.split(' — ').pop());
    const problemsOf = (body) => tail(attachCalls(inRoute(body), SAMPLE).problems);
    expect(problemsOf("res.json({ jobs: await attachBoards(owner, jobs, 'label', ['workboardId']) });")).toEqual(['첫 자리가 처리기가 받은 요청의 사용자(req.user)가 아니다']);
    expect(problemsOf("const who = req.user; res.json({ jobs: await attachBoards(who, jobs, 'label', ['workboardId']) });")).toEqual(['첫 자리가 처리기가 받은 요청의 사용자(req.user)가 아니다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.owner, jobs, 'label', ['workboardId']) });")).toEqual(['첫 자리가 처리기가 받은 요청의 사용자(req.user)가 아니다']);
    // 이름만 req 인 다른 값
    expect(problemsOf("const list = async (req) => res.json({ jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']) }); await list(other);"))
      .toEqual(['첫 자리가 처리기가 받은 요청의 사용자(req.user)가 아니다']);
    // 이름만 res 인 다른 값
    expect(problemsOf("const send = async (res) => res.json({ jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']) }); await send(other);"))
      .toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, kind, ['workboardId']) });")).toEqual(['꼴을 글로 적지 않았다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, 'whole', ['workboardId']) });")).toEqual(['꼴을 글로 적지 않았다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, 'label', paths) });")).toEqual(['경로를 글의 목록으로 적지 않았다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, 'label', []) });")).toEqual(['경로를 글의 목록으로 적지 않았다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, 'label', ['workboardId', name]) });")).toEqual(['경로를 글의 목록으로 적지 않았다']);
    expect(problemsOf("res.json({ jobs: await attachBoards(req.user, jobs, 'label', ['userId']) });")).toEqual(["'userId' 는 작업판을 가리키는 칸이 아니다"]);
    expect(problemsOf("const jobs = await attachBoards(req.user, found, 'label', ['workboardId']); res.json({ jobs });")).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf("const shownJobs = async (list) => attachBoards(req.user, list, 'label', ['workboardId']); res.json({ jobs: await shownJobs(found) });")).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    // 다른 값의 json(…) 은 응답을 싣는 줄이 아니다
    expect(problemsOf("out.json({ jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']) });")).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    // 다른 이름에 옮겨 담거나 값으로 넘기면 부르는 자리를 따라갈 수 없다
    expect(problemsOf("const attach = attachBoards; res.json({ jobs: await attach(req.user, jobs, 'label', ['workboardId']) });")).toEqual(['부르지 않고 쓴다: attach = attachBoards']);
    expect(problemsOf("res.json({ jobs: await each(jobs, attachBoards) });")).toEqual(['부르지 않고 쓴다: each(jobs, attachBoards)']);
    // 라우트 밖
    expect(tail(attachCalls(`${head}async function shownJobs(user, jobs) { return attachBoards(user, jobs, 'label', ['workboardId']); }`, SAMPLE).problems)).toEqual(['라우트의 처리기 밖이다']);
  });

  test('attachBoards — 이름 그대로 풀어 가져온 것만 알아본다', () => {
    const call = "router.get('/x', async (req, res) => { res.json(await attachBoards(req.user, a, 'label', ['workboardId'])); });";
    // 통째로 담거나 이름을 바꿔 담으면 문제로 적는다
    for (const bad of [
      "const attached = require('../services/attachedBoards');",
      "const { attachBoards: attach } = require('../services/attachedBoards');",
      "let { attachBoards } = require('../services/attachedBoards');",
      "const attach = require('../services/attachedBoards').attachBoards;",
      "function f() { const { attachBoards } = require('../services/attachedBoards'); return attachBoards; }",
    ]) expect([bad, attachCalls(bad, SAMPLE).problems.filter((text) => text.startsWith('가져오는 꼴')).length]).toEqual([bad, 1]);
    expect(attachCalls(`const { attachBoards } = require('../services/attachedBoards');\n${call}`, SAMPLE)).toEqual({ rows: ['get /x — label [workboardId] ← a'], problems: [] });
    // 다른 파일의 같은 이름은 이 검사의 일이 아니다
    expect(attachCalls(`const { attachBoards } = require('./attachedBoards');\n${call}`, SAMPLE)).toEqual({ rows: [], problems: [] });
    // 꼴의 이름 목록을 소스가 가져다 쓰면 문제로 적는다 (부르는 자리에는 글로 적는다)
    expect(attachCalls("const { ATTACH_KINDS } = require('../services/attachedBoards');\nconst kinds = ATTACH_KINDS;", SAMPLE).problems).toEqual(['부르지 않고 쓴다: kinds = ATTACH_KINDS']);
  });
});

describe('작업판을 가리키는 칸', () => {
  test('스키마마다 정해져 있다 — 새 칸이 생기면 응답에 어떻게 싣는지 정한다', () => {
    // 칸이 생기면: 그 문서를 싣는 응답이 그 칸의 판을 싣는가 — 싣는다면 조회에서 붙이지 않고 attachBoards 로 붙인다
    expect(BOARD_REFS).toEqual({
      // 대화 · 채팅 — 대화 목록과 한 건, 프로젝트의 대화 목록, 통합 히스토리가 attachBoards 로 붙인다.
      // 프롬프트를 받을 판(targetWorkboardId)은 식별자인 채로 싣는다
      ConversationJob: ['workboardId', 'targetWorkboardId'],
      // 저장한 글 — 목록과 한 건이 attachBoards 로 붙인다
      GeneratedText: ['workboardId'],
      // 작업 — 작업 목록과 한 건, 프로젝트의 작업 목록, 통합 히스토리가 attachBoards 로 붙인다
      ImageGenerationJob: ['workboardId'],
      // 판의 LoRA 목록 캐시 — 응답에 문서를 싣지 않는다
      LoraCache: ['workboardId'],
      // 파이프라인 정의 — 목록과 한 건이 attachBoards 로 붙인다 (단계의 판 · 프롬프트를 늘려 쓰는 판)
      Pipeline: ['steps.workboardId', 'steps.promptEnhance.workboardId'],
      // 파이프라인 실행 — 목록과 한 건이 attachBoards 로 붙인다
      PipelineRun: ['steps.workboardId'],
      // 프로젝트에 건 판 — 판정 파일로 읽어 카드 꼴로 싣는다 (routes/projects.js)
      Project: ['workboardIds'],
      // 작업 절차 정의 — 사용자용 꼴은 판정이 내준 문서에서 이름으로 고른 칸으로 만든다 (routes/sequences.js 의 toUserView)
      Sequence: ['steps.workboardId'],
      // 작업 절차 실행 — 목록과 한 건이 attachBoards 로 붙인다
      SequenceRun: ['steps.workboardId'],
      // 즐겨찾기 — services/favorites.js 가 판정 파일로 읽는다
      User: ['favoriteWorkboards'],
    });
  });
});

describe('판을 붙여 읽는 자리', () => {
  const found = tableOf((row) => row.path !== undefined && pointsTo(row.path, 'Workboard'));

  test('관리자 전용 라우트뿐이다 — 그 밖의 응답은 조회에서 판을 붙이지 않는다', () => {
    expect(found.loose).toEqual([]);
    expect(found.ours).toEqual({
      // 관리 화면의 전체 작업 목록 · 전체 대화 목록
      'src/routes/admin.js': ["get /jobs — workboardId 'name'"],
      'src/routes/conversations.js': ["get /all — workboardId 'name workboardType outputFormat' (lean)"],
    });
  });

  test('채팅 탭의 파일 — 줄을 고정하지 않고 파일만 적는다', () => {
    expect(found.chat).toEqual(['src/routes/chat.js']);
  });
});

describe('attachBoards 를 부르는 자리', () => {
  const table = {};
  const problems = [];
  for (const file of files) {
    const name = rel(file);
    if (name === HOME) continue;
    const result = attachCalls(read(file), name);
    if (result.rows.length > 0) table[name] = result.rows;
    problems.push(...result.problems.map((text) => `${name}: ${text}`));
  }

  test('규칙에서 벗어난 호출이 없다', () => {
    expect(problems).toEqual([]);
  });

  test('부르는 자리는 정해져 있다 — 길 · 꼴 · 경로 · 붙일 값', () => {
    // 줄이 생기면: 그 길의 응답 본문 테스트를 attachedBoardsRoutes.test.js · attachedBoardsRecords.test.js 에 더한다
    expect(table).toEqual({
      'src/routes/conversations.js': [
        'get /my — label [workboardId] ← items.map(toConversationListItem)',
        'get /:id — label [workboardId] ← item',
      ],
      // 줄마다의 원본(작업 · 대화)에 적힌 판 — 줄을 감싼 값 안의 칸이다
      'src/routes/history.js': ['get / — label [item.workboardId] ← data.items'],
      'src/routes/jobs.js': [
        'get /my — label [workboardId] ← jobs',
        'get /:id — label [workboardId] ← job',
      ],
      'src/routes/pipelineRuns.js': [
        'get / — label [steps.workboardId] ← items',
        'get /:runId — label [steps.workboardId] ← run',
      ],
      // 정의에 적힌 판 — 목록은 단계 꼴, 한 건은 입력 폼까지
      'src/routes/pipelines.js': [
        'get / — step [steps.workboardId, steps.promptEnhance.workboardId] ← pipelines',
        'get /:id — stepForm [steps.workboardId, steps.promptEnhance.workboardId] ← pipeline',
      ],
      'src/routes/projects.js': [
        'get /:id/jobs — label [workboardId] ← jobs',
        'get /:id/conversations — label [workboardId] ← items',
      ],
      'src/routes/sequenceRuns.js': [
        'get / — label [steps.workboardId] ← runs',
        'get /:runId — label [steps.workboardId] ← run',
      ],
      'src/routes/texts.js': [
        'get /generated — label [workboardId] ← items',
        'get /generated/:id — label [workboardId] ← item',
      ],
    });
  });
});

describe('붙여 읽는 경로는 글로 적는다', () => {
  test('읽지 못하는 자리는 정해져 있다', () => {
    const table = {};
    for (const file of files) {
      const rows = populates(read(file), rel(file)).filter((row) => row.unreadable !== undefined);
      if (rows.length > 0) table[rel(file)] = rows.map(line);
    }
    expect(table).toEqual({
      // 내 콘텐츠 목록의 도우미(listMediaPage) — 부르는 쪽이 목록으로 넘겨 준 경로를 건다. 넘겨 주는 목록은 아래 표들이 읽는다
      'src/routes/images.js': ['(라우트 밖) — populate(...args)'],
    });
  });

  test('모든 경로가 스키마에 있는 칸이다', () => {
    const unknown = [];
    for (const file of files) {
      for (const row of populates(read(file), rel(file))) {
        if (row.path !== undefined && !REFS.has(row.path)) unknown.push(`${rel(file)}: ${line(row)}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});

describe('집계 조회로 붙이는 자리', () => {
  // 집계 단계로 다른 모음의 문서를 붙이면 populate 를 읽는 이 검사를 지나지 않고, 스키마의 응답으로 나갈 꼴도 지나지 않는다
  const JOIN_STAGES = ['$lookup', '$graphLookup', '$unionWith'];

  test('없다 — 생기면 그 길에 실리는 문서를 이 검사가 읽지 못한다', () => {
    const table = {};
    for (const file of files) {
      const code = read(file);
      const used = JOIN_STAGES.filter((stage) => code.includes(stage));
      if (used.length > 0) table[rel(file)] = used;
    }
    expect(table).toEqual({});
  });
});

describe('서버 · 사용자 · 가이드 · 그룹을 붙여 읽는 자리', () => {
  const PEOPLE_AND_CONFIG = ['Server', 'User', 'PromptGuide', 'Group'];

  test('통째로 붙이는 자리는 정해져 있다 — 그 밖에는 고른 칸을 적는다', () => {
    const found = tableOf((row) => row.path !== undefined && row.select === null && PEOPLE_AND_CONFIG.some((model) => pointsTo(row.path, model)));
    expect(found.ours).toEqual({
      // 실행 판정 — 작업을 실행하는 쪽이 서버 문서(주소 · 저장된 키 · 설정)를 읽는다. 응답에 싣는 값이 아니다
      'src/services/workboardUse.js': ['(라우트 밖) — serverId 통째로'],
    });
    expect(found.chat).toEqual(['src/routes/chat.js', 'src/services/chatTools.js']);
  });

  test('관리자 전용이 아닌 자리에서 사용자 문서를 붙이는 곳은 정해져 있다', () => {
    const found = tableOf((row) => row.path !== undefined && !row.admin && pointsTo(row.path, 'User'));
    // 줄이 생기면: 그 응답이 관리자가 아닌 사용자에게 닿는가 — 닿는다면 남의 메일 · 닉네임을 붙이지 않는다
    expect(found.ours).toEqual({
      // 쓰이지 않는 정적 메서드 — 자기 프롬프트 데이터에 자기 정보를 붙인다
      'src/models/PromptData.js': ["(라우트 밖) — createdBy 'email nickname'"],
      // 가이드 목록 · 한 건 — 관리자에게 싣는 갈래의 조회다. 다른 사용자의 응답은 꼴 함수(guideLabel)를 거친다
      'src/routes/promptGuides.js': ["get / — createdBy 'nickname email' (lean)", "get /:id — createdBy 'nickname email' (lean)"],
      // 작업 절차 — 관리 보기(view=manage, 관리자만)의 조회다. 사용자용 꼴에는 만든 사람이 없다
      'src/routes/sequences.js': ["get / — createdBy 'nickname email'", "get /:id — createdBy 'nickname email'"],
      // 서버 목록 — 관리자에게 싣는 갈래의 조회다. 다른 사용자의 응답은 꼴 함수(serverStatus)를 거친다
      'src/routes/servers.js': ["get / — createdBy 'email nickname'"],
      // 작업판 목록 · 한 건 — 관리자에게 싣는 갈래의 조회다. 다른 사용자의 응답은 꼴 함수(boardCard · boardDetail)를 거친다
      'src/routes/workboards.js': ["get / — createdBy 'nickname email'", "get /:id — createdBy 'nickname email'"],
      // 백업 · 복원 기록 — 관리자 전용 라우트가 부르는 서비스다
      'src/services/backupService.js': ["(라우트 밖) — createdBy 'nickname email'", "(라우트 밖) — createdBy 'nickname email'"],
      'src/services/restoreService.js': ["(라우트 밖) — createdBy 'nickname email'", "(라우트 밖) — createdBy 'nickname email'"],
    });
    expect(found.chat).toEqual([]);
  });
});

describe('작업을 붙여 읽는 자리', () => {
  const found = tableOf((row) => row.path !== undefined && pointsTo(row.path, 'ImageGenerationJob'));

  test('정해져 있다 — lean 으로 읽으며 통째로 붙이지 않는다', () => {
    // 작업 스키마는 응답으로 나갈 꼴에서 판의 워크플로 사본을 뺀다 (jobStoredWorkflow.test.js). lean 으로 읽은 문서는 그 꼴을
    // 지나지 않으므로, lean 조회에 작업을 붙일 때는 이름으로 고른 칸만 붙인다
    expect(found.ours).toEqual({
      'src/routes/images.js': [
        // 생성물 목록 — 만든 때만
        "get /generated — jobId 'createdAt'",
        // 올린 이미지를 참조한 작업 — 이름으로 고른 칸
        "get /uploaded/:id — referencedBy.jobId 'createdAt status inputData.prompt'",
        // 생성물 한 건 — 문서로 읽어 통째로 붙인다 (작업 스키마의 응답으로 나갈 꼴을 지난다)
        'get /generated/:id — jobId 통째로',
        "get /videos — jobId 'createdAt'",
        'get /videos/:id — jobId 통째로',
        "get /audios — jobId 'createdAt'",
        'get /audios/:id — jobId 통째로',
      ],
      'src/routes/pipelineRuns.js': ["get /:runId — steps.imageGenerationJobId 'resultImages status errorMessage' (lean)"],
      'src/routes/sequenceRuns.js': ["get /:runId — steps.imageGenerationJobId 'workboardId inputData resultImages resultVideos resultAudios status error' (lean)"],
    });
    expect(found.chat).toEqual([]);
  });

  test('lean 조회에 통째로 붙인 작업이 없고, 고른 칸에 판의 워크플로 사본이 없다', () => {
    const rows = files.flatMap((file) => populates(read(file), rel(file))
      .filter((row) => row.path !== undefined && pointsTo(row.path, 'ImageGenerationJob'))
      .map((row) => ({ ...row, file: rel(file) })));
    expect(rows.filter((row) => row.lean && row.select === null).map((row) => `${row.file}: ${line(row)}`)).toEqual([]);
    // 고른 칸을 글로 적은 것만 읽을 수 있다 — 글이 아닌 것은 여기서 드러난다
    expect(rows.filter((row) => row.select !== null && !row.select.startsWith("'")).map((row) => `${row.file}: ${line(row)}`)).toEqual([]);
    const named = (row) => row.select.slice(1, -1).split(/\s+/);
    expect(rows.filter((row) => row.select !== null && named(row).some((name) => name.replace(/^\+/, '') === 'workflowData')).map((row) => `${row.file}: ${line(row)}`)).toEqual([]);
  });
});
