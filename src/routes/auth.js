const express = require('express');
const RevokedToken = require('../models/RevokedToken');
const passport = require('passport');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const { authRateLimit, generateJWT, readLoginToken, requireAuth, signupRateLimit, verifyJWT } = require('../middleware/auth');
const { validate, signupSchema, signinSchema } = require('../utils/validation');
const User = require('../models/User');
const Group = require('../models/Group');
const { sendPasswordResetEmail } = require('../services/emailService');
const { isValidPassword, PASSWORD_POLICY_MESSAGE } = require('../utils/passwordPolicy');
const { errorMessage, logError } = require('../utils/logError');
const { startOAuthState, checkOAuthState, leaveLoginHandoff, takeLoginHandoff } = require('../middleware/oauthState');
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
  (req, res, next) => passport.authenticate('google', { session: false }, (err, user) => {
    if (err) logError(`Google auth callback error:`, err);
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
      
      const token = generateJWT(user);
      
      // 토큰은 주소에 싣지 않는다 — 이 브라우저의 쿠키에 잠깐 두고, 화면이 /google/complete 로 한 번 꺼내 간다 (#1415)
      leaveLoginHandoff(req, res, token);
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      res.redirect(`${frontendUrl}/auth/callback`);
    } catch (error) {
      logError(`Google auth callback error:`, error);
      const frontendUrl = process.env.FRONTEND_URL || 'http://localhost:3001';
      res.redirect(`${frontendUrl}/login?error=auth_failed`);
    }
  }
);

// Google 로그인을 마친 브라우저가 로그인 토큰을 꺼내 간다 — 한 번만 (#1415)
router.post('/google/complete', (req, res) => {
  const token = takeLoginHandoff(req, res);
  res.set('Cache-Control', 'no-store');
  if (!token) return res.status(401).json({ message: '로그인을 다시 시도해 주세요.' });
  return res.json({ token });
});

router.get('/me', verifyJWT, (req, res) => {
  res.json({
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
  const token = req.header('Authorization')?.replace('Bearer ', '');
  if (!token) return res.status(204).end();
  try {
    const read = await readLoginToken(token);
    if (read.ok) {
      // 만료 시각에 여유를 둔다 — 서버와 DB 의 시계가 조금 달라도 토큰보다 먼저 지워지지 않게
      const expiresAt = new Date((read.decoded.exp + 300) * 1000);
      await RevokedToken.updateOne({ _id: read.decoded.jti }, { $setOnInsert: { expiresAt, revokedAt: new Date() } }, { upsert: true });
    }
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
    
    // Generate JWT token
    const token = generateJWT(newUser);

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
      },
      token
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
    
    // Generate JWT token
    const token = generateJWT(user);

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
      },
      token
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

router.get('/status', (req, res) => {
  const isAuth = !!req.user;
  res.json({
    // 로그인 · 가입 화면이 Google 버튼을 보일지 정한다 (#1416)
    googleLogin: googleLoginEnabled(),
    authenticated: isAuth,
    user: isAuth ? {
      id: req.user._id,
      email: req.user.email,
      nickname: req.user.nickname,
      isAdmin: req.user.isAdmin,
      authProvider: req.user.authProvider
    } : null
  });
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

    // Find user by email (only local auth users can reset password)
    const user = await User.findOne({
      email: email.toLowerCase(),
      authProvider: 'local'
    });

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