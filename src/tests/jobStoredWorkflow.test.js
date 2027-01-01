/**
 * 작업에 적어 둔 판의 워크플로 본문과 실행 명세는 응답으로 나갈 꼴에 없다 (#1437 · #1422) — src/models/ImageGenerationJob.js 의 toJSON
 *
 * 작업은 만들 때 판의 워크플로 본문을 `workflowData` 칸에 적어 둔다. 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸이라
 * (services/workboardView 의 "싣지 않는다"), 그 사본도 작업의 응답으로 나가지 않게 작업 스키마가 응답으로 나갈 꼴에서 뺀다.
 * 싣는 줄마다 빼는 것이 아니라 스키마 한 곳에서 뺀다 (서버 스키마가 저장된 키를 빼는 것과 같다).
 * 같은 때에 워커가 읽을 실행 명세를 `runSpec` 칸에 적어 둔다 (services/jobRun — 판의 입력 칸 정의 · 서버의 식별자 · 출력 종류 ·
 * 첨부를 읽을 소유자). 입력 칸 정의에는 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸(`formatString`)이 들어 있고, 실행할 때
 * 워커가 읽는 값이다 — 같은 자리에서 뺀다. 아래에서 "그 칸"은 이 둘이다. 여기서 고정하는 것:
 *   1. 응답으로 나갈 꼴에는 그 칸이 없고, 나머지 칸은 그대로다 — 직접 실을 때도, 생성물에 붙어 실릴 때도
 *   2. 입력을 채워 만든 워크플로(`resolvedWorkflowData`)는 실린다 — 작업 상세 화면이 작업 주인에게 보여 주는 값이다
 *      ("요청 워크플로우 JSON"). **판의 워크플로에 입력을 채운 것이라, 이 칸을 읽는 사람은 판의 워크플로를 읽는다** — 채울 자리가
 *      하나도 없는 본문이 JSON 으로 읽히지 않으면 적히는 글은 본문과 글자까지 같다 (읽히는 본문은 JSON 으로 다시 적어 보내므로
 *      띄어쓰기와 자동으로 바꾸는 seed 값 등이 다를 수 있다). 판의 워크플로를 작업 주인에게 가리는 칸이 아니다: 그것은 이 칸을
 *      누구에게 싣는가로 정해진다 — 라우트가 정하고(지금은 작업 주인과 관리자), 이 파일은 역할을 보지 않는다
 *      (1 이 빼는 것은 작업을 만들 때마다 적어 두는 사본이다).
 *      여기서 고정하는 것은 그 칸에 **적는 자리와 때**다: 보내기 직전에 만든 워크플로, 또는 채운 글이 JSON 으로 읽히지 않아
 *      실패했을 때의 그 글. 워크플로를 만들지 못하고 실패한 작업에는 아무것도 적지 않는다 — 만든 것이 없는 작업에 판의 본문을
 *      "요청한 워크플로"로 남기지 않는다. 적는 자리를 표로 적어 두고, 워커의 처리기를 실제로 실패시켜 본다
 *   3. 문서 자체 · toObject() · 백업에 적는 줄에는 그대로 있다
 *   4. 그 칸을 빼고 읽은 문서도 던지지 않는다
 *   5. lean 으로 읽은 작업은 그 변환을 지나지 않는다 — 응답에 실을 작업을 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다.
 *      작업 모델에서 바로 이어 쓴 lean 조회를 표로 적어 둔다
 * 라우트의 응답 본문은 attachedBoardsRecords.test.js 가 요청마다 센다.
 *
 * **못 보는 것 (5).** 표는 작업 모델에서 한 식으로 이어 쓴 조회만 본다 (찾는 코드와 그 한계는 setup/leanReads.js). 다른 문서를
 * lean 으로 읽으며 붙여 읽는 작업(`populate('steps.imageGenerationJobId', …)`)은 attachedBoardsGuard.test.js 가 고른 칸을 본다.
 * **못 보는 것 (2).** 적는 자리의 표는 칸 이름을 그대로 적은 식만 본다 (`{ resolvedWorkflowData: 값 }` · `x.resolvedWorkflowData = 값`).
 * 계산한 이름(`{ [name]: 값 }`) · 펼쳐 넣는 객체(`{ ...fields }`)로 적는 것은 보지 못한다 — 그 칸은 그런 꼴로 적지 않는다.
 * 표는 적힌 식을 글로 견줄 뿐이라, 그 식이 무엇을 담는지는 아래 "치환에 실패한 작업"이 처리기를 돌려 본다.
 */
const fs = require('fs');
const crypto = require('crypto');

// 백업 모듈은 불러올 때 백업 키를 읽는다 — 이 파일에서만 쓰는 지어낸 키를 정해 둔다 (돌리는 환경과 무관하게 같게)
const KEY_NAMES = ['BACKUP_ENCRYPTION_KEY', 'CONFIG_ENCRYPTION_KEY'];
const previousKeys = KEY_NAMES.map((name) => process.env[name]);
for (const name of KEY_NAMES) process.env[name] = crypto.randomBytes(32).toString('hex');

const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const GeneratedAudio = require('../models/GeneratedAudio');
const { processDoc } = require('../services/backupService');
const { BACKUP_COLLECTIONS } = require('../services/backupCollections');
const { SHAPES } = require('../services/workboardView');
const { fullDoc, sent, marksIn, keysNamed } = require('./setup/fullDocument');
const { leanReadsOf, leanReadTable } = require('./setup/leanReads');
const traverse = require('@babel/traverse').default;
const { ast, flat, literal, isMember, memberName, sourceFiles, rel, read } = require('./setup/sourceScan');
const queueService = require('../services/queueService');
const comfyUIService = require('../services/comfyUIService');
const { writeRunSpec } = require('../services/jobRun');

afterAll(() => {
  KEY_NAMES.forEach((name, index) => {
    if (previousKeys[index] === undefined) delete process.env[name]; else process.env[name] = previousKeys[index];
  });
});

const COPY = 'ImageGenerationJob:workflowData';
const SPEC = 'ImageGenerationJob:runSpec';
const SENT_WORKFLOW = 'ImageGenerationJob:resolvedWorkflowData';
const WITHHELD = ['workflowData', 'runSpec'];
// 그 칸만 뺀 것 — 스키마의 변환을 쓰지 않고 따로 만든다 (견줄 대상이 같은 코드에서 나오지 않게)
const copyless = ({ workflowData: _copy, runSpec: _spec, ...rest }) => rest;

describe('응답으로 나갈 꼴에는 판의 워크플로 사본과 실행 명세가 없다', () => {
  test('그 칸은 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸이다 — 실행 명세에는 입력 칸 정의가 통째로 들어 있다', () => {
    expect(Object.keys(SHAPES.BOARD_NOT_SHOWN)).toContain('workflowData');
    expect(Object.keys(SHAPES.INPUT_FIELD_NOT_SHOWN)).toEqual(['formatString']);
    const field = { name: 'steps', type: 'number', formatString: '{{##steps##}}' };
    expect(JSON.parse(writeRunSpec({ additionalInputFields: [field] }, [])).additionalInputFields).toEqual([field]);
  });

  test('문서 한 건 · 목록 · 다른 값 안에 든 문서 — 나머지 칸은 그대로다', () => {
    const job = fullDoc(ImageGenerationJob);
    const whole = sent(job.toObject());
    expect(marksIn(whole)).toEqual(expect.arrayContaining([COPY, SPEC, SENT_WORKFLOW]));
    expect(sent(job)).toEqual(copyless(whole));
    for (const value of [job, job.toJSON(), { jobs: [job, fullDoc(ImageGenerationJob)] }, { data: { job } }]) {
      expect(keysNamed(sent(value), WITHHELD)).toEqual([]);
      expect(marksIn(JSON.stringify(value))).not.toContain(COPY);
      expect(marksIn(JSON.stringify(value))).not.toContain(SPEC);
      // 실제로 보낸 워크플로는 실린다
      expect(marksIn(JSON.stringify(value))).toContain(SENT_WORKFLOW);
    }
  });

  test.each([
    ['이미지', GeneratedImage],
    ['영상', GeneratedVideo],
    ['오디오', GeneratedAudio],
  ])('생성물에 붙어 실릴 때도 없다 — %s 에 통째로 붙여 읽은 작업', (_label, Media) => {
    const media = fullDoc(Media);
    media.jobId = fullDoc(ImageGenerationJob);
    expect(media.populated('jobId')).toBeTruthy();
    expect(marksIn(sent(media.toObject()).jobId)).toEqual(expect.arrayContaining([COPY, SPEC]));
    const wire = sent({ item: media });
    expect(keysNamed(wire, WITHHELD)).toEqual([]);
    expect(marksIn(wire)).not.toContain(COPY);
    expect(marksIn(wire)).not.toContain(SPEC);
    // 붙은 작업의 다른 칸은 실린다
    expect(marksIn(wire.item.jobId)).toEqual(expect.arrayContaining([SENT_WORKFLOW, 'ImageGenerationJob:inputData.prompt']));
    expect(wire.item.jobId).toEqual(copyless(sent(media.toObject()).jobId));
  });

  test('그 칸을 빼고 읽은 문서 — 던지지 않고, 빈 칸이 생기지도 않는다', () => {
    const raw = fullDoc(ImageGenerationJob).toObject();
    delete raw.workflowData;
    delete raw.runSpec;
    delete raw.resolvedWorkflowData;
    // 목록 조회가 읽는 꼴 (historyItems.withJobListFields)
    const listed = ImageGenerationJob.hydrate(raw, { workflowData: 0, runSpec: 0, resolvedWorkflowData: 0 });
    expect(sent(listed)).toEqual(sent(raw));
    // 이름으로 고른 칸만 읽은 문서
    const id = 'a'.repeat(24);
    expect(sent(ImageGenerationJob.hydrate({ _id: id, status: 'completed' }, { _id: 1, status: 1 }))).toEqual({ _id: id, status: 'completed' });
  });
});

describe('문서에는 그대로 있다', () => {
  test('문서 · toObject() — 응답으로 나갈 꼴로 바꾼 뒤에도 같다', () => {
    const job = fullDoc(ImageGenerationJob);
    const stored = job.workflowData;
    const spec = job.runSpec;
    expect([stored, spec]).toEqual([`§${COPY}§`, `§${SPEC}§`]);
    JSON.stringify(job);
    job.toJSON();
    expect(job.workflowData).toBe(stored);
    expect(job.toObject().workflowData).toBe(stored);
    expect(job.runSpec).toBe(spec);
    expect(job.toObject().runSpec).toBe(spec);
  });

  test('백업에 적는 줄에는 그대로 있다 — 백업은 lean 으로 읽고, 문서를 받아도 그 칸을 빼지 않는다', () => {
    const config = BACKUP_COLLECTIONS.find((entry) => entry.name === 'ImageGenerationJob');
    expect(config.model).toBe(ImageGenerationJob);
    expect([config.sensitiveFields || [], config.encryptFields || []]).toEqual([[], []]);
    const stored = fullDoc(ImageGenerationJob).toObject();
    expect(marksIn(processDoc(stored, config))).toEqual(expect.arrayContaining([COPY, SPEC, SENT_WORKFLOW]));
  });
});

describe('작업 모델을 lean 으로 읽는 자리 — 바로 이어 쓴 조회', () => {
  test('수집기 — 작업 모델에서 이어 쓴 lean 조회만 잡는다', () => {
    const head = "const ImageGenerationJob = require('../models/ImageGenerationJob');\nconst Workboard = require('../models/Workboard');\n";
    expect(leanReadsOf(`${head}async function a() { return ImageGenerationJob.findById(id).select('status').lean(); }`, 'ImageGenerationJob'))
      .toEqual(["ImageGenerationJob.findById(id).select('status').lean()"]);
    expect(leanReadsOf(`${head}async function a() { await ImageGenerationJob.find({}); await Workboard.find({}).lean(); }`, 'ImageGenerationJob')).toEqual([]);
    expect(leanReadsOf("async function a() { return require('../models/ImageGenerationJob').find({}).lean(); }", 'ImageGenerationJob'))
      .toEqual(["require('../models/ImageGenerationJob').find({}).lean()"]);
  });

  test('바로 이어 쓴 lean 조회는 정해져 있다', () => {
    // 줄이 생기면: 그 값이 응답에 실리는가를 본다 — 실린다면 이름으로 고른 칸만 읽는다 (`.select('이름 …')`)
    expect(leanReadTable('ImageGenerationJob', (file) => fs.readFileSync(file, 'utf8'))).toEqual({
      // 기동 때 도는 이관 — 결과물의 순서 칸을 채운다 (응답이 없다)
      'src/migrations/migrateMediaOrderIndex.js': [
        'ImageGenerationJob.find({ $or: [ { resultImages: { $exists: true, $ne: [] } }, { resultVideos: { $exists: true, $ne: [] } } ] }).lean()',
      ],
      // 지우려는 콘텐츠가 실행 중인 작업에 물려 있는지 — 식별자만 읽는다
      'src/routes/images.js': ["ImageGenerationJob.find({ _id: { $in: allJobRefs }, status: { $in: ['pending', 'processing'] } }).select('_id').lean()"],
      // 채팅 도구의 작업 조회 — 읽은 문서를 싣지 않고, 상태 · 진행 · 결과물 식별자만 꺼내 답한다
      'src/services/chatTools.js': ['ImageGenerationJob.findById(jobId).lean()'],
      // 아래는 응답에 싣지 않는 읽기다 — 상태 · 대기열 번호만 읽거나(이름으로 고른 칸), 실행 중인 단계가 결과물을 읽는다
      'src/services/jobCancelCheck.js': ["ImageGenerationJob.findById(jobId).select('status').lean()"],
      'src/services/jobDeletionService.js': ["ImageGenerationJob.find({ userId, status: { $in: ['pending', 'processing'] } }).select('_id queueJobId').lean()"],
      'src/services/jobReconcileService.js': [
        "ImageGenerationJob.find({ status: { $in: ['pending', 'processing'] } }).select('_id status queueJobId').lean()",
        "ImageGenerationJob.find({ status: { $in: ['pending', 'processing'] }, createdAt: { $lt: before } }).select('_id').lean()",
      ],
      'src/services/pipelineRunService.js': ["ImageGenerationJob.findById(job._id).populate('resultImages').lean()"],
      'src/services/queueService.js': [
        "ImageGenerationJob.findById(jobId).select('status').lean()",
        "ImageGenerationJob.findById(jobId).select('status').lean()",
      ],
    });
  });
});

describe('치환해 만든 워크플로 칸(resolvedWorkflowData)을 적는 자리', () => {
  const FIELD = 'resolvedWorkflowData';
  // 그 이름의 칸에 값을 적는 식 — `{ resolvedWorkflowData: 값 }` · `x.resolvedWorkflowData = 값`. 구조 분해로 읽는 것은 적는 것이 아니다
  const writesOf = (code) => {
    const rows = [];
    traverse(ast(code), {
      ObjectProperty(at) {
        if (at.parentPath.isObjectPattern()) return;
        const { key, computed, value } = at.node;
        const name = !computed && key.type === 'Identifier' ? key.name : literal(key);
        if (name === FIELD) rows.push(flat(code, value));
      },
      AssignmentExpression(at) {
        const { left, right } = at.node;
        if (isMember(left) && memberName(left) === FIELD) rows.push(flat(code, right));
      },
    });
    return rows;
  };

  test('수집기 — 그 이름의 칸에 적는 식만 잡는다', () => {
    expect(writesOf('await Job.findByIdAndUpdate(id, { resolvedWorkflowData: built });')).toEqual(['built']);
    expect(writesOf("await Job.updateOne({ _id: id }, { $set: { 'resolvedWorkflowData': a || b } });")).toEqual(['a || b']);
    expect(writesOf('job.resolvedWorkflowData = board.workflowData; job.other["resolvedWorkflowData"] = x;')).toEqual(['board.workflowData', 'x']);
    expect(writesOf('const resolvedWorkflowData = 1; fn({ resolvedWorkflowData });')).toEqual(['resolvedWorkflowData']);
    // 읽는 것 · 조회에서 빼는 글 · 다른 칸
    expect(writesOf("const { resolvedWorkflowData } = job; query.select('-resolvedWorkflowData'); show(job.resolvedWorkflowData); x = { workflowData: 1 };")).toEqual([]);
  });

  test('치환이 만든 값만 적는다 — 판의 워크플로 본문을 그대로 옮겨 적는 자리가 없다', () => {
    const table = {};
    for (const file of sourceFiles()) {
      const rows = writesOf(read(file));
      if (rows.length > 0) table[rel(file)] = rows;
    }
    // 줄이 생기거나 달라지면: 그 값이 **이 작업이 입력을 채워 만든 것**인지 본다. 만든 것이 없는데 판의 문서에서 읽은
    // 본문(`workflowData`)을 적지 않는다
    expect(table).toEqual({
      // 스키마의 칸 정의
      'src/models/ImageGenerationJob.js': ['{ type: String, required: false }'],
      'src/services/queueService.js': [
        // 치환한 글이 JSON 으로 읽히지 않아 실패했을 때 — 치환이 만든 그 글 (있을 때만 적는다)
        'injectError.resolvedWorkflowString',
        // 보내기 직전 — 치환해 만든 워크플로
        'JSON.stringify(workflowJson)',
      ],
    });
  });
});

describe('워크플로를 만들다 실패한 작업 — 만든 글이 있을 때만 적는다', () => {
  const BOARD_TEXT = 'BOARD-WORKFLOW-BODY';
  const OWNER = 'a'.repeat(24);
  const JOB = 'b'.repeat(24);
  let update;
  beforeEach(() => {
    update = jest.spyOn(ImageGenerationJob, 'findByIdAndUpdate').mockResolvedValue(null);
    for (const level of ['log', 'warn', 'error']) jest.spyOn(console, level).mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  // 워커가 ComfyUI 판의 작업을 넘기는 처리기 — 이미지 · 영상 · 오디오가 같은 함수다
  const handler = queueService.SERVICE_MAP['ComfyUI:image'];
  const run = (workboardData) => handler({
    workboardData: { serverUrl: 'http://comfy.invalid', outputFormat: 'image', ...workboardData },
    inputData: { prompt: '내 프롬프트', userId: OWNER },
    job: { progress: jest.fn() },
    jobId: JOB,
    attachmentOwners: [OWNER],
  });

  test('세 출력 종류가 같은 처리기를 쓴다', () => {
    expect(queueService.SERVICE_MAP['ComfyUI:video']).toBe(handler);
    expect(queueService.SERVICE_MAP['ComfyUI:audio']).toBe(handler);
  });

  test('치환을 준비하다 던졌으면(만든 글이 없다) 아무것도 적지 않는다', async () => {
    // 치환이 칸을 읽다가 던진다 — 워크플로를 읽기도 전이라 치환한 글이 없다
    const broken = { name: 'steps', type: 'string', get formatString() { throw new Error('칸을 읽다 실패'); } };
    const workflowData = `{"1":{"note":"${BOARD_TEXT}","text":"{{##prompt##}}"}}`;
    const submit = jest.spyOn(comfyUIService, 'submitWorkflow');
    await expect(run({ workflowData, additionalInputFields: [broken] })).rejects.toThrow('칸을 읽다 실패');
    expect(update).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  test('치환한 글이 JSON 으로 읽히지 않았으면 그 글을 적는다 — 치환이 만든 값이다', async () => {
    // 따옴표 없이 적은 자리 — 치환한 뒤에도 JSON 이 아니다
    const workflowData = `{"1":{"note":"${BOARD_TEXT}","text": {{##prompt##}} }}`;
    const submit = jest.spyOn(comfyUIService, 'submitWorkflow');
    await expect(run({ workflowData, additionalInputFields: [] })).rejects.toThrow(/Workflow JSON parse failed/);
    expect(submit).not.toHaveBeenCalled();
    expect(update.mock.calls).toEqual([[JOB, { resolvedWorkflowData: workflowData.replace('{{##prompt##}}', '내 프롬프트') }]]);
    expect(update.mock.calls[0][1].resolvedWorkflowData).not.toBe(workflowData);
  });

  test('채울 자리가 없는 본문이 JSON 으로 읽히지 않으면 적히는 글은 본문과 같다 — 판의 워크플로를 가리는 칸이 아니다', async () => {
    // 입력을 채운 글에는 판의 워크플로가 들어 있다 (성공한 작업의 "보낼 워크플로"도 그렇다). 채울 자리가 없고 JSON 으로
    // 읽히지 않는 본문이면 글자까지 같다.
    // 판의 워크플로를 작업 주인에게 싣지 않기로 하면 고칠 곳은 이 칸을 싣는 쪽(작업 스키마의 응답으로 나갈 꼴)이다 — 적는 쪽이 아니다
    const workflowData = `{"1":{"note":"${BOARD_TEXT}" "text":"고정된 글"}}`;   // 쉼표가 빠졌다
    await expect(run({ workflowData, additionalInputFields: [] })).rejects.toThrow(/Workflow JSON parse failed/);
    expect(update.mock.calls).toEqual([[JOB, { resolvedWorkflowData: workflowData }]]);
  });

  test('치환에 성공하면 보내기 직전에, 보낼 워크플로를 적는다', async () => {
    const workflowData = `{"1":{"note":"${BOARD_TEXT}","text":"{{##prompt##}}"}}`;
    const order = [];
    update.mockImplementation(async () => { order.push('적는다'); return null; });
    const submit = jest.spyOn(comfyUIService, 'submitWorkflow').mockImplementation(async () => { order.push('보낸다'); return { images: [] }; });
    await run({ workflowData, additionalInputFields: [] });
    expect(order).toEqual(['적는다', '보낸다']);
    const sentWorkflow = submit.mock.calls[0][1];
    expect(sentWorkflow).toEqual({ 1: { note: BOARD_TEXT, text: '내 프롬프트' } });
    expect(update.mock.calls).toEqual([[JOB, { resolvedWorkflowData: JSON.stringify(sentWorkflow) }]]);
  });
});
