const axios = require('axios');
require('../utils/outboundGuard');
const { readSSEData } = require('../utils/sseStream');
const { readErrorMessage } = require('./openAIChatService');
const { NO_REDIRECT, outsideText, sentSecrets } = require('../utils/outsideText');

const DEFAULT_SERVER_URL = 'https://generativelanguage.googleapis.com';

const SUPPORTED_ASPECT_RATIOS = new Set([
  '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'
]);
const SUPPORTED_RESOLUTIONS = new Set(['1K', '2K', '4K']);

const extractValue = (input) => {
  if (input && typeof input === 'object' && input.value !== undefined) {
    return input.value;
  }
  return input;
};

const buildImageConfig = (options) => {
  const config = {};
  const aspectRatio = extractValue(options.aspectRatio);
  const resolution = extractValue(options.resolution);

  if (typeof aspectRatio === 'string' && SUPPORTED_ASPECT_RATIOS.has(aspectRatio)) {
    config.aspectRatio = aspectRatio;
  }
  if (typeof resolution === 'string' && SUPPORTED_RESOLUTIONS.has(resolution)) {
    config.imageSize = resolution;
  }

  return config;
};

const getExtensionFromMimeType = (mimeType = '') => {
  const mimeToExt = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif'
  };

  return mimeToExt[mimeType] || 'png';
};

const generateImage = async (serverUrl, apiKey, prompt, options = {}) => {
  const resolvedServerUrl = (serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const model = extractValue(options.model) || 'gemini-2.5-flash-image';

  if (!apiKey) {
    throw new Error('Gemini API key is required');
  }

  const parts = [];

  for (const imageInput of options.images || []) {
    if (!imageInput?.buffer) continue;

    parts.push({
      inline_data: {
        data: imageInput.buffer.toString('base64'),
        mime_type: imageInput.mimeType || 'image/png'
      }
    });
  }

  parts.push({ text: prompt });

  const generationConfig = {
    responseModalities: ['TEXT', 'IMAGE']
  };
  const imageConfig = buildImageConfig(options);
  if (Object.keys(imageConfig).length > 0) {
    generationConfig.imageConfig = imageConfig;
  }

  const response = await axios.post(
    `${resolvedServerUrl}/v1beta/models/${model}:generateContent`,
    {
      contents: [{ parts }],
      generationConfig
    },
    {
      // 키는 주소(쿼리)가 아니라 헤더로 보낸다 — 주소는 접근 로그 · 프록시 로그 · 오류 객체에 남는다
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      ...NO_REDIRECT,
      timeout: options.timeout || 300000,
      signal: options.signal
    }
  );

  const partsList = response.data?.candidates?.[0]?.content?.parts || [];
  const images = partsList
    .filter((part) => part.inlineData?.data)
    .map((part, index) => {
      const mimeType = part.inlineData.mimeType || 'image/png';
      const buffer = Buffer.from(part.inlineData.data, 'base64');
      const extension = getExtensionFromMimeType(mimeType);
      const filename = `gemini_${Date.now()}_${index}.${extension}`;

      return {
        buffer,
        filename,
        size: buffer.length,
        mimeType
      };
    });

  if (images.length === 0) {
    throw new Error('No image returned from Gemini');
  }

  // usage 포함 반환 — 호출자가 cost 추정에 사용 (#367)
  return {
    images,
    videos: [],
    usage: response.data?.usageMetadata || null,
    model,
  };
};

// Gemini LLM (Chat) — generateContent 호출 후 첫 번째 candidate 의 텍스트 본문 반환.
// Phase 4/5 에서 Gemini Chat 워크보드 도입 시 호출되도록 마련해 둔 인터페이스.
const complete = async (serverUrl, apiKey, messages, options = {}) => {
  const resolvedServerUrl = (serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const model = extractValue(options.model);
  if (!model) throw new Error('Gemini Chat: model is required');
  if (!apiKey) throw new Error('Gemini Chat: api key is required');

  // 비전 첨부(#517): 메시지에 images([{base64, mimeType}]) 가 있으면 inline_data 파트로 추가.
  const contents = (Array.isArray(messages) ? messages : []).map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [
      ...(m.content ? [{ text: m.content }] : []),
      ...(Array.isArray(m.images)
        ? m.images.map((img) => ({ inline_data: { mime_type: img.mimeType || 'image/jpeg', data: img.base64 } }))
        : []),
    ],
  }));
  if (contents.length === 0) {
    throw new Error('Gemini Chat: messages is empty');
  }

  // Gemini 3+ 는 temperature 를 기본(1.0) 으로 두는 것을 공식 권장 (looping/성능 저하 방지).
  // maxOutputTokens 도 모델 기본값을 사용 — 두 옵션 모두 기본 전송하지 않음.
  // 작업판별 추가 파라미터(temperature/topP 등)는 extraParams 로 generationConfig 에 merge (#493).
  const generationConfig = {
    responseModalities: ['TEXT'],
    ...(options.extraParams || {}),
  };

  const response = await axios.post(
    `${resolvedServerUrl}/v1beta/models/${model}:generateContent`,
    { contents, generationConfig },
    {
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      ...NO_REDIRECT,
      timeout: options.timeout || 60000,
    }
  );

  const parts = response.data?.candidates?.[0]?.content?.parts || [];
  const content = parts
    .map((p) => p.text || '')
    .filter(Boolean)
    .join('');

  if (!content) {
    throw new Error('Gemini Chat: 빈 응답이 반환되었습니다.');
  }

  const usage = {
    promptTokens: response.data?.usageMetadata?.promptTokenCount || 0,
    // 생각 토큰은 출력으로 과금된다 — 출력에 더한다 (스트리밍 경로와 같다)
    completionTokens: (response.data?.usageMetadata?.candidatesTokenCount || 0) + (response.data?.usageMetadata?.thoughtsTokenCount || 0),
    totalTokens: response.data?.usageMetadata?.totalTokenCount || 0,
  };

  return { content, usage, model };
};

// ─── 채팅의 도구 호출 (#769) ─────────────────────────────────────────────────
//
// 내부 형식(openAIChatService 머리말)을 generateContent 의 꼴로 옮기고, 스트림 응답을 내부 형식으로 읽는다.
// 아래 규칙은 실호출로 확인한 것이다 (2026-11-30, 2.5 · 3.x 계열 모델):
// - 키는 `x-goog-api-key` 헤더로 보낸다 — 주소에 키를 싣지 않는다 (오류·로그에 주소가 남는다)
// - 도구 스키마는 `parametersJsonSchema` 로 보낸다. `parameters` 는 `additionalProperties` 같은 표준 키를 거절한다
// - 도구 결과를 싣는 content 의 역할은 `user` 다. `function` 은 새 모델이 거절한다
// - 새 모델은 functionCall 파트의 `thoughtSignature` 를 다음 요청에 그대로 돌려받아야 한다 (없으면 400).
//   병렬 호출이면 첫 호출 파트에만 온다. 그래서 호출마다 받은 것을 그대로 저장했다가 돌려보낸다
// - 호출 id 는 주는 모델도 있고 안 주는 모델도 있다. 받은 id 만 돌려보낸다

/** 서명 없이 저장된 도구 호출을 다시 보낼 때 쓰는 값 — 서명 검사를 건너뛰게 한다 (Gemini 가 받는 것을 실호출로 확인) */
const SKIP_SIGNATURE = 'skip_thought_signature_validator';
/** 모델이 id 를 안 준 호출에 붙이는 id 의 머리 — 이 id 는 Gemini 에 돌려보내지 않는다 */
const LOCAL_CALL_ID_PREFIX = 'gemini-call-';

const parseArgs = (text) => {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
};

/** 도구 결과 문자열을 functionResponse.response(객체)로 — 객체 JSON 이면 그대로, 아니면(잘린 결과 등) 감싼다 */
const toFunctionResponse = (content) => {
  try {
    const v = JSON.parse(content);
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch (_) { /* 아래에서 감싼다 */ }
  return { result: content || '' };
};

/**
 * 내부 형식 메시지 → { systemInstruction, contents }.
 * - system 메시지는 systemInstruction 으로 뺀다 (contents 의 역할은 user · model 뿐이다)
 * - 잇따른 tool 메시지는 content 하나로 묶는다 (한 라운드의 결과)
 * - 파트가 없는 메시지는 보내지 않는다 — 빈 parts 는 거절된다
 */
const toGeminiContents = (messages) => {
  const system = [];
  const contents = [];
  const callNames = new Map(); // 호출 id → 도구 이름 (tool 메시지에 이름이 빠졌을 때)
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    if (m.role === 'system') {
      if (m.content) system.push(m.content);
      continue;
    }
    if (m.role === 'tool') {
      const id = m.toolCallId && !String(m.toolCallId).startsWith(LOCAL_CALL_ID_PREFIX) ? m.toolCallId : null;
      const part = {
        functionResponse: {
          name: m.name || callNames.get(m.toolCallId) || 'unknown',
          ...(id ? { id } : {}),
          response: toFunctionResponse(m.content),
        },
      };
      const last = contents[contents.length - 1];
      if (last && last.toolResults) last.parts.push(part);
      else contents.push({ role: 'user', parts: [part], toolResults: true });
      continue;
    }
    if (m.role === 'assistant') {
      const calls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
      const signed = calls.some((c) => c.thoughtSignature);
      const parts = [
        ...(m.content ? [{ text: m.content }] : []),
        ...calls.map((c, i) => {
          callNames.set(c.id, c.name);
          const id = c.id && !String(c.id).startsWith(LOCAL_CALL_ID_PREFIX) ? c.id : null;
          // 서명이 하나도 없는 묶음(서명을 안 주는 모델의 기록)은 첫 호출에 건너뛰기 값을 싣는다 — 서명을 요구하는 모델로도 이어 갈 수 있다
          const signature = c.thoughtSignature || (!signed && i === 0 ? SKIP_SIGNATURE : null);
          return {
            functionCall: { name: c.name, args: parseArgs(c.arguments), ...(id ? { id } : {}) },
            ...(signature ? { thoughtSignature: signature } : {}),
          };
        }),
      ];
      if (parts.length > 0) contents.push({ role: 'model', parts });
      continue;
    }
    const parts = [
      ...(m.content ? [{ text: m.content }] : []),
      ...(Array.isArray(m.images)
        ? m.images.map((img) => ({ inline_data: { mime_type: img.mimeType || 'image/jpeg', data: img.base64 } }))
        : []),
    ];
    if (parts.length > 0) contents.push({ role: 'user', parts });
  }
  return {
    systemInstruction: system.length > 0 ? { parts: [{ text: system.join('\n\n') }] } : null,
    contents: contents.map(({ toolResults, ...c }) => c),
  };
};

/** 도구 정의 → tools. 없으면 키를 넣지 않는다 */
const toGeminiTools = (tools) => (Array.isArray(tools) && tools.length > 0
  ? {
      tools: [{
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description || '',
          parametersJsonSchema: t.parameters || { type: 'object', properties: {} },
        })),
      }],
    }
  : {});

/** 응답이 글 없이 끝난 사유를 사용자가 읽을 문구로 */
const describeFinish = (reason) => ({
  MAX_TOKENS: '출력 한도에서 끊겼습니다. 작업판의 최대 출력 토큰을 늘리거나 요청을 나눠 보세요.',
  SAFETY: '안전 정책에 걸려 응답이 막혔습니다.',
  RECITATION: '출처 인용 정책에 걸려 응답이 막혔습니다.',
  PROHIBITED_CONTENT: '금지된 내용으로 판정돼 응답이 막혔습니다.',
  BLOCKLIST: '금지어에 걸려 응답이 막혔습니다.',
  SPII: '민감한 개인정보로 판정돼 응답이 막혔습니다.',
  MALFORMED_FUNCTION_CALL: '모델이 도구 호출을 올바른 꼴로 만들지 못했습니다. 다시 시도해 보세요.',
  UNEXPECTED_TOOL_CALL: '모델이 제공되지 않은 도구를 부르려 했습니다. 다시 시도해 보세요.',
  MISSING_THOUGHT_SIGNATURE: '도구 호출 기록의 서명이 빠져 모델이 이어 가지 못했습니다.',
}[reason] || `응답이 비었습니다 (사유: ${reason}).`);

/** generationConfig 에서 답의 꼴을 정하는 설정 — 도구를 주는 호출에서는 뺀다 */
const STRUCTURED_OUTPUT_KEYS = ['responseMimeType', 'responseSchema', 'responseJsonSchema', 'response_mime_type', 'response_schema', 'response_json_schema'];

/**
 * 스트리밍 + 도구 호출. 반환은 openAIChatService.completeStream 과 같다: { content, toolCalls, usage }.
 * toolCalls 의 항목에는 받은 서명(thoughtSignature)이 함께 있다 — 대화에 저장했다가 다음 호출에 돌려보낸다.
 */
const completeStream = async (serverUrl, apiKey, messages, options = {}, onToken) => {
  const resolvedServerUrl = (serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const model = extractValue(options.model);
  if (!model) throw new Error('Gemini Chat: model is required');
  if (!apiKey) throw new Error('Gemini Chat: api key is required');
  // 밖에서 온 글(서버의 오류 문구 · 종료 사유 · 전송 오류)을 실을 때 가릴, 이 호출이 보낸 인증 값
  const secrets = sentSecrets(resolvedServerUrl, apiKey);

  const { systemInstruction, contents } = toGeminiContents(messages);
  if (contents.length === 0) throw new Error('Gemini Chat: messages is empty');
  const wantsTools = Array.isArray(options.tools) && options.tools.length > 0;

  // 작업판별 추가 파라미터는 complete 와 같이 generationConfig 로만 들어간다 (#493) — 도구 정의를 바꿔치지 못한다
  const requestBody = {
    ...(systemInstruction ? { systemInstruction } : {}),
    contents,
    ...toGeminiTools(options.tools),
    generationConfig: { responseModalities: ['TEXT'], ...(options.extraParams || {}) },
  };
  // 답의 꼴을 정하는 설정(JSON 출력 · 스키마)은 도구와 함께 보내지 않는다 — 함께 받지 않는 모델이 있고, 도구를 쓰는 대화의 답은 글이다
  if (wantsTools) for (const key of STRUCTURED_OUTPUT_KEYS) delete requestBody.generationConfig[key];

  let response;
  try {
    response = await axios.post(
      `${resolvedServerUrl}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent`,
      requestBody,
      {
        params: { alt: 'sse' },
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        timeout: options.timeout || 60000,
        responseType: 'stream',
        ...NO_REDIRECT,
      },
    );
  } catch (err) {
    // 스트림 요청이 실패하면 오류 본문도 stream 으로 온다 — 모아서 읽는다
    const apiMessage = await readErrorMessage(err);
    if (apiMessage) throw new Error(`Gemini: ${outsideText(apiMessage, { secrets })}`);
    throw err;
  }

  let content = '';
  let usage = null;
  let finishReason = null;
  let blockReason = null;
  let failure = null;
  const toolCalls = [];
  const ended = await readSSEData(response.data, {
    idleMs: options.streamIdleTimeout || undefined,
    totalMs: options.streamTotalTimeout || undefined,
    idleError: (sec) => `Gemini: ${sec}초 동안 응답이 오지 않아 중단했습니다.`,
    totalError: (min) => `Gemini: 응답이 ${min}분 넘게 이어져 중단했습니다.`,
    // 응답을 받던 중의 전송 오류 — 문구를 그대로 올리지 않는다
    transportError: (err) => new Error(`Gemini: 응답을 받다가 끊겼습니다 (${outsideText(err?.message, { secrets, max: 200 })})`),
    onData: (data) => {
      let json;
      try { json = JSON.parse(data); } catch { return false; }
      // HTTP 는 200 이어도 스트림 안에서 오류가 올 수 있다
      if (json?.error) { failure = json.error.message || '응답 생성에 실패했습니다.'; return true; }
      if (json?.promptFeedback?.blockReason) blockReason = json.promptFeedback.blockReason;
      // usage 는 조각마다 누적값으로 온다 — 마지막 것을 쓴다
      if (json?.usageMetadata) usage = json.usageMetadata;
      const candidate = json?.candidates?.[0];
      if (candidate?.finishReason) finishReason = candidate.finishReason;
      for (const part of candidate?.content?.parts || []) {
        if (!part || typeof part !== 'object') continue;
        if (part.functionCall && part.functionCall.name) {
          // 도구 호출은 조각나지 않고 파트 하나로 온다. 도구를 안 준 호출에서는 모으지 않는다
          if (!wantsTools) continue;
          toolCalls.push({
            id: part.functionCall.id || `${LOCAL_CALL_ID_PREFIX}${Date.now().toString(36)}-${toolCalls.length}`,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args || {}),
            ...(typeof part.thoughtSignature === 'string' && part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {}),
          });
          continue;
        }
        // thought 파트(생각 요약)는 답이 아니다
        if (typeof part.text === 'string' && part.text && !part.thought) {
          content += part.text;
          if (typeof onToken === 'function') onToken(part.text);
        }
      }
      return false;
    },
  });

  if (failure) throw new Error(`Gemini: ${outsideText(failure, { secrets })}`);
  if (blockReason) throw new Error(`Gemini: 요청이 정책에 걸려 막혔습니다 (${outsideText(String(blockReason), { secrets, max: 120 })}).`);
  // 끝 이벤트 없이 연결만 닫혔다 — 마지막 줄까지 왔더라도 받다 만 응답으로 본다 (OpenAI 경로와 같다)
  if (ended === 'close') throw new Error('Gemini: 응답이 중간에 끊겼습니다.');

  // 생각 토큰은 출력으로 과금된다 — 출력에 더한다. 도구 정의에 쓰인 입력은 입력에 더한다
  const normalizedUsage = {
    promptTokens: (usage?.promptTokenCount || 0) + (usage?.toolUsePromptTokenCount || 0),
    completionTokens: (usage?.candidatesTokenCount || 0) + (usage?.thoughtsTokenCount || 0),
    totalTokens: usage?.totalTokenCount || 0,
  };

  // 종료 사유는 마지막 조각에 온다 (실호출). 없이 끝났으면 받다 만 응답이다 — 도구 호출을 실행하거나 잘린 글을 답으로 저장하지 않는다
  if (!finishReason) throw new Error('Gemini: 응답이 중간에 끊겼습니다.');

  // 정상 종료가 아닌 응답의 도구 호출은 실행하지 않는다 — 여러 호출 중 앞의 것만 온전히 왔을 수 있다 (OpenAI 경로와 같다)
  const stopped = finishReason === 'STOP';
  if (!stopped && (toolCalls.length > 0 || !content.trim())) {
    if (!content.trim()) throw new Error(`Gemini: ${describeFinish(outsideText(String(finishReason), { secrets, max: 120 }))}`);
    return { content, toolCalls: [], usage: normalizedUsage };
  }

  return { content, toolCalls, usage: normalizedUsage };
};

module.exports = {
  generateImage,
  complete,
  completeStream,
  toGeminiContents,
  toGeminiTools,
  SKIP_SIGNATURE,
  LOCAL_CALL_ID_PREFIX,
};
