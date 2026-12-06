const express = require('express');
const mongoose = require('mongoose');
const { requireAuth, requireAdmin, userHasWorkboardAccess } = require('../middleware/auth');
const { getOmitConditionedFieldNames, getSupportedBuiltinInputs } = require('../utils/workflowDirectives');
const Workboard = require('../models/Workboard');
const Server = require('../models/Server');
const Group = require('../models/Group');
const User = require('../models/User');
const ServerLoraCache = require('../models/ServerLoraCache');
const loraMetadataService = require('../services/loraMetadataService');
const comfyUIService = require('../services/comfyUIService');
const workflowConverter = require('../services/workflowConverterService');
const openAIChatService = require('../services/openAIChatService');
const geminiService = require('../services/geminiService');
const { serverApiKey } = require('../utils/serverSecrets');
const { escapeRegex } = require('../utils/escapeRegex');
const { validateBody, workboardCreateSchema, workboardUpdateSchema } = require('../utils/validation');
const { errorMessage, logError, logFields, val } = require('../utils/logError');
const { jsonErrorPlace, outsideText } = require('../utils/outsideText');
const router = express.Router();

const { WORKBOARD_EXPORT_VERSION: EXPORT_VERSION, APP_VERSION, buildWorkboardExportEntry } = require('../utils/workboardExport');
const { diffWorkboard, UPDATABLE_FIELDS } = require('../utils/workboardDiff');
const { normalizeModelFolders } = require('../utils/modelFolders');
const { checkWorkboardReadiness } = require('../services/workboardReadiness');
const { loadWorkboard, refusalOf, listedWorkboardFilter, inactiveIncluded, INACTIVE_LIST_REFUSAL } = require('../services/workboardUse');

// 판을 열 수 없을 때의 답 — 이 파일이 예전부터 쓰던 문구다. 상태 코드와 나머지 문구는 판정 파일의 기본값을 쓴다
const OPEN_REFUSALS = {
  missing: { message: 'Workboard not found' },
  inactive: { message: 'Workboard is not active' },
};

// 옛 환경에서 export 한 작업판 백업의 server.serverType 을 신규 enum 으로 폴백 매핑.
// Phase 2 (#181, #182) 마이그레이션과 동일 매핑. import 자동 매칭 1차 실패 시 시도.
// 매핑의 단일 source 는 constants/serverTypes.js 의 deprecated spec (#745).
const { SERVER_TYPE_LEGACY_FALLBACK } = require('../constants/serverTypes');
const { findWorkboardUsers, describeUsers } = require('../services/deletionGuards');

router.get('/', requireAuth, async (req, res) => {
  try {
    const { search = '', workboardType, serverType, outputFormat, includeAll } = req.query;

    // 꺼진 판까지 싣는 목록은 관리자의 것이다 — 다른 사용자가 청하면 조용히 좁히지 않고 거절한다
    const includeInactive = inactiveIncluded(req.user, req.query.includeInactive);
    if (includeInactive === null) {
      return res.status(INACTIVE_LIST_REFUSAL.status).json({ message: INACTIVE_LIST_REFUSAL.message });
    }

    const parsedPage = Number.parseInt(req.query.page, 10);
    const parsedLimit = Number.parseInt(req.query.limit, 10);
    const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 10;
    const skip = (page - 1) * limit;

    // 누구에게 어떤 판을 싣는가(접근 그룹 · 활성)는 판정 파일이 정한다 (#198 · #1431)
    const filter = listedWorkboardFilter(req.user, includeInactive);

    if (outputFormat) filter.outputFormat = outputFormat;

    // serverType 필터: 매칭 서버 ID 들 사전 조회 후 serverId $in 으로 필터링
    if (serverType) {
      const matchingServers = await Server.find({ serverType }).select('_id');
      filter.serverId = { $in: matchingServers.map((s) => s._id) };
    }

    if (!serverType && !outputFormat) {
      if (includeAll === 'true') {
        // 모든 타입 조회 — 옛 workboardType 거름을 끌 뿐이다. 접근 그룹 · 활성 조건은 넓히지 않는다
      } else if (workboardType) {
        // 하위호환: 기존 workboardType 파라미터 지원
        filter.workboardType = workboardType;
      }
    }
    if (search) {
      filter.$or = [
        { name: { $regex: escapeRegex(search), $options: 'i' } },
        { description: { $regex: escapeRegex(search), $options: 'i' } }
      ];
    }
    
    const workboards = await Workboard.find(filter)
      .populate('createdBy', 'nickname email')
      .populate('serverId', 'name serverType serverUrl isActive')
      .populate('allowedGroupIds', 'name')
      // 목록에서 고른 작업판이 그대로 실행 패널로 전달되므로 여기서도 가이드 제목이 필요하다 (#766).
      // 본문은 싣지 않는다 — 제목만으로 "가이드 적용됨" 표시가 가능하다.
      .populate('promptGuideIds', 'title isActive')
      // AI 프롬프트 생성 지침 (#1109) 도 싣지 않는다 — 길 수 있고, 실행 화면은 단건 조회로 받는다
      .select('-workflowData -promptGeneratorInstructions')
      .sort({ usageCount: -1, createdAt: -1 })
      .skip(skip)
      .limit(limit);
    
    const total = await Workboard.countDocuments(filter);
    const pages = Math.ceil(total / limit);
    
    res.json({
      workboards,
      pagination: {
        total,
        pages,
        page,
        limit,
        current: page
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// ── 작업판 즐겨찾기 (#1216) ─────────────────────────────────
// 대시보드 "즐겨찾기 작업판" 칸과 목록·생성 화면의 별 버튼. 프로젝트 즐겨찾기(User.favoriteProjects,
// POST /api/projects/:id/favorite)와 같은 모양이다. 응답 형식도 그쪽을 따라 { success, data } 로 둔다.
const MAX_WORKBOARD_FAVORITES = 12;
const FAVORITE_WORKBOARD_FIELDS = 'name description outputFormat workboardType serverId version usageCount isActive allowedGroupIds updatedAt';

// 지금 이 사용자에게 보여 줄 수 있는 판인가 — 생성 화면(GET /:id)과 같은 조건: 활성 + 접근 권한
function isFavoriteVisible(user, workboard) {
  return !!workboard && workboard.isActive && userHasWorkboardAccess(user, workboard);
}

// GET /favorites — /:id 보다 위에 둔다
router.get('/favorites', requireAuth, async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('favoriteWorkboards');
    const ids = (user?.favoriteWorkboards || []).map(String);
    if (ids.length === 0) {
      return res.json({ success: true, data: { workboards: [], favoriteIds: [] } });
    }

    const found = await Workboard.find({ _id: { $in: ids } })
      .populate('serverId', 'name serverType isActive')
      .select(FAVORITE_WORKBOARD_FIELDS);
    const byId = new Map(found.map((wb) => [String(wb._id), wb]));

    // 지워진 판은 저장 목록에서도 뺀다 — 남겨 두면 개수 제한을 보이지 않는 칸이 차지한다
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      await User.updateOne({ _id: req.user._id }, { $pull: { favoriteWorkboards: { $in: missing } } });
      console.log(`⭐ 즐겨찾기 작업판 정리 (#1216): 저장 ${val(ids.length)} · 지워진 판 ${val(missing.length)} 뺌`);
    }

    // 즐겨찾기한 순서를 지킨다. 비활성·권한 없는 판은 감추기만 한다
    const workboards = ids.map((id) => byId.get(id)).filter((wb) => isFavoriteVisible(req.user, wb));
    res.json({
      success: true,
      data: {
        workboards,
        favoriteIds: workboards.map((wb) => String(wb._id)),
      },
    });
  } catch (error) {
    logError(`Get favorite workboards error:`, error);
    res.status(500).json({ success: false, message: '즐겨찾기 작업판 목록 조회 실패' });
  }
});

// POST /:id/favorite — 즐겨찾기 토글
router.post('/:id/favorite', requireAuth, async (req, res) => {
  try {
    const workboardId = String(req.params.id);
    if (!mongoose.isValidObjectId(workboardId)) {
      return res.status(404).json({ success: false, message: '작업판을 찾을 수 없습니다' });
    }

    const user = await User.findById(req.user._id).select('favoriteWorkboards');
    if (!user) return res.status(404).json({ success: false, message: '사용자를 찾을 수 없습니다' });
    const ids = (user.favoriteWorkboards || []).map(String);

    if (ids.includes(workboardId)) {
      // 빼기는 판 상태와 상관없이 된다 — 비활성·권한 회수된 판도 지울 수 있어야 한다
      await User.updateOne({ _id: req.user._id }, { $pull: { favoriteWorkboards: workboardId } });
      return res.json({ success: true, data: { isFavorite: false, favoriteCount: ids.length - 1 } });
    }

    const workboard = await Workboard.findById(workboardId).select('isActive allowedGroupIds');
    if (!isFavoriteVisible(req.user, workboard)) {
      return res.status(404).json({ success: false, message: '작업판을 찾을 수 없습니다' });
    }

    // 개수 제한은 지금 보이는 즐겨찾기로 센다 — 감춰진 판이 칸을 막아 더 못 넣는 일이 없게
    if (ids.length >= MAX_WORKBOARD_FAVORITES) {
      const saved = await Workboard.find({ _id: { $in: ids } }).select('isActive allowedGroupIds');
      const visibleCount = saved.filter((wb) => isFavoriteVisible(req.user, wb)).length;
      if (visibleCount >= MAX_WORKBOARD_FAVORITES) {
        return res.status(400).json({
          success: false,
          message: `즐겨찾기는 최대 ${MAX_WORKBOARD_FAVORITES}개까지 가능합니다`,
        });
      }
    }

    await User.updateOne({ _id: req.user._id }, { $addToSet: { favoriteWorkboards: workboard._id } });
    res.json({ success: true, data: { isFavorite: true, favoriteCount: ids.length + 1 } });
  } catch (error) {
    logError(`Toggle favorite workboard error:`, error);
    res.status(500).json({ success: false, message: '즐겨찾기 토글 실패' });
  }
});

// ComfyUI 워크플로 분석 (관리자 전용) — 파싱 + 필요/빠진 커스텀 노드 감지 (#607)

// UI 포맷 감지·변환 전처리 (#609 P3) — UI 포맷이면 objectInfo 필수.
function prepareWorkflowInput(workflow, objectInfo) {
  let obj = workflow;
  if (typeof workflow === 'string') {
    try { obj = JSON.parse(workflow); } catch (e) { throw new Error(`워크플로 JSON 파싱 실패${jsonErrorPlace(e) ? ` (${jsonErrorPlace(e)})` : ''}`); }
  }
  const format = workflowConverter.detectFormat(obj);
  if (format !== 'ui') {
    return { effectiveWorkflow: workflow, sourceFormat: format, conversionWarnings: [] };
  }
  if (!objectInfo) {
    throw new Error('UI 포맷(일반 저장) 워크플로입니다 — 변환하려면 ComfyUI 서버를 선택해주세요. (또는 "Save (API Format)" 파일 사용)');
  }
  const { apiWorkflow, warnings } = workflowConverter.convertUiToApi(obj, objectInfo);
  return { effectiveWorkflow: JSON.stringify(apiWorkflow, null, 2), sourceFormat: 'ui', conversionWarnings: warnings };
}

router.post('/analyze-workflow', requireAdmin, async (req, res) => {
  try {
    const { workflow, serverId } = req.body;
    if (!workflow) {
      return res.status(400).json({ success: false, message: '워크플로 JSON 이 필요합니다.' });
    }

    // serverId 가 있으면 /object_info 확보 (빠진 노드 비교 + UI 포맷 변환용)
    let objectInfo = null;
    let serverWarning = null;
    if (serverId) {
      const server = await Server.findById(serverId);
      if (!server) {
        return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });
      }
      try {
        objectInfo = await comfyUIService.getObjectInfo(server.serverUrl);
      } catch (e) {
        serverWarning = `서버 노드 목록을 불러오지 못해 빠진 노드 검사를 건너뜁니다: ${e.message}`;
      }
    }

    // UI 포맷이면 API 포맷으로 변환 후 기존 파이프라인 진행 (#609 P3)
    let effectiveWorkflow = workflow;
    let sourceFormat = null;
    let conversionWarnings = [];
    try {
      const pre = prepareWorkflowInput(workflow, objectInfo);
      effectiveWorkflow = pre.effectiveWorkflow;
      sourceFormat = pre.sourceFormat;
      conversionWarnings = pre.conversionWarnings;
    } catch (e) {
      return res.status(400).json({ success: false, message: e.message });
    }

    let parsed;
    try {
      parsed = workflowConverter.parseWorkflow(effectiveWorkflow);
    } catch (e) {
      return res.status(400).json({ success: false, message: e.message });
    }

    const nodeAnalysis = workflowConverter.analyzeNodes(parsed, objectInfo);
    res.json({
      success: true,
      data: {
        format: sourceFormat || parsed.format,
        converted: sourceFormat === 'ui',
        conversionWarnings,
        nodeCount: parsed.nodes.length,
        literalInputCount: parsed.literalInputs.length,
        ...nodeAnalysis,
        literalInputs: parsed.literalInputs,
        serverWarning,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ComfyUI 워크플로 → 작업판 초안 생성 (관리자 전용) — 결정론적 역할 매핑 (#608)
router.post('/draft-from-workflow', requireAdmin, async (req, res) => {
  try {
    const { workflow, serverId, llmServerId, llmModel } = req.body;
    if (!workflow) {
      return res.status(400).json({ success: false, message: '워크플로 JSON 이 필요합니다.' });
    }

    // 빠진 노드 검사 + UI 포맷 변환용 /object_info (서버 연결 시)
    let objectInfo = null;
    let serverWarning = null;
    if (serverId) {
      const server = await Server.findById(serverId);
      if (server) {
        try {
          objectInfo = await comfyUIService.getObjectInfo(server.serverUrl);
        } catch (e) {
          serverWarning = `서버 노드 목록을 불러오지 못해 빠진 노드 검사를 건너뜁니다: ${e.message}`;
        }
      }
    }

    // UI 포맷이면 API 포맷으로 변환 — 초안의 workflowData 에도 변환본이 들어간다 (#609 P3)
    let effectiveWorkflow = workflow;
    let conversionWarnings = [];
    let sourceFormat = null;
    try {
      const pre = prepareWorkflowInput(workflow, objectInfo);
      effectiveWorkflow = pre.effectiveWorkflow;
      sourceFormat = pre.sourceFormat;
      conversionWarnings = pre.conversionWarnings;
    } catch (e) {
      return res.status(400).json({ success: false, message: e.message });
    }

    let parsed;
    try {
      parsed = workflowConverter.parseWorkflow(effectiveWorkflow);
    } catch (e) {
      return res.status(400).json({ success: false, message: e.message });
    }

    const nodeAnalysis = workflowConverter.analyzeNodes(parsed, objectInfo);

    // 변수 picks: 결정론적 + (선택) LLM 보조 (#P1)
    const detPicks = workflowConverter.collectDeterministicPicks(parsed);
    let allPicks = detPicks;
    let llmNote = null;
    if (llmServerId && llmModel) {
      const llmServer = await Server.findById(llmServerId);
      if (llmServer) {
        const svc = llmServer.serverType === 'Gemini' ? geminiService : openAIChatService;
        const apiKey = serverApiKey(llmServer);
        const llmComplete = async (messages) => {
          const { content } = await svc.complete(llmServer.serverUrl, apiKey, messages, { model: llmModel, temperature: 0.2 });
          return content;
        };
        try {
          const llmPicks = await workflowConverter.proposeLlmPicks({ parsed, existingPicks: detPicks, llmComplete });
          allPicks = [...detPicks, ...llmPicks];
          if (llmPicks.length) llmNote = `AI 보조로 변수 ${llmPicks.length}개를 추가 제안했습니다 (편집기에서 확인하세요).`;
        } catch (e) {
          llmNote = `AI 보조에 실패해 기본(결정론적) 추출만 적용했습니다: ${e.message}`;
        }
      }
    } else if (llmServerId && !llmModel) {
      llmNote = 'AI 보조를 쓰려면 LLM 모델도 지정해야 합니다 — 기본 추출만 적용했습니다.';
    }

    const draft = workflowConverter.buildDraftFromPicks(parsed, effectiveWorkflow, allPicks);
    if (sourceFormat === 'ui') {
      draft.notes = [`UI 포맷 워크플로를 API 포맷으로 변환했습니다${conversionWarnings.length ? ` (경고 ${conversionWarnings.length}건)` : ''}.`, ...conversionWarnings, ...draft.notes];
    }
    if (llmNote) draft.notes = [llmNote, ...draft.notes];

    res.json({
      success: true,
      data: {
        // 작업판 편집기로 바로 넘길 수 있는 초안
        draft: {
          workflowData: draft.workflowData,
          additionalInputFields: draft.additionalInputFields,
        },
        notes: draft.notes,
        analysis: {
          requiredNodes: nodeAnalysis.requiredNodes,
          missingNodes: nodeAnalysis.missingNodes,
        },
        serverWarning,
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 빠진 커스텀 노드 → repo 해석 / 설치 안내 (관리자 전용) (#614)
router.post('/resolve-nodes', requireAdmin, async (req, res) => {
  try {
    const { serverId, nodes } = req.body;
    if (!Array.isArray(nodes) || nodes.length === 0) {
      return res.status(400).json({ success: false, message: '해석할 노드 목록(nodes)이 필요합니다.' });
    }
    if (!serverId) {
      return res.status(400).json({ success: false, message: 'serverId 가 필요합니다 (ComfyUI-Manager 매핑 조회용).' });
    }
    const server = await Server.findById(serverId);
    if (!server) {
      return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });
    }

    const raw = await comfyUIService.fetchNodeRepoMap(server.serverUrl);
    const managerAvailable = !!raw;
    const nodeRepoMap = workflowConverter.normalizeManagerMap(raw);
    const { resolutions, unresolved } = workflowConverter.resolveMissingNodes(nodes, nodeRepoMap);

    res.json({
      success: true,
      data: {
        managerAvailable,
        resolutions,
        unresolved,
        ...(managerAvailable ? {} : { note: '대상 서버에서 ComfyUI-Manager 매핑을 조회하지 못했습니다. 노드 이름으로 직접 검색해 설치해야 할 수 있습니다.' }),
      },
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// 작업판 가져오기 (관리자 전용)
// 커스텀 노드 원클릭 설치 (#609 P4 — informed one-click).
// 프론트가 repo/팩 출처를 명시해 admin 확인을 받은 뒤에만 호출한다 (silent auto 금지).
// Manager v4(내장) 의 /v2 큐 API 사용 — 미지원 서버는 400 으로 명확히 안내.
router.post('/install-node', requireAdmin, async (req, res) => {
  try {
    const { serverId, installId } = req.body;
    if (!serverId || !installId) {
      return res.status(400).json({ success: false, message: 'serverId 와 installId 가 필요합니다.' });
    }
    const server = await Server.findById(serverId);
    if (!server) return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });

    const available = await comfyUIService.managerV4Available(server.serverUrl);
    if (!available) {
      return res.status(400).json({ success: false, message: '이 서버의 ComfyUI-Manager(v4 내장) API 를 사용할 수 없습니다 — ComfyUI 업데이트 또는 수동 설치가 필요합니다.' });
    }
    const uiId = `vcc_install_${Date.now()}`;
    await comfyUIService.managerQueueInstall(server.serverUrl, installId, uiId);
    res.json({ success: true, data: { uiId } });
  } catch (error) {
    logError(`Node install error:`, error);
    res.status(500).json({ success: false, message: `설치 요청 실패: ${error.message}` });
  }
});

// 설치 태스크 상태 조회 (#609 P4) — 프론트 폴링용
router.get('/install-status', requireAdmin, async (req, res) => {
  try {
    const { serverId, uiId } = req.query;
    if (!serverId || !uiId) {
      return res.status(400).json({ success: false, message: 'serverId 와 uiId 가 필요합니다.' });
    }
    const server = await Server.findById(serverId);
    if (!server) return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });

    const [queue, entry] = await Promise.all([
      comfyUIService.managerQueueStatus(server.serverUrl).catch(() => null),
      comfyUIService.managerHistoryEntry(server.serverUrl, uiId).catch(() => null),
    ]);
    res.json({ success: true, data: { queue, entry } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

// ComfyUI 재시작 (#609 P4) — 설치 반영에 필요. 프론트에서 admin 확인 후 호출.
// 재시작 중 연결 끊김은 정상 신호 (comfyUIService.managerReboot 가 처리).
router.post('/reboot-comfyui', requireAdmin, async (req, res) => {
  try {
    const { serverId } = req.body;
    if (!serverId) return res.status(400).json({ success: false, message: 'serverId 가 필요합니다.' });
    const server = await Server.findById(serverId);
    if (!server) return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });

    await comfyUIService.managerReboot(server.serverUrl);
    res.json({ success: true, data: { initiated: true } });
  } catch (error) {
    logError(`ComfyUI reboot error:`, error);
    res.status(500).json({ success: false, message: error.message });
  }
});


// 작업판 가져오기.
//   mode: 'create' (기본) — 항상 새 판 (기존 동작, 관리자 UI)
//   mode: 'update' (#886) — 같은 이름의 판이 있으면 **제자리 갱신**, 없으면 생성.
//     갱신은 UPDATABLE_FIELDS 만 덮어쓰고 _id·serverId·allowedGroupIds·isActive·usageCount·createdBy 는
//     유지한다 (히스토리의 계속하기·권한·통계 보존). version 은 +1.
//   dryRun: true — 저장하지 않고 diff·경고만 반환
//   acknowledge: true — diff 에 위험 경고가 있어도 갱신 진행. 없으면 409 로 거부한다.
//     (입력·출력 계약이 깨지는 변경을 사람이 보고 승인하게 하는 지점)
// 준비 검사 (#1087) — 검사 자체가 실패해도 가져오기는 막지 않고 "확인 못 함" 으로 돌려준다
async function readinessOf(workboardData, server) {
  try {
    return await checkWorkboardReadiness({ workboard: workboardData, server });
  } catch (e) {
    console.warn(`⚠️ 작업판 준비 검사 실패 (${val(workboardData && workboardData.name)}): ${errorMessage(e)}`);
    return { checked: { nodes: 0, values: 0, defaultModel: false }, issues: [], unavailable: `준비 검사 실패 — ${e.message}`, skipped: null };
  }
}

router.post('/import', requireAdmin, async (req, res) => {
  try {
    const { data, serverId: overrideServerId, mode = 'create', dryRun = false, acknowledge = false } = req.body;

    if (!data || !data._exportVersion) {
      return res.status(400).json({ message: '올바른 작업판 백업 파일이 아닙니다.' });
    }

    if (data._exportVersion !== EXPORT_VERSION) {
      return res.status(400).json({ message: `지원하지 않는 내보내기 버전입니다. (v${data._exportVersion})` });
    }
    if (!['create', 'update'].includes(mode)) {
      return res.status(400).json({ message: `mode 는 create 또는 update 여야 합니다. (${mode})` });
    }
    const importFolders = normalizeModelFolders(data.workboard && data.workboard.allowedModelFolders);
    if (importFolders.errors.length > 0) {
      return res.status(400).json({ message: `모델 폴더: ${importFolders.errors.join(' ')}` });
    }
    const importLoraFolders = normalizeModelFolders(data.workboard && data.workboard.allowedLoraFolders, { label: 'LoRA 폴더' });
    if (importLoraFolders.errors.length > 0) {
      return res.status(400).json({ message: `LoRA 폴더: ${importLoraFolders.errors.join(' ')}` });
    }

    const warnings = [];

    if (mode === 'update' && data.workboard && data.workboard.name) {
      const existing = await Workboard.findOne({ name: data.workboard.name });
      if (existing) {
        const diff = diffWorkboard(existing, data.workboard);
        // 준비 검사 (#1087) — 가져올 판을 그 판의 서버와 맞춰 본다. 승인(409)은 걸지 않는다
        const readiness = await readinessOf(data.workboard, await Server.findById(existing.serverId));
        const base = {
          action: 'update',
          workboard: { _id: existing._id, name: existing.name, version: existing.version, isActive: existing.isActive },
          diff,
          readiness,
        };
        if (dryRun) {
          return res.json({ ...base, dryRun: true, message: diff.identical ? '변경 없음' : `변경 ${diff.changes.length}건 · 경고 ${diff.warnings.length}건` });
        }
        if (diff.identical) {
          return res.json({ ...base, updated: false, message: '변경 없음 — 갱신하지 않았습니다.' });
        }
        if (diff.warnings.length > 0 && !acknowledge) {
          return res.status(409).json({
            ...base,
            requiresAcknowledge: true,
            message: `위험 변경 ${diff.warnings.length}건이 있어 갱신하지 않았습니다. 내용을 확인한 뒤 acknowledge: true 로 다시 보내세요.`,
          });
        }
        for (const k of UPDATABLE_FIELDS) {
          if (data.workboard[k] !== undefined) existing[k] = data.workboard[k];
        }
        existing.version = (existing.version || 1) + 1;
        await existing.save();
        console.log(`♻️ 작업판 갱신 (#886): "${val(existing.name)}" v${val(existing.version)} — 변경 ${val(diff.changes.length)}건, 경고 ${val(diff.warnings.length)}건${val(acknowledge ? ' (승인됨)' : '')}`);
        return res.json({ ...base, workboard: { ...base.workboard, version: existing.version }, updated: true, acknowledged: !!acknowledge, message: '작업판을 갱신했습니다.' });
      }
      // 같은 이름이 없으면 생성 경로로 (아래)
    }

    // 앱 버전 호환성 경고
    if (data.appVersion && data.appVersion.major !== APP_VERSION.major) {
      warnings.push(`앱 메이저 버전이 다릅니다 (백업: v${data.appVersion.major}.${data.appVersion.minor}, 현재: v${APP_VERSION.major}.${APP_VERSION.minor}). 호환되지 않을 수 있습니다.`);
    }

    // 서버 매칭
    let matchedServerId = null;
    let serverMatchInfo = null;

    if (overrideServerId) {
      // 사용자가 직접 서버를 선택한 경우
      const server = await Server.findById(overrideServerId);
      if (!server) {
        return res.status(400).json({ message: '선택한 서버를 찾을 수 없습니다.' });
      }
      matchedServerId = server._id;
      serverMatchInfo = { name: server.name, matched: true, manual: true };
    } else if (data.server) {
      // 자동 매칭 시도
      let server = await Server.findOne({
        name: data.server.name,
        serverType: data.server.serverType
      });
      // Phase 2 마이그레이션으로 deprecated 된 serverType 의 자동 폴백 (옛 환경 export 호환)
      if (!server && SERVER_TYPE_LEGACY_FALLBACK[data.server.serverType]) {
        server = await Server.findOne({
          name: data.server.name,
          serverType: SERVER_TYPE_LEGACY_FALLBACK[data.server.serverType]
        });
      }
      if (server) {
        matchedServerId = server._id;
        serverMatchInfo = { name: server.name, matched: true, manual: false };
      } else {
        // 매칭 실패 - 서버 목록과 함께 반환
        const servers = await Server.find({ isActive: true }).select('name serverType');
        return res.json({
          needsServer: true,
          preview: {
            name: data.workboard?.name,
            description: data.workboard?.description,
            outputFormat: data.workboard?.outputFormat,
            server: data.server
          },
          servers,
          warnings
        });
      }
    } else {
      // 서버 정보가 없는 경우
      const servers = await Server.find({ isActive: true }).select('name serverType');
      return res.json({
        needsServer: true,
        preview: {
          name: data.workboard?.name,
          description: data.workboard?.description,
          outputFormat: data.workboard?.outputFormat,
          server: null
        },
        servers,
        warnings
      });
    }

    // 새 Workboard 생성
    const wb = data.workboard;
    const server = await Server.findById(matchedServerId);
    const readiness = await readinessOf(wb || {}, server);
    if (dryRun) {
      return res.json({ dryRun: true, action: 'create', workboard: { name: wb && wb.name }, serverMatch: serverMatchInfo, warnings, readiness, message: '같은 이름의 작업판이 없어 새로 만들어집니다.' });
    }

    // import 시 allowedGroupIds 는 기본 그룹으로 자동 할당 (export 에는 미포함, ObjectId 매칭 불가)
    const defaultGroupForImport = await Group.findDefault();

    const newWorkboard = new Workboard({
      name: wb.name,
      description: wb.description,
      workboardType: wb.workboardType,
      outputFormat: wb.outputFormat || 'image',
      serverId: matchedServerId,
      serverUrl: server.serverUrl,
      additionalInputFields: wb.additionalInputFields || [],
      workflowData: wb.workflowData || '',
      allowedModelTypes: wb.allowedModelTypes || [],
      allowedModelFolders: importFolders.folders,
      allowedGroupIds: defaultGroupForImport ? [defaultGroupForImport._id] : [],
      modelExposurePolicy: wb.modelExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
      modelWhitelist: Array.isArray(wb.modelWhitelist) ? wb.modelWhitelist : [],
      loraExposurePolicy: wb.loraExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
      loraWhitelist: Array.isArray(wb.loraWhitelist) ? wb.loraWhitelist : [],
      allowedLoraFolders: importLoraFolders.folders,
      promptGeneratorInstructions: typeof wb.promptGeneratorInstructions === 'string' ? wb.promptGeneratorInstructions : '',
      defaultPrompt: typeof wb.defaultPrompt === 'string' ? wb.defaultPrompt : '',
      defaultNegativePrompt: typeof wb.defaultNegativePrompt === 'string' ? wb.defaultNegativePrompt : '',
      createdBy: req.user._id,
      version: 1,
      usageCount: 0,
      isActive: true,
      tags: []
    });

    await newWorkboard.save();
    await newWorkboard.populate('createdBy', 'nickname email');
    await newWorkboard.populate('serverId', 'name serverType serverUrl isActive');

    res.status(201).json({
      message: '작업판을 가져왔습니다.',
      action: 'create',
      workboard: newWorkboard,
      serverMatch: serverMatchInfo,
      warnings,
      readiness
    });
  } catch (error) {
    logError(`Workboard import error:`, error);
    res.status(400).json({ message: error.message });
  }
});

router.get('/:id', requireAuth, async (req, res) => {
  try {
    // 열 수 있는 판인가 (#198 · #1431) — 꺼진 판은 관리자에게도 이 길로 열리지 않는다 (관리 화면은 /admin/:id)
    const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open', {
      serverFields: 'name serverType serverUrl isActive',
    });
    if (block) {
      const refusal = refusalOf(block, OPEN_REFUSALS);
      return res.status(refusal.status).json({ message: refusal.message });
    }
    await workboard.populate([
      { path: 'createdBy', select: 'nickname email' },
      // 생성 화면의 "가이드 적용됨" 표시용 — 본문은 싣지 않는다 (#766)
      { path: 'promptGuideIds', select: 'title isActive' },
    ]);

    // 조건부 생략 대상 필드 (#774) — 생성 화면의 미첨부 안내 문구 분기용.
    // 프론트가 workflowData 를 파싱하지 않도록 백엔드가 계산해 내려준다.
    const payload = workboard.toObject();
    payload.omitConditionedFields = getOmitConditionedFieldNames(workboard.workflowData);
    // 워크플로가 실제로 쓰는 내장 입력 (#820) — 쓰지 않는 칸은 화면에서 감춘다
    payload.supportedInputs = getSupportedBuiltinInputs(workboard.workflowData);

    res.json({ workboard: payload });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 관리자 전용 개별 조회 (workflowData 포함, 비활성 workboard도 조회 가능)
router.get('/admin/:id', requireAdmin, async (req, res) => {
  try {
    const workboard = await Workboard.findById(req.params.id)
      .populate('createdBy', 'nickname email')
      .populate('serverId', 'name serverType serverUrl isActive')
      // 생성 화면의 "가이드 적용됨" 표시용 — 본문은 싣지 않는다 (#766)
      .populate('promptGuideIds', 'title isActive');
    
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }
    
    console.log(`Admin fetching workboard: ${logFields({
      id: workboard._id,
      name: workboard.name,
      hasWorkflowData: !!workboard.workflowData,
      workflowDataLength: workboard.workflowData ? workboard.workflowData.length : 0
    })}`);
    
    res.json({ workboard });
  } catch (error) {
    logError(`Error fetching workboard for admin:`, error);
    res.status(500).json({ message: error.message });
  }
});

router.post('/', requireAdmin, validateBody(workboardCreateSchema), async (req, res) => {
  try {
    const {
      name,
      description,
      serverId,
      workboardType,
      outputFormat,
      additionalInputFields,
      workflowData,
      allowedModelTypes,
      allowedModelFolders,
      allowedGroupIds,
      modelExposurePolicy,
      modelWhitelist,
      loraExposurePolicy,
      loraWhitelist,
      allowedLoraFolders,
      promptGuideIds,
      promptGeneratorInstructions,
      defaultPrompt,
      defaultNegativePrompt,
      llmExtraParams
    } = req.body;

    const folderCheck = normalizeModelFolders(allowedModelFolders);
    if (folderCheck.errors.length > 0) {
      return res.status(400).json({ message: `모델 폴더: ${folderCheck.errors.join(' ')}` });
    }
    const loraFolderCheck = normalizeModelFolders(allowedLoraFolders, { label: 'LoRA 폴더' });
    if (loraFolderCheck.errors.length > 0) {
      return res.status(400).json({ message: `LoRA 폴더: ${loraFolderCheck.errors.join(' ')}` });
    }

    const resolvedOutputFormat = outputFormat || (workboardType === 'prompt' ? 'text' : 'image');
    const resolvedWorkboardType = workboardType || (resolvedOutputFormat === 'text' ? 'prompt' : 'image');

    // serverId 필수 검증 (serverUrl 직접 입력 방식은 #709 에서 제거 — 편집기는 serverId 만 전송)
    if (!serverId) {
      return res.status(400).json({
        message: 'serverId is required. Please select a server.'
      });
    }

    // 서버 존재 확인
    const server = await Server.findById(serverId);
    if (!server) {
      return res.status(400).json({
        message: 'Selected server not found.'
      });
    }

    if (!server.isActive) {
      return res.status(400).json({
        message: 'Selected server is not active.'
      });
    }

    const isComfyUI = server.serverType === 'ComfyUI';

    // 작업판 생성 시 allowedGroupIds 가 명시되지 않으면 기본 그룹 자동 할당 (#198)
    let resolvedAllowedGroupIds = Array.isArray(allowedGroupIds) ? allowedGroupIds : null;
    if (!resolvedAllowedGroupIds) {
      const defaultGroup = await Group.findDefault();
      resolvedAllowedGroupIds = defaultGroup ? [defaultGroup._id] : [];
    }

    const workboard = new Workboard({
      name: name.trim(),
      description: description?.trim(),
      serverId: serverId,
      serverUrl: server.serverUrl,
      workboardType: resolvedWorkboardType,
      outputFormat: resolvedOutputFormat,
      additionalInputFields: additionalInputFields || [],
      workflowData: isComfyUI ? workflowData : '',
      allowedModelTypes: isComfyUI ? (allowedModelTypes || []) : [],
      allowedModelFolders: isComfyUI ? folderCheck.folders : [],
      allowedGroupIds: resolvedAllowedGroupIds,
      promptGuideIds: Array.isArray(promptGuideIds) ? promptGuideIds : [],
      promptGeneratorInstructions: typeof promptGeneratorInstructions === 'string' ? promptGeneratorInstructions : '',
      defaultPrompt: typeof defaultPrompt === 'string' ? defaultPrompt : '',
      defaultNegativePrompt: typeof defaultNegativePrompt === 'string' ? defaultNegativePrompt : '',
      modelExposurePolicy: modelExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
      modelWhitelist: Array.isArray(modelWhitelist) ? modelWhitelist : [],
      loraExposurePolicy: isComfyUI && loraExposurePolicy === 'whitelist' ? 'whitelist' : 'full',
      loraWhitelist: isComfyUI && Array.isArray(loraWhitelist) ? loraWhitelist : [],
      allowedLoraFolders: isComfyUI ? loraFolderCheck.folders : [],
      llmExtraParams: (llmExtraParams && Object.keys(llmExtraParams).length > 0) ? llmExtraParams : undefined,
      createdBy: req.user._id
    });

    if (isComfyUI && !workboard.validateWorkflowData()) {
      return res.status(400).json({ message: 'Invalid workflow data format' });
    }
    
    await workboard.save();
    await workboard.populate('createdBy', 'nickname email');
    await workboard.populate('serverId', 'name serverType serverUrl isActive');
    
    res.status(201).json({
      message: 'Workboard created successfully',
      workboard
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

router.put('/:id', requireAdmin, validateBody(workboardUpdateSchema), async (req, res) => {
  try {
    const {
      name,
      description,
      serverId,
      workboardType,
      outputFormat,
      additionalInputFields,
      workflowData,
      allowedModelTypes,
      allowedModelFolders,
      allowedGroupIds,
      modelExposurePolicy,
      modelWhitelist,
      loraExposurePolicy,
      loraWhitelist,
      allowedLoraFolders,
      promptGuideIds,
      promptGeneratorInstructions,
      defaultPrompt,
      defaultNegativePrompt,
      llmExtraParams,
      isActive
    } = req.body;

    const folderCheck = normalizeModelFolders(allowedModelFolders);
    if (folderCheck.errors.length > 0) {
      return res.status(400).json({ message: `모델 폴더: ${folderCheck.errors.join(' ')}` });
    }
    const loraFolderCheck = normalizeModelFolders(allowedLoraFolders, { label: 'LoRA 폴더' });
    if (loraFolderCheck.errors.length > 0) {
      return res.status(400).json({ message: `LoRA 폴더: ${loraFolderCheck.errors.join(' ')}` });
    }

    const workboard = await Workboard.findById(req.params.id);
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }
    
    if (name) workboard.name = name.trim();
    if (description !== undefined) workboard.description = description?.trim();
    
    // 서버 변경 처리
    if (serverId) {
      const server = await Server.findById(serverId);
      if (!server) {
        return res.status(400).json({ 
          message: 'Selected server not found.' 
        });
      }
      if (!server.isActive) {
        return res.status(400).json({ 
          message: 'Selected server is not active.' 
        });
      }
      workboard.serverId = serverId;
      workboard.serverUrl = server.serverUrl; // 서버에서 실제 URL 가져오기
    }
    if (outputFormat) {
      workboard.outputFormat = outputFormat;
    }
    // workboardType 동기화: outputFormat=text → 'prompt', 그 외 → 'image' (deprecated 호환)
    if (workboardType) {
      workboard.workboardType = workboardType;
    } else if (outputFormat) {
      workboard.workboardType = outputFormat === 'text' ? 'prompt' : 'image';
    }
    if (additionalInputFields !== undefined) workboard.additionalInputFields = additionalInputFields;
    if (workflowData !== undefined) {
      const wbServer = await Server.findById(workboard.serverId);
      const isComfyUI = wbServer?.serverType === 'ComfyUI';
      workboard.workflowData = isComfyUI ? workflowData : '';
      if (isComfyUI && workflowData && !workboard.validateWorkflowData()) {
        return res.status(400).json({ message: 'Invalid workflow data format' });
      }
      workboard.version += 1;
    }
    if (allowedModelTypes !== undefined) {
      // ComfyUI 작업판만 의미 있음 — 다른 serverType 은 빈 배열 강제
      const wbServer = await Server.findById(workboard.serverId);
      workboard.allowedModelTypes = wbServer?.serverType === 'ComfyUI' ? (allowedModelTypes || []) : [];
    }
    if (allowedModelFolders !== undefined) {
      const wbServer = await Server.findById(workboard.serverId);
      workboard.allowedModelFolders = wbServer?.serverType === 'ComfyUI' ? folderCheck.folders : [];
    }
    // 권한 / 노출 정책 (#198)
    if (Array.isArray(allowedGroupIds)) {
      workboard.allowedGroupIds = allowedGroupIds;
    }
    if (Array.isArray(promptGuideIds)) {
      workboard.promptGuideIds = promptGuideIds;
    }
    if (promptGeneratorInstructions !== undefined) {
      workboard.promptGeneratorInstructions = promptGeneratorInstructions || '';
    }
    if (defaultPrompt !== undefined) workboard.defaultPrompt = defaultPrompt || '';
    if (defaultNegativePrompt !== undefined) workboard.defaultNegativePrompt = defaultNegativePrompt || '';
    if (modelExposurePolicy === 'full' || modelExposurePolicy === 'whitelist') {
      workboard.modelExposurePolicy = modelExposurePolicy;
    }
    if (Array.isArray(modelWhitelist)) {
      workboard.modelWhitelist = modelWhitelist;
    }
    if (loraExposurePolicy === 'full' || loraExposurePolicy === 'whitelist') {
      // LoRA 정책은 ComfyUI 만 의미 있음
      const wbServer = await Server.findById(workboard.serverId);
      workboard.loraExposurePolicy = wbServer?.serverType === 'ComfyUI' ? loraExposurePolicy : 'full';
    }
    if (Array.isArray(loraWhitelist)) {
      const wbServer = await Server.findById(workboard.serverId);
      workboard.loraWhitelist = wbServer?.serverType === 'ComfyUI' ? loraWhitelist : [];
    }
    if (allowedLoraFolders !== undefined) {
      const wbServer = await Server.findById(workboard.serverId);
      workboard.allowedLoraFolders = wbServer?.serverType === 'ComfyUI' ? loraFolderCheck.folders : [];
    }
    if (isActive !== undefined) workboard.isActive = isActive;
    // LLM 추가 파라미터 (#493) — 빈 객체/null 이면 미설정 처리. Mixed 라 markModified 필요.
    if (llmExtraParams !== undefined) {
      workboard.llmExtraParams = (llmExtraParams && Object.keys(llmExtraParams).length > 0) ? llmExtraParams : undefined;
      workboard.markModified('llmExtraParams');
    }

    console.log(`Before save: ${logFields({ id: workboard._id, name: workboard.name })}`);
    await workboard.save();
    await workboard.populate('createdBy', 'nickname email');
    await workboard.populate('serverId', 'name serverType serverUrl isActive');
    
    res.json({
      message: 'Workboard updated successfully',
      workboard
    });
  } catch (error) {
    logError(`Workboard update error:`, error);
    res.status(400).json({ message: error.message });
  }
});

// 작업판 비활성화
router.patch('/:id/deactivate', requireAdmin, async (req, res) => {
  try {
    const workboard = await Workboard.findById(req.params.id);
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }

    workboard.isActive = false;
    await workboard.save();

    res.json({ message: 'Workboard deactivated successfully', workboard });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 작업판 활성화
router.patch('/:id/activate', requireAdmin, async (req, res) => {
  try {
    const workboard = await Workboard.findById(req.params.id);
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }

    workboard.isActive = true;
    await workboard.save();

    res.json({ message: 'Workboard activated successfully', workboard });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 작업판 삭제 (완전 삭제)
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const workboard = await Workboard.findById(req.params.id);
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }

    const ImageGenerationJob = require('../models/ImageGenerationJob');
    const activeJobs = await ImageGenerationJob.countDocuments({
      workboardId: req.params.id,
      status: { $in: ['pending', 'processing'] }
    });

    if (activeJobs > 0) {
      return res.status(400).json({
        message: 'Cannot delete workboard with active jobs'
      });
    }

    // 파이프라인 · 작업 절차가 단계로 쓰고 있으면 지우지 않는다 — 지우면 그 실행이 그 단계에서 깨진다 (#1316)
    const users = await findWorkboardUsers(workboard._id);
    if (users.inUse) {
      const where = [describeUsers('파이프라인', users.pipelines), describeUsers('작업 절차', users.sequences)].filter(Boolean).join(', ');
      return res.status(409).json({
        message: `이 작업판을 단계로 쓰는 곳이 있어 지울 수 없습니다: ${where}. 그쪽에서 먼저 빼거나, 지우는 대신 비활성화하세요`,
        inUse: { pipelines: users.pipelines, sequences: users.sequences },
      });
    }

    // 관련 작업 히스토리 수 확인 (경고용)
    const totalJobs = await ImageGenerationJob.countDocuments({
      workboardId: req.params.id
    });

    await Workboard.findByIdAndDelete(req.params.id);

    // 즐겨찾기에서도 뺀다 (#1216) — 프로젝트 삭제가 favoriteProjects 를 비우는 것과 같다
    await User.updateMany(
      { favoriteWorkboards: workboard._id },
      { $pull: { favoriteWorkboards: workboard._id } }
    );

    res.json({
      message: 'Workboard deleted permanently',
      deletedJobsWarning: totalJobs > 0 ? `${totalJobs} related jobs exist in history` : null
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.post('/:id/duplicate', requireAdmin, async (req, res) => {
  try {
    const originalWorkboard = await Workboard.findById(req.params.id);
    if (!originalWorkboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }
    
    const { name } = req.body;
    
    const duplicatedWorkboard = new Workboard({
      name: name?.trim() || `${originalWorkboard.name} (Copy)`,
      description: originalWorkboard.description,
      serverId: originalWorkboard.serverId,
      serverUrl: originalWorkboard.serverUrl,
      workboardType: originalWorkboard.workboardType,
      outputFormat: originalWorkboard.outputFormat,
      additionalInputFields: originalWorkboard.additionalInputFields,
      workflowData: originalWorkboard.workflowData,
      allowedModelTypes: originalWorkboard.allowedModelTypes || [],
      allowedModelFolders: originalWorkboard.allowedModelFolders || [],
      allowedGroupIds: originalWorkboard.allowedGroupIds || [],
      modelExposurePolicy: originalWorkboard.modelExposurePolicy || 'full',
      modelWhitelist: originalWorkboard.modelWhitelist || [],
      loraExposurePolicy: originalWorkboard.loraExposurePolicy || 'full',
      loraWhitelist: originalWorkboard.loraWhitelist || [],
      allowedLoraFolders: originalWorkboard.allowedLoraFolders || [],
      promptGeneratorInstructions: originalWorkboard.promptGeneratorInstructions || '',
      defaultPrompt: originalWorkboard.defaultPrompt || '',
      defaultNegativePrompt: originalWorkboard.defaultNegativePrompt || '',
      llmExtraParams: originalWorkboard.llmExtraParams,
      createdBy: req.user._id
    });
    
    await duplicatedWorkboard.save();
    await duplicatedWorkboard.populate('createdBy', 'nickname email');
    
    res.status(201).json({
      message: 'Workboard duplicated successfully',
      workboard: duplicatedWorkboard
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// 작업판 내보내기 (관리자 전용)
router.get('/:id/export', requireAdmin, async (req, res) => {
  try {
    const workboard = await Workboard.findById(req.params.id);
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }

    // 서버 정보 조회
    let serverInfo = null;
    if (workboard.serverId) {
      const server = await Server.findById(workboard.serverId);
      if (server) {
        serverInfo = {
          name: server.name,
          serverType: server.serverType
        };
      }
    }

    const exportData = {
      _exportVersion: EXPORT_VERSION,
      appVersion: APP_VERSION,
      exportedAt: new Date().toISOString(),
      ...buildWorkboardExportEntry(workboard, serverInfo && { name: serverInfo.name, serverType: serverInfo.serverType }),
    };

    const filename = `${workboard.name.replace(/[^a-zA-Z0-9가-힣_-]/g, '_')}_backup.json`;
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.json(exportData);
  } catch (error) {
    logError(`Workboard export error:`, error);
    res.status(500).json({ message: error.message });
  }
});

router.get('/:id/stats', requireAdmin, async (req, res) => {
  try {
    const ImageGenerationJob = require('../models/ImageGenerationJob');
    
    const [jobStats, recentJobs] = await Promise.all([
      ImageGenerationJob.aggregate([
        { $match: { workboardId: mongoose.Types.ObjectId(req.params.id) } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        }
      ]),
      ImageGenerationJob.find({ workboardId: req.params.id })
        .populate('userId', 'nickname email')
        .sort({ createdAt: -1 })
        .limit(10)
    ]);
    
    const stats = {
      jobs: {
        total: jobStats.reduce((sum, stat) => sum + stat.count, 0),
        pending: jobStats.find(s => s._id === 'pending')?.count || 0,
        processing: jobStats.find(s => s._id === 'processing')?.count || 0,
        completed: jobStats.find(s => s._id === 'completed')?.count || 0,
        failed: jobStats.find(s => s._id === 'failed')?.count || 0
      },
      recentJobs
    };
    
    res.json(stats);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// LoRA 모델 목록 조회 (서버 단위 캐시 사용)
router.get('/:id/lora-models', requireAuth, async (req, res) => {
  try {
    // 사용자는 열 수 있는 작업판의 LoRA 만 본다 — 서버의 LoRA 를 직접 읽는 길은 없다
    const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open', {
      serverFields: 'name serverType serverUrl',
    });
    if (block) {
      const refusal = refusalOf(block, OPEN_REFUSALS);
      return res.status(refusal.status).json({ message: refusal.message });
    }

    // 서버 정보 확인
    if (!workboard.serverId) {
      return res.status(400).json({ message: 'Workboard has no server configured' });
    }

    const server = workboard.serverId;

    // ComfyUI 서버만 LoRA 지원
    if (server.serverType !== 'ComfyUI') {
      return res.json({
        loraModels: [],
        message: 'LoRA is only supported on ComfyUI servers'
      });
    }

    const { search, page = 1, limit = 50 } = req.query;

    // 작업판의 LoRA 노출 정책 / 화이트리스트 적용 (#198 Phase D — 이 경로에 누락돼 있던 것 보강)
    let whitelist;
    if (workboard.loraExposurePolicy === 'whitelist') {
      whitelist = workboard.loraWhitelist || [];
      if (whitelist.length === 0) whitelist = ['__no_loras_in_whitelist__'];
    }

    // 서버 단위 캐시에서 조회 (노출정책 화이트리스트·LoRA 폴더 제한(#1099) 적용)
    const result = await loraMetadataService.searchServerLoras(server._id, {
      search,
      allowedFolders: workboard.allowedLoraFolders || [],
      whitelist,
      page: parseInt(page),
      limit: parseInt(limit)
    });

    // 기존 API 응답 형식과 호환성 유지
    res.json({
      loraModels: result.loraModels,
      pagination: result.pagination,
      lastFetched: result.cacheInfo?.lastFetched,
      lastCivitaiSync: result.cacheInfo?.lastCivitaiSync,
      loraInfoNodeAvailable: result.cacheInfo?.loraInfoNodeAvailable,
      fromCache: true,
      serverId: server._id,
      serverName: server.name,
      // 적용한 제한 — 서버 경유 목록(GET /servers/:id/loras)과 같은 모양 (#1099)
      restrictions: {
        folders: workboard.allowedLoraFolders || [],
        whitelist: Array.isArray(whitelist) && whitelist.length > 0,
      }
    });
  } catch (error) {
    logError(`Failed to fetch LoRA models:`, error);
    res.status(500).json({ message: error.message });
  }
});

// LoRA 모델 캐시 갱신 (서버 단위 동기화 트리거) — 서버 동기화(POST /servers/:id/loras/sync)와 같은 일이라 관리자만 한다
router.post('/:id/lora-models/refresh', requireAdmin, async (req, res) => {
  try {
    const { workboard, block } = await loadWorkboard(req.user, req.params.id, 'open', {
      serverFields: 'name serverType serverUrl',
    });
    if (block) {
      const refusal = refusalOf(block, OPEN_REFUSALS);
      return res.status(refusal.status).json({ message: refusal.message });
    }

    if (!workboard.serverId) {
      return res.status(400).json({ message: 'Workboard has no server configured' });
    }

    const server = workboard.serverId;

    if (server.serverType !== 'ComfyUI') {
      return res.status(400).json({
        message: 'LoRA refresh is only supported on ComfyUI servers'
      });
    }

    // 서버 단위 동기화 시작 (비동기)
    loraMetadataService.syncServerLoras(server._id, server.serverUrl)
      .then(() => {
        console.log(`LoRA sync completed for server ${val(server.name)}`);
      })
      .catch((err) => {
        logError(`LoRA sync failed for server ${val(server.name)}:`, err);
      });

    res.json({
      message: 'LoRA sync started. Check status via /servers/:id/loras/status',
      serverId: server._id,
      serverName: server.name
    });
  } catch (error) {
    logError(`Failed to start LoRA refresh:`, error);
    res.status(500).json({ message: error.message });
  }
});


module.exports = router;
