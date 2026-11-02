# Hermes Agent 아키텍처 구조

## 커밋과 범위

- 저장소: `NousResearch/hermes-agent`, 커밋 `63d0b94120027d487c9a5235b9ec64b696af1b26`. 로컬 checkout `/tmp/ragna-github-research/hermes-agent`의 `git rev-parse HEAD`가 이 SHA와 일치했다.
- 읽은 것: `architecture-deps.json`(측정 import graph), 같은 디렉터리의 `report.md`, `verification.md`, 그리고 아래에 인용한 source/config 파일. 행동(behavior) 분석은 기존 보고서가 다뤘고 이 문서는 구조만 다룬다.
- 아무것도 실행하지 않았다. 설치, 빌드, 테스트, 스크립트 실행 없음. 테스트 파일은 읽기만 했다.
- 근거 구분: **문서상 의도**(docstring/주석), **reachable source path**(호출 경로), **테스트 assertion**(읽었으나 실행하지 않음)을 문장에서 구분한다. LOC는 deps JSON 측정값이며 테스트 파일을 포함한다(JSON `notes`).

## 컴포넌트 지도

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 link |
|---|---|---|---|---|---|
| @hermes/bootstrap-installer | `apps/bootstrap-installer` | 데스크톱 설치/부트스트랩 UI | `apps/bootstrap-installer/src/app.tsx`, `apps/bootstrap-installer/src/main.tsx` | 28 / 9174 | deps JSON 측정값만 |
| @hermes/ink | `ui-tui/packages/hermes-ink` | TUI용 Ink 렌더러 fork(yoga layout 포함) | `ui-tui/packages/hermes-ink/index.js`, `ui-tui/packages/hermes-ink/src/native-ts/yoga-layout/index.ts` | 162 / 31822 | deps JSON 측정값만 |
| @hermes/root-tests | `tests-js` | 루트 JS 테스트 workspace | 없음(측정) | 40 / 6954 | deps JSON 측정값만 |
| @hermes/shared | `apps/shared` | desktop/web 공용 TS 타입·JSON-RPC 상수 | `apps/shared/src/index.ts` | 42 / 12438 | [`apps/shared/src/json-rpc-channel.ts` `JSON_RPC_METHOD_NOT_FOUND` #L76-L78](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/shared/src/json-rpc-channel.ts#L76-L78); desktop 소비처 [`apps/desktop/src/lib/gateway-rpc.ts` #L1-L11](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/lib/gateway-rpc.ts#L1-L11) |
| acp_adapter | `acp_adapter` | ACP(stdio) 서버, 에디터 세션마다 AIAgent 생성 | `acp_adapter/__main__.py` | 14 / 4515 | [`acp_adapter/entry.py` `main` #L163-L220](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220) |
| agent | `agent` | 모델 transport, context/memory, LSP 등 agent 내부 라이브러리 | 측정상 entrypoint `agent/lsp/cli.py`(`hermes lsp` 서브커맨드 핸들러이며 프로세스 진입점이 아니다) | 346 / 137090 | [`agent/transports/__init__.py` `_TRANSPORT_MODULES` #L18-L18](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18); [`agent/lsp/cli.py` docstring #L1-L3](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/lsp/cli.py#L1-L3) |
| cron | `cron` | 예약 작업 scheduler/tick, 작업당 AIAgent 실행 | 없음(측정) | 40 / 18745 | [`cron/scheduler.py` `AIAgent` #L2468-L2468](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468) |
| evals | `evals` | 평가 하네스 | 없음(측정) | 165 / 22535 | deps JSON 측정값만 |
| gateway | `gateway` | 메시징 플랫폼 adapter와 GatewayRunner 턴 실행 | 없음(측정) | 184 / 96630 | [`gateway/run.py` `GatewayRunner` #L3353-L3353](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run.py#L3353-L3353) |
| hermes | `apps/desktop` | Electron desktop 앱(main/preload/renderer) | `apps/desktop/electron/main.ts`, `apps/desktop/electron/minimize-to-tray-native-fixture/main.ts` 외 49개 | 3775 / 843240 | [`apps/desktop/electron/preload.ts` `exposeInMainWorld` #L28-L39](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/preload.ts#L28-L39) |
| hermes_cli | `hermes_cli` | `hermes` CLI, FastAPI web server(`serve`/`dashboard`), kanban, plugin manager | `hermes_cli/main.py`(`hermes_cli/proxy/cli.py`는 측정 entrypoint이나 `hermes proxy` 서브커맨드 핸들러라 프로세스 진입점이 아니다) | 677 / 276699 | [`pyproject.toml` `project.scripts` #L556-L559](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559); [`hermes_cli/proxy/cli.py` docstring #L1-L1](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/proxy/cli.py#L1-L1) |
| hermes_platform | `hermes_platform` | 플랫폼 resolver 앱(소형) | `hermes_platform/resolver/app.py` | 13 / 1645 | deps JSON 측정값만 |
| hermes-tui | `ui-tui` | Node Ink TUI, `tui_gateway` 자식 프로세스 구동 | `ui-tui/src/app.tsx`, `ui-tui/src/i18n/en/app.ts` 외 3개 | 375 / 74102 | [`ui-tui/src/gatewayClient.ts` `spawn` #L455-L455](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L455) |
| optional-skills | `optional-skills` | 선택 설치 skill 묶음 | `optional-skills/creative/tldraw-offline/scripts/main.js` | 177 / 65347 | deps JSON 측정값만 |
| plugins | `plugins` | 번들 plugin(플랫폼, google_meet 등) | `plugins/google_meet/cli.py`, `plugins/google_meet/node/cli.py` 외 3개 | 227 / 77605 | [`hermes_cli/plugins.py` `discover_and_load` #L1279-L1279](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1279-L1279) |
| pm | `pm` | Python 환경/패키지 관리자(uv 래핑) | `pm/cli.py` | 51 / 12552 | [`pyproject.toml` `banned-api` #L742-L748](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L742-L748) |
| providers | `providers` | 모델 provider 정의(소형) | 없음(측정) | 2 / 1144 | deps JSON 측정값만 |
| root | `.` | 루트 모듈: `run_agent.py`(AIAgent), `cli.py`, `hermes_state.py` 등 | `cli.py` | 54 / 33809 | [`run_agent.py` `AIAgent` #L214-L214](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214) |
| scripts | `scripts` | 개발/CI 스크립트 | `scripts/code_health/__main__.py`, `scripts/code_health/cli.py` | 152 / 43633 | deps JSON 측정값만 |
| skills | `skills` | 번들 skill | 없음(측정) | 53 / 11970 | deps JSON 측정값만 |
| tests | `tests` | Python 테스트 | 없음(측정) | 5950 / 1342736 | deps JSON 측정값만 |
| tools | `tools` | tool registry, terminal environments, delegate, MCP client | 없음(측정) | 350 / 124945 | [`tools/registry.py` `register` #L666-L666](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/registry.py#L666-L666) |
| tui_gateway | `tui_gateway` | JSON-RPC dispatcher(stdio 또는 `/api/ws`)와 세션별 AIAgent 생성 | 없음(측정) | 106 / 43764 | [`tui_gateway/server.py` `_make_agent` #L2656-L2685](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2656-L2685) |
| web | `web` | 브라우저 dashboard SPA | `web/src/i18n/index.ts`, `web/src/main.tsx` 외 2개 | 223 / 61410 | deps JSON 측정값만 |
| website | `website` | 문서 사이트(Docusaurus 계열) | `website/plugins/plugin-catalog-pages/index.js`, `website/src/components/AutomationBlueprintsCatalog/index.tsx` 외 3개 | 22 / 7541 | deps JSON 측정값만 |

병합 메모: JSON의 25개 unit을 모두 표에 남겼다. 다만 구조 서술에서는 `hermes_platform`, `providers`(각 2k LOC 미만)를 사소 unit으로 보고 각각 `hermes_cli`·`agent` 주변 보조로 묶어 읽는다. `tests`, `@hermes/root-tests`, `evals`, `scripts`, `website`, `skills`, `optional-skills`는 런타임 프로세스가 아닌 테스트/문서/콘텐츠 unit으로 묶어 토폴로지에서 제외한다. 이 제외 기준은 프로세스 토폴로지 절에만 적용된다. 의존 그래프 절은 테스트성 unit(`tests`, `@hermes/root-tests`, `evals`)만 빼고 `scripts` edge(60, 47)를 그린다. `hermes`(desktop) LOC 843k는 JSON이 테스트·fixture를 제외하지 않은 값이라 실제 앱 크기로 읽으면 안 된다.

## 프로세스와 배포 토폴로지

source path에서 확인한 실행 단위:
- **Desktop main(Electron)**: `hermes serve` 헤드리스 backend를 자식 프로세스로 띄운다. 주석상 의도는 desktop이 browser `dashboard`에 의존하지 않는 것이다 ([`apps/desktop/electron/backend-command.ts` `backend subcommand routing` #L1-L8](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/backend-command.ts#L1-L8); spawn 래퍼 [`apps/desktop/electron/main.ts` `spawnOwnedBackend` #L1949-L1952](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L1949-L1952)).
- **Desktop preload/renderer**: preload가 `contextBridge`로 `hermesDesktop`을 노출하고 `ipcRenderer.invoke('hermes:connection', ...)`로 main에 연결 정보를 묻는다 ([`apps/desktop/electron/preload.ts` `hermesDesktop` #L28-L39](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/preload.ts#L28-L39); main 쪽 handler [`apps/desktop/electron/main.ts` `ipcMain.handle('hermes:connection')` #L15478-L15480](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15480)). renderer는 [`apps/desktop/src/lib/gateway-rpc.ts` #L1-L11](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/lib/gateway-rpc.ts#L1-L11)에 JSON-RPC 상수를 둔다. renderer의 WS 연결은 [`use-gateway-boot.ts` `gateway.connect(wsUrl)` #L1518-L1527](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/app/gateway/hooks/use-gateway-boot.ts#L1518-L1527)에서 시작하는 경로까지 읽었고, `wsUrl`은 [Electron main의 `buildGatewayWsUrlWithTicket` #L8108-L8112](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L8108-L8112)에서 만들어진다. `new WebSocket`은 [`apps/shared/src/json-rpc-gateway.ts` `JsonRpcGatewayClient.connect` #L193-L212](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/shared/src/json-rpc-gateway.ts#L193-L212)에서 읽었으나, desktop의 `gateway`가 이 클래스의 인스턴스라는 연결은 읽지 않았다.
- **Python backend(`hermes serve`/`hermes dashboard`)**: FastAPI app ([`hermes_cli/web_server.py` `app = FastAPI` #L366-L366](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_server.py#L366-L366)). `/api/ws`는 Chat용 JSON-RPC WebSocket sidecar다 ([`hermes_cli/web_routers/chat_ws.py` `/api/ws` #L695-L701](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701)). 주석상 desktop chat은 이 in-process `/api/ws` gateway(`tui_gateway.server._make_agent`)를 쓴다 ([`hermes_cli/main.py` `desktop /api/ws comment` #L2680-L2690](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2690)). 이 주석이 가리키는 desktop 경로에서 agent executor가 backend 프로세스 안에 있다는 것은 주석상 의도이며, `chat_ws.py`에서 `tui_gateway` 서버로 가는 호출은 읽지 않았다.
- **TUI(Node, `hermes-tui`)**: `python -m tui_gateway.entry`를 자식으로 spawn한다. stdout은 readline `line` 이벤트로 줄 단위로 읽지만([`ui-tui/src/gatewayClient.ts` `createInterface` #L461-L462](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L461-L462)) 줄 단위 JSON 프레이밍 전체와 JSON 파싱 위치는 읽지 않았다 ([`ui-tui/src/gatewayClient.ts` `spawn tui_gateway.entry` #L455-L459](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459); Python 쪽 [`tui_gateway/entry.py` `_close_rpc_stdin_on_exec` #L36-L54](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L36-L54)은 stdin을 닫는 guard이며 프로토콜 정의가 아니다). `HERMES_TUI_SIDECAR_URL`이 있으면 emit을 WS로도 복제한다([`tui_gateway/entry.py` `_install_sidecar_publisher` #L57-L63](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L57-L63)). docstring은 대상을 dashboard sidebar라고 적는다(문서상 의도). 수신 측 코드는 읽지 않았다.
- **Messaging gateway(장기 실행 daemon)**: `GatewayRunner`가 플랫폼 adapter(`BasePlatformAdapter`)를 묶고, 턴 본문을 턴당 thread executor에서 돌린다 ([`gateway/run.py` `GatewayRunner` #L3353-L3353](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run.py#L3353-L3353); [`gateway/platforms/base.py` `BasePlatformAdapter` #L1917-L1917](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917); [`gateway/turn_executor.py` `_UnboundedThreadExecutor` #L1-L17](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/turn_executor.py#L1-L17)). OpenAI 호환 API server adapter도 gateway 안에서 AIAgent를 만든다([`gateway/platforms/api_server.py` `AIAgent(**agent_kwargs)` #L2412-L2412](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/api_server.py#L2412-L2412)).
- **ACP 서버**: `hermes-acp`/`hermes acp`, stdio 위 ACP로 에디터와 통신하고(문서상 의도: [`acp_adapter/entry.py` argparse description #L95-L95](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L95-L95), 전송 본문은 읽지 않음) 세션마다 AIAgent를 만든다 ([`acp_adapter/entry.py` `main` #L163-L220](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220); [`acp_adapter/session.py` `AIAgent(**kwargs)` #L571-L571](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/session.py#L571-L571)).
- **Cron**: `tick()`이 있고([`cron/scheduler_tick.py` `tick` #L33-L33](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler_tick.py#L33-L33)), `run_job`([`cron/scheduler.py` `run_job` #L2526-L2526](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2526-L2526))이 `_construct_cron_agent`를 호출하며([`cron/scheduler.py` `_construct_cron_agent(` #L2579-L2579](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2579-L2579)) 그 안에서 AIAgent가 만들어진다([`cron/scheduler.py` `AIAgent` #L2468-L2468](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468)). `run_job` 호출처는 [`cron/scheduler.py` `run_job(job, **_run_kwargs)` #L3382-L3382](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L3382-L3382)까지만 확인했고, `tick`에서 `run_job`까지의 호출 연쇄 전체는 읽지 않았다. gateway가 profile별 cron tick을 소유한다([`gateway/run.py` `_cron_tick_profile_homes` #L1647-L1647](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run.py#L1647-L1647)).
- **Classic CLI**: `hermes = hermes_cli.main:main`, `hermes-agent = agent.legacy_cli:main` ([`pyproject.toml` `project.scripts` #L556-L559](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559)).
- **Tool 실행 자식/sandbox**: terminal tool 백엔드로 local, Docker, Modal, Daytona, Singularity, SSH, Vercel sandbox environment 클래스가 있다(클래스 존재만 확인했고 subprocess 실행 경로는 읽지 않았다) ([`tools/environments/base.py` `BaseEnvironment` #L225-L225](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/base.py#L225-L225); [`tools/environments/docker.py` `DockerEnvironment` #L623-L623](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/docker.py#L623-L623); [`tools/environments/modal.py` `ModalEnvironment` #L130-L130](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/modal.py#L130-L130)). MCP client는 daemon thread의 event loop에서 stdio/HTTP/SSE MCP 서버에 붙는다(docstring 의도, [`tools/mcp_tool.py` `mcp_tool module docstring` #L1-L10](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L10)).
- **Delegation child**: `delegate_task`의 child AIAgent는 별도 프로세스가 아니라 같은 프로세스 안 instance다([`tools/delegate_tool.py` `child = AIAgent(` #L274-L274](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/delegate_tool.py#L274-L274)). 이 파일에서 `subprocess`·`Popen` 패턴은 inspected paths에서 확인되지 않았고 `Thread`는 주석 한 건(L561)뿐이다. report.md의 결론과 같다는 대조는 이 반영에서 다시 하지 않았다.

```mermaid
flowchart LR
  Renderer["Desktop renderer"] -->|"IPC invoke"| Main["Electron main"]
  Main -->|"spawn hermes serve"| Backend["Python backend FastAPI"]
  Renderer -->|"WebSocket JSON-RPC /api/ws"| Backend
  Browser["web dashboard SPA"] -->|"HTTP and WS"| Backend
  TUI["Node Ink TUI"] -->|"spawn, stdio JSON lines"| TuiGw["tui_gateway.entry"]
  Editor["ACP editor"] -->|"stdio ACP"| ACP["hermes-acp"]
  Chat["Messaging platforms"] -->|"platform APIs"| GW["GatewayRunner daemon"]
  GW --> Cron["cron tick"]
  Backend --> Agent["AIAgent in-process"]
  TuiGw --> Agent
  ACP --> Agent
  GW --> Agent
  Cron --> Agent
  Agent -->|"HTTPS"| LLM["Model providers"]
  Agent -->|"subprocess or remote"| Env["terminal environments"]
  Agent -->|"stdio, HTTP, SSE"| MCP["MCP servers"]
  Agent --> DB["state.db SQLite"]
```

| from | to | transport | 근거 link |
|---|---|---|---|
| Desktop renderer | Electron main | Electron IPC (`ipcRenderer.invoke`) | [`apps/desktop/electron/preload.ts` `getConnection` #L39-L44](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/preload.ts#L39-L44) |
| Electron main | Python backend | child process spawn (`hermes serve`) | [`apps/desktop/electron/backend-command.ts` `backend subcommand routing` #L1-L8](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/backend-command.ts#L1-L8) |
| Desktop renderer | Python backend | WebSocket JSON-RPC `/api/ws`(renderer의 `gateway.connect(wsUrl)`까지 확인, desktop `gateway`와 shared 클라이언트의 연결은 미확인) | [`hermes_cli/web_routers/chat_ws.py` `/api/ws` #L695-L701](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701) |
| Node TUI | `tui_gateway.entry` | spawn + stdout readline 줄 단위 읽기(JSON 프레이밍 전체는 미확인) | [`ui-tui/src/gatewayClient.ts` `spawn` #L455-L459](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459); [`createInterface` #L461-L462](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L461-L462) |
| `tui_gateway` | dashboard sidebar | WS publisher(선택, 대상 sidebar는 docstring 기준이며 수신 측 코드는 미확인) | [`tui_gateway/entry.py` `_install_sidecar_publisher` #L57-L63](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L57-L63) |
| ACP client | `acp_adapter` | stdio ACP(문서상 의도, 전송 본문은 미확인) | [`acp_adapter/entry.py` `main` #L163-L220](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220) |
| 메시징 플랫폼 | `gateway` | adapter별 플랫폼 API(기반 클래스만 확인, 호출 경로는 미확인) | [`gateway/platforms/base.py` `BasePlatformAdapter` #L1917-L1917](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917) |
| AIAgent | MCP 서버 | stdio / Streamable HTTP / SSE | [`tools/mcp_tool.py` `mcp_tool docstring` #L1-L10](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L10) |
| AIAgent | 모델 provider | transport 모듈(anthropic, codex, chat_completions, bedrock) | [`agent/transports/__init__.py` `_TRANSPORT_MODULES` #L18-L18](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18) |
| AIAgent tools | sandbox/원격 환경 | subprocess, Docker, Modal 등(클래스 존재만 확인, subprocess 실행 경로는 미확인) | [`tools/environments/base.py` `BaseEnvironment` #L225-L225](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/base.py#L225-L225) |

## 의존 방향과 계층

아래 그래프는 JSON의 141개 edge 중 테스트성 unit(`tests`, `@hermes/root-tests`, `evals`)과 관련된 edge 33개를 먼저 뺐고, 남은 108개를 count 내림차순으로 40개만 그렸다. 개수 상한으로 잘린 edge가 68개이며, 두 기준을 합친 제외분은 101개다. 가장 무거운 원 edge는 `tests -> hermes_cli`(5477)였다.

```mermaid
flowchart LR
  hermes_cli["hermes_cli"] -->|"810"| root["root"]
  hermes_cli["hermes_cli"] -->|"511"| agent["agent"]
  agent["agent"] -->|"463"| hermes_cli["hermes_cli"]
  hermes_cli["hermes_cli"] -->|"444"| tools["tools"]
  gateway["gateway"] -->|"324"| hermes_cli["hermes_cli"]
  tools["tools"] -->|"284"| hermes_cli["hermes_cli"]
  tui_gateway["tui_gateway"] -->|"268"| hermes_cli["hermes_cli"]
  tools["tools"] -->|"263"| agent["agent"]
  hermes_cli["hermes_cli"] -->|"261"| gateway["gateway"]
  hermes["hermes"] -->|"211"| hermes_shared["@hermes/shared"]
  plugins["plugins"] -->|"203"| hermes_cli["hermes_cli"]
  tui_gateway["tui_gateway"] -->|"196"| tools["tools"]
  tui_gateway["tui_gateway"] -->|"185"| agent["agent"]
  gateway["gateway"] -->|"174"| tools["tools"]
  plugins["plugins"] -->|"173"| gateway["gateway"]
  agent["agent"] -->|"165"| root["root"]
  tools["tools"] -->|"163"| root["root"]
  gateway["gateway"] -->|"160"| root["root"]
  agent["agent"] -->|"159"| tools["tools"]
  gateway["gateway"] -->|"157"| agent["agent"]
  hermes_tui["hermes-tui"] -->|"124"| hermes_ink["@hermes/ink"]
  tools["tools"] -->|"124"| gateway["gateway"]
  hermes_cli["hermes_cli"] -->|"120"| pm["pm"]
  plugins["plugins"] -->|"108"| tools["tools"]
  root["root"] -->|"97"| hermes_cli["hermes_cli"]
  tui_gateway["tui_gateway"] -->|"87"| root["root"]
  root["root"] -->|"85"| agent["agent"]
  plugins["plugins"] -->|"74"| agent["agent"]
  cron["cron"] -->|"67"| hermes_cli["hermes_cli"]
  plugins["plugins"] -->|"66"| providers["providers"]
  hermes_cli["hermes_cli"] -->|"61"| cron["cron"]
  scripts["scripts"] -->|"60"| pm["pm"]
  plugins["plugins"] -->|"57"| root["root"]
  tui_gateway["tui_gateway"] -->|"57"| gateway["gateway"]
  scripts["scripts"] -->|"47"| hermes_cli["hermes_cli"]
  cron["cron"] -->|"43"| gateway["gateway"]
  cron["cron"] -->|"38"| agent["agent"]
  agent["agent"] -->|"33"| providers["providers"]
  hermes_cli["hermes_cli"] -->|"33"| providers["providers"]
  root["root"] -->|"33"| tools["tools"]
```

- **의도된 계층(추정)**: UI(`hermes`, `hermes-tui`, `web`) → 프로세스 진입점(`hermes_cli`, `tui_gateway`, `gateway`, `acp_adapter`, `cron`) → 실행 코어(`root`의 `run_agent.AIAgent`) → `agent`/`tools`/`providers`. 이 계층을 선언한 문서는 inspected paths에서 확인되지 않았고, 위 순서는 진입점과 AIAgent 생성 위치에서 추론한 것이다. 아래 사이클과 역방향 edge가 이 순서와 맞지 않으므로 계층은 단순하지 않다.
- **사이클**: JSON은 18개 unit으로 된 강결합 SCC 하나를 보고한다: `@hermes/bootstrap-installer`, `@hermes/root-tests`, `@hermes/shared`, `acp_adapter`, `agent`, `cron`, `evals`, `gateway`, `hermes`, `hermes_cli`, `plugins`, `pm`, `providers`, `root`, `scripts`, `tests`, `tools`, `tui_gateway`. 대표 역방향 edge는 `agent -> hermes_cli`(463), `tools -> hermes_cli`(284), `tools -> gateway`(124), `root -> hermes_cli`(97)다. 즉 코어가 CLI/gateway 계층을 다시 import한다. 이 SCC에는 lazy/함수 내부 import도 포함됐을 수 있다(측정 스크립트 기준, 런타임 load 순서는 확인하지 않음).
- **JS 쪽**: `hermes -> @hermes/shared`(211), `hermes-tui -> @hermes/ink`(124)로 단방향이다. Python과는 import가 아니라 프로세스 경계(stdio/WS)로만 연결된다. Rust(`apps/desktop/src-tauri`) import는 측정에서 빠졌다(JSON `notes`).
- **경계 강제 장치**: (1) ruff `TID251` banned-api가 `pm`의 내부 모듈(`pm.uv`, `pm._uv`, `pm.environment` 등) import를 금지하고 `pm/**`만 예외다 ([`pyproject.toml` `TID251 banned-api` #L740-L751](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L740-L751)). (2) desktop ESLint `no-restricted-imports`가 `src/plugins/**`에서 `@/*`, `../*`, `@hermes/shared` import를 막고 plugin SDK만 쓰게 한다 ([`apps/desktop/eslint.config.mjs` `no-restricted-imports` #L20-L35](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/eslint.config.mjs#L20-L35)). (3) ruff의 나머지 lint는 주석상 의도적으로 꺼져 있다([`pyproject.toml` `tool.ruff.lint` #L717-L724](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L717-L724)). `agent`/`tools`가 `hermes_cli`/`gateway`를 import하지 못하게 막는 규칙(import-linter, tach 등)은 inspected paths에서 확인되지 않았다.

## 데이터 저장소와 외부 서비스

| 저장소/서비스 | 소유 프로세스·모듈 | 근거 |
|---|---|---|
| `~/.hermes/state.db`(SQLite, session/transcript) | `hermes_state.SessionDB`; AIAgent를 품은 프로세스(backend, gateway, TUI gateway, ACP, cron)가 각자 연다(프로세스별 열기 경로는 읽지 않아 미확인) | [`hermes_state.py` `DEFAULT_DB_PATH` #L178-L178](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_state.py#L178-L178) |
| `async_delegations` ledger(같은 state.db) | `tools/async_delegation.py`(ledger 위치만 확인, 소유 프로세스는 확인하지 않음) | [`tools/async_delegation.py` `Durable ledger` #L96-L96](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L96) |
| `kanban.db` | `hermes_cli/kanban_db*.py`(kanban CLI·dispatcher) | [`hermes_cli/kanban_db.py` `module docstring` #L1-L3](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/kanban_db.py#L1-L3) |
| `~/.hermes/config.yaml`(MCP 서버 목록 등) | docstring이 config 경로를 말함(각 프로세스가 읽는지는 확인하지 않음) | [`tools/mcp_tool.py` `mcp_tool docstring` #L1-L4](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L4) |
| 모델 provider API | `agent/transports` | [`agent/transports/__init__.py` `_TRANSPORT_MODULES` #L18-L18](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18) |
| 메시징 플랫폼 API | `gateway` adapter | [`gateway/platforms/base.py` `BasePlatformAdapter` #L1917-L1917](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917) |
| sandbox 공급자(Docker, Modal, Daytona, Vercel 등) | `tools/environments` | [`tools/environments/vercel_sandbox.py` `VercelSandboxEnvironment` #L163-L163](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/vercel_sandbox.py#L163-L163) |

여러 프로세스가 한 state.db를 공유하므로 쓰기 조정은 SQLite 잠금과 `hermes_state`의 guard/repair 로직에 기대는 구조다. 동시성 정확성은 이 문서에서 검증하지 않았다. report.md가 기술한 gateway shutdown 시 SessionDB close 건너뛰기 분기는 이 구조와 맞는다.

## 골격 시퀀스

desktop 경로 기준. 각 참여자의 근거는 아래 목록에 둔다.

```mermaid
sequenceDiagram
  participant R as "Desktop renderer"
  participant M as "Electron main"
  participant B as "hermes serve backend"
  participant T as "tui_gateway server"
  participant A as "AIAgent"
  participant P as "Model provider"
  R->>M: "ipc hermes:connection"
  M-->>R: "backend URL and token"
  R->>B: "JSON-RPC over /api/ws"
  B->>T: "dispatch in-process"
  T->>A: "_make_agent then run turn"
  A->>P: "HTTPS request via transport"
  P-->>A: "stream tokens and tool calls"
  A-->>T: "events and final message"
  T-->>R: "JSON-RPC events over WS"
```

- R/M: [`apps/desktop/electron/preload.ts` `getConnection` #L39-L39](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/preload.ts#L39-L39), [`apps/desktop/electron/main.ts` `ipcMain.handle('hermes:connection')` #L15478-L15480](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15480)
- B: [`hermes_cli/web_routers/chat_ws.py` `/api/ws` #L695-L701](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701)
- T(주석상 의도, `chat_ws.py`에서 `tui_gateway`로 가는 호출은 읽지 않음): [`hermes_cli/main.py` `in-process /api/ws gateway comment` #L2680-L2681](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2681), [`tui_gateway/server.py` `write_json` #L681-L681](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L681-L681)
- A: [`tui_gateway/server.py` `_make_agent` #L2656-L2685](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2656-L2685), [`run_agent.py` `AIAgent` #L214-L214](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214)
- P: [`agent/transports/__init__.py` `get_transport` #L1-L18](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L1-L18)
- `hermes:connection`이 정확히 URL/token을 돌려준다는 점은 이름과 preload 사용처에서 추론한 것이다. handler 진입부([`apps/desktop/electron/main.ts` `ipcMain.handle('hermes:connection')` #L15478-L15486](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15486))는 `connectDesktopProfileRoute`가 돌려주는 연결 객체를 반환하는 것까지 읽었고, 그 객체의 필드는 확인하지 않았다.

## 구조적 특징과 트레이드오프

1. **executor는 하나, 진입점은 여럿**: `AIAgent`(`run_agent.py`)를 tui_gateway, gateway turn, API server adapter, ACP, cron이 각자 생성한다 ([`tui_gateway/server.py` `AIAgent(` #L2685-L2685](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/server.py#L2685-L2685); [`gateway/run_turn.py` `AIAgent(` #L2460-L2460](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_turn.py#L2460-L2460); [`acp_adapter/session.py` `AIAgent(**kwargs)` #L571-L571](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/session.py#L571-L571); [`cron/scheduler.py` `AIAgent(` #L2468-L2468](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468)). 장점은 동작 일관성, 비용은 생성 kwargs가 진입점마다 흩어지는 점이다.
2. **TUI에서 agent는 별도 worker가 아니라 spawn된 `tui_gateway` 프로세스 안에 산다**: desktop에서도 주석상 의도는 `hermes serve` backend 안이지만 `chat_ws.py`→`tui_gateway` 호출 경로는 읽지 않았다 ([`hermes_cli/main.py` `desktop comment` #L2680-L2688](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2688); [`ui-tui/src/gatewayClient.ts` `spawn` #L455-L455](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L455)). 격리 단위는 tool 실행 environment 쪽에 있다.
3. **gateway 턴은 상한 없는 thread-per-turn**: 의도는 docstring에 명시돼 있다(큐 없음, 캡 없음) ([`gateway/turn_executor.py` `_UnboundedThreadExecutor` #L9-L17](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/turn_executor.py#L9-L17)). 부하 특성은 이 문서에서 판단하지 않는다.
4. **상태는 SQLite 파일 중심이다**: state.db 기본 경로는 `hermes_state.py`에 있다. 여러 프로세스가 각자 여는지와 registry(agent cache, delegation queue)가 프로세스 로컬인지는 확인하지 않았다 ([`hermes_state.py` `DEFAULT_DB_PATH` #L178-L178](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_state.py#L178-L178); [`tools/async_delegation.py` `Durable ledger` #L96-L96](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L96)). report.md의 '동등한 영속성이 아니다'는 결론과 일치한다.
5. **inspected paths에서 확인된 Python 계층 경계 강제 규칙은 `pm` 내부 API 하나다**: 18개 unit SCC가 있고, ruff의 나머지 lint는 주석상 꺼져 있으며(`pyproject.toml` L717-L724를 읽음) import-linter·tach 같은 도구 설정은 inspected paths에서 확인되지 않았다 ([`pyproject.toml` `TID251` #L740-L748](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L740-L748)). 반면 desktop plugin 경계는 ESLint로 강제된다([`apps/desktop/eslint.config.mjs` `no-restricted-imports` #L20-L35](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/eslint.config.mjs#L20-L35)).
6. **확장 seam이 세 곳에 있다**: Python tool registry([`tools/registry.py` `register` #L666-L666](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/registry.py#L666-L666)), Python plugin manager([`hermes_cli/plugins.py` `PluginManager` #L1153-L1153](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1153-L1153), [`hermes_cli/plugins.py` `discover_and_load` #L1279-L1279](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1279-L1279)), MCP client([`tools/mcp_tool.py` `mcp_tool docstring` #L1-L10](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L10)). 여기에 gateway 플랫폼 adapter(`BasePlatformAdapter`)와 terminal environment(`BaseEnvironment`)가 교체 가능한 추상 클래스로 더해진다.
7. **TUI와 desktop은 같은 tui_gateway dispatch surface를 쓰도록 의도됐다(chat_ws.py 주석, 문서상 의도)**: TUI는 stdio, desktop은 Electron main이 만든 `/api/ws` URL로 연결하는 경로까지 읽었다. renderer와 shared 클라이언트의 연결, `chat_ws.py`→`tui_gateway` 호출은 읽지 않아 공유 경로는 확정하지 못했다 ([`tui_gateway/entry.py` `server import` #L21-L23](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L21-L23); [`hermes_cli/web_routers/chat_ws.py` `/api/ws` #L695-L701](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701)). 프로토콜 계약 하나로 두 UI를 유지하는 구조라는 해석은 위 한계 안에서만 읽는다.

## 미검토 범위

- `apps/desktop/src-tauri` Rust 코드와 그 프로세스 역할(측정 edge 없음).
- `hermes:connection` IPC handler가 돌려주는 연결 객체의 필드(진입부만 읽음), desktop backend 재시작/소유권 로직(`backend-*.ts`) 세부.
- `hermes_platform` resolver 앱과 `plugins/platforms/photon/sidecar`의 배포 위치.
- `tui_gateway`의 hosted room / compute host 계열 모듈(`hosted_room_*`, `compute_host*`)이 만드는 추가 네트워크 경로.
- state.db 동시 쓰기의 실제 잠금 동작, 성능, 보안 특성. 구조만 보고 보장하지 않는다.
- 테스트는 읽거나 실행하지 않은 것이 대부분이며, 이 문서의 어떤 주장도 테스트 통과에 근거하지 않는다.

## 독립 검증 반영

`architecture-verification.md`의 **반박** 3건과 **한정** 25건을 `/tmp/ragna-github-research/hermes-agent`(`63d0b94`)에서 다시 확인했다. 검증자가 옳은 항목은 본문을 고쳤다(수정/한정). 검증자 지적보다 내가 직접 읽은 근거가 더 넓은 항목은 본문을 유지하고 근거를 적었다(유지+근거). 조치 열은 이 파일 안의 변경을 가리킨다. 이 반영에서도 아무것도 실행하지 않았다.

| 항목 | 검증 판정 | 조치 | 근거 link |
|---|---|---|---|
| R1 unit 수("27개") | 반박 | 수정: "25개"로 교체 | 측정 파일 `architecture-deps.json`의 `units` 길이 25(재확인) |
| R2/C6 agent 진입점 | 반박 | 수정: 서브커맨드 핸들러이며 프로세스 진입점이 아니라고 명시 | [`agent/lsp/cli.py` docstring #L1-L3](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/lsp/cli.py#L1-L3); [`pyproject.toml` `project.scripts` #L556-L559](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559) |
| R3/SQ1 `hermes:connection` handler 위치 | 반박 | 수정: L15478-L15480 링크로 교체, L1217-L1218 링크 삭제 | [`main.ts` `ipcMain.handle('hermes:connection')` #L15478-L15480](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15480) |
| C1 bootstrap-installer 진입점 | 한정 | 유지+근거: `app.tsx`는 checkout에 존재하고 JSON entrypoints에도 `app.tsx`, `main.tsx` 둘 다 있다. 책임 설명이 측정값 기반이라는 점은 근거 열에 이미 표기 | 측정 파일 `architecture-deps.json`의 `entrypoints` |
| C4 shared 정의 위치 | 한정 | 수정: shared 정의 링크 추가, desktop 링크는 소비처로 표기 | [`apps/shared/src/json-rpc-channel.ts` #L76-L78](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/shared/src/json-rpc-channel.ts#L76-L78) |
| C7 cron tick → run_job → AIAgent | 한정 | 한정: 생성은 `run_job`이 `_construct_cron_agent`를 호출(L2579)해 일어나는 것까지 확인, tick→run_job 연쇄는 미확인으로 명시 | [`run_job` #L2526-L2526](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2526-L2526); [`_construct_cron_agent(` 호출 #L2579-L2579](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2579-L2579); [`AIAgent(` #L2468-L2468](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/cron/scheduler.py#L2468-L2468) |
| C10 desktop 진입점 "외 49개"와 LOC | 한정 | 유지+근거: JSON entrypoints 길이 51 = 표기 2개 + 49개로 일치. LOC에 테스트·fixture가 포함된다는 점은 병합 메모에 이미 있음 | 측정 파일 `architecture-deps.json`의 `entrypoints`, `notes` |
| C11 hermes_cli 진입점 | 한정 | 수정: `proxy/cli.py`를 서브커맨드 핸들러로 표기 | [`hermes_cli/proxy/cli.py` docstring #L1-L1](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/proxy/cli.py#L1-L1); [`pyproject.toml` `project.scripts` #L556-L559](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L556-L559) |
| T3 renderer → backend `/api/ws` | 한정 | 한정: main이 URL을 만들고 renderer가 `gateway.connect(wsUrl)`를 호출하는 경로까지, `new WebSocket`은 shared 클라이언트에서 확인. desktop `gateway`가 그 클래스 인스턴스인지는 미확인 | [`main.ts` `buildGatewayWsUrlWithTicket` #L8108-L8112](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L8108-L8112); [`use-gateway-boot.ts` #L1518-L1527](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/app/gateway/hooks/use-gateway-boot.ts#L1518-L1527); [`json-rpc-gateway.ts` #L193-L212](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/shared/src/json-rpc-gateway.ts#L193-L212) |
| T4 TUI spawn + 줄 단위 JSON | 한정 | 한정: readline 줄 단위 읽기까지 확인, JSON 프레이밍 전체와 파싱 위치는 미확인 | [`gatewayClient.ts` `createInterface` #L461-L462](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L461-L462); [`gatewayClient.ts` `spawn` #L455-L459](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459) |
| T5 tui_gateway → dashboard sidebar | 한정 | 한정: 대상 sidebar는 docstring(문서상 의도)이고 수신 측 코드는 미확인으로 명시 | [`entry.py` `_install_sidecar_publisher` #L57-L63](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L57-L63) |
| T6 ACP stdio | 한정 | 한정: 문서상 의도(argparse description)로 표기, 전송 본문 미확인 | [`acp_adapter/entry.py` argparse description #L95-L95](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L95-L95); [`acp_adapter/entry.py` `main` #L163-L220](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/acp_adapter/entry.py#L163-L220) |
| T7 메시징 플랫폼 → gateway | 한정 | 한정: 기반 클래스만 확인, 플랫폼 API 호출 경로 미확인으로 명시 | [`BasePlatformAdapter` #L1917-L1917](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/platforms/base.py#L1917-L1917) |
| T9 transport 모듈 네 이름 | 한정 | 유지+근거: `_TRANSPORT_MODULES = ("anthropic", "codex", "chat_completions", "bedrock")`를 L18에서 직접 읽었다 | [`_TRANSPORT_MODULES` #L18-L18](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/transports/__init__.py#L18-L18) |
| T10 sandbox/subprocess | 한정 | 한정: 클래스 존재만 확인, subprocess 실행 경로 미확인으로 명시 | [`BaseEnvironment` #L225-L225](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/base.py#L225-L225); [`DockerEnvironment` #L623-L623](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/docker.py#L623-L623); [`ModalEnvironment` #L130-L130](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/environments/modal.py#L130-L130) |
| SQ3 backend → tui_gateway in-process dispatch | 한정 | 한정: 주석상 의도로 표기, `chat_ws.py`→`tui_gateway` 호출 미확인 | [`hermes_cli/main.py` 주석 #L2680-L2681](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2681) |
| PR1 renderer는 backend JSON-RPC를 쓴다 | 한정 | 한정: 상수 정의(`gateway-rpc.ts`)와 연결 경로를 분리해 서술, 전송 본체 연결은 미확인 | [`gateway-rpc.ts` #L1-L11](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/lib/gateway-rpc.ts#L1-L11); [`use-gateway-boot.ts` #L1518-L1527](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/app/gateway/hooks/use-gateway-boot.ts#L1518-L1527) |
| S-2 agent는 host 프로세스 안에 산다 | 한정 | 한정: TUI 쪽만 확정, desktop은 주석상 의도로 표기 | [`gatewayClient.ts` `spawn` #L455-L459](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/ui-tui/src/gatewayClient.ts#L455-L459); [`hermes_cli/main.py` 주석 #L2680-L2688](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/main.py#L2680-L2688) |
| S-4 상태는 프로세스마다 분산 소유 | 한정 | 한정: 기본 경로만 확인, 프로세스별 열기와 registry 로컬성은 미확인으로 명시 | [`DEFAULT_DB_PATH` #L178-L178](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_state.py#L178-L178) |
| S-5 Python 경계는 거의 강제되지 않는다 | 한정 | 한정: "inspected paths에서 확인된 강제 규칙은 pm 하나"로 범위를 좁힘. ruff L717-L724는 이번에 읽었고 나머지 lint가 주석상 꺼져 있다고 적는다 | [`tool.ruff.lint` #L717-L724](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L717-L724); [`TID251 banned-api` #L740-L751](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L740-L751) |
| S-7 TUI와 desktop이 같은 서버를 공유 | 한정 | 한정: chat_ws.py 주석상 의도로 낮추고 desktop 경로의 미확인 지점을 명시 | [`chat_ws.py` 주석과 route #L695-L701](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701); [`tui_gateway/entry.py` server import #L21-L23](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tui_gateway/entry.py#L21-L23) |
| D-1 141 edge 중 101개를 버렸다 | 한정 | 수정: 테스트성 edge 33개 제외 후 108개 중 상한 40으로 68개 잘림으로 분해(내 필터로 33/108 재산출) | 측정 파일 `architecture-deps.json`의 `edges` |
| D-7 의도된 계층 | 한정 | 한정: 추정임을 유지하고 사이클·역방향 edge와 맞지 않는다는 문장 추가 | [`class AIAgent` #L214-L214](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/run_agent.py#L214-L214) |
| D-10 토폴로지 제외 목록 | 한정 | 한정: 제외 기준이 토폴로지 절에만 적용되고 의존 그래프 절은 다르다고 병합 메모에 명시 | 측정 파일 `architecture-deps.json`의 `edges` |
| DL1 delegation child는 같은 프로세스 instance | 한정 | 수정: 근거를 호출 위치(`delegate_tool.py` L274)로 교체, 부정 주장은 범위를 명시(`Thread`는 L561 주석 한 건). report.md 대조는 이 작업의 읽기 범위 밖이라 다시 하지 않음 | [`child = AIAgent(` #L274-L274](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/delegate_tool.py#L274-L274) |
| DS3 async_delegations 소유 프로세스 | 한정 | 한정: ledger 위치만 확인, 소유 프로세스는 미확인으로 명시 | [`Durable ledger` #L96-L96](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L96) |
| DS4 kanban.db 소유 | 한정 | 유지+근거: 모듈 docstring L3이 `<root>/kanban.db`라는 파일명을 직접 적는다 | [`hermes_cli/kanban_db.py` docstring #L1-L3](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/kanban_db.py#L1-L3) |
| DS5 config.yaml을 각 프로세스가 읽는다 | 한정 | 한정: docstring이 config 경로를 말한다는 것까지만 적고 프로세스별 읽기는 미확인으로 명시 | [`mcp_tool.py` docstring #L1-L4](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/mcp_tool.py#L1-L4) |
| SQ6 `hermes:connection`이 URL·token을 돌려준다 | 미해결 | 미해결 유지: handler 진입부는 연결 객체를 반환하는 것까지 읽었고 객체 필드는 확인하지 않음 | [`ipcMain.handle('hermes:connection')` #L15478-L15486](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/electron/main.ts#L15478-L15486) |
| DS2/M1 프로세스별 state.db 열기, web SPA의 backend 연결 | 미해결 | 미해결 유지: 데이터 저장소 표에 미확인으로 표기. M1은 읽지 않음 | 없음 |
| DS9 gateway shutdown 분기가 구조와 맞는다 | 미해결 | 미해결 유지: report.md는 이 작업의 읽기 범위 밖이라 대조하지 않음 | 없음 |
