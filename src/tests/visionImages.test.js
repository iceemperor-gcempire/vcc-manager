// 언어모델에 넘기는 이미지의 크기 · 품질 (#1528).
// 실제 sharp 로 인코딩해, 긴 변 · 키우지 않음 · JPEG 품질 · 장수 상한 · 순서를 고정한다.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

jest.mock('../models/UploadedImage', () => ({ find: jest.fn() }));
jest.mock('../models/GeneratedImage', () => ({ find: jest.fn() }));

const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { loadVisionImages, MAX_DIM, JPEG_QUALITY, MAX_IMAGES } = require('../utils/visionImages');

let dir;

// 단색이면 품질 차이가 드러나지 않으니 무늬가 있는 이미지를 만든다 (값은 매번 같다)
async function writePng(name, width, height) {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 7 + y * 3) % 256;
      raw[i + 1] = (x * y) % 251;
      raw[i + 2] = ((x >> 3) ^ (y >> 3)) * 37 % 256;
    }
  }
  const file = path.join(dir, `${name}.png`);
  await sharp(raw, { raw: { width, height, channels: 3 } }).png().toFile(file);
  return file;
}

function docFor(id, file) {
  return { _id: id, path: file, url: `/uploads/reference/${id}.png` };
}

function encoded(file, quality) {
  return sharp(file)
    .rotate()
    .resize(MAX_DIM, MAX_DIM, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality })
    .toBuffer();
}

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vision-images-'));
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  UploadedImage.find.mockReset();
  GeneratedImage.find.mockReset();
  GeneratedImage.find.mockResolvedValue([]);
});

describe('언어모델에 넘기는 이미지', () => {
  test('값은 긴 변 2048px · JPEG 품질 92 · 4장', () => {
    expect(MAX_DIM).toBe(2048);
    expect(JPEG_QUALITY).toBe(92);
    expect(MAX_IMAGES).toBe(4);
  });

  test('가로가 긴 이미지는 가로를 2048px 로 줄이고 비율을 지킨다', async () => {
    const file = await writePng('wide', 3000, 1200);
    UploadedImage.find.mockResolvedValue([docFor('a1', file)]);
    const [out] = await loadVisionImages(['a1'], 'u1');
    const meta = await sharp(Buffer.from(out.base64, 'base64')).metadata();
    expect(out.mimeType).toBe('image/jpeg');
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(2048);
    expect(Math.abs(meta.height - (1200 * 2048) / 3000)).toBeLessThanOrEqual(1);
  });

  test('세로가 긴 이미지는 세로를 2048px 로 줄인다', async () => {
    const file = await writePng('tall', 1000, 2600);
    UploadedImage.find.mockResolvedValue([docFor('a2', file)]);
    const [out] = await loadVisionImages(['a2'], 'u1');
    const meta = await sharp(Buffer.from(out.base64, 'base64')).metadata();
    expect(meta.height).toBe(2048);
    expect(Math.abs(meta.width - (1000 * 2048) / 2600)).toBeLessThanOrEqual(1);
  });

  test('긴 변이 2048px 이하인 이미지는 키우지 않는다', async () => {
    const file = await writePng('small', 800, 600);
    UploadedImage.find.mockResolvedValue([docFor('a3', file)]);
    const [out] = await loadVisionImages(['a3'], 'u1');
    const meta = await sharp(Buffer.from(out.base64, 'base64')).metadata();
    expect([meta.width, meta.height]).toEqual([800, 600]);
  });

  test('JPEG 품질 92 로 인코딩한다 (85 로 만든 것과 다르다)', async () => {
    const file = await writePng('quality', 2400, 1600);
    UploadedImage.find.mockResolvedValue([docFor('a4', file)]);
    const [out] = await loadVisionImages(['a4'], 'u1');
    const got = Buffer.from(out.base64, 'base64');
    expect(got.equals(await encoded(file, 92))).toBe(true);
    expect(got.equals(await encoded(file, 85))).toBe(false);
  });

  test('앞의 4장만, 넣은 순서대로 넘긴다 (업로드 · 생성 이미지 섞어서)', async () => {
    const files = await Promise.all(['p1', 'p2', 'p3', 'p4', 'p5'].map((n) => writePng(n, 64, 48)));
    UploadedImage.find.mockResolvedValue([docFor('p3', files[2]), docFor('p1', files[0]), docFor('p5', files[4])]);
    GeneratedImage.find.mockResolvedValue([docFor('p4', files[3]), docFor('p2', files[1])]);
    const out = await loadVisionImages(['p4', 'p1', 'p3', 'p2', 'p5'], 'u1');
    expect(out.map((o) => o.imageId)).toEqual(['p4', 'p1', 'p3', 'p2']);
    const asked = UploadedImage.find.mock.calls[0][0]._id.$in;
    expect(asked).toEqual(['p4', 'p1', 'p3', 'p2']);
  });
});
