const mongoose = require('mongoose');
const { encryptSecret, decryptSecret } = require('../utils/secretCrypto');

/**
 * 시스템 전역 설정 모델
 * 단일 문서로 관리 (key: 'global')
 */
const systemSettingsSchema = new mongoose.Schema({
  key: {
    type: String,
    required: true,
    unique: true,
    default: 'global'
  },
  lora: {
    // NSFW 이미지 필터링 설정
    nsfwFilter: {
      type: Boolean,
      default: true
    },
    // NSFW 모델 (베이스 모델 / LoRA) 필터링 설정 (#339)
    // 이전 이름: nsfwLoraFilter (legacy fallback 으로 읽음)
    nsfwModelFilter: {
      type: Boolean,
      default: true
    },
    // legacy field — #339 이전. nsfwModelFilter 로 마이그레이션 후 제거 예정
    nsfwLoraFilter: {
      type: Boolean,
      default: true
    },
    // legacy field — #293 Phase B 에서 settings.external.civitaiApiKey 로 이전.
    // 마이그레이션 후에도 fallback 으로 유지하다가 후속 cleanup 에서 제거.
    civitaiApiKey: {
      type: String,
      default: null
    }
  },
  // 외부 서비스 통합 설정 (#293 Phase B) — Civitai 등 외부 API.
  // 베이스 모델 / LoRA 양쪽 서비스가 공유 사용.
  external: {
    civitaiApiKey: {
      type: String,
      default: null
    }
  },
  // 작업 히스토리 (#1348) — 히스토리 기록을 어느 규칙(판)까지 만들어 두었는가.
  // 서버가 뜰 때 지금 코드의 판(services/historyKinds 의 ROW_VERSION)과 다르면 원본에서 맞추고, 같으면 건너뛴다
  history: {
    builtVersion: {
      type: Number,
      default: 0
    }
  }
}, {
  timestamps: true
});

/**
 * 전역 설정 조회 또는 생성
 */
systemSettingsSchema.statics.getGlobal = async function() {
  let settings = await this.findOne({ key: 'global' });
  if (!settings) {
    settings = new this({ key: 'global' });
    await settings.save();
  }
  return settings;
};

/**
 * LoRA 설정 업데이트
 */
systemSettingsSchema.statics.updateLoraSettings = async function(updates) {
  const settings = await this.getGlobal();

  if (updates.nsfwFilter !== undefined) {
    settings.lora.nsfwFilter = updates.nsfwFilter;
  }
  if (updates.nsfwModelFilter !== undefined) {
    settings.lora.nsfwModelFilter = updates.nsfwModelFilter;
    // legacy 필드도 동시 갱신 (다른 곳에서 아직 읽을 가능성 대비)
    settings.lora.nsfwLoraFilter = updates.nsfwModelFilter;
  }
  if (updates.nsfwLoraFilter !== undefined) {
    settings.lora.nsfwLoraFilter = updates.nsfwLoraFilter;
  }
  if (updates.civitaiApiKey !== undefined) {
    // #293 Phase B — 새 위치 우선, legacy 도 동기 갱신 (다른 코드 fallback 대비)
    // #594 — at-rest 암호화 후 저장
    const v = updates.civitaiApiKey ? encryptSecret(updates.civitaiApiKey) : null;
    settings.external.civitaiApiKey = v;
    settings.lora.civitaiApiKey = v;
  }

  await settings.save();
  return settings;
};

/**
 * Civitai API 키 조회 — settings.external.civitaiApiKey 우선, legacy settings.lora.civitaiApiKey
 * fallback, 마지막으로 환경변수 (#293 Phase B)
 */
systemSettingsSchema.statics.getCivitaiApiKey = async function() {
  const settings = await this.getGlobal();
  // #594 — at-rest 암호화된 값 복호화 (평문/legacy 는 그대로 반환)
  return (
    decryptSecret(settings.external?.civitaiApiKey) ||
    decryptSecret(settings.lora?.civitaiApiKey) ||
    process.env.CIVITAI_API_KEY ||
    null
  );
};

/**
 * NSFW 필터 설정 조회
 */
systemSettingsSchema.statics.getNsfwFilter = async function() {
  const settings = await this.getGlobal();
  return settings.lora.nsfwFilter;
};

module.exports = mongoose.model('SystemSettings', systemSettingsSchema);
