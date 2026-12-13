# VCC Manager 유지보수 가이드

운영 중인 설치본을 살피고 정리하는 방법입니다. 아래 명령은 운영 구성 기준이라 앞에 이 줄을 둡니다 (bash · zsh 모두 된다. 개발 구성이면 `dc() { docker compose "$@"; }`).

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
```

> **사용자 데이터를 DB 나 파일에서 직접 지우지 않습니다.** 생성물 · 작업 기록은 사용자 것이고, 문서끼리 서로를 가리킵니다. DB 에서 지우거나 `uploads` 의 파일을 지우거나 형식을 바꾸면 화면에서 그림이 깨지고 기록이 어긋납니다. 정리는 화면(사용자 · 관리자)과 아래의 **데이터 정합성** 기능으로 합니다. VCC Manager 는 생성물을 자동으로 지우지 않습니다 — 의도한 동작입니다.

## 상태 확인

```bash
dc ps                      # 다섯 서비스가 떠 있는가
docker stats --no-stream                  # CPU · 메모리
curl -f http://localhost:3136/health      # 백엔드 (BACKEND_PORT) — 앱 버전도 돌려준다
curl -f http://localhost:4136/health      # MCP 서버 (MCP_PORT)
```

화면에서는 관리자 대시보드가 사용자 · 작업판 · 작업 · 생성물 수와 **작업 큐**, 시스템 알림을 보여 주고, 대시보드의 **서버 상태**가 연결된 생성 서버의 응답을 보여 줍니다.

### 디스크

데이터는 Docker named volume 에 있습니다 (`mongodb_data` · `redis_data` · `uploads_data` · `backups_data`, 실제 이름은 앞에 `vcc-manager_` 가 붙습니다). 호스트의 `uploads/` 폴더가 아닙니다.

```bash
docker system df -v | grep vcc-manager_
docker run --rm -v vcc-manager_uploads_data:/u alpine du -sh /u
```

백업은 디스크를 많이 씁니다. 백업은 시작 전에 디스크 여유를 점검하고, 백업 파일은 자동으로 지우지 않습니다 (관리자 > 백업 / 복구에서 지웁니다). 백업을 다른 디스크에 두려면 `BACKUP_HOST_PATH` — [백업 / 복원](./BACKUP_RESTORE.md).

## 로그

```bash
dc logs -f backend
dc logs --since 1h backend | grep -i error
dc logs --since 24h frontend      # 웹 화면의 접근 로그 (nginx 는 frontend 컨테이너 안에 있다)
```

로그는 Docker 가 컨테이너마다 파일당 10MB, 3개까지 남기고 오래된 것부터 지웁니다. 따로 돌릴 것이 없습니다. 오래 보관하려면 위 명령으로 파일에 남깁니다.

## 생성 대기열

생성 작업은 Redis 의 대기열(Bull)에서 동시에 다섯까지 돕니다. 끝난 작업은 최근 50건, 실패한 작업은 최근 20건만 대기열에 남기고 나머지는 대기열이 알아서 지웁니다 — 작업 기록 자체는 DB 에 남습니다.

- 대기열 상태는 관리자 대시보드의 **작업 큐**에서 봅니다.
- **Redis 의 키를 직접 지우지 않습니다.** 대기 중인 작업은 화면에서 취소 · 삭제합니다.
- Redis 메모리: `dc exec redis redis-cli --no-auth-warning -a '<REDIS_PASSWORD>' info memory`

## 데이터 정리

- **콘텐츠 · 작업 기록**: 사용자가 내 콘텐츠 · 작업 히스토리에서, 관리자는 각 화면에서 지웁니다. 지우는 동작(콘텐츠와 기록을 함께 지울지)은 사용자 설정을 따릅니다.
- **관리자 > 데이터 정합성**: 서버가 스스로 진단해 보여 줍니다.
  - 소유자가 사라진 개인 콘텐츠 · 구조 리소스, 끊긴 작업 참조 · 그룹 참조를 찾고, 정리할 수 있는 것은 확인을 받은 뒤 정리합니다
  - **작업 히스토리 다시 맞추기** — 히스토리 탭 건수가 실제와 어긋나 보일 때 (옛 버전으로 되돌렸다가 다시 올린 경우 등). 원본 데이터는 건드리지 않고, 몇 번 눌러도 결과가 같습니다
- **계정 삭제**: 관리자가 사용자를 지우면 그 사용자의 진행 중인 생성 작업을 먼저 취소합니다. 지우지 못한 파일이 있으면 그 수를 응답과 서버 로그에 남깁니다.

## 재시작

```bash
dc restart backend         # 같은 설정으로 다시 시작
dc up -d backend           # .env.production 을 고쳤다면 — 컨테이너를 새로 만들어야 새 값이 들어간다
```

- **재시작 전에 대기열을 봅니다.** 재시작하면 진행 중이던 생성 작업은 이어지지 않고 실패로 정리됩니다 (사용자가 재시도할 수 있습니다). 돌고 있던 파이프라인 · 작업 절차도 같습니다.
- `restart` 는 예전 환경 값을 그대로 씁니다. `ADMIN_EMAILS` 같은 값을 바꿨다면 `up -d` 로 다시 만듭니다.
- MongoDB · Redis 는 앱 컨테이너보다 먼저 떠 있어야 합니다. 둘을 재시작했다면 백엔드도 다시 시작합니다.

## 업데이트

릴리스 태그로 올리고 배포 스크립트를 씁니다 — [배포 가이드](./DEPLOYMENT.md). 릴리스마다 [업데이트 내역](./updatelogs/v5.md) 의 "운영자 안내"를 먼저 읽습니다.

- 의존성은 저장소의 잠금 파일(`pnpm-lock.yaml`)대로 이미지 빌드 때 설치됩니다. 서버에서 패키지를 직접 올리지 않습니다 — 의존성 갱신은 릴리스에 담겨 옵니다.
- 작업판 파일이 바뀐 릴리스는 작업판 동기화도 합니다 — [작업판 갱신](./DEPLOYMENT.md#작업판-갱신).
- 작업판을 갱신한 뒤에는 자주 쓰는 판으로 한 번씩 생성해 결과를 봅니다 (기본값 · 모델이 바뀌는 경우가 있습니다).

## 보안 점검

```bash
# 이미지 취약점 검사 (예: Trivy). 이미지 이름은 docker images | grep vcc-manager 로 확인한다
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy image vcc-manager-backend

# 실패한 로그인이 몰리는지
dc logs --since 24h backend | grep -i -E "signin|login" | grep -i -E "fail|401|429"
```

- 관리자 목록(`ADMIN_EMAILS`), 그룹 구성, 작업판의 접근 그룹을 가끔 다시 봅니다.
- 사용자에게 쓰지 않는 API 키를 폐기하도록 안내합니다 (프로필 > 보안 설정).
- 자세한 것은 [보안 가이드](./SECURITY.md).

## 비용

작업 상세와 텍스트 대화 화면에 그 호출의 **추정 비용**이 나옵니다 (대화는 누적). OpenAI · Gemini 요금표에 있는 모델만 추정하고, **OpenAI Compatible 서버의 텍스트 호출은 추정하지 않습니다.** Gemini 는 모델이 생각하는 데 쓴 토큰을 비용에 넣고, 캐시에서 읽은 입력은 캐시 단가로 셉니다. 실제 청구는 각 서비스의 청구 화면에서 확인합니다.

## 정기 점검표

**매일**
- [ ] 서비스 상태 (`ps` · `/health`)
- [ ] 백엔드 오류 로그
- [ ] 작업 큐가 쌓여 있지 않은가

**매주**
- [ ] 최근 백업이 성공했는가, 백업 파일을 다른 곳에도 두었는가
- [ ] 디스크 여유 (volume · 백업 경로)
- [ ] 데이터 정합성 진단

**매달**
- [ ] 새 릴리스와 운영자 안내
- [ ] 이미지 취약점 검사
- [ ] 관리자 · 그룹 · 접근 그룹 검토
