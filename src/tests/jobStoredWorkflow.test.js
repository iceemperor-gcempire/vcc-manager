/**
 * 작업에 적어 둔 판의 워크플로 본문은 응답으로 나갈 꼴에 없다 (#1437) — src/models/ImageGenerationJob.js 의 toJSON
 *
 * 작업은 만들 때 판의 워크플로 본문을 `workflowData` 칸에 적어 둔다. 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸이라
 * (services/workboardView 의 "싣지 않는다"), 그 사본도 작업의 응답으로 나가지 않게 작업 스키마가 응답으로 나갈 꼴에서 뺀다.
 * 싣는 줄마다 빼는 것이 아니라 스키마 한 곳에서 뺀다 (서버 스키마가 저장된 키를 빼는 것과 같다). 여기서 고정하는 것:
 *   1. 응답으로 나갈 꼴에는 그 칸이 없고, 나머지 칸은 그대로다 — 직접 실을 때도, 생성물에 붙어 실릴 때도
 *   2. 실제로 보낸 워크플로(`resolvedWorkflowData`)는 실린다 — 작업 상세 화면이 작업 주인에게 보여 주는 값이다
 *   3. 문서 자체 · toObject() · 백업에 적는 줄에는 그대로 있다
 *   4. 그 칸을 빼고 읽은 문서도 던지지 않는다
 *   5. lean 으로 읽은 작업은 그 변환을 지나지 않는다 — 응답에 실을 작업을 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다.
 *      작업 모델에서 바로 이어 쓴 lean 조회를 표로 적어 둔다
 * 라우트의 응답 본문은 attachedBoardsRecords.test.js 가 요청마다 센다.
 *
 * **못 보는 것 (5).** 표는 작업 모델에서 한 식으로 이어 쓴 조회만 본다 (찾는 코드와 그 한계는 setup/leanReads.js). 다른 문서를
 * lean 으로 읽으며 붙여 읽는 작업(`populate('steps.imageGenerationJobId', …)`)은 attachedBoardsGuard.test.js 가 고른 칸을 본다.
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

afterAll(() => {
  KEY_NAMES.forEach((name, index) => {
    if (previousKeys[index] === undefined) delete process.env[name]; else process.env[name] = previousKeys[index];
  });
});

const COPY = 'ImageGenerationJob:workflowData';
const SENT_WORKFLOW = 'ImageGenerationJob:resolvedWorkflowData';
// 그 칸만 뺀 것 — 스키마의 변환을 쓰지 않고 따로 만든다 (견줄 대상이 같은 코드에서 나오지 않게)
const copyless = ({ workflowData: _copy, ...rest }) => rest;

describe('응답으로 나갈 꼴에는 판의 워크플로 사본이 없다', () => {
  test('그 칸은 판의 응답이 관리자가 아닌 사용자에게 싣지 않는 칸이다', () => {
    expect(Object.keys(SHAPES.BOARD_NOT_SHOWN)).toContain('workflowData');
  });

  test('문서 한 건 · 목록 · 다른 값 안에 든 문서 — 나머지 칸은 그대로다', () => {
    const job = fullDoc(ImageGenerationJob);
    const whole = sent(job.toObject());
    expect(marksIn(whole)).toEqual(expect.arrayContaining([COPY, SENT_WORKFLOW]));
    expect(sent(job)).toEqual(copyless(whole));
    for (const value of [job, job.toJSON(), { jobs: [job, fullDoc(ImageGenerationJob)] }, { data: { job } }]) {
      expect(keysNamed(sent(value), ['workflowData'])).toEqual([]);
      expect(marksIn(JSON.stringify(value))).not.toContain(COPY);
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
    expect(marksIn(sent(media.toObject()).jobId)).toContain(COPY);
    const wire = sent({ item: media });
    expect(keysNamed(wire, ['workflowData'])).toEqual([]);
    expect(marksIn(wire)).not.toContain(COPY);
    // 붙은 작업의 다른 칸은 실린다
    expect(marksIn(wire.item.jobId)).toEqual(expect.arrayContaining([SENT_WORKFLOW, 'ImageGenerationJob:inputData.prompt']));
    expect(wire.item.jobId).toEqual(copyless(sent(media.toObject()).jobId));
  });

  test('그 칸을 빼고 읽은 문서 — 던지지 않고, 빈 칸이 생기지도 않는다', () => {
    const raw = fullDoc(ImageGenerationJob).toObject();
    delete raw.workflowData;
    delete raw.resolvedWorkflowData;
    // 목록 조회가 읽는 꼴 (historyItems.withJobListFields)
    const listed = ImageGenerationJob.hydrate(raw, { workflowData: 0, resolvedWorkflowData: 0 });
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
    JSON.stringify(job);
    job.toJSON();
    expect(job.workflowData).toBe(stored);
    expect(job.toObject().workflowData).toBe(stored);
  });

  test('백업에 적는 줄에는 그대로 있다 — 백업은 lean 으로 읽고, 문서를 받아도 그 칸을 빼지 않는다', () => {
    const config = BACKUP_COLLECTIONS.find((entry) => entry.name === 'ImageGenerationJob');
    expect(config.model).toBe(ImageGenerationJob);
    expect([config.sensitiveFields || [], config.encryptFields || []]).toEqual([[], []]);
    const stored = fullDoc(ImageGenerationJob).toObject();
    expect(marksIn(processDoc(stored, config))).toEqual(expect.arrayContaining([COPY, SENT_WORKFLOW]));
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
