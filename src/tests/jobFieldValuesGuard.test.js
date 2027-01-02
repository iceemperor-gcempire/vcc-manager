/**
 * 생성 작업의 입력에서 칸 값을 읽는 곳은 하나다 (#1435) — 소스를 읽어 그 구조를 표로 적어 둔다.
 *
 * 규칙 (docs/CODE_INVARIANTS.md 13절): 판의 칸마다 값 하나를 읽는 순서는 `src/services/jobFieldValues.js` 한 파일에 있고,
 * 사전 검사 · 작업 기록 · 실행기 · 결과물의 기록이 그 파일에서 읽는다. 읽는 자리마다 순서를 따로 두면 검사한 값과 실행되는 값이 어긋난다.
 *
 * 이 검사가 보는 것 (문법 트리로 읽는다 — 띄어쓰기 · 줄바꿈 · `?.` 와 무관하다):
 *   ① `additionalParams` 라는 이름으로 값을 꺼내는 자리 (`x.additionalParams` · `x['additionalParams']` · `const { additionalParams } = x`)
 *   ② 값을 읽는 함수(`jobValuesOf`)를 부르는 자리
 *   ③ 생성 작업의 입력을 받는 파일이 그 입력에서 이름으로 직접 읽는 칸, 그리고 계산한 이름으로 읽는 자리(`inputData[이름]`)
 *   ④ 옛 읽기 함수의 이름 · 글 작업판의 role 읽기(`getFieldValueByRole`)를 부르는 자리
 * 보지 못하는 것: 입력을 다른 이름의 변수에 옮겨 담아 읽는 코드, 함수로 넘겨받은 쪽이 읽는 코드. 그래서 동작은 표로 따로 본다 —
 * jobInputOneValue.test.js 가 요청 → 저장 → 실행을 실제 코드로 지나며, 받은 요청이 판의 제한 안의 값으로만 실행되는지를 판의 정의로 판정한다.
 *
 * 깨지면 표에 한 줄 더하기 전에 **그 값을 jobFieldValues 에서 읽을 수 있는지**부터 본다 — 읽을 수 있으면 표가 아니라 코드를 고친다.
 */
const traverse = require('@babel/traverse').default;
const { rel, sourceFiles, read, CHAT_FILES, ast, flat, isMember, memberName, importedUses } = require('./setup/sourceScan');

const HOME = 'src/services/jobFieldValues.js';
const WORKER = 'src/services/queueService.js';
const REQUEST = 'src/services/generationRequest.js';
const ATTACHMENTS = 'src/services/attachmentOwnership.js';
const GUARDS = [
  'src/services/fieldValueGuard.js', 'src/services/modelFolderGuard.js', 'src/services/loraFolderGuard.js',
  'src/services/videoAudioGuard.js', 'src/services/imageOrientationGuard.js',
];

const files = sourceFiles().map(rel).filter((file) => !file.startsWith('src/models/')).sort();
const tableOf = (rowsOf) => Object.fromEntries(files.map((file) => [file, rowsOf(read(file))]).filter(([, rows]) => rows.length > 0));

// ① `additionalParams` 라는 이름으로 값을 꺼내는 자리 — 객체를 만들며 그 이름의 칸에 적는 것(`{ additionalParams: 값 }`)은 꺼내는 것이 아니다
function paramsReads(code) {
  const rows = [];
  traverse(ast(code), {
    enter(at) {
      const { node } = at;
      if (isMember(node) && memberName(node) === 'additionalParams') {
        const target = at.parentPath.node;
        const written = target.type === 'AssignmentExpression' && target.left === node;
        rows.push(`${written ? '적는다' : '꺼낸다'}: ${flat(code, node)}`);
      }
      if (node.type === 'ObjectPattern') {
        for (const prop of node.properties) {
          if (prop.type === 'ObjectProperty' && !prop.computed && prop.key.name === 'additionalParams') rows.push('꺼낸다: { additionalParams } = …');
        }
      }
    },
  });
  return rows.sort();
}

// ③ 입력을 담은 변수에서 이름으로 직접 읽는 칸 — `inputData.x` · `queued.x` …, 그리고 계산한 이름으로 읽는 자리
const INPUT_HOLDERS = ['inputData', 'enhancedInputData', 'inputLike', 'input', 'queued', 'received', 'jobInput', 'stored'];
function directReads(code) {
  const rows = [];
  traverse(ast(code), {
    enter(at) {
      const { node } = at;
      if (!isMember(node) || node.object.type !== 'Identifier' || !INPUT_HOLDERS.includes(node.object.name)) return;
      const name = memberName(node);
      rows.push(name === null ? `${node.object.name}[계산한 이름] — ${flat(code, node)}` : `${node.object.name}.${name}`);
    },
  });
  return [...new Set(rows)].sort();
}

test('검사할 파일을 찾았다', () => {
  expect(files.length).toBeGreaterThan(150);
  for (const file of [HOME, WORKER, REQUEST, ATTACHMENTS, ...GUARDS]) expect(files).toContain(file);
});

describe('① additionalParams 에서 값을 꺼내는 자리', () => {
  test('자리는 다섯 파일이다 — 값을 읽는 곳 · 첨부를 읽는 곳 · 본문에서 옮겨 싣는 곳 · 결과물에 받은 값을 적는 곳 · 글 작업판의 role 읽기', () => {
    const table = tableOf(paramsReads);
    for (const chat of CHAT_FILES) delete table[chat];   // 채팅 탭의 파일은 줄을 고정하지 않는다 — 아래에서 파일 이름만 본다
    expect(table).toEqual({
      [HOME]: ['꺼낸다: input.additionalParams'],                         // 칸마다 값 하나를 읽는 곳
      [ATTACHMENTS]: ['꺼낸다: inputData?.additionalParams'],              // 첨부 칸의 값에서 미디어 id 를 읽는 곳 (#1422, 9절)
      [REQUEST]: ['꺼낸다: { additionalParams } = …'],                     // 본문에서 작업 입력으로 옮겨 싣는다 (값은 읽지 않는다)
      [WORKER]: ['꺼낸다: inputData.additionalParams'],                    // 결과물의 기록에 받은 값 그대로 적는다 (값은 읽지 않는다)
      // 글 작업판(대화 · 프롬프트 작성 · 실행 루프의 글 단계)의 role 읽기 — getFieldValueByRole 하나가 여섯 번 읽는다. 생성 작업의 입력은 이 함수로 읽지 않는다 (④)
      'src/utils/customFieldHelpers.js': Array(6).fill('꺼낸다: inputData.additionalParams'),
    });
  });

  test('채팅 탭에서 그 이름이 나오는 파일 — 생성 요청에 넘길 값을 만든다 (판의 칸으로만 만든다)', () => {
    const table = tableOf(paramsReads);
    expect(CHAT_FILES.filter((file) => table[file])).toEqual(['src/services/chatTools.js']);
  });

  test('검사가 그 꼴을 실제로 잡는다', () => {
    for (const bad of [
      'const n = inputData.additionalParams?.n || inputData.n;',
      "const v = inputData['additionalParams'][field.name];",
      'const { additionalParams } = inputData;',
      'const { prompt, additionalParams: params = {} } = job.inputData;',
      'const ap = inputLike?.additionalParams || {};',
    ]) expect([bad, paramsReads(bad).length]).toEqual([bad, 1]);
    for (const fine of ['const jobInput = { prompt, additionalParams: inputData };', 'run({ additionalParams });', "filter['inputData.additionalParams.n'] = 1;"]) {
      expect([fine, paramsReads(fine)]).toEqual([fine, []]);
    }
  });
});

describe('② 값을 읽는 함수를 부르는 자리', () => {
  const calls = (file) => importedUses(read(file), file, HOME, (name, call, code) => (call ? `${name}(${call.arguments.map((arg) => flat(code, arg)).join(', ')})` : null));

  test('사전 검사 다섯 · 생성 요청 · 워커가 부른다', () => {
    const table = {};
    for (const file of files) {
      const { rows, problems } = calls(file);
      expect([file, problems]).toEqual([file, []]);
      const reads = rows.filter((row) => row.startsWith('jobValuesOf('));
      if (reads.length > 0) table[file] = reads;
    }
    expect(table).toEqual({
      'src/services/fieldValueGuard.js': ['jobValuesOf(workboard, inputData)'],
      'src/services/modelFolderGuard.js': ['jobValuesOf(workboard, inputData)'],
      'src/services/loraFolderGuard.js': ['jobValuesOf(workboard, inputData)', 'jobValuesOf(workboard, inputData)'],
      'src/services/generationGuard.js': ['jobValuesOf(workboard, inputData)'],
      'src/services/pipelineRunService.js': ['jobValuesOf(workboard, inputData)'],
      'src/services/videoAudioGuard.js': ['jobValuesOf(workboard, inputLike)'],
      'src/services/imageOrientationGuard.js': ['jobValuesOf(workboard, inputLike)'],
      // 본문에서 옮겨 실은 값으로 내장 입력 셋(모델 · 크기 · 부정 프롬프트)을 읽어 작업 입력에 적는다
      [REQUEST]: ['jobValuesOf(wb, received)'],
      // 모델 서버 처리기 셋 · ComfyUI 첨부 선택 · 프롬프트 글 · 워크플로 치환 · 결과물의 기록
      [WORKER]: [
        'jobValuesOf(workboardData, inputData)',
        'jobValuesOf(workboardData, inputData)', 'jobValuesOf(workboardData, inputData)', 'jobValuesOf(workboardData, inputData)',
        'jobValuesOf(workboard, inputData)', 'jobValuesOf(workboard, inputData)', 'jobValuesOf(workboard, inputData)',
      ],
    });
  });

  test('재시도 · 실행 루프의 생성 단계는 사전 검사에 입력을 통째로 넘긴다 — 검사가 그 입력을 같은 함수로 읽는다', () => {
    const retry = read('src/routes/jobs.js');
    for (const call of [
      'findModelFolderViolation(retryWb, job.inputData || {})',
      'findLoraFieldViolation(retryWb, job.inputData || {})',
      'findFieldValueViolation(retryWb, job.inputData || {})',
    ]) expect(`${call} × ${retry.split(call).length - 1}`).toBe(`${call} × 1`);
    const step = read('src/services/pipelineRunService.js');
    for (const call of ['findModelFolderViolation(workboard, jobInput)', 'findLoraFieldViolation(workboard, jobInput)', 'findFieldValueViolation(workboard, jobInput)']) {
      expect(`${call} × ${step.split(call).length - 1}`).toBe(`${call} × 1`);
    }
    // 생성 요청은 만든 작업 입력을 넘긴다 — 요청 본문을 넘기는 검사가 없다
    const request = read(REQUEST);
    for (const call of ['findModelFolderViolation(wb, queued)', 'findLoraFieldViolation(wb, queued)', 'findFieldValueViolation(wb, queued)']) {
      expect(`${call} × ${request.split(call).length - 1}`).toBe(`${call} × 1`);
    }
    expect(request).not.toMatch(/\blookupInput\b|\.\.\.body\b/);
  });
});

describe('③ 생성 작업의 입력을 받는 파일이 그 입력에서 직접 읽는 칸', () => {
  test('칸 값이 아닌 것만 직접 읽는다', () => {
    const table = Object.fromEntries([WORKER, REQUEST, ...GUARDS].map((file) => [file, directReads(read(file))]).filter(([, rows]) => rows.length > 0));
    expect(table).toEqual({
      [WORKER]: [
        'inputData.additionalParams',   // 결과물의 기록에 받은 값 그대로 (①)
        'inputData.priority',           // 대기열의 우선순위
        'inputData.tags',               // 태그 — 푸는 곳은 tagAccess 다 (10절)
        'inputData.userId',             // 작업 주인 — 워커가 붙인 값이다 (9절)
      ],
      [REQUEST]: ['queued.prompt'],     // 프롬프트의 LoRA 태그 검사
    });
  });

  test('검사가 그 꼴을 실제로 잡는다 — 계산한 이름으로 읽는 것까지', () => {
    expect(directReads('const raw = inputData[fieldName] || field.defaultValue;')).toEqual(['inputData[계산한 이름] — inputData[fieldName]']);
    expect(directReads('const q = inputData.quality; const s = inputLike?.seed; const m = queued["aiModel"];')).toEqual(['inputData.quality', 'inputLike.seed', 'queued.aiModel']);
    expect(directReads('const values = jobValuesOf(workboard, inputData); attachmentIdsOf(inputData, field);')).toEqual([]);
  });
});

describe('④ 옛 읽기 함수는 없다', () => {
  const OLD = /\b(getModelValue|getImageSizeValue|getNegativePromptValue|candidateModelValues|effectiveValue|builtInSlotValue|paramOrDefault|extractOptionValue|lookupInput)\b/;

  test('그 이름이 소스에 없다', () => {
    expect(files.filter((file) => OLD.test(read(file)))).toEqual([]);
  });

  test('role 로 읽는 함수(getFieldValueByRole)를 부르는 곳은 글 작업판의 둘이다 — 생성 작업의 입력은 그 함수로 읽지 않는다', () => {
    const table = Object.fromEntries(files
      .map((file) => [file, read(file).split('getFieldValueByRole(').length - 1])
      .filter(([file, count]) => count > 0 && file !== 'src/utils/customFieldHelpers.js'));
    expect(table).toEqual({
      'src/routes/jobs.js': 3,                    // 글 작업판 실행(generate-prompt) — 시스템 프롬프트 · 모델 · 온도
      'src/services/pipelineRunService.js': 3,    // 실행 루프의 글 단계 — 같은 셋
    });
  });
});
