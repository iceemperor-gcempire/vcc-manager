const axios = require('axios');
require('../utils/outboundGuard');
const { readSSEData } = require('../utils/sseStream');
const { NO_REDIRECT, outsideText, sentSecrets } = require('../utils/outsideText');

const extractValue = (input) => {
  if (input && typeof input === 'object' && input.value !== undefined) {
    return input.value;
  }
  return input;
};

// 비전 첨부(#517) 직렬화 — 메시지에 images([{base64, mimeType}]) 가 있으면 OpenAI vision 포맷으로.
// content 를 텍스트 + image_url(data URL) 배열로 구성. 이미지 없으면 기존 문자열 content 그대로.
// images 같은 내부 필드는 제거하고 OpenAI 가 받는 {role, content} 만 남긴다.
//
// 툴 콜 (#769) — 내부 형식은 provider 중립이다:
//   assistant: { role, content, toolCalls: [{ id, name, arguments(JSON 문자열) }] }
//   tool:      { role: 'tool', toolCallId, content }
// 여기서 OpenAI 의 tool_calls / tool_call_id 로 옮긴다.
const toOpenAIMessages = (messages) => (messages || []).map((m) => {
  if (m.role === 'tool') {
    return { role: 'tool', tool_call_id: m.toolCallId, content: m.content || '' };
  }
  if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: m.content || '',
      tool_calls: m.toolCalls.map((c) => ({
        id: c.id,
        type: 'function',
        function: { name: c.name, arguments: c.arguments || '{}' },
      })),
    };
  }
  if (Array.isArray(m.images) && m.images.length > 0) {
    return {
      role: m.role,
      content: [
        ...(m.content ? [{ type: 'text', text: m.content }] : []),
        ...m.images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` },
        })),
      ],
    };
  }
  return { role: m.role, content: m.content || '' };
});

// 도구 정의 (#769) — 내부 형식 [{ name, description, parameters(JSON Schema) }] 를 OpenAI tools 로.
// 도구가 없으면 키 자체를 넣지 않는다 — 빈 tools 배열을 거부하는 호환 서버가 있다.
const toOpenAITools = (tools) => (Array.isArray(tools) && tools.length > 0
  ? {
      tools: tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description || '',
          parameters: t.parameters || { type: 'object', properties: {} },
        },
      })),
    }
  : {});

// 응답의 tool_calls 를 내부 형식으로. id 가 없는 호환 서버가 있어 순번으로 채운다 —
// 도구 결과 메시지가 가리킬 id 가 반드시 있어야 다음 호출이 성립한다.
const fromOpenAIToolCalls = (toolCalls) => (Array.isArray(toolCalls) ? toolCalls : [])
  .filter((c) => c && c.function && c.function.name)
  .map((c, i) => ({
    id: c.id || `call_${i}`,
    name: c.function.name,
    arguments: typeof c.function.arguments === 'string'
      ? c.function.arguments
      : JSON.stringify(c.function.arguments || {}),
  }));


// OpenAI 호환 `/v1/chat/completions` 호출 — OpenAI 공식 / Local LLM (Ollama, LiteLLM, vLLM 등) 공통.
// 응답에서 첫 번째 choice 의 메시지 본문 + usage 를 추출해 반환.
const complete = async (serverUrl, apiKey, messages, options = {}) => {
  const resolvedServerUrl = (serverUrl || '').replace(/\/+$/, '');
  if (!resolvedServerUrl) {
    throw new Error('OpenAI Chat: serverUrl is required');
  }

  const model = extractValue(options.model);
  if (!model) {
    throw new Error('OpenAI Chat: model is required');
  }

  // max_tokens / max_completion_tokens / temperature 모두 기본은 모델 기본값 사용.
  // gpt-5+ 등 reasoning 모델은 비기본 temperature 를 거부하므로 전역 전송은 안 함.
  // 작업판별로 필요한 값(temperature/top_p/chat_template_kwargs 등)은 extraParams 로 passthrough (#493).
  // extraParams 를 먼저 펼치고 필수 키(model/messages)를 뒤에 둬 덮어쓰기 방지.
  // tools 도 extraParams 뒤에 둔다 — 작업판 extraParams 가 도구 정의를 바꿔치지 못하게 (#769)
  const requestBody = {
    ...(options.extraParams || {}),
    model,
    messages: toOpenAIMessages(messages),
    ...toOpenAITools(options.tools),
  };

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  let response;
  try {
    response = await axios.post(
      `${resolvedServerUrl}/v1/chat/completions`,
      requestBody,
      { headers, timeout: options.timeout || 60000, ...NO_REDIRECT }
    );
  } catch (err) {
    const apiMessage = err.response?.data?.error?.message;
    if (apiMessage && /organization must be verified/i.test(apiMessage)) {
      throw new Error(
        `${model} 모델 사용에는 OpenAI 조직 인증(Verify Organization)이 필요합니다. https://platform.openai.com/settings/organization/general 에서 인증 후 약 15분 대기하세요.`
      );
    }
    if (apiMessage) throw new Error(`OpenAI: ${outsideText(apiMessage, { secrets: sentSecrets(resolvedServerUrl, apiKey) })}`);
    throw err;
  }

  const choices = response.data?.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('LLM 서버에서 유효한 응답을 받지 못했습니다. 서버 URL과 설정을 확인해주세요.');
  }

  const content = choices[0]?.message?.content || '';
  // 도구를 부르는 응답은 content 가 비는 게 정상이다 (#769). 도구를 준 호출에서만 받는다 —
  // 작업판 extraParams 에 tools 가 들어 있어도 호출자가 도구를 안 줬으면 받아줄 루프가 없으니
  // 예전처럼 빈 응답 오류로 드러낸다.
  const toolCalls = Array.isArray(options.tools) && options.tools.length > 0
    ? fromOpenAIToolCalls(choices[0]?.message?.tool_calls)
    : [];
  if (!content && toolCalls.length === 0) {
    throw new Error('LLM 서버에서 빈 응답을 반환했습니다.');
  }

  const usage = {
    promptTokens: response.data?.usage?.prompt_tokens || 0,
    completionTokens: response.data?.usage?.completion_tokens || 0,
    totalTokens: response.data?.usage?.total_tokens || 0,
  };

  return { content, toolCalls, usage, model };
};
const MAX_ERROR_BODY_BYTES = 64 * 1024;
// 오류 본문을 기다리는 기한 — 본문이 오다 멈추면 호출이 끝나지 않는다
const ERROR_BODY_TIMEOUT_MS = 10 * 1000;

/**
 * axios 오류에서 서버가 준 오류 문구를 꺼낸다. 본문이 객체면 그대로, 스트림이면 모아서 JSON 으로 읽는다.
 * 못 읽으면 undefined — 호출자가 원래 오류를 그대로 던진다.
 */
async function readErrorMessage(err, timeoutMs = ERROR_BODY_TIMEOUT_MS) {
  const data = err?.response?.data;
  if (!data) return undefined;
  if (typeof data.on !== 'function' && typeof data[Symbol.asyncIterator] !== 'function') {
    return data.error?.message;
  }
  // 기한이 지나면 스트림을 닫는다 — 읽기 루프가 끝나고, 못 읽은 것으로 돌아간다 (호출자는 원래 오류를 던진다)
  const timer = setTimeout(() => { if (typeof data.destroy === 'function') data.destroy(); }, timeoutMs);
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of data) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > MAX_ERROR_BODY_BYTES) break;
      chunks.push(buf);
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    // 스트림 요청의 오류를 배열로 감싸 주는 서버가 있다 (Gemini)
    const parsed = Array.isArray(body) ? body[0] : body;
    return parsed?.error?.message || (typeof parsed?.error === 'string' ? parsed.error : undefined);
  } catch (_) {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// 스트리밍 버전 — `stream: true` 로 /v1/chat/completions 호출 후 토큰 delta 를 onToken 으로 흘려보낸다.
// 첫 토큰이 즉시 나가므로 Cloudflare 등 앞단 프록시의 TTFB 타임아웃(예: 100초)을 회피한다 (#490).
// 반환값은 비스트리밍 complete() 와 동일한 { content, usage } — 호출자가 누적/비용 계산에 사용.
/** 도구 호출을 믿어도 되는 종료 사유 — 그 밖의 사유로 끝난 응답의 도구 호출은 실행하지 않는다 */
const NORMAL_FINISH = new Set(['stop', 'tool_calls', 'function_call']);

const completeStream = async (serverUrl, apiKey, messages, options = {}, onToken) => {
  const resolvedServerUrl = (serverUrl || '').replace(/\/+$/, '');
  if (!resolvedServerUrl) {
    throw new Error('OpenAI Chat: serverUrl is required');
  }

  const model = extractValue(options.model);
  if (!model) {
    throw new Error('OpenAI Chat: model is required');
  }

  const requestBody = {
    // 작업판별 추가 파라미터 passthrough (#493) — 필수/스트림 키가 뒤에서 항상 이김
    ...(options.extraParams || {}),
    model,
    messages: toOpenAIMessages(messages),
    ...toOpenAITools(options.tools),
    stream: true,
    // usage 를 마지막 청크에 포함하도록 요청 (지원하는 서버 한정 — 미지원 시 usage 0 으로 degrade)
    stream_options: { include_usage: true },
  };

  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  }

  let response;
  try {
    response = await axios.post(
      `${resolvedServerUrl}/v1/chat/completions`,
      requestBody,
      { headers, timeout: options.timeout || 60000, responseType: 'stream', ...NO_REDIRECT }
    );
  } catch (err) {
    // 스트림 요청이 실패하면 오류 본문도 stream 으로 온다 — 모아서 읽는다. 읽지 않으면 사용자에게는
    // "Request failed with status code 400" 만 보이고 서버가 말한 이유가 사라진다 (#1284 실호출)
    const apiMessage = await readErrorMessage(err);
    if (apiMessage && /organization must be verified/i.test(apiMessage)) {
      throw new Error(
        `${model} 모델 사용에는 OpenAI 조직 인증(Verify Organization)이 필요합니다. https://platform.openai.com/settings/organization/general 에서 인증 후 약 15분 대기하세요.`
      );
    }
    if (apiMessage) throw new Error(`OpenAI: ${outsideText(apiMessage, { secrets: sentSecrets(resolvedServerUrl, apiKey) })}`);
    throw err;
  }

  let content = '';
  let usage = null;
  // 스트림의 tool_calls 는 index 별 조각으로 온다 (#769) — id·name 은 첫 조각에, arguments 는 나뉘어서.
  // 모은 순서(slot)대로 둔다. 도구를 안 준 호출에서는 모으지 않는다 (complete 와 같은 이유).
  const toolCallParts = new Map();
  const slotOfIndex = new Map();
  const wantsTools = Array.isArray(options.tools) && options.tools.length > 0;

  let finishReason = null;
  let streamError = null;
  // 줄 읽기 · 침묵/전체 기한 · 콜백 예외 처리는 utils/sseStream 에 있다
  const ended = await readSSEData(response.data, {
    idleMs: options.streamIdleTimeout || undefined,
    totalMs: options.streamTotalTimeout || undefined,
    // 응답을 받던 중의 전송 오류 — 문구를 그대로 올리지 않는다
    transportError: (err) => new Error(`OpenAI: 응답을 받다가 끊겼습니다 (${outsideText(err?.message, { secrets: sentSecrets(resolvedServerUrl, apiKey), max: 200 })})`),
    onData: (data) => {
      // 끝 표시를 받았으면 연결이 닫히기를 기다리지 않는다 — 그 뒤로도 연결을 열어 두는 서버가 있다
      if (data === '[DONE]') return true;
      let json;
      try { json = JSON.parse(data); } catch { return false; }
      // HTTP 는 200 이어도 스트림 안에서 오류가 올 수 있다 — 앞서 받은 글을 답으로 돌려주지 않는다
      if (json && json.error) {
        streamError = (typeof json.error === 'string' ? json.error : json.error.message) || '응답 생성에 실패했습니다.';
        return true;
      }
      const choice = json.choices?.[0];
      const delta = choice?.delta?.content;
      if (typeof delta === 'string' && delta) {
        content += delta;
        if (typeof onToken === 'function') onToken(delta);
      }
      if (choice?.finish_reason) finishReason = choice.finish_reason;
      const parts = wantsTools && Array.isArray(choice?.delta?.tool_calls) ? choice.delta.tool_calls : [];
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue; // 틀린 꼴의 조각은 건너뛴다
        // index 를 빼거나 전부 0 으로 주는 호환 서버가 있다 — 같은 자리에 다른 id 가 오면 새 호출이다
        const idx = Number.isInteger(part.index) ? part.index : 0;
        let slot = slotOfIndex.get(idx);
        const current = slot !== undefined ? toolCallParts.get(slot) : null;
        if (!current || (part.id && current.id && part.id !== current.id)) {
          slot = toolCallParts.size;
          slotOfIndex.set(idx, slot);
          toolCallParts.set(slot, { id: '', name: '', arguments: '' });
        }
        const acc = toolCallParts.get(slot);
        if (typeof part.id === 'string' && part.id) acc.id = part.id;
        if (typeof part.function?.name === 'string') acc.name += part.function.name;
        if (typeof part.function?.arguments === 'string') acc.arguments += part.function.arguments;
      }
      if (json.usage) usage = json.usage;
      return false;
    },
  });

  // 스트림 안에서 온 오류 문구도 밖에서 온 글이다 — 보낸 인증 값을 가리고 길이를 줄여 싣는다
  if (streamError) throw new Error(`LLM 서버가 응답 도중 오류를 보냈습니다: ${outsideText(String(streamError), { secrets: sentSecrets(resolvedServerUrl, apiKey), max: 300 })}`);
  // 끝 표시도 정상 종료도 없이 연결만 닫혔다 — 받다 만 응답이다. 도구 호출을 실행하거나 잘린 글을 답으로 저장하지 않는다
  if (ended === 'close') throw new Error('LLM 서버와의 연결이 응답 도중 끊겼습니다.');
  // 본문은 정상으로 끝났는데 끝 표시([DONE])도 종료 사유도 없다 — 중간의 프록시가 잘라 낸 응답도 이렇게 보인다.
  // 글만 온 응답은 그대로 받는다 (끝 표시를 안 보내는 호환 서버가 있다). 도구 호출은 온전한지 알 수 없으니 실행하지 않는다
  if (ended === 'end' && !finishReason && toolCallParts.size > 0) throw new Error('LLM 서버의 응답이 끝 표시 없이 끝났습니다. 도구 호출을 실행하지 않았습니다.');

  const normalizedUsage = usage
    ? {
        promptTokens: usage.prompt_tokens || 0,
        completionTokens: usage.completion_tokens || 0,
        totalTokens: usage.total_tokens || 0,
      }
    : { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  const toolCalls = [...toolCallParts.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, c]) => c.name)
    .map(([idx, c]) => ({ id: c.id || `call_${idx}`, name: c.name, arguments: c.arguments || '{}' }));

  // 정상으로 끝나지 않은 응답(출력 한도 · 정책 차단 등)의 도구 호출은 실행하지 않는다 — 여러 호출 중 앞의 것만 온전히 왔거나,
  // 막힌 응답의 조각일 수 있다 (Responses · Gemini 경로와 같다). 종료 사유가 없는 것은 위에서 따로 본다
  if (finishReason && !NORMAL_FINISH.has(finishReason) && toolCalls.length > 0) {
    if (!content.trim()) {
      throw new Error(finishReason === 'length'
        ? 'LLM 응답이 출력 한도에서 끊겼습니다. 작업판의 최대 출력 토큰을 늘리거나 요청을 나눠 보세요.'
        : `LLM 응답이 정상으로 끝나지 않았습니다 (사유: ${outsideText(String(finishReason), { secrets: sentSecrets(resolvedServerUrl, apiKey), max: 60 })}). 도구 호출을 실행하지 않았습니다.`);
    }
    return { content, toolCalls: [], usage: normalizedUsage };
  }

  return { content, toolCalls, usage: normalizedUsage };
};

module.exports = { complete, completeStream, readErrorMessage };
