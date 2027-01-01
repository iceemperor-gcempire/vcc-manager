# 테스트 실행 — 프론트엔드 단위 테스트 · E2E · iOS 시뮬레이터

`CLAUDE.md` "개발 환경"에 있던 세 절의 전문이다 (#1449 에서 옮겼다). 어디서 · 어떤 계정으로 테스트하는지(테스트 페이즈)는 `CLAUDE.md` 에 있다.

## 기존 데이터 보존 회귀 검사

기존 데이터를 읽고 다시 저장하는 기능을 변경할 때는 다음을 검증한다.

1. 변경 전 형식의 데이터에 선택값, 숨겨진 설정, 빈 값, 0과 false, 연결된 항목을 포함한다. 운영 원본 대신 테스트용 사본을 쓴다.
2. 그대로 저장하는 경우와 한 항목만 바꾸는 경우를 각각 실행한다. 저장 요청과 다시 읽은 결과를 변경 전 사본과 비교한다. 의도한 변경과 문서화된 정규화 외에 값·순서·연결이 사라지면 실패로 처리한다.
3. 가져오기나 마이그레이션도 영향을 받으면 기존 설정이 빠진 경우를 검출하고 복원할 수 있는지, 재적용 시 추가 변경이 없는지 확인한다.
4. 발견한 손실은 자동 회귀 테스트에 추가하고 PR에 검사한 경로와 미검증 범위를 남긴다.

## 프론트엔드 단위 테스트 (vitest, #808)

그동안 프론트엔드에 테스트 러너가 없어 UI 로직을 가드할 방법이 없었다 (`sanitizeHtml.test.js` 는
실행되지 않는 고아 파일이었다). 작업 히스토리 이원화 정리(#794)처럼 회귀 위험이 큰 리팩터의
전제 조건이라 연결했다.

```bash
pnpm run test:frontend     # 프론트만
pnpm run test:all          # 백엔드(jest) + 프론트(vitest) + MCP 서버 단위 테스트
pnpm run test:mcp          # MCP 서버 단위 테스트만
pnpm --dir frontend test:watch
```

- 설정은 `frontend/vite.config.js` 의 `test` 블록 — 빌드와 같은 esbuild loader 를 쓰므로
  `.js` 안의 JSX 도 그대로 처리된다
- `frontend/src/setupTests.js` 에서 jest-dom matcher 등록 + 테스트 간 DOM cleanup
- **프론트엔드는 pnpm 프로젝트다** (`pnpm-lock.yaml`). npm 으로 패키지를 추가하면 실패한다

**무엇을 테스트하나** — 렌더링 스냅샷이 아니라 **계약과 판정 로직**을 고정한다.
`utils/continueJob` 처럼 여러 화면이 공유하는 순수 모듈이 우선순위다. 실제로 그 계약이
두 번 깨졌다 (#762 → #792).

## E2E 테스트 (Playwright, #359)
critical user journey 자동 회귀 검증. `e2e/` 디렉토리 + `playwright.config.js` 참고.

```bash
# 첫 실행 — Playwright 브라우저 다운로드
pnpm exec playwright install chromium

# 승인 · 관리자가 필요한 테스트는 가입한 테스트 계정(@example.com)을 백엔드 컨테이너에서 관리자로 만든다.
# e2e/helpers/auth.js 가 이렇게 부른다 (#1413) — 운영 서버에서는 쓰지 않는다:
#   docker compose exec -T -e ALLOW_TEST_ADMIN=1 backend node src/scripts/grantTestAdmin.js <메일@example.com> --apply
# 다른 방식으로 띄운 백엔드라면 E2E_BACKEND_EXEC 에 "컨테이너 안에서 명령을 실행하는 앞부분"을 적는다.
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

## iOS 시뮬레이터 레이아웃 검사 (#1057)
실제 iOS Safari(WebKit)에서 `App.js` 의 화면을 열어 가로 넘침·제목 줄 수를 재고 스크린샷을 남긴다 (`pnpm run test:ios-sim`). 기본은 로그인 뒤 화면이고, 로그인 전 화면은 `--public` 으로 따로 돌린다 (돌아가는 주소 · OAuth 콜백 같은 화면은 건너뛴다). 절차·판정·종료 코드는 `e2e/ios-sim/README.md`.
- **로그인 방식이 곧 페이즈다.** 시뮬레이터에서 직접 로그인하면 QA, 개발용 쿠키(`e2e/ios-sim/dev-login-cookie.js`, localhost 전용)를 심으면 개발 중 테스트다
- `App.js` 에 필수 `:param` 화면을 추가하면 `layout-check.js` 의 `PARAM_SAMPLES` 에 견본 규칙도 넣는다 — 안 넣으면 "측정 못 함"(종료 코드 2)으로 드러난다. 선택 매개변수(`/chat/:id?` 처럼 `?` 가 붙은 것)는 빼고 연다
