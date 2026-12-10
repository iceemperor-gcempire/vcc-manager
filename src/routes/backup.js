const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { requireAdmin, requireNonApiKeyAuth } = require('../middleware/auth');
const backupService = require('../services/backupService');
const restoreService = require('../services/restoreService');
const { errorMessage, logError } = require('../utils/logError');
const {
  startBackupLock, endBackupLock, isBackupInProgress, getCurrentBackupJobId,
  startRestoreLock, endRestoreLock, isRestoreInProgress, getCurrentRestoreJobId
} = require('../middleware/backupLock');
const { generateBackupSignedUrl } = require('../utils/signedUrl');

const router = express.Router();

// 업로드 설정 - uploads 폴더 하위에 생성
const UPLOAD_BASE = process.env.UPLOAD_PATH || './uploads';
const UPLOAD_DIR = process.env.BACKUP_UPLOAD_PATH || path.join(UPLOAD_BASE, 'backup-temp');

// 디렉토리 생성을 안전하게 처리
const ensureUploadDir = () => {
  try {
    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }
  } catch (err) {
    console.error(`백업 업로드 디렉토리 생성 실패: ${errorMessage(err)}`);
  }
};
ensureUploadDir();

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueName = `restore-${Date.now()}-${Math.round(Math.random() * 1E9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 * 1024 // 10GB
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'application/zip' || path.extname(file.originalname) === '.zip') {
      cb(null, true);
    } else {
      cb(new Error('ZIP 파일만 업로드 가능합니다.'));
    }
  }
});

// Rate limiting (시간당 1회)
const RATE_LIMIT_MS = 60 * 60 * 1000; // 1시간

/**
 * GET /api/admin/backup/lock-status
 * 백업 잠금 상태 조회
 */
router.get('/lock-status', requireAdmin, (req, res) => {
  res.json({
    success: true,
    data: {
      isBackupInProgress: isBackupInProgress(),
      currentBackupJobId: getCurrentBackupJobId(),
      isRestoreInProgress: isRestoreInProgress(),
      currentRestoreJobId: getCurrentRestoreJobId()
    }
  });
});

/**
 * POST /api/admin/backup
 * 백업 생성 시작
 */
router.post('/', requireAdmin, async (req, res) => {
  try {
    // 이미 백업 진행 중인지 확인
    if (isBackupInProgress()) {
      return res.status(409).json({
        success: false,
        message: '이미 백업이 진행 중입니다.',
        backupJobId: getCurrentBackupJobId()
      });
    }

    // 복원 진행 중에는 백업 금지 (상호배타)
    if (isRestoreInProgress()) {
      return res.status(409).json({
        success: false,
        message: '복원이 진행 중입니다. 복원 완료 후 백업을 시작해주세요.',
        restoreJobId: getCurrentRestoreJobId()
      });
    }

    // Rate limit 확인
    const lastBackupTime = await backupService.getLastBackupTime(req.user._id);
    if (lastBackupTime) {
      const timeSince = Date.now() - new Date(lastBackupTime).getTime();
      if (timeSince < RATE_LIMIT_MS) {
        const remainingMinutes = Math.ceil((RATE_LIMIT_MS - timeSince) / 60000);
        return res.status(429).json({
          success: false,
          message: `백업은 시간당 1회만 가능합니다. ${remainingMinutes}분 후에 다시 시도해주세요.`
        });
      }
    }

    // 디스크 여유 사전 점검 (#622) — 부족하면 백업 시작 거부(디스크를 채워 DB 까지 죽는 사고 방지)
    const disk = await backupService.checkDiskSpace();
    if (!disk.ok) {
      const gb = (n) => (n / 1024 / 1024 / 1024).toFixed(2);
      return res.status(507).json({
        success: false,
        message: `디스크 여유 공간이 부족해 백업을 시작할 수 없습니다. 필요 약 ${gb(disk.requiredBytes)}GB, 가용 ${gb(disk.availableBytes)}GB. 공간을 확보한 뒤 다시 시도해주세요.`,
        diskCheck: disk
      });
    }

    // 백업 작업 생성 (DB에만 기록)
    const job = await backupService.initBackupJob(req.user._id);
    const jobId = job._id.toString();

    // 백업 잠금 시작
    startBackupLock(jobId);

    // 즉시 응답 반환
    res.json({
      success: true,
      data: {
        jobId: job._id,
        status: job.status,
        message: '백업이 시작되었습니다. 백업 중에는 데이터 변경이 제한됩니다.'
      }
    });

    // 비동기로 백업 실행
    backupService.executeBackup(job._id)
      .catch((error) => {
        logError(`백업 실행 오류:`, error);
      })
      .finally(() => {
        // 백업 완료/실패 시 잠금 해제
        endBackupLock();
      });

  } catch (error) {
    // 에러 발생 시 잠금 해제
    endBackupLock();
    logError(`백업 생성 오류:`, error);
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * GET /api/admin/backup/status/:id
 * 백업 진행 상태 조회
 */
router.get('/status/:id', requireAdmin, async (req, res) => {
  try {
    const job = await backupService.getBackupStatus(req.params.id);

    if (!job) {
      return res.status(404).json({
        success: false,
        message: '백업 작업을 찾을 수 없습니다.'
      });
    }

    res.json({
      success: true,
      data: job
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * POST /api/admin/backup/:id/signed-url
 * 백업 다운로드용 signed URL 발급. 발급 시점에 admin 인증 / 파일 존재 확인.
 * 큰 백업의 브라우저 메모리 버퍼링 회피 — 클라이언트는 발급된 URL 로 직접 navigate (#241).
 */
router.post('/:id/signed-url', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const { fileName } = await backupService.getBackupFilePath(req.params.id);
    const url = generateBackupSignedUrl(req.params.id);
    const expiresMatch = url.match(/expires=(\d+)/);
    const expiresAt = expiresMatch ? Number(expiresMatch[1]) * 1000 : null;
    res.json({ success: true, data: { url, fileName, expiresAt } });
  } catch (error) {
    res.status(404).json({ success: false, message: error.message });
  }
});

/**
 * GET /api/admin/backup/download/:id
 * 백업 파일 다운로드 (deprecated — signed URL 경로 사용 권장. #241).
 * 큰 백업에서 브라우저 메모리 폭증 문제로 신규 호출자는 사용 금지.
 */
router.get('/download/:id', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const { filePath, fileName } = await backupService.getBackupFilePath(req.params.id);

    res.download(filePath, fileName, (err) => {
      if (err) {
        logError(`다운로드 오류:`, err);
        if (!res.headersSent) {
          res.status(500).json({
            success: false,
            message: '파일 다운로드 중 오류가 발생했습니다.'
          });
        }
      }
    });
  } catch (error) {
    res.status(404).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * GET /api/admin/backup/list
 * 백업 목록 조회
 */
router.get('/list', requireAdmin, async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const result = await backupService.listBackups(
      parseInt(page),
      parseInt(limit)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * DELETE /api/admin/backup/:id
 * 백업 삭제
 */
router.delete('/:id', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    await backupService.deleteBackup(req.params.id);

    res.json({
      success: true,
      message: '백업이 삭제되었습니다.'
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * GET /api/admin/backup/restore/server-files
 * 서버 BACKUP_DIR 에 있는 백업 .zip 목록 (서버사이드 복원용 #634)
 */
router.get('/restore/server-files', requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: { files: backupService.listServerBackupFiles() } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/admin/backup/restore/server-validate
 * 서버에 있는 백업 파일을 파일명으로 검증 (업로드 우회 #634). body: { fileName }
 */
router.post('/restore/server-validate', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    const { fileName } = req.body;
    const resolved = backupService.resolveServerBackupPath(fileName);
    if (!resolved) {
      return res.status(400).json({ success: false, message: '유효한 서버 백업 파일이 아닙니다.' });
    }
    const job = await restoreService.validateBackup(resolved, req.user._id);
    res.json({
      success: true,
      data: {
        jobId: job._id,
        validationResult: job.validationResult,
        backupMetadata: job.backupMetadata
      }
    });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * POST /api/admin/restore/validate
 * 백업 파일 검증 (업로드 방식)
 */
router.post('/restore/validate', requireAdmin, requireNonApiKeyAuth, upload.single('backup'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: '백업 파일이 필요합니다.'
      });
    }

    const job = await restoreService.validateBackup(req.file.path, req.user._id);

    res.json({
      success: true,
      data: {
        jobId: job._id,
        validationResult: job.validationResult,
        backupMetadata: job.backupMetadata
      }
    });
  } catch (error) {
    // 업로드된 파일 삭제
    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * POST /api/admin/restore
 * 복구 실행
 */
router.post('/restore', requireAdmin, requireNonApiKeyAuth, async (req, res) => {
  try {
    // 백업 진행 중 복원 금지 — blockDuringBackup allowlist 와 무관하게 핸들러에서도 가드 (#529)
    if (isBackupInProgress()) {
      return res.status(409).json({
        success: false,
        message: '백업이 진행 중입니다. 백업 완료 후 복원을 시작해주세요.'
      });
    }

    // 이미 복원 진행 중인지 확인 (중복 실행 방지 #589)
    if (isRestoreInProgress()) {
      return res.status(409).json({
        success: false,
        message: '이미 복원이 진행 중입니다.',
        restoreJobId: getCurrentRestoreJobId()
      });
    }

    const { jobId, options = {} } = req.body;

    if (!jobId) {
      return res.status(400).json({
        success: false,
        message: 'jobId가 필요합니다.'
      });
    }

    // 검증된 작업인지 확인
    const validationJob = await restoreService.getRestoreStatus(jobId);
    if (!validationJob || !validationJob.validationResult?.isValid) {
      return res.status(400).json({
        success: false,
        message: '검증되지 않은 백업 파일입니다. 먼저 검증을 수행해주세요.'
      });
    }

    // 서버 측에서 저장된 임시 파일 경로 사용 (클라이언트 입력 신뢰 제거)
    const filePath = validationJob.tempFilePath;
    if (!filePath) {
      return res.status(400).json({
        success: false,
        message: '임시 파일 경로를 찾을 수 없습니다. 다시 검증을 수행해주세요.'
      });
    }

    // 경로 검증: 업로드 임시 디렉토리(backup-temp) 또는 서버 백업 디렉토리(BACKUP_DIR #634) 하위만 허용
    const resolvedPath = path.resolve(filePath);
    const resolvedUploadDir = path.resolve(UPLOAD_DIR);
    const inUploadTemp = resolvedPath.startsWith(resolvedUploadDir + path.sep) || resolvedPath === resolvedUploadDir;
    const isServerBackup = backupService.isInBackupDir(resolvedPath);
    if (!inUploadTemp && !isServerBackup) {
      return res.status(403).json({
        success: false,
        message: 'Access denied'
      });
    }

    // 서버 백업 파일(BACKUP_DIR)은 복원 후에도 보존, 업로드 임시파일만 삭제
    const cleanupTempFile = () => {
      if (!isServerBackup && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    };

    // 복원 잠금 시작 — 복원 중 동시 쓰기 차단 (#589)
    startRestoreLock(jobId);

    // 복구 실행 (비동기로 시작하고 바로 응답)
    restoreService.executeRestore(jobId, filePath, options)
      .then(cleanupTempFile)
      .catch((err) => {
        logError(`복구 실행 오류:`, err);
        cleanupTempFile();
      })
      .finally(() => {
        // 복원 완료/실패 시 잠금 해제
        endRestoreLock();
      });

    res.json({
      success: true,
      data: {
        jobId,
        message: '복구가 시작되었습니다.'
      }
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * GET /api/admin/restore/status/:id
 * 복구 진행 상태 조회
 */
router.get('/restore/status/:id', requireAdmin, async (req, res) => {
  try {
    const job = await restoreService.getRestoreStatus(req.params.id);

    if (!job) {
      return res.status(404).json({
        success: false,
        message: '복구 작업을 찾을 수 없습니다.'
      });
    }

    res.json({
      success: true,
      data: job
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

/**
 * GET /api/admin/restore/list
 * 복구 목록 조회
 */
router.get('/restore/list', requireAdmin, async (req, res) => {
  try {
    const { page = 1, limit = 10 } = req.query;
    const result = await restoreService.listRestores(
      parseInt(page),
      parseInt(limit)
    );

    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message
    });
  }
});

module.exports = router;
