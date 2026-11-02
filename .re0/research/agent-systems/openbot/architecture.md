# OpenBot 아키텍처 구조

## 커밋과 범위

- 저장소: nightly-labs/openbot, 로컬 checkout `/Users/devkade/src/lab/supervisor-bot/openbot`
- SHA: `5a3d08067ccda426ca16b05830ba5030f1555110` (`git rev-parse HEAD`로 확인)
- 읽은 것: `architecture-deps.json`(측정된 import 그래프, 17 units, 53 edges, cycles 없음), 루트 `package.json`, `biome.json`, `tsconfig.json`, `knip.config.ts`, `docs/ARCHITECTURE.md`, `remote/README.md`, `docker/compose.yaml`, `apps/auth-api/wrangler.jsonc`, `src/main`·`src/preload`·`src/backend`·`src/renderer`의 진입점과 프로세스 경계 파일들.
- 아무것도 실행하지 않았습니다. 빌드, 테스트, 스크립트 모두 돌리지 않았고, 테스트 파일도 읽기만 했습니다.
- 근거는 세 종류로 나눠 씁니다. "문서 의도"는 docs/주석, "소스 경로"는 실제 호출 지점, "테스트"는 읽은 테스트의 단언입니다.

## 컴포넌트 지도

files/LOC는 deps JSON 값이며 테스트 파일을 포함합니다(JSON notes). 진입점은 JSON의 `entrypoints` 첫 항목이고, 비어 있으면 "-"로 둡니다.

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 link |
|---|---|---|---|---|---|
| src/main | src/main | Electron main 프로세스. 창, IPC handler, 서비스 조립, 원격 서버 관리 | index.ts | 418 / 94407 | [createApplicationServices](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096) |
| src/preload | src/preload | contextBridge로 `window.openbot` API를 노출하고 IPC 응답을 decode | index.ts | 33 / 5570 | [exposeInMainWorld](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L1286-L1286) |
| src/renderer | src/renderer | SolidJS UI, team WebRTC 클라이언트 | - | 648 / 127753 | [createDataChannel](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/renderer/src/features/team/team-webrtc.ts#L458-L461) |
| src/backend | src/backend | agent 실행기(AgentService), provider CLI 연결, SQLite 저장 | - | 332 / 120438 | [AgentService.sendMessage](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L4368-L4368) |
| @openbot/contracts | packages/contracts | 모든 surface가 공유하는 IPC/route 계약과 타입 | ./src/agent-memory-context.ts | 283 / 46147 | [contracts noRestrictedImports](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L194-L227) |
| @openbot/ui | packages/ui | 공유 SolidJS UI 컴포넌트 | ./src/alert.tsx | 450 / 104889 | [ui includes](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L150-L152) |
| @openbot/team-client | packages/team-client | 원격 host와의 WebRTC peer/team 클라이언트 | ./src/agent-message-text.ts | 42 / 10788 | [createPeerConnection](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/team-client/src/remote-peer.ts#L1092-L1093) |
| @openbot/i18n | packages/i18n | 번역 문자열과 format | ./src/format.ts | 1394 / 159839 | deps JSON |
| @openbot/auth-api | apps/auth-api | Cloudflare Worker 제어 평면(로그인, 멤버십, D1/R2) | - | 468 / 67113 | [createWorkerHandler](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/src/worker-entry.ts#L4-L4) |
| @openbot/remote-api | remote/api | Bun으로 도는 Signal 서비스(SDP/ICE 중계, 메신저 ingress) | - | 11 / 5685 | [.ws("/v1/signal")](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/app.ts#L358-L358) |
| @openbot/mobile | apps/mobile | Expo/React Native 모바일 앱 | expo-router/entry | 698 / 93754 | deps JSON |
| (병합) 소형 공유 패키지: @openbot/brand, @openbot/logging, @openbot/telemetry, @openbot/user-errors | packages/brand, packages/logging, packages/telemetry, packages/user-errors | 로고/토큰, logger, analytics, 사용자 오류 표현. 다른 unit이 import만 하는 leaf에 가까운 패키지 | ./src/index.ts 등 | 12/943, 3/1022, 6/708, 2/267 | deps JSON |
| (병합) 소형 웹 앱: @openbot/site-router, @openbot/status | apps/site-router, apps/status | site-router는 R2 기반 Cloudflare Worker, status는 Vite 상태 페이지 | - | 1/442, 9/2329 | [wrangler config](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/site-router/wrangler.jsonc#L1-L3) |

병합 노트: brand, logging, telemetry, user-errors는 1-12 files 규모의 leaf 패키지라 한 행으로 합쳤습니다. site-router와 status는 데스크톱 경로와 import 연결이 각각 1-3개라 한 행으로 합쳤습니다. 17 units 모두 위 표에 있습니다. `apps/slack-app`, `apps/discord-app`, `apps/telegram-app`은 deps JSON unit이 아니며, git ls-files 기준 slack-app에는 `development/manifest.json`, `production/manifest.json`, `.slack/*.json`, `README.md`, `LAUNCH.md`가 있고, discord-app과 telegram-app에는 `README.md`만 있습니다.

## 프로세스와 배포 토폴로지

실제로 도는 프로세스(소스 경로 기준):

- **Electron main**: `src/main/index.ts`가 서비스를 조립합니다. deps JSON에서 `src/main -> src/backend` edge가 273개라, backend 코드 대부분이 main 프로세스 안에서 in-process로 돕니다([createApplicationServices](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096)).
- **renderer와 preload**: preload가 `ipcRenderer.invoke`를 감싸 `window.openbot`을 노출합니다([invoke/on](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L317-L324), [exposeInMainWorld](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L1286-L1286)). main은 `handleTrusted`로 `ipcMain.handle`을 등록합니다([handleTrusted](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L136)).
- **utilityProcess 3종**: agent database host([utilityProcess.fork](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L12-L16)), voice speech host([voice-speech-host-process](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-speech-host-process.ts#L9-L12)), voice transcription host([utilityProcess.fork, voice-transcription-host-process.ts L12](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L15)). database host는 `process.parentPort`로 통신한다고 주석에 적혀 있습니다(문서 의도, [src/backend/agent-data/agent-database-host.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L365-L367)).
- **provider CLI 자식 프로세스**: Codex app-server는 `spawn` 후 stdio로 붙고([AppServerClient spawn](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97)), ACP agent(OpenCode, Antigravity 등)는 `AcpConnection`이 stdio를 Web stream으로 감싸 ACP로 말합니다([AcpConnection](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L122)).
- **Signal 서비스**(remote/api, Bun): `WSS /v1/signal`과 health `Bun.serve`([remote/api/src/app.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/app.ts#L358-L358), [healthServer](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/index.ts#L366-L366)). README는 coturn과 함께 compose로 배포한다고 적습니다(문서 의도, [Flow](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L8-L16)).
- **Cloudflare Workers**: auth-api(D1, R2)([d1_databases/r2_buckets](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/wrangler.jsonc#L67-L90))와 site-router.
- **self-hosted/hosted server**: 같은 OpenBot 앱을 Docker 컨테이너로 띄우는 형태입니다([services.openbot](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L7-L21)). 패키징된 Linux 빌드에서 `OPENBOT_HOSTED_SERVER=1`이면 hosted 모드로 동작합니다([takeHostedServerEnvironment](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/hosted-server-bootstrap.ts#L38-L41)).
- **mobile**: Expo 앱. WebRTC peer는 `@openbot/team-client`에 있고([packages/team-client/src/remote-peer.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/team-client/src/remote-peer.ts#L1092-L1093)), mobile은 이 패키지를 94번 import합니다(deps JSON). `apps/mobile/src` 자체에서 `RTCPeerConnection`은 inspected paths에서 확인되지 않음.

```mermaid
flowchart LR
  subgraph Desktop["Desktop or hosted host"]
    R["renderer (SolidJS)"]
    P["preload"]
    M["Electron main + backend"]
    DB["agent-database-host (utilityProcess)"]
    V["voice-speech-host (utilityProcess)"]
    VT["voice-transcription-host (utilityProcess)"]
    CX["codex app-server (child)"]
    ACP["ACP agent CLI (child)"]
  end
  MOB["mobile (Expo)"]
  SIG["Signal (remote/api, Bun)"]
  TURN["coturn"]
  AUTH["auth-api Worker"]
  D1[("D1 + R2")]
  R -->|"contextBridge"| P
  P -->|"ipcRenderer.invoke"| M
  M -->|"parentPort"| DB
  M -->|"parentPort"| V
  M -->|"utilityProcess"| VT
  M -->|"stdio"| CX
  M -->|"stdio ACP"| ACP
  R -->|"WSS /v1/signal"| SIG
  MOB -->|"WSS /v1/signal"| SIG
  R -.->|"WebRTC data channels"| MOB
  SIG --> TURN
  M -->|"HTTPS"| AUTH
  AUTH --> D1
  AUTH -->|"revocation outbox"| SIG
```

다이어그램의 `M -->|HTTPS| AUTH`는 remote/README.md L10-L11의 문서 의도이고 호출 지점은 추적하지 않았습니다. `AUTH -->|revocation outbox| SIG`의 outbox 존재는 auth-api 주석([disconnect outbox 주석, remote-control-plane.ts L1700-L1701](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/src/server/remote-control-plane.ts#L1700-L1701))이 근거이며 Signal로의 전달 지점은 추적하지 않았습니다.

| from | to | transport | 근거 link |
|---|---|---|---|
| renderer | preload | contextBridge `window.openbot` | [src/preload/index.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L1286-L1286) |
| preload | main | Electron IPC invoke/on | [src/preload/index.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L317-L324), [src/main/trusted-ipc.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L136) |
| main | agent-database-host | utilityProcess + parentPort | [src/main/agent-database-host-process.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L12-L16) |
| backend(main) | codex app-server | child_process spawn, stdio | [src/backend/app-server-client.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97) |
| backend(main) | ACP agent CLI | child_process spawn, stdio ACP | [src/backend/acp-connection.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L122) |
| renderer/mobile | Signal | WSS `/v1/signal` (SDP/ICE 중계) | [remote/api/src/app.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/app.ts#L358-L358), [remote/README.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L8-L16) |
| client | host | WebRTC data channel `rpc`/`events`/`files`/`desktop` | [src/renderer/src/features/team/team-webrtc.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/renderer/src/features/team/team-webrtc.ts#L458-L461) |
| main | 원격 host API | HTTP fetch | [#client.fetch](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/remote-server-manager.ts#L1596-L1596) |
| auth-api | D1/R2 | Worker binding | [apps/auth-api/wrangler.jsonc](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/wrangler.jsonc#L67-L90) |

## 의존 방향과 계층

아래 그림은 deps JSON 53 edges 중 count가 4 이상인 39개입니다. count 1-3인 14개는 뺐습니다: auth-api->team-client(1), brand->contracts(1), mobile->logging(1), site-router->contracts(1), status->brand(1), status->logging(2), team-client->user-errors(3), user-errors->contracts/i18n/logging(각 1), backend->telemetry(3), backend->user-errors(2), main->brand(1), main->telemetry(3). 그래서 site-router와 status는 그림에 없습니다.

```mermaid
flowchart TD
  renderer["src/renderer"]
  main["src/main"]
  backend["src/backend"]
  preload["src/preload"]
  mobile["@openbot/mobile"]
  authapi["@openbot/auth-api"]
  remoteapi["@openbot/remote-api"]
  ui["@openbot/ui"]
  teamclient["@openbot/team-client"]
  contracts["@openbot/contracts"]
  i18n["@openbot/i18n"]
  logging["@openbot/logging"]
  telemetry["@openbot/telemetry"]
  usererrors["@openbot/user-errors"]
  brand["@openbot/brand"]
  renderer -->|1036| ui
  main -->|886| contracts
  renderer -->|683| contracts
  backend -->|457| contracts
  mobile -->|414| contracts
  ui -->|312| contracts
  main -->|273| backend
  main -->|217| i18n
  authapi -->|200| contracts
  teamclient -->|125| contracts
  ui -->|116| i18n
  backend -->|105| i18n
  mobile -->|94| teamclient
  renderer -->|91| teamclient
  mobile -->|72| i18n
  main -->|66| logging
  preload -->|62| contracts
  renderer -->|60| i18n
  backend -->|53| logging
  remoteapi -->|35| contracts
  authapi -->|31| brand
  ui -->|31| brand
  renderer -->|27| telemetry
  authapi -->|26| ui
  main -->|25| teamclient
  mobile -->|18| brand
  ui -->|17| usererrors
  renderer -->|14| usererrors
  authapi -->|13| i18n
  renderer -->|13| brand
  ui -->|12| teamclient
  teamclient -->|12| i18n
  backend -->|10| teamclient
  mobile -->|7| telemetry
  ui -->|6| telemetry
  mobile -->|5| usererrors
  i18n -->|4| contracts
  telemetry -->|4| contracts
  main -->|4| usererrors
```

- 의도한 계층(측정): app surface(main, renderer, mobile, auth-api, remote-api) -> 중간 공유층(ui, team-client) -> 기반층(contracts, i18n, logging, telemetry, user-errors, brand). `contracts`는 out-edge가 없는 sink입니다. deps JSON의 `cycles`는 빈 배열입니다.
- renderer -> main/backend/preload edge는 JSON에 없습니다. main -> backend는 있지만 backend -> main은 없습니다.
- 경계 강제 장치(소스): `biome.json`의 `noRestrictedImports`가 renderer/ui가 main·backend·preload를 import하지 못하게 막고([renderer rule](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L157-L167)), main·backend·preload가 renderer를 import하지 못하게 막고([trust boundary rule](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L174-L187)), contracts가 Electron, SolidJS, provider SDK, Cloudflare, app 코드를 import하지 못하게 막습니다([contracts rule](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L194-L227)). auth-api 서버 코드에도 별도 규칙이 이어집니다([biome.json](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L229-L240)).
- `tsconfig.json`은 node/web 두 project reference로 나뉩니다([references](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/tsconfig.json#L3-L3)). `knip.config.ts`는 사용되지 않는 의존 탐지 설정이 있습니다([ignoreDependencies](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/knip.config.ts#L67-L67)).
- 문서 의도: `docs/ARCHITECTURE.md`는 dependency direction과 state ownership을 `architecture/structure.md`에서 다룬다고 목차를 둡니다([docs/ARCHITECTURE.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docs/ARCHITECTURE.md#L7-L11)). 이 문서 본문은 읽지 않았습니다.

## 데이터 저장소와 외부 서비스

| 소유 프로세스 | 저장소/서비스 | 근거 |
|---|---|---|
| main/backend (host) | `userData/openbot.db` SQLite (`node:sqlite` `DatabaseSync`) | [database-core](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L57-L66) |
| agent-database-host (utilityProcess) | agent data SQLite (`node:sqlite`) | [src/backend/agent-data/agent-database-host.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L14-L14) |
| backend | provider CLI(Codex, ACP agent)와 그 세션 | [provider codex](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L56-L56) |
| auth-api Worker | D1 `DB`, R2 `AVATARS`/`SKILLS`/`SITES` | [apps/auth-api/wrangler.jsonc](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/wrangler.jsonc#L67-L90) |
| Signal | DB 없음. room/presence는 메모리, 잠든 hosted server용 메신저 이벤트만 최대 10분 메모리 큐(문서 의도) | [remote/README.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L18-L21) |
| self-hosted 컨테이너 | volume `openbot-data:/data` | [docker/compose.yaml](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L20-L27) |

`src/backend`의 비테스트 코드에서 `new DatabaseSync(`는 세 곳입니다: `database-core`([`openbot.db`, database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66)), database host([agent 공유 DB, agent-database-host.ts L135](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L135-L135)), `claude-history.ts`([`indexDirectory ?? tmpdir()` 아래 스레드별 `.sqlite` 색인, claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178)). 앞의 둘이 저장소이고 셋째는 임시 색인입니다. 앞 두 곳의 정확한 분담은 slice 문서 몫으로 두고 여기서는 확정하지 않습니다.

## 골격 시퀀스

로컬 host에 메시지를 보내는 경로입니다. 원격 host라면 `agent-handlers`의 `remote` 분기가 `taskId`가 있을 때 `remoteTaskRequest`로, 없을 때 Team API 메시지 POST로 넘깁니다([sendMessage local/remote](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590)).

```mermaid
sequenceDiagram
  participant UI as "renderer"
  participant PL as "preload window.openbot"
  participant IPC as "main handleTrusted"
  participant AH as "agentIpcHandlers.sendMessage"
  participant AS as "AgentService.sendMessage"
  participant CLI as "provider CLI child"
  UI->>PL: "sendMessage(input)"
  PL->>IPC: "ipcRenderer.invoke(channel)"
  IPC->>AH: "decoded payload"
  AH->>AS: "runCauseEffect(service.sendMessage)"
  AS->>CLI: "stdio (Codex는 RpcMessage 타입, wire format 미확인) or ACP"
  CLI-->>AS: "stream events"
  AS-->>IPC: "agent events"
  IPC-->>PL: "webContents event"
  PL-->>UI: "ipcRenderer.on decode"
```

참가자 근거: renderer/preload [src/preload/index.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L317-L324); main [src/main/trusted-ipc.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L136); handler [src/main/ipc/agent-handlers.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L571); AgentService [src/backend/agent-service.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L4368-L4368); CLI [src/backend/app-server-client.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97), [src/backend/acp-connection.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L110-L122). AgentService에서 CLI client까지의 중간 호출과 이벤트 반환 채널 이름은 추적하지 않았습니다(골격만).

## 구조적 특징과 트레이드오프

1. **agent 실행기는 Electron main 안에 있습니다.** `AgentService`는 `src/backend`에 있고 main이 in-process로 조립합니다([src/main/index.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096)). 프로세스로 분리된 것은 utilityProcess 3종(DB host, voice speech host, voice transcription host)과 provider CLI 자식 프로세스입니다([src/main/agent-database-host-process.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L12-L16)). main 장애가 agent 실행에 바로 이어지는 구조라는 점은 구조적 관찰이며 실측은 아닙니다.
2. **host 상태는 host 하나에 모입니다.** 로컬 SQLite가 host userData 아래 있고([src/backend/database/database-core.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L57-L57)), 원격 클라이언트는 같은 앱이 띄운 host에 WebRTC로 붙습니다. 클라우드는 인증과 멤버십만 듭니다(문서 의도, [remote/README.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L3-L16)).
3. **desktop, 원격 클라이언트, hosted server가 같은 바이너리입니다.** Docker 이미지와 hosted bootstrap 모두 같은 앱입니다([docker/compose.yaml](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L7-L10), [src/main/hosted-server-bootstrap.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/hosted-server-bootstrap.ts#L38-L41)). 배포 형태는 많지만 코드 경로는 하나로 유지됩니다.
4. **provider 확장 지점은 `AgentClient` interface와 ACP입니다.** [AgentClient](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L15-L15)를 Codex 전용 `AppServerClient`와 범용 `AcpConnection`([src/backend/acp-connection.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L53-L53))이 구현하는 모양이라, 새 CLI는 ACP flavor로 붙이는 경로가 보입니다(`acp-flavor-*.ts`, 파일 목록 근거).
5. **contracts가 유일한 공유 언어입니다.** 모든 surface가 contracts로 향하고(main 886, renderer 683 edges) lint가 contracts의 순수성을 강제합니다([biome.json](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L194-L227)). 계약 변경의 파급 범위가 넓다는 비용이 따릅니다.
6. **trust boundary는 lint와 decode로 지켜집니다.** renderer <-> main import 금지([biome.json](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L157-L187))에 더해, preload가 모든 응답을 decode합니다(`*-decoding.ts` 파일들, [src/preload/index.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L317-L317)). `ipc-channel-coverage.test.ts`가 있지만 읽지 않았고 단언 내용은 확인하지 않았습니다.
7. **메신저 통합은 별도 bot 프로세스가 아니라 Signal ingress입니다.** Slack/Discord/Telegram 이벤트는 Signal이 받아 host로 넘깁니다(문서 의도, [remote/README.md](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L3-L5); 소스 파일 `remote/api/src/discord-gateway.ts`, `telegram.ts`). `apps/*-app` 중 slack-app에는 manifest와 `.slack` 설정, README, LAUNCH.md가 있고 discord-app과 telegram-app에는 README만 있습니다.

## 미검토 범위

- `docs/architecture/*.md` 본문, `src/renderer`의 feature 구조, `apps/mobile/src` 내부, `apps/auth-api/src/server` route.
- AgentService에서 provider client 선택, 이벤트 broadcast 채널, database host 프로토콜의 세부 흐름.
- Claude, Grok, Pi provider의 실행 방식(`MissingClaudeSessionError`, `MissingPiSessionError`가 [src/backend/agent-client.ts](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L115-L129)에 있으나 spawn 경로는 추적하지 않음).
- `docker/instances`의 systemd 기반 multi-tenant 배포, `remote/compose.dev.yaml`, `remote/acme`.
- 테스트는 실행하지 않았고 본문 단언도 이 문서에서는 인용하지 않았습니다. 성능, 메모리, 보안 성질은 주장하지 않습니다.

## 독립 검증 반영

독립 검증 문서 [./verification.md](./verification.md)의 **반박**·**한정** 행을 고정 SHA 소스에서 다시 읽어 판정했습니다. 읽기만 했고 실행하지 않았습니다. 검증자 판정을 뒤집은 항목은 없습니다. report.md 대상 항목(V1, V4, V5, E3, E5, E12, B3, B5, B7, B8)은 그 문서의 같은 이름 절에 있습니다.

| 항목 | claim | 검증자 판정 | 조치 | 증거 링크 |
|---|---|---|---|---|
| T11 | "utilityProcess 2종"(agent database host, voice speech host) | 반박 | 수정: 프로세스 목록을 3종으로 고치고 voice transcription host 링크를 더했습니다. 첫 mermaid에 노드 `VT`와 간선을 추가했고 parentPort 사용 여부는 읽지 않아 라벨에 쓰지 않았습니다. speech host 링크도 포크 줄(L9-L12)로 바꿨습니다 | [voice-transcription-host-process.ts L12-L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L15), [voice-speech-host-process.ts L9-L12](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-speech-host-process.ts#L9-L12), [agent-database-host-process.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L16-L16) |
| S7 | 구조적 특징 1: 분리된 것은 DB host와 speech host뿐이다 | 반박 | 수정: utilityProcess 3종과 provider CLI 자식 프로세스로 고침. "main 장애가 agent 실행에 바로 이어진다"는 구조 관찰과 "실측 아님" 단서는 그대로 둠 | [voice-transcription-host-process.ts L12-L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L15), [`spawn`, app-server-client.ts L90-L97](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97), [`spawn`, acp-connection.ts L80-L89](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L89) |
| S5 | backend에서 SQLite를 여는 지점이 `database-core`와 database host 두 곳이다 | 반박 | 수정: 데이터 저장소 표 아래 문장을 세 곳(`claude-history.ts`의 임시 색인 포함)으로 고침. `git grep` 재확인으로 src·packages 비테스트 코드의 `new DatabaseSync(`는 세 곳뿐임을 확인 | [`new DatabaseSync(indexPath)`, claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178), [database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66), [agent-database-host.ts L135](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L135-L135) |
| S6 | `apps/*-app`에는 manifest와 README만 있다 | 한정 | 한정: 컴포넌트 지도 노트와 구조적 특징 7을 앱별 `git ls-files` 결과로 바꿨습니다(slack-app은 manifest 등, discord·telegram은 README만) | [`manifest.json`, slack-app development/manifest.json L1-L3](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/slack-app/development/manifest.json#L1-L3) |
| S10, B2 | 골격 시퀀스: 원격 host면 `agent-handlers`가 `remoteTaskRequest`로 넘긴다 | 한정 | 한정: `taskId`가 있을 때만 `remoteTaskRequest`, 없으면 Team API POST로 고치고 링크 범위를 L570-L590으로 넓혔습니다 | [`sendMessage`, agent-handlers.ts L570-L590](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590) |
| T16 | 다이어그램 간선 `M -->|HTTPS| AUTH`, `AUTH -->|revocation outbox| SIG` | 한정 | 한정: 다이어그램 아래에 두 간선의 근거 범위(README 의도, auth-api 주석)와 호출 지점 미추적을 적었습니다. 호출 지점은 미해결 | [README Flow 1-2, README.md L10-L11](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L10-L11), [disconnect outbox 주석, remote-control-plane.ts L1700-L1701](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/src/server/remote-control-plane.ts#L1700-L1701) |
| T4 | backend → codex app-server: stdio JSON-RPC | 한정 | 한정: mermaid와 시퀀스 라벨에서 "JSON-RPC"를 빼고 `stdio`, Codex는 `RpcMessage` 타입이며 wire format 미확인으로 표기했습니다. `app-server-client.ts`에 "json-rpc" 문자열이 없음을 다시 확인 | [`spawn`, app-server-client.ts L90-L97](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97), [`#write` / `RpcMessage`, app-server-client.ts L316-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L316-L328) |

**미해결** (열린 채로 둡니다)

- T4: Codex app-server의 wire format.
- T16: main에서 auth-api를 부르는 호출 지점과 outbox를 Signal에 전달하는 호출 지점.
- S12: AgentService에서 provider client까지의 중간 호출과 이벤트 반환 채널. [`AgentService.sendMessage`, agent-service.ts L4368](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L4368-L4368)
- S13: `ipc-channel-coverage.test.ts`의 단언 내용(주석으로만 확인). [주석, trusted-ipc.ts L137-L139](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L137-L139)
