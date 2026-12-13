# ComfyUI Workflow 처리 로직 문서

> **⚠️ 적용 범위**: 본 문서는 `serverType: ComfyUI` 작업판에 한정된다. v1.7.0 부터 도입된 `OpenAI` / `OpenAI Compatible` / `Gemini` 서버는 워크플로우 JSON 대신 각 provider 의 REST API 를 직접 호출하므로 본 문서의 플레이스홀더 / WebSocket 처리 로직과 무관하다. 백엔드 dispatch 구조는 root [CLAUDE.md](../CLAUDE.md) 의 "Server / Workboard capability 모델" 과 [DEVELOPMENT.md](./DEVELOPMENT.md) 참고.

## 📋 개요

VCC Manager에서 ComfyUI 워크플로우를 처리하는 전체적인 로직과 데이터 흐름을 설명합니다.

## 🔄 전체 워크플로우

```
사용자 입력 → 작업 큐 추가 → Workflow 데이터 주입 → ComfyUI API 호출 → 결과 처리 → 이미지 저장
```

## 📁 주요 파일 구조

```
src/
├── routes/jobs.js              # 생성 API 엔드포인트 (검증 · 등록은 generationRequest 에 넘긴다)
├── services/
│   ├── generationRequest.js    # 생성 요청의 검증 · 작업 기록 · 대기열 등록
│   ├── jobFieldValues.js       # 작업 입력에서 칸마다 값을 읽는 순서
│   ├── queueService.js         # 작업 큐 및 워크플로우 처리 핵심 로직
│   └── comfyUIService.js       # ComfyUI API 통신
└── models/
    ├── Workboard.js           # 작업판(워크플로우 템플릿) 모델
    ├── ImageGenerationJob.js  # 이미지 생성 작업 모델
    └── GeneratedImage.js      # 생성된 이미지 모델
```

## 🎯 1. 사용자 요청 처리 (`routes/jobs.js` → `services/generationRequest.js`)

### 요청 데이터 구조
```javascript
{
  workboardId: "작업판 ID",
  prompt: "이미지 생성 프롬프트",
  negativePrompt: "네거티브 프롬프트",
  aiModel: {key: "모델명", value: "모델파일경로"},
  imageSize: {key: "1024x1024", value: "1024x1024"},
  seed: 12345, // 사용자 지정 시드 (옵션)
  randomSeed: false, // 랜덤 시드 사용 여부
  additionalParams: {
    steps: 28,
    cfg: 8,
    sampler: "euler",
    scheduler: "simple",
    start_image: [{ imageId: "이미지 ID" }] // 작업판의 이미지 칸 — 칸 이름으로 넣는다
  },
  // ... 기타 파라미터
}
```

### 처리 과정
1. **입력 검증**: `workboardId` · `prompt` 확인 (워크플로가 프롬프트를 쓰지 않는 판은 비워도 된다), 작업판을 쓸 수 있는지 판정
2. **작업 데이터 준비**: `inputData` 객체 생성
3. **첨부 확인**: 그 객체의 첨부 칸에 적힌 이미지 · 영상 · 오디오가 요청한 사용자의 것인지 확인 (관리자의 요청은 소유자를 가리지 않는다)
4. **모델 확인**: 판에 모델 칸이 있으면 모델이 지정됐는지 확인
5. **큐 작업 추가**: `addImageGenerationJob()` 호출

`POST /api/jobs/generate` 라우트는 `submitGenerationRequest()` 에 넘기고, 위 검증 · 등록은 `src/services/generationRequest.js` 가 한다.

## 🔧 2. 작업 큐 처리 (`queueService.js`)

### 2.1 작업 초기화
```javascript
const addImageGenerationJob = async (userId, workboardId, inputData) => {
  // 1. Workboard 조회 및 검증
  // 2. ImageGenerationJob 생성 — 입력과, 그때의 작업판의 워크플로 본문 · 실행 명세(runSpec)를 적는다
  // 3. Bull Queue에 작업 추가 — 대기열 항목에는 작업의 식별자만 싣는다
  // 4. 사용량 통계 업데이트
}
```

워커(`processImageGeneration`)는 대기열 항목의 식별자로 시작을 승인받고, 그때 돌려받은 작업 문서에서 입력과 작업판의 사본(워크플로 본문 · 입력 칸 정의 · 출력 종류)을 읽는다 (`src/services/jobRun.js`). 워크플로 본문과 입력 칸 정의는 넣을 때 적어 둔 사본으로 실행된다 — 그 사이 작업판을 고쳐도 대기 중인 작업은 바뀌지 않는다. 다만 시작하기 직전에 "작업 주인이 지금 이 작업판과 서버를 쓸 수 있는가"를 지금 문서로 다시 판정하고(`loadWorkboardForOwner`), 서버의 종류 · 주소 · 키는 실행하는 자리에서 서버 문서에서 읽는다.

### 2.2 워크플로우 데이터 주입
```javascript
const injectInputsIntoWorkflow = async (workflowTemplate, inputData, workboard, uploadedImageMap) => {
  // 핵심 처리 로직 — 첨부는 미리 ComfyUI 에 올린 결과(uploadedImageMap)로 치환한다
}
```

#### A. 값 추출 헬퍼 함수
```javascript
const extractValue = (field) => {
  // 키-값 객체 {key: "표시명", value: "실제값"} 처리
  if (typeof field === 'object' && field?.value !== undefined) {
    return field.value;
  }
  return field || '';
};
```

#### B. 내장 값

| 자리표시자 | 값 |
|---|---|
| `{{##prompt##}}` · `{{##negative_prompt##}}` | 프롬프트 · 부정 프롬프트 |
| `{{##base_model##}}` | 모델 칸의 값 (모델 칸 ↔ `aiModel`) |
| `{{##width##}}` · `{{##height##}}` | 크기 칸(`image_size` · `imageSize`)의 `"WxH"` 에서 나눈 값. 칸이 없으면 판의 크기 기본값, 그것도 없으면 1024×1024 |
| `{{##seed##}}` | 시드 — 아래 |
| `{{##user_id##}}` | 사용자 `_id` 의 SHA-256 앞 8자리 |

`steps` · `cfg` · `sampler` · `scheduler` 같은 값은 내장이 아니다 — 작업판에 그 이름의 입력 칸(과 기본값)을 만들어야 `{{##steps##}}` 처럼 쓸 수 있다. 내장 목록의 정본은 `src/constants/workflowVariables.js` (화면의 자리표시자 안내도 이것을 쓴다).

**시드**: 칸 값 읽기 순서(`jobFieldValues`)로 읽은 `seed` 가 있으면 그 값을 쓴다 (음수는 절댓값. `0` 은 지금 빈 값으로 읽혀 무작위가 된다 — #1508). 없거나 숫자가 아니면 `0` 부터 `Number.MAX_SAFE_INTEGER` 사이의 무작위 정수를 만든다. 쓴 시드는 결과물의 `generationParams.seed` 에 남는다.


#### D-1. 이미지/비디오 필드 자동 플레이스홀더 (#758)

image / video 타입 커스텀 필드는 파일명 플레이스홀더 외에 **첨부 여부 플래그**가 자동 제공된다:

| 플레이스홀더 | 값 | 설명 |
|---|---|---|
| `{{##필드명##}}` | string | ComfyUI 에 업로드된 파일명. image 필드 미첨부 시 흰 PNG 파일명 (#230, 제출 검증 통과용) — 단 `omitInputsUnless` 에 그 칸의 `_attached` 조건이 걸린 칸은 흰 PNG 를 올리지 않고 빈 문자열이 된다 (`bypassUnless` 만 쓴 칸은 흰 PNG 가 올라간다) |
| `{{##필드명_attached##}}` | number `1`/`0` | 사용자가 **실제로 첨부했는지** — 흰 PNG 주입과 무관 |

`comfyui-nodes/vcc-nodes/` 의 **VCC Optional Image** 노드와 조합하면 미첨부 오류 없이
단일 작업판에서 첨부/미첨부를 모두 처리할 수 있다 (분기는 스위치 노드에 `select` 출력 연결).
설치·사용법은 [comfyui-nodes/vcc-nodes/README.md](../comfyui-nodes/vcc-nodes/README.md) 참고.

#### D-2. 조건부 입력 생략 — `_vcc.omitInputsUnless` (#771)

ComfyUI 의 optional 입력은 **키를 넣지 않는 것**이 곧 미사용이다. 노드에 `_vcc` 블록을
두면 치환 결과가 falsy 인 입력 키를 요청 단위로 제거할 수 있다.

```json
"136": {
  "class_type": "MiniMaxH3ReferenceToVideo",
  "inputs": {
    "ref_images.ref_image_0": ["137", 0],
    "ref_images.ref_image_1": ["139", 0]
  },
  "_vcc": {
    "omitInputsUnless": {
      "ref_images.ref_image_1": "{{##ref_image_2_attached##}}"
    }
  }
}
```

| 항목 | 동작 |
|---|---|
| falsy 판정 | `0` `"0"` `""` `false` `null` `undefined` `"false"` `"null"` `"undefined"` `NaN`, 빈 배열. 문자열은 앞뒤 공백을 떼고 소문자로 본다 |
| 적용 시점 | 플레이스홀더 치환 **직후** (조건식이 값으로 평가된 뒤) |
| `_vcc` | 조건 유무와 무관하게 **항상 제거** — ComfyUI 로 넘기지 않는다 |
| 입력 키 | 점이 있어도 (`ref_images.ref_image_1`) **경로가 아닌 리터럴 키** |
| 미지원 | JSON 파싱 실패 시 fallback 문자열 치환 경로 (따옴표 없는 플레이스홀더 사용 시) |

**왜 필요한가** — autogrow 입력(예: H3 참조 이미지 최대 9슬롯)은 요청마다 개수가 달라진다.
미첨부 슬롯에 흰 PNG(#230)를 넣으면 모델이 그걸 참조로 인식하고, 전 슬롯 필수화는 참조
1장만 필요한 요청에 3장을 강요하게 된다. 키를 빼는 것만이 "그 슬롯은 없다" 를 표현한다.

**노드는 직접 지우지 않아도 된다** — 입력 키를 빼면 끊어진 링크의 상류에서 더 이상 참조되지 않는 노드(`LoadImage` 등)를 서버가 거슬러 올라가며 함께 지운다.

**주의** — 필수(required) 입력을 지우면 ComfyUI 제출이 실패한다. optional 입력에만 쓸 것.

### 2.3 워크플로우 JSON 치환 로직

#### A. 재귀적 객체 순회 (이중 Seed 지원)
```javascript
const replaceInObject = (obj, replacements, seedValue = null) => {
  if (typeof obj === 'string') {
    // 플레이스홀더 문자열 치환 ({{##seed##}} 방식)
    const replacement = replacements[obj];
    if (replacement) return replacement.value;
    
    // 부분 문자열 치환
    let result = obj;
    Object.keys(replacements).forEach(key => {
      if (result.includes(key)) {
        // 키는 정규식으로 이스케이프하고, 함수형 치환으로 값의 `$` 패턴을 해석하지 않는다
        result = result.replace(new RegExp(escapeRegex(key), 'g'), () => String(replacements[key].value));
      }
    });
    return result;
  } 
  else if (Array.isArray(obj)) {
    return obj.map(item => replaceInObject(item, replacements, seedValue));
  } 
  else if (obj && typeof obj === 'object') {
    const result = {};
    Object.keys(obj).forEach(key => {
      // 🎲 핵심: 하드코딩된 seed 키 자동 치환 로직
      if (key === 'seed' && seedValue !== null && typeof obj[key] === 'number') {
        console.log(`🎲 Auto-replacing hardcoded seed ${obj[key]} with generated seed ${seedValue}`);
        result[key] = seedValue;
      } else {
        result[key] = replaceInObject(obj[key], replacements, seedValue);
      }
    });
    return result;
  }
  return obj;
};
```

**🎯 Seed 처리 방식 2가지 지원:**
1. **플레이스홀더 방식**: `"seed": "{{##seed##}}"` → 문자열 치환으로 처리
2. **자동 치환 방식**: `"seed": 12345` → 하드코딩된 숫자값 자동 교체

#### B. 처리 방식
1. **JSON 파싱 시도**: `JSON.parse(workflowTemplate)`
2. **재귀 치환**: `replaceInObject()` 호출
3. **실패 시 Fallback**: 문자열 치환 방식

## 🌐 3. ComfyUI API 통신 (`comfyUIService.js`)

### 3.1 워크플로우 제출
```javascript
const submitWorkflow = async (serverUrl, workflowJson, progressCallback) => {
  // 1. UUID 클라이언트 ID 생성
  // 2. WebSocket 을 먼저 연결한다 (실행 이벤트를 놓치지 않게)
  // 3. 연결된 뒤 HTTP POST /prompt 로 워크플로우 제출
  // 4. 완료 시 결과(이미지 · 영상 · 오디오) 다운로드
}
```

### 3.2 실시간 모니터링
- **WebSocket 연결**: `ws://server:8188/ws?clientId={uuid}`
- **진행률 업데이트**: `progress` 이벤트 처리
- **완료 감지**: `executing` 이벤트에서 `node === null`
- **에러 처리**: `execution_error` 이벤트

### 3.3 결과 이미지 처리
```javascript
// 히스토리 조회
const historyResponse = await axios.get(`${serverUrl}/history/${promptId}`);

// 이미지 다운로드
const imageUrl = `${serverUrl}/view?filename=${imageInfo.filename}&subfolder=${imageInfo.subfolder}&type=${imageInfo.type}`;
const imageResponse = await axios.get(imageUrl, { responseType: 'arraybuffer' });
```

## 💾 4. 이미지 저장 및 메타데이터

### 4.1 파일 저장
```javascript
const saveGeneratedMedia = async (jobId, mediaItems, inputData, mediaType, workboard = null) => {   // 이미지 · 영상 · 오디오 공통
  // 1. 파일명 생성: generated_${timestamp}_${index}_${무작위 8자리 hex}.${결과 형식의 확장자}
  // 2. uploads/generated/ 디렉토리에 저장
  // 3. Sharp로 메타데이터 추출
  // 4. MongoDB에 GeneratedImage 문서 생성
}
```

### 4.2 메타데이터 구조
```javascript
{
  filename: "generated_1234567890_0_7931c1d4.png",
  originalName: "ComfyUI_00001_.png",   // ComfyUI 가 준 이름 (없으면 저장 이름)
  mimeType: "image/png",
  size: 1234567, // 바이트
  url: "/uploads/generated/generated_1234567890_0_7931c1d4.png",   // 응답에서는 서명된 /api/files/… 주소로 나간다
  metadata: {
    width: 1024,
    height: 1024,
    format: "png"
  },
  generationParams: {
    prompt: "사용자 프롬프트",
    negativePrompt: "네거티브 프롬프트",
    model: "모델 정보",
    seed: 1234567890, // 실제 사용된 시드
    imageSize: "1024x1024",
    additionalParams: { steps: 28, cfg: 8, ... }
  }
}
```

## 🔍 5. 주요 처리 케이스

### 5.1 Seed 값 처리 시나리오

#### A. 사용자 지정 시드
```javascript
// 입력: inputData.seed = 12345
// 결과: seedValue = 12345
// 워크플로우: 모든 seed 키가 12345로 치환됨
```

#### B. 랜덤 시드
```javascript
// 입력: seed 를 주지 않음 (randomSeed 는 ComfyUI 실행기가 보지 않는다 — seed 가 있으면 그 값을 쓴다)
// 결과: seedValue = 0 ~ Number.MAX_SAFE_INTEGER 사이 무작위 정수 // 예: 4823190477261
// 워크플로우: 모든 seed 키가 랜덤값으로 치환됨
```

#### C. 키-값 객체 시드
```javascript
// 입력: inputData.seed = {key: "고정 시드", value: "99999"}
// 결과: seedValue = 99999
// 워크플로우: 모든 seed 키가 99999로 치환됨
```

#### D. 음수 시드 자동 변환
```javascript
// 입력: inputData.seed = -12345
// 결과: seedValue = 12345 (절댓값으로 변환)
// 로그: "🔄 Converted negative seed -12345 to positive 12345"
```

#### E. 이중 Seed 처리 방식 예제
```javascript
// 워크플로우 입력:
{
  "sampler1": {
    "inputs": {
      "seed": 11111,           // 하드코딩된 seed → 자동 교체
      "steps": 20
    }
  },
  "sampler2": {
    "inputs": {
      "seed": "{{##seed##}}",  // 플레이스홀더 seed → 문자열 치환
      "cfg": "{{##cfg##}}"
    }
  }
}

// 결과 (inputData.seed = 99999):
{
  "sampler1": {
    "inputs": {
      "seed": 99999,           // 자동 교체됨
      "steps": 20
    }
  },
  "sampler2": {
    "inputs": {
      "seed": 99999,           // 플레이스홀더 치환됨
      "cfg": 8
    }
  }
}
```

### 5.2 에러 처리

#### A. 잘못된 시드 값
```javascript
// 입력: inputData.seed = "abc123" (숫자 변환 불가)
// 결과: console.warn() + 랜덤 시드 사용
```

#### B. 워크플로우 JSON 파싱 실패
```javascript
// 결과: fallbackStringReplacement() 사용
```

#### C. ComfyUI 서버 연결 실패
```javascript
// 결과: job.status = 'failed', 에러 메시지 저장
```

## 🎛️ 6. 설정 및 환경변수

### 6.1 Queue 설정
```javascript
// Bull Queue 옵션
{
  removeOnComplete: 50,  // 완료된 작업 50개까지 보관
  removeOnFail: 20,      // 실패한 작업 20개까지 보관
  attempts: 1,           // 자동 재시도는 없다 — 실패한 작업은 사용자가 '재시도' 로 다시 넣는다
}
```

### 6.2 환경변수
- `REDIS_URL`: Redis 연결 URL
- ComfyUI 서버 주소는 환경 변수가 아니라 관리자 화면에서 등록한 서버 문서에서 읽는다 (작업의 실행 명세에 적힌 `serverId`)
- `UPLOAD_PATH`: 파일 업로드 경로

## 🔧 7. 확장 가능한 구조

### 7.1 추가 입력 필드 처리
```javascript
// Workboard.additionalInputFields 배열
[
  {
    name: "customParam",
    type: "number", 
    formatString: "{{##customParam##}}",
    defaultValue: 10
  }
]

// 자동으로 replacements 객체에 추가됨
replacements["{{##customParam##}}"] = { value: 10, type: "number" };
```

### 7.2 새로운 플레이스홀더 추가
1. `src/constants/workflowVariables.js` 의 내장 목록에 더한다 (정본 — 화면의 자리표시자 안내가 이것을 읽는다)
2. `queueService.js` 의 `replacements` 에 값을 더한다 (값은 `jobFieldValues` 로 읽는다)
3. 타입별 변환이 필요하면 구현하고 테스트를 더한다

대개는 내장을 늘리기보다 작업판에 입력 칸을 만들어 `{{##칸 이름##}}` 으로 쓰는 편이 낫다.

## 🚨 8. 주의사항 및 제한사항

### 8.1 Seed 값 범위
- ComfyUI: 64비트 부호없는 정수 (0 ~ 2^64-1, 음수 불가)
- JavaScript: 0 ~ Number.MAX_SAFE_INTEGER 범위에서 생성
- 음수 입력 시: 자동으로 절댓값으로 변환

### 8.2 성능 고려사항
- 큰 워크플로우 JSON 파싱 시 메모리 사용량
- 동시 처리 작업 수 제한 (현재 5개)
- Redis 연결 풀 관리

### 8.3 보안 고려사항
- 워크플로우 템플릿 검증 필요
- 사용자 입력 값 sanitization
- 파일 업로드 크기 및 타입 제한

### 8.4 ComfyUI 호스트 메모리 — 대형 모델 교차 실행 (#825)

**서로 다른 대형 체크포인트를 쓰는 작업판을 번갈아 실행하면 ComfyUI 프로세스가 죽을 수 있다.**
VCC 코드 문제가 아니라 ComfyUI 호스트의 메모리 설정 문제다.

**왜 교차할 때만인가.** 같은 작업판을 연속 실행하면 ComfyUI 의 실행 캐시가 살아 있어
`UNETLoader` 가 아예 호출되지 않는다. 교차할 때만 새 체크포인트를 매핑하고, 그 시점에
**이전 모델이 아직 메모리에 상주**한다. 20GB 모델 둘이면 순간적으로 40GB 가 걸린다.

**메모리 사용량만 보면 안 보인다.** Windows 의 커밋 한도는 `물리 RAM + 페이지 파일` 이고,
Python/torch 가 대형 체크포인트를 적재할 때 요구하는 **커밋량은 실제 상주 사용량보다 훨씬 크다.**
그래서 이런 조합이 나온다:

- 작업 관리자의 메모리 **사용량**은 한가하다 → "메모리 문제 아니네" 로 오판하기 쉽다
- 그런데 **커밋**은 한도에 닿아 있다
- 실패가 `MemoryError` 가 아니라 **access violation** 으로 나타난다 (mmap 페이지 인 실패는
  깔끔한 예외를 못 던진다)

**증상**

```
[INFO] got prompt
Windows fatal exception: access violation

  torch/storage.py     __getitem__
  comfy/utils.py       load_torch_file        ← safetensors mmap 읽기
  comfy/sd.py          load_diffusion_model
  nodes.py             load_unet
```

프로세스가 즉사하므로 ComfyUI 로그가 우리 쪽으로 넘어오지 않는다. 백엔드에는
`⚠️ Polling check failed: timeout` 만 남는다. **ComfyUI 콘솔을 직접 봐야 한다 —
재시작하면 날아간다.**

**확인**

작업 관리자 > 성능 > 메모리 > `커밋됨 XX/YY GB`. 뒤 숫자가 한도이며, 앞 숫자가 거기 닿으면 이 건이다.

**조치**

페이지 파일을 "시스템이 관리" 로 두거나 충분히 크게 잡는다. RAM 이 넉넉하다고 줄이면 안 된다 —
커밋 한도가 곧 RAM 크기로 고정되어 대형 모델 교차를 못 버틴다.

**진단 시 유용한 것**

`ImageGenerationJob.resolvedWorkflowData` 에 ComfyUI 로 보내려고 만든 워크플로가 남는다 (제출하기 직전에 저장한다 — 제출이 실패해도 남고, 저장에 실패해도 실행은 계속된다).
어떤 작업이 어떤 체크포인트를 요청했는지 사후에 정확히 재구성할 수 있다 — #825 조사에서
"모델을 갈라놨는데도 죽는다" 를 확인한 근거가 이것이었다.

---

**작성일**: 2026-01-24 / **마지막 검토**: 2026-05-02 (v1.8.x 기준 적용 범위 명시)  
**버전**: 1.0  
**작성자**: Claude Code Assistant