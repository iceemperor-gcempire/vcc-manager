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
    // 범위를 정해 넘기는 두 곳 (재시도는 넘기지 않는다 — 작업 주인 한 사람이 기본이다)
    expect(read('src/services/generationRequest.js')).toMatch(/attachmentOwnerIds: user\.isAdmin \? ANY_OWNER : \[user\._id\],/);
    expect(read('src/services/pipelineRunService.js')).toMatch(/addImageGenerationJob\(userId, workboard\._id, jobInput, \{ \.\.\.\(ctx\.jobMarker \|\| \{\}\), attachmentOwnerIds \}\);/);
  });

  test('대기열에 넣는 자리가 그 입력으로 다시 확인한다', () => {
    const worker = read(WORKER);
    const check = worker.indexOf("findUnusableAttachments({ workboard, inputData, ownerIds: attachmentOwners, label: 'enqueue' })");
    const add = worker.indexOf("imageGenerationQueue.add('generateImage'");
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(add);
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
