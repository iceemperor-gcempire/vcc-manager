const express = require('express');
const request = require('supertest');
const path = require('path');
const { generateSignedUrl } = require('../utils/signedUrl');

/**
 * files 라우트 통합 테스트
 *
 * 실제 Express 앱에 files 라우터를 마운트하고
 * supertest로 HTTP 요청을 검증합니다.
 */

// 서버(src/server.js)와 같은 순서로 건다: 비동기 처리기의 실패를 넘기는 장치 → 라우트 → 오류 처리기
function createApp() {
  require('../utils/asyncHandlerErrors').install();
  const app = express();
  const filesRoutes = require('../routes/files');
  app.use('/api/files', filesRoutes);
  app.use(require('../middleware/errorHandler'));
  return app;
}

// signed URL에서 경로와 쿼리 파라미터를 추출하는 헬퍼
function parseSignedUrl(signedUrl) {
  const parsed = new URL(signedUrl, 'http://localhost');
  return {
    path: parsed.pathname,
    expires: parsed.searchParams.get('expires'),
    sig: parsed.searchParams.get('sig'),
  };
}

describe('GET /api/files/* - 파일 서빙 라우트', () => {
  let app;

  beforeAll(() => {
    app = createApp();
  });

  // ── 제거된 엔드포인트 ──

  describe('/api/files/sign 엔드포인트 제거 확인', () => {
    test('서명 파라미터 없이 요청하면 Missing signature parameters 반환', async () => {
      const res = await request(app)
        .get('/api/files/sign')
        .query({ path: '/uploads/generated/test.png' });

      // /sign 엔드포인트가 없으므로 /* 핸들러가 처리하며,
      // expires/sig가 없어 403 반환
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Missing signature parameters');
    });
  });

  // ── 서명 파라미터 검증 ──

  describe('서명 파라미터 누락', () => {
    test('expires 누락 시 403', async () => {
      const res = await request(app)
        .get('/api/files/generated/test.png')
        .query({ sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Missing signature parameters');
    });

    test('sig 누락 시 403', async () => {
      const res = await request(app)
        .get('/api/files/generated/test.png')
        .query({ expires: '9999999999' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Missing signature parameters');
    });

    test('둘 다 누락 시 403', async () => {
      const res = await request(app).get('/api/files/generated/test.png');

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Missing signature parameters');
    });
  });

  // ── 경로 보안 ──

  describe('경로 조작 차단', () => {
    test('.. 세그먼트 포함 시 Access denied', async () => {
      const res = await request(app)
        .get('/api/files/generated/../../../etc/passwd')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });

    test('인코딩된 .. 세그먼트도 차단', async () => {
      const res = await request(app)
        .get('/api/files/generated/%2e%2e/%2e%2e/etc/passwd')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });

    test('null byte 포함 시 차단', async () => {
      const res = await request(app)
        .get('/api/files/generated/test.png%00.jpg')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });
  });

  // ── 서브디렉토리 allowlist ──

  describe('서브디렉토리 allowlist', () => {
    test('generated 경로 허용 (서명 검증 단계까지 도달)', async () => {
      const res = await request(app)
        .get('/api/files/generated/test.png')
        .query({ expires: '9999999999', sig: 'fakesig' });

      // allowlist를 통과하지만 서명이 잘못되어 Invalid signature
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Invalid signature');
    });

    test('reference 경로 허용 (서명 검증 단계까지 도달)', async () => {
      const res = await request(app)
        .get('/api/files/reference/image.jpg')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Invalid signature');
    });

    test('videos 경로 허용 (서명 검증 단계까지 도달)', async () => {
      const res = await request(app)
        .get('/api/files/videos/generated_12345_0.mp4')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Invalid signature');
    });

    test('allowlist 외 경로 차단: backup-temp', async () => {
      const res = await request(app)
        .get('/api/files/backup-temp/data.zip')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });

    test('allowlist 외 경로 차단: restore-temp', async () => {
      const res = await request(app)
        .get('/api/files/restore-temp/data.zip')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });

    test('allowlist 외 경로 차단: 루트 레벨 파일', async () => {
      const res = await request(app)
        .get('/api/files/secret.txt')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });
  });

  // ── 서명 검증 ──

  describe('서명 검증', () => {
    test('만료된 서명 거부', async () => {
      const res = await request(app)
        .get('/api/files/generated/test.png')
        .query({ expires: '1000000000', sig: 'a'.repeat(64) });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('URL has expired');
    });

    test('유효한 signed URL로 파일 접근 시도 (파일 없으면 404)', async () => {
      const signedUrl = generateSignedUrl('/uploads/generated/nonexistent-file.png');
      const { path: urlPath, expires, sig } = parseSignedUrl(signedUrl);

      const res = await request(app)
        .get(urlPath)
        .query({ expires, sig });

      // 서명은 유효하지만 파일이 없으므로 404
      expect(res.status).toBe(404);
      expect(res.body.message).toBe('File not found');
    });
  });

  // ── 받은 서명의 형식 (#1429) ──
  // 서명 칸은 요청이 적어 보낸 값이다. 어떤 형식으로 와도 두 주소(미디어 · 백업) 모두 거절(403)로 답한다

  describe('받은 서명의 형식', () => {
    const FAR = String(Math.floor(Date.now() / 1000) + 3600);
    const ADDRESSES = [
      ['미디어 주소', '/api/files/generated/test.png'],
      ['백업 주소', '/api/files/backup/0123456789abcdef01234567'],
    ];
    const WRONG_SHAPES = [
      ['64자인데 16진수가 아닌 글', `sig=${'z'.repeat(64)}`],
      ['같은 이름으로 64번 보낸 값', Array(64).fill('sig=a').join('&')],
      ['같은 이름으로 두 번 보낸 값', `sig=${'a'.repeat(64)}&sig=${'a'.repeat(64)}`],
      ['글 하나가 든 목록으로 읽히는 값', `sig[]=${'a'.repeat(64)}`],
      ['length 칸을 가진 객체로 읽히는 값', 'sig[length]=64'],
      ['형식이 맞고 값이 다른 서명', `sig=${'a'.repeat(64)}`],
    ];
    const cases = ADDRESSES.flatMap(([where, address]) => WRONG_SHAPES.map(([shape, query]) => [where, shape, address, query]));

    test.each(cases)('%s — %s: 403', async (_where, _shape, address, query) => {
      const res = await request(app).get(`${address}?expires=${FAR}&${query}`).timeout({ deadline: 2000 });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ success: false, message: 'Invalid signature' });
    });

    // 만료 시각 칸의 형식
    const WRONG_EXPIRES = [
      ['객체로 읽히는 값', `expires[a]=1`],
      ['같은 이름으로 두 번 보낸 값', `expires=${FAR}&expires=${FAR}`],
      ['글 하나가 든 목록으로 읽히는 값', `expires[]=${FAR}`],
      ['숫자가 아닌 글', 'expires=abc'],
      ['지수로 적은 글', 'expires=1e12'],
    ];
    const expiresCases = ADDRESSES.flatMap(([where, address]) => WRONG_EXPIRES.map(([shape, query]) => [where, shape, address, query]));

    test.each(expiresCases)('%s — 만료 시각이 %s: 403', async (_where, _shape, address, query) => {
      const res = await request(app).get(`${address}?${query}&sig=${'a'.repeat(64)}`).timeout({ deadline: 2000 });
      expect(res.status).toBe(403);
      expect(res.body).toEqual({ success: false, message: 'Invalid signature' });
    });
  });

  // ── 이미지 · 영상 · 오디오가 아닌 파일 (#1460) ──
  // 정해 둔 확장자가 아닌 파일은 브라우저가 문서로 열지 않게 내려받기로 답한다. 헤더는 파일을 찾기 전에 붙는다 — 서명만으로 확인한다

  describe('정해 둔 확장자가 아닌 파일은 내려받기로 답한다', () => {
    const headersOf = async (uploadPath) => {
      const { path: urlPath, expires, sig } = parseSignedUrl(generateSignedUrl(uploadPath));
      const res = await request(app).get(urlPath).query({ expires, sig });
      expect(res.status).toBe(404);   // 서명은 맞고 파일이 없다
      return res.headers;
    };

    test.each([
      ['html', '/uploads/generated/generated_1_0_ab12cd34.html'],
      ['htm', '/uploads/generated/x.htm'],
      ['xhtml', '/uploads/reference/x.xhtml'],
      ['js', '/uploads/generated/x.js'],
      ['xml', '/uploads/videos/x.xml'],
      ['pdf', '/uploads/audios/x.pdf'],
      ['확장자 없음', '/uploads/generated/noextension'],
      ['이미지 확장자 뒤에 다른 확장자', '/uploads/generated/x.png.html'],
    ])('%s: 내려받기 · 샌드박스 · 형식을 추측하지 않게', async (_name, uploadPath) => {
      const headers = await headersOf(uploadPath);
      expect(headers['content-disposition']).toMatch(/^attachment; filename="/);
      expect(headers['content-security-policy']).toBe("default-src 'none'; sandbox");
      expect(headers['x-content-type-options']).toBe('nosniff');
    });

    test.each([
      ['png', '/uploads/generated/x.png'], ['jpg', '/uploads/reference/x.jpg'], ['jpeg', '/uploads/reference/x.jpeg'], ['대문자 확장자', '/uploads/generated/x.PNG'],
      ['webp', '/uploads/generated/x.webp'], ['gif', '/uploads/generated/x.gif'], ['mp4', '/uploads/videos/x.mp4'], ['webm', '/uploads/videos/x.webm'],
      ['mov', '/uploads/videos/x.mov'], ['flac', '/uploads/audios/x.flac'], ['mp3', '/uploads/audios/x.mp3'], ['wav', '/uploads/audios/x.wav'],
    ])('%s: 내려받기 헤더를 붙이지 않는다', async (_name, uploadPath) => {
      const headers = await headersOf(uploadPath);
      expect(headers['content-disposition']).toBeUndefined();
      expect(headers['content-security-policy']).toBeUndefined();
    });
  });

  // ── SVG 보안 헤더 (#1132) ──
  // 헤더는 파일을 찾기 전에 붙는다 — 테스트용 파일 없이 서명만으로 확인한다

  describe('SVG 응답 헤더 (#1132)', () => {
    test('.svg 는 스크립트를 막는 CSP 샌드박스와 nosniff 를 붙인다', async () => {
      const { path: urlPath, expires, sig } = parseSignedUrl(generateSignedUrl('/uploads/generated/x.svg'));
      const res = await request(app).get(urlPath).query({ expires, sig });
      expect(res.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });

    test('다른 형식에는 붙이지 않는다', async () => {
      const { path: urlPath, expires, sig } = parseSignedUrl(generateSignedUrl('/uploads/generated/x.png'));
      const res = await request(app).get(urlPath).query({ expires, sig });
      expect(res.headers['content-security-policy']).toBeUndefined();
    });
  });

  // ── 복합 공격 시나리오 ──

  describe('복합 공격 시나리오', () => {
    test('allowlist 우회 시도: generated/../backup-temp', async () => {
      const res = await request(app)
        .get('/api/files/generated/../backup-temp/data.zip')
        .query({ expires: '9999999999', sig: 'fakesig' });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Access denied');
    });

    test('서명은 유효하지만 다른 파일 경로로 변경 시 거부', async () => {
      // generated/a.png에 대한 유효한 서명 생성
      const signedUrl = generateSignedUrl('/uploads/generated/a.png');
      const { expires, sig } = parseSignedUrl(signedUrl);

      // 다른 파일 경로로 접근 시도
      const res = await request(app)
        .get('/api/files/generated/b.png')
        .query({ expires, sig });

      expect(res.status).toBe(403);
      expect(res.body.message).toBe('Invalid signature');
    });
  });
});
