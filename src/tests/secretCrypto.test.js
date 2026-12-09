/**
 * #594 at-rest secret 암호화 유틸 테스트
 */
const { encryptSecret, decryptSecret, isEncrypted } = require('../utils/secretCrypto');

const KEY = 'a'.repeat(64); // 32바이트 hex

describe('#594 secretCrypto (키 설정됨)', () => {
  const orig = process.env.CONFIG_ENCRYPTION_KEY;
  beforeAll(() => { process.env.CONFIG_ENCRYPTION_KEY = KEY; });
  afterAll(() => { process.env.CONFIG_ENCRYPTION_KEY = orig; });

  test('암호화 → 복호화 round-trip', () => {
    const enc = encryptSecret('sk-secret-123');
    expect(enc).not.toBe('sk-secret-123');
    expect(isEncrypted(enc)).toBe(true);
    expect(enc.startsWith('enc:v1:')).toBe(true);
    expect(decryptSecret(enc)).toBe('sk-secret-123');
  });

  test('멱등 — 이미 암호문이면 다시 암호화하지 않음', () => {
    const enc = encryptSecret('key');
    expect(encryptSecret(enc)).toBe(enc);
  });

  test('서로 다른 IV — 같은 평문도 매번 다른 암호문', () => {
    expect(encryptSecret('same')).not.toBe(encryptSecret('same'));
    // 그래도 둘 다 같은 평문으로 복호화
    expect(decryptSecret(encryptSecret('same'))).toBe('same');
  });

  test('평문/빈값/null 은 그대로 통과', () => {
    expect(decryptSecret('plaintext-not-enc')).toBe('plaintext-not-enc');
    expect(encryptSecret('')).toBe('');
    expect(encryptSecret(null)).toBeNull();
    expect(decryptSecret(null)).toBeNull();
  });

  test('변조된 암호문은 복호화 실패 → null', () => {
    const enc = encryptSecret('secret');
    const tampered = enc.slice(0, -2) + (enc.endsWith('00') ? '11' : '00');
    expect(decryptSecret(tampered)).toBeNull();
  });
});

describe('secretCrypto (키 없음 — 암호화하지 않은 값을 돌려주지 않는다, #1409)', () => {
  const origC = process.env.CONFIG_ENCRYPTION_KEY;
  const origB = process.env.BACKUP_ENCRYPTION_KEY;
  const restore = (name, value) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  afterEach(() => { restore('CONFIG_ENCRYPTION_KEY', origC); restore('BACKUP_ENCRYPTION_KEY', origB); });

  test.each([
    ['둘 다 없다', undefined, undefined],
    ['빈 값이다', '', ''],
    ['64자리 hex 가 아니다', 'CHANGE_THIS_TO_64_HEX_CHARS_KEY', undefined],
    ['길이가 모자란다', 'ab'.repeat(31), undefined],
    ['hex 가 아닌 글자가 섞였다', `${'a'.repeat(63)}z`, undefined],
  ])('키가 %s → 암호화는 던지고, 평문을 돌려주지 않는다', (_name, config, backup) => {
    restore('CONFIG_ENCRYPTION_KEY', config);
    restore('BACKUP_ENCRYPTION_KEY', backup);
    const { EncryptionKeyMissingError } = require('../utils/secretCrypto');
    let returned;
    expect(() => { returned = encryptSecret('sk-plain'); }).toThrow(EncryptionKeyMissingError);
    expect(returned).toBeUndefined();
    try { encryptSecret('sk-plain'); } catch (error) {
      expect(error.code).toBe('ENCRYPTION_KEY_MISSING');
      expect(error.message).not.toContain('sk-plain');
    }
  });

  test('키가 없어도 빈 값 · 이미 암호화된 값은 그대로 돌려준다 (암호화할 것이 없다)', () => {
    process.env.CONFIG_ENCRYPTION_KEY = KEY;
    const already = encryptSecret('x');
    delete process.env.CONFIG_ENCRYPTION_KEY; delete process.env.BACKUP_ENCRYPTION_KEY;
    expect(encryptSecret('')).toBe('');
    expect(encryptSecret(null)).toBeNull();
    expect(encryptSecret(already)).toBe(already);
  });

  test('키가 없으면 암호화된 값은 읽지 못한다 (null) — 평문으로 저장된 옛 값은 그대로 읽는다', () => {
    process.env.CONFIG_ENCRYPTION_KEY = KEY;
    const already = encryptSecret('x');
    delete process.env.CONFIG_ENCRYPTION_KEY; delete process.env.BACKUP_ENCRYPTION_KEY;
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(decryptSecret(already)).toBeNull();
    expect(decryptSecret('legacy-plain')).toBe('legacy-plain');
    jest.restoreAllMocks();
  });
});

describe('#594 secretCrypto (BACKUP_ENCRYPTION_KEY fallback)', () => {
  const origC = process.env.CONFIG_ENCRYPTION_KEY;
  const origB = process.env.BACKUP_ENCRYPTION_KEY;
  beforeAll(() => { delete process.env.CONFIG_ENCRYPTION_KEY; process.env.BACKUP_ENCRYPTION_KEY = KEY; });
  afterAll(() => { process.env.CONFIG_ENCRYPTION_KEY = origC; process.env.BACKUP_ENCRYPTION_KEY = origB; });

  test('CONFIG 없으면 BACKUP 키로 암복호화', () => {
    const enc = encryptSecret('x');
    expect(isEncrypted(enc)).toBe(true);
    expect(decryptSecret(enc)).toBe('x');
  });
});
