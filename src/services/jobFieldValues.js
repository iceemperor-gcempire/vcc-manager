// 생성 작업의 입력에서 판의 칸마다 값 하나를 읽는다 (#1435).
//
// 생성 작업의 입력은 두 층이다 — 최상위의 내장 입력(프롬프트 · 부정 프롬프트 · 모델 · 크기 · 시드 …)과, 판의 칸 이름으로 적는
// `additionalParams`. 모델과 크기는 두 층에 다 올 수 있다. 읽는 자리마다 순서를 따로 두면 검사한 값 · 기록한 값 · 실행되는 값이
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
//   3. 그 칸과 짝인 내장 입력의 값 (비어 있지 않을 때)
//   4. 판의 칸 기본값
// 예외: pinned_lora(종류 lora)에 기본 파일이 있으면 생성 입력을 받지 않고 4만 쓴다.
// 1 ~ 3 이 "보낸 값"(`sent`)이고, 4 까지가 "쓰는 값"(`of`)이다.
//
// 짝은 둘이다 (PAIRED — docs/API.md 가 약속한 것): 모델 칸 ↔ `aiModel`, 크기 칸(`image_size`, 없으면 옛 표기 `imageSize`) ↔ `imageSize`.
// 모델 · 크기의 값은 짝인 칸이 있으면 그 칸의 값이고, 없으면 최상위에 적힌 값이다.
// 그 밖의 내장 입력(프롬프트 · 부정 프롬프트 · 시드 · 스타일 프리셋 · 업스케일 방식 · 참조 이미지 방식)은 최상위에 적힌 값이다 —
// 판에 그 이름의 칸이 있어도 그 칸은 그냥 칸이고, 내장 입력과 값을 주고받지 않는다.
//
// 읽는 자리는 이것이 전부다: `additionalParams` 의 칸 이름(과 그 옛 이름), 최상위의 내장 입력 이름.
// 입력 최상위에 내장 입력이 아닌 이름으로 적힌 값과, `additionalParams` 에 판의 칸 이름도 그 옛 이름도 아닌 이름으로 적힌 값은 읽지 않는다.
// `additionalParams` 는 객체일 때만 읽고(목록 · 글은 빈 객체로 읽는다), 그 객체가 직접 가진 이름만 읽는다.
//
// `{ key, value }` 로 싸인 값은 싸인 채 돌려준다 — 벗기는 것(`plain`)과 종류에 맞게 바꾸는 것(수 · 글 · 참거짓)은 쓰는 쪽이 한다.
// 첨부 칸의 값에서 미디어 id 를 읽는 것은 attachmentOwnership 의 일이다 (#1422) — 여기서 읽지 않는다.

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

/** `{ key, value }` 로 싸인 값이면 안의 값, 아니면 그대로 */
const plain = (v) => (v && typeof v === 'object' && v.value !== undefined ? v.value : v);
/** 빈 값인가 — 없다 · null · 빈 글 (싸인 값은 안의 값으로 본다) */
const isBlank = (v) => { const p = plain(v); return p === undefined || p === null || p === ''; };

// 내장 입력과 짝인 칸 — 둘뿐이다. 짝인 칸에 적힌 빈 값은 보내지 않은 것으로 읽는다 (docs/API.md 의 약속)
const PAIRED = Object.freeze({
  // 모델 칸: 종류가 baseModel 인 첫 칸, 없으면 이름이 base_model 인 칸
  aiModel: (fields) => fields.find((f) => f.type === 'baseModel') || fields.find((f) => f.name === 'base_model'),
  // 크기 칸: 이름이 image_size 인 칸, 없으면 옛 표기 imageSize 인 칸. 최상위 `imageSize` 가 가로 · 세로를 정하므로,
  // 그 이름의 칸이 크기의 선택지를 정해 둔 판에서 최상위 값이 그 칸의 검사를 지나야 한다
  imageSize: (fields) => fields.find((f) => f.name === 'image_size') || fields.find((f) => f.name === 'imageSize'),
});

// 옛 이름 — OpenAI 이미지 판의 출력 형식 칸은 예전 호출부가 `outputFormat` 으로 보냈다 (#943)
const FIELD_ALIASES = Object.freeze({ output_format: ['outputFormat'] });

// 관리자가 고정한 슬롯은 생성 입력이나 이전 작업의 값으로 교체할 수 없다.
function pinnedLora(field) {
  return field?.type === 'lora' && field.name === 'pinned_lora'
    && typeof field.defaultValue === 'string' && field.defaultValue.trim() !== '';
}

class JobValues {
  constructor(workboard, inputData) {
    const input = inputData && typeof inputData === 'object' && !Array.isArray(inputData) ? inputData : {};
    const params = input.additionalParams;
    this.input = input;
    this.params = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
    this.board = workboard || {};
    this.fields = (Array.isArray(this.board.additionalInputFields) ? this.board.additionalInputFields : []).filter((f) => f && f.name);
    // 내장 입력마다 짝인 칸 하나 (없으면 null)
    this.pairs = Object.freeze({ aiModel: PAIRED.aiModel(this.fields) || null, imageSize: PAIRED.imageSize(this.fields) || null });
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
    if (pinnedLora(field)) return undefined;
    const builtIn = this.builtInOf(field);
    const value = own(this.params, field.name) ? this.params[field.name] : undefined;
    if (value !== undefined) {
      if (!(builtIn && isBlank(value))) return value;
    } else {
      // `undefined` 로 적힌 칸은 저장되며 사라진다 — 없는 칸과 같게 읽어야 저장 전과 후에 같은 값이 읽힌다.
      // 칸 이름은 판을 만든 사람이 정한다 — 표가 직접 가진 이름만 읽는다 (`constructor` 같은 이름의 칸이 물려받은 것을 읽지 않게)
      for (const alias of own(FIELD_ALIASES, field.name) ? FIELD_ALIASES[field.name] : []) {
        if (own(this.params, alias) && !isBlank(this.params[alias])) return this.params[alias];
      }
    }
    if (builtIn && !isBlank(this.input[builtIn])) return this.input[builtIn];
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
    return sent !== undefined ? sent : field.defaultValue;
  }

  // OpenAI 이미지 어댑터가 빈 입력을 판 기본값으로 채우는 칸만 여기서 처리한다.
  openAIParam(name) {
    const value = this.of(name);
    const empty = plain(value) == null || (['quality', 'output_format'].includes(name) && isBlank(value));
    return empty ? this.field(name)?.defaultValue : value;
  }

  // 모델 · 크기의 값 — 짝인 칸이 있으면 그 칸에서, 없으면 최상위에서
  paired(key, { withDefault = false } = {}) {
    const field = this.pairs[key];
    const value = field ? (withDefault ? this.of(field.name) : this.sent(field.name)) : this.input[key];
    return isBlank(value) ? undefined : value;
  }

  /** 보낸 모델 — 모델 칸에 보낸 값, 칸이 없는 판은 최상위 `aiModel`. 비었으면 undefined */
  get modelSent() { return this.paired('aiModel'); }

  /** 실행할 모델 — 보낸 모델, 보내지 않았으면 모델 칸의 기본값. 비었으면 undefined */
  get model() { return this.paired('aiModel', { withDefault: true }); }

  /** 크기 (#1221) — 보낸 크기, 보내지 않았으면(빈 값 포함) 크기 칸의 기본값. 둘 다 없으면 undefined */
  get imageSize() { return this.paired('imageSize', { withDefault: true }); }

  /** 프롬프트 — 최상위에 적힌 글 */
  get prompt() { return this.input.prompt; }

  /**
   * 부정 프롬프트 (#1262) — 최상위에 적힌 값이고 **빈 글도 값이다** (칸을 비운 것). 보내지 않았을 때(없다 · null)만
   * 판의 기본 부정 프롬프트다. 판에 그 값이 없으면(워커가 읽는 판의 사본에는 없다) undefined.
   */
  get negativePrompt() {
    const top = this.input.negativePrompt;
    if (top !== undefined && top !== null) return top;
    return isBlank(this.board.defaultNegativePrompt) ? undefined : this.board.defaultNegativePrompt;
  }

  /** 시드 — 최상위에 적힌 값 그대로 (비었으면 실행기가 무작위로 정한다. 워커는 실제로 쓴 시드를 최상위에 얹어 결과물에 적는다) */
  get seed() { return this.input.seed; }

  fieldEnabled(field) {
    const rule = field.activeWhen;
    return !rule || rule.oneOf.includes(String(plain(this.of(rule.field))));
  }

  // 기록에만 쓰는 셋 — 최상위에 적힌 값 그대로
  get stylePreset() { return this.input.stylePreset; }

  get upscaleMethod() { return this.input.upscaleMethod; }

  get referenceImageMethod() { return this.input.referenceImageMethod; }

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

// 선택 칸에 따라 숨긴 값은 첨부 검사·기록·실행에 쓰일 입력을 만들기 전에 제외한다.
function activeParamsOf(board, params) {
  if (!board.additionalInputFields?.some((field) => field?.activeWhen || pinnedLora(field))) return params;
  const values = jobValuesOf(board, { additionalParams: params });
  const result = { ...params };
  for (const field of values.fields) {
    if (!values.fieldEnabled(field)) delete result[field.name];
    else if (pinnedLora(field)) result[field.name] = values.of(field.name);
  }
  return result;
}

module.exports = { pinnedLora, jobValuesOf, activeParamsOf, plain, isBlank, PAIRED, FIELD_ALIASES };
