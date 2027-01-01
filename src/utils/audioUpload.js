const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { probe, commandDidNotFinish } = require('./ffmpegRun');
const { errorMessage } = require('./logError');

// 참조 오디오 업로드 (#772) — videoUpload.js 와 같은 구조.
// diskStorage 를 쓰는 이유도 동일하다 (긴 오디오가 Node 힙에 통째로 올라가는 것을 피한다).
// 재인코딩 없음(원본 보존) — 메타데이터는 ffprobe. 썸네일은 없다.

const ALLOWED_AUDIO_TYPES = [
  'audio/mpeg',   // mp3
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
  'audio/x-flac',
  'audio/ogg',
  'audio/mp4',    // m4a
  'audio/aac'
];

const AUDIO_EXT_BY_MIME = {
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/flac': '.flac',
  'audio/x-flac': '.flac',
  'audio/ogg': '.ogg',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac'
};

// 이미지·비디오와 같은 상한을 쓴다 (#813) — MAX_FILE_SIZE 단일 설정
const { MAX_FILE_SIZE: MAX_AUDIO_SIZE, UploadUnreadableError, uploadCheckUnavailable, deleteFile } = require('./fileUpload');

// 이미지·비디오와 같은 reference/ 서브디렉토리 — files.js allowlist·백업/무결성 스캔 재사용
const REFERENCE_SUBDIR = 'reference';

const referenceDir = () => {
  const dir = path.join(process.env.UPLOAD_PATH || './uploads', REFERENCE_SUBDIR);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
};

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    try {
      cb(null, referenceDir());
    } catch (err) {
      cb(err);
    }
  },
  filename: (req, file, cb) => {
    // 확장자는 표에서만 고른다 (#1460) — 요청이 보낸 파일 이름에서 가져오지 않는다. fileFilter 를 지난 형식은 모두 표에 있다
    if (!Object.prototype.hasOwnProperty.call(AUDIO_EXT_BY_MIME, file.mimetype)) {
      return cb(new UploadUnreadableError('지원하지 않는 오디오 형식입니다.'));
    }
    return cb(null, `${uuidv4()}${AUDIO_EXT_BY_MIME[file.mimetype]}`);
  }
});

const fileFilter = (req, file, cb) => {
  if (!ALLOWED_AUDIO_TYPES.includes(file.mimetype)) {
    // status 400 — 없으면 500 으로 은닉된다 (#842)
    const err = new Error(`지원하지 않는 오디오 형식입니다 (${file.mimetype || '알 수 없음'}). MP3·WAV·FLAC·OGG·M4A·AAC 만 업로드할 수 있습니다.`);
    err.status = 400;
    return cb(err, false);
  }
  cb(null, true);
};

const audioUpload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_AUDIO_SIZE
  }
});

// ffprobe 로 읽는 항목 — 첫 오디오 스트림 하나
const AUDIO_ENTRIES = 'stream=codec_name,sample_rate,channels:format=duration,format_name';
const readAudio = (filePath) => probe(filePath, AUDIO_ENTRIES, { selectStreams: 'a:0' });

// ffprobe 가 읽은 것 → 오디오 문서의 metadata
const audioMetadataOf = ({ streams, format }) => {
  const stream = streams[0] || {};
  return {
    duration: format.duration ? Math.round(parseFloat(format.duration) * 100) / 100 : undefined,
    sampleRate: stream.sample_rate ? parseInt(stream.sample_rate, 10) : undefined,
    channels: stream.channels,
    codec: stream.codec_name,
    format: format.format_name
  };
};

// 저장된 오디오의 메타데이터 (결과물 저장). 읽지 못하면 빈 객체 — 부르는 쪽이 메타데이터 없이 계속한다
const probeAudioMetadata = async (filePath) => {
  try {
    return audioMetadataOf(await readAudio(filePath));
  } catch (error) {
    console.warn(`⚠️ ffprobe failed, saving audio without metadata: ${errorMessage(error)}`);
    return {};
  }
};

/**
 * 디스크에 받은 오디오 파일을 확인하고 UploadedAudio 문서에 넣을 값을 돌려준다.
 * 받은 파일을 그 확장자의 형식으로 읽어 소리가 들어 있는지 본다 (#1460). 읽지 못하거나 소리가 없으면 그 파일을 지우고 던진다.
 * @returns {Promise<{ data: object, files: string[] }>} data — 문서에 넣을 값, files — 디스크에 남긴 파일의 경로
 */
const processUploadedAudio = async (file) => {
  try {
    let read;
    try {
      read = await readAudio(file.path);
    } catch (error) {
      console.warn(`⚠️ 올린 오디오를 읽지 못했다: ${errorMessage(error)}`);
      if (commandDidNotFinish(error)) throw uploadCheckUnavailable();
      throw new UploadUnreadableError('오디오 파일의 내용을 읽지 못했습니다. 손상된 파일이거나, 내용이 파일의 형식과 다릅니다.');
    }
    if (read.streams.length === 0) {
      throw new UploadUnreadableError('소리가 들어 있지 않은 파일입니다.');
    }

    return {
      data: {
        filename: file.filename,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        path: file.path,
        url: `/uploads/${REFERENCE_SUBDIR}/${file.filename}`,
        metadata: audioMetadataOf(read)
      },
      files: [file.path]
    };
  } catch (error) {
    await deleteFile(file.path);
    throw error;
  }
};

module.exports = {
  audioUpload,
  fileFilter,   // 테스트용 (#842)
  processUploadedAudio,
  probeAudioMetadata,
  ALLOWED_AUDIO_TYPES,
  AUDIO_EXT_BY_MIME,   // 테스트용 (#1460) — 붙이는 확장자마다 읽는 형식이 정해져 있는지 본다
  MAX_AUDIO_SIZE
};
