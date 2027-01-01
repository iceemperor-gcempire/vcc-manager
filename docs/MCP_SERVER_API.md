# MCP Server 도구 호출 명세

VCC Manager MCP 서버가 제공하는 도구(Tool) 목록과 파라미터 명세입니다.

---

## Workboards (작업판)

### `list_workboards`

사용 가능한 작업판 목록 조회. 가장 먼저 호출하여 어떤 생성기가 있는지 확인.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `search` | string | - | 이름/설명 검색 |
| `serverType` | `"ComfyUI"` \| `"OpenAI"` \| `"OpenAI Compatible"` \| `"Gemini"` \| `"d-ice-all"` | - | 서버 타입 필터 |
| `outputFormat` | `"image"` \| `"video"` \| `"audio"` \| `"text"` | - | 출력 포맷 필터 |
| `page` | number | - | 페이지 번호 (기본 1) |
| `limit` | number (max 50) | - | 페이지당 항목 수 (기본 10) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `workboards[].id` | 작업판 ID |
| `workboards[].name` | 작업판 이름 |
| `workboards[].description` | 설명 |
| `workboards[].serverType` | 서버 타입 (ComfyUI / OpenAI / OpenAI Compatible / Gemini / d-ice-all) |
| `workboards[].outputFormat` | 출력 포맷 (image / video / audio / text) |
| `workboards[].server` | 연결된 서버 이름 |
| `workboards[].defaultModel` | 베이스 모델 칸의 기본값 (칸이 없는 판은 `null`). 고를 수 있는 범위는 `get_workboard` 의 `baseModel` |
| `workboards[].usageCount` | 사용 횟수 |
| `pagination` | 페이지네이션 정보 |

---

### `get_workboard`

작업판 상세 정보 조회. `generate` 전에 호출하여 필수 파라미터 확인.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `workboardId` | string | **필수** | 작업판 ID |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `id` | 작업판 ID |
| `name` | 작업판 이름 |
| `description` | 설명 |
| `serverType` | 서버 타입 |
| `outputFormat` | 출력 포맷 |
| `server` | 연결된 서버 이름 |
| `baseModel` | 베이스 모델 칸 안내 — 칸이 없는 판(유틸리티 판 등)은 `null`. 아래 표 참고 |
| `additionalFields[]` | 입력 필드 전부 (`name`, `label`, `type`, `required`, `defaultValue` 등, select 타입은 `options: string[]`). 이미지 크기 같은 선택 칸도 여기 있다 |
| `promptRequired` | 프롬프트 필수 여부 (true) |
| `negativePromptSupported` | 네거티브 프롬프트 지원 여부 (true) |
| `seedSupported` | 시드 지원 여부 (true) |

**`baseModel` 필드** (#1088):

| 필드 | 설명 |
|------|------|
| `field` | 모델 칸 이름 (배포 판은 `base_model`). `generate` 의 `aiModel` 은 이 칸에 들어간다 |
| `required` | 필수 여부 |
| `default` | 기본 모델 — 서버가 보여 주는 파일 경로 그대로 (예: `minimax\…safetensors`). `aiModel` 을 생략하면 이 값 |
| `options` | 고를 수 있는 값이 정해진 판만 — 모델 노출 정책이 화이트리스트인 판은 그 목록, 모델 칸이 select 인 판은 그 선택지 값 |
| `allowedFolders` | 모델 폴더 제한 (#1086). 비어 있지 않으면 이 폴더(하위 포함) 밖의 모델은 서버가 400 으로 거절한다 (이미지 · 영상 · 오디오 판의 `baseModel` 타입 모델 칸 기준 — 선택형(select) 모델 칸이나 텍스트 생성에는 이 검사가 없다) |
| `allowedModelTypes` | 모델 종류 제한 (Civitai 기준 이름). 안내용 — 실행할 때 검사하지는 않는다 |

폴더 안의 전체 모델 목록은 MCP 로 조회할 수 없다 (서버 모델 목록 API 는 MCP 키 허용 범위 밖). 모르면 `aiModel` 을 생략해 기본 모델을 쓴다.

> v4.20 까지의 `aiModel` / `imageSizes` / `stylePresets` / `upscaleMethods` 응답 필드는 v2 에서 없어진 입력 형식을 읽어 늘 비어 있었다. 지금은 `baseModel` 과 `additionalFields` 로 대신한다.

---

## Jobs (작업)

### `generate`

이미지/비디오/오디오 생성 (텍스트 작업판은 [`generate_text`](#generate_text)). 사전에 `get_workboard`로 옵션 확인 필요. `additionalParams` 의 select 필드는 옵션 배열의 문자열(표시 이름)이나 값을 그대로 전달하면 key-value 매핑은 자동 처리. 선택지에 없는 값을 주면 서버가 `지원하지 않는 값입니다: <칸 이름> = <값>` 으로 거절한다 — 기본값으로 바꿔 실행하지 않는다 (숫자 칸의 범위 밖 값도 같다).

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `workboardId` | string | **필수** | 작업판 ID (`list_workboards`에서 확인) |
| `prompt` | string | **필수** | 생성 프롬프트 |
| `aiModel` | string | - | 베이스 모델 파일 경로 — `get_workboard` 의 `baseModel.default`·`options` 와 같은 형식. 생략하면 판의 기본 모델. 판의 모델 칸(`baseModel.field`)에 들어간다. `additionalParams` 로 그 칸을 직접 넣었으면 그 값이 우선하고 응답 `warnings` 에 알린다 |
| `negativePrompt` | string | - | 네거티브 프롬프트 |
| `imageSize` | string | - | (옛 형식) 이미지 크기. 크기 칸(`image_size`)이 있는 판은 `additionalParams` 에 그 칸 이름으로 넣는 것이 기본이다. 여기로 주면 그 칸에 넣어 보낸다 — 선택지의 값이나 표시 이름. `additionalParams` 로 그 칸을 직접 넣었으면 그 값이 우선하고 응답 `warnings` 에 알린다 |
| `stylePreset` · `upscaleMethod` | string | - | 옛 칸 — 기록에만 남고 생성에는 쓰이지 않는다. 판의 칸은 `additionalParams` 로 준다 |
| `seed` | number | - | 특정 시드 번호 |
| `randomSeed` | boolean | - | `seed` 를 주지 않았을 때 무작위 시드를 쓴다 (기본 true). `seed` 를 주면 그 값을 쓴다 — 단 `0` 은 지금 무작위로 바뀐다 (#1508) |
| `additionalParams` | Record<string, string\|number\|boolean> | - | 추가 파라미터 (필드명 → 값). 이름은 그 판의 칸 이름이다 — 판에 없는 이름으로 준 값은 서버가 읽지 않는다 (#1435 — 출력 형식 칸 `output_format` 의 옛 이름 `outputFormat` 만 예외로 읽는다). 안 준 칸은 판의 기본값으로 채운다 — 웹 생성 화면이 미리 채우는 것과 같다 (select 는 기본값, 없으면 첫 선택지). 이미지 타입 필드는 `upload_image`로 획득한 imageId 문자열을 전달하면 자동으로 `{ imageId }` 형식으로 변환됨 |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `jobId` | 생성된 작업 ID |
| `status` | 작업 상태 |
| `message` | 결과 메시지 |
| `defaultsUsed` | 호출자가 안 줘서 판 기본값으로 채운 칸 이름들 (있을 때만) |
| `warnings` | 알릴 것이 있을 때만 — 무시된 입력(`aiModel`·`imageSize` 와 **다른** 값을 그 칸에 함께 보냄. 같은 값이면 알리지 않는다) |

> 크기 칸에 선택지가 있는 판에 선택지 밖의 `imageSize` 만 보내면 서버가 `400` 으로 거절한다. `additionalParams` 에 맞는 크기 칸 값을 함께 보냈다면 그 값을 쓰고 `imageSize` 는 무시하며 `warnings` 로 알린다.

---

### `generate_text`

텍스트 작업판(`outputFormat: "text"` — 채팅·프롬프트 작성기 같은 LLM 판) 실행. 결과 텍스트를 **바로** 돌려준다 (폴링 없음). 웹 화면과 같은 경로라 서버 종류(OpenAI / OpenAI Compatible / Gemini)와 무관하게 동작한다. 텍스트 판을 `generate` 에 넣으면 이 도구를 쓰라는 오류가 난다.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `workboardId` | string | **필수** | 텍스트 작업판 ID (`list_workboards(outputFormat: "text")`, 결과의 `runWith` 가 `generate_text`) |
| `prompt` | string | **필수** | 사용자 메시지 |
| `imageIds` | string[] | - | `upload_image` 로 받은 imageId 들. 작업판에 이미지 칸이 있어야 하고 그 칸의 최대 장수(`get_workboard` 의 `maxImages`)까지. 모델이 이미지 입력(vision)을 지원해야 한다 |
| `model` | string | - | 작업판 기본 모델 대신 쓸 모델 ID |
| `conversationId` | string | - | 이전 결과의 `conversationId` — 같은 대화로 이어간다 (모델은 대화를 시작한 모델 유지) |
| `targetWorkboardId` | string | - | 결과를 프롬프트로 쓸 이미지·영상 작업판 ID. 그 판의 AI 프롬프트 생성 지침이 시스템 프롬프트에 함께 들어간다 — 웹의 "AI 프롬프트 생성" 과 같다. 그 판의 형식(예: H3 의 세 필드 구조)으로 프롬프트를 쓰게 할 때. 이어가기(`conversationId`)에는 쓰이지 않는다 |
| `additionalParams` | Record<string, string\|number\|boolean> | - | 그 밖의 작업판 입력 칸 (예: `system_prompt`). 온도 같은 모델 옵션은 작업판의 추가 LLM 파라미터(`llmExtraParams`)가 정한다 |

작업판 필드의 기본값(모델 등)은 자동으로 채워진다 — 기본값이 있는 칸은 다시 적지 않아도 된다.

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `result` | 생성된 텍스트 |
| `conversationId` | 대화 ID — 이어서 물을 때 전달 |
| `model` | 실제로 쓴 모델 |
| `usage` | 토큰 사용량 |

로컬 LLM 은 몇 분씩 걸릴 수 있다. 서버는 응답을 기다리는 동안 연결을 유지하지만 (서버마다 정한 요청 시간 제한까지), **MCP 클라이언트의 도구 호출 시간 제한**이 더 짧으면 클라이언트 쪽에서 끊길 수 있다.

---

### `continue_job`

완료/실패 작업을 동일 또는 다른 작업판에서 이어가기. 스마트 필드 매칭으로 원본 작업의 파라미터를 대상 작업판에 자동 매핑. 지정한 파라미터만 오버라이드되고 나머지는 원본에서 매칭.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `jobId` | string | **필수** | 원본 작업 ID |
| `targetWorkboardId` | string | - | 대상 작업판 ID (생략 시 원본과 동일) |
| `prompt` | string | - | 프롬프트 오버라이드 (생략 시 원본 사용) |
| `negativePrompt` | string | - | 네거티브 프롬프트 오버라이드 |
| `aiModel` | string | - | 베이스 모델 오버라이드 — 대상 판의 `get_workboard` `baseModel` 기준. 생략하면 대상 판의 같은 이름 모델 칸에 원본 값을 물려준다 — 모델 칸 이름이 다른 판으로 이어 가면 원본 모델이 넘어가지 않을 수 있다 (대상 판의 폴더 제한 밖이면 서버가 거절) |
| `imageSize` | string | - | 이미지 크기 오버라이드 — 대상 판의 크기 칸에 들어간다. `additionalParams` 로 크기 칸을 직접 넣었으면 그 값이 먼저다. 생략하면 원본 작업의 크기를 그대로 쓴다 (대상 판의 선택지에 없는 크기면 그 판의 기본값) |
| `seed` | number | - | 시드 오버라이드 |
| `randomSeed` | boolean | - | ComfyUI 실행기는 이 값을 보지 않는다. `seed` 를 주지 않으면 원본 작업의 시드를 물려받는다 — 새 시드를 원하면 `seed` 를 직접 준다 |
| `additionalParams` | Record<string, string\|number\|boolean> | - | 추가 파라미터 오버라이드 (지정한 키만 오버라이드). 이미지 타입 필드는 imageId 문자열 전달. 직접 준 선택 칸 값이 대상 판의 선택지에 없으면 서버가 거절한다. 원본 작업에서 물려받은 값은 대상 판의 선택지에 표시 이름이나 값으로 맞춰 보고, 맞는 것이 없으면 그 판의 기본값으로 돈다. 빈 값을 주면 대개 판 기본값으로 채운다 (크기 칸은 원본 크기를 다시 쓸 수 있다) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `jobId` | 생성된 작업 ID |
| `status` | 작업 상태 |
| `message` | 결과 메시지 |
| `matching.sourceJob` | 원본 작업 ID |
| `matching.sourceWorkboard` | 원본 작업판 이름. 이 키의 사용자가 지금 접근할 수 없는 판이면 그 판의 식별자이고, `targetWorkboardId` 를 생략한 호출은 원본 판을 여는 데서 거절된다 (`403`) |
| `matching.targetWorkboard` | 대상 작업판 이름 |
| `matching.crossWorkboard` | 크로스 작업판 여부 |
| `matching.matchedFields` | 매칭된 필드 목록 |
| `warnings` | 알릴 것이 있을 때만 — `generate` 와 같다 |

---

### `get_job_status`

작업 상태 확인. `generate` 후 폴링하여 완료 대기.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `jobId` | string | **필수** | 작업 ID (`generate` 결과에서 확인) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `id` | 작업 ID |
| `status` | 작업 상태 (`pending` / `processing` / `completed` / `failed` / `cancelled`) |
| `progress` | 진행률 |
| `prompt` | 프롬프트 |
| `workboard` | 작업판 이름. 이름이 실려 오지 않은 판은 `Unknown` 이다 — 지금 접근할 수 없는 판 · 지워진 판 |
| `createdAt` | 생성 시간 |
| `completedAt` | 완료 시간 |
| `resultImages[]` | 완료 시 생성된 이미지 목록 (`id`, `filename`, `size`) |
| `resultVideos[]` | 완료 시 생성된 비디오 목록 (`id`, `filename`, `size`) |
| `error` | 실패 시 사유 — `message` 와 `code`. 대기하는 동안 작업판을 쓸 수 없게 되어 실행하지 않은 작업은 `code` 가 `WORKBOARD_UNUSABLE` 이다 |

---

### `list_jobs`

내 작업 목록 조회.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `status` | `"pending"` \| `"processing"` \| `"completed"` \| `"failed"` \| `"cancelled"` | - | 상태 필터 |
| `search` | string | - | 프롬프트 · 메모 검색 |
| `page` | number | - | 페이지 번호 (기본 1) |
| `limit` | number (max 50) | - | 페이지당 항목 수 (기본 10) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `jobs[].id` | 작업 ID |
| `jobs[].status` | 작업 상태 |
| `jobs[].prompt` | 프롬프트 (최대 100자) |
| `jobs[].workboard` | 작업판 이름. 이름이 실려 오지 않은 판은 `Unknown` 이다 — 지금 접근할 수 없는 판 · 지워진 판 |
| `jobs[].resultImages` | 생성된 이미지 수 |
| `jobs[].resultVideos` | 생성된 비디오 수 |
| `jobs[].createdAt` | 생성 시간 |
| `pagination` | 페이지네이션 정보 |

---

## Media (미디어)

### `download_result`

생성된 이미지/비디오 다운로드. 모든 응답에 `responseType` 필드가 포함되어 클라이언트가 응답 형식을 판별할 수 있습니다.

- **stdio 모드**: 로컬 디스크에 파일 저장 (`responseType: "file"`)
- **HTTP 모드 (`VCC_BASE_URL_FOR_MCP` 설정 시)**: 미디어에 저장 주소가 있으면 signed URL 반환 (`responseType: "signedUrl"`). 없으면 아래 경로로 내려간다
- **HTTP 모드 (`VCC_BASE_URL_FOR_MCP` 미설정 시)**: 이미지는 base64 인라인 (`responseType: "base64"`), 비디오·오디오는 메타데이터만 반환 (`responseType: "metadata"`)

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `mediaId` | string | **필수** | 미디어 ID (`get_job_status` 결과의 resultImages/resultVideos/resultAudios에서 확인) |
| `mediaType` | `"image"` \| `"video"` \| `"audio"` | **필수** | 미디어 유형 |
| `downloadDir` | string | - | 다운로드 디렉토리 (stdio 모드 전용, 기본: `~/Downloads/vcc` 또는 `VCC_DOWNLOAD_DIR`) |

**`responseType` 값:**

| 값 | 조건 | 설명 |
|---|------|------|
| `signedUrl` | HTTP 모드 + `VCC_BASE_URL_FOR_MCP` 설정 | 이미지·비디오·오디오 모두 signed URL 반환 |
| `base64` | HTTP 모드 + `VCC_BASE_URL_FOR_MCP` 미설정 + 이미지 | base64 인라인 이미지 |
| `metadata` | HTTP 모드 + `VCC_BASE_URL_FOR_MCP` 미설정 + 비디오·오디오 | 메타데이터만 반환 (바이너리 없음) |
| `file` | stdio 모드 | 로컬 디스크에 파일 저장 |

**응답 (stdio 모드 — `responseType: "file"`):**

| 필드 | 설명 |
|------|------|
| `responseType` | `"file"` |
| `saved` | 저장된 파일 경로 |
| `filename` | 파일명 |
| `size` | 파일 크기 (bytes) |
| `mediaType` | 미디어 유형 |

**응답 (HTTP 모드 — `responseType: "signedUrl"`):**

`VCC_BASE_URL_FOR_MCP` 설정 시 이미지·비디오·오디오 모두 동일한 형식으로 signed URL을 반환합니다 (미디어에 저장 주소가 있을 때).

| 필드 | 설명 |
|------|------|
| `responseType` | `"signedUrl"` |
| `filename` | 파일명 |
| `size` | 파일 크기 (bytes) |
| `mediaType` | 미디어 유형 |
| `signedUrl` | 직접 접근 가능한 Signed URL |

**응답 (HTTP 모드 — `responseType: "base64"`):**

`VCC_BASE_URL_FOR_MCP` 미설정 시 이미지에 대해 MCP `image` 콘텐츠 (base64 인라인) + 메타데이터를 반환합니다.

| 필드 | 설명 |
|------|------|
| `responseType` | `"base64"` |
| `filename` | 파일명 |
| `size` | 파일 크기 (bytes) |
| `mediaType` | 미디어 유형 |

**응답 (HTTP 모드 — `responseType: "metadata"`):**

`VCC_BASE_URL_FOR_MCP` 미설정 시 비디오·오디오에 대해 메타데이터만 반환합니다.

| 필드 | 설명 |
|------|------|
| `responseType` | `"metadata"` |
| `filename` | 파일명 |
| `size` | 파일 크기 (bytes) |
| `mediaType` | `"video"` \| `"audio"` |
| `note` | `VCC_BASE_URL_FOR_MCP` 설정 안내 메시지 |

---

### `upload_image`

base64 인코딩된 이미지를 VCC 서버에 업로드. 반환된 `imageId`를 `generate`/`continue_job`의 `additionalParams`에서 이미지 타입 필드 값으로, 또는 `generate_text` 의 `imageIds` 로 사용.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `data` | string | **필수** | base64 인코딩된 이미지 데이터 (data URI prefix 제외). 내용은 PNG · JPEG · WebP 여야 한다 — 다른 형식의 내용은 서버가 거절한다. 원본 크기는 서버의 업로드 상한(기본 30MB)까지다 (HTTP 모드의 요청 본문 상한은 45MB) |
| `filename` | string | - | 파일명 (기본: 형식에 따라 `upload.png` · `upload.jpg` · `upload.webp`) |
| `mimeType` | `"image/png"` \| `"image/jpeg"` \| `"image/webp"` | - | MIME 타입 (기본: image/png) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `imageId` | 업로드된 이미지 ID |
| `filename` | 파일명 |
| `size` | 파일 크기 (bytes) |
| `width` | 이미지 너비 (px) |
| `height` | 이미지 높이 (px) |

**사용 예시:**

```
1. upload_image(data: "iVBOR...") → imageId: "abc123"
2. generate(workboardId, prompt, additionalParams: { "referenceImage": "abc123" })
   또는 텍스트 작업판: generate_text(workboardId, prompt, imageIds: ["abc123"])
   → 이미지 타입 필드가 자동으로 { imageId: "abc123" } 형식으로 변환됨
```

---

## Projects (프로젝트)

### `list_projects`

사용자의 프로젝트 목록 조회. 파이프라인 호출 전에 `projectId` 를 얻기 위해 가장 먼저 호출.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `search` | string | - | 이름/설명 검색 |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `projects[].id` | 프로젝트 ID |
| `projects[].name` | 프로젝트 이름 |
| `projects[].description` | 설명 |
| `projects[].isFavorite` | 즐겨찾기 여부 — 지금은 늘 `false` 로 온다 (알려진 문제, #1508) |
| `projects[].createdAt` | 생성 시각 |
| `projects[].counts` | (있을 때만) 콘텐츠 카운트 |

---

## Pipelines (파이프라인)

### `list_pipelines`

프로젝트에 속한 파이프라인 목록.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `projectId` | string | **필수** | 프로젝트 ID (`list_projects` 로 획득) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `pipelines[].id` | 파이프라인 ID |
| `pipelines[].name` | 이름 |
| `pipelines[].description` | 설명 |
| `pipelines[].stepCount` | 단계 수 |
| `pipelines[].createdAt` / `updatedAt` | 생성 / 수정 시각 |

---

### `get_pipeline`

파이프라인 상세 — 단계 구성, 자동 주입 여부, 사전 입력, 연결 문서, AI 프롬프트 늘려 쓰기.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `projectId` | string | **필수** | 프로젝트 ID |
| `pipelineId` | string | **필수** | 파이프라인 ID |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `id`, `name`, `description` | 파이프라인 메타 |
| `steps[].index` | 단계 순서 |
| `steps[].workboardId` / `workboardName` / `outputFormat` | 단계의 작업판. 이 키의 사용자가 지금 접근할 수 없는 판은 `workboardId` 만 실리고 이름 · 출력 종류가 없다. 지워진 판은 `workboardId` 가 `null` 이고 이름 · 출력 종류가 없다 |
| `steps[].autoInject` | 이전 결과 자동 주입 여부 |
| `steps[].inputs` | 사전 입력 (customField name → value 매핑) |
| `steps[].contextDocIds` | 컨텍스트 문서 ID 들 |
| `steps[].systemPromptDocId` | 시스템 프롬프트 문서 ID |
| `steps[].promptEnhance` | 이미지·영상 단계가 생성 전에 텍스트 판으로 프롬프트를 늘려 쓰는 설정 (#1212). `{ enabled, workboardId, workboardName, inputs, includeImages }`, 설정이 없으면 `null`. 접근할 수 없는 텍스트 판은 `workboardName` 이 없다. 텍스트 판이 지워졌으면 설정이 없을 때처럼 `null` 이다 |
| `steps[].note` | 사용자 메모 |

---

### `run_pipeline`

새 파이프라인 실행 시작. `runId` 를 반환하므로 `get_pipeline_run` 로 폴링.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `projectId` | string | **필수** | 프로젝트 ID |
| `pipelineId` | string | **필수** | 파이프라인 ID |
| `initialPrompt` | string | - | 첫 단계의 초기 프롬프트 (기본: 빈 문자열) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `runId` | 실행 ID (이후 `get_pipeline_run` 인자) |
| `status` | 초기 상태 (`pending`) |
| `startedAt` | 시작 시각 (아직 시작하지 않았으면 만든 시각) |
| `stepCount` | 단계 수 |

---

### `get_pipeline_run`

파이프라인 실행 상태 + 단계별 출력. 완료 / 실패까지 폴링.

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `projectId` | string | **필수** | 프로젝트 ID |
| `runId` | string | **필수** | 실행 ID |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `runId`, `pipelineName` | 실행 메타 |
| `status` | `pending` / `running` / `completed` / `failed` / `cancelled` |
| `startedAt` / `completedAt` / `errorMessage` | 시각 / 오류 |
| `initialPrompt` | 시작 prompt |
| `steps[].index` | 단계 순서 |
| `steps[].workboardName` / `outputFormat` | 단계의 작업판. 지금 접근할 수 없는 판 · 지워진 판은 둘 다 없다 |
| `steps[].status` | 단계 상태 |
| `steps[].errorMessage` | 실패한 단계의 사유 |
| `steps[].imageGenerationJobId` | 이미지 step 의 작업 ID (`get_job_status` 인자). 결과 파일은 `steps[].imageIds` 로 받는다 |
| `steps[].startedAt` / `completedAt` | 단계 시각 |
| `steps[].conversationJobId` | 텍스트 step 의 conversation ID. AI 프롬프트로 늘려 쓴 이미지·영상 step 이면 늘려 쓴 대화 |
| `steps[].textOutput` | 텍스트 step 의 직접 출력 |
| `steps[].imageIds` | 이미지 step 의 결과 image ID 들 |
| `steps[].enhancedPrompt` | AI 프롬프트로 늘려 쓴 step 만 — 생성에 실제로 쓴 프롬프트 |
| `steps[].promptEnhanceFallback` | 늘려 쓴 결과가 비어 원래 프롬프트로 생성했으면 `true` |

**사용 패턴:**
```
1. list_projects → projectId
2. list_pipelines(projectId) → pipelineId
3. run_pipeline(projectId, pipelineId, initialPrompt) → runId
4. get_pipeline_run(projectId, runId) — status 가 completed · failed 가 될 때까지 폴링
5. download_result(mediaId=steps[].imageIds[0], mediaType="image") — 이미지 step 결과 회수
```

---

### `list_pipeline_runs`

프로젝트의 최근 실행 목록 (최신순).

| 파라미터 | 타입 | 필수 | 설명 |
|---------|------|------|------|
| `projectId` | string | **필수** | 프로젝트 ID |
| `pipelineId` | string | - | 특정 파이프라인만 필터 |
| `limit` | number (max 50) | - | 페이지당 항목 수 (기본 20) |
| `page` | number | - | 페이지 번호 (기본 1) |

**응답 필드:**

| 필드 | 설명 |
|------|------|
| `runs[].runId` / `pipelineId` / `pipelineName` | 실행 / 파이프라인 메타 |
| `runs[].status` | 실행 상태 |
| `runs[].startedAt` / `completedAt` | 시각 (시작 전이면 `startedAt` 은 만든 시각) |
| `runs[].stepCount` | 단계 수 |
| `pagination` | 페이지네이션 |
