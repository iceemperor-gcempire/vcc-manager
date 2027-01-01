# VCC Manager API Documentation

VCC Manager 의 REST API 엔드포인트 목록. 모든 요청의 기본 URL 은 `/api` (예: `http://localhost:8136/api/auth/status`). 백엔드의 상태 · 앱 버전은 `/api` 밖의 `GET /health` 다.

인증은 두 가지다 — 요청마다 하나만 쓴다.

- **프로그램**: API 키를 **`X-API-Key: <키>` 헤더로** 보낸다.
- **브라우저 화면**: 로그인하면 서버가 스크립트가 읽지 못하는 쿠키(`vcc_session`, https 설치본은 `__Host-vcc_session`)를 심는다. 로그인 응답의 본문에는 토큰이 없다.

백엔드는 `Authorization` 헤더를 받지 않는다 (401) — 로그인 토큰을 헤더로 보내는 방식은 없앴다 (`Bearer <api_key>` 는 MCP 서버에 붙을 때의 규약이다).
키 없이 보내는 요청(읽기 · 쓰기 모두)은 **`X-VCC-Request: 1` 헤더**가 있어야 한다 (없으면 403). 화면이 붙이는 헤더이고, 다른 사이트가 사용자의 브라우저로 보내는 요청을 막는다. 로그인 · 가입 · 재설정 요청도 같다. 예외는 인증 경로(`/auth/*`)의 읽기(GET · HEAD · OPTIONS — 메일 · 닉네임 중복 확인 포함)와 서명된 `/files/*` 뿐이다. API 키로 보내는 요청에는 필요 없다 — 단 인증 경로의 쓰기(로그인 · 가입 · 재설정)는 키가 있어도 이 헤더가 있어야 한다.
쿠키로 보내는 쓰기 요청에는 **`X-VCC-Session: <번호>`** 도 실어야 한다 — `GET /auth/me` 응답의 `session` 값이다. 지금 쿠키의 로그인과 번호가 다르면 `409 { code: "session_changed" }` 다 (다른 탭에서 로그인이 바뀐 화면이 엉뚱한 계정으로 쓰지 못하게 한다). 인증 경로의 쓰기(로그인 · 가입 · 재설정)는 이 대조를 하지 않는다. 로그아웃은 따로 확인하고, 승인 대기 · 거절된 계정은 번호 없이 로그아웃할 수 있다. 쿠키로 비밀번호를 바꾸면 응답이 새 번호를 준다 (API 키로 바꾸면 `session` 이 없다).
로그인돼 있는지는 `GET /auth/me` 가 답한다. 자세한 인증 정책은 root [CLAUDE.md](../CLAUDE.md) 참고.

> **API 키로 할 수 없는 작업** (#994, #1017, #1061) — 아래는 어떤 키로도 안 되고 로그인 세션에서만 된다. 관리자 계정의 범용 키로 요청하면 `403 이 작업은 API 키로 할 수 없습니다` (관리자 전용 경로에 일반 사용자의 키를 쓰면 그 앞의 관리자 검사에서 `403 Admin access required`, MCP 키는 허용 목록 검사에서 다른 문구의 403).
> 키 관리(`/apikeys`), 계정 삭제(`DELETE /users/account`), 백업 복원의 검증 · 실행(`/admin/backup/restore`, `restore/validate`, `restore/server-validate`) · 서명 URL · 다운로드 · 삭제, 사용자 삭제(`DELETE /admin/users/:id`), 무결성 정리(`/admin/integrity/cleanup-*`).
>
> **관리자 계정의 API 용 키로 되는 것** — 서버 등록·수정·**삭제**, 모델·LoRA 캐시와 동기화 초기화, 작업판·그룹·작업 절차·작업 절차 문서·프롬프트 가이드 수정·**삭제**, **백업 실행**(`POST /admin/backup`), LoRA 전역 설정, 사용자 승인·거절. AI 에게 서버·작업판 등록과 정리를 맡기기 위해서다 (#1017, #1061) — AI 가 서버·작업판을 스스로 등록하도록 ([AGENT_WORKBOARD_SETUP.md](AGENT_WORKBOARD_SETUP.md)). MCP 키로는 안 된다.

## 인증 (Auth)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/auth/google` | Google OAuth 시작 | - |
| `GET` | `/auth/google/callback` | Google OAuth 콜백 — 성공하면 로그인 쿠키를 심고 화면으로 돌려보낸다 (주소에 아무것도 싣지 않는다). 실패 · 승인 대기 · 거절이면 `?error=auth_failed` · `pending` · `rejected` 를 붙인다 | - |
| `GET` | `/auth/me` | 현재 사용자 정보와 로그인 번호(`session`). 쿠키 로그인만 본다 — API 키로는 401 | 쿠키 |
| `POST` | `/auth/logout` | 로그아웃 | - |
| `POST` | `/auth/signup` | 이메일/비밀번호 회원가입 | - |
| `POST` | `/auth/signin` | 이메일/비밀번호 로그인 | - |
| `GET` | `/auth/check-email/:email` | 이메일 중복 확인 | - |
| `GET` | `/auth/check-nickname/:nickname` | 닉네임 중복 확인 | - |
| `GET` | `/auth/status` | 로그인 방식 — `{ googleLogin: boolean }` (Google 로그인이 꺼져 있으면 `/auth/google*` 는 404) | - |
| `POST` | `/auth/forgot-password` | 비밀번호 재설정 이메일 발송 | - |
| `POST` | `/auth/verify-reset-token` | 재설정 토큰 검증 — body `{ token }`. 토큰은 주소가 아니라 본문으로 보낸다 | - |
| `POST` | `/auth/reset-password` | 비밀번호 재설정 실행 — body `{ token, password, confirmPassword }` | - |

## 사용자 (Users)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/users/profile` | 내 프로필 상세 | Yes |
| `PUT` | `/users/profile` | 내 프로필 수정 (닉네임 / `preferences`) | Yes |
| `GET` | `/users/stats` | 내 활동 통계 | Yes |
| `DELETE` | `/users/account` | 회원 탈퇴. 응답의 `filesNotDeleted` 는 지우지 못해 서버 디스크에 남은 미디어 파일의 수다 (#1460) — 0 이 아니면 서버 로그에도 남는다 | Yes |

## API Key

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/apikeys` | 내 API Key 목록 | Yes |
| `POST` | `/apikeys` | API Key 발급 (사용자당 최대 10개). body `{ name, scope }` — `scope` 는 `api`(범용, 기본) 또는 `mcp`(MCP 전용) | Yes |
| `DELETE` | `/apikeys/:id` | API Key 폐기 | Yes |

**키 용도** (#995) — MCP 키(`vccm_` 로 시작)는 MCP 도구가 쓰는 요청만 허용된다: 작업판 조회, 생성(`POST /jobs/generate`) · 텍스트 생성(`POST /jobs/generate-prompt`), 작업 조회(`/jobs/my`, `/jobs/:id`), 결과 조회(`/images/generated|videos|audios/:id`)와 내려받기(`POST …/:id/download`), 이미지 업로드, 프로젝트·파이프라인 조회와 실행. 그 밖의 요청은 `403 이 키는 MCP 용이라 이 작업에 쓸 수 없습니다` 가 난다. 주소의 `:id` 자리는 식별자(24자리 16진수)여야 한다 — 다른 글이면 `403` 이고, 문구가 식별자를 고치라고 알려 준다 (같은 깊이의 다른 주소, 예를 들어 `/workboards/favorites` 도 MCP 키로는 열리지 않는다). 범용 키(`vcc_`)는 계정의 API 전반을 쓴다. 관리자 계정의 범용 키는 구성물 삭제·백업 실행까지 되니 MCP 클라이언트에 넣지 않는다. 어떤 키로도 안 되는 작업은 위 인증 절.

## 서버 (Servers, v1.2.4+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/servers` | 활성 서버 목록. `includeInactive=true`(꺼진 서버까지)는 관리자만 — 다른 사용자가 보내면 `403` | Yes |
| `GET` | `/servers/:id` | 서버 상세 | **Admin** |
| `POST` | `/servers` | 서버 등록 (`serverType`: `OpenAI` / `OpenAI Compatible` / `Gemini` / `ComfyUI` / `d-ice-all`) | **Admin** |
| `PUT` | `/servers/:id` | 서버 수정 | **Admin** |
| `DELETE` | `/servers/:id` | 서버 삭제 | **Admin** |
| `POST` | `/servers/:id/health-check` | 단일 서버 헬스체크 | **Admin** |
| `POST` | `/servers/health-check/all` | 전체 서버 헬스체크 | **Admin** |
| `GET` | `/servers/:id/models` | 서버 모델 목록. 기본 모드(파일 이름 목록)는 **관리자만**이고 ComfyUI 서버에서만 된다 (체크포인트 + diffusion_models — 다른 서버 유형은 `400`). `?refresh=true` 는 두 폴더의 파일 이름을 다시 읽고 해시·Civitai 정보는 그대로 둔다 (#1150). `?detailed=true` 는 서버에서 새로 읽지 않고 저장해 둔 목록을 읽는다 (모델 동기화 `POST …/models/sync` 가 채운다) — 아래 "작업판 맥락" | Yes |
| `GET` | `/servers/:id/loras` | 서버 LoRA 목록 — 아래 "작업판 맥락" | Yes |
| `POST` | `/servers/:id/models/sync` | 모델 동기화 시작 | **Admin** |
| `GET` | `/servers/:id/models/status` | 모델 동기화 상태 — 아래 "동기화 상태" | Yes |
| `POST` | `/servers/:id/loras/sync` | LoRA 동기화 시작 | **Admin** |
| `GET` | `/servers/:id/loras/status` | LoRA 동기화 상태 — 아래 "동기화 상태" | Yes |

**응답에 싣는 칸** (#1437) — 서버 목록은 요청한 사용자에 따라 싣는 것이 다르다.
- 관리자가 아닌 사용자의 `GET /servers` 는 켜진 서버의 `_id` · `name` · `serverType` · `healthCheck.status` · `healthCheck.responseTime` 만 싣는다 (화면의 서버 상태 표시가 쓴다). 서버 주소 · 설명 · 연결 설정 · 점검 시각과 오류 글 · 등록한 사람은 싣지 않는다
- 관리자에게는 서버 문서를 싣는다. 저장된 서버 키(`configuration.apiKey`)는 어느 응답에도 싣지 않는다 — 목록 · 상세와, 등록(`POST /servers`) · 수정(`PUT /servers/:id`)의 응답 `data.server` 모두 같다. 키가 저장돼 있는지는 응답으로 알 수 없다

`GET /servers/:id/models?detailed=true` 의 모델 항목마다 `license` 가 붙는다 (#1073) — 아래 모델 라이선스가 붙은 것이 있으면 `{ licenseId, name, url, commercialUse, note, matchedBy, target }`, 없으면 `null` (화면에는 "라이선스 미등록").

`workboardId` 를 함께 주면 그 작업판의 모델 제한을 서버가 직접 적용한다 (#1086) — 허용 모델 폴더(`allowedModelFolders`), 허용 모델 타입(`allowedModelTypes`, Civitai 분류), 노출 목록(`modelWhitelist`), 로더 폴더(checkpoints / diffusion_models). 제한은 겹쳐 적용되고, 이때 쿼리의 `allowedBaseModels` 는 쓰지 않는다. 응답 `data.restrictions` 에 적용한 제한(`{ folders, modelTypes, whitelist }`)이, `data.availableFolders` 에 폴더 후보가 실린다.

`GET /servers/:id/loras` 도 `workboardId` 를 주면 그 작업판의 허용 LoRA 폴더(`allowedLoraFolders`, #1099)와 노출 목록(`loraWhitelist`)을 겹쳐 적용한다. 응답 `data.restrictions` 는 `{ folders, whitelist }`, `data.availableFolders` 는 LoRA 폴더 후보다. `GET /workboards/:id/lora-models` 응답에도 같은 `restrictions` 가 실린다 (ComfyUI 가 아닌 판은 `{ loraModels: [], message }` 만).

`workboardId` 없이 `allowedFolders` 를 주면 그 폴더(하위 포함)로만 거른다 (#1172). 두 목록 모두 받는다. 작업판 편집의 기본값 선택기가 아직 저장하지 않은 허용 폴더로 거를 때 쓴다.
- 판 저장과 같은 규칙으로 정규화한다(`qwen\`·`Qwen` → `qwen/`). 형식이 틀린 항목은 빼고, 남는 게 없으면 거르지 않는다.
- 응답 `data.restrictions.folders` 에 실제로 적용한 폴더가 실린다.
- `workboardId` 를 함께 주면 판의 저장값이 우선이다.
- 두 목록을 판 없이 볼 수 있는 것은 관리자뿐이다.

**작업판 맥락** (#1431) — 일반 사용자는 서버의 상세 모델 목록(`?detailed=true`)과 LoRA 목록을 **자기가 열 수 있는 작업판을 통해서만** 읽는다. `workboardId` 를 함께 보낸다.
- 판 없이 보내면 `403` 이다 (빈 값 `workboardId=` 도 판 없이 보낸 것으로 읽는다). 관리자는 관리 화면에서 판 없이 읽는다
- 판은 열 수 있는 판(접근할 수 있고 켜져 있다 — 아래 "작업판을 쓸 수 있는지")이고 **그 서버에 연결된 판**이어야 한다. 없는 판은 `404`, 접근할 수 없는 판과 꺼진 판은 `403`, 다른 서버의 판은 `400`("이 서버의 작업판이 아닙니다.")
- 서버가 꺼져 있어도 읽힌다 — 이 조회는 서버의 활성 여부를 보지 않는다
- 관리자에게 판은 문이 아니라 목록을 거르는 기준이다 — 관리자가 이 두 목록에 `workboardId` 를 주면 그 판의 제한이 적용되고, 꺼진 판이어도 된다 (작업 절차 관리 화면의 선택기가 쓴다). 없는 판은 `404`, 다른 서버의 판은 `400` 인 것은 같다. 기본 모드의 모델 목록은 `workboardId` 를 읽지 않는다
- LoRA 목록은 ComfyUI 서버에서만 된다 (다른 서버 유형은 `400`)
- 판정이 서버를 읽는 것보다 먼저다 — 막힌 요청은 그 서버에 대해 아무것도 알 수 없다

**동기화 상태** (`GET /servers/:id/models/status` · `/servers/:id/loras/status`, #1431) — 관리자와, 그 서버에 연결된 판 가운데 열 수 있는 판이 하나라도 있는 사용자가 읽는다 (모델·LoRA 선택기가 진행 표시에 쓴다). 아니면 `403` — 일반 사용자에게는 없는 서버와 식별자 꼴이 아닌 값도 같은 `403` 이다 (관리자에게 없는 서버는 `404`). 서버가 꺼져 있어도 읽힌다. `data.status` 는 `idle` · `fetching`(진행 중) · `completed` · `failed` 다. 실패 사유(`errorMessage`)의 원문은 관리자에게만 싣고, 다른 사용자에게는 "자세한 내용은 관리자에게 문의하세요." 로 바꿔 싣는다.

## 모델 라이선스 (Model Licenses, #1073)

관리자가 라이선스를 등록하고 모델 **폴더나 파일**에 붙인다. 모델 선택기와 생성 화면에 표시된다. 라이선스 조건을 제품에 미리 넣어 두지 않는다 — 원문을 확인한 관리자가 적는다.

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/model-licenses` | 라이선스 목록 (붙인 경로 포함) | Yes |
| `GET` | `/model-licenses/resolve?filename=` | 모델 파일 하나에 붙은 라이선스 — 없으면 `{ success: true, data: { license: null } }` | Yes |
| `POST` | `/model-licenses` | 등록 | **Admin** |
| `PUT` | `/model-licenses/:id` | 수정 (온 필드만) | **Admin** |
| `DELETE` | `/model-licenses/:id` | 삭제 — 붙어 있던 모델은 미등록으로 돌아간다 | **Admin** |

- 본문: `name`(필수, 100자), `url`(http/https, 원문 링크), `commercialUse`(필수, `allowed` / `conditional` / `prohibited`), `note`(한 줄, 200자), `targets`(경로 배열, 50개까지)
- **경로 규칙**: ComfyUI 가 보고하는 모델 경로(로더 폴더 기준 상대 경로). 끝이 `/` 나 `\` 면 폴더 — 그 아래 모든 파일(하위 폴더 포함), 아니면 파일 하나. 구분자·대소문자는 가리지 않는다. 절대 경로·`..` 은 400
- **우선순위**: 파일로 붙인 것 > 깊은 폴더 > 얕은 폴더. `checkpoints` 와 `diffusion_models` 를 가리지 않는다
- 경로 하나는 라이선스 하나에만 — 다른 라이선스가 쥔 경로면 `409` (`data.taken` 에 겹친 경로와 라이선스)
- 서버를 가리지 않고 경로로 붙는다. 서버가 여럿이면 폴더 배치를 맞춘다
- 백업 대상이다. 모델 목록을 다시 동기화하거나 캐시를 비워도 남는다
- 관리자 계정의 API 용 키로도 된다 (MCP 키는 안 된다)

## 작업판 (Workboards)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/workboards` | 열 수 있는 작업판 목록 (페이징·검색) — 접근할 수 있고 켜져 있는 판 (관리자는 접근 그룹과 무관하다). `includeInactive=true`(꺼진 판까지)는 관리자만 — 다른 사용자가 보내면 `403`. `includeAll=true` 는 종류(`workboardType`) 거름만 끈다 — 누가 보내든 접근 범위는 넓히지 않는다 | Yes |
| `GET` | `/workboards/favorites` | 내 즐겨찾기 작업판 (#1216) | Yes |
| `POST` | `/workboards/:id/favorite` | 작업판 즐겨찾기 토글 (#1216) | Yes |
| `GET` | `/workboards/:id` | 작업판 상세 | Yes |
| `GET` | `/workboards/admin/:id` | 작업판 상세 (workflowData 포함) | **Admin** |
| `POST` | `/workboards` | 작업판 생성 (`serverId`, `outputFormat`) | **Admin** |
| `PUT` | `/workboards/:id` | 작업판 수정 | **Admin** |
| `PATCH` | `/workboards/:id/activate` | 작업판 활성화 | **Admin** |
| `PATCH` | `/workboards/:id/deactivate` | 작업판 비활성화 (소프트 삭제) | **Admin** |
| `DELETE` | `/workboards/:id` | 작업판 삭제 | **Admin** |
| `POST` | `/workboards/:id/duplicate` | 작업판 복제 | **Admin** |
| `GET` | `/workboards/:id/export` | 작업판 내보내기 (JSON) | **Admin** |
| `POST` | `/workboards/import` | 작업판 가져오기 — `mode: 'update'` 면 같은 이름의 판을 제자리 갱신 (`dryRun`, 위험 변경 시 `acknowledge` 필요 → 409). 응답 `readiness` 에 대상 ComfyUI 와 맞춘 준비 검사 (`{ checked, issues[], unavailable, skipped }`, #1087 — 막지 않음) | **Admin** |
| `GET` | `/workboards/:id/stats` | 작업판 사용 통계 | **Admin** |
| `GET` | `/workboards/:id/lora-models` | 작업판 LoRA 모델 — 열 수 있는 판이어야 한다. ComfyUI 가 아닌 서버의 판은 빈 목록(`loraModels: []`)이다 | Yes |
| `POST` | `/workboards/:id/lora-models/refresh` | 판에 연결된 ComfyUI 서버의 LoRA 동기화를 시작한다 (`POST /servers/:id/loras/sync` 가 시작하는 것과 같은 동기화). 열 수 있는 판이어야 하고(관리자에게도 꺼진 판은 `403`), ComfyUI 가 아닌 서버의 판은 `400` 이다. 응답은 `{ message, serverId, serverName }` | **Admin** |

**작업판을 쓸 수 있는지** (#1431) — 판을 쓰는 요청은 쓰임에 따라 같은 순서로 판정한다: 있는가 → 접근할 수 있는가 → 판이 켜져 있는가 → 연결된 서버가 있고 켜져 있는가. 앞에서 막히면 뒤의 사정은 알려 주지 않는다 (접근할 수 없는 판은 꺼져 있어도 "접근할 권한이 없습니다"). **접근**은 일반 사용자에게는 접근 그룹이고, 관리자는 그룹과 무관하게 지난다. 판이 켜져 있는가와 서버 조건은 관리자에게도 같다 — 꺼진 판은 관리자에게도 `GET /workboards/:id` 가 `403` 이다 (관리 화면은 `GET /workboards/admin/:id` 로 읽는다).
- **적기** (파이프라인 정의의 단계, 저장하는 글의 작업판 표시, 프로젝트에 걸린 판 목록): 있고 접근할 수 있으면 된다
- **열기** (`GET /workboards/:id` · 작업판의 LoRA 목록(`GET /workboards/:id/lora-models`) · 즐겨찾기에 넣기 · 프로젝트에 걸기 · 대상 작업판 지침 · 일반 사용자가 서버에 딸린 목록에 주는 작업판 맥락): 켜져 있기까지
- **실행** (`POST /jobs/generate` · `POST /jobs/generate-prompt` · 파이프라인과 작업 절차의 단계): 연결된 서버가 있고 켜져 있기까지 — 이미지·영상·글 판 모두 같다
- 판 하나를 고르는 요청의 응답: 없는 판 `404`, 접근할 수 없는 판 `403`, 꺼진 판 `403`, 서버를 쓸 수 없는 판 `400`. 문구는 라우트마다 다르니 상태 코드로 가른다. 식별자 꼴(24자리 16진수)이 아닌 값은 없는 판과 같다. 대문자로 적은 식별자는 같은 판으로 읽고, 저장할 때는 서버가 읽은 꼴로 적는다
- 달리 답하는 곳 (각 절에 적혀 있다): 즐겨찾기에 넣기는 막힌 이유를 가리지 않고 `404`, 파이프라인 정의의 저장은 `400`, 작업 절차의 실행 시작은 `400`(`data.blockedSteps`), 대상 작업판 지침(`targetWorkboardId`)은 식별자 꼴이 아닌 값이 `400`, 저장하는 글은 거절하지 않고 작업판 표시 없이 저장한다
- `POST /jobs/generate` 는 `workboardId` 가 왔는지와 `prompt` · `negativePrompt` 의 자료형만 본 뒤 이 판정을 한다 — 그 뒤의 검사(프롬프트 누락 · 첨부 · 모델 폴더)보다 먼저라, 접근할 수 없는 판에는 프롬프트 없이 보내도 `403` 이다. 글 판을 보내면 `400` 이다
- `POST /jobs/generate-prompt` 는 `workboardId` 와 `inputData.userPrompt` 가 둘 다 왔는지를 먼저 본다 (빠지면 `400`). 그 다음이 이 판정이고, 이미지 · 영상 판을 보내면 `400` 이다
- 저장하는 글(`POST /texts/generated`)의 작업판 표시: 본문(`content`)을 직접 보낸 글은 함께 보낸 `workboardId` 를 적기로 판정하고, 막히면 표시 없이 저장한다. 대화의 메시지를 저장하는 글은 요청의 `workboardId` 를 읽지 않고 그 대화의 작업판을 적는다

**응답에 싣는 칸** (#1437) — 관리자가 아닌 사용자에게 싣는 작업판은 정해 둔 칸만 담는다.
- **카드** (`GET /workboards` 의 한 줄): `_id` · `name` · `description` · `workboardType` · `outputFormat` · `isActive` · `serverId` · `additionalInputFields` · `allowedModelTypes` · `allowedModelFolders` · `modelExposurePolicy` · `modelWhitelist` · `promptGuideIds` · `defaultPrompt` · `defaultNegativePrompt` · `version` · `usageCount` · `createdAt` · `updatedAt`
- **상세** (`GET /workboards/:id`): 카드의 칸에 `promptGeneratorInstructions` 와 서버가 계산해 주는 `omitConditionedFields` · `supportedInputs` 를 더한다
- 붙어 오는 서버(`serverId`)는 `{ _id, name, serverType }`, 프롬프트 가이드(`promptGuideIds[]`)는 `{ _id, title, isActive }` 다
- 입력 칸의 정의(`additionalInputFields[]`)는 입력 폼을 만드는 데 쓰는 칸을 담는다: `name` · `label` · `type` · `required` · `options[]`(`key` · `value`) · `defaultValue` · `placeholder` · `description` · `validation`(`min` · `max` · `maxLength` · `pattern`) · `audioOfVideoField` · `anchorSizeField` · `anchorFitField` · `imageConfig.maxImages` · `videoConfig.maxVideos` · `audioConfig.maxAudios`
- 싣지 않는 것: 워크플로 본문(`workflowData`), 입력 칸의 값을 워크플로에 끼워 넣는 자리의 이름(`additionalInputFields[].formatString`), 서버 주소(`serverUrl` · `serverId.serverUrl`), 만든 사람, 접근 그룹, 모델 서버에 보내는 추가 설정(`llmExtraParams`), LoRA 목록을 거르는 설정(`loraExposurePolicy` · `loraWhitelist` · `allowedLoraFolders` — 걸러진 목록과 적용한 제한은 `GET /workboards/:id/lora-models` · `GET /servers/:id/loras` 응답의 `restrictions` 로 읽는다), 태그
- 관리자에게는 문서의 칸을 그대로 싣는다 (관리 화면 · 구성 스크립트가 쓴다) — `GET /workboards` 는 워크플로 본문과 프롬프트 생성 지침(`promptGeneratorInstructions`)만 빼고, `GET /workboards/:id` 는 워크플로 본문까지. 꺼진 판은 `GET /workboards/admin/:id` 로 읽는다
- **누가 부르든 카드로 싣는 응답**: 즐겨찾기(`GET /workboards/favorites`), 프로젝트에 걸린 판(`GET /projects/:id/workboards`), 대시보드의 작업판 사용량(`GET /dashboard/workboard-usage`)

**다른 문서에 붙어 오는 작업판** (#1437) — 작업 · 대화 · 저장한 글 · 파이프라인 · 실행 기록을 읽는 응답(아래 "이름표가 붙는 자리")에서, 그 문서에 적힌 작업판(`workboardId`)의 자리에는 판의 표시가 붙어 온다. 무엇이 붙는지는 **요청한 사용자가 지금 그 판에 접근할 수 있는가**로 정한다 (위의 "적기" 판정 — 있는가 · 접근할 수 있는가). 문서가 누구의 것이든 같다: 내가 만든 기록이어도, 그 판의 접근 그룹에서 빠진 뒤에는 판의 표시가 붙어 오지 않는다. 관리자는 접근 그룹과 무관하게 붙어 온다.
- 접근할 수 있는 판: 이름표 `{ _id, name, workboardType, outputFormat }`. 꺼진 판도 접근할 수 있으면 붙어 온다
- 접근할 수 없는 판: `{ _id }` — 그 문서에 적혀 있던 식별자뿐이다
- 지워진 판: `null`. 판을 적지 않은 기록은 저장된 그대로다 (칸이 없거나 `null`)
- 가르는 법: `name` 이 실려 있으면 접근할 수 있는 판, 객체인데 `name` 이 없으면 접근할 수 없는 판이다. `null` 은 지워진 판이거나 판을 적지 않은 기록이다 — 응답만으로는 둘을 가르지 못한다
- **이름표가 붙는 자리**
  - 작업의 `workboardId`: `GET /jobs/my` · `GET /jobs/:id` · `GET /projects/:id/jobs`
  - 대화의 `workboardId`: `GET /conversations/my` · `GET /conversations/:id` · `GET /projects/:id/conversations`
  - 채팅 대화의 `workboardId`: `GET /chat/sessions` 의 `sessions[].workboardId` · `GET /chat/sessions/:id` 의 `session.workboardId`. 그 대화에서 만든 작업: `GET /chat/sessions/:id` · `GET /chat/sessions/:id/jobs` 의 `jobs[].workboardId`
  - 저장한 글의 `workboardId`: `GET /texts/generated` · `GET /texts/generated/:id`
  - 히스토리 줄의 `item.workboardId`: `GET /history`. 실행 기록의 줄은 요약이고(`stepStatuses` 등) 단계의 판을 싣지 않는다
  - 실행 기록 단계의 `steps[].workboardId`: `GET /projects/:projectId/pipeline-runs` · `GET /projects/:projectId/pipeline-runs/:runId` · `GET /sequence-runs` · `GET /sequence-runs/:runId`
- **파이프라인 정의의 단계**(`steps[].workboardId`)와 AI 프롬프트 판(`steps[].promptEnhance.workboardId`)에는 이름표보다 많은 칸이 붙는다. 목록(`GET /projects/:projectId/pipelines`)은 이름표에 `description` · `isActive` · `serverId`(저장된 식별자)를 더한다. 한 건 조회(`GET /projects/:projectId/pipelines/:id`)는 거기에 입력 칸의 정의(`additionalInputFields[]` — 위 "응답에 싣는 칸"의 꼴) · `promptGeneratorInstructions` 를 더하고, 연결된 서버가 있으면 `serverId` 자리에 그 서버의 표시 `{ _id, name, serverType }` 를 싣는다
- **저장된 식별자가 실리는 자리** — 아래 응답의 `workboardId` 는 판의 표시가 아니라 그 문서에 적힌 식별자다
  - 파이프라인을 만들고 고치는 응답: `POST /projects/:projectId/pipelines` · `PATCH /projects/:projectId/pipelines/:id` 의 `steps[].workboardId` · `steps[].promptEnhance.workboardId`
  - 실행을 시작하고 다시 돌리는 응답: `POST /projects/:projectId/pipeline-runs` · `POST /projects/:projectId/pipeline-runs/:runId/retry` · `POST /sequence-runs` · `POST /sequence-runs/:runId/retry` 의 `steps[].workboardId`
  - 생성물 한 건 조회(`GET /images/generated/:id` · `/images/videos/:id` · `/images/audios/:id`)에 붙어 오는 작업: `jobId.workboardId`
  - 작업 절차 실행 상세(`GET /sequence-runs/:runId`)에 붙어 오는 작업 · 대화: `steps[].imageGenerationJobId.workboardId` · `steps[].conversationJobId.workboardId`
  - 파이프라인 실행 상세(`GET /projects/:projectId/pipeline-runs/:runId`)에 붙어 오는 정의: `pipelineId.steps[].workboardId` · `pipelineId.steps[].promptEnhance.workboardId`
  - 대화의 대상 판: `targetWorkboardId`
- **작업 절차의 단계**(`GET /sequences` · `GET /sequences/:id` 의 `steps[].workboard`)는 요청한 사용자의 **실행** 판정으로 읽는다. 판정이 판의 문서를 내주면 `{ _id, name, description, outputFormat }` 이다 (한 건 조회는 `serverId`(식별자) · `serverType` · `allowedModelTypes` 까지) — 꺼진 판 · 서버를 쓸 수 없는 판은 접근할 수 있는 판이라 이 꼴로 실리고, 막힌 이유는 그 단계의 `blocked` 에 실린다. 접근할 수 없는 판은 `{ _id }`, 없는 판은 `null` 이다. 관리자의 `?view=manage` 응답은 이 판정을 거치지 않고 단계의 판을 읽는다
- **이 판정이 다루는 것은 응답을 만들 때 판의 문서에서 읽어 붙이는 값이다.** 실행이 자기 기록에 **적어 둔 값**은 판 · 서버 · 프롬프트 가이드에서 온 것이어도 이 판정을 지나지 않는다 — 그 기록을 누가 읽는지 · 어느 칸을 싣는지는 그 기록의 조회가 정한다. 적어 둔 값은 그 뒤에 판의 접근 권한이 바뀌거나 판 · 가이드가 고쳐져도 기록에 남아 있다. 적어 두는 값:
  - 작업: 입력값(`inputData` — `POST /jobs/generate` 요청에 부정 프롬프트가 없으면 판의 기본 부정 프롬프트가, 이미지 크기 값이 비어 있으면 판의 크기 칸 기본값이 적힌다. 판의 그 값이 비어 있지 않을 때다), 입력을 채워 만든 워크플로(`resolvedWorkflowData` — 아래 "작업 응답의 작업판과 워크플로"), 오류 문구(`error.message`). 실행에 쓰려고 적어 두는 판의 사본(워크플로 본문 `workflowData` · 실행 명세 `runSpec`)도 작업 문서에 있다 — 응답에는 싣지 않는다 (아래 같은 제목의 절)
  - 생성물(이미지 · 영상 · 오디오): 생성에 쓴 값(`generationParams`)
  - 대화: 그때 모델에 보낸 메시지(`messages[]` — 시스템 메시지가 여기 든다)와 `targetWorkboardInstructions` · `workboardSystemPrompt` · `worldviewContext` (아래 "`POST /jobs/generate-prompt` — 대상 작업판 지침"), 서버 종류와 모델(`serverType` · `model`), 오류 문구(`error.message`)
  - 저장한 글: 모델(`model`)
  - 실행 기록: 단계의 결과(`steps[].output` — AI 프롬프트로 늘려 쓴 `enhancedPrompt` 포함)와 오류 문구(`error.message` · `steps[].error.message`)
  - 히스토리 색인: 줄의 종류(`mediaType` — 줄을 처음 쓸 때 정한다. 생성 작업의 줄은 그때의 판의 출력 종류를 먼저 본다)와, 생성 작업 · 대화 · 채팅 줄의 검색에 쓰는 글에 든 판 이름. `GET /history?q=` 가 그 글에서 찾고, 그 글은 응답에 싣지 않는다
- 관리자 전용 목록은 이 판정 없이 조회에서 판을 붙여 읽는다: `GET /admin/jobs` 의 `workboardId` 는 `{ _id, name }`, `GET /conversations/all` 의 `workboardId` 는 `{ _id, name, workboardType, outputFormat }` 이다

**작업판 즐겨찾기** (#1216) — 대시보드의 "즐겨찾기 작업판" 칸과 목록·생성 화면의 별 버튼이 쓴다. 프로젝트 즐겨찾기와 같은 `{ success, data }` 형식이다.
- `GET /workboards/favorites` → `data.workboards`(즐겨찾기한 순서), `data.favoriteIds`. 둘 다 생성 화면을 열 수 있는 판만 싣는다 — 활성 판이고 접근 권한이 있어야 한다(관리자도 비활성 판은 빠진다). 비활성이 되거나 권한이 회수된 판은 감추기만 하고 저장해 둔다. 다시 켜지면 그대로 보인다. 지워진 판은 이때 저장 목록에서도 빠진다(판을 지울 때도 모든 사용자의 즐겨찾기에서 빠진다).
- `POST /workboards/:id/favorite` → `data.isFavorite`, `data.favoriteCount`(저장해 둔 개수 — 감춰진 것도 센다). 이미 즐겨찾기한 판이면 판 상태와 관계없이 뺀다. 새로 넣을 때는 활성 판이고 접근 권한이 있어야 하며, 아니면 `404` 다 (없는 판 · 식별자 꼴이 아닌 값도 같다). 지금 보이는 즐겨찾기가 12개면 `400`("즐겨찾기는 최대 12개까지 가능합니다")이다.

**허용 모델 폴더** (`allowedModelFolders`, ComfyUI 작업판, #1086) — 이 폴더(하위 포함) 안의 베이스 모델만 모델 선택 목록에 나오고, 밖의 모델로 들어온 `POST /jobs/generate` · 재시도는 `400` 이다(메시지에 허용 폴더가 나온다). 파이프라인은 실행을 받은 뒤(`201`) 그 단계가 같은 사유로 실패한다. 저장 형태는 `qwen/` — `qwen\`·`Qwen` 처럼 보내도 그렇게 정규화되고, 비교할 때 구분자와 대소문자는 가리지 않는다. 빈 배열이면 제한 없음. 허용 모델 타입은 Civitai 분류라 Civitai 정보가 없는 파일을 판단하지 못한다 — 타입 제한이 있으면 그런 파일은 목록에서 빠지고, 실행 거절은 하지 않는다.

**기본 프롬프트 · 기본 부정 프롬프트** (`defaultPrompt` · `defaultNegativePrompt`, #1262) — 웹 화면이 새 작업을 열 때 프롬프트·부정 프롬프트 칸에 채워 넣는 값이다. 모델 제공자가 권하는 품질 태그·부정 프롬프트를 여기 둔다. `POST /jobs/generate` 에서 `negativePrompt` 를 **보내지 않으면** 판의 기본 부정 프롬프트로 생성하고 작업 기록에도 그 값이 남는다. 빈 문자열(`""`)을 보내면 부정 프롬프트 없이 생성한다. `prompt` 는 보낸 그대로 쓴다 — 기본 프롬프트가 자동으로 붙지 않으므로, 품질 태그가 필요하면 작업판 조회로 받은 `defaultPrompt` 를 앞에 붙여 보낸다. 두 값은 작업판 내보내기·`sync-workboards` 에 함께 실린다.

**허용 LoRA 폴더** (`allowedLoraFolders`, ComfyUI 작업판, #1099) — 규칙은 허용 모델 폴더와 같다. 이 폴더(하위 포함) 안의 LoRA 만 LoRA 선택 목록에 나오고, 프롬프트의 `<lora:이름:가중치>` 태그가 폴더 밖 파일을 가리키거나 `lora` 타입 입력 칸의 값이 폴더 밖 파일이면 `POST /jobs/generate` · 재시도는 `400` 이고 파이프라인은 그 단계가 실패한다 (빈 칸은 LoRA 를 걸지 않으므로 검사하지 않는다). 태그는 LoRA 태그 로더(`LoraTagLoader`)와 같은 규칙으로 파일에 맞춘다 — 서버 LoRA 목록(정렬 순)에서 파일 이름이 태그 이름으로 시작하는 첫 파일. 캐시에서 찾지 못한 태그는 통과시킨다. 계열이 다른 LoRA 는 ComfyUI 가 오류 없이 무시하므로, 짝이 정해진 판은 폴더로 묶어 둔다.

**생성 직전 재검사** (#1456) — 작업을 저장하기 전 현재 작업판의 제한과 저장 형식의 입력을 다시 검사한다. 작업 절차와 파이프라인에도 필수 첨부, 영상 오디오, 이미지 방향 검사가 적용된다. 모델 칸이 없는 판도 `aiModel`을 받을 수 있으며 작업판의 모델 제한을 따른다.

- `loraExposurePolicy=whitelist`이면 선택기로 표시하거나 LoRA 입력 칸으로 실행하는 파일에 허용 목록을 적용한다. 직접 작성한 프롬프트 태그는 이 목록으로 제한하지 않는다. 태그의 폴더 검사는 서버 캐시로 확인 가능한 범위에서만 동작한다. 기본 LoRA도 허용 목록과 폴더 제한을 따른다. API와 MCP에서 `additionalParams.pinned_lora`를 생략하면 작업판 기본 파일을 쓰고, 파일명을 보내면 교체하고, 빈 문자열을 보내면 이번 생성에서 해제한다.
- 일반 입력을 직접 연결한 로더의 `unet_name`, `ckpt_name`, `model_name`(업스케일·CLIP·VAE·ControlNet 제외), `lora_name`도 치환 후 검사한다. 커스텀 노드 내부에서 계산하는 경로는 판정할 수 없다.

**입력 칸의 허용 값** (#1163) — 이미지·영상·오디오 생성에서 `select` 칸은 선택지(`options[].value`) 안의 값만 받고, `number` 칸은 숫자와 판이 정한 범위(`validation.min` · `max`)만 받는다. 밖의 값으로 들어온 `POST /jobs/generate` 와 작업 재시도는 `400` 이다(`지원하지 않는 값입니다: <칸 이름> = <값>`). 파이프라인은 실행을 받은 뒤 그 단계가 같은 메시지로 실패한다. 작업 절차는 실행자가 보낸 노출 칸의 값을 시작 전에 검사해 `400` 과 `data.errors` 로 거절하고, 잠금 · 기본값으로 들어간 값은 그 단계가 실패한다. 기본값으로 바꿔 실행하지 않는다. 선택지 값은 글자지만 숫자로 보내도 된다(`4` 와 `"4"` 는 같다). 표시 이름(`options[].key`)은 값이 아니다. 칸을 보내지 않으면 판 기본값으로 돌고, 그 기본값도 같은 검사를 받는다 — 선택지에서 기본값을 뺐다면 기본값도 함께 고친다. 빈 값 대신 OpenAI 이미지 판의 기본값이 쓰이면 그 값을 검사한다. 판의 선택지를 줄이면 그 전에 만든 작업의 재시도도 막힌다 — 값을 고쳐 새로 만든다. 선택지 없는 `select`도 객체와 배열을 거절한다. 글자 칸과 텍스트 작업판은 이 값 범위 검사를 하지 않는다 (작업 절차의 노출 칸은 예외 — 선택지가 없는 `select` 칸에 빈 값이 아닌 값을 보내면 거절한다). 모델 · LoRA 칸은 위의 폴더 규칙을 따른다.

## 프롬프트 가이드 (Prompt Guides, #766)

모델별 프롬프트 작성 가이드. 작업판에 연결하면(`promptGuideIds`) 그 판으로 프롬프트를 만들 때 본문이 모델에 함께 보내진다. 소유자가 없는 전역 문서이고, 누구에게 적용되는지는 연결된 작업판의 접근 그룹이 정한다.

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/prompt-guides` | 켜진 가이드 목록. `includeInactive=true`(꺼진 가이드까지)는 관리자만 — 다른 사용자가 보내면 `403` | Yes |
| `GET` | `/prompt-guides/:id` | 가이드 한 건 | Yes |
| `POST` | `/prompt-guides` | 등록 (`title` · `content` 필수) | **Admin** |
| `PUT` | `/prompt-guides/:id` | 수정 (온 칸만) | **Admin** |
| `DELETE` | `/prompt-guides/:id` | 삭제 — 연결된 작업판이 있으면 `400` (`data.linkedWorkboards`) | **Admin** |

**응답에 싣는 칸** (#1437)
- 관리자: 목록은 본문을 빼고 길이(`contentLength`)를 싣고, 한 건 조회는 본문(`content`)까지 싣는다
- 관리자가 아닌 사용자: 목록 · 한 건 모두 `{ _id, title, isActive }` 만 싣는다. 본문은 모델에 보내는 글이라 가이드의 응답으로 읽어 주지 않는다 — 그 가이드가 연결된 판을 쓸 때 서버가 적용한다. 작업판 응답의 `promptGuideIds[]` 도 같은 꼴이다
- 적용된 본문은 그 대화의 시스템 메시지에 들어가 대화 기록에 남는다 — 대화 기록은 대화 주인이 읽는다 (아래 "`POST /jobs/generate-prompt` — 대상 작업판 지침")

## 작업 (Jobs)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `POST` | `/jobs/generate` | 이미지 · 비디오 · 오디오 생성 요청 (성공 `201 { message, job: { id, status, progress, createdAt } }`) | Yes |
| `POST` | `/jobs/generate-prompt` | AI 프롬프트 생성 (텍스트 출력) | Yes |
| `GET` | `/jobs/my` | 내 작업 목록 | Yes |
| `GET` | `/jobs/:id` | 작업 상세 | Yes |
| `DELETE` | `/jobs/:id` | 작업 삭제 | Yes |
| `POST` | `/jobs/bulk-delete` | 선택 삭제 — `{ ids[], deleteContent }` (≤200, 건별 결과·합계 반환, 처리중은 건너뜀. 남의 작업은 관리자만 지울 수 있고 일반 사용자는 건너뜀 — `/history/bulk-delete` 는 관리자도 자기 것만) | Yes |
| `POST` | `/jobs/:id/retry` | 실패 작업 재시도 | Yes |
| `POST` | `/jobs/:id/cancel` | 진행 중 작업 취소 | Yes |
| `PATCH` | `/jobs/:id/memo` | 작업 메모 저장 — `{ memo }` ≤100자, 빈 값이면 삭제 (본인/admin) | Yes |
| `GET` | `/jobs/queue/stats` | 큐 상태 조회 | Yes |

**작업 응답의 작업판과 워크플로** (#1437)
- 작업을 읽는 응답(`GET /jobs/my` · `GET /jobs/:id` · `GET /projects/:id/jobs` · `GET /history` · 채팅 대화의 작업 `GET /chat/sessions/:id` 의 `jobs[]`)의 `workboardId` 자리에는 요청한 사용자가 지금 접근할 수 있는 판의 이름표가 붙어 온다 — 접근할 수 없는 판은 `{ _id }`, 지워진 판은 `null` 이다 (작업판 절의 "다른 문서에 붙어 오는 작업판"). 생성물 한 건 조회에 붙어 오는 작업(`jobId`)의 `workboardId` 는 저장된 식별자다
- 작업을 만들 때 적어 둔 **판의 워크플로 본문**(`workflowData`)과 **실행 명세**(`runSpec` — 워커가 읽는 값: 그때의 판의 입력 칸 정의 · 출력 종류 · 서버의 식별자, 첨부를 읽을 수 있는 소유자 범위)는 작업의 응답에 싣지 않는다 — 작업 스키마가 응답으로 나갈 꼴에서 빼고, 관리자의 응답과 생성물 한 건 조회에 붙어 오는 작업(`jobId`)에서도 같다. 백업 파일에는 들어 있다 (백업의 서명 링크 발급 `POST /admin/backup/:id/signed-url` 과 내려받기 `GET /admin/backup/download/:id` 는 관리자의 로그인 세션에서만 된다)
- **입력을 채워 만든 워크플로**(`resolvedWorkflowData`)는 판의 워크플로에 그 작업의 입력을 채운 것이다. 적는 자리는 둘이다 — ComfyUI 에 보내기 직전(만든 워크플로), 채운 글이 JSON 으로 읽히지 않아 실패했을 때(그 글). 이 칸이 없는 작업도 있다. **이 칸을 읽으면 판의 워크플로를 읽게 된다.** 이 칸을 싣는 응답: 작업 한 건 조회(`GET /jobs/:id` — 작업 주인과 관리자가 읽는다), 생성물 한 건 조회의 `jobId`(`GET /images/generated/:id` · `/images/videos/:id` · `/images/audios/:id` — 그 생성물의 주인과 관리자가 읽는다), 관리자의 작업 목록(`GET /admin/jobs`). `GET /jobs/my` · `GET /projects/:id/jobs` · `GET /history` 의 작업에는 두 워크플로 칸이 없다

### `POST /jobs/generate` 요청 예시

선택 사항인 `projectId`에는 `GET /projects`에서 확인한 프로젝트 ID를 넣습니다. 서버는 읽기 권한을 확인하고 프로젝트 태그를 기존 `tags`에 더해 작업과 결과물에 적용합니다. ID 형식이 잘못되면 400, 없거나 읽을 수 없으면 404를 반환합니다. 지정하지 않으려면 이 키를 생략하세요.

```json
{
  "workboardId": "...",
  "prompt": "a beautiful landscape",
  "aiModel": { "key": "model_name", "value": "model_path.safetensors" },
  "imageSize": { "key": "1024x1024", "value": "1024x1024" },
  "seed": 12345,
  "additionalParams": {
    "steps": 30,
    "cfg": 7,
    "referenceImage": "<imageId>"
  }
}
```

- 작업판의 입력 칸은 `additionalParams` 에 **칸 이름**으로 넣는다 (`GET /workboards/:id` 의 `additionalInputFields[].name`, 배포 판의 모델 칸은 `base_model`, 크기 칸은 `image_size`)
- **칸 값은 그 자리에서만 읽는다** (v5, #1435). 본문 최상위에서 작업 입력으로 읽는 것은 내장 입력(`prompt` · `negativePrompt` · `aiModel` · `imageSize` · `seed` · `randomSeed` · `stylePreset` · `upscaleMethod` · `referenceImageMethod` · `tags`)뿐이다 — 그 밖의 이름으로 적은 값(칸 이름 등)은 읽지 않고 작업 기록에도 남지 않는다 (없앤 입력 `referenceImages` 는 값이 실려 있으면 아래대로 거절한다). `additionalParams` 에 그 판에 없는 이름으로 적은 값은 작업 기록에 남기만 하고 검사 · 실행에 쓰이지 않는다 (둘 다 오류가 아니다). 하나만 다르다 — 출력 형식 칸(`output_format`)이 있는 판은, 그 칸을 보내지 않았을 때 옛 이름 `additionalParams.outputFormat` 의 값을 그 칸의 값으로 읽는다 (#943). 모델 서버에 넘기는 값(OpenAI 이미지 판의 품질 · 출력 형식 · 배경 · 장 수 `n`, Gemini 판의 해상도 등)도 그 판에 그 이름의 칸이 있을 때 그 칸의 값으로 넘긴다 — 칸이 없는 판은 서버의 기본값이고, 장 수는 한 장이다
- top-level `aiModel` 은 그 판의 모델 칸(`type: baseModel`) 값으로, `imageSize` 는 크기 칸(`image_size`, 그 이름의 칸이 없으면 옛 표기 `imageSize` 인 칸) 값으로 받는다 (#1174). 같은 칸을 `additionalParams` 로도 보내면 **칸 값이 먼저**다 — 칸 값이 비었으면(빈 글 · `null`) top-level 값을 쓴다
- 칸을 아예 보내지 않으면 판 기본값을 쓴다. **모델 칸은 예외다** — 이 API 는 모델 칸의 기본값으로 대신하지 않는다. 모델 칸이 있는 판에 `aiModel` 과 모델 칸 값을 모두 보내지 않으면 `400` 이다 (MCP 의 `generate` 는 판 기본값을 채워 보낸다). 모델 칸 · 크기 칸이 아닌 칸에 빈 글 · `null` 을 (`{ key, value }` 로 싸지 않고) 보내면: ComfyUI 판은 그 칸을 비운 것으로 넣는다 (글 · 선택 칸은 빈 글, 숫자 칸은 0, 스위치 칸은 꺼짐 — 판 기본값으로 바꾸지 않는다). OpenAI 이미지 판은 `null` 로 보낸 칸을 판 기본값으로 읽고, 품질 · 출력 형식은 빈 글도 판 기본값으로 읽는다 (장 수 칸은 빈 값이면 한 장이다)
- 선택지가 있는 선택 칸과 숫자 칸의 값(보내지 않았을 때의 판 기본값 포함)이 선택지 · 범위 밖이면 `400` 이다. 모델 칸 · 크기 칸이 아닌 칸은 빈 값으로 보내면 이 검사를 하지 않는다 (모델 칸 · 크기 칸의 빈 값은 보내지 않은 것이라, top-level 값이나 판 기본값을 검사한다). `{ key, value }` 는 한 겹만 벗겨 읽는다
- 모델 칸 · LoRA 칸의 값은 파일 이름 하나를 문자열로 (또는 `{ key, value }` 의 `value` 로) 보낸다. 폴더 제한이 있는 판에서 배열 · 객체로 보내면 `400` 이다. 종류가 `baseModel` 인 칸이 둘 이상인 판은 그 칸마다 판의 모델 제한을 본다
- 부정 프롬프트 · 시드 · 프롬프트는 top-level 의 `negativePrompt` · `seed` · `prompt` 로 보낸다
- 크기를 보내지 않으면(빈 값 포함) **판의 크기 칸 기본값**으로 생성한다. 판에 크기 칸이나 기본값이 없으면 ComfyUI 판은 `1024x1024` 다 (#1221 — 전에는 `512x512` 로 떨어졌다). 판의 크기 칸 기본값으로 생성했으면 작업 기록의 `imageSize` 에도 그 값이 적힌다 (판에 크기 칸 · 기본값이 없어 `1024x1024` 로 생성한 작업의 기록에는 크기가 비어 있다)
- 문자열과 `{ key, value }` 형태 둘 다 받는다 (`value` 를 쓴다)
- 이미지 · 영상 · 오디오는 그 판의 첨부 칸(`type` 이 `image` · `video` · `audio` 인 칸)에 미디어 id 로 넣는다 — `additionalParams` 에 `{ "칸 이름": [{ "imageId": "<id>" }] }` (영상은 `videoId`, 오디오는 `audioId`). 요청한 사용자가 올렸거나 만든 미디어의 id 다 (관리자의 요청은 소유자를 가리지 않는다)
- **최상위 `referenceImages` 는 v5부터 받지 않는다** (#1422). 그 칸은 없거나 `null` · 빈 배열(`[]`)일 때 받는다. 그 밖의 값이 실린 요청은 `400` 이고(작업판 판정 · 프롬프트 확인 · 글 작업판 확인 다음에 본다), 옮기는 법이 응답의 `message` 에 적혀 온다. 이미지는 위처럼 판의 이미지 칸에 넣는다 — 이미지 칸의 이름이 `referenceImages` 인 판도 `additionalParams.referenceImages` 로 보낸다
  - 재시도(`POST /jobs/:id/retry`)도 같은 판정을 지난다: 그 칸에 값이 저장된 옛 작업은 `400` 이다 (작업이 있는지 · 권한 · 실패 상태 · 재시도 횟수를 본 다음이다). 그 작업의 입력으로 새 생성 요청을 보내면 된다 — 이미지는 판의 이미지 칸으로
- **재시도는 작업 주인이 지금 그 작업판을 실행할 수 있을 때 받는다** (#1452). 누가 누르든(관리자 포함) 작업 주인 기준이다 — 새 작업의 주인도 그 사람이다. 막히면 생성 요청과 같은 상태 코드로 거절한다: 없는 판 `404`, 주인이 쓸 수 없는 판 · 꺼진 판 `403`, 서버를 쓸 수 없는 판 `400`. 작업판의 판정 · 입력의 사전 검사 · 대기열에 넣는 자리에서 거절된 재시도는 재시도 횟수를 쓰지 않는다
- **대기 중인 작업은 실행 직전에 다시 확인한다** (#1452). 작업을 넣은 뒤 작업 주인이 그 판을 실행할 수 없게 됐으면 — 접근 그룹에서 빠졌다 · 판이나 서버가 꺼졌다 · 판이 다른 서버로 옮겨졌다 · 계정의 승인이 풀렸다 — 실행하지 않고 실패로 끝낸다. 실패 사유(`error`)의 `code` 는 `WORKBOARD_UNUSABLE` 이고 `message` 는 이유마다 고정된 안내다 (판의 이름은 싣지 않는다). 이 확인은 작업을 모델 서버에 넘기기 전에 한다 (넘긴 뒤의 작업은 이 확인의 대상이 아니다)
- **`prompt` · `negativePrompt` 는 글이다** (#1460). 목록 · 객체 · 수로 보내면 `400` 이다. 그 밖의 입력 값도 워크플로에는 글 · 수 · 참거짓으로만 들어간다 — 목록이나 객체가 워크플로의 자리 전체를 대신하게 되는 입력(예: 모델 입력 항목이 없는 작업판에 보낸 `aiModel` 의 목록)은 실행할 때 실패한다 (`error.code` 는 `WORKFLOW_VALUE_SHAPE`)
- **500 응답의 문구** (#1460): 일반 사용자가 받는 500 응답의 `message` 는 대개 `Internal Server Error` 이고, 가입 · 로그인처럼 정해 둔 한국어 문구를 쓰는 경로도 있다 (`NODE_ENV=production` 기준 — 개발 모드의 공통 오류 처리기는 원문을 싣는다). 서버 안에서 난 오류의 글은 응답에 싣지 않고 서버 로그에 남긴다. 관리자 전용 주소의 500 응답에는 오류의 글이 실릴 수 있다 (고정 문구를 쓰는 주소도 있다)
- **모델 서버가 돌려준 결과물은 이미지 · 영상 · 오디오로 정해 둔 형식일 때만 저장한다** (#1460). 그 밖의 형식의 결과물은 저장하지 않고, 하나도 저장하지 못한 작업은 실패한다 (`error.code` 는 `RESULT_NOT_SAVED`). 파일 주소(`/api/files/…`)는 정해 둔 확장자가 아닌 파일을 내려받기(`Content-Disposition: attachment`)로 답한다
- **생성이 끝난 뒤 결과를 저장하기 전에 작업의 상태(취소 · 삭제 여부)를 읽는다.** 세 번 읽지 못하면 결과를 저장하지 않고 작업이 실패한다 (#1460, `error.code` 는 `JOB_STATE_UNREADABLE`)
- **작업에 첨부한 파일을 실행할 때 읽지 못하면 그 작업은 실패한다** (#1427) — 넣은 뒤에 그 파일이 지워졌거나 쓸 수 없게 된 경우다. 첨부를 빼고 실행하지 않는다. 실패 사유(`error`)의 `code` 는 `ATTACHMENT_UNREADABLE`(읽지 못했다) · `ATTACHMENT_UPLOAD_FAILED`(읽은 파일을 ComfyUI 에 올리지 못했다)이고, `message` 에는 어느 입력 항목인지만 적힌다. 첨부하지 않은 입력 항목은 전과 같다 (이미지 항목은 흰 이미지로 채운다)
  - 파이프라인의 생성 단계(이미지 · 영상 작업판의 단계) 입력(`steps[].inputs`)에 그 이름으로 적힌 값은, 판에 그 이름의 칸이 있으면 그 칸의 값이다 (칸의 종류는 가리지 않는다). 그런 칸이 없는 판의 단계에 그 이름으로 값이 실려 있으면(없음 · `null` · 빈 배열은 값으로 치지 않는다) 그 단계가 같은 안내로 실패한다 — 프롬프트를 늘려 쓰는 모델 호출보다 먼저 멈춘다. 정의에서 그 값을 빼고, 단계에 정해 둘 이미지는 판의 이미지 칸 이름으로 다시 적어 저장한다 (`steps[].inputs` 에 `{ "칸 이름": [{ "imageId": "<id>" }] }`). 자동 주입이 켜진 단계는 앞 단계가 이미지를 내면 그 이미지가 첫 이미지 칸의 값을 대신한다. 화면의 편집기는 이미지 칸의 값을 받지 않는다 — 칸 목록이 응답에 실린 판의 단계에서, 불러올 때 옛 값을 빼고 알린다 (알림이 뜬 단계의 그 값은, 저장되면 정의에서 빠진다)
  - 작업 절차는 실행할 때 단계 입력을 판의 칸으로 만든다 — 판에 그 이름의 칸이 없으면, 정의나 실행 기록에 그 이름으로 적힌 값은 단계 입력에 실리지 않는다 (그 값 없이 실행된다)
  - 이미지 칸이 없는 판에서 참조 이미지를 쓰려면 관리자가 판에 이미지 칸을 만든다. ComfyUI 판은 워크플로가 그 칸을 읽어야 한다 (`{{##칸 이름##}}` — `docs/COMFYUI_WORKFLOW_AUTHORING.md`)

`workboardId` 의 `serverId.serverType` 와 `outputFormat` 으로 백엔드의 `SERVICE_MAP` 이 dispatch 한다 (v1.8.0).

### `POST /jobs/generate-prompt` — 대상 작업판 지침

`targetWorkboardId` 에 이미지·영상 작업판 id 를 주면, 그 판의 AI 프롬프트 생성 지침(`promptGeneratorInstructions`)이
시스템 프롬프트의 `[대상 작업판 지침]` 층으로 들어간다. 텍스트 판의 `system_prompt` 를 덮어쓰지 않는다 — 순서는
`[프롬프트 가이드]` → `[대상 작업판 지침]` → `[작업 지침]` → `[배경 / 사전 컨텍스트]`.

- 대상 판도 판정을 거친다 — 열 수 있는 판이어야 한다. 없으면 `404`, 비활성이거나 권한이 없으면 `403`, 식별자 꼴이 아닌 값은 `400` (스트리밍 전 JSON 응답)
- 프롬프트를 쓰는 글 판(`workboardId`)은 실행 판정을 거친다 (#1431) — 꺼진 글 판은 `403`, 연결된 서버가 없거나 꺼져 있으면 `400`. `conversationId` 로 이어갈 때도 다시 판정한다
- 새 대화에만 적용된다. `conversationId` 로 이어갈 때는 첫 턴의 시스템 메시지를 그대로 쓰고 대상 판을 다시 읽지 않는다
- 적용된 지침은 대화 기록의 `targetWorkboardId` · `targetWorkboardInstructions` 에 남는다
- **대화 기록은 그때 모델에 보낸 글을 그대로 담는다**: 네 층을 합친 시스템 메시지(`messages` 의 `role: 'system'`)와, 그 가운데 화면이 따로 보여 주는 `targetWorkboardInstructions` · `workboardSystemPrompt`(작업 지침) · `worldviewContext`(사전 컨텍스트) — 넣은 글이 있을 때만 있다. 대화 주인이 한 건 조회(`GET /conversations/:id`)와 목록(`GET /conversations/my` · `GET /projects/:id/conversations` · `GET /history`)으로 읽고, 관리자는 누구의 대화든 읽는다. 저장해 둔 값이라, 그 뒤에 판의 접근 권한이 바뀌거나 판 · 가이드가 고쳐져도 그대로다 — 이어가기가 이 시스템 메시지를 다시 보낸다. 파이프라인 · 작업 절차의 글 단계가 남기는 대화도 같은 꼴이다. 작업 절차의 단계가 남긴 대화는 위 목록에 나오지 않고(아래 "작업 절차"), 한 건 조회로 읽는다

```json
{
  "workboardId": "<텍스트 작업판 id>",
  "targetWorkboardId": "<이미지·영상 작업판 id>",
  "inputData": { "userPrompt": "비 오는 골목의 고양이", "base_model": "..." }
}
```

## 작업 히스토리 (History, #1348)

생성 작업 · 대화 · 채팅 · 파이프라인 실행 · 작업 절차 실행을 한 목록으로 준다. 본인 것만 본다. 종류별 목록(`/jobs/my`, `/conversations/my`, `/dashboard/pipeline-runs`, `/sequence-runs`)은 그대로 있다.

작업 절차의 단계가 만든 작업 · 대화는 목록에 따로 나오지 않고 그 실행 한 줄로 나온다. 파이프라인의 단계가 만든 작업은 실행과 별개로 각각 나온다.

| Method | Endpoint | 설명 | 인증 |
|---|---|---|---|
| `GET` | `/history` | 한 쪽 — 최근 것부터 | Yes |
| `GET` | `/history/counts` | 종류별 건수 — `q` 를 주면 그 검색 결과 안에서 센다 | Yes |
| `POST` | `/history/bulk-delete` | 고른 것을 한 번에 지운다 (종류가 섞여도 된다) | Yes |

`GET /history` 의 쿼리:

| 값 | 뜻 |
|---|---|
| `type` | `image` · `video` · `audio` · `text` · `pipeline`. 없거나 `all` 이면 전부. 생성 작업의 종류는 결과물이 아니라 작업판의 출력 종류다 (실패한 영상 작업도 `video`). 대화 · 채팅은 `text`, 파이프라인 실행 · 작업 절차 실행은 `pipeline` |
| `q` | 검색어 (200자까지, 글자 그대로 · 대소문자 무시). 찾는 곳: 작업판 이름 · 모델 이름 · 프롬프트 · 메모(생성 작업), 작업판 이름 · 모델 이름 · 첫 질문(대화), 작업판 이름 · 모델 이름 · 제목(채팅), 파이프라인 · 작업 절차 이름과 첫 입력(실행). 작업판 이름은 기록을 쓸 때의 이름이다 — 판 이름을 바꿔도 옛 작업은 메모를 고치거나 관리자가 다시 맞추기 전까지 옛 이름으로 찾힌다 |
| `before` | 앞 응답의 `nextBefore`. 쪽 번호가 아니라 마지막 항목의 위치로 이어 받는다 — 받는 사이 새 작업이 생겨도 겹치거나 빠지지 않는다 |
| `limit` | 1~100, 기본 20 |

형식이 틀린 값은 400 이다.

```json
{ "success": true, "data": {
  "items": [ { "kind": "generation", "mediaType": "image", "occurredAt": "…", "item": { } } ],
  "nextBefore": "1795916002119_6b0b80e279b5d9245c718e14",
  "hasMore": true
} }
```

- `kind` 는 `generation` · `conversation` · `chat` · `pipelineRun` · `sequenceRun`. `item` 은 그 종류의 목록 API 가 주는 항목과 같은 모양이다 (`/jobs/my` 의 작업, `/conversations/my` 의 대화, `/dashboard/pipeline-runs` 의 실행). 작업 절차 실행은 목록에 보일 것만 준다 (이름 · 상태 · 단계 진행 · 첫 입력 · 담는 프로젝트 이름) — 단계 결과는 `/sequence-runs/:runId` 로 읽는다. 상태는 `item` 에 있다
- 순서는 `occurredAt` 최근 순이다. 만든 시각이고, 채팅만 마지막으로 쓴 시각이다
- 한 쪽의 `items` 가 `limit` 보다 적을 수 있다. 더 있는지는 `hasMore` 로 본다
- `GET /history/counts` → `{ "success": true, "data": { "counts": { "all", "image", "video", "audio", "text", "pipeline" } } }`. 히스토리 기록을 센 값이라, 막 지운 직후처럼 잠깐 목록보다 하나쯤 많을 수 있다
- MCP 전용 키(`vccm_`)로는 쓸 수 없다 (허용 목록에 없음)

관리자는 `POST /admin/integrity/rebuild-history` 로 히스토리 기록을 원본에 맞춰 전부 다시 쓸 수 있다 (화면의 "작업 히스토리 다시 맞추기"). 원본(작업 · 대화 · 실행)은 건드리지 않고 기록만 고친다. 이미 도는 중이면 409. 관리자 계정의 범용 키로도 되고 MCP 전용 키로는 안 된다.

### `POST /history/bulk-delete`

```json
{ "items": [ { "kind": "generation", "id": "<id>" }, { "kind": "chat", "id": "<id>" } ], "deleteContent": false }
```

- `items` 는 1~200개. `kind` 는 `generation` · `conversation` · `chat` · `pipelineRun` · `sequenceRun`, `id` 는 그 원본의 id 다. `kind` 와 `id` 가 어긋나면 그 항목은 지우지 않는다
- **본인 것만 지운다** — 관리자 계정이어도 남의 것은 없는 것으로 본다
- `deleteContent` (참 · 거짓, 기본 거짓): 생성 작업의 결과물(이미지 · 영상 · 오디오)도 함께 지울지. 다른 종류에는 영향이 없다
- 형식이 틀린 요청(목록이 아님 · 비어 있음 · 200개 초과 · 모르는 종류 · id 형식 · `deleteContent` 가 참 · 거짓이 아님)은 **아무것도 지우지 않고** 400 이다
- 건별로 종류의 삭제 규칙을 따른다. 못 지운 항목은 건너뛰고 사유를 돌려준다:
  - 생성 작업: 처리 중이면 건너뛴다. 대기 중이면 먼저 취소한 뒤 지운다
  - 대화 · 채팅: 응답을 받는 중이면 건너뛴다 (프롬프트 대화도 같다). 채팅에서 만든 작업은 남고 연결만 끊긴다
  - 작업 절차 실행: 진행 중이거나 아직 도는 단계 작업이 있으면 건너뛴다. 단계의 작업 기록 · 대화를 함께 지우고 **만든 콘텐츠는 남긴다**
  - 파이프라인 실행: 진행 중이면 건너뛴다. 실행 기록만 지운다 (단계가 만든 작업은 히스토리에 따로 남는다)
- 응답: `{ "success": true, "data": { "deleted", "skipped", "deletedImagesCount", "deletedVideosCount", "deletedAudiosCount", "results": [ { "kind", "id", "status": "deleted" | "skipped", "reason"? } ] } }`

## 채팅 (Chat, #1267)

채팅 화면의 대화. 대화는 `ConversationJob`(`kind: 'chat'`)이고, 대화에서 만든 생성 작업은 보통 작업(`/jobs`)이다. 대화와 생성 작업은 본인 것만 다루고, 작업판은 계정의 접근 권한으로 거른다.

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/chat/workboards` | 대화 상대로 쓸 수 있는 텍스트 작업판 (사용량 순). `textWorkboards` 는 접근 가능한 켜진 텍스트 판 전체 수. 판마다 `model`(기본 모델, 없으면 빈 문자열) · `canChooseModel`(새 대화에서 모델을 고를 수 있는가) · `server._id` 가 온다 | Yes |
| `GET` | `/chat/sessions` | 내 채팅 대화 목록 (최근에 쓴 순, 메시지 제외) — `limit`(기본 30, 최대 100). 이어 읽기는 `before`(앞서 받은 마지막 항목의 `updatedAt`) + `beforeId`(그 항목의 id) — `page` 도 받지만 읽는 사이 순서가 밀리면 항목이 빠질 수 있다. 응답의 `pagination.total` 은 전체 대화 수. 항목마다 `turnInProgress` 와 대화 상대 판의 이름표(`workboardId` — 접근할 수 없는 판은 `{ _id }`, 지워진 판은 `null`) | Yes |
| `GET` | `/chat/sessions/:id` | 대화 전체 + 이 대화에서 만든 작업(결과 미디어 포함) + `turnInProgress`. 대화와 작업의 `workboardId` 는 지금 접근할 수 있는 판의 이름표로 붙어 온다 (작업판 절의 "다른 문서에 붙어 오는 작업판") | Yes |
| `GET` | `/chat/sessions/:id/jobs` | 이 대화에서 만든 작업만 (결과 미디어 포함) — 응답을 스트림으로 받는 동안 작업 진행을 볼 때. 작업의 `workboardId` 는 위와 같이 이름표로 붙어 온다 | Yes |
| `PATCH` | `/chat/sessions/:id` | 제목 변경 — `{ title }` 1~200자 | Yes |
| `DELETE` | `/chat/sessions/:id` | 대화 삭제. 만든 작업은 남고 연결만 끊긴다. 응답 중이면 409 | Yes |
| `POST` | `/chat/messages` | 메시지 보내기 — 응답은 SSE (아래) | Yes |

대화 상대가 될 수 있는 판: 켜져 있는 텍스트 작업판 중 서버 종류가 `OpenAI`·`OpenAI Compatible`·`Gemini` 이고, 기본 모델이 정해졌거나 모델 선택 칸이 있는 것(`canChooseModel`). `OpenAI` 서버는 `/v1/responses`, `OpenAI Compatible` 서버는 `/v1/chat/completions`, `Gemini` 서버는 Interactions API(`/v1beta/interactions`)로 부른다 — 호환 서버는 Chat Completions 의 도구 호출(`tools`)을 지원해야 한다. Gemini 는 대화를 서버에 남기지 않는 방식(`store: false`)으로 부르고, 대화 기록은 매번 이쪽에서 다시 보낸다. Gemini 대화의 assistant 메시지에는 `thoughts`(모델이 그 답 앞에 한 생각 — 암호화된 값이라 읽을 수 없고, 다음 요청에 그대로 돌려보낸다)가 함께 올 수 있다. 텍스트 작업판의 추가 파라미터 가운데 Interactions 가 아는 것(`temperature` · `topP` · `topK` · `maxOutputTokens` · `stopSequences` · `seed` · 생각 수준)만 채팅에 적용된다.

MCP 전용 키(`vccm_`)로는 쓸 수 없다 (허용 목록에 없음).

한 턴의 상한: 도구 라운드 6번, 한 응답의 도구 호출 8개(넘치면 버린다), 생성 등록 2개, 한 턴 전체(도구 호출과 여러 번의 LLM 호출을 합쳐)에 30분 — 뒤의 호출은 남은 시간만 쓴다. 백업·복원 중에는 도는 턴도 생성을 등록하지 않는다.

### `POST /chat/messages`

```json
{ "workboardId": "<텍스트 작업판 id>", "text": "고양이 그림 한 장 만들어 줘", "imageIds": [], "requestId": "<전송마다 새로 만든 id>" }
```

- 새 대화는 `workboardId`, 이어가기는 `sessionId` 를 준다 (`sessionId` 가 있으면 판은 대화에 저장된 것을 쓴다)
- 새 대화에는 `model` 을 줄 수 있다 (선택). 그 판의 모델 선택 목록(`GET /servers/:id/models?detailed=true&workboardId=…`)에 있는 모델 이름이어야 하고, 아니면 400 이다. 안 주면 판의 기본 모델을 쓰고, 기본 모델이 없는 판은 `model` 이 있어야 시작된다. 이어가기에서는 무시한다 — 대화의 모델은 바뀌지 않는다
- `text` 는 필수, 20000자까지. `imageIds` 는 내가 올리거나 만든 이미지의 id, 4개까지
- `requestId` 는 선택이다 (영문·숫자·`-`·`_` 8~64자, 보통 UUID). 응답을 받기 전에 연결이 끊겨 저장됐는지 모를 때 **같은 `requestId` 로 다시 보내면** 한 번만 받는다 — 이미 받은 요청이면 메시지를 다시 붙이지도 턴을 다시 돌리지도 않고 `session` → `duplicate` 이벤트만 보내고 닫는다. 메시지만 저장되고 턴이 죽은 요청(저장 직후 서버가 내려간 경우)이면 메시지를 다시 붙이지 않고 그 턴을 돌린다. 다만 그 턴이 이미 생성 작업을 등록해 뒀으면 다시 돌리지 않고, 등록된 작업을 알리는 답(`job` → `token` → `done`)으로 턴을 닫는다. 새 전송마다 새 값을 쓴다
- 스트림이 열리기 전의 거절은 보통 JSON 오류다: 400(입력·첨부, 채팅 상대로 못 쓰는 판, 이어가는 대화의 판이 없어졌거나 권한이 빠짐), 404(내 대화가 아님·없음, 새 대화의 판이 없거나 접근 불가), 409(그 대화가 아직 응답 중)
- 스트림이 열린 뒤에는 클라이언트가 연결을 끊어도 서버는 턴을 끝까지 돌리고 저장한다. 다시 붙을 때는 `GET /chat/sessions/:id` 의 `turnInProgress` 가 false 가 될 때까지 읽는다. 응답 중인 채로 10분 넘게 갱신이 없는 대화도 false 가 되므로(서버 재시작 등으로 멈춘 턴), 답이 왔는지는 `session.status` 와 메시지로 본다

SSE 이벤트 (`event:` + JSON `data:`):

| 이벤트 | data | 뜻 |
|---|---|---|
| `session` | `{ sessionId, title }` | 맨 처음 한 번 — 새 대화의 id 는 여기서 받는다 |
| `token` | `{ delta }` | 답 글 조각 |
| `tool_call` | `{ id, name, arguments }` | LLM 이 도구를 부름 (`find_workboards`, `get_workboard`, `generate` 등) |
| `tool_result` | `{ id, name, outcome, failed }` | 도구 실행 끝 — `outcome` 은 `ok` / `unknown_tool` / `bad_arguments` / `handler_error`. `ok` 는 도구가 돌았다는 뜻이고, 도구가 오류를 돌려줬으면(없는 판, 값 거절 등) `failed` 가 true 다 |
| `round` | `{ round }` | 도구 한 차례(호출과 결과)가 저장됨 |
| `job` | `{ jobId, status, workboard: { id, name, output } }` | 생성 작업이 등록됨. 진행은 `/chat/sessions/:id/jobs` 또는 `/jobs/:id` 로 본다. 답 없이 끊긴 턴을 넘겨받아 닫을 때는 그 턴이 등록해 둔 작업을 `workboard: null` 로 알린다 — 작업판은 `/chat/sessions/:id/jobs` 의 이름표로 받는다 |
| `duplicate` | `{ sessionId }` | 이미 받은 `requestId` — 턴을 돌리지 않았다. `GET /chat/sessions/:id` 로 저장본을 읽는다 (앞선 턴이 아직 돌고 있으면 `turnInProgress`) |
| `done` | `{ conversationId, content, usage, jobIds, limitReached }` | 턴 끝 |
| `error` | `{ message, jobIds? }` | 턴 실패 — 대화에 `status: 'failed'` 와 사유가 남는다. 이미 등록된 작업은 그대로 돈다. 턴 밖에서 난 오류는 `message` 만 온다 |

## 이미지 (Images)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `POST` | `/images/upload` | 레퍼런스 이미지 업로드 (multipart, 파일 항목 `image`). JPEG · PNG · WebP 를 받아 PNG 로 저장한다 — 저장하는 파일의 확장자는 `png` 다. 내용이 그 셋 가운데 하나가 아니면 `400` 이다 (#1460) | Yes |
| `POST` | `/images/upload-video` | 참조 영상 업로드 (multipart, 파일 항목 `video`). MP4 · WebM · MOV · MKV 를 받는다 (MKV 는 MP4 로 재포장해 저장한다). 받은 파일을 그 형식의 영상으로 읽지 못하면 `400` 이고 저장하지 않는다 (#1460). 서버가 확인을 끝내지 못했을 때도 `400` 이고 문구가 다르다 ("서버가 파일을 확인하지 못했습니다…") | Yes |
| `POST` | `/images/upload-audio` | 참조 오디오 업로드 (multipart, 파일 항목 `audio`). MP3 · WAV · FLAC · OGG · M4A · AAC 를 받는다. 받은 파일을 그 형식의 오디오로 읽지 못하면 `400` 이고 저장하지 않는다 (#1460) | Yes |
| `GET` | `/images/uploaded` | 업로드 이미지 목록 | Yes |
| `GET` | `/images/uploaded/:id` | 업로드 이미지 상세 — 내가 올린 이미지 한 건이다 (다른 사람의 이미지는 `403`). 참조 기록의 `referencedBy[].jobId` 는 작업의 id 다 | Yes |
| `PUT` | `/images/uploaded/:id` | 업로드 이미지 수정 (태그 등) | Yes |
| `DELETE` | `/images/uploaded/:id` | 업로드 이미지 삭제 | Yes |
| `GET` | `/images/attachments` | 첨부로 쓸 수 있는 미디어를 id 로 읽는다 — 아래 "첨부를 id 로 읽기" | Yes |
| `GET` | `/images/generated` | 생성 이미지 목록 | Yes |
| `GET` | `/images/generated/:id` | 생성 이미지 상세 | Yes |
| `PUT` | `/images/generated/:id` | 생성 이미지 수정 | Yes |
| `DELETE` | `/images/generated/:id` | 생성 이미지 삭제 | Yes |
| `POST` | `/images/generated/:id/download` | 생성 이미지 다운로드 | Yes |
| `POST` | `/images/bulk-delete` | 고른 항목 삭제 — `{ items: [{ id, type }], deleteJob? }`. `type` 은 `uploaded` · `generated` · `video`. 형식이 틀린 항목이 하나라도 있으면 400 이고 아무것도 지우지 않는다. 남의 것 · 실행 중인 작업이 쓰는 업로드 이미지는 건너뛰고 사유를 돌려준다 | Yes |
| `POST` | `/images/bulk-delete-by-filter/preview` | 조건에 맞는 삭제 대상 확인 — `{ type, search?, tags?, seenIds? }` → `{ success: true, data: { count, digest } }`. 아무것도 지우지 않는다. `seenIds`(화면에 보이는 항목의 id, 최대 200개)를 보내면 그중 하나라도 대상에 없을 때 409 를 돌려준다. 조건은 목록 API(`/images/uploaded` · `/generated` · `/videos`)의 `search` · `tags` 와 같게 읽고, **둘 중 하나는 있어야 한다**(없으면 400) | Yes |
| `POST` | `/images/bulk-delete-by-filter` | 조건에 맞는 것 전체 삭제 — `{ type, search?, tags?, expectedDigest, deleteJob? }`. `expectedDigest` 에 대상 지문을 넣는다 — 같은 조건의 목록 응답(`pagination.digest`, 조건이 있을 때만 온다)이나 `preview` 가 준 값. 지금 조건에 맞는 대상이 확인한 것과 하나라도 다르면 409 이고 아무것도 지우지 않는다. 되돌릴 수 없다 | Yes |
| `GET` | `/images/stats` | 이미지 통계 | Yes |

## 비디오 (Videos)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/images/videos` | 생성 비디오 목록 | Yes |
| `GET` | `/images/videos/:id` | 비디오 상세 | Yes |
| `PUT` | `/images/videos/:id` | 비디오 수정 (태그 등) | Yes |
| `DELETE` | `/images/videos/:id` | 비디오 삭제 | Yes |
| `POST` | `/images/videos/:id/download` | 비디오 다운로드 | Yes |

## 미디어 파일 (Files, Signed URL)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/files/*` | Signed URL 검증 후 미디어 서빙 (`/uploads/*` 직접 접근 차단) | 서명 |

### 응답에 실리는 미디어 주소 (#1419)

- 응답에 실린 미디어 문서(올린 · 만든 이미지 · 영상 · 오디오)의 `url` · `thumbnailUrl` 은, 저장 경로(`/uploads/…`)가 적힌 칸이면 서명 주소(`/api/files/…?expires=…&sig=…`)로 실린다. 값이 없는 칸은 그대로다 (썸네일이 없는 올린 영상의 `thumbnailUrl` 은 `null` 이다)
- 서명 주소는 그 글을 가진 사람이 로그인 없이 파일을 받는 값이고 만료 시각(`expires`)이 있다. 만료 시각은 발급한 때에 `SIGNED_URL_EXPIRY`(기본 3600초)를 더한 뒤 `SIGNED_URL_ROUND_SECONDS`(기본 1440초)의 배수로 올린 값이다 — 기본값이면 발급한 때부터 3600 ~ 5039초 뒤다 (초 단위로 셈한다. 60분 이상 84분 미만)
- 미디어 문서가 아닌 문서에 적혀 있는 주소 글은 저장된 글 그대로 실린다 (응답을 만들 때 서명을 붙이지 않는다). 작업 입력의 첨부에 든 사본(`inputData.additionalParams.<칸>[].image.url` 등), 생성물의 `generationParams` 에 든 사본, 대화 메시지의 첨부(`messages[].attachments[].url`), 파이프라인 단계 입력에 든 사본(`steps[].inputs.<칸>[].image.url` 등)이 그렇다. 그 미디어의 파일은 첨부에 적힌 id(`imageId` · `videoId` · `audioId`)로 아래 조회에서 받은 주소로 받는다
- 저장된 사본 가운데에는 예전 버전이 서명 주소째 적어 둔 것이 있다. 그 글도 저장된 그대로 실린다 — 글에 든 만료 시각(`expires`)은 그 주소가 발급된 때 정해진 값이고, 응답할 때 다시 계산하지 않는다

### 첨부를 id 로 읽기 — `GET /images/attachments` (#1419)

`GET /images/attachments?type=image&ids=<id>,<id>` → `{ success, data: { type, items } }`

- `type` 은 `image` · `video` · `audio` 가운데 하나, `ids` 는 미디어 id 를 쉼표로 이은 글이다 (한 번에 50개까지. id 의 대소문자는 가리지 않는다)
- 싣는 것은 **요청한 사용자가 올렸거나 만든 미디어**다. 관리자의 요청은 소유자를 가리지 않는다 (`POST /jobs/generate` 가 첨부의 소유자를 확인하는 범위와 같다). MCP 용 키(`vccm_`)로는 부를 수 없다 (`403`)
- `items` 는 청한 순서이고, 같은 id 는 한 번 싣는다. 없는 id · 범위 밖의 id · 종류가 다른 id 는 빠진다 — 셋의 답이 같다
- 항목에는 `_id` · `url` · `thumbnailUrl` · `originalName` · `mimeType` · `metadata` 가운데 그 미디어에 있는 칸이 실린다. `url` · `thumbnailUrl` 은 위 "응답에 실리는 미디어 주소"대로 실린다
- `type` 이 그 셋이 아니거나, `ids` 가 없거나, 50개를 넘거나, id 꼴이 아닌 값이 있으면 `400` 이다

### 걸어 두는 이미지 — 프로젝트의 표지 · 저장한 프롬프트의 대표 이미지 (#1419)

- 거는 값은 이미지의 id 다: 프로젝트는 `PUT /projects/:id` 의 `coverImage: { imageId }`, 저장한 프롬프트는 `POST /prompt-data` · `PUT /prompt-data/:id` 의 `representativeImage: { imageId }`. 요청에 함께 실린 `url` · `imageType` 은 읽지 않는다 — 종류는 찾은 이미지가 정한다
- `null` 을 보내면 뗀다. 칸을 보내지 않으면 걸린 값을 그대로 둔다. 고칠 때 지금 걸린 것과 같은 id 를 다시 보낸 요청도 걸린 값을 그대로 둔다 (그 이미지를 다시 확인하지 않는다)
- 그 밖의 id 는 새로 거는 것이다. 걸 수 있는 것은 **요청한 사용자가 올렸거나 만든 이미지**다 (관리자도 같다). 다른 사람의 이미지 · 없는 이미지 · id 꼴이 아닌 `imageId` 는 `400` 이고 셋의 답이 같다. 객체가 아닌 값도 `400` 이다
- `POST /projects` 는 `coverImage` 를 읽지 않는다 — 만든 뒤 `PUT /projects/:id` 로 건다
- 응답에는 `{ imageId, imageType, url }` 로 실린다. `url` 은 응답할 때 그 이미지 문서에서 만든 서명 주소다. 표지는 건 사람의 이미지로, 대표 이미지는 그 글을 만든 사람의 이미지로 다시 찾고, 찾지 못하면 그 칸을 싣지 않는다. `imageType` 은 표지가 `uploaded` · `generated`, 대표 이미지가 `UploadedImage` · `GeneratedImage` 다
- 건 사람이 적혀 있지 않은 표지는 프로젝트 주인의 이미지로 찾는다

## 프로젝트 (Projects, v1.3.0+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/projects` | 프로젝트 목록 | Yes |
| `GET` | `/projects/favorites` | 즐겨찾기 프로젝트 | Yes |
| `GET` | `/projects/by-tag/:tagId` | 태그별 프로젝트 | Yes |
| `GET` | `/projects/:id` | 프로젝트 상세 | Yes |
| `POST` | `/projects` | 프로젝트 생성 | Yes |
| `PUT` | `/projects/:id` | 프로젝트 수정. 표지(`coverImage`)는 위 "걸어 두는 이미지" | Yes |
| `DELETE` | `/projects/:id` | 프로젝트 삭제 | Yes |
| `POST` | `/projects/:id/favorite` | 즐겨찾기 토글 | Yes |
| `GET` | `/projects/:id/workboards` | 프로젝트에 걸린 작업판 — 요청한 사람이 접근할 수 있는 판만 싣는다 (꺼진 판은 `isActive: false` 로 싣는다) | Yes |
| `POST` | `/projects/:id/workboards/:workboardId` | 작업판을 프로젝트에 건다 — 프로젝트를 관리할 수 있고(아니면 `404`), 그 판을 열 수 있어야 한다 (없는 판 `404`, 접근할 수 없는 판과 꺼진 판 `403`) | Yes |
| `DELETE` | `/projects/:id/workboards/:workboardId` | 프로젝트에서 작업판을 뗀다 — 프로젝트를 관리할 수 있어야 한다(아니면 `404`). 판 상태와는 무관하다 | Yes |
| `GET` | `/projects/:id/images` | 프로젝트 콘텐츠 — `images` · `videos` · `audios` + 종류별 total (#838) | Yes |
| `GET` | `/projects/:id/jobs` | 프로젝트 작업 | Yes |
| `GET` | `/projects/:id/prompt-data` | 프로젝트 프롬프트 데이터 | Yes |

**프로젝트 즐겨찾기** (#1431) — 작업판 즐겨찾기와 같은 규칙이다.
- `GET /projects/favorites` 는 지금 볼 수 있는 프로젝트만 싣는다 (상세 `GET /projects/:id` 와 같은 조건). 공유가 거둬진 프로젝트는 감추기만 하고 저장해 둔다 — 다시 볼 수 있게 되면 그대로 보인다. 지워진 프로젝트는 저장 목록에서도 빠진다
- `POST /projects/:id/favorite` 는 이미 즐겨찾기한 프로젝트면 볼 수 없게 됐어도 뺀다. 새로 넣는 것은 볼 수 있는 프로젝트만이고(아니면 `404`), 지금 보이는 즐겨찾기가 3개면 `400` 이다 — 감춰진 것은 개수에 들지 않는다

## 파이프라인 실행 (Pipeline Runs, v4.1.0+)

| Method | Path | 설명 |
|---|---|---|
| POST | `/api/projects/:projectId/pipeline-runs` | 실행 시작. body: `pipelineId`, `initialPrompt`, `targetProjectId?` |
| DELETE | `/api/projects/:projectId/pipeline-runs/:runId` | 내 실행 기록 삭제. 실행 기록만 지운다 (단계가 만든 작업 · 결과물은 남는다). **진행 중이면 400** — 끝나거나 취소된 뒤에 지운다 |

- `targetProjectId` (선택): 결과물(생성 이미지·대화 기록)에 붙을 프로젝트. 생략하면 파이프라인의 프로젝트. 실행자가 읽을 수 있는 프로젝트여야 하며 아니면 400 (존재 여부는 노출하지 않음).
- 공유 프로젝트(#802)의 파이프라인을 독자가 실행하면 단계의 시스템 프롬프트·컨텍스트 문서·사전 첨부 이미지는 **프로젝트 소유자 기준**으로 주입된다 (#923). 문서 자체의 열람 권한은 열리지 않는다 — 실행 시 주입 전용.
- 실행 중에 단계의 판이 막히면 그 단계가 실패하고 뒤의 단계는 건너뛴다 (#1431). 막힌 이유는 그 단계의 오류(`steps[].error.message`)에 실린다 — 꺼진 판 · 서버를 쓸 수 없는 판은 이름과 함께, 접근할 수 없는 판 · 없는 판은 이름 없이 (#1437). 몇 번째 단계인지는 실행의 오류(`error.message` — `단계 N 실패: …`)에 실린다. 단계마다, 그 단계를 시작할 때 실행자의 지금 상태로 본다 (#1452): 실행 도중 실행자가 판의 접근 그룹에서 빠지거나 프로젝트를 읽을 수 없게 되면(공유가 풀렸다 · 공유 그룹에서 빠졌다 · 프로젝트가 지워졌다) 다음 단계가 실패한다. 보는 순서는 실행한 계정 → 단계의 판 → 프로젝트이고, 먼저 막힌 자리의 사유가 남는다: 계정을 쓸 수 없게 됐으면(승인이 풀렸다 등) `실행한 계정을 지금 쓸 수 없어 실행을 멈췄습니다`, 프로젝트 쪽은 `프로젝트를 읽을 수 없어 실행을 멈췄습니다`. 관리자의 실행은 프로젝트 공유와 무관하게 읽는다. 이 확인은 단계가 모델 서버를 부르기 전에 한다. 단계의 생성 작업이 대기 중에 위 "실행 직전의 확인"에 걸리면 그 단계가 그 안내를 사유로 실패한다. 작업 절차 실행에서도 실행 중에 막힌 단계는 같은 식으로 남는다 — 시작할 때 이미 막힌 단계가 있으면 시작이 `400` 으로 거절되고 실행 기록을 만들지 않는다 (아래 "작업 절차")

### 단계의 AI 프롬프트 늘려 쓰기 (#1212)

파이프라인(`POST /api/projects/:projectId/pipelines` · `PATCH /api/projects/:projectId/pipelines/:id`)의 이미지·영상 단계에 `promptEnhance` 를 주면, 그 단계는 생성 전에 텍스트 판으로 프롬프트를 늘려 쓴다. 생성 화면의 AI 프롬프트 생성과 같은 합성이다 — 시스템 프롬프트에 그 단계 판의 AI 프롬프트 생성 지침이 `[대상 작업판 지침]` 으로 들어간다 (위 `POST /jobs/generate-prompt` 의 `targetWorkboardId` 와 같다).

```json
{
  "workboardId": "<이미지·영상 작업판 id>",
  "promptEnhance": {
    "enabled": true,
    "workboardId": "<텍스트 작업판 id>",
    "inputs": { "base_model": "<모델>" },
    "includeImages": true
  }
}
```

- `inputs`: 텍스트 판의 필드 값. 비운 칸은 실행 때 판 기본값으로 채운다
- **저장 검사** (#1431 · #1437) — `steps` 가 비지 않은 목록이면 아래 순서로 보고, 처음 걸린 것의 문구로 `400` 을 돌려준다
  1. `workboardId` 가 빈 단계가 있다 → "각 단계에 workboardId 필수"
  2. 늘려 쓰기를 켰는데(`promptEnhance.enabled: true`) 텍스트 판을 고르지 않은 단계가 있다 → "N단계: AI 프롬프트에 쓸 텍스트 판을 고르세요"
  3. 단계의 `workboardId` 가 식별자로 읽히지 않는 값이다 (목록 · 수 · 조건 객체 등) → "각 단계에 workboardId 필수"
  4. 단계의 판이 전부 없는 판이다 → "존재하지 않는 작업판이 있습니다". 이 검사가 접근 검사보다 먼저다 — 접근할 수 없는 AI 프롬프트 판이 섞여 있어도 이 문구다
  5. 단계의 판 · AI 프롬프트 판 가운데 저장하는 사람이 접근할 수 없는 판이 있다 → "접근 권한이 없는 작업판이 포함되어 있습니다: 2단계, 3단계의 AI 프롬프트 판". 어느 자리인지를 알리고 판의 이름은 싣지 않는다
  6. AI 프롬프트 판을 고른 단계마다 (늘려 쓰기를 꺼 둬도 본다) — 그 단계가 텍스트 단계다 → "N단계: 텍스트 단계에는 AI 프롬프트 늘려 쓰기를 켤 수 없습니다" / 고른 판이 없는 판이거나 식별자로 읽히지 않는 값이다 → "N단계: AI 프롬프트에 쓸 텍스트 판을 찾을 수 없습니다" / 고른 판이 텍스트 판이 아니다 → "N단계: AI 프롬프트에는 텍스트 판만 쓸 수 있습니다 (판 이름)"
- 단계의 판 가운데 일부만 없는 판인 정의는 위 검사에 걸리지 않으면 저장된다 — 그 단계는 실행할 때 실패한다. 꺼진 판은 정의에 남길 수 있고 실행할 때 막힌다 (실행은 `201` 로 접수되고 그 단계에서 멈춘다). 정의에는 서버가 읽은 식별자가 저장된다
- `includeImages` (기본 `true`): 그 단계의 이미지 필드 값(첫 프레임·참조 등)을 LLM 에 함께 보낸다
- 켜면 단계의 `contextDocIds` · `systemPromptDocId` 도 이 LLM 호출에 들어간다 (텍스트 단계와 같은 자리)
- 요청은 그 단계가 생성에 쓸 프롬프트다 (첫 단계는 `initialPrompt`, 이후는 사전 입력·앞 단계 결과). 요청이 비고 이미지만 있으면 "이미지를 보고 지침대로 써라" 는 고정 요청을 보낸다. 둘 다 없으면 그 단계가 실패한다
- 결과가 비면 원래 프롬프트로 생성한다
- 실행 직전에도 텍스트 판을 다시 판정한다
- 실행 기록(`GET .../pipeline-runs/:runId`)의 그 단계에는 늘려 쓴 대화가 `conversationJobId`, 이미지 작업이 `imageGenerationJobId` 로 함께 남고, `output.enhancedPrompt` 에 생성에 쓴 프롬프트, 원래 프롬프트로 대신했으면 `output.promptEnhanceFallback: true` 가 붙는다
- 프로젝트 내보내기·가져오기는 텍스트 판을 작업판 목록에 함께 넣고 `promptEnhance.workboardIndex` 로 잇는다

### 공용(서버 범위) 프로젝트 (v4.1.0+, #924)

- `scope`: `personal`(기본) | `server`. `server` 는 관리자가 여러 사람에게 여는 공용 프로젝트 — 누가 보는지는 `isPublic`(모두)과 그룹 공유가 따로 정한다. 생성·편집·삭제·설정 변경은 **admin 만**. 일반 사용자가 만들 때 `scope: "server"` 나 `isPublic: true` 를 보내면 403, 고칠 때는 두 칸을 보내기만 해도 403.
- `isPublic`: `true` 면 모든 승인된 사용자에게 **읽기 + 실행**이 열린다 (`allowedGroupIds` 와 같은 축의 "전체" 옵션, 새 그룹 자동 포함).
- `GET /api/projects` 는 내 것 + 내 그룹에 공유된 것 + 공개된 것을 돌려주며 각 항목에 `access`: `owner` | `shared` | `public` 이 붙는다. 검색은 접근 조건과 AND.
- 공용 프로젝트 소유자(admin) 계정 삭제는 409 (`{ message }`) — 먼저 소유권을 이전해야 한다.

## 작업 절차 (Sequences, v4.3.0+)

운영자가 작업판을 정해진 순서로 묶어 그룹에 제공하는 공유 자산 (#952). 소유자가 없고(`createdBy` 는 감사 기록), 참조로 실행되므로 정의·문서를 고치면 다음 실행부터 모두에게 반영된다.

| Method | Path | 설명 | 권한 |
|---|---|---|---|
| GET | `/api/sequences` | 볼 수 있는 활성 작업 절차. 단계별 `blocked`(`missing`·`no_access`·`inactive`·`server_missing`·`server_inactive`, 막히지 않았으면 `null`)·`blockedText`(그 이유를 적은 글)와 `runnable` 포함. 접근 그룹·사전 입력·문서 id 는 싣지 않음 | 로그인 |
| GET | `/api/sequences?view=manage` | 전체(비활성 포함) + 편집용 정의 + `coverage`(작업 절차 그룹에 작업판이 열려 있지 않은 단계) | admin |
| GET | `/api/sequences/:id` | 상세. 단계마다 실행 화면용 `fields`(노출·앞 단계 필드, 노출 필드는 `defaultValue`)와 `lockedCount`. `?view=manage`(admin)는 단계마다 전 필드의 `fieldModes`(`kind`·`defaultMode`·`mode`). 접근이 없으면 없는 것과 같은 404 | 로그인 |
| POST | `/api/sequences/preview-inputs` | 편집 중인 단계 구성의 입력 출처 계산. body: `steps[]`(`workboardId`·`autoInject`·`inputSources`) → 단계마다 `fieldModes` | admin |
| POST | `/api/sequences` | 생성. body: `name`, `description?`, `steps[]`, `allowedGroupIds[]`, `isActive?` → `data.warnings` | admin |
| PATCH | `/api/sequences/:id` | 보낸 필드만 수정 → `data.warnings` | admin |
| DELETE | `/api/sequences/:id` | 삭제. 사용자 실행 기록은 남음 | admin |
| GET · POST | `/api/sequence-docs` | 작업 절차 문서 목록(본문 제외, `contentLength`·`usedBy`) · 생성(`title`, `content`, `description?`) | admin |
| GET · PUT · DELETE | `/api/sequence-docs/:id` | 조회 · 수정 · 삭제. 쓰는 작업 절차가 있으면 삭제 400 (`data.linkedSequences`) | admin |
| GET | `/api/sequence-runs` | 내 실행 기록. query: `sequenceId?`, `status?`, `page`, `limit`(≤100) | 로그인 |
| GET | `/api/sequence-runs/:runId` | 내 실행 상세(단계 결과 populate). `data.sequence` 는 지금도 그 작업 절차에 접근할 수 있을 때만 채워짐 (단계의 판을 실행할 수 있는지는 실행을 시작할 때 판정한다) | 로그인 |
| POST | `/api/sequence-runs` | 실행 시작. body: `sequenceId`, `inputs?`(`{ [단계 _id]: { [필드]: 값 } }`), `initialPrompt?`(첫 단계 프롬프트의 호환 별칭), `targetProjectId?`. 지금 실행할 수 없는 단계가 있으면 시작하지 않고 `400` 이다 — `data.blockedSteps[]` 에 단계(`stepIndex`)와 이유(`reason`, 목록의 `blocked` 와 같은 값)가 실린다. 접근할 수 없는 작업 절차는 `404` | 로그인 |
| POST | `/api/sequence-runs/:runId/retry` | 멈춘 지점부터 다시 — 처음 넣은 실행 입력으로. body: `fromStep?` | 로그인 |
| DELETE | `/api/sequence-runs/:runId` | 기록 삭제. 단계 작업 레코드도 함께 지우고 생성 이미지·영상은 남긴다. 진행 중이면 400 | 로그인 |

- 단계(`steps[]`): `workboardId`, `autoInject`, `inputs`(작업판 필드 name → 값), `inputSources`(아래), `contextDocIds[]`·`systemPromptDocId`(작업 절차 문서), `note`, `_id`(편집 시 돌려보내면 유지). 이미지·영상·오디오·파일 필드의 사전 입력은 저장하지 않고 `warnings` 로 알린다 — 운영자 업로드는 개인 자산이라 실행자에게 넘길 수 없다. 없는 그룹 id 도 저장하지 않는다.
- **입력 출처 `inputSources`** (v4.4.0+, #953): `{ [필드 name]: { mode: 'exposed' | 'locked' | 'previous' } }` — 노출(실행자가 입력, `inputs` 값이 기본값) · 잠금(`inputs` 값 또는 작업판 기본값으로 고정) · 앞 단계(직전 단계 출력: 텍스트→문자열 필드, 이미지→이미지 필드). 필드에는 작업판 필드 외에 실행기가 읽는 `prompt`(모든 단계)·`negativePrompt`·`seed`(텍스트가 아닌 단계 — 이미지·영상·오디오)가 포함된다 (작업판에 `userPrompt` · `negative_prompt` 칸이 이미 있으면 그 칸을 쓰고 따로 더하지 않는다). **지정하지 않은 필드는 기본 분류**를 따른다: 내용(프롬프트·이미지·영상·오디오)은 노출, 단 자동 주입이 켜진 단계에서 앞 단계 출력과 형식이 맞는 프롬프트·첫 이미지 필드는 앞 단계 / 조율값(모델·LoRA·시스템·네거티브 프롬프트·시드·온도·steps·cfg·sampler·shift 류)은 잠금 / 출력 설정(크기·품질·형식·길이·fps 류)은 노출 / 나머지는 잠금. 작업판에 없는 필드·잘못된 출처·첫 단계의 앞 단계 출처는 저장하지 않고 `warnings`.
- **실행 입력 검사**: 노출 필드만 받는다 — 잠금·앞 단계·없는 필드를 보내면 400(`data.errors` 에 단계·필드별 사유). 필수 노출 필드가 입력·기본값 모두 비면 400. select 는 옵션 안의 값만, number 는 숫자·범위, 첨부는 id 목록(최대 개수). 첨부는 실행자 본인 것만 받고(#959, 관리자는 이 제한이 없다) 실행 중에도 단계마다 다시 검사한다. 저장된 입력은 실행 기록의 `runInputs`, 상세 응답의 `inputLabels` 가 표시 이름 — 요청한 사용자가 지금 접근할 수 있는 판의 것만 싣는다 (#1437). 접근할 수 없게 된 판의 단계는 `inputLabels` 에 없다 (화면은 입력의 이름으로 그린다).
- **작업판은 따로, 실행할 수 있는지로 판정한다.** 작업 절차에 접근할 수 있어도 단계 작업판을 실행할 수 없으면 실행 시작이 400 (어느 단계인지 메시지 + `data.blockedSteps[]` 의 `stepIndex`·`reason`·`workboardName`). `workboardName` 은 접근할 수 있는 판(꺼져 있다 · 서버를 쓸 수 없다)일 때만 이름이고, 없는 판 · 접근할 수 없는 판은 `null` 이다 — 메시지도 그 단계를 번호로만 알린다 (#1437). 실행할 수 있는 판은 접근 그룹에 들고, 켜져 있고, 연결된 서버가 있고 켜져 있는 판이다 — 이미지·영상·글 단계 모두 같다. `reason` 은 위 `blocked` 와 같은 값이고, 접근할 수 없는 판은 꺼져 있어도 `no_access` 다. 실행 중에도 단계마다 다시 검사한다.
- 실행을 만든 뒤 단계 구성(작업판·단계 수)이 바뀌면 대기 중이던 실행과 재시도는 멈춘다 — 새로 실행해야 한다.
- 작업 절차의 접근(공개 그룹 · 활성)은 단계마다, 그 단계를 시작할 때 지금의 값으로 다시 본다 (#1452) — 실행 도중 절차가 꺼지거나 실행자가 공개 그룹에서 빠지면 다음 단계가 실패한다. 보는 순서는 실행한 계정 → 단계의 판 → 작업 절차이고, 먼저 막힌 자리의 사유가 남는다: 작업 절차 쪽은 `작업 절차 접근 권한이 없습니다` (지워졌으면 `작업 절차가 삭제됨`). 관리자의 실행은 절차의 공개 그룹 · 활성 조건을 지난다. 이 확인은 단계가 모델 서버를 부르기 전에 한다.
- 단계 작업(`ImageGenerationJob`·`ConversationJob`)에는 `sequenceRunId` 가 붙고 **일반 작업 히스토리 목록**(`/jobs/my`, `/conversations/my`, `/projects/:id/jobs`, `/projects/:id/conversations`)에서 **제외**된다. 결과는 실행 기록에서 본다.

## 프롬프트 데이터 (PromptData, v1.2.4+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/prompt-data` | 프롬프트 데이터 목록 | Yes |
| `GET` | `/prompt-data/:id` | 상세 | Yes |
| `POST` | `/prompt-data` | 생성. 대표 이미지(`representativeImage`)는 "걸어 두는 이미지" | Yes |
| `PUT` | `/prompt-data/:id` | 수정. 대표 이미지(`representativeImage`)는 "걸어 두는 이미지" | Yes |
| `DELETE` | `/prompt-data/:id` | 삭제 | Yes |
| `POST` | `/prompt-data/:id/use` | 사용 횟수 증가 | Yes |

## 태그 (Tags, v1.2.4+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/tags` | 태그 목록 | Yes |
| `GET` | `/tags/my` | 내 태그 | Yes |
| `GET` | `/tags/search` | 태그 검색 | Yes |
| `POST` | `/tags` | 태그 생성 | Yes |
| `PUT` | `/tags/:id` | 태그 수정 | Yes |
| `DELETE` | `/tags/:id` | 태그 삭제 | Yes |

## 백업 / 복원 (Backup, v1.2.4+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/admin/backup/lock-status` | 백업 진행 잠금 상태 | **Admin** |
| `POST` | `/admin/backup` | 백업 시작 | **Admin** |
| `GET` | `/admin/backup/list` | 백업 목록 | **Admin** |
| `GET` | `/admin/backup/status/:id` | 백업 잡 상태 | **Admin** |
| `GET` | `/admin/backup/download/:id` | 백업 파일 다운로드 | **Admin** |
| `DELETE` | `/admin/backup/:id` | 백업 삭제 | **Admin** |
| `POST` | `/admin/backup/restore/validate` | 복원 파일 검증 (multipart) | **Admin** |
| `POST` | `/admin/backup/restore` | 복원 실행 | **Admin** |
| `GET` | `/admin/backup/restore/list` | 복원 히스토리 | **Admin** |
| `GET` | `/admin/backup/restore/status/:id` | 복원 잡 상태 | **Admin** |

## 업데이트 로그 (UpdateLog, v1.2.5+)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/updatelog/:majorVersion` | `docs/updatelogs/v{major}.md` 원문을 JSON 의 `data.content` 로 반환 (대시보드 뷰어용) | Yes |

## 관리자 (Admin)

| Method | Endpoint | Description | Auth |
|:---:|---|---|:---:|
| `GET` | `/admin/users` | 전체 사용자 목록 | **Admin** |
| `POST` | `/admin/users/:id/approve` | 사용자 승인 | **Admin** |
| `POST` | `/admin/users/:id/reject` | 사용자 승인 거절 | **Admin** |
| `DELETE` | `/admin/users/:id` | 사용자 강제 탈퇴. 응답의 `filesNotDeleted` 는 지우지 못해 서버 디스크에 남은 미디어 파일의 수다 (#1460) | **Admin** |
| `GET` | `/admin/stats` | 시스템 통합 통계 | **Admin** |
| `GET` | `/admin/jobs` | 전체 작업 목록 | **Admin** |
| `GET` | `/admin/settings/lora` | LoRA 전역 설정 | **Admin** |
| `PUT` | `/admin/settings/lora` | LoRA 전역 설정 수정 (Civitai API 키 / NSFW 정책 등) | **Admin** |
