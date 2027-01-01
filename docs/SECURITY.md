# VCC Manager 보안 가이드

이 문서는 두 부분입니다. 앞은 VCC Manager 가 스스로 지키는 것(v5 기준), 뒤는 설치해 운영하는 사람이 할 일입니다.

## 1. 앱이 지키는 것

### 로그인과 API 키
- **브라우저 로그인은 서버가 심는 쿠키로 합니다.** 쿠키는 화면의 스크립트가 읽을 수 없고(HttpOnly), `FRONTEND_URL` 이 https 면 https 로만 실리며 이름에 `__Host-` 가 붙어 다른 하위 도메인이 대신 심을 수 없습니다. 로그인 유지 기간은 `JWT_EXPIRES_IN` (기본 7일).
- 화면이 보내는 요청은 `X-VCC-Request` 헤더와, 쓰기 요청이면 화면이 아는 로그인 번호(`X-VCC-Session`)가 지금 쿠키의 로그인과 같아야 받습니다. 다른 사이트가 사용자의 쿠키로 요청을 보내게 하는 공격(CSRF)과, 다른 탭에서 계정이 바뀐 뒤의 잘못된 쓰기를 막습니다.
- **프로그램은 API 키를 `X-API-Key` 헤더로 보냅니다.** 백엔드는 `Authorization` 헤더를 받지 않습니다. API 키는 프로필 > 보안 설정에서 발급하고(사용자당 10개), 용도가 둘입니다.
  - 범용(`vcc_`): 그 계정이 할 수 있는 API 를 씁니다.
  - MCP 용(`vccm_`): MCP 도구가 쓰는 경로만 통과합니다.
- **어떤 키로도 안 되는 일**이 있습니다 — 키 관리, 계정 삭제, 사용자 삭제, 백업 복원 · 내려받기 · 삭제, 무결성 정리. 브라우저 로그인으로만 됩니다.
- **관리자**는 `ADMIN_EMAILS` 에 있고 메일 소유가 확인된 계정입니다. 가입만으로 관리자가 되는 길은 없고, 목록에서 빠진 계정의 관리자 권한은 서버를 켤 때 꺼집니다 — [첫 관리자 만들기](./INSTALLATION.md#첫-관리자-만들기).
- Google 로그인은 클라이언트 ID · 시크릿이 제대로 들어 있을 때만 켜지고, 로그인을 시작한 브라우저와 돌아온 브라우저가 같은지 확인합니다.
- 가입은 한 주소에서 1시간에 3회, 로그인에도 횟수 제한이 있습니다.

### 비밀 값
- 서버는 켤 때 `JWT_SECRET`(32자 이상, 예시 값 아님)과 암호화 키(64자리 hex)를 확인하고, 맞지 않으면 켜지지 않습니다.
- **외부 서비스의 API 키**(서버 관리에 넣은 OpenAI · Gemini 등의 키, Civitai 키)는 AES-256-GCM 으로 암호화해 DB 에 저장하고, 백업 안에서도 암호화해 담습니다. 저장된 키는 관리자에게도 응답으로 돌려주지 않습니다.
- 로그에는 비밀 값 · 요청 본문 · 오류 객체를 통째로 찍지 않습니다. 일반 사용자가 받는 서버 오류에는 대개 오류의 원문 대신 "Internal Server Error" 나 정해 둔 문구가 나가고, 자세한 까닭은 서버 로그에 남습니다 (`NODE_ENV=production` 기준 — Compose 는 이 값으로 띄웁니다).

### 파일
- 미디어 파일은 서명과 만료 시각이 붙은 주소(`/api/files/…`)나, 로그인한 사용자의 내려받기 요청으로만 받습니다. 업로드 폴더를 직접 열 수 없습니다.
- 올린 파일은 내용을 읽어 확인한 뒤 저장합니다. 이미지 JPEG · PNG · WebP, 영상 MP4 · WebM · MOV · MKV, 오디오 MP3 · WAV · FLAC · OGG · M4A · AAC 만 받고, 확장자만 바꾼 파일은 거절합니다. 크기 상한은 `MAX_FILE_SIZE` (기본 30MB).
- 생성 서버가 돌려준 파일 이름은 쓰지 않고, 정해 둔 형식의 결과물만 저장합니다.

### 권한
- 작업판 · 작업 절차는 그룹으로 사용 범위를 정합니다. 생성 요청, 대기열에서 꺼낼 때, 재시도, 파이프라인의 각 단계 직전에 "지금 이 사용자가 이 작업판과 서버를 쓸 수 있는가"를 다시 확인합니다.
- 일반 사용자에게는 작업판의 워크플로 본문 · 서버 주소 · 만든 사람 · 접근 그룹과 프롬프트 가이드의 본문을 보내지 않습니다.
- 작업에 붙이는 첨부 · 프로젝트 표지 · 프롬프트 대표 이미지는 쓸 수 있는 사람의 파일만 받습니다.
- 모델 · LoRA 선택, 선택형 입력의 값, 숫자 범위는 화면만이 아니라 서버에서도 검사합니다 (API · MCP 로 보내도 같습니다).

## 2. 설치자가 할 일

### 비밀 값
- `JWT_SECRET` · `BACKUP_ENCRYPTION_KEY` 는 `openssl rand -hex 32` 로 만듭니다 (`node scripts/env-doctor.js --prod --fix --generate-secrets` 로도 됩니다).
- **`BACKUP_ENCRYPTION_KEY` 는 따로 보관합니다.** 잃으면 DB 와 백업에 암호화해 둔 API 키를 되살릴 수 없습니다. 같은 이유로 이 키는 바꾸지 않습니다.
- `.env` · `.env.production` 은 저장소에 넣지 않고(`.gitignore` 에 들어 있습니다), 권한을 좁힙니다 (`chmod 600`).
- `MONGO_ROOT_PASSWORD` · `REDIS_PASSWORD` 는 예시 파일의 값을 바꿉니다.

### 네트워크
- 외부에서 닿는 서버에는 **운영 구성**(`docker-compose.prod.yml`)을 씁니다. MongoDB · Redis 포트를 호스트에 열지 않습니다. 개발 구성은 두 포트를 열고 예시 비밀번호로 뜰 수 있습니다.
- **HTTPS 는 컨테이너 밖에서 끝냅니다** (Cloudflare Tunnel, 호스트의 리버스 프록시 등). 웹 화면 컨테이너의 nginx 는 HTTP 만 받습니다. 프록시가 `FRONTEND_PORT` 로 넘기게 하고 `FRONTEND_URL` 을 https 주소로 적습니다.
- 화면과 API 는 같은 주소 아래에 둡니다 (기본 구성 그대로). 로그인 쿠키는 같은 출처의 요청에만 실립니다.
- 방화벽으로 밖에서 닿는 포트를 줄입니다. 웹 화면(또는 HTTPS 프록시)만 열면 되고, 프로그램에 API 를 직접 열지 않는다면 `BACKEND_PORT` · `MCP_PORT` 도 막아 둘 수 있습니다 (API 는 웹 화면 주소 아래 `/api` 로도 열립니다).

```bash
sudo ufw default deny incoming
sudo ufw allow 22/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

> **http 로만 쓰는 설치본(내부망)**: 로그인 쿠키에 `Secure` · `__Host-` 보호가 없습니다. 네트워크에서 쿠키 · 비밀번호 · API 키를 볼 수 있고, 같은 도메인의 다른 하위 도메인이 쿠키를 대신 심을 수 있습니다. 믿을 수 있는 내부망에서만 쓰고, 믿지 못하는 서비스와 호스트 · 상위 도메인을 나눠 쓰지 않습니다.

### Google 로그인
- 운영용 OAuth 클라이언트를 따로 만들고, 승인된 리디렉션 URI 에 `GOOGLE_CALLBACK_URL` 과 같은 `https://<도메인>/api/auth/google/callback` 만 등록합니다.

### 백업 파일
- 백업 ZIP 안의 API 키는 암호화돼 있지만, 계정 정보(비밀번호 해시 포함) · 프롬프트 · 생성물 등 나머지는 암호화하지 않습니다. 백업 파일은 서버만큼 조심해서 보관합니다 — [백업 / 복원](./BACKUP_RESTORE.md).

### 로그
- 각 컨테이너의 로그는 Docker 가 파일당 10MB, 3개까지 남깁니다. 웹 화면의 접근 로그는 `frontend` 컨테이너의 로그에 있습니다.

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
dc logs --since 24h backend | grep -i -E "auth|login|fail"
```

### 업데이트
- 릴리스마다 [업데이트 내역](./updatelogs/v5.md) 의 "운영자 안내"를 읽고 올립니다. 보안 관련 변경이 운영자 안내에 적힙니다.

## 3. 사고가 났을 때

1. **로그부터 남깁니다** — 컨테이너를 지우면 그 로그도 사라집니다.
   ```bash
   dc logs --no-color > incident_$(date +%Y%m%d_%H%M%S).log
   ```
2. 서비스를 멈춥니다: `dc stop frontend backend mcp-server`
3. **키를 바꿉니다.**
   - 사용자 API 키: 각 사용자가 프로필 > 보안 설정에서 폐기하고 새로 발급합니다.
   - `JWT_SECRET`: 바꾸면 모든 로그인과 이미 나간 파일 주소가 무효가 됩니다.
   - 외부 서비스의 API 키: 그 서비스에서 폐기 · 재발급한 뒤 서버 관리에서 바꿉니다.
   - `MONGO_ROOT_PASSWORD` · `REDIS_PASSWORD`: 바꾸면 Compose 가 만드는 연결 주소도 바뀝니다. MongoDB 는 볼륨에 이미 만들어진 계정의 비밀번호도 따로 바꿔야 합니다.
   - `BACKUP_ENCRYPTION_KEY` 는 바꾸지 않습니다 (암호화해 둔 값을 읽지 못하게 됩니다).
4. 필요하면 백업에서 되살립니다.

## 4. 점검표

- [ ] 운영 구성(`docker-compose.prod.yml` + `.env.production`)으로 띄웠다
- [ ] `JWT_SECRET` · `BACKUP_ENCRYPTION_KEY` 를 새로 만들었고, 암호화 키를 따로 보관했다
- [ ] DB · Redis 비밀번호를 바꿨다
- [ ] `ADMIN_EMAILS` 에 관리자 주소만 있다
- [ ] HTTPS 프록시를 두고 `FRONTEND_URL` 을 https 로 적었다 (또는 내부망 전용임을 알고 쓴다)
- [ ] 방화벽으로 필요한 포트만 열었다
- [ ] 백업을 정기적으로 받고, 백업 파일을 안전한 곳에 둔다
