# Rakazo 아키텍처 구조

## 커밋과 범위

- repo: elie222/rakazo, 로컬 체크아웃 /Users/devkade/src/lab/supervisor-bot/rakazo
- SHA: ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08 (`git rev-parse HEAD`로 확인)
- 읽은 것: architecture-deps.json(측정된 workspace import 그래프), 루트 package.json, biome.json, infra/compose/docker-compose.yml, apps/api, apps/worker, apps/desktop, apps/web의 진입 파일, packages/adapters의 런타임/큐/realtime 파일, infra/sandboxes/supervisor, infra/updater.
- 아무것도 실행하지 않았습니다. 빌드, 설치, 테스트, 스크립트 모두 실행하지 않았고 파일만 읽었습니다. 아래에서 "테스트"는 읽기만 한 것입니다.
- 근거 표기: (문서) 주석/문서에 적힌 의도, (경로) 소스에서 따라간 호출 체인, (테스트) 테스트 파일이 assert하는 내용.

## 컴포넌트 지도

unit은 pnpm workspace 패키지 20개입니다. files/LOC는 테스트 포함 수치입니다(deps JSON notes). 병합 메모: `@rakazo/ui-tokens`와 `@rakazo/ui-web`, `@rakazo/chat-ui`는 UI 기반층으로 묶어 읽고, `@rakazo/memory`(3파일)와 `@rakazo/auth`는 trivial unit으로 행은 남기되 별도 분석하지 않았습니다.

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 |
|---|---|---|---|---|---|
| @rakazo/adapter-kit | packages/adapter-kit | 포트 인터페이스(JobPublisher, JobWorkerHost 등) 정의 | ./src/index.ts | 21/3202 | [JobPublisher/JobWorkerHost](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapter-kit/src/interfaces.ts#L325-L334) |
| @rakazo/adapters | packages/adapters | 구현체 집합: PiAgentRuntime, Graphile 큐, Postgres realtime, 샌드박스, 커넥터 | ./src/host-computer-server.ts, ./src/index.ts, ./src/user-device-client.ts | 637/232013 | [PiAgentRuntime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime.ts#L138-L138) |
| @rakazo/api | apps/api | Hono + oRPC HTTP 서버, 메시지 수신과 job enqueue | ./src/app.ts | 173/64100 | [createApp](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L215-L215) |
| @rakazo/auth | packages/auth | 인증 로직 (api만 사용, edge api>auth) | ./src/index.ts | 15/4709 | deps JSON edge |
| @rakazo/chat-ui | packages/chat-ui | web/native 공용 markdown, mermaid 렌더링 | ./src/markdown.native.tsx, ./src/markdown.web.tsx, ./src/mermaid.ts | 23/7693 | deps JSON entrypoints |
| @rakazo/contracts | packages/contracts | oRPC 계약, CSP, 공유 타입 (최하층) | ./src/client-build.ts, ./src/content-security-policy.ts, ./src/index.ts 외 | 75/10415 | deps JSON (in-edge 최다) |
| @rakazo/core | packages/core | 도메인 로직, node 헬퍼(load-root-env 등) | ./src/approval-effect-key.ts, ./src/egress.ts, ./src/index.ts 외 | 231/39855 | [phoneCallSettings/loadRootEnv import](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L4-L5) |
| @rakazo/db | packages/db | Prisma 7 + pg 어댑터, 마이그레이션 | ./src/index.ts | 126/30315 | [prisma scripts/deps](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/package.json#L14-L27) |
| @rakazo/desktop | apps/desktop | Electron main/preload, 웹 UI 로드, host computer, user device | dist/main.js | 59/11216 | [BrowserWindow](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/main.ts#L282-L282) |
| @rakazo/logging | packages/logging | Axiom 로거, hono 미들웨어, 모니터링 | ./src/axiom.ts, ./src/hono.ts, ./src/index.ts 외 | 29/2878 | [createRootLogger](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L89-L90) |
| @rakazo/memory | packages/memory | MarkdownMemoryStore (소형) | ./src/index.ts | 3/509 | [MarkdownMemoryStore import](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L91-L91) |
| @rakazo/mobile | apps/mobile | Expo/React Native 앱 | index.ts | 600/110489 | deps JSON (expo-router 외부 import) |
| @rakazo/sandbox-supervisor | infra/sandboxes/supervisor | dockerode로 computer 컨테이너를 관리하는 HTTP 서비스 | ./src/computer-spec.ts, ./src/index.ts | 22/12450 | [POST /computers](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L206-L206) |
| @rakazo/testkit | packages/testkit | 통합/e2e/topology 하네스 (test 전용) | ./src/index.ts | 140/41163 | [test:integration/test:e2e](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/package.json#L25-L26) |
| @rakazo/ui-tokens | packages/ui-tokens | 디자인 토큰 (merge: ui-web와 함께 UI 기반층) | ./src/index.ts, ./src/tokens.css | 5/889 | deps JSON |
| @rakazo/ui-web | packages/ui-web | shadcn 계열 웹 컴포넌트 | ./src/components/ui/*.tsx, ./src/hooks/*.ts, ./src/index.ts 외 | 62/6199 | deps JSON |
| @rakazo/updater | infra/updater | git/docker argv만 실행하는 self-host 업데이트 서비스 | src/index.ts | 16/3451 | [execFile docker/git](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L136-L183) |
| @rakazo/web | apps/web | Vite React SPA, oRPC 클라이언트 | Vite 앱 (package exports 없음) | 569/110235 | [RPCLink](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/web/src/lib/rpc.ts#L70-L70) |
| @rakazo/worker | apps/worker | RunWorkerHost(run 스캔) + Graphile job host + PiAgentRuntime 실행 | src/index.ts (main) | 6/611 | [main](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L95-L95) |
| @rakazo/www | apps/www | 마케팅 사이트 (Astro, biome 제외) | Astro 앱 | 50/12075 | [!**/apps/www](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/biome.json#L24-L24) |

## 프로세스와 배포 토폴로지

(경로) compose 파일에 실제로 정의된 서비스는 postgres, supervisor, computer(이미지 빌드용), data-init, migrate, api, worker, web입니다 [services](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/compose/docker-compose.yml#L241-L452). api는 `@hono/node-server`의 `serve`로 뜨고 WebSocket upgrade를 같은 서버에 붙입니다 [serve/handleUpgrade](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/index.ts#L16-L21). 같은 파일 주석은 SSE 스트림을 언급합니다(문서) [SSE comment](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/index.ts#L23-L23).

에이전트 실행기 `PiAgentRuntime`은 api와 worker 두 프로세스 모두에서 생성됩니다 [runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L473-L479) [runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L137-L140). 외부 agent CLI(claude, codex 등)를 child process로 spawn하는 경로는 inspected paths에서 확인되지 않음. 모델 호출은 `@earendil-works/pi-ai` 라이브러리를 프로세스 안에서 씁니다(deps JSON external_top).

```mermaid
flowchart LR
  user["사용자"]
  web["web: Vite SPA (브라우저)"]
  mobile["mobile: Expo 앱"]
  subgraph desktop_host["Desktop (Electron)"]
    renderer["renderer: 웹 UI"]
    preload["preload.cjs"]
    dmain["main process"]
    hostsrv["host-computer-server (HTTP)"]
  end
  api["api: Hono + oRPC"]
  worker["worker: RunWorkerHost + Graphile job host + PiAgentRuntime"]
  pg[("Postgres")]
  supervisor["sandbox-supervisor (HTTP)"]
  computer["computer 컨테이너"]
  updater["updater"]
  llm["LLM provider API"]
  docker["Docker Engine / compose 스택"]
  user --> web
  user --> mobile
  user --> renderer
  renderer -- "IPC desktop.*" --> preload
  preload -- "ipcRenderer.invoke" --> dmain
  web -- "oRPC over HTTP, SSE/WS" --> api
  mobile -- "HTTP" --> api
  renderer -- "oRPC over HTTP" --> api
  dmain -- "WebSocket user-device" --> api
  api -- "Prisma, enqueue job" --> pg
  worker -- "Graphile LISTEN, Prisma" --> pg
  api -- "pg_notify/LISTEN realtime" --> pg
  worker -- "HTTP" --> supervisor
  supervisor -- "Docker socket (dockerode)" --> computer
  worker -- "HTTPS" --> llm
  api -- "HTTPS (PiAgentRuntime 구성은 확인, Graphile 배포에서의 호출 경로는 미확인)" --> llm
  updater -- "git/docker argv (compose 스택 갱신, prod compose의 updater 프로필)" --> docker
```

| from | to | transport | 근거 |
|---|---|---|---|
| renderer | desktop main | Electron IPC (`contextBridge` → `ipcRenderer.invoke("desktop.*")`) | [rakazoDesktop](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/preload.cjs#L1-L23) [ipcMain.handle](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/main.ts#L1224-L1224) |
| web SPA | api | oRPC `RPCLink` over fetch | [imports](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/web/src/lib/rpc.ts#L1-L2) [rpc](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/web/src/lib/rpc.ts#L153-L153) |
| api | 클라이언트 | Hono HTTP + oRPC `RPCHandler`, WebSocket upgrade | [RPCHandler/Hono](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L756-L759) [serve](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/index.ts#L16-L21) |
| desktop main | api | WebSocket (`startUserDeviceClient`) | [import](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/main.ts#L5-L5) [startUserDeviceClient](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/user-device-client.ts#L32-L76) |
| api/worker | desktop host computer | HTTP (`startHostComputerServer`가 서버. desktop local stack이 compose 환경의 `SANDBOX_HOST_URL`/`SANDBOX_HOST_TOKEN`으로 주소를 전달하며, 요청 측 코드는 미확인) | [startHostComputerServer](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/host-computer-server.ts#L8-L92) [local-stack](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/local-stack.ts#L610-L618) |
| api | worker | `run.continue`: Postgres `runs.wakeAt` 기록 + realtime 알림, worker의 `RunWorkerHost`가 5초 스캔으로 claim. 그 외 job: Postgres 위 Graphile job queue | [RunJobPublisher](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40) [jobHost](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L301-L308) [GraphileJobPublisher](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/wakeup.ts#L46-L46) |
| worker → api 등 | 구독자 | Postgres `pg_notify` / `LISTEN` | [pg_notify](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/realtime.ts#L71-L71) [LISTEN](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/realtime.ts#L125-L125) |
| adapters(DockerSandbox) | supervisor | HTTP, 기본 `http://127.0.0.1:7091` | [supervisorUrl](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/docker-sandbox.ts#L104-L127) [default url](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L109-L109) |
| supervisor | computer 컨테이너 | Docker Engine socket (dockerode) | [Docker import](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L19-L19) [docker](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L108-L109) |
| updater | docker/git | `execFile` argv, `shell: false` | [execFile](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L136-L183) |

worker를 api와 같은 노드에 둘지, 어떤 sandbox 공급자(docker, E2B, boat)를 쓸지는 환경 변수로 갈립니다. 공급자별 분기 전체는 읽지 않았습니다.

## 의존 방향과 계층

deps JSON의 unit edge는 72개입니다. 자기 자신 edge(`ui-web>ui-web`, 58)를 빼고 count 순 상위 40개만 그렸고, 나머지 31개(count가 작은 edge)는 생략했습니다.

```mermaid
flowchart TD
  adapter_kit["@rakazo/adapter-kit"]
  adapters["@rakazo/adapters"]
  api["@rakazo/api"]
  auth["@rakazo/auth"]
  chat_ui["@rakazo/chat-ui"]
  contracts["@rakazo/contracts"]
  core["@rakazo/core"]
  db["@rakazo/db"]
  desktop["@rakazo/desktop"]
  logging["@rakazo/logging"]
  memory["@rakazo/memory"]
  mobile["@rakazo/mobile"]
  sandbox_supervisor["@rakazo/sandbox-supervisor"]
  testkit["@rakazo/testkit"]
  ui_tokens["@rakazo/ui-tokens"]
  ui_web["@rakazo/ui-web"]
  updater["@rakazo/updater"]
  web["@rakazo/web"]
  worker["@rakazo/worker"]
  www["@rakazo/www"]
  adapters -->|408| adapter_kit
  web -->|264| contracts
  adapters -->|232| db
  mobile -->|188| contracts
  mobile -->|173| core
  web -->|173| core
  adapters -->|171| contracts
  api -->|169| db
  adapters -->|157| core
  web -->|151| ui_web
  api -->|146| contracts
  adapters -->|113| logging
  api -->|99| adapters
  core -->|99| contracts
  api -->|70| adapter_kit
  testkit -->|70| adapters
  api -->|59| core
  mobile -->|58| ui_tokens
  api -->|44| logging
  db -->|44| contracts
  testkit -->|42| api
  testkit -->|39| adapter_kit
  testkit -->|28| db
  db -->|23| core
  testkit -->|23| core
  desktop -->|18| contracts
  web -->|17| chat_ui
  sandbox_supervisor -->|16| core
  testkit -->|16| contracts
  mobile -->|14| chat_ui
  api -->|10| auth
  ui_web -->|10| core
  db -->|9| adapter_kit
  chat_ui -->|8| ui_tokens
  db -->|8| logging
  auth -->|7| db
  auth -->|6| adapter_kit
  auth -->|5| core
  updater -->|5| core
  web -->|5| ui_tokens
```

의도된 계층(경로, edge 방향에서 읽은 것):

1. 앱: api, worker, web, mobile, desktop, www, updater, sandbox-supervisor
2. 구현: adapters (api 99, worker 5, testkit 70이 import)
3. 포트와 영속: adapter-kit, db, auth, memory, logging
4. 도메인: core
5. 계약: contracts (core 99, web 264, mobile 188 등이 import, out-edge 없음 기준 최하층)

UI 쪽은 web/mobile → chat-ui, ui-web → ui-tokens로 별도 가지입니다.

사이클: deps JSON은 `@rakazo/api` ↔ `@rakazo/testkit` 하나만 보고합니다(testkit>api 42 edge와 api 쪽 testkit import). testkit이 테스트 하네스라 api 테스트에서 testkit을 쓰는 형태로 보이지만, api 쪽 import 파일을 하나하나 확인하지는 않았습니다.

경계 강제 장치: biome.json은 recommended preset과 일부 규칙 끄기만 있고 `noRestrictedImports` 같은 import 제한 규칙은 inspected paths에서 확인되지 않음 [linter](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/biome.json#L33-L63). tsconfig project references와 knip 설정도 inspected paths에서 확인되지 않음. 빌드 순서는 turbo가 workspace 의존으로 정합니다 [build/check](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/package.json#L13-L15). 즉 계층은 package.json 의존 선언과 관례로 유지되고, lint로 강제되는 흔적은 보지 못했습니다.

## 데이터 저장소와 외부 서비스

| 저장소/서비스 | 소유 프로세스 | 근거 |
|---|---|---|
| Postgres (Prisma 7, `@prisma/adapter-pg`) | api, worker 공용. 마이그레이션은 compose `migrate` 서비스 | [prisma](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/package.json#L14-L27) [migrate](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/compose/docker-compose.yml#L328-L333) |
| Graphile job queue (Postgres 위) | worker가 소비, api/worker가 발행 | [jobs](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L214-L216) |
| realtime fanout (Postgres NOTIFY, 7,900 byte 제한) | api, worker | [MAX_NOTIFY_PAYLOAD_BYTES](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/realtime.ts#L6-L6) [realtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L285-L293) |
| Pi session 파일 (DATA_DIR 아래) | worker, api(녹화 옵션 시) | [dataDir/sessionRoot](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L136-L140) |
| Docker Engine | sandbox-supervisor, updater | [docker socket](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L183-L186) |
| LLM provider | PiAgentRuntime을 가진 프로세스 | [deploymentModel 주석](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L141-L142) |
| Composio 커넥터 | worker, api | [ComposioConnector import](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L3-L3) |
| Axiom 로깅 | 모든 Node 프로세스 | [createRootLogger](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L90-L90) |

## 골격 시퀀스

```mermaid
sequenceDiagram
  participant U as "사용자"
  participant W as "web rpc.ts RPCLink"
  participant A as "api threads.send"
  participant D as "Postgres runs 행 + realtime NOTIFY"
  participant K as "worker RunWorkerHost"
  participant H as "createBackgroundJobHandlers"
  participant R as "PiAgentRuntime"
  U->>W: 메시지 입력
  W->>A: "oRPC threads.send"
  A->>D: "jobs.enqueue(runContinueJob): RunJobPublisher가 run.wakeAt 기록 + RUN_READY 알림"
  D-->>K: "알림 구독 + 5초 스캔 (RunWorkerHost)"
  K->>H: "run.continue handler (executor가 claim 후 실행)"
  H->>R: "runtime 호출"
  R-->>H: 응답 스트림
  H->>D: "thread event pg_notify"
  D-->>A: LISTEN 수신
  A-->>W: "SSE/WS 이벤트"
  W-->>U: 화면 갱신
```

참여자 근거: W [RPCLink](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/web/src/lib/rpc.ts#L70-L70), A [send handler](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/threads.ts#L150-L150) 와 [jobs.enqueue](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/threads.ts#L281-L281), D [RunJobPublisher.enqueue](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40), K [RunWorkerHost](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L54-L100) 와 [jobHost = withRunWorker(RunWorkerHost, Graphile)](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L301-L308), H [createBackgroundJobHandlers](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/background-job-handlers.ts#L53-L62), R [PiAgentRuntime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime.ts#L138-L138), P [PostgresRealtimeFanout](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/realtime.ts#L30-L71). H→R 호출은 deps 주입([runtime: deps.runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/background-job-handlers.ts#L205-L205))까지만 확인했고, R 내부 루프와 이벤트 쓰기 지점은 behavior slice 영역이라 따라가지 않았습니다. api가 이벤트를 클라이언트로 내보내는 정확한 라우트(SSE인지 WS인지)는 확정하지 못했습니다.

## 구조적 특징과 트레이드오프

1. 상태는 Postgres 하나에 모입니다. 영속 데이터, job queue, realtime 신호가 모두 Postgres를 거치고, worker는 이 때문에 `DB_POOL_MAX` 하한 6을 강제합니다 [pool comment](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L99-L103). 외부 브로커가 필요 없는 대신 NOTIFY payload 제한과 커넥션 수가 설계 제약이 됩니다(문서/경로).
2. 에이전트 실행기는 별도 서비스가 아니라 `@rakazo/adapters` 라이브러리 안의 `PiAgentRuntime`이고, api와 worker가 각각 인스턴스를 만듭니다 [runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L473-L479) [runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L137-L140). worker 주석은 두 프로세스가 같은 resolver를 써서 provider/model을 맞춘다고 적습니다(문서) [comment](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L141-L141).
3. 포트/어댑터 구조: `adapter-kit`이 인터페이스를, `adapters`가 구현을 갖고, 앱은 구현을 조립합니다. 예: `InMemoryJobQueue`와 Graphile 구현이 `WAKEUP_DRIVER`로 교체됩니다(Graphile 배포의 jobs는 RunJobPublisher가 Graphile publisher를 감싼 형태) [jobs](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L214-L216). `AGENT_RUNTIME=scripted`도 같은 교체 지점입니다. 이 seam이 주된 확장 지점입니다.
4. `@rakazo/adapters`가 637파일, 232,013 LOC로 전체 LOC 704,467(테스트 포함, deps JSON)의 약 33%를 차지합니다. workspace 20개 중 가장 크고 두 번째(mobile 110,489)의 2배 이상입니다. 커넥터, 샌드박스, 런타임, 결제 에뮬레이터가 한 패키지에 있어 패키지 경계가 책임을 나누지 못합니다.
5. 컴퓨터 사용은 프로세스 경계 밖으로 격리됩니다. adapters의 sandbox 경로에서 Docker 접근은 supervisor HTTP 서비스에만 있고 adapters는 URL로만 호출합니다. updater는 별도로 docker를 직접 실행합니다 [updater execFile docker](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L182-L183) [DockerSandbox](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/docker-sandbox.ts#L104-L127). 데스크톱은 자기 기기를 host computer로 노출하는 HTTP 서버와 api로 가는 WebSocket을 엽니다 [startHostComputerServer](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/host-computer-server.ts#L8-L92). 이 구조에서 보안 성질을 보장한다고 말할 수는 없습니다.
6. 클라이언트 3종(web, mobile, desktop)은 `contracts`와 `core`에 직접 의존하고(web>contracts 264, mobile>contracts 188), desktop은 웹 UI를 `BrowserWindow`로 띄우는 얇은 셸입니다(desktop 59파일) [BrowserWindow](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/main.ts#L282-L282).
7. 계층 경계를 lint/tsconfig로 강제하는 장치는 inspected paths에서 확인되지 않음. 현재 그래프는 대체로 단방향이지만 api↔testkit 사이클이 이미 있습니다.

## 미검토 범위

- behavior slice 내용(PiAgentRuntime 내부 루프, 도구, 승인, 메모리)은 형제 노드 담당이라 읽지 않았습니다.
- mobile의 API 클라이언트 전송 방식은 확인하지 못했습니다(apps/mobile에서 `createORPCClient` grep 결과 없음). 표에서는 "HTTP"로만 적었습니다.
- api가 클라이언트에 이벤트를 내보내는 라우트, WebSocket upgrade 핸들러의 용도.
- sandbox 공급자 E2B/boat 경로, Railway 배포(railway.json, infra/railway), compose의 prod/topology 변형 파일.
- apps/www, testkit 하네스 내부, 각 패키지의 테스트 파일 내용. 테스트는 하나도 실행하지 않았습니다.

## 독립 검증 반영

[verification.md](./verification.md)의 **반박**·**한정** 행을 각각 고정 SHA 체크아웃에서 다시 열어 확인했습니다. 이 파일에 해당하는 행은 아래 8건(반박 2, 한정 6)이며 검증자의 지적이 모두 맞았습니다(유지+근거 0건). 조치는 본문과 다이어그램의 해당 문장을 제자리에서 고친 것입니다.

| 주장 | 판정 | 조치 | 근거 |
|---|---|---|---|
| 골격 시퀀스: api가 `jobs.enqueue(runContinueJob)`로 Graphile queue에 넣고 `GraphileJobWorkerHost`가 job을 받아 실행 | 반박 | 수정: 시퀀스를 RunJobPublisher의 `run.wakeAt` 기록 + RUN_READY 알림, RunWorkerHost의 알림 구독 + 5초 스캔 경로로 교체하고 참여자 근거 링크도 바꿨습니다. Graphile는 `run.continue` 외 job 경로로만 남습니다 | [`apps/api/src/routes/threads.ts` `threads.send enqueue` L280-L284](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/threads.ts#L280-L284), [`packages/adapters/src/run-wakeup.ts` `RunJobPublisher.enqueue` L26-L40](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40), [`packages/adapters/src/run-wakeup.ts` `RunWorkerHost` L54-L100](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L54-L100), [`apps/worker/src/index.ts` `jobHost` L301-L308](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L301-L308) |
| @rakazo/adapters가 232,013 LOC로 전체 코드의 절반 가까이 | 반박 | 수정: deps JSON의 `units[].loc` 합 704,467 대비 약 33%(32.9%)로 고쳤습니다. 가장 큰 패키지이고 mobile(110,489)의 2배 이상이라는 서술은 유지했습니다 | [pnpm-workspace.yaml L1-L5](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/pnpm-workspace.yaml#L1-L5), [architecture-deps.json](./architecture-deps.json) |
| 토폴로지 표 5: api/worker → desktop host computer, HTTP `startHostComputerServer` | 한정 | 한정: HTTP 서버는 확인되지만 요청 측 코드는 미확인임을 표에 적고, desktop local stack의 `SANDBOX_HOST_URL`/`SANDBOX_HOST_TOKEN` 배선 근거를 추가했습니다 | [`packages/adapters/src/host-computer-server.ts` `startHostComputerServer` L8-L92](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/host-computer-server.ts#L8-L92), [`apps/desktop/src/local-stack.ts` `docker env SANDBOX_HOST_URL` L610-L618](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/desktop/src/local-stack.ts#L610-L618) |
| 토폴로지 표 6: api → worker, Postgres 기반 Graphile job queue | 한정 | 수정: `run.continue`는 `runs.wakeAt` 기록 + 알림과 `RunWorkerHost` 스캔, 그 외 job은 Graphile로 구분해 표를 다시 썼습니다. 구조적 특징 3에는 Graphile 배포의 jobs가 RunJobPublisher로 감싼 형태라는 단서를 덧붙였습니다 | [`packages/adapters/src/run-wakeup.ts` `RunJobPublisher.enqueue` L26-L40](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40), [`apps/worker/src/index.ts` `jobHost` L301-L308](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L301-L308), [`packages/adapters/src/wakeup.ts` `GraphileJobPublisher` L46-L46](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/wakeup.ts#L46-L46) |
| mermaid 다이어그램의 `updater → computer` 선 | 한정 | 수정: 대상을 compose 스택 전체(`Docker Engine / compose 스택` 노드)로 바꾸고 prod compose의 updater 프로필임을 라벨에 적었습니다. updater 서비스는 dev compose가 아니라 prod compose에만 있는 것을 다시 확인했습니다 | [`infra/updater/src/index.ts` `composeTarget` L194-L199](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L194-L199), [`infra/compose/docker-compose.prod.yml` `updater 서비스` L516-L517](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/compose/docker-compose.prod.yml#L516-L517) |
| `@rakazo/worker`: Graphile job host + PiAgentRuntime | 한정 | 한정: 컴포넌트 표 책임 칸과 다이어그램 노드를 `RunWorkerHost(run 스캔) + Graphile job host + PiAgentRuntime`로 고쳤습니다 | [`apps/worker/src/index.ts` `jobHost` L301-L308](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L301-L308) |
| api도 LLM provider를 HTTPS로 호출한다(다이어그램 `api -- HTTPS --> llm`) | 한정 | 한정: 선 라벨에 PiAgentRuntime 구성은 확인되나 Graphile 배포에서 api의 호출 경로는 미확인임을 적었습니다. `jobHandlers` 시작은 `inMemoryJobs`일 때만 확인됩니다 | [`apps/api/src/app.ts` `runtime` L473-L479](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L473-L479), [`apps/api/src/app.ts` `inMemoryJobs.start` L653-L655](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L653-L655) |
| "Docker 접근은 supervisor HTTP 서비스에만 있다"(구조적 특징 5) | 한정 | 한정: adapters의 sandbox 경로에 한정하고 updater가 docker를 직접 실행한다는 문장을 덧붙였습니다 | [`infra/updater/src/index.ts` `execFile docker` L182-L183](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L182-L183), [`infra/sandboxes/supervisor/src/index.ts` `docker` L108-L109](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L108-L109) |

미해결(판정하지 않고 열어 둠):

- mobile → api 전송 방식은 mobile의 API 클라이언트 코드를 읽지 않아 판정하지 않았습니다. 표의 "HTTP"는 그대로 둡니다.
- api가 클라이언트에 이벤트를 내보내는 라우트가 SSE인지 WS인지는 `index.ts` 주석과 WebSocket upgrade까지만 확인했습니다.
- Graphile 배포에서 api 프로세스가 모델을 직접 호출하는 경로가 있는지, desktop host computer 서버로 요청을 보내는 쪽 코드는 읽지 않았습니다.
