// LLM 툴 콜 재호출 루프 (#769).
//
// 모델을 부르고, 모델이 도구를 부르면 실행해 결과를 `role: 'tool'` 메시지로 붙여 다시 부른다.
// 모델이 도구 없이 답하면 끝난다. provider 에 묶이지 않는다 — 호출은 `callModel` 이 하고,
// 메시지는 내부 형식(openAIChatService 머리말 참고)을 쓴다.
//
// 도구 실행은 `handlers[name](args, call)` 이 한다. 요청자 권한 경계는 핸들러를 만드는 쪽 책임이다
// (핸들러를 요청자에 묶어 만들어 넘긴다) — 이 루프는 누가 부르는지 모른다.
//
// 도구 쪽 실패는 전부 throw 하지 않고 도구 결과로 모델에게 돌려준다. 모델이 인자를 고쳐 다시
// 부를 수 있고, 대화가 중간에 끊기지 않는다. 모델 호출 자체의 실패(`callModel` throw)만 밖으로 나간다.

const { errorMessage, val } = require('../utils/logError');

const DEFAULT_MAX_ROUNDS = 8;
// 도구 결과 하나의 글자 수 상한 — 목록형 도구가 컨텍스트를 다 채우지 못하게 한다
const DEFAULT_MAX_RESULT_CHARS = 20_000;
/** 한 응답에서 실행하는 도구 호출 수 · 호출 하나의 인자 길이 (#1340) — 라운드 상한만으로는 한 라운드의 양을 못 막는다 */
const DEFAULT_MAX_CALLS_PER_ROUND = 8;
const DEFAULT_MAX_ARGUMENT_CHARS = 20_000;

const LIMIT_NOTICE = Object.freeze({
  role: 'user',
  content: '[시스템 안내] 이번 차례에 쓸 수 있는 도구 호출 횟수를 다 썼습니다. 더는 도구를 부를 수 없습니다. '
    + '도구 호출 문법을 적지 말고, 지금까지 받은 결과만으로 사용자에게 답하세요. 끝내지 못한 일이 있으면 무엇이 남았는지 말하세요.',
});

const addUsage = (a, b) => ({
  promptTokens: (a.promptTokens || 0) + (b?.promptTokens || 0),
  completionTokens: (a.completionTokens || 0) + (b?.completionTokens || 0),
  totalTokens: (a.totalTokens || 0) + (b?.totalTokens || 0),
  // 입력 가운데 캐시에서 읽은 것 (할인 대상) — 알려 주는 서버의 것만 싣는다
  ...((a.cachedTokens || 0) + (b?.cachedTokens || 0) > 0 ? { cachedTokens: (a.cachedTokens || 0) + (b?.cachedTokens || 0) } : {}),
});

// 도구 결과를 모델에게 줄 문자열로. 문자열은 그대로, 나머지는 JSON.
const serializeResult = (value, maxChars) => {
  let text;
  if (typeof value === 'string') text = value;
  else {
    try { text = JSON.stringify(value === undefined ? null : value); } catch (_) { text = String(value); }
  }
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n…(결과가 길어 ${text.length}자 중 ${maxChars}자만 실었습니다)`,
    truncated: true,
  };
};

const errorResult = (message) => JSON.stringify({ error: message });

/**
 * 핸들러가 던진 오류의 도구 결과 (#1480). 고칠 수 있는 실패(검증 · 권한 · 없는 판)는 핸들러가 값으로 돌려준다 — 던진 오류는
 * 예상하지 못한 것(조회 실패 등)이다. 도구 결과는 대화에 저장되고 다음 호출에 다시 실리므로 오류의 글은 싣지 않는다 (로그에만).
 * 던진 시점은 알 수 없다 — 생성 작업이 대기열에 들어간 뒤일 수도 있다. 그래서 다시 해 보라고 권하지 않는다 (같은 작업이 두 번 들어간다)
 */
const HANDLER_ERROR_TEXT = '도구를 실행하는 중에 서버 오류가 났습니다. 이 요청은 일부 처리됐을 수 있습니다 (생성이면 작업이 이미 등록됐을 수 있습니다). 인자나 작업판을 바꿔서라도 같은 요청을 다시 보내지 말고, 사용자에게 오류가 났고 결과가 작업 패널에 나타날 수도 있다고 알리세요.';

/**
 * 도구 호출 하나를 실행해 도구 결과 문자열과 판정을 돌려준다. throw 하지 않는다.
 * outcome: 'ok' | 'unknown_tool' | 'bad_arguments' | 'handler_error'
 */
async function runToolCall(call, handlers, maxResultChars, log = console.log) {
  const handler = Object.prototype.hasOwnProperty.call(handlers, call.name) ? handlers[call.name] : null;
  if (typeof handler !== 'function') {
    return {
      outcome: 'unknown_tool',
      content: errorResult(`없는 도구입니다: ${call.name}. 쓸 수 있는 도구: ${Object.keys(handlers).join(', ') || '(없음)'}`),
    };
  }
  let args;
  try {
    args = call.arguments && call.arguments.trim() ? JSON.parse(call.arguments) : {};
  } catch (e) {
    return { outcome: 'bad_arguments', content: errorResult(`도구 인자가 올바른 JSON 이 아닙니다: ${e.message}`) };
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { outcome: 'bad_arguments', content: errorResult('도구 인자는 JSON 객체여야 합니다.') };
  }
  try {
    const value = await handler(args, call);
    const { text, truncated } = serializeResult(value, maxResultChars);
    return { outcome: 'ok', content: text, truncated, args };
  } catch (e) {
    log(`[llmToolLoop] tool=${val(call.name)} handler_error: ${errorMessage(e)}`);
    return { outcome: 'handler_error', content: errorResult(HANDLER_ERROR_TEXT), args };
  }
}

/**
 * @param {Object} opts
 * @param {Array} opts.messages 지금까지의 대화 (내부 형식). 바꾸지 않는다
 * @param {Array} opts.tools 도구 정의 [{ name, description, parameters }]
 * @param {Object} opts.handlers 도구 이름 → async (args, call) => 결과
 * @param {Function} opts.callModel async (messages, tools) => { content, toolCalls, usage }
 * @param {number} [opts.maxRounds] 도구를 실행하는 라운드 상한. 넘으면 도구 없이 한 번 더 불러 답을 받는다
 * @param {Function} [opts.onToolCall] (call) => void — 실행 직전
 * @param {Function} [opts.onToolResult] (call, { outcome, content }) => void — 실행 직후
 * @param {Function} [opts.onRound] async (messagesOfRound) => void — 라운드의 assistant + tool 메시지가 다 모인 뒤. 저장용
 * @param {Function} [opts.log] 한 줄 로그 (기본 console.log)
 * @returns {Promise<{ content, newMessages, usage, usages, rounds, toolCalls, limitReached }>}
 *   usages — 모델 호출마다의 사용량 (usage 는 그 합)
 *   newMessages — 이번 루프에서 생긴 assistant·tool 메시지 (저장용, 순서대로)
 */
async function runToolLoop({
  messages,
  tools = [],
  handlers = {},
  callModel,
  maxRounds = DEFAULT_MAX_ROUNDS,
  maxResultChars = DEFAULT_MAX_RESULT_CHARS,
  maxCallsPerRound = DEFAULT_MAX_CALLS_PER_ROUND,
  maxArgumentChars = DEFAULT_MAX_ARGUMENT_CHARS,
  onToolCall,
  onToolResult,
  onRound,
  log = console.log,
}) {
  if (typeof callModel !== 'function') throw new Error('runToolLoop: callModel is required');

  const working = [...(messages || [])];
  const newMessages = [];
  let usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  // 모델 호출마다의 사용량 — 요청 크기에 따라 단가가 달라지는 요금표는 합계가 아니라 호출별로 계산해야 한다
  const usages = [];
  let rounds = 0;
  let toolCallCount = 0;
  let limitReached = false;
  const outcomes = { ok: 0, unknown_tool: 0, bad_arguments: 0, handler_error: 0 };

  try {
  for (;;) {
    // 상한에 닿으면 도구를 빼고 부른다 — 모델이 지금까지의 결과로 답을 마무리하게 한다.
    // 도구만 빼면 모델은 빠진 줄 모르고 도구 호출 문법을 글로 적어 낸다 (실호출에서 확인) — 알려 준다.
    // 안내는 이 호출에만 붙이고 대화 기록(newMessages)에는 남기지 않는다. 대화 중간의 system 을
    // 거부하는 채팅 템플릿이 있어 user 로 보낸다.
    const offered = limitReached ? [] : tools;
    const reply = await callModel(limitReached ? [...working, LIMIT_NOTICE] : working, offered);
    usage = addUsage(usage, reply?.usage);
    usages.push(addUsage({}, reply?.usage));
    const asked = limitReached ? [] : (Array.isArray(reply?.toolCalls) ? reply.toolCalls : []);
    // 넘치는 호출은 받지 않은 것으로 친다 (저장도 하지 않으므로 호출·결과 짝은 맞는다). 지나치게 긴 인자는 비워 두고
    // 인자 오류로 답한다 — 인자는 대화에 그대로 저장되기 때문이다
    const calls = asked.slice(0, maxCallsPerRound).map((c) => (
      typeof c.arguments === 'string' && c.arguments.length > maxArgumentChars ? { ...c, arguments: '{}', oversized: c.arguments.length } : c
    ));
    if (asked.length > calls.length) log(`[llmToolLoop] 한 응답의 도구 호출 ${val(asked.length)}개 중 ${val(calls.length)}개만 받는다 (상한 ${val(maxCallsPerRound)})`);

    const assistant = { role: 'assistant', content: reply?.content || '' };
    // 모델이 이 답 앞에 한 생각 (Gemini) — 받은 그대로 메시지에 실어, 저장되고 다음 호출에 돌려보내지게 한다
    if (Array.isArray(reply?.thoughts) && reply.thoughts.length > 0) assistant.thoughts = reply.thoughts;
    if (calls.length > 0) assistant.toolCalls = calls.map(({ oversized, ...c }) => c);
    working.push(assistant);
    newMessages.push(assistant);

    if (calls.length === 0) {
      // 0건이어도 남긴다 — "도구를 안 불렀다"와 "루프가 안 돌았다"가 로그에서 갈려야 한다
      log(`[llmToolLoop] done rounds=${val(rounds)} toolCalls=${val(toolCallCount)} ok=${val(outcomes.ok)} unknownTool=${val(outcomes.unknown_tool)} badArguments=${val(outcomes.bad_arguments)} handlerError=${val(outcomes.handler_error)} limitReached=${val(limitReached)}`);
      return { content: assistant.content, thoughts: assistant.thoughts, newMessages, usage, usages, rounds, toolCalls: toolCallCount, limitReached };
    }

    rounds += 1;
    for (const call of calls) {
      toolCallCount += 1;
      if (typeof onToolCall === 'function') onToolCall(call);
      const result = call.oversized
        ? { outcome: 'bad_arguments', content: errorResult(`도구 인자가 너무 깁니다 (${call.oversized}자, 상한 ${maxArgumentChars}자).`) }
        : await runToolCall(call, handlers, maxResultChars, log);
      outcomes[result.outcome] += 1;
      log(`[llmToolLoop] round=${val(rounds)} tool=${val(call.name)} outcome=${val(result.outcome)} resultChars=${val(result.content.length)}${val(result.truncated ? ' truncated=true' : '')}`);
      const toolMessage = { role: 'tool', toolCallId: call.id, name: call.name, content: result.content };
      working.push(toolMessage);
      newMessages.push(toolMessage);
      if (typeof onToolResult === 'function') onToolResult(call, { outcome: result.outcome, content: result.content });
    }

    // 한 라운드 = assistant(toolCalls) + 그 호출 전부의 tool 결과. 이 묶음 단위로 저장하면 다음 모델 호출이
    // 실패해도 대화 기록에 짝이 맞는 메시지만 남는다 (#1284). await 한다 — 저장이 끝난 뒤 다음 호출로 간다.
    if (typeof onRound === 'function') await onRound(newMessages.slice(-(calls.length + 1)));

    if (rounds >= maxRounds) {
      limitReached = true;
      log(`[llmToolLoop] 라운드 상한 도달 maxRounds=${val(maxRounds)} — 도구 없이 마무리 호출`);
    }
  }
  } catch (e) {
    // 중간에 실패해도 그때까지 끝난 모델 호출의 사용량은 호출자가 기록할 수 있게 실어 보낸다 — 이미 쓴 토큰이다
    if (e && typeof e === 'object') { e.usage = usage; e.usages = usages; }
    throw e;
  }
}

module.exports = { runToolLoop, runToolCall, DEFAULT_MAX_ROUNDS, DEFAULT_MAX_RESULT_CHARS, DEFAULT_MAX_CALLS_PER_ROUND, DEFAULT_MAX_ARGUMENT_CHARS, LIMIT_NOTICE, HANDLER_ERROR_TEXT };
