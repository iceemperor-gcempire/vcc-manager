const jwt = require('jsonwebtoken');
const RevokedToken = require('../models/RevokedToken');
const crypto = require('crypto');
const { isMcpKeyAllowed, isMcpRouteWithBadId } = require('../constants/apiKeyScopes');
const rateLimit = require('express-rate-limit');
const User = require('../models/User');
const ApiKey = require('../models/ApiKey');
const { logError } = require('../utils/logError');
const { readSessionCookie } = require('./sessionCookie');

// 로그인 토큰의 대상 이름 — 쿠키로 옮기기 전(#1417)에 발급한 토큰('vcc-users')은 받지 않는다
const LOGIN_AUDIENCE = 'vcc-session';

const requireAuth = (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  
  const user = req.user;
  if (!user || !user.isActive) {
    return res.status(401).json({ message: 'User account is inactive' });
  }
  
  if (user.approvalStatus !== 'approved') {
    if (user.approvalStatus === 'pending') {
      return res.status(403).json({ 
        message: 'Account pending approval',
        approvalStatus: 'pending'
      });
    } else if (user.approvalStatus === 'rejected') {
      return res.status(403).json({ 
        message: 'Account access denied',
        approvalStatus: 'rejected'
      });
    }
  }
  
  return next();
};

const requireAdmin = async (req, res, next) => {
  if (!req.user) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  
  const user = req.user;
  if (!user || !user.isAdmin) {
    return res.status(403).json({ message: 'Admin access required' });
  }
  
  return next();
};

const optionalAuth = (req, res, next) => {
  next();
};

// #198: 작업판 단위 접근 권한 평가.
//
// 정책:
// - admin (isAdmin: true) → 모든 작업판 implicit all-access. bypass.
// - 일반 사용자 → workboard.allowedGroupIds ∩ user.groupIds ≠ ∅ 이어야 통과 (UNION 규칙).
// - 작업판 미발견 시 404.

/**
 * 사용자가 특정 작업판에 접근 가능한지 검사.
 * @param {Object} user — req.user (User document)
 * @param {Object} workboard — Workboard document
 * @returns {boolean}
 */
function userHasWorkboardAccess(user, workboard) {
  if (!user || !workboard) return false;
  if (user.isAdmin) return true;
  const allowed = (workboard.allowedGroupIds || []).map(String);
  const mine = (user.groupIds || []).map(String);
  return mine.some((g) => allowed.includes(g));
}

/**
 * 사용자가 접근 가능한 작업판들을 추리는 Mongoose 쿼리 조건.
 * admin 은 빈 객체 (모든 작업판) 반환. 일반 사용자는 allowedGroupIds 가
 * user.groupIds 와 교집합이 있는 것만.
 * @param {Object} user — req.user
 * @returns {Object} mongo filter
 */
function buildWorkboardAccessFilter(user) {
  if (!user) return { _id: null };  // 차단
  if (user.isAdmin) return {};
  const groupIds = (user.groupIds || []).map((g) => g);
  if (groupIds.length === 0) return { _id: null };  // 어느 그룹에도 안 속함 → 차단
  return { allowedGroupIds: { $in: groupIds } };
}

// #952: 작업 절차 접근 — 작업판과 같은 축 (allowedGroupIds ∩ user.groupIds, 비어 있으면 admin 전용).
// 비활성 작업 절차는 admin 만 본다.
// ⚠️ 작업 절차 접근이 단계 작업판 접근을 열지 않는다 — 작업판은 userHasWorkboardAccess 가 따로 판정한다 (#802).

/**
 * @param {Object} user — req.user
 * @param {Object} sequence — Sequence document (allowedGroupIds 미populate)
 * @returns {boolean}
 */
function userHasSequenceAccess(user, sequence) {
  if (!user || !sequence) return false;
  if (user.isAdmin) return true;
  if (sequence.isActive === false) return false;
  const allowed = (sequence.allowedGroupIds || []).map(String);
  const mine = (user.groupIds || []).map(String);
  return mine.some((g) => allowed.includes(g));
}

/**
 * 사용자가 볼 수 있는 작업 절차의 Mongoose 조건. admin 은 빈 객체(비활성 포함 전부).
 * @param {Object} user — req.user
 * @returns {Object} mongo filter
 */
function buildSequenceAccessFilter(user) {
  if (!user) return { _id: null };
  if (user.isAdmin) return {};
  const groupIds = user.groupIds || [];
  if (groupIds.length === 0) return { _id: null };
  return { isActive: true, allowedGroupIds: { $in: groupIds } };
}

/**
 * Express 미들웨어 — req.params.id 로 식별된 작업판에 대해 사용자 권한 검사.
 * 통과 시 req.workboard 에 작업판을 attach.
 * (라우트 내부에서 다시 findById 호출할 필요 없도록 캐시)
 */
const requireWorkboardAccess = async (req, res, next) => {
  try {
    const Workboard = require('../models/Workboard');
    const workboard = await Workboard.findById(req.params.id)
      .populate('createdBy', 'nickname email')
      .populate('serverId', 'name serverType serverUrl isActive');
    if (!workboard) {
      return res.status(404).json({ message: 'Workboard not found' });
    }
    if (!userHasWorkboardAccess(req.user, workboard)) {
      return res.status(403).json({ message: '이 작업판에 접근할 권한이 없습니다.' });
    }
    req.workboard = workboard;
    return next();
  } catch (error) {
    logError(`requireWorkboardAccess error:`, error);
    return res.status(500).json({ message: error.message });
  }
};

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5, // limit each IP to 5 requests per windowMs
  message: {
    message: 'Too many authentication attempts, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// signup rate limit — 기본 1시간당 3회. env SIGNUP_RATE_LIMIT_MAX 로 dev / e2e 환경 완화 가능 (#359).
const signupRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: parseInt(process.env.SIGNUP_RATE_LIMIT_MAX, 10) || 3,
  message: {
    message: 'Too many signup attempts, please try again later.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * 로그인의 번호 — 화면이 "내가 아는 그 로그인"을 가리키는 데 쓴다 (middleware/apiAuth 의 requireSameSession).
 * 토큰의 고유 번호를 한 방향으로 바꾼 것이라, 이 값으로는 로그인할 수 없고 거절 목록의 번호도 알 수 없다.
 */
const sessionIdOf = (jti) => crypto.createHash('sha256').update(`vcc-session:${jti}`).digest('hex').slice(0, 32);

const generateJWT = (user) => {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET environment variable is required');
  }
  
  return jwt.sign(
    { 
      id: user._id, 
      email: user.email,
      isAdmin: user.isAdmin,
      authProvider: user.authProvider,
      // 계정의 세대(비밀번호 변경 등으로 전부 끊을 때 오른다)와 복원 세대 — 계정의 값과 다르면 받지 않는다
      tv: Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0,
      se: typeof user.sessionEpoch === 'string' ? user.sessionEpoch : '',
      // 이 토큰의 고유 번호 — 로그아웃하면 이 번호만 끊는다
      jti: crypto.randomUUID()
    },
    process.env.JWT_SECRET,
    { 
      expiresIn: process.env.JWT_EXPIRES_IN || '7d',
      issuer: 'vcc-manager',
      audience: LOGIN_AUDIENCE
    }
  );
};

/**
 * 로그인 토큰을 읽는다 — 서명 · 고유 번호 · 계정의 세대 · 로그아웃 여부까지.
 * 계정의 승인 상태는 보지 않는다 (승인 대기 계정도 로그아웃은 할 수 있어야 한다).
 * 저장소를 읽지 못하면 던진다 — 확인하지 못한 토큰을 받아 주지 않는다.
 * @returns {Promise<{ ok: true, user, decoded } | { ok: false, reason: 'expired'|'invalid' }>}
 */
async function readLoginToken(token) {
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET environment variable is required');
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { issuer: 'vcc-manager', audience: LOGIN_AUDIENCE, algorithms: ['HS256'] });
  } catch (error) {
    return { ok: false, reason: error.name === 'TokenExpiredError' ? 'expired' : 'invalid' };
  }
  // 고유 번호가 없는 토큰은 받지 않는다 — 로그아웃으로 끊을 수 없는 토큰이다 (이 기능 전에 발급한 것은 다시 로그인한다)
  if (typeof decoded.jti !== 'string' || !/^[0-9a-f-]{36}$/i.test(decoded.jti) || !Number.isInteger(decoded.exp)) {
    return { ok: false, reason: 'invalid' };
  }
  const user = await User.findById(decoded.id);
  if (!user || !user.isActive) return { ok: false, reason: 'invalid' };
  const tokenVersion = Number.isInteger(decoded.tv) ? decoded.tv : 0;
  if (tokenVersion !== (Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0)) return { ok: false, reason: 'invalid' };
  if ((typeof decoded.se === 'string' ? decoded.se : '') !== (typeof user.sessionEpoch === 'string' ? user.sessionEpoch : '')) return { ok: false, reason: 'invalid' };
  if (await RevokedToken.exists({ _id: decoded.jti })) return { ok: false, reason: 'invalid' };
  return { ok: true, user, decoded };
}

// 브라우저의 로그인 — 서버가 심은 쿠키의 토큰을 확인한다 (#1417). 헤더로 온 토큰은 보지 않는다
const verifyJWT = async (req, res, next) => {
  const token = readSessionCookie(req);

  if (!token) {
    return res.status(401).json({ message: 'Authentication required' });
  }
  
  let read;
  try {
    read = await readLoginToken(token);
  } catch (error) {
    // 토큰을 확인할 수 없다(저장소 장애 등) — 틀린 토큰이라고 답하지 않는다. 화면이 로그인을 지우지 않게 503
    logError('로그인 토큰을 확인하지 못했다:', error);
    return res.status(503).json({ message: '로그인 상태를 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' });
  }
  if (!read.ok) {
    return res.status(401).json({ message: read.reason === 'expired' ? 'Token expired' : 'Invalid or expired token' });
  }
  const { user } = read;

  if (user.approvalStatus !== 'approved') {
    if (user.approvalStatus === 'pending') {
      return res.status(403).json({ message: 'Account pending approval', approvalStatus: 'pending' });
    }
    if (user.approvalStatus === 'rejected') {
      return res.status(403).json({ message: 'Account access denied', approvalStatus: 'rejected' });
    }
  }

  req.user = user;
  req.authMethod = 'cookie';
  req.loginToken = read.decoded;
  req.sessionId = sessionIdOf(read.decoded.jti);
  next();
};

const verifyApiKey = async (req, res, next) => {
  const apiKey = req.header('X-API-Key');

  if (!apiKey) {
    return res.status(401).json({ message: 'No API key provided' });
  }

  try {
    const keyHash = ApiKey.hashKey(apiKey);
    const apiKeyDoc = await ApiKey.findOne({ keyHash, isRevoked: false });

    if (!apiKeyDoc) {
      return res.status(401).json({ message: 'Invalid or revoked API key' });
    }

    const user = await User.findById(apiKeyDoc.userId);

    if (!user || !user.isActive) {
      return res.status(401).json({ message: 'User account is inactive' });
    }

    if (user.approvalStatus !== 'approved') {
      return res.status(403).json({
        message: user.approvalStatus === 'pending'
          ? 'Account pending approval'
          : 'Account access denied',
        approvalStatus: user.approvalStatus
      });
    }

    req.user = user;
    req.authMethod = 'apikey';
    req.apiKeyScope = apiKeyDoc.scope || 'api';

    // Fire-and-forget lastUsedAt update
    ApiKey.updateOne({ _id: apiKeyDoc._id }, { lastUsedAt: new Date() }).catch(() => {});

    next();
  } catch (error) {
    return res.status(401).json({ message: 'API key verification failed' });
  }
};

/**
 * MCP 키는 MCP 도구가 쓰는 요청만 통과시킨다 (#995). 전역 인증 뒤에 /api 전체에 건다.
 * 범용 키·로그인 세션에는 아무 영향이 없다.
 */
const enforceApiKeyScope = (req, res, next) => {
  if (req.authMethod !== 'apikey' || req.apiKeyScope !== 'mcp') return next();
  if (isMcpKeyAllowed(req.method, req.path)) return next();
  // 허용된 주소와 꼴은 같은데 식별자 자리가 식별자가 아니다 (#1420) — 잘못 적은 id 이거나, 같은 깊이의 다른 주소다.
  // 어느 쪽이든 이 키로는 열리지 않는다(403). 다만 도구를 쓰는 쪽이 엉뚱하게 다른 키를 찾지 않도록, 고칠 것이 식별자라고 알려 준다
  if (isMcpRouteWithBadId(req.method, req.path)) {
    return res.status(403).json({
      success: false,
      message: '이 키(MCP 용)로 쓸 수 있는 주소가 아닙니다. 주소의 식별자 자리에는 id(24자리 16진수)가 와야 합니다 — 목록 조회로 얻은 id 값을 그대로 쓰세요.',
    });
  }
  return res.status(403).json({
    success: false,
    message: '이 키는 MCP 용이라 이 작업에 쓸 수 없습니다. 필요하면 API 용 키를 발급하세요.',
  });
};

/**
 * 로그인 세션에서만 — 어떤 키로도 안 된다 (#994, #1061).
 * 키 관리, 백업 복원·반출·삭제, 계정·사용자 삭제, 무결성 정리에 건다.
 * 구성물 삭제와 백업 실행은 걸지 않는다 — 관리자 범용 키로 되게 열었다 (requireAdmin 이 일반 사용자를,
 * enforceApiKeyScope 가 MCP 키를 막는다).
 */
const requireNonApiKeyAuth = (req, res, next) => {
  if (req.authMethod === 'apikey') {
    // 키 관리뿐 아니라 계정 삭제·복원 같은 파괴적 작업에도 쓰므로 문구를 일반화했다 (#994)
    return res.status(403).json({
      success: false,
      message: '이 작업은 API 키로 할 수 없습니다. 로그인한 상태에서 진행해 주세요.',
    });
  }
  return next();
};


/**
 * 사용자가 프로젝트에 접근 가능한지 검사 (#802).
 *
 * 작업판(userHasWorkboardAccess)과 규칙이 **다르다** — 프로젝트는 소유자가 있다.
 *   admin → 전부 / 소유자 → 자기 것 / 그 외 → allowedGroupIds 교집합
 *
 * `allowedGroupIds` 가 비어 있으면 개인 전용이다. 기존 프로젝트가 전부 이 상태이므로
 * 필드 도입만으로 동작이 달라지지 않는다.
 *
 * **이 검사는 프로젝트 접근만 판정한다.** 프로젝트 안에서 참조하는 작업판의 실행 권한은
 * userHasWorkboardAccess 가 따로 본다 — 프로젝트 공유가 작업판 접근을 대신 열어주면
 * #802 의 권한 우회가 그대로 재현된다.
 */
function userHasProjectAccess(user, project) {
  if (!user || !project) return false;
  if (user.isAdmin) return true;
  if (String(project.userId) === String(user._id)) return true;
  if (project.isPublic) return true;   // 모든 사용자에게 공개 (#924)
  const allowed = (project.allowedGroupIds || []).map(String);
  if (allowed.length === 0) return false;   // 개인 전용
  const mine = (user.groupIds || []).map(String);
  return mine.some((g) => allowed.includes(g));
}

/**
 * 프로젝트를 **편집·삭제·내보내기** 할 수 있는지 (#802).
 * 공유 범위는 읽기 + 실행이므로, 구조를 바꾸는 행위는 소유자와 admin 에게만 허용한다.
 */
function userCanManageProject(user, project) {
  if (!user || !project) return false;
  if (user.isAdmin) return true;
  if (project.scope === 'server') return false;   // 공용 프로젝트는 admin 만 (#924)
  return String(project.userId) === String(user._id);
}

/**
 * 접근 가능한 프로젝트를 추리는 Mongoose 쿼리 조건 (#802).
 * 목록 조회용 — 내 것 + 내 그룹에 열린 것.
 */
function buildProjectAccessFilter(user) {
  if (!user) return { _id: null };
  if (user.isAdmin) return {};
  const mine = (user.groupIds || []).map(String);
  const or = [{ userId: user._id }, { isPublic: true }];
  if (mine.length > 0) or.push({ allowedGroupIds: { $in: mine } });
  return { $or: or };
}

/**
 * 프로젝트 **목록** 화면용 필터 (#924). 내 것 + 내 그룹에 열린 것 + 공개된 것.
 * buildProjectAccessFilter 와 달리 admin 도 이 규칙을 따른다 — admin 이 목록에서
 * 모든 사용자의 개인 프로젝트를 보게 되면 화면이 남의 작업 공간으로 채워진다.
 * (개별 접근은 여전히 admin 전권 — id 로 열면 userHasProjectAccess 가 통과시킨다.)
 */
function buildProjectListFilter(user) {
  if (!user) return { _id: null };
  const mine = (user.groupIds || []).map(String);
  const or = [{ userId: user._id }, { isPublic: true }];
  if (mine.length > 0) or.push({ allowedGroupIds: { $in: mine } });
  return { $or: or };
}

/**
 * 프로젝트를 **편집·삭제·내보내기** 할 수 있는 것만 추리는 쿼리 조건 (#802).
 * 소유자 + admin. buildProjectAccessFilter 와 달리 공유 그룹을 포함하지 않는다.
 */
function buildProjectManageFilter(user) {
  if (!user) return { _id: null };
  if (user.isAdmin) return {};
  return { userId: user._id, scope: { $ne: 'server' } };   // 공용은 admin 만 (#924)
}

module.exports = {
  buildProjectManageFilter,
  buildProjectListFilter,
  userHasProjectAccess,
  userCanManageProject,
  buildProjectAccessFilter,
  requireAuth,
  requireAdmin,
  optionalAuth,
  generateJWT,
  sessionIdOf,
  readLoginToken,
  verifyJWT,
  verifyApiKey,
  enforceApiKeyScope,
  requireNonApiKeyAuth,
  authRateLimit,
  signupRateLimit,
  requireWorkboardAccess,
  userHasWorkboardAccess,
  buildWorkboardAccessFilter,
  userHasSequenceAccess,
  buildSequenceAccessFilter
};