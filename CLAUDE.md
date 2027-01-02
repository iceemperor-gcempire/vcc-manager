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

공용 위키 [[scm-self-hosted-dev-prod]] (`policy/scm-self-hosted-dev-prod`)를 적용한다. 아래는 이 저장소에서 따르는 절차다.

**개발 작업 시:**
1. **모든 변경은 GitHub issue 부터 생성** — 사소한 오타 / hotfix 도 예외 없음. 작은 변경은 여러 항목을 묶어 하나의 이슈로 통합 가능 (예: \"[v2.x] 미세 UI 정리 묶음\").
2. 일반 작업은 `dev` 브랜치에서 `feature/{이슈번호}-{설명}` 또는 `fix/{이슈번호}-{설명}` 브랜치 생성 (브랜치 명명 규칙은 `Git 작업 체계` 섹션 참고).
3. 일반 작업 완료 후 PR 생성 → `dev` 브랜치로 머지. PR 제목은 커밋 메시지 스타일 + 이슈 번호 (예: `feat: 기능 설명 (#이슈번호)`), PR 본문에 변경사항 요약 + `closes #이슈번호` 포함.
4. 병합 후 아래 종료 조건을 확인한다. 에픽 하위 작업은 아래 브랜치 규칙을 따른다.

**여러 PR 로 나뉘는 기능(에픽)일 때** (#1286):
1. 단계가 모여야 기능이 되는 작업은 에픽 이슈를 만들고, `dev` 에서 **에픽 브랜치** `feature/{에픽 이슈번호}-{설명}` 를 딴다.
2. 단계마다 하위 이슈 → 에픽 브랜치에서 `feature/{하위 이슈번호}-{설명}` → PR 대상은 **에픽 브랜치**. `dev` 로 올리지 않는다.
3. 기능이 완성되면 에픽 브랜치 → `dev` PR 하나로 올린다. **이 머지는 사용자 확인을 받은 뒤에 한다** — "개발 진행" 같은 말은 머지 승인이 아니다.
4. GitHub Sub-issues로 에픽과 하위 이슈를 연결하고 단계별 검증 기준을 에픽 본문에 적는다. 단계 PR은 해당 하위 이슈에만 `Closes #번호`를 쓰고 상위 에픽은 `Refs #번호`로 연결한다.
   - `dev` 는 알파에 바로 실리고, 들어간 것은 다음 릴리스에 전부 나간다. 단계 PR 을 `dev` 에 넣으면 반쪽짜리 기능이 섞인다 — 채팅 탭(#1267) 1·2단계가 그렇게 들어갔다가 #1281 로 되돌렸다
   - 혼자서도 완결되는 변경(리팩터링, 독립된 수정)은 에픽에 묶지 말고 평소대로 `dev` 로 올린다

### 이슈 진행 상태와 종료 기준

- 열린 이슈에는 작업 예정 `status/todo`, 개발 중 `status/in-progress`, PR 검토 중 `status/review`, 통합 검증 중 `status/qa` 중 해당하는 하나를 붙인다. 단계가 바뀌면 이전 `status/` 라벨만 교체한다. 차단 사유는 `blocked`로 별도 표시하고 해소 시 제거한다. 종류·버전·우선순위는 유지한다.
- 일반 이슈는 검증 후 `dev` 병합 시 `status/done`으로 닫는다.
- 하위 이슈는 단계 검증과 에픽 브랜치 병합이 모두 끝나면 검증 결과와 PR을 기록하고 `status/integrated`로 닫는다. 전체 병합 뒤에도 이 라벨을 유지한다.
- 에픽은 전체 기능 검증과 사용자 승인 후 `dev`에 병합하면 `status/done`으로 닫는다. 하위 이슈 3/6 완료는 개발 진도 50%다. 에픽 자체의 종료 여부로 dev 반영을 확인한다. 취소·중복은 완료 수에서 제외하고, 되돌린 단계는 다시 열어 진행률을 갱신한다.
- 버전 변경을 `dev`에 병합할 때 배포 이슈를 연다. 미완료 배포 이슈가 있으면 거기에 추가한다. 릴리스 PR에서는 `Refs #번호`로 연결하고 운영 담당의 실제 버전과 정상 동작 확인 결과를 기록한 뒤 `status/done`으로 닫는다.

**버전 릴리스 시:**
1. **UI 에 영향 있는 변경이 들어간 마이너 이상 릴리스는 UI 풀 테스트 필수** — 알파에서 iOS 시뮬레이터 레이아웃 검사(`e2e/ios-sim/README.md`)를 390·440px 두 폭으로, 로그인 뒤 화면과 `--public` 둘 다 돌리고 결과 요약을 `dev` → `main` PR 에 붙인다. 데스크톱 e2e 는 모바일 깨짐을 못 잡는다 (#1053·#1054)
2. **오픈소스 라이선스 고지 갱신** (#1063) — `pnpm run licenses:update` 로 `docs/THIRD_PARTY_LICENSES.md` 를 다시 만들어 commit. 허용형 목록 밖 라이선스가 새로 들어왔으면 실패하니, 조건을 확인해 `scripts/third-party-license-review.json` 에 판단을 남기고 다시 돌린다. 알파를 `--no-cache` 로 빌드한 뒤 웹 `/third-party-licenses.txt` 와 백엔드·MCP 컨테이너의 `/app/THIRD_PARTY_LICENSES.txt` 가 비어 있지 않은지 확인하고, 구성별 패키지 수·검토 항목을 `dev` → `main` PR 에 붙인다
   - 고지 원문은 빌드할 때 만들어진다 (세 Dockerfile). 저장소의 목록 문서는 사람이 읽는 사본이다
   - **고지는 빌드 도구가 알아서 만들어 주는 것에 기대지 않고 이 단계에서 확인한다.**
3. **MCP 통합 테스트** (#1178) — 알파 MCP 에 **MCP 용 키(`vccm_`)** 로 `pnpm --dir mcp-server test:integration` 을 `MCP_TEST_RUN_GENERATE=1` 까지 돌리고 결과(통과 수, 고른 판, 기본값·목록 없는 판)를 `dev` → `main` PR 에 붙인다. 실행법은 `mcp-server/README.md` "통합 테스트". 만든 시험 작업은 알파 정리 목록에 넣는다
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
1. feature 및 fix 브랜치는 절대 직접 main 으로 PR 하지 말 것. 일반 PR과 완성된 에픽은 dev, 단계 PR은 에픽 브랜치를 대상으로 한다.
2. 신규 버전 작성 시에는, 반드시 dev -> main 으로 PR 진행해야 함.
3. 신규 버전 작성 시 반영되지 않은 feature 및 fix 브랜치 바로 삭제하지 말 것. 새 버전에 다른 기능들 개발이 완료되지 않았을 수 있기 때문.
4. 현재 작업과 관련이 없는 신규 작업이 요청되었을 때, 기존에 반영되지 않은 변경사항이 있었다면, 기존 작업과 신규 작업이 다른 지 판단하고, commit이 이루어지지 않았다면 commit 을 우선 진행할 것.


## Git 작업 체계

### 브랜치 전략

```
main                    # 프로덕션 브랜치 (버전 태그 생성)
  └── dev               # 개발 브랜치 (상시 유지)
       ├── feature/*    # 기능 개발 브랜치
       └── feature/{에픽}  # 에픽 브랜치 — 단계 PR 을 모았다가 완성 뒤 dev 로 한 번에 (#1286)
            └── feature/*  # 에픽의 단계 브랜치 (PR 대상 = 에픽 브랜치)
```

### 브랜치 명명 규칙
- **개발 브랜치**: `dev` (상시 유지, main에서 분기)
- **기능 브랜치**: `feature/{이슈번호}-{간략설명}` (예: `feature/38-user-settings`)
- **버그 수정**: `fix/{이슈번호}-{간략설명}` (예: `fix/42-download-error`)
- **에픽 브랜치**: `feature/{에픽 이슈번호}-{간략설명}` (예: `feature/1267-chat`) — 기능 브랜치와 이름 규칙은 같고, 단계 PR 의 대상이라는 점만 다르다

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
- 종료 조건을 충족한 이슈만 `gh issue close <번호>`로 직접 닫는다. 조기 종료된 이슈는 다시 열고 진행 상태를 정정한다.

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

- **MCP 도구(`mcp-server/src/tools/*`)를 고친 PR 은 머지 전에 알파에서 실호출로 확인하고 결과를 PR 본문에 적는다** (#1178). 그 브랜치로 일회용 MCP 컨테이너를 띄워 알파 백엔드에 붙이고 통합 테스트를 돌린다.
- **MCP 도구는 실사용 경로다.** 개발 테스트에 쓰지 않는다. user 스코프는 프로덕션을 가리키고, 이 저장소 세션은
  local 스코프로 알파 MCP 에 붙어 있다 — 쓰기 전에 어느 인스턴스인지 확인한다
- **실사용 키를 바꾸면 MCP 를 재연결하고 실제 호출로 확인한다.** MCP 서버는 세션을 연 키를 세션 내내 쓰고,
  폐기되면 도구 응답 안에 401 을 담아 돌려줘서 클라이언트 자동 재시도가 걸리지 않는다
- **프로덕션에 테스트 데이터를 만들지 않는다.** 프로덕션은 배포 후 리그레션 확인(읽기·정상 사용)만
- **프로덕션의 배포와 작업판 갱신은 프로덕션 세션 전담이다** (#1234). 이 저장소의 개발 세션은 릴리스(dev→main·태그·Release)까지 하고, union-chat 으로 "vX.Y.Z 배포하고 작업판 갱신해 달라"고 요청한다. 관리자 키가 이 머신에 있어도 프로덕션에 sync `--apply`·판 import 를 직접 하지 않는다. 조회와 dry-run 확인은 된다. 절차는 공용 위키 `wiki/infra/vcc-manager-prod-deploy` 와 `vcc-workboard-sync` 스킬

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

### 테스트 실행 — 프론트엔드 단위 테스트 · E2E · iOS 시뮬레이터
- 실행법 · 설정 · 무엇을 테스트하나 · 유지보수 정책은 `docs/TESTING.md` 에 있다. 명령: `pnpm run test:frontend` (프론트만) · `pnpm run test:all` (백엔드 + 프론트) · `pnpm run test:e2e` · `pnpm run test:ios-sim`
- 셀렉터 / 네비게이션 흐름 / 라벨 텍스트 등이 바뀌면 관련 e2e spec 도 동시 수정. 별도 후속 작업으로 미루지 말 것.
- 테스트가 깨졌을 때 \"테스트가 잘못됨\" 으로 무조건 spec 만 고치지 말 것 — UI 실제 동작 검증 후 spec / 실 동작 어느 쪽이 맞는지 결정.
- 가입 요청으로 관리자를 만드는 길은 없다 — 그런 분기를 다시 넣지 않는다.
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
  2. 그런 기본 모델이 없으면, 남은 모델 중 **이름에 성인 요소가 없는 것**을 고른다. 서버 모델 목록이나 커뮤니티 사이트에서 눈에 띄는 이름을 그대로 가져오지 않는다
  3. 어느 쪽이든 **쓰려는 이름 목록을 사용자에게 보여 주고 승인받은 뒤** 커밋한다. 2번 판단은 틀릴 수 있어서 자동 검사로 대신하지 못한다
- .env.example 이 변경되었다면 프로덕션 환경인 .env.production.example 도 같이 고려할 것.
- 환경 변수가 추가/변경/삭제되면 아래 파일들도 함께 반영할 것:
  - `docker-compose.yml` (개발용)
  - `docker-compose.prod.yml` (프로덕션용)
  - `scripts/deploy-prod.sh` (배포 스크립트 — 환경변수 참조 및 안내 메시지)
  - `scripts/stop-prod.sh` (중지 스크립트)

---

## 코딩 컨벤션

### 백엔드 (Node.js)
- Express 라우터 패턴 사용
- 에러는 `errorHandler` 미들웨어로 전달
- **`async` 처리기 · 미들웨어가 던진 값은 `errorHandler` 의 응답이 된다** (#1429). `src/server.js` 가 첫 문장에서 거는 `src/utils/asyncHandlerErrors.js` 가 넘긴다 — 라우트 파일에서 처리기를 감싸지 않는다. 검사: `asyncHandlerErrors.test.js`
- 모든 API 응답은 `{ success, data/error, message }` 형식
- **일반 사용자가 받는 500 응답의 문구는 `internalErrorMessage(error)` 로 만든다** (#1460, `src/utils/internalError.js`) — 잡은 오류의 문구(`error.message`)를 500 응답에 싣지 않는다. 관리자 전용 라우트는 그대로 싣는다. 검사: `internalErrorText.test.js`
- **서버는 켤 때 암호화 키와 JWT 키를 본다** (#1409, `src/config/startupSecrets.js`) — 없거나 예시 값 그대로면 켜지지 않는다. `encryptSecret` 은 키가 없으면 던진다. 검사: `startupSecrets.test.js`
- **로그 글에 끼워 넣는 값은 정해 둔 함수를 거친다** (#1410). `console.*` 에는 글 하나만 넘기고, 템플릿의 `${…}` 자리는 전부 `src/utils/logError.js` 의 함수 호출이다: 값 하나는 `val(값)`, 오류 한 줄은 `errorMessage(err)`, 값 여럿은 `logFields({ 이름: 값 })`, 이름 목록은 `logKeys(객체)`. 오류와 호출 위치까지 남길 때는 `logError(글, err)` / `logWarn`. 오류 객체 · 요청 본문 · 외부 응답을 직접 넘기거나 `JSON.stringify` 로 글로 바꾸지 않는다. 규칙은 `scripts/log-call-rule.js`, `logCallShape.test.js` 가 소스를 읽어 막는다 — 어긋난 줄을 알려 주니 그 줄만 고친다. MCP 서버의 `mcp-server/src/utils/logError.js` 는 생성된 사본이다 (백엔드 파일을 고친 뒤 `node scripts/sync-log-error-mirror.js`). 오류 문구에 밖에서 온 글을 넣지 않는 것은 이 규칙이 막지 못한다 — 오류를 만드는 자리에서 지킨다

### 프론트엔드 (React)
- 함수형 컴포넌트 + Hooks 사용
- React Query로 서버 상태 관리
- Material-UI 컴포넌트 사용
- `useForm` (react-hook-form)으로 폼 관리

### UI 스타일 규칙 (#543, #554 — 디자인 v2)
- **색·간격·폰트는 반드시 theme 토큰 경유** (`frontend/src/theme.js`). **새 hex 리터럴 추가 금지** — 필요한 색이 토큰에 없으면 theme/공용 모듈에 토큰을 추가한 뒤 사용. (예외: `templates/capabilities.js` 의 서버 브랜드 컬러)
- spacing 단위는 4px (`theme.spacing(1)` = 4px) — 디자인 mockup 의 px 값은 **px/4 로 환산** (8px 관성 주의)
- **텍스트는 라이트·다크 양쪽에서 WCAG AA 충족** (본문 4.5:1). 토큰을 바꾸면 **두 모드 모두** 측정할 것 (#727)
- **디자인 결정이 기준 문서와 달라지면**, 그 PR 에서 `docs/design-v2/TOKENS.md` (토큰) 또는 `docs/design-v2/FEATURE-INVENTORY.md` (기능 범위) 를 함께 갱신할 것 (코드↔문서 동기화 유지의 핵심)
- 그 밖(공용 모듈 · 폰트 규칙의 범위 · 틴트 위의 글씨 · 디자인 기준 문서 · 공용 컴포넌트 목록)은 `docs/design-v2/UI_RULES.md` 에 있다. **화면을 고치기 전에 읽는다.**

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
- **관리자 지정 목록(`ADMIN_EMAILS`)을 읽는 곳은 `src/utils/adminEmails.js` 하나다** (#1413 · #1454). 관리자 표시는 계정 문서에 적혀 있고 인증이 요청마다 그 문서를 읽는다. 목록을 보고 켜는 곳은 그 계정의 로그인 · 가입(`User.updateAdminStatus` — 목록에 있고 메일이 확인된 계정)이고 (테스트용 명령 `grantTestAdmin` 은 따로 켜고, 백업 복원은 백업에 적힌 값을 그대로 쓴다), 목록에 없는 계정의 표시는 서버를 올릴 때 · 백업을 복원한 뒤 · 그 계정의 로그인 때 꺼진다 (`migrations/verifyExistingAdmins` 의 `demoteUnlistedAdmins`). 검사: `adminRequiresVerifiedEmail.test.js`
- **일반 사용자가 기본 그룹에 들어가는 때는 셋이다** (#1460): 가입할 때, 관리자 표시가 꺼질 때(표시를 끄는 그 쓰기에서), 서버가 기본 그룹을 만들 때(그때 있던 일반 사용자 전원 — 한 번). 그 밖에는 서버를 시작해도 구성원을 건드리지 않는다 — 관리자가 기본 그룹에서 뺀 사용자는 빠진 채로 남는다 (`migrations/initializeDefaultGroup`). 검사: `defaultGroupOnce.test.js`

### 7. Signed URL 정책 (#1419)
- `/uploads/*` 직접 접근 차단. 미디어는 `/api/files/*` 라우트의 HMAC-SHA256 서명 + 만료시간 검증 후 서빙
- 서브디렉토리 allowlist (`/generated/`, `/reference/`, `/videos/`, `/audios/`) 적용. null byte / `..` 차단
- **저장하는 결과 파일의 확장자는 `src/utils/resultFormats.js` 의 표에서만 고른다** (#1460). 모델 서버가 알려 준 파일 이름은 이름으로도 확장자로도 쓰지 않고, 표에 없는 형식의 결과물은 저장하지 않는다. 파일 주소는 표의 확장자가 아닌 파일을 내려받기로 답한다. 검사: `resultFileFormat.test.js`
- **ffmpeg · ffprobe 는 `src/utils/ffmpegRun.js` 의 함수로만 부른다** (#1460) — 읽을 파일을 그 확장자의 형식 하나로 연다. 올린 파일의 확장자도 서버의 표에서 고르고, 올린 영상 · 오디오는 읽어서 확인한 뒤에 저장한다. 검사: `uploadFormatCheck.test.js`
- **서명 주소는 그 글을 가진 사람이 로그인 없이 파일을 받는 값이다.** 서명은 `src/utils/mediaAddress.js` 의 함수가, **응답 본문을 만드는 동안, 미디어 문서(올린 · 만든 이미지 · 영상 · 오디오의 여섯 모델)의 `url` · `thumbnailUrl` 에 적힌 저장 경로(`/uploads/…`)에** 붙인다.
- **미디어를 lean 으로 읽어 응답에 실으면 주소에 서명이 붙지 않는다** (스키마의 변환을 지나지 않는다) — 문서로 읽거나, 싣는 줄에서 `signedMediaAt` 에 그 자리를 적는다
- **다른 문서에 미디어를 걸어 둘 때는 id 를 적는다** (프로젝트의 표지 · 저장한 프롬프트의 대표 이미지 — `src/services/mediaById.js`).
- 그 밖(만료 시각의 계산 · 응답 본문을 만드는 동안과 그 밖의 길 · 다른 문서에 적힌 주소 글 · 저장 전에 서명을 떼는 자리)은 `docs/CODE_INVARIANTS.md` 7절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `mediaAddressGuard.test.js` · `mediaAddress.test.js` · `mediaAddressRoutes.test.js` · `mediaByIdRoutes.test.js`

### 8. MCP 서버 인증 / 멀티유저
- MCP 서버는 stdio + Streamable HTTP 양 모드 지원. HTTP 모드에서는 클라이언트가 자신의 VCC API Key 를 Bearer 토큰으로 전달 (멀티유저 독립 세션)
- HTTP 모드의 signed URL 반환 시 `VCC_BASE_URL_FOR_MCP` 환경변수가 기준 URL. 미설정 시 base64 fallback (`mcp-remote` 의 1MB 응답 제한 회피용)

### 9. 첨부 참조 (#959 · #1422)
- 작업에 첨부한 이미지 · 영상 · 오디오는 미디어 id 로 들어오고, 워커가 그 id 로 파일을 읽어 ComfyUI · 모델 서버로 보낸다
- 규칙은 `src/services/attachmentOwnership.js` 한 곳에 있다. **기대는 것은 하나다 — 파일을 읽는 자리마다 허용된 소유자 범위로 찾는다 (`loadAttachmentDoc`).**
- **작업 입력의 첨부 값에서 id 를 읽는 코드는 그 파일에만 둔다** (`attachmentIdOf` · `attachmentIdsOf` · `referenceImageIdsOf`).
- 허용 소유자(`attachmentOwnerIds`)는 서버가 정해 넘긴다: 생성은 요청자 한 사람, 재시도는 누가 누르든 작업 주인 한 사람, 파이프라인은 실행자 + 프로젝트 주인, 작업 절차는 실행자.
- **대기열 항목의 데이터는 작업의 식별자 하나다** (`src/services/jobRun.js`). 워커는 실행할 것을 대기열 항목이 아니라 작업 문서에서 읽는다: 입력(`inputData`)과, 넣을 때 적어 둔 판의 사본 — 워크플로 본문(`workflowData`)과 실행 명세(`runSpec`: 입력 칸 정의 · 출력 종류 · 서버의 식별자 · 허용 소유자를 적은 JSON 글).
- **작업 입력 최상위의 참조 이미지(`inputData.referenceImages`)는 v5 에서 없앴다.** 받는 값은 셋이다 — 칸이 없다 · `null` · 빈 목록.
- **워커가 첨부 파일을 읽는 자리는 `readAttachment` 하나다** (#1427). 입력에 적힌 첨부를 읽지 못하면 던지고 작업이 그 사유로 실패한다 — 첨부를 빼고 진행하지 않는다. 비어 있는 칸은 전과 같다.
- 응답을 만들 때 **입력에 적힌 첨부 id 로 미디어 문서를 붙이지 않는다** (`populate('inputData.…')`).
- 그 밖(조회는 하나 · 값은 하나 · 대기열 입구의 견줌 · 명세를 적고 읽는 자리 · 없앤 입력의 판정을 지나는 자리 · 옛 값이 저장된 작업과 화면의 처리)은 `docs/CODE_INVARIANTS.md` 9절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `attachmentRefsGuard.test.js` · `queueAttachmentOwners.test.js` · `jobRun.test.js` · `attachmentReferenceCast.test.js` · `retiredReferenceInput.test.js`

### 10. 요청으로 받은 문서 · 태그 식별자 (#1428)
- 요청이 식별자로 고른 것은 **부른 사람이 쓸 수 있는 범위에서만** 풀린다. "프로젝트를 읽을 수 있다"가 "그 프로젝트 주인의 문서 · 태그를 고를 수 있다"가 되지 않게 한다
- **문서** (`src/services/containerDocAccess.js`): 범위는 식별자가 어디서 왔는지가 정한다.
- **태그** (`src/services/tagAccess.js`): 문서에 다는 태그는 그 **문서 주인**의 태그와, 주인이 읽을 수 있는 프로젝트의 태그뿐이다. **정하는 곳은 그 파일 하나다 — 태그 칸(`tags` · `inputData.tags`)에 쓰는 값은 어디서 온 값이든 그 파일의 함수가 돌려준 값이다.**
- 태그 사용 횟수(`Tag.usageCount`)를 바꾸는 코드는 `src/utils/tagUsage.js` 에만 둔다.
- 태그 목록은 통째로 읽고, 풀려 나온 값으로 통째로 바꾼다.
- 그 밖(입구에 넘기는 쪽 · 기동 때 도는 이관 · 받은 값의 꼴 · 검사가 읽는 코드의 꼴)은 `docs/CODE_INVARIANTS.md` 10절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `requestIdsGuard.test.js` · `tagStoredShape.test.js`

### 11. 작업판을 쓸 수 있는지의 판정 (#1431)
- "요청한 사용자가 지금 이 작업판을 쓸 수 있는가"는 **`src/services/workboardUse.js` 한 파일**이 판정한다. 라우트 · 서비스가 그 판정을 접근 그룹이나 활성 칸을 따로 읽어 하지 않는다 — 판정하는 곳이 둘이면 둘이 어긋난다.
- 쓰임은 셋이고 뒤로 갈수록 조건이 붙는다: **적기**(`reference` — 있다 · 접근 그룹), **열기**(`open` — 거기에 판이 켜져 있다), **실행**(`run` — 거기에 연결된 서버가 있고 켜져 있다. 이미지 · 영상 · 글 판 모두 같다).
- 어느 쓰임인지는 부르는 자리에 글로 적는다 (`loadWorkboard(user, id, 'run')`).
- **판의 식별자를 저장하거나 다음 자리로 넘길 때는 받은 값이 아니라 판정이 돌려준 값(`workboard._id` · 결과의 `id`)을 쓴다.**
- 즐겨찾기(작업판 · 프로젝트)의 규칙은 `src/services/favorites.js` 한 곳에 있다
- **요청 밖의 판정** (#1452): 저장된 주인의 이름으로 실행되는 자리(재시도 · 대기열에서 꺼낸 작업 · 도는 실행의 단계 직전)는 사용자 값을 넘기지 않고 `loadWorkboardForOwner(주인의 식별자, 판, 'run')` 를 부른다 — 판정 파일이 그 주인을 지금 읽는다. 대기열 처리기를 등록하는 파일(`queueService.js` · `pipelineRunService.js`)에 `loadWorkboard(` 를 쓰지 않는다
- 그 밖(막힌 이유의 순서 · 접근할 수 없는 판의 문서 · 대기열 입구 · 요청 밖의 판정의 세 자리 · 목록의 조건 · 서버에 딸린 것 · 검사가 보는 꼴)은 `docs/CODE_INVARIANTS.md` 11절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `workboardUseGuard.test.js`

### 12. 응답에 싣는 작업판 · 서버 · 프롬프트 가이드의 칸 (#1437)
- 관리자가 아닌 사용자에게 싣는 작업판 · 서버 · 프롬프트 가이드는 **`src/services/workboardView.js` 한 파일에 이름으로 적힌 칸만** 담는다. 문서를 통째로 싣고 몇 칸을 빼는 식으로 만들지 않는다 — 그러면 스키마에 칸이 생길 때마다 그 칸이 따라 나간다.
- **꼴 함수는 응답을 싣는 줄에서 부른다** (`res.json({ workboards: boardCard(items) })`).
- **문서는 응답으로 나갈 꼴(`toJSON`)로 바꿔 읽는다.** 이 절의 응답에 실을 값을 만들 때 `toObject()` 를 쓰지 않는다
- 저장된 서버 키(`configuration.apiKey`)는 관리자에게도 싣지 않는다. **문서로 읽은 서버는 서버 스키마가 응답으로 나갈 꼴(`toJSON`)에서 그 칸을 뺀다**
- **`lean()` 으로 읽은 서버는 그 변환을 지나지 않는다** (다른 문서를 lean 으로 읽으며 붙여 읽은 서버도) — 응답에 실을 서버를 lean 으로 읽을 때는 이름으로 고른 칸만 읽는다 (`.select('name serverType')` · `populate('serverId', 'name serverType')`).
- **다른 문서에 붙여 싣는 작업판** (파이프라인 · 실행 기록 · 작업 · 대화 · 저장한 글에 적힌 판): 조회에서 붙여 읽지 않고(`populate`), 응답을 싣는 줄에서 `attachBoards(req.user, 값, '꼴', ['경로'])` 로 붙인다 (`src/services/attachedBoards.js`).
- **작업 문서가 적어 둔 판의 워크플로 본문**(`ImageGenerationJob.workflowData`)과 **실행 명세**(`runSpec` — 넣을 때의 판의 입력 칸 정의 · 출력 종류 · 서버의 식별자와 첨부의 허용 소유자, 9절)는 작업 스키마가 응답으로 나갈 꼴(`toJSON`)에서 뺀다
- 그 밖(안쪽 칸까지 이름으로 적기 · 누구에게 싣는지 · 화면이 붙어 온 판을 읽는 법 · 입력을 채워 만든 워크플로 · 기록에 적어 둔 값 · 검사와 그 범위)은 `docs/CODE_INVARIANTS.md` 12절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `workboardView.test.js` · `responseShapeGuard.test.js` · `responseShapeRoutes.test.js` · `serverStoredKey.test.js` · `attachedBoardsGuard.test.js` · `attachedBoardsRecords.test.js` · `jobStoredWorkflow.test.js` · `workboardResponseText.test.js`

### 13. 생성 작업의 칸 값 (#1435)
- 생성 작업(이미지 · 영상 · 오디오)의 입력에서 **판의 칸마다 값 하나를 읽는 순서는 `src/services/jobFieldValues.js` 한 파일에 있다** (`jobValuesOf(판, 입력)`). 사전 검사 · 작업 기록 · 실행기 · 결과물의 기록이 그 파일에서 읽는다 — 읽는 자리마다 순서를 따로 두면 검사한 값과 실행되는 값이 어긋난다.
- 순서: `additionalParams` 의 칸 이름 → 짝인 내장 입력(모델 칸 ↔ `aiModel`, 크기 칸 ↔ `imageSize`) → 판의 칸 기본값.
- **읽는 자리는 둘이다: `additionalParams` 의 칸 이름(과 출력 형식 칸의 옛 이름 `outputFormat`), 최상위의 내장 입력 이름.** 그 밖의 자리에 적힌 값은 읽지 않는다. 모델 서버에 넘기는 인자도 판에 그 이름의 칸이 있을 때 그 칸의 값으로 넘긴다. **짝은 둘뿐이다** — 내장 입력과 이름이 같은 칸(시드 · 부정 프롬프트 등)을 위한 규칙을 더하지 않는다.
- 생성 작업의 입력을 받는 코드에서 `inputData.additionalParams` · `inputData[이름]` 으로 값을 꺼내지 않는다. 실행기 · 사전 검사를 새로 만들면 `jobValuesOf` 로 읽고, 입력 꼴의 표(`jobInputOneValue.test.js`)에 그 길의 줄을 더한다.
- 그 밖(순서의 넷 · 짝의 표 · 빈 값을 보낸 칸 · 생성 요청이 작업 입력을 만드는 법 · 글 작업판의 읽기 · 저장된 입력 · 검사와 그 범위)은 `docs/CODE_INVARIANTS.md` 13절에 있다. **이 구조에 닿는 코드를 고치기 전에 그 절을 읽는다.** 검사: `jobFieldValues.test.js` · `jobInputOneValue.test.js` · `jobFieldValuesGuard.test.js`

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
- 본보기는 `src/tests/imagesBulkDelete.test.js`.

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
- `docs/CODE_INVARIANTS.md` - 소스 검사가 지키는 구조 규칙의 전문 (미디어 주소의 서명 · 첨부 참조 · 요청으로 받은 식별자 · 작업판 판정 · 응답에 싣는 칸). **그 구조에 닿는 코드를 고치기 전에 읽는다**
- `docs/TESTING.md` - 프론트엔드 단위 테스트 · E2E · iOS 시뮬레이터 레이아웃 검사의 실행법과 유지보수 정책
- `docs/design-v2/UI_RULES.md` - UI 스타일 규칙과 공용 컴포넌트 목록의 전문. **화면을 고치기 전에 읽는다**
- `docs/RULES_BACKGROUND.md` - 이 문서의 규칙이 생긴 경위 (사고 기록)
- `docs/MCP_SERVER_API.md` - MCP Server 도구 호출 명세
- `docs/AGENT_WORKBOARD_SETUP.md` - AI 에이전트가 서버·작업판을 등록하는 절차. **API·라우트·템플릿을 바꾸면 이 문서의 요청 예시도 함께 고치고, 알파에서 문서대로 실행해 확인한다** (QA 경로)
- `docs/AGENT_SKILL_INTEGRATION.md` - 모델별 프롬프트 스킬을 프롬프트 가이드로 넣을지 MCP 로 처리할지 판단
- `docs/DEPLOYMENT.md` - 배포 가이드

---

## 현재 버전 정보

- **현재 개발 브랜치**: `dev`
- **마지막 릴리스**: 고정 표기하지 않음 — `git tag --sort=-creatordate | head -1` 로 확인 (수동 표기가 계속 어긋나 #689 에서 제거)
