# VCC Manager - Claude Code 작업 지침

이 문서는 Claude Code가 대화 시작 시 자동으로 로드하여 프로젝트 컨텍스트를 파악할 수 있도록 작성되었습니다.

---

## 프로젝트 개요

VCC Manager는 ComfyUI 워크플로우 기반 이미지/비디오 생성 관리 시스템입니다.

- **Frontend**: React 18 + Material-UI + React Query
- **Backend**: Node.js + Express + MongoDB + Redis (Bull Queue)
- **MCP Server**: MCP SDK 기반 AI 에이전트 연동 (stdio/HTTP 모드)
- **배포**: Docker Compose

---

## 작업 Workflow

작업 요청을 받았을 경우 아래 상황을 확인하여 진행.

**개발 작업 시:**
1. **모든 변경은 GitHub issue 부터 생성** — 사소한 오타 / hotfix 도 예외 없음. 작은 변경은 여러 항목을 묶어 하나의 이슈로 통합 가능 (예: \"[v2.x] 미세 UI 정리 묶음\").
2. `dev` 브랜치에서 `feature/{이슈번호}-{설명}` 또는 `fix/{이슈번호}-{설명}` 브랜치 생성 (브랜치 명명 규칙은 `Git 작업 체계` 섹션 참고).
3. 작업 완료 후 PR 생성 → `dev` 브랜치로 머지. PR 제목은 커밋 메시지 스타일 + 이슈 번호 (예: `feat: 기능 설명 (#이슈번호)`), PR 본문에 변경사항 요약 + `closes #이슈번호` 포함.
4. 머지 후 issue 자동 close 가 안 됐다면 `gh issue close <번호>` 로 명시.

**버전 릴리스 시:**
1. **UI 에 영향 있는 변경이 들어간 마이너 이상 릴리스는 UI 풀 테스트 필수** — 알파에서 iOS 시뮬레이터 레이아웃 검사(`e2e/ios-sim/README.md`)를 390·440px 두 폭으로, 로그인 뒤 화면과 `--public` 둘 다 돌리고 결과 요약을 `dev` → `main` PR 에 붙인다. 데스크톱 e2e 는 모바일 깨짐을 못 잡는다 (#1053·#1054)
2. **오픈소스 라이선스 고지 갱신** (#1063) — `pnpm run licenses:update` 로 `docs/THIRD_PARTY_LICENSES.md` 를 다시 만들어 commit. 허용형 목록 밖 라이선스가 새로 들어왔으면 실패하니, 조건을 확인해 `scripts/third-party-license-review.json` 에 판단을 남기고 다시 돌린다. 알파를 `--no-cache` 로 빌드한 뒤 웹 `/third-party-licenses.txt` 와 백엔드·MCP 컨테이너의 `/app/THIRD_PARTY_LICENSES.txt` 가 비어 있지 않은지 확인하고, 구성별 패키지 수·검토 항목을 `dev` → `main` PR 에 붙인다
   - 고지 원문은 빌드할 때 만들어진다 (세 Dockerfile). 저장소의 목록 문서는 사람이 읽는 사본이다
   - **고지는 빌드 도구가 알아서 만들어 주는 것에 기대지 않고 이 단계에서 확인한다.** 예전에는 고지 작성이 절차에 없었고 CRA 가 설정 없이 만들던 `*.js.LICENSE.txt` 에 기대고 있었다. 그래서 #526 Vite 전환 때 빠졌는데 넉 달 동안 아무도 몰랐다 (#1063)
3. **MCP 통합 테스트** (#1178) — 알파 MCP 에 **MCP 용 키(`vccm_`)** 로 `pnpm --dir mcp-server test:integration` 을 `MCP_TEST_RUN_GENERATE=1` 까지 돌리고 결과(통과 수, 고른 판, 기본값·목록 없는 판)를 `dev` → `main` PR 에 붙인다. 실행법은 `mcp-server/README.md` "통합 테스트". 만든 시험 작업은 알파 정리 목록에 넣는다
   - MCP `generate` 가 배포 판에서 첫 호출에 막혀 있었는데 (#1088), 이 테스트가 작업판·생성 도구를 부르지 않았고 릴리스 절차에도 없어서 몇 달 동안 아무도 몰랐다
4. 업데이트 로그 작성 (`docs/updatelogs/v{major}.md`) 및 commit.
5. `dev` → `main` PR 생성 및 머지
6. `main` 브랜치에서 버전 태그 생성
7. GitHub Release 작성 (태그 기준, 본문은 해당 버전의 업데이트 로그 발췌)

**사용자 비가시 변경 시** (CLAUDE.md, `docs/`, `e2e/`, 내부 스크립트, CI 설정 등 배포 산출물에 영향 없는 변경):
1. 일반 개발 작업과 동일하게 issue → feature/fix 브랜치 → PR → `dev` 머지
2. **release tag / GitHub Release 절차 면제** — dev 머지로 종료
3. updatelog 에 기록 안 함 (사용자가 체감 못함)

**사용자 가시 product 변경인데 버전 릴리스 사이클이 아닌 경우** (긴급 hotfix, 운영상 즉시 반영 필요 등 예외 케이스):
1. 작업 진행
2. `dev` → `main` PR 생성 및 머지
3. `main` 브랜치에서 버전 태그 생성
4. GitHub Release 작성 (태그 기준, 본문은 해당 버전의 업데이트 로그 발췌)

### 주의사항
1. feature 및 fix 브랜치는 절대 직접 main 으로 PR 하지 말 것. 반드시 dev 에 PR 진행.
2. 신규 버전 작성 시에는, 반드시 dev -> main 으로 PR 진행해야 함.
3. 신규 버전 작성 시 반영되지 않은 feature 및 fix 브랜치 바로 삭제하지 말 것. 새 버전에 다른 기능들 개발이 완료되지 않았을 수 있기 때문.
4. 현재 작업과 관련이 없는 신규 작업이 요청되었을 때, 기존에 반영되지 않은 변경사항이 있었다면, 기존 작업과 신규 작업이 다른 지 판단하고, commit이 이루어지지 않았다면 commit 을 우선 진행할 것.


## Git 작업 체계

### 브랜치 전략

```
main                    # 프로덕션 브랜치 (버전 태그 생성)
  └── dev               # 개발 브랜치 (상시 유지)
       └── feature/*    # 기능 개발 브랜치
```

### 브랜치 명명 규칙
- **개발 브랜치**: `dev` (상시 유지, main에서 분기)
- **기능 브랜치**: `feature/{이슈번호}-{간략설명}` (예: `feature/38-user-settings`)
- **버그 수정**: `fix/{이슈번호}-{간략설명}` (예: `fix/42-download-error`)

### 커밋 메시지 컨벤션

```
<type>: <subject>

<body>

Co-Authored-By: Claude Opus 4.7 <noreply@anthropic.com>
```

**Type 종류:**
- `feat`: 새로운 기능
- `fix`: 버그 수정
- `refactor`: 리팩토링
- `docs`: 문서 변경
- `style`: 코드 스타일 변경 (기능 변화 없음)
- `chore`: 빌드, 설정 변경

---

## GitHub Issue 참조 / 보강

> 절차 전반은 상단의 **작업 Workflow** 참고. 이 섹션은 issue 참조 문법 + 보강 정책만 다룸.

### Issue 참조 방식
```bash
# 커밋 메시지에서 이슈 참조
git commit -m "feat: add user settings (#38)"

# PR 본문에서 자동 close
closes #38
fixes #38
```

### Issue 보강 정책
- 작업 중 issue 본문에 설명이 부족했거나 잘못 적혀 있어 **보강 / 수정된 항목** 은 해당 issue 에 comment 로 남길 것 — 미래의 reader (또는 동일 영역 재방문 시) 가 PR 만으로는 잡기 어려운 맥락을 보존.
- PR 머지 시 자동 close 가 일어나지 않으면 (dev 머지 등) `gh issue close <번호>` 로 명시 close.

---

## 개발 환경

### 테스트 방법
**반드시 Docker Compose를 통해 테스트** (로컬 node 실행 금지)

```bash
# 서비스 재시작
docker-compose down && docker-compose up --build -d

# 로그 확인
docker-compose logs -f backend
```

### 테스트 페이즈 — vcc-manager 는 **배포 제품**이다

공개 저장소로 배포되고 외부 설치자가 매뉴얼을 보고 쓴다. 그래서 개발 중 테스트 / QA / 실사용(리그레션 포함)이
**모두 갈라지고**, 우리 내부 사용이 곧 설치자 경로의 테스트다. 페이즈의 정의와 인하우스 서비스와의 차이는
전역 규칙 `test-phases` 에 있다 — 여기는 이 저장소에서의 구체만 적는다.

| 페이즈 | 어디서 | 어떻게 | 계정·키 |
|---|---|---|---|
| **개발 중** | jest·vitest, 알파 스택(`localhost:3136`) | API 직접 호출, 컨테이너 재시작, DB 조회 — 개발 편의 전부 허용 | **일회용**(예: `…@example.com`, 끝나면 삭제). 가입 제한은 IP 당 1시간 3회·메모리 저장 → 막히면 백엔드 재시작 |
| **QA** | 알파 (dev 반영 후, 릴리스 전) | **웹 UI·문서에 적힌 경로 그대로.** `docs/TEST_CHECKLIST.md`, e2e. 문서대로 안 되면 문서나 구현의 결함 → 이슈 | 문서대로 발급한 계정·키 |
| **실사용·리그레션** | 알파(dev 직결)·프로덕션(main) | 각 세션의 **상시 MCP 연결**과 작업판 동기화. 알파 반영 직후·프로덕션 배포 직후에 확인 | `secrets.env` 상시 키 + headersHelper (매뉴얼에 있는 구성만) |

- **MCP 도구(`mcp-server/src/tools/*`)를 고친 PR 은 머지 전에 알파에서 실호출로 확인하고 결과를 PR 본문에 적는다** (#1178). 그 브랜치로 일회용 MCP 컨테이너를 띄워 알파 백엔드에 붙이고 통합 테스트를 돌린다. 단위 테스트만으로는 부족하다 — #1088 은 단위 테스트가 다 통과한 상태에서 알파 실호출로 남은 결함이 드러났다
- **MCP 도구는 실사용 경로다.** 개발 테스트에 쓰지 않는다. user 스코프는 프로덕션을 가리키고, 이 저장소 세션은
  local 스코프로 알파 MCP 에 붙어 있다 — 쓰기 전에 어느 인스턴스인지 확인한다
- **실사용 키를 바꾸면 MCP 를 재연결하고 실제 호출로 확인한다.** MCP 서버는 세션을 연 키를 세션 내내 쓰고,
  폐기되면 도구 응답 안에 401 을 담아 돌려줘서 클라이언트 자동 재시도가 걸리지 않는다
- **프로덕션에 테스트 데이터를 만들지 않는다.** 프로덕션은 배포 후 리그레션 확인(읽기·정상 사용)만
- **프로덕션의 배포와 작업판 갱신은 프로덕션 세션 전담이다** (#1234). 이 저장소의 개발 세션은 릴리스(dev→main·태그·Release)까지 하고, union-chat 으로 "vX.Y.Z 배포하고 작업판 갱신해 달라"고 요청한다. 관리자 키가 이 머신에 있어도 프로덕션에 sync `--apply`·판 import 를 직접 하지 않는다. 조회와 dry-run 확인은 된다. 절차는 공용 위키 `wiki/infra/vcc-manager-prod-deploy` 와 `vcc-workboard-sync` 스킬
- 2026-10-03 에 셋 다 어겼다: MCP 로 개발 테스트를 해 프로덕션에 이미지 2장, 알파 키 교체 후 재연결 안 해 MCP 401,
  거꾸로 개발 테스트(가입 제한)에 "우회 금지"를 적용해 멈춤

### 패키지 매니저는 pnpm 전용

**npm 을 쓰지 않는다.** 루트 · `frontend/` · `mcp-server/` 모두 `pnpm-lock.yaml` 이며
Dockerfile 3종도 `pnpm install --frozen-lockfile` 이다.

```bash
pnpm install                 # npm install (X)
pnpm add -D <pkg>            # npm install -D (X)
pnpm --dir frontend test     # 하위 프로젝트
```

**이유는 공급망 공격 대비다.** npm 의 기본 hoisting 은 선언하지 않은 패키지까지 require 가능한
상태를 만들어, 침해된 전이 의존성이 코드에 닿을 표면을 넓힌다. pnpm 의 격리된 node_modules 는
그 표면을 줄인다. 완전한 방어는 아니지만 최소한의 방책이다.

- 설치는 `--frozen-lockfile` 로 — 락파일과 다르면 조용히 해결하지 말고 실패해야 한다
- 의존성 추가 시 락파일 변경분을 PR 에서 확인할 것 (추가된 전이 의존성이 눈에 보이도록)
- 운영 의존성을 추가하면 같은 PR 에서 `pnpm run licenses:update` 로 라이선스 목록을 갱신한다 — 안 하면 `thirdPartyNotices.test.js` 가 실패한다. 허용형 밖 라이선스면 그때 검토한다 (#1063)
- **npm 으로 패키지를 추가하면 실패한다** — pnpm 프로젝트에서 `npm install` 은
  `Cannot read properties of null` 로 죽는다. 에러 메시지가 원인을 안 알려주니 주의

### 프론트엔드 단위 테스트 (vitest, #808)

그동안 프론트엔드에 테스트 러너가 없어 UI 로직을 가드할 방법이 없었다 (`sanitizeHtml.test.js` 는
실행되지 않는 고아 파일이었다). 작업 히스토리 이원화 정리(#794)처럼 회귀 위험이 큰 리팩터의
전제 조건이라 연결했다.

```bash
pnpm run test:frontend     # 프론트만
pnpm run test:all          # 백엔드(jest) + 프론트(vitest)
pnpm --dir frontend test:watch
```

- 설정은 `frontend/vite.config.js` 의 `test` 블록 — 빌드와 같은 esbuild loader 를 쓰므로
  `.js` 안의 JSX 도 그대로 처리된다
- `frontend/src/setupTests.js` 에서 jest-dom matcher 등록 + 테스트 간 DOM cleanup
- **프론트엔드는 pnpm 프로젝트다** (`pnpm-lock.yaml`). npm 으로 패키지를 추가하면 실패한다

**무엇을 테스트하나** — 렌더링 스냅샷이 아니라 **계약과 판정 로직**을 고정한다.
`utils/continueJob` 처럼 여러 화면이 공유하는 순수 모듈이 우선순위다. 실제로 그 계약이
두 번 깨졌다 (#762 → #792).

### E2E 테스트 (Playwright, #359)
critical user journey 자동 회귀 검증. `e2e/` 디렉토리 + `playwright.config.js` 참고.

```bash
# 첫 실행 — Playwright 브라우저 다운로드
pnpm exec playwright install chromium

# 승인 · 관리자가 필요한 테스트는 가입한 테스트 계정(@example.com)을 백엔드 컨테이너에서
# `node src/scripts/grantTestAdmin.js` 로 관리자로 만든다 (e2e/helpers/auth.js 가 한다, #1413).
# 가입 요청으로 관리자를 만드는 길은 없다 — 그런 분기를 다시 넣지 않는다.

# 헤드리스 실행 (docker-compose 가 떠 있어야 함)
pnpm run test:e2e

# UI 모드 / 헤드 모드
pnpm run test:e2e:ui
pnpm run test:e2e:headed
```

**유지보수 정책** — UI 변경 시 함께 갱신:
- 셀렉터 / 네비게이션 흐름 / 라벨 텍스트 등이 바뀌면 관련 e2e spec 도 동시 수정. 별도 후속 작업으로 미루지 말 것.
- 핵심 user journey 추가 (예: 신규 페이지, 새 인증 흐름) 시 smoke 1개 이상 추가 권장.
- PR 머지 전 로컬에서 `pnpm run test:e2e` 통과 확인.
- 테스트가 깨졌을 때 \"테스트가 잘못됨\" 으로 무조건 spec 만 고치지 말 것 — UI 실제 동작 검증 후 spec / 실 동작 어느 쪽이 맞는지 결정.

### iOS 시뮬레이터 레이아웃 검사 (#1057)
실제 iOS Safari(WebKit)에서 `App.js` 의 모든 화면을 열어 가로 넘침·제목 줄 수를 재고 스크린샷을 남긴다 (`pnpm run test:ios-sim`). 절차·판정·종료 코드는 `e2e/ios-sim/README.md`.
- **로그인 방식이 곧 페이즈다.** 시뮬레이터에서 직접 로그인하면 QA, 개발용 쿠키(`e2e/ios-sim/dev-login-cookie.js`, localhost 전용)를 심으면 개발 중 테스트다
- `App.js` 에 `:param` 화면을 추가하면 `layout-check.js` 의 `PARAM_SAMPLES` 에 견본 규칙도 넣는다 — 안 넣으면 "측정 못 함"(종료 코드 2)으로 드러난다

### 환경 변수 파일
- `.env` - 로컬 개발용
- `.env.production` - 프로덕션용
- `frontend/.env` - 프론트엔드 빌드용

### 배포 스크립트
```bash
# 프로덕션 배포
./scripts/deploy-prod.sh

# 프로덕션 중지
./scripts/stop-prod.sh
```

### 작업 시 유의사항
- port, secret, token 및 환경 변수를 가정하기 전, 반드시 샘플인 .env.example과 실 적용 환경변수인 .env 에 정의된 기존 값을 우선 확인할 것.
- 포트 및 자격 증명을 하드 코딩하지 말 것.
- **운영 주소를 저장소와 GitHub 에 적지 않는다** (#1312). 이 저장소는 공개다. 코드·문서·테스트·커밋 메시지·이슈·PR·댓글·릴리스 노트에 우리 알파·프로덕션의 도메인 이름, IP 주소, 호스트 이름, 머신 이름, 로컬 경로를 쓰지 않는다. 어디서 시험했는지는 "알파", "프로덕션", `localhost:3136` 으로 충분하다. 예시 주소가 필요하면 `example.com` 을 쓴다.
- **테스트·예시에 쓰는 모델 이름은 아래 순서로 고르고, 사용자 승인을 받은 뒤에 넣는다** (#1312).
  1. 그 테스트가 다루는 작업판 종류의 **기본 모델**을 먼저 쓴다 — Anima 판이면 Anima 기본 모델, Krea2 판이면 Krea2 기본 모델. 기본 모델은 `workboards/comfyui/` 판 파일의 베이스 모델 기본값이다
  2. 그런 기본 모델이 없으면, 남은 모델 중 **이름에 성인 요소가 없는 것**을 고른다. 서버 모델 목록이나 커뮤니티 사이트에서 눈에 띄는 이름을 그대로 가져오지 않는다 — 성인용 모델 이름이 테스트 파일에 들어간 적이 있다
  3. 어느 쪽이든 **쓰려는 이름 목록을 사용자에게 보여 주고 승인받은 뒤** 커밋한다. 2번 판단은 틀릴 수 있어서 자동 검사로 대신하지 못한다
- .env.example 이 변경되었다면 프로덕션 환경인 .env.production.example 도 같이 고려할 것.
- 환경 변수가 추가/변경/삭제되면 아래 파일들도 함께 반영할 것:
  - `docker-compose.yml` (개발용)
  - `docker-compose.prod.yml` (프로덕션용)
  - `scripts/deploy-prod.sh` (배포 스크립트 — 환경변수 참조 및 안내 메시지)
  - `scripts/stop-prod.sh` (중지 스크립트)

---

## 주요 디렉토리 구조

```
/
├── src/                    # 백엔드 소스
│   ├── server.js           # Express 엔트리포인트
│   ├── config/             # DB / passport 등 부트스트랩 설정
│   ├── models/             # MongoDB 모델
│   ├── routes/             # API 라우트
│   ├── services/           # 비즈니스 로직 (provider 별 service 포함)
│   ├── middleware/         # Express 미들웨어
│   ├── migrations/         # MongoDB 일회성 마이그레이션 스크립트
│   ├── tests/              # Jest 단위 테스트
│   └── utils/              # 유틸리티 (signedUrl 등)
├── frontend/src/           # 프론트엔드 소스
│   ├── components/         # React 컴포넌트
│   │   ├── common/         # 공통 컴포넌트
│   │   └── admin/          # 관리자 컴포넌트
│   ├── pages/              # 페이지 컴포넌트
│   │   └── admin/          # 관리자 전용 페이지
│   ├── contexts/           # React Context (AuthContext 등)
│   ├── templates/          # 작업판 템플릿 JSON + capability matrix
│   ├── services/           # API 서비스
│   ├── config/             # 프론트엔드 설정 (버전 등)
│   └── utils/              # 유틸리티
├── mcp-server/             # MCP 서버
│   └── src/
│       ├── server.js       # McpServer 팩토리
│       ├── httpTransport.js # Streamable HTTP 진입점
│       ├── tools/          # MCP 도구 정의 (workboards, jobs, media)
│       └── utils/          # API 클라이언트
├── claude/
│   └── skills/             # Claude Code skill 파일
│       └── vcc-manager/    # /vcc-manager 슬래시 커맨드
├── docs/                   # 프로젝트 문서
└── uploads/                # 업로드 파일 저장소
```

---

## 코딩 컨벤션

### 백엔드 (Node.js)
- Express 라우터 패턴 사용
- 에러는 `errorHandler` 미들웨어로 전달
- 모든 API 응답은 `{ success, data/error, message }` 형식
- **로그 글에 끼워 넣는 값은 정해 둔 함수를 거친다** (#1410). `console.*` 에는 글 하나만 넘기고, 템플릿의 `${…}` 자리는 전부 `src/utils/logError.js` 의 함수 호출이다: 값 하나는 `val(값)`, 오류 한 줄은 `errorMessage(err)`, 값 여럿은 `logFields({ 이름: 값 })`, 이름 목록은 `logKeys(객체)`. 오류와 호출 위치까지 남길 때는 `logError(글, err)` / `logWarn`. 오류 객체 · 요청 본문 · 외부 응답을 직접 넘기거나 `JSON.stringify` 로 글로 바꾸지 않는다. 규칙은 `scripts/log-call-rule.js`, `logCallShape.test.js` 가 소스를 읽어 막는다 — 어긋난 줄을 알려 주니 그 줄만 고친다. MCP 서버의 `mcp-server/src/utils/logError.js` 는 생성된 사본이다 (백엔드 파일을 고친 뒤 `node scripts/sync-log-error-mirror.js`). 오류 문구에 밖에서 온 글을 넣지 않는 것은 이 규칙이 막지 못한다 — 오류를 만드는 자리에서 지킨다

### 프론트엔드 (React)
- 함수형 컴포넌트 + Hooks 사용
- React Query로 서버 상태 관리
- Material-UI 컴포넌트 사용
- `useForm` (react-hook-form)으로 폼 관리

### UI 스타일 규칙 (#543, #554 — 디자인 v2)
- **색·간격·폰트는 반드시 theme 토큰 경유** (`frontend/src/theme.js`). **새 hex 리터럴 추가 금지** — 필요한 색이 토큰에 없으면 theme/공용 모듈에 토큰을 추가한 뒤 사용. (예외: `templates/capabilities.js` 의 서버 브랜드 컬러)
- 공용 모듈 사용 (사본 생성 금지): 모노스페이스 `import { MONO } from '../theme'`, 브랜드 그라데이션 `utils/brandGradients`, 상대시각 `utils/relativeTime`, 확인 다이얼로그 `components/common/ConfirmDialog` (`window.confirm` 금지)
- spacing 단위는 4px (`theme.spacing(1)` = 4px) — 디자인 mockup 의 px 값은 **px/4 로 환산** (8px 관성 주의)
- **폰트 규칙의 범위** (#730): 본문 텍스트는 `variant` 또는 타입 스케일 값(24/18/15/14/13.5/12.5/11.5/11)만 쓴다. **아이콘 크기 지정용 `fontSize` 는 예외** — MUI 는 SVG 아이콘 크기를 `fontSize` 로 주므로 타이포와 무관하다. `rem` 문자열은 쓰지 않는다 (v2 는 px 기준)
- **텍스트는 라이트·다크 양쪽에서 WCAG AA 충족** (본문 4.5:1). 토큰을 바꾸면 **두 모드 모두** 측정할 것 (#727)
- 틴트(`.light`) 위에 의미색 글씨를 얹을 때는 `toneText(theme, key)` 사용 — 라이트는 `.dark`, 다크는 `.main`
- **디자인 결정이 기준 문서와 달라지면**, 그 PR 에서 `docs/design-v2/TOKENS.md` (토큰) 또는 `docs/design-v2/FEATURE-INVENTORY.md` (기능 범위) 를 함께 갱신할 것 (코드↔문서 동기화 유지의 핵심)

**디자인 기준 문서**
- `docs/design-v2/TOKENS.md` — 토큰 스펙 (구현 단일 소스는 `frontend/src/theme.js`, 어긋나면 코드가 정답)
- `docs/design-v2/FEATURE-INVENTORY.md` — 실제 존재하는 기능 목록. **여기 없는 기능은 디자인하지 않는다**
- `frontend/src/components/common/` — 공용 컴포넌트 라이브러리
- ⚠️ `docs/design/design_handoff_vcc_manager/` (v1 핸드오프) 는 **2026-06-12 폐기** (#554) — 앱에 없는 기능이 다수 포함되어 기준 자격 상실. 이력 보존용이며 **새 작업의 기준으로 쓰지 말 것**

### 공통 컴포넌트 활용 (`frontend/src/components/common/`)
- `ImageSelectDialog`: 이미지 선택 다이얼로그
- `ImageViewerDialog`: 이미지 뷰어
- `VideoViewerDialog`: 비디오 뷰어
- `Pagination`: 페이지네이션
- `TagInput`: 태그 입력
- `WorkboardSelectDialog`: 작업판 선택 다이얼로그 (히스토리 → 다른 작업판 이어가기)
- `JobHistoryPanel`: 작업 히스토리 공용 패널
- `MediaGrid`: 이미지/비디오 그리드 뷰
- `ProjectEditDialog`: 프로젝트 편집 다이얼로그
- `ProjectTagChip`: 프로젝트 전용 태그 칩
- `PromptDataFormDialog`: 프롬프트 데이터 입력 폼
- `PromptDataPanel`: 프롬프트 데이터 표시 패널
- `UpdateLogDialog`: 업데이트 로그 뷰어 (대시보드)

---

## 알려진 패턴 및 주의사항

### 1. 모델 스키마 변경
- `GeneratedImage`, `GeneratedVideo`의 `jobId`는 `required: false`
- 히스토리 삭제 시 콘텐츠 보존을 위한 설계

### 2. 작업판 상태
- **활성화**: 일반 사용자에게 표시
- **비활성화**: 관리자만 볼 수 있음 (소프트 삭제)
- **삭제**: DB에서 완전 제거 (복구 불가)

### 3. 사용자 설정
- `preferences.deleteContentWithHistory`: 히스토리 삭제 시 콘텐츠도 삭제
- `preferences.deleteHistoryWithContent`: 콘텐츠 삭제 시 히스토리도 삭제
- `preferences.useRandomSeedOnContinue`: 계속하기 시 랜덤 시드 사용

### 4. 워크플로우 변수 형식
- ComfyUI 플레이스홀더: `{{##변수명##}}`
- 매핑: `workflowMapping` 객체에서 변수명 → 워크플로우 노드 경로 매핑

### 5. Server / Workboard capability 모델 (v1.8.0+)
- Server 는 provider 단위 (`OpenAI` / `OpenAI Compatible` / `Gemini` / `ComfyUI`)
- **serverType 목록·capability·헬스체크 spec 의 단일 source 는 `src/constants/serverTypes.js`** (#745). `frontend/src/templates/capabilities.js` 와 `mcp-server/src/constants/serverTypes.js` 는 **생성된 mirror — 직접 수정 금지**, backend 상수 수정 후 `node scripts/sync-server-type-mirrors.js` 재실행 (어긋나면 `serverTypesMirror.test.js` 실패). 신규 provider 추가 절차는 `docs/DEVELOPMENT.md` "신규 serverType 추가 절차" 참고
- Workboard 는 (server, outputFormat) 조합으로 capability 결정. legacy `apiFormat` 필드는 v2.0 (Phase 6) 에서 완전 제거
- 신규 작업판 템플릿은 `frontend/src/templates/<serverType>-<outputFormat>.json` + `index.js` 로더 + `capabilities.js` (generated capability matrix · 라벨 헬퍼) 로 정의. 한 조합에 여럿이면 배열로 등록(첫 항목이 기본, 만들기 화면이 고르게 함). **배포용 판 파일과 같은 템플릿은 `node scripts/sync-workboard-templates.js` 가 `workboards/` 에서 생성** — 판 파일을 고치면 재실행 (어긋나면 `workboardTemplatesMirror.test.js` 실패, #1142)
- 백엔드 라우팅은 `services/queueService.js` 의 `SERVICE_MAP[(serverType, outputFormat)]` dispatcher 가 단일 진입점
- `routes/jobs.js` prompt-generate 는 `server.serverType` 기반으로 `geminiService.complete` / `openAIChatService.complete` 분기

### 6. 인증 정책 (JWT + API Key)
- 백엔드 인증은 JWT 전용. 세션 미들웨어 (`express-session`, `passport.session`) 는 v1.4.10 에서 제거
- 외부 프로그램은 백엔드 REST 에 **`X-API-Key` 헤더로만** API 키를 보낸다 (사용자 프로필 > 보안 설정에서 발급, 사용자당 최대 10개). 백엔드는 `Authorization` 헤더를 받지 않는다 (401). `Bearer <api_key>` 는 **MCP 서버**가 클라이언트에게서 키를 받는 규약이다
- **어떤 키로도 안 되는 작업**은 `requireNonApiKeyAuth` 로 로그인 세션에서만 되게 한다 (#994, #1061): 키 관리, 계정 삭제, 사용자 삭제, 백업 복원·반출(서명 URL·다운로드)·삭제, 무결성 정리. 키를 재발급해도 되돌릴 수 없거나 API 로 제공할 이유가 없는 일이다
- **관리자 계정의 범용 키로는 구성물 삭제와 백업 실행이 된다** (#1061) — 일반 사용자 키는 `requireAdmin`, MCP 키는 허용 목록이 막는다. 키 종류를 따로 두지 않는다 (사용자 결정 10-17: 관리자가 같은 성격의 키를 또 발급하는 건 어색하다)
- 새 파괴적 라우트를 만들면 둘 중 어디에 속하는지 정해 `src/tests/apiKeyDestructiveGuard.test.js` 의 `LOGIN_ONLY` 또는 `ADMIN_KEY_OPEN` 에 넣는다
- 반대로 **구성 작업(서버 등록·수정, 작업판 등 수정, 동기화)은 키로 연다** (#1017) — AI 가 이 저장소를 읽고 서버·작업판을 스스로 등록하는 게 기본 목적이다. 절차는 `docs/AGENT_WORKBOARD_SETUP.md`. 구성용 라우트를 새로 만들면 같은 테스트의 `MUST_STAY_OPEN` 에 넣는다
- API 키에는 용도가 있다 (#995): `api`(범용, `vcc_`) / `mcp`(MCP 전용, `vccm_`). MCP 키는 `src/constants/apiKeyScopes.js` 의 허용 목록만 통과 (`enforceApiKeyScope`, 전역 인증 직후). **MCP 도구가 새 백엔드 경로를 쓰면 허용 목록에도 넣는다** — `apiKeyScope.test.js` 가 도구 소스와 목록을 양방향으로 대조해 어긋나면 실패한다. 화면 문구는 `frontend/src/utils/apiKeyScope.js`(용도 값은 같은 테스트가 대조)
- **브라우저 로그인은 서버가 심는 쿠키로 한다** (#1417) — 로그인 토큰을 응답 본문 · 주소로 내보내지 않고, 백엔드는 `Authorization` 헤더를 받지 않는다. 화면의 스크립트는 토큰을 읽지도 싣지도 않고, 로그인 여부는 `GET /api/auth/me` 로 안다. 키 없이 온 요청은(읽기 · 쓰기 모두) 화면이 붙이는 `X-VCC-Request: 1` 헤더가 있어야 받고, 쿠키로 온 쓰기 요청은 화면이 아는 로그인의 번호 `X-VCC-Session` 이 지금 쿠키의 로그인과 같아야 받는다(다르면 409). **화면에서 `fetch` 를 직접 쓸 때는 `services/api.js` 의 `browserHeaders()` 를 싣는다** — 안 실으면 403 · 409 다. 상태를 바꾸는 일을 GET 으로 만들지 않는다. 요청 판정은 `src/middleware/apiAuth.js`, 쿠키는 `src/middleware/sessionCookie.js` · `src/utils/browserCookie.js`, 검사는 `src/tests/sessionCookie.test.js`
- Google 로그인의 시작 · 돌아옴 묶음은 `src/middleware/oauthState.js` 한 곳 (#1415). 돌아온 응답이 바로 로그인 쿠키를 심는다

### 7. Signed URL 정책
- `/uploads/*` 직접 접근 차단. 미디어는 `/api/files/*` 라우트의 HMAC-SHA256 서명 + 만료시간 검증 후 서빙
- API 응답 시 모든 `/uploads/...` URL 은 자동으로 signed URL 로 변환되며 DB 에는 원본 경로 유지
- 서브디렉토리 allowlist (`/generated/`, `/reference/`, `/videos/`) 적용. null byte / `..` 차단
- 만료 라운딩 간격: `SIGNED_URL_ROUND_SECONDS` (기본 1440초) — 동일 구간 내 동일 URL 보장으로 video 깜박임 방지

### 8. MCP 서버 인증 / 멀티유저
- MCP 서버는 stdio + Streamable HTTP 양 모드 지원. HTTP 모드에서는 클라이언트가 자신의 VCC API Key 를 Bearer 토큰으로 전달 (멀티유저 독립 세션)
- HTTP 모드의 signed URL 반환 시 `VCC_BASE_URL_FOR_MCP` 환경변수가 기준 URL. 미설정 시 base64 fallback (`mcp-remote` 의 1MB 응답 제한 회피용)

### 9. 첨부 참조 (#959 · #1422)
- 작업에 첨부한 이미지 · 영상 · 오디오는 미디어 id 로 들어오고, 워커가 그 id 로 파일을 읽어 ComfyUI · 모델 서버로 보낸다
- 규칙은 `src/services/attachmentOwnership.js` 한 곳에 있다. **기대는 것은 하나다 — 파일을 읽는 자리마다 허용된 소유자 범위로 찾는다 (`loadAttachmentDoc`).** 작업 입력은 대기열(JSON)과 작업 문서(스키마 · BSON)를 지나며 꼴이 달라질 수 있고 그러면 읽히는 자리도 달라질 수 있는데, 어느 값에서 읽히든 그 조회가 범위 밖의 문서를 주지 않는다 (`queueAttachmentOwners.test.js` 의 "값이 어느 길을 지나든")
- 그 위에, 확인한 것과 읽는 것이 어긋나는 일을 줄이는 구조 둘을 둔다 — **조회는 하나, 값은 하나.** `attachmentRefsGuard.test.js` 가 소스를 읽어 이 구조를 확인한다. 깨지면 목록에 한 줄 더하기 전에 이 둘을 지키는지부터 본다
- **작업 입력의 첨부 값에서 id 를 읽는 코드는 그 파일에만 둔다** (`attachmentIdOf` · `attachmentIdsOf` · `referenceImageIdsOf`). 확인하는 쪽 · 사전 검사 · 워커가 각자 꺼내면 확인한 것과 읽는 것이 어긋난다. 다른 파일에 `x.videoId || x.imageId || x` 같은 코드를 쓰면 검사가 깨진다. 받은 값을 정해 둔 꼴(`{ imageId }` · `{ videoId }` · `{ audioId }`)로 **다듬는** 곳은 따로 있다 — 백엔드에는 채팅 도구(`generationParams.js`)와 작업 절차의 실행 입력(`sequenceInputs.js`) 둘, 그리고 MCP 서버의 생성 · 계속하기 도구. 다듬은 값을 생성 작업에 넘길 뿐이고, 작업이 쓰는 id 는 그 값에서 이 파일이 다시 읽는다. 다듬는 곳을 새로 만들면 같은 꼴로 내보낸다
- 범위는 **생성 작업의 첨부**다 — 확인 · 사전 검사 · 참조 기록, 그리고 워커가 파일로 읽어 ComfyUI · 모델 서버에 보내는 것. 글 모델에 이미지를 보내는 길(`loadVisionImages` — 글 작업판의 이미지 칸과 대화 첨부, 채팅의 대화 첨부, 파이프라인 · 작업 절차의 글 단계, 생성 단계의 프롬프트 늘려 쓰기)은 여기 들지 않는다 — 소유자를 받아 따로 찾는 둘째 조회이고, 부르는 곳은 검사에 적혀 있다. 생성 단계의 입력에 적힌 이미지도 프롬프트를 늘려 쓸 때는 그 둘째 조회로 읽힌다
- **조회는 하나다 — 그 범위에서, 입력에 첨부로 적힌 id 의 미디어 문서를 찾는 조회는 `loadAttachmentDoc` 뿐이다.** 확인(`findUnusableAttachments`)은 "그 조회가 문서를 주는가"로 판정하고, 첨부의 내용을 보는 사전 검사(`videoAudioGuard` · `imageOrientationGuard`)와 워커도 그 조회로만 문서를 받는다. **쓰는 것도 같다**: 참조 이미지의 "이 작업이 참조함" 기록은 그 조회가 준 문서에만 적고(`recordReferenceImages`), 작업을 지울 때는 이 작업의 기록이 적힌 문서에서만 거둔다(`releaseReferenceImages`). 미디어 모델을 손에 넣는 파일은 검사에 쓰임과 함께 적혀 있다 — 새 파일이 생기면 "입력으로 온 id 로 찾는가"를 보고 적는다
- **값은 하나다 — 생성 요청 안에서.** 생성 요청은 작업 입력을 한 번 만들고(`queued`), 필수 첨부 · 소유 확인 · 사전 검사 · 대기열에 넘기는 값 · 참조 기록이 모두 그 객체를 읽는다. 요청 본문을 따로 읽는 검사를 두지 않는다. **그 뒤는 하나가 아니다**: 워커는 그 값이 대기열의 JSON 을 지난 것을(서버가 `userId` 를 덧붙인다), 재시도는 작업 문서로 저장됐다가 다시 읽힌 것을 읽는다 (계속하기는 저장된 값을 받아 새 요청으로 보내므로 생성 요청의 확인을 처음부터 다시 지난다)
- 작업을 만드는 길은 여럿이지만 모두 `addImageGenerationJob` 을 지난다. 거기서 대기열에 들어갈 입력으로 한 번 더 확인하고, **실제 스키마로 바꿔 본 값(`historyService.storedFormOf`)과 견주어 읽히는 첨부가 다르면 받지 않는다** (`findStoredAttachmentMismatch`) — 스키마가 꼴을 바꾸는 입력(배열이 아닌 참조 이미지, 저장되지 않는 최상위 칸)을 걸러 내는 문이다. 꼴마다 규칙을 따로 두지 않고, 관리자가 넣는 작업에도 같다. 견줄 때는 읽는 쪽(참조 이미지 · 작업판 칸) · 칸 · 종류마다 id 가 순서와 개수까지 같아야 한다 (모음으로 줄여 견주지 않는다). **이 문은 대기열의 JSON 과 다시 읽어 온 문서까지 본뜨지 않는다** — 워커가 받는 값 · 저장된 값이 확인한 값과 같다는 보장이 아니고, 첨부를 읽을지 · 어떻게 쓸지 정하는 다른 값(스위치 칸 등)도 견주지 않는다. 그 값들이 같다는 데 기대는 코드를 쓰지 않는다. 거절은 `AttachmentRefusedError` 다. 워커는 파일을 읽기 직전에 허용된 소유자 범위로 다시 찾는다
- 허용 소유자(`attachmentOwnerIds`)는 서버가 정해 넘긴다: 생성은 요청자 한 사람(관리자가 넣는 작업만 가리지 않는다), 재시도는 누가 누르든 작업 주인 한 사람, 공유 프로젝트의 파이프라인은 실행자 + 프로젝트 주인. **한 요청 안에서 확인 · 사전 검사 · 대기열 · 참조 기록이 같은 값을 받는다.** 새로 작업을 대기열에 넣는 길을 만들면 이 범위를 어떻게 넘길지 정한다
- 필수 첨부 검사는 **대기열에 들어갈 입력**에서, 값이 있는지가 아니라 id 가 나오는지로 본다 (`attachmentIdsOf(...).length`) — 읽는 쪽이 쓰는 그 함수다
- 참조 이미지(`inputData.referenceImages`)는 저장되는 꼴 `{ imageId }` 만 읽는다. 꼴마다 실제 스키마가 어떻게 저장하는지는 `attachmentReferenceCast.test.js` 에 표로 적혀 있다 (Mongoose 를 올려 동작이 달라지면 그 표가 깨진다)
- 응답을 만들 때 **입력에 적힌 첨부 id 로 미디어 문서를 붙이지 않는다** (`populate('inputData.…')`). 입력의 id 는 요청이 적어 보낸 값이다. 결과물(`result*`)은 서버가 적은 것이라 붙인다. populate 경로는 검사가 읽을 수 있게 글로 적는다 (변수로 넘기지 않는다)

### 10. 요청으로 받은 문서 · 태그 식별자 (#1428)
- 요청이 식별자로 고른 것은 **부른 사람이 쓸 수 있는 범위에서만** 풀린다. "프로젝트를 읽을 수 있다"가 "그 프로젝트 주인의 문서 · 태그를 고를 수 있다"가 되지 않게 한다
- **문서** (`src/services/containerDocAccess.js`): 범위는 식별자가 어디서 왔는지가 정한다. 요청이 고른 식별자는 요청한 사람의 문서로 풀고(`loadRequester*`), 정의에 적힌 식별자(파이프라인 단계)는 컨테이너 범위로 푼다(`createProjectDocSource`). 라우트는 컨테이너 범위 함수를 부르지 않는다 — 라우트가 받는 식별자는 요청이 고른 것이다
- **태그** (`src/services/tagAccess.js`): 문서에 다는 태그는 그 **문서 주인**의 태그와, 주인이 읽을 수 있는 프로젝트의 태그뿐이다. **정하는 곳은 그 파일 하나다 — 태그 칸(`tags` · `inputData.tags`)에 쓰는 값은 어디서 온 값이든 그 파일의 함수가 돌려준 값이다.** 요청이 보낸 태그만이 아니다: 프로젝트에서 읽은 태그(새 대화 · 파이프라인의 글 단계 · 기동 때 도는 이관), 가져오기가 이름으로 찾았거나 만든 태그도 같은 곳을 지난다. "서버가 정한 값이라 그대로 쓴다"는 자리를 두지 않고, 프로젝트의 태그를 달 수 있는지 따로 판정하는 함수도 만들지 않는다 — 판정하는 곳이 둘이면 둘이 어긋난다
- 그 밖에 태그 칸 이름이 나오는 자리는 셋뿐이다: 빈 목록으로 만드는 자리(작업판), 대기열 입구에 넘기는 자리(입구가 작업 주인 기준으로 푼다), 문서에 쓰지 않는 자리(조회 조건 · 응답). 태그를 지울 때 문서에서 떼는 것(`$pull`)은 넣는 것이 아니다 — `tagCleanup` 한 곳에서 뗀다
- 입구에 넘기는 쪽은 넘기기만 한다. 파이프라인의 이미지 단계는 단계에 적힌 태그 뒤에 프로젝트의 태그를 붙일 뿐이고, 원소의 꼴 · 겹치는지 · 달 수 있는지는 입구가 본다 (단계에 적힌 태그의 꼴이 틀리면 입구가 받지 않아 그 단계가 실패한다 — 요청의 400 이 아니다). 넘기는 입력은 사전 검사와 입구에만 넘긴다 — 그 입력으로 작업 문서를 바로 만들지 않는다
- 기동 때 도는 이관(`backfillConversationTags`)의 대상은 `projectId` 가 있고 태그 칸이 없거나 빈 목록인 대화다. 쓸 때 찾은 조건을 다시 건다 (그 사이 달라진 대화는 건드리지 않는다). **이 이관은 기동을 멈추지 않는다** — 이관이 하는 일(읽기 · 판정 · 쓰기 · 집계)이 어디서 실패하든 받아서 끝내고, 다음 기동 때 다시 본다. 한 묶음이 실패하면 세고(`failed`) 다음 묶음으로 넘어간다. 그 밖의 실패(대상을 읽지 못한다 · 읽은 값을 다루지 못한다)는 세지 않고 한 줄 남기고 끝낸다. 받지 않는 것은 그 로그를 남기는 호출 자체가 던지는 경우 하나다
- 주인이 요청한 사람이 아닐 수 있는 자리(관리자가 남의 글을 고친다 · 재시도 · 워커 · 기동 때 도는 이관)는 주인의 식별자로 푼다 (`…ForUserId`)
- 목록 안에 식별자 꼴이 아닌 원소가 있으면 400 이다(`TagShapeError`) — 건너뛰지 않는다. 꼴은 맞는데 달 수 없는 식별자는 빼고 개수를 로그에 남긴다. **빈 원소(null)는 없는 것으로 읽는다**: 스키마가 저장할 수 있는 꼴이라, 저장된 목록을 다시 보내는 길(재시도 · 계속하기 · 태그 고치기)이 그것 때문에 막히면 안 된다. 스키마가 저장하는 꼴은 `tagStoredShape.test.js` 에 표로 적혀 있다 (Mongoose 를 올려 동작이 달라지면 그 표가 깨진다)
- 문서의 태그를 고칠 때는 **새로 다는 것만** 확인한다. 이미 달려 있던 태그는 그대로 둘 수 있고 뗄 수 있다
- 받은 값의 꼴을 보는 규칙은 푸는 곳에만 둔다. 업로드 폼은 태그를 쉼표로 이은 글 하나로 보내므로, 받는 자리가 그 글을 목록으로 읽는다 — 쉼표에서 자르고 조각의 앞뒤 공백과 빈 조각을 버린다. **목록으로 온 값은 그대로 넘긴다**: 원소를 다듬지도, 고르지도, 버리지도 않는다 (앞뒤에 공백이 붙은 식별자 · 빈 글이 든 목록은 400 이다)
- 태그 사용 횟수(`Tag.usageCount`)를 바꾸는 코드는 `src/utils/tagUsage.js` 에만 둔다. 올릴 때는 풀려 나온 값만 넘긴다. 태그 모델에 횟수를 고치는 메서드를 두지 않는다
- 프로젝트의 태그 칸(`Project.tagId`)은 서버가 방금 만든 태그로만 채우고, 그 태그는 프로젝트를 만드는 사람의 것으로 만든다 — "읽을 수 있는 프로젝트의 태그"의 전제다. 태그의 주인 · 프로젝트 태그 표시는 만든 뒤에 바꾸지 않는다
- `requestIdsGuard.test.js` 가 소스를 읽어 이 구조를 고정한다: 푸는 함수를 부르는 자리, 풀려 나온 값을 담는 변수가 나오는 자리, 태그 칸 이름이 나오는 자리(쓰는 자리마다 값이 푸는 곳에서 나왔는지), 입구에 넘기는 입력이 가는 자리, 횟수 함수를 부르는 자리, 태그 모델을 들이는 파일, 태그 · 프로젝트 모델로 만들고 고치고 지우는 호출. 깨지면 목록에 한 줄 더하기 전에 **그 값이 푸는 곳에서 나온 값인지**부터 본다 — 아니면 목록이 아니라 코드를 고친다. 태그를 가리키는 칸을 모델에 새로 만들면 `tagStoredShape.test.js` 의 칸 목록이 깨진다
- 그 검사는 코드를 문법 트리로 읽고 **이름을 그대로 적은 코드**를 본다 (`{ tags: 값 }` · `x.tags = 값` · `.set('tags', 값)` · 이름으로 부르는 함수 — 띄어쓰기 · 줄바꿈 · 따옴표 · `?.` 와 무관하다). 자리는 전부 표에 적혀 있고, 같은 줄이 둘이면 둘 다 적는다. 태그 칸에는 계산한 이름(`obj[name] = …`) · 펼쳐 넣는 객체(`{ ...body }`) · 다른 이름에 옮겨 담은 함수나 값(별칭)을 쓰지 않는다 — 그런 꼴은 검사가 조용히 통과한다. 태그 칸이 있는 모델에 저장에 끼어드는 훅을 달지 않는다
- 태그 목록은 통째로 읽고, 풀려 나온 값으로 통째로 바꾼다. 목록 안에 닿는 코드(`x.tags.push(…)` · `x.tags[0] = …` · `x.tags.length`)는 읽는 것까지 그 검사가 막는다 — 고치는 꼴과 읽는 꼴을 이름만으로 가를 수 없어서다. 개수나 원소가 필요하면 풀려 나온 값에서 읽는다
- 이 규칙 밖: 백업 복원(관리자 · 로그인 세션 전용)은 문서를 파일에 적힌 대로 되돌린다

### 11. 작업판을 쓸 수 있는지의 판정 (#1431)
- "요청한 사용자가 지금 이 작업판을 쓸 수 있는가"는 **`src/services/workboardUse.js` 한 파일**이 판정한다. 라우트 · 서비스가 그 판정을 접근 그룹이나 활성 칸을 따로 읽어 하지 않는다 — 판정하는 곳이 둘이면 둘이 어긋난다. 사용자에 대한 판정이 아닌 읽기(관리 화면의 그룹별 점검 · 관리자가 만드는 작업 절차 정의의 존재 확인 · 히스토리 색인 · 백업 등)는 아래 검사의 표에 사유와 함께 적혀 있다
- 쓰임은 셋이고 뒤로 갈수록 조건이 붙는다: **적기**(`reference` — 있다 · 접근 그룹), **열기**(`open` — 거기에 판이 켜져 있다), **실행**(`run` — 거기에 연결된 서버가 있고 켜져 있다. 이미지 · 영상 · 글 판 모두 같다). 순서는 고정이다: 없다 → 접근할 수 없다 → 꺼져 있다 → 서버가 없다 → 서버가 꺼져 있다. 앞에서 막히면 뒤의 사정을 답하지 않는다. **관리자는 접근 그룹과 무관하게 지나지만, 활성 · 서버 조건은 관리자에게도 같다** (꺼진 판은 관리 화면에서 다룬다)
- 어느 쓰임인지는 부르는 자리에 글로 적는다 (`loadWorkboard(user, id, 'run')`). 고르는 기준: 식별자를 정의 · 기록에 적기만 하면 적기, 화면에 열거나 판의 것을 읽어 주면 열기 (관리자가 서버에 딸린 목록을 거르는 기준으로 준 판만 다르다 — 아래 "서버에 딸린 것"), 모델을 부르거나 대기열에 넣으면 실행. **정의에 적는 것(파이프라인 단계)은 적기이고, 프로젝트에 새로 거는 것 · 즐겨찾기에 넣는 것은 열기다** — 꺼진 판이 이미 적힌 정의는 고칠 수 있어야 하기 때문이다. 그래서 정의를 저장하는 API 는 접근할 수 있는 꺼진 판의 식별자도 받는다 (화면의 선택 목록에는 꺼진 판이 실리지 않고, 실행할 때 막힌다)
- **기대는 것은 둘이다.** ① 판정하는 문서는 그 파일이 읽는다 — 밖에서 읽은 문서를 받아 판정해 주는 함수를 두지 않는다 (식별자 자리에 문서를 건네면 `_id` 만 읽고 문서는 다시 읽는다). 판정된 문서 그 자체를 받는 것은 `wasJudgedRunnable` 하나이고, 판정하지 않고 "이 파일이 실행 판정으로 읽어 통과시킨 바로 그 문서인가"만 답한다 (글 모델을 부르는 함수가 받은 판을 쓰기 전에 본다). ② 판정에 쓰는 식별자는 그 파일이 한 가지 꼴로 읽는다 — **판의 식별자를 저장하거나 다음 자리로 넘길 때는 받은 값이 아니라 판정이 돌려준 값(`workboard._id` · 결과의 `id`)을 쓴다.** 여럿을 판정했으면 자기 키를 글로 바꿔 찾지 말고 `judged.of(받은 값)` 에 묻는다. (작업 절차의 정의 저장 · 미리보기 · 입력 검사는 `utils/runSteps` 의 읽기를 쓴다 — 관리자가 만드는 정의와, 판정이 읽은 식별자로 만든 표에서 찾는 자리다)
- 그 파일이 다루는 값의 범위는 머리말에 적혀 있다: 요청에서 온 값(JSON)과, 스키마를 거쳐 저장된 문서를 읽은 값. `null` 은 칸이 없는 것과 같게 읽는다 (꺼진 것은 `false` 뿐이다). 범위 밖의 꼴을 근거로 판정 파일에 분기를 더하기 전에, 그 꼴이 제품의 쓰기(모델 저장 · 조건으로 고치기 · 복원)로 생길 수 있는지부터 실행해 확인한다
- 대기열 입구(`addImageGenerationJob`)는 어느 길로 온 작업이든 판과 서버의 상태를 다시 본다 (`loadWorkboardForQueue`). 작업에 적는 판의 식별자는 입구가 읽은 문서의 것이다
- 목록: 작업판 목록의 조건은 `listedWorkboardFilter`, "열 수 있는 판"의 조회 조건은 `openableWorkboardFilter` 다 (판정과 같은지 테스트가 견준다). **꺼진 것까지 싣는 목록(`includeInactive`)은 관리자만 청한다** — 요청의 값은 `inactiveIncluded` 가 읽고, 다른 사용자가 청하면 조용히 좁히지 않고 403 이다 (작업판 · 서버 · 프롬프트 가이드 목록)
- 서버에 딸린 것(모델 · LoRA 목록, 동기화 상태)은 일반 사용자가 **그 서버에 연결된, 열 수 있는 판을 통해서만** 읽는다. 서버 문서를 읽기 전에 문을 지난다 (`listWorkboardOf` · `hasOpenableWorkboardOn`). 서버 라우트를 새로 만들면 관리자 전용이 아닌 한 그 문을 먼저 둔다. **관리자에게 판은 문이 아니다** (판 없이도 읽는다) — 관리자가 준 판은 목록을 거르는 기준이라 적기로 읽고, 꺼진 판이어도 된다 (작업 절차 관리 화면이 꺼진 판의 단계 값을 고른다). 관리자에게 아무것도 지켜 주지 않는 조건을 관리자의 길에 더하지 않는다
- 즐겨찾기(작업판 · 프로젝트)의 규칙은 `src/services/favorites.js` 한 곳에 있다: 보이는 것만 싣는다 · 빼기는 늘 된다 · 넣는 것은 볼 수 있는 것만이고 개수는 보이는 것으로 센다. 사용자 문서의 즐겨찾기 칸은 그 파일만 읽고 쓴다
- `workboardUseGuard.test.js` 가 소스를 읽어 이 구조를 표로 적어 둔다: 판정 함수를 부르는 자리(누구를 · 어느 식별자로 · 무슨 쓰임으로), 요청이 고른 판의 식별자가 들어와 가는 자리, 식별자 칸(`workboardId`)에 값을 적는 자리, 대기열 입구에 넘기는 값, 작업판 · 서버 모델을 판정 파일 밖에서 직접 읽는 자리(관리자 전용 라우트 밖은 사유와 함께), 서버 라우트의 문, 활성 칸 · 목록 선택지 이름이 나오는 자리, 즐겨찾기 칸. 깨지면 표에 한 줄 더하기 전에 **그 자리가 판정 파일을 지나는지, 적는 식별자가 판정이 돌려준 값인지**부터 본다 — 아니면 표가 아니라 코드를 고친다
- 그 검사는 소스에 적힌 꼴을 본다 (실행해 보지 않는다 — 동작은 길마다의 테스트가 본다). 판정 파일 · 즐겨찾기 파일은 맨 위에서 이름 그대로 풀어 가져오고(`const { loadWorkboard } = require(…)`), 작업판 · 서버 모델은 `const 이름 = require(…)` 로 담아 쓴다 — 다른 꼴로 가져오면 검사가 깨진다. 무엇을 보고 무엇을 못 보는지는 그 테스트의 머리말에 적혀 있다 (모델을 읽는 줄의 조회 조건이 어디서 왔는지, 서버 라우트의 문이 실제로 실행되는지는 보지 않는다)
- 이 절의 범위는 요청이 판을 고르는 자리다. 응답에 무엇을 싣는가는 이 검사의 일이 아니고(12절), 채팅 탭의 파일은 줄을 적는 표에서 파일 이름만 적는다

### 12. 응답에 싣는 작업판 · 서버 · 프롬프트 가이드의 칸 (#1437)
- 관리자가 아닌 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드는 **`src/services/workboardView.js` 한 파일에 이름으로 적힌 칸만** 담는다. 문서를 통째로 싣고 몇 칸을 빼는 식으로 만들지 않는다 — 그러면 스키마에 칸이 생길 때마다 그 칸이 따라 나간다. 스키마의 칸은 모두 그 파일의 "싣는다"(꼴)와 "싣지 않는다"(사유) 둘 중 하나에 적혀 있어야 한다 (`workboardView.test.js` 가 스키마를 읽어 견준다 — 칸을 새로 만들면 어느 쪽인지 정해야 지난다)
- **안쪽에 칸이 있는 값은 안쪽의 칸까지 이름으로 적는다** — 입력 칸의 정의(`additionalInputFields` → `INPUT_FIELD`), 묶인 칸, 붙여 읽는 문서. 값을 그대로 싣는 칸(`WHOLE`)은 글 · 수 · 날짜 · 식별자와 그 목록처럼 안쪽이 없는 값에만 쓴다 (같은 테스트가 스키마의 종류와 견준다 — 안쪽이 있는 값에 `WHOLE` 을 놓으면 깨진다). 다른 것은 하나뿐이다: 입력 칸의 기본값(`defaultValue` — 스키마가 꼴을 정하지 않은 값). 라우트가 계산해 얹는 값(`BOARD_DERIVED`)도 안쪽까지 이름으로 적고, 같은 테스트가 그 값을 만드는 함수의 실제 결과와 견준다 (함수가 칸을 더 내면 꼴에 적어야 지난다). 입력 칸의 정의에 칸을 새로 만들면 `INPUT_FIELD`(입력 폼이 읽는 칸) 와 `INPUT_FIELD_NOT_SHOWN` 둘 중 하나에 적는다
- 꼴 함수(`boardCard` · `boardDetail` · `serverStatus` · `guideLabel`)는 **칸을 고르기만 한다.** 이름을 바꾸지 않고, 없는 칸을 채워 넣지 않는다. 붙여 읽은 문서(서버 · 가이드)는 그 문서의 꼴로 다시 고르고, 붙이지 않은 식별자는 그대로 둔다. 목록도 받는다 (`list.map(boardCard)` 로 쓰지 않는다)
- 꼴 함수가 다루는 값의 범위는 그 파일 머리말에 적혀 있다: 스키마를 거쳐 저장된 문서를 읽은 값. 안쪽 꼴이 놓인 자리 가운데 문서가 붙지 않는 자리(입력 칸의 정의와 그 안의 설정 · 서버의 점검 상태)에는 객체가 놓인다 — 모델의 쓰기는 그 자리의 객체가 아닌 값을 버리거나 받지 않는다 (`workboardView.test.js` 가 실제 스키마로 써 본 표). 범위 밖의 꼴을 근거로 그 파일에 분기를 더하기 전에, 그 꼴이 제품의 쓰기로 생길 수 있는지부터 실행해 확인한다
- **문서는 응답으로 나갈 꼴(`toJSON`)로 바꿔 읽는다.** 이 절의 응답에 실을 값을 만들 때 `toObject()` 를 쓰지 않는다 — 사용자 스키마는 인증에 쓰는 칸을, 서버 스키마는 저장된 키를 `toJSON` 에서 빼는데, `toObject()` 로 바꾸면 그것이 걸리지 않는다 (테스트가 붙는 사용자 · 서버 문서에 그 칸들을 채워 넣고 응답에서 센다)
- **누구에게 싣는지는 라우트가 요청한 사용자를 보고 정한다**: 관리자(`seesWhole` — 판정 파일과 같은 식으로 읽는다)에게는 읽은 문서를 그대로(관리 화면 · 구성 스크립트가 나머지 칸을 읽는다), 다른 사용자에게는 꼴을 거쳐. 둘이 같은 주소를 쓰는 응답(작업판 목록 · 상세, 서버 목록, 가이드 한 건)은 싣는 줄에서 `shownTo(req.user, 값, 꼴)` 을 부른다 — 첫 자리에는 처리기가 받은 요청의 사용자를 `req.user` 그대로 적는다 (다른 값이나 옮겨 담은 변수를 적으면 검사가 꼴을 거친 것으로 보지 않는다). 가이드 목록만 다르게 쓴다 — 관리자에게는 본문 길이를 계산해 얹으므로 조회부터 갈라, 다른 사용자의 응답을 먼저 `guideLabel(…)` 로 싣고 끝낸다. 붙여 읽는 문서(서버 · 가이드)와 서버 · 가이드 조회는 꼴이 싣는 칸만 읽고(그 파일의 `…_FIELDS`), 꼴이 싣지 않는 문서(만든 사람 · 접근 그룹)는 붙여 읽지 않는다. **작업판 문서 자체는 넓게 읽는다** (상세가 계산하는 칸이 워크플로 본문을 읽는다) — 일반 사용자에게 나가는 칸을 정하는 것은 조회가 아니라 싣는 줄의 꼴 함수다
- 즐겨찾기 · 프로젝트에 걸린 판 · 대시보드의 작업판은 누가 부르든 카드다. 일반 화면이 읽는 응답에 관리자용 칸을 따로 싣지 않는다
- 관리자에게만 실리는 칸을 읽는 화면(생성 화면의 서버 표시 · 작업판 상세 창의 생성자 줄)은 역할을 따로 읽지 않고 **그 칸이 응답에 실려 있는가**(`!== undefined`)로 가른다 — 규칙은 `frontend/src/utils/workboardResponseText.js` 한 곳에 있다. 값이 비었는가로 가르지 않는다: 빈 값 · `null` 이 실린 관리자 응답의 표시가 달라진다
- **꼴 함수는 응답을 싣는 줄에서 부른다** (`res.json({ workboards: boardCard(items) })`). 미리 바꿔 변수에 담아 두지 않는다 — 검사가 싣는 줄을 본다
- 저장된 서버 키(`configuration.apiKey`)는 관리자에게도 싣지 않는다. **문서로 읽은 서버는 서버 스키마가 응답으로 나갈 꼴(`toJSON`)에서 그 칸을 뺀다** — 서버를 직접 싣든 다른 문서에 붙여 싣든 같다 (싣는 줄마다 빼지 않는다 — 사용자 스키마의 인증에 쓰는 칸과 같은 식이다). **`lean()` 으로 읽은 서버는 그 변환을 지나지 않는다** (다른 문서를 lean 으로 읽으며 붙여 읽은 서버도) — 응답에 실을 서버를 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다 (`.select('name serverType')` · `populate('serverId', 'name serverType')`). 관리자의 목록 · 상세 조회는 그와 따로 `.select('-configuration.apiKey')` 로 빼고 읽는다. 문서 자체 · `toObject()` · 백업(lean 커서)에는 그 칸이 그대로 있다 — 실행 · 점검 · 고치기 · 백업이 읽는 값이다
- 검사는 셋이다. `responseShapeGuard.test.js` 는 소스를 읽어, 관리자 전용이 아닌 라우트에서 작업판 · 서버 · 가이드 문서(와 그것으로 만든 값)가 꼴 함수 밖에서 응답에 실리는 자리와, 길마다 싣는 줄에서 부르는 꼴 함수를 표로 적어 둔다 — 깨지면 표에 한 줄 더하기 전에 **그 값이 문서의 칸인지, 꼴 함수를 거쳐야 하는지**부터 본다. 이 검사가 따라가지 못하는 쓰임(그 파일 머리의 "못 보는 것")으로 쓰지 않는다 — 문서는 모델 · 판정 파일에서 읽어 변수에 담고, 응답은 그 라우트의 처리기에서 `res.json(…)` 으로 보낸다. `responseShapeRoutes.test.js` 는 스키마의 모든 칸을 채운 문서(`src/tests/setup/fullDocument.js` — 붙는 사용자 문서에는 인증에 쓰는 칸까지)를 라우트에 흘려 **응답 본문 전체**를 견준다 — 판 · 서버 · 가이드를 싣는 응답을 새로 만들면 그 길의 테스트를 여기에 더한다 (그 파일의 요청은 모두 한 함수를 지나고, 거기서 응답마다 저장된 키와 인증에 쓰는 칸의 이름을 센다). `serverStoredKey.test.js` 는 서버 스키마의 그 변환을 고정한다 — 응답으로 나갈 꼴에는 없고 문서 · 백업에는 그대로 있다 — 그리고 서버 모델에서 바로 이어 쓴 lean 조회와, 그 모델을 다른 이름에 넘기는 자리(백업 대상 표 · 주인 점검 표)를 표로 적어 둔다. 넘겨받은 쪽의 조회와, 다른 문서를 lean 으로 읽으며 붙여 읽는 서버는 그 검사가 읽지 않는다 — 위 규칙대로 이름으로 고른 칸을 적는다
- 범위는 판 · 서버 · 가이드를 직접 싣는 응답이다. 다른 문서(파이프라인 · 작업 절차 · 실행 기록 · 저장한 글 · 작업)에 붙여 싣는 판의 칸과 거절 문구는 아직 이 절이 다루지 않는다

---

## 기타 개발 정책

### 디버깅
- 버그를 수정할 때는 수정을 제안하기 전에 항상 실제 오류 로그/출력을 요청하거나 확인.
- 근본 원인을 추측하지 말 것 — 먼저 진단하고, 그 다음에 해결.
- 첫 번째 접근 방식이 작동하지 않을 경우, 같은 접근 방식을 변형하려고 시도하기보다 한 걸음 물러서서서 아키텍처를 재고할 것.

### 삭제 기능은 테스트를 두껍게 (#1314)
휴지통이 없어 지운 것은 되돌릴 수 없다. 데이터를 지우는 코드(라우트 · 서비스 · 화면의 삭제 요청)를 만들거나 고치면, 그 PR 에서 **"지워지면 안 되는 것"을 경우마다 테스트로 고정한다.** 지워지는 것 하나만 확인하고 끝내지 않는다.
- **남의 것**: 다른 사용자의 id · 문서가 섞여도 지워지지 않는다. 조건에 늘 소유자가 들어간다
- **범위**: 고른 것 · 조건에 맞는 것만 지운다. 같은 종류의 다른 내 것, 다른 종류는 남는다
- **조건 없는 요청 · 형식이 틀린 요청**: 배열 · 객체 · 숫자 · 빈 값 · 공백. "조건 없음"으로 읽혀 전체가 대상이 되지 않고 400 으로 거절된다
- **화면과 같은 범위**: 화면이 보여 준 목록의 조건(검색어 · 태그 · 필터)을 삭제 요청이 전부 보낸다. 목록보다 넓게 지우지 않는다
- **조건으로 지우는 삭제는 본 대상과 묶는다**: 조건이 있는 목록 응답이 "이 조건에 맞는 전체"의 지문(대상 id 집합의 해시)을 함께 주고, 삭제는 그 지문이 지금 대상과 같을 때만 한다. 화면에 안 보이는 페이지까지 묶인다. 건수만 견주면 한 건이 빠지고 다른 한 건이 들어온 것을 놓친다. 목록과 삭제는 같은 함수로 조건을 만든다 (`buildMediaListFilter`)
- **확인창이 뜬 뒤의 변화**: 확인창을 열 때 종류 · 조건 · 고른 id 를 고정하고 요청은 그것으로만 만든다. 조건을 바꿔 새 목록을 기다리는 동안에는 삭제 · 선택을 열지 않는다. 화면을 실제로 눌러 나가는 요청을 보는 테스트를 둔다 (`MyImages.bulkDelete.test.js`)
- **쓰이고 있는 것**: 실행 중인 작업이 참조하는 것, 다른 문서가 가리키는 것은 남기고 사유를 돌려준다
- **딸린 것**: 옵션(예: `deleteJob`)을 켜지 않으면 딸린 기록은 남는다. 켜면 지운 것에 딸린 것만 지운다. 파일 삭제 · 사용 횟수 같은 부수 효과는 실제로 지운 것만큼만 일어난다
- **중간 실패**: 찾기 · 검증에서 실패하면 아무것도 지우지 않는다
- 본보기는 `src/tests/imagesBulkDelete.test.js`. 이 사고의 경위: 검색 조건이 오류로 늘 실패해서 가려져 있던 "화면보다 넓게 지우는" 결함이, 검색을 고치는 순간 살아날 뻔했다

### 시스템 요소 추가
- 명시적으로 요청되지 않는 한 인프라 구성 요소(nginx, 신규 서비스, 타임아웃 시스템)를 추가하지 말 것
- 의심스러울 경우, 새로운 종속성이나 아키텍처 변경을 추가하기 전에 문의.

---

## 업데이트 내역 관리

### 작성 대상 / Tone
- **사용자 시각으로 작성**. 무엇이 보이고, 무엇이 달라지고, 무엇을 새로 할 수 있는지 중심
- 신규 기능 / UX 개선 / 동작 변화 / 데이터 보존·유실 안내가 핵심
- 친근하고 명확한 한국어. 사용자가 한 번 읽고 "아 이렇게 바뀌었구나" 가 잡혀야 함

### 제외 / 최소화
- Phase 번호, hex 값, 토큰 이름, 파일 경로, defaultProps 등 내부 용어
- 리팩토링 / 의존성 업그레이드 / 코드 정리 — 사용자가 체감 못하면 적지 않음
- 이슈 / PR 번호 인라인 인용 — 사용자 흐름이 GitHub 로 새는 걸 회피

### 예외 — 버그 수정
사용자가 직접 보고한 버그 수정 시 해당 이슈 번호 인라인 참조해도 OK ("이 버그를 알고 있었고, 이렇게 해결했다" 의 closure 효과). 일반 개선 / 신규 기능은 이슈 번호 인용 자제.

### 자세한 개발 내역
updatelog 가 아니라 **GitHub 이슈의 version label 검색** 으로 확인.
- release 전 / 직후, 포함된 이슈 / PR 에 `v{version}` label 일괄 부여 (예: `v3.1.0`)
- updatelog 본문 끝에 "자세한 개발 변경 목록은 GitHub issues 의 `v{version}` label 검색 참고" 한 줄 안내

### 작성 절차
1. `dev → main` PR 직전, 이전 태그 이후 머지된 PR 들의 **사용자 가시 결과** 만 추려 정리
2. `docs/updatelogs/v{major}.md` 파일 확인 (없으면 `# v{major} 업데이트 내역` 제목으로 생성). 최상단에 `## v{version}` 섹션 추가 (최신이 상단)
3. release 직전 또는 직후, 포함된 이슈 / PR 에 `v{version}` label 일괄 부여
4. 버전 표기 갱신 — 두 곳 모두
   - `package.json` 의 `version` (백엔드 단일 소스. 작업판 export 의 `appVersion` 이 여기서 파생됨)
   - `frontend/src/config.js` 의 `version.major` / `version.minor`
5. 워크플로·필드를 고친 작업판이 `workboards/` 에 배포 중이면 **다시 내보내 파일 교체** (배포본과 실제 동작이 어긋나지 않도록)

### 파일 위치
- 업데이트 내역: `docs/updatelogs/v{major}.md`
- 프론트엔드 버전 설정: `frontend/src/config.js` → `config.version.major`
- 백엔드 API: `GET /api/updatelog/:majorVersion`

### 적용 시점
- **v3.1.0 부터 본 정책 적용**. v3.0.0 까지 (v1/v2/v3.0.0) 는 보존 (백필 안 함)

---

## 문서 참조

- `docs/DEVELOPMENT.md` - 전체 개발 문서
- `docs/TEST_CHECKLIST.md` - 테스트 체크리스트
- `docs/COMFYUI_WORKFLOW.md` - ComfyUI 워크플로우 가이드
- `docs/COMFYUI_WORKFLOW_AUTHORING.md` - 작업판용 워크플로 **작성** 가이드 (신규 워크플로 만들 때)
- `workboards/README.md` - 배포용 작업판 (import 로 바로 등록 가능한 완성품)
- `docs/API.md` - API 문서
- `docs/MCP_SERVER_API.md` - MCP Server 도구 호출 명세
- `docs/AGENT_WORKBOARD_SETUP.md` - AI 에이전트가 서버·작업판을 등록하는 절차. **API·라우트·템플릿을 바꾸면 이 문서의 요청 예시도 함께 고치고, 알파에서 문서대로 실행해 확인한다** (QA 경로)
- `docs/AGENT_SKILL_INTEGRATION.md` - 모델별 프롬프트 스킬을 프롬프트 가이드로 넣을지 MCP 로 처리할지 판단
- `docs/DEPLOYMENT.md` - 배포 가이드

---

## 현재 버전 정보

- **현재 개발 브랜치**: `dev`
- **마지막 릴리스**: 고정 표기하지 않음 — `git tag --sort=-creatordate | head -1` 로 확인 (수동 표기가 계속 어긋나 #689 에서 제거)
