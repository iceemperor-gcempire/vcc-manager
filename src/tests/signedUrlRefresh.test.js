// #966 — 받은 값에 든 서명 주소를 저장 전에 /uploads 경로로 되돌린다 (만료되는 서명이 DB · 백업에 남지 않게).
// 응답의 서명은 미디어 문서의 주소 칸에서 새로 만든다 (#1419 — mediaAddress.test.js). 되돌려 저장한 사본은 저장된 글 그대로 실린다.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-jest';
const { reverseUploadUrls } = require('../utils/signedUrl');

const EXPIRED = '/api/files/reference/abc.png?expires=1000000000&sig=deadbeef';

describe('reverseUploadUrls - 저장 전 서명 제거', () => {
  test('서명 주소를 /uploads 경로로 되돌린다', () => {
    expect(reverseUploadUrls(EXPIRED)).toBe('/uploads/reference/abc.png');
  });

  test('백업 주소와 일반 문자열은 그대로', () => {
    const backup = '/api/files/backup/6a8d44c34413f9a2edbffbe4?expires=1&sig=abc';
    expect(reverseUploadUrls(backup)).toBe(backup);
    expect(reverseUploadUrls('/uploads/reference/abc.png')).toBe('/uploads/reference/abc.png');
    expect(reverseUploadUrls('프롬프트')).toBe('프롬프트');
  });

  test('중첩 구조를 따라 되돌린다 (계속하기가 보내는 입력의 꼴)', () => {
    const stored = reverseUploadUrls({
      prompt: '고양이',
      additionalParams: { ref_image: [{ imageId: 'a1', image: { url: EXPIRED, path: '/app/uploads/reference/abc.png' } }] },
    });
    expect(stored).toEqual({
      prompt: '고양이',
      additionalParams: { ref_image: [{ imageId: 'a1', image: { url: '/uploads/reference/abc.png', path: '/app/uploads/reference/abc.png' } }] },
    });
  });

  test('Date 같은 비-평문 객체는 그대로 둔다', () => {
    const when = new Date('2026-09-17T00:00:00.000Z');
    expect(reverseUploadUrls({ createdAt: when }).createdAt).toBe(when);
  });

  // 일반 객체인가는 원형으로 본다 — `constructor` 는 요청 본문(JSON)이 적어 보낼 수 있는 칸 이름이다
  test('`constructor` 칸이 적힌 객체도 안으로 들어가 본다', () => {
    const sent = JSON.parse(JSON.stringify({ constructor: '글', image: { constructor: { name: 'x' }, url: EXPIRED } }));
    const stored = reverseUploadUrls(sent);
    expect(stored.image.url).toBe('/uploads/reference/abc.png');
    expect(stored.constructor).toBe('글');
    expect(stored.image.constructor).toEqual({ name: 'x' });
  });

  test('원형이 없는 객체도 안으로 들어가 본다', () => {
    const bare = Object.assign(Object.create(null), { url: EXPIRED });
    expect(reverseUploadUrls(bare).url).toBe('/uploads/reference/abc.png');
  });

  test('값 전체가 주소인 글만 되돌린다 — 글 안에 든 주소 · 다른 서버의 주소는 그대로다', () => {
    const inside = `참고: ${EXPIRED}`;
    const elsewhere = `https://example.com${EXPIRED}`;
    expect(reverseUploadUrls({ a: inside, b: elsewhere })).toEqual({ a: inside, b: elsewhere });
  });
});
