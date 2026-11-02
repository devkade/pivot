# Hermes Agent 아키텍처 구조 독립 검증

검증 대상은 같은 디렉터리의 `architecture.md`다. 기준 커밋은 `63d0b94120027d487c9a5235b9ec64b696af1b26`이다.

## 범위와 방법

- SHA 게이트: `git -C /tmp/ragna-github-research/hermes-agent rev-parse HEAD`가 기준 커밋과 정확히 일치했다.
- 근거는 checkout 안의 소스, docs, 설정, 테스트 파일로만 한정했다. 웹과 외부 문서는 쓰지 않았다.
- checkout은 읽기만 했다. 설치, 빌드, 테스트 실행, 스크립트 실행은 하지 않았다. 테스트 파일은 읽었지만 실행하지 않았으므로 테스트 assertion 근거는 "읽은 내용"일 뿐이고 통과 여부를 뜻하지 않는다.
- 근거 종류는 문장에서 나눠 적었다. **문서상 의도**는 docstring과 주석, **reachable source path**는 정의와 호출 위치, **테스트 assertion**은 읽은 테스트 내용이다.
- 부정 주장은 "inspected paths에서 확인되지 않음"으로만 적었다.
- 구조와 README 주장에서 RAM, 성능, 보안 보장은 도출하지 않았다.
- 라벨 정의: **확인**은 주장이 읽은 근거와 맞다. **반박**은 근거가 주장과 다르며 반대 근거 링크를 붙였다. **한정**은 근거는 있으나 범위나 표현이 주장보다 좁거나 넓다. **미해결**은 이 검증에서 근거를 얻지 못했다.
- 파일 수, LOC, edge 수 행은 `architecture-deps.json` 측정값이라 GitHub 링크가 없다. 이 행들은 측정값으로만 확인했다고 표시했다.

## 주요 주장 판정

### 컴포넌트 표 (25 unit)

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| C1 | @hermes/bootstrap-installer, 28 files / 9174 LOC, 진입점 app.tsx·main.tsx | **한정** | 측정값 | main.tsx는 측정 entrypoint로 확인. app.tsx 존재는 읽지 않았다. 책임 설명의 근거는 측정값뿐이다. |
| C2 | @hermes/ink, 162 files / 31822 LOC | **확인** | 측정값 | 일치. |
| C3 | @hermes/root-tests, 40 files / 6954 LOC, 진입점 없음 | **확인** | 측정값 | `entrypoints: []`와 일치. |
| C4 | @hermes/shared, 42 files / 12438 LOC, desktop·web 공용 타입과 JSON-RPC 상수 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/lib/gateway-rpc.ts#L1-L11 | 링크는 desktop 쪽 소비처다. shared 쪽 정의 위치는 읽지 않았다. |
| C5 | acp_adapter, 14 files / 4515 LOC, 진입점 `__main__.py`, 세션마다 AIAgent 생성 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220 | `main`과 `AIAgent(**kwargs)` 생성 위치를 확인했다. `__main__.py` 존재는 측정으로 확인했다. |
| C6 | agent, 346 files / 137090 LOC, 진입점 `agent/lsp/cli.py` | **반박** (R2) | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/lsp/cli.py#L1-L3 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559 | `agent/lsp/cli.py`의 docstring은 `hermes lsp` 서브커맨드 핸들러라고 적는다. 프로세스 진입점은 `[project.scripts]`의 세 개뿐이다. |
| C7 | cron, 40 files / 18745 LOC, tick()이 due job을 고르고 run_job이 AIAgent를 만든다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler_tick.py#L33-L33 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2526-L2526 | `AIAgent(` 생성(L2468)은 `run_job`(L2526)보다 앞의 다른 함수에 있다. tick → run_job → AIAgent 연쇄는 확인하지 않았다. |
| C8 | evals, 165 files / 22535 LOC | **확인** | 측정값 | 일치. |
| C9 | gateway, 184 files / 96630 LOC, GatewayRunner와 플랫폼 adapter | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run.py#L3353-L3353 | `class GatewayRunner(` 정의를 확인했다. |
| C10 | hermes (apps/desktop), 3775 files / 843240 LOC, 진입점 main.ts 외 49개 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L1949-L1952 | LOC는 테스트와 fixture를 포함한다(JSON `notes`). "외 49개"는 확인하지 않았다. |
| C11 | hermes_cli, 677 files / 276699 LOC, 진입점 main.py와 proxy/cli.py | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/proxy/cli.py#L1-L1 | `hermes_cli/main.py`는 `hermes` 스크립트 진입점이다. `proxy/cli.py`는 `hermes proxy` 서브커맨드 핸들러이므로 진입점 열에 함께 두기 어렵다. |
| C12 | hermes_platform, 13 files / 1645 LOC | **확인** | 측정값 | 일치. |
| C13 | hermes-tui, 375 files / 74102 LOC, tui_gateway 자식 프로세스 구동 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459 | `spawn` 호출 위치를 확인했다. |
| C14 | optional-skills, 177 files / 65347 LOC | **확인** | 측정값 | 일치. |
| C15 | plugins, 227 files / 77605 LOC, discover_and_load | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1279-L1279 | 함수 위치를 확인했다. |
| C16 | pm, 51 files / 12552 LOC, Python 환경·패키지 관리(uv 래핑) | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L742-L748 | banned-api 메시지가 uv 경로를 막는다. "uv 래핑"은 이 메시지에서 읽은 설명이다. |
| C17 | providers, 2 files / 1144 LOC | **확인** | 측정값 | 일치. |
| C18 | root, 54 files / 33809 LOC, run_agent.py의 AIAgent, 진입점 cli.py | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214 | `class AIAgent(` 정의를 확인했다. |
| C19 | scripts, 152 files / 43633 LOC | **확인** | 측정값 | 일치. |
| C20 | skills, 53 files / 11970 LOC | **확인** | 측정값 | 일치. |
| C21 | tests, 5950 files / 1342736 LOC | **확인** | 측정값 | 일치. 테스트는 읽기만 했다. |
| C22 | tools, 350 files / 124945 LOC, registry, terminal environments, delegate, MCP client | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/registry.py#L666-L666 | `register` 위치를 확인했다. delegate와 MCP는 아래 T8, DL1에서 따로 확인했다. |
| C23 | tui_gateway, 106 files / 43764 LOC, JSON-RPC dispatcher(stdio 또는 /api/ws), 세션별 AIAgent | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2656-L2685 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701 | `_make_agent`(L2656)와 `/api/ws` route(L701)를 확인했다. |
| C24 | web, 223 files / 61410 LOC, 브라우저 dashboard SPA | **확인** | 측정값 | 일치. |
| C25 | website, 22 files / 7541 LOC, 문서 사이트 | **확인** | 측정값 | 일치. |

### 병합 메모와 unit 수

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| R1 | 병합 메모: "JSON의 27개 unit을 모두 표에 남겼다" | **반박** (R1) | 반대 근거: 로컬 측정 파일 `architecture-deps.json`의 `units` 배열, 길이 25 | 표 행은 25개다. 이 반대 근거는 GitHub 링크로 대응할 소스가 checkout에 없어 측정 파일 경로로 적었다. |

### 프로세스 토폴로지 (process topology 표)

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| T1 | Desktop renderer → Electron main, IPC invoke | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/preload.ts#L39-L44 | `getConnection`에서 `ipcRenderer.invoke('hermes:connection')`를 확인했다. main 쪽 handler는 SQ1에서 다룬다. |
| T2 | Electron main → Python backend, `hermes serve` 자식 프로세스 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/backend-command.ts#L1-L8 | 헤더 주석(문서상 의도)이 `hermes serve` 실행을 말한다. spawn 래퍼 `spawnOwnedBackend`는 심볼 기계 검사로만 확인했다. |
| T3 | Desktop renderer → Python backend, WebSocket `/api/ws` | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L8108-L8112 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/app/gateway/hooks/use-gateway-boot.ts#L1518-L1527 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701 | 서버 route는 `chat_ws.py`에서 확인했다. Electron main이 `buildGatewayWsUrlWithTicket`으로 `/api/ws` URL을 만들어 renderer에 넘기고, `use-gateway-boot.ts`가 그 URL로 `gateway.connect(wsUrl)`를 호출하는 경로를 읽었다. 다만 `gateway.connect` 본체가 `new WebSocket`을 여는 파일은 찾지 못했다(`apps/desktop/src` non-test 검색에서 확인되지 않음). 따라서 간선의 연결 지점은 한정이다. |
| T4 | Node TUI → tui_gateway.entry, spawn + stdio 줄 단위 JSON | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L36-L54 | spawn은 확인했다. 줄 단위 JSON 프레이밍은 읽지 않았다. `_close_rpc_stdin_on_exec`는 stdin을 닫는 함수이며 프로토콜 정의가 아니다. |
| T5 | tui_gateway → dashboard sidebar, WS publisher(선택) | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L57-L63 | `HERMES_TUI_SIDECAR_URL`로 켜지는 publisher는 확인했다. 수신 측 "dashboard sidebar"는 확인하지 않았다. |
| T6 | ACP client → acp_adapter, stdio ACP | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220 | `main` 진입점은 확인했다. stdio 전송은 본문을 읽지 않았다. |
| T7 | 메시징 플랫폼 → gateway, adapter별 플랫폼 API | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917 | `BasePlatformAdapter` 클래스 정의만 확인했다. 플랫폼 API 호출 경로는 확인하지 않았다. |
| T8 | AIAgent → MCP 서버, stdio / Streamable HTTP / SSE | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L10 | 모듈 docstring(문서상 의도)이다. transport 분기 코드는 읽지 않았다. |
| T9 | AIAgent → 모델 provider, transport 모듈(anthropic, codex, chat_completions, bedrock) | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18 | `_TRANSPORT_MODULES` 존재를 확인했다. 나열된 네 이름은 읽지 않았다. |
| T10 | AIAgent tools → sandbox/원격 환경, subprocess, Docker, Modal 등 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/base.py#L225-L225 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/docker.py#L623-L623 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/modal.py#L130-L130 | 클래스 존재를 확인했다. subprocess 실행 경로는 확인하지 않았다. |

### 프로세스 목록과 호출 경로

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| P1 | Python backend는 FastAPI app이다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_server.py#L366-L366 | `app = FastAPI` 심볼 기계 검사 통과. |
| P2 | gateway가 profile별 cron tick을 소유한다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run.py#L1647-L1647 | `_cron_tick_profile_homes` 심볼 기계 검사 통과. |
| P3 | Classic CLI는 `hermes`와 `hermes-agent` 스크립트다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559 | 설정을 직접 읽었다. |
| DL1 | delegate_task의 child AIAgent는 같은 프로세스 안의 instance다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/delegate_tool.py#L274-L274 | `child = AIAgent(` 호출 위치로 확인했다. `tools/delegate_tool.py`에서 subprocess·Popen·Thread 패턴은 inspected paths에서 확인되지 않음. 문서가 든 `run_agent.py` L1330-L1344는 필드 정의라 호출 경로 근거가 아니다. report.md와 같은 결론이라는 부분은 읽지 않았다. |

### 골격 시퀀스

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| SQ1 | Electron main 쪽 `hermes:connection` handler는 `main.ts` L1217-L1218 | **반박** (R3) | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15480 | L1217-L1218은 `hermes:get-remote-display-reason`과 `hermes:embed-host:origin` handler다. `hermes:connection` handler는 L15478에 있다. |
| SQ2 | B 참여자: `/api/ws` JSON-RPC sidecar | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701 | 파일 주석과 route 정의를 확인했다. |
| SQ3 | B → T: in-process tui_gateway에 dispatch | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2681 | 주석(문서상 의도)이 desktop chat이 in-process `/api/ws` gateway를 쓴다고 적는다. chat_ws.py에서 tui_gateway 서버 모듈로 가는 호출은 읽지 않았다. |
| SQ4 | A 참여자: `_make_agent`와 `AIAgent` 생성 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2656-L2685 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214 | 두 위치 모두 확인했다. |
| SQ5 | P 참여자: `get_transport`로 모델 provider 호출 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L1-L18 | `get_transport` 심볼 기계 검사 통과. |
| SQ6 | `hermes:connection`이 backend URL과 token을 돌려준다 | **미해결** | 없음 | handler 본문을 읽지 않았다. 문서가 이름과 preload 사용처에서 추론한다고 적은 것은 맞다. |
| PR1 | renderer는 backend의 JSON-RPC를 쓴다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/lib/gateway-rpc.ts#L1-L11 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/app/gateway/hooks/use-gateway-boot.ts#L1518-L1527 | `gateway-rpc.ts`는 JSON-RPC 상수만 정의한다. renderer의 WS 연결은 T3처럼 `use-gateway-boot.ts`에서 `gateway.connect(wsUrl)`로 시작하는 경로를 읽었다. 전송 본체는 확인하지 못했다. |

### 구조적 관찰 (트레이드오프 목록)

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| S-1 | AIAgent를 다섯 진입점(tui_gateway, gateway turn, API server, ACP, cron)이 각자 생성한다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2685-L2685 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_turn.py#L2460-L2460 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/api_server.py#L2412-L2412 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/session.py#L571-L571 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468 | 다섯 생성 위치를 확인했다. "executor는 하나"는 해석이다. |
| S-2 | agent는 별도 worker가 아니라 host 프로세스 안에 산다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2688 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459 | TUI 쪽 spawn은 확인했다. desktop 쪽은 T3가 미해결이라 전체 경로가 완결되지 않는다. |
| S-3 | gateway 턴은 상한 없는 thread-per-turn이다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/turn_executor.py#L9-L17 | 클래스 docstring(문서상 의도)이다. 실제 호출 연결은 읽지 않았다. |
| S-4 | 상태는 SQLite 파일 중심이고 프로세스마다 분산 소유된다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_state.py#L178-L178 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L96 | 기본 DB 경로는 확인했다. "프로세스마다 각자 연다"는 DS2에서 미해결이다. |
| S-5 | Python 계층 경계는 거의 강제되지 않는다. 규칙으로 막힌 것은 pm 내부 API 하나다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L740-L751 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/eslint.config.mjs#L19-L36 | TID251 설정과 pm 예외는 확인했다. 나머지 ruff 설정(L717-L724)은 읽지 않아 "거의 강제되지 않는다"의 범위는 확인하지 못했다. |
| S-6 | 확장 seam은 tool registry, plugin manager, MCP client 세 곳이다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/registry.py#L666-L666 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1153-L1153 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L10 | 세 위치를 확인했다. BasePlatformAdapter와 BaseEnvironment는 T7, T10에서 확인했다. |
| S-7 | TUI와 desktop이 같은 JSON-RPC 서버를 transport만 바꿔 공유한다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L21-L23 ; https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701 | chat_ws.py 주석(문서상 의도)은 같은 dispatch surface라고 적는다. desktop→backend 연결(T3)이 미해결이라 공유 경로는 확정하지 못한다. |

### 의존 방향과 측정 (deps JSON)

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| D-1 | 141 edge 중 40개를 그렸고 101개를 버렸다 | **한정** | 측정값 | 141 - 40 = 101로 산술은 맞다. 다만 '버렸다'의 기준이 두 개다. 테스트성 unit edge 제외로 33개가 빠지고, 나머지 68개는 개수 상한 40으로 잘렸다. |
| D-2 | 가장 무거운 원 edge는 `tests → hermes_cli` 5477이다 | **확인** | 측정값 | 일치. |
| D-3 | 18개 unit으로 된 강결합 SCC가 하나 있다 | **확인** | 측정값 | `cycles`가 길이 18인 SCC 하나를 보고한다. 구성원도 문서 목록과 일치한다. |
| D-4 | 역방향 edge: agent→hermes_cli 463, tools→hermes_cli 284, tools→gateway 124, root→hermes_cli 97 | **확인** | 측정값 | 네 값 모두 일치. |
| D-5 | JS 쪽은 단방향이다: hermes→@hermes/shared 211, hermes-tui→@hermes/ink 124 | **확인** | 측정값 | 일치. |
| D-6 | Rust(`apps/desktop/src-tauri`) import는 측정에서 빠졌다 | **확인** | 측정 스크립트 주석 | 스크립트 주석이 cargo import 미추적을 적는다. |
| D-7 | 의도된 계층은 UI → 진입점 → 실행 코어 → agent/tools/providers다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214 | 문서가 추정이라고 밝혔다. 순환(D-3)과 역방향 edge(D-4)가 이 계층과 맞지 않으므로 추정임을 유지하고 순환을 함께 적어야 한다. |
| D-8 | import-linter, tach 같은 import 경계 도구 설정은 inspected paths에서 확인되지 않음 | **확인** | 없음 | inspected paths에서 확인되지 않음. 저장소의 pyproject, tests와 node_modules를 제외한 검색에서 해당 도구 흔적이 없었다. 부정 주장은 이 범위로만 적는다. |
| D-9 | SCC에는 lazy·함수 내부 import가 섞였을 수 있다 | **확인** | 측정 스크립트 | 문서가 가능성으로만 적었다. 측정 방식상 함수 내부 import도 잡힌다. 런타임 load 순서는 확인하지 않았다. |
| D-10 | 토폴로지 병합 메모의 제외 목록(tests, root-tests, evals, scripts, website, skills, optional-skills) | **한정** | 측정값 | 의존 그래프 절은 테스트성 unit(tests, @hermes/root-tests, evals)만 빼고 scripts 간선(60, 47)을 그린다. 제외 기준이 두 절에서 다르다. |

### 데이터 저장소와 외부 서비스

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| DS1 | `~/.hermes/state.db` 기본 경로는 `get_hermes_home()/"state.db"`다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_state.py#L178-L178 | 읽어서 확인했다. |
| DS2 | AIAgent를 품은 모든 프로세스(backend, gateway, TUI gateway, ACP, cron)가 각자 state.db를 연다 | **미해결** | 없음 | 각 프로세스의 열기 경로를 모두 읽지 않았다. 다이어그램의 `Agent --> DB` 간선도 같은 이유로 미해결이다. |
| DS3 | async_delegations ledger는 state.db에 있고 detached delegation을 띄운 프로세스가 소유한다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L96 | ledger 위치는 확인했다. 소유 프로세스는 확인하지 않았다. |
| DS4 | kanban.db는 `hermes_cli/kanban_db*.py`가 소유한다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/kanban_db.py#L1-L3 | 모듈 docstring을 확인했다. `kanban.db` 파일명은 읽지 않았다. |
| DS5 | `~/.hermes/config.yaml`(MCP 서버 목록)을 각 프로세스가 읽는다 | **한정** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L4 | docstring이 config 경로를 말한다. "각 프로세스가 읽는다"는 확인하지 않았다. |
| DS6 | 모델 provider API는 agent/transports가 맡는다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18 | 일치. |
| DS7 | 메시징 플랫폼 API는 gateway adapter가 맡는다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917 | adapter 기반 클래스를 확인했다. |
| DS8 | sandbox 공급자는 tools/environments에 있다 | **확인** | https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/vercel_sandbox.py#L163-L163 | Vercel 구현 클래스 존재를 확인했다. 나머지 공급자는 T10으로 본다. |
| DS9 | report.md가 적은 gateway shutdown 시 SessionDB close 건너뛰기 분기가 이 구조와 맞는다 | **미해결** | 없음 | report.md는 이 검증의 입력이 아니었고 읽지 않았다. |

### 다이어그램의 추가 간선

| ID | 주장 | 라벨 | 근거 링크 | 비고 |
|---|---|---|---|---|
| M1 | `Browser (web dashboard SPA) → Backend HTTP and WS` | **미해결** | 없음 | web/src/main.tsx는 측정 entrypoint다. 클라이언트가 backend에 HTTP와 WS로 연결하는 코드는 읽지 않았다. |

## deps 재현

- 명령: `node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/hermes-agent/architecture-deps.mjs /tmp/ragna-github-research/hermes-agent > /tmp/sb-verify-hermes-agent.json`
- 결과: 종료 코드 0, stderr 없음, 출력 23423 bytes.
- `cmp /tmp/sb-verify-hermes-agent.json /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/hermes-agent/architecture-deps.json`: 종료 코드 0, 출력 없음. **두 파일은 identical**이다.
- 같은 재실행을 두 번 했고 두 번 모두 동일했다.

## 링크 점검

- architecture.md 안의 GitHub 링크: 84개, 고유 URL 53개.
- 커밋 불일치: 0개. 파일 없음: 0개. 줄 범위 밖: 0개. 깨진 링크: 0개.
- 기계 검사(심볼 토큰이 인용 구간 안에 있는지)에서 11개가 걸렸다. 전부 직접 읽어 확인했다. 그중 `hermes_cli/main.py` L2680-L2690, L2680-L2681, L2680-L2688은 주석 설명이고, `ui-tui/src/gatewayClient.ts` L455-L459는 spawn 줄 위치다. `tools/mcp_tool.py` L1-L10(3건)과 L1-L4는 모듈 docstring이다. `run_agent.py` L1330-L1344는 필드 정의다. `pyproject.toml` L740-L751은 banned-api 규칙이고, `hermes_cli/kanban_db.py` L1-L3는 모듈 docstring이다. 전부 문서 표현과 설명 문구의 문제이며 줄 위치는 맞다.
- 이 검증에서 새로 붙인 링크는 같은 방식으로 기계 검사를 통과했다.

## 수정 권고

각 항목은 그대로 교체할 수 있는 문구다.

**반박**

- R1 (병합 메모): "JSON의 25개 unit을 모두 표에 남겼다."
- R2 (C6, agent 진입점): 진입점 열을 "측정상 entrypoint `agent/lsp/cli.py`(`hermes lsp` 서브커맨드 핸들러이며 프로세스 진입점이 아니다)"로 바꾼다.
- R3 (SQ1): M 쪽 handler 링크를 "[`apps/desktop/electron/main.ts` `ipcMain.handle('hermes:connection')` #L15478-L15480](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15480)"로 바꾸고, L1217-L1218 링크는 지운다.

**한정**

- C1: "진입점은 측정상 `apps/bootstrap-installer/src/main.tsx`다. `app.tsx`는 확인하지 않았다."
- C4: "링크는 desktop 소비처이며 shared 정의 위치는 확인하지 않았다. 'desktop이 쓰는 JSON-RPC 상수(shared 정의는 미확인)'로 적는다."
- C7: "`cron/scheduler.py`의 `AIAgent` 생성(L2468)은 `run_job`(L2526) 위의 함수에 있다. 'tick → run_job → AIAgent' 연쇄는 확인하지 않았다고 적는다."
- C10: "LOC 843240은 테스트와 fixture를 포함한 측정값이다. 진입점 개수는 확인하지 않았다."
- C11: "진입점은 `hermes_cli/main.py`다. `hermes_cli/proxy/cli.py`는 `hermes proxy` 서브커맨드 핸들러이므로 진입점 열에서 뺀다."
- T4: "Node TUI는 `tui_gateway.entry`를 spawn한다(`gatewayClient.ts` L455-L459). 줄 단위 JSON 프레이밍은 확인하지 않았다."
- T5: "`HERMES_TUI_SIDECAR_URL`이 설정되면 tui_gateway는 emit을 WS로도 보낸다(`entry.py` L57-L63). 수신 측 sidebar는 확인하지 않았다."
- T6: "ACP 클라이언트는 `acp_adapter/entry.py`의 `main`(L163-L220)이 띄운 서버와 통신한다. stdio 전송은 확인하지 않았다."
- T7: "`BasePlatformAdapter`(`base.py` L1917)가 adapter 기반 클래스다. 플랫폼별 API 호출은 확인하지 않았다."
- T9: "`agent/transports/__init__.py`의 `_TRANSPORT_MODULES`(L18)가 transport 모듈 목록을 둔다. 나열된 네 이름은 확인하지 않았다."
- T10: "`BaseEnvironment`(`base.py` L225)와 Docker, Modal 구현 클래스가 있다. subprocess 실행 경로는 확인하지 않았다."
- SQ3: "`hermes_cli/main.py` 주석(L2680-L2681)은 desktop chat이 in-process `/api/ws` gateway를 쓴다고 적는다(문서상 의도). chat_ws.py에서 tui_gateway로 가는 호출은 확인하지 않았다."
- PR1: "renderer는 `apps/desktop/src/lib/gateway-rpc.ts`에 JSON-RPC 상수를 둔다(L1-L11). 전송 경로는 확인하지 않았다."
- S-2: "TUI에서 tui_gateway는 Node TUI의 자식 프로세스다(`gatewayClient.ts` L455-L459). desktop에서 agent가 backend 프로세스 안에 있다는 문장은 T3가 확인된 뒤에만 쓴다."
- S-4: "state.db 기본 경로는 `hermes_state.py` L178에 있다. 여러 프로세스가 각자 여는지는 확인하지 않았다."
- S-5: "TID251 banned-api는 `pm` 내부 import를 막는다(`pyproject.toml` L740-L751). 저장소 전체의 경계 강제 정도는 pyproject의 나머지 lint 설정을 확인한 뒤 쓴다."
- S-7: "chat_ws.py 주석은 같은 tui_gateway dispatch surface를 쓴다고 적는다(문서상 의도). desktop은 Electron main이 만든 `/api/ws` URL로 연결하는 경로까지 읽었다. 공유 여부의 최종 확인(gateway.connect 본체)은 미해결이다."
- D-7: "의도된 계층은 추정이다. 순환(SCC 18개)과 역방향 edge가 이 계층과 맞지 않으므로 '순환이 있어 계층이 단순하지 않다'를 함께 적는다."
- D-1: "그래프는 테스트성 unit edge를 뺀 뒤 개수 기준 상위 40개만 그렸다. 전체 141개 중 나머지 101개는 이 기준으로 빠졌다."
- DL1: "delegate_task의 child는 `tools/delegate_tool.py` L274의 `AIAgent(` 호출로 만들어지며 같은 프로세스 안의 instance다. subprocess·Popen·Thread 패턴은 inspected paths에서 확인되지 않음."
- D-10: "토폴로지 제외 목록은 process topology 절에만 적용된다. 의존 그래프는 테스트성 unit(tests, @hermes/root-tests, evals)만 뺀다."
- DS3: "async_delegations ledger는 `tools/async_delegation.py` L96의 state.db ledger다. 소유 프로세스는 확인하지 않았다."
- DS4: "kanban 모듈은 `hermes_cli/kanban_db.py`다(docstring L1-L3). 파일명 `kanban.db`는 확인하지 않았다."
- DS5: "`tools/mcp_tool.py` docstring은 `~/.hermes/config.yaml`에서 MCP 서버를 읽는다고 적는다. 각 프로세스가 읽는다는 부분은 확인하지 않았다."

## 미해결

- T3, PR1 일부: `gateway.connect(wsUrl)`의 본체(renderer 쪽 `new WebSocket` 호출 위치). non-test `apps/desktop/src` 검색에서 확인되지 않음. 이 항목이 확정되기 전까지 renderer→backend 간선의 전송 단계와 desktop 경로 전체(S-2, S-7)는 완결되지 않는다.
- SQ6: `hermes:connection` handler 본문. URL과 token을 돌려주는지 확인하지 않았다.
- DS2, M1: 프로세스별 state.db 열기 경로와 web dashboard의 backend 연결. 읽지 않았다.
- DS9: report.md의 gateway shutdown 분기. 이 검증의 입력이 아니었다.
- R1 반대 근거: GitHub 링크로 대응할 소스가 checkout에 없어 로컬 측정 파일 경로로 적었다.
- `pyproject.toml` L717-L724의 나머지 ruff 설정은 읽지 않았다(S-5 한정의 원인).
- architecture.md 자체가 미검토로 남긴 범위: `apps/desktop/src-tauri` Rust 코드, `hermes:connection` handler 본문과 `backend-*.ts` 재시작·소유권 로직, `hermes_platform` resolver와 `plugins/platforms/photon/sidecar`, `hosted_room_*`·`compute_host*` 모듈, state.db 동시 쓰기의 잠금 동작.
- 테스트는 읽기만 했고 실행하지 않았다. 이 문서의 어떤 주장도 테스트 통과에 근거하지 않는다.
