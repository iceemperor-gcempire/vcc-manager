/**
 * 올린 영상 · 오디오는 내용을 먼저 읽어 확인한 뒤에 다룬다 (#1460)
 *
 * - ffmpeg · ffprobe 를 부르는 자리는 `utils/ffmpegRun.js` 하나이고, 파일을 그 확장자의 형식 하나로만 읽는다
 * - 올린 파일을 영상(오디오)으로 읽지 못하면 400 이고, 파일을 남기지 않는다. 읽은 뒤에만 재포장 · 썸네일로 넘어간다
 * - 저장하는 파일의 확장자는 서버의 표에서 고른다. 요청이 보낸 파일 이름은 저장하는 이름에 쓰지 않는다
 *
 * ffmpeg 가 그 인자로 실제로 무엇을 읽고 거절하는지는 여기서 보지 않는다 (외부 명령을 흉내 낸다) — 컨테이너에서 실제 파일로 확인한다.
 */
jest.mock('child_process', () => ({ execFile: jest.fn() }));

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { execFile } = require('child_process');
const ffmpegRun = require('../utils/ffmpegRun');
const { READ_FORMAT_OF_EXTENSION, readFormatOf, inputArgs, probe, convert } = ffmpegRun;
const videoUploadModule = require('../utils/videoUpload');
const audioUploadModule = require('../utils/audioUpload');
const { processAndSaveImage, UploadUnreadableError } = require('../utils/fileUpload');
const { generateVideoThumbnail } = require('../utils/videoThumbnail');
const { MIME_TO_EXTENSION, DEFAULT_EXTENSION } = require('../utils/resultFormats');

const { processUploadedVideo, probeVideoMetadata, videoUpload, VIDEO_EXT_BY_MIME } = videoUploadModule;
const { processUploadedAudio, probeAudioMetadata, audioUpload, AUDIO_EXT_BY_MIME } = audioUploadModule;

const VIDEO_JSON = JSON.stringify({
  streams: [
    { codec_type: 'video', width: 64, height: 48, codec_name: 'h264', avg_frame_rate: '5/1' },
    { codec_type: 'audio', codec_name: 'aac' },
  ],
  format: { duration: '1.004000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
});
const AUDIO_ONLY_JSON = JSON.stringify({ streams: [{ codec_type: 'audio', codec_name: 'mp3' }], format: { duration: '1.0', format_name: 'mp3' } });
const AUDIO_JSON = JSON.stringify({ streams: [{ codec_name: 'mp3', sample_rate: '44100', channels: 2 }], format: { duration: '2.5', format_name: 'mp3' } });
const NO_STREAM_JSON = JSON.stringify({ streams: [], format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2' } });

let dir;
let reference;
let savedUploadPath;

/** 외부 명령의 답을 정한다 — script(tool, args) 가 글을 돌려주면 성공, Error 를 돌려주면 실패. ffmpeg 가 성공하면 출력 파일을 만든다 */
const answer = (script) => {
  execFile.mockImplementation((tool, args, _options, done) => {
    const out = script(tool, args);
    if (out instanceof Error) return done(out, '', 'stderr 의 글');
    if (tool === 'ffmpeg') fs.writeFileSync(args[args.length - 1], 'made');
    return done(null, out || '', '');
  });
};
const calls = () => execFile.mock.calls.map(([tool, args]) => ({ tool, args, input: args[args.indexOf('-i') + 1] }));
const received = (name, mimetype) => {
  const filePath = path.join(reference, name);
  fs.writeFileSync(filePath, 'bytes');
  return { fieldname: 'video', originalname: `보낸 이름-${name}`, filename: name, path: filePath, mimetype, size: 5 };
};
const filesLeft = () => fs.readdirSync(reference).sort();
/** 그 호출이 입력을 확장자의 형식 하나 · 파일 프로토콜로 여는가 */
const expectRestricted = ({ args, input }) => {
  const at = args.indexOf('-i');
  expect(args.slice(at - 4, at + 2)).toEqual(['-protocol_whitelist', 'file', '-format_whitelist', readFormatOf(input), '-i', input]);
  expect(args.filter((arg) => arg === '-i')).toHaveLength(1);
};

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcc-upload-check-'));
  reference = path.join(dir, 'reference');
  fs.mkdirSync(reference);
  savedUploadPath = process.env.UPLOAD_PATH;
  process.env.UPLOAD_PATH = dir;
});
afterEach(() => {
  jest.restoreAllMocks();
  if (savedUploadPath === undefined) delete process.env.UPLOAD_PATH; else process.env.UPLOAD_PATH = savedUploadPath;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('파일은 그 확장자의 형식 하나로만 읽는다', () => {
  test.each(Object.entries(READ_FORMAT_OF_EXTENSION))('.%s → %s', (ext, format) => {
    expect(inputArgs(`/x/a.${ext}`)).toEqual(['-protocol_whitelist', 'file', '-format_whitelist', format, '-i', `/x/a.${ext}`]);
    expect(readFormatOf(`/x/a.${ext.toUpperCase()}`)).toBe(format);
  });

  test.each([
    ['/x/a.html'], ['/x/a.txt'], ['/x/a.m3u8'], ['/x/a.ffconcat'], ['/x/a.gif'], ['/x/a.bin'], ['/x/a'], ['/x/.mp4'],
    ['/x/a.constructor'], ['/x/a.toString'], ['/x/a.__proto__'], ['/x/a.mp4.txt'],
  ])('표에 없는 확장자 %s 의 파일은 읽지 않는다 — 외부 명령을 부르지 않는다', async (filePath) => {
    expect(readFormatOf(filePath)).toBeNull();
    expect(() => inputArgs(filePath)).toThrow('읽을 형식이 정해져 있지 않습니다');
    await expect(probe(filePath, 'format=duration')).rejects.toThrow('읽을 형식이 정해져 있지 않습니다');
    await expect(convert(filePath, '/x/out.jpg', { timeout: 1000 })).rejects.toThrow('읽을 형식이 정해져 있지 않습니다');
    expect(execFile).not.toHaveBeenCalled();
  });

  test('ffprobe 의 인자 — 고르는 스트림 · 항목 · JSON 출력 뒤에 형식을 정한 입력이 온다', async () => {
    answer(() => VIDEO_JSON);
    const read = await probe('/x/a.webm', 'format=duration', { selectStreams: 'a:0' });
    expect(execFile.mock.calls[0][0]).toBe('ffprobe');
    expect(execFile.mock.calls[0][1]).toEqual(['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'format=duration', '-of', 'json',
      '-protocol_whitelist', 'file', '-format_whitelist', 'matroska', '-i', '/x/a.webm']);
    expect(execFile.mock.calls[0][2]).toEqual({ timeout: 15000 });
    expect(read.streams).toHaveLength(2);
    expect(read.format.format_name).toBe('mov,mp4,m4a,3gp,3g2,mj2');
  });

  test('ffmpeg 의 인자 — 입력 앞의 인자, 형식을 정한 입력, 출력 인자, 출력 파일의 순서다', async () => {
    answer(() => '');
    const out = path.join(dir, 'out.jpg');
    await convert('/x/a.mkv', out, { beforeInput: ['-ss', '0'], output: ['-frames:v', '1'], timeout: 4321 });
    expect(execFile.mock.calls[0][0]).toBe('ffmpeg');
    expect(execFile.mock.calls[0][1]).toEqual(['-y', '-ss', '0', '-protocol_whitelist', 'file', '-format_whitelist', 'matroska', '-i', '/x/a.mkv', '-frames:v', '1', out]);
    expect(execFile.mock.calls[0][2]).toEqual({ timeout: 4321 });
  });

  test.each([
    ['JSON 이 아닌 글', 'not json'],
    ['빈 글', ''],
  ])('ffprobe 가 %s 을 내면 던진다', async (_name, stdout) => {
    answer(() => stdout);
    await expect(probe('/x/a.mp4', 'format=duration')).rejects.toThrow();
  });

  test.each([
    ['스트림 · 형식이 없는 JSON', '{}'],
    ['null', 'null'],
    ['스트림이 목록이 아닌 JSON', '{"streams":"x","format":7}'],
  ])('ffprobe 가 %s 을 내면 빈 스트림 목록 · 빈 형식으로 읽는다', async (_name, stdout) => {
    answer(() => stdout);
    await expect(probe('/x/a.mp4', 'format=duration')).resolves.toEqual({ streams: [], format: {} });
  });

  test('외부 명령이 실패하면 그 오류로 던지고, 오류에 stderr 의 끝을 붙인다', async () => {
    answer(() => new Error('exit 1'));
    await expect(probe('/x/a.mp4', 'format=duration')).rejects.toMatchObject({ message: 'exit 1', stderrTail: 'stderr 의 글' });
    await expect(convert('/x/a.mp4', path.join(dir, 'o.jpg'), { timeout: 1 })).rejects.toMatchObject({ message: 'exit 1', stderrTail: 'stderr 의 글' });
  });
});

describe('서버가 붙이는 영상 · 오디오 확장자마다 읽는 형식이 정해져 있다', () => {
  const stored = [
    ...Object.values(VIDEO_EXT_BY_MIME).map((ext) => ['올린 영상', ext.replace(/^\./, '')]),
    ['올린 영상 (재포장한 MKV)', 'mp4'],
    ...Object.values(AUDIO_EXT_BY_MIME).map((ext) => ['올린 오디오', ext.replace(/^\./, '')]),
    ...Object.entries(MIME_TO_EXTENSION).filter(([mime]) => /^(video|audio)\//.test(mime)).map(([mime, ext]) => [`결과물 ${mime}`, ext]),
    ['결과물 영상의 기본 확장자', DEFAULT_EXTENSION.video],
    ['결과물 오디오의 기본 확장자', DEFAULT_EXTENSION.audio],
  ];

  test('견줄 확장자가 표마다 있다', () => {
    expect(Object.keys(VIDEO_EXT_BY_MIME).length).toBeGreaterThan(0);
    expect(Object.keys(AUDIO_EXT_BY_MIME).length).toBeGreaterThan(0);
    expect(stored.filter(([name]) => name.startsWith('결과물 video/')).length).toBeGreaterThan(0);
    expect(stored.filter(([name]) => name.startsWith('결과물 audio/')).length).toBeGreaterThan(0);
  });

  test.each(stored)('%s — .%s', (_name, ext) => {
    expect(readFormatOf(`/x/a.${ext}`)).toEqual(expect.any(String));
  });
});

describe('외부 명령을 부르는 자리는 ffmpegRun 하나다 (소스 검사)', () => {
  const SRC = path.join(__dirname, '..');
  const sources = [];
  const walk = (folder) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') walk(full); }
      else if (entry.name.endsWith('.js')) sources.push([path.relative(SRC, full), fs.readFileSync(full, 'utf8')]);
    }
  };
  walk(SRC);

  test('소스를 읽었다', () => {
    expect(sources.length).toBeGreaterThan(100);
    expect(sources.map(([name]) => name)).toContain(path.join('utils', 'ffmpegRun.js'));
  });

  test('child_process 를 쓰는 파일은 utils/ffmpegRun.js 뿐이다', () => {
    expect(sources.filter(([, text]) => /child_process/.test(text)).map(([name]) => name)).toEqual([path.join('utils', 'ffmpegRun.js')]);
  });

  test("'ffmpeg' · 'ffprobe' 를 명령 이름으로 적은 파일은 utils/ffmpegRun.js 뿐이다", () => {
    expect(sources.filter(([, text]) => /['"`]ff(mpeg|probe)['"`]/.test(text)).map(([name]) => name)).toEqual([path.join('utils', 'ffmpegRun.js')]);
  });

  test('그 파일에서 외부 명령을 부르는 줄은 하나이고, 입력을 여는 인자를 만드는 줄도 하나다', () => {
    const [, text] = sources.find(([name]) => name === path.join('utils', 'ffmpegRun.js'));
    expect(text.match(/execFile\(/g)).toHaveLength(1);
    expect(text.match(/'-i'/g)).toHaveLength(1);
    expect(text.match(/\.\.\.inputArgs\(/g)).toHaveLength(2);   // ffprobe 한 번, ffmpeg 한 번
  });
});

describe('올린 영상 — 읽어서 확인한 뒤에만 재포장 · 썸네일로 넘어간다', () => {
  test('MP4: 먼저 ffprobe 로 읽고, 그 뒤에 썸네일을 만든다. 문서에 넣을 값과 남긴 파일 둘을 돌려준다', async () => {
    answer((tool) => (tool === 'ffprobe' ? VIDEO_JSON : ''));
    const file = received('v1.mp4', 'video/mp4');
    const { data, files } = await processUploadedVideo(file);

    expect(calls().map((call) => [call.tool, path.basename(call.input)])).toEqual([['ffprobe', 'v1.mp4'], ['ffmpeg', 'v1.mp4']]);
    calls().forEach(expectRestricted);
    expect(data).toEqual({
      filename: 'v1.mp4', originalName: '보낸 이름-v1.mp4', mimeType: 'video/mp4', size: 5, path: file.path,
      url: '/uploads/reference/v1.mp4', thumbnailUrl: '/uploads/reference/v1_thumb.jpg',
      metadata: { width: 64, height: 48, duration: 1, frameRate: 5, codec: 'h264', format: 'mov,mp4,m4a,3gp,3g2,mj2', hasAudio: true },
    });
    expect(files).toEqual([file.path, path.join(reference, 'v1_thumb.jpg')]);
    expect(filesLeft()).toEqual(['v1.mp4', 'v1_thumb.jpg']);
  });

  test('읽지 못하면 400 — ffmpeg 를 부르지 않고, 받은 파일을 지운다', async () => {
    answer(() => new Error('Command failed: ffprobe … Format not on whitelist'));
    const failure = await processUploadedVideo(received('v2.mp4', 'video/mp4')).catch((error) => error);

    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(failure).toMatchObject({ status: 400, code: 'UPLOAD_UNREADABLE', message: '영상 파일의 내용을 읽지 못했습니다. 손상된 파일이거나, 내용이 파일의 형식과 다릅니다.' });
    expect(calls().map((call) => call.tool)).toEqual(['ffprobe']);
    expect(filesLeft()).toEqual([]);
  });

  test.each([
    ['소리만 든 파일', AUDIO_ONLY_JSON],
    ['스트림이 없는 파일', NO_STREAM_JSON],
  ])('%s 은 400 — ffmpeg 를 부르지 않고, 받은 파일을 지운다', async (_name, json) => {
    answer(() => json);
    const failure = await processUploadedVideo(received('v3.mov', 'video/quicktime')).catch((error) => error);

    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(failure).toMatchObject({ status: 400, message: '영상이 들어 있지 않은 파일입니다.' });
    expect(calls().map((call) => call.tool)).toEqual(['ffprobe']);
    expect(filesLeft()).toEqual([]);
  });

  test('MKV: 읽기 → 재포장 → 원본 삭제 → 재포장한 파일 읽기 → 썸네일의 순서다', async () => {
    answer((tool) => (tool === 'ffprobe' ? VIDEO_JSON : ''));
    const file = received('v4.mkv', 'video/x-matroska');
    const { data, files } = await processUploadedVideo(file);

    expect(calls().map((call) => [call.tool, path.basename(call.input)])).toEqual([
      ['ffprobe', 'v4.mkv'], ['ffmpeg', 'v4.mkv'], ['ffprobe', 'v4.mp4'], ['ffmpeg', 'v4.mp4'],
    ]);
    calls().forEach(expectRestricted);
    expect(calls().map((call) => call.args[call.args.indexOf('-format_whitelist') + 1])).toEqual(['matroska', 'matroska', 'mov', 'mov']);
    expect(data).toMatchObject({ filename: 'v4.mp4', mimeType: 'video/mp4', path: path.join(reference, 'v4.mp4'), url: '/uploads/reference/v4.mp4', thumbnailUrl: '/uploads/reference/v4_thumb.jpg', size: 4 });
    expect(files).toEqual([path.join(reference, 'v4.mp4'), path.join(reference, 'v4_thumb.jpg')]);
    expect(filesLeft()).toEqual(['v4.mp4', 'v4_thumb.jpg']);
  });

  test('MKV 를 읽지 못하면 재포장하지 않는다', async () => {
    answer(() => new Error('읽지 못함'));
    const failure = await processUploadedVideo(received('v5.mkv', 'application/octet-stream')).catch((error) => error);
    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(calls().map((call) => call.tool)).toEqual(['ffprobe']);
    expect(filesLeft()).toEqual([]);
  });

  test('MKV 재포장이 실패하면 400 — 받은 파일도, 만들다 만 파일도 남지 않는다', async () => {
    execFile.mockImplementation((tool, args, _options, done) => {
      if (tool === 'ffprobe') return done(null, VIDEO_JSON, '');
      fs.writeFileSync(args[args.length - 1], '만들다 만 파일');
      return done(new Error('exit 1'), '', 'codec not supported');
    });
    const failure = await processUploadedVideo(received('v6.mkv', 'video/x-matroska')).catch((error) => error);
    expect(failure).toMatchObject({ status: 400, message: expect.stringContaining('재포장') });
    expect(filesLeft()).toEqual([]);
  });

  test('재포장한 파일을 읽지 못하면 400 — 재포장한 파일도 남지 않는다', async () => {
    let probes = 0;
    answer((tool) => {
      if (tool !== 'ffprobe') return '';
      probes += 1;
      return probes === 1 ? VIDEO_JSON : new Error('읽지 못함');
    });
    const failure = await processUploadedVideo(received('v7.mkv', 'video/x-matroska')).catch((error) => error);
    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(calls().map((call) => call.tool)).toEqual(['ffprobe', 'ffmpeg', 'ffprobe']);
    expect(filesLeft()).toEqual([]);
  });

  test('썸네일을 만들지 못해도 영상은 받는다 — 썸네일 주소는 비고, 만들다 만 썸네일 파일은 지운다', async () => {
    execFile.mockImplementation((tool, args, _options, done) => {
      if (tool === 'ffprobe') return done(null, VIDEO_JSON, '');
      fs.writeFileSync(args[args.length - 1], '만들다 만 썸네일');
      return done(new Error('exit 1'), '', '');
    });
    const file = received('v8.webm', 'video/webm');
    const { data, files } = await processUploadedVideo(file);
    expect(data.thumbnailUrl).toBeNull();
    expect(files).toEqual([file.path]);
    expect(filesLeft()).toEqual(['v8.webm']);
  });

  test('썸네일 함수는 입력을 형식을 정해 열고, 출력 파일이 없으면 던진다', async () => {
    execFile.mockImplementation((_tool, _args, _options, done) => done(null, '', ''));   // 성공이라 답하지만 파일을 만들지 않는다
    const thumb = path.join(reference, 't_thumb.jpg');
    await expect(generateVideoThumbnail(path.join(reference, 't.avi'), thumb)).rejects.toThrow('썸네일 파일이 생성되지 않았습니다');
    expectRestricted(calls()[0]);
    expect(calls()[0].args[0]).toBe('-y');
    expect(calls()[0].args.slice(1, 3)).toEqual(['-ss', '0']);
    expect(calls()[0].args[calls()[0].args.length - 1]).toBe(thumb);
  });
});

describe('올린 오디오 — 읽어서 소리가 들어 있는지 확인한다', () => {
  const audioFile = (name, mimetype) => ({ ...received(name, mimetype), fieldname: 'audio' });

  test('읽히면 문서에 넣을 값과 남긴 파일 하나를 돌려준다', async () => {
    answer(() => AUDIO_JSON);
    const file = audioFile('a1.mp3', 'audio/mpeg');
    const { data, files } = await processUploadedAudio(file);

    expect(calls().map((call) => [call.tool, path.basename(call.input)])).toEqual([['ffprobe', 'a1.mp3']]);
    expectRestricted(calls()[0]);
    expect(calls()[0].args.slice(0, 4)).toEqual(['-v', 'error', '-select_streams', 'a:0']);
    expect(data).toEqual({
      filename: 'a1.mp3', originalName: '보낸 이름-a1.mp3', mimeType: 'audio/mpeg', size: 5, path: file.path, url: '/uploads/reference/a1.mp3',
      metadata: { duration: 2.5, sampleRate: 44100, channels: 2, codec: 'mp3', format: 'mp3' },
    });
    expect(files).toEqual([file.path]);
    expect(filesLeft()).toEqual(['a1.mp3']);
  });

  test('읽지 못하면 400 — 받은 파일을 지운다', async () => {
    answer(() => new Error('읽지 못함'));
    const failure = await processUploadedAudio(audioFile('a2.wav', 'audio/wav')).catch((error) => error);
    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(failure).toMatchObject({ status: 400, code: 'UPLOAD_UNREADABLE', message: '오디오 파일의 내용을 읽지 못했습니다. 손상된 파일이거나, 내용이 파일의 형식과 다릅니다.' });
    expect(filesLeft()).toEqual([]);
  });

  test('소리가 들어 있지 않은 파일(영상만 든 m4a 등)은 400 — 받은 파일을 지운다', async () => {
    answer(() => NO_STREAM_JSON);
    const failure = await processUploadedAudio(audioFile('a3.m4a', 'audio/mp4')).catch((error) => error);
    expect(failure).toBeInstanceOf(UploadUnreadableError);
    expect(failure).toMatchObject({ status: 400, message: '소리가 들어 있지 않은 파일입니다.' });
    expect(filesLeft()).toEqual([]);
  });
});

describe('저장된 파일의 메타데이터를 읽는 함수(결과물 저장 등)는 전과 같이 실패해도 던지지 않는다', () => {
  test.each([
    ['영상', probeVideoMetadata, '/x/a.mp4'],
    ['오디오', probeAudioMetadata, '/x/a.flac'],
  ])('%s: 읽지 못하면 빈 객체', async (_name, read, filePath) => {
    answer(() => new Error('읽지 못함'));
    await expect(read(filePath)).resolves.toEqual({});
    expectRestricted(calls()[0]);
  });

  test.each([
    ['영상', probeVideoMetadata],
    ['오디오', probeAudioMetadata],
  ])('%s: 표에 없는 확장자의 파일은 외부 명령을 부르지 않고 빈 객체', async (_name, read) => {
    await expect(read('/x/a.bin')).resolves.toEqual({});
    expect(execFile).not.toHaveBeenCalled();
  });

  test('영상: 읽히면 메타데이터', async () => {
    answer(() => VIDEO_JSON);
    await expect(probeVideoMetadata('/x/a.mov')).resolves.toEqual({ width: 64, height: 48, duration: 1, frameRate: 5, codec: 'h264', format: 'mov,mp4,m4a,3gp,3g2,mj2', hasAudio: true });
  });
});

describe('저장하는 파일의 이름 — 확장자는 표에서 고르고, 요청이 보낸 파일 이름은 쓰지 않는다', () => {
  const nameFrom = (multerInstance, file) => new Promise((resolve) => {
    multerInstance.storage.getFilename({}, file, (error, name) => resolve({ error, name }));
  });
  const SENT_NAMES = ['a.html', 'a.mp4', 'a.MKV', 'a.svg', 'a.php.mp4', '../../a.js', 'a.mp4#x', 'a', ''];

  test.each(Object.entries(VIDEO_EXT_BY_MIME))('영상 %s → %s (보낸 이름과 무관하다)', async (mimetype, ext) => {
    for (const originalname of SENT_NAMES) {
      const { error, name } = await nameFrom(videoUpload, { mimetype, originalname });
      expect(error).toBeNull();
      expect(name).toMatch(new RegExp(`^[0-9a-f-]{36}\\${ext}$`));
    }
  });

  test.each([['application/octet-stream'], [''], [undefined], ['constructor'], ['__proto__'], ['toString']])('영상: 표에 없는 형식 %p 로 온 파일(이름으로 통과한 MKV)은 .mkv 다', async (mimetype) => {
    for (const originalname of ['a.mkv', 'a.MKV', 'x.html.mkv']) {
      const { error, name } = await nameFrom(videoUpload, { mimetype, originalname });
      expect(error).toBeNull();
      expect(name).toMatch(/^[0-9a-f-]{36}\.mkv$/);
    }
  });

  test.each(Object.entries(AUDIO_EXT_BY_MIME))('오디오 %s → %s (보낸 이름과 무관하다)', async (mimetype, ext) => {
    for (const originalname of SENT_NAMES) {
      const { error, name } = await nameFrom(audioUpload, { mimetype, originalname });
      expect(error).toBeNull();
      expect(name).toMatch(new RegExp(`^[0-9a-f-]{36}\\${ext}$`));
    }
  });

  test.each([['application/octet-stream'], ['audio/midi'], ['constructor'], ['__proto__'], [undefined]])('오디오: 표에 없는 형식 %p 는 이름을 짓지 않는다', async (mimetype) => {
    const { error, name } = await nameFrom(audioUpload, { mimetype, originalname: 'a.html' });
    expect(error).toBeInstanceOf(UploadUnreadableError);
    expect(name).toBeUndefined();
  });

  test.each(['a.html', 'b.JPG', 'c.png#x', 'd.png?x=1', 'e', '../../f.svg', 'g.jpeg', ''])('이미지: 보낸 이름이 %p 여도 .png 로 저장한다 — 내용도 PNG 다', async (originalName) => {
    const jpeg = await sharp({ create: { width: 80, height: 70, channels: 3, background: { r: 10, g: 120, b: 200 } } }).jpeg().toBuffer();
    const result = await processAndSaveImage(jpeg, originalName, 'user-id');

    expect(result.filename).toMatch(/^[0-9a-f-]{36}\.png$/);
    expect(result.filepath).toBe(path.join(reference, result.filename));
    expect(result.url).toBe(`/uploads/reference/${result.filename}`);
    expect(filesLeft()).toEqual([result.filename]);
    expect(fs.readFileSync(result.filepath).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(result.metadata.format).toBe('png');
  });
});
