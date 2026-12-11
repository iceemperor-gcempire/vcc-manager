// Provider 별 토큰 단가표 + 비용 산출 (#364).
// admin billing API 없이도 자체 측정 가능한 비용 추정.
// 단가는 \$/1M tokens 단위. 갱신 시 PRICING_VERSION 도 함께 올려야 과거 저장된
// 추정치가 \"어느 시점의 단가로 계산됐는지\" 추적 가능.

// 가격표는 2026-11-30 기준 (텍스트 모델 단가를 현행 모델로 갱신, #1395). 출처: https://developers.openai.com/api/docs/pricing
const PRICING_VERSION = '2026-11-30';

// 단위: USD per 1,000,000 tokens
const OPENAI_IMAGE_PRICING = {
  // gpt-image-1: 공식 페이지에서 제거됨. legacy 추정값 유지 (deprecated)
  'gpt-image-1': {
    input_text: 5,
    input_image: 10,
    output: 40,
  },
  'gpt-image-1-mini': {
    input_text: 2,
    input_image: 2.5,
    input_image_cached: 0.25,
    output: 8,
  },
  'gpt-image-1.5': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 32,
  },
  'gpt-image-2': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 30,
  },
  // GPT-Image-2.5 (2026-09-08). flare·sunburst 단가 동일 — 차이는 지연/정밀도이지 가격이 아니다.
  'gpt-image-2.5-flare': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 30,
  },
  'gpt-image-2.5-sunburst': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 30,
  },
  // GPT-Image-2.6 (2026-10-28, #1132). 모델 페이지 단가가 2.5 와 같다.
  // SVG 출력의 작성 모델 토큰(svg_usage)은 여기 단가로 계산되지 않는다 — 호출부가 추정을 내지 않는다
  'gpt-image-2.6-flare': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 30,
  },
  'gpt-image-2.6-sunburst': {
    input_text: 5,
    input_image: 8,
    input_image_cached: 2,
    output: 30,
  },
};

// 스냅샷 id(`-2026-09-08` 접미)를 별칭으로 되돌린다 (#943).
// 단가표는 별칭 기준이라 스냅샷을 그대로 조회하면 null 이 나와 비용이 조용히 0 이 된다.
const stripSnapshot = (model) => String(model || '').replace(/-\d{4}-\d{2}-\d{2}$/, '');

const PER_TOKEN = 1 / 1_000_000;

/**
 * OpenAI 이미지 생성 응답의 usage 로부터 비용 (USD) 추정 (#364).
 * @param {string} model — 모델 id (예: 'gpt-image-1.5')
 * @param {Object} usage — OpenAI 응답의 usage 객체
 *   { input_tokens, input_tokens_details: { text_tokens, image_tokens }, output_tokens, total_tokens }
 * @returns {{ amount: number, currency: string, pricingVersion: string, breakdown: object } | null}
 *   매핑된 단가가 없으면 null.
 */
function computeOpenAIImageCost(model, usage) {
  if (!usage || typeof usage !== 'object') return null;
  const rates = OPENAI_IMAGE_PRICING[model] || OPENAI_IMAGE_PRICING[stripSnapshot(model)];
  if (!rates) return null;

  const inputText = Number(usage.input_tokens_details?.text_tokens) || 0;
  const inputImage = Number(usage.input_tokens_details?.image_tokens) || 0;
  const output = Number(usage.output_tokens) || 0;

  const costText = inputText * rates.input_text * PER_TOKEN;
  const costImage = inputImage * rates.input_image * PER_TOKEN;
  const costOutput = output * rates.output * PER_TOKEN;
  const amount = +(costText + costImage + costOutput).toFixed(6);

  return {
    amount,
    currency: 'USD',
    pricingVersion: PRICING_VERSION,
    breakdown: {
      inputText: +costText.toFixed(6),
      inputImage: +costImage.toFixed(6),
      output: +costOutput.toFixed(6),
    },
  };
}

// Gemini 이미지 생성 모델 단가 (2026-05).
// 출처: https://ai.google.dev/gemini-api/docs/pricing
// 단위: USD per 1M tokens. output 은 per-image 가격을 모델별 평균 토큰량으로
// 환산한 추정. \"candidatesTokenCount\" 가 실제 출력 토큰량이므로 그대로 곱하면 \$/image 와 거의 일치.
// imagen-* 는 per-image 정액 — 토큰 기반 추정 대상 아님 (별도 처리 필요, Phase 2 외).
const GEMINI_IMAGE_PRICING = {
  'gemini-2.5-flash-image': {
    input_text: 0.30,
    input_image: 0.30,
    output: 30,
  },
  'gemini-2.5-flash-image-preview': {
    input_text: 0.30,
    input_image: 0.30,
    output: 30,
  },
  'gemini-3-pro-image-preview': {
    input_text: 2.00,
    input_image: 2.00,
    output: 120,
  },
  'gemini-3.1-flash-image-preview': {
    input_text: 0.50,
    input_image: 0.50,
    output: 40,
  },
};

/**
 * Gemini 이미지 생성 응답 usageMetadata → 비용 추정 (#367).
 * @param {string} model — 모델 id (예: 'gemini-3-pro-image-preview')
 * @param {Object} usage — \`response.usageMetadata\` 또는 정규화된 객체
 *   { promptTokenCount, candidatesTokenCount, totalTokenCount, cachedContentTokenCount }
 * @returns {{ amount, currency, pricingVersion, breakdown } | null}
 */
function computeGeminiImageCost(model, usage) {
  if (!usage || typeof usage !== 'object') return null;
  const rates = GEMINI_IMAGE_PRICING[model];
  if (!rates) return null;

  // Gemini 는 usageMetadata 가 prompt / candidates / total 만 노출. 입력 텍스트/이미지
  // 구분은 응답에 없어 input 전부에 input_image 단가 적용 (text == image 단가라 동일).
  const promptTokens = Number(usage.promptTokenCount ?? usage.promptTokens) || 0;
  const outputTokens = Number(usage.candidatesTokenCount ?? usage.candidatesTokens) || 0;

  const costInput = promptTokens * rates.input_image * PER_TOKEN;
  const costOutput = outputTokens * rates.output * PER_TOKEN;
  const amount = +(costInput + costOutput).toFixed(6);

  return {
    amount,
    currency: 'USD',
    pricingVersion: PRICING_VERSION,
    breakdown: {
      inputText: 0,  // Gemini 응답은 text/image 입력 구분 안 됨
      inputImage: +costInput.toFixed(6),
      output: +costOutput.toFixed(6),
    },
  };
}

// 텍스트(chat) 모델 단가 — 2026-11-30 에 공식 요금 페이지에서 확인 (#1395). 표준(Standard) 등급만 싣는다.
// 단위: USD per 1M tokens.
//
// - input_long · output_long · long_threshold: 입력이 threshold 를 넘는 호출에 쓰는 단가 (긴 입력 구간)
// - then: [{ from: 'YYYY-MM-DD', … }] (하나면 객체로도) — 그날(UTC)부터 바뀌는 단가. 요금 페이지가 날짜를 미리 알린 모델에만 있다.
//   바뀐 단가는 그 단계에 적힌 것이 전부다 — 긴 입력 구간이 없는 단계로 바뀌면 긴 입력 구간도 없어진다
// - input_cached(_long): 캐시에서 읽은 입력의 단가. usage 가 캐시된 토큰 수(cachedTokens)를 알려 줄 때만 쓴다 (지금은 Gemini 채팅, #1406)
// - Batch/Flex/Fast 등급 · 오디오 입력 단가는 계산에 쓰지 않는다 (usage 에 그 구분이 없다) — 추정치다
//
// OpenAI: https://developers.openai.com/api/docs/pricing
const OPENAI_LONG = 272_000;
const openaiLong = (input, output) => ({ input_long: input, output_long: output, long_threshold: OPENAI_LONG });
const OPENAI_TEXT_PRICING = {
  // gpt-6 family
  'gpt-6.2-astra': { input: 8.00, input_cached: 0.40, output: 40.00, ...openaiLong(16.00, 60.00) },
  'gpt-6.2-sol': { input: 2.00, input_cached: 0.10, output: 10.00, ...openaiLong(4.00, 15.00) },
  'gpt-6.1-sol': { input: 2.00, input_cached: 0.10, output: 10.00, ...openaiLong(4.00, 15.00) },
  'gpt-6.1-terra': { input: 1.00, input_cached: 0.05, output: 5.00, ...openaiLong(2.00, 7.50) },
  'gpt-6-astra': { input: 10.00, input_cached: 1.00, output: 50.00, ...openaiLong(20.00, 75.00) },
  'gpt-6-sol': { input: 2.00, input_cached: 0.20, output: 10.00, ...openaiLong(4.00, 15.00) },
  'gpt-6-luna': { input: 0.10, input_cached: 0.01, output: 0.50, ...openaiLong(0.20, 0.75) },
  // gpt-5.6 family
  // gpt-5.6-sol: 요금 페이지가 2026-11-30 까지의 프로모션가라고 알리지만 그 뒤의 단가는 적혀 있지 않다 — 12월에 다시 확인한다 (#1397)
  'gpt-5.6-sol': { input: 4.00, input_cached: 0.40, output: 20.00, ...openaiLong(8.00, 30.00) },
  'gpt-5.6-terra': { input: 2.00, input_cached: 0.20, output: 12.00, ...openaiLong(4.00, 18.00) },
  'gpt-5.6-luna': { input: 0.20, input_cached: 0.02, output: 1.20, ...openaiLong(0.40, 1.80) },
  // gpt-5.5 family
  'gpt-5.5': { input: 5.00, input_cached: 0.50, output: 30.00, ...openaiLong(10.00, 45.00) },
  'gpt-5.5-pro': { input: 30.00, output: 180.00, ...openaiLong(60.00, 270.00) },
  // gpt-5.4 family
  'gpt-5.4': { input: 2.50, input_cached: 0.25, output: 15.00, ...openaiLong(5.00, 22.50) },
  'gpt-5.4-pro': { input: 30.00, output: 180.00, ...openaiLong(60.00, 270.00) },
  'gpt-5.4-mini': { input: 0.75, input_cached: 0.075, output: 4.50 },
  'gpt-5.4-nano': { input: 0.20, input_cached: 0.02, output: 1.25 },
  // 그 앞 세대 — 요금 페이지에 아직 있는 것
  'gpt-5.2': { input: 1.75, input_cached: 0.175, output: 14.00 },
  'gpt-5.2-pro': { input: 21.00, output: 168.00 },
  'gpt-5.1': { input: 1.25, input_cached: 0.125, output: 10.00 },
  'gpt-5': { input: 1.25, input_cached: 0.125, output: 10.00 },
  'gpt-5-mini': { input: 0.25, input_cached: 0.025, output: 2.00 },
  'gpt-5-nano': { input: 0.05, input_cached: 0.005, output: 0.40 },
  'gpt-5-pro': { input: 15.00, output: 120.00 },
  'gpt-4.1': { input: 2.00, input_cached: 0.50, output: 8.00 },
  'gpt-4.1-mini': { input: 0.40, input_cached: 0.10, output: 1.60 },
  'gpt-4o': { input: 2.50, input_cached: 1.25, output: 10.00 },
  'gpt-4o-mini': { input: 0.15, input_cached: 0.075, output: 0.60 },
  'o3': { input: 2.00, input_cached: 0.50, output: 8.00 },
  'o3-pro': { input: 20.00, output: 80.00 },
};

// Gemini: https://ai.google.dev/gemini-api/docs/pricing (유료 등급). 출력 단가는 생각 토큰을 포함한다.
const GEMINI_LONG = 200_000;
const GEMINI_TEXT_PRICING = {
  // gemini-4 family
  'gemini-4-carbon': { input: 2.00, input_cached: 0.10, output: 10.00, then: { from: '2026-12-01', input: 4.00, input_cached: 0.20, output: 20.00 } },
  'gemini-4-argon': { input: 2.00, input_cached: 0.10, output: 10.00, then: { from: '2026-12-01', input: 4.00, input_cached: 0.20, output: 20.00 } },
  'gemini-4-neon': { input: 3.00, input_cached: 0.15, output: 15.00 },
  'gemini-4-hydrogen': { input: 1.50, input_cached: 0.075, output: 7.50 },
  // gemini-3 family
  'gemini-3.8-flash': { input: 0.75, input_cached: 0.075, output: 3.75, then: { from: '2027-01-01', input: 1.50, input_cached: 0.15, output: 7.50 } },
  'gemini-3.6-flash': { input: 0.75, input_cached: 0.075, output: 3.75, then: { from: '2027-01-01', input: 1.50, input_cached: 0.15, output: 7.50 } },
  'gemini-3.5-flash-lite': { input: 0.30, input_cached: 0.03, output: 2.50 },
  'gemini-3.1-pro-preview': { input: 2.00, input_cached: 0.20, output: 12.00, input_long: 4.00, input_cached_long: 0.40, output_long: 18.00, long_threshold: GEMINI_LONG },
  'gemini-3.1-pro-preview-customtools': { input: 2.00, input_cached: 0.20, output: 12.00, input_long: 4.00, input_cached_long: 0.40, output_long: 18.00, long_threshold: GEMINI_LONG },
  'gemini-3.1-flash-lite': { input: 0.25, input_cached: 0.025, output: 1.50 },
  'gemini-3-flash-preview': { input: 0.50, input_cached: 0.05, output: 3.00 },
  // 요금 페이지에서 빠졌다 — 이 이름으로 등록해 둔 판의 계산을 위해 남긴다
  'gemini-3.1-flash-lite-preview': { input: 0.25, output: 1.50 },
  // gemini-2.5 family
  // 2026-12-01 부터 2.5 pro 는 gemini-3.8-flash 로, 2.5 flash 는 gemini-3.5-flash-lite 로 넘겨지고 넘겨받은 모델의 요율로 청구된다
  // (요금 · 지원 종료 페이지). 3.8 flash 는 2027-01-01 에 한 번 더 바뀐다
  'gemini-2.5-pro': {
    input: 1.25, input_cached: 0.125, output: 10.00, input_long: 2.50, input_cached_long: 0.25, output_long: 15.00, long_threshold: GEMINI_LONG,
    then: [{ from: '2026-12-01', input: 0.75, input_cached: 0.075, output: 3.75 }, { from: '2027-01-01', input: 1.50, input_cached: 0.15, output: 7.50 }],
  },
  'gemini-2.5-flash': { input: 0.30, input_cached: 0.03, output: 2.50, then: { from: '2026-12-01', input: 0.30, input_cached: 0.03, output: 2.50 } },
  'gemini-2.5-flash-lite': { input: 0.10, input_cached: 0.01, output: 0.40 },
};

/**
 * 그 시각에 적용되는 단가 — 날짜(then.from, UTC)가 지난 단계 가운데 가장 늦은 것. 없으면 지금 단가.
 * 바뀐 단가는 그 단계에 적힌 것이 전부다 (앞 단계의 긴 입력 구간을 물려받지 않는다).
 * 돌려주는 객체의 since 는 적용된 단계의 날짜다 (지금 단가면 없다)
 */
function ratesAt(rates, now = new Date()) {
  if (!rates) return null;
  const { then, ...base } = rates;
  const steps = (Array.isArray(then) ? then : then ? [then] : [])
    .filter((step) => now.getTime() >= Date.parse(`${step.from}T00:00:00Z`))
    .sort((a, b) => Date.parse(a.from) - Date.parse(b.from));
  if (steps.length === 0) return base;
  const { from, ...changed } = steps[steps.length - 1];
  return { ...changed, since: from };
}

/**
 * 텍스트 응답 usage → 비용 추정 (#377). 표에 없는 모델은 null — 추정하지 않는다.
 * usage.cachedTokens(입력 가운데 캐시에서 읽은 것)가 있고 그 모델의 캐시 단가를 알면 그만큼은 캐시 단가로 계산한다.
 * 없으면 입력 전체를 표준 입력 단가로 계산한다.
 * 입력이 긴 입력 구간(long_threshold)을 넘으면 입력 · 출력 모두 long_* 단가.
 * @param {Object} table 단가표
 * @param {string} model
 * @param {{ promptTokens?: number, completionTokens?: number }} usage
 * @param {Date} [now] 단가를 고를 시각 (인상 날짜가 예고된 모델)
 */
function computeTextCost(table, model, usage, now = new Date()) {
  if (!usage || typeof usage !== 'object') return null;
  const listed = Object.prototype.hasOwnProperty.call(table, model) ? table[model] : null;
  const rates = ratesAt(listed, now);
  if (!rates) return null;
  // 예고된 날짜 뒤의 단가로 계산했으면 버전에 그 날짜를 붙인다 — 같은 표에서 나온 두 단가를 기록에서 가를 수 있게
  const raised = !!rates.since;

  const input = Number(usage.promptTokens) || 0;
  const output = Number(usage.completionTokens) || 0;

  const longTier = !!rates.long_threshold && input > rates.long_threshold;
  const inputRate = longTier ? rates.input_long : rates.input;
  const outputRate = longTier ? rates.output_long : rates.output;

  // 캐시에서 읽은 입력 — 입력보다 많을 수는 없다. 캐시 단가를 모르는 모델은 표준 단가로 둔다 (낮춰 잡지 않는다)
  const cachedRate = longTier ? rates.input_cached_long : rates.input_cached;
  const cached = typeof cachedRate === 'number' ? Math.min(Math.max(Number(usage.cachedTokens) || 0, 0), input) : 0;
  const costInput = ((input - cached) * inputRate + cached * (cachedRate || 0)) * PER_TOKEN;
  const costOutput = output * outputRate * PER_TOKEN;
  const amount = +(costInput + costOutput).toFixed(6);

  return {
    amount,
    currency: 'USD',
    pricingVersion: raised ? `${PRICING_VERSION}+${rates.since}` : PRICING_VERSION,
    breakdown: {
      input: +costInput.toFixed(6),
      output: +costOutput.toFixed(6),
      tier: longTier ? 'long' : 'standard',
      ...(cached > 0 ? { cachedTokens: cached } : {}),
    },
  };
}

/**
 * 서버 종류에 맞는 텍스트 비용 함수 (#1395).
 * OpenAI Compatible 서버는 추정하지 않는다 — 로컬 서버나 중계 서버가 공식 모델과 같은 이름(별칭)을 쓰는 일이 흔하고,
 * 그 호출에 공식 단가를 붙이면 내지 않은 비용이 기록된다.
 */
const textCostFor = (serverType) => {
  if (serverType === 'Gemini') return computeGeminiTextCost;
  if (serverType === 'OpenAI') return computeOpenAITextCost;
  return () => null;
};

/** OpenAI 텍스트(chat) 응답 usage → 비용 추정 (#377) */
const computeOpenAITextCost = (model, usage, now) => computeTextCost(OPENAI_TEXT_PRICING, model, usage, now);

/** Gemini 텍스트 응답 usage → 비용 추정 (#377) */
const computeGeminiTextCost = (model, usage, now) => computeTextCost(GEMINI_TEXT_PRICING, model, usage, now);

module.exports = {
  PRICING_VERSION,
  OPENAI_IMAGE_PRICING,
  GEMINI_IMAGE_PRICING,
  OPENAI_TEXT_PRICING,
  GEMINI_TEXT_PRICING,
  computeOpenAIImageCost,
  computeGeminiImageCost,
  computeOpenAITextCost,
  computeGeminiTextCost,
  ratesAt,
  textCostFor,
};
