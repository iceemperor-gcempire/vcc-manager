// 히스토리 목록 항목을 원본에서 읽는 법 (#1348).
//
// 목록에 싣는 필드를 여기 한 곳에서 정한다. 종류별 목록 API(/jobs/my · /conversations/my · /dashboard/pipeline-runs)와
// 통합 히스토리(/history)가 같은 함수를 쓴다 — 한쪽만 고쳐 화면마다 항목 모양이 달라지지 않게.

const { toConversationListItem } = require('../utils/conversationView');

// 아래 조회가 참조로 붙이는 모델을 여기서 불러 둔다 — 다른 모듈이 먼저 불렀기를 기대하지 않는다
require('../models/Workboard');
require('../models/GeneratedImage');
require('../models/GeneratedVideo');
require('../models/GeneratedAudio');
require('../models/Tag');
require('../models/Pipeline');
require('../models/Project');
require('../models/SequenceRun');

/** 생성 작업 목록 조회에 필드 선택 · 참조 붙이기를 건다 (워크플로 본문은 싣지 않는다) */
function withJobListFields(query) {
  return query
    .select('-resolvedWorkflowData -workflowData')
    .populate('workboardId', 'name')
    .populate('resultImages')
    .populate('resultVideos')
    .populate('resultAudios')
    .populate('inputData.tags', 'name color isProjectTag');
}

/** 대화 목록 조회에 참조 붙이기를 건다. 결과는 toConversationItems 로 줄인다 */
function withConversationListFields(query) {
  return query.populate('workboardId', 'name workboardType outputFormat').lean();
}

/** 대화 목록 항목 — 도구 결과 본문은 목록에서 줄인다 (#1282) */
const toConversationItems = (conversations) => conversations.map(toConversationListItem);

/** 파이프라인 실행 목록 조회에 참조 붙이기를 건다. 결과는 toRunItem 으로 바꾼다 */
function withRunListFields(query) {
  return query.populate('pipelineId', 'name').populate('projectId', 'name').lean();
}

/** 파이프라인 실행을 목록 항목으로 — 단계 완료 비율로 진행률을 낸다 */
function toRunItem(run) {
  const steps = run.steps || [];
  const total = steps.length;
  const done = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  const progress = total > 0 ? Math.round((done / total) * 100) : 0;
  return {
    _id: run._id,
    projectId: run.projectId?._id || null,
    projectName: run.projectId?.name || '',
    pipelineName: run.pipelineId?.name || '파이프라인',
    status: run.status,
    progress,
    stepTotal: total,
    stepDone: done,
    stepStatuses: steps.map((s) => s.status),
    initialPrompt: run.initialPrompt || '',
    startedAt: run.startedAt || run.createdAt,
    createdAt: run.createdAt,
  };
}

/** 작업 절차 실행 목록 조회에 필드 선택 · 참조 붙이기를 건다 (실행 입력은 싣지 않는다) */
function withSequenceRunListFields(query) {
  return query
    .select('-runInputs')
    .populate('steps.workboardId', 'name outputFormat')
    .populate('targetProjectId', 'name')
    .lean();
}

/**
 * 작업 절차 실행을 통합 목록 항목으로. **표시에 쓰는 것만 싣는다** — 단계의 결과 본문(생성한 글 · 늘려 쓴 프롬프트) ·
 * 오류 · 단계별 작업 id 는 실행 상세에서 읽는다.
 */
function toSequenceRunItem(run) {
  const steps = run.steps || [];
  const total = steps.length;
  const done = steps.filter((s) => s.status === 'completed' || s.status === 'skipped').length;
  return {
    _id: run._id,
    sequenceName: run.sequenceName || '',
    status: run.status,
    progress: total > 0 ? Math.round((done / total) * 100) : 0,
    stepTotal: total,
    stepDone: done,
    stepStatuses: steps.map((s) => s.status),
    initialPrompt: run.initialPrompt || '',
    targetProjectName: run.targetProjectId?.name || '',
    startedAt: run.startedAt || run.createdAt,
    createdAt: run.createdAt,
  };
}

module.exports = { toSequenceRunItem, withSequenceRunListFields, withJobListFields, withConversationListFields, toConversationItems, withRunListFields, toRunItem };
