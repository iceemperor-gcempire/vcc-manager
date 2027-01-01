// 가짜 provider(HTTP 9000) + 가짜 메일 서버(SMTP 2525). 오류 모드에서는 받은 헤더·주소·본문을 오류 본문에 그대로 되돌린다.
// 'sse_error' 모드는 스트림 요청에만 걸린다 — 200 으로 연 스트림 안의 오류 이벤트에 같은 값을 담는다.
const http = require('http'); const net = require('net'); const fs = require('fs');
let mode = 'ok';
// 받은 요청 — 드라이버가 요청마다 글에 넣은 표시(canaryreq-…)를 어느 응답 방식 · 경로에서 받았는지 센다.
// 드라이버는 그 요청이 정말 여기까지 왔는지 본다. 표시 · 응답 방식 · 경로 말고 다른 값은 담지 않는다
const seen = {};
process.on('uncaughtException', (e) => console.log('stub error ' + e.message));
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
http.createServer((req, res) => {
  let body = ''; req.on('data', c => { if (body.length < 200000) body += c; });
  req.on('end', () => {
    if (req.url === '/__mode') { mode = JSON.parse(body).mode; res.end('ok'); return; }
    if (req.url === '/__seen') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(seen)); return; }
    if (req.url === '/__seen_reset') { for (const k of Object.keys(seen)) delete seen[k]; res.end('ok'); return; }
    for (const tag of new Set(body.match(/canaryreq-[0-9a-f]{16}/g) || [])) {
      const k = tag + ' ' + mode + ' ' + req.url.split('?')[0];
      seen[k] = (seen[k] || 0) + 1;
    }
    const echo = `auth=${req.headers.authorization || ''} xkey=${req.headers['x-goog-api-key'] || ''} url=${req.url} body=${body.slice(0, 4000)}`;
    const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (mode === 'e401') return json(401, { error: { message: 'Incorrect API key provided: ' + echo, type: 'invalid_request_error', code: 'invalid_api_key' } });
    if (mode === 'e500') return json(500, { error: { message: 'upstream exploded: ' + echo, status: 'INTERNAL' } });
    if (mode === 'garbage') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html><body>proxy error ' + echo + '</body></html>'); }
    const u = req.url.split('?')[0];
    // 스트림 응답 — 'sse_error' 방식이면 HTTP 200 으로 연 스트림 안에서 받은 값을 오류 문구에 담아 되돌린다
    const sse = (events) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); for (const e of events) res.write('data: ' + JSON.stringify(e) + '\n\n'); res.end(); };
    const streamFail = mode === 'sse_error';
    // OpenAI Responses (채팅 — OpenAI 서버)
    if (u === '/v1/responses') {
      if (streamFail) return sse([{ type: 'response.output_text.delta', delta: 'partial ' }, { type: 'error', message: 'stream failed: ' + echo }]);
      return sse([
        { type: 'response.output_text.delta', delta: 'stub answer' },
        { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'stub answer' }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } },
      ]);
    }
    // Gemini Interactions (채팅 — Gemini 서버)
    if (u === '/v1beta/interactions') {
      const start = [{ event_type: 'step.start', index: 0, step: { type: 'model_output' } }];
      if (streamFail) return sse([...start, { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'partial ' } }, { event_type: 'error', error: { message: 'stream failed: ' + echo, code: 500 } }]);
      return sse([...start,
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'stub answer' } },
        { event_type: 'step.stop', index: 0 },
        { event_type: 'interaction.completed', interaction: { status: 'completed', usage: { total_input_tokens: 1, total_output_tokens: 1, total_tokens: 2 } } },
      ]);
    }
    if (u === '/v1/models') return json(200, { object: 'list', data: [{ id: 'canary-model', object: 'model' }] });
    if (u === '/v1beta/models') return json(200, { models: [{ name: 'models/canary-model', displayName: 'canary', supportedGenerationMethods: ['generateContent'] }] });
    if (u === '/v1/chat/completions') {
      let p = {}; try { p = JSON.parse(body); } catch {}
      if (p.stream && streamFail) return sse([{ choices: [{ delta: { content: 'partial ' } }] }, { error: { message: 'stream failed: ' + echo } }]);
      if (p.stream) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'stub answer' } }] }) + '\n\n');
        res.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) + '\n\n');
        return res.end('data: [DONE]\n\n');
      }
      return json(200, { choices: [{ message: { role: 'assistant', content: 'stub answer' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    }
    if (u.startsWith('/v1/images/')) return json(200, { created: 1, data: [{ b64_json: PNG }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } });
    if (u.includes(':generateContent') || u.includes(':streamGenerateContent')) return json(200, { candidates: [{ content: { parts: [{ text: 'stub answer' }, { inlineData: { mimeType: 'image/png', data: PNG } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } });
    json(404, { error: { message: 'no route ' + echo } });
  });
}).listen(9000);
net.createServer((sock) => {
  let buf = ''; let inData = false; let loginStep = 0;
  sock.write('220 stub ESMTP\r\n');
  sock.on('error', () => {});
  sock.on('data', (c) => {
    buf += c.toString('latin1');
    for (;;) {
      if (inData) {
        const i = buf.indexOf('\r\n.\r\n'); if (i < 0) return;
        fs.appendFileSync('/tmp/mail.txt', buf.slice(0, i) + '\n=====\n'); buf = buf.slice(i + 5); inData = false; sock.write('250 queued\r\n'); continue;
      }
      const i = buf.indexOf('\r\n'); if (i < 0) return;
      const line = buf.slice(0, i); buf = buf.slice(i + 2); const up = line.toUpperCase();
      if (loginStep > 0) { loginStep--; sock.write(loginStep ? '334 UGFzc3dvcmQ6\r\n' : (mode === 'smtpfail' ? '535 auth failed\r\n' : '235 ok\r\n')); continue; }
      if (up.startsWith('EHLO') || up.startsWith('HELO')) sock.write('250-stub\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (up.startsWith('AUTH PLAIN')) sock.write(mode === 'smtpfail' ? '535 auth failed\r\n' : '235 ok\r\n');
      else if (up.startsWith('AUTH LOGIN')) { loginStep = 2; sock.write('334 VXNlcm5hbWU6\r\n'); }
      else if (up.startsWith('DATA')) { inData = true; sock.write('354 go\r\n'); }
      else if (up.startsWith('QUIT')) { sock.write('221 bye\r\n'); sock.end(); }
      else sock.write('250 ok\r\n');
    }
  });
}).listen(2525);
console.log('stub up');
