# 문제 해결 가이드

증상별로 원인과 고치는 법을 모았습니다. 명령은 운영 구성 기준이라 앞에 이 줄을 둡니다 (bash · zsh 모두 된다. 개발 구성이면 `dc() { docker compose "$@"; }`).

```bash
dc() { docker-compose -f docker-compose.prod.yml --env-file .env.production "$@"; }
```

## 목차
- [서버가 켜지지 않는다](#서버가-켜지지-않는다)
- [웹 화면에서 502 · API 가 열리지 않는다](#웹-화면에서-502--api-가-열리지-않는다)
- [로그인이 안 된다](#로그인이-안-된다)
- [관리자 권한이 사라졌다](#관리자-권한이-사라졌다)
- [파일이 올라가지 않는다](#파일이-올라가지-않는다)
- [생성이 실패한다](#생성이-실패한다)
- [오류가 "Internal Server Error" 로만 보인다](#오류가-internal-server-error-로만-보인다)
- [채팅](#채팅)
- [API · MCP 로 쓰는 프로그램](#api--mcp-로-쓰는-프로그램)
- [작업판 동기화](#작업판-동기화)
- [배포](#배포)

## 서버가 켜지지 않는다

```bash
dc logs --tail 100 backend
```

- **비밀 값 형식**: `JWT_SECRET` 이 비었거나 32자보다 짧거나 예시 파일의 값 그대로, 또는 암호화 키(`CONFIG_ENCRYPTION_KEY`, 없으면 `BACKUP_ENCRYPTION_KEY`)가 64자리 hex 가 아니면 켜지지 않습니다. 로그에 까닭과 고치는 법이 나옵니다. `node scripts/env-doctor.js --prod` 로 점검하고, `--prod --fix --generate-secrets` 로 만들 수 있습니다.
- **MongoDB 연결**: `mongodb` 컨테이너가 떠 있는지, `MONGO_ROOT_*` 값이 처음 DB 를 만들 때의 값과 같은지 봅니다. MongoDB 의 루트 비밀번호는 볼륨을 처음 만들 때만 정해지므로, 나중에 `.env.production` 에서 바꾸면 연결이 거절됩니다.

## 웹 화면에서 502 · API 가 열리지 않는다

웹 화면의 nginx 가 백엔드에 닿지 못하는 경우입니다. 대개 백엔드가 켜지다 멈춘 것입니다 — 위 [서버가 켜지지 않는다](#서버가-켜지지-않는다).

```bash
dc ps
curl -f http://localhost:3136/health           # 백엔드를 직접 (BACKEND_PORT)
dc up -d backend
```

## 로그인이 안 된다

- **승인 대기**: 새로 가입한 계정은 관리자가 승인해야 로그인할 수 있습니다 (관리자 > 사용자 관리). `ADMIN_EMAILS` 에 있고 메일 소유가 확인된 계정은 자동으로 승인됩니다.
- **v5 로 올린 직후**: 모든 사용자가 한 번 다시 로그인해야 합니다.
- **https 로 적고 http 로 열었다**: `FRONTEND_URL` 이 https 로 시작하면 로그인 쿠키가 https 로만 실립니다. 같은 서버를 http 주소(내부망 IP 등)로 열면 로그인되지 않습니다. 사용자가 실제로 여는 주소를 적고 `dc up -d backend`.
- **화면과 API 의 주소가 다르다**: 로그인 쿠키는 같은 출처의 요청에만 실립니다. 화면과 API 를 같은 주소 아래에 둡니다 (기본 구성 그대로).
- **다른 탭에서 다른 계정으로 로그인했다**: 화면이 알아채고 스스로 다시 열립니다. 지금 로그인한 계정으로 보입니다.
- **Google 버튼이 안 보인다**: `GOOGLE_CLIENT_ID` 가 `….apps.googleusercontent.com` 꼴이고 `GOOGLE_CLIENT_SECRET` 이 8자 이상일 때만 나옵니다.
- **Google 로그인에서 돌아오지 못한다**: `GOOGLE_CALLBACK_URL` 이 `/api/auth/google/callback` 으로 끝나는지, 로그인 화면과 같은 호스트인지, Google Cloud Console 의 승인된 리디렉션 URI 와 같은지 봅니다.
- **백업을 복원한 뒤 Google 로 가입한 계정이 들어오지 못한다**: 예전 판에서 만든 백업에는 Google 연결 값이 없습니다. 로그인 화면의 **비밀번호를 잊으셨나요?** 로 재설정 메일을 받아 비밀번호를 정하면 메일과 비밀번호로 로그인할 수 있습니다 — [백업/복구 가이드](./BACKUP_RESTORE.md#복구-후-동작).
- **비밀번호를 잊었다**: 로그인 화면의 **비밀번호를 잊으셨나요?** (메일 서버 설정이 필요합니다. Google 로 가입한 계정도 받을 수 있고, 비밀번호를 정하면 메일과 비밀번호로도 로그인합니다)

## 관리자 권한이 사라졌다

관리자 권한은 `ADMIN_EMAILS` 에 있고 메일 소유가 확인된 계정에만 붙습니다. 목록에 없는 계정의 권한은 서버를 켤 때 꺼집니다.

1. `.env.production` 의 `ADMIN_EMAILS` 에 그 주소를 적습니다.
2. `dc up -d backend` — `restart` 는 예전 값을 그대로 씁니다.
3. 그 계정으로 다시 로그인합니다.

메일 소유가 확인되지 않은 계정이라면 [첫 관리자 만들기](./INSTALLATION.md#첫-관리자-만들기).

## 파일이 올라가지 않는다

- **형식**: 이미지 JPEG · PNG · WebP, 영상 MP4 · WebM · MOV · MKV, 오디오 MP3 · WAV · FLAC · OGG · M4A · AAC 만 받습니다. 서버가 내용을 읽어 확인하므로 확장자만 바꾼 파일이나 손상된 파일은 거절되고, 까닭이 화면에 나옵니다.
- **크기 — 앱의 오류**: `MAX_FILE_SIZE` (기본 30MB) 를 넘었습니다.
- **크기 — 413 Request Entity Too Large**: 웹 화면의 nginx 가 먼저 잘랐습니다. 앱 로그에는 아무것도 남지 않습니다. `NGINX_MAX_BODY_SIZE` 를 `MAX_FILE_SIZE` 보다 크게 두고 웹 화면을 다시 만듭니다 (`dc up -d frontend`).

## 생성이 실패한다

작업 히스토리의 실패 사유를 먼저 봅니다. v5 의 실패 사유에는 코드가 붙습니다.

| 코드 | 뜻 | 할 일 |
|---|---|---|
| `WORKBOARD_UNUSABLE` | 기다리는 사이에 작업판 · 서버가 꺼졌거나 접근 권한이 사라졌다 | 다시 쓸 수 있게 된 뒤 재시도 (거절된 재시도는 횟수에 세지 않는다) |
| `ATTACHMENT_UNREADABLE` | 첨부한 파일을 읽지 못했다 — 지워졌거나 이 작업에서 쓸 수 없는 파일 | 다시 첨부해서 새로 만든다 |
| `ATTACHMENT_UPLOAD_FAILED` | 첨부를 모델 서버에 올리지 못했다 | 생성 서버 상태를 보고 잠시 뒤 재시도 |
| `RESULT_NOT_SAVED` | 생성은 끝났지만 결과물을 하나도 저장하지 못했다 | 서버 로그에 결과물마다 까닭이 남는다. 재시도 |
| `WORKFLOW_VALUE_SHAPE` | 입력 값의 형식이 워크플로에 넣을 수 없는 꼴이다 | API 로 보낸 값의 형식을 확인한다 (글 · 수 · 참거짓만) |
| `JOB_STATE_UNREADABLE` | 작업 상태를 확인하지 못해 결과를 저장하지 않았다 | 재시도 |

그 밖에 흔한 경우:
- **"지원하지 않는 값입니다"**: 작업판의 선택지가 바뀌었는데 파이프라인 · 작업 절차에 옛 값이 저장돼 있습니다. 그 단계의 값을 다시 고릅니다.
- **모델 · LoRA 가 거절된다**: 작업판의 노출 목록 · 허용 폴더 밖의 모델입니다. 화면 · API · MCP · 재시도 모두 같은 검사를 합니다.
- **재시작 · 복원 뒤에 작업이 실패로 바뀌었다**: 서버가 이어서 돌릴 수 없는 작업을 정리한 것입니다. 재시도합니다.
- **취소했는데 ComfyUI 에서 계속 돈다**: 작업별 취소를 지원하지 않는 오래된 ComfyUI 입니다. ComfyUI 를 올리거나 끝날 때까지 둡니다.
- **ComfyUI 에서 노드 · 모델이 없다는 오류**: 작업판이 쓰는 커스텀 노드 · 모델 파일이 서버에 없습니다. [`workboards/README.md`](../workboards/README.md) 의 그 판 항목과, 작업판 동기화의 준비 검사(`NODE_MISSING` · `VALUE_NOT_ON_SERVER`)를 봅니다.
- **생성 서버에 닿지 않는다**: 대시보드의 서버 상태, 관리자 > 서버 관리의 헬스체크를 봅니다. 백엔드는 컨테이너 안에서 돌기 때문에 서버 주소의 `localhost` 는 백엔드 컨테이너 자신입니다.

## 오류가 "Internal Server Error" 로만 보인다

일반 사용자가 받는 서버 오류는 자세한 까닭을 싣지 않습니다. 같은 시각의 서버 로그를 봅니다.

```bash
dc logs --since 10m backend
```

## 채팅

- **대화 상대가 없다**: OpenAI · OpenAI Compatible · Gemini 서버의 텍스트 작업판이, 그 사용자의 그룹에 열려 있고 기본 모델이 있거나 모델을 고를 수 있어야 나옵니다.
- **Gemini 채팅에서 작업판의 추가 파라미터가 듣지 않는다**: 채팅은 Gemini 의 Interactions API 로 부르고, 그 API 가 모르는 칸(JSON 출력 · 스키마 등)은 쓰지 않습니다.
- **OpenAI Compatible 서버의 응답이 중간에 끊기며 실패했다**: 서버가 응답 도중 오류를 보내면 그 실행은 실패로 끝납니다 (받은 데까지를 답으로 저장하지 않습니다). 서버 쪽 로그를 봅니다.

## API · MCP 로 쓰는 프로그램

- **401**: 백엔드는 `Authorization` 헤더를 받지 않습니다. API 키를 `X-API-Key` 헤더로 보냅니다.
- **`referenceImages` 로 400**: v5 에서 요청 최상위의 `referenceImages` 를 없앴습니다. 이미지는 작업판의 이미지 입력 칸(`additionalParams` 의 그 칸 이름)에 넣습니다.
- **`prompt` 로 400**: `prompt` · `negativePrompt` 는 글이어야 합니다.
- **보낸 값이 쓰이지 않는다**: 작업판의 입력 값은 `additionalParams` 에 그 칸의 이름으로 넣습니다. 작업판에 없는 이름은 쓰이지 않습니다.
- **MCP 에서 작업판 이름이 `Unknown`**: 그 키의 계정이 지금 접근할 수 없는 작업판입니다.
- **MCP 결과에 파일이 없다**: MCP 서버의 `VCC_BASE_URL_FOR_MCP` 를 비우면 이미지는 base64 로 오고 영상 · 오디오는 메타데이터만 옵니다 — [MCP 서버 가이드](./MCP_SERVER.md).
- **키 복사가 안 된다**: http 주소에서는 브라우저가 자동 복사를 막을 수 있습니다. 화면에 나온 키를 직접 선택해 복사합니다.

자세한 것은 [API 문서](./API.md) · [MCP 도구 명세](./MCP_SERVER_API.md).

## 작업판 동기화

- **판이 건너뛰어진다 (major 불일치)**: 서버의 앱 버전과 판 파일의 `appVersion` 메이저가 다릅니다. 서버 버전에 맞는 릴리스 태그의 판 파일로 동기화합니다 (v5 서버에는 v5.0.1 이상의 판 파일).
- **409 로 건너뛰어진다**: 위험 경고가 있는 판입니다. dry-run 의 `⚠` 줄을 읽고 `--apply --yes` 로 승인합니다 — [작업판 갱신](./DEPLOYMENT.md#작업판-갱신).

## 배포

- **배포 스크립트가 `.env.production` 이 없다고 멈춘다**: `cp .env.production.example .env.production` 뒤 값을 채웁니다.
- **빌드가 실패한 뒤 서비스가 내려가 있다**: 배포 스크립트는 앱을 멈춘 뒤 빌드합니다. 이전 이미지로 다시 올립니다 — `dc up -d`. 빌드 중 패키지 내려받기 실패(DNS 등)는 잠시 뒤 다시 돌리면 대개 통과합니다.
- **고친 것이 반영되지 않는다**: `start` · `restart` 는 기존 컨테이너를 다시 켤 뿐입니다. 이미지를 다시 빌드하고(`build --no-cache frontend backend mcp-server`) 컨테이너를 새로 만듭니다(`up -d`). 배포 스크립트가 이 순서로 합니다.
- **운영 서버가 개발 구성으로 바뀌었다**: `-f docker-compose.prod.yml --env-file .env.production` 없이 `docker-compose up` 을 했습니다. 두 구성은 같은 컨테이너 이름을 씁니다. 운영 옵션을 붙여 다시 올립니다.

다른 문제는 GitHub 이슈로 알려 주세요.
