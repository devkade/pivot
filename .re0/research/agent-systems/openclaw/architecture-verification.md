# OpenClaw 아키텍처 구조 독립 검증

## 범위와 방법

Verification covered `architecture.md`, `architecture-deps.json`, and `architecture-deps.mjs` against `openclaw/openclaw` at `aee313609a4d3d01185905f60089daa744fec7c2`. `git rev-parse HEAD` matched the pin. Claims were checked against checkout files, without relying on external websites, documentation, or dependency repositories.

- 테스트: assertion을 읽기만 했다. 테스트, 빌드, 설치, 스크립트는 실행하지 않았다.
- 증거 구분: 문서 의도(docs/주석), source 경로(실제 호출/생성 코드), 테스트 assertion(읽은 내용)을 나누어 적었다.
- 부정 주장: "inspected paths에서 확인되지 않음"으로만 표기한다. 저장소 전체 부재를 단정하지 않는다.
- 성능, RAM, 보안 보장: 구조나 README 주장으로부터 도출하지 않는다.

판정 라벨:

- **확인**: 인용한 코드/문서가 주장의 범위를 직접 뒷받침한다.
- **반박**: 인용한 source가 주장과 다른 사실을 보인다. 반박 행에는 counter-evidence link를 붙였다.
- **한정**: 핵심은 맞으나 범위나 조건이 빠졌다.
- **미해결**: 검사한 경로만으로 판정할 수 없다.

## 주요 주장 판정

### 1. 컴포넌트 표

| 행 | 주장 | 판정 | 근거 |
|---|---|---|---|
| root | CLI, gateway, runner, channels, plugins 호스트 (`src/`) 진입점 `src/entry.ts` | 확인 | [`src/entry.ts` `entry imports` L3-L12](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/entry.ts#L3-L12). 읽은 범위에 import 문이 있다. |
| extensions | "약 140개 plugin 패키지 묶음" | **반박** | `extensions/` 아래 항목은 175개이고 디렉터리는 166개, `package.json`을 가진 것은 162개다(checkout 목록 확인, 숫자는 측정값이며 permalink로 표현할 수 없다). 워크스페이스 정의: [`pnpm-workspace.yaml` L1-L4](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L4). |
| ui | Control UI 브라우저 클라이언트, gateway WebSocket 접속 | 확인 | [`ui/src/api/gateway-browser-socket.ts` L78-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/ui/src/api/gateway-browser-socket.ts#L78-L78). UI 의존성은 `solid-js`, `lit`이다(`ui/package.json`). |
| packages/gateway-client | TS gateway WebSocket client와 ws server re-export | 한정 | [`packages/gateway-client/src/client.ts` L479-L479](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/packages/gateway-client/src/client.ts#L479-L479)에서 WebSocket 사용은 확인했다. "ws server re-export"는 읽지 않았다. |
| crates/openclaw-node-host | Rust headless node host, gateway-client crate로 연결 | 확인 | [`crates/openclaw-node-host/src/main.rs` `main` L1-L20](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/src/main.rs#L1-L20) |
| crates/openclaw-gateway-client | Rust gateway WebSocket client, TLS connect | 확인 | [`crates/openclaw-gateway-client/src/session.rs` `connect_async_tls_with_config` L519-L519](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-gateway-client/src/session.rs#L519-L519) |
| packages/worker-runtime | worker 런타임, lint로 src 의존 금지 | 확인 | [`.oxlintrc.json` `no-restricted-imports` L289-L304](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304). 읽은 override가 worker-runtime 규칙이다. |
| 나머지 deps-only 행 (packages/ai, gateway-protocol, memory-host-sdk, agent-core, markdown-core, sdk, normalization-core, tool-call-repair, model-catalog-core, terminal-core, llm-core, acp-core, session-url-contract, net-policy, retry, workboard-contract, mermaid-renderer, plugin-package-contract, plugin-sdk, media 병합 행) | 책임 한 줄과 "plugin-sdk 269 LOC re-export" 등 | 미해결 | 이 행들은 JSON의 units(이름, files/LOC, entrypoints)만 근거로 한다. 패키지 내부 코드는 열지 않았다. |

### 2. 프로세스 토폴로지 edge

| 항목 | 주장 | 판정 | 근거 |
|---|---|---|---|
| openclaw bin | `openclaw` bin은 `openclaw.mjs` | 확인 | [`package.json` `bin` L23-L25](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/package.json#L23-L25) |
| Dockerfile 기본 명령 | "`tini` 아래 `node openclaw.mjs gateway`를 기본 명령으로 둔다" | 한정 | [`Dockerfile` L465-L467](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/Dockerfile#L465-L467). L465는 HEALTHCHECK(`node dist/docker-healthcheck.js`), L466은 ENTRYPOINT(`tini -s -- node /app/docker-entrypoint.mjs`), L467은 CMD(`node openclaw.mjs gateway`)다. `tini` 아래에서 실행되는 것은 `docker-entrypoint.mjs`이고 `openclaw.mjs gateway`는 CMD다. |
| compose 포트 | gateway 서비스가 18789, 18790, 3978 포트를 연다 | 확인 | [`docker-compose.yml` `ports` L68-L71](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L68-L71), [`command` L74-L83](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L74-L83) |
| CLI 네트워크 공유 | `openclaw-cli`가 gateway의 network namespace를 공유 | 확인 | [`docker-compose.yml` `openclaw-cli` `network_mode` L96-L98](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L96-L98) |
| 권한 축소 | cap_drop, no-new-privileges | 확인 | [`docker-compose.yml` L60-L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L60-L67). 설정이 있다는 사실만 확인했고 효과는 판정하지 않았다. |
| Gateway WebSocket | 같은 프로세스의 `noServer` WebSocketServer에 HTTP upgrade를 붙임 | 확인 | [`src/gateway/server-start.ts` `startGatewayServerCore` L18-L18](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server-start.ts#L18-L18), [`src/gateway/server-runtime-state.ts` L297-L300](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server-runtime-state.ts#L297-L300) |
| Embedded agent | gateway 내부 함수 호출, 조건에 따라 CLI backend로 위임 | 확인 | [`src/agents/embedded-agent-runner/run-entry.ts` `runEmbeddedAgentEntry` L73-L73](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/run-entry.ts#L73-L73), [`cli-backend-dispatch.ts` `runEmbeddedAgentViaCliBackendIfEligible` L21-L21](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/cli-backend-dispatch.ts#L21-L21) |
| Worker threads | Postgres sync bridge, native lifecycle worker | 확인 | [`src/infra/postgres-sync/connection.ts` L64-L77](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L77), [`src/infra/worker-native-lifecycle.worker.ts` L161-L161](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/worker-native-lifecycle.worker.ts#L161-L161) |
| ACP 외부 agent | gateway/CLI가 child process를 stdio pipe로 spawn | 확인 | [`src/acp/client.ts` `spawn` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170) |
| ACP bridge | `serveAcpGateway`가 stdio ndjson을 받아 gateway로 전달 | 확인 | [`src/acp/server.ts` `serveAcpGateway` L97-L97](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/server.ts#L97-L97), [`ndJsonStream` L274-L274](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/server.ts#L274-L274) |
| Sandbox | Docker/Podman backend가 관리하는 별도 컨테이너 | 확인 | [`src/agents/sandbox/manage.ts` `backendId docker` L42-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42), [L181-L181](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L181-L181) |
| Control UI 접속 | 브라우저가 gateway WebSocket에 접속 | 확인 | [`ui/src/api/gateway-browser-socket.ts` L78-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/ui/src/api/gateway-browser-socket.ts#L78-L78), [`src/gateway/desktop/audio-bridge.ts` `audioWss` L14-L18](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/desktop/audio-bridge.ts#L14-L18) |
| Rust node host | 별도 바이너리, gateway에 TLS WebSocket으로 연결 | 확인 | [`crates/openclaw-node-host/src/main.rs` L1-L20](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-node-host/src/main.rs#L1-L20), [`crates/openclaw-gateway-client/src/session.rs` L519-L519](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/crates/openclaw-gateway-client/src/session.rs#L519-L519) |
| macOS 앱 | 기기에서 gateway에 WebSocket과 device token으로 연결 | 확인 | [`apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift` L57-L59](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/apps/macos/Sources/OpenClaw/GatewayConnection+ControlUIAuth.swift#L57-L59). iOS, Android 연결은 이번에 읽지 않았다. |
| Daemon 등록 | launchd 등 OS service manager 연동 | 확인 | [`src/daemon/launchd-exec.ts` `launchctl` L1-L14](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/daemon/launchd-exec.ts#L1-L14) |
| Plugin HTTP listener | plugin HTTP listener의 `createServer` | 확인 | [`src/gateway/server/plugin-legacy-listeners.ts` L65-L69](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/server/plugin-legacy-listeners.ts#L65-L69) |
| 채널 → gateway | "HTTP webhook or WS" | 한정 | 근거는 MS Teams 포트(3978)와 plugin HTTP listener뿐이다. 약 140개 채널 extension의 ingress 방식은 전수 확인하지 않았다. |
| 표의 edge 행 (Gateway/CLI → ACP agent, Gateway → Postgres worker, Gateway → Sandbox, Docker host → Gateway) | 각 transport | 확인 | 위 항목과 같은 근거다. |
| Gateway → LLM provider | mermaid의 HTTPS 호출 edge | 미해결 | 근거 없이 deps의 `root → packages/ai` edge(380)만 있다. provider 호출 경로는 읽지 않았다. |

### 3. 구조 관찰

| 번호 | 주장 | 판정 | 근거와 범위 |
|---|---|---|---|
| 1 | agent executor는 gateway 프로세스 안에 있고, 외부 프로세스는 CLI backend나 ACP를 고를 때만 생긴다 | 확인 | [`cli-backend-dispatch.ts` L21-L21](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/cli-backend-dispatch.ts#L21-L21), [`src/acp/client.ts` L152-L170](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/acp/client.ts#L152-L170) |
| 2 | 상태가 gateway 프로세스에 집중되어 있다 | 한정 | agent별 SQLite, ingress queue, Postgres worker가 gateway 쪽에서 열린다는 점은 데이터 저장소 절의 근거로 확인했다. "집중"은 inspected paths에서 본 범위일 뿐이다. 수평 확장 경로는 inspected paths에서 확인되지 않음. |
| 3 | root가 사실상 모놀리스이고 extensions→root import가 20931건이다 | 한정 | deps JSON에서 root 29497 files / 7.7M LOC(테스트 포함), extensions→root 20931은 측정값으로 확인된다. "사실상 모놀리스"는 해석이므로 수치 옆에 두어야 한다. |
| 4 | 패키지 분리는 부분적이고 강제 장치는 worker-runtime lint rule 하나만 보였다 | 한정 | JSON에서 17개 unit으로 이루어진 SCC 하나가 확인된다. lint 규칙은 `.oxlintrc.json`의 override에서 worker-runtime 규칙 하나를 봤다. 나머지 override와 CI 경계 검사는 읽지 않았다. |
| 5 | gateway-protocol이 TS 쪽 공용 계약이고 Rust crate는 graph에서 이를 import하지 않는다 | 한정 | deps JSON에서 ui→gateway-protocol 391 등은 확인된다. 그러나 deps graph는 TS import만 측정하므로 Rust 쪽 간선이 없는 것은 측정 방식에서 나온다. 두 구현의 동기화 방식은 inspected paths에서 확인되지 않음. |
| 6 | 확장 seam은 세 곳이다: in-process plugin, stdio ACP agent, WebSocket node/app | 확인 | [`src/plugins/registry.ts` L30-L49](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L30-L49). 세 seam의 전송 방식은 위 프로세스 절의 근거와 같다. |
| 7 | 격리는 컨테이너 단위로만 구조화되어 있다 | 한정 | sandbox의 Docker/Podman backend와 compose의 cap_drop, no-new-privileges는 확인했다([`docker-compose.yml` L60-L67](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L60-L67)). "only"는 부정 주장이므로 inspected paths에서 확인된 장치로 한정해야 한다. 보안 보장은 도출하지 않는다. |

### 4. 데이터 저장소

| 저장소/서비스 | 주장 | 판정 | 근거와 범위 |
|---|---|---|---|
| agent별 SQLite `<agentDir>/openclaw-agent.sqlite` | gateway가 session/transcript 소유 | 미해결 | 문서 의도는 [`docs/concepts/multi-agent.md` L1-L27](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L1-L27)에 있다. source 경로로 든 [`src/infra/update-candidate-state.ts` L232-L250](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/update-candidate-state.ts#L232-L250)이 agent session SQLite를 만드는 코드인지 이번에 확인하지 못했다. |
| 공용 state SQLite (ingress queue) | channel ingress drain이 claim/complete 수행 | 확인 | [`src/channels/message/ingress-drain.ts` `drainOnce` L580-L697](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697), [`ingress-queue.kernel.ts` L229-L276](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.kernel.ts#L229-L276). 재시도와 중복 방지의 보장 범위는 판정하지 않았다. |
| Postgres (선택 sync) | gateway 안의 전용 worker thread | 확인 | [`src/infra/postgres-sync/connection.ts` L64-L77](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/postgres-sync/connection.ts#L64-L77) |
| LLM provider API | `packages/ai` 경유 provider 계층 | 미해결 | deps edge `root → packages/ai` 380만 확인했다. 호출 코드는 읽지 않았다. |
| 메시징 플랫폼 API | gateway에 로드된 채널 extension | 한정 | [`src/plugins/gateway-startup-plugin-loader.ts` L33-L40](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L40)에서 loader 시작부만 읽었다. L70까지의 로드 범위와 모든 채널은 확인하지 않았다. |
| Docker daemon | gateway가 sandbox backend로 사용 | 확인 | [`src/agents/sandbox/manage.ts` L42-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/sandbox/manage.ts#L42-L42) |

## deps 재현

- From this report’s directory, with `checkout` set to the pinned source checkout: `node architecture-deps.mjs "$checkout" > deps-reproduced.json`. The original run exited 0 with empty stderr.
- `cmp deps-reproduced.json architecture-deps.json` exited 0 in the original verification; the files were byte-identical.
- 측정값: 29개 unit, 79개 edge, SCC 1개(17 unit).

## 링크 점검

- architecture.md의 permalink 62개(고유 37개, path와 line range 기준)를 기계적으로 점검했다. 파일 누락, 범위 밖 line, 다른 SHA는 없었다.
- 이 점검은 line range가 존재하는지만 본다. 범위가 인용한 symbol을 담는지는 48개 항목의 symbol 토큰 대조로 따로 확인했다. 불일치는 세 곳이었다. `src/entry.ts` L3-L12는 import를 담고 있어 확인으로 처리했고, `Dockerfile` L465-L467은 HEALTHCHECK/ENTRYPOINT/CMD를 담고 있어 라벨을 고치는 한정으로 처리했으며, `.oxlintrc.json` L289-L304는 worker-runtime override라 확인으로 처리했다.

## 수정 권고

반박과 한정 항목에 대해 `architecture.md`의 해당 문장을 다음 텍스트로 바꾸는 것을 권한다.

1. **extensions 행 (반박)** `약 140개 plugin 패키지 묶음` → `extensions/ 아래 항목 175개, 그중 디렉터리 166개, package.json 보유 162개(checkout 목록 기준, 측정 시점 고정)`
2. **Dockerfile 기본 명령 (한정)** `Docker 이미지는 tini 아래 node openclaw.mjs gateway를 기본 명령으로 둔다` → `Docker 이미지는 tini 아래 docker-entrypoint.mjs를 ENTRYPOINT로 실행하고, 기본 CMD는 node openclaw.mjs gateway다`. 근거 라벨도 `ENTRYPOINT/CMD`를 `HEALTHCHECK/ENTRYPOINT/CMD` 또는 `ENTRYPOINT/CMD L466-L467`로 바꾼다.
3. **gateway-client 행 (한정)** `ws server re-export` 부분을 삭제하거나 해당 파일을 읽은 뒤 다시 쓴다.
4. **채널 → gateway (한정)** `채널 extension이 HTTP webhook 또는 WS로 gateway에 들어온다` → `inspected paths(MS Teams 3978 포트, plugin HTTP listener)에서는 HTTP ingress가 확인되었다. 채널 전체의 ingress 방식은 확인하지 않았다.`
5. **구조 관찰 2 (한정)** `상태가 gateway에 집중되어 있다` → `inspected paths에서 agent SQLite, ingress queue, Postgres worker가 gateway 프로세스에서 열린다.`
6. **구조 관찰 3 (한정)** `root가 사실상 모놀리스다` → 수치를 먼저 쓰고 해석을 뒤에 둔다. `root는 29497 files / 7.7M LOC이고 extensions→root import는 20931건이다(deps JSON).`
7. **구조 관찰 4 (한정)** `강제 장치는 worker-runtime lint rule 하나만 보였다` → `읽은 .oxlintrc.json 범위에서는 worker-runtime 규칙만 확인했다. 나머지 override와 CI 검사는 읽지 않았다.`
8. **구조 관찰 5 (한정)** `Rust crate는 graph에서 이를 import하지 않는다` → `deps graph는 TS import만 측정하므로 Rust crate는 graph 간선에 나타나지 않는다. 두 구현의 동기화 방식은 확인하지 않았다.`
9. **구조 관찰 7 (한정)** `격리는 컨테이너 단위로만 구조화되어 있다` → `inspected paths에서 확인된 격리 장치는 sandbox의 Docker/Podman backend와 compose의 cap_drop, no-new-privileges다.`
10. **메시징 플랫폼 API (한정)** gateway-startup-plugin-loader 인용 범위를 `L33-L40`으로 줄이거나 L70까지 읽은 뒤 쓴다.
11. **agent SQLite 행 (미해결 → 재확인 필요)** `src/infra/update-candidate-state.ts` 인용을 agent session SQLite 생성 코드로 다시 찾거나, 인용을 제거하고 문서 의도만 남긴다.
12. **LLM provider 행 (미해결)** provider 호출 코드를 확인하기 전까지 deps edge만 근거로 쓴다고 명시한다.

## 미해결

- deps-only 패키지 행의 책임 한 줄과 "plugin-sdk 269 LOC re-export" 주장. 패키지 내부를 열지 않았다.
- Gateway → LLM provider HTTPS 호출 edge. 호출 코드를 읽지 않았다.
- agent SQLite 경로의 source 인용(update-candidate-state.ts). 실제 생성 코드를 찾지 못했다.
- iOS, Android 앱의 gateway 연결. macOS 앱만 읽었다.
- 채널 extension 약 140개(실제 166개 디렉터리)의 개별 ingress 방식은 전수 확인하지 않았다.
- 실행하지 않았으므로 기본 설정에서 어떤 worker/child가 실제로 뜨는지, 메모리와 성능 특성은 알 수 없다.

## 라벨 집계

- 확인 26, 한정 9, 반박 1, 미해결 4 (전체 40 항목).
- 반박 목록: extensions 행 "약 140개 plugin" 하나.
