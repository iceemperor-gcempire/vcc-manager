# UI 규칙 — 스타일 · 공용 컴포넌트

`CLAUDE.md` "코딩 컨벤션"에 있던 두 절의 전문이다 (#1449 에서 옮겼다). `CLAUDE.md` 에는 핵심 줄과 이 문서의 자리만 남아 있다.

## UI 스타일 규칙 (#543, #554 — 디자인 v2)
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

## 공통 컴포넌트 활용 (`frontend/src/components/common/`)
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
