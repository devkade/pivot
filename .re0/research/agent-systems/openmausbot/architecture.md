# OpenMausBot 아키텍처 구조

## 커밋과 범위

- 저장소: https://github.com/milind-soni/OpenMausBot (로컬 checkout `/Users/devkade/src/lab/supervisor-bot/openmausbot`)
- SHA: `7e28ea4174e1bd8e23175293862f011c469eb453` (`git rev-parse HEAD`로 확인)
- 읽은 것: `architecture-deps.json`(측정된 import 그래프, 11 units), `package.json`, `pnpm-workspace.yaml`, `compose.yaml`, `tsconfig.json`, `.oxlintrc.json`, `AGENTS.md`, `electron/main.mjs`·`electron/preload.cjs`, `server/index.ts` 일부, `server/drivers/**` 일부, `server/message-db.ts`, `companion/src/index.ts`, `cloudflare/*/wrangler.jsonc`·README, `scripts/mcp-server.ts`, `src/main.tsx`·`src/state/api.ts`·`src/lib/live-events.ts`.
- 실행한 것은 없다. 빌드, 설치, 테스트, 스크립트는 하나도 돌리지 않았다. 테스트 파일은 이 문서에서 근거로 쓰지 않았다.
- 근거는 세 종류로 나눠 적는다. "문서상 의도"(docs/주석/README), "도달 경로"(읽어서 따라간 호출 경로), "테스트 단언"(읽기만 했고, 이 문서에서는 쓰지 않음).

## 컴포넌트 지도

deps JSON의 11 units를 모두 적었고, 합친 unit은 없다. files/LOC 값은 JSON에서 가져왔다. `kind`는 JSON 기준으로 workspace-package 또는 source-root다.

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 |
|---|---|---|---|---|---|
| server | `server/` | 로컬 HTTP 서버(하네스). 봇, 스레드, turn, 드라이버, 저장소를 맡는다 | `index.ts`, `openmausbot.ts`(CLI) | 2038 / 477683 | [`createServer(handleRequest)` server/index.ts#L15943](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L15943), [`main` server/openmausbot.ts#L1-L7](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/openmausbot.ts#L1-L7) |
| src | `src/` | React 렌더러 UI. 상태 store와 API 클라이언트를 포함한다 | `main.tsx` | 1472 / 220538 | [`createRoot` src/main.tsx#L49](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/main.tsx#L49) |
| electron | `electron/` | 데스크톱 main/preload. 서버를 utilityProcess로 띄우고 창과 IPC를 관리한다 | `main.mjs` | 294 / 77150 | [`utilityProcess.fork` electron/main.mjs#L1211-L1214](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1211-L1214) |
| scripts | `scripts/` | 빌드·번들·벤치·MCP stdio 서버 같은 도구 스크립트 | (없음, `package.json` scripts로 호출) | 259 / 40642 | [scripts/mcp-server.ts#L2](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/scripts/mcp-server.ts#L2) |
| shared | `shared/` | server/src가 함께 쓰는 wire 타입과 공용 코드 | (없음) | 176 / 19394 | [`shared/ wire types` AGENTS.md#L13-L16](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/AGENTS.md#L13-L16) |
| companion | `companion/` | LAN·터널 쪽 프록시. 폰과 원격 장치를 하네스(:8799)로 중계한다 | `src/index.ts` | 42 / 8973 | [`createProxyHandler` companion/src/index.ts#L122-L133](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L122-L133) |
| cloudflare/control-plane | `cloudflare/control-plane/` | Cloudflare Worker. 클라우드 계정, 설치 소유권, managed companion endpoint를 맡는다 | `src/index.ts` default export | 22 / 11237 | [`createWorker` cloudflare/control-plane/src/index.ts#L306](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/src/index.ts#L306) |
| cloudflare/composio-broker | `cloudflare/composio-broker/` | Cloudflare Worker. Composio 프로젝트 키를 숨기고 MCP 트래픽을 프록시한다 | `src/index.ts` default export | 11 / 4435 | [cloudflare/composio-broker/README.md#L1-L9](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/composio-broker/README.md#L1-L9) |
| evals | `evals/` | 평가 러너, 시나리오, scorer | `runners/run-evals.ts`(package script) | 41 / 4513 | [`eval` package.json#L39](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/package.json#L39) |
| enterprise | `enterprise/` | 라이선스와 workspace-access 확장. server에만 의존한다 | (없음) | 7 / 792 | JSON edge `enterprise→server` (9) |
| apps/docs | `apps/docs/` | fumadocs/Next 문서 사이트. 측정된 cross-unit edge가 없다 | (없음) | 21 / 586 | [`packages` pnpm-workspace.yaml#L4-L7](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/pnpm-workspace.yaml#L4-L7) |

진입점 칸은 JSON `entrypoints` 값이 있으면 그 값을 쓰고, 없으면 내가 읽은 파일에서 찾았다. `(없음)`은 inspected paths에서 확인되지 않았다는 뜻이다.

## 프로세스와 배포 토폴로지

도달 경로로 확인한 프로세스:

- **Electron main**(`electron/main.mjs`): 데스크톱에서 돈다. `utilityProcess.fork(entry, …)`로 서버를 띄우고 `OMB_PORT`, `OMB_USER_DATA` 같은 env를 넘긴다 [`utilityProcess.fork` electron/main.mjs#L1195-L1214](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1195-L1214). 창 로드는 분기가 있다. 원격 접근 모드이거나 패키지 실행(활성 원격 환경 없음)이면 서버 준비 시 `http://127.0.0.1:${SERVER_PORT}`(아니면 오류 페이지), 활성 원격 환경이 있으면 그 origin, 그 밖의 개발 실행이면 `DEV_URL`을 로드한다 [`loadURL` electron/main.mjs#L2293-L2301](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2293-L2301). `loadURL(http://127.0.0.1:${SERVER_PORT})`인 L361은 서버가 늦게 준비된 창을 다시 로드하는 복구 경로다 [electron/main.mjs#L359-L366](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L359-L366).
- **Preload**(`electron/preload.cjs`): `window.ogb` 브리지를 노출한다. 원격 페이지에는 키 일부만 준다 [`exposeInMainWorld("ogb")` electron/preload.cjs#L500-L503](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/preload.cjs#L500-L503). main 쪽은 `ipcMain.handle(...)`에서 `localOnly` 가드를 건다 [`ipcMain.handle` electron/main.mjs#L2306-L2322](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2306-L2322).
- **Renderer**(`src/`): 서버가 서빙하는 페이지에서 React로 돈다. REST는 `api()`로 보내고 [`api` src/state/api.ts#L18](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/state/api.ts#L18), 실시간 이벤트는 SSE `/api/events`로 받는다 [`LIVE_EVENTS_PATH` src/lib/live-events.ts#L1-L7](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/lib/live-events.ts#L1-L7).
- **Server/harness**(`server/index.ts`): `127.0.0.1:PORT`에서 listen하고 [`server.listen` server/index.ts#L16018-L16020](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018-L16020), 터널 소켓 리스너를 따로 연다 [`tunnelListener` server/index.ts#L16043-L16045](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16043-L16045). 데스크톱에서는 Electron의 자식으로 돌고, 컨테이너에서는 단독으로 돈다.
- **Agent CLI 자식 프로세스**: 서버 드라이버가 엔진 CLI를 `spawn`하고 stdio로 대화한다. ACP 계열(deepseek, hermes 등)은 [`spawn` server/drivers/acp/deepseek.ts#L196](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/deepseek.ts#L196), [`spawn` server/drivers/acp/hermes.ts#L226](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/hermes.ts#L226)에 있다. ACP는 `initialize`와 `session/prompt` JSON-RPC를 쓴다 [server/drivers/acp/core.ts#L1-L2](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L1-L2), [`initialize` server/drivers/acp/core.ts#L1240](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L1240). Codex app-server는 [`spawn` server/drivers/codex-process.ts#L59](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/codex-process.ts#L59), Pi MCP extension은 [`spawn` server/drivers/pi-mcp-extension.ts#L101](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/pi-mcp-extension.ts#L101), adb는 [`spawn(adb)` server/drivers/phone-proxy.ts#L67](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/phone-proxy.ts#L67)에서 띄운다.
- **Companion**(`companion/src/index.ts`): 별도 Node 프로세스다(`pnpm companion`). control 포트는 127.0.0.1, companion 포트는 0.0.0.0에서 listen하고 하네스 `:8799`로 프록시한다 [companion/src/index.ts#L6](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L6), [`listen` companion/src/index.ts#L206-L207](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L206-L207).
- **MCP stdio 서버**(`scripts/mcp-server.ts`): 외부 MCP 클라이언트가 띄우는 JSON-RPC 2.0 stdio 서버다 [scripts/mcp-server.ts#L2](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/scripts/mcp-server.ts#L2), [`running on stdio` scripts/mcp-server.ts#L1446](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/scripts/mcp-server.ts#L1446). `OPENMAUSBOT_TOKEN`을 쓰는 것으로 보아 서버 HTTP API를 호출하는 것으로 읽힌다(문서상 의도) [scripts/mcp-server.ts#L80](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/scripts/mcp-server.ts#L80).
- **Cloudflare Workers**: control-plane [`createWorker` cloudflare/control-plane/src/index.ts#L306](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/src/index.ts#L306)과 composio-broker [`export default` cloudflare/composio-broker/src/index.ts#L725](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/composio-broker/src/index.ts#L725). 둘 다 D1을 바인딩한다.
- **컨테이너**: `compose.yaml`은 `omb`(OMB_PORT 8799, webhook 8800)와 `caddy`(`network_mode: service:omb`)를 정의하고, 엔진 `@anthropic-ai/claude-code @openai/codex`를 이미지에 넣는다 [`services` compose.yaml#L1-L38](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/compose.yaml#L1-L38). `deploy/fly`, `deploy/podman`, `deploy/local` 변형도 있다(내용은 읽지 않음).

```mermaid
flowchart LR
  subgraph Desktop["Desktop host"]
    EMain["electron main.mjs"]
    Preload["preload.cjs ogb bridge"]
    Renderer["renderer src React"]
    Server["server index.ts 127.0.0.1"]
    CLIs["agent CLIs ACP codex pi"]
    Companion["companion proxy"]
    MCP["mcp-server.ts stdio"]
  end
  subgraph Cloud["Cloudflare"]
    CP["control-plane Worker + D1"]
    Broker["composio-broker Worker + D1"]
  end
  Phone["phone or LAN device"]
  Container["compose omb + caddy"]
  EMain -->|"utilityProcess.fork"| Server
  EMain -->|"ipcMain.handle"| Preload
  Preload --> Renderer
  Renderer -->|"HTTP api + SSE /api/events"| Server
  Server -->|"spawn stdio JSON-RPC"| CLIs
  Phone -->|"HTTP WS"| Companion
  Companion -->|"HTTP proxy :8799"| Server
  MCP -->|"HTTP token"| Server
  Server -->|"HTTPS"| Broker
  EMain -->|"HTTPS"| CP
  Container -.->|"same server image"| Server
```

| from | to | transport | 근거 |
|---|---|---|---|
| electron main | server | Electron `utilityProcess.fork`, stdout/stderr pipe, `message` | [`utilityProcess.fork` electron/main.mjs#L1211-L1225](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1211-L1225) |
| electron main | renderer window | `loadURL`(서버 준비 시 `http://127.0.0.1:SERVER_PORT`, 원격·개발 실행은 다른 URL). 서버가 늦게 준비되면 같은 URL로 재로드 | [`loadURL` electron/main.mjs#L2293-L2301](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2293-L2301), [재로드 electron/main.mjs#L359-L366](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L359-L366) |
| renderer | electron main | preload `ogb` → `ipcMain.handle` | [electron/preload.cjs#L500-L503](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/preload.cjs#L500-L503), [electron/main.mjs#L2306-L2322](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2306-L2322) |
| renderer | server | HTTP fetch(`api`) + SSE(`EventSource`) | [`api` src/state/api.ts#L18](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/state/api.ts#L18), [`/api/events` server/index.ts#L15254-L15260](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L15254-L15260) |
| renderer | server | WebSocket browser stream | [`new WebSocket` src/lib/browser-stream-client.ts#L301](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/lib/browser-stream-client.ts#L301) |
| server | agent CLI | child_process `spawn`, stdio JSON-RPC(ACP) | [server/drivers/acp/deepseek.ts#L196](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/deepseek.ts#L196), [`session/prompt` server/drivers/acp/core.ts#L487](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L487) |
| companion | server | HTTP reverse proxy → `OMB_PORT`(8799) | [`HARNESS_PORT` companion/src/index.ts#L57](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L57), [companion/src/index.ts#L122-L133](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L122-L133) |
| MCP client | mcp-server.ts | stdio JSON-RPC 2.0 | [scripts/mcp-server.ts#L2](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/scripts/mcp-server.ts#L2) |
| server | composio-broker | HTTPS(MCP proxy, 문서상 의도) | [cloudflare/composio-broker/README.md#L3-L9](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/composio-broker/README.md#L3-L9) |
| desktop | control-plane | HTTPS(계정·설치, 문서상 의도) | [cloudflare/control-plane/README.md#L3-L6](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/README.md#L3-L6) |
| caddy | omb | 같은 network namespace | [`network_mode` compose.yaml#L36-L37](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/compose.yaml#L36-L37) |

데스크톱→control-plane 호출부는 `electron/cloud-*.mjs`에 있는 것으로 보이지만, 정확한 호출 줄은 inspected paths에서 확인하지 않았다.

## 의존 방향과 계층

JSON에 edge는 21개 있고 모두 그렸다(가중치 순, 빠뜨린 것 없음). 화살표는 import 방향, 라벨은 specifier 수다.

```mermaid
flowchart LR
  server["server"] -->|"771"| shared["shared"]
  src["src"] -->|"474"| shared["shared"]
  server["server"] -->|"228"| scripts["scripts"]
  scripts["scripts"] -->|"203"| server["server"]
  src["src"] -->|"119"| electron["electron"]
  scripts["scripts"] -->|"107"| src["src"]
  server["server"] -->|"58"| electron["electron"]
  scripts["scripts"] -->|"39"| electron["electron"]
  scripts["scripts"] -->|"26"| shared["shared"]
  server["server"] -->|"15"| src["src"]
  enterprise["enterprise"] -->|"9"| server["server"]
  evals["evals"] -->|"8"| server["server"]
  electron["electron"] -->|"4"| scripts["scripts"]
  evals["evals"] -->|"3"| scripts["scripts"]
  companion["companion"] -->|"2"| server["server"]
  server["server"] -->|"2"| companion["companion"]
  shared["shared"] -->|"2"| src["src"]
  cloudflare_composio_broker["cloudflare/composio-broker"] -->|"1"| shared["shared"]
  electron["electron"] -->|"1"| shared["shared"]
  shared["shared"] -->|"1"| scripts["scripts"]
  src["src"] -->|"1"| server["server"]
  apps_docs["apps/docs"]
  cloudflare_control_plane["cloudflare/control-plane"]
```

- **의도된 계층**(코드 주석과 이름으로 추론): `shared`는 wire 계약을 담는 바닥층이고 [AGENTS.md#L13-L16](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/AGENTS.md#L13-L16), `server`와 `src`가 그 위에, `electron`은 셸, `scripts`·`evals`는 도구층이다. 무게도 이렇게 쏠린다: `server→shared` 771, `src→shared` 474.
- **실제 역방향**: JSON에는 SCC가 하나 있다: `[companion, electron, scripts, server, shared, src]`. 기여하는 역방향 edge는 `server→scripts` 228, `server→electron` 58, `server→src` 15, `shared→src` 2, `shared→scripts` 1, `server→companion` 2, `electron→scripts` 4다. 그래서 "shared가 바닥층"이라는 말은 측정상 엄밀하지 않다.
- **고립 unit**: `apps/docs`와 `cloudflare/control-plane`은 cross-unit edge가 0이다. composio-broker도 `shared`로 가는 1개뿐이다.
- **경계 강제 장치**: `.oxlintrc.json`에는 `ignorePatterns`만 있고 import 제한 규칙은 inspected paths에서 확인되지 않음 [`ignorePatterns` .oxlintrc.json#L1-L22](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/.oxlintrc.json#L1-L22). `tsconfig.json`은 `src`만 include하고 `@/*` alias를 둔다. project `references`는 확인되지 않음 [`paths` tsconfig.json#L1-L24](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/tsconfig.json#L1-L24). knip 설정 파일은 `git ls-files` 결과에 없었다. 서버는 `tsconfig.server*.json`로 따로 type-check한다 [`build/typecheck` package.json#L41-L42](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/package.json#L41-L42). 정리하면 디렉터리 경계는 관례로 지키고, 도구로 강제하는 장치는 inspected paths에서 확인되지 않았다.

## 데이터 저장소와 외부 서비스

| 소유 프로세스 | 저장소/서비스 | 근거 |
|---|---|---|
| server | `DATA_DIR/messages.db`(node:sqlite: `messages`, `thread_state`, `chat_followups`) | [`DB_FILE` server/message-db.ts#L16](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L16), [`CREATE TABLE` server/message-db.ts#L39-L61](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L39-L61) |
| server | `runtime.db`(백업 스냅샷 대상) | [`SNAPSHOT_DATABASES` server/workspace-backup.ts#L98](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace-backup.ts#L98) |
| server | cloud sync `index.db` | [`DatabaseSync` server/cloud-sync-store.ts#L104](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/cloud-sync-store.ts#L104) |
| server | 엔진별 홈 디렉터리 `engine-homes/` | [`ENGINE_HOMES_DIR` server/engine-homes/layout.ts#L12-L24](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/engine-homes/layout.ts#L12-L24) |
| electron main | `userData` 경로를 정하고, safeStorage 자격증명을 env로 서버에 넘김 | [`OMB_USER_DATA` electron/main.mjs#L1195-L1205](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1195-L1205) |
| control-plane Worker | D1 `openmausbot-control-plane`, Better Auth, Email Sending | [`d1_databases` cloudflare/control-plane/wrangler.jsonc#L79-L85](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/wrangler.jsonc#L79-L85), [cloudflare/control-plane/README.md#L10-L15](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/README.md#L10-L15) |
| composio-broker Worker | D1 `openmausbot-composio`, Composio API(`backend.composio.dev`) | [`d1_databases` cloudflare/composio-broker/wrangler.jsonc#L10-L20](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/composio-broker/wrangler.jsonc#L10-L20) |
| agent CLI 자식 | 각 엔진 공급자 API(Claude, Codex 등). 호출 주체는 CLI 쪽 | [`ENGINES` compose.yaml#L12](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/compose.yaml#L12) |

control-plane README는 로컬 봇, 채팅, SQLite 상태를 클라우드가 저장하지 않는다고 적는다(문서상 의도) [cloudflare/control-plane/README.md#L3-L6](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/README.md#L3-L6).

## 골격 시퀀스

데스크톱에서 사용자가 직접 메시지를 보내는 경우다. 렌더러가 메시지를 POST하는 정확한 route 줄은 inspected paths에서 확인하지 못했다. 그래서 그 단계는 `api()`와 `handleRequest`까지만 인용한다.

```mermaid
sequenceDiagram
  participant R as "renderer src/state/api.ts"
  participant S as "server handleRequest index.ts"
  participant T as "startTurn index.ts"
  participant D as "driver adapter acp/core.ts"
  participant C as "agent CLI child"
  participant DB as "messages.db"
  R->>S: "HTTP POST via api()"
  S->>T: "startOrQueueDirectMessage -> startTurn"
  T->>DB: "persist user message"
  T->>D: "adapter.sendTurn"
  D->>C: "stdio JSON-RPC session/prompt"
  C-->>D: "session/update stream + prompt result"
  D-->>T: "turn events"
  T->>DB: "persist reply"
  T-->>R: "broadcast over SSE /api/events"
```

참가자 근거: R [`api` src/state/api.ts#L18](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/src/state/api.ts#L18); S [`handleRequest` server/index.ts#L12939](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L12939); T [`startOrQueueDirectMessage` server/index.ts#L7380-L7402](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7380-L7402), [`startTurn` server/index.ts#L7735](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7735); D [`adapter.sendTurn` server/index.ts#L10579](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L10579), [`sendTurn` server/drivers/acp/core.ts#L1035](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L1035); C [`spawn` server/drivers/acp/deepseek.ts#L196](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/deepseek.ts#L196); DB [server/message-db.ts#L16](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L16); SSE [`broadcast` server/index.ts#L4881](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4881), [`/api/events` server/index.ts#L15254](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L15254). "persist"의 정확한 호출 위치는 inspected paths에서 확인하지 않았다. DB 화살표는 `message-db.ts`가 있다는 사실에서 추론한 것이다.

## 구조적 특징과 트레이드오프

1. **상태가 서버 한 파일에 몰려 있다.** `server/index.ts` 하나에 HTTP 핸들러 [`handleRequest` server/index.ts#L12939](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L12939), turn 시작 [`startTurn` server/index.ts#L7735](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7735), SSE broadcast [`broadcast` server/index.ts#L4881](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4881), listen [server/index.ts#L16018](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018)이 다 있고, 16000줄이 넘는다. 상태를 한곳에서 추론할 수 있는 대신 변경 충돌과 리뷰 범위가 커진다. 범위: 이 파일의 구조만 봤다.
2. **agent executor는 서버 밖의 자식 프로세스다.** 실제 모델 루프는 spawn된 엔진 CLI(ACP, Codex app-server, Pi)가 돌린다. 서버는 adapter(`sendTurn`)로 오케스트레이션만 한다 [server/drivers/acp/core.ts#L1035](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L1035), [`codexLaunchLimit` server/drivers/codex-process.ts#L6-L8](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/codex-process.ts#L6-L8). 엔진을 바꾸기 쉬운 대신 동시 기동 수 제한 같은 프로세스 관리 부담이 서버로 온다.
3. **드라이버 디렉터리가 확장 seam이다.** `server/drivers/acp/*`에 엔진별 파일(cline, cursor, gemini, qwen, kimi…)이 공통 `core.ts` 위에 얹혀 있다 [`persona prompt` server/drivers/acp/core.ts#L223](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L223). AGENTS.md도 "driver interface"를 공개 계약으로 부른다 [AGENTS.md#L13-L16](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/AGENTS.md#L13-L16).
4. **데스크톱과 서버가 같은 HTTP 경계를 공유한다.** Electron은 서버를 fork하고, 패키지 실행에서 서버가 준비되면 창을 그 서버 URL로 연다(원격 환경·개발 실행은 다른 URL) [electron/main.mjs#L2293-L2301](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2293-L2301). 그래서 같은 서버를 컨테이너에서 단독으로 돌릴 수 있다 [compose.yaml#L1-L20](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/compose.yaml#L1-L20). 대신 데스크톱 전용 기능은 preload `ogb` 브리지와 `localOnly` 가드로 따로 막아야 한다 [electron/preload.cjs#L500-L503](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/preload.cjs#L500-L503).
5. **계층은 측정상 순환한다.** JSON의 SCC 6-unit과 `server→scripts` 228, `server→electron` 58은 바닥층/셸 구분이 import 수준에서 지켜지지 않는다는 뜻이다. 이를 막는 lint/tsconfig 장치는 inspected paths에서 확인되지 않았다 [.oxlintrc.json#L1-L22](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/.oxlintrc.json#L1-L22).
6. **클라우드는 얇고 격리돼 있다.** 두 Worker는 자체 D1만 갖고, 로컬 데이터는 옮기지 않는다고 문서에 적혀 있다(문서상 의도) [cloudflare/control-plane/README.md#L3-L6](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/cloudflare/control-plane/README.md#L3-L6). 측정상으로도 control-plane은 cross-unit edge가 0이다.
7. **원격 접근은 companion 프록시가 맡는다.** 폰과 LAN 장치는 서버에 직접 붙지 않고 companion(0.0.0.0)을 거쳐 127.0.0.1 하네스로 간다 [companion/src/index.ts#L206-L207](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/companion/src/index.ts#L206-L207). 서버의 bind 범위는 좁게 유지되고 노출면은 companion으로 모인다. 보안 성질은 구조만 보고 보장하지 않는다.

## 미검토 범위

- `src/components/**`(920 파일), `server/browser`, `server/host`, `server/bot-box`, `server/phones`, `server/headless`, `server/decider`, `server/sentinel` 같은 서버 하위 모듈 내부.
- 렌더러에서 메시지를 POST하는 정확한 route와, 메시지 저장 호출 위치.
- `electron/cloud-*.mjs`의 control-plane 호출 경로, `deploy/fly`, `deploy/podman`, `Dockerfile` 내용.
- `third_party/**`, `.github/workflows/**`, `evals/**`, `enterprise/**` 내부 로직.
- 테스트는 실행하지 않았고 근거로도 쓰지 않았다. 런타임, 성능, 보안 성질은 검증하지 않았다.

## 독립 검증 반영

[./verification.md](./verification.md)의 **반박**·**한정** 항목을 `/Users/devkade/src/lab/supervisor-bot/openmausbot`(HEAD `7e28ea4174e1bd8e23175293862f011c469eb453`)에서 다시 읽어 판정했다. 읽기만 했고 아무것도 실행하지 않았다. 번호는 verification.md 판정표의 번호다.

| 번호 | claim | verdict | action taken | evidence link |
|---|---|---|---|---|
| 13 | 그래프 edge 개수("edge는 22개") | 반박 | 수정. `architecture-deps.json`의 `edges` 배열은 21개이고 mermaid 화살표도 21개이며 가중치 합은 2074다. 검증자가 옳다. "모두 그렸다"는 유지하고 개수만 22→21로 고쳤다. 이 JSON은 저장소 밖 산출물이라 GitHub permalink가 없다 | [./architecture-deps.json](./architecture-deps.json) |
| 14 | 프로세스 토폴로지 표의 Electron 줄 범위 | 한정 | 한정+수정. fork L1211-L1214는 인용 범위 안에 있어 유지했다. 검증자가 읽지 않은 부분을 다시 읽었다: preload `exposeInMainWorld("ogb")` L500-L503과 `ipcMain.handle(...)` L2306-L2322는 인용과 일치해 유지했다. `loadURL` L361은 서버가 늦게 준비된 창의 재로드 경로이고 초기 창 로드는 원격·패키지·개발 분기(L2293-L2301)라서, 본문의 "창은 SERVER_PORT를 로드한다" 서술 세 곳(프로세스 bullet, 전송 표, 특징 4)을 분기에 맞게 고쳤다 | [fork](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1211-L1214), [초기 loadURL](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2293-L2301), [재로드](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L359-L366), [preload](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/preload.cjs#L500-L503), [ipcMain](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2306-L2322) |
| 1 | 결과 복귀에 검토 게이트가 없다 | 한정 | 이 파일 변경 없음. report.md에서 한정했다 | [report.md § 독립 검증 반영](./report.md) |
| 2 | 재시작 시 `outward`가 있는 자식 turn은 재실행되지 않는다 | 한정 | 이 파일 변경 없음. report.md에서 수정했다 | [report.md § 독립 검증 반영](./report.md) |
| 3 | 드라이버는 미완료 turn이 있으면 새 turn을 거부한다 | 한정 | 이 파일 변경 없음. report.md에서 한정했다 | [report.md § 독립 검증 반영](./report.md) |
| 5 | grant 없는 connector 도구는 모델에 노출되지 않는다 | 한정 | 이 파일 변경 없음. report.md에서 한정했다 | [report.md § 독립 검증 반영](./report.md) |

### 미해결 (열린 상태)

- 컴포넌트 표의 `cloudflare/control-plane` `22 / 11237` 필드 의미: 검증자는 미해결로 남겼다. `architecture-deps.json`의 해당 unit에서 `files: 22`, `loc: 11237`로 읽혀 열 머리글 `files/LOC`와 일치하지만, 이 값을 만든 스크립트의 계산 규칙은 이번에 다시 확인하지 않았으므로 열린 상태로 둔다.
- 항목 14의 나머지: 위 행에서 preload/ipcMain/loadURL 줄은 이번에 다시 읽어 닫았다. 그 밖의 `electron/main.mjs` 호출 줄은 읽지 않았다.
- 항목 11, 4, 3, 5 범위 밖: report.md의 미해결 목록을 따른다.
