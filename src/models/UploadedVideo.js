const mongoose = require('mongoose');
const { signedAddressJSON } = require('../utils/mediaAddress');

// 참조용 업로드 비디오 (#753) — UploadedImage 와 대칭.
// 워크플로우(MiniMax H3 등 비디오 참조 모델)의 video 필드 입력으로 사용된다.
const uploadedVideoSchema = new mongoose.Schema({
  filename: {
    type: String,
    required: true
  },
  originalName: {
    type: String,
    required: true
  },
  mimeType: {
    type: String,
    required: true
  },
  size: {
    type: Number,
    required: true
  },
  path: {
    type: String,
    required: true
  },
  url: {
    type: String,
    required: true
  },
  thumbnailUrl: {
    type: String,
    default: null
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  metadata: {
    width: Number,
    height: Number,
    duration: Number, // seconds
    frameRate: Number,
    codec: String,
    format: String,
    hasAudio: Boolean  // 오디오 트랙 유무 (#859) — 구 레코드는 미상(undefined)
  },
  tags: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Tag'
  }],
  isReferenced: {
    type: Boolean,
    default: false
  },
  referencedBy: [{
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ImageGenerationJob'
    },
    addedAt: {
      type: Date,
      default: Date.now
    }
  }]
}, {
  timestamps: true,
  // 응답 본문을 만드는 동안 글로 바뀔 때 `url` · `thumbnailUrl` 이 서명 주소로 나간다 (#1419, utils/mediaAddress).
  // 문서 자체 · toObject() · lean() 조회 · 백업에는 저장된 경로 그대로다
  toJSON: signedAddressJSON
});

uploadedVideoSchema.methods.addReference = function(jobId) {
  this.isReferenced = true;
  this.referencedBy.push({ jobId });
  return this.save();
};

uploadedVideoSchema.methods.removeReference = function(jobId) {
  this.referencedBy = this.referencedBy.filter(ref => !ref.jobId.equals(jobId));
  this.isReferenced = this.referencedBy.length > 0;
  return this.save();
};

uploadedVideoSchema.index({ userId: 1, createdAt: -1 });
uploadedVideoSchema.index({ filename: 1 });

module.exports = mongoose.model('UploadedVideo', uploadedVideoSchema);
