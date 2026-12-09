// 비동기 처리기 · 미들웨어의 실패를 오류 처리기로 넘기는 장치 (#1429) — 라우트를 읽기 전에 건다
require('./utils/asyncHandlerErrors').install();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const morgan = require('morgan');
const { accessLogFormat } = require('./utils/accessLog');
const passport = require('passport');
const dotenv = require('dotenv');

const connectDB = require('./config/database');
const { startupSecretProblems, STARTUP_SECRET_HELP } = require('./config/startupSecrets');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const workboardRoutes = require('./routes/workboards');
const imageRoutes = require('./routes/images');
const jobRoutes = require('./routes/jobs');
const conversationRoutes = require('./routes/conversations');
const chatRoutes = require('./routes/chat');
const textRoutes = require('./routes/texts');
const pipelineRoutes = require('./routes/pipelines');
const pipelineRunRoutes = require('./routes/pipelineRuns');
const { initPipelineRunQueue, closePipelineRunQueue } = require('./services/pipelineRunService');
const adminRoutes = require('./routes/admin');
const serverRoutes = require('./routes/servers');
const promptDataRoutes = require('./routes/promptData');
const tagRoutes = require('./routes/tags');
const projectRoutes = require('./routes/projects');
const backupRoutes = require('./routes/backup');
const updatelogRoutes = require('./routes/updatelog');
const apiKeyRoutes = require('./routes/apikeys');
const filesRoutes = require('./routes/files');
const groupRoutes = require('./routes/groups');
const promptGuideRoutes = require('./routes/promptGuides');
const modelLicenseRoutes = require('./routes/modelLicenses');
const dashboardRoutes = require('./routes/dashboard');
const historyRoutes = require('./routes/history');
const sequenceRoutes = require('./routes/sequences');
const sequenceDocRoutes = require('./routes/sequenceDocs');
const sequenceRunRoutes = require('./routes/sequenceRuns');
const errorHandler = require('./middleware/errorHandler');
const { enforceApiKeyScope } = require('./middleware/auth');
const { rejectAuthorizationHeader, requireBrowserHeader, requireSameSession, authenticateApi, warnSchemeMismatch } = require('./middleware/apiAuth');
const { blockDuringBackup } = require('./middleware/backupLock');
const { signedResponses } = require('./utils/mediaAddress');
const { initializeQueues, closeQueues, getQueueStats } = require('./services/queueService');
const migrateMediaOrderIndex = require('./migrations/migrateMediaOrderIndex');
const migrateServerTypeToOpenAI = require('./migrations/migrateServerTypeToOpenAI');
const dropBackupJobTTL = require('./migrations/dropBackupJobTTL');
const dropWorkboardApiFormat = require('./migrations/dropWorkboardApiFormat');
const dropLegacyModelCacheCollection = require('./migrations/dropLegacyModelCacheCollection');
const cleanupStuckSyncs = require('./migrations/cleanupStuckSyncs');
const cleanupStuckBackupRestoreJobs = require('./migrations/cleanupStuckBackupRestoreJobs');
const cleanupOrphanBackupFiles = require('./migrations/cleanupOrphanBackupFiles');
const initializeDefaultGroup = require('./migrations/initializeDefaultGroup');
const assignDefaultGroupToWorkboards = require('./migrations/assignDefaultGroupToWorkboards');
const repairDanglingGroupRefs = require('./migrations/repairDanglingGroupRefs');
const backfillCustomFieldRoles = require('./migrations/backfillCustomFieldRoles');
const dropBaseInputFieldsSchema = require('./migrations/dropBaseInputFieldsSchema');
const relocateCivitaiApiKey = require('./migrations/relocateCivitaiApiKey');
const encryptExistingSecrets = require('./migrations/encryptExistingSecrets');
const ensureWorldviewTag = require('./migrations/ensureWorldviewTag');
const backfillConversationTags = require('./migrations/backfillConversationTags');
const alignTagColorsV2 = require('./migrations/alignTagColorsV2');
const backfillVideoThumbnails = require('./migrations/backfillVideoThumbnails');
const verifyExistingAdmins = require('./migrations/verifyExistingAdmins');
const { errorMessage, logError, val } = require('./utils/logError');

dotenv.config();
require('./utils/outboundGuard'); // 인증 값을 실은 외부 요청은 리다이렉트를 따르지 않는다 (#1412)

const app = express();
const PORT = process.env.PORT || 3000;
let httpServer = null; // 종료 처리에서 close 하기 위해 모듈 스코프 유지 (#523)

// Trust proxy for rate limiting (behind nginx/docker)
app.set('trust proxy', 1);

// Database and queue initialization will be done in startServer function

// Security middleware
app.use(helmet());
app.use(compression());
// 접근 로그 — 'combined' 와 같은 줄이되 주소의 쿼리 값 · 토큰은 가린다 (재설정 토큰 · 다운로드 서명이 로그에 남지 않게, #1402)
app.use(morgan(accessLogFormat(morgan)));

// CORS configuration
// 다른 출처의 화면에는 쿠키를 실은 요청을 허용하지 않는다 (#1417) — credentials 를 켜지 않는다.
// 화면과 API 는 같은 주소 아래에 둔다 (nginx 가 /api 를 넘긴다).
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3001'
}));

// 로그인 토큰을 헤더로 받지 않고, 키 없이 온 쓰기 요청은 화면이 붙이는 헤더가 있어야 한다 (#1417).
// 본문을 읽기 전에 건다 — 받지 않을 요청의 본문을 풀지 않는다
app.use('/api', warnSchemeMismatch, rejectAuthorizationHeader, requireBrowserHeader);

// Body parsing middleware
// 파일 업로드가 아닌 요청의 본문 상한 (#1409) — 이미지 · 영상은 본문이 아니라 파일 업로드(multer)로 받는다
const BODY_LIMIT = '5mb';
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: true, limit: BODY_LIMIT }));

// API GET 응답에 Cache-Control 명시 — 브라우저 heuristic 캐싱으로 인한 stale 응답 방지
// (예: admin 모델 sync 후 picker 가 같은 URL 캐시를 재사용해 이전 목록을 보이는 문제)
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
  }
  next();
});

// Passport configuration
require('./config/passport');
app.use(passport.initialize());

// 누구의 요청인지 — API 키 또는 브라우저의 로그인 쿠키 (middleware/apiAuth)
app.use('/api', authenticateApi);
// 쿠키로 온 요청은 화면이 아는 그 로그인으로 온 것이어야 한다 — 다른 탭에서 로그인이 바뀌었으면 받지 않는다
app.use('/api', requireSameSession);

// MCP 키는 MCP 도구가 쓰는 요청만 (#995) — 인증 뒤, 라우트 앞
app.use('/api', enforceApiKeyScope);

// 백업 진행 중 데이터 변경 차단 미들웨어
app.use('/api', blockDuringBackup);

// 미디어 주소의 서명 (#1419) — 응답 본문을 글로 바꾸는 동안, 미디어 문서의 주소 칸에만 붙는다 (utils/mediaAddress.js).
// 응답에 실리는 그 밖의 글은 받은 그대로 나간다. 라우트들보다 먼저 건다 (mediaAddressGuard.test.js)
app.use('/api', signedResponses);

// Signed URL file serving (no JWT/API Key — signature is the auth)
app.use('/api/files', filesRoutes);

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/workboards', workboardRoutes);
app.use('/api/images', imageRoutes);
app.use('/api/jobs', jobRoutes);
app.use('/api/conversations', conversationRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/texts', textRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/servers', serverRoutes);
app.use('/api/prompt-data', promptDataRoutes);
app.use('/api/tags', tagRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/projects/:projectId/pipelines', pipelineRoutes);
app.use('/api/projects/:projectId/pipeline-runs', pipelineRunRoutes);
app.use('/api/admin/backup', backupRoutes);
app.use('/api/updatelog', updatelogRoutes);
app.use('/api/apikeys', apiKeyRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/prompt-guides', promptGuideRoutes);
app.use('/api/model-licenses', modelLicenseRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/sequences', sequenceRoutes);
app.use('/api/sequence-docs', sequenceDocRoutes);
app.use('/api/sequence-runs', sequenceRunRoutes);

// Health check endpoint
// version: sync-workboards CLI (#886) 가 export 의 appVersion 과 대조하는 데 쓴다
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'OK', version: require('../package.json').version, timestamp: new Date().toISOString() });
});

// Error handling middleware
app.use(errorHandler);

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ message: 'Route not found' });
});

// 종료 처리 (#523) — 잡이 매우 길 수 있어 active 잡 완료는 기다리지 않는다 (빠른 종료).
// 대신 중단되는 잡 수를 경고로 남기고, 신규 수락 중단 + 연결 정리만 짧은 시간 내 수행.
const SHUTDOWN_TIMEOUT_MS = 5000;
let shuttingDown = false;

const shutdown = async (signal) => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${val(signal)} received. Shutting down...`);

  // 경고: 진행/대기 중 잡 표시 (재기동 후 Bull stalled 재시도로 이어질 수 있음)
  try {
    const stats = await getQueueStats();
    if (stats.active > 0 || stats.waiting > 0) {
      console.warn(`⚠️ 종료로 중단되는 잡 — 진행 중 ${val(stats.active)}건 / 대기 ${val(stats.waiting)}건`);
    }
  } catch (e) {
    console.warn(`큐 상태 조회 실패 (무시): ${errorMessage(e)}`);
  }

  // 정리가 늦으면 강제 종료 (빠른 종료 우선)
  const forceExit = setTimeout(() => {
    console.warn(`정리 ${val(SHUTDOWN_TIMEOUT_MS)}ms 초과 — 강제 종료`);
    process.exit(0);
  }, SHUTDOWN_TIMEOUT_MS);

  try {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
      console.log('🛑 HTTP server closed');
    }
    await Promise.allSettled([closeQueues(), closePipelineRunQueue()]);
    await require('mongoose').disconnect();
    console.log('🛑 MongoDB disconnected');
  } catch (e) {
    console.error(`Shutdown cleanup error: ${errorMessage(e)}`);
  }

  clearTimeout(forceExit);
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Handle uncaught exceptions
process.on('uncaughtException', (err) => {
  logError(`Uncaught Exception:`, err);
  process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  logError('Unhandled Rejection:', reason);
  process.exit(1);
});

// Start server with error handling
const startServer = async () => {
  try {
    console.log('Starting VCC Manager Backend...');

    // 비밀 값이 없거나 예시 값 그대로면 켜지 않는다 (#1409) — DB 에 붙기 전에 본다
    const secretProblems = startupSecretProblems();
    if (secretProblems.length > 0) {
      for (const problem of secretProblems) console.error(`❌ 서버를 시작하지 않습니다: ${val(problem)}`);
      for (const line of STARTUP_SECRET_HELP) console.error(`   ${val(line)}`);
      process.exit(1);
    }

    // Connect to MongoDB first
    console.log('Connecting to MongoDB...');
    await connectDB();
    
    // Run migrations
    console.log('Running migrations...');
    await migrateMediaOrderIndex();
    await migrateServerTypeToOpenAI();
    await dropBackupJobTTL();
    await dropWorkboardApiFormat();
    await dropLegacyModelCacheCollection();
    await cleanupStuckSyncs();
    await cleanupStuckBackupRestoreJobs();
    await cleanupOrphanBackupFiles();
    await verifyExistingAdmins(); // #1413 — 로그인을 받기 전에 끝나야 한다
    await verifyExistingAdmins.demoteUnlistedAdmins(); // #1454 — 지정 목록에 없는 계정의 관리자 표시를 끈다. 요청을 받기 전에 끝나야 한다
    await verifyExistingAdmins.ensureTokenVersion();
    await initializeDefaultGroup();
    await assignDefaultGroupToWorkboards();
    await repairDanglingGroupRefs();
    await backfillCustomFieldRoles();
    await dropBaseInputFieldsSchema();
    await relocateCivitaiApiKey();
    await encryptExistingSecrets();
    await ensureWorldviewTag();
    await backfillConversationTags();
    await alignTagColorsV2();
    await backfillVideoThumbnails(); // #672 기존 동영상 썸네일 백필 (best-effort)
    // 히스토리가 지금 판까지 만들어져 있는지 본다 (#1348) — 대기열을 붙이기 전에. 처음이거나 규칙이 바뀌었을 때만
    // 원본에서 맞춘다 (기존 기록의 이전). 평소에는 건너뛴다. 실패해도 서버는 뜬다
    try {
      await require('./services/historyService').ensureBuilt();
    } catch (historyError) {
      console.error(`시작 시 히스토리 맞추기 실패: ${errorMessage(historyError)}`);
    }

    // Initialize job queues after database connection
    console.log('Initializing job queues...');
    await initializeQueues();
    await initPipelineRunQueue();
    
    // Start HTTP server
    httpServer = app.listen(PORT, () => {
      console.log(`✅ Server is running on port ${val(PORT)}`);
      console.log(`🌍 Environment: ${val(process.env.NODE_ENV || 'development')}`);
      console.log(`🏥 Health check: http://localhost:${val(PORT)}/health`);
      console.log('🚀 VCC Manager Backend started successfully!');
    });

    // Handle server errors
    httpServer.on('error', (err) => {
      logError(`Server error:`, err);
      process.exit(1);
    });

  } catch (err) {
    logError(`Failed to start server:`, err);
    process.exit(1);
  }
};

// Start the server
startServer();

module.exports = app;
