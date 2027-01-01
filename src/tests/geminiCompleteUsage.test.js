/** geminiService.complete — 단건 호출(텍스트 작업판 실행 · 파이프라인)의 사용량 (#1395). 채팅의 스트리밍은 geminiInteractionsService 에 있다 */
jest.mock('axios');
const axios = require('axios');
const { complete } = require('../services/geminiService');

test('생각 토큰을 출력에 더한다 — 출력 단가로 과금된다', async () => {
  axios.post.mockResolvedValue({ data: {
    candidates: [{ content: { parts: [{ text: '네' }] } }],
    usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 100, thoughtsTokenCount: 1000, totalTokenCount: 1105 },
  } });
  const r = await complete(null, 'k', [{ role: 'user', content: 'hi' }], { model: 'gemini-4-hydrogen' });
  expect(r.usage).toEqual({ promptTokens: 5, completionTokens: 1100, totalTokens: 1105 });
});
