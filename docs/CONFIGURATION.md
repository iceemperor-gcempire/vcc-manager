# VCC Manager 환경 설정 가이드

VCC Manager 는 `.env` (개발) / `.env.production` (프로덕션) 파일로 환경 변수를 관리한다. 생성 서버(ComfyUI · OpenAI · OpenAI Compatible · Gemini)의 주소와 API 키는 환경 변수가 아니라 **관리자 화면 > 서버 관리**에서 서버마다 등록한다.

> Docker Compose 로 띄우면 일부 값은 Compose 파일이 정한다 (아래 표의 "Compose" 설명). `.env` 에 적어도 그 값이 쓰이지 않는 칸이 있으니 표를 확인한다.

## 파일 위치

```bash
# 개발용
cp .env.example .env

# 프로덕션
cp .env.production.example .env.production
```

> 환경변수가 추가/변경/삭제되면 `docker-compose.yml`, `docker-compose.prod.yml`, `scripts/deploy-prod.sh`, `scripts/stop-prod.sh` 도 함께 점검할 것 (root [CLAUDE.md](../CLAUDE.md) "작업 시 유의사항" 참고).

## 서버

| 변수 | 설명 | 기본값 |
|---|---|---|
| `NODE_ENV` | 직접 실행할 때의 모드. Compose 는 개발 · 운영 모두 `production` 으로 띄운다 | `development` |
| `PORT` | 직접 실행할 때 백엔드가 듣는 포트. Compose 는 컨테이너 안 `3000` 으로 고정한다 (호스트 포트는 `BACKEND_PORT`) | `3000` |

## Docker 호스트 포트

`docker-compose.yml` 가 호스트로 노출하는 포트.

| 변수 | 설명 | 기본값 |
|---|---|---|
| `FRONTEND_PORT` | 프론트엔드 (nginx) | `8136` |
| `BACKEND_PORT` | 백엔드 API | `3136` |
| `MCP_PORT` | MCP HTTP 서버 (컨테이너 안에서는 `3100`) | `4136` |
| `MONGODB_PORT` | (개발용) MongoDB. 프로덕션은 미노출 | `27017` |
| `REDIS_PORT` | (개발용) Redis. 프로덕션은 미노출 | `6379` |

## 데이터베이스 / Redis

| 변수 | 설명 |
|---|---|
| `MONGO_ROOT_USER` | MongoDB 루트 계정 |
| `MONGO_ROOT_PASSWORD` | MongoDB 루트 비밀번호 (프로덕션 필수 변경) |
| `MONGO_DB` | 기본 DB 명 (`vcc-manager`) |
| `MONGODB_URI` | 직접 실행할 때의 연결 문자열 (비우면 `localhost`). Compose 는 위 세 값으로 주소를 만들어 넘긴다 |
| `REDIS_PASSWORD` | Redis 비밀번호 (프로덕션 필수 변경) |
| `REDIS_URL` | 직접 실행할 때의 Redis 주소 (`redis://:<pw>@<host>:<port>`). 직접 실행할 때는 꼭 적는다 — 비우면 생성 대기열은 `localhost` 로, 파이프라인 · 작업 절차의 대기열은 Compose 안의 이름(`redis`)으로 붙으려 한다. Compose 는 `REDIS_PASSWORD` 로 주소를 만든다 |

## 인증 / 보안

| 변수 | 설명 |
|---|---|
| `JWT_SECRET` | JWT 서명 키. **32자 이상.** 없거나, 예시 설정 파일의 값 그대로이거나, 32자보다 짧으면 서버가 켜지지 않는다 (v5~) |
| `JWT_EXPIRES_IN` | 토큰 만료 (예: `7d`) |
| `ADMIN_EMAILS` | 관리자로 지정할 이메일 (쉼표 구분). **메일 소유가 확인된 계정**에만 권한이 붙는다 — [첫 관리자 만들기](INSTALLATION.md#첫-관리자-만들기). 목록에 없는 계정의 관리자 권한은 서버를 올릴 때 꺼진다 (비어 있으면 모두) — [관리자 목록을 고친 뒤](INSTALLATION.md#관리자-목록을-고친-뒤) |
| `BACKUP_ENCRYPTION_KEY` | 백업 ZIP 안의 API 키 등 민감정보를 암호화하는 키. **64자리 hex** (`openssl rand -hex 32`). 분실 시 백업의 암호화 항목 복구 불가. **필수 (v5~)** — 백업을 만들 때 필요하고, `CONFIG_ENCRYPTION_KEY` 를 따로 두지 않으면 DB 에 저장하는 API 키도 이 키로 암호화한다. 서버는 켤 때 암호화 키(`CONFIG_ENCRYPTION_KEY`, 없으면 이 값)가 없거나 형식이 틀리면 켜지지 않는다. DB 에 암호화하지 않은 채 저장돼 있던 API 키는 서버를 켤 때 암호화된다 |
| `CONFIG_ENCRYPTION_KEY` | 선택. DB 에 저장하는 provider API 키를 다른 키로 암호화하고 싶을 때만 (64자리 hex). 비우면 `BACKUP_ENCRYPTION_KEY` 를 쓴다. 잃으면 저장된 API 키를 되살릴 수 없다 |
| `SIGNUP_RATE_LIMIT_MAX` | 한 주소에서 1시간에 할 수 있는 가입 수 (기본 3). 개발 · 시험 환경에서 늘릴 때만 (개발 Compose 만 넘긴다) |

> Signed URL HMAC 키는 `JWT_SECRET` 을 재사용하므로 별도 설정 불필요.

## Google OAuth

| 변수 | 설명 |
|---|---|
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | GCP OAuth Credentials. **비워 두면 Google 로그인을 쓰지 않는다** — 버튼이 보이지 않고 경로도 닫힌다. ID 가 `….apps.googleusercontent.com` 꼴이 아니거나 시크릿이 8자보다 짧아도 쓰지 않는 것으로 본다 |
| `GOOGLE_CALLBACK_URL` | 콜백 URL (개발: `http://localhost:8136/api/auth/google/callback`, 프로덕션: `https://<domain>/api/auth/google/callback`) |

> 콜백 주소는 로그인 화면과 **같은 호스트**여야 한다 — 로그인을 시작한 브라우저에 둔 쿠키를 돌아올 때 대조한다 (호스트가 다르면 쿠키가 실리지 않아 로그인이 거절된다). 경로는 `/api/auth/google/callback` 이고, Google Cloud Console 의 승인된 리디렉션 URI 에도 같은 주소를 등록한다.

## 파일 / 백업

| 변수 | 설명 | 기본값 |
|---|---|---|
| `UPLOAD_PATH` | 미디어 저장 경로. Compose 는 개발 · 운영 모두 `/app/uploads` (named volume) 로 고정한다 | `./uploads` (직접 실행) |
| `MAX_FILE_SIZE` | 업로드 최대 byte — 이미지·비디오·오디오 공통 | `31457280` (30MB) |
| `NGINX_MAX_BODY_SIZE` | 웹 화면 nginx 의 요청 본문 상한. `MAX_FILE_SIZE` 보다 크게 둔다 — 작으면 nginx 가 먼저 413 으로 잘라 앱 로그에 아무것도 남지 않는다. 브라우저로 올리는 백업 파일도 이 상한에 걸린다 | `150M` |
| `BACKUP_PATH` | 백업 ZIP 저장 경로. Compose 는 `/app/backups` 로 고정한다 | `./backups` (직접 실행) |
| `BACKUP_HOST_PATH` | 백업 ZIP 을 호스트의 이 경로에 둔다 (bind mount). 비우면 Docker named volume(`backups_data`) | (비움) |

## CORS / 프론트엔드

| 변수 | 설명 |
|---|---|
| `FRONTEND_URL` | 화면의 공개 주소 (예: `http://localhost:8136`, `https://<domain>`). **`https://` 로 적어야 로그인 쿠키가 https 전용 · 보호된 이름(`__Host-`)으로 나간다** — https 로 서비스하면서 `http://` 로 적어 두면 그 보호를 쓰지 못한다. 반대로 http 로만 접속하는 설치본에 `https://` 로 적으면 로그인이 되지 않는다 |

> **화면과 API 는 같은 주소 아래에 둔다** (기본 구성: nginx 가 `/api` 를 백엔드로 넘긴다). 로그인 쿠키는 같은 출처의 요청에만 실리므로, 화면과 API 를 서로 다른 주소에 둔 구성은 로그인이 되지 않는다 — 프록시로 같은 주소 아래에 둔다.
>
> **http 설치본(내부망)**: 로그인 쿠키에 `Secure` · `__Host-` 보호가 없다. 네트워크에서 쿠키 · 비밀번호 · API 키를 볼 수 있고, 같은 도메인의 다른 하위 도메인이 쿠키를 대신 심을 수 있다. 믿을 수 있는 내부망에서만 쓰고, 믿지 못하는 서비스와 호스트 · 상위 도메인을 나눠 쓰지 않는다.

### 프런트엔드 빌드 · 개발 서버

| 변수 | 위치 | 설명 |
|---|---|---|
| `VITE_API_URL` | `.env.production` | 프런트엔드 빌드 때의 API 경로. 운영 Compose 만 빌드 인자로 넘긴다. 기본 `/api` (nginx 프록시) — 다른 주소의 전체 URL 은 쓰지 않는다 |
| `VITE_DEV_API_TARGET` | 셸 (`frontend/.env` 는 읽지 않는다) | 수동 설치의 Vite 개발 서버가 `/api` 를 넘길 백엔드 주소. 기본 `http://localhost:3136` |
| `VITE_RECENT_JOBS_INTERVAL` · `VITE_QUEUE_STATUS_INTERVAL` | `frontend/.env` | 작업 목록 · 큐 상태를 다시 읽는 주기(ms). 기본 3000 · 10000 |

## SMTP (비밀번호 재설정 이메일)

| 변수 | 설명 |
|---|---|
| `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` | SMTP 서버 |
| `SMTP_USER` / `SMTP_PASSWORD` | 인증 계정 (Gmail 의 경우 앱 비밀번호) |
| `SMTP_FROM_EMAIL` / `SMTP_FROM_NAME` | 발신자 표기 |

## Signed URL

| 변수 | 설명 | 기본값 |
|---|---|---|
| `SIGNED_URL_EXPIRY` | 만료 시간 (초) | `3600` (1시간) |
| `SIGNED_URL_ROUND_SECONDS` | 만료 라운딩 간격 (초). 동일 구간 내 동일 URL 보장 → 비디오 깜박임 방지 | `1440` (24분) |

## MCP Server

| 변수 | 설명 |
|---|---|
| `MCP_PORT` | HTTP 모드의 호스트 포트 (`4136` 기본). 컨테이너 안에서는 `3100` |
| `VCC_API_KEY` | **stdio 모드 전용** 로컬 MCP 서버용. HTTP 모드는 클라이언트 Bearer 토큰 사용 |
| `VCC_BASE_URL_FOR_MCP` | MCP 의 `download_result` 가 서명된 링크를 돌려줄 때 쓰는 VCC 기준 주소 (MCP 클라이언트가 실제로 열 수 있는 주소). 비우면 이미지는 base64 로, 영상 · 오디오는 메타데이터만 돌려준다 (파일 없음) |

상세 운영 정책은 [MCP_SERVER.md](./MCP_SERVER.md) 참고.

## 환경 변수가 아닌 것

아래는 **관리자 화면**에서 설정한다.

- 생성 서버의 주소 · API 키 (ComfyUI · OpenAI · OpenAI Compatible · Gemini) — 관리자 > 서버 관리. 예전의 `COMFY_UI_BASE_URL` · `GEMINI_API_KEY` · `OPENAI_IMAGE_API_KEY` 는 읽지 않는다
- Civitai API 키 — 관리자 > 모델 관리의 위쪽 공용 칸. 화면에 넣은 값이 없으면 `CIVITAI_API_KEY` 환경 변수를 읽지만, Compose 는 이 값을 넘기지 않는다

---
**마지막 업데이트**: 2026-12-13 (v5.0.1)
