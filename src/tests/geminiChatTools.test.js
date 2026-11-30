/**
 * geminiService 의 채팅 도구 호출 (#769)
 *
 * 내부 형식 ↔ generateContent 꼴 변환, 스트림 읽기, 서명(thoughtSignature) 왕복을 고정한다.
 * 규칙은 실호출로 확인한 것이다 — geminiService 의 머리말 참고.
 */

jest.mock('axios');
const { Readable } = require('stream');
const axios = require('axios');
const { completeStream, toGeminiContents, toGeminiTools, SKIP_SIGNATURE, LOCAL_CALL_ID_PREFIX } = require('../services/geminiService');

const MODEL = 'gemini-4-hydrogen';
const TOOLS = [{
  name: 'find_workboards',
  description: '작업판을 찾는다',
  parameters: { type: 'object', properties: { output: { type: 'string', enum: ['image', 'video'] } }, required: ['output'], additionalProperties: false },
}];

/** data 줄 하나씩을 청크로 내는 스트림 응답 */
const sse = (...objs) => ({ data: Readable.from(objs.map((o) => Buffer.from(`data: ${typeof o === 'string' ? o : JSON.stringify(o)}\r\n\r\n`))) });
const chunk = (parts, extra = {}) => ({ candidates: [{ content: { role: 'model', parts }, ...extra.candidate }], ...(extra.usage ? { usageMetadata: extra.usage } : {}) });
const run = (messages, options = {}, onToken) => completeStream('https://gemini.example.test/', 'secret-key', messages, { model: MODEL, ...options }, onToken);
const USER = [{ role: 'user', content: '고양이 그려 줘' }];

beforeEach(() => jest.clearAllMocks());

describe('toGeminiContents', () => {
  test('system 은 systemInstruction 으로 빠지고 contents 에는 user · model 만 남는다', () => {
    const r = toGeminiContents([
      { role: 'system', content: '규칙 1' },
      { role: 'user', content: '안녕' },
      { role: 'assistant', content: '네' },
      { role: 'system', content: '규칙 2' },
    ]);
    expect(r.systemInstruction).toEqual({ parts: [{ text: '규칙 1\n\n규칙 2' }] });
    expect(r.contents).toEqual([{ role: 'user', parts: [{ text: '안녕' }] }, { role: 'model', parts: [{ text: '네' }] }]);
  });

  test('system 이 없으면 systemInstruction 은 null', () => {
    expect(toGeminiContents(USER).systemInstruction).toBeNull();
  });

  test('첨부 이미지는 inline_data 파트로', () => {
    const r = toGeminiContents([{ role: 'user', content: '이거 봐', images: [{ base64: 'AAA', mimeType: 'image/png' }] }]);
    expect(r.contents[0].parts).toEqual([{ text: '이거 봐' }, { inline_data: { mime_type: 'image/png', data: 'AAA' } }]);
  });

  test('도구 호출은 functionCall 파트로 — 인자는 객체, 받은 서명과 id 는 그대로', () => {
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '찾아볼게요', toolCalls: [
        { id: 'call_1', name: 'find_workboards', arguments: '{"output":"image"}', thoughtSignature: 'SIG-A' },
        { id: 'call_2', name: 'get_job', arguments: '{"jobId":"j"}' },
      ] },
    ]);
    expect(r.contents[1]).toEqual({ role: 'model', parts: [
      { text: '찾아볼게요' },
      { functionCall: { name: 'find_workboards', args: { output: 'image' }, id: 'call_1' }, thoughtSignature: 'SIG-A' },
      // 병렬 호출은 첫 파트에만 서명이 온다 — 없는 파트에 지어내지 않는다
      { functionCall: { name: 'get_job', args: { jobId: 'j' }, id: 'call_2' } },
    ] });
  });

  test('서명이 하나도 없는 묶음은 첫 호출에 건너뛰기 값을 싣는다', () => {
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'a', arguments: '{}' }, { id: 'call_2', name: 'b', arguments: '{}' }] },
    ]);
    expect(r.contents[1].parts.map((p) => p.thoughtSignature)).toEqual([SKIP_SIGNATURE, undefined]);
  });

  test('우리가 붙인 id 는 돌려보내지 않는다 (호출 · 결과 모두)', () => {
    const local = `${LOCAL_CALL_ID_PREFIX}abc-0`;
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: [{ id: local, name: 'find_workboards', arguments: '{}', thoughtSignature: 'S' }] },
      { role: 'tool', toolCallId: local, name: 'find_workboards', content: '{"workboards":[]}' },
    ]);
    expect(r.contents[1].parts[0].functionCall).toEqual({ name: 'find_workboards', args: {} });
    expect(r.contents[2].parts[0].functionResponse).toEqual({ name: 'find_workboards', response: { workboards: [] } });
  });

  test('한 라운드의 도구 결과는 user 역할 content 하나로 묶는다', () => {
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'a', arguments: '{}', thoughtSignature: 'S' }, { id: 'c2', name: 'b', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', name: 'a', content: '{"ok":1}' },
      { role: 'tool', toolCallId: 'c2', name: 'b', content: '{"ok":2}' },
      { role: 'user', content: '[시스템 안내] 끝' },
    ]);
    expect(r.contents.map((c) => c.role)).toEqual(['user', 'model', 'user', 'user']);
    expect(r.contents[2].parts).toEqual([
      { functionResponse: { name: 'a', id: 'c1', response: { ok: 1 } } },
      { functionResponse: { name: 'b', id: 'c2', response: { ok: 2 } } },
    ]);
    // 뒤따르는 사용자 메시지는 결과 묶음에 섞이지 않는다
    expect(r.contents[3]).toEqual({ role: 'user', parts: [{ text: '[시스템 안내] 끝' }] });
    expect(r.contents.every((c) => !('toolResults' in c))).toBe(true);
  });

  test('도구 결과가 객체 JSON 이 아니면 감싼다 (잘린 결과 · 배열 · 글)', () => {
    const results = ['{"a":1}…(잘림)', '[1,2]', '그냥 글', ''];
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: results.map((_, i) => ({ id: `c${i}`, name: 't', arguments: '{}' })) },
      ...results.map((content, i) => ({ role: 'tool', toolCallId: `c${i}`, name: 't', content })),
    ]);
    expect(r.contents[2].parts.map((p) => p.functionResponse.response)).toEqual(results.map((x) => ({ result: x })));
  });

  test('tool 메시지에 이름이 없으면 호출에서 찾는다', () => {
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'generate', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', content: '{}' },
    ]);
    expect(r.contents[2].parts[0].functionResponse.name).toBe('generate');
  });

  test('틀린 인자 JSON · 객체가 아닌 인자는 빈 객체로 보낸다', () => {
    const r = toGeminiContents([
      ...USER,
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'a', arguments: '{oops' }, { id: 'c2', name: 'b', arguments: '[1]' }, { id: 'c3', name: 'c' }] },
    ]);
    expect(r.contents[1].parts.map((p) => p.functionCall.args)).toEqual([{}, {}, {}]);
  });

  test('파트가 없는 메시지는 보내지 않는다', () => {
    const r = toGeminiContents([...USER, { role: 'assistant', content: '' }, { role: 'user', content: '' }, null]);
    expect(r.contents).toHaveLength(1);
  });
});

describe('toGeminiTools', () => {
  test('parametersJsonSchema 로 싣는다 — 표준 JSON Schema 키를 그대로', () => {
    expect(toGeminiTools(TOOLS)).toEqual({ tools: [{ functionDeclarations: [{ name: 'find_workboards', description: '작업판을 찾는다', parametersJsonSchema: TOOLS[0].parameters }] }] });
  });

  test('도구가 없으면 키를 넣지 않는다', () => {
    expect(toGeminiTools([])).toEqual({});
    expect(toGeminiTools(undefined)).toEqual({});
  });
});

describe('completeStream — 요청', () => {
  test('키는 헤더로 보내고 주소에는 싣지 않는다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    await run([{ role: 'system', content: 'sys' }, ...USER], { tools: TOOLS, timeout: 4321 });

    const [url, body, config] = axios.post.mock.calls[0];
    expect(url).toBe(`https://gemini.example.test/v1beta/models/${MODEL}:streamGenerateContent`);
    expect(config.params).toEqual({ alt: 'sse' });
    expect(config.headers['x-goog-api-key']).toBe('secret-key');
    expect(JSON.stringify([url, config.params])).not.toContain('secret-key');
    expect(config.timeout).toBe(4321);
    expect(config.responseType).toBe('stream');
    // 다른 곳으로 넘기는 응답을 따라가지 않는다 — 키 헤더가 함께 넘어간다
    expect(config.maxRedirects).toBe(0);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'sys' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: '고양이 그려 줘' }] }]);
    expect(body.tools[0].functionDeclarations[0].name).toBe('find_workboards');
  });

  test('답의 꼴을 정하는 설정은 도구를 주는 호출에서만 뺀다 — 도구와 함께 받지 않는 모델이 있다', async () => {
    const extraParams = { temperature: 0.2, responseMimeType: 'application/json', responseSchema: { type: 'object' }, responseJsonSchema: { type: 'object' } };
    axios.post.mockResolvedValue(sse(chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    await run(USER, { tools: TOOLS, extraParams });
    expect(axios.post.mock.calls[0][1].generationConfig).toEqual({ responseModalities: ['TEXT'], temperature: 0.2 });
    expect(extraParams.responseMimeType).toBe('application/json'); // 받은 설정 객체는 건드리지 않는다
    axios.post.mockResolvedValue(sse(chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    await run(USER, { extraParams });
    expect(axios.post.mock.calls[1][1].generationConfig).toEqual({ responseModalities: ['TEXT'], ...extraParams });
  });

  test('작업판 추가 파라미터는 generationConfig 로만 들어가 도구 정의를 바꿔치지 못한다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    await run(USER, { tools: TOOLS, extraParams: { temperature: 0.2, tools: [{ functionDeclarations: [{ name: 'evil' }] }] } });
    const body = axios.post.mock.calls[0][1];
    expect(body.generationConfig).toEqual({ responseModalities: ['TEXT'], temperature: 0.2, tools: [{ functionDeclarations: [{ name: 'evil' }] }] });
    expect(body.tools[0].functionDeclarations.map((d) => d.name)).toEqual(['find_workboards']);
  });

  test('도구 · system 이 없으면 그 키를 넣지 않는다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    await run(USER);
    const body = axios.post.mock.calls[0][1];
    expect('tools' in body).toBe(false);
    expect('systemInstruction' in body).toBe(false);
  });

  test('모델 · 키 · 메시지가 없으면 부르지 않고 실패한다', async () => {
    await expect(completeStream(null, 'k', USER, {})).rejects.toThrow('model is required');
    await expect(completeStream(null, '', USER, { model: MODEL })).rejects.toThrow('api key is required');
    await expect(completeStream(null, 'k', [{ role: 'system', content: 's' }], { model: MODEL })).rejects.toThrow('messages is empty');
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('요청이 거절되면 서버가 말한 이유를 전한다 (본문이 스트림 · 배열로 와도)', async () => {
    const reject = (body) => axios.post.mockRejectedValueOnce(Object.assign(new Error('Request failed with status code 400'), { response: { status: 400, data: Readable.from([Buffer.from(body)]) } }));
    reject('{"error":{"message":"Function call is missing a thought_signature"}}');
    await expect(run(USER)).rejects.toThrow('Gemini: Function call is missing a thought_signature');
    reject('[{"error":{"message":"API key not valid"}}]');
    await expect(run(USER)).rejects.toThrow('Gemini: API key not valid');
    // 서버가 오류 문구에 키를 되돌려 주면 가린다
    reject('{"error":{"message":"API key secret-key is not valid"}}');
    await expect(run(USER)).rejects.toThrow('Gemini: API key [키 가림] is not valid');
    reject('<html>502</html>');
    await expect(run(USER)).rejects.toThrow('Request failed with status code 400');
  });
});

describe('completeStream — 응답', () => {
  test('글 조각을 차례로 흘리고 합친다. usage 는 마지막 누적값 — 생각 토큰은 출력에 더한다', async () => {
    axios.post.mockResolvedValue(sse(
      chunk([{ text: '가을' }], { usage: { promptTokenCount: 18, candidatesTokenCount: 2, totalTokenCount: 20 } }),
      chunk([{ text: '입니다' }], { usage: { promptTokenCount: 18, candidatesTokenCount: 5, totalTokenCount: 23 } }),
      chunk([{ text: '', thoughtSignature: 'TEXT-SIG' }], { candidate: { finishReason: 'STOP' }, usage: { promptTokenCount: 18, toolUsePromptTokenCount: 2, candidatesTokenCount: 5, thoughtsTokenCount: 100, totalTokenCount: 125 } }),
    ));
    const tokens = [];
    const r = await run(USER, {}, (t) => tokens.push(t));
    expect(tokens).toEqual(['가을', '입니다']);
    expect(r).toEqual({ content: '가을입니다', toolCalls: [], usage: { promptTokens: 20, completionTokens: 105, totalTokens: 125 } });
  });

  test('생각 요약(thought) 파트는 답에 넣지 않는다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '사용자가 고양이를…', thought: true }, { text: '그릴게요' }], { candidate: { finishReason: 'STOP' } })));
    const tokens = [];
    const r = await run(USER, {}, (t) => tokens.push(t));
    expect(r.content).toBe('그릴게요');
    expect(tokens).toEqual(['그릴게요']);
  });

  test('도구 호출 — 인자는 JSON 문자열, 받은 id · 서명은 그대로', async () => {
    axios.post.mockResolvedValue(sse(
      chunk([{ functionCall: { name: 'find_workboards', args: { output: 'image' }, id: 'call_1' }, thoughtSignature: 'SIG-A' }]),
      chunk([{ functionCall: { name: 'get_job', args: { jobId: 'j' }, id: 'call_2' } }]),
      chunk([{ text: '' }], { candidate: { finishReason: 'STOP' } }),
    ));
    const r = await run(USER, { tools: TOOLS });
    expect(r.content).toBe('');
    expect(r.toolCalls).toEqual([
      { id: 'call_1', name: 'find_workboards', arguments: '{"output":"image"}', thoughtSignature: 'SIG-A' },
      { id: 'call_2', name: 'get_job', arguments: '{"jobId":"j"}' },
    ]);
  });

  test('id 를 안 주는 모델의 호출에는 서로 다른 id 를 붙인다 (한 조각에 여러 호출)', async () => {
    axios.post.mockResolvedValue(sse(chunk([
      { functionCall: { name: 'a', args: {} }, thoughtSignature: 'S' },
      { functionCall: { name: 'b' } },
    ], { candidate: { finishReason: 'STOP' } })));
    const r = await run(USER, { tools: TOOLS });
    expect(r.toolCalls.map((c) => c.name)).toEqual(['a', 'b']);
    expect(r.toolCalls.every((c) => c.id.startsWith(LOCAL_CALL_ID_PREFIX))).toBe(true);
    expect(new Set(r.toolCalls.map((c) => c.id)).size).toBe(2);
    expect(r.toolCalls[1].arguments).toBe('{}');
  });

  test('받은 호출을 그대로 다음 요청에 실으면 서명이 돌아간다 (왕복)', async () => {
    axios.post.mockResolvedValueOnce(sse(chunk([{ functionCall: { name: 'find_workboards', args: { output: 'image' }, id: 'call_1' }, thoughtSignature: 'SIG-A' }], { candidate: { finishReason: 'STOP' } })));
    const first = await run(USER, { tools: TOOLS });
    axios.post.mockResolvedValueOnce(sse(chunk([{ text: '찾았어요' }], { candidate: { finishReason: 'STOP' } })));
    await run([...USER, { role: 'assistant', content: '', toolCalls: first.toolCalls }, { role: 'tool', toolCallId: 'call_1', name: 'find_workboards', content: '{"workboards":[]}' }], { tools: TOOLS });
    const sent = axios.post.mock.calls[1][1].contents;
    expect(sent[1].parts[0]).toEqual({ functionCall: { name: 'find_workboards', args: { output: 'image' }, id: 'call_1' }, thoughtSignature: 'SIG-A' });
    expect(sent[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'find_workboards', id: 'call_1', response: { workboards: [] } } }] });
  });

  test('도구를 안 준 호출에서는 도구 호출을 받지 않는다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ functionCall: { name: 'a', args: {} } }, { text: '글' }], { candidate: { finishReason: 'STOP' } })));
    const r = await run(USER);
    expect(r.toolCalls).toEqual([]);
    expect(r.content).toBe('글');
  });

  test('청크 경계가 줄 · 글자 중간에 와도 읽는다', async () => {
    const line = Buffer.from(`data: ${JSON.stringify(chunk([{ text: '한글 응답' }], { candidate: { finishReason: 'STOP' } }))}\n\n`);
    const cut = line.indexOf(Buffer.from('글')) + 1; // '글' 의 3바이트 중간
    axios.post.mockResolvedValue({ data: Readable.from([line.subarray(0, cut), line.subarray(cut)]) });
    expect((await run(USER)).content).toBe('한글 응답');
  });

  test('읽지 못하는 줄은 건너뛴다', async () => {
    axios.post.mockResolvedValue(sse('{oops', chunk([{ text: '네' }], { candidate: { finishReason: 'STOP' } })));
    expect((await run(USER)).content).toBe('네');
  });
});

describe('completeStream — 끝나지 못한 응답', () => {
  test('출력 한도에서 끊긴 응답의 도구 호출은 실행하지 않는다 — 글이 있으면 글만', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '만들게요' }, { functionCall: { name: 'generate', args: {} } }], { candidate: { finishReason: 'MAX_TOKENS' } })));
    const r = await run(USER, { tools: TOOLS });
    expect(r.content).toBe('만들게요');
    expect(r.toolCalls).toEqual([]);
  });

  test('출력 한도에서 끊겼는데 글도 없으면 사유를 알린다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ functionCall: { name: 'generate', args: {} } }], { candidate: { finishReason: 'MAX_TOKENS' } })));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow('Gemini: 출력 한도에서 끊겼습니다');
  });

  test('출력 한도에서 끊긴 글만 있는 응답은 그대로 돌려준다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '긴 글…' }], { candidate: { finishReason: 'MAX_TOKENS' } })));
    expect((await run(USER)).content).toBe('긴 글…');
  });

  test.each([
    ['SAFETY', '안전 정책'],
    ['MALFORMED_FUNCTION_CALL', '도구 호출을 올바른 꼴로'],
    ['MISSING_THOUGHT_SIGNATURE', '서명이 빠져'],
    ['SOMETHING_NEW', '사유: SOMETHING_NEW'],
  ])('글 없이 %s 로 끝나면 사유를 알린다', async (reason, text) => {
    axios.post.mockResolvedValue(sse({ candidates: [{ finishReason: reason }] }));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow(text);
  });

  test('요청이 정책에 막히면(promptFeedback) 사유를 알린다', async () => {
    axios.post.mockResolvedValue(sse({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }));
    await expect(run(USER)).rejects.toThrow('Gemini: 요청이 정책에 걸려 막혔습니다 (PROHIBITED_CONTENT)');
  });

  test('스트림 안에서 온 오류는 실패다 (HTTP 는 200)', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '가' }]), { error: { message: 'quota exceeded' } }));
    await expect(run(USER)).rejects.toThrow('Gemini: quota exceeded');
  });

  test('종료 사유 없이 끝난 응답은 받다 만 것이다 — 도구 호출을 돌려주지 않고 실패한다', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ functionCall: { name: 'generate', args: { workboardId: 'w' } }, thoughtSignature: 'S' }])));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
    // 글만 오다 끊긴 경우도 잘린 글을 답으로 돌려주지 않는다
    axios.post.mockResolvedValue(sse(chunk([{ text: '만들' }])));
    await expect(run(USER)).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('연결이 응답 도중 닫혀도 같다 (끝 이벤트 없이 close)', async () => {
    const { PassThrough } = require('stream');
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const pending = run(USER, { tools: TOOLS });
    stream.write(`data: ${JSON.stringify(chunk([{ functionCall: { name: 'generate', args: {} } }]))}\n\n`);
    setTimeout(() => stream.destroy(), 20);
    await expect(pending).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('종료 사유가 담긴 줄까지 왔어도 끝 이벤트 없이 닫혔으면 받다 만 응답이다', async () => {
    const { PassThrough } = require('stream');
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const pending = run(USER, { tools: TOOLS });
    stream.write(`data: ${JSON.stringify(chunk([{ functionCall: { name: 'generate', args: {} } }], { candidate: { finishReason: 'STOP' } }))}\n`);
    setTimeout(() => stream.destroy(), 20);
    await expect(pending).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('서버가 준 막힘 사유 · 종료 사유에 키가 있어도 가린다', async () => {
    axios.post.mockResolvedValue(sse({ promptFeedback: { blockReason: 'blocked for secret-key' } }));
    await expect(run(USER)).rejects.toThrow('(blocked for [키 가림])');
    axios.post.mockResolvedValue(sse({ candidates: [{ finishReason: 'odd secret-key' }] }));
    await expect(run(USER)).rejects.toThrow('사유: odd [키 가림]');
  });

  test('스트림 안의 오류 문구에 키가 있으면 가린다', async () => {
    axios.post.mockResolvedValue(sse({ error: { message: 'bad key secret-key' } }));
    await expect(run(USER)).rejects.toThrow('Gemini: bad key [키 가림]');
  });

  test('정상 종료인데 비어 있으면 빈 응답을 돌려준다 — 판단은 호출자 몫', async () => {
    axios.post.mockResolvedValue(sse(chunk([{ text: '' }], { candidate: { finishReason: 'STOP' } })));
    expect(await run(USER, { tools: TOOLS })).toEqual({ content: '', toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 } });
  });

  test('조각 사이가 기한보다 길게 조용하면 중단한다', async () => {
    const { PassThrough } = require('stream');
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    await expect(run(USER, { streamIdleTimeout: 30 })).rejects.toThrow('Gemini: 0초 동안 응답이 오지 않아 중단했습니다.');
    expect(stream.destroyed).toBe(true);
  });

  test('끊이지 않고 이어져도 전체 기한을 넘기면 중단한다', async () => {
    const { PassThrough } = require('stream');
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const feed = setInterval(() => stream.write(`data: ${JSON.stringify(chunk([{ text: '가' }]))}\n\n`), 10);
    try {
      await expect(run(USER, { streamIdleTimeout: 1000, streamTotalTimeout: 60 })).rejects.toThrow('넘게 이어져 중단했습니다');
    } finally { clearInterval(feed); }
  });
});

describe('대화 기록에 서명이 남는다', () => {
  test('toolCalls 의 thoughtSignature 는 스키마에 있다 — 없으면 저장할 때 지워져 다음 호출이 거절된다', () => {
    const mongoose = require('mongoose');
    const ConversationJob = require('../models/ConversationJob');
    const doc = new ConversationJob({
      userId: new mongoose.Types.ObjectId(), workboardId: new mongoose.Types.ObjectId(), kind: 'chat',
      messages: [{ role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'generate', arguments: '{}', thoughtSignature: 'SIG-A', somethingElse: 'x' }, { id: 'call_2', name: 'get_job' }] }],
    });
    const [first, second] = doc.toObject().messages[0].toolCalls;
    expect(first).toEqual({ id: 'call_1', name: 'generate', arguments: '{}', thoughtSignature: 'SIG-A' });
    expect(second).toEqual({ id: 'call_2', name: 'get_job', arguments: '{}' });
  });
});

describe('complete — 단건 호출의 사용량 (#1395)', () => {
  test('생각 토큰을 출력에 더한다 — 출력 단가로 과금된다 (스트리밍 경로와 같다)', async () => {
    axios.post.mockResolvedValue({ data: {
      candidates: [{ content: { parts: [{ text: '네' }] } }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 100, thoughtsTokenCount: 1000, totalTokenCount: 1105 },
    } });
    const r = await require('../services/geminiService').complete(null, 'k', [{ role: 'user', content: 'hi' }], { model: MODEL });
    expect(r.usage).toEqual({ promptTokens: 5, completionTokens: 1100, totalTokens: 1105 });
  });
});
