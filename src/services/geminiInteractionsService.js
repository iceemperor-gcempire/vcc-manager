// Gemini Interactions API — 채팅의 스트리밍 + 도구 호출 (#1406).
//
// 내부 형식(openAIChatService 머리말)을 Interactions API 의 "단계" 목록으로 옮기고, 스트림 응답을 내부 형식으로 읽는다.
// 기록은 우리가 든다: 매 호출에 대화 기록 전체를 단계로 다시 만들어 보낸다 (`store: false` — 서버에 남기지 않는다).
//
// 아래 규칙은 공식 문서와 실호출(2026-12-02, gemini-3.1-flash-lite · gemini-4-hydrogen)로 확인한 것이다. 근거는 #1406.
// - 모델의 생각은 답과 별개의 단계(`thought`, 암호화된 `signature`)로 온다. 받은 그대로 다음 요청에 돌려보낸다 —
//   빼면 추론 맥락이 끊기고(모델이 생각을 다시 한다) 캐시의 접두사 일치가 그 자리에서 끊긴다
// - 서명이 깨졌으면 400 "Corrupted thought signature" — 생각 단계를 빼고 한 번 다시 보낸다 (빼고 보내도 받는다)
// - 도구 호출 단계는 저장된 호출 목록에서 다시 만든다. 도구 루프가 호출 수를 자르고 긴 인자를 비우므로, 받은 단계를
//   그대로 돌려보내면 결과 없는 호출이 생긴다 (인자를 바꿔 보내도 받는다)
// - 도구 호출은 스트림이 `interaction.completed` · `requires_action` 으로 끝난 뒤에만 돌려준다
// - `generation_config` 의 모르는 칸은 400 이다 — 작업판의 추가 설정은 아는 칸만 옮긴다
// - 일시 오류 `malformed_response` 는 다시 보내라는 뜻이다 — 아무것도 흘려보내기 전이면 한 번 다시 보낸다

const axios = require('axios');
require('../utils/outboundGuard');
const { readSSEData } = require('../utils/sseStream');
const { NO_REDIRECT, outsideText, sentSecrets } = require('../utils/outsideText');
const { val } = require('../utils/logError');

const DEFAULT_SERVER_URL = 'https://generativelanguage.googleapis.com';
const INTERACTIONS_PATH = '/v1beta/interactions';
/** 오류 본문을 읽는 상한 — 크기와 시간. 오류를 알리려다 호출이 멎지 않게 */
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const ERROR_BODY_TIMEOUT_MS = 5000;
/** 돌려줄 생각 단계 하나의 크기 상한 (JSON 글자 수) — 이상하게 큰 값 하나가 대화 문서의 저장을 막지 않게 하는 안전판이다.
 *  실호출에서 본 서명은 수백~수천 자라 평소에는 걸리지 않는다. 쌓이는 양은 여기서 다루지 않는다 (대화 압축의 일이다) */
const MAX_THOUGHT_STEP_CHARS = 1024 * 1024;

const extractValue = (input) => (input && typeof input === 'object' && input.value !== undefined ? input.value : input);

const parseArgs = (text) => {
  try {
    const v = JSON.parse(text || '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (_) { return {}; }
};

/** 저장해 둔 생각 단계가 돌려보낼 수 있는 꼴인가 — 서명이 있는 thought 단계만 */
const isThoughtStep = (s) => !!s && typeof s === 'object' && s.type === 'thought' && typeof s.signature === 'string' && s.signature.length > 0;

/**
 * 내부 형식 메시지 → { systemInstruction, steps }.
 * - system 메시지는 system_instruction 으로 뺀다 (요청마다 다시 보낸다 — 서버가 기억하지 않는다)
 * - assistant 메시지: 저장해 둔 생각 단계(thoughts) → 글(model_output) → 도구 호출(function_call) 순서로 낸다.
 *   모델이 그 순서로 준다 (생각이 글과 호출 사이에 끼어 온 경우에는 자리가 달라질 수 있다 — 받기는 한다)
 * - 내용이 없는 단계는 보내지 않는다
 * @param {Array} messages
 * @param {Object} [opts]
 * @param {boolean} [opts.withThoughts=true] false 면 생각 단계를 뺀다 (깨진 서명으로 거절된 뒤의 재시도)
 */
function toInteractionSteps(messages, { withThoughts = true } = {}) {
  const system = [];
  const steps = [];
  const callNames = new Map(); // 호출 id → 도구 이름 (tool 메시지에 이름이 빠졌을 때)
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    if (m.role === 'system') {
      if (m.content) system.push(m.content);
      continue;
    }
    if (m.role === 'tool') {
      steps.push({
        type: 'function_result',
        name: m.name || callNames.get(m.toolCallId) || 'unknown',
        call_id: String(m.toolCallId || ''),
        result: [{ type: 'text', text: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '') }],
      });
      continue;
    }
    if (m.role === 'assistant') {
      if (withThoughts) for (const t of Array.isArray(m.thoughts) ? m.thoughts : []) if (isThoughtStep(t)) steps.push(t);
      if (m.content) steps.push({ type: 'model_output', content: [{ type: 'text', text: m.content }] });
      for (const c of Array.isArray(m.toolCalls) ? m.toolCalls : []) {
        callNames.set(c.id, c.name);
        steps.push({ type: 'function_call', id: String(c.id), name: c.name, arguments: parseArgs(c.arguments) });
      }
      continue;
    }
    const content = [
      ...(m.content ? [{ type: 'text', text: m.content }] : []),
      ...(Array.isArray(m.images) ? m.images.map((img) => ({ type: 'image', data: img.base64, mime_type: img.mimeType || 'image/jpeg' })) : []),
    ];
    if (content.length > 0) steps.push({ type: 'user_input', content });
  }
  return { systemInstruction: system.length > 0 ? system.join('\n\n') : null, steps };
}

/** 도구 정의 → tools. Interactions 의 도구는 감싸지 않은 평평한 꼴이다 */
const toInteractionTools = (tools) => (Array.isArray(tools) ? tools : []).map((t) => ({
  type: 'function',
  name: t.name,
  description: t.description || '',
  parameters: t.parameters || { type: 'object', properties: {} },
}));

/**
 * 작업판의 추가 설정(llmExtraParams) → generation_config. 아는 칸만 옮긴다 — 모르는 칸이 하나라도 있으면 요청이 400 으로 거절된다.
 * 작업판은 generateContent 의 이름(camelCase)으로 적혀 있을 수 있다. 버린 칸은 dropped 로 돌려준다 (호출자가 로그에 남긴다)
 */
const GENERATION_CONFIG_KEYS = {
  temperature: 'temperature',
  topP: 'top_p', top_p: 'top_p',
  topK: 'top_k', top_k: 'top_k',
  maxOutputTokens: 'max_output_tokens', max_output_tokens: 'max_output_tokens',
  stopSequences: 'stop_sequences', stop_sequences: 'stop_sequences',
  seed: 'seed',
  thinking_level: 'thinking_level',
  thinking_summaries: 'thinking_summaries',
};
function toGenerationConfig(extraParams) {
  const config = {};
  const dropped = [];
  for (const [key, value] of Object.entries(extraParams && typeof extraParams === 'object' ? extraParams : {})) {
    if (value === undefined || value === null) continue;
    if (key === 'thinkingConfig' && value && typeof value === 'object') {
      // generateContent 의 thinkingConfig.thinkingLevel ("HIGH" 등) → thinking_level ("high")
      if (typeof value.thinkingLevel === 'string') config.thinking_level = value.thinkingLevel.toLowerCase();
      else dropped.push(key);
      continue;
    }
    const mapped = GENERATION_CONFIG_KEYS[key];
    if (mapped) config[mapped] = value; else dropped.push(key);
  }
  return { config, dropped };
}

/**
 * 응답이 글 없이 끝난 상태를 사용자가 읽을 문구로. 모르는 상태 값은 밖에서 온 글이다 — 여기서 자르지 않는다: 자른 조각은
 * 보낸 인증 값과 맞지 않아 가려지지 않는다. 가리기와 길이 제한은 geminiError 의 공용 가리기가 한다 (가린 뒤에 자른다)
 */
const describeStatus = (status) => ({
  incomplete: '출력 한도에서 끊겼습니다. 작업판의 최대 출력 토큰을 늘리거나 요청을 나눠 보세요.',
  failed: '응답 생성에 실패했습니다.',
  cancelled: '응답 생성이 취소됐습니다.',
}[status] || `응답이 정상으로 끝나지 않았습니다 (상태: ${String(status)}).`);

/** 다시 보내면 되는 오류인가 — 서버가 그렇게 말한 것만 */
const isTransient = (err) => err && err.geminiCode === 'malformed_response';
/** 저장해 둔 서명이 깨져 거절된 것인가 */
const isCorruptedSignature = (err) => err && /corrupted thought signature/i.test(String(err.geminiMessage || ''));

/**
 * 오류에 Gemini 의 코드와 문구를 달아 던진다. 서버가 준 문구는 밖에서 온 글이다 — 공용 가리기(길이 · 한 줄 · 이 호출이 보낸
 * 인증 값)를 지나 싣는다. 문구는 로그 · 대화 기록 · 화면으로 간다
 * @param {string[]} secrets 이 호출이 보낸 인증 값 (sentSecrets)
 */
function geminiError(message, code, secrets, { emitted = false } = {}) {
  const safe = outsideText(message || '응답 생성에 실패했습니다.', { secrets });
  const err = new Error(`Gemini: ${safe}`);
  err.geminiCode = code || null;
  err.geminiMessage = safe;
  err.emitted = emitted;
  return err;
}

/** 한 번의 요청 — 스트림을 읽어 { content, toolCalls, thoughts, usage } 로 */
async function requestOnce({ url, apiKey, secrets, body, wantsTools, options, onToken }) {
  let response;
  try {
    response = await axios.post(url, body, {
      params: { alt: 'sse' },
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      timeout: options.timeout || 60000,
      responseType: 'stream',
      // 다른 곳으로 넘기는 응답을 따라가지 않는다 — 키 헤더가 넘겨받은 곳으로 함께 간다
      ...NO_REDIRECT,
    });
  } catch (err) {
    // 스트림 요청이 실패하면 오류 본문도 stream 으로 온다 — 모아서 읽는다
    const parsed = await readErrorBody(err);
    if (parsed) throw geminiError(parsed.message, parsed.code, secrets);
    throw err;
  }

  const steps = []; // index → 받는 중인 단계
  let emitted = false;
  let failure = null;
  let completed = null; // interaction.completed 의 interaction ({ status, usage })
  const ended = await readSSEData(response.data, {
    idleMs: options.streamIdleTimeout || undefined,
    totalMs: options.streamTotalTimeout || undefined,
    idleError: (sec) => `Gemini: ${sec}초 동안 응답이 오지 않아 중단했습니다.`,
    totalError: (min) => `Gemini: 응답이 ${min}분 넘게 이어져 중단했습니다.`,
    // 응답을 받던 중의 전송 오류 — 문구를 그대로 올리지 않는다
    transportError: (err) => new Error(`Gemini: 응답을 받다가 끊겼습니다 (${outsideText(err?.message, { secrets, max: 200 })})`),
    onData: (data) => {
      if (data === '[DONE]') return true;
      let json;
      try { json = JSON.parse(data); } catch { return false; }
      if (!json || typeof json !== 'object') return false;
      // HTTP 는 200 이어도 스트림 안에서 오류가 올 수 있다
      if (json.event_type === 'error' || json.error) {
        failure = { message: json.error?.message, code: json.error?.code };
        return true;
      }
      const i = Number.isInteger(json.index) ? json.index : null;
      if (json.event_type === 'step.start' && i !== null && json.step && typeof json.step === 'object') {
        steps[i] = { ...json.step, text: '', args: '' };
      } else if (json.event_type === 'step.stop' && i !== null && steps[i]) {
        steps[i].stopped = true;
      } else if (json.event_type === 'step.delta' && i !== null && steps[i] && json.delta && typeof json.delta === 'object') {
        const step = steps[i];
        const d = json.delta;
        if (d.type === 'text' && typeof d.text === 'string' && d.text && step.type === 'model_output') {
          step.text += d.text;
          emitted = true;
          if (typeof onToken === 'function') onToken(d.text);
        } else if (d.type === 'thought_signature' && typeof d.signature === 'string') {
          step.signature = d.signature;
        } else if (d.type === 'arguments_delta' && typeof d.arguments === 'string') {
          step.args += d.arguments;
        }
        // 그 밖의 델타(생각 요약 · 내장 도구 등)는 쓰지 않는다 — 모르는 것은 건너뛴다
      } else if (json.event_type === 'interaction.completed' && json.interaction && typeof json.interaction === 'object') {
        completed = json.interaction;
        // 완료 이벤트가 마지막이다 — 그 뒤의 끝 표시나 연결이 닫히기를 기다리지 않는다 (연결을 열어 둔 채 멎는 경우)
        return true;
      }
      return false;
    },
  });

  if (failure) throw geminiError(failure.message, failure.code, secrets, { emitted });
  // 완료 이벤트 없이 끝났다 (연결이 닫혔거나 스트림이 잘렸다) — 받다 만 응답이다. 도구 호출을 실행하거나 잘린 글을 답으로 저장하지 않는다
  if (!completed || ended === 'close') throw geminiError('응답이 중간에 끊겼습니다.', null, secrets, { emitted });

  const received = steps.filter(Boolean);
  const content = received.filter((s) => s.type === 'model_output').map((s) => s.text).join('');
  // 생각 단계는 받은 그대로 둔다 (우리가 덧붙인 text · args 만 뗀다) — 다음 요청에 그대로 돌려보낸다
  const thoughts = received.filter((s) => s.type === 'thought' && typeof s.signature === 'string' && s.signature)
    .map(({ text, args, stopped, ...step }) => step)
    .filter((step) => JSON.stringify(step).length <= MAX_THOUGHT_STEP_CHARS);
  const calls = received.filter((s) => s.type === 'function_call' && s.name)
    .map((s, n) => ({
      id: String(s.id || `gemini-call-${Date.now().toString(36)}-${n}`),
      name: s.name,
      // 인자는 조각으로 온다. 조각이 없으면 시작 이벤트에 실려 온 것을 쓴다
      arguments: s.args || JSON.stringify(s.arguments && typeof s.arguments === 'object' ? s.arguments : {}),
    }));

  const u = completed.usage || {};
  const usage = {
    // 도구 정의 등에 쓰인 입력은 입력에, 생각 토큰은 출력에 더한다 (출력 단가로 과금된다)
    promptTokens: (u.total_input_tokens || 0) + (u.total_tool_use_tokens || 0),
    completionTokens: (u.total_output_tokens || 0) + (u.total_thought_tokens || 0),
    totalTokens: u.total_tokens || 0,
    // 입력 가운데 캐시에서 읽은 것 (할인 대상) — promptTokens 에 포함돼 있다
    cachedTokens: u.total_cached_tokens || 0,
  };

  const status = completed.status;
  // 도구 호출은 서버가 "도구 결과를 기다린다"로 끝냈을 때만 믿는다
  if (status === 'requires_action') {
    // 끝 이벤트(step.stop)를 못 받은 도구 호출이 있으면 받다 만 것이다 — 인자가 덜 왔을 수 있다. 실행하지 않는다
    if (received.some((s) => s.type === 'function_call' && !s.stopped)) throw geminiError('응답이 중간에 끊겼습니다.', null, secrets, { emitted });
    return { content, toolCalls: wantsTools ? calls : [], thoughts, usage };
  }
  if (status === 'completed') return { content, toolCalls: [], thoughts, usage };
  // 출력 한도에서 끊긴 응답 — 도구 호출은 버리고, 글이 있으면 글만 돌려준다 (OpenAI 경로와 같다)
  if (status === 'incomplete' && content.trim()) return { content, toolCalls: [], thoughts, usage };
  // 그 밖의 종료(실패 · 취소 · 모르는 상태)는 글이 일부 왔어도 답으로 치지 않는다
  throw geminiError(describeStatus(status), status, secrets, { emitted });
}

/** 스트림 요청의 오류 본문 → { message, code }. 못 읽으면 null */
async function readErrorBody(err) {
  const data = err?.response?.data;
  if (data && typeof data.on !== 'function' && typeof data[Symbol.asyncIterator] !== 'function') {
    const e = (Array.isArray(data) ? data[0] : data)?.error;
    return e ? { message: e.message, code: e.code || (/malformed response/i.test(String(e.message || '')) ? 'malformed_response' : null) } : null;
  }
  if (!data) return null;
  // 기한이 지나면 스트림을 닫는다 — 읽기 루프가 끝나고, 못 읽은 것으로 돌아간다 (호출자는 원래 오류를 던진다)
  const timer = setTimeout(() => { if (typeof data.destroy === 'function') data.destroy(); }, ERROR_BODY_TIMEOUT_MS);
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
    const e = (Array.isArray(body) ? body[0] : body)?.error;
    if (!e) return null;
    const message = typeof e === 'string' ? e : e.message;
    // 코드를 안 주는 중계 서버도 있다 — 그때는 문구로 가른다
    const code = (typeof e === 'object' && e.code) || (/malformed response/i.test(String(message || '')) ? 'malformed_response' : null);
    return { message, code };
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 스트리밍 + 도구 호출. 반환은 openAIChatService.completeStream 과 같다: { content, toolCalls, usage }.
 * 그리고 thoughts — 이 응답에 온 생각 단계. 호출자가 assistant 메시지와 함께 저장했다가 다음 호출의 메시지에 그대로 싣는다.
 */
const completeStream = async (serverUrl, apiKey, messages, options = {}, onToken) => {
  const resolvedServerUrl = (serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const model = extractValue(options.model);
  if (!model) throw new Error('Gemini Chat: model is required');
  if (!apiKey) throw new Error('Gemini Chat: api key is required');
  if (toInteractionSteps(messages).steps.length === 0) throw new Error('Gemini Chat: messages is empty');
  // 밖에서 온 글(서버의 오류 문구 · 전송 오류)을 실을 때 가릴, 이 호출이 보낸 인증 값
  const secrets = sentSecrets(resolvedServerUrl, apiKey);

  const { log = console.log } = options; // 로그 함수를 받는 자리 — 받지 않으면 console.log (scripts/log-call-rule 이 허용하는 꼴)
  const tools = toInteractionTools(options.tools);
  const wantsTools = tools.length > 0;
  const { config, dropped } = toGenerationConfig(options.extraParams);
  if (dropped.length > 0) log(`[gemini] generation_config 로 옮기지 못한 작업판 설정을 뺐다: ${val(dropped.slice(0, 10).join(', '))}`);

  const build = (withThoughts) => {
    const { systemInstruction, steps } = toInteractionSteps(messages, { withThoughts });
    return {
      model,
      // 기록은 우리가 든다 — 서버에 대화를 남기지 않는다
      store: false,
      // 본문의 stream 이 있어야 이벤트 스트림으로 온다 (주소의 alt=sse 만으로는 JSON 한 덩어리가 온다 — 실호출에서 확인)
      stream: true,
      input: steps,
      ...(systemInstruction ? { system_instruction: systemInstruction } : {}),
      ...(wantsTools ? { tools } : {}),
      ...(Object.keys(config).length > 0 ? { generation_config: config } : {}),
    };
  };
  const url = `${resolvedServerUrl}${INTERACTIONS_PATH}`;
  // 다시 보내는 요청도 처음 받은 시간 안에서 한다 — 호출하는 쪽(채팅의 턴)이 준 남은 시간을 재시도마다 새로 쓰지 않는다
  const startedAt = Date.now();
  const once = (withThoughts) => {
    let callOptions = options;
    if (options.streamTotalTimeout) {
      const remaining = options.streamTotalTimeout - (Date.now() - startedAt);
      if (remaining <= 0) throw new Error(`Gemini: 응답이 ${Math.max(1, Math.round(options.streamTotalTimeout / 60000))}분 넘게 이어져 중단했습니다.`);
      callOptions = { ...options, streamTotalTimeout: remaining, timeout: Math.min(options.timeout || 60000, remaining) };
    }
    return requestOnce({ url, apiKey, secrets, body: build(withThoughts), wantsTools, options: callOptions, onToken });
  };

  let withThoughts = true;
  let retriedTransient = false;
  for (;;) {
    try {
      return await once(withThoughts);
    } catch (err) {
      // 흘려보낸 글이 있으면 다시 보내지 않는다 — 화면에 같은 글이 두 번 나온다
      if (err && err.emitted) throw err;
      if (withThoughts && isCorruptedSignature(err)) {
        log('[gemini] 저장된 생각 단계의 서명이 거절됐다 — 생각 단계를 빼고 다시 보낸다');
        withThoughts = false;
        continue;
      }
      if (!retriedTransient && isTransient(err)) {
        log('[gemini] 일시 오류(malformed_response) — 한 번 다시 보낸다');
        retriedTransient = true;
        continue;
      }
      throw err;
    }
  }
};

module.exports = { completeStream, toInteractionSteps, toInteractionTools, toGenerationConfig };
