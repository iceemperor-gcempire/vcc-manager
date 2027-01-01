// #1549 — VHS의 CPU AV1 출력은 WebM이다. MP4 선택 시 영상은 복사하고 소리만 AAC로 바꾼다.
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { probe, convert } = require('./ffmpegRun');

const SVT_MP4 = 'vcc/svt-av1-mp4';
const vhsFormat = (codec) => codec === SVT_MP4 ? 'video/av1-webm' : codec;

async function av1Mp4(item) {
  if (item.mimeType !== 'video/webm') throw new Error('AV1 MP4 변환에 필요한 WebM 결과가 없습니다.');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vcc-av1-'));
  const input = path.join(dir, 'input.webm');
  const output = path.join(dir, 'output.mp4');
  try {
    await fs.writeFile(input, item.buffer);
    const { streams } = await probe(input, 'stream=codec_name', { selectStreams: 'v:0' });
    if (streams[0]?.codec_name !== 'av1') throw new Error('WebM 결과의 영상 코덱이 AV1이 아닙니다.');
    await convert(input, output, {
      output: ['-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'],
      timeout: 120000,
    });
    return { ...item, buffer: await fs.readFile(output), mimeType: 'video/mp4', filename: undefined };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { SVT_MP4, vhsFormat, av1Mp4 };
