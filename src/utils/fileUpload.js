const multer = require('multer');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');
const { v4: uuidv4 } = require('uuid');
const { logError } = require('./logError');

const ALLOWED_IMAGE_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
// 업로드 크기 상한 — 이미지·비디오·오디오 공통 (#813).
// 예전에는 종류마다 따로 뒀는데(이미지 10MB / 비디오 100MB / 오디오 50MB) 나눌 실익이 없었다.
// 참조 비디오는 모델 스펙상 짧다 (MiniMax H3 는 15초가 한계) — 100MB 를 열어둘 이유가 없다.
const MAX_FILE_SIZE = parseInt(process.env.MAX_FILE_SIZE) || 30 * 1024 * 1024; // 30MB

/** 올린 파일의 내용을 그 종류로 읽지 못했다 (#1460) — 400 으로 답하고, 파일도 문서도 남기지 않는다 */
class UploadUnreadableError extends Error {
  constructor(message, code = 'UPLOAD_UNREADABLE') {
    super(message);
    this.name = 'UploadUnreadableError';
    this.status = 400;
    this.code = code;
  }
}
// 서버가 확인을 끝내지 못했다 (확인하는 명령이 제한 시간에 걸렸다 등) — 파일의 내용 탓이 아니다
const uploadCheckUnavailable = () => new UploadUnreadableError('서버가 파일을 확인하지 못했습니다. 잠시 뒤 다시 올려 주세요.', 'UPLOAD_CHECK_UNAVAILABLE');

// 올린 이미지로 받는 형식 — 파일 머리의 서명으로 본다 (#1460). 이 셋이 아닌 내용은 이미지 처리기에 넘기지 않는다
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const uploadedImageKind = (buffer) => {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buffer.length >= 12 && buffer.toString('latin1', 0, 4) === 'RIFF' && buffer.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
};

const MAX_IMAGE_DIMENSION = 4096;
const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  if (!ALLOWED_IMAGE_TYPES.includes(file.mimetype)) {
    // status 400 — 없으면 500 으로 은닉된다 (#842)
    const err = new Error(`지원하지 않는 이미지 형식입니다 (${file.mimetype || '알 수 없음'}). JPEG·PNG·WebP 만 업로드할 수 있습니다.`);
    err.status = 400;
    return cb(err, false);
  }
  cb(null, true);
};

const upload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_FILE_SIZE
  }
});

const processAndSaveImage = async (buffer, originalName, userId, subfolder = 'reference') => {
  if (!uploadedImageKind(buffer)) {
    throw new UploadUnreadableError('이미지 파일의 내용을 읽지 못했습니다. JPEG·PNG·WebP 파일만 올릴 수 있습니다.');
  }

  const uploadDir = path.join(process.env.UPLOAD_PATH || './uploads', subfolder);
  
  if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
  }
  
  // 저장하는 내용은 PNG 다 — 확장자도 PNG 로 붙인다. 요청이 보낸 파일 이름은 저장하는 이름에 쓰지 않는다 (#1460)
  const filename = `${uuidv4()}.png`;
  const filepath = path.join(uploadDir, filename);
  
  const image = sharp(buffer);
  const metadata = await image.metadata();
  
  let processedImage = image;
  
  if (metadata.width > MAX_IMAGE_DIMENSION || metadata.height > MAX_IMAGE_DIMENSION) {
    processedImage = image.resize(MAX_IMAGE_DIMENSION, MAX_IMAGE_DIMENSION, {
      fit: 'inside',
      withoutEnlargement: false
    });
  }
  
  // PNG에 quality를 지정하면 sharp가 최대 256색으로 줄인다. 참조 이미지의 색과 투명도를 보존한다 (#1519).
  const outputBuffer = await processedImage.png({ palette: false }).toBuffer();
  
  const processedMetadata = await sharp(outputBuffer).metadata();

  // 파일은 맨 끝에 쓴다 — 쓰다가 실패하면 쓰다 만 파일을 지우고 던진다
  try {
    await fs.promises.writeFile(filepath, outputBuffer);
  } catch (error) {
    await deleteFile(filepath);
    throw error;
  }
  
  return {
    filename,
    filepath,
    url: `/uploads/${subfolder}/${filename}`,
    size: outputBuffer.length,
    metadata: {
      width: processedMetadata.width,
      height: processedMetadata.height,
      format: processedMetadata.format,
      colorSpace: processedMetadata.space,
      hasAlpha: processedMetadata.hasAlpha,
      orientation: processedMetadata.orientation
    }
  };
};

/**
 * 파일 하나를 지운다 (#1460). 결과는 셋이다: 'deleted' — 지웠다, 'absent' — 이미 없었다, 'failed' — 지우지 못했다 (로그에 남긴다).
 * 던지지 않는다
 */
const removeFile = async (filepath) => {
  if (!filepath) return 'absent';
  try {
    await fs.promises.unlink(filepath);
    return 'deleted';
  } catch (error) {
    if (error?.code === 'ENOENT') return 'absent';
    logError(`Error deleting file:`, error);
    return 'failed';
  }
};

/** 파일 하나를 지운다. 지웠으면 true — 이미 없었거나 지우지 못했으면 false (둘을 가려야 하는 자리는 removeFile 을 쓴다) */
const deleteFile = async (filepath) => (await removeFile(filepath)) === 'deleted';

/**
 * DB 의 `/uploads/...` URL 을 디스크 경로로 변환. uploads 밖(비정상)은 null.
 *
 * 정합성 검사(integrityService)와 삭제 경로(mediaFileCleanup)가 같은 변환을 해야 한다 —
 * 한쪽만 다르게 계산하면 "지웠다고 보고했는데 남는" 또는 그 반대가 된다. 모델을 참조하지
 * 않는 순수 함수라 여기(util)에 둔다 (서비스에 두면 순환 참조가 생긴다).
 */
const uploadUrlToDiskPath = (url, uploadRoot) => {
  if (!url || typeof url !== 'string') return null;
  const normalized = url.split('?')[0];
  if (!normalized.startsWith('/uploads/')) return null;
  const rel = normalized.slice('/uploads/'.length);
  if (rel.includes('..') || rel.includes('\0')) return null;
  return path.join(uploadRoot, rel);
};

const getImageInfo = async (filepath) => {
  try {
    const metadata = await sharp(filepath).metadata();
    const stats = await fs.promises.stat(filepath);
    
    return {
      metadata: {
        width: metadata.width,
        height: metadata.height,
        format: metadata.format,
        colorSpace: metadata.space,
        hasAlpha: metadata.hasAlpha,
        orientation: metadata.orientation
      },
      size: stats.size
    };
  } catch (error) {
    logError(`Error getting image info:`, error);
    return null;
  }
};

const validateImageDimensions = (metadata, minWidth = 64, minHeight = 64, maxWidth = MAX_IMAGE_DIMENSION, maxHeight = MAX_IMAGE_DIMENSION) => {
  if (!metadata.width || !metadata.height) {
    return { valid: false, error: 'Invalid image dimensions' };
  }
  
  if (metadata.width < minWidth || metadata.height < minHeight) {
    return { valid: false, error: `Image too small. Minimum size: ${minWidth}x${minHeight}` };
  }
  
  if (metadata.width > maxWidth || metadata.height > maxHeight) {
    return { valid: false, error: `Image too large. Maximum size: ${maxWidth}x${maxHeight}` };
  }
  
  return { valid: true };
};

const createThumbnail = async (inputPath, outputPath, size = 256) => {
  try {
    await sharp(inputPath)
      .resize(size, size, {
        fit: 'cover',
        withoutEnlargement: false
      })
      .png()
      .toFile(outputPath);
    
    return true;
  } catch (error) {
    logError(`Error creating thumbnail:`, error);
    return false;
  }
};

module.exports = {
  upload,
  UploadUnreadableError,
  uploadCheckUnavailable,
  uploadedImageKind,
  fileFilter: fileFilter,   // 테스트용 (#842)
  processAndSaveImage,
  deleteFile,
  removeFile,
  getImageInfo,
  validateImageDimensions,
  createThumbnail,
  uploadUrlToDiskPath,
  ALLOWED_IMAGE_TYPES,
  MAX_FILE_SIZE
};
