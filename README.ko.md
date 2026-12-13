# Airlock MCP — Zero-RCE Bidirectional Data Airlock for Cloud AI ⇄ Local Coding Agents

> [English](./README.md) | **한국어**

클라우드 AI 앱(**Gemini 앱** 등 원격 MCP 클라이언트)과 로컬 코딩 에이전트(**T3 Code / Antigravity / Claude Code / Codex** 등) 사이를 안전하게 잇는 **Docker 기반 Zero-RCE 양방향 Pull & Push 데이터 에어락**입니다.

클라우드 AI에서 논의한 방향 문서·작업 브리프·데이터셋을 로컬 PC의 직접 노출 없이 전달하고, 로컬 에이전트가 실행한 결과·아티팩트·메시지를 다시 클라우드 AI로 넘겨 이어서 검토할 수 있습니다.

- **Zero-RCE 에어락**: Hub 컨테이너는 오직 `./data` 볼륨의 SQLite DB만 접근하며, 원격 PC 명령 실행·파일시스템 접근 기능이 없습니다.
- **Zero Dependencies (Hub)**: Node.js 24 내장 `node:http`, `node:crypto`, `node:sqlite`만으로 동작해 외부 npm 의존성이 0개입니다.
- **양방향 Pull & Push**:
  - **공통 이벤트 피드 + 커서 분리 `sync`**: 단조 증가 `seq` 이벤트 로그와 컨슈머별 커서(`sync_cursors`)로 예약 폴링과 메인 대화의 미읽음 상태(`unread`)가 충돌하지 않습니다.
  - **Remote → Local 실시간 Push**: 로컬 전용 SSE 스트림(`GET 127.0.0.1:8787/api/local/events`) + 경량 워처(`local-mcp/watch.py`).
  - **Local → 사용자 즉시 Push 알림**: 선택형 Outbound Webhook(`NOTIFY_WEBHOOK_URL` — Discord / Slack / ntfy / Generic JSON) + Gemini 예약 작업(Scheduled Actions) 연동.
- **이중 보안 잠금**: 로컬 전용 `/api/local/*`(SSE 포함) 엔드포인트는 Cloudflare Tunnel ingress와 Hub 서버 양쪽에서 모두 외부 접근을 `403` 차단합니다.
- **물리적 Kill Switch**: 원클릭 ON/OFF (`up.ps1`/`down.ps1` 또는 `up.sh`/`down.sh`)로 외부 HTTPS 접속을 즉시 완전 차단합니다.
- **크로스플랫폼 + 데이터 100% 로컬 소유**: Windows / macOS / Linux 모두 지원하며 모든 데이터는 로컬 `./data/hub.sqlite`에만 저장됩니다.

---

## 아키텍처

```text
 [클라우드 AI 앱: Gemini 웹 / 모바일 / Windows 등]
   │  ▲
   │  ├─ Pull / 예약 브리핑: HTTPS https://<your-domain>/mcp (OAuth 2.1 + PKCE S256, hub_sync)
   │  └─ Push(선택형 즉시 알림): Hub ──► NOTIFY_WEBHOOK_URL (Discord / Slack / ntfy / JSON)
   ▼  │
 [Cloudflare Tunnel]  (^/api/local 는 터널 단에서 403 차단)
   ▼
 ┌──────── Docker Compose (원클릭 ON / OFF Kill Switch) ────────────────┐
 │  1) cloudflared  ──►  hub:8787                                      │
 │  2) hub (Node 24 + 내장 SQLite, ./data 만 마운트, Zero-RCE)          │
 │     └─ events(seq) + sync_cursors + 로컬 전용 SSE (/api/local/events)│
 └─────────────────────────────────────────────────────────────────────┘
   ▲  │
   │  ├─ Push(실시간 수신): http://127.0.0.1:8787/api/local/events (watch.py SSE 구독)
   │  └─ Pull / Push(도구): http://127.0.0.1:8787/api/local/* (로컬 전용, CF 헤더 유입 시 403)
   ▼  │
 [로컬 코딩 에이전트: T3 Code / AGY / Claude Code / Codex (local-mcp/server.py)]
```

보안 설계 상세는 [SECURITY.md](./SECURITY.md)를 참고하세요.

---

## 디렉터리 구조

```text
airlock-mcp/
├── hub/                          # Zero-RCE Docker Hub (Node 24, 외부 npm 의존성 0)
│   ├── Dockerfile
│   ├── package.json
│   ├── src/
│   │   ├── server.mjs            # HTTP 라우터, OAuth/MCP/로컬 API & SSE 엔드포인트
│   │   ├── mcp.mjs               # Remote MCP Streamable HTTP (15개 도구)
│   │   ├── events.mjs            # 로컬 SSE 브로드캐스터 + 선택형 Outbound Webhook 알림
│   │   ├── oauth.mjs             # OAuth 2.1 + PKCE S256 + 5회 실패 잠금 승인 페이지
│   │   ├── db.mjs                # Node 내장 SQLite 스키마 (events, sync_cursors 포함)
│   │   └── crypto.mjs            # 토큰/해시/timing-safe 비교 유틸
│   └── test/
│       └── e2e.mjs               # End-to-End 통합 보안·양방향 Pull/Push 테스트
├── local-mcp/                    # 로컬 에이전트용 stdio MCP 서버 & SSE 워처 (Python + uv)
│   ├── server.py                 # 로컬 stdio MCP 서버 (16개 도구 + 민감 파일 업로드 차단)
│   ├── watch.py                  # 로컬 전용 실시간 SSE 워처 (Remote → Local Push 수신)
│   ├── pyproject.toml
│   ├── uv.lock
│   └── .env.example
├── cloudflared/
│   └── config.yml.example        # 이중 잠금 ingress 예시
├── docker-compose.yml
├── .env.example
├── setup-cloudflare.ps1 / .sh    # 최초 1회 자동 세팅 (시크릿 생성 + Cloudflare Tunnel + DNS)
├── up.ps1 / down.ps1 / status.ps1
├── up.sh / down.sh / status.sh   # macOS / Linux용 원클릭 스크립트
├── README.md                     # 영문 README
├── SECURITY.md
└── LICENSE
```

---

## 사전 준비

- **Docker Desktop** (또는 Docker Engine + Docker Compose v2)
- **Cloudflare 계정**과 본인 소유의 도메인 1개 (`cloudflared` CLI)
- **Python 3.11+ & [uv](https://docs.astral.sh/uv/)** (로컬 `local-mcp` 및 `watch.py` 실행용)
- *(선택)* **Node.js 24+** (호스트에서 직접 `npm test` E2E 테스트 실행 시)

---

## 빠른 시작

### 1) Windows (PowerShell)

```powershell
# cloudflared 설치 (미설치 시)
winget install --id Cloudflare.cloudflared -e

# 1) 랜덤 시크릿 생성 + Cloudflare 로그인 + 터널 생성 + DNS 연결 + config.yml 생성
.\setup-cloudflare.ps1 -Hostname mcp.yourdomain.com

# 2) Airlock Hub + Cloudflare Tunnel 켜기
.\up.ps1
```

일상 조작: `.\up.ps1` (켜기) / `.\down.ps1` (끄기·외부 완전 차단) / `.\status.ps1` (상태 확인)

### 2) macOS / Linux (Bash)

```bash
# cloudflared 설치 (macOS 예시)
brew install cloudflared

# 1) 랜덤 시크릿 생성 + Cloudflare 로그인 + 터널 생성 + DNS 연결 + config.yml 생성
./setup-cloudflare.sh --hostname mcp.yourdomain.com

# 2) Airlock Hub + Cloudflare Tunnel 켜기
./up.sh
```

일상 조작: `./up.sh` (켜기) / `./down.sh` (끄기·외부 완전 차단) / `./status.sh` (상태 확인)

> **Cloudflare 없이 단독 실행**: Tailscale Funnel이나 개인 리버스 프록시(Caddy/Nginx)를 쓰고 싶다면 `.env`와 `local-mcp/.env`만 작성한 뒤 `docker compose up -d --build hub`로 Hub 컨테이너(`127.0.0.1:8787`)만 실행할 수 있습니다. (단, 외부 프록시에서 `/api/local/*` 경로를 반드시 403 차단하세요.)

---

## 클라이언트 연결 및 양방향 Push/Pull 활용

### 1) Gemini 앱 (원격 MCP 커넥터)

1. Gemini 앱에서 **맞춤설정 → 커넥터 → `+ 맞춤` → 추가 설정**으로 이동합니다.
2. `setup-cloudflare` 실행 시 출력된 값(또는 `.env` 파일)을 입력합니다.
   - **MCP 서버 URL**: `https://mcp.yourdomain.com/mcp`
   - **클라이언트 ID**: `.env`의 `OAUTH_CLIENT_ID`
   - **클라이언트 비밀번호**: `.env`의 `OAUTH_CLIENT_SECRET`
3. **다음**을 눌러 열리는 OAuth 승인 페이지에서 `.env`의 `OWNER_PASSWORD`를 입력해 승인합니다.

*(다른 원격 MCP 클라이언트를 붙일 때는 `.env`의 `ALLOWED_REDIRECT_DOMAINS`에 해당 클라이언트의 공식 OAuth 리다이렉트 도메인을 추가하세요.)*

### 2) 로컬 코딩 에이전트 (T3 Code / Antigravity / Claude Code / Codex 등)

stdio MCP 서버로 `local-mcp/server.py`를 등록합니다.

```json
{
  "mcpServers": {
    "airlock-mcp": {
      "command": "uv",
      "args": [
        "--directory",
        "/path/to/airlock-mcp/local-mcp",
        "run",
        "server.py"
      ]
    }
  }
}
```

### 3) 로컬 실시간 Push 수신 (`watch.py` — Remote → Local)

원격 AI 앱에서 방향 문서·작업·메시지를 올릴 때 로컬 터미널에서 즉시 Push 이벤트를 받을 수 있습니다.

```bash
# 원격 AI가 Push한 이벤트만 실시간 구독 + 알림음
uv --directory local-mcp run watch.py --bell

# 커서를 파일에 저장해 재연결 시 놓친 이벤트 자동 재생 (JSON 라인 출력)
uv --directory local-mcp run watch.py --cursor-file .watch-cursor --json
```

### 4) 선택형 즉시 Webhook 알림 (Local → 사용자 폰/PC)

`.env`에 `NOTIFY_WEBHOOK_URL`을 설정하면 로컬 에이전트가 결과(`result.pushed`)·메시지(`message.posted`)·방향(`direction.updated`)·작업 상태(`task.updated`)를 Push하는 즉시 알림을 보냅니다. (미설정 시 외부 전송 0회)

```env
NOTIFY_WEBHOOK_URL=https://discord.com/api/webhooks/...   # Discord / Slack / ntfy / Generic JSON 자동 감지
NOTIFY_WEBHOOK_FORMAT=auto                                # auto | discord | slack | ntfy | generic
NOTIFY_WEBHOOK_ACTORS=local                               # 기본값: 로컬 에이전트가 올린 이벤트만 알림
NOTIFY_WEBHOOK_EVENTS=result.pushed,message.posted,direction.updated,task.updated
```

### 5) Gemini 예약 작업(Scheduled Actions) 추천 프롬프트

데이터 동기화 자체는 로컬 에이전트 ↔ Airlock Hub(SQLite) 사이에서 실시간으로 유지되므로, Gemini 예약 작업은 **하루 2~4회 체크포인트 브리핑**으로 가볍게 쓰는 것을 권장합니다. `hub_sync`에 전용 `consumer` 커서를 주면 중복 알림 없이 새 이벤트만 요약하고 **메인 대화의 `unread` 상태도 건드리지 않습니다.**

```text
Airlock MCP의 최신 상태만 읽기 전용으로 요약해 줘.
1. hub_sync(consumer="remote-scheduled", only_other_actor=true, advance_cursor=true)를 호출해.
2. 반환된 events가 0건이면 추가 도구 호출 없이 "신규 허브 업데이트 없음" 한 줄로만 답해.
3. 새 이벤트가 있으면 필요 시 get_result 또는 pull_messages(only_unread=true, mark_read=false)로 상세를 확인해 핵심 수치와 의사결정 필요 항목만 5줄 이내로 요약해 줘.
4. 주의: create_task_brief, save_direction, post_message, put_artifact, delete_artifact 등 쓰기 도구는 절대 호출하지 말고, pull_messages/pull_results 호출 시에도 mark_read=false를 유지해.
```

---

## 제공 도구 목록

### 원격 AI 측 Remote MCP (15개)

| 카테고리 | 도구명 | 설명 |
| --- | --- | --- |
| 상태·동기화 | `hub_status`, `hub_sync` | 현황 요약(`latest_event_seq` 포함) 및 컨슈머 커서 기반 증분 이벤트 동기화 |
| 방향 문서 | `save_direction`, `list_directions`, `get_direction` | 공유 스펙/로드맵 마크다운 저장(버전 자동 증가)·조회 |
| 아티팩트 | `put_artifact`, `list_artifacts`, `get_artifact`, `delete_artifact` | JSON/CSV/마크다운/코드 업로드(최대 20MB)·청크 분할 읽기 |
| 메시지 | `post_message`, `pull_messages` | 토픽별 양방향 토론 메시지 및 읽음 상태 관리 |
| 작업·결과 | `create_task_brief`, `list_tasks`, `pull_results`, `get_result` | 로컬 에이전트용 작업 브리프 등록 및 실행 결과 수신 |

### 로컬 에이전트 측 stdio MCP (16개)

| 카테고리 | 도구명 | 설명 |
| --- | --- | --- |
| 상태·동기화 | `airlock_status`, `airlock_sync` | 허브 현황 확인 및 컨슈머 커서 기반 증분 이벤트 동기화 |
| 방향 문서 | `airlock_list_directions`, `airlock_get_direction`, `airlock_update_direction` | 공유 방향 문서 목록·읽기·업데이트 |
| 아티팩트·파일 | `airlock_list_artifacts`, `airlock_get_artifact`, `airlock_put_artifact`, `airlock_upload_file`, `airlock_download_artifact`, `airlock_delete_artifact` | 아티팩트 조회·업로드·로컬 파일 업로드(민감 파일 차단)·로컬 파일 저장 |
| 메시지 | `airlock_post_message`, `airlock_pull_messages` | 원격 AI와 토픽별 메시지 주고받기 |
| 작업·결과 | `airlock_list_tasks`, `airlock_update_task_status`, `airlock_push_result` | 작업 상태 업데이트 및 실행 결과/데이터 푸시 |

---

## E2E 테스트 실행

Node.js 24+와 `uv`가 설치되어 있다면 로컬 임시 SQLite DB와 로컬 mock Webhook 서버로 전체 보안·OAuth 2.1 PKCE·양방향 Pull/Push 파이프라인을 검증할 수 있습니다.

```bash
cd hub
npm test
```

검증 항목:
1. `/health` 상태 및 `CF-Ray` 헤더 유입 시 `/api/local/*`(SSE `/api/local/events` 포함) 403 차단
2. Dynamic Client Registration(`403`) 및 비허용 `redirect_uri`(`400`) 차단
3. OAuth 2.1 + PKCE `S256` + 긴 `state`(1500+ chars) 토큰 발급
4. Remote MCP `put_artifact` → 로컬 stdio `local-mcp` `airlock_download_artifact` / `airlock_upload_file` → Remote MCP `get_artifact` 양방향 왕복
5. `hub_sync` / `airlock_sync` 커서 분리 검증 (예약 작업 커서 전진 시 메인 대화 `unread_results_for_remote` 보존)
6. 로컬 전용 SSE(`/api/local/events`) 실시간 이벤트 수신
7. Outbound Webhook (`NOTIFY_WEBHOOK_URL`) 필터링 및 로컬 결과 Push 즉시 알림 수신
8. `OWNER_PASSWORD` 5회 연속 실패 시 `429` 잠금 동작

---

## 라이선스

[MIT](./LICENSE)
