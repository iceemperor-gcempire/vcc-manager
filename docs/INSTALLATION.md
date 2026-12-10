# VCC Manager 설치 가이드

## 🚀 빠른 시작 (Docker - 권장)

### 사전 요구사항
- **Docker** & **Docker Compose**
- **Git**

### 1단계: 프로젝트 복제
```bash
git clone <repository-url>
cd vcc-manager
```

### 2단계: 환경 설정
```bash
# 환경 변수 파일 복사
cp .env.example .env
cp frontend/.env.example frontend/.env

# 필수 환경 변수 설정 (.env 파일 편집)
nano .env
```

### 3단계: 서비스 실행
```bash
# 모든 서비스 시작
docker-compose up -d

# 로그 확인
docker-compose logs -f
```

### 4단계: 접속 확인
- **프론트엔드**: http://localhost
- **백엔드 API**: http://localhost/api
- **상태 확인**: `curl http://localhost/api/auth/status`

---

## 🔧 수동 설치 (개발 환경)

### 사전 요구사항
- **Node.js** 18+
- **MongoDB** 7.0+
- **Redis** 7.0+
- **ComfyUI** (선택사항)

### 1. MongoDB 설치
```bash
# Ubuntu/Debian
sudo apt install mongodb-org

# macOS (Homebrew)
brew install mongodb-community

# Docker
docker run -d -p 27017:27017 --name mongodb mongo:7.0
```

### 2. Redis 설치
```bash
# Ubuntu/Debian
sudo apt install redis-server

# macOS (Homebrew)
brew install redis

# Docker
docker run -d -p 6379:6379 --name redis redis:7.2-alpine
```

### 3. 백엔드 설정
```bash
# 의존성 설치
npm install

# 환경 변수 설정
cp .env.example .env
# .env 파일 편집 필요

# 개발 서버 실행
npm run dev
```

### 4. 프론트엔드 설정
```bash
cd frontend

# 의존성 설치
npm install

# 개발 서버 실행 (포트 3001)
npm start
```

---

## ⚙️ 환경 변수 설정

### 필수 환경변수

| 변수명 | 설명 | 예시 |
|--------|------|------|
| `JWT_SECRET` | JWT 서명 키. 32자 이상 — 없거나 예시 값 그대로면 서버가 켜지지 않는다 | `openssl rand -hex 32` 로 만든 값 |
| `BACKUP_ENCRYPTION_KEY` | 암호화 키. 64자리 hex — 없으면 서버가 켜지지 않는다 | `openssl rand -hex 32` 로 만든 값 |
| `MONGODB_URI` | MongoDB 연결 URI | `mongodb://localhost:27017/vcc-manager` |
| `REDIS_URL` | Redis 연결 URL | `redis://localhost:6379` |

### 포트 환경변수 (선택사항)

Docker Compose에서 모든 서비스의 포트를 환경변수로 제어할 수 있습니다:

| 변수명 | 기본값 | 설명 |
|--------|--------|------|
| `FRONTEND_PORT` | 80 | 프론트엔드 웹서버 포트 |
| `BACKEND_PORT` | 3136 | 백엔드 API 서버 포트 |
| `MONGODB_PORT` | 27017 | MongoDB 데이터베이스 포트 |
| `REDIS_PORT` | 6379 | Redis 캐시 서버 포트 |

```bash
# 포트 설정 예시
echo "FRONTEND_PORT=8080" >> .env
echo "BACKEND_PORT=3001" >> .env
docker-compose up -d
```

### Google OAuth 설정 (선택사항)

1. [Google Cloud Console](https://console.cloud.google.com) 접속
2. 새 프로젝트 생성 또는 기존 프로젝트 선택
3. OAuth 2.0 클라이언트 ID 생성
4. 환경변수 설정:

```bash
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_CALLBACK_URL=http://localhost:3136/api/auth/google/callback
```

### 파일 업로드 설정

```bash
UPLOAD_PATH=./uploads
MAX_FILE_SIZE=31457280  # 30MB (이미지·비디오·오디오 공통)
```

### ComfyUI 연동 (선택사항)

```bash
COMFY_UI_BASE_URL=http://your-comfyui-server:8188
```

---

## 🔍 설치 확인

### 1. 서비스 상태 확인
```bash
# Docker 환경
docker-compose ps
docker-compose logs backend

# 수동 설치
curl http://localhost:3136/health
```

### 2. 데이터베이스 연결 확인
```bash
# MongoDB
mongosh "mongodb://localhost:27017/vcc-manager"

# Redis
redis-cli ping
```

### 3. 기본 기능 테스트
```bash
# API 상태 확인
curl http://localhost:3136/api/auth/status

# 프론트엔드 접속
# 브라우저에서 http://localhost 방문
```

---

## 🚨 문제 해결

### 포트 충돌
```bash
# 포트 사용 중인 프로세스 확인
lsof -i :3136
lsof -i :3001
lsof -i :27017
lsof -i :6379

# 프로세스 종료
kill -9 <PID>
```

### MongoDB 연결 오류
- MongoDB 서비스 실행 상태 확인
- `MONGODB_URI` 환경변수 확인
- 방화벽 설정 확인

### Redis 연결 오류
- Redis 서비스 실행 상태 확인
- `REDIS_URL` 환경변수 확인
- 비밀번호 설정 확인

### Docker 관련 문제
```bash
# 이미지 재빌드
docker-compose build --no-cache

# 볼륨 정리
docker-compose down -v
docker-compose up -d
```

---

## 🔐 초기 관리자 설정

### 첫 관리자 만들기

관리자 권한은 **`.env` 의 `ADMIN_EMAILS` 에 적힌 주소이고, 그 메일의 주인임이 확인된 계정**에 붙습니다. 주소를 적어 두는 것만으로는 붙지 않습니다 — 가입은 누구나 아무 주소로나 할 수 있기 때문입니다.

1. `.env` 의 `ADMIN_EMAILS` 에 관리자 메일 주소를 적고 서버를 띄웁니다.
2. 그 주소로 가입합니다.
3. 메일 소유를 확인합니다. 아래 가운데 하나면 됩니다.
   - **Google 로그인**으로 가입했다면 이미 확인된 것입니다.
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

관리자 기능: 작업판 관리, 시스템 모니터링, 사용자 관리

---

## 🧩 초기 모델 / LoRA 동기화 (관리자)

설치 직후엔 시스템에 모델 / LoRA 가 비어있습니다. 아래 절차로 admin 이 한 번 등록·동기화하면 사용자가 작업판에서 베이스 모델 / LoRA picker 로 선택 가능합니다.

### 1. 서버 등록
**admin → 서버 관리** 에서 ComfyUI / OpenAI / OpenAI Compatible / Gemini 서버 추가.
- ComfyUI: `serverUrl` (예: `http://localhost:8188`)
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
# 응답에 "version": "3.1+" 가 보이면 정상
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