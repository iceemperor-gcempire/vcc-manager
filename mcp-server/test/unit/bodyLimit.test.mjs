// MCP 서버의 요청 본문 (#1470) — 실제 앱을 띄워 본다.
//   큰 이미지를 실은 요청이 본문 읽기에서 거절되지 않고, 본문 오류는 JSON 으로 답한다
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

let backend;
let mcp;
let port;
let BODY_LIMIT;

before(async () => {
  backend = http.createServer((req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: 'Invalid or revoked API key' }));
  });
  await new Promise((r) => backend.listen(0, '127.0.0.1', r));
  process.env.VCC_API_URL = `http://127.0.0.1:${backend.address().port}`;
  const mod = await import('../../src/httpTransport.js');
  BODY_LIMIT = mod.BODY_LIMIT;
  mcp = mod.createHttpApp().app.listen(0, '127.0.0.1');
  await new Promise((r) => mcp.once('listening', r));
  port = mcp.address().port;
});

after(async () => {
  await new Promise((r) => mcp.close(r));
  await new Promise((r) => backend.close(r));
});

const post = async (body, headers = {}) => {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* JSON 이 아니다 */ }
  return { status: res.status, type: res.headers.get('content-type') || '', text, json };
};
const callWith = (bytes) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'upload_image', arguments: { data: 'A'.repeat(bytes) } } });

test('상한은 45mb 다', () => {
  assert.equal(BODY_LIMIT, '45mb');
});

test('SDK 의 기본 상한(100KB)을 넘는 본문이 본문 읽기를 지나 처리기에 닿는다 — 세션 없는 요청이라 처리기가 400 으로 답한다', async () => {
  for (const bytes of [200 * 1024, 5 * 1024 * 1024, 40 * 1024 * 1024]) {
    const res = await post(callWith(bytes));
    assert.equal(res.status, 400, `${bytes} 바이트`);
    assert.deepEqual(res.json, { error: 'First request must be an initialize request' }, `${bytes} 바이트`);
  }
});

test('상한을 넘는 본문은 413 이고 JSON 으로 답한다 — 오류 페이지 · 스택을 내보내지 않는다', async () => {
  const res = await post(callWith(46 * 1024 * 1024));
  assert.equal(res.status, 413);
  assert.match(res.type, /application\/json/);
  assert.deepEqual(res.json, { jsonrpc: '2.0', error: { code: -32000, message: 'Request body too large (limit 45mb)' }, id: null });
  assert.doesNotMatch(res.text, /<html|\bat\s+\S+\s+\(|node_modules/);
});

test('JSON 이 아닌 본문은 400 이고 JSON 으로 답한다 — 읽던 원문과 스택을 내보내지 않는다', async () => {
  const res = await post('{"jsonrpc": "2.0", "secret-marker-in-body": ');
  assert.equal(res.status, 400);
  assert.match(res.type, /application\/json/);
  assert.deepEqual(res.json, { jsonrpc: '2.0', error: { code: -32000, message: 'Invalid request body' }, id: null });
  assert.doesNotMatch(res.text, /secret-marker-in-body|<html|node_modules/);
});

test('지원하지 않는 문자 인코딩의 본문은 본문 해석기가 정한 415 로 답한다 (JSON)', async () => {
  const res = await post('{}', { 'content-type': 'application/json; charset=iso-8859-1' });
  assert.equal(res.status, 415);
  assert.deepEqual(res.json, { jsonrpc: '2.0', error: { code: -32000, message: 'Invalid request body' }, id: null });
});

test('본문 오류가 아닌 요청은 전과 같다 — 키 없는 요청은 401 JSON', async () => {
  const res = await post(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }));
  assert.equal(res.status, 401);
  assert.match(res.type, /application\/json/);
  assert.match(res.json.error, /Bearer token/);
});
