#!/usr/bin/env bash
# 표식 값 점검 (#1409) — 비밀 값 자리에 가짜 값(표식)을 넣어 일회용 구성으로 띄우고, 성공 · 실패 흐름을 돌린 뒤,
# 값이 나가는 곳(컨테이너 로그 · Redis · MongoDB · 백업 파일 · API/MCP 응답)에서 표식이 몇 번 나오는지 센다.
# 읽는 리뷰가 놓치는 것(오류 경로 · 대기열 · 저장된 오류 문구)을 값으로 확인하려는 것이다.
#
#   scripts/canary-check/run.sh            # 지금 작업 트리로 이미지를 만들어 점검하고 표를 낸다
#   scripts/canary-check/run.sh --keep     # 끝나고 구성을 내리지 않는다 (들여다볼 때)
#   scripts/canary-check/run.sh --down     # --keep 으로 남긴 구성을 내린다
#
# - 운영 · 알파 구성과 섞이지 않는다: compose 프로젝트 vcc-canary, 전용 볼륨, 포트는 127.0.0.1 의 3936 · 4936 · 9936
# - 표식은 실행마다 새로 만들고 작업 폴더(기본: 임시 폴더, CANARY_WORK 로 지정)에만 둔다. 화면에는 이름과 횟수만 나온다
# - 외부 서비스에 붙지 않는다 — provider 와 메일 서버는 stub/stub.js 가 흉내 낸다 (정상 · 401 · 500 · HTML 응답, 채팅은 스트림 안의 오류까지)
# - 필요한 것: docker compose, python3 (표준 라이브러리만)
#
# 표에서 0 이 아니어도 되는 것은 발급 응답뿐이다 (로그인 토큰 · API 키가 발급한 그 응답에 한 번).
set -eu
umask 077

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1
PROJECT=vcc-canary

# 이 셸에 있는 값이 표식이나 구성을 덮어쓰지 못하게 지우고 시작한다 — compose 는 --env-file 보다 셸의 값을 먼저 쓴다.
# (docker 가 어느 데몬에 붙는지 정하는 값은 그대로 둔다 — 빌드 · compose · cp 가 같은 데몬을 봐야 한다)
unset COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES \
  JWT_SECRET MONGO_ROOT_PASSWORD REDIS_PASSWORD SMTP_PASSWORD GOOGLE_CLIENT_SECRET E2E_ADMIN_SECRET BACKUP_ENCRYPTION_KEY CONFIG_ENCRYPTION_KEY

# --down: --keep 으로 남긴 구성을 내린다 (점검 구성의 파일을 지정해 내린다 — 다른 구성의 파일을 집지 않게)
if [ "${1:-}" = "--down" ]; then
  docker compose -p "$PROJECT" -f "$HERE/docker-compose.yml" down -v
  exit 0
fi

# 1. 이미 떠 있는 점검 구성이 있으면 아무것도 건드리지 않고 끝낸다 (확인을 못 해도 끝낸다)
if ! running="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")"; then
  echo "[canary] docker 에 물어보지 못했다 — 중단"; exit 2
fi
if [ -n "$running" ]; then
  echo "[canary] 이미 $PROJECT 구성이 있다 — 끝난 뒤 다시 돌린다 (--keep 으로 남긴 것이면: scripts/canary-check/run.sh --down)"; exit 2
fi

if [ -z "${CANARY_WORK:-}" ]; then CANARY_WORK="$(mktemp -d)"; fi
export CANARY_WORK
dc() { docker compose -p "$PROJECT" -f "$HERE/docker-compose.yml" --env-file "$CANARY_WORK/canary.env" "$@"; }

# 2. 이미지 — 여기서 실패하면 띄운 것이 없으니 정리할 것도 없다
echo "[canary] 이미지 빌드 (작업 트리)"
docker build -q -f "$REPO/Dockerfile.backend" -t vcc-canary-backend:local "$REPO" >/dev/null
docker build -q -f "$REPO/Dockerfile.mcp" -t vcc-canary-mcp:local "$REPO" >/dev/null

# 3. 앞선 실행의 산출물이 섞여 세어지지 않게 비우고, 표식을 새로 만든다
rm -rf "${CANARY_WORK:?}/out"
mkdir -p "$CANARY_WORK/out/logs" "$CANARY_WORK/out/redis" "$CANARY_WORK/out/mongo" "$CANARY_WORK/out/backup" "$CANARY_WORK/out/mail"
python3 "$HERE/gen.py"

# 4. 띄운다 — 이 뒤로는 어떻게 끝나든 우리가 띄운 것을 내린다
down() { [ "$KEEP" = 1 ] || dc down -v >/dev/null 2>&1 || echo "[canary] 구성을 내리지 못했다 — scripts/canary-check/run.sh --down 으로 내린다" >&2 || true; }
trap down EXIT
dc up -d >/dev/null 2>&1

code=000
for _ in $(seq 1 40); do
  code="$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3936/api/auth/status || true)"
  [ "$code" = 200 ] && break
  sleep 2
done
if [ "$code" != 200 ]; then echo "[canary] 백엔드가 뜨지 않았다 (마지막 응답 $code)"; exit 2; fi
sleep 3

echo "[canary] 흐름 구동"
python3 "$HERE/driver.py" "$REPO"

echo "[canary] 수집"
for s in backend mcp-server mongodb redis; do dc logs --no-log-prefix "$s" > "$CANARY_WORK/out/logs/$s.txt" 2>&1; done
dc exec -T stub cat /tmp/mail.txt > "$CANARY_WORK/out/mail/mail.txt"
( set -a; . "$CANARY_WORK/canary.env"; set +a
  dc exec -T -e REDISCLI_AUTH="$REDIS_PASSWORD" redis sh -c 'set -e; keys=$(redis-cli -e --no-auth-warning --scan); printf "%s\n" "$keys" | while read -r k; do [ -n "$k" ] || continue; t=$(redis-cli -e --no-auth-warning type "$k"); echo "### $k ($t)"; case $t in string) redis-cli -e --no-auth-warning get "$k";; hash) redis-cli -e --no-auth-warning hgetall "$k";; list) redis-cli -e --no-auth-warning lrange "$k" 0 -1;; set) redis-cli -e --no-auth-warning smembers "$k";; zset) redis-cli -e --no-auth-warning zrange "$k" 0 -1 withscores;; esac; done' ) > "$CANARY_WORK/out/redis/all.txt"
dc exec -T mongodb sh -c 'mongodump --quiet -u admin -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --archive' > "$CANARY_WORK/out/mongo/dump.archive"
docker cp "$(dc ps -q backend)":/app/backups "$CANARY_WORK/out/backup/raw" >/dev/null
for z in "$CANARY_WORK"/out/backup/raw/*.zip; do
  [ -f "$z" ] || continue
  mkdir -p "$CANARY_WORK/out/backup/unzipped/$(basename "$z" .zip)"
  unzip -q -o "$z" -d "$CANARY_WORK/out/backup/unzipped/$(basename "$z" .zip)"
done

# 모은 것이 비어 있으면 "표식이 없다"가 아니라 "안 봤다"다
echo "[canary] 모은 것: 로그 $(cat "$CANARY_WORK"/out/logs/*.txt | wc -l | tr -d ' ')줄 · Redis 키 $(grep -c '^### ' "$CANARY_WORK/out/redis/all.txt" || true)개 · Mongo $(wc -c < "$CANARY_WORK/out/mongo/dump.archive" | tr -d ' ')바이트 · 백업 파일 $(find "$CANARY_WORK/out/backup/unzipped" -type f | wc -l | tr -d ' ')개 · 응답 $(ls "$CANARY_WORK/out/resp" | wc -l | tr -d ' ')건"

python3 "$HERE/scan.py"
echo "[canary] 작업 폴더: $CANARY_WORK"
