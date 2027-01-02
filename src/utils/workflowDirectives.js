// 워크플로 `_vcc` 지시자 처리 — 조건부 입력 생략(#771) + 조건부 노드 우회(#789).
//
// 두 지시자는 목적이 다르다:
//   omitInputsUnless — "없어도 되는 입력" 을 지운다 (미첨부 참조 슬롯)
//   bypassUnless     — "체인 중간 노드" 를 빼고 상류로 재연결한다 (가속 패치 등)
//
// 워크플로 조건부 입력 생략 (#771).
//
// ComfyUI 의 optional 입력은 "키를 넣지 않는 것" 이 곧 미사용이다. 그런데 VCC 는 워크플로
// JSON 을 고정 템플릿으로 두고 플레이스홀더만 치환하므로, 요청마다 키를 넣었다 뺐다 할
// 수단이 없었다.
//
// 이 결핍이 특히 아픈 곳은 autogrow 입력이다. MiniMaxH3ReferenceToVideo 의
// `ref_images.ref_image_0..8` 처럼 슬롯 개수가 요청마다 달라지는 경우, 미첨부 슬롯에
// 흰 PNG(#230) 를 넣으면 모델이 그걸 참조 이미지로 인식해버린다. 전 슬롯 필수화도
// 답이 아니다 — 참조 1장만 필요한 요청에 3장을 강요하게 된다.
//
// 노드에 `_vcc.omitInputsUnless` 를 두면 치환 결과가 falsy 인 입력 키를 제거한다:
//
//   "136": {
//     "class_type": "MiniMaxH3ReferenceToVideo",
//     "inputs": {
//       "ref_images.ref_image_0": ["137", 0],
//       "ref_images.ref_image_1": ["139", 0]
//     },
//     "_vcc": {
//       "omitInputsUnless": { "ref_images.ref_image_1": "{{##ref_image_2_attached##}}" }
//     }
//   }
//
// 키가 사라지면 상류 LoadImage 는 고아가 된다. ComfyUI 는 출력 노드에서 도달 불가능한
// 노드를 검증도 실행도 하지 않지만 (실측 확인), **캐시 검사에서는 그래프의 모든 노드를
// 훑는다** (#1102). 이때 파일 이름이 "" 인 LoadImage·LoadAudio 는 input 폴더 자체를
// 열려다 윈도에서 Errno 13 경고를 남긴다. 경고는 그 작업을 받은 직후에 찍힌다 (#1106).
// 그래서 끊은 뒤 고아가 된 상류는 지운다.
//
// `_vcc` 는 조건 유무와 무관하게 항상 제거한다 — ComfyUI 로 넘기지 않는다.

// falsy 판정 — 플레이스홀더 치환 결과는 number(1/0) 또는 string 일 수 있다.
// `_attached` 는 number 로 치환되지만, 사용자가 select 값 등을 조건으로 쓸 수도 있어
// 문자열 "0" / "false" / "" 도 falsy 로 본다.
const { val } = require('./logError');

function isFalsy(value) {
  if (value === undefined || value === null) return true;
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value === 0 || Number.isNaN(value);
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    return s === '' || s === '0' || s === 'false' || s === 'null' || s === 'undefined';
  }
  return false;
}

// `_vcc` 조건이 성립하는가. 배열이면 AND (#839) — 전부 truthy 여야 한다. 빈 배열은 성립하지 않는다
// (조건 없는 AND 를 "항상 켬" 으로 보지 않는다). omitInputsUnless 와 bypassUnless 가 같은 규칙을 쓴다 (#1121).
function conditionHolds(condition) {
  return Array.isArray(condition)
    ? condition.length > 0 && condition.every((c) => !isFalsy(c))
    : !isFalsy(condition);
}

/**
 * 워크플로 객체에서 `_vcc.omitInputsUnless` 지시자를 적용한다.
 *
 * 플레이스홀더 치환이 **끝난 뒤** 호출해야 한다 (조건식이 이미 값으로 바뀐 상태여야 함).
 * 입력 키는 점이 포함돼도 (`ref_images.ref_image_1`) 경로가 아닌 **리터럴 키**로 취급한다 —
 * ComfyUI autogrow 입력명이 원래 점 표기다.
 *
 * 같은 패스에서 `bypassUnless` (#789) 도 처리한다 — 조건이 falsy 인 노드를 제거하고,
 * 그 노드의 출력을 참조하던 곳을 `passthrough` 가 가리키는 상류로 재연결한다.
 *
 *   "200": {
 *     "class_type": "SolAttnPatch",
 *     "inputs": { "model": ["6", 0], "tau": 1.3 },
 *     "_vcc": { "bypassUnless": { "condition": "{{##use_sol_attn##}}",
 *                                 "passthrough": { "0": "model" } } }
 *   }
 *
 * 조건이 꺼지면 `["200",0]` 을 보던 참조가 전부 `["6",0]` 이 되고 노드 200 은 사라진다.
 *
 * 마지막으로, 생략·우회로 링크가 끊겨 **참조가 0 이 된 상류 노드**를 지운다 (#1102).
 * 노드 종류로 고르지 않는다 — vcc 가 끊은 링크의 상류만 후보다. 판에 원래부터 있던
 * 미연결 노드와, 출력이 없는 출력 노드(SaveImage·PreviewAny)는 후보가 될 수 없다.
 *
 * @param {Object} workflowObj — 치환 완료된 워크플로 (API 포맷: nodeId → {inputs, class_type, ...})
 * @returns {{ workflow: Object, omitted: Array<{node,input}>, bypassed: Array<{node,classType}>, pruned: Array<{node,classType}> }}
 */
function applyOmitDirectives(workflowObj) {
  const omitted = [];
  const bypassed = [];
  const pruned = [];
  if (!workflowObj || typeof workflowObj !== 'object') {
    return { workflow: workflowObj, omitted, bypassed, pruned };
  }

  // 우회 대상 수집 — 실제 제거는 입력 생략을 마친 뒤 한 번에 한다.
  // `["200",0] → ["6",0]` 형태의 재연결 표를 만든다.
  const rewire = new Map(); // "nodeId:outputIndex" → [sourceNodeId, sourceIndex]
  const toRemove = new Set();
  // 링크를 끊은 상류 노드 — 끝에서 참조가 0 이 됐는지 본다 (#1102)
  const cutSources = [];

  for (const [nodeId, node] of Object.entries(workflowObj)) {
    if (!node || typeof node !== 'object') continue;

    const directive = node._vcc;
    // 지시자가 없어도 _vcc 자체는 항상 제거 대상 (ComfyUI 로 넘기지 않는다)
    if (directive === undefined) continue;
    delete node._vcc;

    // 선택한 경로의 입력만 남기고, 선택되지 않은 링크는 기존 고아 노드 정리에 맡긴다.
    const route = directive && directive.inputsByValue;
    if (route) {
      if (!route.cases || !Object.hasOwn(route.cases, route.value)) {
        throw Object.assign(new Error('워크플로에 선택한 입력 경로가 없습니다.'), { code: 'UNKNOWN_WORKFLOW_ROUTE' });
      }
      for (const inputs of Object.values(route.cases)) {
        for (const link of Object.values(inputs)) {
          if (Array.isArray(link) && typeof link[0] === 'string') cutSources.push(link[0]);
        }
      }
      for (const [key, value] of Object.entries(route.cases[route.value])) {
        const old = node.inputs[key];
        if (Array.isArray(old) && typeof old[0] === 'string') cutSources.push(old[0]);
        node.inputs = { ...node.inputs, [key]: value };
      }
    }

    const rules = directive && directive.omitInputsUnless;
    if (rules && typeof rules === 'object' && node.inputs && typeof node.inputs === 'object') {
      for (const [inputKey, condition] of Object.entries(rules)) {
        if (!Object.prototype.hasOwnProperty.call(node.inputs, inputKey)) continue;
        // 배열이면 AND (#839) — 전부 truthy 여야 입력이 살아남는다.
        // 예: 참조 영상의 사운드트랙은 "영상이 첨부됐고" AND "소리 스위치가 켜졌을 때"만.
        // 한쪽만 보면 영상 없이 스위치만 켜진 경우 고아 오디오 링크가 남는다.
        if (conditionHolds(condition)) continue;
        const removed = node.inputs[inputKey];
        if (Array.isArray(removed) && typeof removed[0] === 'string') cutSources.push(removed[0]);
        delete node.inputs[inputKey];
        omitted.push({ node: nodeId, input: inputKey });
      }
    }

    // 조건부 노드 우회 (#789) — ComfyUI 에디터의 ctrl+B 와 같은 의미.
    const bypass = directive && directive.bypassUnless;
    if (!bypass || typeof bypass !== 'object') continue;
    // 조건이 성립하면 노드를 그대로 둔다. 배열(AND)도 받는다 (#1121) — P-H3-Image 편집 판은
    // 참조 칸 N 의 그림 표기를 "1..N 칸이 모두 찼을 때" 만 넣어, 빈 칸을 건너뛰어도 그림 번호가 어긋나지 않게 한다.
    // 선택 칸은 기존 boolean 기록과 문자열 옵션을 같은 값으로 비교한다 (#1611).
    const pair = bypass.whenEquals;
    const enabled = pair === undefined ? conditionHolds(bypass.condition)
      : Array.isArray(pair) && pair.length === 2
        && pair.every(v => ['boolean', 'string', 'number'].includes(typeof v))
        && String(pair[0]) === String(pair[1]);
    if (enabled) continue;

    const passthrough = bypass.passthrough;
    if (!passthrough || typeof passthrough !== 'object') continue;

    // 선언한 통과 경로가 하나라도 링크가 아니면(리터럴이면) 우회하지 않는다.
    // 일부만 재연결하면 나머지 소비자가 사라진 노드를 가리켜 워크플로가 깨진다 —
    // 안전한 실패는 "가속을 끄지 못함" 이지 "워크플로 파손" 이 아니다.
    const entries = [];
    let resolvable = true;
    for (const [outputIndex, inputName] of Object.entries(passthrough)) {
      const source = node.inputs && node.inputs[inputName];
      if (!Array.isArray(source) || typeof source[0] !== 'string') {
        resolvable = false;
        break;
      }
      entries.push([`${nodeId}:${outputIndex}`, source]);
    }
    if (!resolvable || entries.length === 0) {
      console.warn(`⚠️ bypassUnless 무시 — #${val(nodeId)} ${val(node.class_type)}: passthrough 입력이 링크가 아닙니다`);
      continue;
    }

    entries.forEach(([key, source]) => rewire.set(key, source));
    toRemove.add(nodeId);
    bypassed.push({ node: nodeId, classType: node.class_type });
  }

  if (toRemove.size === 0) {
    pruneOrphans(workflowObj, cutSources, pruned);
    return { workflow: workflowObj, omitted, bypassed, pruned };
  }

  // 연쇄 우회 해소 — A → B → C 에서 B·C 를 동시에 우회하면 A 로 직결돼야 한다.
  // 재연결 대상이 또 다른 우회 노드를 가리키면 더는 안 가리킬 때까지 따라간다.
  const resolve = (link) => {
    const seen = new Set();
    let cur = link;
    while (Array.isArray(cur) && rewire.has(`${cur[0]}:${cur[1]}`)) {
      const key = `${cur[0]}:${cur[1]}`;
      if (seen.has(key)) break; // 순환 방어 — 정상 워크플로에는 없지만 무한루프는 막는다
      seen.add(key);
      cur = rewire.get(key);
    }
    return cur;
  };

  for (const [nodeId, node] of Object.entries(workflowObj)) {
    if (toRemove.has(nodeId)) continue;
    if (!node || !node.inputs || typeof node.inputs !== 'object') continue;
    for (const [inputKey, value] of Object.entries(node.inputs)) {
      if (!Array.isArray(value) || typeof value[0] !== 'string') continue;
      if (!rewire.has(`${value[0]}:${value[1]}`)) continue;
      node.inputs[inputKey] = resolve(value);
    }
  }

  for (const nodeId of toRemove) {
    // 우회한 노드의 나머지 입력(통과 경로가 아닌 것)도 끊긴 링크다 — 예: 업스케일을 끄면 UpscaleModelLoader
    for (const value of Object.values(workflowObj[nodeId].inputs || {})) {
      if (Array.isArray(value) && typeof value[0] === 'string') cutSources.push(value[0]);
    }
    delete workflowObj[nodeId];
  }

  pruneOrphans(workflowObj, cutSources, pruned);
  return { workflow: workflowObj, omitted, bypassed, pruned };
}

/**
 * 끊긴 링크의 상류 중 참조가 0 이 된 노드를 지운다 (#1102). 지운 노드의 상류도 같은 판정을 받는다
 * (LoadImage → ImageScale → [끊김] 이면 둘 다). 아직 다른 곳이 쓰는 노드는 남는다.
 */
function pruneOrphans(workflowObj, candidates, pruned) {
  const isReferenced = (targetId) => Object.values(workflowObj).some((node) =>
    node && node.inputs && typeof node.inputs === 'object'
    && Object.values(node.inputs).some((v) => Array.isArray(v) && v[0] === targetId));

  const queue = [...candidates];
  while (queue.length > 0) {
    const id = queue.shift();
    const node = workflowObj[id];
    if (!node || isReferenced(id)) continue;
    for (const value of Object.values(node.inputs || {})) {
      if (Array.isArray(value) && typeof value[0] === 'string') queue.push(value[0]);
    }
    delete workflowObj[id];
    pruned.push({ node: id, classType: node.class_type });
  }
}

/**
 * 워크플로에서 "미첨부 시 슬롯이 생략되는" 필드 이름을 추출한다 (#774).
 *
 * 생성 화면은 image 필드에 "미첨부 시 흰색 이미지가 자동으로 사용됩니다" 를 안내하는데,
 * `_vcc.omitInputsUnless` 로 조건이 걸린 필드는 그게 사실이 아니다 — 입력 키가 제거되어
 * 상류 LoadImage 가 고아가 되고 흰 이미지는 모델에 도달하지 않는다. 안내 문구를 바꾸려면
 * 프론트가 "이 필드가 조건부인가" 를 알아야 한다.
 *
 * 프론트에서 workflowData 를 파싱하게 만들 이유가 없어 백엔드가 계산해 내려준다.
 *
 * 조건식이 `{{##필드명_attached##}}` 형태일 때만 해당 필드로 인식한다. 다른 플레이스홀더를
 * 조건으로 쓴 경우(select 값 등)는 어떤 필드의 첨부 여부와 직결되지 않으므로 제외한다.
 *
 * @param {string} workflowData — 작업판의 워크플로 JSON 문자열 (치환 전)
 * @returns {string[]} 조건부 생략 대상 필드 이름 (중복 제거)
 */
function getOmitConditionedFieldNames(workflowData) {
  if (!workflowData || typeof workflowData !== 'string') return [];

  let parsed;
  try {
    parsed = JSON.parse(workflowData);
  } catch {
    // 따옴표 없는 플레이스홀더를 쓴 워크플로는 파싱되지 않는다. 그런 워크플로는
    // 애초에 _vcc 가 동작하지 않으므로 (문자열 치환 fallback 경로) 빈 배열이 맞다.
    return [];
  }
  if (!parsed || typeof parsed !== 'object') return [];

  const names = new Set();
  const ATTACHED = /^\{\{##([A-Za-z0-9_]+)_attached##\}\}$/;

  for (const node of Object.values(parsed)) {
    const rules = node && node._vcc && node._vcc.omitInputsUnless;
    if (!rules || typeof rules !== 'object') continue;
    for (const condition of Object.values(rules)) {
      // 배열(AND, #839)이면 각 원소를 같은 규칙으로 본다 — 조건 중 하나라도
      // `필드_attached` 형태면 그 필드는 조건부 생략 대상이다
      const parts = Array.isArray(condition) ? condition : [condition];
      for (const part of parts) {
        if (typeof part !== 'string') continue;
        const m = part.trim().match(ATTACHED);
        if (m) names.add(m[1]);
      }
    }
  }
  return [...names];
}

// 프롬프트의 LoRA 태그를 읽는 노드 (comfyui_lora_tag_loader). utils/loraTags 가 이 로더의 규칙을 옮긴다
const LORA_TAG_LOADER = 'LoraTagLoader';

/**
 * 워크플로가 실제로 쓰는 내장 입력 (#820).
 *
 * 생성 화면은 프롬프트·부정 프롬프트·시드·LoRA 를 **작업판과 무관하게 항상** 보여줬다.
 * 그래서 워크플로가 쓰지 않는 칸에 사용자가 입력하면 아무 데도 안 가고 조용히 버려졌다.
 * MiniMax Music 3 는 negative 를 caption 조건의 ZeroOut 으로 만들어 부정 프롬프트를
 * 받지 않는데, 화면에는 칸이 떠 있어 "입력해도 무시된다" 는 혼란을 낳았다.
 *
 * 프론트가 workflowData 를 파싱하지 않도록 백엔드가 계산해 내려준다 (#774 와 같은 방식).
 *
 * @param {string} workflowData
 * @returns {{ prompt: boolean, negativePrompt: boolean, seed: boolean, lora: boolean }}
 */
function getSupportedBuiltinInputs(workflowData) {
  const wf = typeof workflowData === 'string' ? workflowData : '';
  const uses = (name) => wf.includes(`{{##${name}##}}`);

  // LoRA 칸은 프롬프트에 `<lora:이름:가중치>` 태그를 넣는다. 전용 플레이스홀더가 없어 노드로 판정하는데,
  // 태그를 읽는 것은 LoRA 태그 로더뿐이다 (#1155). 가속 LoRA 를 LoraLoaderModelOnly 로 고정한 H3 판처럼
  // 다른 LoRA 노드만 있는 판은 태그가 아무 LoRA 도 걸지 못하고 프롬프트 본문에 섞인다.
  // `lora` 타입 입력 칸은 자기 선택 칸이 따로 있어 이 칸과 관계없다.
  let lora = false;
  if (wf) {
    try {
      lora = Object.values(JSON.parse(wf)).some((n) => n?.class_type === LORA_TAG_LOADER);
    } catch {
      // 숫자 자리표시자를 따옴표 없이 넣은 판(`"seed": {{##seed##}}`)은 JSON 으로 안 읽힌다
      lora = new RegExp(`"class_type"\\s*:\\s*"${LORA_TAG_LOADER}"`).test(wf);
    }
  }

  return {
    prompt: uses('prompt'),
    negativePrompt: uses('negative_prompt'),
    seed: uses('seed'),
    lora,
  };
}

/**
 * 프롬프트를 비워도 되는 작업판인가 (#1035).
 * ComfyUI 워크플로(workflowData 문자열)가 `{{##prompt##}}` 를 쓰지 않을 때만 — 예: H3 업샘플러 영상 업스케일 판.
 * OpenAI·Gemini 등 API 판은 workflowData 가 비어 있고 서비스가 prompt 를 직접 쓰므로 해당하지 않는다.
 */
function isPromptOptional(workboard) {
  const wf = workboard && workboard.workflowData;
  return typeof wf === 'string' && wf.trim() !== '' && !wf.includes('{{##prompt##}}');
}

module.exports = { applyOmitDirectives, isFalsy, getOmitConditionedFieldNames, getSupportedBuiltinInputs, isPromptOptional };
