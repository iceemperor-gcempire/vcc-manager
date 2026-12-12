/**
 * 미디어 주소에 서명이 붙는 자리 — 소스와 스키마에 적힌 것 (#1419)
 *
 * 서명 주소는 그 글을 가진 사람이 로그인 없이 파일을 받는 값이다. 서명은 src/utils/mediaAddress.js 의 함수가, 응답 본문을
 * 만드는 동안, 미디어 문서의 주소 칸(`url` · `thumbnailUrl`)에 붙인다. 여기서 소스와 스키마를 읽어 고정하는 것:
 *   1. 서명을 만드는 이름이 적힌 파일 — 서명 함수 · HMAC 호출 · 서명 모듈이 내보내는 이름. 저장 전에 서명을 떼는 함수
 *      (`reverseUploadUrls`)의 이름이 적힌 파일과, 파일마다 그 이름을 쓰는 자리의 수
 *   2. 주소 모듈(mediaAddress.js)에서 들여온 이름이 나오는 자리 — 스키마의 선택지, 길에 거는 줄, 문서 하나를 응답에 실을 꼴로
 *      바꾸는 호출(`forResponse(() => 문서.toJSON())`), 주소 하나를 만드는 호출(`addressOf`), lean 으로 읽은 값을 싣는 줄의
 *      `signedMediaAt`
 *   3. 서명 주소가 든 값을 돌려주는 함수(mediaById.js 의 `shownMedia` · `projectShown` · `promptDataShown`)를 부르는 자리 —
 *      라우트의 응답을 싣는 줄
 *   4. `res.json` 을 바꿔 끼우는 자리, 그리고 그 장치를 `/api` 에 거는 순서
 *   5. 주소 칸에 서명이 붙는 스키마 — 미디어 모델 여섯
 *   6. 스키마에서 이름이 `url` · `thumbnailUrl` 인 칸 — 미디어 문서의 것과, 그 밖의 문서에 적힌 것
 *   7. 미디어를 lean 으로 읽는 자리 — 미디어 모델에서 바로 읽는 것, 다른 문서를 lean 으로 읽으며 붙여 읽는 것.
 *      응답에 싣는 lean 읽기의 미디어 자리는 그 파일의 `signedMediaAt` 에 적힌 경로와 같다
 *
 * **읽는 것은 소스에 이름을 그대로 적은 코드와, 올려 본 스키마다.** 주소 모듈 · mediaById 에서 맨 위에 이름 그대로 풀어 들여온
 * 이름(`const { 이름 } = require(…)`), `populate` 라는 이름으로 부른 호출에 글로 적은 경로, 한 식 안에서 이어 부른 `lean()`,
 * `json` 이라는 이름의 칸에 값을 넣는 줄, 파일에 적힌 글자와 파일 맨 위에서 만든 이름을 가리키는 자리의 수(1번).
 * 붙여 읽기의 경로를 글로 적지 않은 호출과 lean 을 값으로 주는 자리는 attachedBoardsGuard.test.js 가 표로 적어 둔다.
 * 실행해 보지 않는다 — 응답에 실제로 실리는 주소는 mediaAddress.test.js · mediaAddressRoutes.test.js · mediaByIdRoutes.test.js 가
 * 응답 본문으로 본다.
 *
 * **채팅 탭의 파일**(CHAT_FILES)은 다른 작업 줄기에서 고치는 중이다. 줄을 고정하지 않고 그런 자리가 있는 파일만 적는다.
 *
 * 깨지면 표에 한 줄 더하기 전에 **그 값이 응답 본문으로만 가는지**부터 본다 — 서명 주소는 저장하는 값 · 대기열에 넣는 값 ·
 * 모델 서버에 보내는 글 · 로그에 싣지 않는다.
 */
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const traverse = require('@babel/traverse').default;
const { ROOT } = require('../../scripts/log-call-rule');
const {
  rel, sourceFiles, read, CHAT_FILES, ast, flat, literal, isMember, isCall, memberName, routeAround, routeName,
  importProblems, importedUses,
} = require('./setup/sourceScan');
const { leanReadsOf } = require('./setup/leanReads');
const { GENERATED_MEDIA_MODELS, UPLOADED_MEDIA_MODELS } = require('../constants/mediaTypes');
const { ADDRESS_FIELDS, signedAddressJSON } = require('../utils/mediaAddress');

const HOME = 'src/utils/mediaAddress.js';
const HOME_MODULE = /(^|\/)mediaAddress(\.js)?$/;
const SIGNER = 'src/utils/signedUrl.js';
const BY_ID = 'src/services/mediaById.js';
const BY_ID_MODULE = /(^|\/)mediaById(\.js)?$/;
const MEDIA_MODELS = [...GENERATED_MEDIA_MODELS, ...UPLOADED_MEDIA_MODELS].sort();
const files = sourceFiles();

// ── 스키마 ── 모델을 전부 올린다
for (const name of fs.readdirSync(path.join(ROOT, 'src/models'))) {
  // eslint-disable-next-line global-require, import/no-dynamic-require
  if (name.endsWith('.js')) require(path.join(ROOT, 'src/models', name));
}
// 스키마의 칸을 안쪽 스키마까지 — visit(점으로 이은 이름, 칸)
function eachColumn(schema, visit, prefix = '') {
  schema.eachPath((name, type) => {
    const at = prefix ? `${prefix}.${name}` : name;
    if (type.$isMongooseDocumentArray || type.$isSingleNested) { eachColumn(type.schema, visit, at); return; }
    visit(at, type);
  });
}
// 미디어 문서를 가리키는 칸의 이름 (어느 스키마의 칸인지는 가리지 않는다) — 모델을 계산해 가리키는 칸은 그 값이 미디어 모델일 때
const MEDIA_REF_NAMES = new Set();
for (const model of mongoose.modelNames()) {
  const { schema } = mongoose.model(model);
  eachColumn(schema, (at, type) => {
    const inner = type.$isMongooseArray ? (type.embeddedSchemaType || type.caster) : type;
    const options = (inner && inner.options) || {};
    const named = typeof options.refPath === 'string' ? schema.path(options.refPath) : null;
    const targets = typeof options.ref === 'string' ? [options.ref] : named && Array.isArray(named.enumValues) ? named.enumValues : [];
    if (targets.some((target) => MEDIA_MODELS.includes(target))) MEDIA_REF_NAMES.add(at.split('.').pop());
  });
}

// ── 수집기 ──
const keyOf = (prop) => (prop.type !== 'ObjectProperty' || prop.computed ? null : prop.key.type === 'Identifier' ? prop.key.name : literal(prop.key));

// 그 자리가 라우트의 응답을 싣는 줄 안인가 — 함수 경계를 넘기 전에 그 처리기가 받은 응답의 `json(…)` 에 닿는다
// (`res.json(…)` · `res.status(…).json(…)`)
function inResponseLine(at) {
  const route = routeAround(at);
  if (!route) return { route: null, ok: false };
  const sink = at.findParent((up) => up.isFunction() || (isCall(up.node) && isMember(up.node.callee) && memberName(up.node.callee) === 'json'));
  if (!sink || !isCall(sink.node)) return { route, ok: false };
  let holder = sink.node.callee.object;
  if (isCall(holder) && isMember(holder.callee) && memberName(holder.callee) === 'status') holder = holder.callee.object;
  const res = route.handler.node.params[1];
  const ok = holder.type === 'Identifier' && !!res && res.type === 'Identifier' && holder.name === res.name
    && sink.scope.getBinding(holder.name) === route.handler.scope.getBinding(res.name);
  return { route, ok };
}

// 글의 목록으로 적은 인자면 그 글들, 아니면 null
const textList = (node) => {
  if (!node || node.type !== 'ArrayExpression' || node.elements.length === 0) return null;
  const texts = node.elements.map((element) => (element ? literal(element) : null));
  return texts.includes(null) ? null : texts;
};

/**
 * 한 파일에서, 주소 모듈에서 들여온 이름이 나오는 자리.
 * @returns {{ rows: string[], problems: string[], signedPaths: string[] }} signedPaths 는 `signedMediaAt` 에 적힌 경로
 */
function addressUses(code, fromRel) {
  if (!code.includes('mediaAddress')) return { rows: [], problems: [], signedPaths: [] };
  const problems = [];
  const signedPaths = [];
  const found = importedUses(code, fromRel, HOME, (name, call, source, at) => {
    const parent = at.parentPath.node;
    if (name === 'signedAddressJSON') {
      // 스키마 선택지의 toJSON 칸에 그대로 적는다
      return call === null && keyOf(parent) === 'toJSON' && parent.value === at.node ? 'toJSON: signedAddressJSON' : null;
    }
    if (name === 'signedResponses') {
      // 길에 거는 줄의 인자로 적는다
      return call === null && isCall(parent) && parent.arguments.includes(at.node) ? flat(source, parent) : null;
    }
    if (call === null) return null;
    const text = flat(source, call);
    if (name === 'forResponse') {
      // 감싸는 것은 문서 하나를 응답에 실을 꼴로 바꾸는 호출이다 — `() => 문서.toJSON()`
      const [make] = call.arguments;
      const body = make && make.type === 'ArrowFunctionExpression' && !make.async && make.params.length === 0 ? make.body : null;
      const ok = call.arguments.length === 1 && body && isCall(body) && isMember(body.callee) && memberName(body.callee) === 'toJSON' && body.arguments.length === 0;
      if (!ok) problems.push(`${text} — 감싼 것이 \`() => 문서.toJSON()\` 이 아니다`);
      return text;
    }
    if (name === 'signedMediaAt') {
      const { route, ok } = inResponseLine(at);
      if (!ok) problems.push(`${text} — 응답을 싣는 줄(res.json) 안이 아니다`);
      const paths = call.arguments.length === 2 ? textList(call.arguments[1]) : null;
      if (paths === null) problems.push(`${text} — 경로를 글의 목록으로 적지 않았다`);
      else signedPaths.push(...paths);
      return `${routeName(route)} — signedMediaAt [${(paths || []).join(', ')}]`;
    }
    return text;
  });
  return { rows: found.rows, problems: [...importProblems(code, HOME_MODULE), ...found.problems, ...problems], signedPaths };
}

// mediaById 가 내보내는 이름 가운데 서명 주소가 든 값을 돌려주는 것
const SHOWN = ['shownMedia', 'projectShown', 'promptDataShown'];
/** 한 파일에서, 서명 주소가 든 값을 돌려주는 함수를 부르는 자리 */
function shownCalls(code, fromRel) {
  if (!code.includes('mediaById')) return { rows: [], problems: [] };
  const problems = [];
  const OTHER = '(주소를 만들지 않는 이름)';
  const found = importedUses(code, fromRel, BY_ID, (name, call, source, at) => {
    if (!SHOWN.includes(name)) return OTHER;
    if (call === null) return null;
    const { route, ok } = inResponseLine(at);
    if (!ok) problems.push(`${flat(source, call)} — 응답을 싣는 줄(res.json) 안이 아니다`);
    return `${routeName(route)} — ${name}`;
  });
  return { rows: found.rows.filter((row) => row !== OTHER), problems: [...importProblems(code, BY_ID_MODULE), ...found.problems, ...problems] };
}

/** 한 파일에서, `json` 이라는 이름의 칸에 값을 넣는 줄 — 넣는 자리의 글 */
function jsonOverrides(code) {
  const rows = [];
  if (!code.includes('json')) return rows;
  traverse(ast(code), {
    AssignmentExpression(at) {
      const { left } = at.node;
      if (isMember(left) && memberName(left) === 'json') rows.push(flat(code, left));
    },
  });
  return rows;
}

// 이어 쓴 식의 맨 바깥까지 올라가며 부른 이름을 모은다 — `a.find().populate().lean()` 의 populate 에서 ['populate', 'lean']
function chainNamesFrom(at) {
  const names = [];
  let up = at;
  while (up.parentPath && ((isMember(up.parent) && up.parent.object === up.node) || (isCall(up.parent) && up.parent.callee === up.node))) {
    if (isMember(up.parent)) names.push(memberName(up.parent));
    up = up.parentPath;
  }
  return names;
}
// 붙여 읽기의 인자에 글로 적힌 경로 — 안쪽 붙이기는 바깥 경로에 점으로 잇는다. 글로 적지 않은 것은 건너뛴다
function populatedPaths(node, prefix = '') {
  if (!node) return [];
  const text = literal(node);
  if (text !== null) return text.split(/\s+/).filter(Boolean).map((one) => `${prefix}${one}`);
  if (node.type === 'ArrayExpression') return node.elements.flatMap((element) => populatedPaths(element, prefix));
  if (node.type !== 'ObjectExpression') return [];
  const prop = (name) => node.properties.find((one) => keyOf(one) === name);
  const at = prop('path') ? literal(prop('path').value) : null;
  if (at === null) return [];
  const own = at.split(/\s+/).filter(Boolean).map((one) => `${prefix}${one}`);
  const inner = prop('populate') ? own.flatMap((one) => populatedPaths(prop('populate').value, `${one}.`)) : [];
  return [...own, ...inner];
}
/**
 * 한 파일에서, 미디어 문서를 붙여 읽는 자리 — `populate` 호출마다, 미디어를 가리키는 칸으로 끝나는 경로.
 * @returns {{ route: string, lean: boolean, paths: string[] }[]}
 */
function mediaPopulates(code) {
  const rows = [];
  if (!code.includes('populate')) return rows;
  traverse(ast(code), {
    enter(at) {
      if (!isCall(at.node) || !isMember(at.node.callee) || memberName(at.node.callee) !== 'populate') return;
      const paths = populatedPaths(at.node.arguments[0]).filter((one) => MEDIA_REF_NAMES.has(one.split('.').pop()));
      if (paths.length === 0) return;
      rows.push({ route: routeName(routeAround(at)), lean: chainNamesFrom(at).includes('lean'), paths });
    },
  });
  return rows;
}

// ── 수집기 자체 ──
describe('수집기', () => {
  const head = "const { requireAuth } = require('../middleware/auth');\nconst { forResponse, signedMediaAt, addressOf, signedAddressJSON, signedResponses } = require('../utils/mediaAddress');\nconst { projectShown, pinChange } = require('../services/mediaById');\n";
  const inRoute = (body) => `${head}router.get('/x', requireAuth, async (req, res) => { ${body} });`;
  const SAMPLE = 'src/routes/sample.js';

  test('주소 모듈의 이름 — 정해 둔 꼴로 쓴 자리를 적는다', () => {
    expect(addressUses(inRoute("res.json({ run: signedMediaAt(run, ['steps.jobId.resultImages']) });"), SAMPLE)).toEqual({
      rows: ['get /x — signedMediaAt [steps.jobId.resultImages]'], problems: [], signedPaths: ['steps.jobId.resultImages'],
    });
    expect(addressUses(inRoute("res.status(200).json({ run: signedMediaAt(run, ['a.b', 'c']) });"), SAMPLE).problems).toEqual([]);
    expect(addressUses(`${head}const plain = (doc) => forResponse(() => doc.toJSON());`, SAMPLE)).toEqual({
      rows: ['forResponse(() => doc.toJSON())'], problems: [], signedPaths: [],
    });
    expect(addressUses(`${head}const schema = new Schema({}, { timestamps: true, toJSON: signedAddressJSON });`, SAMPLE).rows).toEqual(['toJSON: signedAddressJSON']);
    expect(addressUses(`${head}app.use('/api', signedResponses);`, SAMPLE).rows).toEqual(["app.use('/api', signedResponses)"]);
    expect(addressUses(`${head}const url = addressOf(image);`, SAMPLE).rows).toEqual(['addressOf(image)']);
  });

  test('주소 모듈의 이름 — 벗어난 꼴은 문제로 적는다', () => {
    const problemsOf = (code) => addressUses(code, SAMPLE).problems.map((line) => line.split(' — ').pop());
    expect(problemsOf(inRoute("const shown = signedMediaAt(run, ['a']); res.json({ run: shown });"))).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf(inRoute("out.json({ run: signedMediaAt(run, ['a']) });"))).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf(inRoute("const send = (res) => res.json({ run: signedMediaAt(run, ['a']) }); send(other);"))).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf(`${head}const stored = signedMediaAt(run, ['a']);`)).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf(inRoute('res.json({ run: signedMediaAt(run, paths) });'))).toEqual(['경로를 글의 목록으로 적지 않았다']);
    expect(problemsOf(inRoute('res.json({ run: signedMediaAt(run, []) });'))).toEqual(['경로를 글의 목록으로 적지 않았다']);
    expect(problemsOf(`${head}const text = forResponse(() => JSON.stringify(queued));`)).toEqual(['감싼 것이 `() => 문서.toJSON()` 이 아니다']);
    expect(problemsOf(`${head}const text = forResponse(async () => doc.toJSON());`)).toEqual(['감싼 것이 `() => 문서.toJSON()` 이 아니다']);
    expect(problemsOf(`${head}const text = forResponse(make);`)).toEqual(['감싼 것이 `() => 문서.toJSON()` 이 아니다']);
    // 다른 이름에 옮겨 담거나 값으로 넘기면 부르는 자리를 따라갈 수 없다
    expect(addressUses(`${head}const sign = forResponse;`, SAMPLE).problems).toEqual(['부르지 않고 쓴다: sign = forResponse']);
    expect(addressUses(`${head}const options = { transform: signedAddressJSON.transform };`, SAMPLE).problems).toEqual(['부르지 않고 쓴다: signedAddressJSON.transform']);
    expect(addressUses(`${head}const wrap = signedResponses;`, SAMPLE).problems).toEqual(['부르지 않고 쓴다: wrap = signedResponses']);
    // 들여오는 꼴 — 맨 위에서 이름 그대로 풀어서
    expect(addressUses("const address = require('../utils/mediaAddress');\naddress.forResponse(() => 1);", SAMPLE).problems)
      .toEqual(["가져오는 꼴: address = require('../utils/mediaAddress')"]);
  });

  test('서명 주소가 든 값을 돌려주는 함수 — 응답을 싣는 줄에서 부른 자리를 적는다', () => {
    expect(shownCalls(inRoute('res.json({ project: await projectShown(project) });'), SAMPLE)).toEqual({ rows: ['get /x — projectShown'], problems: [] });
    expect(shownCalls(inRoute('res.status(201).json({ project: { ...(await projectShown(project)), counts } });'), SAMPLE).problems).toEqual([]);
    // 주소를 만들지 않는 이름은 적지 않는다
    expect(shownCalls(inRoute('const change = await pinChange({ sent }); res.json({ ok: true });'), SAMPLE)).toEqual({ rows: [], problems: [] });
    const problemsOf = (code) => shownCalls(code, SAMPLE).problems.map((line) => line.split(' — ').pop());
    expect(problemsOf(inRoute('const shown = await projectShown(project); res.json({ project: shown });'))).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(problemsOf(`${head}const save = async (project) => store(await projectShown(project));`)).toEqual(['응답을 싣는 줄(res.json) 안이 아니다']);
    expect(shownCalls(`${head}const show = projectShown;`, SAMPLE).problems).toEqual(['부르지 않고 쓴다: show = projectShown']);
  });

  test('`json` 칸에 값을 넣는 줄', () => {
    expect(jsonOverrides('res.json = (body) => send(body);')).toEqual(['res.json']);
    expect(jsonOverrides("response['json'] = other;")).toEqual(["response['json']"]);
    expect(jsonOverrides('res.json({ ok: true }); const json = 1;')).toEqual([]);
  });

  test('미디어를 붙여 읽는 자리 — 글 · 객체 · 목록 · 안쪽 붙이기, 이어 쓴 lean', () => {
    const lines = (code) => mediaPopulates(code).map((row) => `${row.route} — ${row.lean ? 'lean' : '문서'} — ${row.paths.join(', ')}`);
    expect(lines(inRoute("await Job.findById(id).populate('resultImages').populate('resultVideos');"))).toEqual([
      'get /x — 문서 — resultVideos', 'get /x — 문서 — resultImages',
    ]);
    expect(lines(inRoute("await Run.findOne({}).populate({ path: 'steps.imageGenerationJobId', select: 'status', populate: [{ path: 'resultImages', select: 'url' }, { path: 'resultAudios' }] }).populate('pipelineId', 'name').lean();")))
      .toEqual(['get /x — lean — steps.imageGenerationJobId.resultImages, steps.imageGenerationJobId.resultAudios']);
    expect(lines(inRoute("await Run.findOne({}).populate({ path: 'steps.imageGenerationJobId', populate: { path: 'resultImages' } });")))
      .toEqual(['get /x — 문서 — steps.imageGenerationJobId.resultImages']);
    expect(lines("const load = (id) => Job.findById(id).populate('resultImages resultAudios').lean();")).toEqual(['(라우트 밖) — lean — resultImages, resultAudios']);
    // 미디어를 가리키지 않는 칸 · 글로 적지 않은 경로는 적지 않는다
    expect(lines(inRoute("await Job.find({}).populate('workboardId', 'name').populate(field).lean();"))).toEqual([]);
  });
});

// ── 1. 서명을 만드는 이름 ──
describe('서명을 만드는 이름', () => {
  const mentioning = (word) => files.map(rel).filter((name) => read(name).includes(word)).sort();

  test('서명 함수의 이름이 적힌 파일 — 서명 모듈과 주소 모듈', () => {
    expect(mentioning('generateSignedUrl')).toEqual([HOME, SIGNER]);
  });

  test('백업 파일의 서명 함수는 백업 라우트가 쓴다 (다른 이름공간의 서명이다)', () => {
    expect(mentioning('generateBackupSignedUrl')).toEqual(['src/routes/backup.js', SIGNER]);
  });

  test('HMAC 을 만드는 호출이 적힌 파일 — 서명 모듈', () => {
    expect(mentioning('createHmac')).toEqual([SIGNER]);
  });

  // 받은 값의 서명 주소를 저장 경로로 되돌려 적는 자리 — 생성 요청의 입력, 파이프라인 단계의 입력(저장 · 가져오기)과
  // 그 늘려 쓰기의 입력, 작업 절차의 실행 입력. 문서(docs/CODE_INVARIANTS.md 7절)의 목록이 이 표다
  test('저장 전에 서명을 떼는 함수의 이름이 적힌 파일', () => {
    expect(mentioning('reverseUploadUrls')).toEqual([
      'src/routes/pipelines.js',
      'src/routes/projects.js',
      'src/routes/sequenceRuns.js',
      'src/services/generationRequest.js',
      'src/utils/promptEnhance.js',
      SIGNER,
    ]);
    expect(mentioning('reverseSignedUrl')).toEqual([SIGNER]);
  });

  // 그 이름을 쓰는 자리의 수 — 파일 맨 위에서 들여온(서명 모듈은 정의한) 이름을 가리키는 자리. 부르는 호출과 이름째 넘기는 자리를 함께 센다.
  // 이름이 적힌 파일마다 센다: 들여오기만 하고 쓰지 않으면 0, 다른 이름으로 들여오면 0 이다
  const usesOf = (name) => Object.fromEntries(mentioning(name).map((file) => {
    let uses = 0;
    traverse(ast(read(file)), { Program(at) { uses = at.scope.getBinding(name)?.referencePaths.length ?? 0; } });
    return [file, uses];
  }));

  test('저장 전에 서명을 떼는 함수를 쓰는 자리 — 파일마다의 수', () => {
    expect(usesOf('reverseUploadUrls')).toEqual({
      'src/routes/pipelines.js': 1,
      'src/routes/projects.js': 1,
      'src/routes/sequenceRuns.js': 1,
      'src/services/generationRequest.js': 1,
      'src/utils/promptEnhance.js': 1,
      // 서명 모듈: 목록의 원소마다 · 일반 객체의 칸마다 자기를 다시 쓰는 둘, 내보내는 하나
      [SIGNER]: 3,
    });
  });

  test('서명 모듈이 내보내는 이름', () => {
    // eslint-disable-next-line global-require
    expect(Object.keys(require('../utils/signedUrl')).sort()).toEqual([
      'generateBackupSignedUrl', 'generateSignedUrl', 'reverseSignedUrl', 'reverseUploadUrls', 'verifyBackupSignature', 'verifySignature',
    ]);
  });

  test('주소 모듈이 내보내는 이름', () => {
    // eslint-disable-next-line global-require
    expect(Object.keys(require('../utils/mediaAddress')).sort()).toEqual([
      'ADDRESS_FIELDS', 'addressOf', 'forResponse', 'signedAddressJSON', 'signedMediaAt', 'signedResponses',
    ]);
  });
});

// ── 2 · 3 · 4. 서명이 붙는 자리 ──
describe('서명이 붙는 자리', () => {
  const uses = {}; const useProblems = []; const signedPathsByFile = {};
  const shown = {}; const shownProblems = [];
  const overrides = {};
  for (const file of files) {
    const name = rel(file);
    const code = read(file);
    if (name !== HOME) {
      const found = addressUses(code, name);
      if (found.rows.length > 0) uses[name] = found.rows;
      if (found.signedPaths.length > 0) signedPathsByFile[name] = found.signedPaths;
      useProblems.push(...found.problems.map((line) => `${name}: ${line}`));
    }
    if (name !== BY_ID) {
      const found = shownCalls(code, name);
      if (found.rows.length > 0) shown[name] = found.rows;
      shownProblems.push(...found.problems.map((line) => `${name}: ${line}`));
    }
    const replaced = jsonOverrides(code);
    if (replaced.length > 0) overrides[name] = replaced;
  }

  test('주소 모듈에서 들여온 이름이 나오는 자리', () => {
    expect(useProblems).toEqual([]);
    expect(uses).toEqual({
      // 스키마의 선택지 — 미디어 모델 여섯 (스키마 쪽에서 본 것은 아래 "주소 칸에 서명이 붙는 스키마")
      'src/models/GeneratedAudio.js': ['toJSON: signedAddressJSON'],
      'src/models/GeneratedImage.js': ['toJSON: signedAddressJSON'],
      'src/models/GeneratedVideo.js': ['toJSON: signedAddressJSON'],
      'src/models/UploadedAudio.js': ['toJSON: signedAddressJSON'],
      'src/models/UploadedImage.js': ['toJSON: signedAddressJSON'],
      'src/models/UploadedVideo.js': ['toJSON: signedAddressJSON'],
      // lean 으로 읽은 실행 기록 — 단계 작업에 붙여 읽은 결과물
      'src/routes/pipelineRuns.js': ['get /:runId — signedMediaAt [steps.imageGenerationJobId.resultImages]'],
      'src/routes/sequenceRuns.js': [
        'get /:runId — signedMediaAt [steps.imageGenerationJobId.resultImages, steps.imageGenerationJobId.resultVideos, steps.imageGenerationJobId.resultAudios]',
      ],
      // 길에 거는 줄
      'src/server.js': ["app.use('/api', signedResponses)"],
      // 응답에 실을 꼴을 미리 만드는 자리 — 작업판을 붙일 문서, id 로 찾은 미디어
      'src/services/attachedBoards.js': ['forResponse(() => value.toJSON())'],
      'src/services/mediaById.js': ['forResponse(() => media.toJSON())', 'addressOf(image)'],
    });
  });

  test('서명 주소가 든 값을 돌려주는 함수를 부르는 자리 — 라우트의 응답을 싣는 줄', () => {
    expect(shownProblems).toEqual([]);
    expect(shown).toEqual({
      'src/routes/images.js': ['get /attachments — shownMedia'],
      'src/routes/projects.js': [
        'get /favorites — projectShown',
        'get / — projectShown',
        'post / — projectShown',
        'get /:id — projectShown',
        'put /:id — projectShown',
        'get /:id/prompt-data — promptDataShown',
      ],
      'src/routes/promptData.js': [
        'get / — promptDataShown',
        'get /:id — promptDataShown',
        'post / — promptDataShown',
        'put /:id — promptDataShown',
        'post /:id/use — promptDataShown',
      ],
      'src/routes/tags.js': ['get /search — promptDataShown'],
    });
  });

  test('`res.json` 을 바꿔 끼우는 자리 — 주소 모듈 하나', () => {
    expect(overrides).toEqual({ [HOME]: ['res.json'] });
  });

  test('그 장치는 `/api` 에 한 번, `/api/…` 의 라우트들보다 먼저 건다', () => {
    const mounts = [];
    traverse(ast(read('src/server.js')), {
      CallExpression(at) {
        const { callee, arguments: args } = at.node;
        if (!isMember(callee) || callee.object.type !== 'Identifier' || callee.object.name !== 'app' || memberName(callee) !== 'use') return;
        mounts.push({ at: args[0] ? literal(args[0]) : null, signs: args.some((arg) => arg.type === 'Identifier' && arg.name === 'signedResponses') });
      },
    });
    const signing = mounts.map((mount, index) => (mount.signs ? index : -1)).filter((index) => index >= 0);
    expect(signing).toHaveLength(1);
    expect(mounts[signing[0]].at).toBe('/api');
    const routes = mounts.map((mount, index) => (typeof mount.at === 'string' && mount.at.startsWith('/api/') ? index : -1)).filter((index) => index >= 0);
    expect(routes.length).toBeGreaterThan(20);
    expect(Math.min(...routes)).toBeGreaterThan(signing[0]);
  });

  // ── 7. lean 으로 읽는 미디어 ──
  test('미디어 모델을 lean 으로 읽는 자리', () => {
    const ours = {}; const chat = [];
    for (const file of files) {
      const name = rel(file);
      const rows = MEDIA_MODELS.flatMap((model) => leanReadsOf(read(file), model));
      if (rows.length === 0) continue;
      if (CHAT_FILES.includes(name)) chat.push(name); else ours[name] = rows;
    }
    expect(ours).toEqual({});
    expect(chat).toEqual(['src/routes/chat.js']);
  });

  test('미디어를 붙여 읽는 자리 — lean 으로 읽어 응답에 싣는 자리는 signedMediaAt 의 경로와 같다', () => {
    const ours = {}; const chat = []; const leanPaths = {};
    for (const file of files) {
      const name = rel(file);
      const rows = mediaPopulates(read(file));
      if (rows.length === 0) continue;
      if (CHAT_FILES.includes(name)) { chat.push(name); continue; }
      ours[name] = rows.map((row) => `${row.route} — ${row.lean ? 'lean' : '문서'} — ${row.paths.join(', ')}`).sort();
      const lean = rows.filter((row) => row.lean).flatMap((row) => row.paths);
      if (lean.length > 0) leanPaths[name] = lean;
    }
    expect(chat).toEqual(['src/routes/chat.js']);
    expect(ours).toEqual({
      // 문서로 읽는다 — 응답 본문을 만드는 동안 스키마의 변환을 지난다 (작업 한 건 · 히스토리 목록)
      // 작업을 지우는 길(delete /:id · 아래 두 서비스)은 지울 파일을 찾으려고 읽는다
      'src/routes/jobs.js': [
        'delete /:id — 문서 — resultAudios',
        'delete /:id — 문서 — resultImages',
        'delete /:id — 문서 — resultVideos',
        'get /:id — 문서 — resultAudios',
        'get /:id — 문서 — resultImages',
        'get /:id — 문서 — resultVideos',
      ],
      'src/services/historyItems.js': ['(라우트 밖) — 문서 — resultAudios', '(라우트 밖) — 문서 — resultImages', '(라우트 밖) — 문서 — resultVideos'],
      'src/services/historyDeletion.js': ['(라우트 밖) — 문서 — resultAudios', '(라우트 밖) — 문서 — resultImages', '(라우트 밖) — 문서 — resultVideos'],
      'src/services/jobDeletionService.js': ['(라우트 밖) — 문서 — resultAudios', '(라우트 밖) — 문서 — resultImages', '(라우트 밖) — 문서 — resultVideos'],
      // lean 으로 읽어 응답에 싣는다 — 싣는 줄의 signedMediaAt
      'src/routes/pipelineRuns.js': ['get /:runId — lean — steps.imageGenerationJobId.resultImages'],
      'src/routes/sequenceRuns.js': [
        'get /:runId — lean — steps.imageGenerationJobId.resultImages, steps.imageGenerationJobId.resultVideos, steps.imageGenerationJobId.resultAudios',
      ],
      // lean 으로 읽어 다음 단계의 입력으로 쓴다 — 응답에 싣지 않는다
      'src/services/pipelineRunService.js': ['(라우트 밖) — lean — resultImages'],
    });
    // 응답에 싣지 않는 lean 읽기 — 위 표의 사유
    const NOT_SENT = ['src/services/pipelineRunService.js'];
    const sent = Object.fromEntries(Object.entries(leanPaths).filter(([name]) => !NOT_SENT.includes(name)).map(([name, list]) => [name, [...list].sort()]));
    expect(sent).toEqual(Object.fromEntries(Object.entries(signedPathsByFile).map(([name, list]) => [name, [...list].sort()])));
  });
});

// ── 5 · 6. 스키마 ──
describe('스키마', () => {
  test('주소 칸에 서명이 붙는 스키마 — 미디어 모델 여섯이고, 모두 주소 칸이 글이다', () => {
    const signing = mongoose.modelNames().filter((name) => mongoose.model(name).schema.options.toJSON === signedAddressJSON).sort();
    expect(signing).toEqual(MEDIA_MODELS);
    expect(MEDIA_MODELS).toHaveLength(6);
    for (const name of MEDIA_MODELS) expect(mongoose.model(name).schema.path('url').instance).toBe('String');
  });

  test('스키마에서 이름이 주소 칸의 이름인 칸', () => {
    expect(ADDRESS_FIELDS).toEqual(['url', 'thumbnailUrl']);
    const named = {};
    for (const model of mongoose.modelNames().sort()) {
      const columns = [];
      eachColumn(mongoose.model(model).schema, (at) => { if (ADDRESS_FIELDS.includes(at.split('.').pop())) columns.push(at); });
      if (columns.length > 0) named[model] = columns;
    }
    expect(named).toEqual({
      // 미디어 문서의 주소 칸 — 응답 본문을 만드는 동안 서명 주소로 나간다
      GeneratedAudio: ['url'],
      GeneratedImage: ['url'],
      GeneratedVideo: ['url', 'thumbnailUrl'],
      UploadedAudio: ['url'],
      UploadedImage: ['url'],
      UploadedVideo: ['url', 'thumbnailUrl'],
      // 대화에 적힌 첨부의 주소 사본 — 저장된 글 그대로 실린다. 화면은 첨부의 id 로 미디어를 다시 읽는다
      ConversationJob: ['messages.attachments.url'],
      // 바깥 사이트의 주소 (라이선스 원문 · 가이드의 출처 · 모델 소개 이미지)
      ModelLicense: ['url'],
      PromptGuide: ['source.url'],
      ServerLoraCache: ['loraModels.civitai.images.url'],
      ServerModelCache: ['models.civitai.images.url'],
    });
  });
});
