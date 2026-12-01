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
    expect(safeUrl(`/api/auth/verify-reset-token/${encodeURIComponent(TOKEN)}`)).not.toContain(TOKEN);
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

  test('프런트 nginx: 접근 로그가 가린 주소 변수를 쓰고, 토큰이 든 두 경로와 쿼리를 가린다', () => {
    const conf = read('nginx.conf.template');
    expect(conf).toMatch(/access_log\s+\S+\s+vcc_access;/);
    const format = conf.slice(conf.indexOf('log_format vcc_access'), conf.indexOf('server {'));
    expect(format).toContain('$log_request_uri');
    expect(format).toContain('$log_referer');
    // 원문 주소 변수는 형식에 쓰지 않는다
    for (const raw of ['$request ', '$request"', '$request_uri', '$http_referer', '$args', '$query_string']) expect(format).not.toContain(raw);
    expect(conf).toContain('api/auth/verify-reset-token|reset-password');
    expect(conf).toMatch(/map \$request_uri \$log_request_uri \{[\s\S]*\\\?[\s\S]*<args>/);
  });
});
