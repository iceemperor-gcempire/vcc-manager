/**
 * 첨부로 넘어온 미디어 id 는 한 곳에서 꺼내고, 읽기 직전에 소유를 확인한다 (#1422) — 소스를 읽어 그 구조를 고정한다.
 *
 * 값에서 id 를 꺼내는 코드가 확인하는 쪽 · 사전 검사 · 워커에 따로 있었고 규칙이 서로 달랐다.
 * 영상 칸에 `{ imageId: 남의 영상 }` 을 넣으면 확인은 "첨부 없음"으로 보고 워커는 그 파일을 읽어 밖으로 보냈다.
 * 규칙은 src/services/attachmentOwnership.js 한 곳에 두고, 다른 파일에 같은 일을 하는 코드가 다시 생기면 여기서 깨진다.
 */
const fs = require('fs');
const path = require('path');
const { ROOT, listSourceFiles } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');

const HOME = 'src/services/attachmentOwnership.js';
const WORKER = 'src/services/queueService.js';

test('검사할 파일을 찾았다', () => {
  expect(files.length).toBeGreaterThan(150);
  for (const file of [HOME, WORKER]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
});

describe('값에서 id 를 꺼내는 코드는 한 곳에만 있다', () => {
  test('여러 칸을 차례로 읽어 id 를 고르는 코드가 다른 파일에 없다 (`x.videoId || x.imageId || x` 같은 꼴)', () => {
    const pattern = /\.\??(imageId|videoId|audioId)\s*(\|\||\?\?)|(\|\||\?\?)\s*[\w.?[\]]+\.\??(imageId|videoId|audioId)\b/;
    const offenders = files.filter((file) => rel(file) !== HOME && pattern.test(read(file))).map(rel);
    expect(offenders).toEqual([]);
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    const pattern = /\.\??(imageId|videoId|audioId)\s*(\|\||\?\?)|(\|\||\?\?)\s*[\w.?[\]]+\.\??(imageId|videoId|audioId)\b/;
    for (const bad of [
      'const id = fieldValue.videoId || fieldValue.imageId || fieldValue;',
      'return entry?.imageId || entry;',
      'const id = it.imageId ?? it;',
      "const id = typeof it === 'object' ? (it._id || it.imageId) : it;",
    ]) expect(pattern.test(bad)).toBe(true);
    for (const fine of ['turnAttachments = loaded.map((v) => ({ imageId: v.imageId, url: v.url }));', 'const ids = attachments.map((a) => a.imageId).filter(Boolean);']) expect(pattern.test(fine)).toBe(false);
  });

  test('첨부를 읽는 파일들은 id 칸 이름을 직접 읽지 않는다', () => {
    for (const file of [WORKER, 'src/services/videoAudioGuard.js', 'src/services/imageOrientationGuard.js']) {
      expect(`${file}: ${/\.\??(imageId|videoId|audioId)\b/.test(read(file))}`).toBe(`${file}: false`);
      expect(read(file)).toMatch(/require\('\.\/attachmentOwnership'\)/);
    }
  });
});

describe('워커는 허용된 소유자의 미디어만 읽는다', () => {
  const worker = read(WORKER);

  test('미디어 문서를 직접 찾지 않는다 — loadAttachmentDoc 으로만', () => {
    expect(worker).not.toMatch(/\b(Generated|Uploaded)(Image|Video|Audio)\.(find|findOne|findById|findByIdAndUpdate|findOneAndUpdate)\(/);
    expect(worker).not.toMatch(/require\('\.\.\/models\/Uploaded(Image|Video|Audio)'\)/);
    expect(worker).not.toMatch(/mediaModels/);
  });

  test('파일을 읽는 자리 수 = 읽기 직전 조회 수 — 새로 읽는 자리가 생기면 소유 확인을 함께 넣는다', () => {
    const reads = (worker.match(/fs\.promises\.readFile\(|fs\.readFileSync\(|fs\.createReadStream\(/g) || []).length;
    const lookups = (worker.match(/await loadAttachmentDoc\(/g) || []).length;
    expect(reads).toBe(4);
    expect(lookups).toBe(4);
    // 조회에는 늘 허용 소유자를 넘긴다
    expect(worker.match(/await loadAttachmentDoc\('(image|video|audio)', \w+, owners\)/g)).toHaveLength(4);
  });

  test('허용 소유자는 대기열 데이터에서 읽고(입력이 아니다), 처리기에 넘긴다', () => {
    expect(worker).toMatch(/const attachmentOwners = resolveAttachmentOwners\(job\.data\.attachmentOwnerIds, inputData\?\.userId\);/);
    expect(worker).toMatch(/handler\(\{ workboardData, inputData, job, jobId, signal: aborter\.signal, attachmentOwners \}\)/);
    const readers = files.filter((file) => /job\.data\.attachmentOwnerIds/.test(read(file))).map(rel);
    expect(readers).toEqual([WORKER]);
  });
});

describe('허용 소유자는 서버가 정한다', () => {
  test('요청 · 입력에서 읽는 곳이 없다', () => {
    const offenders = files
      .filter((file) => /\b(req\.(body|query|params)|body|inputData|additionalParams|input)\??\.attachmentOwnerIds\b/.test(read(file)))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  test('작업을 대기열에 넣는 곳은 정해져 있다 — 새 길이 생기면 허용 소유자를 어떻게 넘길지 정하고 여기에 적는다', () => {
    const callers = files.filter((file) => rel(file) !== WORKER && /\baddImageGenerationJob\(/.test(read(file))).map(rel).sort();
    expect(callers).toEqual(['src/routes/jobs.js', 'src/services/generationRequest.js', 'src/services/pipelineRunService.js']);
    // 세 곳 모두 범위를 정해 넘긴다: 생성은 요청자(관리자만 가리지 않음), 재시도는 작업 주인, 파이프라인 · 작업 절차는 실행 종류가 정한 범위
    expect(read('src/services/generationRequest.js')).toMatch(/const attachmentOwners = user\.isAdmin \? ANY_OWNER : \[user\._id\];/);
    expect(read('src/services/generationRequest.js')).toMatch(/addImageGenerationJob\(user\._id, workboardId, reverseUploadUrls\(inputData\), \{ attachmentOwnerIds: attachmentOwners \}\);/);
    expect(read('src/routes/jobs.js')).toMatch(/const retryOwners = \[job\.userId\];/);
    expect(read('src/routes/jobs.js')).toMatch(/\{ attachmentOwnerIds: retryOwners \}/);
    expect(read('src/services/pipelineRunService.js')).toMatch(/addImageGenerationJob\(userId, workboard\._id, jobInput, \{ \.\.\.\(ctx\.jobMarker \|\| \{\}\), attachmentOwnerIds \}\);/);
  });

  test('대기열에 넣는 자리의 거절은 정해 둔 오류 종류다 — 생성 요청이 그 종류로 알아보고 검증 실패로 돌려준다', () => {
    expect(read(WORKER)).toMatch(/if \(unusable\.length > 0\) throw new AttachmentRefusedError\(unusable\);/);
    const request = read('src/services/generationRequest.js');
    expect(request).toMatch(/if \(error instanceof AttachmentRefusedError\) \{\s*throw new GenerationRequestError\(400,/);
    // 상태 값이나 문구로 가려내지 않는다
    expect(request).not.toMatch(/error\.status === 400|\.message\.(includes|startsWith|match)\(/);
  });

  test('대기열에 넣는 자리가 그 입력으로 다시 확인한다', () => {
    const worker = read(WORKER);
    const check = worker.indexOf("findUnusableAttachments({ workboard, inputData, ownerIds: attachmentOwners, label: 'enqueue' })");
    const add = worker.indexOf("imageGenerationQueue.add('generateImage'");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(add);
  });
});

// 소유 확인과 워커 사이에 첨부의 내용(영상의 오디오 트랙 · 이미지 크기)을 읽는 사전 검사가 있다. 예전에는 이 검사들이 미디어 모델을
// 직접, 소유를 가리지 않고 찾았다 — 판 설정에 따라 확인이 보지 않은 칸의 값으로 남의 미디어를 열었다 (#1422)
describe('첨부의 내용을 읽는 사전 검사도 허용된 소유자의 미디어만 읽는다', () => {
  const GUARDS = ['src/services/videoAudioGuard.js', 'src/services/imageOrientationGuard.js'];
  const MEDIA_IMPORT = /require\(['"]\.\.\/models\/((?:Uploaded|Generated)(?:Image|Video|Audio)|mediaModels)['"]\)/g;
  const MEDIA_QUERY = /\b(?:Uploaded|Generated)(?:Image|Video|Audio)\.(?:find\w*|updateOne|updateMany|deleteOne|deleteMany|countDocuments|aggregate|exists|distinct)\(/g;

  test.each(GUARDS)('%s — 미디어 모델을 들이지 않고, 문서는 loadAttachmentDoc 으로만 받는다', (file) => {
    const source = read(file);
    expect([...source.matchAll(MEDIA_IMPORT)].map((m) => m[1])).toEqual([]);
    expect([...source.matchAll(MEDIA_QUERY)].map((m) => m[0])).toEqual([]);
    expect(source).not.toMatch(/\.find(ById|One)\(/);   // 배열의 find 는 괜찮다 — 문서 조회만 막는다
    expect(source.match(/await loadAttachmentDoc\('(image|video)', \w+, ownerIds\)/g)).toHaveLength(1);
  });

  test('무음 영상 검사는 판의 영상 칸만 본다 — 이름만으로 칸을 지어내지 않는다', () => {
    const source = read('src/services/videoAudioGuard.js');
    expect(source).toMatch(/fields\.find\(\(f\) => f\.name === field\.audioOfVideoField && f\.type === 'video'\)/);
    expect(source).not.toMatch(/\{ name: field\.audioOfVideoField, type: 'video' \}/);
  });

  test.each([
    ['src/services/generationRequest.js', 'attachmentOwners'],
    ['src/routes/jobs.js', 'retryOwners'],
  ])('%s — 소유 확인 · 사전 검사 · 대기열이 같은 값(%s)을 받는다', (file, name) => {
    const source = read(file);
    expect(source).toMatch(new RegExp(`findUnusableAttachments\\(\\{[\\s\\S]{0,200}?ownerIds: ${name}\\b`));
    expect(source).toMatch(new RegExp(`attachmentOwnerIds: ${name}\\b`));
    // 사전 검사를 부르는 자리는 둘이고, 둘 다 범위를 넘긴다 — 범위 없이 부르는 호출이 없다
    const calls = source.match(/find(?:SilentVideo|Orientation)Violation\([^;]*\);/g) || [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call.endsWith(`, ${name});`)).toBe(true);
  });

  test('사전 검사를 부르는 곳은 정해져 있다 — 새로 부르는 곳이 생기면 범위를 넘기는지 위 검사에 넣는다', () => {
    const callers = files.filter((file) => !GUARDS.includes(rel(file)) && /find(?:SilentVideo|Orientation)Violation\(/.test(read(file))).map(rel).sort();
    expect(callers).toEqual(['src/routes/jobs.js', 'src/services/generationRequest.js']);
  });

  test('작업 입력의 첨부를 다루는 파일 가운데 미디어 모델을 들이는 곳과 그 쓰임은 정해져 있다', () => {
    const users = files.filter((file) => rel(file) !== HOME && /require\(['"](?:\.\/|\.\.\/services\/)attachmentOwnership['"]\)/.test(read(file)));
    expect(users.map(rel).sort()).toEqual([
      'src/routes/jobs.js', 'src/routes/sequenceRuns.js', 'src/services/generationRequest.js', 'src/services/imageOrientationGuard.js',
      'src/services/pipelineRunService.js', 'src/services/queueService.js', 'src/services/videoAudioGuard.js',
    ]);
    const pick = (pattern, group) => Object.fromEntries(users
      .map((file) => [rel(file), [...read(file).matchAll(pattern)].map((m) => m[group]).sort()])
      .filter(([, found]) => found.length > 0));
    expect(pick(MEDIA_IMPORT, 1)).toEqual({
      // 결과물 모델을 등록만 한다 (작업에 결과물을 붙여 응답한다) — 조회 호출은 없다
      'src/routes/jobs.js': ['GeneratedImage', 'GeneratedVideo'],
      // 참조 이미지에 "이 작업이 참조함"을 적는다 — 읽지 않는다
      'src/services/generationRequest.js': ['UploadedImage'],
      // 결과물을 저장한다 — 찾지 않는다
      'src/services/queueService.js': ['GeneratedAudio', 'GeneratedImage', 'GeneratedVideo'],
    });
    expect(pick(MEDIA_QUERY, 0)).toEqual({ 'src/services/generationRequest.js': ['UploadedImage.findByIdAndUpdate('] });
  });
});

describe('"첨부했는가"도 읽는 쪽의 함수로 본다', () => {
  test('필수 첨부 검사는 대기열에 들어갈 입력에서 id 가 나오는지로 본다', () => {
    const source = read('src/services/generationRequest.js');
    expect(source).toMatch(/const queuedAttachments = \{ referenceImages: referenceImages \|\| \[\], additionalParams: ap0 \};/);
    expect(source).toMatch(/if \(attachmentIdsOf\(queuedAttachments, field\)\.length === 0\) \{/);
    // 검사가 본 그 값이 작업 입력이 된다
    expect(source).toMatch(/referenceImages: queuedAttachments\.referenceImages,/);
    expect(source).toMatch(/additionalParams: queuedAttachments\.additionalParams,/);
  });

  test('참조 이미지에 참조 기록을 남길 때도 같은 함수로 id 를 꺼낸다', () => {
    const source = read('src/services/generationRequest.js');
    expect(source).toMatch(/for \(const imageId of referenceImageIdsOf\(inputData\)\) \{\s*await UploadedImage\.findByIdAndUpdate\(imageId,/);
  });
});

// 입력에 적힌 첨부 id 는 요청이 적어 보낸 값이다. 응답을 만들 때 그 id 로 미디어 문서를 붙이면 볼 수 있는 사람인지 따지지 않고 내주게 된다
describe('입력의 첨부 id 로 미디어 문서를 붙여 응답하지 않는다', () => {
  const INPUT_POPULATE = /populate\(\s*(?:\{\s*path:\s*)?['"]inputData\.(?!tags['"])[^'"]*['"]/g;

  test('작업 입력(inputData) 안의 참조를 붙이는 곳은 태그뿐이다', () => {
    const offenders = files.flatMap((file) => [...read(file).matchAll(INPUT_POPULATE)].map((m) => `${rel(file)}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    for (const bad of [
      ".populate('inputData.referenceImages.imageId')",
      ".populate({ path: 'inputData.referenceImages.imageId', select: 'url' })",
      '.populate("inputData.additionalParams.start_image.imageId")',
    ]) expect(bad.match(INPUT_POPULATE)).toHaveLength(1);
    for (const fine of [".populate('inputData.tags', 'name color isProjectTag')", ".populate('resultImages')", ".populate({ path: 'steps.imageGenerationJobId', select: 'workboardId inputData resultImages' })"]) {
      expect(fine.match(INPUT_POPULATE)).toBeNull();
    }
  });
});

describe('소유 확인이 첨부의 내용을 읽는 사전 검사보다 먼저다', () => {
  test.each(['src/services/generationRequest.js', 'src/routes/jobs.js'])('%s', (file) => {
    const source = read(file);
    const ownership = source.indexOf('findUnusableAttachments(');
    expect(ownership).toBeGreaterThan(0);
    for (const guard of ['findSilentVideoViolation(', 'findOrientationViolation(']) {
      const at = source.indexOf(guard);
      expect(at).toBeGreaterThan(0);
      expect(ownership).toBeLessThan(at);
    }
  });
});
