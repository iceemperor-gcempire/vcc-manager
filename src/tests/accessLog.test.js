// 접근 로그에 자격 증명이 남지 않는다 (#1402) — 재설정 토큰, 다운로드 서명.
const fs = require('fs');
const path = require('path');
const express = require('express');
const morgan = require('morgan');
const request = require('supertest');
const { safeUrl, accessLogFormat } = require('../utils/accessLog');

const TOKEN = 'ab12'.repeat(16); // 재설정 토큰과 같은 꼴 (16진수 64자)
const SIG = 'c0ffee'.repeat(8);
const OBJECT_ID = '6b0c4c30a529374504ca9726';
const UUID = '3f2b8c1e-9a4d-4e6f-b1c2-7d8e9f0a1b2c';

describe('safeUrl — 값은 남기지 않고 어느 경로인지만 남긴다', () => {
  test.each([
    [`/api/auth/verify-reset-token/${TOKEN}`, '/api/auth/verify-reset-token/<가림>'],
    [`/api/files/generated/a.png?expires=1700000000&sig=${SIG}`, '/api/files/generated/a.png?expires&sig'],
    [`/api/files/backup/x.zip?sig=${SIG}&expires=1`, '/api/files/backup/x.zip?sig&expires'],
    ['/api/history?type=image&q=secret-search-words', '/api/history?type&q'],
    [`/api/jobs/${OBJECT_ID}`, `/api/jobs/${OBJECT_ID}`],
    [`/api/files/generated/${UUID}.png`, `/api/files/generated/${UUID}.png`],
    ['/api/jobs', '/api/jobs'],
    ['/', '/'],
  ])('%s', (url, expected) => {
    const out = safeUrl(url);
    expect(out).toBe(expected);
    expect(out).not.toContain(TOKEN);
    expect(out).not.toContain(SIG);
  });

  test('Referer(절대 주소) — 화면 주소의 토큰 · 쿼리 · 조각 · 사용자 정보를 뺀다', () => {
    expect(safeUrl(`https://vcc.example.com/reset-password/${TOKEN}`)).toBe('https://vcc.example.com/reset-password/<가림>');
    expect(safeUrl(`https://vcc.example.com/oauth/callback#token=${TOKEN}`)).toBe('https://vcc.example.com/oauth/callback');
    expect(safeUrl(`https://user:${TOKEN}@vcc.example.com/jobs?x=${TOKEN}`)).toBe('https://vcc.example.com/jobs?x');
    expect(safeUrl('https://vcc.example.com')).toBe('https://vcc.example.com/');
  });

  test('쿼리의 이름 자리에 값이 온 경우 · 퍼센트로 적힌 토큰도 가린다', () => {
    expect(safeUrl(`/api/x?${TOKEN}`)).toBe('/api/x?<가림>');
    // 글자마다 퍼센트로 적은 토큰 — 풀어서 본다 (encodeURIComponent 는 이 글자들을 바꾸지 않아 시험이 되지 않는다)
    const percent = [...TOKEN].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('');
    expect(percent).not.toContain(TOKEN);
    expect(safeUrl(`/api/auth/verify-reset-token/${percent}`)).toBe('/api/auth/verify-reset-token/<가림>');
    expect(safeUrl('/api/x/%E0%A4%A')).toBe('/api/x/%E0%A4%A'); // 풀리지 않는 조각에 던지지 않는다
  });

  test('주소가 없거나 글이 아니면 "-"', () => {
    for (const none of [undefined, null, '', 0, {}, []]) expect(safeUrl(none)).toBe('-');
  });
});

describe('실제 접근 로그 한 줄 — morgan 이 찍는 것 전체를 본다', () => {
  const run = async (format, url, headers = {}) => {
    const lines = [];
    const app = express();
    app.use(morgan(format, { stream: { write: (line) => lines.push(line) } }));
    app.use((req, res) => res.status(204).end());
    let req = request(app).get(url);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    await req;
    return lines.join('');
  };

  test('가린 형식에서는 토큰 · 서명이 남지 않는다 (요청 주소와 Referer 모두)', async () => {
    const format = accessLogFormat(morgan);
    const a = await run(format, `/api/auth/verify-reset-token/${TOKEN}`, { Referer: `https://vcc.example.com/reset-password/${TOKEN}` });
    const b = await run(format, `/api/files/backup/x.zip?expires=1&sig=${SIG}`);
    for (const line of [a, b]) { expect(line).not.toContain(TOKEN); expect(line).not.toContain(SIG); }
    expect(a).toContain('GET /api/auth/verify-reset-token/<가림> HTTP/1.1');
    expect(a).toContain('"https://vcc.example.com/reset-password/<가림>"');
    expect(b).toContain('GET /api/files/backup/x.zip?expires&sig HTTP/1.1');
    expect(b).toMatch(/ 204 /); // 나머지 칸(상태 등)은 그대로 찍힌다
  });

  test('고치기 전의 형식(combined)은 같은 요청에서 토큰 · 서명을 남긴다 — 이 테스트가 보는 것이 실제 문제다', async () => {
    expect(await run('combined', `/api/auth/verify-reset-token/${TOKEN}`)).toContain(TOKEN);
    expect(await run('combined', `/api/files/backup/x.zip?expires=1&sig=${SIG}`)).toContain(SIG);
  });
});

describe('구성 — 두 접근 로그가 가린 형식을 쓴다', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', '..', ...p), 'utf8');

  test('백엔드: morgan 을 가린 형식으로만 건다', () => {
    const uses = read('src', 'server.js').split('\n').filter((l) => /morgan\(/.test(l) && !/require\(/.test(l));
    expect(uses.map((l) => l.trim())).toEqual(['app.use(morgan(accessLogFormat(morgan)));']);
  });

  describe('프런트 nginx', () => {
    const conf = read('nginx.conf.template');
    /** 템플릿의 map 블록을 읽어 nginx 처럼 적용한다 — 위에서부터 처음 맞는 정규식의 값, 없으면 default */
    const mapOf = (source, target) => {
      const block = new RegExp(`map \\${source} \\${target} \\{([\\s\\S]*?)\\n\\}`).exec(conf);
      expect(block).not.toBeNull();
      const rules = [];
      let fallback = null;
      for (const line of block[1].split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))) {
        const regex = /^"~(\*?)(.+?)"\s+"(.*)";$/.exec(line);
        if (regex) rules.push({ re: new RegExp(regex[2], regex[1] ? 'i' : ''), value: regex[3] });
        else if (/^default\s/.test(line)) fallback = line;
        else throw new Error(`읽지 못한 map 줄: ${line}`);
      }
      expect(fallback).toBe(`default  ${source};`);
      return (input) => {
        for (const { re, value } of rules) {
          const m = re.exec(input);
          if (m) return value.replace(/\$\{(\w+)\}/g, (_, name) => (m.groups && m.groups[name]) || '');
        }
        return input;
      };
    };

    test('접근 로그가 가린 주소 변수만 쓴다', () => {
      expect(conf).toMatch(/access_log\s+\S+\s+vcc_access;/);
      const format = conf.slice(conf.indexOf('log_format vcc_access'), conf.indexOf('server {'));
      expect(format).toContain('$log_request_uri');
      expect(format).toContain('$log_referer');
      for (const raw of ['$request ', '$request"', '$request_uri', '$http_referer', '$args', '$query_string']) expect(format).not.toContain(raw);
    });

    test('요청 주소 — 토큰이 든 경로는 이름 · 대소문자와 상관없이 가리고, 쿼리는 통째로 뺀다', () => {
      const log = mapOf('$request_uri', '$log_request_uri');
      const cases = {
        [`/reset-password/${TOKEN}`]: '/reset-password/<masked>',
        [`/api/auth/verify-reset-token/${TOKEN}`]: '/api/auth/verify-reset-token/<masked>',
        [`/api/auth/Verify-Reset-Token/${TOKEN}`]: '/api/auth/Verify-Reset-Token/<masked>',
        [`/API/AUTH/VERIFY-RESET-TOKEN/${TOKEN}?x=1`]: '/API/AUTH/VERIFY-RESET-TOKEN/<masked>',
        // 처음 나오는 토큰부터 뒤는 통째로 뺀다 — 뒤에 토큰이 더 있어도 남지 않는다
        [`/some/new/route/${TOKEN}/more`]: '/some/new/route/<masked>',
        [`/reset-password/${TOKEN}/${SIG}`]: '/reset-password/<masked>',
        [`/reset-password/${TOKEN}/${TOKEN}?x=${SIG}`]: '/reset-password/<masked>',
        [`/api/files/generated/a.png?expires=1700000000&sig=${SIG}`]: '/api/files/generated/a.png?<args>',
        [`/api/Files/backup/x.zip?sig=${SIG}`]: '/api/Files/backup/x.zip?<args>',
        ['/api/history?type=image&q=words']: '/api/history?<args>',
        // 가리지 않는 것 — 로그로 어느 요청인지 볼 수 있어야 한다
        [`/api/jobs/${OBJECT_ID}`]: `/api/jobs/${OBJECT_ID}`,
        [`/api/files/generated/${UUID}.png`]: `/api/files/generated/${UUID}.png`,
        ['/jobs']: '/jobs',
      };
      for (const [input, expected] of Object.entries(cases)) {
        const out = log(input);
        expect(out).toBe(expected);
        expect(out).not.toContain(TOKEN);
        expect(out).not.toContain(SIG);
      }
    });

    test('Referer — 화면 주소의 토큰 · 쿼리 · 조각을 가린다', () => {
      const log = mapOf('$http_referer', '$log_referer');
      expect(log(`https://vcc.example.com/reset-password/${TOKEN}`)).toBe('https://vcc.example.com/reset-password/<masked>');
      expect(log(`https://vcc.example.com/Reset-Password/${TOKEN}?a=b`)).toBe('https://vcc.example.com/Reset-Password/<masked>');
      expect(log(`https://vcc.example.com/reset-password/${TOKEN}/${SIG}/x`)).toBe('https://vcc.example.com/reset-password/<masked>');
      expect(log(`https://vcc.example.com/oauth/callback#token=${TOKEN}`)).toBe('https://vcc.example.com/oauth/callback');
      expect(log(`https://vcc.example.com/jobs?x=${TOKEN}`)).toBe('https://vcc.example.com/jobs');
      expect(log('https://vcc.example.com/jobs')).toBe('https://vcc.example.com/jobs');
    });

    test('오류 로그 — 주소의 쿼리에 자격 증명이 실리는 경로만 줄인다. 다른 경로의 오류 로그는 그대로다', () => {
      // 오류 로그는 형식을 바꿀 수 없고 줄마다 요청 주소 원문이 붙는다. 주소로 자격 증명을 받는 경로는 둘이다:
      // 파일 · 백업 다운로드(서명)와 Google 로그인 콜백(인가 코드). 그 둘만 줄이고, 운영에 필요한 나머지 오류 줄은 잃지 않는다
      const server = conf.slice(conf.indexOf('server {'));
      const api = server.slice(server.indexOf('location /api {'), server.indexOf('location /uploads'));
      const nested = /location ~\* (\^\/api\/\S+) \{([\s\S]*?)\}/.exec(api);
      expect(nested).not.toBeNull();
      expect(nested[2]).toMatch(/error_log\s+\S+\s+crit;/);
      expect(nested[2]).toMatch(/proxy_pass\s+http:\/\/backend:3000;/); // proxy_pass 는 물려받지 않는다

      // 그 위치 지정을 실제 주소에 대 본다 (nginx 의 ~* 는 대소문자를 가리지 않는다)
      const quiet = new RegExp(nested[1], 'i');
      for (const path of ['/api/files/generated/a.png', '/api/files/backup/x.zip', '/api/Files/backup/x.zip', '/api/auth/google/callback', '/api/auth/google/callback/']) expect(quiet.test(path)).toBe(true);
      // 줄이지 않는 것 — 로그인 · 재설정 · 일반 API 의 오류 원인은 로그에 남는다
      for (const path of ['/api/auth/signin', '/api/auth/verify-reset-token', '/api/auth/reset-password', '/api/auth/google', '/api/auth/me', '/api/history', '/api/jobs/6b0c4c30a529374504ca9726', '/api/filesystem']) expect(quiet.test(path)).toBe(false);

      // 수준을 바꾸는 곳은 그 하나뿐이다 — 서버 전체의 오류 로그를 줄이지 않는다
      const levels = [...server.matchAll(/^\s*error_log\s+\S+\s+(\w+);/gm)].map((m) => m[1]);
      expect(levels).toEqual(['crit']);
    });

    test('주소로 자격 증명을 받는 백엔드 경로는 오류 로그를 줄인 범위 안에 있다', () => {
      // 쿼리로 서명을 받는 곳(파일 라우트)과 OAuth 콜백 — 라우트가 늘거나 옮겨지면 여기서 드러난다
      const auth = read('src', 'routes', 'auth.js');
      expect(auth).toMatch(/router\.get\('\/google\/callback'/);
      expect(read('src', 'utils', 'signedUrl.js')).toMatch(/\/api\/files\$\{filePath\}\?expires=/);
      // 경로에 토큰을 받는 인증 라우트는 없다 (재설정 토큰은 본문으로 받는다 — 별도 변경)
    });

    test('화면 문서가 Referer 를 보내지 않게 한다 — 옛 메일의 링크(토큰이 경로에 있다)를 연 화면의 주소가 다른 요청에 실려 가지 않는다', () => {
      const spa = /location \/ \{([\s\S]*?)\n    \}/.exec(conf);
      expect(spa).not.toBeNull();
      expect(spa[1]).toMatch(/add_header Referrer-Policy "no-referrer" always;/);
    });
  });
});
