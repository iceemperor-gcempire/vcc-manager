/**
 * ffmpeg · ffprobe 를 부르는 자리는 이 파일 하나다 (#1460).
 *
 * 읽을 파일은 **그 파일의 확장자에 해당하는 형식 하나로만** 읽고, 읽는 프로토콜은 파일 하나다.
 * 저장된 영상 · 오디오의 확장자는 서버가 표에서 골라 붙인다 (올린 파일: videoUpload · audioUpload 의 표, 결과물: resultFormats).
 * 아래 표에 없는 확장자의 파일은 읽지 않는다.
 *
 * 형식은 ffmpeg 가 내용으로 알아낸 것이 표의 형식과 같을 때만 읽는다 (`-format_whitelist`). 형식을 강제하는 `-f` 는 쓰지 않는다 —
 * 내용이 그 형식이 아닌 파일도 읽힌다 (컨테이너에서 쟀다: 글 파일을 `-f flac` 으로 열면 스트림이 나온다).
 */
const { execFile } = require('child_process');
const path = require('path');

// 확장자 → ffmpeg 가 그 파일을 읽는 형식(demuxer)의 이름
const READ_FORMAT_OF_EXTENSION = Object.freeze({
  mp4: 'mov',
  mov: 'mov',
  m4a: 'mov',
  webm: 'matroska',
  mkv: 'matroska',
  avi: 'avi',
  mp3: 'mp3',
  wav: 'wav',
  flac: 'flac',
  ogg: 'ogg',
  opus: 'ogg',
  aac: 'aac',
  // ComfyUI 의 움직이는 결과물 — 영상으로 저장된다 (comfyUIService 의 animated)
  gif: 'gif',
  apng: 'apng',
  webp: 'webp_pipe',
});

/** 그 파일을 읽을 형식. 표에 없는 확장자면 null */
function readFormatOf(filePath) {
  const ext = path.extname(String(filePath)).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(READ_FORMAT_OF_EXTENSION, ext) ? READ_FORMAT_OF_EXTENSION[ext] : null;
}

/** 입력 파일 하나를 여는 인자 — 형식과 프로토콜을 정한 뒤의 입력 */
function inputArgs(filePath) {
  const format = readFormatOf(filePath);
  if (!format) throw new Error('이 확장자의 파일을 읽을 형식이 정해져 있지 않습니다');
  return ['-protocol_whitelist', 'file', '-format_whitelist', format, '-i', String(filePath)];
}

// 제한 시간이 지나면 바로 끝낸다 (SIGKILL) — 끝나지 않는 명령을 기다리며 요청이 멈추지 않는다
const run = (tool, args, timeout) =>
  new Promise((resolve, reject) => {
    execFile(tool, args, { timeout, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) {
        error.stderrTail = String(stderr || '').slice(-200);
        return reject(error);
      }
      return resolve(stdout);
    });
  });

/**
 * ffprobe 로 읽은 스트림 · 형식 정보. 읽지 못하면 던진다.
 * @param {string} filePath
 * @param {string} entries `-show_entries` 에 넘길 항목
 * @param {{ selectStreams?: string, timeout?: number }} [options]
 * @returns {Promise<{ streams: object[], format: object }>}
 */
async function probe(filePath, entries, { selectStreams, timeout = 15000 } = {}) {
  const args = ['-v', 'error', ...(selectStreams ? ['-select_streams', selectStreams] : []), '-show_entries', entries, '-of', 'json', ...inputArgs(filePath)];
  const parsed = JSON.parse(await run('ffprobe', args, timeout));
  return {
    streams: Array.isArray(parsed?.streams) ? parsed.streams : [],
    format: parsed?.format && typeof parsed.format === 'object' ? parsed.format : {},
  };
}

/**
 * ffmpeg 로 입력 파일 하나에서 출력 파일 하나를 만든다. 실패하면 던진다 (오류의 `stderrTail` 에 ffmpeg 출력의 끝).
 * @param {string} inputPath
 * @param {string} outPath
 * @param {{ beforeInput?: string[], output?: string[], timeout: number }} options
 */
async function convert(inputPath, outPath, { beforeInput = [], output = [], timeout }) {
  await run('ffmpeg', ['-y', ...beforeInput, ...inputArgs(inputPath), ...output, String(outPath)], timeout);
}

/** 명령이 파일을 다 읽어 보지 못하고 끝났는가 — 실행하지 못했거나(명령이 없다) 제한 시간에 걸려 끝냈다. 파일의 내용 탓이 아니다 */
const commandDidNotFinish = (error) => error?.code === 'ENOENT' || error?.killed === true;

module.exports = { READ_FORMAT_OF_EXTENSION, readFormatOf, inputArgs, probe, convert, commandDidNotFinish };
