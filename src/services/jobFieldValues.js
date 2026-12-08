// 생성 작업의 입력에서 판의 칸마다 값 하나를 읽는다 (#1435).
//
// 생성 작업의 입력은 두 층이다 — 최상위의 내장 입력(프롬프트 · 부정 프롬프트 · 모델 · 크기 · 시드 …)과, 판의 칸 이름으로 적는
// `additionalParams`. 같은 칸의 값이 두 층에 다 올 수 있다. 읽는 자리마다 순서를 따로 두면 검사한 값 · 기록한 값 · 실행되는 값이
// 어긋난다 (#1157 · #1174 · #1261 · #1290 · #1304 가 그 어긋남을 경우마다 고쳤다). 그래서 순서를 이 파일 하나에 둔다.
// 사전 검사(칸 값 · 모델 폴더 · LoRA 칸 · 무음 영상 · 이미지 방향) · 작업 기록 · 실행기(워크플로 치환 · 모델 서버에 넘기는 인자) ·
// 결과물의 기록이 여기서 읽는다.
//
// 다루는 값: 생성 작업의 입력 — 대기열에 넣으려고 만든 값(생성 요청 · 실행 루프의 생성 단계)과, 저장된 작업 문서에서 읽은 값(재시도 · 워커).
//
// 칸의 값 — 판의 입력 칸마다 하나, 이 순서로 읽는다:
//   1. `additionalParams` 에 그 칸 이름으로 적힌 값. `undefined` 가 아니면 보낸 값이다 (빈 글 · null 도 보낸 값이다 — "선택 없음").
//      모델 칸과 크기 칸만 빈 값을 보내지 않은 것으로 읽는다.
//   2. 옛 이름으로 적힌 값 (FIELD_ALIASES — 1 이 없거나 `undefined` 일 때, 비어 있지 않은 값)
//   3. 그 칸과 짝인 내장 입력의 값 (비어 있지 않을 때. 부정 프롬프트는 빈 글도 값이다)
//   4. 판의 칸 기본값 (부정 프롬프트 칸은 그것도 없으면 판의 기본 부정 프롬프트)
// 1 ~ 3 이 "보낸 값"(`sent`)이고, 4 까지가 "쓰는 값"(`of`)이다.
//
// 짝 (BUILT_INS): 모델 칸 ↔ `aiModel`, 크기 칸 ↔ `imageSize`, 이름이 내장 입력과 같은 칸 ↔ 그 내장 입력.
// 내장 입력의 값: 모델 · 크기 · 부정 프롬프트는 짝인 칸이 있으면 그 칸의 값이고(워크플로의 그 칸 자리와 내장 자리에 같은 값이 들어간다),
// 없으면 최상위에 적힌 값이다. 프롬프트는 늘 최상위의 글이고, 시드는 최상위에 적혀 있으면 그 값이다 (없을 때만 시드 칸에 보낸 값).
//
// 읽지 않는 것: 입력 최상위에 칸 이름으로 적힌 값, `additionalParams` 에 판의 칸 이름도 그 옛 이름도 아닌 이름으로 적힌 값.
// `additionalParams` 는 객체일 때만 읽고(목록 · 글은 빈 객체로 읽는다), 그 객체가 직접 가진 이름만 읽는다.
// 내장 입력은 입력의 그 이름을 그대로 읽는다 (저장된 작업 문서의 입력은 Mongoose 가 만든 객체라 "직접 가진 이름"으로 가리지 않는다).
//
// `{ key, value }` 로 싸인 값은 싸인 채 돌려준다 — 벗기는 것(`plain`)과 종류에 맞게 바꾸는 것(수 · 글 · 참거짓)은 쓰는 쪽이 한다.
// 첨부 칸의 값에서 미디어 id 를 읽는 것은 attachmentOwnership 의 일이다 (#1422) — 여기서 읽지 않는다.

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** `{ key, value }` 로 싸인 값이면 안의 값, 아니면 그대로 */
const plain = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);
/** 빈 값인가 — 없다 · null · 빈 글 (싸인 값은 안의 값으로 본다) */
const isBlank = (v) => { const p = plain(v); return p === undefined || p === null || p === ''; };

// 내장 입력과 그 짝인 칸. 짝은 `names` 의 앞 이름부터 찾는다 (판에 두 이름의 칸이 다 있으면 앞 이름의 칸이다).
// `blankIsUnsent` — 그 칸에 적힌 빈 값을 보내지 않은 것으로 읽는다 (모델 · 크기: docs/API.md 의 약속).
// `emptyIsValue` — 최상위에 적힌 빈 글도 보낸 값이다 (부정 프롬프트: 칸을 비운 것을 기본값으로 되돌리지 않는다, #1262)
const BUILT_INS = Object.freeze({
  aiModel: { pick: (fields) => fields.find((f) => f.type === 'baseModel') || fields.find((f) => f.name === 'base_model'), blankIsUnsent: true },
  imageSize: { names: ['image_size', 'imageSize'], blankIsUnsent: true },
  negativePrompt: { names: ['negative_prompt', 'negativePrompt'], emptyIsValue: true },
  seed: { names: ['seed'] },
  stylePreset: { names: ['style_preset', 'stylePreset'] },
  upscaleMethod: { names: ['upscale_method', 'upscaleMethod'] },
  referenceImageMethod: { names: ['reference_image_method', 'referenceImageMethod'] },
  prompt: { names: ['prompt'] },
});

// 옛 이름 — OpenAI 이미지 판의 출력 형식 칸은 예전 호출부가 `outputFormat` 으로 보냈다 (#943)
const FIELD_ALIASES = Object.freeze({ output_format: ['outputFormat'] });

class JobValues {
  constructor(workboard, inputData) {
    const input = inputData && typeof inputData === 'object' && !Array.isArray(inputData) ? inputData : {};
    const params = input.additionalParams;
    this.input = input;
    this.params = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    this.board = workboard || {};
    this.fields = (Array.isArray(this.board.additionalInputFields) ? this.board.additionalInputFields : []).filter((f) => f && f.name);
    // 내장 입력마다 짝인 칸 하나 (없으면 null). 같은 칸이 두 내장 입력의 짝이 되지 않는다 — 표의 이름이 겹치지 않는다
    this.pairs = {};
    for (const [key, rule] of Object.entries(BUILT_INS)) {
      this.pairs[key] = (rule.pick ? rule.pick(this.fields) : rule.names.map((name) => this.fields.find((f) => f.name === name)).find(Boolean)) || null;
    }
    Object.freeze(this.pairs);
    Object.freeze(this);
  }

  /** 그 이름의 칸 정의 (같은 이름이 둘이면 앞의 것). 판에 없는 이름이면 null */
  field(name) {
    return this.fields.find((f) => f.name === name) || null;
  }

  /** 그 칸과 짝인 내장 입력의 이름 (없으면 null) */
  builtInOf(field) {
    for (const [key, paired] of Object.entries(this.pairs)) if (paired === field) return key;
    return null;
  }

  /**
   * 그 칸에 보낸 값 (머리말의 1 ~ 3). 보내지 않았으면 undefined.
   * @param {string} name 판의 칸 이름 — 판에 없는 이름이면 undefined
   */
  sent(name) {
    const field = this.field(name);
    if (!field) return undefined;
    const builtIn = this.builtInOf(field);
    const value = own(this.params, field.name) ? this.params[field.name] : undefined;
    if (value !== undefined) {
      const unsent = builtIn && BUILT_INS[builtIn].blankIsUnsent && isBlank(value);
      if (!unsent) return value;
    } else {
      // `undefined` 로 적힌 칸은 저장되며 사라진다 — 없는 칸과 같게 읽어야 저장 전과 후에 같은 값이 읽힌다.
      // 칸 이름은 판을 만든 사람이 정한다 — 표가 직접 가진 이름만 읽는다 (`constructor` 같은 이름의 칸이 물려받은 것을 읽지 않게)
      for (const alias of own(FIELD_ALIASES, field.name) ? FIELD_ALIASES[field.name] : []) {
        if (own(this.params, alias) && !isBlank(this.params[alias])) return this.params[alias];
      }
    }
    if (builtIn) {
      const top = this.input[builtIn];
      if (BUILT_INS[builtIn].emptyIsValue ? (top !== undefined && top !== null) : !isBlank(top)) return top;
    }
    return undefined;
  }

  /**
   * 그 칸에 쓰는 값 — 보낸 값, 보내지 않았으면 판의 칸 기본값 (머리말의 1 ~ 4).
   * @param {string} name 판의 칸 이름 — 판에 없는 이름이면 undefined
   */
  of(name) {
    const field = this.field(name);
    if (!field) return undefined;
    const sent = this.sent(name);
    if (sent !== undefined) return sent;
    const fallback = field.defaultValue;
    // 부정 프롬프트 칸은 칸 기본값이 없으면 판의 기본 부정 프롬프트다 (#1262) — 내장 자리와 그 칸의 자리에 같은 값이 들어간다
    if ((fallback === undefined || fallback === null) && this.builtInOf(field) === 'negativePrompt' && !isBlank(this.board.defaultNegativePrompt)) {
      return this.board.defaultNegativePrompt;
    }
    return fallback;
  }

  // 내장 입력의 값 — 짝인 칸이 있으면 그 칸에서, 없으면 최상위에서
  builtIn(key, { withDefault = false } = {}) {
    const field = this.pairs[key];
    if (field) return withDefault ? this.of(field.name) : this.sent(field.name);
    return this.input[key];
  }

  /** 프롬프트 — 최상위에 적힌 글 */
  get prompt() {
    return this.input.prompt;
  }

  /**
   * 부정 프롬프트 (#1262) — 보낸 값이 먼저이고 **빈 글도 값이다** (칸을 비운 것). 보내지 않았을 때(없다 · null)만
   * 판의 기본 부정 프롬프트다. 판에 그 값이 없으면(워커가 읽는 판의 사본에는 없다) undefined.
   * 판에 부정 프롬프트 칸이 있으면 그 칸의 값이다 — 워크플로의 그 칸 자리에 들어가는 값과 같다 (칸에 null 을 보냈으면 빈 글).
   * 글이다: `{ key, value }` 로 싸인 값은 벗겨 돌려준다.
   */
  get negativePrompt() {
    const field = this.pairs.negativePrompt;
    if (field) {
      const value = plain(this.of(field.name));
      return value === null ? '' : value;
    }
    const top = plain(this.input.negativePrompt);
    if (top !== undefined && top !== null) return top;
    return isBlank(this.board.defaultNegativePrompt) ? undefined : this.board.defaultNegativePrompt;
  }

  /** 보낸 모델 — 모델 칸에 보낸 값, 칸이 없는 판은 최상위 `aiModel`. 비었으면 undefined */
  get modelSent() {
    const value = this.builtIn('aiModel');
    return isBlank(value) ? undefined : value;
  }

  /** 실행할 모델 — 보낸 모델, 보내지 않았으면 모델 칸의 기본값. 비었으면 undefined */
  get model() {
    const value = this.builtIn('aiModel', { withDefault: true });
    return isBlank(value) ? undefined : value;
  }

  /** 크기 (#1221) — 보낸 크기, 보내지 않았으면(빈 값 포함) 크기 칸의 기본값. 둘 다 없으면 undefined */
  get imageSize() {
    const value = this.builtIn('imageSize', { withDefault: true });
    return isBlank(value) ? undefined : value;
  }

  /**
   * 시드 — 최상위에 적혀 있으면 그 값 그대로다 (비었으면 실행기가 무작위로 정한다). 워커는 실제로 쓴 시드를 최상위에 얹어 결과물에 적는다.
   * 최상위에 없을 때만 판의 시드 칸에 보낸 값이다.
   */
  get seed() {
    const top = this.input.seed;
    if (top !== undefined) return top;
    const field = this.pairs.seed;
    return field ? this.sent(field.name) : undefined;
  }

  get stylePreset() { return this.builtIn('stylePreset'); }

  get upscaleMethod() { return this.builtIn('upscaleMethod'); }

  get referenceImageMethod() { return this.builtIn('referenceImageMethod'); }

  /**
   * 스위치 칸이 켜졌는가 — 워크플로에 넣는 값과 같은 식으로 읽는다 (싸인 값은 벗기고, 참으로 읽히는 값이면 켜진 것).
   * 워크플로 치환과, 스위치를 보는 사전 검사(무음 영상)가 같은 답을 쓴다.
   */
  switchOn(name) {
    return Boolean(plain(this.of(name)));
  }
}

/**
 * @param {Object} workboard `additionalInputFields` 를 가진 판 — 문서 · lean · 워커가 읽는 판의 사본 어느 것이든
 * @param {Object} inputData 생성 작업의 입력
 * @returns {JobValues}
 */
function jobValuesOf(workboard, inputData) {
  return new JobValues(workboard, inputData);
}

module.exports = { jobValuesOf, plain, isBlank, BUILT_INS, FIELD_ALIASES };
