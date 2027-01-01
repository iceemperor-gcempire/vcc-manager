# VCC Manager 설치 가이드

## 🚀 빠른 시작 (Docker - 권장)

### 사전 요구사항
- **Docker** 와 **Docker Compose** (`docker compose` 명령)
- **Git**
- (선택) `.env` 점검 도구를 쓰려면 호스트에 **Node.js 22** 와 **pnpm**

### 1단계: 프로젝트 복제
```bash
git clone https://github.com/iceemperor-gcempire/vcc-manager.git
cd vcc-manager
```

### 2단계: 환경 설정
```bash
cp .env.example .env
```

`.env` 에서 아래 값을 채웁니다. 처음 두 값(암호화 키는 `CONFIG_ENCRYPTION_KEY` 를 따로 두면 그 값)이 맞지 않으면 서버가 켜지지 않고, 로그에 까닭과 고치는 법이 나옵니다.

| 변수 | 넣을 값 |
|---|---|
| `JWT_SECRET` | 32자 이상. 예시 파일의 값 그대로면 안 됩니다 (`openssl rand -hex 32`) |
| `BACKUP_ENCRYPTION_KEY` | 64자리 hex (`openssl rand -hex 32`). 외부 서비스의 API 키와 백업을 암호화합니다. 잃어버리면 암호화된 값을 되살릴 수 없으니 따로 보관하세요 |
| `ADMIN_EMAILS` | 관리자로 쓸 메일 주소 (쉼표로 여럿). 아래 [첫 관리자 만들기](#첫-관리자-만들기) 참고 |
| `FRONTEND_URL` | 사용자가 브라우저로 여는 주소. 기본은 `http://localhost:8136` |
| `MONGO_ROOT_PASSWORD` · `REDIS_PASSWORD` | DB · Redis 비밀번호. 예시 파일의 값 그대로 두면 누구나 아는 비밀번호로 뜹니다 — 다른 기계에서 닿는 곳에서는 꼭 바꾸세요 |

빈 비밀 값을 한 번에 만들려면 (호스트에 Node.js 가 있을 때):
```bash
pnpm run env:doctor                                  # 빠진 값 · 비어 있는 값 · 예시 값 그대로인 값을 찾는다
node scripts/env-doctor.js --fix --generate-secrets  # 빠진 키를 더하고 비어 있는 비밀 값을 만든다 (.env.bak 백업)
```

> 개발 구성(`docker-compose.yml`)은 MongoDB(27017) · Redis(6379) 포트를 호스트에 엽니다. 외부에서 닿는 서버에는 운영 구성을 쓰세요 — [배포 가이드](./DEPLOYMENT.md).

### 3단계: 서비스 실행
```bash
docker compose up -d
docker compose logs -f backend   # 켜지는 과정 확인
```

### 4단계: 접속 확인
- **웹 화면**: http://localhost:8136
- **백엔드 API**: http://localhost:3136/api (웹 화면 주소 아래 `/api` 로도 열립니다)
- **MCP 서버**: http://localhost:4136
- **상태 확인**: `curl http://localhost:3136/health` — 앱 버전과 상태를 돌려줍니다

포트는 `.env` 의 `FRONTEND_PORT` · `BACKEND_PORT` · `MCP_PORT` 로 바꿉니다.

---

## 🔧 수동 설치 (개발 환경)

Docker 없이 호스트에서 직접 띄우는 방법입니다. 개발할 때만 권합니다.

### 사전 요구사항
- **Node.js 22** (프런트엔드 빌드 도구가 20.19 이상 또는 22.12 이상을 요구합니다)
- **pnpm** — 이 저장소는 pnpm 만 씁니다. npm 으로 설치하면 실패합니다
- **MongoDB** 7.0 이상, **Redis** 7.0 이상
- **ffmpeg · ffprobe** — 올린 영상 · 오디오의 내용을 확인할 때 씁니다
- **ComfyUI** (선택)

### 1. MongoDB · Redis
```bash
# macOS (Homebrew)
brew install mongodb-community redis ffmpeg

# 또는 Docker 로 둘만 띄우기
docker run -d -p 27017:27017 --name mongodb mongo:7.0
docker run -d -p 6379:6379 --name redis redis:7.2-alpine
```

### 2. 백엔드
```bash
pnpm install
cp .env.example .env
# .env 에서 JWT_SECRET · BACKUP_ENCRYPTION_KEY · ADMIN_EMAILS 를 채우고,
# PORT=3136 으로 바꾼다 (프런트엔드 개발 서버가 3136 으로 API 를 넘긴다)
# MONGODB_URI 는 비우면 localhost 를 쓴다. REDIS_URL 은 꼭 적는다 (예: redis://localhost:6379) —
# 비우면 파이프라인 · 작업 절차의 대기열이 Compose 안의 이름(redis)으로 붙으려 한다
set -a && . ./.env && set +a   # 서버가 .env 를 읽기 전에 JWT_SECRET 을 보는 곳이 있어 셸에 먼저 올린다
pnpm run dev
```

### 3. 프런트엔드
```bash
cd frontend
pnpm install
pnpm run dev    # http://localhost:3000
```

개발 서버는 `/api` 요청을 `http://localhost:3136` 으로 넘깁니다. 백엔드를 다른 포트로 띄웠다면 셸에서 `VITE_DEV_API_TARGET=http://localhost:<포트> pnpm run dev` 로 바꿉니다. 로그인 쿠키는 같은 주소의 요청에만 실리므로, 화면과 API 를 서로 다른 주소로 열지 않습니다. 이때 `.env` 의 `FRONTEND_URL` 은 `http://localhost:3000` 으로 둡니다.

---

## ⚙️ 환경 변수

전체 목록과 설명은 [환경 설정](./CONFIGURATION.md) 과 `.env.example` 에 있습니다. 설치할 때 자주 만지는 것만 적습니다.

### 포트

| 변수 | 기본값 | 설명 |
|---|---|---|
| `FRONTEND_PORT` | 8136 | 웹 화면 (nginx) |
| `BACKEND_PORT` | 3136 | 백엔드 API |
| `MCP_PORT` | 4136 | MCP 서버 (컨테이너 안에서는 3100) |
| `MONGODB_PORT` · `REDIS_PORT` | 27017 · 6379 | 개발 구성에서만 호스트에 엽니다 |

### Google 로그인 (선택)

1. [Google Cloud Console](https://console.cloud.google.com) 에서 OAuth 2.0 클라이언트 ID 를 만듭니다.
2. 승인된 리디렉션 URI 에 `GOOGLE_CALLBACK_URL` 과 같은 값을 넣습니다.
3. `.env` 에 적습니다.

```bash
GOOGLE_CLIENT_ID=…apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=…
GOOGLE_CALLBACK_URL=http://localhost:8136/api/auth/google/callback
```

`GOOGLE_CLIENT_ID` 가 Google 클라이언트 ID 꼴이고 `GOOGLE_CLIENT_SECRET` 이 8자 이상일 때만 로그인 화면에 Google 버튼이 나옵니다. 콜백 주소는 `/api/auth/google/callback` 으로 끝나야 합니다.

### 파일 업로드

```bash
MAX_FILE_SIZE=31457280      # 30MB (이미지 · 영상 · 오디오 공통)
NGINX_MAX_BODY_SIZE=150M    # MAX_FILE_SIZE 보다 크게 둔다 — 작으면 nginx 가 먼저 잘라 413 이 난다
```

ComfyUI · OpenAI · Gemini 같은 생성 서버는 환경 변수가 아니라 관리자 화면에서 등록합니다 — 아래 [초기 모델 / LoRA 동기화](#-초기-모델--lora-동기화-관리자).

---

## 🔍 설치 확인

```bash
docker compose ps                         # 다섯 서비스(mongodb · redis · backend · frontend · mcp-server)가 떠 있는가
docker compose logs backend | tail -50    # 켜질 때 오류가 없는가
curl http://localhost:3136/health         # 백엔드 상태
curl http://localhost:8136/api/auth/status   # 웹 화면을 거친 API — {"googleLogin": …}
```

Redis 는 비밀번호가 걸려 있습니다.
```bash
docker compose exec redis redis-cli --no-auth-warning -a '<.env 의 REDIS_PASSWORD>' ping   # PONG
```

브라우저에서 http://localhost:8136 을 열어 로그인 화면이 보이면 됩니다. 가입은 로그인 화면의 가입 링크(`/signup`)에서 합니다.

---

## 🚨 문제 해결

### 서버가 켜지지 않는다
`docker compose logs backend` 에 까닭이 나옵니다. 대개 `JWT_SECRET` 이나 `BACKUP_ENCRYPTION_KEY` 가 비었거나 형식이 틀린 경우입니다. `pnpm run env:doctor` 로 확인하세요.

### 로그인이 안 된다
`FRONTEND_URL` 이 https 로 시작하면 로그인 쿠키가 https 로만 실립니다. 같은 서버를 http 주소(내부망 IP 등)로 열면 로그인되지 않습니다. 실제로 여는 주소를 적으세요.

### 포트 충돌
```bash
lsof -i :8136
lsof -i :3136
```
다른 프로그램이 쓰고 있으면 `.env` 의 포트 변수를 바꿉니다.

### 다시 빌드하기
```bash
docker compose build --no-cache
docker compose up -d
```

> `docker compose down -v` 는 MongoDB · Redis · 업로드 파일 · 백업이 든 볼륨까지 지웁니다. 데이터를 지우려는 것이 아니면 쓰지 마세요.

---

## 🔐 초기 관리자 설정

### 첫 관리자 만들기

관리자 권한은 **`.env` 의 `ADMIN_EMAILS` 에 적힌 주소이고, 그 메일의 주인임이 확인된 계정**에 붙습니다. 주소를 적어 두는 것만으로는 붙지 않습니다 — 가입은 누구나 아무 주소로나 할 수 있기 때문입니다.

1. `.env` 의 `ADMIN_EMAILS` 에 관리자 메일 주소를 적고 서버를 띄웁니다.
2. 그 주소로 가입합니다.
3. 메일 소유를 확인합니다. 아래 가운데 하나면 됩니다.
   - **Google 로그인**으로 가입했고 Google 이 그 메일을 확인해 둔 계정이라면 이미 확인된 것입니다.
   - 메일 서버(SMTP)를 설정했다면, 로그인 화면의 **비밀번호 찾기**로 재설정을 한 번 끝냅니다.
   - 둘 다 쓰지 않는다면 서버에서 확인 명령을 실행합니다. 가입한 계정이 본인의 것인지 먼저 확인하세요.
     ```bash
     docker compose exec backend node src/scripts/verifyEmail.js admin@example.com          # 무엇이 바뀔지 본다
     docker compose exec backend node src/scripts/verifyEmail.js admin@example.com --apply  # 확인 처리한다
     ```
4. 다시 로그인하면 관리자 권한이 붙습니다.

이전 버전에서 올리는 경우, 이미 관리자인 계정은 서버가 시작될 때 확인된 것으로 넘어갑니다. **그 계정의 주소가 `ADMIN_EMAILS` 에 적혀 있는지 올리기 전에 확인하세요** — 적혀 있지 않으면 아래대로 관리자 권한이 꺼집니다. 관리자를 **추가**할 때는 위 절차를 따릅니다.

### 관리자 목록을 고친 뒤

`ADMIN_EMAILS` 는 백엔드 컨테이너를 만들 때 정해지는 값입니다. `.env` 를 고친 뒤에는 백엔드 컨테이너를 **다시 만들어** 올립니다 — `docker compose up -d backend` (운영은 배포 스크립트). `docker compose restart backend` 는 예전 값을 그대로 씁니다. 아래의 "서버를 다시 올릴 때"는 이렇게 새 값으로 올리는 것을 말합니다.

| 한 일 | 언제 바뀌는가 |
|---|---|
| 목록에서 주소를 **뺐다** | 서버를 다시 올릴 때 그 계정의 관리자 권한이 꺼집니다. 그 계정으로 발급한 API 키도 그때부터 관리자 권한이 없습니다 |
| 목록에 주소를 **더했다** | 서버를 다시 올린 뒤, 그 계정이 (메일 소유가 확인된 상태로) 다음에 로그인할 때 켜집니다 |
| 목록을 **비웠다** (값이 없거나 빠졌다) | 서버를 다시 올릴 때 모든 계정의 관리자 권한이 꺼집니다. 서버 로그에 목록이 비어 있다는 줄이 남습니다 |

- 권한이 꺼진 계정은 지워지지 않고 일반 사용자로 남습니다. 승인 상태와 API 키는 그대로입니다. 권한이 꺼질 때 그 계정은 기본 그룹에 들어갑니다 (가입한 일반 사용자와 같습니다).
- 실수로 목록을 비운 채 올렸다면: 목록에 주소를 다시 적고 서버를 올린 뒤, 그 계정으로 로그인하면 관리자 권한이 돌아옵니다. API 키만 쓰는 계정도 브라우저로 한 번 로그인해야 합니다.
- 서버가 뜰 때 로그에 `관리자 지정 목록 맞추기` 줄이 남습니다 — 목록의 주소 수, 관리자 권한이 켜져 있던 계정 수, 끈 수.
- 백업을 복원한 뒤에도 같은 정리를 합니다 (백업 때의 목록이 지금과 다를 수 있습니다).

---

## 🧩 초기 모델 / LoRA 동기화 (관리자)

설치 직후엔 시스템에 모델 / LoRA 가 비어있습니다. 아래 절차로 admin 이 한 번 등록·동기화하면 사용자가 작업판에서 베이스 모델 / LoRA picker 로 선택 가능합니다.

### 1. 서버 등록
**admin → 서버 관리** 에서 ComfyUI / OpenAI / OpenAI Compatible / Gemini 서버 추가.
- ComfyUI: `serverUrl` (예: `http://comfyui.example.com:8188`). 백엔드는 컨테이너 안에서 돌기 때문에 `localhost` 는 백엔드 컨테이너 자신입니다. 같은 기계의 ComfyUI 라면 Docker Desktop · OrbStack 에서는 `http://host.docker.internal:8188` 을, 리눅스 Docker 에서는 그 기계의 주소를 씁니다
- SaaS 계열: `serverUrl` + API key (서버 등록 시 입력)

### 2. (ComfyUI 만) `vcc-file-hash` 커스텀 노드 설치
체크포인트 / LoRA 의 SHA256 해시를 ComfyUI 가 제공하기 위해 필요합니다. Civitai 메타데이터 매칭의 전제.

```bash
# ComfyUI 의 custom_nodes 폴더에 복사 또는 심볼릭 링크
cp -r /path/to/vcc-manager/tools/comfyui-vcc-file-hash ComfyUI/custom_nodes/
# 또는
ln -s /path/to/vcc-manager/tools/comfyui-vcc-file-hash ComfyUI/custom_nodes/comfyui-vcc-file-hash

# ComfyUI 재시작
```

설치 확인:
```bash
curl "http://<comfyui-url>/api/vcc/file-hash/ping"
# 응답에 "version": "3.1" 이 보이면 정상
```

> v3.1+ 부터 vcc-manager 동기화 시작 시 자동으로 `POST /api/vcc/file-hash/refresh/{folder_type}` 호출 → ComfyUI 의 stale 파일 목록을 강제 갱신. 파일 삭제 등이 즉시 반영됩니다.

### 3. (선택) Civitai API key 등록
파일 SHA256 으로 Civitai 메타데이터 (모델 이름·버전·트리거 워드·미리보기 이미지 등) 를 받기 위한 단계. 키 없이도 동기화는 가능하지만 rate limit 이 5배 느림 (1초/요청 → 0.2초/요청).

**admin → 모델 관리** 페이지 상단 공용 헤더의 **\"Civitai API 키\"** 항목에서 입력 → 저장.

### 4. 모델 / LoRA 동기화
**admin → 모델 관리** → 상단의 서버 선택기에서 대상 서버 선택 → **\"베이스 모델\"** 탭 → **\"동기화\"** 버튼 클릭.
- 진행률 표시 (해시 계산 → Civitai 조회)
- 완료 후 카드 그리드 / image-list / list 3종 view mode 로 결과 확인 가능
- **\"LoRA\"** 탭에서도 동일 동작 (ComfyUI 서버만)

NSFW 모델 / 이미지 숨김 토글도 공용 헤더에서 설정. 작업판 사용자 페이지 picker 에 동일 토글 (user preference) 도 제공.

### 5. (선택) 캐시 완전 삭제 후 재동기화
일반 \"동기화\" 는 기존 hash 를 재사용해 빠르지만, 드물게 hash 까지 다시 계산하고 싶을 때:
**admin → 모델 관리** 페이지 상단의 **\"캐시 삭제\"** 버튼 → 확인 → 다시 \"동기화\".

체크포인트는 파일당 SHA256 계산이 수십 초~분 단위라 시간이 오래 걸립니다.

---

## 📚 다음 단계

설치 완료 후 다음 문서들을 참조하세요:

- **[환경 설정](./CONFIGURATION.md)** - 상세한 설정 옵션
- **[개발 가이드](./DEVELOPMENT.md)** - 개발 환경 구성
- **[사용법](./USER_GUIDE.md)** - 기본 사용법
- **[문제 해결](./TROUBLESHOOTING.md)** - 일반적인 문제 해결

---

**도움이 필요하시면 GitHub Issues에 문의해 주세요.**