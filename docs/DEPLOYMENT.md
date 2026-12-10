# VCC Manager 배포 가이드

## 개요

VCC Manager는 ComfyUI와 연동된 비주얼 콘텐츠 생성 관리 시스템입니다. Docker Compose를 사용하여 개발환경과 프로덕션 환경을 모두 지원합니다.

## 아키텍처

- **Frontend**: React 기반 웹 인터페이스 (개발: 포트 3001, 프로덕션: 포트 80)
- **Backend**: Node.js API 서버 (개발: 포트 3136, 프로덕션: 사용자 정의 포트)
- **MongoDB**: 데이터베이스 (내부 포트 27017, 프로덕션에서는 외부 노출 안함)
- **Redis**: 작업 큐 및 세션 저장소 (내부 포트 6379, 프로덕션에서는 외부 노출 안함)
- **Nginx**: Frontend 컨테이너 내장 (프록시 처리)

## 환경별 배포

### 1. 개발환경 배포

```bash
# 1. 환경 변수 설정
cp .env.example .env
# .env 파일을 수정하여 개발환경에 맞는 값 입력

# (선택) .env 진단 — 누락 변수 / 빈 시크릿 점검. 구버전 .env 업그레이드에 유용
npm run env:doctor
#   누락 키 자동 추가(기존 값 보존, .env.bak 백업): node scripts/env-doctor.js --fix
#   서버가 요구하는 값 만들기 (JWT_SECRET · BACKUP_ENCRYPTION_KEY 가 비어 있거나 예시 값 그대로면 새로 만든다):
#                                                    node scripts/env-doctor.js --fix --generate-secrets
#   프로덕션 .env.production 점검:                     node scripts/env-doctor.js --prod

# 2. 컨테이너 실행
docker-compose up -d

# 3. 접속
# Frontend: http://localhost
# Backend API: http://localhost:3136
# MongoDB: localhost:27017 (외부 접속 가능)
# Redis: localhost:6379 (외부 접속 가능)
```

### 2. 프로덕션 환경 배포

#### 2-1. 환경 변수 설정
```bash
# .env.example에서 .env 생성
cp .env.example .env

# .env 파일 편집하여 프로덕션 값 설정
# 주요 설정 항목:
# - BACKEND_PORT: 백엔드 외부 포트 (예: 3131)
# - FRONTEND_PORT: 프론트엔드 외부 포트 (예: 80)
# - MongoDB/Redis 비밀번호 변경
# - Google OAuth 설정
# - 도메인 설정
```

#### 2-2. 배포 스크립트 사용 (권장)
```bash
# 배포 스크립트 실행 권한 부여
chmod +x scripts/deploy-prod.sh

# 안전한 배포 실행 (데이터베이스 보호)
./scripts/deploy-prod.sh
```

**⚠️ 빌드가 실패하면 서비스가 내려간 채로 멈춘다.** 이 스크립트는 앱 컨테이너를 먼저 `stop` 한 뒤
`--no-cache` 로 빌드한다. `set -e` 라 빌드 실패 시 그 자리에서 중단되고, 이미 내려간
frontend·backend·mcp-server 는 다시 올라오지 않는다. "빌드가 실패해도 기존 컨테이너가 살아 있다"고
생각하면 안 된다.

복구는 남아 있는 이전 이미지로 다시 올리면 된다:

```bash
docker-compose -f docker-compose.prod.yml --env-file .env.production up -d
```

실제 사례 (2026-08-30, v4.0.7): `Dockerfile.backend` 의 `apk add --no-cache ffmpeg` 가 DNS 로 실패해
앱 3종이 `Exited (0)` 로 남아 약 1분간 서비스가 중단됐다. 원인은 **OrbStack 내부 리졸버의 일시적
NXDOMAIN** 이었고 호스트의 `dig` 는 정상이었다. 몇 분 뒤 같은 빌드가 수정 없이 통과했다 —
**재시도 가능한 실패**다. 2026-09-25 알파에서도 같은 증상이 두 번 났다.

운영 절차 전문(정지 → 배포 순서, 검증 항목, 복구)은 union-wiki `wiki/infra/vcc-manager-prod-deploy.md`.

#### 2-3. 수동 배포
```bash
# 1. 프로덕션 컨테이너 중지 (데이터베이스 제외)
docker-compose -f docker-compose.prod.yml stop frontend backend

# 2. 무캐시 빌드 (최신 변경사항 반영)
docker-compose -f docker-compose.prod.yml build --no-cache frontend backend

# 3. 모든 서비스 시작
docker-compose -f docker-compose.prod.yml up -d

# 4. 상태 확인
docker-compose -f docker-compose.prod.yml ps
docker logs vcc-backend
docker logs vcc-frontend
```

#### 2-4. 접속 및 확인
```bash
# Frontend 접속 테스트
curl -f http://localhost:${FRONTEND_PORT}/

# Backend API 접속 테스트  
curl -f http://localhost:${BACKEND_PORT}/health

# 프로덕션 접속:
# Frontend: http://your-server:80
# Backend API: http://your-server:3131/api
# MongoDB/Redis: 내부 네트워크만 접근 가능
# 
# 참고: SSL은 별도 외부 서버에서 처리 (Cloudflare Tunnel 등)
```

## 환경 변수 설정

### 개발환경 (.env)

```bash
# 서버 설정
PORT=3000
NODE_ENV=development

# 데이터베이스
MONGODB_URI=mongodb://localhost:27017/vcc-manager

# Google OAuth
GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_CALLBACK_URL=http://localhost:3136/api/auth/google/callback

# JWT
JWT_SECRET=your_jwt_secret_key
JWT_EXPIRES_IN=7d

# 관리자 설정
ADMIN_EMAILS=admin@example.com

# Redis
REDIS_URL=redis://localhost:6379

# 파일 업로드
UPLOAD_PATH=./uploads
MAX_FILE_SIZE=10485760

# ComfyUI
COMFY_UI_BASE_URL=http://localhost:8188

# CORS
FRONTEND_URL=http://localhost:3001
```

### 프로덕션 환경 (.env.production)

```bash
# Docker 포트 설정
FRONTEND_PORT=80
BACKEND_PORT=3136

# 데이터베이스 보안 설정
MONGO_ROOT_USER=admin
MONGO_ROOT_PASSWORD=secure_mongo_password_here
MONGO_DB=vcc-manager
REDIS_PASSWORD=secure_redis_password_here

# Google OAuth (프로덕션)
GOOGLE_CLIENT_ID=production_google_client_id
GOOGLE_CLIENT_SECRET=production_google_client_secret
GOOGLE_CALLBACK_URL=https://yourdomain.com/api/auth/google/callback

# 보안 키 (32자 이상)
JWT_SECRET=production_jwt_secret_min_32_chars
JWT_EXPIRES_IN=7d

# 관리자 설정
ADMIN_EMAILS=admin@yourdomain.com,admin2@yourdomain.com

# 파일 업로드
MAX_FILE_SIZE=10485760

# ComfyUI
COMFY_UI_BASE_URL=http://comfyui-server:8188

# CORS
FRONTEND_URL=https://yourdomain.com
```

## 포트 설정

모든 서비스의 포트는 환경변수를 통해 동적으로 설정할 수 있습니다.

### 사용 가능한 포트 환경변수

| 환경변수 | 기본값 | 설명 | 보안 권장사항 |
|---------|--------|------|-------------|
| `FRONTEND_PORT` | 80 | 프론트엔드 웹서버 포트 | ✅ 외부 노출 안전 |
| `BACKEND_PORT` | 3136 | 백엔드 API 서버 포트 | ⚠️ 필요시에만 노출 |
| `MONGODB_PORT` | 27017 | MongoDB 데이터베이스 포트 | ❌ 프로덕션에서 노출 금지 |
| `REDIS_PORT` | 6379 | Redis 캐시 서버 포트 | ❌ 프로덕션에서 노출 금지 |

> **🔒 보안 주의사항**: 
> - 프로덕션 환경에서는 `MONGODB_PORT`와 `REDIS_PORT`를 설정하지 마세요. 
> - `docker-compose.prod.yml`에서 이 포트들은 의도적으로 주석 처리되어 있습니다.
> - 데이터베이스는 내부 네트워크에서만 접근 가능해야 합니다.

### 포트 변경 방법

#### 1. 환경변수 파일을 통한 변경

**개발환경용 (.env)**:
```bash
# 개발환경에서는 모든 포트 변경 가능
cat >> .env << EOF
FRONTEND_PORT=8080
BACKEND_PORT=3001
MONGODB_PORT=27018  # 개발환경에서만 사용
REDIS_PORT=6380     # 개발환경에서만 사용
EOF

docker-compose up -d
```

**프로덕션환경용 (.env.production)**:
```bash
# 프로덕션에서는 데이터베이스 포트 설정 금지
cat >> .env.production << EOF
FRONTEND_PORT=80
BACKEND_PORT=3136
# MONGODB_PORT=27017  # 보안상 설정하지 않음
# REDIS_PORT=6379     # 보안상 설정하지 않음
EOF

docker-compose -f docker-compose.prod.yml --env-file .env.production up -d
```

#### 2. 일회성 포트 변경
```bash
# 개발환경
FRONTEND_PORT=8080 BACKEND_PORT=3001 docker-compose up -d

# 프로덕션 환경
FRONTEND_PORT=8080 docker-compose -f docker-compose.prod.yml up -d
```

#### 3. 특정 서비스만 포트 변경 후 재시작
```bash
# Frontend 포트만 변경
echo "FRONTEND_PORT=8080" >> .env
docker-compose up -d frontend

# Backend 포트만 변경
echo "BACKEND_PORT=3001" >> .env
docker-compose up -d backend
```

### 포트 매핑 테이블

| 서비스 | 개발환경 기본 | 프로덕션 기본 | 환경변수 제어 | 접근성 |
|--------|---------------|---------------|---------------|---------|
| Frontend | 80 | 80 | `FRONTEND_PORT` | 외부 접근 |
| Backend | 3136 | 3136 | `BACKEND_PORT` | 외부 접근 |
| MongoDB | 27017 | 없음* | `MONGODB_PORT` | 개발: 외부, 프로덕션: 내부만 |
| Redis | 6379 | 없음* | `REDIS_PORT` | 개발: 외부, 프로덕션: 내부만 |

*프로덕션에서는 보안상 데이터베이스 포트가 외부에 노출되지 않음
(Nginx 는 별도 서비스가 아니라 Frontend 컨테이너에 내장 — `FRONTEND_PORT` 로 노출)

### 포트 충돌 해결

```bash
# 포트 사용 중인 프로세스 확인
lsof -i :80
lsof -i :3136

# 사용 중인 포트 변경
FRONTEND_PORT=8080 BACKEND_PORT=3001 docker-compose up -d
```

## 자동 배포 스크립트

프로덕션 배포를 위한 안전한 스크립트를 제공합니다:

### 🚀 자동 배포 스크립트 실행
```bash
# 스크립트 실행 (데이터베이스 볼륨 안전 보장)
./scripts/deploy-prod.sh
```

### 📋 스크립트 주요 기능
- ✅ **데이터베이스 볼륨 보호**: MongoDB/Redis 데이터 손실 방지
- 🔄 **노 캐시 빌드**: 최신 코드 반영 보장
- 🏥 **헬스 체크**: 배포 후 서비스 상태 자동 확인
- 💾 **백업 안내**: 배포 전 데이터 백업 권장
- 🎨 **컬러 출력**: 진행 상황을 명확하게 표시

### ⚠️ 안전 배포 원칙
```bash
# ❌ 위험한 명령어 (데이터 손실 가능)
docker-compose down --volumes  # 절대 사용 금지!

# ✅ 안전한 배포
./scripts/deploy-prod.sh  # 데이터베이스 볼륨 보호됨
```

### 🛠️ 수동 배포 (고급 사용자)
```bash
# 1. 애플리케이션만 중지 (DB는 유지)
docker-compose -f docker-compose.prod.yml --env-file .env.production stop frontend backend

# 2. 캐시 없이 빌드
docker-compose -f docker-compose.prod.yml build --no-cache

# 3. 애플리케이션 컨테이너만 재생성
docker-compose -f docker-compose.prod.yml --env-file .env.production up -d
```

## 보안 설정

### 1. 데이터베이스 보안

```bash
# MongoDB 접근 제한 (프로덕션)
# docker-compose.prod.yml에서 포트 노출 제거됨
# ports 섹션이 주석처리되어 내부 네트워크만 접근 가능

# Redis 접근 제한 (프로덕션)
# 비밀번호 인증 + 포트 노출 제거
command: redis-server --appendonly yes --requirepass ${REDIS_PASSWORD}
```

### 2. SSL/TLS 설정

TLS 종료는 컨테이너 스택 외부에서 처리합니다 (예: Cloudflare Tunnel, 호스트의 리버스 프록시).
Frontend 컨테이너 내장 Nginx 는 HTTP 만 서빙하며 (`FRONTEND_PORT`), 별도 SSL 설정이 없습니다.
외부 프록시에서 `FRONTEND_PORT` 로 포워딩하도록 구성하세요.

### 3. 방화벽 설정

```bash
# UFW를 사용한 방화벽 설정 예제
sudo ufw allow 80/tcp    # HTTP
sudo ufw allow 443/tcp   # HTTPS
sudo ufw allow 22/tcp    # SSH
sudo ufw deny 27017/tcp  # MongoDB (외부 차단)
sudo ufw deny 6379/tcp   # Redis (외부 차단)
sudo ufw enable
```

## 모니터링 및 관리

### 1. 컨테이너 상태 확인

```bash
# 컨테이너 상태 확인
docker-compose ps

# 로그 확인
docker-compose logs -f [service_name]

# 리소스 사용량 확인
docker stats
```

### 2. 백업 및 복구

```bash
# MongoDB 백업
docker exec vcc-mongodb mongodump --uri="mongodb://admin:password@localhost:27017/vcc-manager?authSource=admin" --out=/backup

# Redis 백업
docker exec vcc-redis redis-cli --rdb /data/backup.rdb

# 볼륨 백업
docker run --rm -v vcc-manager_mongodb_data:/data -v $(pwd):/backup alpine tar czf /backup/mongodb_backup.tar.gz -C /data .
```

### 3. 업데이트

```bash
# 이미지 업데이트
docker-compose pull
docker-compose up -d --build

# 특정 서비스만 재시작
docker-compose restart
```

**작업 히스토리 기록은 서버가 스스로 맞춘다.** 작업 히스토리 목록은 따로 둔 기록에서 읽는데, 이 기록은 처음 올린 버전의 첫 시작 때 기존 작업에서 한 번 만들어지고(기존 작업이 많으면 그만큼 첫 시작이 늦어진다), 그 뒤로는 작업을 만들고 지울 때 함께 바뀐다. 백업에는 들어가지 않으며 DB 를 복원하면 끝날 때 다시 만들어진다 (복원 로그의 `히스토리 맞추기 (전체 다시 쓰기)` 줄 — 파일만 복원할 때는 돌지 않는다). 그 단계가 실패했거나 다른 맞추기와 겹쳐 돌지 못했으면 복원은 끝나되 탭 건수가 어긋날 수 있고, 다음 서버 시작 때 다시 쓴다. 시작할 때마다 전체를 다시 훑지는 않는다(최근 7일치만 확인).

- **옛 버전으로 되돌렸다가 다시 올린 경우**에는 그 사이 옛 버전에서 지운 작업의 기록이 남아 탭 건수가 실제보다 많게 보일 수 있다. 관리자 > 무결성의 **작업 히스토리 다시 맞추기**를 한 번 누른다 (몇 번 눌러도 결과는 같다).
- **백엔드는 한 DB 에 하나만 띄운다.** 시작할 때 멈춘 작업 · 백업 · 복원 기록을 정리하므로, 같은 DB 에 두 번째 백엔드를 띄우면 첫 번째가 진행 중이던 것을 "중단됨"으로 바꾼다.

### 4. 작업판 갱신 (저장소 export → 인스턴스, #886)

`workboards/comfyui/*.json` 은 배포용 완성품이고, 릴리스 태그의 것이 정본이다. 인스턴스의 작업판은
**`scripts/sync-workboards.js` 로 제자리 갱신**한다 — 관리자 UI 의 "가져오기" 는 항상 새 판을 만들어
같은 이름이 둘이 되고, 히스토리의 "계속하기" 가 옛 판을 가리키게 된다.

```bash
git checkout v4.0.7                       # 배포한 태그로 (dev 작업본을 프로덕션에 넣지 않는다)
source ~/.claude/secrets.env              # VCC_PROD_API_KEY (관리자 계정의 API 키)

# 1) dry-run — 무엇이 바뀌는지, 위험 경고가 있는지 본다 (저장 안 함)
VCC_BASE_URL=https://vcc.example VCC_API_KEY=$VCC_PROD_API_KEY \
  node scripts/sync-workboards.js workboards/comfyui/*.json

# 2) 적용 — 경고 없는 판만 갱신, 경고 있는 판은 409 로 건너뜀
VCC_BASE_URL=… VCC_API_KEY=… node scripts/sync-workboards.js --apply workboards/comfyui/*.json

# 3) 경고를 읽고 감수하기로 했으면 승인 적용
VCC_BASE_URL=… VCC_API_KEY=… node scripts/sync-workboards.js --apply --yes workboards/comfyui/minimax-h3-fl2v-turbo.json
```

- 갱신은 설명·입력 필드·워크플로·출력 형식·모델/LoRA 정책만 덮어쓴다. **`_id`·서버·허용 그룹·활성 여부·
  사용 횟수·작성자는 유지**되고 version 이 +1 된다
- **위험 경고**(입력 필드 삭제/이름 변경/타입 변경/필수화/선택지 축소, 출력 형식 변경, 저장 노드 변경,
  필드 없는 placeholder)는 기존 작업의 계속하기·재시도를 깨뜨릴 수 있어 서버가 `acknowledge` 없이는
  거부한다. dry-run 출력의 `⚠` 줄을 읽고 결정할 것
- 같은 이름의 판이 없으면 새로 만든다 (서버 자동 매칭 실패 시 `--server-id`)
- **퇴역 판은 비활성화한다** (#1049) — 저장소 이력에 있던 판 이름 중 지금 작업본에 없는 것(파일을 지웠거나 판 이름을 바꾼 경우)이
  인스턴스에 활성으로 남아 있으면 dry-run 에 `would-retire` 로 보이고 `--apply` 때 비활성화된다(되돌릴 수 있음). 그래서
  **판을 정리할 때는 저장소에서 파일을 지우는 커밋만 하면** 알파·프로덕션이 다음 동기화 때 같이 맞춰진다. 완전 삭제는 API 키로 막혀
  있으니(#994) 필요하면 로그인 화면에서. 저장소에 한 번도 없던 판(운영에서만 만든 판)은 목록만 보여 주고 건드리지 않는다.
  판정은 넘긴 파일이 아니라 저장소 전체 작업본·이력 기준이라 **전체 이력이 있는 clone 에서** 돌린다 (얕은 clone 이면 일부를 놓친다).
  끄려면 `--no-retire`
- 서버 `/health` 의 `version` 과 export 의 `appVersion` 이 major 가 다르면 건너뛰고, minor 차이는 경고만 남기고 진행한다 (#934 — 서버 import 와 같은 기준)
- **준비 검사** (#1087, v4.13.0+) — 판마다 그 판의 ComfyUI 와 맞춰 본 결과가 같이 나온다. 문제는 `✗` 줄, 문제가 없어도
  `준비 검사: 노드 N · 선택값 N · 기본 모델 목록 확인 — 문제 0` 한 줄이 남는다
  - `NODE_MISSING` 노드 클래스가 서버에 없다 — 커스텀 노드 미설치 또는 ComfyUI 버전이 낮다
  - `VALUE_NOT_ON_SERVER` 선택형 입력의 값(모델·패치·업스케일 파일, 샘플러 이름 등)이 서버 목록에 없다. 필드의 기본값과 선택지를 모두 본다
  - `VALUE_SEPARATOR_MISMATCH` 경로 구분자만 다르다 (`qwen/x` vs `qwen\x`) — ComfyUI 는 정확히 같은 문자열만 받는다
  - `DEFAULT_MODEL_FILTERED` 베이스 모델 기본값이 판의 제한(허용 모델 폴더·타입·노출 목록·로더 폴더)에 걸려 모델 선택 목록에 안 나온다
  - `DEFAULT_MODEL_NOT_IN_LIST` 기본값이 모델 목록 캐시에 없다 — 서버 모델 동기화가 필요할 수 있다
  - `?` 줄은 ComfyUI 에 닿지 못해 확인하지 못한 것이다 (문제 없음이 아니다)
  - 적용은 막지 않는다 (판을 먼저 넣고 모델을 나중에 받는 순서도 있다). 문제나 "확인 못 함" 이 있으면 종료 코드가 3 이다
  - 업스케일 "없음" 처럼 `_vcc` 조건으로 노드를 우회하는 끄는 값(`0` 등)은 검사하지 않는다 — 실행 때 ComfyUI 에 가지 않는다
- 갱신 후 새 모델·LoRA 파일이 필요한 판은 `workboards/README.md` 각주대로 ComfyUI 에 파일을 두어야 한다


## 문제 해결

### 일반적인 문제들

#### 1. 502 Bad Gateway 오류
**증상**: 프론트엔드에서 백엔드 API 호출 시 502 오류 발생

**해결 방법**:
```bash
# 1. 백엔드 로그 확인
docker logs vcc-backend

# 2. MongoDB 연결 확인
# "MongoDB Connected" 메시지가 있는지 확인

# 3. 컨테이너 재시작
docker-compose -f docker-compose.prod.yml restart backend
```

#### 2. MongoDB 연결 실패
**증상**: `option buffermaxentries is not supported` 오류

**원인**: 최신 MongoDB 드라이버와 deprecated 옵션 충돌

**해결**: 이미 수정됨 (src/config/database.js에서 bufferMaxEntries 옵션 제거)

#### 3. Workflow JSON 파싱 오류
**증상**: 프롬프트에 줄바꿈 포함 시 JSON 파싱 에러

**해결**: 이미 수정됨 (특수문자 자동 이스케이핑 적용)

### 로그 확인 방법
```bash
# 모든 서비스 로그 실시간 모니터링
docker-compose -f docker-compose.prod.yml logs -f

# 특정 서비스 로그만 확인
docker logs vcc-backend --tail 50
docker logs vcc-frontend --tail 50

# 에러가 포함된 로그만 필터링
docker logs vcc-backend 2>&1 | grep -i error
```

### 헬스체크
```bash
# 백엔드 상태 확인
curl -f http://localhost:${BACKEND_PORT}/health

# 프론트엔드 접근 확인
curl -f http://localhost:${FRONTEND_PORT}/

# 컨테이너 상태 확인
docker-compose -f docker-compose.prod.yml ps
```

### 상세한 문제 해결 가이드
더 자세한 문제 해결 방법은 [TROUBLESHOOTING.md](./TROUBLESHOOTING.md)를 참조하세요.

---

## 참고 자료

### 관련 문서
- [개발 환경 설정](./DEVELOPMENT.md)
- [설치 가이드](./INSTALLATION.md)  
- [문제 해결 가이드](./TROUBLESHOOTING.md)

### 외부 의존성
- [Docker](https://docs.docker.com/)
- [Docker Compose](https://docs.docker.com/compose/)
- [MongoDB](https://docs.mongodb.com/)
- [Redis](https://redis.io/documentation)
- [ComfyUI](https://github.com/comfyanonymous/ComfyUI)

---

*이 문서는 실제 배포 경험을 바탕으로 작성되었으며, 지속적으로 업데이트됩니다.*