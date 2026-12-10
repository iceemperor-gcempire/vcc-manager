const mongoose = require('mongoose');
const Group = require('./Group');
const { isListedAdminEmail } = require('../utils/adminEmails');
const { version: APP_VERSION } = require('../../package.json');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

/** 응답으로 나가면 안 되는 필드 — 비밀번호 해시, 외부 계정 식별자, 재설정 토큰 해시와 그 기한 */
const CREDENTIAL_FIELDS = Object.freeze(['password', 'googleId', 'passwordResetToken', 'passwordResetExpires']);
/** 사용자를 읽어 내보내는 조회에 쓰는 select — lean() 조회에는 toJSON 이 걸리지 않는다 */
const SAFE_SELECT = CREDENTIAL_FIELDS.map((f) => `-${f}`).join(' ');

const userSchema = new mongoose.Schema({
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true
  },
  nickname: {
    type: String,
    required: true,
    trim: true,
    maxlength: 50
  },
  password: {
    type: String,
    required: function() {
      return !this.googleId; // Password required only if not Google OAuth user
    }
  },
  googleId: {
    type: String,
    sparse: true, // Allow null values but ensure uniqueness when present
    unique: true
  },
  authProvider: {
    type: String,
    enum: ['local', 'google'],
    default: 'local'
  },
  avatar: {
    type: String
  },
  isAdmin: {
    type: Boolean,
    default: false
  },
  isActive: {
    type: Boolean,
    default: true
  },
  isEmailVerified: {
    type: Boolean,
    default: false
  },
  // 로그인 토큰의 세대 (#1413). 토큰에 이 번호를 싣고, 번호가 다르면 받지 않는다 — 올리면 이 계정에
  // 그 전에 발급한 토큰이 전부 죽는다 (비밀번호 변경 · 재설정 · 승인 거절). 로그아웃은 여기가 아니라
  // 그 토큰 하나만 끊는다 (RevokedToken)
  tokenVersion: {
    type: Number,
    default: 0
  },
  // 복원 세대 (#1413). 백업을 복원하면 모든 계정에 새 무작위 값을 적는다 — 토큰에 실린 값과 다르면 받지 않는다.
  // 번호(tokenVersion)는 백업 시점의 값으로 돌아가므로, 복원 전의 토큰을 끊는 데는 이 값을 쓴다
  sessionEpoch: {
    type: String,
    default: ''
  },
  approvalStatus: {
    type: String,
    enum: ['pending', 'approved', 'rejected'],
    default: 'pending'
  },
  approvedBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User'
  },
  approvedAt: {
    type: Date
  },
  lastLogin: {
    type: Date
  },
  preferences: {
    language: {
      type: String,
      default: 'en'
    },
    theme: {
      type: String,
      enum: ['light', 'dark'],
      default: 'light'
    },
    deleteContentWithHistory: {
      type: Boolean,
      default: false
    },
    deleteHistoryWithContent: {
      type: Boolean,
      default: false
    },
    useRandomSeedOnContinue: {
      type: Boolean,
      default: false
    },
    // 업데이트 공지를 어느 버전까지 봤는지 (#999). 기본값을 두지 않는다 — 기존 계정은 비어 있어야
    // 첫 공지를 받는다. 새 계정은 아래 pre('validate') 가 현재 버전으로 채운다
    lastSeenVersion: {
      type: String
    },
    // NSFW 모델 (베이스 모델 / LoRA) 숨김 (#346)
    nsfwModelFilter: {
      type: Boolean,
      default: true
    },
    // legacy — nsfwModelFilter 도입 전. fallback 으로 유지
    nsfwLoraFilter: {
      type: Boolean,
      default: true
    },
    nsfwImageFilter: {
      type: Boolean,
      default: true
    },
    resetWorkboardOutputFormat: {
      type: Boolean,
      default: false
    },
    resetWorkboardApiFormat: {
      type: Boolean,
      default: false
    }
  },
  favoriteProjects: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Project'
  }],
  // 즐겨찾기 작업판 (#1216) — 대시보드 "즐겨찾기 작업판" 칸. 배열 순서 = 즐겨찾기한 순서.
  // 지워진 판의 id 는 판 삭제·목록 조회 때 빠진다. 비활성·권한 회수된 판은 남겨 두고 목록에서만 감춘다
  // (다시 켜지거나 권한이 돌아오면 그대로 보인다).
  favoriteWorkboards: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Workboard'
  }],
  // 사용자 그룹 (#198) — 작업판 단위 접근 권한 매핑.
  // admin 은 implicit all-access (이 필드 무관). 일반 사용자는 신규 가입 시 isDefault 그룹 자동 추가.
  groupIds: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Group'
  }],
  passwordResetToken: {
    type: String
  },
  passwordResetExpires: {
    type: Date
  }
}, {
  timestamps: true,
  // 응답으로 내보낼 때(res.json · JSON.stringify)는 자격 증명 필드를 뺀다 (#1402). 라우트가 필드를 골라 담는 것을
  // 잊어도 비밀번호 해시 · 재설정 토큰 해시가 나가지 않게 모델에서 막는다. 문서 자체(user.password · comparePassword)와
  // lean() 조회 · 백업(lean 커서)은 그대로다 — lean 으로 읽어 내보내는 곳은 SAFE_SELECT 를 쓴다
  toJSON: {
    transform(doc, ret) {
      for (const field of CREDENTIAL_FIELDS) delete ret[field];
      return ret;
    },
  },
});

// Pre-save middleware to hash password
// 새로 가입한 계정은 지난 공지를 받을 이유가 없다 — 현재 버전까지 본 것으로 시작 (#999).
// 가입 경로(로컬·OAuth)가 여럿이라 생성 지점마다 넣지 않고 여기서 한 번에.
userSchema.pre('validate', function(next) {
  if (this.isNew && this.preferences && !this.preferences.lastSeenVersion) {
    this.preferences.lastSeenVersion = APP_VERSION;
  }
  next();
});

userSchema.pre('save', async function(next) {
  if (!this.isModified('password') || !this.password) return next();
  
  try {
    const saltRounds = 12;
    this.password = await bcrypt.hash(this.password, saltRounds);
    next();
  } catch (error) {
    next(error);
  }
});

// 관리자 지정 (#1413): ADMIN_EMAILS 에 적힌 주소이고 **그 메일의 주인임이 확인된 계정**에만 준다.
// 주소가 같다는 것만으로는 주지 않는다 — 가입은 누구나 아무 주소로나 할 수 있다.
// 메일 소유는 Google 로그인, 비밀번호 재설정 완료, 서버에서 실행하는 확인 명령(src/scripts/verifyEmail.js)으로 확인된다.
// 목록을 보고 켜는 곳은 여기 하나다 — 그 계정이 로그인 · 가입할 때 부른다. (서버에서 실행하는 테스트용 명령 grantTestAdmin 은 @example.com 계정에 따로 켜고,
// 백업 복원은 백업에 적힌 값을 그대로 쓴 뒤 목록에 없는 표시를 끈다.) 목록에서 빠진 계정의 표시는 그 계정의 다음 로그인 때 여기서 꺼지고,
// 서버를 올릴 때와 백업을 복원한 뒤에도 꺼진다 (#1454 — migrations/verifyExistingAdmins 의 demoteUnlistedAdmins).
userSchema.methods.updateAdminStatus = async function() {
  // 목록을 읽는 곳은 utils/adminEmails 하나다 (소문자로 맞춰 견준다)
  const isAdminNow = this.isEmailVerified === true && isListedAdminEmail(this.email);
  // 관리자 표시가 꺼져 일반 사용자가 되는 계정은 기본 그룹에 넣는다 (#1460) — 가입한 일반 사용자가 기본 그룹에 들어가는 것과 같다.
  // 서버를 올릴 때 꺼지는 계정도 같다 (migrations/verifyExistingAdmins 의 demoteUnlistedAdmins).
  // 기본 그룹은 문서를 고치기 전에 찾는다 — 찾다가 실패하면 문서는 읽은 그대로다
  const defaultGroup = this.isAdmin === true && !isAdminNow ? await Group.findDefault() : null;
  this.isAdmin = isAdminNow;
  if (defaultGroup) {
    const stored = Array.isArray(this.groupIds) ? [...this.groupIds] : [];
    const kept = stored.filter((id) => id !== null && id !== undefined);
    if (Array.isArray(this.groupIds) && kept.length === stored.length) {
      // 목록에 더하는 쓰기($addToSet)로 나간다 — 같은 계정의 두 요청이 겹쳐도 한 번만 들어간다
      this.groupIds.addToSet(defaultGroup._id);
    } else {
      // 저장된 목록이 목록이 아니거나 빈 원소가 든 문서 — 빈 원소를 빼고 기본 그룹을 더해 목록을 통째로 다시 쓴다
      this.groupIds = kept.some((id) => String(id) === String(defaultGroup._id)) ? kept : [...kept, defaultGroup._id];
    }
  }
  // TEST_AUTO_ADMIN_DOMAIN 백도어 제거됨 (#379). dev 환경도 alpha 도메인으로 외부 노출되는 구조라
  // 도메인 기반 자동 admin 승격은 공격 표면이 됨. E2E 테스트는 후속 작업에서 별도 안전 경로로 재설계 필요.
  // 관리자는 자동으로 승인됨
  if (this.isAdmin && this.approvalStatus === 'pending') {
    this.approvalStatus = 'approved';
    this.approvedAt = new Date();
  }
  return this.save();
};

/**
 * 이 계정에 지금까지 발급한 로그인 토큰을 전부 못 쓰게 한다 — **이 문서를 저장할 때 같은 쓰기에서** 번호를 올린다.
 * 비밀번호나 승인 상태를 바꾸는 저장과 번호 올리기가 따로면, 앞의 것만 되고 뒤의 것이 실패했을 때 옛 토큰이 살아남는다.
 * 읽어 둔 값을 다시 쓰는 것이 아니라 DB 에서 더하므로($inc) 동시에 두 번 올려도 둘 다 반영된다.
 * 저장은 호출하는 쪽이 한다.
 */
userSchema.methods.revokeAllSessionsOnSave = function() {
  this.$inc('tokenVersion', 1);
};

userSchema.methods.approve = function(approvedByUserId) {
  this.approvalStatus = 'approved';
  this.approvedBy = approvedByUserId;
  this.approvedAt = new Date();
  return this.save();
};

userSchema.methods.reject = function(rejectedByUserId) {
  // 거절했다가 다시 승인해도 그 전에 발급한 로그인 토큰이 살아나지 않게, 거절과 같은 쓰기에서 끊는다 (#1413)
  this.revokeAllSessionsOnSave();
  this.approvalStatus = 'rejected';
  this.approvedBy = rejectedByUserId;
  this.approvedAt = new Date();
  return this.save();
};

userSchema.methods.updateLastLogin = function() {
  this.lastLogin = new Date();
  return this.save();
};

userSchema.methods.comparePassword = async function(candidatePassword) {
  if (!this.password) return false;
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.isGoogleUser = function() {
  return this.authProvider === 'google' && !!this.googleId;
};

userSchema.methods.isLocalUser = function() {
  return this.authProvider === 'local' && !!this.password;
};

userSchema.methods.createPasswordResetToken = function() {
  // Generate a random token
  const resetToken = crypto.randomBytes(32).toString('hex');

  // Hash the token and store it in the database
  this.passwordResetToken = crypto
    .createHash('sha256')
    .update(resetToken)
    .digest('hex');

  // Set expiration to 1 hour from now
  this.passwordResetExpires = Date.now() + 60 * 60 * 1000;

  // Return the unhashed token to send via email
  return resetToken;
};

userSchema.methods.clearPasswordResetToken = function() {
  this.passwordResetToken = undefined;
  this.passwordResetExpires = undefined;
};

userSchema.statics.CREDENTIAL_FIELDS = CREDENTIAL_FIELDS;
userSchema.statics.SAFE_SELECT = SAFE_SELECT;

module.exports = mongoose.model('User', userSchema);
