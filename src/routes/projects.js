const { withoutThoughts } = require('../utils/conversationView');
const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const { logError, val } = require('../utils/logError');
const { requireAuth, requireAdmin,
  buildProjectAccessFilter, buildProjectManageFilter, buildProjectListFilter } = require('../middleware/auth');
const { reverseUploadUrls } = require('../utils/signedUrl');
const Project = require('../models/Project');
const Tag = require('../models/Tag');
const GeneratedImage = require('../models/GeneratedImage');
const GeneratedVideo = require('../models/GeneratedVideo');
const PromptData = require('../models/PromptData');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const GeneratedAudio = require('../models/GeneratedAudio');
const Pipeline = require('../models/Pipeline');
const PipelineRun = require('../models/PipelineRun');
const Workboard = require('../models/Workboard');
const { buildProjectCounts } = require('../utils/projectCounts');   // #838 — 세 곳 공용
const { excludeSequenceStepJobs } = require('../utils/historyFilters');
const { escapeRegex } = require('../utils/escapeRegex');
const { validateBody, projectCreateSchema, projectUpdateSchema } = require('../utils/validation');
const { WORKBOARD_EXPORT_VERSION, APP_VERSION, buildWorkboardExportEntry } = require('../utils/workboardExport');
const { normalizePromptEnhance } = require('../utils/promptEnhance');
const { removeTagFromAllItems } = require('../services/tagCleanup');
const { usableTagIds } = require('../services/tagAccess');
const { isBuiltinTagName } = require('../services/deletionGuards');
const { listFavorites, toggleFavorite, favoriteIdsOf, forgetFavorite } = require('../services/favorites');
const { loadWorkboard, loadWorkboards, refusalOf } = require('../services/workboardUse');
const { boardCard, SERVER_LABEL_FIELDS } = require('../services/workboardView');
const { attachBoards } = require('../services/attachedBoards');
const { pinChange, projectShown, promptDataShown, COVER_KINDS } = require('../services/mediaById');
const historyService = require('../services/historyService');
const { withJobListFields } = require('../services/historyItems');
const router = express.Router();

// 아직 끝나지 않은 파이프라인 실행의 상태
const ACTIVE_RUN_STATUSES = ['pending', 'running'];

// 작업판을 프로젝트에 걸 수 없을 때의 답 — 이 파일이 예전부터 쓰던 문구다. 나머지는 판정 파일의 기본값을 쓴다
const ATTACH_REFUSALS = {
  missing: { message: '작업판을 찾을 수 없습니다' },
  no_access: { message: '이 작업판에 접근할 권한이 없습니다' },
};
// 표지로 걸 수 없는 값의 답 (#1419) — 없는 이미지 · 남의 이미지 · 꼴이 틀린 값에 같은 문구다
const COVER_OWN_ONLY = '표지는 내가 올리거나 만든 이미지로만 정할 수 있습니다';
// 프로젝트의 작업판 목록에 읽는 칸. additionalInputFields 도 읽는다 — 파이프라인 빌더의 단계 추가 시 customField 정보 필요 (#400 후속).
// 싣는 것은 카드 꼴이다 (#1437) — 판정에만 쓴 칸은 꼴에 없어 실리지 않는다. 문서로 읽어 꼴 함수가 평범한 객체로 바꾼다 —
// 스키마 기본값이 채워진 값이 실린다 (활성 칸이 없는 옛 판은 켜진 판이다)
const PROJECT_WORKBOARD_FIELDS = 'name description workboardType outputFormat isActive serverId additionalInputFields';

// GET /favorites - 즐겨찾기 프로젝트 목록 (대시보드용) - 구체적 경로를 /:id 위에 배치
// 규칙(보이는 것만 싣는다 · 빼기는 늘 된다 · 개수는 보이는 것으로 센다)은 작업판 즐겨찾기와 같고 services/favorites.js 에 있다.
// 볼 수 있는 프로젝트는 상세(GET /:id)와 같은 조건이다
router.get('/favorites', requireAuth, async (req, res) => {
  try {
    const { items: projects } = await listFavorites(req.user, 'project', { listed: true });

    // 각 프로젝트의 콘텐츠 카운트 조회
    const counts = await Promise.all(projects.map((project) => buildProjectCounts(req.user._id, project.tagId._id)));

    // 표지의 주소는 싣는 줄에서 만든다 (#1419)
    res.json({
      success: true,
      data: { projects: (await projectShown(projects)).map((shown, index) => ({ ...shown, counts: counts[index] })) },
    });
  } catch (error) {
    logError(`Get favorite projects error:`, error);
    res.status(500).json({ success: false, message: '즐겨찾기 프로젝트 목록 조회 실패' });
  }
});

// GET /by-tag/:tagId - 태그 ID로 프로젝트 조회 (프로젝트 태그 클릭 시 이동용)
router.get('/by-tag/:tagId', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({
      tagId: req.params.tagId,
      ...buildProjectAccessFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '해당 태그의 프로젝트를 찾을 수 없습니다' });
    }

    res.json({ success: true, data: { projectId: project._id } });
  } catch (error) {
    logError(`Get project by tag error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 조회 실패' });
  }
});

// GET / - 프로젝트 목록
router.get('/', requireAuth, async (req, res) => {
  try {
    const { search } = req.query;
    // 내 것 + 공유받은 것 + 공개된 것 (#924). 검색 조건은 접근 조건과 AND 로 묶는다 —
    // $or 를 덮어쓰면 접근 필터가 사라진다.
    const access = buildProjectListFilter(req.user);
    const filter = search
      ? { $and: [access, { $or: [
          { name: { $regex: escapeRegex(search), $options: 'i' } },
          { description: { $regex: escapeRegex(search), $options: 'i' } },
        ] }] }
      : access;

    const projects = await Project.find(filter)
      .populate('tagId', 'name color')
      .sort({ createdAt: -1 });

    // 각 프로젝트의 콘텐츠 카운트 조회 (보는 사람의 콘텐츠만 — 결과물은 개인 소유)
    const counts = await Promise.all(projects.map((project) => buildProjectCounts(req.user._id, project.tagId._id)));
    // access: 'owner' | 'public' | 'shared' — 화면이 구역을 나누고 편집 메뉴를 가리는 데 쓴다 (#924)
    const accessOf = (project) => (String(project.userId) === String(req.user._id) ? 'owner' : (project.isPublic ? 'public' : 'shared'));

    // 즐겨찾기 목록 가져오기 — 별 표시에 쓴다
    const favoriteIds = await favoriteIdsOf(req.user, 'project');

    res.json({
      success: true,
      data: {
        // 표지의 주소는 싣는 줄에서 만든다 (#1419)
        projects: (await projectShown(projects)).map((shown, index) => ({ ...shown, access: accessOf(projects[index]), counts: counts[index] })),
        favoriteIds
      }
    });
  } catch (error) {
    logError(`Get projects error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 목록 조회 실패' });
  }
});

// POST / - 프로젝트 생성 (전용 태그 자동 생성)
router.post('/', requireAuth, validateBody(projectCreateSchema), async (req, res) => {
  try {
    const { name, description, tagName, scope, isPublic } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: '프로젝트 이름은 필수입니다' });
    }
    // 공용(서버 범위)·전체 공개는 admin 만 (#924)
    const wantsServer = scope === 'server' || isPublic === true;
    if (wantsServer && !req.user.isAdmin) {
      return res.status(403).json({ success: false, message: '공용 프로젝트는 관리자만 만들 수 있습니다' });
    }

    if (!tagName || !tagName.trim()) {
      return res.status(400).json({ success: false, message: '태그명은 필수입니다' });
    }
    // 기본 태그 이름은 프로젝트 태그로 쓸 수 없다 — 프로젝트를 지우면 그 태그도 지워진다 (#1316)
    if (isBuiltinTagName(tagName)) {
      return res.status(400).json({ success: false, message: `"${tagName.trim()}" 은 기본 태그 이름이라 프로젝트 태그로 쓸 수 없습니다` });
    }

    // 태그명 중복 체크
    const existingTag = await Tag.findOne({
      userId: req.user._id,
      name: tagName.trim().toLowerCase()
    });
    if (existingTag) {
      return res.status(400).json({ success: false, message: '이미 존재하는 태그명입니다' });
    }

    // 전용 태그 생성
    const tag = new Tag({
      name: tagName.trim().toLowerCase(),
      userId: req.user._id,
      color: '#7c4dff',
      isProjectTag: true,
      createdBy: req.user._id
    });
    await tag.save();

    // 프로젝트 생성
    const project = new Project({
      name: name.trim(),
      description: description?.trim() || '',
      tagId: tag._id,
      userId: req.user._id,
      scope: scope === 'server' ? 'server' : 'personal',
      isPublic: wantsServer ? isPublic !== false : false,
    });
    await project.save();
    await project.populate('tagId', 'name color');

    res.status(201).json({ success: true, data: { project: await projectShown(project) } });
  } catch (error) {
    logError(`Create project error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 생성 실패' });
  }
});

// GET /:id - 프로젝트 상세
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectAccessFilter(req.user)
    }).populate('tagId', 'name color');

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    const counts = await buildProjectCounts(req.user._id, project.tagId._id);

    // 즐겨찾기 여부 확인
    const isFavorite = (await favoriteIdsOf(req.user, 'project')).includes(String(project._id));

    res.json({
      success: true,
      data: {
        project: {
          ...(await projectShown(project)),
          counts,
          isFavorite
        }
      }
    });
  } catch (error) {
    logError(`Get project error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 조회 실패' });
  }
});

// PUT /:id - 프로젝트 수정
router.put('/:id', requireAuth, validateBody(projectUpdateSchema), async (req, res) => {
  try {
    const { name, description, coverImage, allowedGroupIds, scope, isPublic } = req.body;

    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectManageFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    // 범위·공개 여부는 admin 만 바꾼다 (#924). 일반 사용자가 보내면 무시하지 않고 거부 —
    // 조용히 떨어뜨리면 "켰는데 안 켜진다" 가 된다.
    if ((scope !== undefined || isPublic !== undefined) && !req.user.isAdmin) {
      return res.status(403).json({ success: false, message: '공용 설정은 관리자만 바꿀 수 있습니다' });
    }
    if (scope === 'server' || scope === 'personal') project.scope = scope;
    if (typeof isPublic === 'boolean') project.isPublic = isPublic;

    if (name) project.name = name.trim();
    if (description !== undefined) project.description = description.trim();
    // 공유 그룹 (#802) — 소유자·admin 만 이 라우트에 도달한다.
    // 빈 배열로 되돌리면 다시 개인 전용이 된다.
    if (Array.isArray(allowedGroupIds)) project.allowedGroupIds = allowedGroupIds;

    // 표지 (#1419) — 걸 수 있는 것은 요청한 사람 자신의 이미지다 (관리자도 같다). 지금 걸린 것을 그대로 다시 보낸 요청은
    // 걸린 값을 그대로 둔다. 적는 것은 이미지의 id · 종류 · 건 사람이다
    const cover = await pinChange({ sent: coverImage, stored: project.coverImage, user: req.user, kinds: COVER_KINDS });
    if (cover.refused) return res.status(400).json({ success: false, message: COVER_OWN_ONLY });
    if (cover.clear) project.coverImage = undefined;
    if (cover.pin) project.coverImage = { ...cover.pin, setBy: req.user._id };

    await project.save();
    await project.populate('tagId', 'name color');

    res.json({ success: true, data: { project: await projectShown(project) } });
  } catch (error) {
    logError(`Update project error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 수정 실패' });
  }
});

// POST /:id/workboards/:workboardId - 작업판을 프로젝트에 추가 (#396)
router.post('/:id/workboards/:workboardId', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({ _id: req.params.id, ...buildProjectManageFilter(req.user) });
    if (!project) return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });

    // 새로 거는 것은 열 수 있는 판만이다 (#802 · #1431) — 접근 그룹에 들고 켜져 있는 판. 첫 관문이다:
    // 프로젝트에 걸린 판은 파이프라인의 단계가 된다
    const { workboard, block } = await loadWorkboard(req.user, req.params.workboardId, 'open', { fields: '_id', lean: true });
    if (block) {
      const { status, message } = refusalOf(block, ATTACH_REFUSALS);
      return res.status(status).json({ success: false, message });
    }

    const wbId = String(workboard._id);
    if (!project.workboardIds.some((id) => id.toString() === wbId)) {
      project.workboardIds.push(workboard._id);
      await project.save();
    }
    res.json({ success: true, data: { workboardIds: project.workboardIds } });
  } catch (error) {
    logError(`Add workboard to project error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// DELETE /:id/workboards/:workboardId - 작업판을 프로젝트에서 제거
router.delete('/:id/workboards/:workboardId', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({ _id: req.params.id, ...buildProjectManageFilter(req.user) });
    if (!project) return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    const wbId = req.params.workboardId;
    project.workboardIds = project.workboardIds.filter((id) => id.toString() !== wbId);
    await project.save();
    res.json({ success: true, data: { workboardIds: project.workboardIds } });
  } catch (error) {
    logError(`Remove workboard from project error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// GET /:id/workboards - 프로젝트의 작업판 목록 (populate)
router.get('/:id/workboards', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({ _id: req.params.id, ...buildProjectAccessFilter(req.user) }).select('workboardIds');
    if (!project) return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    // 접근 가능한 작업판만 내려보낸다 (#802) — 예전 데이터에 권한 없는 작업판이 이미 붙어 있을 수 있으므로 조회 시점에도 거른다.
    // 이미 걸려 있는 판을 알아보는 판정이다 (#1431): 꺼진 판도 "비활성"으로 싣는다 (떼어 낼 수 있어야 한다).
    // 판은 판정 파일이 읽는다 — 판정에 쓰는 칸을 빼고 읽는 일이 없게
    const judged = await loadWorkboards(req.user, project.workboardIds || [], 'reference', {
      fields: PROJECT_WORKBOARD_FIELDS,
      serverFields: SERVER_LABEL_FIELDS,
    });
    const visible = judged.all.filter((entry) => !entry.block).map((entry) => entry.workboard);
    res.json({ success: true, data: { workboards: boardCard(visible) } });
  } catch (error) {
    logError(`Project workboards fetch error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});

// DELETE /:id - 프로젝트 삭제 (전용 태그 + 관련 아이템 태그 해제)
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectManageFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    // 파이프라인은 프로젝트에 딸린 것이라 함께 지운다. 남기는 것은 콘텐츠다 (#1319)
    // 도는 실행이 있으면 지우지 않는다 — 지운 뒤에도 워커가 계속 돌며 주인 없는 결과를 만든다
    const activeRuns = await PipelineRun.countDocuments({
      projectId: project._id,
      status: { $in: ACTIVE_RUN_STATUSES },
    });
    if (activeRuns > 0) {
      return res.status(400).json({
        success: false,
        message: `실행 중인 파이프라인이 ${activeRuns}건 있습니다. 끝난 뒤에 다시 지워 주세요`,
      });
    }

    const tagId = project.tagId;

    // 관련 아이템에서 태그 제거 — 태그가 없는 옛 프로젝트는 건너뛴다 (빈 값으로 조건을 만들지 않는다)
    // 프로젝트 태그는 멤버 모두의 결과에 붙는다 — 누구 것이든 뗀다 (#1316). 요청자 것에서만 떼면 남의 결과에 없어진 태그가 남는다
    if (tagId) await removeTagFromAllItems(tagId);

    // 즐겨찾기에서 제거
    await forgetFavorite('project', project._id);

    // 이 프로젝트의 파이프라인과 그 실행 기록. 조건은 위에서 찾은 프로젝트의 id 다 — 요청 값으로 만들지 않는다.
    // 다른 프로젝트의 파이프라인이 이 프로젝트를 결과 귀속처(targetProjectId)로 돌린 실행은 그쪽 것이라 남긴다.
    // (파이프라인은 작업 절차로 옮길 예정이다. 옮길 때 이 묶음 삭제도 함께 옮긴다)
    //
    // 순서: 정의를 먼저 지운다 — 그 뒤로는 새 실행을 시작할 수 없다. 실행 기록은 끝난 것만 지운다.
    // 위의 확인과 여기 사이에 시작된 실행이 있어도 도는 기록은 지우지 않는다 (워커가 "파이프라인이 삭제됨"으로 끝낸다).
    // 어느 단계에서 실패해도 프로젝트는 남고, 다시 지우면 이어서 끝난다.
    const pipelines = await Pipeline.deleteMany({ projectId: project._id });
    // 이 프로젝트의 실행 id 를 먼저 읽어 둔다 — 지운 뒤에 **원본이 사라진 것의** 줄만 거둔다 (#1348).
    // 읽는 것과 지우는 것 사이에 끝난 실행이 있어도 빠지지 않게 전부 읽는다. 도는 실행은 남고 줄도 남는다
    const runIds = await historyService.idsOf(PipelineRun, { projectId: project._id });
    const runs = await PipelineRun.deleteMany({ projectId: project._id, status: { $nin: ACTIVE_RUN_STATUSES } });
    await historyService.forget('PipelineRun', runIds);
    console.log(`🗑️  프로젝트 삭제 ${val(project._id)}: 파이프라인 ${val(pipelines.deletedCount ?? 0)}개 · 실행 기록 ${val(runs.deletedCount ?? 0)}건`);

    // 전용 태그 삭제
    if (tagId) await Tag.findByIdAndDelete(tagId);

    // 프로젝트 삭제
    await Project.findByIdAndDelete(project._id);

    res.json({
      success: true,
      message: '프로젝트가 삭제되었습니다',
      data: { deletedPipelines: pipelines.deletedCount ?? 0, deletedPipelineRuns: runs.deletedCount ?? 0 },
    });
  } catch (error) {
    logError(`Delete project error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 삭제 실패' });
  }
});

// POST /:id/favorite - 즐겨찾기 토글
router.post('/:id/favorite', requireAuth, async (req, res) => {
  try {
    // 빼기는 프로젝트를 더는 볼 수 없어도 된다. 넣는 것은 볼 수 있는 프로젝트만, 개수 제한은 지금 보이는 즐겨찾기로 센다
    const result = await toggleFavorite(req.user, 'project', req.params.id);
    if (result.outcome === 'no_user') return res.status(404).json({ success: false, message: '사용자를 찾을 수 없습니다' });
    if (result.outcome === 'not_found') return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    if (result.outcome === 'full') {
      return res.status(400).json({ success: false, message: `즐겨찾기는 최대 ${result.max}개까지 가능합니다` });
    }

    res.json({
      success: true,
      data: {
        isFavorite: result.outcome === 'added',
        favoriteCount: result.favoriteCount
      }
    });
  } catch (error) {
    logError(`Toggle favorite error:`, error);
    res.status(500).json({ success: false, message: '즐겨찾기 토글 실패' });
  }
});

// GET /:id/images - 프로젝트 태그 기반 이미지 목록
router.get('/:id/images', requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;

    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectAccessFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    const filter = { userId: req.user._id, tags: project.tagId };

    const pageQuery = (Model) => Model.find(filter)
      .populate('tags', 'name color')
      .sort({ createdAt: -1 })
      .skip((parseInt(page) - 1) * parseInt(limit))
      .limit(parseInt(limit));
    // 오디오 (#838) — 세 종류를 같은 페이지 규칙으로. 프론트는 종류별 total 로 각자 페이지 수를 계산한다
    const [images, videos, audios, imageTotal, videoTotal, audioTotal] = await Promise.all([
      pageQuery(GeneratedImage),
      pageQuery(GeneratedVideo),
      pageQuery(GeneratedAudio),
      GeneratedImage.countDocuments(filter),
      GeneratedVideo.countDocuments(filter),
      GeneratedAudio.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: {
        images,
        videos,
        audios,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total: imageTotal + videoTotal + audioTotal,
          imageTotal,
          videoTotal,
          audioTotal
        }
      }
    });
  } catch (error) {
    logError(`Get project images error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 이미지 조회 실패' });
  }
});

// GET /:id/prompt-data - 프로젝트 태그 기반 프롬프트 데이터 목록
router.get('/:id/prompt-data', requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;

    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectAccessFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    const filter = { createdBy: req.user._id, tags: project.tagId };

    const [promptDataList, total] = await Promise.all([
      PromptData.find(filter)
        .populate('tags', 'name color')
        .sort({ createdAt: -1 })
        .skip((parseInt(page) - 1) * parseInt(limit))
        .limit(parseInt(limit)),
      PromptData.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: {
        promptDataList: await promptDataShown(req.user._id, promptDataList),
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total
        }
      }
    });
  } catch (error) {
    logError(`Get project prompt data error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 프롬프트 데이터 조회 실패' });
  }
});

// GET /:id/jobs - 프로젝트 태그 기반 작업 히스토리 목록
router.get('/:id/jobs', requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 10, status } = req.query;

    const project = await Project.findOne({
      _id: req.params.id,
      ...buildProjectAccessFilter(req.user)
    });

    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    const filter = excludeSequenceStepJobs({
      userId: req.user._id,
      'inputData.tags': project.tagId
    });
    if (status) filter.status = status;

    const [jobs, total] = await Promise.all([
      // 작업 목록(/jobs/my)과 같은 칸으로 읽는다 — 워크플로 칸 둘은 목록에 싣지 않고, 화면은 작업 한 건을 다시 읽는다
      withJobListFields(ImageGenerationJob.find(filter))
        .sort({ createdAt: -1 })
        .skip((parseInt(page) - 1) * parseInt(limit))
        .limit(parseInt(limit)),
      ImageGenerationJob.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: {
        // 작업에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
        jobs: await attachBoards(req.user, jobs, 'label', ['workboardId']),
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / parseInt(limit))
        }
      }
    });
  } catch (error) {
    logError(`Get project jobs error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 작업 히스토리 조회 실패' });
  }
});

// GET /:id/conversations - 프로젝트 컨텍스트로 실행된 LLM 대화 히스토리 (#396)
router.get('/:id/conversations', requireAuth, async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const project = await Project.findOne({ _id: req.params.id, ...buildProjectAccessFilter(req.user) });
    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }
    const ConversationJob = require('../models/ConversationJob');
    // 통일된 태그 기반 필터 (#397 후속). projectId 또는 tags 가 매칭되는 항목.
    // 기존 데이터 호환 위해 둘 다 OR 로 검색.
    const filter = excludeSequenceStepJobs({
      userId: req.user._id,
      $or: [
        { projectId: project._id },
        { tags: project.tagId },
      ],
    });
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const [items, total] = await Promise.all([
      ConversationJob.find(filter)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      ConversationJob.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: {
        // 모델의 생각 단계는 응답에 싣지 않고 (#1406), 대화에 적힌 판은 요청한 사람의 판정으로 붙인다 (#1437)
        conversations: await attachBoards(req.user, items.map(withoutThoughts), 'label', ['workboardId']),
        pagination: {
          current: parseInt(page),
          pages: Math.ceil(total / parseInt(limit)),
          total,
        },
      },
    });
  } catch (error) {
    logError(`Get project conversations error:`, error);
    res.status(500).json({ success: false, message: internalErrorMessage(error) });
  }
});


// ── 프로젝트 export (#404 P0) ────────────────────────────────────
// 프로젝트 자산(작업판 풀 정의·세계관/문서·파이프라인·태그)을 단일 JSON 으로.
// admin 전용 — export 에 작업판 풀 정의(workflowData 포함)가 들어가는데
// 작업판은 admin 관리 자산이라 일반 사용자에게 정의를 노출하지 않는다.
// binary(이미지/영상)는 v1 규격에서 제외 (기획 결정).
router.get('/:id/export', requireAdmin, async (req, res) => {
  try {
    const Server = require('../models/Server');
    const Pipeline = require('../models/Pipeline');
    const UploadedText = require('../models/UploadedText');

    const project = await Project.findOne({ _id: req.params.id, ...buildProjectManageFilter(req.user) }).populate('tagId');
    if (!project) {
      return res.status(404).json({ success: false, message: '프로젝트를 찾을 수 없습니다' });
    }

    const pipelines = await Pipeline.find({ projectId: project._id }).sort({ createdAt: 1 }).lean();

    // 작업판 수집 — 프로젝트 소속 + 파이프라인 단계가 참조하는 것의 합집합.
    // export 안에서는 배열 index 가 참조 키 (ObjectId 는 instance 간 매칭 불가).
    const workboardIdSet = new Set((project.workboardIds || []).map(String));
    for (const pl of pipelines) {
      for (const step of pl.steps || []) {
        if (step.workboardId) workboardIdSet.add(String(step.workboardId));
        // AI 프롬프트 늘려 쓰기의 텍스트 판도 함께 내보낸다 (#1212) — 빠지면 가져온 쪽에서 설정이 끊긴다
        if (step.promptEnhance?.workboardId) workboardIdSet.add(String(step.promptEnhance.workboardId));
      }
    }
    const workboardIds = [...workboardIdSet];
    const workboards = await Workboard.find({ _id: { $in: workboardIds } }).lean();
    const servers = await Server.find({ _id: { $in: workboards.map((w) => w.serverId).filter(Boolean) } }).lean();
    const serverById = new Map(servers.map((sv) => [String(sv._id), sv]));
    // index 안정화: 수집 순서 기준
    const wbIndexById = new Map();
    const workboardEntries = workboardIds
      .map((id) => workboards.find((w) => String(w._id) === id))
      .filter(Boolean)
      .map((wb, idx) => {
        wbIndexById.set(String(wb._id), idx);
        return buildWorkboardExportEntry(wb, wb.serverId ? serverById.get(String(wb.serverId)) : null);
      });

    // 문서 — 프로젝트 태그가 붙은 UploadedText. 태그는 이름으로 export (import 시 이름 매핑).
    const docs = await UploadedText.find({ userId: req.user._id, tags: project.tagId._id })
      .populate('tags', 'name')
      .sort({ createdAt: 1 })
      .lean();
    const docIndexById = new Map();
    const documents = docs.map((d, idx) => {
      docIndexById.set(String(d._id), idx);
      return {
        title: d.title,
        content: d.content,
        // 프로젝트 전용 태그는 제외 — import 시 새 프로젝트 태그가 대신 부여됨
        tagNames: (d.tags || []).map((t) => t.name).filter((n) => n && n !== project.tagId.name),
      };
    });

    const pipelineEntries = pipelines.map((pl) => ({
      name: pl.name,
      description: pl.description || '',
      steps: (pl.steps || []).map((step) => ({
        workboardIndex: wbIndexById.has(String(step.workboardId)) ? wbIndexById.get(String(step.workboardId)) : null,
        autoInject: step.autoInject !== false,
        inputs: step.inputs || {},
        contextDocIndexes: (step.contextDocIds || [])
          .map((id) => docIndexById.get(String(id)))
          .filter((i) => i !== undefined),
        systemPromptDocIndex: step.systemPromptDocId !== undefined && docIndexById.has(String(step.systemPromptDocId))
          ? docIndexById.get(String(step.systemPromptDocId))
          : null,
        promptEnhance: step.promptEnhance?.workboardId && wbIndexById.has(String(step.promptEnhance.workboardId))
          ? {
            enabled: step.promptEnhance.enabled === true,
            workboardIndex: wbIndexById.get(String(step.promptEnhance.workboardId)),
            inputs: step.promptEnhance.inputs || {},
            includeImages: step.promptEnhance.includeImages !== false,
          }
          : null,
        note: step.note || '',
      })),
    }));

    const exportData = {
      projectExportVersion: 1,
      workboardExportVersion: WORKBOARD_EXPORT_VERSION,
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      project: {
        name: project.name,
        description: project.description || '',
        tagColor: project.tagId?.color,
      },
      workboards: workboardEntries,
      documents,
      pipelines: pipelineEntries,
    };

    const filename = `${project.name.replace(/[^a-zA-Z0-9가-힣_-]/g, '_')}_project.json`;
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(exportData);
  } catch (error) {
    logError(`Project export error:`, error);
    res.status(500).json({ success: false, message: '프로젝트 내보내기에 실패했습니다.' });
  }
});


// ── 프로젝트 import (#404 P1) ────────────────────────────────────
// export JSON 을 받아 새 프로젝트 + 작업판 + 문서 + 파이프라인을 일괄 생성.
// admin 전용. 서버 매핑이 자동으로 안 되면 needsMapping 응답으로 후보를 돌려주고,
// 프론트가 serverMapping(index→serverId) 을 채워 재요청한다.
// 실패 시 그때까지 만든 리소스를 best-effort 로 롤백 (standalone Mongo 라 트랜잭션 미사용).
router.post('/import', requireAdmin, async (req, res) => {
  const Workboard = require('../models/Workboard');
  const Server = require('../models/Server');
  const Group = require('../models/Group');
  const Pipeline = require('../models/Pipeline');
  const UploadedText = require('../models/UploadedText');
  const { BUILTIN_TAG_NAMES, BUILTIN_TAG_META } = require('../constants/builtinTags');

  const created = { tag: null, project: null, workboards: [], docs: [], pipelines: [] };
  try {
    const { data, name, tagName, serverMapping = {} } = req.body;

    if (!data || data.projectExportVersion !== 1) {
      return res.status(400).json({ success: false, message: '올바른 프로젝트 내보내기 파일이 아닙니다.' });
    }
    if (!tagName || !tagName.trim()) {
      return res.status(400).json({ success: false, message: '태그명은 필수입니다' });
    }

    // 1) 서버 해석 — 전 작업판이 해석돼야 생성 시작
    const entries = data.workboards || [];
    const activeServers = await Server.find({ isActive: true }).select('name serverType serverUrl').lean();
    const resolved = [];
    let unresolved = false;
    for (let i = 0; i < entries.length; i++) {
      const hint = entries[i].server;
      let serverId = serverMapping[i] || serverMapping[String(i)] || null;
      if (!serverId && hint) {
        const exact = activeServers.find((sv) => sv.name === hint.name && sv.serverType === hint.serverType);
        const byType = activeServers.filter((sv) => sv.serverType === hint.serverType);
        if (exact) serverId = exact._id;
        else if (byType.length === 1) serverId = byType[0]._id; // 타입 유일 서버는 자동 채택
      }
      if (!serverId) unresolved = true;
      resolved.push(serverId);
    }
    if (unresolved) {
      return res.json({
        needsMapping: true,
        workboards: entries.map((e, i) => ({
          index: i,
          name: e.workboard?.name,
          outputFormat: e.workboard?.outputFormat,
          server: e.server,
          resolvedServerId: resolved[i] || null,
        })),
        servers: activeServers,
      });
    }

    // 2) 프로젝트 태그 + 프로젝트 (기존 create 라우트와 동일 규칙)
    const normalizedTagName = tagName.trim().toLowerCase();
    if (isBuiltinTagName(normalizedTagName)) {
      return res.status(400).json({ success: false, message: `"${normalizedTagName}" 은 기본 태그 이름이라 프로젝트 태그로 쓸 수 없습니다` });
    }
    const dupTag = await Tag.findOne({ userId: req.user._id, name: normalizedTagName });
    if (dupTag) {
      return res.status(400).json({ success: false, message: '이미 존재하는 태그명입니다' });
    }
    created.tag = await Tag.create({
      name: normalizedTagName,
      userId: req.user._id,
      color: data.project?.tagColor || '#7c4dff',
      isProjectTag: true,
      createdBy: req.user._id,
    });
    created.project = await Project.create({
      name: (name || data.project?.name || '가져온 프로젝트').trim(),
      description: data.project?.description || '',
      tagId: created.tag._id,
      userId: req.user._id,
      workboardIds: [],
    });

    // 3) 작업판 생성 (단건 import 와 동일 필드 규칙)
    const defaultGroup = await Group.findDefault();
    const serverById = new Map(activeServers.map((sv) => [String(sv._id), sv]));
    for (let i = 0; i < entries.length; i++) {
      const wb = entries[i].workboard || {};
      const server = serverById.get(String(resolved[i]));
      const newWorkboard = await Workboard.create({
        name: wb.name,
        description: wb.description,
        workboardType: wb.workboardType,
        outputFormat: wb.outputFormat || 'image',
        serverId: resolved[i],
        serverUrl: server?.serverUrl,
        additionalInputFields: wb.additionalInputFields || [],
        workflowData: wb.workflowData || '',
        allowedModelTypes: wb.allowedModelTypes || [],
        allowedModelFolders: Array.isArray(wb.allowedModelFolders) ? wb.allowedModelFolders : [], // 스키마가 정규화한다
        allowedGroupIds: defaultGroup ? [defaultGroup._id] : [],
        modelExposurePolicy: wb.modelExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
        modelWhitelist: Array.isArray(wb.modelWhitelist) ? wb.modelWhitelist : [],
        loraExposurePolicy: wb.loraExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
        loraWhitelist: Array.isArray(wb.loraWhitelist) ? wb.loraWhitelist : [],
        allowedLoraFolders: Array.isArray(wb.allowedLoraFolders) ? wb.allowedLoraFolders : [], // 스키마가 정규화한다
        promptGeneratorInstructions: typeof wb.promptGeneratorInstructions === 'string' ? wb.promptGeneratorInstructions : '',
        createdBy: req.user._id,
        version: 1,
        usageCount: 0,
        isActive: true,
        tags: [],
      });
      created.workboards.push(newWorkboard);
    }

    // 4) 문서 생성 — 분류 태그는 이름으로 findOrCreate (builtin 은 지정 색)
    const tagCache = new Map();
    const resolveDocTag = async (tName) => {
      if (tagCache.has(tName)) return tagCache.get(tName);
      let tag = await Tag.findOne({ userId: req.user._id, name: tName });
      if (!tag) {
        const builtinColor = BUILTIN_TAG_META[tName]?.color;
        tag = await Tag.create({
          userId: req.user._id,
          createdBy: req.user._id,
          name: tName,
          color: builtinColor || '#1976d2',
        });
      }
      tagCache.set(tName, tag);
      return tag;
    };
    for (const doc of data.documents || []) {
      const docTagIds = [created.tag._id];
      for (const tName of doc.tagNames || []) {
        const t = await resolveDocTag(tName);
        docTagIds.push(t._id);
      }
      const newDoc = await UploadedText.create({
        userId: req.user._id,
        title: doc.title || '',
        content: doc.content || '',
        // 가져오는 사람의 태그다 (방금 만든 프로젝트 태그 + 이름으로 찾았거나 만든 분류 태그). 다른 자리와 같은 곳을 지난다 (#1428)
        tags: await usableTagIds(req.user, docTagIds, 'project import document'),
      });
      created.docs.push(newDoc);
    }

    // 5) 파이프라인 — index 참조를 새 ObjectId 로 재배선
    for (const pl of data.pipelines || []) {
      const steps = (pl.steps || [])
        .filter((st) => st.workboardIndex !== null && created.workboards[st.workboardIndex])
        .map((st) => ({
          workboardId: created.workboards[st.workboardIndex]._id,
          autoInject: st.autoInject !== false,
          // 입력에 든 서명 주소는 저장 경로로 되돌려 적는다 (#1419) — 파이프라인을 저장하는 길과 같다
          inputs: reverseUploadUrls(st.inputs || {}),
          contextDocIds: (st.contextDocIndexes || [])
            .map((di) => created.docs[di]?._id)
            .filter(Boolean),
          systemPromptDocId: st.systemPromptDocIndex !== null && created.docs[st.systemPromptDocIndex]
            ? created.docs[st.systemPromptDocIndex]._id
            : undefined,
          // 옛 파일(칸 없음)·텍스트 판을 못 찾은 경우는 설정 없이 가져온다 (#1212)
          promptEnhance: st.promptEnhance && Number.isInteger(st.promptEnhance.workboardIndex)
            && created.workboards[st.promptEnhance.workboardIndex]
            ? normalizePromptEnhance({
              ...st.promptEnhance,
              workboardId: created.workboards[st.promptEnhance.workboardIndex]._id,
            })
            : undefined,
          note: st.note || '',
        }));
      if (steps.length === 0) continue;
      const newPl = await Pipeline.create({
        userId: req.user._id,
        projectId: created.project._id,
        name: pl.name,
        description: pl.description || '',
        steps,
      });
      created.pipelines.push(newPl);
    }

    // 6) 프로젝트에 작업판 연결
    created.project.workboardIds = created.workboards.map((w) => w._id);
    await created.project.save();

    res.status(201).json({
      success: true,
      projectId: created.project._id,
      summary: {
        workboards: created.workboards.length,
        documents: created.docs.length,
        pipelines: created.pipelines.length,
      },
    });
  } catch (error) {
    logError(`Project import error:`, error);
    // best-effort 롤백 — 생성 순서 역순
    try {
      const Pipeline2 = require('../models/Pipeline');
      const UploadedText2 = require('../models/UploadedText');
      const Workboard2 = require('../models/Workboard');
      if (created.pipelines.length) await Pipeline2.deleteMany({ _id: { $in: created.pipelines.map((x) => x._id) } });
      if (created.docs.length) await UploadedText2.deleteMany({ _id: { $in: created.docs.map((x) => x._id) } });
      if (created.workboards.length) await Workboard2.deleteMany({ _id: { $in: created.workboards.map((x) => x._id) } });
      if (created.project) await Project.deleteOne({ _id: created.project._id });
      if (created.tag) await Tag.deleteOne({ _id: created.tag._id });
    } catch (rollbackErr) {
      logError(`Project import rollback error:`, rollbackErr);
    }
    res.status(400).json({ success: false, message: error.message || '프로젝트 가져오기에 실패했습니다.' });
  }
});

module.exports = router;
