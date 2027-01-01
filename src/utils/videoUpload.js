const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const { generateVideoThumbnail } = require('./videoThumbnail');
const { probe, convert, commandDidNotFinish } = require('./ffmpegRun');
const { errorMessage, val } = require('./logError');

// 참조 비디오 업로드 (#753).
// 이미지(fileUpload.js)와 달리 memoryStorage 를 쓰지 않는다 — 수십~수백 MB 가
// Node 힙에 통째로 올라가는 것을 피하기 위해 diskStorage 로 최종 경로에 직접 기록.
// 재인코딩 없음(원본 보존) — 메타데이터는 ffprobe, 포스터는 기존 videoThumbnail.js.

// MKV 는 컨테이너만 받고 mp4 로 재포장한다 (#844) — Safari 가 MKV 를 재생하지 못해
// 그대로 저장하면 첨부는 되는데 미리보기가 깨지는 반쪽 지원이 된다.
const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska'];
const VIDEO_EXT_BY_MIME = {
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  'video/x-matroska': '.mkv'
};
// 이미지와 같은 상한을 쓴다 (#813) — MAX_FILE_SIZE 단일 설정
const { MAX_FILE_SIZE: MAX_VIDEO_SIZE, UploadUnreadableError, uploadCheckUnavailable, deleteFile } = require('./fileUpload');

// 이미지와 같은 reference/ 서브디렉토리 사용 — files.js allowlist·백업/무결성 스캔 재사용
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
    // 확장자는 표에서만 고른다 (#1460) — 요청이 보낸 파일 이름에서 가져오지 않는다.
    // 표에 없는 형식으로 여기까지 오는 것은 fileFilter 가 이름으로 통과시킨 MKV 다
    const ext = Object.prototype.hasOwnProperty.call(VIDEO_EXT_BY_MIME, file.mimetype) ? VIDEO_EXT_BY_MIME[file.mimetype] : '.mkv';
    cb(null, `${uuidv4()}${ext}`);
  }
});

const fileFilter = (req, file, cb) => {
  // 브라우저는 MKV 의 mimetype 을 모른다 — Chrome 이 application/octet-stream 으로
  // 보내는 것을 실측으로 확인 (#844). mimetype 이 generic 일 때는 확장자로 판정한다.
  // 내용은 저장한 뒤 processUploadedVideo 가 확장자의 형식으로 읽어 확인한다 (#1460).
  const genericMime = !file.mimetype || file.mimetype === 'application/octet-stream';
  const mkvByName = /\.mkv$/i.test(file.originalname || '');
  if (genericMime && mkvByName) return cb(null, true);
  if (!ALLOWED_VIDEO_TYPES.includes(file.mimetype)) {
    // status 400 을 명시한다 (#842). 없으면 errorHandler 가 500 으로 취급해 메시지를 숨기고,
    // 사용자에게는 "Internal server error" 만 남는다. 수신 mimetype 을 함께 적어
    // "왜 거부됐나" 를 사용자·로그 양쪽이 알 수 있게 한다.
    const err = new Error(`지원하지 않는 영상 형식입니다 (${file.mimetype || '알 수 없음'}). MP4·WebM·MOV·MKV 만 업로드할 수 있습니다.`);
    err.status = 400;
    return cb(err, false);
  }
  cb(null, true);
};

const videoUpload = multer({
  storage,
  fileFilter,
  limits: {
    fileSize: MAX_VIDEO_SIZE
  }
});

// ffprobe 로 읽는 항목. 전 스트림을 조회한다 (#859) — 오디오 트랙 유무(hasAudio)까지 본다
const VIDEO_ENTRIES = 'stream=codec_type,width,height,codec_name,avg_frame_rate:format=duration,format_name';

// ffprobe 가 읽은 것 → 영상 문서의 metadata
const videoMetadataOf = ({ streams, format }) => {
  const stream = streams.find((s) => s.codec_type === 'video') || {};
  let frameRate;
  if (typeof stream.avg_frame_rate === 'string' && stream.avg_frame_rate !== '0/0') {
    const [num, den] = stream.avg_frame_rate.split('/').map(Number);
    if (den) frameRate = Math.round((num / den) * 100) / 100;
  }
  return {
    width: stream.width,
    height: stream.height,
    duration: format.duration ? Math.round(parseFloat(format.duration) * 100) / 100 : undefined,
    frameRate,
    codec: stream.codec_name,
    format: format.format_name,
    hasAudio: streams.some((s) => s.codec_type === 'audio')
  };
};

// 저장된 영상의 메타데이터 (결과물 저장 · 옛 문서의 소리 트랙 확인). 읽지 못하면 빈 객체 — 부르는 쪽이 메타데이터 없이 계속한다
const probeVideoMetadata = async (filePath) => {
  try {
    return videoMetadataOf(await probe(filePath, VIDEO_ENTRIES));
  } catch (error) {
    console.warn(`⚠️ ffprobe failed, saving video without metadata: ${errorMessage(error)}`);
    return {};
  }
};

// 올린 파일을 영상으로 읽는다 (#1460). 읽지 못하거나 영상이 들어 있지 않으면 던진다 — 그 파일은 저장하지 않는다
const readUploadedVideo = async (filePath) => {
  let read;
  try {
    read = await probe(filePath, VIDEO_ENTRIES);
  } catch (error) {
    console.warn(`⚠️ 올린 영상을 읽지 못했다: ${errorMessage(error)}`);
    if (commandDidNotFinish(error)) throw uploadCheckUnavailable();
    throw new UploadUnreadableError('영상 파일의 내용을 읽지 못했습니다. 손상된 파일이거나, 내용이 파일의 형식과 다릅니다.');
  }
  if (!read.streams.some((s) => s.codec_type === 'video')) {
    throw new UploadUnreadableError('영상이 들어 있지 않은 파일입니다.');
  }
  return videoMetadataOf(read);
};

// MKV → MP4 재포장 (#844). 재인코딩 없음(-c copy) — 컨테이너만 바꾸므로 수 초 안에 끝난다.
// H.264/AAC 계열(대부분의 ComfyUI 산출물)은 그대로 통과하고, mp4 가 받지 못하는 코덱
// (VP9/Opus 등)은 ffmpeg 이 실패한다 → 400 으로 사유를 알린다 (#842 팝업 경로).
const remuxMkvToMp4 = async (srcPath) => {
  const outPath = srcPath.replace(/\.mkv$/i, '.mp4');
  try {
    await convert(srcPath, outPath, { output: ['-c', 'copy', '-movflags', '+faststart'], timeout: 120000 });
  } catch (error) {
    // 만들다 만 출력 파일은 부른 쪽(processUploadedVideo)이 지운다
    console.warn(`⚠️ MKV remux 실패: ${val(String(error.stderrTail || errorMessage(error)).slice(-200))}`);
    const err = new Error('MKV 영상의 코덱을 MP4 로 재포장할 수 없습니다. H.264/AAC 로 인코딩된 파일이거나 MP4·WebM·MOV 형식을 사용해 주세요.');
    err.status = 400;
    throw err;
  }
  return outPath;
};

/**
 * 디스크에 받은 영상 파일을 확인하고, 메타데이터 · 썸네일을 만들어 UploadedVideo 문서에 넣을 값을 돌려준다.
 *
 * 순서 (#1460): 받은 파일을 그 확장자의 형식으로 읽어 영상인지 먼저 확인한다 → MKV 면 mp4 로 재포장한다 → 썸네일을 만든다.
 * 실패하면 이 함수가 디스크에 둔 파일(받은 파일 포함)을 지우고 던진다.
 * @returns {Promise<{ data: object, files: string[] }>} data — 문서에 넣을 값, files — 디스크에 남긴 파일의 경로
 */
const processUploadedVideo = async (received) => {
  const written = [received.path];
  try {
    let file = received;
    let metadata = await readUploadedVideo(file.path);

    // MKV 는 mp4 로 재포장하고 원본을 지운다 — 이후 단계(메타데이터 · 썸네일 · 문서)는 mp4 파일 기준이다
    if (/\.mkv$/i.test(file.filename)) {
      written.push(file.path.replace(/\.mkv$/i, '.mp4'));
      const mp4Path = await remuxMkvToMp4(file.path);
      await fs.promises.unlink(file.path);
      const stat = await fs.promises.stat(mp4Path);
      file = {
        ...file,
        path: mp4Path,
        filename: path.basename(mp4Path),
        mimetype: 'video/mp4',
        size: stat.size,
      };
      console.log(`🔁 MKV → MP4 재포장 완료: ${val(file.filename)} (${val((stat.size / 1048576).toFixed(1))}MB)`);
      metadata = await readUploadedVideo(file.path);
    }

    const files = [file.path];
    let thumbnailUrl = null;
    const thumbFilename = `${path.parse(file.filename).name}_thumb.jpg`;
    const thumbPath = path.join(referenceDir(), thumbFilename);
    written.push(thumbPath);
    try {
      await generateVideoThumbnail(file.path, thumbPath);
      thumbnailUrl = `/uploads/${REFERENCE_SUBDIR}/${thumbFilename}`;
      files.push(thumbPath);
    } catch (err) {
      // 썸네일은 없어도 된다 — 만들다 만 파일만 지우고 계속한다
      await deleteFile(thumbPath);
      console.warn(`⚠️ Video thumbnail generation failed: ${errorMessage(err)}`);
    }

    return {
      data: {
        filename: file.filename,
        originalName: file.originalname,
        mimeType: file.mimetype,
        size: file.size,
        path: file.path,
        url: `/uploads/${REFERENCE_SUBDIR}/${file.filename}`,
        thumbnailUrl,
        metadata
      },
      files
    };
  } catch (error) {
    for (const filePath of written) await deleteFile(filePath);
    throw error;
  }
};

module.exports = {
  videoUpload,
  remuxMkvToMp4,   // 테스트용 (#844)
  fileFilter,   // 테스트용 (#842)
  processUploadedVideo,
  probeVideoMetadata,
  ALLOWED_VIDEO_TYPES,
  VIDEO_EXT_BY_MIME,   // 테스트용 (#1460) — 붙이는 확장자마다 읽는 형식이 정해져 있는지 본다
  MAX_VIDEO_SIZE,   // = MAX_FILE_SIZE (#813)
};
