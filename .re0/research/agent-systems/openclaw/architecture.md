# OpenClaw 아키텍처 구조

## 커밋과 범위

- 저장소: `openclaw/openclaw`, 커밋 `aee313609a4d3d01185905f60089daa744fec7c2`. 로컬 clone `/tmp/ragna-github-research/openclaw`의 HEAD가 이 SHA임을 `git rev-parse HEAD`로 확인했다.
- 입력: `architecture-deps.json` (측정된 import graph; 29개 unit, 79개 edge, cycle 1개). 단위는 pnpm workspace 디렉터리이며 `extensions/*`는 하나로 묶였고 `apps/*` 네이티브 앱은 graph에서 빠졌다(JSON `notes`).
- 읽은 것: `report.md`, `verification.md`(어휘와 검증된 사실 기준), 그리고 이 문서에 인용한 source/config/docs 파일. 프로세스 경계는 `rg`/`sed`로 찾은 진입점과 전송 코드를 읽어 정했다.
- 아무것도 실행하지 않았다. 설치, 빌드, 테스트 실행, 서비스 시작은 없었다. 테스트는 언급할 때도 읽기만 했다.
- 증거 구분: "문서 의도"는 docs/주석, "source 경로"는 실제 호출/생성 코드, "테스트"는 읽은 assertion이다.

## 컴포넌트 지도

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 link |
|---|---|---|---|---|---|
| root | `.` | CLI, gateway server, agent runner, channels, plugins 호스트 (`src/`) | `openclaw.mjs` 외 1 | 29497/7699193 | [`src/entry.ts` `entry imports` L3-L12](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L3-L12) |
| extensions | `extensions` | 채널, provider, tool 등 plugin 패키지 묶음. `extensions/` 아래 `ls -A` 기준 176개 항목(숨김 파일 포함), 그중 디렉터리 166개, `package.json` 보유 162개(로컬 checkout 목록 측정값) | (JSON에 없음) | 10756/2397010 | [`pnpm-workspace.yaml` `extensions/*` L1-L5](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L5) |
| ui | `ui` | Control UI (Solid/Lit) 브라우저 클라이언트 | (JSON에 없음) | 5262/1324507 | [`ui/src/api/gateway-browser-socket.ts` L78-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/ui/src/api/gateway-browser-socket.ts#L78-L78) |
| packages/ai | `packages/ai` | model provider 호출 계층 | (JSON에 없음) | 368/85734 | architecture-deps.json `units` |
| packages/gateway-protocol | `packages/gateway-protocol` | gateway RPC 스키마/프로토콜 정의 | (JSON에 없음) | 286/36683 | architecture-deps.json `units` |
| packages/memory-host-sdk | `packages/memory-host-sdk` | memory engine host SDK (embeddings, sessions, storage) | `packages/memory-host-sdk/src/engine-embeddings.ts` 외 9 | 135/20740 | architecture-deps.json `units` |
| packages/agent-core | `packages/agent-core` | agent loop 공통 코어 (llm-core, ai 위에 얹힘) | (JSON에 없음) | 62/17165 | architecture-deps.json `units` |
| packages/gateway-client | `packages/gateway-client` | TS gateway WebSocket client. 내부 `src/websocket.ts`가 `ws`의 `WebSocket`/`WebSocketServer`를 로드해 export하지만, 공개 진입점 `src/index.ts`의 export 목록에는 `./websocket.js`가 없다 | (JSON에 없음) | 65/13298 | [`packages/gateway-client/src/client.ts` L479-L479](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/client.ts#L479-L479), [`src/websocket.ts` `WebSocketServer` L25-L33](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/websocket.ts#L25-L33), [`src/index.ts` L3-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/index.ts#L3-L16) |
| crates/openclaw-node-host | `crates/openclaw-node-host` | Rust headless node host; gateway-client crate로 gateway에 붙는 node runtime | `crates/openclaw-node-host/src/lib.rs` 외 1 | 15/12661 | [`crates/openclaw-node-host/src/main.rs` `main` L1-L20](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/src/main.rs#L1-L20) |
| packages/markdown-core | `packages/markdown-core` | markdown 처리 | (JSON에 없음) | 42/9156 | architecture-deps.json `units` |
| packages/sdk | `packages/sdk` | 외부용 SDK; gateway-client/protocol 사용 | (JSON에 없음) | 29/7441 | architecture-deps.json `units` |
| packages/normalization-core | `packages/normalization-core` | 공용 정규화 유틸 (가장 많이 import되는 leaf) | (JSON에 없음) | 56/4908 | architecture-deps.json `units` |
| packages/tool-call-repair | `packages/tool-call-repair` | tool call 복구 | `packages/tool-call-repair/src/index.ts` | 12/4260 | architecture-deps.json `units` |
| packages/worker-runtime | `packages/worker-runtime` | worker 실행 런타임; lint로 src 의존 금지 | (JSON에 없음) | 22/3664 | [`.oxlintrc.json` `no-restricted-imports` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304) |
| crates/openclaw-gateway-client | `crates/openclaw-gateway-client` | Rust gateway WebSocket client (TLS connect, session) | `crates/openclaw-gateway-client/src/lib.rs` | 4/3657 | [`crates/openclaw-gateway-client/src/session.rs` `connect_async_tls_with_config` L519-L519](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-gateway-client/src/session.rs#L519-L519) |
| packages/model-catalog-core | `packages/model-catalog-core` | model catalog 데이터/조회 | (JSON에 없음) | 21/3603 | architecture-deps.json `units` |
| packages/terminal-core | `packages/terminal-core` | 터미널 렌더링 코어 | (JSON에 없음) | 35/3367 | architecture-deps.json `units` |
| packages/llm-core | `packages/llm-core` | LLM 메시지/스트림 기본 타입 | (JSON에 없음) | 18/3342 | architecture-deps.json `units` |
| packages/acp-core | `packages/acp-core` | ACP(Agent Client Protocol) 공통 타입/로직 | (JSON에 없음) | 21/2666 | architecture-deps.json `units` |
| packages/session-url-contract | `packages/session-url-contract` | session URL/share 계약 | `packages/session-url-contract/src/index.ts` 외 4 | 13/1603 | architecture-deps.json `units` |
| packages/net-policy | `packages/net-policy` | 네트워크 정책 | (JSON에 없음) | 11/1588 | architecture-deps.json `units` |
| packages/retry | `packages/retry` | retry 유틸 | (JSON에 없음) | 2/821 | architecture-deps.json `units` |
| packages/workboard-contract | `packages/workboard-contract` | workboard 계약 타입 | `packages/workboard-contract/src/index.ts` | 3/776 | architecture-deps.json `units` |
| packages/mermaid-renderer | `packages/mermaid-renderer` | mermaid 렌더러 | `packages/mermaid-renderer/src/renderer.ts` | 7/772 | architecture-deps.json `units` |
| packages/plugin-package-contract | `packages/plugin-package-contract` | plugin package manifest 계약 | `packages/plugin-package-contract/src/index.ts` | 4/305 | architecture-deps.json `units` |
| packages/plugin-sdk | `packages/plugin-sdk` | plugin용 SDK 진입점 (re-export 위주, 269 LOC) | `packages/plugin-sdk/src/account-id.ts` 외 56 | 58/269 | architecture-deps.json `units` |
| media (병합) | `packages/media-core`, `packages/media-generation-core`, `packages/media-understanding-common` | 미디어 타입/생성/이해 공용 코드 | (JSON에 없음) | 42/2881 | architecture-deps.json `units` |

병합 메모: `packages/media-core`, `packages/media-generation-core`, `packages/media-understanding-common`은 합계 42 files의 작은 미디어 공용 패키지라 한 행으로 묶었다. files/LOC는 테스트 코드를 포함한다(JSON `notes`). 진입점은 JSON의 `entrypoints`이고 빈 경우 "(JSON에 없음)"으로 적었다. 책임 한 줄은 이름과 인용 경로에서 읽은 요약이며, 근거 link가 JSON뿐인 행은 패키지 내부를 이번에 열어보지 않았다.

## 프로세스와 배포 토폴로지

중심은 하나의 장기 실행 Node gateway 프로세스다. `openclaw` bin은 `openclaw.mjs`이고([`package.json` `bin` L23-L25](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/package.json#L23-L25)), Docker 이미지는 `tini` 아래 `docker-entrypoint.mjs`를 ENTRYPOINT로 실행하고, 기본 CMD는 `node openclaw.mjs gateway`다([`Dockerfile` `ENTRYPOINT/CMD` L466-L467](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/Dockerfile#L466-L467)). compose는 `openclaw-gateway` 서비스가 18789(gateway), 18790(bridge), 3978(MS Teams) 포트를 열고 `openclaw-cli` 서비스가 gateway의 network namespace를 공유한다([`docker-compose.yml` `ports/command` L68-L83](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L68-L83), [`docker-compose.yml` `openclaw-cli` L96-L98](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L96-L98)).

| 프로세스/런타임 | 실행 위치 | 근거 |
|---|---|---|
| CLI launcher `openclaw.mjs` → `src/entry.ts` | 사용자 호스트 또는 컨테이너. respawn과 node-host launcher 분기를 가짐 | [`openclaw.mjs` `runNodeHostLauncher, node-sqlite` L14-L33](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/openclaw.mjs#L14-L33), [`src/entry.ts` L3-L12](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L3-L12) |
| Gateway server | 같은 Node 프로세스. `noServer` WebSocketServer에 HTTP upgrade를 붙임 | [`src/gateway/server-start.ts` `startGatewayServerCore` L18-L18](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server-start.ts#L18-L18), [`src/gateway/server-runtime-state.ts` L297-L297](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server-runtime-state.ts#L297-L297) |
| Embedded agent executor | gateway 프로세스 내부 함수 호출. 조건이 맞으면 CLI backend로 위임 | [`src/agents/embedded-agent-runner/run-entry.ts` `runEmbeddedAgentEntry` L73-L73](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/run-entry.ts#L73-L73), [`src/agents/embedded-agent-runner/cli-backend-dispatch.ts` `runEmbeddedAgentViaCliBackendIfEligible` L21-L21](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/cli-backend-dispatch.ts#L21-L21) |
| Worker threads | gateway 프로세스 안의 `worker_threads`. 예: Postgres sync bridge, native lifecycle | [`src/infra/postgres-sync/connection.ts` `Worker + MessageChannel` L64-L75](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L75), [`src/infra/worker-native-lifecycle.worker.ts` L161-L161](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/worker-native-lifecycle.worker.ts#L161-L161) |
| ACP 외부 agent CLI | gateway/CLI가 child process로 spawn, stdio pipe | [`src/acp/client.ts` `spawn stdio pipe` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170) |
| ACP gateway bridge (`serveAcpGateway`) | 별도 CLI 프로세스. stdio에서 ndjson ACP를 받아 gateway로 전달 | [`src/acp/server.ts` `serveAcpGateway` L97-L97](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/server.ts#L97-L97), [`src/acp/server.ts` `ndJsonStream` L274-L274](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/server.ts#L274-L274) |
| Sandbox 컨테이너 | Docker/Podman backend가 관리하는 별도 컨테이너 | [`src/agents/sandbox/manage.ts` `backendId docker` L42-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42), [`src/agents/sandbox/manage.ts` L181-L181](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L181-L181) |
| Control UI | 브라우저. gateway WebSocket에 접속 | [`ui/src/api/gateway-browser-socket.ts` L78-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/ui/src/api/gateway-browser-socket.ts#L78-L78), [`src/gateway/desktop/audio-bridge.ts` `audioWss` L16-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/desktop/audio-bridge.ts#L16-L16) |
| Rust node host | 별도 바이너리. gateway에 TLS WebSocket으로 연결 | [`crates/openclaw-node-host/src/main.rs` `main/run_host` L1-L20](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/src/main.rs#L1-L20), [`crates/openclaw-node-host/Cargo.toml` L1-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/Cargo.toml#L1-L16), [`crates/openclaw-gateway-client/src/session.rs` L519-L519](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-gateway-client/src/session.rs#L519-L519) |
| macOS/iOS/Android 앱 | 사용자 기기. gateway 연결 코드 존재 (deps graph 밖) | [`apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift` L57-L59](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift#L57-L59) |
| Daemon 등록 | launchd(macOS) 등 OS service manager가 gateway를 관리 | [`src/daemon/launchd-exec.ts` `launchctl` L1-L14](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/daemon/launchd-exec.ts#L1-L14) |

```mermaid
flowchart LR
  Channels["Messaging platforms"]
  Browser["Control UI browser"]
  Apps["macOS iOS Android apps"]
  NodeHost["Rust node host"]
  AcpIde["ACP client IDE"]
  subgraph GW["Gateway host or container"]
    Gateway["Node gateway process"]
    Workers["worker_threads"]
    AcpBridge["openclaw acp bridge"]
    AcpChild["ACP agent CLI child"]
  end
  Sandbox["Docker sandbox container"]
  Providers["LLM provider APIs"]
  Store[("SQLite state files")]
  Channels -->|"HTTP ingress seen, others unchecked"| Gateway
  Browser -->|WebSocket| Gateway
  Apps -->|WebSocket| Gateway
  NodeHost -->|"TLS WebSocket"| Gateway
  AcpIde -->|"stdio ndjson"| AcpBridge
  AcpBridge -->|WebSocket| Gateway
  Gateway -->|"spawn stdio"| AcpChild
  Gateway -->|MessageChannel| Workers
  Gateway -->|"docker CLI"| Sandbox
  Gateway -->|HTTPS| Providers
  Gateway --> Store
```

| from | to | transport | 근거 link |
|---|---|---|---|
| Control UI | Gateway | WebSocket (`gatewayWebSocketTransportUrl`) | [`ui/src/api/gateway-browser-socket.ts` L78-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/ui/src/api/gateway-browser-socket.ts#L78-L78) |
| TS SDK/clients | Gateway | WebSocket (`ws`) | [`packages/gateway-client/src/client.ts` L479-L479](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/client.ts#L479-L479) |
| Rust node host | Gateway | TLS WebSocket (tokio-tungstenite) | [`crates/openclaw-gateway-client/src/session.rs` L519-L519](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-gateway-client/src/session.rs#L519-L519) |
| macOS app | Gateway | WebSocket + device token | [`apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift` L57-L59](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift#L57-L59) |
| ACP client | `openclaw acp` bridge | stdio ndjson (ACP) | [`src/acp/server.ts` L274-L274](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/server.ts#L274-L274) |
| Gateway/CLI | 외부 ACP agent | child_process stdio pipe | [`src/acp/client.ts` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170) |
| Gateway | Postgres sync worker | worker_threads + MessageChannel | [`src/infra/postgres-sync/connection.ts` L64-L75](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L75) |
| Gateway | Sandbox | Docker/Podman backend | [`src/agents/sandbox/manage.ts` L42-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42) |
| Docker host | Gateway | TCP 18789/18790/3978 | [`docker-compose.yml` L68-L83](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L68-L83) |

채널 플랫폼에서 gateway로 들어오는 전송은 채널 extension마다 다를 수 있다. inspected paths(MS Teams 3978 포트, plugin HTTP listener [`src/gateway/server/plugin-legacy-listeners.ts` `createServer` L67-L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server/plugin-legacy-listeners.ts#L67-L67))에서는 HTTP ingress가 확인되었다. 채널 전체의 ingress 방식은 확인하지 않았다.

## 의존 방향과 계층

```mermaid
flowchart LR
  extensions["extensions"]
  root["root"]
  packages_normalization_core["packages/normalization-core"]
  ui["ui"]
  packages_gateway_protocol["packages/gateway-protocol"]
  packages_model_catalog_core["packages/model-catalog-core"]
  packages_ai["packages/ai"]
  packages_media_core["packages/media-core"]
  packages_gateway_client["packages/gateway-client"]
  packages_llm_core["packages/llm-core"]
  packages_acp_core["packages/acp-core"]
  packages_net_policy["packages/net-policy"]
  packages_workboard_contract["packages/workboard-contract"]
  packages_worker_runtime["packages/worker-runtime"]
  packages_memory_host_sdk["packages/memory-host-sdk"]
  packages_session_url_contract["packages/session-url-contract"]
  packages_retry["packages/retry"]
  packages_agent_core["packages/agent-core"]
  packages_sdk["packages/sdk"]
  packages_markdown_core["packages/markdown-core"]
  extensions -->|20931| root
  root -->|7116| packages_normalization_core
  ui -->|755| packages_normalization_core
  ui -->|391| packages_gateway_protocol
  root -->|382| packages_model_catalog_core
  root -->|380| packages_ai
  ui -->|377| root
  root -->|201| ui
  root -->|193| packages_media_core
  extensions -->|169| packages_normalization_core
  ui -->|167| packages_gateway_client
  packages_ai -->|128| packages_normalization_core
  packages_ai -->|121| packages_llm_core
  root -->|115| packages_acp_core
  root -->|81| packages_net_policy
  root -->|79| packages_llm_core
  extensions -->|64| packages_workboard_contract
  root -->|58| packages_worker_runtime
  root -->|54| packages_gateway_client
  root -->|46| extensions
  root -->|38| packages_gateway_protocol
  packages_memory_host_sdk -->|32| packages_normalization_core
  ui -->|32| packages_session_url_contract
  packages_gateway_client -->|31| packages_gateway_protocol
  root -->|30| packages_retry
  packages_agent_core -->|28| packages_llm_core
  root -->|27| packages_session_url_contract
  ui -->|24| packages_retry
  packages_agent_core -->|22| packages_normalization_core
  extensions -->|21| packages_ai
  packages_gateway_client -->|20| packages_normalization_core
  root -->|20| packages_agent_core
  packages_model_catalog_core -->|17| packages_normalization_core
  packages_sdk -->|17| packages_normalization_core
  packages_gateway_protocol -->|13| packages_normalization_core
  ui -->|12| packages_net_policy
  packages_acp_core -->|10| packages_normalization_core
  packages_markdown_core -->|10| packages_normalization_core
  packages_worker_runtime -->|10| packages_normalization_core
  extensions -->|9| packages_gateway_protocol
```

전체 79개 edge 중 import 수 상위 40개만 그렸다. 빠진 39개는 count 9 이하이며 packages/session-url-contract→packages/normalization-core(9), ui→packages/workboard-contract(9), extensions→ui(8), ui→packages/model-catalog-core(8), packages/agent-core→packages/ai(7), packages/memory-host-sdk→root(7), ui→packages/mermaid-renderer(7), packages/ai→packages/model-catalog-core(6), packages/terminal-core→packages/normalization-core(6), packages/sdk→packages/gateway-client(5), root→packages/plugin-sdk(5), extensions→packages/model-catalog-core(4), packages/gateway-client→packages/net-policy(4), ui→packages/media-core(4), extensions→packages/gateway-client(3), packages/ai→packages/media-core(3), packages/media-generation-core→packages/normalization-core(3), packages/memory-host-sdk→packages/retry(3), packages/sdk→packages/gateway-protocol(3), packages/tool-call-repair→packages/normalization-core(3), root→packages/plugin-package-contract(3), extensions→packages/media-core(2), packages/gateway-client→packages/retry(2), packages/llm-core→packages/normalization-core(2), packages/memory-host-sdk→packages/media-core(2), packages/mermaid-renderer→packages/normalization-core(2), packages/net-policy→packages/normalization-core(2), packages/sdk→packages/retry(2), packages/sdk→root(2), root→packages/terminal-core(2), extensions→packages/llm-core(1), packages/ai→root(1), packages/gateway-protocol→root(1), packages/media-generation-core→packages/model-catalog-core(1), packages/model-catalog-core→packages/llm-core(1), packages/normalization-core→root(1), packages/sdk→packages/session-url-contract(1), root→packages/sdk(1), root→packages/workboard-contract(1)이다.

의도된 계층 (패키지 이름과 edge 방향에서 읽은 것, 문서로 확인한 것이 아님):

1. leaf: `packages/normalization-core`, `packages/retry`. normalization-core는 거의 모든 unit이 import한다(root→normalization-core 7116).
2. 계약/코어: `llm-core`, `model-catalog-core`, `gateway-protocol`, `session-url-contract`, `workboard-contract`, `net-policy`.
3. 기능 코어: `ai`(→llm-core 121), `agent-core`(→llm-core, ai), `gateway-client`(→gateway-protocol 31), `memory-host-sdk`, `acp-core`.
4. 앱: `root`(`src/`), `ui`, `extensions`, `packages/sdk`.

이 계층은 깨져 있다. JSON의 cycle은 17개 unit을 하나의 강결합 성분으로 묶는다: extensions, packages/acp-core, packages/agent-core, packages/ai, packages/gateway-client, packages/gateway-protocol, packages/llm-core, packages/mermaid-renderer, packages/model-catalog-core, packages/net-policy, packages/normalization-core, packages/sdk, packages/session-url-contract, packages/terminal-core, packages/worker-runtime, root, ui. 원인은 역방향 edge다. `extensions`→`root` 20931, `ui`→`root` 377, `root`→`ui` 201, `root`→`extensions` 46, 그리고 `packages/ai`, `gateway-protocol`, `normalization-core`, `sdk`, `memory-host-sdk`가 각각 `root`로 1-7개 import를 가진다. 즉 leaf여야 할 `normalization-core`도 root 하나를 import하여 cycle에 들어간다. extension은 `packages/plugin-sdk`(269 LOC, re-export 위주)를 거치기보다 root를 직접 import하는 비중이 압도적이다(extensions→plugin-sdk edge는 JSON에 없음; root→plugin-sdk 5).

경계 강제 장치 (inspected paths 기준):

- `.oxlintrc.json`의 `eslint/no-restricted-imports`가 `packages/worker-runtime`의 `openclaw`/`../../../src` import를 막는다([`.oxlintrc.json` `worker-runtime override` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304)). JSON에서 worker-runtime의 유일한 내부 edge가 normalization-core(10)인 것과 일치한다. 다만 normalization-core가 root를 import하므로 JSON의 cycle에는 worker-runtime도 포함된다.
- tsconfig project references는 `tsconfig.extensions.projects.json`에서 extensions와 그 테스트 config 두 개만 참조한다([`tsconfig.extensions.projects.json` L1-L7](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/tsconfig.extensions.projects.json#L1-L7)). 패키지 사이 방향을 강제하는 references는 inspected paths에서 확인되지 않았다.
- `src/plugin-activation-boundary.test.ts`가 존재하지만 이번에 assertion을 읽지 않았다. knip, dependency-cruiser 설정은 저장소 루트 `ls`에서 확인되지 않았다.
- Rust 쪽은 `openclaw-node-host`가 path dependency로 `openclaw-gateway-client`만 쓴다([`crates/openclaw-node-host/Cargo.toml` L1-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/Cargo.toml#L1-L16)). Cargo feature로 경계를 거는 설정은 inspected paths에서 확인되지 않았다.

## 데이터 저장소와 외부 서비스

| 저장소/서비스 | 소유 프로세스 | 근거 |
|---|---|---|
| agent별 SQLite `<agentDir>/openclaw-agent.sqlite` | gateway (agent session/transcript) | 문서 의도 [`docs/concepts/multi-agent.md` L1-L27](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L1-L27); source 경로(DB를 여는 코드가 아니라 경로 해석 코드) [`src/config/sessions/session-sqlite-target-paths.ts` `resolveUnsuffixedSqliteTargetFromSessionStorePath` L17-L47](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/config/sessions/session-sqlite-target-paths.ts#L17-L47). 이전에 인용한 `src/infra/update-candidate-state.ts` L234-L248은 update 시 백업 후보 경로를 나열하는 코드라 뺐다. gateway 프로세스가 이 DB를 여는 source 경로는 이번에 확인하지 못했다(미해결) |
| 공용 state SQLite (ingress queue 등) | gateway. channel ingress drain이 claim/complete 수행 | [`src/channels/message/ingress-drain.ts` `drainOnce` L580-L697](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697) (verification.md 1항에서 확인됨) |
| Postgres (선택적 sync) | gateway 안의 전용 worker thread | [`src/infra/postgres-sync/connection.ts` L64-L75](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L75) |
| LLM provider API | gateway 프로세스의 `packages/ai` 경유 provider 계층 | deps edge root→packages/ai 380 (JSON)만 근거다. provider 호출 코드는 읽지 않았다(미해결) |
| 메시징 플랫폼 API | gateway 시작 시 plugin 계획(`channelPluginIds` 포함)이 계산된다. 이 파일은 계획만 만들며 채널 extension을 실제로 로드하는 코드는 읽지 않았다 | [`src/plugins/gateway-startup-plugin-loader.ts` `resolveChannelPluginIds` L13-L19](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L13-L19), [`loadGatewayStartupPluginPlanWithMetadata` L33-L71](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L71) |
| Docker daemon | gateway (sandbox backend) | [`src/agents/sandbox/manage.ts` L42-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42) |

SQLite 접근이 프로세스 하나에 몰려 있다는 것은 구조 관찰이다. 동시 쓰기 안전성이나 crash 복구는 report.md "상태/자원 소유권" 표의 한계를 그대로 따른다.

## 골격 시퀀스

```mermaid
sequenceDiagram
  participant U as "User on channel"
  participant CH as "Channel extension"
  participant Q as "Ingress queue SQLite"
  participant D as "dispatchInboundMessage"
  participant A as "Embedded agent runner"
  participant P as "LLM provider"
  participant X as "ACP child or sandbox"
  U->>CH: message via platform API
  CH->>Q: admit and claim
  Q->>D: drainOnce then dispatch
  D->>A: dispatchReplyFromConfig to agent turn
  A->>P: HTTPS model call
  P-->>A: streamed response
  A->>X: tool run via spawn or docker
  X-->>A: tool result
  A-->>D: reply payload
  D-->>CH: ReplyDispatcher delivery
  CH-->>U: outbound message
```

참여자 근거: Channel extension의 plugin 시작 계획 [`src/plugins/gateway-startup-plugin-loader.ts` L33-L71](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L71); Ingress queue [`src/channels/message/ingress-drain.ts` `drainOnce` L580-L697](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697); dispatch [`src/auto-reply/dispatch.ts` `dispatchInboundMessage` L223-L298](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L223-L298); agent runner [`src/agents/embedded-agent-runner/run-entry.ts` `runEmbeddedAgentEntry` L73-L73](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/run-entry.ts#L73-L73); ACP child [`src/acp/client.ts` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170); sandbox [`src/agents/sandbox/manage.ts` L181-L181](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L181-L181). verification.md 1항대로 모든 채널이 durable queue에서 `dispatchInboundMessage`까지 같은 체인으로 이어지는지는 검증되지 않았다. 이 그림은 대표 경로이고 provider 호출 계층은 deps edge로만 연결했다. Control UI에서 오는 경로는 gateway RPC `agent` handler로 들어온다([`src/gateway/server-methods/agent-run-handler.ts` `agentRunHandler` L17-L27](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server-methods/agent-run-handler.ts#L17-L27)).

## 구조적 특징과 트레이드오프

1. **agent executor는 gateway 프로세스 안에 산다.** `runEmbeddedAgentEntry`가 함수 호출로 실행되고, 외부 프로세스는 CLI backend나 ACP를 고를 때만 생긴다([`src/agents/embedded-agent-runner/cli-backend-dispatch.ts` L21-L21](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/cli-backend-dispatch.ts#L21-L21), [`src/acp/client.ts` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170)). 장점은 호출 비용이 낮다는 것, 대가는 agent 실패가 gateway 수명과 묶인다는 것이다. report.md의 "subagent는 독립 Gateway instance 아님"과 일치한다.
2. **inspected paths에서 agent SQLite, ingress queue, Postgres worker가 gateway 프로세스에서 열린다.** (위 저장소 표; agent SQLite의 gateway 소유는 문서 의도이고 source 경로는 미해결.) 클라이언트(UI, 앱, node host)는 WebSocket으로만 붙는다. 분산 상태보다 단순하지만 수평 확장 경로는 inspected paths에서 확인되지 않았다.
3. **root는 29497 files / 7.7M LOC이고 extensions→root import는 20931건이다**(deps JSON, 테스트 포함). `packages/plugin-sdk`는 269 LOC의 re-export 위주 진입점이고 extensions→plugin-sdk edge는 JSON에 없다. 해석: extension이 `src/` 내부를 직접 참조하는 비중이 크므로 root는 모놀리스에 가깝고 plugin seam은 SDK 진입점보다 넓게 열려 있는 것으로 읽힌다.
4. **패키지 분리는 부분적이다.** 24개 packages 중 다수가 cycle에 들어가며 읽은 `.oxlintrc.json` 범위에서는 worker-runtime 규칙만 확인했고 나머지 override와 CI 경계 검사는 읽지 않았다([`.oxlintrc.json` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304)). 패키지 경계는 배포 단위보다는 코드 정리 단위로 읽힌다.
5. **프로세스 사이 공용 계약은 gateway-protocol이다.** ui→gateway-protocol 391, gateway-client→gateway-protocol 31, sdk→gateway-protocol 3; Rust 쪽은 별도 crate로 같은 WebSocket을 말한다. deps graph는 TS import만 측정하므로 Rust crate는 graph 간선에 나타나지 않는다. 두 구현의 동기화 방식은 확인하지 않았다.
6. **확장 seam은 세 곳이다.** (a) gateway에 in-process로 로드되는 extension/plugin([`src/plugins/registry.ts` L30-L49](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L30-L49)), (b) stdio ACP로 붙는 외부 agent CLI, (c) WebSocket으로 붙는 node host와 앱. (a)만 같은 주소 공간을 공유한다.
7. **inspected paths에서 확인된 격리 장치는 sandbox의 Docker/Podman backend와 compose의 cap_drop, no-new-privileges다.** ([`docker-compose.yml` L60-L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L60-L67)). report.md가 말한 대로 workspace는 hard sandbox가 아니며, 이 구조에서 보안 보장을 끌어내지 않는다.

## 미검토 범위

- `apps/*` 네이티브 앱(Swift, Kotlin)은 deps graph에 없고 gateway 연결 코드 몇 줄만 읽었다. 앱 내부 프로세스 구조는 보지 않았다.
- 채널 extension의 개별 ingress 전송(webhook, long-poll, WebSocket)은 전수 확인하지 않았다. `extensions/` 디렉터리 166개 중 채널 extension이 몇 개인지는 세지 않았다.
- `extensions` 내부 extension 간 edge는 JSON에서 한 unit으로 접혀 있어 계층을 볼 수 없다.
- `src/plugin-activation-boundary.test.ts`와 다른 boundary 테스트의 assertion, `.oxlintrc.json`의 나머지 override, CI 스크립트의 경계 검사는 읽지 않았다.
- `deploy/`, `fly.toml`, `render.yaml`의 클라우드 배포 구성과 `packages/*` 각 내부 구조는 열어보지 않았다.
- 실행하지 않았으므로 어느 worker/child가 실제로 기본 설정에서 뜨는지, 메모리·성능 특성은 알 수 없다.

## 독립 검증 반영

`architecture-verification.md`의 반박·한정·미해결 행을 로컬 checkout `/tmp/ragna-github-research/openclaw`(HEAD `aee313609a4d3d01185905f60089daa744fec7c2`)에서 다시 읽고 처리했다. 아무것도 실행하지 않았고 목록 확인과 파일 읽기만 했다. 수치는 측정값이라 permalink로 표현할 수 없는 부분은 측정 방법을 적었다.

| 주장 | 판정 | 조치 | 근거 link |
|---|---|---|---|
| extensions 행 "약 140개 plugin 패키지 묶음" | 반박 | 수정: 개수 표현을 측정값으로 교체. 내 측정은 `ls -A` 176개(숨김 파일 `.npmignore` 포함, 파일 10개), 디렉터리 166개, `package.json` 보유 162개다. 검증자의 175는 `ls -A`와 1 차이가 나며 디렉터리와 package.json 수는 일치한다. 같은 행의 `pnpm-workspace.yaml` 인용이 L1-L4라 `extensions/*`(L5)를 담지 못해 L1-L5로 고쳤다 | [`pnpm-workspace.yaml` L1-L5](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L5) |
| Docker 이미지는 `tini` 아래 `node openclaw.mjs gateway`를 기본 명령으로 둔다 | 한정 | 수정: L466 ENTRYPOINT는 `tini -s -- node /app/docker-entrypoint.mjs`, L467 CMD가 `node openclaw.mjs gateway`다. 문장과 인용 범위를 L466-L467로 바꿨다. 검증자가 옳았다 | [`Dockerfile` L465-L467](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/Dockerfile#L465-L467) |
| gateway-client 행 "ws server re-export" | 한정 | 한정: `src/websocket.ts`가 `ws`의 `WebSocketServer`를 로드해 export하는 것은 맞다. 다만 공개 진입점 `src/index.ts`의 export 목록(L3-L16)에는 `./websocket.js`가 없다. 행을 "내부 websocket.ts에 존재, index.ts 공개 surface에는 없음"으로 고쳤다. 검증자의 "읽지 않았다"는 해소했고 삭제 권고는 따르지 않았다 | [`websocket.ts` L25-L33](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/websocket.ts#L25-L33), [`index.ts` L3-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/index.ts#L3-L16) |
| 채널 → gateway "HTTP webhook or WS" | 한정 | 수정: 본문을 검증자 권고 문구로 바꾸고 mermaid edge 라벨을 `HTTP ingress seen, others unchecked`로 바꿨다 | [`plugin-legacy-listeners.ts` L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server/plugin-legacy-listeners.ts#L67-L67) |
| 구조 관찰 2 "상태가 gateway에 집중되어 있다" | 한정 | 수정: "inspected paths에서 ... gateway 프로세스에서 열린다"로 축소. agent SQLite의 gateway 소유는 문서 의도이고 source 경로는 미해결이라고 같은 항목에 적었다 | [`postgres-sync/connection.ts` L64-L75](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L75), [`ingress-drain.ts` L580-L697](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697) |
| 구조 관찰 3 "root가 사실상 모놀리스다" | 한정 | 수정: 수치(29497 files / 7.7M LOC, extensions→root 20931)를 먼저 쓰고 해석을 "해석:" 뒤로 옮겼다. 수치는 `architecture-deps.json`(재현은 verification 문서가 `cmp`로 확인)에서 온다 | [`.oxlintrc.json` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304) (경계 장치 비교용), `architecture-deps.json` |
| 구조 관찰 4 "강제 장치는 worker-runtime lint rule 하나만" | 한정 | 수정: "읽은 `.oxlintrc.json` 범위에서는 worker-runtime 규칙만 확인, 나머지 override와 CI 검사는 읽지 않았다"로 변경. checkout에서 worker-runtime override(L290)를 다시 확인했다 | [`.oxlintrc.json` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304) |
| 구조 관찰 5 "Rust crate는 graph에서 이를 import하지 않는다" | 한정 | 수정: deps graph는 TS import만 측정하므로 Rust crate가 간선에 없는 것은 측정 방식 때문이라고 고쳤다 | [`openclaw-node-host/Cargo.toml` L1-L16](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/Cargo.toml#L1-L16) |
| 구조 관찰 7 "격리는 컨테이너 단위로만 구조화되어 있다" | 한정 | 수정: "inspected paths에서 확인된 격리 장치는 sandbox의 Docker/Podman backend와 compose의 cap_drop, no-new-privileges"로 변경. 보안 보장은 도출하지 않는다 | [`docker-compose.yml` L60-L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L60-L67), [`sandbox/manage.ts` L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42) |
| 메시징 플랫폼 API "gateway에 로드된 채널 extension" | 한정 | 한정 + 유지(범위): 검증자는 인용을 L33-L40으로 줄이라 했으나 파일이 77줄이고 `loadGatewayStartupPluginPlanWithMetadata`가 L33-L71이라 전체 범위는 유효하다. 대신 이 함수가 만드는 것은 plugin "시작 계획"(`channelPluginIds`는 L13-L19)이고 extension 로딩 자체가 아니므로 주장을 "계획이 계산된다"로 낮추고 L33-L71, L13-L19를 인용했다. 시퀀스 절의 같은 인용도 맞췄다 | [`gateway-startup-plugin-loader.ts` L13-L19](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L13-L19), [L33-L71](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L71) |
| agent별 SQLite 행의 source 인용 `update-candidate-state.ts` | 미해결 | 수정(인용만): 해당 코드는 update 시 백업 후보 경로를 나열한다(L234-L248). 경로 해석 코드 `session-sqlite-target-paths.ts` L17-L47(`agents/<id>/agent/openclaw-agent.sqlite`)로 교체하고 "DB를 여는 코드는 아님"을 적었다. gateway가 이 DB를 여는 source 경로는 확인하지 못해 미해결로 남긴다 | [`session-sqlite-target-paths.ts` L17-L47](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/config/sessions/session-sqlite-target-paths.ts#L17-L47), [`multi-agent.md` L9-L21](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L9-L21) |
| 저장소 표 "LLM provider API `packages/ai` 경유 provider 계층"과 mermaid/시퀀스의 HTTPS 호출 edge | 미해결 | 미해결(open): 표에 "deps edge만 근거, 호출 코드는 읽지 않았다"를 명시했다. 도식 자체는 바꾸지 않았다 | `architecture-deps.json` edge root→packages/ai 380 |
| deps-only 패키지 행의 책임 한 줄과 "plugin-sdk 269 LOC re-export" | 미해결 | 미해결(open): 패키지 내부를 열지 않았다는 기존 병합 메모를 유지 | `architecture-deps.json` `units` |
| iOS, Android 앱의 gateway 연결, 채널 extension 개별 ingress, 기본 설정에서 실제로 뜨는 worker/child | 미해결 | 미해결(open): 미검토 범위에 남겼다. 채널 extension 개수 표기는 "약 140개"에서 개수를 쓰지 않는 문장으로 바꿨다 | — |

조치 집계: 수정 8행(extensions, Dockerfile, 채널→gateway, 관찰 2·3·4·5·7), 한정 2행(gateway-client, 메시징 플랫폼 API), 유지 1건(메시징 플랫폼 API의 L33-L71 인용 범위). 미해결 5행은 open으로 남았고 그중 agent SQLite는 인용만 교체했다.
