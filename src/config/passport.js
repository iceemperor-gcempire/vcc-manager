const passport = require('passport');
const GoogleStrategy = require('passport-google-oauth20').Strategy;
const User = require('../models/User');
const Group = require('../models/Group');
const { logError } = require('../utils/logError');
const { googleLoginEnabled, googleCredentials } = require('./googleLogin');

// 값을 넣지 않은 설치본에서는 전략을 등록하지 않는다 (#1416) — 값이 없어도 서버가 뜨고, 경로는 routes/auth 가 닫는다
if (googleLoginEnabled()) {
  passport.use(new GoogleStrategy({
    ...googleCredentials(),
    callbackURL: process.env.GOOGLE_CALLBACK_URL || "/api/auth/google/callback"
  }, async (accessToken, refreshToken, profile, done) => {
    try {
      let user = await User.findOne({ googleId: profile.id });

      // Google 이 그 주소를 확인했다고 알려 줄 때만 메일 소유가 확인된 것으로 본다 (#1413)
      const emailVerified = profile.emails?.[0]?.verified === true;

      if (user) {
        await user.updateLastLogin();
        // 확인된 주소가 이 계정에 저장된 주소와 같을 때만이다 — Google 쪽 주소가 바뀌었으면 저장된 주소의 주인임은 확인되지 않았다
        const sameEmail = String(profile.emails?.[0]?.value || '').trim().toLowerCase() === String(user.email || '').toLowerCase();
        if (emailVerified && sameEmail && user.isEmailVerified !== true) user.isEmailVerified = true;
        await user.updateAdminStatus();
        return done(null, user);
      }

      // 주소를 알려 주지 않은 프로필로는 계정을 만들지 않는다
      const profileEmail = profile.emails?.[0]?.value;
      if (typeof profileEmail !== 'string' || profileEmail === '') return done(null, false);

      // 그 주소로 가입된 계정이 이미 있으면 새로 만들지 않고, 이 Google 계정과 잇지도 않는다 (#1506).
      // 복원 뒤 연결이 끊긴 Google 가입 계정 · 메일로 가입한 계정이 여기 온다 — 메일 · 비밀번호로 로그인하라고 알린다
      if (await User.exists({ email: profileEmail.trim().toLowerCase() })) return done(null, false, { reason: 'email_in_use' });

      // 기본 그룹 자동 가입 (#198) — Google OAuth 신규 사용자도 동일 정책
      const defaultGroup = await Group.findDefault();
      const initialGroupIds = defaultGroup ? [defaultGroup._id] : [];

      const newUser = new User({
        googleId: profile.id,
        email: profileEmail,
        nickname: profile.displayName,
        avatar: profile.photos?.[0]?.value,
        authProvider: 'google',
        isEmailVerified: emailVerified,
        groupIds: initialGroupIds
      });

      await newUser.updateAdminStatus();
      if (newUser.isAdmin) {
        newUser.groupIds = [];
      }
      await newUser.save();
    
      return done(null, newUser);
    } catch (error) {
      logError(`Error in Google Strategy:`, error);
      return done(error, null);
    }
  }));
}

module.exports = passport;