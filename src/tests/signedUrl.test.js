// signedUrl 모듈은 로드 시점에 JWT_SECRET을 검사하므로 require 전에 설정
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const { generateSignedUrl, verifySignature, generateBackupSignedUrl, verifyBackupSignature } = require('../utils/signedUrl');

describe('signedUrl - generateSignedUrl 경로 정규화', () => {
  test('일반 경로를 올바르게 서명', () => {
    const url = generateSignedUrl('/uploads/generated/test.png');
    expect(url).toMatch(/^\/api\/files\/generated\/test\.png\?expires=\d+&sig=[a-f0-9]+$/);
  });

  test('/uploads 접두사가 제거됨', () => {
    const url = generateSignedUrl('/uploads/reference/image.jpg');
    expect(url).toContain('/api/files/reference/image.jpg');
    expect(url).not.toContain('/uploads');
  });

  test('중복 슬래시가 정규화됨', () => {
    const url = generateSignedUrl('/uploads/generated//test.png');
    expect(url).toContain('/api/files/generated/test.png');
  });

  test('동일 경로는 동일 서명 생성 (라운딩 구간 내)', () => {
    const url1 = generateSignedUrl('/uploads/generated/test.png');
    const url2 = generateSignedUrl('/uploads/generated/test.png');
    expect(url1).toBe(url2);
  });

  test('서로 다른 경로는 서로 다른 서명 생성', () => {
    const url1 = generateSignedUrl('/uploads/generated/a.png');
    const url2 = generateSignedUrl('/uploads/generated/b.png');
    const sig1 = new URL(url1, 'http://localhost').searchParams.get('sig');
    const sig2 = new URL(url2, 'http://localhost').searchParams.get('sig');
    expect(sig1).not.toBe(sig2);
  });
});

describe('signedUrl - verifySignature', () => {
  test('유효한 서명 검증 성공', () => {
    const url = generateSignedUrl('/uploads/generated/test.png');
    const parsed = new URL(url, 'http://localhost');
    const filePath = parsed.pathname.replace('/api/files', '');
    const expires = parsed.searchParams.get('expires');
    const sig = parsed.searchParams.get('sig');

    const result = verifySignature(filePath, expires, sig);
    expect(result.valid).toBe(true);
    expect(result.expired).toBe(false);
  });

  test('잘못된 서명 거부', () => {
    const url = generateSignedUrl('/uploads/generated/test.png');
    const parsed = new URL(url, 'http://localhost');
    const filePath = parsed.pathname.replace('/api/files', '');
    const expires = parsed.searchParams.get('expires');

    const result = verifySignature(filePath, expires, 'a'.repeat(64));
    expect(result.valid).toBe(false);
    expect(result.expired).toBe(false);
  });

  test('만료된 서명 거부', () => {
    const result = verifySignature('/generated/test.png', '1000000000', 'a'.repeat(64));
    expect(result.valid).toBe(false);
    expect(result.expired).toBe(true);
  });

  test('서명 길이 불일치 시 거부', () => {
    const result = verifySignature('/generated/test.png', '9999999999', 'short');
    expect(result.valid).toBe(false);
    expect(result.expired).toBe(false);
  });

  test('정규화된 경로와 원본 경로 서명 일관성', () => {
    // generateSignedUrl이 정규화하므로 검증 시에도 정규화된 경로를 사용해야 일치
    const url = generateSignedUrl('/uploads/generated/test.png');
    const parsed = new URL(url, 'http://localhost');
    const filePath = parsed.pathname.replace('/api/files', '');
    const expires = parsed.searchParams.get('expires');
    const sig = parsed.searchParams.get('sig');

    // 정규화된 경로로 검증 — 성공
    const result = verifySignature(filePath, expires, sig);
    expect(result.valid).toBe(true);
  });
});

// 받은 서명은 요청이 적어 보낸 값이다 — 글이 아닐 수도, 16진수가 아닐 수도 있다 (#1429).
// 미디어 주소와 백업 주소의 확인은 어떤 값을 받아도 던지지 않고 "틀렸다"로 답한다
describe('signedUrl - 받은 서명의 형식', () => {
  const FAR = String(Math.floor(Date.now() / 1000) + 3600);
  const BACKUP_ID = '0123456789abcdef01234567';
  const partsOf = (url) => {
    const parsed = new URL(url, 'http://localhost');
    return { expires: parsed.searchParams.get('expires'), sig: parsed.searchParams.get('sig') };
  };
  const verifiers = [
    ['미디어 주소', (sig) => verifySignature('/generated/test.png', FAR, sig)],
    ['백업 주소', (sig) => verifyBackupSignature(BACKUP_ID, FAR, sig)],
  ];
  const WRONG_SHAPES = [
    ['64자인데 16진수가 아닌 글', 'z'.repeat(64)],
    ['앞 62자는 16진수이고 끝 두 자가 아닌 글', `${'a'.repeat(62)}zz`],
    ['63자', 'a'.repeat(63)],
    ['65자', 'a'.repeat(65)],
    ['64자 뒤에 줄바꿈이 붙은 글', `${'a'.repeat(64)}\n`],
    ['빈 글', ''],
    ['글 64개의 목록', Array(64).fill('a')],
    ['글 하나의 목록', ['a'.repeat(64)]],
    ['length 가 64 인 객체', { length: 64 }],
    ['수', 64],
    ['없음', undefined],
    ['null', null],
  ];
  const cases = verifiers.flatMap(([where, verify]) => WRONG_SHAPES.map(([shape, value]) => [where, shape, verify, value]));

  test.each(cases)('%s — %s: 틀린 서명으로 답한다', (_where, _shape, verify, value) => {
    expect(verify(value)).toEqual({ valid: false, expired: false });
  });

  test('형식이 맞고 값이 다른 서명은 틀린 서명이다', () => {
    for (const [, verify] of verifiers) expect(verify('a'.repeat(64))).toEqual({ valid: false, expired: false });
  });

  test('발급한 서명 뒤에 글자가 더 붙으면 틀린 서명이다', () => {
    const media = partsOf(generateSignedUrl('/uploads/generated/test.png'));
    const backup = partsOf(generateBackupSignedUrl(BACKUP_ID));
    for (const tail of ['zz', '\n', ' ', '00']) {
      expect(verifySignature('/generated/test.png', media.expires, media.sig + tail)).toEqual({ valid: false, expired: false });
      expect(verifyBackupSignature(BACKUP_ID, backup.expires, backup.sig + tail)).toEqual({ valid: false, expired: false });
    }
  });

  test('발급한 서명은 그대로도, 대문자로 적어도 맞는 서명이다', () => {
    const media = partsOf(generateSignedUrl('/uploads/generated/test.png'));
    expect(media.sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifySignature('/generated/test.png', media.expires, media.sig)).toEqual({ valid: true, expired: false });
    expect(verifySignature('/generated/test.png', media.expires, media.sig.toUpperCase())).toEqual({ valid: true, expired: false });

    const backup = partsOf(generateBackupSignedUrl(BACKUP_ID));
    expect(backup.sig).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyBackupSignature(BACKUP_ID, backup.expires, backup.sig)).toEqual({ valid: true, expired: false });
    expect(verifyBackupSignature(BACKUP_ID, backup.expires, backup.sig.toUpperCase())).toEqual({ valid: true, expired: false });
  });
});
