const express = require('express');
const { errorMessage, logError, val } = require('../utils/logError');
const router = express.Router();
const Server = require('../models/Server');
const ServerLoraCache = require('../models/ServerLoraCache');
const ServerModelCache = require('../models/ServerModelCache');
const Workboard = require('../models/Workboard');
const ModelLicense = require('../models/ModelLicense');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const {
  loadWorkboard, refusalOf, hasOpenableWorkboardOn, inactiveIncluded, INACTIVE_LIST_REFUSAL,
} = require('../services/workboardUse');
const loraMetadataService = require('../services/loraMetadataService');
const modelMetadataService = require('../services/modelMetadataService');
const comfyUIService = require('../services/comfyUIService');
const { SERVER_TYPES, MODEL_SYNC_SERVER_TYPES } = require('../constants/serverTypes');
const { encryptSecret } = require('../utils/secretCrypto');
const { validateBody, serverCreateSchema, serverUpdateSchema } = require('../utils/validation');
const { buildWorkboardModelFilters } = require('../utils/workboardModelFilters');
const { resolveModelLicense } = require('../constants/modelLicense');
const { normalizeModelFolders } = require('../utils/modelFolders');
const {
  serverStatus, seesWhole, shownTo, withoutStoredKey, SERVER_STATUS_FIELDS,
} = require('../services/workboardView');

// 판 없이 온 일반 사용자에게 답하는 문구 — 모델 목록의 기본 모드 · 상세 모드가 같이 쓴다
const NO_BOARD_FOR_MODELS = '작업판을 통해서만 모델 목록을 조회할 수 있습니다.';

// 쿼리로 받은 허용 폴더 (#1172) — 작업판 편집기가 아직 저장하지 않은 폴더 값으로 기본값 목록을 거를 때 보낸다.
// 목록을 좁히기만 하므로 권한 문제는 없다. 정규화는 판 저장과 같은 규칙(normalizeModelFolders)이고,
// 형식이 틀린 항목은 빼고 남은 것만 쓴다. 남는 게 없으면 제한 없음(undefined).
function foldersFromQuery(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const list = Array.isArray(raw) ? raw : [raw];
  const { folders } = normalizeModelFolders(list);
  return folders.length > 0 ? folders : undefined;
}

/**
 * 서버에 딸린 목록(모델 · LoRA)을 읽는 작업판 맥락 (#198 · #1431).
 * 일반 사용자는 열 수 있는 작업판을 통해서만 읽는다 — 그 판은 이 서버에 연결된 판이어야 한다 (다른 서버의 판을 내밀어
 * 이 서버의 목록을 읽지 못한다). 관리자에게 판은 문이 아니다 — 관리 화면에서 판 없이 읽는다. 관리자가 준 판은 목록을
 * 거르는 기준이라 꺼진 판이어도 된다 (작업 절차 관리 화면이 꺼진 판의 단계 값을 고를 때 쓴다). 있는 판이고 이 서버의
 * 판이어야 하는 것은 관리자에게도 같다.
 * 서버 문서를 읽기 전에 부른다 — 맥락이 막힌 요청에는 그 서버에 대한 것을 아무것도 답하지 않는다.
 * @param {string} noBoardMessage 판 없이 온 일반 사용자에게 답할 문구
 * @returns {Promise<{ workboard: Object|null, refusal?: { status: number, message: string } }>}
 */
async function listWorkboardOf(req, noBoardMessage) {
  const { workboardId } = req.query;
  if (!workboardId) {
    return req.user?.isAdmin
      ? { workboard: null }
      : { workboard: null, refusal: { status: 403, message: noBoardMessage } };
  }
  const { workboard, block } = req.user?.isAdmin
    ? await loadWorkboard(req.user, workboardId, 'reference', { onServer: req.params.id })
    : await loadWorkboard(req.user, workboardId, 'open', { onServer: req.params.id });
  return block ? { workboard: null, refusal: refusalOf(block) } : { workboard };
}

// 동기화 상태를 읽는 사람 (#1431) — 관리자와, 그 서버에 연결된 판을 열 수 있는 사용자 (모델 · LoRA 선택기가 진행 표시에 쓴다)
const NO_BOARD_FOR_STATUS = '이 서버의 작업판을 열 수 있는 사용자만 동기화 상태를 조회할 수 있습니다.';
// 실패 사유의 원문은 관리자에게만 싣는다 — 동기화가 실패하며 남긴 글이다
const SYNC_FAILURE_FOR_USERS = '자세한 내용은 관리자에게 문의하세요.';

function syncStatusFor(user, status) {
  if (user?.isAdmin || !status.errorMessage) return status;
  return { ...status, errorMessage: SYNC_FAILURE_FOR_USERS };
}

// 서버 목록 조회 (일반 사용자도 접근 가능)
router.get('/', requireAuth, async (req, res) => {
  try {
    const { serverType } = req.query;

    // 꺼진 서버까지 싣는 목록은 관리자의 것이다 (서버 관리 화면)
    const includeInactive = inactiveIncluded(req.user, req.query.includeInactive);
    if (includeInactive === null) {
      return res.status(INACTIVE_LIST_REFUSAL.status).json({ success: false, message: INACTIVE_LIST_REFUSAL.message });
    }

    let filter = {};

    if (serverType) {
      filter.serverType = serverType;
    }

    if (!includeInactive) {
      filter.isActive = true;
    }
    
    // 관리자의 목록(서버 관리 화면)은 저장된 키를 뺀 문서를 읽는다. 다른 사용자에게는 이름 · 종류 · 상태만 읽어 싣는다 (#1437)
    const listing = Server.find(filter).sort({ name: 1 });
    const servers = seesWhole(req.user)
      ? await listing.populate('createdBy', 'email nickname').select('-configuration.apiKey') // API 키는 보안상 제외
      : await listing.select(SERVER_STATUS_FIELDS);

    // 저장된 키는 조회에서 빼고 읽었고, 싣는 줄에서도 한 번 더 뺀다
    res.json({
      success: true,
      data: { servers: shownTo(req.user, withoutStoredKey(servers), serverStatus) }
    });
  } catch (error) {
    logError(`서버 목록 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: '서버 목록을 불러오는데 실패했습니다.'
    });
  }
});

// 서버 상세 조회 (관리자만)
router.get('/:id', requireAdmin, async (req, res) => {
  try {
    // apiKey 는 응답에서 제외 (목록 라우트와 동일 — 평문/암호문 모두 프론트로 보내지 않음) (#594)
    const server = await Server.findById(req.params.id)
      .select('-configuration.apiKey')
      .populate('createdBy', 'email nickname');

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    // 저장된 키는 조회에서 빼고 읽었고, 싣는 줄에서도 한 번 더 뺀다 (#1437)
    res.json({
      success: true,
      data: { server: withoutStoredKey(server) }
    });
  } catch (error) {
    logError(`서버 상세 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: '서버 정보를 불러오는데 실패했습니다.'
    });
  }
});

// 서버 생성 (관리자만)
router.post('/', requireAdmin, validateBody(serverCreateSchema), async (req, res) => {
  try {
    const {
      name,
      description,
      serverType,
      serverUrl,
      configuration = {}
    } = req.body;

    // 필수 필드 검증
    if (!name || !serverType || !serverUrl) {
      return res.status(400).json({
        success: false,
        message: '필수 필드가 누락되었습니다.'
      });
    }

    // 서버 타입 검증 — deprecated 타입은 SERVER_TYPES 에 없어 신규 생성이 차단됨 (#745)
    if (!SERVER_TYPES.includes(serverType)) {
      return res.status(400).json({
        success: false,
        message: '지원하지 않는 서버 타입입니다.'
      });
    }

    // 중복 이름 검증
    const existingServer = await Server.findOne({ name });
    if (existingServer) {
      return res.status(400).json({
        success: false,
        message: '같은 이름의 서버가 이미 존재합니다.'
      });
    }

    // apiKey 는 at-rest 암호화 후 저장 (#594)
    if (configuration && configuration.apiKey) {
      configuration.apiKey = encryptSecret(configuration.apiKey);
    }

    const server = new Server({
      name,
      description,
      serverType,
      serverUrl,
      configuration,
      createdBy: req.user.id
    });

    await server.save();
    
    // 생성 후 헬스체크 수행 — 결과를 응답에 담아 화면이 실패를 알릴 수 있게 한다 (#1013)
    try {
      await server.checkHealth();
    } catch (error) {
      console.warn(`서버 생성 후 헬스체크 실패: ${errorMessage(error)}`);
    }
    
    await server.populate('createdBy', 'email nickname');
    
    // 방금 저장한 문서에는 저장된 키가 들어 있다 — 응답에는 싣지 않는다 (#1437)
    res.status(201).json({
      success: true,
      data: { server: withoutStoredKey(server), healthCheck: server.healthCheck || null },
      message: '서버가 성공적으로 생성되었습니다.'
    });
  } catch (error) {
    logError(`서버 생성 오류:`, error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: '입력 데이터가 올바르지 않습니다.',
        errors: Object.values(error.errors).map(err => err.message)
      });
    }
    
    res.status(500).json({
      success: false,
      message: '서버 생성에 실패했습니다.'
    });
  }
});

// 서버 수정 (관리자만)
router.put('/:id', requireAdmin, validateBody(serverUpdateSchema), async (req, res) => {
  try {
    const {
      name,
      description,
      serverType,
      serverUrl,
      configuration,
      isActive
    } = req.body;
    
    const server = await Server.findById(req.params.id);
    
    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }
    
    // 이름 중복 검증 (자기 자신 제외)
    if (name && name !== server.name) {
      const existingServer = await Server.findOne({ 
        name, 
        _id: { $ne: req.params.id } 
      });
      if (existingServer) {
        return res.status(400).json({
          success: false,
          message: '같은 이름의 서버가 이미 존재합니다.'
        });
      }
    }
    
    // 업데이트할 필드들
    const updateFields = {};
    if (name !== undefined) updateFields.name = name;
    if (description !== undefined) updateFields.description = description;
    if (serverType !== undefined) updateFields.serverType = serverType;
    if (serverUrl !== undefined) updateFields.serverUrl = serverUrl;
    if (configuration !== undefined) {
      // API 키가 비어있으면 기존 값(이미 암호화됨)을 유지, 새 값이면 at-rest 암호화 (#594)
      if (!configuration.apiKey && server.configuration?.apiKey) {
        configuration.apiKey = server.configuration.apiKey;
      } else if (configuration.apiKey) {
        configuration.apiKey = encryptSecret(configuration.apiKey); // 이미 enc: 면 멱등
      }
      updateFields.configuration = configuration;
    }
    if (isActive !== undefined) updateFields.isActive = isActive;
    
    Object.assign(server, updateFields);
    await server.save();
    
    // 주요 설정이 변경되었으면 헬스체크 수행. healthCheck 는 이번에 확인했을 때만 담는다 —
    // 저장돼 있던 예전 결과를 이번 결과로 오인하지 않게 (#1013)
    let healthCheck = null;
    if (serverUrl !== undefined || configuration !== undefined) {
      try {
        await server.checkHealth();
      } catch (error) {
        console.warn(`서버 수정 후 헬스체크 실패: ${errorMessage(error)}`);
      }
      healthCheck = server.healthCheck || null;
    }
    
    await server.populate('createdBy', 'email nickname');
    
    res.json({
      success: true,
      data: { server: withoutStoredKey(server), healthCheck },
      message: '서버가 성공적으로 수정되었습니다.'
    });
  } catch (error) {
    logError(`서버 수정 오류:`, error);
    
    if (error.name === 'ValidationError') {
      return res.status(400).json({
        success: false,
        message: '입력 데이터가 올바르지 않습니다.',
        errors: Object.values(error.errors).map(err => err.message)
      });
    }
    
    res.status(500).json({
      success: false,
      message: '서버 수정에 실패했습니다.'
    });
  }
});

// 서버 헬스체크 (관리자만)
router.post('/:id/health-check', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);
    
    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }
    
    await server.checkHealth();
    
    res.json({
      success: true,
      data: { 
        healthCheck: server.healthCheck 
      },
      message: '헬스체크가 완료되었습니다.'
    });
  } catch (error) {
    logError(`서버 헬스체크 오류:`, error);
    res.status(500).json({
      success: false,
      message: '헬스체크에 실패했습니다.'
    });
  }
});

// 모든 서버 헬스체크 (관리자만)
router.post('/health-check/all', requireAdmin, async (req, res) => {
  try {
    const servers = await Server.find({ isActive: true });

    const results = await Promise.allSettled(
      servers.map(server => server.checkHealth())
    );

    const successCount = results.filter(result => result.status === 'fulfilled').length;
    const failureCount = results.length - successCount;

    res.json({
      success: true,
      data: {
        total: servers.length,
        success: successCount,
        failed: failureCount
      },
      message: `${servers.length}개 서버의 헬스체크가 완료되었습니다.`
    });
  } catch (error) {
    logError(`전체 서버 헬스체크 오류:`, error);
    res.status(500).json({
      success: false,
      message: '헬스체크에 실패했습니다.'
    });
  }
});

// ===== LoRA 메타데이터 API =====

// Checkpoint 모델 목록 조회
// ComfyUI checkpoint 목록 조회 — frontend 의 ModelListModal / ModelPickerGrid 가 사용.
// Phase D 부터 신규 ServerModelCache (#200) 를 storage 로 사용.
// - 기본 응답 shape (`checkpointModels: string[]`) 은 backward-compat 유지 — frontend ModelListModal 호환
// - `?detailed=true` 파라미터: LoRA 와 동일 패턴의 rich 데이터 (search/pagination/baseModel 필터) 반환 — Phase E 의 ModelPickerGrid 가 사용
// - SaaS provider (OpenAI / Gemini) 의 모델 목록도 detailed 모드에서 동일 응답 구조로 노출 (hash 무관, provider subdoc 사용)
router.get('/:id/models', requireAuth, async (req, res) => {
  try {
    const detailed = req.query.detailed === 'true';

    // 기본 모드는 작업판의 제한을 적용하지 않고 서버의 파일 이름을 통째로 싣는다 (캐시가 없으면 서버에서 다시 읽어 온다) — 관리자만
    if (!detailed && !req.user?.isAdmin) {
      return res.status(403).json({ success: false, message: NO_BOARD_FOR_MODELS });
    }
    // 상세 모드의 작업판 맥락 — 서버 문서를 읽기 전에 판정한다
    const context = detailed ? await listWorkboardOf(req, NO_BOARD_FOR_MODELS) : { workboard: null };
    if (context.refusal) {
      return res.status(context.refusal.status).json({ success: false, message: context.refusal.message });
    }

    const server = await Server.findById(req.params.id);

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    // detailed 모드: 모델 동기화 지원 serverType 모두 동일 응답 구조로 처리 (LoRA `/loras` 와 동일 패턴)
    if (detailed) {
      if (!MODEL_SYNC_SERVER_TYPES.includes(server.serverType)) {
        return res.status(400).json({
          success: false,
          message: `상세 모델 목록은 ${MODEL_SYNC_SERVER_TYPES.join(' / ')} 서버에서만 조회할 수 있습니다.`
        });
      }

      const { search, hasMetadata, baseModel, outputFormat: outputFormatQuery, page = 1, limit = 50 } = req.query;
      // allowedBaseModels: query string 으로 array 또는 single 둘 다 받기.
      let allowedBaseModels = req.query.allowedBaseModels;
      if (typeof allowedBaseModels === 'string') {
        allowedBaseModels = [allowedBaseModels];
      } else if (!Array.isArray(allowedBaseModels)) {
        allowedBaseModels = undefined;
      }

      // 작업판 컨텍스트의 모델 제한 (#198 Phase D, #898, #1086) + outputFormat 자동 유추 (#354).
      // 판이 주어지면 제한은 서버가 판에서 직접 읽는다 — 쿼리의 allowedBaseModels 대신.
      // 파이프라인·대화 패널의 선택기는 그 값을 보내지 않아 거름이 빠져 있었다.
      let whitelist = undefined;
      let outputFormat = outputFormatQuery || undefined;
      let source = undefined;
      let allowedFolders = undefined;
      const wb = context.workboard;
      if (wb) {
        ({ allowedBaseModels, allowedFolders, whitelist, source } = buildWorkboardModelFilters(wb, server.serverType));
        // 명시적 outputFormat 쿼리가 없으면 workboard 의 것으로 자동 적용
        if (!outputFormat && wb.outputFormat) {
          outputFormat = wb.outputFormat;
        }
      } else {
        // 판 없이 폴더만 보낸 경우 (#1172) — 작업판 편집의 기본값 선택기 (관리자). 판이 있으면 판의 저장값이 우선이다
        allowedFolders = foldersFromQuery(req.query.allowedFolders);
      }

      const result = await modelMetadataService.searchServerModels(server._id, {
        search,
        hasMetadata: hasMetadata === 'true' ? true : hasMetadata === 'false' ? false : undefined,
        baseModel,
        allowedBaseModels,
        allowedFolders,
        whitelist,
        outputFormat,
        source,
        serverType: server.serverType,
        page: parseInt(page),
        limit: parseInt(limit)
      });

      // 모델마다 붙은 라이선스 (#1073) — 모델 선택기가 이름 옆에 보인다. 없으면 null (= 라이선스 미등록)
      const licenses = await ModelLicense.find({}).lean();
      result.models = result.models.map((m) => {
        const item = typeof m.toObject === 'function' ? m.toObject() : m;
        return { ...item, license: resolveModelLicense(item.filename, licenses) };
      });

      // 적용한 제한 — 선택기가 칩·빈 목록 안내로 보여 준다 (#1086)
      result.restrictions = {
        folders: allowedFolders || [],
        modelTypes: allowedBaseModels || [],
        whitelist: Array.isArray(whitelist) && whitelist.length > 0,
      };

      return res.json({
        success: true,
        data: result
      });
    }

    // 기본 모드 (backward-compat): ComfyUI 만, filename 배열만 반환
    if (server.serverType !== 'ComfyUI') {
      return res.status(400).json({
        success: false,
        message: '모델 목록은 ComfyUI 서버에서만 조회할 수 있습니다.'
      });
    }

    const forceRefresh = req.query.refresh === 'true';
    let cache = await ServerModelCache.findOne({ serverId: server._id });

    // 캐시가 없거나 forceRefresh 면 ComfyUI 에서 lightweight (filename only) 재조회.
    // 메타데이터 (hash / Civitai) 는 별도 POST /models/sync 로만 채워짐.
    // 두 폴더를 다 읽는다 — 체크포인트만 읽어 덮어쓰면 diffusion 모델(H3 등)이 캐시에서 빠진다 (#1150)
    if (!cache || forceRefresh) {
      const entries = await modelMetadataService.getModelFileEntries(server.serverUrl);
      const updatedModels = modelMetadataService.mergeModelFileEntries(cache ? cache.models : [], entries);

      cache = await ServerModelCache.findOneAndUpdate(
        { serverId: server._id },
        {
          serverId: server._id,
          serverUrl: server.serverUrl,
          models: updatedModels,
          lastFetched: new Date()
        },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
    }

    res.json({
      success: true,
      data: {
        checkpointModels: cache.models.map(m => m.filename),
        lastFetched: cache.lastFetched,
        fromCache: !forceRefresh
      }
    });
  } catch (error) {
    logError(`모델 목록 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: '모델 목록을 불러오는데 실패했습니다.',
      error: error.message
    });
  }
});

// LoRA 목록 조회 (검색 지원)
router.get('/:id/loras', requireAuth, async (req, res) => {
  try {
    // LoRA 직접 목록 접근 제거 — 일반 사용자는 작업판 맥락(권한 + 노출정책)으로만 조회한다. 서버 문서를 읽기 전에 판정한다.
    // 관리자만 관리 화면용으로 작업판 없이 전체 LoRA 를 조회한다.
    const context = await listWorkboardOf(req, '작업판을 통해서만 LoRA 목록을 조회할 수 있습니다.');
    if (context.refusal) {
      return res.status(context.refusal.status).json({ success: false, message: context.refusal.message });
    }

    const server = await Server.findById(req.params.id);

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    // ComfyUI 서버만 지원
    if (server.serverType !== 'ComfyUI') {
      return res.status(400).json({
        success: false,
        message: 'LoRA 목록은 ComfyUI 서버에서만 조회할 수 있습니다.'
      });
    }

    const { search, hasMetadata, baseModel, page = 1, limit = 50 } = req.query;

    // 작업판 컨텍스트의 LoRA 노출 정책 (#198 Phase D)·LoRA 폴더 제한 (#1099) 적용
    let whitelist = undefined;
    let allowedFolders = undefined;
    const wb = context.workboard;
    if (wb) {
      allowedFolders = Array.isArray(wb.allowedLoraFolders) ? [...wb.allowedLoraFolders] : [];
      if (wb.loraExposurePolicy === 'whitelist') {
        whitelist = wb.loraWhitelist || [];
        if (whitelist.length === 0) whitelist = ['__no_loras_in_whitelist__'];
      }
    } else {
      // 작업판 편집의 기본값 선택기(관리자)가 편집 중인 허용 LoRA 폴더로 거른다 (#1172)
      allowedFolders = foldersFromQuery(req.query.allowedFolders);
    }

    const result = await loraMetadataService.searchServerLoras(server._id, {
      search,
      hasMetadata: hasMetadata === 'true' ? true : hasMetadata === 'false' ? false : undefined,
      baseModel,
      allowedFolders,
      whitelist,
      page: parseInt(page),
      limit: parseInt(limit)
    });

    // 적용한 제한 — 선택기가 칩·빈 목록 안내로 보여 준다 (#1099, 모델 목록과 같은 모양)
    result.restrictions = {
      folders: allowedFolders || [],
      whitelist: Array.isArray(whitelist) && whitelist.length > 0,
    };

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    logError(`LoRA 목록 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: 'LoRA 목록을 불러오는데 실패했습니다.',
      error: error.message
    });
  }
});

// Model 동기화 (메타데이터 포함) - 관리자만.
// Phase B: ComfyUI checkpoint. Phase C: OpenAI / OpenAI Compatible / Gemini provider 모델.
// 신규 ServerModelCache 기반. 기존 GET /:id/models 는 구 ModelCache 사용 중 (Phase D 에서 마이그레이션 예정).
router.post('/:id/models/sync', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);
    const { forceRefresh = false } = req.body;

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    if (!MODEL_SYNC_SERVER_TYPES.includes(server.serverType)) {
      return res.status(400).json({
        success: false,
        message: `모델 동기화는 ${MODEL_SYNC_SERVER_TYPES.join(' / ')} 서버에서만 사용할 수 있습니다.`
      });
    }

    modelMetadataService.syncServerModels(server, { forceRefresh })
      .then(() => {
        console.log(`Model sync completed for server ${val(server.name)} (${val(server.serverType)})`);
      })
      .catch((err) => {
        logError(`Model sync failed for server ${val(server.name)}:`, err);
      });

    res.json({
      success: true,
      message: '모델 동기화가 시작되었습니다. 상태는 /models/status 에서 확인하세요.'
    });
  } catch (error) {
    logError(`모델 동기화 시작 오류:`, error);
    res.status(500).json({
      success: false,
      message: '모델 동기화를 시작하는데 실패했습니다.',
      error: error.message
    });
  }
});

// Model 동기화 상태 조회
router.get('/:id/models/status', requireAuth, async (req, res) => {
  try {
    // 서버 문서를 읽기 전에 본다
    if (!await hasOpenableWorkboardOn(req.user, req.params.id)) {
      return res.status(403).json({ success: false, message: NO_BOARD_FOR_STATUS });
    }

    const server = await Server.findById(req.params.id);

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    const status = await modelMetadataService.getSyncStatus(server._id);

    res.json({
      success: true,
      data: syncStatusFor(req.user, status)
    });
  } catch (error) {
    logError(`모델 동기화 상태 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: '동기화 상태를 조회하는데 실패했습니다.',
      error: error.message
    });
  }
});

// Model 캐시 완전 삭제 - 관리자만 (#341)
// 일반 동기화는 existing.hash 를 재사용하지만, 캐시 자체를 비우면 다음 sync 가 hash 부터 재계산.
router.delete('/:id/models/cache', requireAdmin, async (req, res) => {
  try {
    const cache = await ServerModelCache.findOne({ serverId: req.params.id });
    if (!cache) {
      return res.json({ success: true, message: '캐시가 없습니다.' });
    }
    cache.models = [];
    cache.lastFetched = null;
    cache.lastMetadataSync = null;
    cache.progress = { current: 0, total: 0, stage: 'idle' };
    cache.status = 'idle';
    cache.errorMessage = null;
    await cache.save();
    res.json({ success: true, message: '모델 캐시를 비웠습니다.' });
  } catch (error) {
    logError(`모델 캐시 삭제 오류:`, error);
    res.status(500).json({
      success: false,
      message: '모델 캐시 삭제에 실패했습니다.',
      error: error.message
    });
  }
});

// LoRA 동기화 (메타데이터 포함) - 관리자만
router.post('/:id/loras/sync', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);
    const { forceRefresh = false } = req.body;

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    // ComfyUI 서버만 지원
    if (server.serverType !== 'ComfyUI') {
      return res.status(400).json({
        success: false,
        message: 'LoRA 동기화는 ComfyUI 서버에서만 사용할 수 있습니다.'
      });
    }

    // 비동기로 동기화 시작 (응답은 즉시 반환)
    loraMetadataService.syncServerLoras(server._id, server.serverUrl, { forceRefresh })
      .then(() => {
        console.log(`LoRA sync completed for server ${val(server.name)}`);
      })
      .catch((err) => {
        logError(`LoRA sync failed for server ${val(server.name)}:`, err);
      });

    res.json({
      success: true,
      message: 'LoRA 동기화가 시작되었습니다. 상태는 /loras/status에서 확인하세요.'
    });
  } catch (error) {
    logError(`LoRA 동기화 시작 오류:`, error);
    res.status(500).json({
      success: false,
      message: 'LoRA 동기화를 시작하는데 실패했습니다.',
      error: error.message
    });
  }
});

// LoRA 동기화 상태 조회
router.get('/:id/loras/status', requireAuth, async (req, res) => {
  try {
    // 서버 문서를 읽기 전에 본다
    if (!await hasOpenableWorkboardOn(req.user, req.params.id)) {
      return res.status(403).json({ success: false, message: NO_BOARD_FOR_STATUS });
    }

    const server = await Server.findById(req.params.id);

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    const status = await loraMetadataService.getSyncStatus(server._id);

    res.json({
      success: true,
      data: syncStatusFor(req.user, status)
    });
  } catch (error) {
    logError(`LoRA 동기화 상태 조회 오류:`, error);
    res.status(500).json({
      success: false,
      message: '동기화 상태를 조회하는데 실패했습니다.',
      error: error.message
    });
  }
});

// LoRA 캐시 완전 삭제 - 관리자만 (#341)
router.delete('/:id/loras/cache', requireAdmin, async (req, res) => {
  try {
    const cache = await ServerLoraCache.findOne({ serverId: req.params.id });
    if (!cache) {
      return res.json({ success: true, message: '캐시가 없습니다.' });
    }
    cache.loraModels = [];
    cache.lastFetched = null;
    cache.lastCivitaiSync = null;
    cache.progress = { current: 0, total: 0, stage: 'idle' };
    cache.status = 'idle';
    cache.errorMessage = null;
    await cache.save();
    res.json({ success: true, message: 'LoRA 캐시를 비웠습니다.' });
  } catch (error) {
    logError(`LoRA 캐시 삭제 오류:`, error);
    res.status(500).json({
      success: false,
      message: 'LoRA 캐시 삭제에 실패했습니다.',
      error: error.message
    });
  }
});

// LoRA 동기화 상태 강제 reset (#256) — stuck/failed 상태에서 다시 sync 가능하게 만들기
router.post('/:id/loras/sync/reset', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);
    if (!server) {
      return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });
    }
    const cache = await loraMetadataService.resetSyncStatus(server._id);
    res.json({
      success: true,
      data: cache ? { status: cache.status } : { status: 'idle' },
      message: 'LoRA 동기화 상태가 초기화되었습니다.'
    });
  } catch (error) {
    logError(`LoRA 동기화 reset 오류:`, error);
    res.status(500).json({ success: false, message: 'reset 실패', error: error.message });
  }
});

// 모델 동기화 상태 강제 reset (#256)
router.post('/:id/models/sync/reset', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);
    if (!server) {
      return res.status(404).json({ success: false, message: '서버를 찾을 수 없습니다.' });
    }
    const cache = await modelMetadataService.resetSyncStatus(server._id);
    res.json({
      success: true,
      data: cache ? { status: cache.status } : { status: 'idle' },
      message: '모델 동기화 상태가 초기화되었습니다.'
    });
  } catch (error) {
    logError(`모델 동기화 reset 오류:`, error);
    res.status(500).json({ success: false, message: 'reset 실패', error: error.message });
  }
});

// 서버 삭제 시 LoRA 캐시도 함께 삭제
router.delete('/:id', requireAdmin, async (req, res) => {
  try {
    const server = await Server.findById(req.params.id);

    if (!server) {
      return res.status(404).json({
        success: false,
        message: '서버를 찾을 수 없습니다.'
      });
    }

    // 서버를 사용하는 워크보드가 있는지 확인
    const workboardCount = await Workboard.countDocuments({ serverId: server._id });

    if (workboardCount > 0) {
      return res.status(400).json({
        success: false,
        message: `이 서버를 사용하는 워크보드가 ${workboardCount}개 있어 삭제할 수 없습니다.`
      });
    }

    // 캐시 정리
    await ServerLoraCache.deleteOne({ serverId: server._id });
    await ServerModelCache.deleteOne({ serverId: server._id });

    await Server.findByIdAndDelete(req.params.id);

    res.json({
      success: true,
      message: '서버가 성공적으로 삭제되었습니다.'
    });
  } catch (error) {
    logError(`서버 삭제 오류:`, error);
    res.status(500).json({
      success: false,
      message: '서버 삭제에 실패했습니다.'
    });
  }
});

module.exports = router;
