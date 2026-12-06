/**
 * 요청으로 받은 식별자는 부른 사람이 쓸 수 있는 범위에서만 풀린다 (#1428) — 소스를 읽어 그 구조를 고정한다.
 *
 * **문서.** 푸는 범위는 식별자가 어디서 왔는지가 정한다 (src/services/containerDocAccess.js):
 *   - 요청이 고른 식별자 → 요청한 사람의 문서 (loadRequesterContextDocs · loadRequesterSystemPromptDoc)
 *   - 정의에 적힌 식별자 → 컨테이너 범위 (createProjectDocSource — 파이프라인 단계, #923)
 * 컨테이너 범위를 요청이 고른 식별자에 쓰면 "프로젝트를 읽을 수 있다"가 "주인의 문서를 고를 수 있다"가 된다.
 *
 * 동작은 containerDocAccess.test.js · jobsGeneratePromptDocs.test.js 가 본다. 여기는 **새 길이 생겼을 때 알리는 자리**다 —
 * 범위를 넓히는 함수를 부르는 파일이 늘거나, 문서 본문을 읽는 파일이 늘면 깨진다. 깨지면 목록에 한 줄 더하기 전에
 * 그 식별자가 어디서 오는지(요청인가 정의인가)부터 본다. 글자 꼴을 보는 검사라 돌려 쓴 코드는 놓칠 수 있다.
 */
const fs = require('fs');
const path = require('path');
const { ROOT, listSourceFiles } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');
const filesWith = (pattern) => files.filter((file) => pattern.test(read(file))).map(rel).sort();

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
