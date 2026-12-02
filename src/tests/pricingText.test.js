// 텍스트 모델 비용 추정 (#377, #1395).
// 단가는 공식 요금 페이지의 값이다 — 여기서는 계산 규칙(구간 · 인상 날짜 · 표에 없는 모델)을 고정한다.
const {
  PRICING_VERSION, OPENAI_TEXT_PRICING, GEMINI_TEXT_PRICING, computeOpenAITextCost, computeGeminiTextCost, ratesAt,
} = require('../utils/pricing');

const usage = (promptTokens, completionTokens) => ({ promptTokens, completionTokens, totalTokens: promptTokens + completionTokens });

describe('표의 모양', () => {
  test.each([['OpenAI', OPENAI_TEXT_PRICING], ['Gemini', GEMINI_TEXT_PRICING]])('%s — 모든 모델에 입력 · 출력 단가가 양수로 있다', (_n, table) => {
    for (const [model, r] of Object.entries(table)) {
      expect([model, r.input > 0, r.output > 0]).toEqual([model, true, true]);
      // 긴 입력 구간은 셋이 함께 있어야 한다 — 하나만 있으면 NaN 이 된다
      const long = [r.input_long, r.output_long, r.long_threshold].filter((v) => v !== undefined);
      expect([model, long.length === 0 || (long.length === 3 && long.every((v) => v > 0))]).toEqual([model, true]);
      for (const step of Array.isArray(r.then) ? r.then : r.then ? [r.then] : []) {
        expect([model, /^\d{4}-\d{2}-\d{2}$/.test(step.from), step.input > 0, step.output > 0]).toEqual([model, true, true, true]);
      }
    }
  });
});

describe('computeGeminiTextCost', () => {
  test('입력 · 출력 단가로 계산한다', () => {
    const c = computeGeminiTextCost('gemini-4-hydrogen', usage(1_000_000, 1_000_000));
    expect(c).toEqual({ amount: 9, currency: 'USD', pricingVersion: PRICING_VERSION, breakdown: { input: 1.5, output: 7.5, tier: 'standard' } });
    expect(computeGeminiTextCost('gemini-4-neon', usage(1000, 2000)).amount).toBeCloseTo(0.033, 6);
  });

  test('긴 입력 구간이 없는 모델은 입력이 길어도 단가가 같다', () => {
    expect(computeGeminiTextCost('gemini-4-neon', usage(500_000, 0))).toEqual(expect.objectContaining({ amount: 1.5, breakdown: expect.objectContaining({ tier: 'standard' }) }));
  });

  test('긴 입력 구간이 있는 모델은 경계를 넘을 때만 입력 · 출력 모두 긴 구간 단가', () => {
    expect(computeGeminiTextCost('gemini-3.1-pro-preview', usage(200_000, 1000)).breakdown).toEqual({ input: 0.4, output: 0.012, tier: 'standard' });
    expect(computeGeminiTextCost('gemini-3.1-pro-preview', usage(200_001, 1000)).breakdown).toEqual({ input: 0.800004, output: 0.018, tier: 'long' });
  });

  test('인상 날짜가 예고된 모델은 그날(UTC)부터 바뀐 단가', () => {
    const before = computeGeminiTextCost('gemini-4-carbon', usage(1_000_000, 1_000_000), new Date('2026-11-30T23:59:59Z'));
    const after = computeGeminiTextCost('gemini-4-carbon', usage(1_000_000, 1_000_000), new Date('2026-12-01T00:00:00Z'));
    expect([before.amount, after.amount]).toEqual([12, 24]);
    // 어느 단가로 계산했는지가 기록에 남는다
    expect([before.pricingVersion, after.pricingVersion]).toEqual([PRICING_VERSION, `${PRICING_VERSION}+2026-12-01`]);
  });
});

describe('computeOpenAITextCost', () => {
  test('입력 · 출력 단가로 계산한다', () => {
    expect(computeOpenAITextCost('gpt-6.2-sol', usage(100_000, 1_000_000))).toEqual({
      amount: 10.2, currency: 'USD', pricingVersion: PRICING_VERSION, breakdown: { input: 0.2, output: 10, tier: 'standard' },
    });
  });

  test('입력이 긴 입력 구간을 넘으면 입력 · 출력 모두 긴 구간 단가', () => {
    expect(computeOpenAITextCost('gpt-6.2-sol', usage(272_000, 1_000_000)).breakdown.tier).toBe('standard');
    const c = computeOpenAITextCost('gpt-6.2-sol', usage(300_000, 1_000_000));
    expect(c.breakdown).toEqual({ input: 1.2, output: 15, tier: 'long' });
  });

  test('긴 입력 구간이 없는 모델', () => {
    expect(computeOpenAITextCost('gpt-5.4-mini', usage(1_000_000, 0)).amount).toBe(0.75);
  });
});

describe('캐시에서 읽은 입력 (#1406)', () => {
  test('usage 가 캐시된 토큰 수를 알려 주면 그만큼은 캐시 단가로 계산한다', () => {
    const c = computeGeminiTextCost('gemini-4-hydrogen', { promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 800_000 });
    // 20만 × $1.50 + 80만 × $0.075
    expect(c.breakdown).toEqual({ input: 0.36, output: 0, tier: 'standard', cachedTokens: 800_000 });
  });

  test('긴 입력 구간에서는 그 구간의 캐시 단가', () => {
    const c = computeGeminiTextCost('gemini-3.1-pro-preview', { promptTokens: 300_000, completionTokens: 0, cachedTokens: 200_000 });
    expect(c.breakdown.input).toBeCloseTo(0.48, 6); // 10만 × $4 + 20만 × $0.40
  });

  test('캐시된 수가 입력보다 크거나 음수여도 입력 범위 안에서만 계산한다', () => {
    expect(computeGeminiTextCost('gemini-4-hydrogen', { promptTokens: 1000, completionTokens: 0, cachedTokens: 5000 }).breakdown.cachedTokens).toBe(1000);
    expect(computeGeminiTextCost('gemini-4-hydrogen', { promptTokens: 1000, completionTokens: 0, cachedTokens: -5 }).breakdown).toEqual({ input: 0.0015, output: 0, tier: 'standard' });
  });

  test('캐시 단가를 모르는 모델은 표준 단가로 둔다 — 낮춰 잡지 않는다', () => {
    const c = computeGeminiTextCost('gemini-3.1-flash-lite-preview', { promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 900_000 });
    expect(c.breakdown).toEqual({ input: 0.25, output: 0, tier: 'standard' });
  });

  test('캐시된 수를 알려 주지 않는 usage 는 전과 같다', () => {
    expect(computeGeminiTextCost('gemini-4-hydrogen', usage(1_000_000, 0)).breakdown).toEqual({ input: 1.5, output: 0, tier: 'standard' });
  });

  test('인상 뒤에는 캐시 단가도 그 단계의 것', () => {
    const c = computeGeminiTextCost('gemini-4-carbon', { promptTokens: 1_000_000, completionTokens: 0, cachedTokens: 1_000_000 }, new Date('2026-12-02T00:00:00Z'));
    expect(c.amount).toBe(0.2);
  });
});

describe('추정하지 않는 경우', () => {
  test('표에 없는 모델 · usage 가 없으면 null — 비슷한 이름의 단가를 빌리지 않는다', () => {
    expect(computeOpenAITextCost('gpt-6.2-sol-2026-11-01', usage(10, 10))).toBeNull();
    expect(computeGeminiTextCost('gemini-4', usage(10, 10))).toBeNull();
    expect(computeGeminiTextCost('gemini-4-hydrogen', null)).toBeNull();
    // 객체의 기본 속성 이름이 모델로 들어와도 단가로 읽지 않는다
    expect(computeOpenAITextCost('constructor', usage(10, 10))).toBeNull();
    expect(computeGeminiTextCost('__proto__', usage(10, 10))).toBeNull();
  });

  test('토큰이 숫자가 아니면 0 으로 친다', () => {
    expect(computeGeminiTextCost('gemini-4-hydrogen', { promptTokens: 'x', completionTokens: undefined }).amount).toBe(0);
  });
});

describe('textCostFor', () => {
  const { textCostFor } = require('../utils/pricing');
  test('OpenAI · Gemini 서버는 각자의 표로 계산한다', () => {
    expect(textCostFor('OpenAI')('gpt-6.2-sol', usage(100_000, 0)).amount).toBe(0.2);
    expect(textCostFor('Gemini')('gemini-4-hydrogen', usage(100_000, 0)).amount).toBe(0.15);
    // 남의 표의 모델은 모른다
    expect(textCostFor('Gemini')('gpt-6.2-sol', usage(10, 10))).toBeNull();
  });

  test('OpenAI Compatible 서버는 추정하지 않는다 — 공식 모델과 같은 이름을 쓰는 로컬 · 중계 서버에 공식 단가를 붙이지 않는다', () => {
    expect(textCostFor('OpenAI Compatible')('gpt-6.2-sol', usage(1000, 1000))).toBeNull();
    expect(textCostFor('ComfyUI')('gpt-6.2-sol', usage(1000, 1000))).toBeNull();
    expect(textCostFor(undefined)('gpt-6.2-sol', usage(1000, 1000))).toBeNull();
  });
});

describe('다른 모델로 넘겨지는 모델 (#1397)', () => {
  const at = (iso) => new Date(iso);

  test('넘겨진 날부터 넘겨받은 모델의 요율이다 — 앞 단가의 긴 입력 구간을 물려받지 않는다', () => {
    const before = computeGeminiTextCost('gemini-2.5-pro', usage(300_000, 0), at('2026-11-30T12:00:00Z'));
    const after = computeGeminiTextCost('gemini-2.5-pro', usage(300_000, 0), at('2026-12-01T00:00:00Z'));
    expect(before.breakdown).toEqual({ input: 0.75, output: 0, tier: 'long' }); // 30만 × $2.50
    expect(after.breakdown).toEqual({ input: 0.225, output: 0, tier: 'standard' }); // 30만 × $0.75, 긴 구간 없음
    expect(after.pricingVersion).toBe(`${PRICING_VERSION}+2026-12-01`);
  });

  test('단계가 여럿이면 날짜가 지난 것 가운데 가장 늦은 것', () => {
    expect(computeGeminiTextCost('gemini-2.5-pro', usage(1_000_000, 0), at('2026-12-31T23:59:59Z')).amount).toBe(0.75);
    const later = computeGeminiTextCost('gemini-2.5-pro', usage(1_000_000, 0), at('2027-01-01T00:00:00Z'));
    expect([later.amount, later.pricingVersion]).toEqual([1.5, `${PRICING_VERSION}+2027-01-01`]);
  });
});

describe('ratesAt', () => {
  test('인상 전에는 지금 단가, 인상 뒤에는 바뀐 단가 — then 은 결과에 남지 않는다', () => {
    const r = { input: 1, output: 2, then: { from: '2027-01-01', input: 3, output: 4 } };
    expect(ratesAt(r, new Date('2026-12-31T23:00:00Z'))).toEqual({ input: 1, output: 2 });
    expect(ratesAt(r, new Date('2027-01-01T00:00:00Z'))).toEqual({ input: 3, output: 4, since: '2027-01-01' });
    expect(ratesAt(null)).toBeNull();
  });
});
