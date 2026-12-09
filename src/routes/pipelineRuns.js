const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth, userHasProjectAccess } = require('../middleware/auth');
const { loadProjectForRead, loadProjectForManage } = require('../middleware/projectAccess');
const Pipeline = require('../models/Pipeline');
const PipelineRun = require('../models/PipelineRun');
const Project = require('../models/Project');
const { startPipelineRun, retryPipelineRun } = require('../services/pipelineRunService');
const historyService = require('../services/historyService');
const { deletePipelineRunById } = require('../services/historyDeletion');
const { attachBoards } = require('../services/attachedBoards');
const { signedMediaAt } = require('../utils/mediaAddress');
const { logError } = require('../utils/logError');

const router = express.Router({ mergeParams: true });

// mounted at /api/projects/:projectId/pipeline-runs (#407)

// #802 — 프로젝트 접근 판정은 middleware/projectAccess 로 이관.
// 읽기·실행은 공유 그룹까지 허용, 구조 변경은 소유자·admin 만.
const loadProject = loadProjectForRead('projectId');
const loadProjectManage = loadProjectForManage('projectId');

// GET — 프로젝트의 run 목록
router.get('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { pipelineId, limit = 20, page = 1 } = req.query;
    // 실행 기록은 **공유하지 않는다** (#802) — 프로젝트를 공유해도 남의 생성물이
    // 섞여 보이지 않도록 본인 것만 조회한다. 파이프라인 정의는 공유 대상이지만
    // 실행과 결과물은 개인 자산이다.
    const filter = { projectId: project._id, userId: req.user._id };
    if (pipelineId) filter.pipelineId = pipelineId;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [items, total] = await Promise.all([
      PipelineRun.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .populate('pipelineId', 'name')
        .lean(),
      PipelineRun.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        // 단계에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
        runs: await attachBoards(req.user, items, 'label', ['steps.workboardId']),
        pagination: { current: parseInt(page), pages: Math.ceil(total / parseInt(limit)), total },
      },
    });
  } catch (error) {
    logError(`List pipeline runs error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// GET /:runId — 단일 run 상세
router.get('/:runId', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const run = await PipelineRun.findOne({ _id: req.params.runId, projectId: project._id, userId: req.user._id })
      .populate('pipelineId', 'name description steps')
      // 이미지 썸네일 / 큰 보기 위해 resultImages 깊은 populate (#409)
      .populate({
        path: 'steps.imageGenerationJobId',
        select: 'resultImages status errorMessage',
        populate: { path: 'resultImages', select: 'url originalName fileSize width height tags' }
      })
      .populate({
        path: 'steps.conversationJobId',
        select: 'model usage costEstimate'
      })
      .lean();
    if (!run) return res.status(404).json({ success: false, message: 'Run 을 찾을 수 없습니다' });
    // lean 으로 읽은 값은 스키마의 변환을 지나지 않는다 — 단계 작업에 붙여 읽은 결과물의 주소를 싣는 줄에서 서명한다 (#1419)
    res.json({
      success: true,
      data: { run: signedMediaAt(await attachBoards(req.user, run, 'label', ['steps.workboardId']), ['steps.imageGenerationJobId.resultImages']) },
    });
  } catch (error) {
    logError(`Get pipeline run error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// POST — 새 run 시작
router.post('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const { pipelineId, initialPrompt = '', targetProjectId } = req.body;
    if (!pipelineId) return res.status(400).json({ success: false, message: 'pipelineId 필수' });
    const pipeline = await Pipeline.findOne({ _id: pipelineId, projectId: project._id });
    if (!pipeline) return res.status(404).json({ success: false, message: '파이프라인을 찾을 수 없습니다' });
    if (!pipeline.steps?.length) {
      return res.status(400).json({ success: false, message: '단계가 비어 있는 파이프라인입니다' });
    }

    // 결과를 담을 프로젝트 (#923) — 파이프라인의 프로젝트와 다르면 실행자가 읽을 수 있는 곳이어야 한다.
    // 존재하지 않는 것과 권한 없는 것을 같은 메시지로 (프로젝트 로더와 같은 이유).
    let target = null;
    if (targetProjectId && String(targetProjectId) !== String(project._id)) {
      target = await Project.findById(targetProjectId);
      if (!target || !userHasProjectAccess(req.user, target)) {
        return res.status(400).json({ success: false, message: '결과를 담을 프로젝트를 찾을 수 없습니다' });
      }
    }

    const run = await historyService.create(PipelineRun, {
      userId: req.user._id,
      projectId: project._id,
      targetProjectId: target ? target._id : undefined,
      pipelineId: pipeline._id,
      status: 'pending',
      initialPrompt,
      triggerCount: 1,
      steps: pipeline.steps.map((s) => ({
        workboardId: s.workboardId,
        status: 'pending',
      })),
    }, { pipelineName: pipeline.name }); // 히스토리 검색용 글에 이름을 넣는다 — 맞추기가 만드는 줄과 같게

    // Bull queue 에 추가 (백그라운드 처리)
    await startPipelineRun(run._id);

    res.status(201).json({ success: true, data: { run } });
  } catch (error) {
    logError(`Create pipeline run error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// POST /:runId/retry — 실패한 단계부터 재시작
router.post('/:runId/retry', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const run = await PipelineRun.findOne({ _id: req.params.runId, projectId: project._id, userId: req.user._id });
    if (!run) return res.status(404).json({ success: false, message: 'Run 을 찾을 수 없습니다' });
    if (run.status === 'running') {
      return res.status(400).json({ success: false, message: '아직 진행 중입니다' });
    }

    const { fromStep } = req.body;
    // fromStep 미지정 시 첫 번째 failed 단계 자동 감지
    let resolvedFrom = fromStep;
    if (resolvedFrom == null) {
      resolvedFrom = run.steps.findIndex((s) => s.status !== 'completed');
      if (resolvedFrom < 0) resolvedFrom = 0;
    }
    resolvedFrom = Math.max(0, Math.min(resolvedFrom, run.steps.length - 1));

    // 재시작할 단계 + 이후 단계를 pending 으로
    for (let i = resolvedFrom; i < run.steps.length; i++) {
      run.steps[i].status = 'pending';
      run.steps[i].startedAt = undefined;
      run.steps[i].completedAt = undefined;
      run.steps[i].error = undefined;
      run.steps[i].output = undefined;
      run.steps[i].conversationJobId = undefined;
      run.steps[i].imageGenerationJobId = undefined;
    }
    run.status = 'pending';
    run.error = undefined;
    run.completedAt = undefined;
    run.triggerCount = (run.triggerCount || 0) + 1;
    await run.save();

    await retryPipelineRun(run._id, resolvedFrom);

    res.json({ success: true, data: { run } });
  } catch (error) {
    logError(`Retry pipeline run error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// DELETE /:runId — 내 실행 기록만. 진행 중인 실행은 지우지 않는다. 규칙은 services/historyDeletion (히스토리 일괄 삭제와 같다)
router.delete('/:runId', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const out = await deletePipelineRunById(req.params.runId, req.user, { projectId: project._id });
    if (!out.ok) return res.status(out.status).json({ success: false, message: out.status === 404 ? 'Run 을 찾을 수 없습니다' : out.reason });
    res.json({ success: true });
  } catch (error) {
    logError(`Delete pipeline run error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

module.exports = router;
