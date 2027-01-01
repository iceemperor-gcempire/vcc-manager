/**
 * 채팅 대화 한 턴 (#1284) — 가짜 LLM 으로 루프·저장 단위·실패 처리를 본다.
 */
jest.mock('../models/ConversationJob', () => ({ updateOne: jest.fn(async () => ({})), exists: jest.fn(async () => ({ _id: 'conv' })) }));
jest.mock('../services/historyService', () => ({ refresh: jest.fn(async () => {}) }));
jest.mock('../services/openAIChatService', () => ({ completeStream: jest.fn() }));
jest.mock('../services/openAIResponsesService', () => ({ completeStream: jest.fn() }));
jest.mock('../services/geminiInteractionsService', () => ({ completeStream: jest.fn() }));
jest.mock('../services/chatTools', () => ({ createChatTools: jest.fn() }));
jest.mock('../utils/visionImages', () => ({ loadVisionImages: jest.fn(async (ids) => ids.map((i) => ({ imageId: i, url: `/uploads/${i}`, base64: `b64-${i}`, mimeType: 'image/jpeg' }))) }));
jest.mock('../utils/secretCrypto', () => ({ decryptSecret: (v) => (v ? `dec:${v}` : v) }));
// 대화 상대의 판정 (#1480) — 판정 자체는 workboardUse.test.js 가 본다. 여기서는 언제 · 무엇으로 부르고 결과를 어떻게 쓰는지를 본다
jest.mock('../services/workboardUse', () => ({ loadWorkboardForOwner: jest.fn() }));

const openAIChatService = require('../services/openAIChatService');
const { loadWorkboardForOwner } = require('../services/workboardUse');
const openAIResponsesService = require('../services/openAIResponsesService');
const geminiService = require('../services/geminiInteractionsService');
const { createChatTools } = require('../services/chatTools');
const { loadVisionImages } = require('../utils/visionImages');
const {
  runChatTurn, toModelMessages, buildSystemPrompt, defaultModelOf, titleFrom, isChatCapableWorkboard, isTurnInProgress,
  CHAT_SYSTEM_PROMPT, CHAT_MAX_ROUNDS, STALE_TURN_MS, TURN_HEARTBEAT_MS, TURN_HEARTBEAT_MAX_MS, TURN_HEARTBEAT_GRACE_MS,
  PARTNER_GONE_MESSAGE, TURN_STOP_TEXT,
} = require('../services/chatService');
const ConversationJob = require('../models/ConversationJob');

const usage = (n) => ({ promptTokens: n, completionTokens: 1, totalTokens: n + 1 });
const call = (cid, name, args = {}) => ({ id: cid, name, arguments: JSON.stringify(args) });

const workboard = (extra = {}) => ({
  _id: 'wb', isActive: true, outputFormat: 'text', llmExtraParams: { temperature: 1 },
  serverId: { _id: 'srv-1', isActive: true, serverType: 'OpenAI Compatible', serverUrl: 'http://llm.invalid', configuration: { apiKey: 'enc', timeout: 1234 } },
  additionalInputFields: [{ name: 'base_model', type: 'baseModel', defaultValue: 'board-model' }],
  incrementUsage: jest.fn(async () => {}),
  ...extra,
});

/** 저장할 때마다 메시지 role 목록을 찍어 두는 가짜 대화 문서 */
function conversationDoc(messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: '고양이 그려 줘' }]) {
  const doc = { _id: 'conv', userId: 'user-1', workboardId: 'wb', model: 'conv-model', status: 'processing', messages: [...messages], saves: [] };
  doc.save = jest.fn(async () => { doc.saves.push({ status: doc.status, roles: doc.messages.map((m) => m.role) }); });
  return doc;
}

let handlers;
let toolState;
let seenMessages;
let events;
let logs;
const emit = (event, data) => events.push([event, data]);
// judge — 모델을 부르기 직전마다의 판정이 돌려줄 값. 기본은 넘긴 판 그대로 통과
const passes = (wb) => async () => ({ workboard: wb, block: null, owner: { _id: 'user-1', isAdmin: false, groupIds: [] } });
const turn = (conversation, wb = workboard(), judge = passes(wb)) => {
  loadWorkboardForOwner.mockImplementation(judge);
  // 요청자 값과 대화의 주인을 다른 값으로 둔다 — 판정이 대화의 주인으로 하는지 가른다 (실제로는 라우트가 같은 사람만 들인다)
  return runChatTurn({ user: { _id: 'requester-1' }, conversation, workboard: wb, emit, log: (l) => logs.push(l) });
};

/** 응답을 차례로 내놓는 가짜 LLM. 항목이 Error 면 그 호출에서 던진다 */
function scriptModel(replies) {
  let i = 0;
  openAIChatService.completeStream.mockImplementation(async (url, key, msgs, opts, onDelta) => {
    const reply = replies[i];
    i += 1;
    // 루프는 같은 배열에 메시지를 이어 붙인다 — 호출 시점의 모습을 따로 남긴다
    seenMessages.push(msgs.map((m) => m.role));
    if (reply instanceof Error) throw reply;
    if (reply.content) onDelta(reply.content);
    return reply;
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  events = [];
  logs = [];
  seenMessages = [];
  toolState = { generations: 0, jobIds: [] };
  handlers = {
    find_workboards: jest.fn(async () => ({ workboards: [{ id: 'w1' }] })),
    generate: jest.fn(async () => { toolState.generations += 1; toolState.jobIds.push('job-1'); return { jobId: 'job-1' }; }),
  };
  createChatTools.mockImplementation(() => ({ tools: [{ name: 'find_workboards' }, { name: 'generate' }], handlers, state: toolState }));
});

describe('서버 종류별 호출 경로 (#1293)', () => {
  const official = () => workboard({ serverId: { isActive: true, serverType: 'OpenAI', serverUrl: 'https://api.invalid', configuration: { apiKey: 'enc' } } });

  test('OpenAI 공식 서버는 Responses 로 — 같은 인자, 같은 루프', async () => {
    openAIResponsesService.completeStream
      .mockImplementationOnce(async () => ({ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(10) }))
      .mockImplementationOnce(async (url, key, msgs, opts, onDelta) => { onDelta('했어요'); return { content: '했어요', toolCalls: [], usage: usage(20) }; });
    const conversation = conversationDoc();

    const result = await turn(conversation, official());

    expect(result.ok).toBe(true);
    expect(openAIChatService.completeStream).not.toHaveBeenCalled();
    expect(openAIResponsesService.completeStream).toHaveBeenCalledTimes(2);
    const [url, key, msgs, opts] = openAIResponsesService.completeStream.mock.calls[1];
    expect(url).toBe('https://api.invalid');
    expect(key).toBe('dec:enc');
    expect(msgs.slice(0, 4).map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']); // 루프가 같은 배열에 이어 붙인다
    expect(opts).toEqual(expect.objectContaining({ model: 'conv-model', extraParams: { temperature: 1 } }));
    expect(opts.tools.map((t) => t.name)).toEqual(['find_workboards', 'generate']);
    expect(events.filter(([e]) => e === 'token')).toEqual([['token', { delta: '했어요' }]]);
    expect(conversation.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'assistant']);
  });

  test('Gemini 서버는 Interactions API 로 — 받은 생각 단계를 대화에 저장하고 다음 호출에 그대로 싣는다 (#1406)', async () => {
    const gemini = workboard({ serverId: { isActive: true, serverType: 'Gemini', serverUrl: 'https://gemini.invalid', configuration: { apiKey: 'enc' } } });
    const T1 = { type: 'thought', signature: 'SIG-A' };
    const T2 = { type: 'thought', signature: 'SIG-B', summary: [{ type: 'text', text: '요약' }] };
    const seen = [];
    geminiService.completeStream
      .mockImplementationOnce(async (url, key, msgs) => { seen.push(JSON.parse(JSON.stringify(msgs))); return { content: '', toolCalls: [call('call_1', 'find_workboards'), call('call_2', 'find_workboards')], thoughts: [T1], usage: usage(10) }; })
      .mockImplementationOnce(async (url, key, msgs, opts, onDelta) => { seen.push(JSON.parse(JSON.stringify(msgs))); onDelta('했어요'); return { content: '했어요', toolCalls: [], thoughts: [T2], usage: { promptTokens: 1000, completionTokens: 2000, totalTokens: 3000 } }; });
    const conversation = conversationDoc();
    conversation.model = 'gemini-4-neon';

    const result = await turn(conversation, gemini);

    expect(result.ok).toBe(true);
    expect(openAIChatService.completeStream).not.toHaveBeenCalled();
    expect(openAIResponsesService.completeStream).not.toHaveBeenCalled();
    const [url, key, , opts] = geminiService.completeStream.mock.calls[0];
    expect([url, key]).toEqual(['https://gemini.invalid', 'dec:enc']);
    expect(opts).toEqual(expect.objectContaining({ model: 'gemini-4-neon', extraParams: { temperature: 1 } }));
    // 도구를 부른 답의 생각은 그 메시지에, 최종 답의 생각은 최종 답에 저장된다 — 받은 그대로
    expect(conversation.messages[2]).toMatchObject({ role: 'assistant', thoughts: [T1] });
    expect(conversation.messages[2].toolCalls.map((c) => c.id)).toEqual(['call_1', 'call_2']);
    expect(conversation.messages[conversation.messages.length - 1]).toMatchObject({ role: 'assistant', content: '했어요', thoughts: [T2] });
    // 같은 턴의 다음 호출이 앞 호출의 생각을 받는다
    expect(seen[1][2].thoughts).toEqual([T1]);
    // 비용은 Gemini 요금표로 (입력 1000 · 출력 2000 토큰은 마지막 호출의 것만이 아니라 합산)
    expect(conversation.costEstimate).toEqual(expect.objectContaining({ currency: 'USD' }));
    // (10 × $3 + 1 × $15) + (1000 × $3 + 2000 × $15), 1M 토큰당 — 호출마다 소수 여섯째 자리로 맞춰 더하므로 0.000045 + 0.033.
    // 마지막 호출만 세면 0.033
    expect(conversation.costEstimate.amount).toBe(0.033045);
  });

  test('생각을 주지 않는 서버의 답에는 생각 칸을 만들지 않는다', async () => {
    scriptModel([{ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }, { content: '끝', toolCalls: [], usage: usage(1) }]);
    const conversation = conversationDoc();
    expect((await turn(conversation)).ok).toBe(true);
    expect(conversation.messages.filter((m) => m.role === 'assistant').every((m) => !('thoughts' in m))).toBe(true);
  });

  test('비용은 호출마다 계산해 더한다 — 입력이 길면 단가가 오르는 모델에서 턴 합계로 계산하면 구간이 틀린다', async () => {
    // Gemini 표에는 긴 입력 구간이 있는 모델이 없어서 OpenAI 모델로 본다 (#1534)
    const big = { promptTokens: 150000, completionTokens: 0, totalTokens: 150000 }; // 한 번은 긴 입력 구간(27.2만) 아래, 둘을 더하면 위
    openAIResponsesService.completeStream
      .mockImplementationOnce(async () => ({ content: '', toolCalls: [call('c1', 'find_workboards')], usage: big }))
      .mockImplementationOnce(async () => ({ content: '했어요', toolCalls: [], usage: big }));
    const conversation = conversationDoc();
    conversation.model = 'gpt-6.3-astra';
    expect((await turn(conversation, official())).ok).toBe(true);
    expect(conversation.costEstimate.amount).toBeCloseTo(2.4, 6); // 15만 × $8/1M × 2회. 합계로 계산하면 30만 × $16/1M = 4.8
    expect(conversation.usage.promptTokens).toBe(300000);
  });

  test('저장된 대화를 다시 읽어도 생각 단계가 실린다 — 옛 경로가 호출에 저장한 서명은 싣지 않는다', async () => {
    const T = { type: 'thought', signature: 'SIG' };
    const out = await toModelMessages({ userId: 'user-1', messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', thoughts: [T], toolCalls: [{ id: 'c1', name: 'generate', arguments: '{}', thoughtSignature: 'OLD' }, { id: 'c2', name: 'get_job', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', name: 'generate', content: '{}' },
      { role: 'assistant', content: '네', thoughts: [] },
    ] }, { vision: false });
    expect(out[1].thoughts).toEqual([T]);
    expect(out[1].toolCalls).toEqual([{ id: 'c1', name: 'generate', arguments: '{}' }, { id: 'c2', name: 'get_job', arguments: '{}' }]);
    expect('thoughts' in out[3]).toBe(false);
  });

  test('호환 서버는 Chat Completions 그대로', async () => {
    scriptModel([{ content: '안녕', toolCalls: [], usage: usage(1) }]);
    expect((await turn(conversationDoc())).ok).toBe(true);
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(openAIResponsesService.completeStream).not.toHaveBeenCalled();
  });
});

describe('runChatTurn', () => {
  test('도구 없이 답하면 답 하나만 저장하고 완료', async () => {
    scriptModel([{ content: '안녕하세요', toolCalls: [], usage: usage(10) }]);
    const conv = conversationDoc();
    const r = await turn(conv);
    expect(r).toMatchObject({ ok: true, content: '안녕하세요', rounds: 0, jobIds: [] });
    expect(conv.saves).toEqual([{ status: 'completed', roles: ['system', 'user', 'assistant'] }]);
    expect(conv.usage).toEqual(usage(10));
    expect(events.map((e) => e[0])).toEqual(['token', 'done']);
  });

  test('도구 라운드는 호출과 결과를 한 묶음으로 저장한다', async () => {
    scriptModel([
      { content: '', toolCalls: [call('c1', 'find_workboards', { output: 'image' })], usage: usage(10) },
      { content: '', toolCalls: [call('c2', 'generate', { workboardId: 'w1', prompt: 'a cat' })], usage: usage(20) },
      { content: '고양이를 만들기 시작했습니다.', toolCalls: [], usage: usage(30) },
    ]);
    const conv = conversationDoc();
    const r = await turn(conv);

    expect(r).toMatchObject({ ok: true, rounds: 2, jobIds: ['job-1'] });
    // 저장 시점마다 기록은 짝이 맞는다: (assistant+tool) 묶음 둘, 마지막 답
    expect(conv.saves.map((s) => s.roles.slice(2))).toEqual([
      ['assistant', 'tool'],
      ['assistant', 'tool', 'assistant', 'tool'],
      ['assistant', 'tool', 'assistant', 'tool', 'assistant'],
    ]);
    expect(conv.messages[2].toolCalls).toEqual([call('c1', 'find_workboards', { output: 'image' })]);
    expect(conv.messages[3]).toMatchObject({ role: 'tool', toolCallId: 'c1', name: 'find_workboards' });
    expect(conv.usage).toEqual({ promptTokens: 60, completionTokens: 3, totalTokens: 63 });
    expect(conv.status).toBe('completed');
    expect(events.map((e) => e[0])).toEqual(['tool_call', 'tool_result', 'round', 'tool_call', 'tool_result', 'round', 'token', 'done']);
    expect(events[events.length - 1][1]).toMatchObject({ conversationId: 'conv', jobIds: ['job-1'] });
  });

  test('LLM 에는 대화의 모델·판의 추가 파라미터·복호화한 키와 도구를 넘긴다', async () => {
    scriptModel([{ content: 'ok', toolCalls: [], usage: usage(1) }]);
    await turn(conversationDoc());
    const [url, key, msgs, opts] = openAIChatService.completeStream.mock.calls[0];
    expect(url).toBe('http://llm.invalid');
    expect(key).toBe('dec:enc');
    expect(msgs).toBeDefined();
    expect(seenMessages).toEqual([['system', 'user']]);
    expect(opts).toMatchObject({ model: 'conv-model', timeout: 1234, extraParams: { temperature: 1 } });
    expect(opts.tools.map((t) => t.name)).toEqual(['find_workboards', 'generate']);
  });

  test('생성 뒤 모델 호출이 실패해도 그 라운드는 기록에 남고, 실패로 끝난다', async () => {
    scriptModel([
      { content: '', toolCalls: [call('c1', 'generate', { workboardId: 'w1' })], usage: usage(10) },
      new Error('upstream 502'),
    ]);
    const conv = conversationDoc();
    const r = await turn(conv);

    expect(r).toMatchObject({ ok: false, error: 'upstream 502', jobIds: ['job-1'] });
    expect(conv.status).toBe('failed');
    expect(conv.error).toEqual({ message: 'upstream 502' });
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(events[events.length - 1]).toEqual(['error', { message: 'upstream 502', jobIds: ['job-1'] }]);
    expect(logs.some((l) => /turn failed .*savedRounds=1 jobs=1/.test(l))).toBe(true);
  });

  test('실패 문구의 서버 주소는 대화 · 화면에 싣지 않는다 — 원문은 로그에만 (#1342)', async () => {
    scriptModel([new Error('request to http://llm.example.test:8000/v1/chat/completions failed, reason: connect ECONNREFUSED 192.0.2.10:8000')]);
    const conv = conversationDoc();
    const r = await turn(conv);
    const shown = 'request to [주소 가림] failed, reason: connect ECONNREFUSED [주소 가림]';
    expect(r.error).toBe(shown);
    expect(conv.error).toEqual({ message: shown });
    expect(events[events.length - 1]).toEqual(['error', { message: shown, jobIds: [] }]);
    expect(logs.some((l) => l.includes('turn failed') && l.includes('192.0.2.10:8000'))).toBe(true);
  });

  test('첫 호출부터 실패하면 사용자 메시지만 남는다', async () => {
    scriptModel([new Error('connect ECONNREFUSED')]);
    const conv = conversationDoc();
    const r = await turn(conv);
    expect(r.ok).toBe(false);
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(conv.status).toBe('failed');
  });

  test('도구 뒤에 빈 답이 오면 실패 — 빈 assistant 메시지를 만들지 않는다', async () => {
    scriptModel([
      { content: '', toolCalls: [call('c1', 'find_workboards', { output: 'image' })], usage: usage(1) },
      { content: '  ', toolCalls: [], usage: usage(1) },
    ]);
    const conv = conversationDoc();
    const r = await turn(conv);
    expect(r.ok).toBe(false);
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(conv.error.message).toMatch(/빈 응답/);
  });

  test('라운드 상한에 닿으면 도구 없이 마무리 답을 받는다', async () => {
    const replies = Array.from({ length: CHAT_MAX_ROUNDS }, (_, i) => ({ content: '', toolCalls: [call(`c${i}`, 'find_workboards', { output: 'image' })], usage: usage(1) }));
    replies.push({ content: '여기까지 했습니다.', toolCalls: [], usage: usage(1) });
    scriptModel(replies);
    const conv = conversationDoc();
    const r = await turn(conv);
    expect(r).toMatchObject({ ok: true, rounds: CHAT_MAX_ROUNDS, limitReached: true });
    const lastCall = openAIChatService.completeStream.mock.calls[CHAT_MAX_ROUNDS];
    expect(lastCall[3].tools).toEqual([]);
    expect(conv.messages[conv.messages.length - 1]).toMatchObject({ role: 'assistant', content: '여기까지 했습니다.' });
  });

  test('없는 도구 호출·깨진 인자는 오류를 도구 결과로 돌려주고 대화는 이어진다', async () => {
    scriptModel([
      { content: '', toolCalls: [{ id: 'c1', name: 'delete_everything', arguments: '{}' }, { id: 'c2', name: 'generate', arguments: '{bad' }], usage: usage(1) },
      { content: '죄송합니다.', toolCalls: [], usage: usage(1) },
    ]);
    const conv = conversationDoc();
    const r = await turn(conv);
    expect(r.ok).toBe(true);
    expect(handlers.generate).not.toHaveBeenCalled();
    expect(conv.messages.slice(2).map((m) => m.role)).toEqual(['assistant', 'tool', 'tool', 'assistant']);
    expect(JSON.parse(conv.messages[3].content).error).toBeDefined();
  });
});

describe('toModelMessages', () => {
  const conv = {
    userId: 'user-1',
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: '이걸 영상으로', attachments: [{ imageId: 'img1', url: '/u/1' }, { imageId: 'img2', url: '/u/2' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'generate', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', name: 'generate', content: '{"jobId":"j"}' },
      { role: 'assistant', content: '시작했습니다.', toolCalls: [] },
    ],
  };

  test('도구 메시지의 짝 정보를 살리고, 첨부 id 를 사용자 글에 붙인다', async () => {
    const out = await toModelMessages(conv, { vision: false });
    expect(out[1].content).toBe('이걸 영상으로\n\n[attached image ids: img1, img2]');
    expect(out[1].images).toBeUndefined();
    expect(out[2]).toEqual({ role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'generate', arguments: '{}' }] });
    expect(out[3]).toEqual({ role: 'tool', content: '{"jobId":"j"}', toolCallId: 'c1', name: 'generate' });
    expect(out[4]).toEqual({ role: 'assistant', content: '시작했습니다.' });
    expect(loadVisionImages).not.toHaveBeenCalled();
    expect(conv.messages[1].content).toBe('이걸 영상으로'); // 저장된 글은 그대로
  });

  test('기존 대화의 저장된 안내는 보존하고 새 규칙은 전송할 때 한 번만 넣는다', async () => {
    const original = 'You are the assistant inside VCC Manager, ...\n[Workboard instructions]\n원래 지침';
    for (const content of [original, CHAT_SYSTEM_PROMPT]) {
      const messages = [{ role: 'system', content }];
      const [sent] = await toModelMessages({ messages }, { vision: false });
      expect(sent.content).toContain(content);
      expect(sent.content.match(/image content ids in order/g)).toHaveLength(1);
      expect(sent.content).toContain('promptInstructions');
      expect(messages[0].content).toBe(content);
    }
  });

  test('일부 첨부만 읽힌 경우 실제 이미지와 ID를 같은 순서로 알린다', async () => {
    loadVisionImages.mockResolvedValueOnce([{ imageId: 'img2', base64: 'second', mimeType: 'image/jpeg' }]);
    const out = await toModelMessages(conv, { vision: true });
    expect(out[1].content).toContain('[attached image ids: img1, img2]');
    expect(out[1].content).toContain('[image content ids in order: img2]');
    expect(out[1].images).toEqual([{ base64: 'second', mimeType: 'image/jpeg' }]);
    expect(conv.messages[1].content).toBe('이걸 영상으로');
  });

  test('읽은 첨부가 없으면 이미지가 전달됐다고 알리지 않는다', async () => {
    loadVisionImages.mockResolvedValueOnce([]);
    const out = await toModelMessages(conv, { vision: true });
    expect(out[1].content).not.toContain('image content ids');
    expect(out[1].images).toBeUndefined();
  });

  test('비전 판이면 이미지도 함께 보낸다 (대화 주인의 것으로 읽는다)', async () => {
    const out = await toModelMessages(conv, { vision: true });
    expect(loadVisionImages).toHaveBeenCalledWith(['img1', 'img2'], 'user-1');
    expect(out[1].images).toEqual([{ base64: 'b64-img1', mimeType: 'image/jpeg' }, { base64: 'b64-img2', mimeType: 'image/jpeg' }]);
  });
});

describe('toModelMessages — 지난 턴 줄이기', () => {
  const big = JSON.stringify({ workboards: Array.from({ length: 6 }, (_, i) => ({ id: `w${i}`, description: 'x'.repeat(300) })) });
  const conv = {
    userId: 'user-1',
    messages: [
      { role: 'user', content: '고양이', attachments: [{ imageId: 'old', url: '/u/old' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'find_workboards', arguments: '{}' }, { id: 'c2', name: 'generate', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c1', name: 'find_workboards', content: big },
      { role: 'tool', toolCallId: 'c2', name: 'generate', content: '{"jobId":"j1"}' },
      { role: 'assistant', content: '시작했습니다.' },
      { role: 'user', content: '이번엔 영상', attachments: [{ imageId: 'new', url: '/u/new' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c3', name: 'get_workboard', arguments: '{}' }] },
      { role: 'tool', toolCallId: 'c3', name: 'get_workboard', content: big },
    ],
  };

  test('지난 턴의 판 찾기·보기 결과만 줄인다 — 짝·생성 결과·이번 턴은 그대로', async () => {
    const out = await toModelMessages(conv, { vision: false });
    expect(out.map((m) => m.role)).toEqual(conv.messages.map((m) => m.role));
    expect(out[2]).toMatchObject({ role: 'tool', toolCallId: 'c1', name: 'find_workboards' });
    expect(out[2].content).toMatch(/omitted/);
    expect(out[2].content.length).toBeLessThan(120);
    expect(out[3].content).toBe('{"jobId":"j1"}');   // 생성 결과(작업 id)는 남는다
    expect(out[7].content).toBe(big);                 // 이번 턴의 결과는 그대로
    expect(conv.messages[2].content).toBe(big);       // 저장된 기록은 바꾸지 않는다
  });

  test('지난 턴의 모델 목록을 줄이고 현재 턴의 목록은 유지한다', async () => {
    const messages = conv.messages.map(m => m.content === big ? { ...m, name: 'find_models' } : m);
    const out = await toModelMessages({ ...conv, messages }, { vision: false });
    expect(out[2].content).toMatch(/omitted/);
    expect(out[7].content).toBe(big);
  });

  test('비전 입력은 이번 턴의 첨부만 싣고, 지난 턴은 id 안내만 남긴다', async () => {
    const out = await toModelMessages(conv, { vision: true });
    expect(loadVisionImages).toHaveBeenCalledTimes(1);
    expect(loadVisionImages).toHaveBeenCalledWith(['new'], 'user-1');
    expect(out[0].images).toBeUndefined();
    expect(out[0].content).toMatch(/\[attached image ids: old\]/);
    expect(out[0].content).not.toContain('image content ids');
    expect(out[5].images).toHaveLength(1);
  });
});

describe('판정·보조', () => {
  test('buildSystemPrompt — 채팅 안내 뒤에 판의 시스템 프롬프트 기본값', () => {
    expect(buildSystemPrompt(workboard())).toBe(CHAT_SYSTEM_PROMPT);
    const withPrompt = workboard({ additionalInputFields: [{ name: 'system_prompt', type: 'string', defaultValue: '  반말로 답한다  ' }] });
    expect(buildSystemPrompt(withPrompt)).toBe(`${CHAT_SYSTEM_PROMPT}\n\n[Workboard instructions]\n반말로 답한다`);
  });

  test('defaultModelOf — 모델 칸의 기본값 ({key, value} 꼴도 푼다), 없으면 빈 문자열', () => {
    expect(defaultModelOf(workboard())).toBe('board-model');
    expect(defaultModelOf(workboard({ additionalInputFields: [{ name: 'm', type: 'baseModel', defaultValue: { key: 'K', value: 'v-model' } }] }))).toBe('v-model');
    expect(defaultModelOf(workboard({ additionalInputFields: [] }))).toBe('');
  });

  test('대화에 모델이 없으면 판의 기본 모델로 부른다', async () => {
    scriptModel([{ content: 'ok', toolCalls: [], usage: usage(1) }]);
    const conv = conversationDoc();
    conv.model = undefined;
    await turn(conv);
    expect(openAIChatService.completeStream.mock.calls[0][3].model).toBe('board-model');
  });

  test('isChatCapableWorkboard — 살아 있는 텍스트 판 + 도구 호출을 받는 서버 종류', () => {
    expect(isChatCapableWorkboard(workboard())).toBe(true);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: true, serverType: 'OpenAI' } }))).toBe(true);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: true, serverType: 'Gemini' } }))).toBe(true);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: true, serverType: 'ComfyUI' } }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: true, serverType: 'd-ice-all' } }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: true, serverType: 'toString' } }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ serverId: { isActive: false, serverType: 'OpenAI' } }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ outputFormat: 'image' }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ isActive: false }))).toBe(false);
    expect(isChatCapableWorkboard(workboard({ serverId: null }))).toBe(false);
  });

  test('isTurnInProgress — 오래된 processing 은 죽은 턴', () => {
    const now = Date.now();
    expect(isTurnInProgress({ status: 'processing', updatedAt: new Date(now - 1000) }, now)).toBe(true);
    expect(isTurnInProgress({ status: 'processing', updatedAt: new Date(now - STALE_TURN_MS - 1) }, now)).toBe(false);
    expect(isTurnInProgress({ status: 'completed', updatedAt: new Date(now) }, now)).toBe(false);
    expect(isTurnInProgress({ status: 'failed', updatedAt: new Date(now) }, now)).toBe(false);
  });

  test('titleFrom — 첫 줄, 길면 자른다', () => {
    expect(titleFrom('  고양이 그려 줘\n자세히  ')).toBe('고양이 그려 줘');
    expect(titleFrom('가'.repeat(60))).toBe(`${'가'.repeat(40)}…`);
  });
});

describe('긴 응답 중 갱신 시각 찍기 (#1331)', () => {
  afterEach(() => jest.useRealTimers());

  test('간격은 죽은 턴 기준보다 충분히 짧다', () => {
    expect(TURN_HEARTBEAT_MS * 3).toBeLessThanOrEqual(STALE_TURN_MS);
  });

  test('LLM 이 답하는 동안 주기적으로 찍고, 턴이 끝나면 멈춘다', async () => {
    jest.useFakeTimers();
    let release;
    openAIChatService.completeStream.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ content: '끝', toolCalls: [], usage: usage(1) }); }));
    const conversation = conversationDoc();
    const running = turn(conversation);
    await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MS * 2 + 10);
    expect(ConversationJob.updateOne).toHaveBeenCalledTimes(2);
    // 응답 중인 대화만 건드린다 — 그사이 끝났거나 지워진 대화를 되살리지 않는다
    expect(ConversationJob.updateOne.mock.calls[0][0]).toEqual({ _id: 'conv', status: 'processing' });
    release();
    expect((await running).ok).toBe(true);
    await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MS * 3);
    expect(ConversationJob.updateOne).toHaveBeenCalledTimes(2);
  });

  test('끝나지 않는 응답은 턴의 기한(+여유)까지만 살려 둔다 — 그 뒤에는 죽은 턴으로 보이게 둔다', async () => {
    jest.useFakeTimers();
    let release;
    openAIChatService.completeStream.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ content: '끝', toolCalls: [], usage: usage(1) }); }));
    const running = turn(conversationDoc());
    await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MAX_MS + TURN_HEARTBEAT_GRACE_MS + STALE_TURN_MS);
    const beats = ConversationJob.updateOne.mock.calls.length;
    expect(beats).toBe(Math.floor((TURN_HEARTBEAT_MAX_MS + TURN_HEARTBEAT_GRACE_MS) / TURN_HEARTBEAT_MS));
    await jest.advanceTimersByTimeAsync(STALE_TURN_MS);
    expect(ConversationJob.updateOne).toHaveBeenCalledTimes(beats);
    release();
    await running;
  });

  test('LLM 호출이 실패해도 멈춘다', async () => {
    jest.useFakeTimers();
    scriptModel([new Error('boom')]);
    expect((await turn(conversationDoc())).ok).toBe(false);
    await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MS * 3);
    expect(ConversationJob.updateOne).not.toHaveBeenCalled();
  });
});

describe('tool_result 의 failed (#1340)', () => {
  test('도구가 돌았어도 오류를 돌려줬으면 failed', async () => {
    handlers = { get_job: async () => ({ error: '작업을 찾을 수 없습니다.' }), find_workboards: async () => ({ workboards: [] }) };
    createChatTools.mockImplementation(() => ({ tools: [], handlers, state: toolState }));
    scriptModel([
      { content: '', toolCalls: [call('a', 'get_job', {}), call('b', 'find_workboards', {}), call('c', 'nope', {})], usage: usage(1) },
      { content: '끝', toolCalls: [], usage: usage(1) },
    ]);
    await turn(conversationDoc());
    expect(events.filter(([e]) => e === 'tool_result').map(([, d]) => [d.id, d.outcome, d.failed])).toEqual([
      ['a', 'ok', true], ['b', 'ok', false], ['c', 'unknown_tool', true],
    ]);
  });
});

describe('턴의 기한 · 넘겨받기 · 중간 실패 (#1397)', () => {
  const historyService = require('../services/historyService');
  const owned = (conversation, token = 'tok-1') => {
    const wb = workboard();
    loadWorkboardForOwner.mockImplementation(passes(wb)); // 대화 상대의 판정은 통과 (#1480)
    return runChatTurn({ user: { _id: 'user-1' }, conversation, workboard: wb, turnToken: token, emit, log: (l) => logs.push(l) });
  };
  beforeEach(() => ConversationJob.exists.mockResolvedValue({ _id: 'conv' }));
  afterEach(() => jest.useRealTimers());

  test('모델 호출의 기한은 턴의 남은 시간이다 — 호출마다 새로 30분을 주지 않는다', async () => {
    jest.useFakeTimers();
    const seen = [];
    let n = 0;
    openAIChatService.completeStream.mockImplementation(async (url, key, msgs, opts) => {
      seen.push(opts.streamTotalTimeout);
      n += 1;
      if (n === 1) { await jest.advanceTimersByTimeAsync(20 * 60 * 1000); return { content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }; }
      return { content: '끝', toolCalls: [], usage: usage(1) };
    });
    expect((await turn(conversationDoc())).ok).toBe(true);
    expect(seen[0]).toBe(TURN_HEARTBEAT_MAX_MS);
    expect(seen[1]).toBeLessThanOrEqual(10 * 60 * 1000);
  });

  test('턴의 기한이 지난 뒤에는 모델을 더 부르지 않고 실패로 끝낸다', async () => {
    jest.useFakeTimers();
    openAIChatService.completeStream.mockImplementationOnce(async () => {
      await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MAX_MS + 1000);
      return { content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) };
    });
    const conversation = conversationDoc();
    const result = await turn(conversation);
    expect(result.ok).toBe(false);
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(conversation.error.message).toMatch(/30분 넘게/);
  });

  test('대화 상대 판정을 기다리는 사이에 기한이 지나면 모델을 부르지 않는다 (#1480)', async () => {
    jest.useFakeTimers();
    scriptModel([{ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }, { content: '끝', toolCalls: [], usage: usage(1) }]);
    const wb = workboard();
    let n = 0;
    // 둘째 판정(둘째 모델 호출 직전)이 기한을 넘겨서야 돌아온다
    const slow = async () => { n += 1; if (n === 2) await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MAX_MS + 1000); return passes(wb)(); };
    const conversation = conversationDoc();
    const result = await turn(conversation, wb, slow);
    expect(result.ok).toBe(false);
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(conversation.error.message).toMatch(/30분 넘게/);
  });

  test('턴 표를 도구와 갱신 시각 찍기에 넘긴다', async () => {
    jest.useFakeTimers();
    let release;
    openAIChatService.completeStream.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ content: '끝', toolCalls: [], usage: usage(1) }); }));
    const running = owned(conversationDoc());
    await jest.advanceTimersByTimeAsync(TURN_HEARTBEAT_MS);
    expect(createChatTools.mock.calls[0][0]).toMatchObject({ turnToken: 'tok-1' });
    expect(ConversationJob.updateOne.mock.calls[0][0]).toEqual({ _id: 'conv', status: 'processing', turnToken: 'tok-1' });
    release();
    await running;
  });

  test('다른 요청이 넘겨받은 뒤의 옛 실행은 대화에 쓰지 않는다 — 라운드도, 최종 답도, 실패 기록도', async () => {
    // 라운드를 저장하려는 순간 표가 바뀌어 있다
    scriptModel([{ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }, { content: '끝', toolCalls: [], usage: usage(1) }]);
    ConversationJob.exists.mockResolvedValue(null);
    const conversation = conversationDoc();
    const result = await owned(conversation);
    expect(result).toMatchObject({ ok: false, error: 'turn lost' });
    expect(conversation.save).not.toHaveBeenCalled();
    expect(conversation.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(conversation.status).toBe('processing'); // 넘겨받은 쪽의 상태를 건드리지 않는다
    expect(ConversationJob.exists).toHaveBeenCalledWith({ _id: 'conv', status: 'processing', turnToken: 'tok-1' });
    expect(events.map((e) => e[0])).toEqual(['tool_call', 'tool_result', 'error']);
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1); // 더 부르지 않는다
  });

  test('최종 답을 저장하기 직전에 넘겨받기 당해도 쓰지 않는다', async () => {
    scriptModel([{ content: '끝', toolCalls: [], usage: usage(1) }]);
    ConversationJob.exists.mockResolvedValue(null);
    const conversation = conversationDoc();
    expect((await owned(conversation)).error).toBe('turn lost');
    expect(conversation.save).not.toHaveBeenCalled();
  });

  test('LLM 호출이 실패했는데 넘겨받기 당한 뒤면 실패도 기록하지 않는다', async () => {
    scriptModel([new Error('boom')]);
    ConversationJob.exists.mockResolvedValue(null);
    const conversation = conversationDoc();
    expect((await owned(conversation)).error).toBe('turn lost');
    expect(conversation.save).not.toHaveBeenCalled();
    expect(conversation.status).toBe('processing');
  });

  test.each(['DocumentNotFoundError', 'VersionError'])('저장 자체도 표가 맞을 때만 된다 — 확인과 저장 사이에 넘겨받기가 끼어들면 저장되지 않는다 (%s)', async (name) => {
    scriptModel([{ content: '끝', toolCalls: [], usage: usage(1) }]);
    const conversation = conversationDoc();
    conversation.save = jest.fn(async () => { throw Object.assign(new Error('No matching document'), { name }); });
    const result = await owned(conversation);
    expect(result.error).toBe('turn lost');
    expect(conversation.$where).toEqual({ status: 'processing', turnToken: 'tok-1' });
    expect(events.map((e) => e[0])).toEqual(['token', 'error']);
  });

  test('표 없이 부른 턴은 저장에 조건을 달지 않는다', async () => {
    scriptModel([{ content: '끝', toolCalls: [], usage: usage(1) }]);
    const conversation = conversationDoc();
    expect((await turn(conversation)).ok).toBe(true);
    expect(conversation.$where).toBeUndefined();
  });

  test('표를 쥐고 있으면 예전처럼 저장한다', async () => {
    scriptModel([{ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }, { content: '끝', toolCalls: [], usage: usage(1) }]);
    const conversation = conversationDoc();
    expect((await owned(conversation)).ok).toBe(true);
    expect(conversation.saves.map((x) => x.status)).toEqual(['processing', 'completed']);
  });

  test('턴 중간의 호출이 실패해도 앞서 끝난 호출의 토큰과 비용은 기록한다', async () => {
    const gemini = workboard({ serverId: { isActive: true, serverType: 'Gemini', serverUrl: 'https://gemini.invalid', configuration: { apiKey: 'enc' } } });
    geminiService.completeStream
      .mockImplementationOnce(async () => ({ content: '', toolCalls: [call('c1', 'find_workboards')], usage: { promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 } }))
      .mockImplementationOnce(async () => { throw new Error('끊김'); });
    const conversation = conversationDoc();
    conversation.model = 'gemini-4-hydrogen';
    const result = await turn(conversation, gemini);
    expect(result.ok).toBe(false);
    expect(conversation.status).toBe('failed');
    expect(conversation.usage).toEqual({ promptTokens: 1_000_000, completionTokens: 0, totalTokens: 1_000_000 });
    expect(conversation.costEstimate).toMatchObject({ amount: 1.5, currency: 'USD' });
  });

  test('라운드를 저장할 때마다 히스토리의 자리를 맞춘다 — 그 갱신이 실패해도 턴은 간다', async () => {
    scriptModel([{ content: '', toolCalls: [call('c1', 'find_workboards')], usage: usage(1) }, { content: '끝', toolCalls: [], usage: usage(1) }]);
    historyService.refresh.mockRejectedValueOnce(new Error('history down'));
    const conversation = conversationDoc();
    expect((await turn(conversation)).ok).toBe(true);
    expect(historyService.refresh).toHaveBeenCalledTimes(2); // 라운드 한 번 + 턴 끝
    expect(logs.some((l) => l.includes('history refresh 실패'))).toBe(true);
  });
});

// 한 턴은 모델을 여러 번 부르고 길게는 수십 분 돈다. 그사이 주인이 그룹에서 빠지거나 판 · 서버가 꺼지거나 승인이 풀리면
// 다음 호출부터 반영한다 — 턴을 시작할 때 읽은 판과 서버로 계속 부르지 않는다 (재시도 · 대기열 · 실행의 단계와 같은 판정, #1452)
describe('모델을 부르기 직전마다 대화 상대를 판정한다 (#1480)', () => {
  const toolRound = { content: '', toolCalls: [call('c1', 'generate', { workboardId: 'w1' })], usage: usage(10) };
  const answer = { content: '했어요', toolCalls: [], usage: usage(20) };
  // 차례로 다른 값을 돌려주는 판정
  const inTurn = (...results) => { let i = 0; return async () => { const r = results[Math.min(i, results.length - 1)]; i += 1; return r; }; };
  const blocked = (block) => ({ workboard: null, block, owner: null });
  const ok = (wb) => ({ workboard: wb, block: null, owner: { _id: 'user-1', isAdmin: false, groupIds: [] } });

  test('부를 때마다 저장된 주인 · 대화의 판 · 실행 쓰임으로 판정하고, 판정이 모델 호출보다 먼저다', async () => {
    const order = [];
    const wb = workboard();
    scriptModel([toolRound, answer]);
    const called = openAIChatService.completeStream.getMockImplementation();
    openAIChatService.completeStream.mockImplementation(async (...args) => { order.push('model'); return called(...args); });
    const r = await turn(conversationDoc(), wb, async (...args) => { order.push('judge'); return passes(wb)(...args); });

    expect(r.ok).toBe(true);
    expect(order).toEqual(['judge', 'model', 'judge', 'model']);
    // 첫 인자는 대화 문서의 주인 칸이다 — 턴을 연 요청의 사용자 값이 아니다
    // 판이 턴을 시작한 서버에 그대로 연결돼 있는지도 묻는다 (onServer — 대기열의 워커와 같다)
    expect(loadWorkboardForOwner.mock.calls).toEqual([['user-1', 'wb', 'run', { onServer: 'srv-1' }], ['user-1', 'wb', 'run', { onServer: 'srv-1' }]]);
  });

  test('도구 라운드 뒤에 막히면 다음 모델을 부르지 않고 고정된 안내로 끝난다 — 저장한 라운드와 등록한 작업은 남는다', async () => {
    scriptModel([toolRound, answer]);
    const conv = conversationDoc();
    const r = await turn(conv, workboard(), inTurn(ok(workboard()), blocked('no_access')));

    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ ok: false, error: PARTNER_GONE_MESSAGE, jobIds: ['job-1'] });
    expect(conv.status).toBe('failed');
    expect(conv.error).toEqual({ message: PARTNER_GONE_MESSAGE });
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
    expect(events[events.length - 1]).toEqual(['error', { message: PARTNER_GONE_MESSAGE, jobIds: ['job-1'] }]);
    // 막힌 이유는 로그에만 — 대화에 남는 말은 이유마다 다르지 않다
    expect(logs.some((l) => /partner blocked conversation=conv block=no_access savedRounds=1/.test(l))).toBe(true);
  });

  test.each(['missing', 'no_access', 'inactive', 'server_missing', 'server_inactive'])('첫 호출 전에 막히면(%s) 모델을 부르지 않는다 — 사용자 메시지만 남는다', async (block) => {
    scriptModel([answer]);
    const conv = conversationDoc();
    const r = await turn(conv, workboard(), inTurn(blocked(block)));
    expect(openAIChatService.completeStream).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, error: PARTNER_GONE_MESSAGE });
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(conv.error).toEqual({ message: PARTNER_GONE_MESSAGE });
  });

  test('판정은 통과해도 채팅 상대로 쓸 수 없게 바뀐 판(서버 종류 · 출력 종류)이면 막는다', async () => {
    for (const changed of [
      workboard({ serverId: { isActive: true, serverType: 'ComfyUI', serverUrl: 'http://comfy.invalid', configuration: {} } }),
      workboard({ outputFormat: 'image' }),
    ]) {
      jest.clearAllMocks();
      logs = [];
      scriptModel([answer]);
      const r = await turn(conversationDoc(), workboard(), inTurn(ok(changed)));
      expect(openAIChatService.completeStream).not.toHaveBeenCalled();
      expect(r.error).toBe(PARTNER_GONE_MESSAGE);
      expect(logs.some((l) => /block=not_chat_capable/.test(l))).toBe(true);
    }
  });

  test('서버의 주소 · 키 · 제한 시간과 판의 추가 파라미터는 그 호출의 판정이 읽은 문서에서 읽는다', async () => {
    const first = workboard({ llmExtraParams: { temperature: 1 } });
    const later = workboard({
      llmExtraParams: { temperature: 0.2 },
      serverId: { isActive: true, serverType: 'OpenAI Compatible', serverUrl: 'http://llm-moved.invalid', configuration: { apiKey: 'enc2', timeout: 999 } },
    });
    scriptModel([toolRound, answer]);
    await turn(conversationDoc(), first, inTurn(ok(first), ok(later)));

    const [[url1, key1, , opts1], [url2, key2, , opts2]] = openAIChatService.completeStream.mock.calls;
    expect([url1, key1, opts1.timeout, opts1.extraParams]).toEqual(['http://llm.invalid', 'dec:enc', 1234, { temperature: 1 }]);
    expect([url2, key2, opts2.timeout, opts2.extraParams]).toEqual(['http://llm-moved.invalid', 'dec:enc2', 999, { temperature: 0.2 }]);
    expect(opts2.model).toBe('conv-model'); // 모델은 대화의 것 그대로
  });

  test('같은 서버 문서의 종류가 턴 도중 바뀌었으면 서버 연결이 바뀐 것으로 멈춘다 — 다른 호출 방식으로 이어 보내지 않는다', async () => {
    const start = workboard();
    const retyped = workboard({ serverId: { ...start.serverId, serverType: 'OpenAI', serverUrl: 'https://api.invalid' } });
    scriptModel([toolRound, answer]);
    const conv = conversationDoc();
    const r = await turn(conv, start, inTurn(ok(start), ok(retyped)));
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(openAIResponsesService.completeStream).not.toHaveBeenCalled();
    expect(r.error).toBe(TURN_STOP_TEXT.other_server);
    expect(logs.some((l) => /partner blocked .*block=other_server/.test(l))).toBe(true);
  });

  test('판이 다른 서버로 옮겨졌으면 이 턴은 멈춘다 — 시작한 서버의 모델 · 문맥을 다른 서버로 보내지 않는다', async () => {
    scriptModel([toolRound, answer]);
    const conv = conversationDoc();
    const r = await turn(conv, workboard(), inTurn(ok(workboard()), blocked('other_server')));
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(r.error).toBe(TURN_STOP_TEXT.other_server);
    expect(conv.error).toEqual({ message: TURN_STOP_TEXT.other_server });
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
  });

  test('턴을 시작한 판에 서버 식별자가 없으면 어느 서버의 판도 아닌 것으로 묻는다 (빈 값으로 서버 확인을 건너뛰지 않는다)', async () => {
    scriptModel([answer]);
    const noId = workboard({ serverId: { isActive: true, serverType: 'OpenAI Compatible', serverUrl: 'http://llm.invalid', configuration: {} } });
    await turn(conversationDoc(), noId);
    expect(loadWorkboardForOwner.mock.calls[0][3]).toEqual({ onServer: null });
  });

  test('판정 조회가 실패하면 고정된 안내로 끝난다 — 조회 오류의 글은 대화에 남기지 않고 로그에만', async () => {
    scriptModel([answer]);
    const conv = conversationDoc();
    const r = await turn(conv, workboard(), async () => { throw new Error('db down at mongo-internal:27017'); });
    expect(r).toMatchObject({ ok: false, error: TURN_STOP_TEXT.check_failed });
    expect(conv.status).toBe('failed');
    expect(conv.error).toEqual({ message: TURN_STOP_TEXT.check_failed });
    expect(JSON.stringify(events)).not.toMatch(/mongo-internal/);
    expect(logs.some((l) => /partner check failed conversation=conv: .*mongo-internal/.test(l))).toBe(true);
    expect(openAIChatService.completeStream).not.toHaveBeenCalled();
  });

  test('도구에도 같은 판정을 넘긴다 — 도구가 부르면 같은 인자로 판정하고 결과를 그대로 돌려준다', async () => {
    scriptModel([answer]);
    const wb = workboard();
    await turn(conversationDoc(), wb);
    const { partnerNow } = createChatTools.mock.calls[0][0];
    loadWorkboardForOwner.mockClear();
    expect(await partnerNow()).toEqual({ workboard: wb, block: null, owner: { _id: 'user-1', isAdmin: false, groupIds: [] } });
    expect(loadWorkboardForOwner.mock.calls).toEqual([['user-1', 'wb', 'run', { onServer: 'srv-1' }]]);
    loadWorkboardForOwner.mockRejectedValueOnce(new Error('db down'));
    expect(await partnerNow()).toEqual({ workboard: null, block: 'check_failed', owner: null, checkFailed: true });
  });

  test('도구에서 한 번 막히면 그 턴은 막힌 채다 — 같은 라운드의 다음 도구도, 다음 모델 호출도 다시 묻지 않는다', async () => {
    // 모델이 한 응답에 도구 둘을 부른다. 첫 도구가 판정할 때 조회가 한 번 실패하고, 그 뒤의 조회는 다시 통과할 수 있는 상황
    const seen = [];
    const asksPartner = async () => { seen.push(await createChatTools.mock.calls[0][0].partnerNow()); return { ok: true }; };
    handlers = { first: jest.fn(asksPartner), second: jest.fn(asksPartner) };
    createChatTools.mockImplementation(() => ({ tools: [{ name: 'first' }, { name: 'second' }], handlers, state: toolState }));
    scriptModel([{ content: '', toolCalls: [call('a', 'first'), call('b', 'second')], usage: usage(1) }, answer]);
    let n = 0;
    const flaky = async () => { n += 1; if (n === 2) throw new Error('blip'); return ok(workboard()); };
    const conv = conversationDoc();
    const r = await turn(conv, workboard(), flaky);

    expect(n).toBe(2); // 첫 모델 호출 전 한 번 + 첫 도구 한 번 — 둘째 도구와 다음 모델 호출은 묻지 않았다
    expect(seen.map((j) => j.block)).toEqual(['check_failed', 'check_failed']);
    expect(openAIChatService.completeStream).toHaveBeenCalledTimes(1);
    expect(r.error).toBe(TURN_STOP_TEXT.check_failed);
    expect(conv.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'tool']);
  });
});
