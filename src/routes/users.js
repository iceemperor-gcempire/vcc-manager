const express = require('express');
const { internalErrorMessage } = require('../utils/internalError');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { generateJWT, sessionIdOf, requireAuth, requireNonApiKeyAuth } = require('../middleware/auth');
const { setSessionCookie, clearSessionCookie } = require('../middleware/sessionCookie');
const User = require('../models/User');
const ApiKey = require('../models/ApiKey');
const { deleteUserAndContent } = require('../services/userDeletionService');
const { isValidPassword, PASSWORD_POLICY_MESSAGE } = require('../utils/passwordPolicy');
const router = express.Router();

router.get('/profile', requireAuth, (req, res) => {
  res.json({
    user: {
      id: req.user._id,
      email: req.user.email,
      nickname: req.user.nickname,
      avatar: req.user.avatar,
      isAdmin: req.user.isAdmin,
      preferences: req.user.preferences,
      lastLogin: req.user.lastLogin,
      createdAt: req.user.createdAt
    }
  });
});

router.put('/profile', requireAuth, async (req, res) => {
  try {
    const { nickname, preferences } = req.body;
    
    if (nickname) {
      req.user.nickname = nickname.trim();
    }
    
    if (preferences) {
      if (preferences.language) {
        req.user.preferences.language = preferences.language;
      }
      if (preferences.theme) {
        req.user.preferences.theme = preferences.theme;
      }
      if (typeof preferences.deleteContentWithHistory === 'boolean') {
        req.user.preferences.deleteContentWithHistory = preferences.deleteContentWithHistory;
      }
      if (typeof preferences.deleteHistoryWithContent === 'boolean') {
        req.user.preferences.deleteHistoryWithContent = preferences.deleteHistoryWithContent;
      }
      if (typeof preferences.useRandomSeedOnContinue === 'boolean') {
        req.user.preferences.useRandomSeedOnContinue = preferences.useRandomSeedOnContinue;
      }
      if (typeof preferences.nsfwModelFilter === 'boolean') {
        req.user.preferences.nsfwModelFilter = preferences.nsfwModelFilter;
        // legacy 필드도 동기 (다른 곳에서 아직 읽을 가능성 대비)
        req.user.preferences.nsfwLoraFilter = preferences.nsfwModelFilter;
      } else if (typeof preferences.nsfwLoraFilter === 'boolean') {
        // legacy 단독 업데이트 — nsfwModelFilter 로 통합
        req.user.preferences.nsfwModelFilter = preferences.nsfwLoraFilter;
        req.user.preferences.nsfwLoraFilter = preferences.nsfwLoraFilter;
      }
      if (typeof preferences.nsfwImageFilter === 'boolean') {
        req.user.preferences.nsfwImageFilter = preferences.nsfwImageFilter;
      }
      if (typeof preferences.resetWorkboardOutputFormat === 'boolean') {
        req.user.preferences.resetWorkboardOutputFormat = preferences.resetWorkboardOutputFormat;
      }
      if (typeof preferences.resetWorkboardApiFormat === 'boolean') {
        req.user.preferences.resetWorkboardApiFormat = preferences.resetWorkboardApiFormat;
      }
    }
    
    await req.user.save();
    
    res.json({
      message: 'Profile updated successfully',
      user: {
        id: req.user._id,
        email: req.user.email,
        nickname: req.user.nickname,
        avatar: req.user.avatar,
        isAdmin: req.user.isAdmin,
        preferences: req.user.preferences
      }
    });
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});

// 비밀번호 변경 (로그인 상태, 현재 비번 확인 → 새 비번) (#663)
router.put('/password', requireAuth, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ message: '현재 비밀번호와 새 비밀번호를 입력해주세요' });
    }

    const user = await User.findById(req.user._id);
    if (!user) {
      return res.status(404).json({ message: '사용자를 찾을 수 없습니다' });
    }
    // 소셜 로그인 계정은 비밀번호가 없어 변경 불가
    if (user.authProvider !== 'local') {
      return res.status(400).json({ message: '소셜 로그인 계정은 비밀번호를 변경할 수 없습니다' });
    }

    const isCurrentValid = await user.comparePassword(currentPassword);
    if (!isCurrentValid) {
      return res.status(400).json({ message: '현재 비밀번호가 올바르지 않습니다' });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ message: '새 비밀번호가 현재 비밀번호와 같습니다' });
    }
    if (!isValidPassword(newPassword)) {
      return res.status(400).json({ message: PASSWORD_POLICY_MESSAGE });
    }

    user.password = newPassword; // pre-save 미들웨어가 bcrypt 해시
    // 지금까지 발급한 로그인 토큰을 전부 끊고(다른 기기), 이 화면이 계속 쓸 새 토큰을 쿠키로 준다 (#1413 · #1417).
    // 비밀번호 저장과 같은 쓰기다: 하나만 되고 하나는 안 되는 일이 없다.
    // 읽은 뒤에 세대가 바뀌었으면(다른 요청이 먼저 끊었다) 저장하지 않는다 — 그대로 저장하면 돌려주는 새 토큰의
    // 번호가 저장된 번호와 어긋나고, 그 사이의 끊기를 새 토큰이 덮게 된다
    const readVersion = Number.isInteger(user.tokenVersion) ? user.tokenVersion : 0;
    // 복원 세대도 같아야 한다 — 읽은 뒤에 백업이 복원됐으면 이 문서는 이미 다른 것이다
    user.$where = { tokenVersion: readVersion, sessionEpoch: typeof user.sessionEpoch === 'string' ? user.sessionEpoch : '' };
    user.revokeAllSessionsOnSave();
    try {
      await user.save();
    } catch (saveError) {
      // 조건에 맞는 문서가 없었다 = 읽은 뒤에 세대가 바뀌었다 (Mongoose 는 이것을 두 가지 이름으로 알린다)
      if (saveError instanceof mongoose.Error.VersionError || saveError instanceof mongoose.Error.DocumentNotFoundError) {
        return res.status(409).json({ message: '로그인 상태가 바뀌었습니다. 다시 로그인한 뒤 시도해 주세요.' });
      }
      throw saveError;
    }

    // 이 브라우저는 계속 로그인돼 있게 새 토큰으로 쿠키를 바꾼다 (#1417). 키로 온 요청에는 쿠키를 심지 않는다
    // 로그인이 새것으로 바뀌므로 그 번호도 같이 알려 준다 (화면이 이어서 보낼 요청에 싣는다)
    let session;
    if (req.authMethod === 'cookie') {
      const token = generateJWT(user);
      setSessionCookie(res, token);
      session = sessionIdOf(jwt.decode(token).jti);
    }
    res.json({ message: '비밀번호가 변경되었습니다', session });
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.get('/stats', requireAuth, async (req, res) => {
  try {
    const ImageGenerationJob = require('../models/ImageGenerationJob');
    const GeneratedImage = require('../models/GeneratedImage');
    const UploadedImage = require('../models/UploadedImage');
    
    const [jobStats, generatedImageCount, uploadedImageCount] = await Promise.all([
      ImageGenerationJob.aggregate([
        { $match: { userId: req.user._id } },
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 }
          }
        }
      ]),
      GeneratedImage.countDocuments({ userId: req.user._id }),
      UploadedImage.countDocuments({ userId: req.user._id })
    ]);
    
    const stats = {
      jobs: {
        total: jobStats.reduce((sum, stat) => sum + stat.count, 0),
        pending: jobStats.find(s => s._id === 'pending')?.count || 0,
        processing: jobStats.find(s => s._id === 'processing')?.count || 0,
        completed: jobStats.find(s => s._id === 'completed')?.count || 0,
        failed: jobStats.find(s => s._id === 'failed')?.count || 0
      },
      images: {
        generated: generatedImageCount,
        uploaded: uploadedImageCount
      }
    };
    
    res.json(stats);
  } catch (error) {
    res.status(500).json({ message: internalErrorMessage(error) });
  }
});

router.delete('/account', requireAuth, requireNonApiKeyAuth, async (req, res) => {
  try {
    // 개인 콘텐츠 cascade 삭제 — 단일 헬퍼로 통합 (영상/대화/텍스트 등 누락 방지, #660)
    const { filesNotDeleted } = await deleteUserAndContent(req.user._id);

    clearSessionCookie(res);
    res.json({ message: 'Account deleted successfully', filesNotDeleted });
  } catch (error) {
    // 삭제할 수 없는 까닭(409 등)은 그 안내를 싣고, 그 밖의 오류는 일반 문구를 싣는다 (#1460)
    const status = error.status || 500;
    res.status(status).json({ message: status === 500 ? internalErrorMessage(error) : error.message });
  }
});

module.exports = router;