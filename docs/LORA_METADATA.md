# LoRA 메타데이터 조회 기능 가이드

## 개요

VCC Manager 는 ComfyUI 서버의 LoRA 목록을 읽고, 파일의 SHA256 해시로 Civitai 에서 메타데이터(이름, 설명, 미리보기 이미지, 트리거 워드)를 찾아 보여 줍니다. 해시는 이 저장소에 들어 있는 ComfyUI 커스텀 노드 **VCC File Hash** 가 계산합니다. 같은 노드가 베이스 모델(체크포인트 · diffusion model) 해시도 계산합니다 — [설치 가이드의 모델 / LoRA 동기화](./INSTALLATION.md#-초기-모델--lora-동기화-관리자).

## 아키텍처

```
┌─────────────────┐      ┌──────────────────────────┐      ┌─────────────┐
│  VCC Manager    │ ──── │  ComfyUI Server          │      │  Civitai    │
│  (백엔드)       │      │  + VCC File Hash 노드    │      │  API        │
└────────┬────────┘      └──────────────────────────┘      └──────┬──────┘
         │                         │                              │
         │  1. /object_info/LoraLoader (LoRA 파일 목록)            │
         │ ────────────────────────>                              │
         │  2. /api/vcc/file-hash/loras/{filename} (파일마다 SHA256)│
         │ ────────────────────────>                              │
         │ <────────────────────────                              │
         │                                                        │
         │  3. /api/v1/model-versions/by-hash/{hash}              │
         │ ───────────────────────────────────────────────────────>
         │     (메타데이터: 이름, 설명, 트리거워드, 이미지)       │
         │ <───────────────────────────────────────────────────────
         │                                                        │
         │  4. 서버 단위 캐시 저장 (MongoDB)                      │
         └────────────────────────────────────────────────────────┘
```

- **VCC File Hash 노드**: 파일의 SHA256 해시를 계산하고, ComfyUI 의 파일 목록 캐시를 새로 읽게 한다
- **VCC Manager**: LoRA 목록 읽기, Civitai 조회, 메타데이터 캐시
- 이미 해시 · 메타데이터를 받아 둔 파일은 캐시를 다시 쓴다 (다시 동기화가 빠르다)

---

## ComfyUI 커스텀 노드 설치

이 저장소의 `tools/comfyui-vcc-file-hash` 를 ComfyUI 의 `custom_nodes` 에 둡니다.

```bash
# 방법 1: 복사
cp -r ./tools/comfyui-vcc-file-hash /path/to/ComfyUI/custom_nodes/

# 방법 2: 심볼릭 링크 (개발 시 권장)
ln -s "$(pwd)/tools/comfyui-vcc-file-hash" /path/to/ComfyUI/custom_nodes/comfyui-vcc-file-hash
```

ComfyUI 를 다시 시작하면 로그에 이렇게 나옵니다.
```
[VCC File Hash] Loaded - API endpoints:
[VCC File Hash]   GET  /api/vcc/file-hash/ping
[VCC File Hash]   GET  /api/vcc/file-hash/{folder_type}/{filename}
[VCC File Hash]   POST /api/vcc/file-hash/refresh/{folder_type}
...
```

### 설치 확인

```bash
curl http://comfyui.example.com:8188/api/vcc/file-hash/ping   # ComfyUI 주소로 바꾼다
# 응답에 "version": "3.1" 이 보이면 정상
```

### 노드가 없을 때

노드가 없어도 LoRA 목록은 읽을 수 있습니다. 새 파일은 해시를 계산하지 못해 Civitai 정보를 붙이지 못하고 파일 이름만 보입니다. 이미 해시 · 메타데이터를 받아 둔 파일은 캐시를 그대로 씁니다.

---

## Civitai API 키 (선택)

키가 있으면 Civitai 조회 간격이 짧아집니다 (키 없이 1초, 키가 있으면 0.2초). 요청이 너무 많다는 응답을 받으면 5초 쉬고 두 번까지 다시 시도합니다.

### 키 발급
1. [Civitai](https://civitai.com) 로그인
2. 프로필 → [Account Settings](https://civitai.com/user/account)
3. **API Keys** 에서 **Add API Key**
4. 만들어진 키를 복사 (한 번만 보입니다)

### 넣는 곳
**관리자 → 모델 관리** 위쪽 공용 칸의 **Civitai API 키**에 넣고 저장합니다. 키는 암호화해 저장합니다.

> 화면에 넣은 키가 없으면 백엔드는 `CIVITAI_API_KEY` 환경 변수를 읽지만, Docker Compose 구성은 이 값을 컨테이너에 넘기지 않습니다. 화면에서 넣는 것을 권합니다. ComfyUI 노드에는 따로 설정할 것이 없습니다.

---

## 사용 방법

### 1. LoRA 동기화 (관리자)

**관리자 → 모델 관리** → 서버 선택 → **LoRA** 탭 → **동기화**.

동기화 과정:
1. VCC File Hash 노드가 있는지 확인
2. ComfyUI 의 LoRA 파일 목록을 읽음
3. 파일마다 SHA256 해시를 받고, Civitai 에서 메타데이터를 찾음 (캐시에 있으면 건너뜀)
4. 결과를 서버 단위 캐시에 저장

진행 단계: `checking_node`(노드 확인) · `fetching_list`(목록 읽기) → `fetching_metadata`(해시 · Civitai 조회) → `completed` 또는 `failed`. 파일이 없으면 `fetching_metadata` 없이 끝난다.

### 2. LoRA 고르기 (사용자)

1. 생성 화면에서 **LoRA 추가**를 누릅니다. 이 칸은 워크플로에 LoRA 태그 로더(`LoraTagLoader`) 노드가 있는 작업판에만 보입니다 — 태그를 읽을 노드가 없으면 넣은 태그가 LoRA 를 걸지 못하기 때문입니다.
2. LoRA 목록 창에서:
   - **검색**: 이름, 설명, 트리거 워드
   - **필터**: 기본 모델별 (SDXL, SD 1.5 등)
   - **추가**: 프롬프트에 LoRA 태그(`<lora:이름:가중치>`)를 넣는다
   - **트리거 워드**: 누르면 프롬프트에 넣는다 (LoRA 태그도 함께)
3. 작업판이 허용 LoRA 폴더를 정해 두었으면 그 폴더 안의 LoRA 만 보입니다. 프롬프트 태그나 `lora` 선택 칸이 폴더 밖 파일을 가리키면 생성이 거절됩니다 (화면 · API · MCP 모두).

---

## API 엔드포인트

### VCC Manager API

| 메서드 | 경로 | 설명 | 권한 |
|--------|------|------|------|
| GET | `/api/servers/:id/loras` | LoRA 목록 조회 (ComfyUI 서버만) — 일반 사용자는 그 서버에 연결된, 열 수 있는 작업판의 `workboardId` 를 함께 보낸다 (판 없이 읽는 것은 관리자만) | 인증 |
| POST | `/api/servers/:id/loras/sync` | LoRA 동기화 시작 — 본문의 `forceRefresh` 를 받는다. 응답은 `{ success, message }` | 관리자 |
| GET | `/api/servers/:id/loras/status` | 동기화 상태 조회 — 관리자와, 그 서버에 연결된 작업판을 열 수 있는 사용자. 실패 사유의 원문은 관리자에게만 싣는다 | 인증 |
| POST | `/api/workboards/:id/lora-models/refresh` | 작업판에 연결된 서버의 LoRA 동기화 시작 (위 서버 동기화가 시작하는 것과 같은 동기화). 열 수 있는 판이어야 하고, 응답은 `{ message, serverId, serverName }` | 관리자 |

### ComfyUI 커스텀 노드 API

| 메서드 | 경로 | 설명 |
|--------|------|------|
| GET | `/api/vcc/file-hash/ping` | 노드가 있는지와 버전 |
| GET | `/api/vcc/file-hash/{folder_type}/{filename}` | 파일 하나의 해시 — `folder_type` 은 `loras` · `checkpoints` · `diffusion_models` 등 ComfyUI 모델 폴더 |
| POST | `/api/vcc/file-hash/refresh/{folder_type}` | ComfyUI 의 파일 목록 캐시를 새로 읽게 한다 (동기화 시작 때 부른다) |
| GET | `/api/vcc/lora-hash/ping` · `/api/vcc/lora-hash/{filename}` | 옛 주소 (LoRA 전용) — 호환용 |

파일 하나의 응답:
```json
{ "success": true, "folder_type": "loras", "filename": "example.safetensors", "sha256": "7c6bad76eb54…" }
```

---

## 트러블슈팅

### 노드가 없다는 경고
1. `comfyui-vcc-file-hash` 폴더를 `ComfyUI/custom_nodes/` 에 둔다
2. ComfyUI 를 다시 시작한다
3. `/api/vcc/file-hash/ping` 으로 확인한다

### 동기화가 오래 걸림
- LoRA 가 많으면 해시 계산(파일 크기에 비례)과 Civitai 조회에 시간이 듭니다
- Civitai API 키를 넣으면 조회 간격이 짧아집니다
- 이미 받아 둔 파일은 캐시를 써서 다시 동기화가 빠릅니다

### 일부 LoRA 가 "미등록"으로 보임
SHA256 해시로 Civitai 를 찾으므로, Civitai 에 없거나 원본에서 바뀐 파일은 찾지 못합니다.

### 해시 계산 실패
ComfyUI 로그의 `[VCC File Hash] Error` 줄을 보고, 파일 권한 · 손상 여부를 확인합니다.

---

## 커스텀 노드 구조

```
comfyui-vcc-file-hash/
├── __init__.py     # API 엔드포인트 및 해시 계산
└── README.md       # 설치 가이드
```

노드는 확장자로 거르지 않습니다. 노드가 받는 모델 폴더 종류(`loras` · `checkpoints` · `diffusion_models` · `vae` · `upscale_models` 등, `ping` 응답의 `supported_folder_types`)에서 ComfyUI 가 찾는 파일이면 해시를 계산합니다.

---

## 참고 링크

- [Civitai API Documentation](https://developer.civitai.com/docs/api/public-rest)
- [ComfyUI Custom Nodes Guide](https://docs.comfy.org/development/custom-nodes/overview)

---

**마지막 업데이트**: 2026-12-13 (v5.0.1, VCC File Hash 노드 기준)
