const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { requireAuth } = require('../middleware/auth');
const { loadProjectForRead, loadProjectForManage } = require('../middleware/projectAccess');
const Pipeline = require('../models/Pipeline');
const Project = require('../models/Project');
const { loadWorkboards } = require('../services/workboardUse');
const { attachBoards } = require('../services/attachedBoards');
const { normalizePromptEnhance, findPromptEnhanceProblem } = require('../utils/promptEnhance');
const { reverseUploadUrls } = require('../utils/signedUrl');
const { logError } = require('../utils/logError');

const router = express.Router({ mergeParams: true });

// 프로젝트 종속 파이프라인 CRUD (#397). mounted at /api/projects/:projectId/pipelines

// #802 — 프로젝트 접근 판정은 middleware/projectAccess 로 이관.
// 읽기·실행은 공유 그룹까지 허용, 구조 변경은 소유자·admin 만.
const loadProject = loadProjectForRead('projectId');
const loadProjectManage = loadProjectForManage('projectId');

// 요청 본문의 단계 → 저장할 단계. POST·PATCH 가 같은 모양을 쓴다.
// 작업판 식별자는 요청이 보낸 값이 아니라 판정이 읽은 값(boards — validateSteps 가 돌려준 것)을 적는다 (#1431).
// 요청이 보낸 값을 그대로 넘기면 저장할 때 스키마가 한 번 더 읽는데, 그 읽기가 판정의 읽기와 같다는 보장이 없다
function toStepDoc(s, boards) {
  const promptEnhance = normalizePromptEnhance(s.promptEnhance);
  return {
    workboardId: boards.step,
    autoInject: s.autoInject !== false,
    // 입력에 든 서명 주소는 저장 경로로 되돌려 적는다 (#1419) — 생성 요청 · 작업 절차의 실행 입력과 같다
    inputs: (s.inputs && typeof s.inputs === 'object') ? reverseUploadUrls(s.inputs) : {},
    contextDocIds: Array.isArray(s.contextDocIds) ? s.contextDocIds : [],
    systemPromptDocId: s.systemPromptDocId || undefined,
    promptEnhance: promptEnhance && { ...promptEnhance, workboardId: boards.enhancer || undefined },
    note: s.note,
  };
}

// 단계에 적은 판을 확인한다. 통과하면 단계마다 저장할 식별자를 함께 돌려준다 — { step, enhancer }
async function validateSteps(user, steps) {
  if (!Array.isArray(steps) || steps.length === 0) return { ok: false, message: '단계가 비어 있습니다' };
  const ids = steps.map((s) => s.workboardId).filter(Boolean);
  if (ids.length !== steps.length) return { ok: false, message: '각 단계에 workboardId 필수' };
  // AI 프롬프트 늘려 쓰기의 텍스트 판 (#1212) — 단계 판과 같은 접근 검사를 받는다.
  // 꺼져 있어도 판을 고른 채 저장되므로 검사한다 (볼 수 없는 판을 정의에 남기지 않는다).
  const enhances = steps.map((s) => normalizePromptEnhance(s.promptEnhance));
  for (let i = 0; i < steps.length; i++) {
    if (enhances[i]?.enabled && !enhances[i].workboardId) {
      return { ok: false, message: `${i + 1}단계: AI 프롬프트에 쓸 텍스트 판을 고르세요` };
    }
  }
  const enhancerIds = enhances.map((e) => e?.workboardId).filter(Boolean);
  // 정의에 적는 판은 "알아보기"로 판정한다 (#802 · #1431) — 있는가 · 접근할 수 있는가. 꺼진 판은 이미 적혀 있던 정의를
  // 고칠 수 있도록 여기서 막지 않는다 (실행할 때 막힌다).
  const judged = await loadWorkboards(user, [...ids, ...enhancerIds], 'reference', { lean: true });
  // 막혔는지는 판정의 이유(block)로 읽는다 — 문서가 있고 없고로 읽지 않는다 (접근할 수 없는 판은 문서가 돌아오지 않는다).
  // 알아보기에서 막히는 이유는 둘뿐이다: 없다 · 접근할 수 없다
  const blockOf = (id) => judged.of(id).block;
  // 식별자로 읽히지 않는 값은 판을 고르지 않은 것이다 — 판정이 읽지 못한 값을 정의에 적지 않는다
  if (ids.some((id) => !judged.of(id).id)) return { ok: false, message: '각 단계에 workboardId 필수' };
  // 단계 판 존재 검사는 예전 그대로다 — 전부 없을 때만 막는다 (늘려 쓰기와 무관한 동작은 바꾸지 않는다).
  // 없는 판은 판정이 조회한 그 식별자로 남는다
  if (ids.every((id) => blockOf(id) === 'missing')) {
    return { ok: false, message: '존재하지 않는 작업판이 있습니다' };
  }
  // 접근할 수 없는 판은 어느 단계인지로 알린다 — 판의 이름을 싣지 않는다
  const denied = [];
  steps.forEach((s, i) => {
    if (blockOf(s.workboardId) === 'no_access') denied.push(`${i + 1}단계`);
    if (enhances[i]?.workboardId && blockOf(enhances[i].workboardId) === 'no_access') denied.push(`${i + 1}단계의 AI 프롬프트 판`);
  });
  if (denied.length > 0) {
    return { ok: false, message: `접근 권한이 없는 작업판이 포함되어 있습니다: ${denied.join(', ')}` };
  }
  // 여기까지 온 판은 접근할 수 있거나 없는 판이다 — 문서는 접근할 수 있는 판의 것만 읽힌다
  const boardOf = (id) => judged.of(id).workboard;
  for (let i = 0; i < steps.length; i++) {
    if (!enhances[i]?.workboardId) continue;
    const problem = findPromptEnhanceProblem({
      stepWorkboard: boardOf(steps[i].workboardId),
      enhancerWorkboard: boardOf(enhances[i].workboardId),
      stepNumber: i + 1,
    });
    if (problem) return { ok: false, message: problem };
  }
  return {
    ok: true,
    boards: steps.map((s, i) => ({
      step: judged.of(s.workboardId).id,
      // 늘려 쓰기의 글 판은 위에서 읽힌 판만 지나온다
      enhancer: enhances[i]?.workboardId ? judged.of(enhances[i].workboardId).id : null,
    })),
  };
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const pipelines = await Pipeline.find({ projectId: project._id })
      .sort({ createdAt: -1 })
      .lean();
    // 단계에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437) — 정의는 프로젝트를 읽는 사람 모두가 보지만, 판은 저마다 접근이 다르다
    res.json({ success: true, data: { pipelines: await attachBoards(req.user, pipelines, 'step', ['steps.workboardId', 'steps.promptEnhance.workboardId']) } });
  } catch (error) {
    logError(`List pipelines error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const pipeline = await Pipeline.findOne({ _id: req.params.id, projectId: project._id }).lean();
    if (!pipeline) return res.status(404).json({ success: false, message: '파이프라인을 찾을 수 없습니다' });
    // 단계의 판과 AI 프롬프트 늘려 쓰기의 텍스트 판 (#1212) — 편집기 · 실행 화면이 그 판의 입력(모델 등)을 그린다.
    // 요청한 사람이 접근할 수 없는 판은 식별자만 실린다 (#1437)
    res.json({ success: true, data: { pipeline: await attachBoards(req.user, pipeline, 'stepForm', ['steps.workboardId', 'steps.promptEnhance.workboardId']) } });
  } catch (error) {
    logError(`Get pipeline error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProjectManage(req, res);
    if (!project) return;
    // useWorldview 는 더 이상 사용 안 함 (#401) — 들어와도 무시.
    const { name, description, steps } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, message: '이름 필수' });
    let stepDocs = [];
    if (Array.isArray(steps) && steps.length > 0) {
      const check = await validateSteps(req.user, steps);
      if (!check.ok) return res.status(400).json({ success: false, message: check.message });
      stepDocs = steps.map((s, i) => toStepDoc(s, check.boards[i]));
    }
    const pipeline = await Pipeline.create({
      // 파이프라인은 프로젝트 자산이다 (#802) — 조회·삭제는 projectId 로 스코프하고
      // userId 는 '누가 만들었나' 기록으로만 남긴다. 편집 권한은 프로젝트 관리 권한이 판정.
      userId: req.user._id,
      projectId: project._id,
      name: name.trim(),
      description: (description || '').trim(),
      steps: stepDocs,
    });
    res.status(201).json({ success: true, data: { pipeline } });
  } catch (error) {
    logError(`Create pipeline error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const project = await loadProjectManage(req, res);
    if (!project) return;
    const pipeline = await Pipeline.findOne({ _id: req.params.id, projectId: project._id });
    if (!pipeline) return res.status(404).json({ success: false, message: '파이프라인을 찾을 수 없습니다' });
    // useWorldview 는 더 이상 사용 안 함 (#401) — 들어와도 무시.
    const { name, description, steps } = req.body;
    if (typeof name === 'string') pipeline.name = name.trim();
    if (typeof description === 'string') pipeline.description = description.trim();
    if (Array.isArray(steps)) {
      const check = await validateSteps(req.user, steps);
      if (!check.ok) return res.status(400).json({ success: false, message: check.message });
      pipeline.steps = steps.map((s, i) => toStepDoc(s, check.boards[i]));
      // Mixed 타입 (step.inputs) 변경은 mongoose 가 자동 감지 못 함 — 명시 markModified
      pipeline.markModified('steps');
    }
    await pipeline.save();
    res.json({ success: true, data: { pipeline } });
  } catch (error) {
    logError(`Update pipeline error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const project = await loadProjectManage(req, res);
    if (!project) return;
    const result = await Pipeline.deleteOne({ _id: req.params.id, projectId: project._id });
    if (result.deletedCount === 0) return res.status(404).json({ success: false, message: '파이프라인을 찾을 수 없습니다' });
    res.json({ success: true });
  } catch (error) {
    logError(`Delete pipeline error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

module.exports = router;
