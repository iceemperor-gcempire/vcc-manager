const mongoose = require('mongoose');
const { signedAddressJSON } = require('../utils/mediaAddress');

const uploadedImageSchema = new mongoose.Schema({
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
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  metadata: {
    width: Number,
    height: Number,
    format: String,
    colorSpace: String,
    hasAlpha: Boolean,
    orientation: Number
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

uploadedImageSchema.methods.addReference = function(jobId) {
  this.isReferenced = true;
  this.referencedBy.push({ jobId });
  return this.save();
};

uploadedImageSchema.methods.removeReference = function(jobId) {
  this.referencedBy = this.referencedBy.filter(ref => !ref.jobId.equals(jobId));
  this.isReferenced = this.referencedBy.length > 0;
  return this.save();
};

uploadedImageSchema.index({ userId: 1, createdAt: -1 });
uploadedImageSchema.index({ filename: 1 });

module.exports = mongoose.model('UploadedImage', uploadedImageSchema);