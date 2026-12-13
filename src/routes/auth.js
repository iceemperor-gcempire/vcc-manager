const express = require('express');
const RevokedToken = require('../models/RevokedToken');
const passport = require('passport');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { authRateLimit, generateJWT, readLoginToken, requireAuth, sessionIdOf, signupRateLimit, verifyJWT } = require('../middleware/auth');
const { validate, signupSchema, signinSchema } = require('../utils/validation');
const User = require('../models/User');
const Group = require('../models/Group');
const { sendPasswordResetEmail } = require('../services/emailService');
const { isValidPassword, PASSWORD_POLICY_MESSAGE } = require('../utils/passwordPolicy');
const { errorMessage, logError } = require('../utils/logError');
const { startOAuthState, checkOAuthState } = require('../middleware/oauthState');
const { setSessionCookie, clearSessionCookie, readSessionCookie } = require('../middleware/sessionCookie');
const { googleLoginEnabled, requireGoogleLogin } = require('../config/googleLogin');
const router = express.Router();

// Rate limit for forgot password - 3 requests per hour per IP
const forgotPasswordRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 3,
  message: {
    message: '비밀번호 재설정 요청이 너무 많습니다. 1시간 후에 다시 시도해주세요.'
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// 시작한 브라우저와 돌아온 브라우저가 같은지 확인한다 (#1415) — 값은 middleware/oauthState 가 만들고 대조한다
const rejectGoogleReturn = (req, res) => {
  const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
  res.redirect(`${frontendUrl}/login?error=auth_failed`);
};

// Google 값을 넣지 않은 설치본에서는 아래 세 경로가 없는 것처럼 답한다 (#1416)
router.use('/google', requireGoogleLogin);

router.get('/google',
  startOAuthState(rejectGoogleReturn),
  (req, res, next) => passport.authenticate('google', { session: false, scope: ['profile', 'email'], state: res.locals.oauthState })(req, res, next)
);

router.get('/google/callback',
  checkOAuthState(rejectGoogleReturn),
  // 실패(취소 · 제공자 오류 · 처리 중 오류)는 모두 로그인 화면으로 — 제공자가 준 글은 옮기지 않는다
  (req, res, next) => passport.authenticate('google', { session: false }, (err, user, info) => {
    if (err) logError(`Google auth callback error:`, err);
    // 그 주소로 가입된 계정이 이미 있다 (#1506) — 화면이 메일 · 비밀번호 로그인과 재설정 메일을 안내한다
    if (!err && !user && info?.reason === 'email_in_use') {
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      return res.redirect(`${frontendUrl}/login?error=email_in_use`);
    }
    if (err || !user) return rejectGoogleReturn(req, res);
    req.user = user;
    return next();
  })(req, res, next),
  async (req, res) => {
    try {
      const user = req.user;
      
      // Update admin status
      await user.updateAdminStatus();
      
      // Check approval status
      if (user.approvalStatus !== 'approved') {
        const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
        if (user.approvalStatus === 'pending') {
          return res.redirect(`${frontendUrl}/login?error=pending`);
        } else if (user.approvalStatus === 'rejected') {
          return res.redirect(`${frontendUrl}/login?error=rejected`);
        }
      }
      
      // 쓸 수 없는 계정으로 이 브라우저의 로그인을 덮지 않는다
      if (!user.isActive) return rejectGoogleReturn(req, res);

      // 로그인 결과는 주소에 싣지 않는다 — 이 응답이 로그인 쿠키를 심고, 화면은 /auth/me 로 확인한다 (#1417)
      setSessionCookie(res, generateJWT(user));
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      res.redirect(`${frontendUrl}/auth/callback`);
    } catch (error) {
      logError(`Google auth callback error:`, error);
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      res.redirect(`${frontendUrl}/login?error=auth_failed`);
    }
  }
);

// 로그인돼 있는지는 화면이 여기에 물어 안다 (#1417) — 쿠키의 토큰을 확인해 사용자를 돌려준다
router.get('/me', verifyJWT, (req, res) => {
  res.json({
    // 이 로그인의 번호 — 화면이 요청마다 싣는다 (다른 탭에서 로그인이 바뀐 것을 서버가 알아챈다)
    session: req.sessionId,
    user: {
      id: req.user._id,
      email: req.user.email,
      nickname: req.user.nickname,
      avatar: req.user.avatar,
      isAdmin: req.user.isAdmin,
      authProvider: req.user.authProvider,
      preferences: req.user.preferences
    }
  });
});

// 로그아웃 — **이 브라우저의 토큰 하나만** 끊는다 (#1413). 다른 기기의 로그인은 그대로다.
// 브라우저가 쿠키를 지우는 것만으로는 이미 밖으로 나간 토큰이 만료까지 살아 있으므로, 토큰의 고유 번호를
// 만료 시각까지 거절 목록에 둔다. 쓸 수 없는 토큰(만료 · 이미 로그아웃)이면 끊을 것이 없으니 그대로 끝낸다.
// 목록에 적지 못하면 503 — 화면이 "로그아웃됐다"고 믿게 두지 않는다 (다시 누르면 된다)
router.post('/logout', async (req, res) => {
  const token = readSessionCookie(req);
  if (!token) {
    // 읽을 수 있는 로그인이 없다 — 꼴이 틀린 쿠키가 남아 있을 수 있으니 지우고 끝낸다
    clearSessionCookie(res);
    return res.status(204).end();
  }
  try {
    const read = await readLoginToken(token);
    // 화면이 아는 로그인과 지금 쿠키의 로그인이 다르면 끊지 않는다 — 다른 탭에서 로그인이 바뀐 화면의 로그아웃 버튼이
    // 새 로그인을 끊지 못하게 (이 경로는 인증 없이 지나가서 전역 대조를 거치지 않는다). 다른 쓰기와 같이 번호가 없어도 끊지 않는다
    const claimed = req.headers['x-vcc-session'];
    // 승인 대기 · 거절 계정은 번호를 받을 길이 없다(/auth/me 가 403) — 그 계정은 번호 없이 로그아웃할 수 있게 둔다
    const mustMatch = read.ok && read.user.approvalStatus === 'approved';
    if (mustMatch && claimed !== sessionIdOf(read.decoded.jti)) {
      return res.status(409).json({ code: 'session_changed', message: '로그인 상태가 바뀌었습니다. 화면을 새로 고칩니다.' });
    }
    if (read.ok) {
      // 만료 시각에 여유를 둔다 — 서버와 DB 의 시계가 조금 달라도 토큰보다 먼저 지워지지 않게
      const expiresAt = new Date((read.decoded.exp + 300) * 1000);
      await RevokedToken.updateOne({ _id: read.decoded.jti }, { $setOnInsert: { expiresAt, revokedAt: new Date() } }, { upsert: true });
    }
    // 거절 목록에 적은 뒤에 쿠키를 지운다 — 적지 못했으면(아래 503) 쿠키를 그대로 둔다
    clearSessionCookie(res);
    return res.status(204).end();
  } catch (error) {
    logError('Logout error:', error);
    return res.status(503).json({ message: '로그아웃을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요.' });
  }
});

// Email/Password Registration
router.post('/signup', signupRateLimit, validate(signupSchema), async (req, res) => {
  try {
    const { email, password, nickname, confirmPassword } = req.body;
    
    // Check if user already exists
    const existingUser = await User.findOne({ email: email.toLowerCase() });
    if (existingUser) {
      return res.status(400).json({
        message: '이미 등록된 이메일입니다'
      });
    }
    
    // Check if nickname is already taken
    const existingNickname = await User.findOne({ nickname: nickname.trim() });
    if (existingNickname) {
      return res.status(400).json({
        message: '이미 사용 중인 닉네임입니다'
      });
    }
    
    // 기본 그룹 자동 가입 (#198) — 비-admin 사용자만 적용. admin 은 implicit all-access.
    const defaultGroup = await Group.findDefault();
    const initialGroupIds = defaultGroup ? [defaultGroup._id] : [];

    // Create new user
    const newUser = new User({
      email: email.toLowerCase(),
      password,
      nickname: nickname.trim(),
      authProvider: 'local',
      isEmailVerified: false, // Email verification can be implemented later
      groupIds: initialGroupIds
    });

    await newUser.updateAdminStatus();

    // admin 으로 승격된 경우 그룹 클리어 (admin 은 그룹 무관)
    if (newUser.isAdmin) {
      newUser.groupIds = [];
    }
    await newUser.save();
    
    // 가입은 로그인이 아니다 (#1417) — 로그인 쿠키를 심지 않는다. 승인된 계정은 로그인 화면에서 로그인한다
    res.status(201).json({
      message: '회원가입이 완료되었습니다',
      user: {
        id: newUser._id,
        email: newUser.email,
        nickname: newUser.nickname,
        isAdmin: newUser.isAdmin,
        approvalStatus: newUser.approvalStatus,
        authProvider: newUser.authProvider,
        preferences: newUser.preferences
      }
    });

  } catch (error) {
    logError(`Signup error:`, error);
    res.status(500).json({ message: '회원가입 처리 중 오류가 발생했습니다' });
  }
});

// Email/Password Sign In
router.post('/signin', authRateLimit, validate(signinSchema), async (req, res) => {
  try {
    const { email, password } = req.body;
    
    // Find user by email
    const user = await User.findOne({ 
      email: email.toLowerCase(),
      authProvider: 'local'
    });
    
    if (!user) {
      return res.status(401).json({
        message: '이메일 또는 비밀번호가 올바르지 않습니다'
      });
    }
    
    // Check if user is active
    if (!user.isActive) {
      return res.status(401).json({
        message: '비활성화된 계정입니다. 관리자에게 문의해주세요'
      });
    }
    
    // Verify password
    const isPasswordValid = await user.comparePassword(password);
    if (!isPasswordValid) {
      return res.status(401).json({
        message: '이메일 또는 비밀번호가 올바르지 않습니다'
      });
    }
    
    // Update admin status first
    await user.updateAdminStatus();
    
    // Check approval status after admin status update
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
    
    // Update last login
    await user.updateLastLogin();
    
    // 로그인 토큰은 본문으로 내보내지 않는다 — 이 응답이 쿠키를 심는다 (#1417)
    setSessionCookie(res, generateJWT(user));

    res.json({
      message: '로그인되었습니다',
      user: {
        id: user._id,
        email: user.email,
        nickname: user.nickname,
        avatar: user.avatar,
        isAdmin: user.isAdmin,
        authProvider: user.authProvider,
        preferences: user.preferences
      }
    });

  } catch (error) {
    logError(`Signin error:`, error);
    res.status(500).json({ message: '로그인 처리 중 오류가 발생했습니다' });
  }
});

// Check email availability
router.get('/check-email/:email', async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const user = await User.findOne({ email });
    
    res.json({
      available: !user,
      message: user ? '이미 등록된 이메일입니다' : '사용 가능한 이메일입니다'
    });
  } catch (error) {
    res.status(500).json({ message: '이메일 확인 중 오류가 발생했습니다' });
  }
});

// Check nickname availability
router.get('/check-nickname/:nickname', async (req, res) => {
  try {
    const nickname = req.params.nickname.trim();
    const user = await User.findOne({ nickname });
    
    res.json({
      available: !user,
      message: user ? '이미 사용 중인 닉네임입니다' : '사용 가능한 닉네임입니다'
    });
  } catch (error) {
    res.status(500).json({ message: '닉네임 확인 중 오류가 발생했습니다' });
  }
});

// 로그인 전 화면이 묻는 설치본의 상태 (#1416). 로그인돼 있는지는 /me 가 답한다
router.get('/status', (req, res) => {
  res.json({ googleLogin: googleLoginEnabled() });
});

// Request password reset
router.post('/forgot-password', forgotPasswordRateLimit, async (req, res) => {
  try {
    const { email } = req.body;

    if (!email) {
      return res.status(400).json({
        message: '이메일을 입력해주세요'
      });
    }

    // 메일 주소로만 찾는다 — Google 로 가입한 계정도 받는다 (#1506). 링크는 그 메일함으로만 가니, 메일함의 주인이
    // 비밀번호를 정한다. 복원 뒤 Google 연결이 끊긴 계정은 이 길로 되찾는다
    const user = await User.findOne({ email: email.toLowerCase() });

    // Always return success to prevent email enumeration
    // But only send email if user exists
    if (user) {
      // Generate reset token
      const resetToken = user.createPasswordResetToken();
      await user.save({ validateBeforeSave: false });

      // Build reset URL
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      // 토큰은 주소의 조각(#)에 싣는다 (#1402) — 조각은 서버로 전송되지 않아 접근 로그 · 프록시 로그 · Referer 에 남지 않는다
      const resetUrl = `${frontendUrl}/reset-password#token=${resetToken}`;

      try {
        await sendPasswordResetEmail(user.email, resetUrl);
      } catch (emailError) {
        // If email fails, clear the token
        user.clearPasswordResetToken();
        await user.save({ validateBeforeSave: false });
        logError(`Failed to send password reset email:`, emailError);
        return res.status(500).json({
          message: '이메일 발송에 실패했습니다. 잠시 후 다시 시도해주세요.'
        });
      }
    }

    // Always return success message (for security)
    res.json({
      message: '입력하신 이메일로 비밀번호 재설정 링크를 발송했습니다. 이메일을 확인해주세요.'
    });

  } catch (error) {
    logError(`Forgot password error:`, error);
    res.status(500).json({
      message: '비밀번호 재설정 요청 처리 중 오류가 발생했습니다'
    });
  }
});

/**
 * 재설정 토큰의 해시 — 저장된 해시와 견줄 값. 토큰 꼴(16진수 64자)이 아니면 null.
 * 본문으로 받는 값이라 글이 아닐 수 있다 (객체 · 배열 · 숫자) — 그대로 해시에 넣으면 던진다.
 */
const RESET_TOKEN = /^[0-9a-f]{64}$/i;
function hashResetToken(token) {
  if (typeof token !== 'string' || !RESET_TOKEN.test(token)) return null;
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** 유효한(만료 전) 재설정 토큰의 주인. 토큰 꼴이 아니거나 맞는 사용자가 없으면 null */
async function findUserByResetToken(token) {
  const hashedToken = hashResetToken(token);
  if (!hashedToken) return null;
  return User.findOne({ passwordResetToken: hashedToken, passwordResetExpires: { $gt: Date.now() } });
}

// Verify reset token — 토큰은 본문으로 받는다 (#1402). 주소에 실으면 접근 로그 · 프록시 로그 · Referer 에 남는다.
// 예전의 GET /verify-reset-token/:token 은 없앴다 (옛 메일의 링크는 받지 않는다 — 다시 요청하면 된다)
router.post('/verify-reset-token', async (req, res) => {
  try {
    const user = await findUserByResetToken(req.body?.token);

    if (!user) {
      return res.status(400).json({
        valid: false,
        message: '유효하지 않거나 만료된 토큰입니다'
      });
    }

    res.json({
      valid: true,
      message: '유효한 토큰입니다'
    });

  } catch (error) {
    console.error(`Verify reset token error: ${errorMessage(error)}`);
    res.status(500).json({
      valid: false,
      message: '토큰 검증 중 오류가 발생했습니다'
    });
  }
});

// Reset password
router.post('/reset-password', async (req, res) => {
  try {
    const { token, password, confirmPassword } = req.body;

    if (!token || !password || !confirmPassword) {
      return res.status(400).json({
        message: '필수 항목을 모두 입력해주세요'
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).json({
        message: '비밀번호가 일치하지 않습니다'
      });
    }

    // Validate password strength (#663 단일 소스)
    if (!isValidPassword(password)) {
      return res.status(400).json({ message: PASSWORD_POLICY_MESSAGE });
    }

    const user = await findUserByResetToken(token);

    if (!user) {
      return res.status(400).json({
        message: '유효하지 않거나 만료된 토큰입니다'
      });
    }

    // Update password and clear reset token
    user.password = password;
    // Google 로 가입한 계정도 여기서 비밀번호를 정하면 메일 · 비밀번호 계정이 된다 (#1506) — 메일 로그인은 이 값으로 찾는다.
    // Google 연결 값(googleId)은 지우지 않는다: 남아 있으면 Google 로그인도 그대로 된다
    user.authProvider = 'local';
    user.clearPasswordResetToken();
    // 재설정 링크는 그 메일함으로만 간다 — 여기까지 왔으면 메일의 주인이다 (#1413)
    user.isEmailVerified = true;
    // 재설정 전에 발급된 토큰을 전부 끊는다 — 남이 그 주소로 먼저 가입해 받아 둔 토큰이 살아남지 않게.
    // 비밀번호 저장과 같은 쓰기다: 하나만 되고 하나는 안 되는 일이 없다
    user.revokeAllSessionsOnSave();
    await user.save();

    res.json({
      message: '비밀번호가 성공적으로 변경되었습니다. 새 비밀번호로 로그인해주세요.'
    });

  } catch (error) {
    logError(`Reset password error:`, error);
    res.status(500).json({
      message: '비밀번호 재설정 중 오류가 발생했습니다'
    });
  }
});

module.exports = router;