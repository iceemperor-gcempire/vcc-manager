# Visual Content Creator (VCC) Manager — 개발 문서

VCC Manager 의 백엔드 / 프론트엔드 / MCP 서버 구조와 핵심 모듈을 설명한다. Claude Code 작업 지침은 root [CLAUDE.md](../../CLAUDE.md), 환경변수는 [CONFIGURATION.md](./CONFIGURATION.md), API 명세는 [API.md](./API.md), MCP 도구 명세는 [MCP_SERVER_API.md](./MCP_SERVER_API.md) 를 참고.

## 프로젝트 개요

여러 AI 이미지/비디오/텍스트 생성 provider 를 단일 작업판(Workboard) 모델로 추상화하여 관리하는 웹 애플리케이션.

- **지원 provider** (`serverType`): `OpenAI`, `OpenAI Compatible` (Ollama / LiteLLM 등), `Gemini`, `ComfyUI` — 목록·capability 의 단일 source 는 `src/constants/serverTypes.js` (#745, 아래 "신규 serverType 추가 절차" 참고)
- **출력 형식** (`outputFormat`): `image`, `video`, `text` — provider 별 capability matrix 에서 결정
- **인증**: JWT (웹) + API Key (MCP / 외부) — 세부 정책은 root `CLAUDE.md` "알려진 패턴 및 주의사항" 참고

## 아키텍처

```
┌──────────────┐    ┌─────────────────┐    ┌──────────────────────┐
│  Frontend    │    │    Backend      │    │  External Providers  │
│  (React 18)  │◄──►│  (Express)      │◄──►│  ComfyUI / OpenAI /  │
│  CRA + MUI   │    │  Bull Queue     │    │  Gemini / Compatible │
│  React Query │    │  Mongoose       │    └──────────────────────┘
└──────────────┘    └─────────────────┘             ▲
       ▲                    │                       │
       │                    ▼                       │
┌──────────────┐    ┌─────────────────┐    ┌──────────────────┐
│   Nginx      │    │  MongoDB +      │    │  MCP Server      │
│ (reverse     │    │  Redis (Bull)   │    │  (stdio + HTTP)  │
│  proxy)      │    └─────────────────┘    └──────────────────┘
└──────────────┘
```

## 디렉토리 구조

전체 구조는 root [CLAUDE.md](../../CLAUDE.md#주요-디렉토리-구조) 참고. 본 문서는 모듈별 진입점만 다룬다.

## 백엔드 핵심 모듈

| 모듈 | 위치 | 역할 |
| --- | --- | --- |
| 인증 | `src/routes/auth.js` | 이메일/비밀번호 + Google OAuth, 비밀번호 재설정 (v1.2.4) |
| API Key | `src/routes/apikeys.js` | 사용자별 API Key 발급/관리 (v1.3.6) |
| 작업판 | `src/routes/workboards.js` | Server·outputFormat 기반 작업판 CRUD |
| 작업 큐 | `src/services/queueService.js` | `SERVICE_MAP[(serverType, outputFormat)]` dispatcher (v1.8.0) |
| ComfyUI | `src/services/comfyUIService.js` | 워크플로우 실행 / WebSocket 모니터링 / 이미지 업로드 |
| OpenAI Chat | `src/services/openAIChatService.js` | OpenAI 공식 + Local LLM (Ollama / LiteLLM) 공통 (v1.8.0) |
| Gemini | `src/services/geminiService.js` | 이미지 + 텍스트 생성 (v1.7.0 / v1.8.2) |
| GPT Image | `src/services/gptImageService.js` | OpenAI 이미지 생성 (`gpt-image-2` 포함, v1.7.3) |
| Signed URL | `src/utils/signedUrl.js` + `src/routes/files.js` | HMAC 기반 미디어 접근 제어 (v1.4.0) |
| 응답의 미디어 주소 | `src/utils/mediaAddress.js` + `src/services/mediaById.js` | 응답 본문을 만드는 동안 미디어 문서의 주소 칸에 서명 · id 로 적힌 미디어를 풀어 싣기 (#1419) |
| 백업/복원 | `src/services/backupService.js` / `src/services/restoreService.js` | 시스템 백업 (v1.2.4) |
| 마이그레이션 | `src/migrations/` | Mongoose 일회성 스크립트 |
| 단위 테스트 | `src/tests/` | Jest (signedUrl, escapeRegex, queueService 등) |

## 프론트엔드 핵심 모듈

| 모듈 | 위치 | 역할 |
| --- | --- | --- |
| 인증 컨텍스트 | `frontend/src/contexts/AuthContext.js` | 전역 사용자 상태, 토큰 관리 |
| 작업판 템플릿 | `frontend/src/templates/` | `<serverType>-<outputFormat>.json` + `index.js` 로더 + `capabilities.js` (capability matrix) (v1.8.0). 한 조합에 여럿이면 `index.js` 에 배열로 등록하고 만들기 화면이 "시작 양식" 으로 고르게 한다. 배포용 판 파일과 같은 템플릿(OpenAI 이미지)은 `node scripts/sync-workboard-templates.js` 가 `workboards/` 에서 만든다 — 손으로 고치지 않는다 (#1142) |
| 관리자 작업판 편집 | `frontend/src/components/admin/WorkboardManagement.js` | 작업판 생성·편집, 템플릿 기반 폼 |
| 공통 컴포넌트 | `frontend/src/components/common/` | 13개 공통 다이얼로그/패널 (root `CLAUDE.md` "공통 컴포넌트 활용" 참고) |

## 신규 serverType(provider) 추가 절차 (#745)

serverType 목록·capability·헬스체크 spec 의 **단일 source 는 `src/constants/serverTypes.js`** 다.
frontend(`frontend/src/templates/capabilities.js`)와 mcp-server(`mcp-server/src/constants/serverTypes.js`)는
모듈 시스템이 달라(ESM vs CJS) 직접 공유가 불가능한 **생성된 mirror** 이며, 손으로 고치지 않는다.

1. `src/constants/serverTypes.js` 의 `SERVER_TYPE_SPECS` 에 새 타입 spec 추가
   (label / color / outputFormats / modelSource / healthCheck / defaultUrl / icon)
2. `node scripts/sync-server-type-mirrors.js` 실행 → frontend/mcp mirror 재생성
3. `src/services/queueService.js` 에 provider service 핸들러 작성 + `SERVICE_MAP` 에
   `'<타입>:<format>'` 키 연결 (image/video capability 는 핸들러가 없으면 테스트 실패)
4. `frontend/src/templates/<타입>-<format>.json` 템플릿 작성 + `index.js` `TEMPLATES` 에 등록
   (배포용 판 파일이 있으면 `scripts/sync-workboard-templates.js` 의 `TEMPLATE_SOURCES` 에 넣어 생성한다)
   (capability 조합마다 템플릿 필요 — 테스트로 검증)
5. `npx jest` — `serverTypesSingleSource.test.js` (capability↔SERVICE_MAP 정합)
   + `serverTypesMirror.test.js` (mirror 동기화·템플릿 커버리지) 통과 확인
6. 선택: `frontend/src/components/common/WorkboardCatalog.js` 의 `deriveSvc`/`SERVER_AXIS`
   (카탈로그 필터 축 — 미등록 시 'other' 로 안전 폴백), `src/utils/pricing.js` (비용 추정),
   모델 목록 fetcher (`modelMetadataService.js` — 새 `modelSource` 값이 필요한 경우)

타입 deprecate 시에는 `DEPRECATED_SERVER_TYPE_SPECS` 로 옮기고 `migrateTo` 를 지정한다
(Mongoose enum 잔존 + 작업판 import 폴백 + 신규 생성 차단이 자동 적용).

## MCP 서버

`mcp-server/src/server.js` 가 McpServer 인스턴스를 생성하고, `tools/{workboards,jobs,media}.js` 에서 도구를 등록한다. stdio + Streamable HTTP 양 모드 지원. 멀티유저 인증 / `VCC_BASE_URL_FOR_MCP` 등 운영 정책은 root `CLAUDE.md` 와 [MCP_SERVER.md](./MCP_SERVER.md) 참고.

## 데이터베이스 스키마

핵심 모델 (`src/models/`):

- **User** — 이메일 / 비밀번호 / 닉네임 / `isAdmin` / `apiKeys[]` (최대 10개) / `passwordResetToken` / 사용자 설정 (`preferences.deleteContentWithHistory` 등)
- **Server** — `serverType` (`OpenAI` / `OpenAI Compatible` / `Gemini` / `ComfyUI`), `baseUrl`, `apiKey`, healthcheck 결과
- **Workboard** — `serverId`, `outputFormat` (`image` / `video` / `text`), `baseInputFields`, `additionalInputFields`, `workflowData` (ComfyUI 만 사용, `default: ''`)
- **ImageGenerationJob** — `userId`, `workboardId`, `serverId`, `inputData` (prompt / aiModel / additionalParams), `resultImages[]` / `resultVideos[]`, `progress`, `error`, `resolvedWorkflow` (ComfyUI 디버깅용)
- **GeneratedImage** / **GeneratedVideo** — `jobId` (선택), `userId`, `path`, `metadata`, `tags[]`
- **ApiKey** — 해시된 키 + 라벨 + `lastUsedAt`
- **BackupJob** / **RestoreJob** — 백업·복원 잡 (v1.8.1 에서 TTL 자동 삭제 제거)
- **Project** — 프로젝트 분류 + 커버 이미지 (v1.3.0)
- **PromptData** — 프롬프트 라이브러리 (v1.2.4)
- **Tag** — 사용자 기반 태그 (v1.2.4)
- **LoraCache** / **ServerLoraCache** / **ServerModelCache** — 외부 모델 카탈로그 캐시 (ServerModelCache 는 v2.0 신규: ComfyUI checkpoint + SaaS provider 모델 통합 관리)

## 트러블슈팅 / 운영

운영 트러블슈팅은 [TROUBLESHOOTING.md](./TROUBLESHOOTING.md), 백업/복원은 [BACKUP_RESTORE.md](./BACKUP_RESTORE.md), 보안은 [SECURITY.md](./SECURITY.md) 참고.

## 라이선스

MIT — [LICENSE](../LICENSE) 참고.

오픈소스 라이브러리 목록은 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) (생성 파일). 고지 원문은 세 Dockerfile 이 빌드할 때 `scripts/third-party-notices.cjs` 로 만든다 — 웹은 `/third-party-licenses.txt`, 백엔드·MCP 는 컨테이너의 `/app/THIRD_PARTY_LICENSES.txt`.

- 운영 의존성을 추가하면 `pnpm run licenses:update` 로 목록을 갱신한다 (`thirdPartyNotices.test.js` 가 직접 의존성 누락을 잡는다)
- 허용형(MIT·ISC·BSD·Apache-2.0 등) 밖 라이선스가 들어오면 갱신이 실패한다. 조건을 확인하고 `scripts/third-party-license-review.json` 에 판단을 남긴다 (플랫폼별 바이너리는 `이름-*` 접두사로)
- GPL·LGPL 처럼 원문을 함께 실어야 하는 라이선스는 `scripts/license-texts/<SPDX id>.txt` (gnu.org 원본) 를 고지 끝에 부록으로 붙인다. 원문이 없는 카피레프트가 들어오면 갱신이 실패한다
- 백엔드 이미지의 **ffmpeg** (Alpine, GPL 빌드) 는 별도 프로세스로만 부른다 (`execFile('ffmpeg', …)`). 라이브러리로 링크하는 바인딩을 넣으면 백엔드가 GPL 결합 저작물이 되므로 넣지 않는다. 고지의 ffmpeg 버전·라이선스는 빌드할 때 `ffmpeg -L` 에서 읽는다
- libvips (sharp, LGPL-3.0) 는 sharp 의 네이티브 모듈이 별도 공유 라이브러리로 동적 링크한다. libvips 를 고치거나 정적으로 묶지 않는다
- 저장소는 소스만 배포하고 이미지는 설치자가 빌드한다. **빌드한 이미지를 레지스트리 등으로 배포하기 시작하면** 그 안의 GPL·LGPL 바이너리(ffmpeg, libvips)의 소스 제공 의무가 생기므로 그때 방법을 먼저 정한다

---
**마지막 업데이트**: 2026-05-02
