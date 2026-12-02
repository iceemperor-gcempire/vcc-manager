const express = require('express');
const { requireAdmin, requireNonApiKeyAuth } = require('../middleware/auth');
const User = require('../models/User');
const Workboard = require('../models/Workboard');
const ImageGenerationJob = require('../models/ImageGenerationJob');
const SystemSettings = require('../models/SystemSettings');
const integrityService = require('../services/integrityService');
const ApiKey = require('../models/ApiKey');
const { escapeRegex } = require('../utils/escapeRegex');
const { deleteUserAndContent } = require('../services/userDeletionService');
const { GENERATED_MEDIA_MODELS_BY_TYPE } = require('../models/mediaModels');
const { logError } = require('../utils/logError');
const router = express.Router();

router.get('/users', requireAdmin, async (req, res) => {
  try {
    const { page = 1, limit = 10, search = '', approvalStatus = '' } = req.query;
    const skip = (page - 1) * limit;
    
    const filter = {};
    
    if (search) {
      filter.$or = [
        { email: { $regex: escapeRegex(search), $options: 'i' } },
        { nickname: { $regex: escapeRegex(search), $options: 'i' } }
      ];
    }
    
    if (approvalStatus) {
      filter.approvalStatus = approvalStatus;
    }
    
    // 비밀번호 해시 · 재설정 토큰 해시는 관리자에게도 내보내지 않는다 (#1402)
    const users = await User.find(filter)
      .select(User.SAFE_SELECT)
      .populate('approvedBy', 'nickname email')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));
    
    const total = await User.countDocuments(filter);
    
    res.json({
      users,
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 사용자 승인
router.post('/users/:id/approve', requireAdmin, async (req, res) => {
  try {
    const userId = req.params.id;
    
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    if (user.approvalStatus === 'approved') {
      return res.status(400).json({ message: 'User is already approved' });
    }
    
    await user.approve(req.user._id);
    await user.populate('approvedBy', 'nickname email');
    
    res.json({ 
      message: 'User approved successfully',
      user: {
        _id: user._id,
        email: user.email,
        nickname: user.nickname,
        approvalStatus: user.approvalStatus,
        approvedBy: user.approvedBy,
        approvedAt: user.approvedAt
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 사용자 승인 거절
router.post('/users/:id/reject', requireAdmin, async (req, res) => {
  try {
    const userId = req.params.id;
    
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    if (user.approvalStatus === 'rejected') {
      return res.status(400).json({ message: 'User is already rejected' });
    }
    
    await user.reject(req.user._id);
    // 거절했다가 다시 승인해도 그 전에 발급한 로그인 토큰이 살아나지 않게 끊는다 (#1413)
    await User.revokeAllSessions(user._id);
    await user.populate('approvedBy', 'nickname email');
    
    res.json({ 
      message: 'User access denied',
      user: {
        _id: user._id,
        email: user.email,
        nickname: user.nickname,
        approvalStatus: user.approvalStatus,
        approvedBy: user.approvedBy,
        approvedAt: user.approvedAt
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.delete('/users/:id', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const userId = req.params.id;
    
    if (userId === req.user._id.toString()) {
      return res.status(400).json({ message: 'Cannot delete your own account' });
    }
    
    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }
    
    // 개인 콘텐츠 cascade 삭제 — 단일 헬퍼로 통합 (영상/대화/텍스트 등 누락 방지, #660)
    await deleteUserAndContent(userId);

    res.json({ message: 'User deleted successfully' });
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
});

router.get('/stats', requireAdmin, async (req, res) => {
  try {
    const [
      userStats,
      jobStats,
      workboardStats,
      mediaStats
    ] = await Promise.all([
      User.aggregate([
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: ['$isActive', 1, 0] } },
            admins: { $sum: { $cond: ['$isAdmin', 1, 0] } },
            pending: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'pending'] }, 1, 0] } },
            approved: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'approved'] }, 1, 0] } },
            rejected: { $sum: { $cond: [{ $eq: ['$approvalStatus', 'rejected'] }, 1, 0] } }
          }
        }
      ]),
      ImageGenerationJob.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        }
      ]),
      Workboard.aggregate([
        {
          $group: {
            _id: null,
            total: { $sum: 1 },
            active: { $sum: { $cond: ['$isActive', 1, 0] } }
          }
        }
      ]),
      // 생성물 통계는 세 축을 모두 센다 (#807). 예전에는 GeneratedImage 만 세어
      // 영상·음악을 주로 만드는 인스턴스에서는 통계가 거의 비어 보였다.
      Promise.all(
        Object.entries(GENERATED_MEDIA_MODELS_BY_TYPE).map(async ([type, Model]) => {
          const [row] = await Model.aggregate([
            { $group: { _id: null, total: { $sum: 1 }, totalSize: { $sum: '$size' } } }
          ]);
          return [type, row ? { total: row.total, totalSize: row.totalSize || 0 } : { total: 0, totalSize: 0 }];
        })
      )
    ]);

    const mediaByType = Object.fromEntries(mediaStats);
    const mediaTotals = Object.values(mediaByType).reduce(
      (acc, m) => ({ total: acc.total + m.total, totalSize: acc.totalSize + m.totalSize }),
      { total: 0, totalSize: 0 }
    );

    const stats = {
      users: userStats[0] || { total: 0, active: 0, admins: 0, pending: 0, approved: 0, rejected: 0 },
      workboards: workboardStats[0] || { total: 0, active: 0 },
      jobs: {
        total: jobStats.reduce((sum, stat) => sum + stat.count, 0),
        pending: jobStats.find(s => s._id === 'pending')?.count || 0,
        processing: jobStats.find(s => s._id === 'processing')?.count || 0,
        completed: jobStats.find(s => s._id === 'completed')?.count || 0,
        failed: jobStats.find(s => s._id === 'failed')?.count || 0
      },
      // `images` 는 예전 이름 — 이미지만 담던 시절의 소비처 호환을 위해 남긴다 (#807).
      // 새 코드는 `media` 를 쓴다.
      images: mediaByType.image,
      media: { ...mediaTotals, byType: mediaByType }
    };
    
    res.json(stats);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

router.get('/jobs', requireAdmin, async (req, res) => {
  try {
    const { page = 1, limit = 10, status = '', userId = '' } = req.query;
    const skip = (page - 1) * limit;

    const filter = {};
    if (status) filter.status = status;
    if (userId) filter.userId = userId;

    const jobs = await ImageGenerationJob.find(filter)
      .populate('userId', 'email nickname')
      .populate('workboardId', 'name')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    const total = await ImageGenerationJob.countDocuments(filter);

    res.json({
      jobs,
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// 응답 페이로드 빌더 — legacy nsfwLoraFilter 와 신규 nsfwModelFilter 둘 다 노출 (#339)
function buildLoraSettingsResponse(settings) {
  // nsfwModelFilter 우선, 없으면 legacy nsfwLoraFilter fallback
  const nsfwModelFilter = settings.lora.nsfwModelFilter ?? settings.lora.nsfwLoraFilter ?? true;
  return {
    nsfwFilter: settings.lora.nsfwFilter,
    nsfwModelFilter,
    nsfwLoraFilter: nsfwModelFilter,  // legacy alias
    hasCivitaiApiKey: !!settings.lora.civitaiApiKey
  };
}

// LoRA 설정 조회
router.get('/settings/lora', requireAdmin, async (req, res) => {
  try {
    const settings = await SystemSettings.getGlobal();
    res.json({ success: true, data: buildLoraSettingsResponse(settings) });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// LoRA 설정 업데이트
router.put('/settings/lora', requireAdmin, async (req, res) => {
  try {
    const { nsfwFilter, nsfwModelFilter, nsfwLoraFilter, civitaiApiKey } = req.body;

    const updates = {};
    if (nsfwFilter !== undefined) {
      updates.nsfwFilter = nsfwFilter;
    }
    // nsfwModelFilter 우선 사용. legacy nsfwLoraFilter 도 호환 처리 (#339)
    if (nsfwModelFilter !== undefined) {
      updates.nsfwModelFilter = nsfwModelFilter;
    } else if (nsfwLoraFilter !== undefined) {
      updates.nsfwModelFilter = nsfwLoraFilter;
    }
    if (civitaiApiKey !== undefined) {
      updates.civitaiApiKey = civitaiApiKey;
    }

    const settings = await SystemSettings.updateLoraSettings(updates);

    res.json({
      success: true,
      message: 'Settings updated successfully',
      data: buildLoraSettingsResponse(settings)
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

// ── 데이터 정합성 (#662 P2) ────────────────────────────────────

// 진단 리포트 (읽기전용). ?files=true 면 파일↔DB 정합성 포함 (파일 수에 따라 느릴 수 있음)
router.get('/integrity', requireAdmin, async (req, res) => {
  try {
    const includeFiles = req.query.files === 'true';
    const [owners, danglingJobRefs, danglingGroupRefs] = await Promise.all([
      integrityService.checkOwnerOrphans(),
      integrityService.checkDanglingJobRefs(),
      integrityService.checkDanglingGroupRefs(),
    ]);
    const files = includeFiles ? await integrityService.checkFileIntegrity() : null;
    res.json({
      success: true,
      data: { owners, danglingJobRefs, danglingGroupRefs, files, checkedAt: new Date() }
    });
  } catch (error) {
    logError(`Integrity check error:`, error);
    res.status(500).json({ success: false, message: '정합성 점검에 실패했습니다.' });
  }
});

// 소유자 orphan 정제 — body.apply === true 일 때만 실제 삭제 (기본 dry-run).
// 구조 리소스/끊긴 jobId 는 대상 아님 (리포트 전용 정책 — services/integrityService 참고)
router.post('/integrity/cleanup-owner-orphans', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const apply = req.body?.apply === true;
    const result = await integrityService.cleanupOwnerOrphans({ apply });
    res.json({ success: true, data: result });
  } catch (error) {
    logError(`Integrity cleanup error:`, error);
    res.status(500).json({ success: false, message: 'orphan 정제에 실패했습니다.' });
  }
});

// 고아 파일 회수 — body.apply === true 일 때만 실제 삭제 (기본 dry-run).
// 삭제 경로 수정(#806)은 앞으로를 막을 뿐이라, 이미 쌓인 파일은 여기서만 회수된다.
// 생성 중인 파일을 지우지 않도록 minAgeMs(기본 1시간)보다 젊은 파일은 제외한다.
router.post('/integrity/cleanup-orphan-files', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const apply = req.body?.apply === true;
    const result = await integrityService.cleanupOrphanFiles({ apply });
    res.json({ success: true, data: result });
  } catch (error) {
    logError(`Orphan file cleanup error:`, error);
    res.status(500).json({ success: false, message: '고아 파일 정제에 실패했습니다.' });
  }
});

// 작업 히스토리 다시 맞추기 (#1348) — 히스토리 기록을 원본(작업 · 대화 · 실행)에 맞춘다: 빠진 기록을 만들고,
// 원본 없는 기록을 지운다. 원본은 건드리지 않고 몇 번 돌려도 같다. 서버는 켤 때마다 전체를 훑지 않으므로,
// 드물게 빠진 기록이 있을 때 여기서 수동으로 돌린다. 기록이 많으면 수십 초 걸린다
router.post('/integrity/rebuild-history', requireAdmin, async (req, res) => {
  try {
    // 있는 기록도 원본대로 다시 쓴다 — 검색용 글이 어긋난 기록까지 고친다
    const { results, complete } = await require('../services/historyService').rebuild({ full: true });
    res.json({ success: true, data: { results, complete } });
  } catch (error) {
    if (error.status === 409) return res.status(409).json({ success: false, message: error.message });
    logError(`History rebuild error:`, error);
    res.status(500).json({ success: false, message: '히스토리를 다시 맞추지 못했습니다.' });
  }
});

module.exports = router;