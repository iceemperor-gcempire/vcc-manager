const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { loadProjectForRead, loadProjectForManage } = require('../middleware/projectAccess');
const Pipeline = require('../models/Pipeline');
const Project = require('../models/Project');
const { loadWorkboards } = require('../services/workboardUse');
const { normalizePromptEnhance, findPromptEnhanceProblem } = require('../utils/promptEnhance');
const { logError } = require('../utils/logError');

const router = express.Router({ mergeParams: true });

// 프로젝트 종속 파이프라인 CRUD (#397). mounted at /api/projects/:projectId/pipelines

// #802 — 프로젝트 접근 판정은 middleware/projectAccess 로 이관.
// 읽기·실행은 공유 그룹까지 허용, 구조 변경은 소유자·admin 만.
const loadProject = loadProjectForRead('projectId');
const loadProjectManage = loadProjectForManage('projectId');

// 요청 본문의 단계 → 저장할 단계. POST·PATCH 가 같은 모양을 쓴다.
function toStepDoc(s) {
  return {
    workboardId: s.workboardId,
    autoInject: s.autoInject !== false,
    inputs: (s.inputs && typeof s.inputs === 'object') ? s.inputs : {},
    contextDocIds: Array.isArray(s.contextDocIds) ? s.contextDocIds : [],
    systemPromptDocId: s.systemPromptDocId || undefined,
    promptEnhance: normalizePromptEnhance(s.promptEnhance),
    note: s.note,
  };
}

// 모든 단계 워크보드가 사용자 소유인지 검증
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
  const boardOf = (id) => judged.get(String(id))?.workboard || null;
  // 단계 판 존재 검사는 예전 그대로다 — 전부 없을 때만 막는다 (늘려 쓰기와 무관한 동작은 바꾸지 않는다)
  if (!ids.some((id) => boardOf(id))) {
    return { ok: false, message: '존재하지 않는 작업판이 있습니다' };
  }
  // 읽힌 판 가운데 판정에 막힌 것 — 알아보기에서 읽힌 판이 막히는 이유는 접근뿐이다
  const denied = [...judged.values()].filter((entry) => entry.workboard && entry.block).map((entry) => entry.workboard);
  if (denied.length > 0) {
    return { ok: false, message: `접근 권한이 없는 작업판이 포함되어 있습니다: ${denied.map((w) => w.name).join(', ')}` };
  }
  for (let i = 0; i < steps.length; i++) {
    if (!enhances[i]?.workboardId) continue;
    const problem = findPromptEnhanceProblem({
      stepWorkboard: boardOf(steps[i].workboardId),
      enhancerWorkboard: boardOf(enhances[i].workboardId),
      stepNumber: i + 1,
    });
    if (problem) return { ok: false, message: problem };
  }
  return { ok: true };
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const pipelines = await Pipeline.find({ projectId: project._id })
      .sort({ createdAt: -1 })
      .populate('steps.workboardId', 'name description workboardType outputFormat isActive serverId')
      .populate('steps.promptEnhance.workboardId', 'name outputFormat isActive')
      .lean();
    res.json({ success: true, data: { pipelines } });
  } catch (error) {
    logError(`List pipelines error:`, error);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  try {
    const project = await loadProject(req, res);
    if (!project) return;
    const pipeline = await Pipeline.findOne({ _id: req.params.id, projectId: project._id })
      .populate({
        path: 'steps.workboardId',
        select: 'name description workboardType outputFormat isActive serverId additionalInputFields promptGeneratorInstructions',
        populate: { path: 'serverId', select: 'name serverType' }
      })
      // AI 프롬프트 늘려 쓰기의 텍스트 판 (#1212) — 편집기가 그 판의 입력(모델 등)을 그린다
      .populate({
        path: 'steps.promptEnhance.workboardId',
        select: 'name description outputFormat isActive serverId additionalInputFields',
        populate: { path: 'serverId', select: 'name serverType' }
      })
      .lean();
    if (!pipeline) return res.status(404).json({ success: false, message: '파이프라인을 찾을 수 없습니다' });
    res.json({ success: true, data: { pipeline } });
  } catch (error) {
    logError(`Get pipeline error:`, error);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const project = await loadProjectManage(req, res);
    if (!project) return;
    // useWorldview 는 더 이상 사용 안 함 (#401) — 들어와도 무시.
    const { name, description, steps } = req.body;
    if (!name?.trim()) return res.status(400).json({ success: false, message: '이름 필수' });
    if (Array.isArray(steps) && steps.length > 0) {
      const check = await validateSteps(req.user, steps);
      if (!check.ok) return res.status(400).json({ success: false, message: check.message });
    }
    const pipeline = await Pipeline.create({
      // 파이프라인은 프로젝트 자산이다 (#802) — 조회·삭제는 projectId 로 스코프하고
      // userId 는 '누가 만들었나' 기록으로만 남긴다. 편집 권한은 프로젝트 관리 권한이 판정.
      userId: req.user._id,
      projectId: project._id,
      name: name.trim(),
      description: (description || '').trim(),
      steps: Array.isArray(steps) ? steps.map(toStepDoc) : [],
    });
    res.status(201).json({ success: true, data: { pipeline } });
  } catch (error) {
    logError(`Create pipeline error:`, error);
    res.status(500).json({ success: false, message: error.message });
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
      pipeline.steps = steps.map(toStepDoc);
      // Mixed 타입 (step.inputs) 변경은 mongoose 가 자동 감지 못 함 — 명시 markModified
      pipeline.markModified('steps');
    }
    await pipeline.save();
    res.json({ success: true, data: { pipeline } });
  } catch (error) {
    logError(`Update pipeline error:`, error);
    res.status(500).json({ success: false, message: error.message });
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
    res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;
