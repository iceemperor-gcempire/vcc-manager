# VCC Manager Documentation Index

이 디렉토리는 VCC Manager 프로젝트의 운영·개발 문서를 모아둔 곳입니다. Claude Code 작업 지침은 root [CLAUDE.md](../CLAUDE.md) 가 진실 소스이며, 본 문서는 외부 사용자·관리자·개발자용 가이드입니다.

## 시작하기
- [프로젝트 README](../README.md) — 프로젝트 소개 및 빠른 시작
- [INSTALLATION.md](./INSTALLATION.md) — 설치 및 초기 설정
- [CONFIGURATION.md](./CONFIGURATION.md) — 환경변수 및 설정 옵션
- [USER_GUIDE.md](./USER_GUIDE.md) — 사용자 가이드

## 개발
- [DEVELOPMENT.md](./DEVELOPMENT.md) — 개발 환경, 아키텍처, 기능 설명
- [API.md](./API.md) — REST API 엔드포인트 및 스키마
- [CODE_INVARIANTS.md](./CODE_INVARIANTS.md) — 소스 검사가 지키는 구조 규칙 (미디어 주소의 서명 · 첨부 참조 · 요청으로 받은 식별자 · 작업판 판정 · 응답에 싣는 칸)
- [TESTING.md](./TESTING.md) — 프론트엔드 단위 테스트 · E2E · iOS 시뮬레이터 레이아웃 검사의 실행법
- [design-v2/UI_RULES.md](./design-v2/UI_RULES.md) — UI 스타일 규칙과 공용 컴포넌트 목록
- [RULES_BACKGROUND.md](./RULES_BACKGROUND.md) — `CLAUDE.md` 의 규칙이 생긴 경위
- [COMFYUI_WORKFLOW.md](./COMFYUI_WORKFLOW.md) — ComfyUI 워크플로우 처리 로직
- [COMFYUI_WORKFLOW_AUTHORING.md](./COMFYUI_WORKFLOW_AUTHORING.md) — 작업판용 ComfyUI 워크플로 **작성** 가이드
- [LORA_METADATA.md](./LORA_METADATA.md) — LoRA 메타데이터 / Civitai 연동
- [LLM_EXTRA_PARAMS.md](./LLM_EXTRA_PARAMS.md) — 텍스트 작업판의 추가 LLM 파라미터 (JSON)
- [TEST_CHECKLIST.md](./TEST_CHECKLIST.md) — 테스트 체크리스트

## MCP Server
- [MCP_SERVER.md](./MCP_SERVER.md) — MCP 서버 세팅 / 클라이언트 연결 가이드
- [MCP_SERVER_API.md](./MCP_SERVER_API.md) — MCP 도구 호출 명세
- [AGENT_WORKBOARD_SETUP.md](./AGENT_WORKBOARD_SETUP.md) — AI 에이전트가 서버·작업판을 등록하는 절차 (관리자 API 용 키)
- [AGENT_SKILL_INTEGRATION.md](./AGENT_SKILL_INTEGRATION.md) — 모델별 프롬프트 스킬을 프롬프트 가이드로 넣을지 MCP 로 처리할지

## 배포용 작업판
- [../workboards/README.md](../workboards/README.md) — 가져와서 바로 쓰는 작업판과 필요한 모델

## 배포 및 운영
- [DEPLOYMENT.md](./DEPLOYMENT.md) — 환경별 배포 방법
- [BACKUP_RESTORE.md](./BACKUP_RESTORE.md) — 시스템 백업 / 복원
- [MAINTENANCE.md](./MAINTENANCE.md) — 운영 및 관리
- [SECURITY.md](./SECURITY.md) — 보안 설정 / 모범사례
- [TROUBLESHOOTING.md](./TROUBLESHOOTING.md) — 일반적인 문제 해결
- [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) — 함께 쓰는 오픈소스 라이브러리와 라이선스

## 변경 이력
- [updatelogs/](./updatelogs/) — 버전별 업데이트 내역 (대시보드의 업데이트 내역 화면이 보여 주는 글). 최신은 [v5](./updatelogs/v5.md)

---

**마지막 업데이트**: 2026-12-13 (v5.0.1)
