/**
 * 미디어 문서를 싣는 응답의 주소 (#1419) — 라우트를 지난 응답 본문으로 본다
 *
 * 응답에 실리는 서명 주소는 미디어 문서의 주소 칸(`url` · `thumbnailUrl`)에서 나온 것이다. 길마다 고정한다:
 *   문서로 읽어 싣는다       GET /api/jobs/:id — 붙여 읽은 결과물(이미지 · 영상 · 오디오)
 *                          GET /api/chat/sessions/:id — 그 대화에서 만든 작업에 붙여 읽은 결과물 (#1444)
 *   lean 으로 읽어 싣는다    GET /api/projects/:projectId/pipeline-runs/:runId · GET /api/sequence-runs/:runId —
 *                          싣는 줄에서 결과물의 경로를 적어 서명한다 (lean 으로 읽은 값은 스키마의 변환을 지나지 않는다)
 *   받은 글을 되돌려 준다     PATCH /api/jobs/:id/memo
 * 그 밖의 자리에 적힌 주소 글은 저장된 그대로 실린다 — 작업의 메모 · 프롬프트, 입력에 사본으로 든 미디어의 주소(저장 경로로 적힌 것 ·
 * 서명째 저장돼 있던 것), 실행 기록의 글.
 * **이 파일의 모든 요청은 `ask` 를 지나고, 거기서 응답에 실린 유효한 서명 주소 전부를 건넨 표(자리 → 저장 경로)와 견준다.**
 *
 * 모델 · 판정 파일은 실물이고 조회만 흉내 낸다. 조회 흉내는 조건 · 고른 칸 · 붙여 읽기를 평가하지 않는다 — 견본을 그 길의 조회가
 * 읽는 꼴로 만든다 (문서로 읽는 길에는 문서를, lean 으로 읽는 길에는 일반 객체를). 실제 조회가 읽어 오는 꼴과 화면은 알파에서 본다.
 * 저장하는 길(파이프라인 단계의 입력 · 프로젝트 가져오기)이 서명을 떼는 것은 pipelinePromptEnhanceSave · projectImportTags 테스트가,
 * id 로 풀어 싣는 길(표지 · 대표 이미지 · 첨부 조회)은 mediaByIdRoutes.test.js 가 본다.
 */
const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');

let mockCurrentUser;
let mockProject;

jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    requireAuth: (req, res, next) => (req.user ? next() : res.status(401).json({ message: 'Authentication required' })),
  };
});
jest.mock('../middleware/projectAccess', () => ({
  loadProjectForRead: () => async () => mockProject,
  loadProjectForManage: () => async () => mockProject,
}));
jest.mock('../services/queueService', () => ({
  addImageGenerationJob: jest.fn(), getQueueStats: jest.fn(), cancelQueueJob: jest.fn(), abortActiveJob: jest.fn(),
}));
jest.mock('../services/pipelineRunService', () => ({
  startPipelineRun: jest.fn(), retryPipelineRun: jest.fn(), startSequenceRun: jest.fn(), retrySequenceRun: jest.fn(),
}));
jest.mock('../services/deletionGuards', () => ({ findUploadedTextUsers: jest.fn(), describeUsers: jest.fn(() => ''), isBuiltinTagName: jest.fn(() => false) }));

const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const ConversationJob = require('../models/ConversationJob');
const PipelineRun = require('../models/PipelineRun');
const SequenceRun = require('../models/SequenceRun');
const Sequence = require('../models/Sequence');
const { BY_NAME } = require('../models/mediaModels');
const { signedResponses } = require('../utils/mediaAddress');
const { fullDoc, sent } = require('./setup/fullDocument');
const { liveAddressesIn } = require('./setup/signedAddress');

const oid = () => new mongoose.Types.ObjectId();
const member = { _id: oid(), isAdmin: false, groupIds: [] };
const admin = { _id: oid(), isAdmin: true, groupIds: [] };
const PROJECT_ID = oid();

// 미디어 문서가 아닌 자리에 적힌 주소 글 — 저장 경로로 적힌 사본과, 서명째 저장돼 있던 사본(기한이 지났다)
const COPY = '/uploads/reference/copied-input.png';
const COPY_THUMB = '/uploads/videos/copied-input.jpg';
const STALE = '/api/files/reference/stored-with-signature.png?expires=1700000000&sig=00000000';
/** 입력에 사본으로 든 첨부 — 화면이 저장해 둔 꼴 */
const copiedInputs = () => ({
  reference: [{ imageId: String(oid()), image: { _id: String(oid()), url: COPY, originalName: 'input.png' } }],
  clip: [{ videoId: String(oid()), video: { _id: String(oid()), url: STALE, thumbnailUrl: COPY_THUMB } }],
});

// Mongoose 조회 흉내 — 무엇을 부르든 이어지고, 기다리면 result 를 준다
function queryOf(result) {
  const chain = new Proxy({}, {
    get(_target, name) {
      if (name === 'then') return (resolve, reject) => Promise.resolve(result).then(resolve, reject);
      return () => chain;
    },
  });
  return chain;
}

/** 결과물 문서 — 스키마의 모든 칸을 채우고 저장 경로를 적는다. 생성물이 적어 둔 입력값에도 주소 사본을 넣어 둔다 */
function resultDoc(modelName, file) {
  const Model = BY_NAME[modelName];
  const doc = fullDoc(Model);
  doc.url = `/uploads/${file}`;
  if (Model.schema.path('thumbnailUrl')) doc.thumbnailUrl = `/uploads/${file}.thumb.jpg`;
  doc.generationParams.additionalParams = copiedInputs();
  return doc;
}
/** lean 으로 붙여 읽은 결과물 — 조회가 고른 칸만 든 일반 객체 */
const leanResult = (file) => ({ _id: oid(), url: `/uploads/${file}`, originalName: COPY, fileSize: 10 });

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = mockCurrentUser; next(); });
  app.use('/api', signedResponses);   // 서버가 /api 에 거는 것과 같다
  /* eslint-disable global-require */
  app.use('/api/jobs', require('../routes/jobs'));
  app.use('/api/chat', require('../routes/chat'));
  app.use('/api/projects/:projectId/pipeline-runs', require('../routes/pipelineRuns'));
  app.use('/api/sequence-runs', require('../routes/sequenceRuns'));
  /* eslint-enable global-require */
  return app;
}

let app;
beforeAll(() => { app = createApp(); });
beforeEach(() => {
  mockCurrentUser = member;
  mockProject = { _id: PROJECT_ID, userId: member._id, tagId: oid() };
  // 기록에 적힌 판은 모두 지워진 판으로 둔다 — 이 파일은 판의 표시를 보지 않는다
  jest.spyOn(Workboard, 'find').mockImplementation(() => queryOf([]));
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

/**
 * 요청을 보내고, 응답에 실린 유효한 서명 주소 전부를 건넨 표와 견준 뒤 응답을 돌려준다 — 이 파일의 모든 요청이 여기를 지난다.
 * @param {Record<string, string>} live 자리 → 그 주소가 가리키는 저장 경로. 서명 주소가 없어야 하는 응답은 `{}`
 */
async function ask(method, url, live, body) {
  const pending = request(app)[method](url);
  const res = await (body === undefined ? pending : pending.send(body));
  expect({ url, live: liveAddressesIn(res.body) }).toEqual({ url, live });
  return res;
}

describe('GET /api/jobs/:id — 문서로 읽어 싣는 길', () => {
  let image;
  let video;
  let audio;
  let job;
  beforeEach(() => {
    image = resultDoc('GeneratedImage', 'generated/result.png');
    video = resultDoc('GeneratedVideo', 'videos/result.mp4');
    audio = resultDoc('GeneratedAudio', 'audios/result.mp3');
    job = new ImageGenerationJob({
      userId: member._id,
      workboardId: oid(),
      status: 'completed',
      memo: `메모 ${COPY}`,
      inputData: { prompt: `프롬프트 ${COPY} ${STALE}`, additionalParams: copiedInputs() },
    });
    job.resultImages = [image];
    job.resultVideos = [video];
    job.resultAudios = [audio];
    jest.spyOn(ImageGenerationJob, 'findById').mockImplementation(() => queryOf(job));
  });

  test.each([['작업 주인', member], ['관리자', admin]])('%s — 결과물 문서의 주소 칸만 서명 주소다', async (_name, person) => {
    mockCurrentUser = person;
    const res = await ask('get', `/api/jobs/${job._id}`, {
      'job.resultImages[0].url': image.url,
      'job.resultVideos[0].url': video.url,
      'job.resultVideos[0].thumbnailUrl': video.thumbnailUrl,
      'job.resultAudios[0].url': audio.url,
    });
    expect(res.status).toBe(200);
    // 작업의 글과 입력에 든 사본은 저장된 그대로다
    const stored = sent(job.toObject());
    expect(res.body.job.memo).toBe(stored.memo);
    expect(res.body.job.inputData).toEqual(stored.inputData);
    // 결과물 문서가 적어 둔 입력값의 사본도 그대로다
    expect(res.body.job.resultImages[0].generationParams).toEqual(sent(image.toObject()).generationParams);
    expect(res.body.job.resultVideos[0].generationParams).toEqual(sent(video.toObject()).generationParams);
  });
});

describe('GET /api/chat/sessions/:id — 문서로 읽어 싣는 길 (대화에서 만든 작업, #1444)', () => {
  // 이 길은 대화와 작업에 작업판을 붙여 싣는다 (attachBoards) — 붙이는 일이 결과물 문서의 주소 서명을 떨어뜨리지 않는지 본다
  test('작업의 결과물 문서의 주소 칸만 서명 주소다 — 대화의 글과 입력에 든 사본은 그대로다', async () => {
    const image = resultDoc('GeneratedImage', 'generated/chat-result.png');
    const video = resultDoc('GeneratedVideo', 'videos/chat-result.mp4');
    const audio = resultDoc('GeneratedAudio', 'audios/chat-result.mp3');
    const conversation = new ConversationJob({
      userId: member._id,
      workboardId: oid(),
      kind: 'chat',
      title: `제목 ${COPY}`,
      status: 'completed',
      messages: [{ role: 'user', content: `질문 ${COPY} ${STALE}` }, { role: 'assistant', content: `답 ${COPY}` }],
    });
    // 이 길의 작업 조회는 워크플로 칸 둘을 빼고 읽는다 — 견본도 그 꼴로 만든다
    const CHAT_JOB_OUT = { workflowData: 0, resolvedWorkflowData: 0 };
    const raw = new ImageGenerationJob({
      userId: member._id,
      workboardId: oid(),
      conversationId: conversation._id,
      status: 'completed',
      inputData: { prompt: `프롬프트 ${COPY} ${STALE}`, additionalParams: copiedInputs() },
    }).toObject();
    for (const name of Object.keys(CHAT_JOB_OUT)) delete raw[name];
    const job = ImageGenerationJob.hydrate(raw, CHAT_JOB_OUT);
    job.resultImages = [image];
    job.resultVideos = [video];
    job.resultAudios = [audio];
    jest.spyOn(ConversationJob, 'findById').mockImplementation(() => queryOf(conversation));
    jest.spyOn(ImageGenerationJob, 'find').mockImplementation(() => queryOf([job]));

    const res = await ask('get', `/api/chat/sessions/${conversation._id}`, {
      'data.jobs[0].resultImages[0].url': image.url,
      'data.jobs[0].resultVideos[0].url': video.url,
      'data.jobs[0].resultVideos[0].thumbnailUrl': video.thumbnailUrl,
      'data.jobs[0].resultAudios[0].url': audio.url,
    });
    expect(res.status).toBe(200);
    // 대화의 제목 · 메시지에 적힌 주소 글은 저장된 그대로다
    const storedChat = sent(conversation.toObject());
    expect(res.body.data.session.title).toBe(storedChat.title);
    expect(res.body.data.session.messages.map((m) => m.content)).toEqual(storedChat.messages.map((m) => m.content));
    // 작업의 입력과, 결과물 문서가 적어 둔 입력값의 사본도 그대로다
    expect(res.body.data.jobs[0].inputData).toEqual(sent(job.toObject()).inputData);
    expect(res.body.data.jobs[0].resultImages[0].generationParams).toEqual(sent(image.toObject()).generationParams);
    expect(res.body.data.jobs[0].resultVideos[0].generationParams).toEqual(sent(video.toObject()).generationParams);
    expect(res.body.data.jobs[0].resultAudios[0].generationParams).toEqual(sent(audio.toObject()).generationParams);
    expect(res.body.data.jobs[0]).not.toHaveProperty('workflowData');
    // 이 파일은 판을 모두 지워진 판으로 둔다 — 붙은 자리는 null 이다
    expect(res.body.data.session.workboardId).toBeNull();
    expect(res.body.data.jobs[0].workboardId).toBeNull();
  });
});

describe('PATCH /api/jobs/:id/memo — 받은 글을 되돌려 주는 길', () => {
  test.each([
    ['저장 경로 꼴의 글', '/uploads/generated/some-file.png'],
    ['서명 주소 꼴의 글', STALE],
    ['글 안에 든 저장 경로', `메모 ${COPY} 끝`],
  ])('%s — 받은 글 그대로 싣는다', async (_name, memo) => {
    const id = oid();
    jest.spyOn(ImageGenerationJob, 'findById').mockImplementation(() => queryOf({ _id: id, userId: member._id, memo: '' }));
    const update = jest.spyOn(ImageGenerationJob, 'updateOne').mockResolvedValue({});
    const res = await ask('patch', `/api/jobs/${id}/memo`, {}, { memo });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ job: { _id: String(id), memo } });
    expect(update.mock.calls[0][1]).toEqual({ $set: { memo } });
  });
});

describe('GET /api/projects/:projectId/pipeline-runs/:runId — lean 으로 읽어 싣는 길', () => {
  test('단계 작업에 붙여 읽은 결과 이미지의 주소만 서명 주소다', async () => {
    const run = {
      _id: oid(),
      userId: member._id,
      projectId: PROJECT_ID,
      pipelineId: { _id: oid(), name: '파이프라인', description: '', steps: [{ workboardId: oid(), inputs: copiedInputs() }] },
      status: 'completed',
      initialPrompt: `시작 ${COPY}`,
      steps: [
        {
          workboardId: oid(),
          status: 'completed',
          output: { type: 'image', imageIds: [String(oid())] },
          imageGenerationJobId: { _id: oid(), status: 'completed', resultImages: [leanResult('generated/step-a.png'), leanResult('generated/step-b.png')] },
        },
        { workboardId: oid(), status: 'completed', output: { type: 'text', value: `글 ${COPY} ${STALE}` }, conversationJobId: { _id: oid(), usage: { totalTokens: 3 } } },
        { workboardId: oid(), status: 'failed', imageGenerationJobId: oid(), error: { message: `실패 ${COPY}` } },
        { workboardId: oid(), status: 'pending' },
      ],
    };
    jest.spyOn(PipelineRun, 'findOne').mockImplementation(() => queryOf(run));
    const res = await ask('get', `/api/projects/${PROJECT_ID}/pipeline-runs/${run._id}`, {
      'data.run.steps[0].imageGenerationJobId.resultImages[0].url': '/uploads/generated/step-a.png',
      'data.run.steps[0].imageGenerationJobId.resultImages[1].url': '/uploads/generated/step-b.png',
    });
    expect(res.status).toBe(200);
    // 결과물의 주소 밖은 읽은 그대로다 (판은 지워진 판이라 null 로 실린다)
    const read = sent(run);
    const shown = res.body.data.run;
    expect(shown.pipelineId).toEqual(read.pipelineId);
    expect(shown.initialPrompt).toBe(read.initialPrompt);
    expect(shown.steps.map((step) => step.output)).toEqual(read.steps.map((step) => step.output));
    expect(shown.steps[2]).toEqual({ ...read.steps[2], workboardId: null });
    expect(shown.steps[0].imageGenerationJobId.resultImages.map(({ url, ...rest }) => rest))
      .toEqual(read.steps[0].imageGenerationJobId.resultImages.map(({ url, ...rest }) => rest));
  });
});

describe('GET /api/sequence-runs/:runId — lean 으로 읽어 싣는 길', () => {
  test('단계 작업에 붙여 읽은 결과물(이미지 · 영상 · 오디오)의 주소만 서명 주소다', async () => {
    const run = {
      _id: oid(),
      userId: member._id,
      sequenceId: oid(),
      sequenceName: '절차',
      status: 'completed',
      runInputs: copiedInputs(),
      steps: [
        {
          stepId: oid(),
          workboardId: oid(),
          status: 'completed',
          imageGenerationJobId: {
            _id: oid(),
            workboardId: oid(),
            status: 'completed',
            inputData: { prompt: `프롬프트 ${COPY}`, additionalParams: copiedInputs() },
            resultImages: [leanResult('generated/step-image.png')],
            resultVideos: [leanResult('videos/step-video.mp4')],
            resultAudios: [leanResult('audios/step-audio.mp3')],
          },
        },
        { stepId: oid(), workboardId: oid(), status: 'completed', output: { type: 'text', value: `글 ${STALE}` }, conversationJobId: { _id: oid(), status: 'completed' } },
        { stepId: oid(), workboardId: oid(), status: 'failed', imageGenerationJobId: oid() },
      ],
    };
    jest.spyOn(SequenceRun, 'findOne').mockImplementation(() => queryOf(run));
    jest.spyOn(Sequence, 'findById').mockImplementation(() => queryOf({ _id: run.sequenceId, name: '절차', isActive: true, allowedGroupIds: [] }));
    const res = await ask('get', `/api/sequence-runs/${run._id}`, {
      'data.run.steps[0].imageGenerationJobId.resultImages[0].url': '/uploads/generated/step-image.png',
      'data.run.steps[0].imageGenerationJobId.resultVideos[0].url': '/uploads/videos/step-video.mp4',
      'data.run.steps[0].imageGenerationJobId.resultAudios[0].url': '/uploads/audios/step-audio.mp3',
    });
    expect(res.status).toBe(200);
    const read = sent(run);
    const shown = res.body.data.run;
    // 실행 입력 · 단계 작업의 입력에 든 사본, 단계의 글은 읽은 그대로다
    expect(shown.runInputs).toEqual(read.runInputs);
    expect(shown.steps[0].imageGenerationJobId.inputData).toEqual(read.steps[0].imageGenerationJobId.inputData);
    expect(shown.steps[1].output).toEqual(read.steps[1].output);
    expect(shown.steps[2].imageGenerationJobId).toBe(read.steps[2].imageGenerationJobId);
  });
});
