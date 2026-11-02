# TypeClaw 아키텍처 구조 독립 검증

## 범위와 방법

- 대상 검증 문서: `architecture.md` (같은 디렉터리). 입력 `architecture-deps.json`, `architecture-deps.mjs`도 함께 확인했다.
- 대상 checkout: `/tmp/ragna-github-research/typeclaw`, 고정 SHA `9b93be0ca303f92a13550a74f16d1101364a5c2a`. 첫 명령 `git -C /tmp/ragna-github-research/typeclaw rev-parse HEAD`가 이 SHA와 일치했다(PASS).
- checkout은 읽기만 했다. 설치·빌드·테스트·스크립트 실행은 하지 않았다. `read`, `rg`, `git show`, `git ls-files`만 썼다. 테스트 파일은 읽기만 하고 실행하지 않았다.
- 증거 구분: 각 주장은 **문서/주석 의도**, **도달 가능한 소스 경로**(실제 호출·import), **테스트 assertion**(읽기만 함) 중 무엇에 기대는지 문장 안에서 구분했다. 테스트 assertion은 이 문서의 어떤 판정도 뒷받침하는 근거로 쓰지 않았다.
- 부재 진술은 모두 "inspected paths에서 확인되지 않음"으로 한정했다. RAM, 성능, 보안 보장은 구조와 README 주장으로부터 도출하지 않았다.
- 판정 라벨: **확인** = 인용 근거에서 주장이 그대로 읽힘. **반박** = 인용 근거가 주장과 다름(반박 근거 링크 함께 적음). **한정** = 주장은 맞지만 범위나 강도를 줄여야 함. **미해결** = 이번 검증에서 근거를 읽지 못함.
- 수치 대조: `architecture-deps.json`과 표의 files/LOC를 대조했다. 이전 대조에서 cycle unit 32개의 files/LOC가 모두 일치했다. 소형 unit 12개는 `git ls-files` 파일 수로 다시 대조했다(표의 `skills` 행만 불일치, 아래 참고). docs, scripts, stream, usage는 이번 검증에서 수치를 다시 대조하지 않았다.
- 링크 점검: `architecture.md`의 blob 링크 96개 고유 키(출현 111회)를 로컬 checkout의 같은 SHA 파일과 대조했다. 전부 파일이 존재하고 줄 범위가 파일 길이 안에 있었다. 주요 symbol(`startAgent`, `createServer`, `startCommand`, `tryServe`, sandbox `build`, cloudflared spawn, github `serve`)은 줄 내용까지 맞았다.

## 주요 주장 판정

### 1. 컴포넌트 표 (45 unit)

판정 기준: 확인 = 진입 symbol이나 줄 범위를 읽고 책임 문구와 맞음을 확인. 한정 = 링크 범위만 확인했거나 이름·경로 기반 추정. 미해결 = 수치나 책임을 이번 검증에서 확인하지 못함.

| claim (unit: 책임 한 줄) | 판정 | 근거 링크 | 비고 |
|---|---|---|---|
| agent: 세션 생성·system prompt·도구·subagent orchestration | 확인 | [src/agent/index.ts#L286-L300 `createSessionWithDispose`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L286-L300) | `createSessionWithDispose`를 읽음. `LiveSubagentRegistry`는 `./live-subagents`에서 import됨(src/agent/index.ts#L47, #L240, #L922). subagent-registry.ts는 이 SHA에 없음. |
| agent-messenger: 설정 디렉터리 경로 해석(호스트/컨테이너) | 한정 | [src/agent-messenger/config-dir.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent-messenger/config-dir.ts#L1-L1) | 파일 링크만 확인. 진입점 없음. 책임은 이름 기반 추정. |
| bundled-plugins: 내장 plugin 묶음 | 한정 | [src/bundled-plugins/memory/index.ts#L217-L263](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/index.ts#L217-L263) | 링크 범위만 확인. 묶음 목록(memory, reviewer, guard, backup 등)은 디렉터리 이름 기반. |
| capabilities (소형): capability 판정 | 한정 | [src/capabilities/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/capabilities/index.ts#L1-L1) | ls-files 5개 일치. 책임은 이름 기반. |
| channels: channel adapter·router·inbound journal·obligation/outbox | 확인 | [src/channels/adapters/github/index.ts#L592-L592](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/github/index.ts#L592-L592), [src/channels/inbound-journal.ts#L419-L481](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L419-L481) | `InboundJournal` 클래스와 journal 경로를 읽음. router 세부는 미확인. |
| cli: `typeclaw` 명령(citty) 호스트 진입점 | 확인 | [src/cli/start.ts#L47-L142 `startCommand`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/start.ts#L47-L142) | `startCommand`를 읽음. |
| commands (소형): 채널 명령 정의 | 한정 | [src/commands/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/commands/index.ts#L1-L1) | ls-files 2개 일치. 책임은 이름 기반. |
| compose: 여러 agent 디렉터리 일괄 start/stop/status | 한정 | [src/compose/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/compose/index.ts#L1-L1) | 진입점 미독해. "여러 컨테이너"라는 추정은 확인되지 않음. |
| config: typeclaw.json 스키마·검증·profile 해석 | 한정 | [src/config/config.ts#L655-L745](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/config.ts#L655-L745) | profile schema 범위 링크만 확인. `validateConfig` 호출(src/cli/start.ts#L95-L100)은 링크 범위만 확인. |
| container: docker CLI로 build/start/logs/restart | 확인 | [src/container/shared.ts#L82-L90](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/shared.ts#L82-L90) | `Bun.spawn`으로 docker를 호출함을 읽음. |
| cron: cron 정의 로드와 스케줄 | 한정 | [src/cron/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cron/index.ts#L1-L1) | 진입점 미독해. |
| dependencies (소형): agent 의존성 설치 보조 | 한정 | [src/dependencies/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dependencies/index.ts#L1-L1) | ls-files 5개 일치. 책임은 이름 기반. |
| docs: Next.js(fumadocs) 문서 사이트 | 미해결 | [docs/.gitignore#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/docs/.gitignore#L1-L1) | 수치 재대조 안 함. fumadocs 의존은 `docs/package.json`#L19-L21에서만 확인됨(확인). |
| doctor: 진단 검사 | 한정 | [src/doctor/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/doctor/index.ts#L1-L1) | 진입점 미독해. |
| dreams: memory dreaming 관련 CLI/보조 | 한정 | [src/dreams/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dreams/index.ts#L1-L1) | 이름 기반 추정. |
| git: agent repo git 보조 | 한정 | [src/git/bound-gc-config.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/git/bound-gc-config.ts#L1-L1) | index 없음. 이름 기반. |
| hostd: 호스트 daemon(unix socket, HTTP, watchdog, tailscale) | 확인 | [src/hostd/daemon.ts#L305-L320 `startDaemon`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L305-L320), [src/hostd/daemon.ts#L795-L808 `tryServe`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L795-L808) | `startDaemon`과 `tryServe`를 읽음. watchdog과 tailscale 세부는 미확인. |
| init: `typeclaw init` scaffold·Dockerfile 생성 | 확인 | [src/init/dockerfile.ts#L1392-L1393](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/init/dockerfile.ts#L1392-L1393) | ENTRYPOINT와 CMD를 읽음. `TYPECLAW_ENTRYPOINT_PATH`는 src/init/dockerfile.ts#L129에서 확인. |
| inspect: session JSONL replay·live tail | 한정 | [src/inspect/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/inspect/index.ts#L1-L1) | 진입점 미독해. `/inspect` 경로는 1절 2절 표에서 따로 판정. |
| markdown (소형): markdown 변환 | 한정 | [src/markdown/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/markdown/index.ts#L1-L1) | ls-files 3개 일치. 책임은 이름 기반. |
| mcp: MCP client 관리 | 한정 | [src/mcp/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/mcp/index.ts#L1-L1) | transport 종류 미확인. `@modelcontextprotocol/sdk` 22회 import는 JSON에서 확인. |
| migrations (소형): agent 디렉터리 migration | 한정 | [src/migrations/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/migrations/index.ts#L1-L1) | ls-files 4개 일치. 책임은 이름 기반. |
| models (소형): 모델 목록 보조 | 한정 | [src/models/embedding-model.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/models/embedding-model.ts#L1-L1) | ls-files 4개 일치. index 없음. |
| network (소형): network 정책 보조 | 한정 | [src/network/internal-destinations.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/network/internal-destinations.ts#L1-L1) | ls-files 2개 일치. 책임은 파일 이름 기반. |
| operations: agent operation 보조 | 한정 | [src/operations/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/operations/index.ts#L1-L1) | 진입점 미독해. |
| path-safety (소형): 경로 안전 검사 | 한정 | [src/path-safety/real-intended-path.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/path-safety/real-intended-path.ts#L1-L1) | ls-files 2개 일치. 보안 평가는 하지 않음. |
| permissions: role/permission 서비스 | 한정 | [src/permissions/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/permissions/index.ts#L1-L1) | 진입점 미독해. |
| plugin: plugin 공개 API·loader·manager(`typeclaw/plugin` export) | 한정 | [src/plugin/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/plugin/index.ts#L1-L1) | `exports["./plugin"]`(package.json#L26-L28)은 확인. 노출 목록 `src/plugin/types.ts#L315-L327`은 이번에 읽지 않음. |
| portbroker: 컨테이너 listen port를 호스트로 포워딩 | 한정 | [src/portbroker/container-server.ts#L64-L90 `createContainerBroker`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/container-server.ts#L64-L90) | `createContainerBroker`는 링크 범위만 확인. WebSocket 프로토콜 세부는 미확인. |
| reload: 설정/plugin 무중단 reload | 한정 | [src/reload/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/reload/index.ts#L1-L1) | 진입점 미독해. "무중단"은 이름 기반 추정. |
| role-claim: 채널 role claim 흐름 | 한정 | [src/role-claim/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/role-claim/index.ts#L1-L1) | 진입점 미독해. |
| run: `startAgent` 컨테이너 런타임 조립(composition root) | 확인 | [src/run/index.ts#L175-L192 `startAgent`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L175-L192), [src/run/index.ts#L1086-L1100 `createServer`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1086-L1100) | 두 symbol을 읽음. 같은 프로세스 조립 주장은 이 두 호출로 확인됨. |
| sandbox: bwrap 기반 bash sandbox argv 생성·가용성 probe | 확인 | [src/sandbox/build.ts#L62-L79](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79) | argv 생성 줄을 읽음. 가용성 probe는 미확인. |
| scripts: schema 생성·prompt dump 개발 스크립트 | 미해결 | [scripts/apparmor/typeclaw-bwrap#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/scripts/apparmor/typeclaw-bwrap#L1-L1) | 수치 재대조 안 함. 개발 스크립트 목적은 이번에 확인하지 않음. |
| secrets: secret/credential 저장과 해석 | 한정 | [src/secrets/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/secrets/index.ts#L1-L1) | 진입점 미독해. hostd·channels·init이 secrets를 import한다는 JSON edge 수치(19, 27, 25)는 확인. |
| server: Bun.serve HTTP/WebSocket 서버 | 확인 | [src/server/index.ts#L448-L498](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L448-L498) | path 분기와 `tuiToken` 검사를 읽음. |
| sessions (소형): 디렉터리 기반 SessionManager factory | 확인 | [src/sessions/index.ts#L15-L22](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L15-L22) | factory를 읽음. ls-files 2개 일치. |
| shared (소형): 공용 타입·유틸 | 한정 | [src/shared/index.ts#L1-L20](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/shared/index.ts#L1-L20) | ls-files 14개, 표 14/979와 일치. 단 "소형 5 file 이하" 묶음 설명과 충돌(구조 관찰 E1 참고). |
| skills (소형): 내장 skill 자산 | 한정 | [src/skills/typeclaw-channel-github/SKILL.md#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/skills/typeclaw-channel-github/SKILL.md#L1-L1) | 표는 2 files/73 LOC. `git ls-files src/skills`는 30개 항목(SKILL.md 등 자산 포함). 측정 기준 차이로 보이며 확인 못 함. |
| stream: 프로세스 내 이벤트 broker | 미해결 | [src/stream/broker.ts#L16-L75](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/stream/broker.ts#L16-L75) | 수치와 책임 모두 이번 검증에서 다시 읽지 않음. |
| test-helpers (소형): 테스트 보조 | 한정 | [src/test-helpers/fake-agent-operation-lock.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/test-helpers/fake-agent-operation-lock.ts#L1-L1) | ls-files 4개 일치. 테스트 보조 파일이므로 런타임 책임이 아님. |
| tui: TUI client(WebSocket) | 한정 | [src/tui/client.ts#L11-L13 `createClient`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tui/client.ts#L11-L13) | `createClient`를 읽음. |
| tunnels: cloudflared 등 터널 provider 프로세스 관리 | 확인 | [src/tunnels/providers/cloudflare-named.ts#L83-L97](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/providers/cloudflare-named.ts#L83-L97) | cloudflared spawn과 stderr 처리를 읽음. |
| update: 버전 업데이트 확인 | 한정 | [src/update/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/update/index.ts#L1-L1) | 진입점 미독해. |
| usage: 사용량 집계 | 미해결 | [src/usage/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/usage/index.ts#L1-L1) | 수치와 책임 모두 이번 검증에서 다시 읽지 않음. |

### 2. 프로세스 토폴로지의 전송 edge (11행)

| claim (from → to, transport) | 판정 | 근거 링크 | 비고 |
|---|---|---|---|
| CLI(`tui`) → 컨테이너 server, WebSocket `ws://127.0.0.1:<port>`, token 검사 | 확인 | [src/server/index.ts#L460-L491 `tuiToken` 검사](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L460-L491), [src/server/index.ts#L491-L497 TUI upgrade](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L491-L497) | 두 줄 범위를 읽음. |
| CLI(명령 proxy) → 컨테이너 server, WebSocket `/commands` | 한정 | [src/server/index.ts#L483-L490](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L483-L490) | 링크 범위만 확인. `/commands` 인증 경로는 읽지 않음. |
| CLI(`inspect`) → 컨테이너 server, WebSocket `/inspect` | 미해결 | [src/server/index.ts#L467-L474](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L467-L474) | 이번 검증에서 읽지 않음. |
| CLI → hostd, unix socket `hostd.sock` JSON 요청 | 확인 | [src/hostd/client.ts#L11 `isDaemonReachable`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/client.ts#L1-L23), [src/hostd/paths.ts#L8 `SOCKET_FILE`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/paths.ts#L8-L8) | `isDaemonReachable` 호출 경로를 읽음. |
| CLI → hostd, 자식 프로세스 spawn(분리, 로그 fd) | 확인 | [src/hostd/spawn.ts#L290-L296 argv](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/spawn.ts#L288-L300) | `[process.execPath, cliEntry, '_hostd']` argv와 `_hostd` 등록(src/hostd/daemon.ts#L206-L213)을 읽음. |
| CLI / hostd → Docker, `docker` CLI 자식 프로세스 | 확인 | [src/container/shared.ts#L82-L90](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/shared.ts#L82-L90) | `Bun.spawn` 호출을 읽음. hostd가 container를 import하는 edge(10)는 JSON에서 확인. |
| hostd → 컨테이너 server, WebSocket `/portbroker` | 한정 | [src/server/index.ts#L450-L460 upgrade, `authed: false`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L450-L460), [src/portbroker/hostd-client.ts#L440](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/hostd-client.ts#L440-L440) | 연결 존재는 확인. 인증이 후속 메시지 단계에서 일어나는지는 확인하지 않음. 보안 결론 없음. |
| 컨테이너 run → bwrap, 자식 프로세스 argv | 확인 | [src/sandbox/build.ts#L62-L79](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79) | `bwrap --unshare-all`과 `unshare --pid ... -- bwrap` argv를 읽음. |
| 컨테이너 run → cloudflared, 자식 프로세스 + stderr pump | 확인 | [src/tunnels/providers/cloudflare-named.ts#L83-L97](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/providers/cloudflare-named.ts#L83-L97) | spawn과 stderr 처리를 읽음. |
| 컨테이너 run → 채팅 플랫폼, `agent-messenger` SDK | 한정 | [src/channels/adapters/discord-bot.ts#L4-L12](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/discord-bot.ts#L4-L12), [src/channels/adapters/slack.ts#L9-L9](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L9-L9) | import 줄은 링크 점검만 함. 실제 송수신 호출은 읽지 않음. |
| GitHub → 컨테이너 run, HTTP webhook `Bun.serve` | 확인 | [src/channels/adapters/github/index.ts#L592-L592](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/github/index.ts#L592-L592) | `serve` 호출 줄을 읽음. |

### 3. 구조 관찰

| claim | 판정 | 근거 링크 | 비고 |
|---|---|---|---|
| S1. agent executor(AgentSession, channel router, subagent, cron)가 컨테이너 안 단일 Bun 프로세스에 있다. `run`이 disposer stack으로 정리한다 | 한정 | [src/run/index.ts#L175-L192](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L175-L192), [src/run/index.ts#L1086-L1100](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1086-L1100) | `startAgent`와 `createServer` 호출은 확인. disposer stack과 cron, subagent가 같은 프로세스라는 부분은 이번에 읽지 않음. |
| S2. 호스트/컨테이너 분리는 프로세스 경계로 강제되고 import 경계로는 아니다. lint와 tsconfig 규칙은 import 제한이 없다 | 한정 | [.oxlintrc.json#L1-L4](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/.oxlintrc.json#L1-L4), [tsconfig.json#L25-L30](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/tsconfig.json#L25-L30) | 이번에 두 설정 파일을 다시 읽지 않음. "inspected paths에서 import 제한 규칙이 확인되지 않음"으로 한정. cycle 32 unit은 JSON 확인. |
| S3a. 호스트→컨테이너 통신이 localhost WebSocket 하나로 다중화되고 path 분기로 나뉜다(`/`, `/inspect`, `/commands`, `/tunnel-logs`, `/portbroker`) | 확인 | [src/server/index.ts#L448-L498](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L448-L498) | path 분기 블록을 읽음. |
| S3b. `/portbroker` 분기에 token 검사가 확인되지 않음 | 미해결 | [src/server/index.ts#L450-L460](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L450-L460) | 이 줄 범위에서 token 검사가 보이지 않음. 후속 메시지 인증은 확인하지 않음. 보안 결론 없음. |
| S4. hostd는 선택적 호스트 보조 daemon이다. agent turn 경로에는 끼지 않는다 | 한정 | [src/hostd/daemon.ts#L305-L320](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L305-L320), [src/agent/restart/index.ts#L4 `sendHttp` import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/restart/index.ts#L4-L4) | 반증 근거: `src/agent/restart/index.ts`가 `@/hostd/client`의 `sendHttp`를 import한다. turn 경로에 hostd import는 inspected paths에서 확인되지 않음. restart 경로는 agent 쪽에서 hostd를 부른다. |
| S5. 상태가 파일 기반으로 나뉘어 있고 중앙 DB나 외부 queue는 inspected paths에서 확인되지 않음 | 한정 | [src/sessions/index.ts#L15-L22](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L15-L22), [src/channels/inbound-journal.ts#L481](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L481-L481), [src/agent/todo/store.ts#L8-L12](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/todo/store.ts#L8-L12) | 파일 경로는 확인. "중앙 DB 없음"은 inspected paths 한정 부재 진술이다. |
| S6. 확장 seam은 `typeclaw/plugin` 공개 export와 channel adapter다. 내장 plugin은 내부 `agent`·`channels`에 직접 import한다 | 한정 | [package.json#L26-L28 `exports`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/package.json#L26-L28) | import 수(bundled-plugins→agent 29, →channels 22)는 JSON에서 확인. 공개 API 노출 목록(`types.ts#L315-L327`)은 읽지 않음. 외부 plugin이 같은 표면으로 기능을 재현할 수 있는지는 판정하지 않음. |
| S7. 채널 연동은 `agent-messenger` SDK에 위임되고, 외부 패키지 중 import 수 117회로 가장 많다 | 확인 | 로컬 `architecture-deps.json`의 `external_top` (GitHub 링크 없음) | JSON `external_top`에서 확인: agent-messenger 117, zod 67, pi-ai 58. |
| S8. sandbox는 bash 도구 호출마다 bwrap argv를 새로 만든다 | 한정 | [src/sandbox/build.ts#L62-L79](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79) | argv 생성은 확인. "호출마다 새로 만든다"는 호출 지점을 읽지 않아 한정. 격리 강도는 평가하지 않음. |
| E1. 소형 unit 12개는 "각 5 file 이하·1000 LOC 미만"이다 | 반박 | [src/shared/index.ts#L1-L20](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/shared/index.ts#L1-L20) | 반박 근거: 같은 표의 `shared` 행이 14 files/979 LOC이고 `git ls-files src/shared`도 14개다. LOC 조건은 12개 모두 1000 미만으로 맞지만, file 조건은 `shared`에서 깨진다. `skills`의 git 파일 수(30)도 조건과 맞지 않는다(측정 기준 차이 가능). |
| E2. 45 unit은 43개 `src/<domain>` + `docs` + `scripts`다 | 확인 | 로컬 `architecture-deps.json`의 `notes` (GitHub 링크 없음) | JSON `units` 45개, 표 45행. 43+2=45로 두 표현이 일치한다. 앞서 우려한 불일치는 없다. |
| E3. cycle은 단일 SCC 32 unit이고, cycle 밖 unit은 commands, docs, markdown, models, network, path-safety, scripts, sessions, shared, skills, stream, tui, usage 13개다 | 확인 | 로컬 `architecture-deps.json`의 `cycles` (GitHub 링크 없음) | JSON cycle 크기 [32]. 32+13=45. |
| E4. 의존 다이어그램은 "상위 40개" edge만 그린다 | 한정 | 로컬 `architecture-deps.json`의 `edges` (GitHub 링크 없음) | 상위 40개의 마지막 4개(count 8)가 동률이고, count 8 이상 edge는 42개다. 2개 edge가 그림에서 빠진다. 설명을 "count 8 이상 42개 중 상위 40개"로 바꿔야 한다. |
| E5. edge 수치 agent→channels 96, channels→agent 44, agent→bundled-plugins 21, bundled-plugins→agent 29 | 확인 | 로컬 `architecture-deps.json`의 `edges` (GitHub 링크 없음) | JSON 상위 edge 목록과 일치. |
| E6. container↔hostd는 양방향(10/9)이고 container↔init도 양방향(11/12)이다 | 미해결 | 로컬 `architecture-deps.json`의 `edges` (GitHub 링크 없음) | container↔hostd 10/9는 JSON 상위 목록에서 확인. container↔init 11/12는 이번에 대조하지 않음. |
| E7. 시퀀스 다이어그램에서 채널 journal 기록이 turn 전에 일어난다 | 미해결 | [src/channels/inbound-journal.ts#L419-L481](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L419-L481), [src/channels/router.ts#L5474-L5480](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/router.ts#L5474-L5480) | 순서는 report.md 서술에 기댄다. router의 journal 기록 호출 줄은 이번에 확인하지 않음. |
| E8. 저장소 표(sessions, journal, outbox, todo, memory, hostd 상태, Docker, LLM, 채팅, Cloudflare) | 한정 | [src/agent/todo/store.ts#L10-L75](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/todo/store.ts#L10-L75) | todo store와 journal 경로는 확인. outbox, memory 파일 경로는 링크 범위만 확인. |

## deps 재현

- 실행: `node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/typeclaw/architecture-deps.mjs /tmp/ragna-github-research/typeclaw > /tmp/sb-verify-typeclaw.json`. 종료 코드 0.
- `cmp /tmp/sb-verify-typeclaw.json architecture-deps.json`: 차이 없음(identical, 출력 없음, 종료 코드 0).
- 재현 결과: 45 units, 253 edges, 합계 1447 import, cycle 1개(크기 32). 이 값은 `architecture.md`의 수치와 일치한다.

## 링크 점검

- 대상: `architecture.md`의 blob 링크 96개 고유 키(출현 111회).
- 결과: 깨진 링크 0, 파일 없음 0, 줄 범위 밖 0, SHA 불일치 0.
- 이 문서의 링크 수: 아래 판정 표와 수정 권고에 쓴 blob 링크는 모두 SHA `9b93be0ca303f92a13550a74f16d1101364a5c2a`를 쓴다. 최종 점검은 VERIFY 단계의 `rg`로 한다.

## 수정 권고

반박 항목은 E1 하나다. 한정 항목은 아래에 교체 문구를 적었다.

1. **E1 (반박)**: 현재 문구 "소형 unit 12개(...)는 각 5 file 이하·1000 LOC 미만의 보조 모듈이라". 교체 문구:
   "(소형)으로 표시한 12개는 모두 1000 LOC 미만이다. 파일 수는 shared(14 files)를 제외한 11개가 5 files 이하이고, shared는 14 files다. skills는 표에 2 files로 적혔으나 git ls-files 기준 30개 항목이다."
2. **E4 (한정)**: 현재 문구 "상위 40개 edge만 그린다". 교체 문구: "import 수 상위 40개 edge만 그린다(count 8 이상 edge 42개 중 동률인 8인 edge 4개가 상위 40개 끝에 걸쳐 있으며 2개가 생략된다)."
3. **S4 (한정)**: 현재 문구 "hostd는 agent turn 경로에는 끼지 않는다". 교체 문구: "inspected paths에서 agent turn 경로(run → channels → router → agent)에 hostd import는 확인되지 않았다. 단 src/agent/restart/index.ts#L4가 hostd/client의 sendHttp를 import한다."
4. **S1 (한정)**: 현재 문구 "disposer stack으로 정리한다" 및 "cron, subagent가 같은 프로세스". 교체 문구: "같은 프로세스에서 조립된다는 것은 startAgent와 createServer 호출로 확인된다. disposer stack과 cron, subagent의 프로세스 소속은 이번 검증에서 읽지 않았다."
5. **S2 (한정)**: 현재 문구 "lint와 tsconfig 규칙은 import 제한이 없다". 교체 문구: "inspected paths에서 import 제한 규칙이 확인되지 않았다(.oxlintrc.json은 ignorePatterns만 확인)."
6. **S6 (한정)**: 현재 문구 "내장 plugin은 내부 agent·channels에 직접 import한다". 교체 문구: "bundled-plugins는 agent 29회, channels 22회 import한다(JSON). 공개 API 노출 목록은 이번 검증에서 확인하지 않았다."
7. **S8 (한정)**: 현재 문구 "bash 도구 호출마다 bwrap argv를 새로 만든다". 교체 문구: "src/sandbox/build.ts#L62-L79에서 bwrap argv를 생성한다. 호출 지점별 생성 빈도는 확인하지 않았다."
8. **S5 (한정)**: 현재 문구 "중앙 DB나 외부 queue는 확인되지 않음". 교체 문구: "중앙 DB나 외부 queue는 inspected paths에서 확인되지 않았다."
9. **컴포넌트 표 한정 행 (책임 칸)**: 한정으로 표시된 행의 책임 칸 끝에 " (이름·경로 기반 추정, 진입점 미독해)"를 붙인다. 대상은 agent-messenger, bundled-plugins, capabilities, commands, compose, config, cron, dependencies, doctor, dreams, git, inspect, markdown, mcp, migrations, models, network, operations, path-safety, permissions, plugin, reload, role-claim, secrets, skills, test-helpers, update 행이다.
10. **E7 (미해결)**: 교체 없음. 시퀀스 다이어그램 노트에 "journal 기록 순서는 report.md 기준이며 이 문서에서 확인하지 않았다"를 추가한다.
11. **1절 한정 edge 3개 (commands, /portbroker, 채팅 플랫폼)**: 비고 칸에 이미 한정 사유가 있다. 교체 없음.

## 미해결

- `/inspect`와 `/commands` 경로의 인증 흐름, `/portbroker` 후속 메시지 인증. 보안 결론은 내리지 않았다.
- docs, scripts, stream, usage의 수치와 책임 재대조.
- container↔init 양방향 edge 수치(11/12).
- journal 기록 시점과 turn 순서(E7).
- `plugin` 공개 API 노출 목록(`src/plugin/types.ts#L315-L327`).
- 테스트 파일은 읽기만 했고 실행하지 않았다. 테스트 assertion은 이 문서의 판정 근거로 쓰지 않았다.
