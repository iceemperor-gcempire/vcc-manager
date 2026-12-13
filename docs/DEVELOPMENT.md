# Visual Content Creator (VCC) Manager — 개발 문서

VCC Manager 의 백엔드 / 프론트엔드 / MCP 서버 구조와 핵심 모듈을 설명한다. Claude Code 작업 지침은 root [CLAUDE.md](../CLAUDE.md), 환경변수는 [CONFIGURATION.md](./CONFIGURATION.md), API 명세는 [API.md](./API.md), MCP 도구 명세는 [MCP_SERVER_API.md](./MCP_SERVER_API.md), 테스트는 [TESTING.md](./TESTING.md), 소스 검사가 지키는 구조 규칙은 [CODE_INVARIANTS.md](./CODE_INVARIANTS.md) 를 참고.

## 프로젝트 개요

여러 AI 이미지/비디오/오디오/텍스트 생성 provider 를 단일 작업판(Workboard) 모델로 추상화하여 관리하는 웹 애플리케이션.

- **지원 provider** (`serverType`): `OpenAI`, `OpenAI Compatible` (Ollama / LiteLLM 등), `Gemini`, `ComfyUI`, `d-ice-all` (이미지 게이트웨이) — 목록·capability 의 단일 source 는 `src/constants/serverTypes.js` (#745, 아래 "신규 serverType 추가 절차" 참고)
- **출력 형식** (`outputFormat`): `image`, `video`, `audio`, `text` — provider 별 capability matrix 에서 결정
- **인증**: 브라우저는 서버가 심는 HttpOnly 쿠키(JWT 서명), 프로그램 · MCP 는 API 키(`X-API-Key`). 백엔드는 `Authorization` 헤더를 받지 않는다 — 세부 정책은 root `CLAUDE.md` "인증 정책" 참고
- **패키지 관리자**: pnpm 전용 (루트 · `frontend/` · `mcp-server/`). npm 으로 설치하면 실패한다

## 아키텍처

```
┌──────────────┐    ┌─────────────────┐    ┌──────────────────────┐
│  Frontend    │    │    Backend      │    │  External Providers  │
│  (React 18)  │◄──►│  (Express)      │◄──►│  ComfyUI / OpenAI /  │
│  Vite + MUI  │    │  Bull Queue     │    │  Gemini / Compatible │
│  React Query │    │  Mongoose       │    └──────────────────────┘
└──────────────┘    └─────────────────┘             ▲
       ▲                    │                       │
       │                    ▼                       │
┌──────────────┐    ┌─────────────────┐    ┌──────────────────┐
│   Nginx      │    │  MongoDB +      │    │  MCP Server      │
│ (frontend    │    │  Redis (Bull)   │    │  (stdio + HTTP)  │
│  컨테이너)   │    └─────────────────┘    └──────────────────┘
└──────────────┘
```

화면과 API 는 같은 주소 아래에 둔다 — 운영은 웹 화면 컨테이너의 nginx 가 `/api` 를 백엔드로 넘기고, 개발 서버(Vite)는 같은 일을 프록시로 한다. 화면이 보내는 API 요청(`fetch`)은 같은 출처일 때만 로그인 쿠키를 싣는다 (쿠키는 `SameSite=Lax`).

## 디렉토리

| 경로 | 내용 |
|---|---|
| `src/` | 백엔드 (Express). `routes/` · `services/` · `models/` · `middleware/` · `utils/` · `migrations/` · `tests/` |
| `frontend/src/` | 웹 화면 (React + Vite). `pages/` · `components/` · `hooks/` · `services/api.js` · `templates/` |
| `mcp-server/` | MCP 서버 (stdio · Streamable HTTP) |
| `workboards/` | 가져와서 바로 쓰는 배포용 작업판 파일 |
| `scripts/` | 배포 · 동기화 · 점검 도구 (`deploy-prod.sh`, `sync-workboards.js`, `env-doctor.js` 등) |
| `tools/` | ComfyUI 커스텀 노드 (`comfyui-vcc-file-hash`) |
| `e2e/` | Playwright E2E 와 iOS 시뮬레이터 레이아웃 검사 |
| `docs/` | 문서 (색인은 [docs/README.md](./README.md)) |

## 백엔드 핵심 모듈

| 모듈 | 위치 | 역할 |
| --- | --- | --- |
| 인증 | `src/routes/auth.js`, `src/middleware/apiAuth.js`, `src/middleware/sessionCookie.js` | 메일 · Google 로그인, 비밀번호 재설정, 쿠키 로그인과 요청 판정 (`X-VCC-Request` · `X-VCC-Session`) |
| API Key | `src/routes/apikeys.js`, `src/constants/apiKeyScopes.js` | 사용자별 API 키 발급 (용도 `api` · `mcp`, MCP 키 허용 목록) |
| 작업판 | `src/routes/workboards.js` | 작업판 CRUD · 가져오기/내보내기 · 준비 검사 |
| 작업판 사용 판정 | `src/services/workboardUse.js` | "지금 이 사용자가 이 판을 쓸 수 있는가" 한 곳 (적기 · 열기 · 실행) |
| 응답에 싣는 칸 | `src/services/workboardView.js`, `src/services/attachedBoards.js` | 관리자가 아닌 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드의 칸 |
| 생성 요청 | `src/services/generationRequest.js` | `POST /api/jobs/generate` 의 검증 · 작업 기록 · 대기열 등록 |
| 칸 값 읽기 | `src/services/jobFieldValues.js` | 작업 입력에서 판의 칸마다 값 하나를 읽는 순서 |
| 실행 명세 | `src/services/jobRun.js` | 작업 문서에 적는 판의 사본(`workflowData`) · 실행 명세(`runSpec`). 대기열 항목은 작업 id 하나 |
| 작업 큐 | `src/services/queueService.js` | Bull 워커 (동시 5), `SERVICE_MAP[(serverType, outputFormat)]` dispatcher, 워크플로 치환 |
| 작업 정리 | `src/services/jobReconcileService.js`, `src/services/jobDeletionService.js` | 기동 · 복원 뒤 멈춘 작업 정리, 취소 · 삭제 경합 |
| 첨부 | `src/services/attachmentOwnership.js` | 첨부 id 읽기 · 허용 소유자 범위로 파일 읽기 |
| 채팅 | `src/routes/chat.js`, `src/services/chatService.js`, `src/services/chatTools.js`, `src/services/llmToolLoop.js` | LLM 과 대화하며 도구 호출로 작업판을 찾고 생성을 넣는다 |
| LLM 호출 | `src/services/openAIChatService.js`, `src/services/openAIResponsesService.js`, `src/services/geminiService.js`, `src/services/geminiInteractionsService.js` | 텍스트 작업판 실행(Chat Completions · generateContent)과 채팅(OpenAI Responses · Gemini Interactions) |
| ComfyUI | `src/services/comfyUIService.js` | 워크플로 실행 / WebSocket 모니터링 / 이미지 업로드 / 작업별 취소 |
| GPT Image | `src/services/gptImageService.js` | OpenAI 이미지 생성 |
| 파이프라인 · 작업 절차 | `src/services/pipelineRunService.js` | 단계 실행 · 이전 결과 주입 · 단계 직전 재판정 |
| 작업 히스토리 | `src/services/historyService.js`, `historyList.js`, `historyDeletion.js` | 생성 · 대화 · 채팅 · 파이프라인 · 작업 절차를 한 목록으로 |
| 미디어 주소 | `src/utils/signedUrl.js`, `src/utils/mediaAddress.js`, `src/routes/files.js` | 서명 · 만료가 붙은 미디어 주소 |
| 백업/복원 | `src/services/backupService.js`, `src/services/restoreService.js`, `src/services/backupCollections.js` | 백업 대상 컬렉션 · 파일, 복원 옵션 |
| 기동 점검 | `src/config/startupSecrets.js`, `src/migrations/` | 비밀 값 형식 검사, 기동 때 데이터 맞추기 (관리자 목록 · 기본 그룹 · 키 암호화 등) |
| 단위 테스트 | `src/tests/` | Jest |

## 프론트엔드 핵심 모듈

| 모듈 | 위치 | 역할 |
| --- | --- | --- |
| 인증 컨텍스트 | `frontend/src/contexts/AuthContext.js` | 로그인한 사용자와 로그인 번호(세션). 토큰은 다루지 않는다 — 로그인 여부는 `GET /api/auth/me` |
| API 호출 | `frontend/src/services/api.js` | 화면이 붙이는 헤더(`browserHeaders()`). `fetch` 를 직접 쓸 때도 이것을 싣는다 |
| 작업판 템플릿 | `frontend/src/templates/` | `<serverType>-<outputFormat>.json` + `index.js` 로더 + `capabilities.js` (생성된 capability matrix). 한 조합에 여럿이면 `index.js` 에 배열로 등록하고 만들기 화면이 "시작 양식" 으로 고르게 한다. 배포용 판 파일과 같은 템플릿은 `node scripts/sync-workboard-templates.js` 가 `workboards/` 에서 만든다 — 손으로 고치지 않는다 (#1142) |
| 작업판 만들기 · 가져오기 | `frontend/src/components/admin/WorkboardManagement.js` | 템플릿 기반 생성 · 파일 가져오기 |
| 작업판 편집기 | `frontend/src/components/admin/workboardEditor/` | `WorkboardEditor.js` 와 설정 카드들 |
| 채팅 | `frontend/src/pages/Chat.js` | 대화 목록 · 대화 · 작업 상황 패널 |
| 공통 컴포넌트 | `frontend/src/components/common/` | 공용 다이얼로그 · 패널. 목록과 쓰는 규칙은 [design-v2/UI_RULES.md](./design-v2/UI_RULES.md) |

## 채팅 (v5)

1. 화면이 `POST /api/chat/messages` 로 메시지를 보낸다 (대화 상대인 텍스트 작업판 · 모델 · 붙인 이미지).
2. `chatService` 가 그 작업판의 서버 종류에 맞는 API 로 LLM 을 부른다 — OpenAI 는 Responses, OpenAI Compatible 은 Chat Completions, Gemini 는 Interactions.
3. LLM 은 도구(`chatTools`)로 사용자가 쓸 수 있는 작업판을 찾고 생성을 넣는다. 도구 호출은 `llmToolLoop` 가 돌리고, 생성은 보통 작업과 같은 길(`generationRequest`)로 들어간다.
4. 대화는 `ConversationJob` 에, 만든 것은 보통 작업(`ImageGenerationJob`)과 결과물로 저장한다. 그래서 작업 히스토리와 내 콘텐츠에 그대로 보이고, 대화를 지워도 작업은 남는다.

텍스트 작업판을 직접 실행하는 화면(AI 프롬프트 생성 · 텍스트 대화)과 파이프라인은 채팅과 다른 API(OpenAI Chat Completions · Gemini generateContent)를 쓴다 — [LLM_EXTRA_PARAMS.md](./LLM_EXTRA_PARAMS.md).

## 신규 serverType(provider) 추가 절차 (#745)

serverType 목록·capability·헬스체크 spec 의 **단일 source 는 `src/constants/serverTypes.js`** 다.
frontend(`frontend/src/templates/capabilities.js`)와 mcp-server(`mcp-server/src/constants/serverTypes.js`)는
모듈 시스템이 달라(ESM vs CJS) 직접 공유가 불가능한 **생성된 mirror** 이며, 손으로 고치지 않는다.

1. `src/constants/serverTypes.js` 의 `SERVER_TYPE_SPECS` 에 새 타입 spec 추가
   (label / color / outputFormats / modelSource / healthCheck / defaultUrl / icon)
2. `node scripts/sync-server-type-mirrors.js` 실행 → frontend/mcp mirror 재생성
3. `src/services/queueService.js` 에 provider service 핸들러 작성 + `SERVICE_MAP` 에
   `'<타입>:<format>'` 키 연결 (텍스트가 아닌 capability — 이미지 · 영상 · 오디오 — 는 핸들러가 없으면 테스트 실패.
   텍스트는 대기열을 거치지 않는 별도 경로다)
4. `frontend/src/templates/<타입>-<format>.json` 템플릿 작성 + `index.js` `TEMPLATES` 에 등록
   (배포용 판 파일이 있으면 `scripts/sync-workboard-templates.js` 의 `TEMPLATE_SOURCES` 에 넣어 생성한다)
   (capability 조합마다 템플릿 필요 — 테스트로 검증)
5. `pnpm exec jest` — `serverTypesSingleSource.test.js` (capability↔SERVICE_MAP 정합)
   + `serverTypesMirror.test.js` (mirror 동기화·템플릿 커버리지) 통과 확인
6. 선택: `frontend/src/components/common/WorkboardCatalog.js` 의 `deriveSvc`/`SERVER_AXIS`
   (카탈로그 필터 축 — 미등록 시 'other' 로 안전 폴백), `src/utils/pricing.js` (비용 추정),
   모델 목록 fetcher (`modelMetadataService.js` — 새 `modelSource` 값이 필요한 경우)

타입 deprecate 시에는 `DEPRECATED_SERVER_TYPE_SPECS` 로 옮기고 `migrateTo` 를 지정한다
(Mongoose enum 잔존 + 작업판 import 폴백 + 신규 생성 차단이 자동 적용).

## MCP 서버

`mcp-server/src/server.js` 가 McpServer 인스턴스를 만들고, `tools/{workboards,jobs,media,projects,pipelines}.js` 에서 도구를 등록한다. stdio + Streamable HTTP 양 모드 지원. 멀티유저 인증 / `VCC_BASE_URL_FOR_MCP` 등 운영 정책은 [MCP_SERVER.md](./MCP_SERVER.md). MCP 도구가 새 백엔드 경로를 쓰면 MCP 키 허용 목록(`src/constants/apiKeyScopes.js`)에도 넣는다 — `apiKeyScope.test.js` 가 대조한다.

## 데이터베이스 스키마

핵심 모델 (`src/models/`):

- **User** — 메일 / 비밀번호 해시 / 닉네임 / `isAdmin` (`ADMIN_EMAILS` + 메일 확인으로 정해짐) / `isEmailVerified` / `approvalStatus` / `groupIds` / `preferences` (`deleteContentWithHistory` 등) / 즐겨찾기 / `sessionEpoch`
- **ApiKey** — `userId` 로 연결된 별도 컬렉션. 해시된 키 · 이름 · 용도(`api` · `mcp`) · `lastUsedAt` (사용자당 활성 키 10개)
- **Group** — 권한 그룹 (기본 그룹 하나)
- **Server** — `serverType`, `serverUrl`, `configuration.apiKey` (암호화 저장, 응답에 싣지 않음), `isActive`, 헬스체크 결과
- **Workboard** — `serverId`, `outputFormat` (`image` / `video` / `audio` / `text`), `additionalInputFields` (입력 칸 정의), `workflowData` (ComfyUI), `allowedGroupIds`, 모델 · LoRA 정책, `promptGuideIds`, `promptGeneratorInstructions`, `defaultPrompt` · `defaultNegativePrompt`
- **ImageGenerationJob** — 생성 작업 (이미지 · 영상 · 오디오). `userId`, `workboardId`, `inputData`, 넣을 때의 판 사본 `workflowData` · 실행 명세 `runSpec`, `resultImages[]` / `resultVideos[]` / `resultAudios[]`, `progress`, `error` (코드 포함), `resolvedWorkflowData` (ComfyUI 디버깅용)
- **ConversationJob** — 텍스트 대화와 채팅
- **GeneratedImage** / **GeneratedVideo** / **GeneratedAudio** — 결과물 파일. `jobId` (선택), `userId`, 저장 경로, `metadata`, `tags[]`
- **GeneratedText** — 저장한 텍스트 결과. `conversationJobId`, `content`, `model`, `sourcePrompt` 등
- **UploadedImage** / **UploadedVideo** / **UploadedAudio** / **UploadedText** — 올린 파일 · 문서 (세계관 · 컨텍스트 문서 포함)
- **Project** / **Pipeline** / **PipelineRun** — 프로젝트 · 파이프라인 · 실행 기록
- **Sequence** / **SequenceDoc** / **SequenceRun** — 작업 절차 · 그 문서 · 실행 기록
- **HistoryEntry** / **HistoryState** — 작업 히스토리 목록용 기록 (원본에서 다시 만들 수 있다)
- **PromptData** / **PromptGuide** / **Tag** / **ModelLicense** / **SystemSettings**
- **BackupJob** / **RestoreJob** — 백업 · 복원 잡
- **LoraCache** / **ServerLoraCache** / **ServerModelCache** — 외부 모델 카탈로그 캐시 (백업하지 않는다)

## 트러블슈팅 / 운영

운영 트러블슈팅은 [TROUBLESHOOTING.md](./TROUBLESHOOTING.md), 백업/복원은 [BACKUP_RESTORE.md](./BACKUP_RESTORE.md), 보안은 [SECURITY.md](./SECURITY.md) 참고.

## 라이선스

MIT — [LICENSE](../LICENSE) 참고.

오픈소스 라이브러리 목록은 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) (생성 파일). 고지 원문은 세 Dockerfile 이 빌드할 때 `scripts/third-party-notices.cjs` 로 만든다 — 웹은 `/third-party-licenses.txt`, 백엔드·MCP 는 컨테이너의 `/app/THIRD_PARTY_LICENSES.txt`.

- 운영 의존성을 추가하면 `pnpm run licenses:update` 로 목록을 갱신한다 (`thirdPartyNotices.test.js` 가 직접 의존성 누락을 잡는다)
- 허용형(MIT·ISC·BSD·Apache-2.0 등) 밖 라이선스가 들어오면 갱신이 실패한다. 조건을 확인하고 `scripts/third-party-license-review.json` 에 판단을 남긴다 (플랫폼별 바이너리는 `이름-*` 접두사로)
- GPL·LGPL 처럼 원문을 함께 실어야 하는 라이선스는 `scripts/license-texts/<SPDX id>.txt` (gnu.org 원본) 를 고지 끝에 부록으로 붙인다. 원문이 없는 카피레프트가 들어오면 갱신이 실패한다
- 백엔드 이미지의 **ffmpeg** (Alpine, GPL 빌드) 는 별도 프로세스로만 부른다 (`src/utils/ffmpegRun.js`). 라이브러리로 링크하는 바인딩을 넣으면 백엔드가 GPL 결합 저작물이 되므로 넣지 않는다. 고지의 ffmpeg 버전은 빌드할 때 `ffmpeg -version`, 라이선스는 `ffmpeg -L` 에서 읽는다
- libvips (sharp, LGPL-3.0) 는 sharp 의 네이티브 모듈이 별도 공유 라이브러리로 동적 링크한다. libvips 를 고치거나 정적으로 묶지 않는다
- 저장소는 소스만 배포하고 이미지는 설치자가 빌드한다. **빌드한 이미지를 레지스트리 등으로 배포하기 시작하면** 그 안의 GPL·LGPL 바이너리(ffmpeg, libvips)의 소스 제공 의무가 생기므로 그때 방법을 먼저 정한다

---
**마지막 업데이트**: 2026-12-13 (v5.0.1)
