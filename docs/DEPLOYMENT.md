# VCC Manager 배포 가이드

VCC Manager 는 Docker Compose 로 띄웁니다. 개발 구성(`docker-compose.yml` + `.env`)과 운영 구성(`docker-compose.prod.yml` + `.env.production`)이 따로 있습니다. 처음 설치는 [설치 가이드](./INSTALLATION.md)를 먼저 보세요.

## 구성

| 서비스 | 하는 일 | 호스트 포트 (기본) | 컨테이너 안 |
|---|---|---|---|
| `frontend` | 웹 화면. nginx 가 들어 있어 `/api` 를 백엔드로 넘긴다 | `FRONTEND_PORT` (8136) | 80 |
| `backend` | API 서버 · 생성 대기열 처리 | `BACKEND_PORT` (3136) | 3000 |
| `mcp-server` | AI 에이전트용 MCP 서버 (Streamable HTTP) | `MCP_PORT` (4136) | 3100 |
| `mongodb` | 데이터베이스 | 개발 구성만 `MONGODB_PORT` (27017) | 27017 |
| `redis` | 생성 대기열 | 개발 구성만 `REDIS_PORT` (6379) | 6379 |

- 운영 구성은 MongoDB · Redis 포트를 호스트에 열지 않고, 두 비밀번호에 기본값이 없습니다.
- 브라우저 로그인은 백엔드가 심는 쿠키로 합니다. Redis 는 로그인에 쓰지 않습니다.
- 두 Compose 파일은 같은 프로젝트 이름 · 컨테이너 이름을 씁니다. **운영 서버에서 `-f docker-compose.prod.yml --env-file .env.production` 없이 `docker-compose up` 을 하면 운영 컨테이너가 개발 구성으로 바뀝니다.** 운영 명령에는 항상 두 옵션을 붙입니다.

## 개발 구성

```bash
cp .env.example .env          # 채울 값은 설치 가이드 2단계
pnpm run env:doctor           # (선택) 빠진 키 · 비밀 값 형식 점검
docker compose up -d
```

웹 화면 http://localhost:8136, API http://localhost:3136/api, MCP http://localhost:4136. 개발 구성은 MongoDB · Redis 포트를 열고 예시 비밀번호로 뜰 수 있으니, 외부에서 닿는 기계에는 운영 구성을 씁니다.

## 운영 구성

### 1. 환경 파일

```bash
cp .env.production.example .env.production
```

`.env.production` 에서 채울 값:

| 변수 | 넣을 값 |
|---|---|
| `JWT_SECRET` | 32자 이상 (`openssl rand -hex 32`). 예시 값 그대로면 서버가 켜지지 않는다 |
| `BACKUP_ENCRYPTION_KEY` | 64자리 hex (`openssl rand -hex 32`). 따로 보관한다 — 잃으면 암호화된 API 키를 되살릴 수 없다. 백업을 만들 때 필요하고, `CONFIG_ENCRYPTION_KEY` 를 따로 두지 않으면 서버가 켜질 때도 이 값을 본다 |
| `MONGO_ROOT_PASSWORD` · `REDIS_PASSWORD` | 예시 파일의 값을 바꾼다 (기본값이 없다) |
| `ADMIN_EMAILS` | 관리자 메일 주소 — [첫 관리자 만들기](./INSTALLATION.md#첫-관리자-만들기) |
| `FRONTEND_URL` | 사용자가 실제로 여는 주소 (예: `https://vcc.example.com`). https 로 적으면 로그인 쿠키가 https 로만 실린다 |
| `GOOGLE_*` | Google 로그인을 쓸 때만 — `GOOGLE_CALLBACK_URL` 은 `https://<도메인>/api/auth/google/callback` |
| `VITE_API_URL` | `/api` 그대로 둔다 |

```bash
node scripts/env-doctor.js --prod                              # .env.production 점검
node scripts/env-doctor.js --prod --fix --generate-secrets     # 빠진 키를 더하고 두 비밀 값을 만든다 (.env.production.bak 백업)
```

전체 변수는 [환경 설정](./CONFIGURATION.md) 에 있습니다.

### 2. 배포 스크립트 (권장)

```bash
./scripts/deploy-prod.sh
```

> 스크립트는 `docker-compose` 명령을 씁니다. Compose v2 플러그인(`docker compose`)만 있다면 `docker-compose` 를 따로 설치합니다.

스크립트가 하는 일:
1. `.env.production` 이 있는지 확인하고, DB 백업을 했는지 묻는다 (안 했다면 백업 명령을 보여 준다)
2. 앱 컨테이너 셋(`frontend` · `backend` · `mcp-server`)을 멈춘다. MongoDB · Redis 와 볼륨은 그대로 둔다
3. 세 이미지를 캐시 없이 빌드한다
4. 앱 컨테이너를 지우고 새로 올린다
5. 백엔드 · 웹 화면 · MCP 서버의 상태와 오픈소스 라이선스 고지를 확인한다

**빌드가 실패하면 서비스가 내려간 채로 멈춥니다.** 스크립트는 앱 컨테이너를 먼저 멈춘 뒤 빌드하고, 빌드가 실패하면 그 자리에서 끝납니다. 이전 이미지로 다시 올리면 됩니다.

```bash
docker-compose -f docker-compose.prod.yml --env-file .env.production up -d
```

빌드 중 패키지 내려받기가 네트워크 문제(DNS 등)로 실패하는 일이 있습니다. 대개 잠시 뒤 다시 돌리면 통과합니다.

### 3. 수동 배포

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
dc stop frontend backend mcp-server
dc build --no-cache frontend backend mcp-server
dc rm -f frontend backend mcp-server
dc up -d frontend backend mcp-server
dc ps
```

### 4. 확인

```bash
curl -f http://localhost:3136/health      # 백엔드 (BACKEND_PORT 를 바꿨다면 그 포트)
curl -f http://localhost:8136/            # 웹 화면 (FRONTEND_PORT)
curl -f http://localhost:4136/health      # MCP 서버 (MCP_PORT)
```

## v4 에서 v5 로 올릴 때

[v5.0.0 업데이트 내역의 "운영자 안내"](./updatelogs/v5.md) 가 정본입니다. 올리기 전에 차례로 확인합니다.

1. **DB 를 백업합니다.** 서버를 켤 때 저장된 API 키를 암호화하고 관리자 권한을 정리하는 작업이 자동으로 돕니다.
2. **생성 대기열을 비웁니다.** 대기 중이던 작업과 실행 중인 파이프라인 · 작업 절차가 없을 때 올립니다. 올리기 전에 대기열에 있던 작업은 실행되지 않고 실패로 끝납니다. 대개 재시도하면 되지만, 옛 참조 이미지 입력(`referenceImages`)이 든 작업은 재시도도 거절되니 새로 만듭니다.
3. **`.env.production` 의 두 값을 확인합니다** — `JWT_SECRET`(32자 이상, 예시 값 아님) · `BACKUP_ENCRYPTION_KEY`(64자리 hex). 맞지 않으면 서버가 켜지지 않습니다.
4. **`ADMIN_EMAILS` 에 지금 관리자의 주소가 있는지 확인합니다.** 없는 계정의 관리자 권한은 켤 때 꺼집니다.
5. **`FRONTEND_URL` 이 사용자가 실제로 여는 주소인지 확인합니다.** https 로 적고 http 로 열면 로그인되지 않습니다.
6. **API · MCP 로 쓰는 프로그램을 확인합니다.** 백엔드는 `Authorization` 헤더를 받지 않고(`X-API-Key` 만), 생성 요청의 작업판 입력은 `additionalParams` 에 넣습니다 — [API 문서](./API.md).
7. 올린 뒤 사용자는 **한 번 다시 로그인**해야 합니다.
8. **작업판 파일을 v5 판으로 다시 동기화합니다** — 아래 [작업판 갱신](#작업판-갱신). v4 의 판 파일은 앱 메이저 버전이 달라 동기화 도구가 건너뜁니다.

## 운영 관리

### 상태 · 로그

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
dc ps
dc logs -f backend
docker stats
```

### DB 백업

평소 백업은 관리자 화면의 **백업 / 복구**를 씁니다 (데이터 + 미디어 파일) — [백업 / 복원 가이드](./BACKUP_RESTORE.md). DB 만 따로 떠 두려면:

```bash
docker exec vcc-mongodb sh -c 'mongodump --uri="mongodb://admin:$MONGO_INITDB_ROOT_PASSWORD@localhost:27017/vcc-manager?authSource=admin" --out=/tmp/backup'
docker cp vcc-mongodb:/tmp/backup ./backup-$(date +%Y%m%d-%H%M%S)
```

(`MONGO_ROOT_USER` · `MONGO_DB` 를 바꿨다면 명령의 `admin` · `vcc-manager` 도 바꿉니다.) Redis 에는 생성 대기열만 있어 따로 백업하지 않습니다.

### 업데이트

```bash
git fetch --tags
git checkout v5.0.1        # 올릴 릴리스 태그
./scripts/deploy-prod.sh
```

릴리스마다 [업데이트 내역](./updatelogs/v5.md) 의 운영자 안내를 먼저 읽습니다.

### 작업 히스토리 기록

작업 히스토리 목록은 따로 둔 기록에서 읽습니다. 이 기록은 처음 올린 버전의 첫 시작 때 기존 작업에서 한 번 만들어지고(기존 작업이 많으면 그만큼 첫 시작이 늦어집니다), 그 뒤로는 작업을 만들고 지울 때 함께 바뀝니다. 백업에는 들어가지 않으며 DB 를 복원하면 끝날 때 다시 만들어집니다 (파일만 복원할 때는 돌지 않습니다). 시작할 때마다 전체를 다시 훑지는 않습니다 (최근 7일치만 확인).

- **옛 버전으로 되돌렸다가 다시 올린 경우**에는 탭 건수가 실제보다 많게 보일 수 있습니다. 관리자 > 데이터 정합성의 **작업 히스토리 다시 맞추기**를 한 번 누릅니다.
- **백엔드는 한 DB 에 하나만 띄웁니다.** 시작할 때 멈춘 작업 · 백업 · 복원 기록을 정리하므로, 같은 DB 에 두 번째 백엔드를 띄우면 첫 번째가 진행 중이던 것을 "중단됨"으로 바꿉니다.

## 작업판 갱신

`workboards/comfyui/*.json` 은 가져다 쓰는 완성품이고, 릴리스 태그의 것이 정본입니다. 이미 올라가 있는 작업판은 **`scripts/sync-workboards.js` 로 제자리 갱신**합니다. 관리자 화면의 "가져오기"는 항상 새 판을 만들어 같은 이름이 둘이 되고, 히스토리의 "계속하기"가 옛 판을 가리키게 됩니다.

```bash
git checkout v5.0.1                       # 배포한 태그로
export VCC_BASE_URL=http://localhost:3136   # 백엔드 주소 (BACKEND_PORT). 도구가 /health 를 읽으므로 웹 화면 주소는 안 된다
export VCC_API_KEY=…                        # 관리자 계정의 범용 API 키 (프로필 > 보안 설정에서 발급)

# 1) dry-run — 무엇이 바뀌는지, 위험 경고가 있는지 본다 (저장 안 함)
node scripts/sync-workboards.js workboards/comfyui/*.json

# 2) 적용 — 경고 없는 판만 갱신하고, 경고 있는 판은 건너뛴다
node scripts/sync-workboards.js --apply workboards/comfyui/*.json

# 3) 경고를 읽고 감수하기로 했으면 그 판만 승인 적용
node scripts/sync-workboards.js --apply --yes --no-retire workboards/comfyui/image-generation-krea2.json   # 승인할 판 파일
```

- 갱신은 설명 · 입력 칸 · 워크플로 · 출력 형식 · 모델/LoRA 정책 · AI 프롬프트 생성 지침 · 기본 프롬프트 · 기본 부정 프롬프트를 덮어씁니다. **`_id` · 서버 · 허용 그룹 · 활성 여부 · 사용 횟수 · 작성자는 유지**합니다. 내용이 실제로 바뀐 판만 저장하고 version 을 올립니다.
- **위험 경고**(입력 칸 삭제 · 이름 변경 · 타입 변경 · 필수화 · 선택지 축소, 출력 형식 변경, 저장 노드 변경, 칸 없는 자리표시자)는 기존 작업의 계속하기 · 재시도를 깨뜨릴 수 있어 서버가 승인 없이는 거부합니다. dry-run 출력의 `⚠` 줄을 읽고 정합니다.
- 같은 이름의 판이 없으면 새로 만듭니다 (서버 자동 매칭이 안 되면 `--server-id`).
- **퇴역 판은 비활성화합니다.** 저장소 이력에 있던 판 이름 가운데 지금 작업본에 없는 것(파일을 지웠거나 판 이름을 바꾼 경우)이 인스턴스에 켜져 있으면 dry-run 에 `would-retire` 로 보이고 `--apply` 때 꺼집니다 (되돌릴 수 있음). 판정은 저장소 전체 작업본 · 이력 기준이라 **전체 이력이 있는 clone 에서** 돌립니다. 끄려면 `--no-retire`. 저장소에 한 번도 없던 판(운영에서만 만든 판)은 목록만 보여 주고 건드리지 않습니다. 완전 삭제는 관리자 화면이나 관리자 계정의 범용 API 키로 합니다 (사용 중인 판은 지울 수 없습니다).
- 서버 `/health` 의 `version` 과 판 파일의 `appVersion` 이 **메이저가 다르면 동기화 도구는 건너뜁니다** (관리자 화면의 가져오기는 경고만 하고 받습니다). 마이너 차이는 경고만 남기고 진행합니다.
- **준비 검사** — 판마다 그 판의 ComfyUI 와 맞춰 본 결과가 같이 나옵니다. 문제가 없어도 `준비 검사: 노드 N · 선택값 N · 기본 모델 목록 확인 — 문제 0` 한 줄이 남습니다.
  - `NODE_MISSING` 노드 클래스가 서버에 없다 — 커스텀 노드 미설치 또는 ComfyUI 버전이 낮다
  - `VALUE_NOT_ON_SERVER` 선택형 입력의 값(모델 · 업스케일 파일, 샘플러 이름 등)이 서버 목록에 없다
  - `VALUE_SEPARATOR_MISMATCH` 경로 구분자만 다르다 (`qwen/x` vs `qwen\x`) — ComfyUI 는 정확히 같은 문자열만 받는다
  - `DEFAULT_MODEL_FILTERED` 베이스 모델 기본값이 판의 제한(허용 폴더 · 타입 · 노출 목록)에 걸려 모델 선택 목록에 안 나온다
  - `DEFAULT_MODEL_NOT_IN_LIST` 기본값이 모델 목록 캐시에 없다 — 서버 모델 동기화가 필요할 수 있다
  - `?` 줄은 ComfyUI 에 닿지 못해 확인하지 못한 것이다 (문제 없음이 아니다)
  - 적용을 막지는 않습니다 (판을 먼저 넣고 모델을 나중에 받는 순서도 있다)
- 종료 코드: 오류 1, 승인이 필요한 판이 남음 2, (둘 다 없고) 준비 검사에 문제 · 확인 못 함이 있음 3.
- 갱신 후 새 모델 · LoRA 파일이 필요한 판은 [`workboards/README.md`](../workboards/README.md) 대로 ComfyUI 에 파일을 둡니다.

## 보안

- **TLS** 는 컨테이너 밖에서 끝냅니다 (Cloudflare Tunnel, 호스트의 리버스 프록시 등). 웹 화면 컨테이너의 nginx 는 HTTP 만 받습니다. 프록시가 `FRONTEND_PORT` 로 넘기게 하고, `FRONTEND_URL` 을 https 주소로 적습니다.
- **방화벽**: 밖에서 닿아야 하는 것은 웹 화면(또는 TLS 프록시)뿐입니다. API 를 프로그램에 직접 열지 않는다면 `BACKEND_PORT` · `MCP_PORT` 도 막아 둘 수 있습니다 (웹 화면 주소 아래 `/api` 로도 열립니다).

```bash
sudo ufw allow 22/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

더 자세한 것은 [보안 가이드](./SECURITY.md).

## 문제 해결

### 502 Bad Gateway
웹 화면이 백엔드에 닿지 못하는 경우입니다.

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
dc logs --tail 100 backend   # 켜지다 멈췄는지 (비밀 값 형식 · DB 연결)
dc up -d backend
```

### 서버가 켜지지 않는다
백엔드 로그에 까닭과 고치는 법이 나옵니다. 대개 `JWT_SECRET` · `BACKUP_ENCRYPTION_KEY` 의 형식입니다 — `node scripts/env-doctor.js --prod`.

더 자세한 것은 [문제 해결 가이드](./TROUBLESHOOTING.md).

## 참고

- [설치 가이드](./INSTALLATION.md) · [환경 설정](./CONFIGURATION.md) · [백업 / 복원](./BACKUP_RESTORE.md) · [문제 해결](./TROUBLESHOOTING.md)
- [Docker Compose](https://docs.docker.com/compose/) · [MongoDB](https://www.mongodb.com/docs/) · [ComfyUI](https://github.com/comfyanonymous/ComfyUI)
