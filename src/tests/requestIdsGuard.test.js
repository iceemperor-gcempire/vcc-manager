/**
 * 요청으로 받은 식별자는 부른 사람이 쓸 수 있는 범위에서만 풀린다 (#1428) — 소스를 읽어 그 구조를 고정한다.
 *
 * **문서.** 푸는 범위는 식별자가 어디서 왔는지가 정한다 (src/services/containerDocAccess.js):
 *   - 요청이 고른 식별자 → 요청한 사람의 문서 (loadRequesterContextDocs · loadRequesterSystemPromptDoc)
 *   - 정의에 적힌 식별자 → 컨테이너 범위 (createProjectDocSource — 파이프라인 단계, #923)
 * 컨테이너 범위를 요청이 고른 식별자에 쓰면 "프로젝트를 읽을 수 있다"가 "주인의 문서를 고를 수 있다"가 된다.
 *
 * **태그.** 문서에 다는 태그는 그 문서 주인의 태그와 주인이 읽을 수 있는 프로젝트의 태그뿐이다 (src/services/tagAccess.js):
 *   - 요청의 태그를 문서에 쓰는 자리(콘텐츠 라우트 열셋 · 대기열 입구 · 워커)는 그 파일의 함수가 돌려준 값만 쓴다.
 *     요청이 적어 보낸 값에서 태그를 끌어내는 자리도 같다 — 기동 때 대화에 프로젝트 태그를 채우는 이관은 대화 주인 기준으로 푼다
 *   - 태그 사용 횟수를 바꾸는 코드는 src/utils/tagUsage.js 에만 있고, 올릴 때는 풀려 나온 값만 넘긴다
 *   - "읽을 수 있는 프로젝트의 태그"가 성립하려면 프로젝트의 태그 칸이 요청 값으로 쓰이지 않아야 한다 — 쓰는 자리 둘을 고정한다
 *   - **이 규칙 밖**: 백업 복원 (관리자 · 로그인 세션 전용). 문서를 파일에 적힌 대로 통째로 되돌리는 일이라 태그 · 횟수 · 프로젝트의
 *     태그 칸도 파일의 값 그대로 쓴다. 필드 이름이 코드에 드러나지 않아 아래 검사에도 걸리지 않는다
 *
 * 동작은 containerDocAccess.test.js · jobsGeneratePromptDocs.test.js · tagAccess.test.js · tagIntakeRoutes.test.js ·
 * queueTagAccess.test.js 가 본다. 여기는 **새 길이 생겼을 때 알리는 자리**다 — 범위를 넓히는 함수를 부르는 파일이 늘거나,
 * 문서 본문을 읽는 파일이 늘거나, 태그 칸에 값을 넣는 자리가 늘면 깨진다. 깨지면 목록에 한 줄 더하기 전에
 * 그 식별자가 어디서 오는지(요청인가 정의인가 서버가 정한 값인가)부터 본다. 글자 꼴을 보는 검사라 돌려 쓴 코드는 놓칠 수 있다.
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');
const filesWith = (pattern) => files.filter((file) => pattern.test(read(file))).map(rel).sort();
const countOf = (source, text) => source.split(text).length - 1;

const DOC_HOME = 'src/services/containerDocAccess.js';
const RUNS = 'src/services/pipelineRunService.js';

test('검사할 파일을 찾았다', () => {
  expect(files.length).toBeGreaterThan(150);
  for (const file of [DOC_HOME, RUNS]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
  expect(files.filter((file) => rel(file).startsWith('src/routes/')).length).toBeGreaterThan(20);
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
      'resolveProjectTag',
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
      'const destTagId = resolveProjectTag({ viewer: req.user, project });',
    ]) expect(CONTAINER_SCOPE.test(fine)).toBe(false);
  });

  // 문서 본문에 닿는 파일 — 새 파일이 걸리면, 식별자로 읽는가 · 누구의 문서로 좁히는가를 보고 한 줄 더한다
  test('사용자 문서 모델(UploadedText)을 들이는 파일은 정해져 있다', () => {
    // 경로 글자를 본다 — require 로 바로 들이는 곳과, 모델 경로를 표에 적어 두고 들이는 곳(tagCleanup) 모두 걸린다
    expect(filesWith(/['"][./]+\/models\/UploadedText['"]/)).toEqual([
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
 * 스키마(src/models)는 보지 않는다. 기동 때 도는 이관 스크립트(src/migrations)는 본다 — 거기서도 문서에 태그를 쓴다.
 * 잡지 못하는 꼴: 계산된 이름(`obj[name] = …`), `doc.set('tags', …)`. 배열을 직접 고치는 꼴은 아래에서 따로 막는다.
 * @returns {Record<string, string[]>} 파일 → 자리 목록 (정렬, 겹치는 것은 한 번)
 */
function slotWrites(names) {
  const table = {};
  for (const file of files) {
    if (rel(file).startsWith('src/models/')) continue;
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
  const PROMPT_DATA = 'src/routes/promptData.js';
  const TEXTS = 'src/routes/texts.js';
  const QUEUE = 'src/services/queueService.js';
  const BACKFILL = 'src/migrations/backfillConversationTags.js';

  test('검사할 파일을 찾았다', () => {
    for (const file of [TAG_HOME, TAG_COUNTS, IMAGES, PROMPT_DATA, TEXTS, QUEUE, BACKFILL]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
    expect(files.filter((file) => rel(file).startsWith('src/migrations/')).length).toBeGreaterThan(10);
  });

  test('푸는 함수를 부르는 파일은 정해져 있다 — 받는 자리 목록', () => {
    expect(filesWith(/\b(usableTagIds|usableTagIdsForUserId|resolveTagChange|resolveTagChangeForUserId)\b/)).toEqual([
      BACKFILL,      // 기동 때 대화에 프로젝트 태그를 채운다 — 대화 주인 기준
      IMAGES,        // 업로드 셋 · 콘텐츠 태그 고치기 넷
      PROMPT_DATA,   // 만들기 · 고치기
      TEXTS,         // 올린 글 · 저장한 글의 만들기 · 고치기
      QUEUE,         // 대기열 입구(작업 문서 · 대기열) · 워커(결과물)
      TAG_HOME,
    ]);
    const exported = /module\.exports = \{([^}]*)\}/.exec(read(TAG_HOME))[1].split(',').map((name) => name.trim()).filter(Boolean).sort();
    expect(exported).toEqual(['TAG_SHAPE_MESSAGE', 'TagShapeError', 'resolveTagChange', 'resolveTagChangeForUserId', 'usableTagIds', 'usableTagIdsForUserId']);
  });

  // 자리마다 무엇으로 푸는지 — 한 자리가 빠지거나 다른 기준(요청한 사람 ↔ 문서 주인)으로 바뀌면 깨진다
  test('받는 자리마다 푸는 호출이 있다 — 주인이 요청한 사람이 아닐 수 있는 자리는 주인의 식별자로 푼다', () => {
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
    ];
    for (const [file, call, times] of calls) expect(`${file}: ${call} × ${countOf(read(file), call)}`).toBe(`${file}: ${call} × ${times}`);
    // 그 밖의 호출은 없다
    const total = (file) => (read(file).match(/\b(?:usableTagIds|usableTagIdsForUserId|resolveTagChange|resolveTagChangeForUserId)\(/g) || []).length;
    expect([IMAGES, PROMPT_DATA, TEXTS, QUEUE, BACKFILL].map((file) => `${file}: ${total(file)}`))
      .toEqual([`${IMAGES}: 7`, `${PROMPT_DATA}: 2`, `${TEXTS}: 4`, `${QUEUE}: 2`, `${BACKFILL}: 1`]);
    // 업로드의 태그 글을 자르는 코드는 그 함수 하나다
    expect(countOf(read(IMAGES), ".split(',')")).toBe(1);
    // 풀어 낸 값을 담은 변수에 다른 값을 다시 넣지 않는다
    for (const [file, name, times] of [[IMAGES, 'parsedTags', 3], [PROMPT_DATA, 'newTags', 1], [QUEUE, 'usableTags', 1], [QUEUE, 'mediaTags', 2], [BACKFILL, 'usable', 1]]) {
      const assigned = (read(file).match(new RegExp(`\\b${name}\\s*=[^=]`, 'g')) || []).length;
      expect(`${file}: ${name} × ${assigned}`).toBe(`${file}: ${name} × ${times}`);
    }
    expect(read(QUEUE)).toContain('let mediaTags = [];');   // 워커는 풀지 못하면 빈 목록으로 저장한다 — 둘째 대입이 위의 호출이다
  });

  // 태그 칸에 값을 넣는 자리 전부. 새 자리가 걸리면 그 값이 어디서 오는지 보고 한 줄 더한다:
  //   풀려 나온 값(tagAccess) · 서버가 정한 값(프로젝트의 태그 · 방금 만든 태그 · 빈 목록) · 조회 조건 · 입구로 넘기는 값
  test('태그 칸에 값을 넣는 자리는 정해져 있다', () => {
    expect(slotWrites(['tags', 'inputData.tags'])).toEqual({
      [BACKFILL]: [
        'ConversationJob.find(…) ← tags: { $exists: false }',   // 조회 조건 — 태그가 빈 대화
        'ConversationJob.find(…) ← tags: { $size: 0 }',
        'ConversationJob.updateMany(…) ← tags: usable',         // 풀려 나온 값
      ],
      [IMAGES]: [
        'audio.tags = change.next',                             // 풀려 나온 값
        'buildMediaListFilter(…) ← tags: tags',                 // 목록 조건 — 내 콘텐츠를 태그로 거른다 (쓰지 않는다)
        'image.tags = change.next',
        'listMediaPage(…) ← tags: tags',                        // 목록 조건
        'new UploadedAudio(…) ← tags: parsedTags',              // 풀려 나온 값
        'new UploadedImage(…) ← tags: parsedTags',
        'new UploadedVideo(…) ← tags: parsedTags',
        'validateListCondition(…) ← tags: tags',                // 목록 조건
        'video.tags = change.next',
      ],
      'src/routes/jobs.js': [
        'UploadedText.find(…) ← tags: { $all: [project.tagId, worldviewTag._id] }',   // 조회 조건
        'historyService.create(…) ← tags: projectTagIds',       // 서버가 정한 값 — 읽을 수 있는 프로젝트의 태그 (resolveProjectTag)
      ],
      'src/routes/projects.js': [
        'UploadedText.create(…) ← tags: docTagIds',             // 서버가 정한 값 — 가져오기가 방금 만든 내 태그
        'UploadedText.find(…) ← tags: project.tagId._id',       // 조회 조건
        'Workboard.create(…) ← tags: []',
        'excludeSequenceStepJobs(…) ← inputData.tags: project.tagId',   // 조회 조건
        'excludeSequenceStepJobs(…) ← tags: project.tagId',
        'filter = ← tags: project.tagId',
      ],
      [PROMPT_DATA]: [
        'new PromptData(…) ← tags: newTags',                    // 풀려 나온 값
        'promptData.tags = change.next',
      ],
      'src/routes/tags.js': [
        'GeneratedImage.find(…) ← tags: { $in: tagIds }',       // 조회 조건 (내 콘텐츠)
        'PromptData.find(…) ← tags: { $in: tagIds }',
        'UploadedImage.find(…) ← tags: { $in: tagIds }',
        'res.json(…) ← tags: tags',                             // 응답 — 내 태그 목록
      ],
      [TEXTS]: [
        "GeneratedText.create(…) ← tags: await usableTagIds(req.user, tags, 'generated text')",   // 풀려 나온 값
        "UploadedText.create(…) ← tags: await usableTagIds(req.user, tags, 'uploaded text')",
        'filter.tags = tagList[0]',                             // 조회 조건
        'filter.tags = { $all: tagList }',
        "item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'generated text tags')).next",   // 풀려 나온 값
        "item.tags = (await resolveTagChangeForUserId(item.userId, item.tags, tags, 'uploaded text tags')).next",
      ],
      'src/routes/workboards.js': [
        'new Workboard(…) ← tags: []',
      ],
      'src/services/generationRequest.js': [
        'reverseUploadUrls(…) ← tags: Array.isArray(tags) ? tags : []',   // 입구로 넘기는 값 — 입구가 푼다
      ],
      'src/services/jobDeletionService.js': [
        'return ← tags: [...new Set((d.tags || []).map(String))]',        // 지운 문서에 달려 있던 태그 — 횟수를 내릴 때
      ],
      'src/services/pipelineRunService.js': [
        'jobInput = ← tags: mergedTags',                        // 입구로 넘기는 값 — 입구가 푼다
        "require('./historyService').create(…) ← tags: projectTagIds",    // 서버가 정한 값 — 읽을 수 있는 프로젝트의 태그
      ],
      [QUEUE]: [
        'generatedData = ← tags: mediaTags',                    // 풀려 나온 값 (워커)
        'imageGenerationQueue.add(…) ← tags: usableTags',       // 풀려 나온 값 (입구 — 대기열)
        "require('./historyService').create(…) ← inputData.tags: usableTags",   // 풀려 나온 값 (입구 — 작업 문서)
      ],
      'src/utils/mediaSearchFilter.js': [
        'SEARCH_SCOPE = ← tags: true',
        'filter.tags = { $in: ids }',                           // 조회 조건
        'or.push(…) ← tags: { $in: matched.map((t) => t._id) }',
      ],
      'src/utils/projectCounts.js': [
        'GeneratedAudio.countDocuments(…) ← tags: tagId',       // 조회 조건
        'GeneratedImage.countDocuments(…) ← tags: tagId',
        'GeneratedVideo.countDocuments(…) ← tags: tagId',
        'ImageGenerationJob.countDocuments(…) ← inputData.tags: tagId',
        'PromptData.countDocuments(…) ← tags: tagId',
      ],
    });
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
      expect(filesWith(/['"][./]+\/models\/Tag['"]/)).toEqual(TAG_MODEL_USERS);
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

    test('프로젝트 문서를 조건으로 고치거나 요청 본문을 통째로 얹는 코드가 없다', () => {
      expect(filesWith(/\bProject\.(updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|replaceOne|bulkWrite|insertMany)\(/)).toEqual([]);
      expect(filesWith(/Object\.assign\(\s*project\b|\bproject\.set\(|\bproject\.overwrite\(/)).toEqual([]);
    });
  });
});
