/**
 * 생각 단계의 왕복 — 실제 스키마를 거쳐서 (#1406)
 *
 * 모의 문서는 스키마를 평가하지 않는다: 스키마에 없는 칸은 저장할 때 조용히 떨어진다.
 * 여기서는 실제 ConversationJob 스키마로 문서를 만들어, N 번째 턴에 받은 생각 단계가 N+1 번째 턴의 요청 본문에 그대로 실리는지 본다.
 */
jest.mock('axios');
jest.mock('../utils/visionImages', () => ({ loadVisionImages: jest.fn(async () => []) }));
const { Readable } = require('stream');
const axios = require('axios');
const mongoose = require('mongoose');
const ConversationJob = require('../models/ConversationJob');
const { toModelMessages } = require('../services/chatService');
const { completeStream } = require('../services/geminiInteractionsService');

const sse = (...events) => ({ data: Readable.from([...events, '[DONE]'].map((e) => Buffer.from(`data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`))) });
const done = { interaction: { status: 'completed', usage: {} }, event_type: 'interaction.completed' };

test('저장한 생각 단계가 스키마를 지나 다음 턴의 요청에 그대로 실린다', async () => {
  // 서버가 준 그대로의 생각 단계 — 우리가 모르는 칸이 더 있어도 떨어지면 안 된다
  const thought = { type: 'thought', signature: 'ErcBCrQBAVjVB3u7wJlh', summary: [{ type: 'text', text: '요약' }], future_field: { nested: [1, 2] } };
  const doc = new ConversationJob({
    userId: new mongoose.Types.ObjectId(), workboardId: new mongoose.Types.ObjectId(), kind: 'chat', model: 'gemini-4-hydrogen',
    messages: [
      { role: 'system', content: '규칙' },
      { role: 'user', content: '이미지 판을 찾아 줘' },
      { role: 'assistant', content: '', thoughts: [thought], toolCalls: [{ id: 'call_1', name: 'find_workboards', arguments: '{"output":"image"}' }] },
      { role: 'tool', toolCallId: 'call_1', name: 'find_workboards', content: '{"workboards":[{"id":"wb-7"}]}' },
      { role: 'assistant', content: '수채화 판을 찾았어요.', thoughts: [{ type: 'thought', signature: 'SECOND' }] },
      { role: 'user', content: '그 판 이름이 뭐였지?' },
    ],
  });
  expect(doc.validateSync()).toBeUndefined();
  // 저장될 모양(BSON 으로 가는 객체)에서 다시 읽은 문서로 — DB 를 한 번 다녀온 것과 같다
  const reloaded = ConversationJob.hydrate(JSON.parse(JSON.stringify(doc.toObject())));
  expect(reloaded.messages[2].thoughts).toEqual([thought]);

  const messages = await toModelMessages(reloaded, { vision: false });
  axios.post.mockResolvedValue(sse({ index: 0, step: { type: 'model_output' }, event_type: 'step.start' }, { index: 0, delta: { type: 'text', text: '수채화 판' }, event_type: 'step.delta' }, { index: 0, event_type: 'step.stop' }, done));
  await completeStream(null, 'k', messages, { model: 'gemini-4-hydrogen', log: () => {} });

  const body = axios.post.mock.calls[0][1];
  expect(body.system_instruction).toBe('규칙');
  expect(body.input).toEqual([
    { type: 'user_input', content: [{ type: 'text', text: '이미지 판을 찾아 줘' }] },
    thought,
    { type: 'function_call', id: 'call_1', name: 'find_workboards', arguments: { output: 'image' } },
    { type: 'function_result', name: 'find_workboards', call_id: 'call_1', result: [{ type: 'text', text: '{"workboards":[{"id":"wb-7"}]}' }] },
    { type: 'thought', signature: 'SECOND' },
    { type: 'model_output', content: [{ type: 'text', text: '수채화 판을 찾았어요.' }] },
    { type: 'user_input', content: [{ type: 'text', text: '그 판 이름이 뭐였지?' }] },
  ]);
});

test('생각 칸이 없는 메시지(옛 대화 · 다른 서버의 답)에는 빈 배열이 생기지 않는다', () => {
  const doc = new ConversationJob({
    userId: new mongoose.Types.ObjectId(), workboardId: new mongoose.Types.ObjectId(), kind: 'chat',
    messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '네' }],
  });
  expect(doc.toObject().messages[1].thoughts).toBeUndefined();
});

describe('생각 단계는 API 응답에 싣지 않는다', () => {
  const { toConversationListItem, withoutThoughts } = require('../utils/conversationView');
  const thought = { type: 'thought', signature: 'S'.repeat(600) };
  const messages = () => [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '네', thoughts: [thought] }, { role: 'tool', name: 'get_job', toolCallId: 'c', content: 'x'.repeat(500) }];

  test('mongoose 문서를 응답으로 내보낼 때(toJSON) 빠진다 — 문서 자체에는 남는다', () => {
    const doc = new ConversationJob({ userId: new mongoose.Types.ObjectId(), workboardId: new mongoose.Types.ObjectId(), kind: 'chat', messages: messages() });
    const sent = JSON.parse(JSON.stringify({ session: doc }));
    expect(sent.session.messages[1]).toEqual(expect.objectContaining({ role: 'assistant', content: '네' }));
    expect('thoughts' in sent.session.messages[1]).toBe(false);
    expect(JSON.stringify(sent)).not.toContain('SSSS');
    expect(doc.messages[1].thoughts).toEqual([thought]); // 저장 · 재전송에는 그대로
    expect(doc.toObject().messages[1].thoughts).toEqual([thought]);
  });

  test('lean 으로 읽은 대화 — 상세는 생각만 빼고, 목록은 생각도 빼고 도구 결과도 줄인다', () => {
    const lean = { _id: 'c', messages: messages() };
    const detail = withoutThoughts(lean);
    expect(detail.messages.map((m) => 'thoughts' in m)).toEqual([false, false, false]);
    expect(detail.messages[2].content).toHaveLength(500); // 본문은 그대로
    const listed = toConversationListItem(lean);
    expect('thoughts' in listed.messages[1]).toBe(false);
    expect(listed.messages[2].contentTruncated).toBe(true);
    expect(lean.messages[1].thoughts).toEqual([thought]); // 원본은 건드리지 않는다
  });

  test('생각이 없는 대화는 그대로 돌려준다 (새 객체를 만들지 않는다)', () => {
    const lean = { _id: 'c', messages: [{ role: 'user', content: 'hi' }] };
    expect(withoutThoughts(lean)).toBe(lean);
    expect(toConversationListItem(lean)).toBe(lean);
    expect(withoutThoughts(null)).toBeNull();
  });
});
