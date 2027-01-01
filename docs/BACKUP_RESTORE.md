# 백업 및 복구 가이드

VCC Manager의 전체 데이터를 백업·복구하고, 백업파일로 새 환경에 그대로 이전하는 방법을 설명합니다.

## 개요

백업은 데이터베이스의 영구 데이터와 미디어 파일을 담습니다. 다시 만들 수 있는 캐시와 백업 · 복원 작업 기록은 담지 않습니다.

### 데이터베이스 컬렉션 (26개)
사용자 · 그룹 · 태그 · 서버 · 프롬프트 가이드 · 모델 라이선스 · 프로젝트 · 작업판 · 작업 절차(와 그 문서) · 올린 텍스트 · 이미지 · 영상 · 오디오 · 프롬프트 · 파이프라인 · 생성 작업 · 대화(채팅 포함) · 생성 결과(이미지 · 영상 · 오디오 · 텍스트) · 파이프라인 · 작업 절차 실행 기록 · API 키 · 시스템 설정.

구체적으로: User, Group, PromptGuide, Tag, Server, ModelLicense, Project, Workboard, SequenceDoc, Sequence, UploadedText, UploadedImage, UploadedVideo, UploadedAudio, PromptData, Pipeline, ImageGenerationJob, ConversationJob, GeneratedImage, GeneratedVideo, GeneratedAudio, GeneratedText, PipelineRun, SequenceRun, ApiKey, SystemSettings.

| 항목 | 처리 |
|------|------|
| `User.password` | bcrypt 해시 그대로 백업 (salt 내장 → 복원 후 그대로 로그인) |
| `User.googleId` | 그대로 백업 (Google 계정을 가리키는 번호 — 비밀 값이 아니고, Google 로그인을 거쳐야만 쓰인다). 예전 판에서 만든 백업에는 없다 — 아래 "복구 후 동작" |
| `User.sessionEpoch` | 백업 제외. 복원할 때 새로 적어 기존 로그인을 모두 끊는다 |
| `ApiKey.keyHash` | SHA-256 해시 그대로 백업 (복원 후 기존 API 키 그대로 작동) |
| `Server.configuration.apiKey`, `SystemSettings.*.civitaiApiKey` | DB 에 이미 암호화돼 있고, 백업에 담을 때 `BACKUP_ENCRYPTION_KEY` 로 한 번 더 AES-256-GCM 암호화 |

> 재생성 가능한 캐시(LoRA/모델 캐시)와 백업 · 복원 작업 기록은 **백업하지 않습니다** — 캐시는 복원 후 서버 동기화로 다시 채워집니다. 작업 히스토리 목록용 기록도 담지 않고, DB 를 복원하면 끝날 때 다시 만듭니다.

### 파일 저장소 (백업에 포함)
- `uploads/generated/` — 생성된 이미지
- `uploads/reference/` — 올린 이미지 · 영상 · 오디오 (텍스트 첨부 이미지 포함)
- `uploads/videos/` — 생성된 영상
- `uploads/audios/` — 생성된 오디오

> 모든 영구 파일은 이 네 디렉토리 중 하나에 저장됩니다. (`backup-temp`/`restore-temp`는 임시 작업 공간이라 백업 대상이 아닙니다.)

## 환경 설정

```bash
# 백업 파일 저장 경로
BACKUP_PATH=/app/backups

# 백업 암호화 키 (64자리 hex = 32바이트). 생성: openssl rand -hex 32
BACKUP_ENCRYPTION_KEY=your_64_char_hex_key_here

# (선택) provider API 키 at-rest 암호화 키. 미설정 시 BACKUP_ENCRYPTION_KEY 재사용.
CONFIG_ENCRYPTION_KEY=
```

> **암호화 키는 가장 중요한 값입니다.**
> - `BACKUP_ENCRYPTION_KEY`가 없으면 백업 생성이 불가능합니다.
> - 이 키(및 `CONFIG_ENCRYPTION_KEY`를 따로 쓴다면 그 키)를 분실하면 백업·DB의 암호화된 provider API 키를 복구할 수 없습니다.
> - **새 환경으로 이전할 때 이 키들을 동일하게 복사해야** API 키까지 완전히 복구됩니다. (아래 "새 환경 이전" 참고)

`.env`가 최신 스키마와 맞는지 점검: `pnpm run env:doctor` (운영은 `node scripts/env-doctor.js --prod`, `--fix`로 누락 키 추가).

### Docker Compose
백업은 named volume에 저장됩니다 (`docker-compose.yml` / `docker-compose.prod.yml`):

```yaml
backend:
  environment:
    BACKUP_PATH: /app/backups
    BACKUP_ENCRYPTION_KEY: ${BACKUP_ENCRYPTION_KEY}
    CONFIG_ENCRYPTION_KEY: ${CONFIG_ENCRYPTION_KEY:-}
  volumes:
    - backups_data:/app/backups
    - uploads_data:/app/uploads
```

> `backups_data`·`uploads_data`·`mongodb` 볼륨은 같은 디스크(Docker 데이터 루트)를 공유합니다. 백업이 디스크를 채우면 DB까지 위험하므로, 백업 시작 전 디스크 여유를 자동 점검합니다(아래).

### 백업을 외부/별도 디스크로 분리 (선택, 권장)
백업이 Docker 가상 디스크나 DB와 같은 디스크를 먹지 않게 하려면, `.env`(운영은 `.env.production`)에 `BACKUP_HOST_PATH`로 호스트 경로를 지정하세요:
```bash
# 비워두면 기존 named volume(backups_data) 사용 — 동작 동일
# 호스트 절대경로를 넣으면 그 경로로 bind mount → 외부/별도 디스크에 저장
BACKUP_HOST_PATH=/mnt/backup-disk/vcc-backups
```
- 지정한 디렉토리는 **미리 만들어 두세요** (`mkdir -p /mnt/backup-disk/vcc-backups`).
- 적용: 운영은 `.env.production` 을 고친 뒤 재배포(`./scripts/deploy-prod.sh`), 개발은 `.env` 를 고친 뒤 `docker compose up -d backend`.
- **기존 백업 이전**(named volume → 새 경로로 옮길 때): 재배포 전에 기존 볼륨의 파일을 새 경로로 복사
  ```bash
  docker cp $(docker compose ps -q backend):/app/backups/. /mnt/backup-disk/vcc-backups/
  ```

## 백업 생성

### 백업 중 시스템 동작
- 데이터 변경 API(POST/PUT/PATCH/DELETE) **차단**, 읽기(GET) · 로그인 · 로그아웃 · 비밀번호 재설정 확인 · 백업 제어 API는 정상 — 백업 일관성 보장. 가입 · 비밀번호 변경 같은 다른 쓰기는 백업이 끝날 때까지 막힙니다.
- **디스크 여유 사전 점검**: 추정 필요 공간(데이터+파일 × 안전배수)보다 가용 공간이 적으면 백업을 시작하지 않고 안내합니다(디스크를 채워 시스템이 불안정해지는 사고 방지).

### 웹 UI
관리자 > **백업 / 복구** > **백업 생성** → 진행 상태 확인 → 완료 후 다운로드.

### 자동화 (API 키)
관리자 계정의 **범용** 키(`vcc_`)로 `POST /api/admin/backup` 을 부르면 백업이 시작됩니다 (관리자마다 1시간에 한 번). 진행 상태(`status/:id`) · 목록(`list`) · 복원 기록 조회도 관리자 계정의 범용 키로 됩니다 — MCP 용 키나 일반 사용자의 키로는 안 됩니다.
다운로드 · 삭제 · 복원 검증 · 복원 실행은 어떤 API 키로도 안 되고, 웹에 로그인한 상태에서만 됩니다. 자동화에서 백업 파일이 필요하면 `BACKUP_HOST_PATH` 로 지정한 호스트 폴더에서 읽으세요.

### 백업 파일 구조
```
vcc-backup-2026-06-20T10-30-00-000Z.zip
├── metadata.json            # 버전 · 컬렉션별 문서 수 · 암호화 키 해시
├── database/
│   ├── User.ndjson          # 한 줄에 문서 1개(NDJSON) — 대용량 스트리밍
│   ├── Server.ndjson
│   ├── ... (26개 컬렉션)
│   └── SystemSettings.ndjson
└── files/
    ├── generated/
    ├── reference/
    ├── videos/
    └── audios/
```

> 구버전 백업은 `database/*.json`(배열) 형식일 수 있으며, 복원이 두 형식 모두 인식합니다.

### 보관
백업 파일은 **자동 삭제되지 않습니다** (생성물은 사용자 소유 데이터 — 의도적). 불필요한 백업은 UI에서 직접 삭제하세요. 단, 디스크 부족 등으로 중단된 백업이 남긴 임시/미완성 파일은 **서버 재시작 시 자동 정리**됩니다.

## 복구

### 웹 UI — 두 가지 방식
복구하기 다이얼로그에서 방식을 고릅니다:

- **서버 백업 (권장, 대용량 안전)**: 서버 `/app/backups`에 있는 백업 파일을 목록에서 골라 복원. 업로드가 없어 크기 제한이 없습니다. 백업 파일을 서버에 올릴 때:
  ```bash
  ./scripts/upload-backup-file.sh ./vcc-backup-2026-12-13.zip        # 프로덕션 (받아 둔 백업 파일 경로)
  ./scripts/upload-backup-file.sh --dev ./vcc-backup-2026-12-13.zip  # 개발
  ```
  (한 줄로 backend 컨테이너의 `/app/backups`에 복사 → UI "서버 백업" 탭에 표시)
- **파일 업로드**: 백업을 브라우저로 업로드. 화면은 2GB 까지 받지만, 기본 구성에서는 웹 화면 nginx 의 상한(`NGINX_MAX_BODY_SIZE`, 기본 150M)이 먼저 걸립니다. 그보다 큰 백업은 위 "서버 백업" 방식을 쓰세요 (대용량 HTTP 업로드는 느리고 실패하기 쉬움).

검증 결과 확인 → 옵션 선택 → 복구 실행.

옵션:
- **기존 데이터를 모두 지우고 완전히 교체** — 새 서버로 옮길 때 권장. 백업에 들어 있는 컬렉션을 비운 뒤 백업으로 채웁니다 (미디어 폴더는 비우지 않고, 같은 이름의 파일은 덮어쓰기 옵션을 따릅니다)
- **기존 데이터 덮어쓰기** — 같은 id 가 있으면 백업의 것으로 바꿉니다. 이 옵션도 끄면 같은 id 는 건너뛰고 없는 것만 넣습니다
- **데이터베이스 복구 건너뛰기** · **파일 복구 건너뛰기**
- **복원 전 자동 스냅샷 생략** — 대용량이거나 빈 서버로 옮길 때 빠릅니다

### 복원 중 안전장치
- **복원 중 쓰기 차단**: 복원이 진행되는 동안 데이터 변경이 차단되어 동시 쓰기로 인한 정합성 손상을 막습니다.
- **복원 전 자동 스냅샷**: 기본으로, 복원을 시작하기 전 현재 상태를 백업(`vcc-presnapshot-*`)합니다. 잘못된 복원도 이 스냅샷으로 되돌릴 수 있습니다. 옵션으로 생략할 수 있고, 스냅샷 만들기가 실패하면 경고를 남기고 복원을 계속합니다.
- 백업↔복원은 동시에 실행되지 않습니다.

## 복구 후 동작
- **DB 를 복원했다면 모든 사용자가 다시 로그인**해야 합니다 (기존 로그인을 끊습니다). 파일만 복원했다면 해당 없음.
- **메일로 가입한 계정**: 기존 비밀번호로 로그인.
- **Google 로 가입한 계정**: Google 로 다시 로그인.
  - **예전 판에서 만든 백업으로 계정을 새로 넣었다면** (완전 교체 복원, 빈 서버에 복원, 이 서버에 없던 계정을 합치기 · 덮어쓰기로 넣은 경우) 그 백업에 Google 연결 값이 없어 Google 로그인이 되지 않습니다. 같은 Google 계정이 이 서버의 다른 계정에 이미 이어져 있어 백업의 연결 값을 넣지 못한 계정도 같습니다 — 이 서버에 있던 연결은 그대로 두고, 그 수를 복원 기록에 보여 줍니다 (덮어쓰기에서 그 계정에 이 서버의 연결이 따로 있었다면 그 연결로는 Google 로그인이 됩니다). 로그인 화면의 "비밀번호를 잊으셨나요?"로 재설정 메일을 받아 비밀번호를 정하면 메일과 비밀번호로 로그인할 수 있습니다. 메일 발송(SMTP)이 설정돼 있어야 합니다 — [설정 가이드](./CONFIGURATION.md).
- **관리자 권한**: DB 를 복원한 뒤 지금 서버의 `ADMIN_EMAILS` 기준으로 다시 맞춥니다 (백업 때의 목록과 다를 수 있습니다).
- **API 키(사용자 발급)**: 그대로 작동(해시 보존).
- **provider API 키(서버/Civitai)**: 같은 암호화 키면 자동 복호화. `BACKUP_ENCRYPTION_KEY` 가 다르면 검증 단계에서 경고하고 그 키들만 복구하지 않습니다 (나머지는 정상). `CONFIG_ENCRYPTION_KEY` 를 따로 쓰는데 그 값이 다른 경우는 이 검사로 알 수 없으니 직접 맞춥니다.
- **파일**: 저장 경로가 그대로라 같은 파일을 가리킵니다. 파일 주소의 서명은 만료가 있으니 화면을 새로 열면 새 주소를 받습니다.
- **생성 대기열**: 복원하면 대기열을 비우고, 더 이상 실행할 수 없는 생성 작업은 실패로 정리합니다. 필요하면 재시도합니다.

## 백업으로 새 환경 이전 (마이그레이션 · 런타임 전환 등)

**원칙: 백업파일 + 동일 암호화 키가 있으면 새로 설치한 환경에 데이터를 복원할 수 있습니다** (예전 판에서 만든 백업의 Google 로그인 연결은 예외 — 위 "복구 후 동작"). 그래서 호스트 · 런타임을 바꿀 때 **위험한 볼륨 직접 복사 대신, 새로 띄우고 백업을 복원**하는 것이 안전한 정공법입니다.

### 절차
1. **(기존 환경) 백업 생성 + 다운로드** — 관리자 > 백업/복구에서 백업하고 .zip을 안전한 곳에 보관.
2. **(기존 환경) `.env` 확보** — 특히 `BACKUP_ENCRYPTION_KEY`(및 쓴다면 `CONFIG_ENCRYPTION_KEY`). 이 키가 새 환경과 같아야 provider 키까지 복원됩니다.
3. **(새 환경) 새로 기동** — 새 호스트에서 코드 체크아웃 → `.env` 복사(**암호화 키 동일**, `ADMIN_EMAILS` 포함) → `docker compose up -d`. 빈 DB로 시작.
4. **(새 환경) 관리자 계정 만들기** — 복원 화면은 관리자만 열 수 있습니다. [첫 관리자 만들기](./INSTALLATION.md#첫-관리자-만들기)대로 관리자로 로그인합니다.
5. **(새 환경) 복원** — 관리자 > 백업/복구 > 복구하기로 백업을 고르고(큰 백업은 "서버 백업") → 검증 → **완전 교체**를 켜고 복구 실행. 방금 만든 관리자 계정 · 기본 그룹 같은 초기 데이터가 백업과 섞이지 않습니다.
6. **검증** — ① 다시 로그인 ② 작업판/프로젝트/생성물(이미지·영상·오디오) 표시 ③ 서버 관리에서 provider 연결 정상(키 복호화 확인) ④ 새 생성 1회 동작.
7. **마무리** — 검증 완료 후 기존 환경 정리. (불안하면 기존 환경을 잠시 보존)

### 주의
- 암호화 키가 다르면: 데이터·파일은 복원되지만 **provider API 키만 복호화 실패** → 서버 관리에서 키를 다시 입력하면 됩니다.
- 같은 호스트에서 런타임만 바꾸는 경우 포트 충돌 방지를 위해 기존 스택을 먼저 내린 뒤 새로 띄우세요.

## 보안 고려사항
1. 모든 백업/복구 API는 **관리자 권한** 필요.
2. provider API 키는 백업·DB 양쪽에서 암호화(AES-256-GCM).
3. Google 계정 번호(googleId)는 백업한다 — 비밀 값이 아니고 Google 로그인을 거쳐야만 쓰인다. 백업 파일에는 비밀번호 해시도 들어 있으니 서버만큼 조심해 보관한다.
4. 암호화 키(`BACKUP_ENCRYPTION_KEY`/`CONFIG_ENCRYPTION_KEY`)는 안전하게 보관하고 새 환경 이전 시 동일하게 복사.
5. 백업 ZIP 은 API 키만 암호화합니다. 계정 정보(비밀번호 해시 포함) · 프롬프트 · 생성물은 그대로 들어 있으니 서버만큼 조심해서 보관하세요.

## 문제 해결
- **백업이 "진행중"에서 멈춰 보임**: 디스크 부족 등으로 중단된 경우입니다. 서버를 재시작하면 멈춘 작업과 잔재 파일이 자동 정리됩니다.
- **백업을 지웠는데 디스크가 안 줄어듦**: 중단된 백업의 잔재(임시 디렉토리/미완성 파일)입니다. 서버 재시작 시 자동 회수됩니다.
- **복구 시 암호화 키 경고**: 백업 생성에 쓴 키와 현재 키가 다릅니다. 동일 키를 설정하세요.
- **디스크 부족으로 백업 시작 거부**: 안내된 필요 공간만큼 확보 후 재시도하세요.

## API 엔드포인트 요약
모두 관리자 전용입니다. API 키로 되는 범위는 위 "자동화 (API 키)" 참고.

| 메서드 | 엔드포인트 | 설명 |
|--------|-----------|------|
| POST | `/api/admin/backup` | 백업 생성 시작 (디스크 점검 포함) |
| GET | `/api/admin/backup/status/:id` | 백업 상태 조회 |
| POST | `/api/admin/backup/:id/signed-url` | 백업 다운로드 URL 발급 (권장) |
| GET | `/api/admin/backup/download/:id` | 백업 다운로드 (deprecated — signed-url 권장) |
| GET | `/api/admin/backup/list` | 백업 목록 |
| DELETE | `/api/admin/backup/:id` | 백업 삭제 |
| GET | `/api/admin/backup/lock-status` | 백업/복원 진행 상태 |
| GET | `/api/admin/backup/restore/server-files` | 서버 백업 파일 목록 (서버사이드 복원) |
| POST | `/api/admin/backup/restore/server-validate` | 서버 백업 파일 검증 (업로드 우회) |
| POST | `/api/admin/backup/restore/validate` | 복구 파일 검증 (업로드) |
| POST | `/api/admin/backup/restore` | 복구 실행 |
| GET | `/api/admin/backup/restore/status/:id` | 복구 상태 조회 |
| GET | `/api/admin/backup/restore/list` | 복구 히스토리 |
