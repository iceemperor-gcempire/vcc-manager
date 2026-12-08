/**
 * 이미지·영상 방향 불일치 가드 (#862)
 *
 * 계약: anchorSizeField 가 선언된 image 필드에서, 맞춤 방식이 '늘리기'(disabled)이고
 * 첨부 이미지와 캔버스의 방향이 어긋나면 사용자용 사유를 돌려준다.
 * 크롭 모드·정사각형·판정 불가는 허용.
 *
 * 이미지 문서는 이 요청이 쓸 수 있는 소유자의 것일 때만 읽는다 (#1422) — 소유 확인 · 대기열과 같은 범위를 받아 같은 조회로 찾는다.
 */
const UploadedImage = require('../models/UploadedImage');
const GeneratedImage = require('../models/GeneratedImage');
const { ANY_OWNER } = require('../services/attachmentOwnership');
const { findOrientationViolation, parseSize, orientationOf } = require('../services/imageOrientationGuard');

const ME = 'a1'.repeat(12);
const SOMEONE = 'b2'.repeat(12);
const IMG = '1'.repeat(24);

const WB = {
  additionalInputFields: [
    { name: 'first_frame', label: '시작 프레임', type: 'image',
      anchorSizeField: 'image_size', anchorFitField: 'first_frame_fit' },
    { name: 'first_frame_fit', label: '첫 프레임 맞춤', type: 'select', defaultValue: 'center',
      options: [{ key: '크롭', value: 'center' }, { key: '늘리기', value: 'disabled' }] },
    { name: 'image_size', label: '영상 크기', type: 'select' },
  ],
};

const portrait = { metadata: { width: 1664, height: 2432 } };
const landscape = { metadata: { width: 1920, height: 1080 } };

// 조회 조건의 소유자 범위를 실제로 따진다 — 범위 밖이면 문서가 없는 것이다
let uploadedFind;
let generatedFind;
const mockImage = (doc, userId = ME) => {
  generatedFind.mockImplementation(async (query) => {
    if (String(query._id) !== IMG) return null;
    if (query.userId && !query.userId.$in.includes(userId)) return null;
    return { _id: IMG, userId, ...doc };
  });
};

beforeEach(() => {
  uploadedFind = jest.spyOn(UploadedImage, 'findOne').mockResolvedValue(null);
  generatedFind = jest.spyOn(GeneratedImage, 'findOne').mockResolvedValue(null);
  // 소유를 가리지 않는 조회는 이 검사에 없어야 한다 — 불리면 테스트가 알아챈다
  jest.spyOn(UploadedImage, 'findById');
  jest.spyOn(GeneratedImage, 'findById');
  jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  expect(UploadedImage.findById).not.toHaveBeenCalled();
  expect(GeneratedImage.findById).not.toHaveBeenCalled();
  jest.restoreAllMocks();
});

const input = (over = {}) => ({
  additionalParams: {
    first_frame: [{ imageId: IMG }],
    image_size: '864x480',
    first_frame_fit: 'disabled',
    ...over,
  },
});

// 아래 테스트들이 넘기는 범위 — 이미지의 주인
const OWNERS = [ME];

describe('#862 findOrientationViolation', () => {
  test('늘리기 + 세로 이미지 + 가로 캔버스 → 라벨·수치가 담긴 사유', async () => {
    mockImage(portrait);
    const msg = await findOrientationViolation(WB, input(), OWNERS);
    expect(msg).toContain('시작 프레임');
    expect(msg).toContain('1664x2432');
    expect(msg).toContain('864x480');
    expect(msg).toContain('크롭');
  });

  test('크롭 모드면 방향이 어긋나도 통과', async () => {
    mockImage(portrait);
    const msg = await findOrientationViolation(WB, input({ first_frame_fit: 'center' }), OWNERS);
    expect(msg).toBeNull();
  });

  test('맞춤 방식 미제출 시 필드 기본값(center)으로 판정 → 통과', async () => {
    mockImage(portrait);
    const params = input(); delete params.additionalParams.first_frame_fit;
    const msg = await findOrientationViolation(WB, params, OWNERS);
    expect(msg).toBeNull();
  });

  test('방향 일치(가로+가로)는 통과', async () => {
    mockImage(landscape);
    const msg = await findOrientationViolation(WB, input(), OWNERS);
    expect(msg).toBeNull();
  });

  test('세로 캔버스 + 세로 이미지는 통과', async () => {
    mockImage(portrait);
    const msg = await findOrientationViolation(WB, input({ image_size: '480x864' }), OWNERS);
    expect(msg).toBeNull();
  });

  test('정사각형 이미지는 어느 캔버스든 통과', async () => {
    mockImage({ metadata: { width: 1024, height: 1024 } });
    const msg = await findOrientationViolation(WB, input(), OWNERS);
    expect(msg).toBeNull();
  });

  test('메타데이터 없으면(판정 불가) 통과', async () => {
    mockImage({ metadata: {} });
    const msg = await findOrientationViolation(WB, input(), OWNERS);
    expect(msg).toBeNull();
  });

  test('이미지 미첨부면 통과', async () => {
    const msg = await findOrientationViolation(WB, input({ first_frame: [] }), OWNERS);
    expect(msg).toBeNull();
  });

  test('anchorFitField 미선언 필드는 항상 검사한다', async () => {
    mockImage(portrait);
    const wb = { additionalInputFields: [
      { name: 'first_frame', label: '시작 프레임', type: 'image', anchorSizeField: 'image_size' },
      { name: 'image_size', label: '영상 크기', type: 'select' },
    ]};
    const msg = await findOrientationViolation(wb, input(), OWNERS);
    expect(msg).not.toBeNull();
  });
});

// 이미지 문서는 허용된 소유자 범위로만 받는다 (#1422)
describe('쓸 수 있는 소유자의 이미지만 읽는다', () => {
  test('남의 이미지 → 판정 불가로 통과. 크기가 사유로 나오지 않는다', async () => {
    mockImage(portrait, SOMEONE);
    expect(await findOrientationViolation(WB, input(), [ME])).toBeNull();
  });

  test('조회 조건에 소유자 범위가 들어간다', async () => {
    mockImage(portrait);
    await findOrientationViolation(WB, input(), [ME]);
    expect(uploadedFind).toHaveBeenCalledWith({ _id: IMG, userId: { $in: [ME] } });
    expect(generatedFind).toHaveBeenCalledWith({ _id: IMG, userId: { $in: [ME] } });
  });

  test("가리지 않는 범위('any' — 관리자가 넣는 작업)는 누구의 이미지든 판정한다", async () => {
    mockImage(portrait, SOMEONE);
    expect(await findOrientationViolation(WB, input(), ANY_OWNER)).toContain('1664x2432');
    expect(generatedFind).toHaveBeenCalledWith({ _id: IMG });
  });

  test.each([
    ['주지 않음', undefined],
    ['빈 배열', []],
    ['id 꼴이 아닌 소유자', ['me']],
  ])('범위를 %s → 아무것도 찾지 않는다 (판정 불가로 통과)', async (name, ownerIds) => {
    mockImage(portrait);
    expect(await findOrientationViolation(WB, input(), ownerIds)).toBeNull();
    expect(uploadedFind).not.toHaveBeenCalled();
    expect(generatedFind).not.toHaveBeenCalled();
  });
});

describe('#862 helpers', () => {
  test.each([
    ['864x480', { w: 864, h: 480 }],
    ['480X864', { w: 480, h: 864 }],
    ['garbage', null],
    ['', null],
  ])('parseSize(%s)', (v, expected) => expect(parseSize(v)).toEqual(expected));

  test('orientationOf — 정사각형·결측은 null', () => {
    expect(orientationOf(100, 100)).toBeNull();
    expect(orientationOf(0, 100)).toBeNull();
    expect(orientationOf(200, 100)).toBe('landscape');
    expect(orientationOf(100, 200)).toBe('portrait');
  });
});

// 맞춤 방식 · 크기는 실행기가 쓰는 그 값으로 본다 (#1435) — 값을 읽는 곳(jobFieldValues)의 답이다
describe('맞춤 방식 · 크기는 실행기가 쓰는 그 값으로 본다', () => {
  test('크기를 보내지 않으면 판의 크기 칸 기본값으로 판정한다', async () => {
    const wb = { additionalInputFields: WB.additionalInputFields.map((f) => (f.name === 'image_size' ? { ...f, defaultValue: '864x480' } : f)) };
    mockImage(portrait);
    const params = input(); delete params.additionalParams.image_size;
    expect(await findOrientationViolation(wb, params, OWNERS)).toContain('864x480');
  });

  test('크기 칸이 비었으면 최상위 imageSize 로 판정한다 (#1174)', async () => {
    mockImage(portrait);
    const params = { ...input({ image_size: '' }), imageSize: '864x480' };
    expect(await findOrientationViolation(WB, params, OWNERS)).toContain('864x480');
  });

  test('{ key, value } 로 싸인 값은 안의 값으로 본다', async () => {
    mockImage(portrait);
    const params = input({ image_size: { key: '가로', value: '864x480' }, first_frame_fit: { key: '늘리기', value: 'disabled' } });
    expect(await findOrientationViolation(WB, params, OWNERS)).toContain('864x480');
  });

  test('크기 칸으로 적힌 이름이 판에 없으면 내장 크기(top-level imageSize)로 판정한다', async () => {
    const wb = { additionalInputFields: WB.additionalInputFields.filter((f) => f.name !== 'image_size') };
    mockImage(portrait);
    expect(await findOrientationViolation(wb, { imageSize: '864x480', additionalParams: { first_frame: [{ imageId: IMG }], first_frame_fit: 'disabled' } }, OWNERS)).toContain('864x480');
    // 판에 없는 이름으로 적힌 값은 읽지 않는다 — 크기를 모르면 막지 않는다
    expect(await findOrientationViolation(wb, { additionalParams: { first_frame: [{ imageId: IMG }], first_frame_fit: 'disabled', image_size: '864x480' } }, OWNERS)).toBeNull();
  });

  test('입력 최상위에 칸 이름으로 적힌 값은 읽지 않는다 — 실행기도 읽지 않는다', async () => {
    mockImage(portrait);
    const params = input(); delete params.additionalParams.first_frame_fit;
    // 칸을 보내지 않았으므로 판 기본값(크롭)이다 — 최상위의 '늘리기'는 워크플로에 들어가지 않는다
    expect(await findOrientationViolation(WB, { ...params, first_frame_fit: 'disabled' }, OWNERS)).toBeNull();
  });
});
