# VCC Manager

**Visual Content Creator Manager** — ComfyUI · OpenAI · Gemini 로 이미지 · 영상 · 글을 만들고 관리하는 웹 애플리케이션

![Node.js](https://img.shields.io/badge/Node.js-22-green)
![React](https://img.shields.io/badge/React-18-blue)
![Vite](https://img.shields.io/badge/Vite-build-646CFF)
![Docker](https://img.shields.io/badge/Docker-Ready-blue)
![License](https://img.shields.io/badge/License-MIT-green)

> [!CAUTION]
> **v4 이하에는 보안 결함이 있습니다. v5 로 올려 주세요.**
>
> 2026년 12월 보안 점검에서 찾은 결함 대부분을 v5.0.0 에서 고쳤습니다. v4 에는 고친 판을 따로 내지 않습니다. 외부 서비스 API 키가 로그나 Redis 에 남았을 수 있으니, 올린 뒤 키를 바꿔야 하는지 확인해 주세요.
>
> → [v5 보안 업데이트](#v5-보안-업데이트) · [v4 이하에서 올리는 분이 할 일](#v4-이하에서-올리는-분이-할-일)

> [!WARNING]
> **Google 로 가입한 계정이 있다면: v5.0.1 까지 만든 백업에는 Google 로그인 연결이 들어 있지 않습니다.**
>
> 그 백업으로 새 서버에 옮기거나 완전 교체 복원을 하면, Google 로 가입한 계정은 Google 로그인으로 들어오지 못합니다. 계정과 데이터는 남아 있습니다. v5.0.2 로 올린 뒤 **백업을 새로 만들어 두세요.** 이미 들어오지 못하는 계정은 로그인 화면의 "비밀번호를 잊으셨나요?"로 메일을 받아 비밀번호를 정하면, 메일과 비밀번호로 로그인할 수 있습니다 (메일 발송 설정이 필요합니다).
>
> → [Google 로 가입한 계정과 백업 복원](#google-로-가입한-계정과-백업-복원)

## 프로젝트 개요

VCC Manager 는 여러 생성 서버(ComfyUI · OpenAI · OpenAI 호환 · Gemini)를 한 곳에 연결해 두고 이미지 · 영상 · 글을 만드는 웹 애플리케이션입니다. **채팅에서 LLM 에게 말로 시키면** 알맞은 작업판을 찾아 만들어 주고, 직접 작업판을 골라 세밀하게 만들 수도 있고, 여러 작업판을 이어 한 번에 돌릴 수도 있습니다. 직접 설치해 쓰는 서비스이고, Docker Compose 로 띄웁니다.

![채팅으로 그림 만들기](./docs/images/chat.png)

### 주요 기능

- **채팅** (v5) — LLM 과 대화하면서 이미지 · 영상을 만듭니다. "창가에 앉은 고양이 그림 한 장 만들어 줘"처럼 말하면 쓸 수 있는 작업판 가운데 알맞은 것을 찾아 생성을 시작하고, 진행과 결과는 옆의 작업 상황 패널에 나옵니다. 만드는 동안에도 대화를 이어 가며 "같은 장면을 수채화 느낌으로"처럼 고쳐 달라고 할 수 있고, 이미지를 붙여 "이걸 영상으로 만들어 줘"처럼 시킬 수도 있습니다. 채팅으로 만든 것도 작업 히스토리와 내 콘텐츠에 그대로 남습니다
- **작업판** — 생성 작업의 단위입니다. 서버와 출력 형식(이미지 · 영상 · 오디오 · 글)을 고르고 입력 칸 · 워크플로 · 기본값을 정해 둡니다. 관리자는 작업판을 파일로 내보내고 가져올 수 있고, 저장소의 [`workboards/`](./workboards/README.md) 에 바로 가져다 쓸 수 있는 작업판이 있습니다
- **생성 대기열** — 생성은 대기열에서 돕니다 (동시에 다섯 작업까지). 취소하면 진행 중인 외부 호출도 멈춥니다 (작업별 취소를 지원하지 않는 오래된 ComfyUI 는 이미 돌기 시작한 작업을 끝까지 돌립니다). 글 작업판은 응답을 실시간으로 보여 주고, 이미지를 붙여 물을 수 있습니다
- **작업 절차** — 자주 쓰는 순서(예: 글 → 이미지 → 영상)를 정해 두고 따라가며 만듭니다
- **프로젝트 · 세계관 · 파이프라인** — 프로젝트별로 결과물과 문서를 모읍니다. 세계관 문서는 LLM 작업판에 자동으로 들어가고, 파이프라인은 여러 작업판을 이어 백그라운드에서 돌립니다 (중간부터 다시 돌리기 가능)
- **내 콘텐츠 · 작업 히스토리** — 만든 이미지 · 영상 · 글과 지난 작업을 한 목록에서 보고 찾습니다. 지난 작업은 "계속하기"로 같은 설정을 불러옵니다
- **프롬프트** — 프롬프트 저장 · 불러오기, 대화로 프롬프트를 늘려 쓰는 AI 프롬프트 생성, 관리자가 정하는 작업판별 작성 지침(프롬프트 가이드)
- **태그 · 그룹 권한** — 태그로 콘텐츠를 나누고, 그룹으로 작업판 · 작업 절차의 사용 범위를 정합니다
- **모델 · LoRA 관리** — 서버의 모델 목록을 동기화하고, LoRA 는 Civitai 메타데이터를 붙여 보여 줍니다
- **MCP 서버** — AI 에이전트가 작업판을 고르고 생성 · 결과 받기를 할 수 있게 MCP(Model Context Protocol) 서버가 들어 있습니다 (stdio · Streamable HTTP, 사용자별 키)
- **백업 · 복원** — 데이터와 미디어 파일을 백업하고 되살립니다. 백업 안의 외부 서비스 API 키는 AES-256-GCM 으로 암호화해 담고, 복원 중에는 쓰기를 막고 복원 전 상태를 기본으로 저장해 둡니다
- **보안** — 브라우저 로그인은 화면의 스크립트가 읽을 수 없는 쿠키로 하고, 프로그램은 API 키(`X-API-Key`)로 부릅니다. 미디어 파일은 서명과 만료 시각이 붙은 주소로만 내려받고, 외부 서비스의 API 키는 암호화해 저장합니다
- **디자인 · 모바일** — 라이트 · 다크 모드와 좁은 화면을 지원합니다

## v5 보안 업데이트

2026년 12월에 VCC Manager 전체를 보안 관점에서 점검했습니다. 인증 · 권한, 입력과 파일, 외부 호출, 실패 경로를 나눠 따로 리뷰했습니다. 또 가짜 비밀 값을 넣은 서버를 실제로 돌려, 그 값이 로그 · Redis · DB · 백업 · API 응답에 나오는지 셌습니다.

v4 이하에서는 외부 서비스 API 키가 로그와 생성 대기열에 남을 수 있었습니다. 로그인 · 권한 판정과 입력 처리에도 다른 사용자의 데이터에 닿거나 서버를 멈출 수 있는 결함이 있었습니다. 찾은 결함 대부분을 **v5.0.0** 에서 고쳤고(남은 것은 아래 "v5 에 넣지 못한 것"), 고친 것에는 다시 생기지 않게 테스트와 소스 검사를 붙였습니다.

| 영역 | v5 에서 바뀐 것 | 이슈 |
|---|---|---|
| 외부 서비스 API 키 | 로그에는 정해 둔 값만 찍습니다. 생성 대기열(Redis)에는 키 대신 작업의 식별자만 싣고, 실행할 때 서버 설정에서 읽습니다. Gemini 키는 주소가 아니라 헤더로 보냅니다. 외부 서버가 돌려준 오류 글은 보낸 키를 가린 뒤 저장합니다 | [#1400](https://github.com/iceemperor-gcempire/vcc-manager/issues/1400) · [#1402](https://github.com/iceemperor-gcempire/vcc-manager/issues/1402) · [#1410](https://github.com/iceemperor-gcempire/vcc-manager/issues/1410) · [#1411](https://github.com/iceemperor-gcempire/vcc-manager/issues/1411) · [#1412](https://github.com/iceemperor-gcempire/vcc-manager/issues/1412) |
| 로그인과 관리자 | 관리자 권한을 새로 받는 것은 `ADMIN_EMAILS` 에 있고 메일 소유가 확인된 계정뿐이고, 가입만으로 관리자가 되는 길은 없습니다. 로그아웃한 로그인은 서버에서도 쓸 수 없고, 비밀번호를 바꾸거나 재설정하면 그 전에 발급된 로그인이 모두 끊깁니다. DB 를 되살리는 복원 뒤에는 모든 계정의 로그인이 끊깁니다. 브라우저 로그인은 화면의 스크립트가 읽을 수 없는 쿠키로 합니다. Google 로그인은 시작한 브라우저와 돌아온 브라우저가 같은지 확인하고, 설정하지 않은 설치본에서는 닫혀 있습니다 | [#1413](https://github.com/iceemperor-gcempire/vcc-manager/issues/1413) · [#1415](https://github.com/iceemperor-gcempire/vcc-manager/issues/1415) · [#1416](https://github.com/iceemperor-gcempire/vcc-manager/issues/1416) · [#1417](https://github.com/iceemperor-gcempire/vcc-manager/issues/1417) · [#1454](https://github.com/iceemperor-gcempire/vcc-manager/issues/1454) |
| MCP 서버 | 이미 열린 세션으로 오는 요청도 세션을 연 키와 같은 키인지 확인합니다. MCP 용 키(`vccm_`)가 쓸 수 있는 API 경로를 좁혔습니다 | [#1414](https://github.com/iceemperor-gcempire/vcc-manager/issues/1414) · [#1420](https://github.com/iceemperor-gcempire/vcc-manager/issues/1420) |
| 다른 사용자의 데이터 | 첨부 · 문서 · 태그는 요청한 사람이 쓸 수 있는 범위에서만 찾고, 워커도 파일을 읽기 직전에 허용된 소유자 범위로 다시 찾습니다. 파일 주소의 서명은 권한을 확인한 미디어에만 붙습니다 | [#1419](https://github.com/iceemperor-gcempire/vcc-manager/issues/1419) · [#1422](https://github.com/iceemperor-gcempire/vcc-manager/issues/1422) · [#1428](https://github.com/iceemperor-gcempire/vcc-manager/issues/1428) |
| 작업판 사용 권한 | "이 사용자가 지금 이 작업판과 서버를 쓸 수 있는가"를 한 곳에서 판정합니다. 생성 요청 때만이 아니라 대기열에서 꺼낼 때, 재시도할 때, 파이프라인 단계와 채팅에서 모델을 부르기 직전에도 다시 확인하므로, 그룹에서 빼거나 작업판을 끄면 바로 반영됩니다 | [#1431](https://github.com/iceemperor-gcempire/vcc-manager/issues/1431) · [#1452](https://github.com/iceemperor-gcempire/vcc-manager/issues/1452) · [#1480](https://github.com/iceemperor-gcempire/vcc-manager/issues/1480) |
| 응답에 싣는 정보 | 일반 사용자에게는 정해 둔 칸만 보냅니다. 작업판의 워크플로 본문 · 서버 주소 · 만든 사람은 관리자에게만 보내고, 저장된 API 키는 관리자에게도 돌려주지 않습니다 | [#1437](https://github.com/iceemperor-gcempire/vcc-manager/issues/1437) · [#1444](https://github.com/iceemperor-gcempire/vcc-manager/issues/1444) |
| 입력과 실패 처리 | 잘못된 요청이 서버를 멈추지 못하게 했습니다. 생성 요청은 검사한 값과 실행되는 값이 같습니다. 생성 서버가 알려 준 파일 이름을 쓰지 않고, 올린 파일은 내용을 읽어 확인합니다. 읽지 못한 첨부를 빼고 생성하지 않습니다. 일반 사용자가 받는 서버 오류에는 오류 원문을 싣지 않습니다 | [#1427](https://github.com/iceemperor-gcempire/vcc-manager/issues/1427) · [#1429](https://github.com/iceemperor-gcempire/vcc-manager/issues/1429) · [#1435](https://github.com/iceemperor-gcempire/vcc-manager/issues/1435) · [#1460](https://github.com/iceemperor-gcempire/vcc-manager/issues/1460) |
| 설정 | `JWT_SECRET` 이 짧거나 예시 파일의 값이면, 또는 암호화 키가 없거나 형식이 틀리면 서버가 켜지지 않습니다 | [#1409](https://github.com/iceemperor-gcempire/vcc-manager/issues/1409) |

### v4 이하에서 올리는 분이 할 일

1. [v5.0.0 업데이트 내역](./docs/updatelogs/v5.md#v500) 의 "운영자 안내"대로 올립니다.
2. **외부 서비스 API 키를 바꿉니다** — 아래 가운데 하나라도 해당하면, 서버 관리에 넣은 OpenAI · Gemini · OpenAI 호환 서버의 키와 Civitai 키를 그 서비스에서 폐기하고 새로 발급해 넣습니다.
   - 백엔드 로그를 다른 곳(로그 수집 서비스 등)으로 보냈거나, 다른 사람이 읽을 수 있었다
   - 다른 사람이 Redis 에 닿을 수 있었다 — 개발 구성(`docker-compose.yml`)으로 운영해 Redis 포트가 열려 있던 경우도 해당합니다
3. 백엔드 로그를 다른 사람이 읽을 수 있었다면 `REDIS_PASSWORD` 도 바꿉니다. 예전 버전은 시작할 때 이 값을 로그에 찍었습니다.
4. 예시 파일의 `JWT_SECRET` 을 그대로 쓰고 있었다면 새로 만듭니다. v5 는 그 값으로는 켜지지 않습니다.
5. 올린 뒤 사용자 관리에서 관리자 계정이 아는 계정뿐인지, 각자 프로필의 API 키 목록에 모르는 키가 없는지 확인합니다. v4 에서 관리자였던 계정은 `ADMIN_EMAILS` 에 있으면 v5 에서도 그대로 관리자입니다.

`REDIS_PASSWORD` · `JWT_SECRET` 을 바꿀 때 함께 할 일은 [보안 가이드](./docs/SECURITY.md) 에 있습니다.

### v5 에 넣지 못한 것

점검에서 찾았지만 v5 에 넣지 못한 항목(백업 복원의 안전장치, 크기와 개수 제한 등)은 [#1474](https://github.com/iceemperor-gcempire/vcc-manager/issues/1474) 에 모아 다음 설계에서 다룹니다. 그때까지는 [보안 가이드](./docs/SECURITY.md) 의 "설치자가 할 일"을 지켜 주세요. 특히 외부에서 닿는 서버에는 운영 구성(`docker-compose.prod.yml`)을 쓰고, 백업 파일은 서버만큼 조심해서 보관합니다.

## Google 로 가입한 계정과 백업 복원

v5.0.1 까지는 백업에 Google 로그인 연결 값을 담지 않았습니다. 그래서 그 백업으로 새 서버에 옮기거나 완전 교체 복원을 하면, Google 로 가입한 계정은 Google 로그인으로 자기 계정을 찾지 못해 들어오지 못했습니다. 계정과 데이터는 남아 있었지만, Google 로 가입한 계정은 비밀번호 재설정 메일도 받을 수 없어 사용자가 스스로 되찾을 방법이 없었습니다. 메일로 가입한 계정은 해당하지 않습니다.

v5.0.2 에서 고쳤습니다.

- 백업에 Google 로그인 연결 값을 담습니다. v5.0.2 로 만든 백업을 복원하면 연결도 함께 돌아옵니다 (같은 Google 계정이 복원하는 서버의 다른 계정에 이미 이어져 있으면 그 연결은 넣지 않습니다 — 아래 3번).
- Google 로 가입한 계정도 로그인 화면의 "비밀번호를 잊으셨나요?"로 재설정 메일을 받을 수 있습니다. 링크로 비밀번호를 정하면 그 뒤로는 메일과 비밀번호로 로그인합니다. Google 로그인 연결이 남아 있으면 Google 로그인도 그대로 됩니다.
- 이 서버의 어느 계정과도 이어지지 않은 Google 계정으로 로그인했는데 그 메일 주소로 가입된 계정이 이미 있으면, 새 계정을 만들지 않고 메일과 비밀번호로 로그인하라고 안내합니다. 메일 주소가 같다는 것만으로 그 Google 계정을 기존 계정에 잇지는 않습니다.

### 운영하시는 분이 할 일

1. v5.0.2 로 올린 뒤 **백업을 새로 만들어 두세요.** 예전 백업에는 Google 로그인 연결 값이 없습니다.
2. 예전 백업으로 복원한 뒤 Google 로 가입한 사용자가 들어오지 못하면, 로그인 화면의 **비밀번호를 잊으셨나요?** 를 안내해 주세요. 메일 발송(SMTP)이 설정돼 있어야 합니다 — [설정 가이드](./docs/CONFIGURATION.md).
3. 복원 기록에 "백업의 Google 연결을 넣지 못한 계정"이 나오면, 같은 Google 계정이 이 서버의 다른 계정에 이미 이어져 있던 것입니다. 그 계정이 Google 로 로그인하지 못하면 2번처럼 되찾습니다.

자세한 내용은 [백업/복구 가이드](./docs/BACKUP_RESTORE.md#복구-후-동작) 와 [#1506](https://github.com/iceemperor-gcempire/vcc-manager/issues/1506) 에 있습니다.

## 빠른 시작

### 사전 요구사항
- [Docker](https://www.docker.com/) 와 Docker Compose
- [Git](https://git-scm.com/)
- (선택) `.env` 점검 도구를 쓰려면 Node.js 와 [pnpm](https://pnpm.io/)

```bash
# 1. 복제
git clone <repository-url>
cd vcc-manager

# 2. 환경 설정
cp .env.example .env
# .env 에서 아래 "꼭 채울 값" 을 넣는다

# (선택) .env 점검 — 빠진 키와, 서버가 켜질 때 보는 비밀 값(JWT_SECRET · 암호화 키)의 형식을 본다
pnpm run env:doctor

# 3. 실행
docker compose up -d

# 4. 접속 확인
curl http://localhost:8136/api/auth/status
```

**꼭 채울 값** — 맞지 않으면 서버가 켜지지 않고, 로그에 까닭과 고치는 법이 나옵니다.
- `JWT_SECRET`: 32자 이상. 예시 파일에 적힌 값 그대로면 안 됩니다
- `BACKUP_ENCRYPTION_KEY`: 64자리 hex (`openssl rand -hex 32`). DB 에 저장하는 외부 서비스의 API 키와 백업 안의 API 키를 암호화하는 키라서, 잃어버리면 암호화된 값을 되살릴 수 없습니다. 따로 보관해 두세요 (API 키를 다른 키로 나누려면 `CONFIG_ENCRYPTION_KEY` — [환경 설정](./docs/CONFIGURATION.md))

두 값은 `node scripts/env-doctor.js --fix --generate-secrets` 로 만들어 넣을 수도 있습니다 (비어 있거나 예시 값 그대로인 이 두 값만 새로 만들고, 직접 넣은 값은 건드리지 않습니다).

### 접속 주소 (기본 포트)
- **웹 화면**: http://localhost:8136
- **백엔드 API**: http://localhost:3136/api
- **MCP 서버**: http://localhost:4136
- **관리자**: `.env` 의 `ADMIN_EMAILS` 에 적은 주소로 가입한 뒤 메일 소유를 확인하면 관리자가 됩니다 — [첫 관리자 만들기](./docs/INSTALLATION.md#첫-관리자-만들기)

> 포트는 `.env` 의 `FRONTEND_PORT` · `BACKEND_PORT` · `MCP_PORT` 로 바꿀 수 있습니다.
> 다른 기기에서 열 주소를 쓴다면 `FRONTEND_URL` 에 사용자가 실제로 여는 주소를 적어 주세요. 이 값이 https 로 시작하면 로그인 쿠키가 https 로만 실려서, 같은 서버를 http 주소로 열면 로그인되지 않습니다.

### 프로덕션 배포
프로덕션은 전용 구성으로 띄웁니다 — `docker-compose.prod.yml` + `.env.production` + `scripts/deploy-prod.sh`. 자세한 내용은 [배포 가이드](./docs/DEPLOYMENT.md) 를 보세요.

## 기술 스택

<table>
<tr>
<td><strong>Frontend</strong></td>
<td><strong>Backend</strong></td>
<td><strong>Infrastructure</strong></td>
</tr>
<tr>
<td>
• React 18 + Vite<br>
• Material UI<br>
• TanStack Query v5<br>
• React Router<br>
• React Hook Form
</td>
<td>
• Node.js 22 + Express<br>
• MongoDB + Mongoose<br>
• Redis + Bull (대기열)<br>
• 쿠키 로그인 · API 키<br>
• MCP 서버 (stdio · Streamable HTTP)
</td>
<td>
• Docker Compose<br>
• Nginx<br>
• ComfyUI<br>
• OpenAI · OpenAI 호환 API · Gemini
</td>
</tr>
</table>

## 시스템 구성

```mermaid
graph TB
    subgraph "Frontend (React + Vite)"
        A[채팅]
        B[작업판 · 생성]
        C[프로젝트 · 파이프라인 · 작업 절차]
        D[관리자 화면]
    end

    subgraph "Backend (Node.js)"
        E[Express API]
        F[인증 · 그룹 권한]
        G[생성 대기열 · 파이프라인 실행]
        H[파일 · 서명 주소]
    end

    subgraph "MCP Server"
        I[stdio / Streamable HTTP]
    end

    subgraph "Data Store"
        J[(MongoDB)]
        K[(Redis)]
    end

    subgraph "External Services"
        L[ComfyUI]
        M[OpenAI · OpenAI 호환 API]
        N[Gemini API]
        O[Civitai API]
    end

    A --> E
    B --> E
    C --> E
    D --> E

    E --> J
    E --> L
    E --> M
    E --> N
    E --> O
    G --> K

    I -->|Backend API| E
```

## 사용자 역할

| 역할 | 할 수 있는 일 |
|------|------|
| **일반 사용자** | • 채팅으로 이미지 · 영상 만들기, 작업판으로 이미지 · 영상 · 오디오 · 글 생성<br>• 작업 절차 · 프로젝트 · 세계관 문서 · 파이프라인<br>• 내 콘텐츠 · 작업 히스토리 보기 · 내려받기 · 지우기<br>• 태그, 즐겨찾기, 프롬프트 데이터<br>• 쓸 수 있는 작업판에서 LoRA 보기<br>• API 키 발급 (프로그램 · MCP 용), 개인 설정 |
| **관리자** | • **일반 사용자의 모든 기능**<br>• 작업판 만들기 · 고치기 · 끄기 · 지우기 · 내보내기 · 가져오기, 작업 절차 만들기 · 고치기 · 지우기<br>• 서버 관리 (ComfyUI · OpenAI · OpenAI 호환 · Gemini), 모델 · LoRA 동기화<br>• 사용자 승인 · 관리, 그룹 관리, 프롬프트 가이드<br>• 백업 · 복원, 데이터 정합성 점검, 시스템 통계 |

## 업데이트 내역

- 현재 메이저 버전: **v5** — [업데이트 내역(v5)](./docs/updatelogs/v5.md)
- 지난 내역: [v4](./docs/updatelogs/v4.md) · [v3](./docs/updatelogs/v3.md) · [v2](./docs/updatelogs/v2.md) · [v1](./docs/updatelogs/v1.md)
- 버전별 자세한 개발 내역은 GitHub issues 에서 `v{버전}` 라벨로 찾을 수 있습니다

**v4 에서 v5 로 올리는 분은** v5.0.0 의 "운영자 안내"를 먼저 읽어 주세요. 켜기 전에 확인할 `.env` 값과, API · MCP 로 쓰는 프로그램에서 달라지는 것이 적혀 있습니다. 올린 뒤 할 일은 [v5 보안 업데이트](#v4-이하에서-올리는-분이-할-일) 에, Google 로 가입한 계정이 있는 설치본이 할 일은 [Google 로 가입한 계정과 백업 복원](#google-로-가입한-계정과-백업-복원) 에 있습니다.

## 문서

### 시작하기
- **[설치 가이드](./docs/INSTALLATION.md)** — 설치와 첫 관리자 만들기
- **[환경 설정](./docs/CONFIGURATION.md)** — 환경 변수와 옵션
- **[사용자 가이드](./docs/USER_GUIDE.md)** — 화면별 사용법
- **[배포용 작업판](./workboards/README.md)** — 가져와서 바로 쓰는 작업판과 필요한 모델

### 개발
- **[개발 가이드](./docs/DEVELOPMENT.md)** — 개발 환경과 구조
- **[테스트](./docs/TESTING.md)** — 단위 테스트 · E2E · 모바일 레이아웃 검사
- **[API 문서](./docs/API.md)** — REST API
- **[ComfyUI 워크플로](./docs/COMFYUI_WORKFLOW.md)** · **[워크플로 작성 가이드](./docs/COMFYUI_WORKFLOW_AUTHORING.md)**
- **[LLM 추가 파라미터](./docs/LLM_EXTRA_PARAMS.md)** — 작업판별 LLM 옵션
- **[MCP 서버 가이드](./docs/MCP_SERVER.md)** · **[MCP 도구 명세](./docs/MCP_SERVER_API.md)**
- **[AI 에이전트의 서버 · 작업판 등록](./docs/AGENT_WORKBOARD_SETUP.md)** — AI 가 이 저장소를 읽고 서버 등록 · 모델 동기화 · 작업판 준비를 하는 절차

### 배포 · 운영
- **[배포 가이드](./docs/DEPLOYMENT.md)** — 환경별 배포 방법
- **[백업 · 복원](./docs/BACKUP_RESTORE.md)**
- **[보안 가이드](./docs/SECURITY.md)** — 보안 설정과 권장 사항
- **[유지보수 가이드](./docs/MAINTENANCE.md)** · **[문제 해결](./docs/TROUBLESHOOTING.md)**

전체 문서 목록은 [docs/README.md](./docs/README.md) 에 있습니다.

## 주요 환경 변수

백엔드 · 웹 화면의 환경 변수는 [`.env.example`](./.env.example) 과 [환경 설정](./docs/CONFIGURATION.md) 에, MCP 서버의 환경 변수는 [MCP 서버 가이드](./docs/MCP_SERVER.md) 에 있습니다. 자주 만지는 값만 적습니다.

```bash
# 보안 (필수) — 32자 이상. 비어 있거나 예시 값 그대로면 서버가 켜지지 않는다
JWT_SECRET=
# 필수 — 64자리 hex (openssl rand -hex 32). 외부 서비스의 API 키(DB · 백업 안)를 암호화한다
BACKUP_ENCRYPTION_KEY=
# 선택 — API 키 암호화를 다른 키로 나눌 때만 (64자리 hex). 비우면 BACKUP_ENCRYPTION_KEY 를 쓴다
CONFIG_ENCRYPTION_KEY=

# 관리자로 지정할 메일 주소 (쉼표로 구분). 목록에 없는 계정의 관리자 권한은 서버를 켤 때 꺼진다
ADMIN_EMAILS=
# 사용자가 실제로 여는 주소
FRONTEND_URL=http://localhost:8136

# 파일 업로드 상한 (기본 30MB)
MAX_FILE_SIZE=31457280

# SMTP (비밀번호 재설정 메일, 선택)
SMTP_HOST=
SMTP_USER=
SMTP_PASSWORD=

# MCP 서버 (선택)
MCP_PORT=4136
```

> `.env` 가 지금 버전과 맞는지는 `pnpm run env:doctor` 로 점검합니다. `node scripts/env-doctor.js --fix` 는 빠진 키를 더하고, `--fix --generate-secrets` 는 그와 함께 비어 있거나 예시 값 그대로인 `JWT_SECRET` · `BACKUP_ENCRYPTION_KEY` 를 새로 만듭니다.

## 빠른 문제 해결

```bash
# 로그 확인
docker compose logs -f backend

# 다시 빌드해서 띄우기 (개발 구성)
docker compose down && docker compose up --build -d

# ComfyUI 연결 확인
curl http://your-comfyui-server:8188/system_stats
```

자세한 내용은 [문제 해결 가이드](./docs/TROUBLESHOOTING.md) 를 보세요.

## 라이선스

이 프로젝트는 [MIT 라이선스](./LICENSE)를 따릅니다.

함께 쓰는 오픈소스 라이브러리 목록은 [THIRD_PARTY_LICENSES.md](./docs/THIRD_PARTY_LICENSES.md) 에 있습니다. 라이선스 원문(고지)은 빌드할 때 자동으로 만들어집니다.
- 웹 화면: 설정 → 정보 → 오픈소스 라이선스 (`/third-party-licenses.txt`)
- 백엔드 · MCP 서버: 각 컨테이너의 `/app/THIRD_PARTY_LICENSES.txt`

설치한 서비스를 다른 사람에게 제공한다면 이 고지가 함께 나가도록 두세요.
