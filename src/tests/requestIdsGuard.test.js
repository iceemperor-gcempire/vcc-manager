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
 * **이 검사가 보는 것과 못 보는 것.** src/ 와 scripts/ 의 코드(테스트 제외)를 읽고, **이름을 그대로 적은 코드**를 본다 —
 * `{ tags: 값 }` · `x.tags = 값` · `'inputData.tags': 값` · `.set('tags', 값)` · 이름으로 부르는 함수와 모델.
 * 못 보는 것: 이름을 계산해 만든 칸(`obj[name] = …` · `['ta' + 'gs']: …`), 펼쳐 넣는 객체(`{ ...body }`), 다른 이름에 옮겨 담은 함수 ·
 * 모델 · 값(별칭). **태그 칸에는 그런 꼴을 쓰지 않는다** — 쓰면 이 검사는 조용히 통과하고, 저장되는 값을 보는 동작 테스트가 그 길을
 * 지날 때만 잡힌다. 대기열 입구는 입력을 통째로 넘기고 그 위에 태그 칸을 덮어쓰는데, 덮어쓴 값이 저장되는 것은 queueTagAccess.test.js 가
 * 실제 스키마로 본다. MCP 서버(mcp-server/)는 DB 에 닿지 않고 백엔드 API 를 부르므로 읽지 않는다.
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
const countOf = (source, text) => source.split(text).length - 1;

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
 * 이름이 `names` 인 칸에 값을 넣는 자리를 전부 모은다 — 객체에 적는 것(`{ tags: 값 }`)과 대입(`x.tags = 값`).
 * 객체에 적은 것은 **그 객체를 누가 받는지**를 함께 적는다 (부르는 함수 이름, 또는 담는 변수 이름).
 * 모델 파일(src/models)은 따로 본다 — 스키마 정의에 칸 이름이 나오기 때문이다 (`models: true` 면 모델 파일만 본다).
 * 기동 때 도는 이관 스크립트(src/migrations)는 본다 — 거기서도 문서에 태그를 쓴다.
 * 잡지 못하는 꼴은 파일 머리말에 적혀 있다 (계산된 이름 · 펼친 객체 · 별칭). 글자로 넘기는 `.set('tags', …)` 와 배열을 직접 고치는 꼴은
 * 아래에서 따로 막는다.
 * @returns {Record<string, string[]>} 파일 → 자리 목록 (정렬, 겹치는 것은 한 번)
 */
function slotWrites(names, { models = false } = {}) {
  const table = {};
  for (const file of files) {
    if (rel(file).startsWith('src/models/') !== models) continue;
    const code = read(file);
    if (!names.some((name) => code.includes(name))) continue;
    const text = (node) => code.slice(node.start, node.end).replace(/\s+/g, ' ');
    const found = new Set();
    const receiverOf = (objectPath) => {
      for (let at = objectPath; at.parentPath; at = at.parentPath) {
        const parent = at.parentPath;
        if (parent.isCallExpression() || parent.isNewExpression()) return `${parent.isNewExpression() ? 'new ' : ''}${text(parent.node.callee)}(…)`;
        if (parent.isVariableDeclarator()) return `${text(parent.node.id)} =`;
        if (parent.isAssignmentExpression()) return `${text(parent.node.left)} =`;
        if (parent.isReturnStatement() || parent.isArrowFunctionExpression()) return 'return';
      }
      return '?';
    };
    traverse(parse(code), {
      ObjectProperty(at) {
        const { key } = at.node;
        const name = key.type === 'Identifier' && !at.node.computed ? key.name : key.type === 'StringLiteral' ? key.value : null;
        if (!names.includes(name) || at.parentPath.isObjectPattern()) return;
        found.add(`${receiverOf(at.parentPath)} ← ${name}: ${text(at.node.value)}`);
      },
      AssignmentExpression(at) {
        const { left } = at.node;
        if (left.type === 'MemberExpression' && !left.computed && names.includes(left.property.name)) found.add(`${text(left)} = ${text(at.node.right)}`);
      },
    });
    if (found.size > 0) table[rel(file)] = [...found].sort();
  }
  return table;
}

describe('태그 — 문서에는 풀려 나온 태그만 쓴다', () => {
  const TAG_HOME = 'src/services/tagAccess.js';
  const TAG_COUNTS = 'src/utils/tagUsage.js';
  const IMAGES = 'src/routes/images.js';
  const JOBS = 'src/routes/jobs.js';
  const PROJECTS = 'src/routes/projects.js';
  const PROMPT_DATA = 'src/routes/promptData.js';
  const TEXTS = 'src/routes/texts.js';
  const QUEUE = 'src/services/queueService.js';
  const BACKFILL = 'src/migrations/backfillConversationTags.js';
  const RESOLVERS = /\b(?:usableTagIds|usableTagIdsForUserId|resolveTagChange|resolveTagChangeForUserId)\b/;

  test('검사할 파일을 찾았다', () => {
    for (const file of [TAG_HOME, TAG_COUNTS, IMAGES, JOBS, PROJECTS, PROMPT_DATA, TEXTS, QUEUE, BACKFILL]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    expect(files.filter((file) => rel(file).startsWith('src/migrations/')).length).toBeGreaterThan(10);
  });

  test('푸는 함수를 부르는 파일은 정해져 있다 — 태그를 쓰는 자리 목록', () => {
    expect(filesWith(RESOLVERS)).toEqual([
      BACKFILL,      // 기동 때 대화에 프로젝트 태그를 채운다 — 대화 주인 기준
      IMAGES,        // 업로드 셋 · 콘텐츠 태그 고치기 넷
      JOBS,          // 새 대화에 프로젝트 태그를 단다 — 요청한 사람 기준
      PROJECTS,      // 가져온 문서에 태그를 단다 — 가져오는 사람 기준
      PROMPT_DATA,   // 만들기 · 고치기
      TEXTS,         // 올린 글 · 저장한 글의 만들기 · 고치기
      RUNS,          // 파이프라인 · 작업 절차의 글 단계가 남기는 대화 — 실행한 사람 기준
      QUEUE,         // 대기열 입구(작업 문서 · 대기열) · 워커(결과물)
      TAG_HOME,
    ]);
    const exported = /module\.exports = \{([^}]*)\}/.exec(read(TAG_HOME))[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
    expect(exported).toEqual(['TAG_SHAPE_MESSAGE', 'TagShapeError', 'resolveTagChange', 'resolveTagChangeForUserId', 'usableTagIds', 'usableTagIdsForUserId']);
  });

  // 자리마다 무엇으로 푸는지 — 한 자리가 빠지거나 다른 기준(요청한 사람 ↔ 문서 주인)으로 바뀌면 깨진다
  test('쓰는 자리마다 푸는 호출이 있다 — 주인이 요청한 사람이 아닐 수 있는 자리는 주인의 식별자로 푼다', () => {
    const calls = [
      // 업로드 셋은 폼 값을 한 함수로 읽어 넘긴다 — 쉼표로 이은 글을 자를 뿐, 꼴을 보는 규칙은 푸는 곳에만 있다
      [IMAGES, 'const parsedTags = await usableTagIds(req.user, formTagList(tags), ', 3],
      [IMAGES, "const formTagList = (value) => (typeof value === 'string' ? value.split(',').map((tag) => tag.trim()).filter((tag) => tag) : value);", 1],
      [IMAGES, 'const change = await resolveTagChange(req.user, ', 4],
      [PROMPT_DATA, "const newTags = await usableTagIds(req.user, tags, 'prompt data');", 1],
      [PROMPT_DATA, "const change = await resolveTagChange(req.user, promptData.tags, tags, 'prompt data tags');", 1],
      [TEXTS, 'tags: await usableTagIds(req.user, tags, ', 2],
      // 관리자가 남의 글을 고칠 수 있다 — 글 주인 기준
      [TEXTS, 'item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, ', 2],
      // 작업 주인 기준 — 재시도는 누가 누르든 주인이고, 워커는 대기열에 실린 주인을 읽는다
      [QUEUE, "const usableTags = await usableTagIdsForUserId(userId, inputData.tags, 'enqueue');", 1],
      [QUEUE, "mediaTags = await usableTagIdsForUserId(inputData.userId, inputData.tags, 'job result');", 1],
      // 대화 주인 기준 — 대화에 적힌 projectId 는 그 대화를 만든 요청이 적어 보낸 값이다
      [BACKFILL, "const usable = await usableTagIdsForUserId(group.userId, [group.tagId], 'conversation tag backfill');", 1],
      // 프로젝트에서 읽은 태그도 같은 곳이 정한다 — 새 대화는 요청한 사람, 글 단계가 남기는 대화는 실행한 사람 기준
      [JOBS, "const projectTagIds = await usableTagIds(req.user, project?.tagId ? [project.tagId] : [], 'conversation project tag');", 1],
      [RUNS, "const projectTagIds = await usableTagIdsForUserId(userId, destProject?.tagId ? [destProject.tagId] : [], 'pipeline conversation project tag');", 1],
      // 가져오기가 이름으로 찾았거나 만든 태그 — 가져오는 사람 기준
      [PROJECTS, "tags: await usableTagIds(req.user, docTagIds, 'project import document'),", 1],
    ];
    for (const [file, call, times] of calls) expect(`${file}: ${call} × ${countOf(read(file), call)}`).toBe(`${file}: ${call} × ${times}`);
    // 그 밖의 호출은 없다
    const total = (file) => (read(file).match(/\b(?:usableTagIds|usableTagIdsForUserId|resolveTagChange|resolveTagChangeForUserId)\(/g) || []).length;
    expect([IMAGES, JOBS, PROJECTS, PROMPT_DATA, TEXTS, RUNS, QUEUE, BACKFILL].map((file) => `${file}: ${total(file)}`))
      .toEqual([`${IMAGES}: 7`, `${JOBS}: 1`, `${PROJECTS}: 1`, `${PROMPT_DATA}: 2`, `${TEXTS}: 4`, `${RUNS}: 1`, `${QUEUE}: 2`, `${BACKFILL}: 1`]);
    // 업로드의 태그 글을 자르는 코드는 그 함수 하나다
    expect(countOf(read(IMAGES), ".split(',')")).toBe(1);
  });

  // 풀려 나온 값을 담는 변수 — 아래 "태그 칸 이름이 나오는 자리"의 값 자리에 적히는 이름이다. 이름마다 **그 파일에서 나오는 횟수 전부**를
  // 고정한다: 푸는 호출로 받고(위에서 고정) · 태그 칸에 쓰고 · 횟수를 올리고 · 개수를 읽는 것이 전부다. 다른 값을 넣거나, 목록을 고치거나
  // (`usable.splice(…)`), 다른 변수에 옮겨 담으면 횟수가 달라진다
  const HOLDERS = [
    [IMAGES, 'parsedTags', 12],         // 업로드 셋 × (받는다 · 쓴다 · 개수를 읽는다 · 횟수를 올린다)
    [JOBS, 'projectTagIds', 2],         // 받는다 · 쓴다
    [PROMPT_DATA, 'newTags', 3],        // 받는다 · 쓴다 · 횟수를 올린다
    [RUNS, 'projectTagIds', 2],
    [QUEUE, 'usableTags', 3],           // 받는다 · 작업 문서에 쓴다 · 대기열에 싣는다
    [QUEUE, 'mediaTags', 6],            // 빈 목록으로 시작 · 받는다 · 쓴다 · 개수를 읽는다 둘 · 횟수를 올린다
    [BACKFILL, 'usable', 3],            // 받는다 · 개수를 읽는다 · 쓴다
  ];

  test('풀려 나온 값을 담은 변수는 받아서 쓰기만 한다 — 나오는 자리 수가 정해져 있다', () => {
    for (const [file, name, times] of HOLDERS) {
      const seen = (read(file).match(new RegExp(`\\b${name}\\b`, 'g')) || []).length;
      expect(`${file}: ${name} × ${seen}`).toBe(`${file}: ${name} × ${times}`);
    }
    // 값을 넣는 대입은 푸는 호출뿐이다 — 워커만 빈 목록으로 시작한다 (풀지 못하면 태그 없이 저장한다)
    for (const [file, name] of HOLDERS) {
      const assigned = read(file).match(new RegExp(`\\b${name}\\s*=[^=][^\\n]*`, 'g')) || [];
      const fromResolver = assigned.filter((line) => new RegExp(`^${name} = await (?:usableTagIds|usableTagIdsForUserId)\\(`).test(line));
      const expectedOthers = file === QUEUE && name === 'mediaTags' ? ['mediaTags = [];'] : [];
      expect(assigned.filter((line) => !fromResolver.includes(line))).toEqual(expectedOthers);
      expect(fromResolver.length).toBeGreaterThan(0);
    }
    // 태그를 고치는 자리의 결과(change)는 next 를 문서에 쓰는 것과 횟수에 넘기는 것이 전부다
    for (const [file, times] of [[IMAGES, 4], [PROMPT_DATA, 1]]) {
      const code = read(file);
      expect([file, countOf(code, 'change.next'), (code.match(/\.tags = change\.next;/g) || []).length]).toEqual([file, times, times]);
      expect([file, (code.match(/\bchange\b/g) || []).length]).toEqual([file, times * 3]);   // 받는다 · 횟수에 넘긴다 · next 를 쓴다
    }
  });

  // 태그 칸 이름이 나오는 자리 전부를 넷으로 나눈다. **문서의 태그 칸에 값을 쓰는 자리는 RESOLVED 뿐이고, 전부 푸는 곳이 돌려준 값이다.**
  // 새 자리가 걸리면 넷 가운데 어디인지 본다 — "풀지 않은 값을 문서에 쓴다"는 칸은 없다. 그런 자리는 표가 아니라 코드를 고친다
  const RESOLVED = {
    [BACKFILL]: [
      'ConversationJob.updateMany(…) ← tags: usable',
    ],
    [IMAGES]: [
      'audio.tags = change.next',
      'image.tags = change.next',
      'new UploadedAudio(…) ← tags: parsedTags',
      'new UploadedImage(…) ← tags: parsedTags',
      'new UploadedVideo(…) ← tags: parsedTags',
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
      'imageGenerationQueue.add(…) ← tags: usableTags',         // 입구 — 대기열
      "require('./historyService').create(…) ← inputData.tags: usableTags",   // 입구 — 작업 문서
    ],
  };
  // 빈 목록으로 만든다 (작업판 — 가져오기 · 만들기)
  const EMPTY = {
    [PROJECTS]: ['Workboard.create(…) ← tags: []'],
    'src/routes/workboards.js': ['new Workboard(…) ← tags: []'],
  };
  // 대기열 입구에 넘긴다 — 문서에 쓰지 않는다. 입구가 작업 주인 기준으로 전부 푼다 (QUEUE 의 세 자리)
  const HANDED = {
    'src/services/generationRequest.js': ['reverseUploadUrls(…) ← tags: Array.isArray(tags) ? tags : []'],   // 생성 요청의 태그
    [RUNS]: ['jobInput = ← tags: handedTags'],                  // 단계에 적힌 태그 뒤에 결과가 귀속되는 프로젝트의 태그 — 단계는 붙이기만 한다
  };
  // 문서에 쓰지 않는 자리 — 조회 조건 · 응답 · 표
  const NOT_WRITES = {
    [BACKFILL]: [
      'return ← tags: { $exists: false }',                      // 대상 조건 — 태그 칸이 없거나 빈 목록인 대화 (찾을 때와 쓸 때 같은 조건)
      'return ← tags: { $size: 0 }',
    ],
    [IMAGES]: [
      'buildMediaListFilter(…) ← tags: tags',                   // 목록 조건 — 내 콘텐츠를 태그로 거른다
      'listMediaPage(…) ← tags: tags',
      'validateListCondition(…) ← tags: tags',
    ],
    [JOBS]: [
      'UploadedText.find(…) ← tags: { $all: [project.tagId, worldviewTag._id] }',
    ],
    [PROJECTS]: [
      'UploadedText.find(…) ← tags: project.tagId._id',
      'excludeSequenceStepJobs(…) ← inputData.tags: project.tagId',
      'excludeSequenceStepJobs(…) ← tags: project.tagId',
      'filter = ← tags: project.tagId',
    ],
    'src/routes/tags.js': [
      'GeneratedImage.find(…) ← tags: { $in: tagIds }',         // 내 콘텐츠
      'PromptData.find(…) ← tags: { $in: tagIds }',
      'UploadedImage.find(…) ← tags: { $in: tagIds }',
      'res.json(…) ← tags: tags',                               // 응답 — 내 태그 목록
    ],
    [TEXTS]: [
      'filter.tags = tagList[0]',
      'filter.tags = { $all: tagList }',
    ],
    'src/services/jobDeletionService.js': [
      'return ← tags: [...new Set((d.tags || []).map(String))]',   // 지운 문서에 달려 있던 태그 — 횟수를 내릴 때
    ],
    'src/utils/mediaSearchFilter.js': [
      'SEARCH_SCOPE = ← tags: true',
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
      for (const [file, rows] of Object.entries(part)) expected[file] = [...(expected[file] || []), ...rows].sort();
    }
    expect(slotWrites(['tags', 'inputData.tags'])).toEqual(expected);
  });

  // 위의 표에서 "쓰는 자리"로 적은 줄마다 값 자리를 본다 — 푸는 호출을 바로 적었거나, 푸는 호출로만 채우는 변수(HOLDERS)다
  test('문서의 태그 칸에 쓰는 값은 전부 푸는 곳이 돌려준 값이다', () => {
    const valueOf = (row) => (row.includes(' ← ') ? row.slice(row.indexOf(': ', row.indexOf(' ← ')) + 2) : row.slice(row.indexOf(' = ') + 3));
    // 푸는 호출 하나가 값의 전부인가 — 여는 괄호의 짝이 닫히는 자리까지 본다 (호출 뒤에 `.concat(…)` · `.then(…)` 을 이으면 아니다)
    const closes = (text, open) => {
      let depth = 0;
      for (let i = open; i < text.length; i += 1) {
        if (text[i] === '(') depth += 1;
        else if (text[i] === ')' && (depth -= 1) === 0) return i;
      }
      return -1;
    };
    const isDirect = (value) => {
      const list = /^await (?:usableTagIds|usableTagIdsForUserId)\(/.exec(value);
      if (list) return closes(value, list[0].length - 1) === value.length - 1;
      const change = /^\(await (?:resolveTagChange|resolveTagChangeForUserId)\(/.exec(value);
      return Boolean(change) && value.slice(closes(value, change[0].length - 1) + 1) === ').next';
    };
    const rows = Object.entries(RESOLVED).flatMap(([file, list]) => list.map((row) => [file, row]));
    expect(rows.length).toBe(19);
    for (const [file, row] of rows) {
      const value = valueOf(row);
      const held = value === 'change.next' ? [IMAGES, PROMPT_DATA].includes(file) : HOLDERS.some(([at, name]) => at === file && name === value);
      expect(`${file}: ${row} → ${isDirect(value) || held ? '풀려 나온 값' : '풀지 않은 값'}`).toBe(`${file}: ${row} → 풀려 나온 값`);
    }
    // 판정이 실제로 가른다
    for (const fine of [
      "await usableTagIds(req.user, tags, 'x')",
      "await usableTagIdsForUserId(group.userId, [group.tagId], 'x')",
      "(await resolveTagChangeForUserId(item.userId, item.tags, tags, 'x')).next",
    ]) expect([fine, isDirect(fine)]).toEqual([fine, true]);
    for (const bad of [
      'tags', 'docTagIds', '[project.tagId]', 'req.body.tags',
      "[...await usableTagIds(req.user, tags, 'x'), extra]",
      "(await usableTagIds(req.user, tags, 'x')).concat(extra)",
      "await usableTagIds(req.user, tags, 'x').then((ids) => [...ids, extra])",
      "(await resolveTagChange(req.user, doc.tags, tags, 'x')).next.concat(extra)",
      "(await resolveTagChange(req.user, doc.tags, tags, 'x')).added",
    ]) expect([bad, isDirect(bad)]).toEqual([bad, false]);
    expect(valueOf('new UploadedImage(…) ← tags: parsedTags')).toBe('parsedTags');
    expect(valueOf("require('./historyService').create(…) ← inputData.tags: usableTags")).toBe('usableTags');
    expect(valueOf('image.tags = change.next')).toBe('change.next');
  });

  // 칸 이름을 글자로 넘겨 쓰는 꼴 — 위의 표가 보지 못하므로 통째로 막는다 (모델 파일 · scripts 까지)
  test("칸 이름을 글자로 넘기는 `.set('tags', …)` 꼴이 없다", () => {
    const SET_BY_NAME = /\.set\(\s*['"`](?:tags|inputData(?:\.[\w.]*)?|tagId|usageCount)['"`]/;
    expect(filesWith(SET_BY_NAME)).toEqual([]);
    for (const bad of ["this.set('tags', ids)", 'doc.set("inputData.tags", ids);', "job.set('inputData', body)", "tag.set('usageCount', 7)", "project.set(`tagId`, id)"]) expect(SET_BY_NAME.test(bad)).toBe(true);
    for (const fine of ["res.set('Cache-Control', 'no-store')", 'itemByKey.set(`${kindName}:${item._id}`, item)', "groups.set(key, { userId, tagId, ids: [] })"]) expect(SET_BY_NAME.test(fine)).toBe(false);
  });

  // 모델 파일은 위의 표에서 뺐다 (스키마 정의에 칸 이름이 나온다). 대신 거기서는 정의와 색인 말고는 칸 이름이 나오지 않게 하고,
  // 저장할 때 끼어드는 코드(훅 · 플러그인)가 태그 칸이 있는 모델에 생기면 알린다
  test('모델 파일에서 태그 칸 이름이 나오는 자리는 스키마 정의와 색인뿐이다 — 저장에 끼어드는 훅도 없다', () => {
    const inModels = slotWrites(['tags', 'inputData.tags', 'tagId'], { models: true });
    expect(Object.keys(inModels).sort()).toEqual([
      'ConversationJob', 'GeneratedAudio', 'GeneratedImage', 'GeneratedText', 'GeneratedVideo', 'ImageGenerationJob', 'Project', 'PromptData',
      'UploadedAudio', 'UploadedImage', 'UploadedText', 'UploadedVideo', 'Workboard',
    ].map((name) => `src/models/${name}.js`));
    const rows = Object.values(inModels).flat();
    expect(rows.filter((row) => !/^(?:new mongoose\.Schema\(…\)|\w+Schema\.index\(…\)) ← (?:tags|tagId): /.test(row))).toEqual([]);
    // 훅을 다는 모델 파일 — 태그 칸이 있는 모델은 여기 없다. 플러그인을 다는 코드는 어디에도 없다
    const HOOK = /\.(?:pre|post)\(\s*['"`[/]/;
    expect(filesWith(HOOK).filter((file) => file.startsWith('src/models/'))).toEqual(['src/models/Group.js', 'src/models/User.js']);
    expect(filesWith(/\.plugin\(/)).toEqual([]);
    for (const bad of ["schema.pre('save', function () {})", 'uploadedImageSchema.post("save", fn)', 'schema.pre([\'save\', \'validate\'], fn)', 'schema.pre(/^find/, fn)']) expect(HOOK.test(bad)).toBe(true);
  });

  test('태그 목록을 직접 고치는 코드가 없다 — 목록 전체를 풀려 나온 값으로 바꾼다', () => {
    const MUTATES = /\.tags\.(push|unshift|splice|addToSet|pull|set)\(|\$(addToSet|push)\s*:\s*\{\s*(['"]?)(inputData\.)?tags\b/;
    expect(filesWith(MUTATES)).toEqual([]);
    for (const bad of ['image.tags.push(tagId);', 'doc.tags.addToSet(id)', "await Model.updateOne({ _id }, { $addToSet: { tags: tagId } });", "{ $push: { 'inputData.tags': id } }"]) expect(MUTATES.test(bad)).toBe(true);
    // 태그를 지울 때 문서에서 떼는 것($pull)은 tagCleanup 의 일이다 — 넣는 것이 아니다
    expect(MUTATES.test('updateMany(filter, { $pull: { [tagField]: tagId } })')).toBe(false);
  });

  test('검사가 그 꼴을 실제로 잡는다 — 요청 값을 그대로 쓰면 목록에 없는 자리가 된다', () => {
    const scan = (code) => {
      const found = [];
      traverse(parse(code), {
        ObjectProperty(at) { if (at.node.key.name === 'tags' && !at.parentPath.isObjectPattern()) found.push(code.slice(at.node.value.start, at.node.value.end)); },
        AssignmentExpression(at) { if (at.node.left.property?.name === 'tags') found.push(code.slice(at.node.right.start, at.node.right.end)); },
      });
      return found;
    };
    expect(scan('const { tags } = req.body; const doc = new UploadedImage({ userId, tags });')).toEqual(['tags']);
    expect(scan('image.tags = Array.isArray(tags) ? tags : [];')).toEqual(['Array.isArray(tags) ? tags : []']);
    expect(scan('const { search, tags = 1 } = req.query;')).toEqual([]);
  });

  describe('사용 횟수', () => {
    // 태그 문서에 닿을 수 있는 파일 — 새 파일이 걸리면, 태그 문서를 쓰는가 · 횟수를 건드리는가를 보고 한 줄 더한다
    const TAG_MODEL_USERS = [
      'src/migrations/alignTagColorsV2.js',     // 색을 새 팔레트로 맞춘다 (조건 갱신 — 색 칸만)
      'src/migrations/ensureWorldviewTag.js',   // 사용자마다 세계관 태그를 만든다
      'src/routes/jobs.js',                     // 세계관 태그를 이름으로 찾는다 (읽기)
      'src/routes/projects.js',                 // 프로젝트 전용 태그를 만들고 지운다
      'src/routes/tags.js',                     // 내 태그 목록 · 만들기 · 이름과 색 고치기 · 지우기
      'src/services/backupCollections.js',      // 백업 대상 표
      'src/services/historyItems.js',           // populate 가 쓸 수 있게 모델을 올려 둔다
      'src/services/integrityService.js',       // 주인 없는 문서 찾기 표
      'src/services/pipelineRunService.js',
      TAG_HOME,                                 // 읽기 — 누구의 태그인가
      'src/utils/mediaSearchFilter.js',         // 내 태그를 이름으로 찾는다 (읽기)
      TAG_COUNTS,                               // 횟수
    ];

    test('태그 모델을 들이는 파일은 정해져 있다', () => {
      // 경로 글자를 본다 — 확장자를 붙였거나(`Tag.js`) 앞 경로가 달라도(`/app/src/models/Tag`) 걸린다
      expect(filesWith(/['"][^'"\n]*\/models\/Tag(\.js)?['"]/)).toEqual(TAG_MODEL_USERS);
      // 이름으로 꺼내 쓰는 길도 없다
      expect(filesWith(/\bmodel\(\s*['"]Tag['"]\s*\)|\bmodels\.Tag\b/)).toEqual([]);
    });

    test('횟수를 바꾸는 코드는 한 파일에만 있다', () => {
      expect(filesWith(/\$inc\s*:\s*\{\s*['"]?usageCount/)).toEqual([TAG_COUNTS]);
      // 태그 문서를 조건으로 고치거나 갈아 끼우는 호출 — 색을 맞추는 이관 하나와 횟수뿐이다
      expect(filesWith(/\bTag\.(updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|findOneAndReplace|replaceOne|bulkWrite|insertMany|collection|db)\b/))
        .toEqual(['src/migrations/alignTagColorsV2.js', TAG_COUNTS]);
      // 읽어 온 태그 문서에 요청 본문을 통째로 얹는 코드가 없다
      expect(filesWith(/Object\.assign\(\s*tag\b|\btag\.(set|overwrite|updateOne|replaceOne)\(/)).toEqual([]);
    });

    // 문서를 읽어 와 횟수 칸을 고치고 저장하는 꼴 (`doc.usageCount += 1` · `doc.usageCount = n` · `doc.usageCount++`).
    // 태그의 횟수는 이렇게 고치지 않는다 — 걸리는 자리는 각자 자기 문서의 횟수를 올리는 다른 모델의 메서드 둘뿐이다
    test('횟수 칸에 대입하는 코드는 정해져 있다 — 태그의 것은 없다', () => {
      const assigned = {};
      for (const file of files) {
        const code = read(file);
        if (!code.includes('usageCount')) continue;
        const found = [];
        const isCount = (node) => node.type === 'MemberExpression' && (node.computed ? node.property.value === 'usageCount' : node.property.name === 'usageCount');
        traverse(parse(code), {
          AssignmentExpression(at) { if (isCount(at.node.left)) found.push(code.slice(at.node.start, at.node.end)); },
          UpdateExpression(at) { if (isCount(at.node.argument)) found.push(code.slice(at.node.start, at.node.end)); },
        });
        if (found.length > 0) assigned[rel(file)] = found;
      }
      expect(assigned).toEqual({
        'src/models/PromptData.js': ['this.usageCount += 1'],   // 프롬프트 데이터를 쓴 횟수
        'src/models/Workboard.js': ['this.usageCount += 1'],    // 작업판을 쓴 횟수
      });
      expect(read('src/models/Tag.js')).not.toMatch(/schema\.(methods|statics)\b/i);
    });

    // 태그 모델을 들이는 파일에서 객체에 횟수 칸을 적는 자리 전부 (만들 때 값을 넣는 꼴 · 조건 갱신 · 정렬)
    test('태그 모델을 들이는 파일에서 횟수 칸을 적는 자리는 정해져 있다 — 태그를 만드는 자리는 횟수를 적지 않는다', () => {
      const table = slotWrites(['usageCount']);
      expect(Object.fromEntries(TAG_MODEL_USERS.filter((file) => table[file]).map((file) => [file, table[file]]))).toEqual({
        'src/routes/projects.js': [
          'Workboard.create(…) ← usageCount: 0',                // 작업판 가져오기 — 작업판의 횟수
        ],
        'src/routes/tags.js': [
          'Tag.find(filter) .sort(…) ← usageCount: -1',         // 정렬 조건
          'Tag.find({ userId: req.user._id }) .sort(…) ← usageCount: -1',
        ],
        [TAG_COUNTS]: [
          'Tag.updateMany(…) ← usageCount: -1',                 // 횟수 — 이 파일의 일
          'Tag.updateMany(…) ← usageCount: times',
          'Tag.updateOne(…) ← usageCount: -count',
        ],
      });
    });

    test('올릴 때는 풀려 나온 값만 넘기고, 내릴 때는 문서에 달려 있던 태그만 넘긴다', () => {
      expect(filesWith(/\b(incrementTagCounts|applyTagCountChange)\(/)).toEqual([IMAGES, PROMPT_DATA, QUEUE, TAG_COUNTS]);
      const calls = [
        [IMAGES, 'await incrementTagCounts(parsedTags);', 3],
        [IMAGES, 'await applyTagCountChange(change);', 4],
        [IMAGES, '.tags || [] });', 4],                                    // 단건 삭제 넷 — 그 문서의 태그
        [PROMPT_DATA, 'await incrementTagCounts(newTags);', 1],
        [PROMPT_DATA, 'await applyTagCountChange(change);', 1],
        [PROMPT_DATA, 'await applyTagCountChange({ removed: promptData.tags || [] });', 1],
        [QUEUE, 'await incrementTagCounts(mediaTags, savedItems.length);', 1],
      ];
      for (const [file, call, times] of calls) expect(`${file}: ${call} × ${countOf(read(file), call)}`).toBe(`${file}: ${call} × ${times}`);
      const total = (file) => (read(file).match(/\b(?:incrementTagCounts|applyTagCountChange)\(/g) || []).length;
      expect([IMAGES, PROMPT_DATA, QUEUE].map((file) => `${file}: ${total(file)}`)).toEqual([`${IMAGES}: 11`, `${PROMPT_DATA}: 3`, `${QUEUE}: 1`]);
      expect(read(IMAGES).match(/await applyTagCountChange\(\{ removed: (image|video|audio)\.tags \|\| \[\] \}\);/g)).toHaveLength(4);
    });
  });

  // "읽을 수 있는 프로젝트의 태그"의 전제 — 프로젝트의 태그 칸은 서버가 방금 만든 태그로만 채운다
  describe('프로젝트의 태그 칸은 요청 값으로 쓰이지 않는다', () => {
    test('태그 칸에 값을 넣는 자리는 둘이다 — 만들기와 가져오기, 둘 다 방금 만든 내 태그', () => {
      expect(slotWrites(['tagId'])).toEqual({
        [BACKFILL]: [
          'groups.set(…) ← tagId: tagId',                       // 묶음 표 — 프로젝트에서 읽은 태그를 들고 있다 (프로젝트에 쓰지 않는다)
        ],
        'src/routes/projects.js': [
          'Project.create(…) ← tagId: created.tag._id',         // 가져오기 — 방금 만든 태그
          'Project.findOne(…) ← tagId: req.params.tagId',       // 조회 조건
          'new Project(…) ← tagId: tag._id',                    // 만들기 — 방금 만든 태그
        ],
        'src/routes/texts.js': [
          'Project.find(…) ← tagId: { $in: tagList }',          // 조회 조건
        ],
        [TAG_HOME]: [
          'Project.find(…) ← tagId: { $in: others }',           // 조회 조건
        ],
      });
    });

    // 푸는 곳은 "문서 주인의 태그"를 프로젝트를 보지 않고 받는다. 프로젝트의 태그가 프로젝트를 만든 사람의 것이 아니면 그 둘이 갈린다 —
    // 태그를 만드는 자리마다 주인은 만드는 사람 자신이고, 프로젝트 태그 표시는 프로젝트를 만드는 두 자리에서만 붙는다
    test('태그는 만드는 사람의 것으로 만들고, 프로젝트의 태그와 프로젝트는 같은 사람의 것이다', () => {
      const table = slotWrites(['userId', 'isProjectTag']);
      const made = (file) => (table[file] || []).filter((row) => /^(?:new Tag|Tag\.create|new Project|Project\.create)\(…\) ← /.test(row));
      expect(Object.fromEntries(Object.keys(table).filter((file) => made(file).length > 0).map((file) => [file, made(file)]))).toEqual({
        'src/migrations/ensureWorldviewTag.js': [
          'Tag.create(…) ← userId: user._id',                  // 사용자마다 세계관 태그 — 그 사용자의 것
        ],
        'src/routes/projects.js': [
          'Project.create(…) ← userId: req.user._id',          // 가져오기 — 프로젝트
          'Tag.create(…) ← isProjectTag: true',                // 가져오기 — 프로젝트 태그
          'Tag.create(…) ← userId: req.user._id',              // 가져오기 — 프로젝트 태그 · 분류 태그 (둘 다 가져오는 사람의 것)
          'new Project(…) ← userId: req.user._id',             // 만들기 — 프로젝트
          'new Tag(…) ← isProjectTag: true',                   // 만들기 — 프로젝트 태그
          'new Tag(…) ← userId: req.user._id',
        ],
        'src/routes/tags.js': [
          'Tag.create(…) ← userId: userId',                    // 기본 태그를 이름으로 찾거나 만든다 — 부른 사람의 것
          'new Tag(…) ← userId: req.user._id',                 // 내 태그 만들기
        ],
      });
      // 태그를 만드는 자리는 위가 전부다
      expect(filesWith(/\bnew Tag\(|\bTag\.(?:create|insertMany)\(/)).toEqual(['src/migrations/ensureWorldviewTag.js', 'src/routes/projects.js', 'src/routes/tags.js']);
      // 만든 뒤에 프로젝트 태그 표시를 붙이거나 태그의 주인을 바꾸는 대입이 없다 (태그 문서의 조건 갱신은 "횟수를 바꾸는 코드"에서 고정한다)
      expect(Object.values(table).flat().filter((row) => /\.isProjectTag = /.test(row))).toEqual([]);
      expect(filesWith(/\btag\w*\.userId\s*=[^=]/i)).toEqual([]);
    });

    test('프로젝트 문서를 조건으로 고치거나 요청 본문을 통째로 얹는 코드가 없다', () => {
      expect(filesWith(/\bProject\.(updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|replaceOne|bulkWrite|insertMany)\(/)).toEqual([]);
      expect(filesWith(/Object\.assign\(\s*project\b|\bproject\.set\(|\bproject\.overwrite\(/)).toEqual([]);
    });
  });
});
