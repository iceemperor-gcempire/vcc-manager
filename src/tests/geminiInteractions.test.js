/**
 * geminiInteractionsService — 채팅의 Gemini 경로 (#1406)
 *
 * 내부 형식 ↔ Interactions API 의 단계 변환, 스트림 읽기, 생각 단계의 왕복, 재시도 규칙을 고정한다.
 * 이벤트의 모양은 실호출에서 받은 것이다 (서명은 줄였다) — 서비스의 머리말과 #1406 참고.
 */

jest.mock('axios');
const { Readable, PassThrough } = require('stream');
const axios = require('axios');
const { completeStream, toInteractionSteps, toInteractionTools, toGenerationConfig } = require('../services/geminiInteractionsService');

const MODEL = 'gemini-4-hydrogen';
const TOOLS = [{
  name: 'find_workboards',
  description: '작업판을 찾는다',
  parameters: { type: 'object', properties: { output: { type: 'string', enum: ['image', 'video'] } }, required: ['output'], additionalProperties: false },
}];
const USER = [{ role: 'user', content: '고양이 그려 줘' }];
const THOUGHT = { type: 'thought', signature: 'ErcBCrQBAVjV' };

// ── 실호출에서 받은 이벤트의 모양 ──
const created = { interaction: { object: 'interaction', model: MODEL }, event_type: 'interaction.created' };
const statusUpdate = { status: 'in_progress', event_type: 'interaction.status_update' };
const thoughtStep = (index, signature = THOUGHT.signature) => [
  { index, step: { type: 'thought' }, event_type: 'step.start' },
  { index, delta: { signature, type: 'thought_signature' }, event_type: 'step.delta' },
  { index, event_type: 'step.stop' },
];
const textStep = (index, ...pieces) => [
  { index, step: { type: 'model_output' }, event_type: 'step.start' },
  ...pieces.map((text) => ({ index, delta: { text, type: 'text' }, event_type: 'step.delta' })),
  { index, event_type: 'step.stop' },
];
const callStep = (index, id, name, ...argPieces) => [
  { index, step: { id, type: 'function_call', name, arguments: {} }, event_type: 'step.start' },
  ...argPieces.map((a) => ({ index, delta: { arguments: a, type: 'arguments_delta' }, event_type: 'step.delta' })),
  { index, event_type: 'step.stop' },
];
const completedEvent = (status = 'completed', usage = {}) => ({
  interaction: { status, usage: { total_tokens: 0, total_input_tokens: 0, total_cached_tokens: 0, total_output_tokens: 0, total_tool_use_tokens: 0, total_thought_tokens: 0, ...usage } },
  event_type: 'interaction.completed',
});
const sse = (...events) => ({ data: Readable.from([...events, '[DONE]'].map((e) => Buffer.from(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`))) });
const answer = (text = '네', status = 'completed', usage) => sse(created, statusUpdate, ...thoughtStep(0), ...textStep(1, text), completedEvent(status, usage));
const run = (messages, options = {}, onToken) => completeStream('https://gemini.example.test/', 'secret-key', messages, { model: MODEL, log: () => {}, ...options }, onToken);
const sentBody = (n = 0) => axios.post.mock.calls[n][1];

beforeEach(() => jest.clearAllMocks());

describe('toInteractionSteps', () => {
  test('system 은 system_instruction 으로 빠지고, 사용자 · 모델의 글은 단계가 된다', () => {
    const r = toInteractionSteps([
      { role: 'system', content: '규칙 1' },
      { role: 'user', content: '안녕' },
      { role: 'assistant', content: '네' },
      { role: 'system', content: '규칙 2' },
    ]);
    expect(r.systemInstruction).toBe('규칙 1\n\n규칙 2');
    expect(r.steps).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: '안녕' }] },
      { type: 'model_output', content: [{ type: 'text', text: '네' }] },
    ]);
    expect(toInteractionSteps(USER).systemInstruction).toBeNull();
  });

  test('첨부 이미지는 image 내용으로', () => {
    const r = toInteractionSteps([{ role: 'user', content: '이거 봐', images: [{ base64: 'AAAA', mimeType: 'image/png' }, { base64: 'BBBB' }] }]);
    expect(r.steps[0].content).toEqual([
      { type: 'text', text: '이거 봐' },
      { type: 'image', data: 'AAAA', mime_type: 'image/png' },
      { type: 'image', data: 'BBBB', mime_type: 'image/jpeg' },
    ]);
  });

  test('assistant 메시지는 생각 → 글 → 도구 호출 순서의 단계가 된다 — 생각은 받은 그대로, 호출의 인자는 객체로', () => {
    const thought = { type: 'thought', signature: 'SIG', summary: [{ type: 'text', text: '요약' }], extra: { kept: true } };
    const r = toInteractionSteps([
      { role: 'assistant', content: '찾아볼게요', thoughts: [thought], toolCalls: [{ id: 'c1', name: 'find_workboards', arguments: '{"output":"image"}' }, { id: 'c2', name: 'find_workboards', arguments: '{"output":"video"}' }] },
    ]);
    expect(r.steps).toEqual([
      thought,
      { type: 'model_output', content: [{ type: 'text', text: '찾아볼게요' }] },
      { type: 'function_call', id: 'c1', name: 'find_workboards', arguments: { output: 'image' } },
      { type: 'function_call', id: 'c2', name: 'find_workboards', arguments: { output: 'video' } },
    ]);
    expect(r.steps[0]).toBe(thought); // 고치지 않는다
  });

  test('withThoughts: false 면 생각 단계만 뺀다', () => {
    const r = toInteractionSteps([{ role: 'assistant', content: '네', thoughts: [THOUGHT] }], { withThoughts: false });
    expect(r.steps).toEqual([{ type: 'model_output', content: [{ type: 'text', text: '네' }] }]);
  });

  test('돌려보낼 수 없는 꼴의 생각(서명 없음 · 다른 종류 · 객체 아님)은 보내지 않는다', () => {
    const r = toInteractionSteps([{ role: 'assistant', content: '네', thoughts: [null, 'x', { type: 'thought' }, { type: 'thought', signature: '' }, { type: 'model_output', signature: 'S' }, THOUGHT] }]);
    expect(r.steps).toEqual([THOUGHT, { type: 'model_output', content: [{ type: 'text', text: '네' }] }]);
  });

  test('도구 결과는 function_result 단계 — 호출 id 로 잇고, 이름이 없으면 호출에서 찾는다', () => {
    const r = toInteractionSteps([
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'find_workboards', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', content: '{"workboards":[]}' },
      { role: 'tool', toolCallId: 'c9', name: 'get_job', content: '잘린 결과…' },
    ]);
    expect(r.steps.slice(1)).toEqual([
      { type: 'function_result', name: 'find_workboards', call_id: 'c1', result: [{ type: 'text', text: '{"workboards":[]}' }] },
      { type: 'function_result', name: 'get_job', call_id: 'c9', result: [{ type: 'text', text: '잘린 결과…' }] },
    ]);
  });

  test('틀린 인자 JSON · 객체가 아닌 인자는 빈 객체로 보낸다', () => {
    const r = toInteractionSteps([{ role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 't', arguments: '{oops' }, { id: 'b', name: 't', arguments: '[1]' }, { id: 'c', name: 't' }] }]);
    expect(r.steps.map((s) => s.arguments)).toEqual([{}, {}, {}]);
  });

  test('옛 generateContent 경로가 호출에 저장한 서명은 보내지 않는다 — 옛 대화는 생각 단계 없이 이어진다', () => {
    const r = toInteractionSteps([{ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 't', arguments: '{}', thoughtSignature: 'OLD' }] }]);
    expect(r.steps).toEqual([{ type: 'function_call', id: 'c1', name: 't', arguments: {} }]);
  });

  test('내용이 없는 메시지는 단계로 내지 않는다', () => {
    expect(toInteractionSteps([{ role: 'user', content: '' }, { role: 'assistant', content: '' }, null]).steps).toEqual([]);
  });
});

describe('toInteractionTools · toGenerationConfig', () => {
  test('도구는 감싸지 않은 평평한 꼴 — JSON Schema 는 그대로', () => {
    expect(toInteractionTools(TOOLS)).toEqual([{ type: 'function', name: 'find_workboards', description: '작업판을 찾는다', parameters: TOOLS[0].parameters }]);
    expect(toInteractionTools([{ name: 'bare' }])).toEqual([{ type: 'function', name: 'bare', description: '', parameters: { type: 'object', properties: {} } }]);
    expect(toInteractionTools(undefined)).toEqual([]);
  });

  test('작업판 설정은 아는 칸만 옮긴다 — 옛 이름(camelCase)도 받고, 모르는 칸은 뺀다 (하나라도 있으면 요청이 거절된다)', () => {
    const r = toGenerationConfig({
      temperature: 0.2, topP: 0.9, topK: 40, maxOutputTokens: 1000, stopSequences: ['끝'], seed: 7,
      thinkingConfig: { thinkingLevel: 'HIGH' },
      responseMimeType: 'application/json', responseSchema: { type: 'object' }, tools: [{ name: 'evil' }], store: true,
    });
    expect(r.config).toEqual({ temperature: 0.2, top_p: 0.9, top_k: 40, max_output_tokens: 1000, stop_sequences: ['끝'], seed: 7, thinking_level: 'high' });
    expect(r.dropped.sort()).toEqual(['responseMimeType', 'responseSchema', 'store', 'tools']);
  });

  test('새 이름(snake_case)은 그대로, 빈 값은 건너뛴다', () => {
    expect(toGenerationConfig({ max_output_tokens: 50, thinking_level: 'low', thinking_summaries: 'none', temperature: null, top_p: undefined })).toEqual({
      config: { max_output_tokens: 50, thinking_level: 'low', thinking_summaries: 'none' }, dropped: [],
    });
    expect(toGenerationConfig(undefined)).toEqual({ config: {}, dropped: [] });
    expect(toGenerationConfig({ thinkingConfig: { thinkingBudget: 100 } })).toEqual({ config: {}, dropped: ['thinkingConfig'] });
  });
});

describe('completeStream — 요청', () => {
  test('Interactions 주소로, 키는 헤더로, 대화는 서버에 남기지 않는다 (store: false)', async () => {
    axios.post.mockResolvedValue(answer());
    await run([{ role: 'system', content: '규칙' }, ...USER], { tools: TOOLS, extraParams: { temperature: 1 }, timeout: 1234 });
    const [url, body, config] = axios.post.mock.calls[0];
    expect(url).toBe('https://gemini.example.test/v1beta/interactions');
    expect(JSON.stringify([url, config.params])).not.toContain('secret-key');
    expect(config.headers['x-goog-api-key']).toBe('secret-key');
    expect(config).toMatchObject({ params: { alt: 'sse' }, responseType: 'stream', timeout: 1234, maxRedirects: 0 });
    expect(body).toEqual({
      model: MODEL,
      store: false,
      stream: true,
      input: [{ type: 'user_input', content: [{ type: 'text', text: '고양이 그려 줘' }] }],
      system_instruction: '규칙',
      tools: [{ type: 'function', name: 'find_workboards', description: '작업판을 찾는다', parameters: TOOLS[0].parameters }],
      generation_config: { temperature: 1 },
    });
  });

  test('도구 · system · 설정이 없으면 그 키를 넣지 않는다. previous_interaction_id 는 쓰지 않는다', async () => {
    axios.post.mockResolvedValue(answer());
    await run(USER);
    expect(Object.keys(sentBody()).sort()).toEqual(['input', 'model', 'store', 'stream']);
  });

  test('작업판 설정의 모르는 칸은 빼고 보내고, 뺀 것을 로그에 남긴다', async () => {
    axios.post.mockResolvedValue(answer());
    const logs = [];
    await run(USER, { extraParams: { temperature: 0.2, responseMimeType: 'application/json', tools: [{ name: 'evil' }] }, log: (l) => logs.push(l) });
    expect(sentBody().generation_config).toEqual({ temperature: 0.2 });
    expect(sentBody().tools).toBeUndefined(); // 설정으로 도구 정의를 바꿔치지 못한다
    expect(logs.join('\n')).toMatch(/responseMimeType, tools/);
  });

  test('모델 · 키 · 메시지가 없으면 부르지 않고 실패한다', async () => {
    await expect(completeStream(null, 'k', USER, {})).rejects.toThrow('model is required');
    await expect(completeStream(null, '', USER, { model: MODEL })).rejects.toThrow('api key is required');
    await expect(completeStream(null, 'k', [{ role: 'system', content: 's' }], { model: MODEL })).rejects.toThrow('messages is empty');
    expect(axios.post).not.toHaveBeenCalled();
  });

  test('요청이 거절되면 서버가 말한 이유를 전한다 — 본문이 스트림으로 와도, 키가 들어 있으면 가린다', async () => {
    axios.post.mockRejectedValue({ response: { data: Readable.from([Buffer.from(JSON.stringify({ error: { message: 'bad key secret-key', code: 'invalid_request' } }))]) } });
    await expect(run(USER)).rejects.toThrow('Gemini: bad key <가림>');
    // 배열로 감싸 오는 경우
    axios.post.mockRejectedValue({ response: { data: Readable.from([Buffer.from(JSON.stringify([{ error: { message: 'wrapped', code: 'invalid_request' } }]))]) } });
    await expect(run(USER)).rejects.toThrow('Gemini: wrapped');
    axios.post.mockRejectedValue({ response: { data: { error: { message: "Model 'x' not found.", code: 'not_found' } } } });
    await expect(run(USER)).rejects.toThrow("Gemini: Model 'x' not found.");
    // 본문을 못 읽으면 원래 오류 그대로
    const raw = new Error('socket hang up');
    axios.post.mockRejectedValue(raw);
    await expect(run(USER)).rejects.toBe(raw);
  });
});

describe('completeStream — 응답', () => {
  test('글 조각을 차례로 흘리고 합친다. 생각 단계는 받은 그대로 돌려준다', async () => {
    axios.post.mockResolvedValue(sse(created, statusUpdate, ...thoughtStep(0), ...textStep(1, '이미지', '용 작업판은 수채화 판입니다.'),
      completedEvent('completed', { total_tokens: 135, total_input_tokens: 121, total_cached_tokens: 100, total_output_tokens: 10, total_thought_tokens: 4, total_tool_use_tokens: 3 })));
    const tokens = [];
    const r = await run(USER, {}, (t) => tokens.push(t));
    expect(tokens).toEqual(['이미지', '용 작업판은 수채화 판입니다.']);
    expect(r).toEqual({
      content: '이미지용 작업판은 수채화 판입니다.',
      toolCalls: [],
      thoughts: [THOUGHT],
      // 도구에 쓰인 입력은 입력에, 생각 토큰은 출력에 더한다. 캐시에서 읽은 입력은 따로 알린다
      usage: { promptTokens: 124, completionTokens: 14, totalTokens: 135, cachedTokens: 100 },
    });
  });

  test('도구 호출 — 인자 조각을 이어 붙이고, 받은 id 를 쓴다. 서버가 도구 결과를 기다린다고 끝낸 것만 돌려준다', async () => {
    axios.post.mockResolvedValue(sse(created, statusUpdate, ...thoughtStep(0),
      ...callStep(1, 'call_571', 'find_workboards', '{"output":', '"image"}'), ...callStep(2, 'call_572', 'find_workboards', '{"output":"video"}'),
      completedEvent('requires_action')));
    const r = await run(USER, { tools: TOOLS });
    expect(r.toolCalls).toEqual([
      { id: 'call_571', name: 'find_workboards', arguments: '{"output":"image"}' },
      { id: 'call_572', name: 'find_workboards', arguments: '{"output":"video"}' },
    ]);
    expect(r.thoughts).toEqual([THOUGHT]);
    expect(r.content).toBe('');
  });

  test('인자 조각이 없으면 시작 이벤트에 실려 온 인자를 쓴다. id 가 없으면 서로 다른 id 를 붙인다', async () => {
    axios.post.mockResolvedValue(sse(created,
      { index: 0, step: { type: 'function_call', name: 'find_workboards', arguments: { output: 'image' } }, event_type: 'step.start' }, { index: 0, event_type: 'step.stop' },
      { index: 1, step: { type: 'function_call', name: 'find_workboards', arguments: {} }, event_type: 'step.start' }, { index: 1, event_type: 'step.stop' },
      completedEvent('requires_action')));
    const r = await run(USER, { tools: TOOLS });
    expect(r.toolCalls.map((c) => c.arguments)).toEqual(['{"output":"image"}', '{}']);
    expect(new Set(r.toolCalls.map((c) => c.id)).size).toBe(2);
  });

  test('도구를 안 준 호출에서는 도구 호출을 받지 않는다', async () => {
    axios.post.mockResolvedValue(sse(created, ...callStep(0, 'c1', 'find_workboards', '{}'), completedEvent('requires_action')));
    expect((await run(USER)).toolCalls).toEqual([]);
  });

  test('왕복 — 받은 생각 단계와 호출을 다음 요청에 실으면 그대로 돌아간다', async () => {
    axios.post.mockResolvedValueOnce(sse(created, ...thoughtStep(0, 'SIG-1'), ...callStep(1, 'call_1', 'find_workboards', '{"output":"image"}'), completedEvent('requires_action')));
    const first = await run(USER, { tools: TOOLS });
    axios.post.mockResolvedValueOnce(answer('수채화 판'));
    await run([
      ...USER,
      { role: 'assistant', content: first.content, thoughts: first.thoughts, toolCalls: first.toolCalls },
      { role: 'tool', toolCallId: 'call_1', name: 'find_workboards', content: '{"workboards":[{"id":"wb-7"}]}' },
    ], { tools: TOOLS });
    expect(sentBody(1).input).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: '고양이 그려 줘' }] },
      { type: 'thought', signature: 'SIG-1' },
      { type: 'function_call', id: 'call_1', name: 'find_workboards', arguments: { output: 'image' } },
      { type: 'function_result', name: 'find_workboards', call_id: 'call_1', result: [{ type: 'text', text: '{"workboards":[{"id":"wb-7"}]}' }] },
    ]);
  });

  test('모르는 이벤트 · 모르는 델타 · 읽지 못하는 줄은 건너뛴다', async () => {
    axios.post.mockResolvedValue(sse('not json', { event_type: 'something.new', x: 1 }, created,
      { index: 0, step: { type: 'thought' }, event_type: 'step.start' },
      { index: 0, delta: { type: 'thought_summary', content: { type: 'text', text: '요약' } }, event_type: 'step.delta' },
      { index: 0, delta: { type: 'thought_signature', signature: 'S' }, event_type: 'step.delta' },
      { index: 5, delta: { type: 'text', text: '시작 없는 단계' }, event_type: 'step.delta' },
      { index: 0, event_type: 'step.stop' },
      ...textStep(1, '네'), completedEvent()));
    const r = await run(USER);
    expect(r.content).toBe('네');
    expect(r.thoughts).toEqual([{ type: 'thought', signature: 'S' }]);
  });

  test('청크 경계가 줄 · 글자 중간에 와도 읽는다', async () => {
    const raw = Buffer.from([created, ...textStep(0, '고양이를 그릴게요'), completedEvent()].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
    axios.post.mockResolvedValue({ data: Readable.from(Array.from({ length: Math.ceil(raw.length / 7) }, (_, i) => raw.subarray(i * 7, i * 7 + 7))) });
    expect((await run(USER)).content).toBe('고양이를 그릴게요');
  });
});

describe('completeStream — 끝나지 못한 응답', () => {
  const calls = callStep(1, 'c1', 'find_workboards', '{}');

  test('출력 한도에서 끊긴 응답(incomplete)의 도구 호출은 돌려주지 않는다 — 글이 있으면 글만', async () => {
    axios.post.mockResolvedValue(sse(created, ...textStep(0, '찾아볼게요'), ...calls, completedEvent('incomplete')));
    expect(await run(USER, { tools: TOOLS })).toMatchObject({ content: '찾아볼게요', toolCalls: [] });
  });

  test.each([
    ['incomplete', '출력 한도에서 끊겼습니다'],
    ['failed', '응답 생성에 실패했습니다'],
    ['cancelled', '취소됐습니다'],
    ['something_new', '상태: something_new'],
  ])('글 없이 %s 로 끝나면 사유를 알린다', async (status, text) => {
    axios.post.mockResolvedValue(sse(created, ...calls, completedEvent(status)));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow(text);
  });

  test.each(['failed', 'cancelled', 'something_new'])('글이 일부 왔어도 %s 로 끝난 응답은 답으로 치지 않는다 — 출력 한도(incomplete)만 글을 살린다', async (status) => {
    axios.post.mockResolvedValue(sse(created, ...textStep(0, '절반만 온 답'), completedEvent(status)));
    await expect(run(USER)).rejects.toThrow(/^Gemini: /);
  });

  test('끝 이벤트(step.stop)를 못 받은 도구 호출은 실행 대상으로 돌려주지 않는다 — 인자가 덜 왔을 수 있다', async () => {
    axios.post.mockResolvedValue(sse(created, ...thoughtStep(0),
      { index: 1, step: { id: 'c1', type: 'function_call', name: 'generate', arguments: {} }, event_type: 'step.start' },
      completedEvent('requires_action')));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
    // 인자 조각이 오다 만 경우도 같다
    axios.post.mockResolvedValue(sse(created,
      { index: 0, step: { id: 'c1', type: 'function_call', name: 'generate', arguments: {} }, event_type: 'step.start' },
      { index: 0, delta: { arguments: '{"workboardId":', type: 'arguments_delta' }, event_type: 'step.delta' },
      completedEvent('requires_action')));
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('완료 이벤트를 받으면 끝 표시나 연결이 닫히기를 기다리지 않는다', async () => {
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const pending = run(USER, { streamIdleTimeout: 5000 });
    for (const e of [created, ...textStep(0, '네'), completedEvent()]) stream.write(`data: ${JSON.stringify(e)}\n\n`);
    // [DONE] 도 보내지 않고 연결도 닫지 않는다
    await expect(pending).resolves.toMatchObject({ content: '네' });
    stream.destroy();
  });

  test('이상하게 큰 생각 단계 하나는 돌려주지 않는다 (안전판) — 평소 크기의 것은 그대로', async () => {
    axios.post.mockResolvedValue(sse(created, ...thoughtStep(0, 'S'.repeat(1024 * 1024 + 10)), ...thoughtStep(1, 'T'.repeat(70 * 1024)), ...textStep(2, '네'), completedEvent()));
    expect((await run(USER)).thoughts).toEqual([{ type: 'thought', signature: 'T'.repeat(70 * 1024) }]);
  });

  test('도구 호출이 아닌 단계의 끝 이벤트가 빠진 것은 문제 삼지 않는다 — 글은 그대로 받는다', async () => {
    axios.post.mockResolvedValue(sse(created,
      { index: 0, step: { type: 'thought' }, event_type: 'step.start' }, { index: 0, delta: { type: 'thought_signature', signature: 'S' }, event_type: 'step.delta' },
      { index: 1, step: { type: 'model_output' }, event_type: 'step.start' }, { index: 1, delta: { type: 'text', text: '네' }, event_type: 'step.delta' },
      completedEvent('completed')));
    expect(await run(USER)).toMatchObject({ content: '네', thoughts: [{ type: 'thought', signature: 'S' }] });
    // 출력 한도에서 끊긴 응답도 글을 살린다
    axios.post.mockResolvedValue(sse(created, { index: 0, step: { type: 'model_output' }, event_type: 'step.start' }, { index: 0, delta: { type: 'text', text: '1, 2, 3' }, event_type: 'step.delta' }, completedEvent('incomplete')));
    expect((await run(USER)).content).toBe('1, 2, 3');
  });

  test('정상 종료(completed)인데 도구 호출 단계가 있어도 실행 대상으로 돌려주지 않는다', async () => {
    axios.post.mockResolvedValue(sse(created, ...textStep(0, '네'), ...calls, completedEvent('completed')));
    expect((await run(USER, { tools: TOOLS })).toolCalls).toEqual([]);
  });

  test('정상 종료인데 비어 있으면 빈 응답을 돌려준다 — 판단은 호출자 몫', async () => {
    axios.post.mockResolvedValue(sse(created, ...thoughtStep(0), completedEvent()));
    expect(await run(USER)).toMatchObject({ content: '', toolCalls: [] });
  });

  test('완료 이벤트 없이 끝난 스트림은 받다 만 것이다 — 도구 호출을 돌려주지 않고 실패한다', async () => {
    axios.post.mockResolvedValue({ data: Readable.from([created, ...thoughtStep(0), ...calls].map((e) => Buffer.from(`data: ${JSON.stringify(e)}\n\n`))) });
    await expect(run(USER, { tools: TOOLS })).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
    // 글만 오다 끊긴 경우도 잘린 글을 답으로 돌려주지 않는다
    axios.post.mockResolvedValue({ data: Readable.from([created, { index: 0, step: { type: 'model_output' }, event_type: 'step.start' }, { index: 0, delta: { type: 'text', text: '만들' }, event_type: 'step.delta' }].map((e) => Buffer.from(`data: ${JSON.stringify(e)}\n\n`))) });
    await expect(run(USER)).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('연결이 응답 도중 닫혀도 같다 (끝 이벤트 없이 close)', async () => {
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const pending = run(USER, { tools: TOOLS });
    stream.write(`data: ${JSON.stringify(created)}\n\n`);
    for (const e of calls) stream.write(`data: ${JSON.stringify(e)}\n\n`);
    setTimeout(() => stream.destroy(), 20);
    await expect(pending).rejects.toThrow('Gemini: 응답이 중간에 끊겼습니다.');
  });

  test('스트림 안에서 온 오류는 실패다 (HTTP 는 200) — 키가 들어 있으면 가린다', async () => {
    axios.post.mockResolvedValue(sse(created, ...textStep(0, '가'), { error: { message: 'quota exceeded for secret-key', code: 'rate_limit_exceeded' }, event_type: 'error' }));
    await expect(run(USER)).rejects.toThrow('Gemini: quota exceeded for <가림>');
  });

  test('모르는 종료 상태에 키가 걸쳐 있어도 가린다 — 자른 조각이 남지 않는다', async () => {
    // 예전에는 상태 값을 40자에서 먼저 잘라, 키의 앞부분("secre")이 가려지지 않고 남았다
    const status = `${'s'.repeat(35)}secret-key`;
    axios.post.mockResolvedValue(sse(created, completedEvent(status)));
    const err = await run(USER).catch((e) => e);
    expect(err.message).toContain('<가림>');
    expect(err.message).not.toMatch(/secre/);
  });

  test('조각 사이가 기한보다 길게 조용하면 중단한다', async () => {
    const stream = new PassThrough();
    axios.post.mockResolvedValue({ data: stream });
    const pending = run(USER, { streamIdleTimeout: 30 });
    stream.write(`data: ${JSON.stringify(created)}\n\n`);
    await expect(pending).rejects.toThrow(/동안 응답이 오지 않아 중단했습니다/);
    stream.destroy();
  });
});

describe('completeStream — 다시 보내기', () => {
  const HISTORY = [...USER, { role: 'assistant', content: '네', thoughts: [THOUGHT] }, { role: 'user', content: '하나 더' }];
  const reject = (message, code = 'invalid_request') => ({ response: { data: { error: { message, code } } } });

  test('저장해 둔 서명이 깨져 거절되면 생각 단계를 빼고 한 번 다시 보낸다 — 대화가 막히지 않는다', async () => {
    axios.post.mockRejectedValueOnce(reject('Corrupted thought signature.')).mockResolvedValueOnce(answer('됐어요'));
    const logs = [];
    const r = await run(HISTORY, { log: (l) => logs.push(l) });
    expect(r.content).toBe('됐어요');
    expect(sentBody(0).input.map((s) => s.type)).toEqual(['user_input', 'thought', 'model_output', 'user_input']);
    expect(sentBody(1).input.map((s) => s.type)).toEqual(['user_input', 'model_output', 'user_input']);
    expect(logs.join('\n')).toMatch(/서명이 거절됐다/);
  });

  test('빼고 보내도 거절되면 그만둔다 (한 번만)', async () => {
    axios.post.mockRejectedValue(reject('Corrupted thought signature.'));
    await expect(run(HISTORY)).rejects.toThrow('Corrupted thought signature');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('일시 오류(malformed_response)는 한 번 다시 보낸다 — 요청이 거절된 경우도, 스트림 안에서 온 경우도', async () => {
    axios.post.mockRejectedValueOnce(reject('Model generated a malformed response that could not be parsed. Please retry the request.', 'malformed_response')).mockResolvedValueOnce(answer());
    expect((await run(USER)).content).toBe('네');
    expect(axios.post).toHaveBeenCalledTimes(2);

    axios.post.mockReset();
    axios.post.mockResolvedValueOnce(sse(created, { error: { message: 'malformed', code: 'malformed_response' }, event_type: 'error' })).mockResolvedValueOnce(answer());
    expect((await run(USER)).content).toBe('네');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('오류 본문이 스트림으로 와도 코드를 읽는다 — 문구에 "malformed" 가 없어도 다시 보낸다', async () => {
    axios.post
      .mockRejectedValueOnce({ response: { data: Readable.from([Buffer.from(JSON.stringify({ error: { message: 'Please retry the request.', code: 'malformed_response' } }))]) } })
      .mockResolvedValueOnce(answer());
    expect((await run(USER)).content).toBe('네');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('코드를 안 주는 중계 서버의 일시 오류는 문구로 알아본다', async () => {
    axios.post
      .mockRejectedValueOnce({ response: { data: Readable.from([Buffer.from(JSON.stringify({ error: { message: 'Model generated a malformed response.' } }))]) } })
      .mockResolvedValueOnce(answer());
    expect((await run(USER)).content).toBe('네');
  });

  test('다시 보내는 요청은 처음 받은 시간 가운데 남은 만큼만 쓴다 — 재시도마다 시간을 새로 받지 않는다', async () => {
    jest.useFakeTimers();
    try {
      axios.post
        .mockImplementationOnce(async () => { jest.advanceTimersByTime(40_000); throw reject('malformed response', 'malformed_response'); })
        .mockResolvedValueOnce(answer());
      expect((await run(USER, { timeout: 90_000, streamTotalTimeout: 100_000 })).content).toBe('네');
      const second = axios.post.mock.calls[1][2];
      expect(second.timeout).toBeLessThanOrEqual(60_000);
      // 둘째 요청이 받은 남은 시간은 처음의 100초에서 쓴 40초를 뺀 것이다 (기한은 스트림 읽기에 넘어간다 — 요청 설정에는 timeout 으로 보인다)
      expect(second.timeout).toBeGreaterThan(55_000);

      // 첫 요청이 시간을 다 쓰면 다시 보내지 않는다
      axios.post.mockReset();
      axios.post.mockImplementationOnce(async () => { jest.advanceTimersByTime(100_001); throw reject('malformed response', 'malformed_response'); });
      await expect(run(USER, { streamTotalTimeout: 100_000 })).rejects.toThrow(/분 넘게 이어져 중단했습니다/);
      expect(axios.post).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  test('일시 오류가 두 번 이어지면 그만둔다', async () => {
    axios.post.mockRejectedValue(reject('malformed response', 'malformed_response'));
    await expect(run(USER)).rejects.toThrow('malformed response');
    expect(axios.post).toHaveBeenCalledTimes(2);
  });

  test('글을 이미 흘려보낸 뒤의 오류는 다시 보내지 않는다 — 화면에 같은 글이 두 번 나온다', async () => {
    axios.post.mockResolvedValue(sse(created, ...textStep(0, '절반'), { error: { message: 'malformed', code: 'malformed_response' }, event_type: 'error' }));
    await expect(run(USER, {}, () => {})).rejects.toThrow('malformed');
    expect(axios.post).toHaveBeenCalledTimes(1);
  });

  test('그 밖의 거절은 다시 보내지 않는다', async () => {
    axios.post.mockRejectedValue(reject("Unknown parameter 'x' at 'generation_config'."));
    await expect(run(USER)).rejects.toThrow('Unknown parameter');
    expect(axios.post).toHaveBeenCalledTimes(1);
  });
});
