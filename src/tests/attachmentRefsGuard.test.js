/**
 * 작업에 첨부된 미디어 id 는 한 곳에서 읽고, 읽기 직전에 소유를 확인한다 (#1422) — 소스를 읽어 그 구조를 고정한다.
 *
 * 기대는 것은 하나다 — 파일을 읽는 자리마다 허용된 소유자 범위로 찾는다 (loadAttachmentDoc). 작업 입력은 작업 문서로 저장되며
 * (스키마 · BSON) 꼴이 달라질 수 있어서, "확인한 값과 읽는 값이 같다"에는 기대지 않는다
 * (동작은 queueAttachmentOwners.test.js 의 "값이 어느 길을 지나든"이 본다).
 *
 * 그 위에, 확인한 것과 읽는 것이 어긋나는 일을 줄이는 구조 둘을 src/services/attachmentOwnership.js 한 곳에 둔다:
 *   - 조회는 하나다 — 생성 작업의 첨부로 적힌 id 로 미디어 문서를 찾는 일(읽기 · 옛 참조 기록 거두기)은 그 파일의 함수로만 한다
 *   - 값은 하나다 — 생성 요청 안에서 검사와 대기열 입구에 넘기는 값이 같은 객체이고, 대기열에 넣는 자리는 스키마가 꼴을 바꾸는 입력을
 *     받지 않는다 (저장될 꼴에서 읽히는 첨부를 보낸 값과 견준다 — 칸 · 종류 · 순서 · 개수까지).
 *     실행은 저장된 값으로 한다 — 워커가 읽는 입력 · 판의 사본 · 허용 소유자는 작업 문서의 것이다 (services/jobRun, 구조는 jobRun.test.js).
 *     이 견줌이 보는 것은 받은 입력과 스키마로 바꿔 본 값에서 읽히는 첨부다 — 첨부가 아닌 값이 저장되며 달라지는지는 보지 않는다
 *
 * 첨부는 작업판의 첨부 칸에서 읽는다. 작업 입력 최상위의 참조 이미지 칸은 v5 에서 없앤 입력이고, 그 칸에 값이 실렸는지의 판정도
 * 그 파일 하나에 있다. 작업을 받거나 돌리는 다섯 자리(생성 요청 · 재시도 · 파이프라인과 작업 절차의 생성 단계 · 대기열 입구 · 워커)가
 * 그 판정을 지나고, 아래 "없어진 입력" 묶음이 자리와 순서를 적어 둔다
 *
 * 범위는 **생성 작업의 첨부**다. 그 밖에 있는 것은 아래에 이름으로 적혀 있다:
 *   - 받은 값을 정해 둔 꼴로 다듬는 곳 — src 안에는 둘(채팅 도구 · 작업 절차의 실행 입력)이다. MCP 서버도 다듬지만 이 검사는 src 만 읽는다.
 *     다듬은 값을 생성 작업에 넘기고, 읽는 것은 다시 그 파일이다
 *   - 글 모델에 이미지를 보내는 길(loadVisionImages — 글 작업판 · 채팅의 대화 첨부, 파이프라인 · 작업 절차의 글 단계,
 *     생성 단계의 프롬프트 늘려 쓰기) — 소유자를 받아 따로 찾는 둘째 조회다
 *   - 다른 문서에 id 로 적힌 미디어를 응답에 싣는 곳(src/services/mediaById.js — 화면이 id 로 다시 읽는 조회, 프로젝트 표지,
 *     저장한 프롬프트의 대표 이미지) — 같은 조회(loadAttachmentDoc)에 소유자 범위를 넘겨 푼다 (#1419). 범위는 그 파일 머리말에 있다
 *
 * 동작은 각 기능의 테스트가 본다. 여기는 **새 길이 생겼을 때 알리는 자리**다 — 같은 일을 하는 코드가 다른 파일에 생기거나,
 * 미디어 문서에 닿는 파일이 늘면 깨진다. 깨지면 목록에 한 줄 더하기 전에 위의 것들을 지키는지부터 본다.
 * 글자 꼴을 보는 검사라 돌려 쓴 코드는 놓칠 수 있다 (검사마다 무엇을 보는지 적어 둔다). 그때 남는 것은 둘이다 — 워커 · 사전 검사는
 * loadAttachmentDoc 으로만 문서를 받고, 미디어 모델을 들이는 파일이 늘면 아래 목록이 깨진다.
 */
const fs = require('fs');
const path = require('path');
const traverse = require('@babel/traverse').default;
const { ROOT, listSourceFiles, parse } = require('../../scripts/log-call-rule');

const rel = (file) => path.relative(ROOT, file).split(path.sep).join('/');
const files = listSourceFiles(['src']).filter((file) => !rel(file).startsWith('src/tests/'));
const read = (file) => fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');
/** 이 패턴이 나오는 파일 (모델 정의는 뺀다 — 스키마는 규칙의 대상이 아니다) */
const filesWith = (pattern, { models = false } = {}) => files
  .filter((file) => (models || !rel(file).startsWith('src/models/')) && pattern.test(read(file)))
  .map(rel).sort();
const countOf = (source, text) => source.split(text).length - 1;

const HOME = 'src/services/attachmentOwnership.js';
const WORKER = 'src/services/queueService.js';
const REQUEST = 'src/services/generationRequest.js';
const FINAL_GUARD = 'src/services/generationGuard.js';
const RETRY = 'src/routes/jobs.js';
const DELETION = 'src/services/jobDeletionService.js';
const BY_ID = 'src/services/mediaById.js';

test('검사할 파일을 찾았다', () => {
  expect(files.length).toBeGreaterThan(150);
  for (const file of [HOME, WORKER, REQUEST, RETRY, DELETION]) expect(fs.existsSync(path.join(ROOT, file))).toBe(true);
});

describe('작업 입력의 첨부 값에서 id 를 읽는 코드는 한 곳에만 있다', () => {
  const PICK_ID = /\.\??(imageId|videoId|audioId)\s*(\|\||\?\?)|(\|\||\?\?)\s*[\w.?[\]]+\.\??(imageId|videoId|audioId)\b/;

  test('여러 칸을 차례로 읽어 id 를 고르는 코드가 다른 파일에 없다 (`x.videoId || x.imageId || x` 같은 꼴)', () => {
    const offenders = files.filter((file) => rel(file) !== HOME && PICK_ID.test(read(file))).map(rel);
    expect(offenders).toEqual([]);
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    for (const bad of [
      'const id = fieldValue.videoId || fieldValue.imageId || fieldValue;',
      'return entry?.imageId || entry;',
      'const id = it.imageId ?? it;',
      "const id = typeof it === 'object' ? (it._id || it.imageId) : it;",
    ]) expect(PICK_ID.test(bad)).toBe(true);
    for (const fine of ['turnAttachments = loaded.map((v) => ({ imageId: v.imageId, url: v.url }));', 'const ids = attachments.map((a) => a.imageId).filter(Boolean);']) expect(PICK_ID.test(fine)).toBe(false);
  });

  // 칸 이름을 글 값으로 들고 있으면 `entry[key]` 꼴로 읽을 수 있다 — 위의 꼴 검사에는 걸리지 않는다. 그래서 그런 파일을 이름으로 적어 둔다.
  // 보는 것은 **따옴표 안에 칸 이름이 나오는가** 하나다. 풀어 받기(`const { imageId } = x`)나 이름을 이어 붙여 만드는 코드는 잡지 못한다.
  // 새 파일이 여기 걸리면: 작업 입력에서 읽어 쓰는 쪽이면 HOME 의 함수를 쓰고, 받은 값을 다듬는 쪽이면 `{ [칸]: id }` 로 내보내는지 본다
  test('id 칸 이름이 따옴표 안의 글로 나오는 파일은 정해져 있다 — 읽는 곳 하나와, 받은 값을 다듬는 곳 둘', () => {
    expect(filesWith(/['"`](imageId|videoId|audioId)['"`]/)).toEqual([
      HOME,                                 // 읽는 곳 — 확인 · 사전 검사 · 워커가 쓰는 id 는 여기서만 나온다
      'src/services/generationParams.js',   // 채팅 도구가 준 값을 다듬어 생성 요청에 넘긴다 (꼴은 generationParams.test.js 가 본다)
      'src/utils/sequenceInputs.js',        // 작업 절차의 실행 입력을 다듬어 저장한다 (꼴은 sequenceInputs.test.js 가 본다)
    ]);
  });

  test('첨부를 읽는 파일들은 id 칸 이름을 직접 읽지 않는다', () => {
    for (const file of [WORKER, 'src/services/videoAudioGuard.js', 'src/services/imageOrientationGuard.js', REQUEST, DELETION]) {
      expect(`${file}: ${/\.\??(imageId|videoId|audioId)\b/.test(read(file))}`).toBe(`${file}: false`);
      expect(read(file)).toMatch(/require\('\.\/attachmentOwnership'\)/);
    }
  });

  // 없어진 입력의 칸 이름이 소스에 나오는 파일 — 요청에서 받는 파일 · 작업 입력에 싣는 파일 · 워커가 여기 없다
  test('없어진 입력의 칸 이름(referenceImages)을 말하는 파일은 정해져 있다 — 옛 기록의 id 는 referenceImageIdsOf 로만 꺼낸다', () => {
    expect(filesWith(/\breferenceImages\b/, { models: true })).toEqual([
      'src/constants/fieldRoles.js',                  // 옛 칸 이름 → 역할 표
      'src/migrations/backfillCustomFieldRoles.js',   // 옛 판 설정을 입력 칸으로 옮긴다 — 작업 입력을 읽지 않는다
      'src/models/ImageGenerationJob.js',             // 스키마 — 옛 작업 기록이 그 칸에 값을 갖고 있다
      HOME,                                           // 그 칸에 값이 실렸는지의 판정, 옛 기록에서 id 를 꺼내는 한 곳
    ]);
    expect(filesWith(/\breferenceImageIdsOf\(/)).toEqual([HOME]);
    // 그 칸의 안쪽을 직접 읽는 코드가 없다 — 항목 꺼내기 · 배열 함수 · 돌기 · 펼치기
    const INSIDE = new RegExp([
      /\breferenceImages\??\s*(?:\[|\.\s*(?:map|forEach|filter|find|some|every|reduce|flatMap|length|at|entries|values|slice)\b)/,
      /\bof\s+\(?[\w.?]*\breferenceImages\b/,
      /\breferenceImages\s*(?:\|\||\?\?)\s*\[\s*\]\s*\)\s*(?:\.|\[)/,
      /\.\.\.\s*\(?[\w.?]*\breferenceImages\b/,
    ].map((part) => part.source).join('|'));
    expect(files.filter((file) => rel(file) !== HOME && !rel(file).startsWith('src/models/') && INSIDE.test(read(file))).map(rel)).toEqual([]);
    for (const bad of [
      'const ids = inputData.referenceImages.map((x) => x);',
      'const first = input.referenceImages[0];',
      'if (job.inputData.referenceImages?.length) {',
      'for (const ref of job.inputData.referenceImages) {',
      'for (const ref of (inputData.referenceImages || [])) {',
      '(inputData.referenceImages || []).forEach((ref) => use(ref));',
      'const first = (inputData.referenceImages ?? [])[0];',
      'const all = [...inputData.referenceImages];',
    ]) expect(`${bad} → ${INSIDE.test(bad)}`).toBe(`${bad} → true`);
    for (const fine of ["referenceImages: '참조 이미지',", 'referenceImages: [{', "const RETIRED_REFERENCE_KEY = 'referenceImages';"]) expect(INSIDE.test(fine)).toBe(false);
  });
});

describe('워커는 허용된 소유자의 미디어만 읽는다', () => {
  const worker = read(WORKER);

  test('미디어 문서를 직접 찾지 않는다 — loadAttachmentDoc 으로만', () => {
    expect(worker).not.toMatch(/\b(Generated|Uploaded)(Image|Video|Audio)\.(find|findOne|findById|findByIdAndUpdate|findOneAndUpdate)\(/);
    expect(worker).not.toMatch(/require\('\.\.\/models\/Uploaded(Image|Video|Audio)'\)/);
    expect(worker).not.toMatch(/mediaModels/);
  });

  // #1427 — 워커가 첨부 파일을 읽는 자리는 readAttachment 하나다. 그 자리가 읽기 직전에 허용 소유자의 범위로 찾고, 읽지 못하면 던진다
  test('첨부 파일을 읽는 자리는 하나다 — 그 안에서 허용 소유자의 범위로 찾고, 읽지 못하면 던진다', () => {
    const reads = (worker.match(/fs\.promises\.readFile\(|fs\.readFileSync\(|fs\.createReadStream\(/g) || []).length;
    const lookups = (worker.match(/await loadAttachmentDoc\(/g) || []).length;
    expect(reads).toBe(1);
    expect(lookups).toBe(1);
    const body = worker.split('const readAttachment = async (type, id, owners, field) => {')[1].split('\n};\n')[0];
    // 조회에는 받은 허용 소유자를 그대로 넘긴다
    expect(body).toMatch(/doc = await loadAttachmentDoc\(type, id, owners\);/);
    expect(body).toMatch(/else buffer = await fs\.promises\.readFile\(doc\.path\);/);
    // 찾는 것과 읽는 것이 한 try 안에 있다 — 어느 쪽의 오류든 글이 사유로 나가지 않는다
    expect(body.match(/\btry \{/g)).toHaveLength(1);
    expect(body.indexOf('try {')).toBeLessThan(body.indexOf('await loadAttachmentDoc('));
    expect(body).toMatch(/throw new AttachmentUnreadableError\(field\.label \|\| field\.name\);/);
    expect(body.match(/\breturn\b/g)).toHaveLength(1);   // 돌려주는 곳은 끝의 하나 — 읽지 못한 채 돌려주는 길이 없다
  });

  test('읽는 자리를 부르는 곳은 둘이다 — 모델 서버로 보내는 이미지, ComfyUI 로 올리는 곳(이미지 · 영상 · 오디오가 그 한 곳을 지난다)', () => {
    expect(worker.match(/await readAttachment\(/g)).toHaveLength(2);
    expect(worker).toMatch(/const \{ doc, buffer \} = await readAttachment\('image', imageId, owners, field\);/);
    expect(worker).toMatch(/const \{ doc, buffer \} = await readAttachment\(type, id, owners, field\);/);
    expect(worker.match(/await uploadAttachmentToComfyUI\(serverUrl, '(image|video|audio)', \w+, owners, field\)/g)).toHaveLength(3);
    expect(worker.match(/\buploadAttachmentToComfyUI\(/g)).toHaveLength(3);   // 정의는 `= async (` 꼴이라 세지 않는다
  });

  // 넣을 때 정한 범위는 작업 문서의 실행 명세에 적혀 있다 (#1422, services/jobRun) — 대기열 항목의 데이터에는 작업의 식별자만 있다
  test('허용 소유자는 작업 문서에 적어 둔 실행 명세에서 읽고(입력이 아니다), 처리기에 넘긴다', () => {
    expect(worker).toMatch(/const \{ workboardData: queued, attachmentOwnerIds \} = storedSpecOf\(start\.job\);/);
    expect(worker).toMatch(/const attachmentOwners = resolveAttachmentOwners\(attachmentOwnerIds, inputData\.userId\);/);
    expect(worker).toMatch(/handler\(\{ workboardData, inputData, job, jobId, signal: aborter\.signal, attachmentOwners \}\)/);
    // 명세에서 그 칸을 읽는 파일은 실행 명세를 읽는 파일 하나이고, 대기열 항목에서 읽는 파일은 없다
    expect(filesWith(/spec\.attachmentOwnerIds/)).toEqual(['src/services/jobRun.js']);
    expect(filesWith(/job\.data\.attachmentOwnerIds/)).toEqual([]);
  });
});

describe('허용 소유자는 서버가 정한다', () => {
  test('요청 · 입력에서 읽는 곳이 없다', () => {
    expect(filesWith(/\b(req\.(body|query|params)|body|inputData|additionalParams|input|queued)\??\.attachmentOwnerIds\b/)).toEqual([]);
  });

  test('작업을 대기열에 넣는 곳은 정해져 있다 — 새 길이 생기면 허용 소유자를 어떻게 넘길지 정하고 여기에 적는다', () => {
    const callers = filesWith(/\baddImageGenerationJob\(/).filter((file) => file !== WORKER);
    expect(callers).toEqual([RETRY, REQUEST, 'src/services/pipelineRunService.js']);
    // 세 곳 모두 범위를 정해 넘긴다: 생성은 요청자(관리자만 가리지 않음), 재시도는 작업 주인, 파이프라인 · 작업 절차는 실행 종류가 정한 범위
    expect(read(REQUEST)).toMatch(/const attachmentOwners = user\.isAdmin \? ANY_OWNER : \[user\._id\];/);
    // 채팅 도구가 준 대화 연결(conversationId)만 함께 간다 — 허용 소유자는 뒤에 적혀 덮이지 않는다 (#1342)
    expect(read(REQUEST)).toMatch(/const chatLink = marker && marker\.conversationId \? \{ conversationId: marker\.conversationId \} : \{\};/);
    expect(read(REQUEST)).toMatch(/addImageGenerationJob\(user\._id, wb\._id, queued, \{ \.\.\.chatLink, attachmentOwnerIds: attachmentOwners \}\);/);
    expect(read(RETRY)).toMatch(/const retryOwners = \[job\.userId\];/);
    expect(read(RETRY)).toMatch(/\{ attachmentOwnerIds: retryOwners \}/);
    expect(read('src/services/pipelineRunService.js')).toMatch(/addImageGenerationJob\(userId, workboard\._id, jobInput, \{ \.\.\.\(ctx\.jobMarker \|\| \{\}\), attachmentOwnerIds \}\);/);
  });

  test('대기열에 넣는 자리의 거절은 정해 둔 오류 종류다 — 생성 요청이 그 종류로 알아보고 검증 실패로 돌려준다', () => {
    expect(read(WORKER)).toMatch(/if \(unusable\.length > 0\) throw new AttachmentRefusedError\(unusable\);/);
    expect(read(WORKER)).toMatch(/if \(mismatched\.length > 0\) throw new AttachmentRefusedError\(mismatched\);/);
    const request = read(REQUEST);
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

describe('값은 하나다 — 한 요청 안에서 검사와 대기열에 넘기는 값이 같다', () => {
  // 첨부를 읽거나 넘기는 함수들. 한 파일에서 이 함수들을 부르는 자리는 아래에 적은 것이 전부여야 한다
  const READERS = [
    'attachmentIdsOf', 'attachmentEntriesOf', 'referenceImageIdsOf', 'collectAttachmentRefs', 'findUnusableAttachments', 'findStoredAttachmentMismatch',
    'loadAttachmentDoc', 'findSilentVideoViolation', 'findOrientationViolation', 'releaseReferenceImages', 'addImageGenerationJob',
  ];
  const READER_CALL = new RegExp(`\\b(?:${READERS.join('|')})\\(`, 'g');

  test('생성 요청 — 작업 입력을 한 번 만들고, 첨부를 읽는 호출이 모두 그 값을 받는다', () => {
    const source = read(REQUEST);
    expect(countOf(source, 'reverseUploadUrls(')).toBe(1);
    // 본문에서 옮겨 실은 값(received)으로 내장 입력 셋을 읽어(#1435), 작업 입력(queued)을 한 번 만든다. 그 뒤의 호출은 모두 queued 를 받는다
    expect(source).toMatch(/const received = reverseUploadUrls\(\{/);
    expect(source).toMatch(/const sent = jobValuesOf\(wb, received\);/);
    expect(source).toMatch(/const queued = \{ \.\.\.received, aiModel, imageSize, negativePrompt: sent\.negativePrompt \};/);
    expect(countOf(source, 'received')).toBe(3);
    const calls = [
      'attachmentIdsOf(queued, field)',
      "findUnusableAttachments({ workboard: wb, inputData: queued, ownerIds: attachmentOwners, label: 'generate' })",
      'findSilentVideoViolation(wb, queued, attachmentOwners)',
      'findOrientationViolation(wb, queued, attachmentOwners)',
      'addImageGenerationJob(user._id, wb._id, queued, { ...chatLink, attachmentOwnerIds: attachmentOwners })',
    ];
    for (const call of calls) expect(`${call} × ${countOf(source, call)}`).toBe(`${call} × 1`);
    // 다른 값(요청 본문 등)으로 부르는 자리가 없다
    expect(source.match(READER_CALL)).toHaveLength(calls.length);
    // 만든 뒤에 고치지 않는다 — 검사와 대기열 사이에 값이 달라지지 않게
    expect(source).not.toMatch(/\bqueued\s*(?:\.[\w.]+|\[[^\]]+\])\s*=[^=]/);
    expect(source).not.toMatch(/Object\.assign\(queued\b|delete queued\b/);
  });

  test('재시도 — 저장된 작업 입력 하나를 확인하고 그 값을 넣는다', () => {
    const source = read(RETRY);
    const calls = [
      'findSilentVideoViolation(retryWb, job.inputData || {}, retryOwners)',
      'findOrientationViolation(retryWb, job.inputData || {}, retryOwners)',
    ];
    for (const call of calls) expect(`${call} × ${countOf(source, call)}`).toBe(`${call} × 1`);
    expect(source).toMatch(/findUnusableAttachments\(\{\s*workboard: retryWb, inputData: job\.inputData \|\| \{\}, ownerIds: retryOwners, label: 'retry',\s*\}\)/);
    // 입구에 넘기는 입력은 저장된 작업 입력 그대로다. 판의 식별자는 작업 주인의 실행 판정이 돌려준 문서의 것이다 (#1452)
    expect(source).toMatch(/addImageGenerationJob\(\s*job\.userId,\s*retryWb\._id,\s*job\.inputData,\s*\{ attachmentOwnerIds: retryOwners \}\s*\)/);
    expect(source.match(READER_CALL)).toHaveLength(4);
  });

  // 스키마가 꼴을 바꾸는 입력을 걸러 내는 문이다. 견주는 것은 받은 입력과 스키마로 바꿔 본 값에서 읽히는 첨부다 (머리말)
  describe('대기열에 넣는 자리 — 저장될 꼴에서 읽히는 첨부가 보낸 값과 같아야 한다', () => {
    const worker = read(WORKER);
    const indentOf = (needle) => {
      const at = worker.indexOf(needle);
      return at < 0 ? -1 : at - worker.lastIndexOf('\n', at) - 1;
    };
    const OWNER_BLOCK = 'if (attachmentOwners !== ANY_OWNER) {';
    const CAST = "const storedInputData = require('./historyService').storedFormOf(ImageGenerationJob, { userId, workboardId: workboard._id, inputData }).inputData;";
    const COMPARE = "const mismatched = findStoredAttachmentMismatch({ workboard, inputData, storedInputData, label: 'enqueue-shape' });";
    const REFUSE = 'if (mismatched.length > 0) throw new AttachmentRefusedError(mismatched);';

    test('실제 스키마로 바꿔 본 값과 견준다 — 꼴마다 규칙을 따로 두지 않는다', () => {
      for (const line of [CAST, COMPARE, REFUSE]) expect(`${line} × ${countOf(worker, line)}`).toBe(`${line} × 1`);
      expect(read('src/services/historyService.js')).toMatch(/function storedFormOf\(Model, fields\) \{\s*return new Model\(fields\)\.toObject\(\);\s*\}/);
    });

    test('작업 기록을 만들기 전 · 대기열에 넣기 전에 한다', () => {
      const refuse = worker.indexOf(REFUSE);
      expect(worker.indexOf(CAST)).toBeLessThan(worker.indexOf(COMPARE));
      expect(worker.indexOf(COMPARE)).toBeLessThan(refuse);
      expect(refuse).toBeLessThan(worker.indexOf("await require('./historyService').create(ImageGenerationJob, {"));
      expect(refuse).toBeLessThan(worker.indexOf("imageGenerationQueue.add('generateImage'"));
    });

    test('소유 범위와 무관하게 한다 — 소유자를 가리지 않는 작업(관리자)에도 같다', () => {
      // 소유 확인 블록 밖, 같은 깊이에 있다 (동작은 queueAttachmentOwners 테스트가 관리자 작업으로 확인한다)
      expect(worker.indexOf(OWNER_BLOCK)).toBeLessThan(worker.indexOf(CAST));
      const depth = indentOf(OWNER_BLOCK);
      expect(depth).toBeGreaterThan(0);
      for (const line of [CAST, COMPARE, REFUSE]) expect(`${line.slice(0, 30)}: ${indentOf(line)}`).toBe(`${line.slice(0, 30)}: ${depth}`);
      // 소유 확인 블록은 그 전에 닫힌다
      const between = worker.slice(worker.indexOf(OWNER_BLOCK), worker.indexOf(CAST));
      expect(between).toMatch(new RegExp(`\\n {${depth}}\\}\\n`));
    });

    test('견주는 함수 · 바꿔 보는 함수를 부르는 곳은 이 자리뿐이다', () => {
      expect(filesWith(/\bfindStoredAttachmentMismatch\(/)).toEqual([HOME, WORKER]);
      expect(filesWith(/\bstoredFormOf\(/)).toEqual(['src/services/historyService.js', WORKER]);
    });
  });
});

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
    [REQUEST, 'attachmentOwners'],
    [RETRY, 'retryOwners'],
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
    const callers = filesWith(/find(?:SilentVideo|Orientation)Violation\(/).filter((file) => !GUARDS.includes(file));
    expect(callers).toEqual([RETRY, FINAL_GUARD, REQUEST]);
    expect(read(WORKER)).toContain('checkGenerationInput(workboard, storedInputData, attachmentOwners)');
    const checks = read(FINAL_GUARD).match(/find(?:SilentVideo|Orientation)Violation\([^)]*\)/g);
    expect(checks).toEqual([
      'findSilentVideoViolation(workboard, inputData, owners)',
      'findOrientationViolation(workboard, inputData, owners)',
    ]);
  });

  test('첨부 문서를 받는 함수(loadAttachmentDoc)를 부르는 곳은 정해져 있다', () => {
    expect(filesWith(/\bloadAttachmentDoc\(/)).toEqual([HOME, 'src/services/imageOrientationGuard.js', BY_ID, WORKER, 'src/services/videoAudioGuard.js']);
  });

  test('id 로 미디어를 다시 읽어 응답에 싣는 곳(mediaById)은 두 자리에서 부르고, 둘 다 소유자 범위를 넘긴다 (#1419)', () => {
    const source = read(BY_ID);
    expect(source.match(/loadAttachmentDoc\([^;]*\);/g)).toEqual([
      // 요청이 고른 id — 생성 요청과 같은 식으로 정한 범위
      'loadAttachmentDoc(type, id, owners);',
      // 문서에 걸어 둔 이미지 — 걸어 둔 사람 한 사람
      "loadAttachmentDoc('image', imageId, [idOf(ownerId)]);",
    ]);
    // 요청이 고른 id 의 범위는 생성 요청이 첨부를 확인하는 범위와 같은 식이다
    const SCOPE = 'user.isAdmin ? ANY_OWNER : [user._id];';
    expect(source).toContain(`const owners = ${SCOPE}`);
    expect(read(REQUEST)).toContain(`const attachmentOwners = ${SCOPE}`);
  });
});

describe('조회는 하나다 — 미디어 문서에 닿는 파일은 정해져 있다', () => {
  const MEDIA_NAME = /^(?:Uploaded|Generated)(?:Image|Video|Audio)$/;
  /** 이 소스가 손에 넣는 미디어 모델 — require · mongoose.model('…') · connection.models.… · collection('…') */
  const mediaReachOf = (source) => {
    const found = new Set();
    for (const m of source.matchAll(/require\(\s*['"`]([^'"`]+)['"`]\s*\)/g)) {
      const base = m[1].split('/').pop().replace(/\.[cm]?js$/, '');
      if (MEDIA_NAME.test(base) || base === 'mediaModels') found.add(base);
    }
    for (const m of source.matchAll(/\bmodel\(\s*['"`]((?:Uploaded|Generated)(?:Image|Video|Audio))['"`]/g)) found.add(m[1]);
    for (const m of source.matchAll(/\.models\s*(?:\.\s*|\[\s*['"`])((?:Uploaded|Generated)(?:Image|Video|Audio))\b/g)) found.add(m[1]);
    for (const m of source.matchAll(/\.collection\(\s*['"`]((?:uploaded|generated)(?:image|video|audio)s?)['"`]/gi)) found.add(`collection:${m[1].toLowerCase()}`);
    return [...found].sort();
  };
  const GENERATED = ['GeneratedAudio', 'GeneratedImage', 'GeneratedVideo'];
  const ALL_SIX = [...GENERATED, 'UploadedAudio', 'UploadedImage', 'UploadedVideo'];

  test('검사가 손에 넣는 여러 꼴을 잡는다', () => {
    expect(mediaReachOf("const UploadedImage = require('../models/UploadedImage');")).toEqual(['UploadedImage']);
    expect(mediaReachOf("const { MEDIA } = require('../models/mediaModels');")).toEqual(['mediaModels']);
    expect(mediaReachOf('const M = require("../../models/GeneratedVideo.js");')).toEqual(['GeneratedVideo']);
    expect(mediaReachOf("const M = mongoose.model('UploadedAudio');")).toEqual(['UploadedAudio']);
    expect(mediaReachOf('const M = mongoose.models.GeneratedAudio;')).toEqual(['GeneratedAudio']);
    expect(mediaReachOf("const M = conn.models['UploadedVideo'];")).toEqual(['UploadedVideo']);
    expect(mediaReachOf("db.collection('uploadedimages').findOne({ _id })")).toEqual(['collection:uploadedimages']);
    expect(mediaReachOf("const Workboard = require('../models/Workboard');")).toEqual([]);
  });

  test('미디어 모델을 손에 넣는 파일과 그 쓰임 — 새 파일이 생기면 "입력으로 온 id 로 찾는가"를 보고 여기에 적는다', () => {
    const reach = Object.fromEntries(files
      .filter((file) => !rel(file).startsWith('src/models/'))
      .map((file) => [rel(file), mediaReachOf(read(file))])
      .filter(([, found]) => found.length > 0));
    expect(reach).toEqual({
      // ── 첨부로 온 id 로 찾는 곳 ──
      // 작업 입력의 첨부: 읽기 · 참조 기록 쓰기 · 거두기가 모두 여기 한 곳이다
      [HOME]: ['mediaModels'],
      // 글 모델에 보내는 이미지(글 작업판 · 채팅 · 글 단계 · 프롬프트 늘려 쓰기): 소유자 조건을 붙여 찾는 둘째 조회 (loadVisionImages — 부르는 쪽이 늘 소유자를 넘긴다, 아래 검사)
      'src/utils/visionImages.js': ['GeneratedImage', 'UploadedImage'],
      // 채팅 첨부: 요청자 조건을 붙여 찾는다
      'src/routes/chat.js': ['GeneratedImage', 'UploadedImage'],

      // ── 미디어 자신의 id · 소유자 · 태그로 다루는 곳 (작업 입력의 첨부를 읽지 않는다) ──
      // 미디어 목록 · 상세 · 수정 · 삭제 — 주인 또는 관리자 확인이 그 라우트에 있다
      'src/routes/images.js': ALL_SIX,
      // 프로젝트 결과물 목록 · 개수 — 요청자와 프로젝트 태그로 찾는다
      'src/routes/projects.js': GENERATED,
      'src/utils/projectCounts.js': GENERATED,
      // 태그 사용 수 — 요청자와 태그로 센다
      'src/routes/tags.js': ['GeneratedImage', 'UploadedImage'],
      // 사용자별 개수
      'src/routes/users.js': ['GeneratedImage', 'UploadedImage'],
      // 통계 집계
      'src/routes/admin.js': ['mediaModels'],
      'src/routes/dashboard.js': ['mediaModels'],

      // ── 작업의 결과물(작업 문서에 적힌 결과 id)로 다루는 곳 ──
      // 모델 등록만 한다 (작업에 결과물을 붙여 응답한다) — 조회 호출이 없다 (아래 검사)
      [RETRY]: ['GeneratedImage', 'GeneratedVideo'],
      // 결과물을 저장한다 — 찾지 않는다 (아래 검사)
      [WORKER]: GENERATED,
      // 작업을 지울 때 그 작업의 결과물을 지우거나 연결을 끊는다. 참조 기록은 여기서 다루지 않는다 (아래 검사)
      [DELETION]: GENERATED,
      // 히스토리 항목에 결과물을 붙인다
      'src/services/historyItems.js': GENERATED,
      // 채팅 도구가 만든 결과물이 남아 있는지 본다
      'src/services/chatTools.js': GENERATED,

      // ── 전체를 훑는 관리 작업 ──
      'src/services/backupCollections.js': ALL_SIX,
      'src/services/userDeletionService.js': ALL_SIX,
      'src/services/integrityService.js': ['mediaModels'],
      'src/services/mediaFileCleanup.js': ['mediaModels'],
      'src/migrations/backfillVideoThumbnails.js': ['GeneratedVideo'],
      'src/migrations/migrateMediaOrderIndex.js': ['GeneratedImage', 'GeneratedVideo'],
    });
  });

  test('작업 입력의 첨부를 다루는 파일들은 올린 미디어 모델을 들이지 않고, 미디어 문서를 직접 찾지 않는다', () => {
    const users = filesWith(/require\(['"](?:\.\/|\.\.\/services\/)attachmentOwnership['"]\)/);
    expect(users).toEqual([
      RETRY, 'src/routes/sequenceRuns.js', FINAL_GUARD, REQUEST, 'src/services/imageOrientationGuard.js', DELETION, BY_ID,
      'src/services/pipelineRunService.js', WORKER, 'src/services/videoAudioGuard.js',
    ]);
    const MEDIA_CALL = /\b((?:Uploaded|Generated)(?:Image|Video|Audio))\.(\w+)\(/g;
    for (const file of users) {
      const source = read(file);
      expect(`${file}: ${mediaReachOf(source).filter((name) => !name.startsWith('Generated')).join(',')}`).toBe(`${file}: `);
      // 모델 이름으로 부르는 호출이 없다 (결과물 저장은 `new Generated…(` 이고, 작업 삭제는 결과물 종류 표를 돈다)
      expect(`${file}: ${[...source.matchAll(MEDIA_CALL)].map((m) => m[0]).join(' ')}`).toBe(`${file}: `);
    }
  });

  test('둘째 조회(loadVisionImages)를 부르는 곳은 정해져 있고, 늘 소유자를 넘긴다', () => {
    expect(filesWith(/\bloadVisionImages\(/)).toEqual([
      RETRY, 'src/services/chatService.js', 'src/services/containerDocAccess.js', 'src/services/pipelineRunService.js', 'src/utils/visionImages.js',
    ]);
    expect(read('src/utils/visionImages.js')).toMatch(/async function loadVisionImages\(imageIds, userId\) \{/);
    // 직접 부르는 자리는 둘째 인자(소유자)가 있다. 파이프라인은 실행 종류가 정한 범위를 든 containerDocAccess 를 거친다
    const direct = [RETRY, 'src/services/chatService.js', 'src/services/containerDocAccess.js']
      .flatMap((file) => [...read(file).matchAll(/\bloadVisionImages\(([^;]*)\);/g)].map((m) => `${file}: ${m[1].trim().split(/,\s*(?![^()]*\))/).length}`));
    expect(direct).toEqual([`${RETRY}: 2`, `${RETRY}: 2`, 'src/services/chatService.js: 2', 'src/services/containerDocAccess.js: 2']);
    expect(read('src/services/pipelineRunService.js')).not.toMatch(/require\(['"][^'"]*visionImages['"]\)/);
  });
});

// 작업 입력 최상위의 참조 이미지 칸은 v5 에서 없앤 입력이다 (#1422). 값이 실린 입력은 조용히 빼지 않고 받지 않는다 —
// 이미지를 넣었다고 여긴 작업이 이미지 없이 도는 일이 없게. 판정은 HOME 의 함수 하나이고, 아래 다섯 자리가 그 판정을 지난다.
// 동작은 자리마다의 테스트가 본다 (generationRequest · jobsAttachmentOwnership · pipelineProjectTags · queueAttachmentOwners · queueJobData)
describe('없어진 입력(작업 입력 최상위의 참조 이미지) — 판정은 한 곳이고, 작업을 받거나 돌리는 자리가 그 판정을 지난다', () => {
  const STEP = 'src/services/pipelineRunService.js';
  const GATE = 'if (carriesRetiredReferenceInput(inputData)) throw new RetiredInputError();';
  /** 그 글이 나오는 자리 — 없으면 어느 글인지 알리며 실패한다 */
  const at = (source, needle, from = 0) => {
    const index = source.indexOf(needle, from);
    expect(`${needle} → ${index >= 0 ? '있다' : '없다'}`).toBe(`${needle} → 있다`);
    return index;
  };

  test('판정을 부르는 줄은 파일마다 정해져 있다', () => {
    const CALL = /\b(?:carriesRetiredReferenceInput|stepCarriesRetiredReferenceInput)\([^)]*\)/g;
    const calls = Object.fromEntries(files
      .filter((file) => rel(file) !== HOME)
      .map((file) => [rel(file), read(file).match(CALL) || []])
      .filter(([, found]) => found.length > 0));
    expect(calls).toEqual({
      [RETRY]: ['carriesRetiredReferenceInput(job.inputData)'],                                           // 재시도 — 저장된 입력
      [REQUEST]: ['carriesRetiredReferenceInput(body)'],                                                  // 생성 요청 — 받은 본문 그대로
      [STEP]: ['stepCarriesRetiredReferenceInput(workboard, inputData)'],                                 // 생성 단계 — 단계 입력
      [WORKER]: ['carriesRetiredReferenceInput(inputData)', 'carriesRetiredReferenceInput(inputData)'],   // 워커 · 대기열 입구
    });
    // 받지 않을 때 내는 것은 고정된 안내 하나다 — 라우트 · 생성 요청은 그 글로 400 을, 단계 · 입구 · 워커는 정해 둔 오류 종류를 낸다
    expect(filesWith(/\bRETIRED_REFERENCE_INPUT_GUIDE\b/)).toEqual([RETRY, HOME, REQUEST]);
    expect(filesWith(/\bnew RetiredInputError\(/)).toEqual([STEP, WORKER]);
  });

  test('생성 요청 — 받은 본문을 보고, 작업 입력을 만들기 전 · 첨부를 확인하기 전에 답한다', () => {
    const source = read(REQUEST);
    expect(source).toMatch(/if \(carriesRetiredReferenceInput\(body\)\) \{\s*throw new GenerationRequestError\(400, RETIRED_REFERENCE_INPUT_GUIDE\);\s*\}/);
    const gate = at(source, 'if (carriesRetiredReferenceInput(body)) {');
    expect(at(source, "await loadWorkboard(user, workboardId, 'run')")).toBeLessThan(gate);
    expect(gate).toBeLessThan(at(source, 'const received = reverseUploadUrls({'));
    expect(gate).toBeLessThan(at(source, 'findUnusableAttachments('));
    expect(gate).toBeLessThan(at(source, 'addImageGenerationJob('));
  });

  test('재시도 — 재시도 횟수를 쓰기 전 · 판을 읽기 전 · 첨부를 확인하기 전에 답한다', () => {
    const source = read(RETRY);
    expect(source).toMatch(/if \(carriesRetiredReferenceInput\(job\.inputData\)\) \{\s*return res\.status\(400\)\.json\(\{ message: RETIRED_REFERENCE_INPUT_GUIDE \}\);\s*\}/);
    const gate = at(source, 'if (carriesRetiredReferenceInput(job.inputData)) {');
    expect(at(source, 'if (!job.canRetry()) {')).toBeLessThan(gate);
    // 판을 읽는 줄은 작업 주인의 실행 판정이다 (#1452 — 판정 파일이 주인과 판을 읽는다). 없앤 입력의 안내는 그보다 먼저다
    const board = at(source, "const { workboard: retryWb, block } = await loadWorkboardForOwner(job.userId, job.workboardId, 'run');");
    expect(gate).toBeLessThan(board);
    expect(gate).toBeLessThan(at(source, 'workboard: retryWb, inputData: job.inputData || {}, ownerIds: retryOwners'));
    expect(gate).toBeLessThan(at(source, 'await job.incrementRetry();'));
    expect(countOf(source, 'job.incrementRetry()')).toBe(1);
    // 판을 읽는 줄은 그 하나다 — 작업 라우트는 작업판 모델을 들이지 않고, 첨부 확인은 그 줄이 돌려준 판으로 한다
    expect(source).not.toMatch(/require\(['"]\.\.\/models\/Workboard['"]\)/);
    expect(countOf(source, 'const { workboard: retryWb')).toBe(1);
    expect(board).toBeLessThan(at(source, 'workboard: retryWb, inputData: job.inputData || {}, ownerIds: retryOwners'));
  });

  // 실행 루프가 단계 입력을 만든 뒤, 생성 단계의 가지에서 본다 (글 단계는 이 판정을 지나지 않는다). 프롬프트를 늘려 쓰는
  // 모델 호출보다 먼저다 — 멈출 단계에 모델을 부르지 않는다. 단계 실행 함수를 부르는 자리는 그 루프 하나다
  test('생성 단계 — 실행 루프가 단계 입력을 만든 뒤, 프롬프트를 늘려 쓰기 전 · 단계 실행을 부르기 전에 본다', () => {
    const source = read(STEP);
    const gate = at(source, 'if (stepCarriesRetiredReferenceInput(workboard, inputData)) throw new RetiredInputError();');
    expect(at(source, 'inputData = ctx.resolveStepInput({ workboard, definitionStep, stepIndex: i, previousWorkboard, prevOutput });')).toBeLessThan(gate);
    expect(at(source, 'inputData = buildStepInput(workboard, autoInject ? prevOutput : null, definitionStep.inputs, i, run.initialPrompt);')).toBeLessThan(gate);
    // 단계 실행에 넘기는 것은 그 단계에서 만든 범위(stepCtx)다 (#1452 — 실행 루프가 단계마다 주인과 범위를 다시 정한다)
    expect(at(source, 'stepResult = await runTextStep(run.userId, run, workboard, definitionStep, inputData, stepCtx);')).toBeLessThan(gate);
    expect(gate).toBeLessThan(at(source, 'if (isPromptEnhanceOn(definitionStep)) {'));
    expect(gate).toBeLessThan(at(source, 'const enh = await enhanceStepPrompt({'));
    expect(gate).toBeLessThan(at(source, 'stepResult = await runImageStep(run.userId, run, workboard, inputData, stepCtx);'));
    expect(countOf(source, 'await enhanceStepPrompt(')).toBe(1);
    expect(countOf(source, 'await runImageStep(')).toBe(1);
    // 단계 실행 함수는 작업 입력에 그 칸을 싣지 않는다 — 만드는 최상위 칸은 이것이 전부다
    const body = source.slice(at(source, 'async function runImageStep(userId, run, workboard, inputData, ctx = {}) {'), at(source, '// 실행을 멈추고 기록을 닫는다'));
    const jobInput = body.slice(at(body, 'const jobInput = {'), at(body, '\n  };'));
    expect(jobInput.match(/^    (\w+)[:,]/gm).map((line) => line.trim().replace(/[:,]$/, ''))).toEqual([
      'prompt', 'negativePrompt', 'referenceImageMethod', 'stylePreset', 'upscaleMethod', 'additionalParams', 'seed', 'randomSeed', 'tags',
    ]);
  });

  test('대기열 입구 — 판을 판정한 뒤, 첨부를 확인하기 전 · 작업 기록을 만들기 전 · 대기열에 넣기 전에 본다', () => {
    const source = read(WORKER);
    expect(countOf(source, GATE)).toBe(2);
    const entrance = at(source, 'const addImageGenerationJob = async (userId, workboardId, inputData, marker = {}) => {');
    const gate = at(source, GATE, entrance);
    expect(at(source, 'await loadWorkboardForQueue(workboardId);', entrance)).toBeLessThan(gate);
    expect(gate).toBeLessThan(at(source, "findUnusableAttachments({ workboard, inputData, ownerIds: attachmentOwners, label: 'enqueue' })"));
    expect(gate).toBeLessThan(at(source, "require('./historyService').storedFormOf(ImageGenerationJob,"));
    expect(gate).toBeLessThan(at(source, "await require('./historyService').create(ImageGenerationJob, {"));
    expect(gate).toBeLessThan(at(source, "imageGenerationQueue.add('generateImage'"));
  });

  // 그 칸을 없애기 전에 대기열에 들어간 작업 — 시작 승인을 받은 뒤(취소 · 삭제된 작업은 실패로 만들지 않는다), 서버 문서를 읽기 전 · 처리기를 부르기 전
  test('워커 — 시작 승인 뒤, 서버 문서를 읽기 전 · 처리기를 부르기 전에 본다', () => {
    const source = read(WORKER);
    const worker = at(source, 'const processImageGeneration = async (job) => {');
    const gate = at(source, GATE, worker);
    expect(gate).toBeLessThan(at(source, 'const addImageGenerationJob = async ('));
    expect(at(source, 'const start = await claimStart(jobId);', worker)).toBeLessThan(gate);
    expect(gate).toBeLessThan(at(source, 'await resolveJobConnection(queued)', worker));
    expect(gate).toBeLessThan(at(source, 'const handler = SERVICE_MAP[key];', worker));
    expect(gate).toBeLessThan(at(source, 'await handler({ workboardData, inputData, job, jobId, signal: aborter.signal, attachmentOwners })', worker));
  });

  test('워커가 작업 입력에서 첨부 id 를 읽는 자리는 첨부 표시까지 다섯이고, 모두 판의 칸으로 읽는다', () => {
    const source = read(WORKER);
    expect(source.match(/\battachmentIdsOf\([^)]*\)/g)).toEqual([
      ...Array(5).fill('attachmentIdsOf(inputData, field)'),
    ]);
    expect(source).not.toMatch(/\b(?:attachmentEntriesOf|attachmentIdOf|collectAttachmentRefs)\(/);
  });

  test('안내와 오류 종류는 고정된 글이다 — 받은 값 · 판의 칸 이름을 싣는 자리가 없다', () => {
    const source = read(HOME);
    const start = at(source, 'const RETIRED_REFERENCE_INPUT_GUIDE = ');
    const text = source.slice(start, source.indexOf(';\n', start));
    // 따옴표 글을 + 로 이은 것뿐이다 — 끼워 넣는 자리(템플릿)도, 다른 이름도 없다
    expect(text).not.toMatch(/[`$]/);
    expect(text.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/\s+/g, ' ')).toBe("const RETIRED_REFERENCE_INPUT_GUIDE = '' + '' + ''");
    expect(source).toMatch(/class RetiredInputError extends Error \{\s*constructor\(\) \{\s*super\(RETIRED_REFERENCE_INPUT_GUIDE\);/);
  });
});

// 참조 기록은 없어진 입력으로 이미지를 넣은 옛 작업이 업로드 이미지에 적어 둔 것이다. 미디어 라우트가 읽고(쓰이는 이미지의 삭제를 막는다),
// 작업을 지울 때 거둔다
describe('참조 기록("이 작업이 참조함")은 한 곳에서 거둔다', () => {
  test('기록 칸을 말하는 파일은 정해져 있다 — 고쳐 쓰는 곳은 attachmentOwnership 뿐이고, 미디어 라우트는 읽기만 한다', () => {
    expect(filesWith(/\breferencedBy\b/)).toEqual(['src/routes/images.js', HOME]);
    expect(filesWith(/\bisReferenced\s*:|['"`$.]isReferenced\b/)).toEqual(['src/routes/images.js', HOME]);
    const WRITE = /\$(?:push|pull|pullAll|addToSet|set|unset)\s*:\s*\{[^}]*\b(?:referencedBy|isReferenced)\b|\b(?:referencedBy|isReferenced)\s*=[^=]|\breferencedBy\.(?:push|pull|splice|remove|addToSet)\(/;
    expect(WRITE.test(read('src/routes/images.js'))).toBe(false);
    expect(WRITE.test(read(HOME))).toBe(true);
    for (const bad of [
      'await UploadedImage.updateOne({ _id }, { $push: { referencedBy: { jobId } }, $set: { isReferenced: true } });',
      'image.isReferenced = false;',
      'image.referencedBy.push({ jobId });',
      "await M.updateMany({}, { $set: { isReferenced: false } });",
    ]) expect(WRITE.test(bad)).toBe(true);
    for (const fine of ['if (image.isReferenced) {', "const SELECT = '_id path tags jobId isReferenced referencedBy';", 'if (doc.isReferenced === true) {']) expect(WRITE.test(fine)).toBe(false);
  });

  // 기록을 더하는 꼴 — 목록에 넣기, 표시 켜기, 모델에 남아 있는 옛 메서드 부르기
  test('기록을 더하는 코드가 소스에 있는 파일 = 0', () => {
    const ADD = /\$(?:push|addToSet)\s*:\s*\{[^}]*\breferencedBy\b|\breferencedBy\.(?:push|addToSet|unshift)\(|\bisReferenced\s*(?::|=)\s*true\b/;
    expect(filesWith(ADD)).toEqual([]);
    expect(filesWith(/\.addReference\(/, { models: true })).toEqual([]);
    for (const bad of [
      'await UploadedImage.updateOne({ _id: doc._id }, { $push: { referencedBy: { jobId } }, $set: { isReferenced: true } });',
      'await M.updateOne({ _id }, { $addToSet: { referencedBy: { jobId } } });',
      'image.referencedBy.push({ jobId });',
      'image.isReferenced = true;',
      'await M.updateOne({ _id }, { $set: { isReferenced: true } });',
    ]) expect(`${bad} → ${ADD.test(bad)}`).toBe(`${bad} → true`);
    for (const fine of [
      "await UploadedImage.updateOne({ _id: id, 'referencedBy.jobId': job._id }, { $pull: { referencedBy: { jobId: job._id } } });",
      'await UploadedImage.updateOne({ _id: id, referencedBy: { $size: 0 } }, { $set: { isReferenced: false } });',
      'if (image.isReferenced) {',
    ]) expect(`${fine} → ${ADD.test(fine)}`).toBe(`${fine} → false`);
  });

  test('거두는 자리는 작업 삭제 한 곳이다', () => {
    expect(filesWith(/\breleaseReferenceImages\(/)).toEqual([HOME, DELETION]);
  });

  test('거둘 때 — 이 작업의 기록이 적힌 문서에만 손댄다', () => {
    const source = read(HOME);
    const start = source.indexOf('async function releaseReferenceImages(');
    const end = source.indexOf('\nmodule.exports', start);
    const body = source.slice(start, end);
    expect(start).toBeGreaterThan(0);
    expect(body).toMatch(/updateOne\(\{ _id: id, 'referencedBy\.jobId': job\._id \}, \{ \$pull: \{ referencedBy: \{ jobId: job\._id \} \} \}\)/);
    // 표시를 내리는 것은 기록을 실제로 거둔 문서이고, 남은 기록이 없을 때뿐이다
    expect(body).toMatch(/if \(!pulled\?\.modifiedCount\) continue;/);
    expect(body).toMatch(/updateOne\(\{ _id: id, referencedBy: \{ \$size: 0 \} \}, \{ \$set: \{ isReferenced: false \} \}\)/);
    expect(body.match(/\.updateOne\(/g)).toHaveLength(2);
    expect(body).not.toMatch(/findByIdAndUpdate\(|findOneAndUpdate\(|updateMany\(/);
  });

  test('작업 기록을 지우는 함수는 소유자 확인 직후 첫 변경으로 기록 거두기를 맡긴다', () => {
    expect(read(DELETION)).toMatch(/async function deleteJobRecord\(job, \{ deleteContent = false \} = \{\}\) \{\s*(?:\/\/[^\n]*\n\s*)*if \(!job\?\._id \|\| !job\.userId\) throw new Error\('[^']+'\);\s*(?:\/\/[^\n]*\n\s*)*await releaseReferenceImages\(job\);/);
    expect(countOf(read(DELETION), 'releaseReferenceImages(')).toBe(1);
  });
});

// 입력에 적힌 첨부 id 는 요청이 적어 보낸 값이다. 응답을 만들 때 그 id 로 미디어 문서를 붙이면 볼 수 있는 사람인지 따지지 않고 내주게 된다
describe('입력의 첨부 id 로 미디어 문서를 붙여 응답하지 않는다', () => {
  const isReadable = (node) => !!node && (node.type === 'StringLiteral' || node.type === 'ArrayExpression' || node.type === 'ObjectExpression'
    || (node.type === 'TemplateLiteral' && node.expressions.length === 0));
  const words = (text) => String(text).split(/\s+/).filter(Boolean);

  /** populate 에 넘긴 값에서 붙일 경로를 모은다 — 글 · 배열 · `{ path, populate }` (안쪽 populate 까지). 읽을 수 없는 꼴이면 unreadable 을 올린다 */
  function collectPaths(node, out) {
    if (!node) return;
    if (node.type === 'StringLiteral') out.paths.push(...words(node.value));
    else if (node.type === 'TemplateLiteral' && node.expressions.length === 0) out.paths.push(...words(node.quasis[0].value.cooked));
    else if (node.type === 'ArrayExpression') node.elements.forEach((element) => collectPaths(element, out));
    else if (node.type === 'ObjectExpression') {
      for (const prop of node.properties) {
        if (prop.type !== 'ObjectProperty' || prop.computed) { out.unreadable += 1; continue; }
        const key = prop.key.type === 'Identifier' ? prop.key.name : prop.key.value;
        if (key === 'path' || key === 'populate') collectPaths(prop.value, out);
      }
    } else out.unreadable += 1;
  }

  /** 이 소스의 populate 가 붙이는 경로들 — `.populate(…)` 호출과, 옵션으로 넘기는 `populate: …` 를 모두 본다 */
  function populatePathsOf(source) {
    const out = { paths: [], unreadable: 0 };
    traverse(parse(source), {
      'CallExpression|OptionalCallExpression'(nodePath) {
        const { callee, arguments: args } = nodePath.node;
        const name = callee.type === 'Identifier' ? callee.name
          : /MemberExpression$/.test(callee.type) && !callee.computed && callee.property.type === 'Identifier' ? callee.property.name
            : null;
        if (name !== 'populate') return;
        // `query.populate(경로, 고를 칸)` 은 첫 인자가 경로다. `Model.populate(문서, 경로)` 는 둘째다 — 첫 인자가 읽을 수 있는 꼴이 아니면 둘째를 본다
        const spec = isReadable(args[0]) ? args[0] : isReadable(args[1]) ? args[1] : null;
        if (spec) collectPaths(spec, out); else out.unreadable += 1;
      },
      ObjectProperty(nodePath) {
        const { key, computed, value } = nodePath.node;
        if (computed || (key.type === 'Identifier' ? key.name : key.value) !== 'populate') return;
        if (isReadable(value)) collectPaths(value, out);
      },
    });
    return out;
  }
  // 작업 입력 안의 경로 — 태그만 된다. 다른 문서를 거쳐 닿는 경로(`…jobId.inputData.…`)도 같다
  const isInputPath = (word) => /(^|\.)inputData\.(?!tags$)/.test(word);
  // 안쪽 populate 는 두 길(호출 · 옵션 칸)로 한 번씩 읽히므로 같은 경로는 한 번으로 센다
  const offendersOf = (source) => [...new Set(populatePathsOf(source).paths.filter(isInputPath))];

  test('작업 입력(inputData) 안의 참조를 붙이는 곳은 태그뿐이다', () => {
    const offenders = files.flatMap((file) => offendersOf(read(file)).map((word) => `${rel(file)}: ${word}`));
    expect(offenders).toEqual([]);
  });

  test('경로를 읽을 수 없는 populate 호출은 정해져 있다 — 변수로 넘기면 이 검사가 보지 못한다', () => {
    const unreadable = Object.fromEntries(files.map((file) => [rel(file), populatePathsOf(read(file)).unreadable]).filter(([, count]) => count > 0));
    // 미디어 목록의 공용 함수 한 곳 — 부르는 쪽이 `populate: [[…]]` 로 적어 넘기고, 그 값은 위 검사가 읽는다
    expect(unreadable).toEqual({ 'src/routes/images.js': 1 });
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    for (const bad of [
      "q.populate('inputData.referenceImages.imageId')",
      "q.populate({ path: 'inputData.referenceImages.imageId', select: 'url' })",
      'q.populate("inputData.additionalParams.start_image.imageId")',
      // 경로가 첫 칸이 아니다
      "q.populate({ select: 'url', path: 'inputData.referenceImages.imageId' })",
      // 배열
      "q.populate(['resultImages', 'inputData.referenceImages.imageId'])",
      "q.populate([{ path: 'resultImages' }, { path: 'inputData.referenceImages.imageId' }])",
      // 한 글에 여러 경로
      "q.populate('resultImages inputData.referenceImages.imageId')",
      // 문서에 붙이는 꼴
      "await ImageGenerationJob.populate(job, { path: 'inputData.referenceImages.imageId' })",
      "await ImageGenerationJob.populate(jobs, 'inputData.referenceImages.imageId')",
      "await job.populate('inputData.referenceImages.imageId')",
      // 안쪽 populate
      "q.populate({ path: 'steps.imageGenerationJobId', populate: { path: 'inputData.referenceImages.imageId' } })",
      // 옵션으로 넘기는 꼴
      "Model.find(filter, null, { populate: 'inputData.referenceImages.imageId' })",
      "listPage(Model, filter, { populate: [['inputData.referenceImages.imageId', 'url']] })",
      // 끼워 넣는 자리가 없는 템플릿
      'q.populate(`inputData.referenceImages.imageId`)',
      'q?.populate("inputData.referenceImages.imageId")',
    ]) expect(`${bad} → ${offendersOf(bad).length}`).toBe(`${bad} → 1`);
    for (const fine of [
      "q.populate('inputData.tags', 'name color isProjectTag')",
      "q.populate('resultImages')",
      "q.populate({ path: 'steps.imageGenerationJobId', select: 'workboardId inputData resultImages' })",
      // 고를 칸(select)은 경로가 아니다
      "q.populate('referencedBy.jobId', 'createdAt status inputData.prompt')",
      "q.populate({ path: 'jobId', select: 'inputData.prompt' })",
    ]) expect(`${fine} → ${offendersOf(fine).length}`).toBe(`${fine} → 0`);
    expect(populatePathsOf('q.populate(spec)').unreadable).toBe(1);
    expect(populatePathsOf('q.populate(...args)').unreadable).toBe(1);
    expect(populatePathsOf('q.populate(`inputData.${name}`)').unreadable).toBe(1);
    expect(populatePathsOf("q.populate({ ...base, path: 'tags' })").unreadable).toBe(1);
    expect(populatePathsOf("q.populate('tags', 'name')").unreadable).toBe(0);
  });
});

describe('소유 확인이 첨부의 내용을 읽는 사전 검사보다 먼저다', () => {
  test.each([REQUEST, RETRY])('%s', (file) => {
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
