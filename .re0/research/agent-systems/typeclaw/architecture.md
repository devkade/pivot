# TypeClaw 아키텍처 구조

## 커밋과 범위

- 저장소: `typeclaw/typeclaw`, 고정 커밋 `9b93be0ca303f92a13550a74f16d1101364a5c2a`. 작업 시작 시 `git rev-parse HEAD`가 이 SHA와 일치함을 확인했다.
- 읽은 것: 측정된 import graph `architecture-deps.json`(45 unit, 253 edge, 단일 npm package), 기존 `report.md`·`verification.md`, 그리고 checkout의 `package.json`, `tsconfig.json`, `.oxlintrc.json`, `AGENTS.md`, `src/{cli,run,server,hostd,portbroker,container,tunnels,sandbox,tui,channels,init}`의 진입점과 통신 지점.
- 실행한 것: 없음. 설치·빌드·테스트·스크립트 실행은 하지 않았다. 테스트 파일은 일부 읽기만 했다.
- 증거 구분: "문서/주석 의도", "도달 가능한 소스 경로", "테스트 assertion(읽기만 함)"을 문장마다 구분한다. 컴포넌트 책임 한 줄 중 진입점을 직접 읽지 않은 소형 unit은 이름·경로 기반 추정이며 표에서 (소형)으로 표시했다.
- 기존 보고서와의 관계: `report.md`의 "한눈에 보는 구조"는 `typeclaw run` 한 프로세스 안의 책임 경계만 그렸고 스스로 "프로세스/보안 경계의 완전한 지도는 아니다"라고 한정한다. 이 문서는 그 위에 호스트 CLI·hostd daemon·Docker 컨테이너·bwrap·cloudflared 경계를 더한다. 사실 충돌은 찾지 못했다.

## 컴포넌트 지도

unit 경계는 deps JSON이 정한 것(`src/<domain>` 43개 + `docs` + `scripts`)을 그대로 쓴다. 병합 메모: (소형)으로 표시한 12개(`capabilities`, `commands`, `markdown`, `models`, `network`, `path-safety`, `sessions`, `skills`, `test-helpers`, `dependencies`, `migrations`, `shared`)는 모두 1000 LOC 미만이다. 파일 수는 `shared`(14 files)를 제외한 11개가 5 files 이하이고, `shared`는 14 files다. `skills`는 표에 2 files/73 LOC로 적혔으나 `git ls-files src/skills`는 30개 항목(SKILL.md·references 자산 포함)이며, `.ts` 파일은 2개뿐이다(측정 기준 차이로 보이며 JSON 산출 기준은 확인하지 못했다). 이 12개는 아래 다이어그램과 관찰에서 하나의 "보조 유틸" 묶음으로 취급한다. 표에는 모두 남겼다. files/LOC는 테스트 포함 수치다(JSON notes).

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 link |
|---|---|---|---|---|---|
| agent | `src/agent` | 세션 생성·system prompt 조립·도구·subagent orchestration (agent executor) | `src/agent/index.ts` 외 5 | 178/63391 | [src/agent/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L1-L1) |
| agent-messenger | `src/agent-messenger` | agent-messenger 설정 디렉터리 경로 해석(호스트/컨테이너) (이름·경로 기반 추정, 진입점 export 목록만 확인) | 없음(index 없음) | 4/644 | [src/agent-messenger/config-dir.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent-messenger/config-dir.ts#L1-L1) |
| bundled-plugins | `src/bundled-plugins` | 내장 plugin 묶음(memory, reviewer, guard, backup 등) (이름·경로 기반 추정, 진입점 미독해) | `src/bundled-plugins/agent-browser/index.ts` 외 14 | 243/62978 | [src/bundled-plugins/agent-browser/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/agent-browser/index.ts#L1-L1) |
| capabilities (소형) | `src/capabilities` | capability 판정 소형 모듈 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/capabilities/index.ts` | 5/126 | [src/capabilities/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/capabilities/index.ts#L1-L1) |
| channels | `src/channels` | channel adapter(Slack/Discord/Telegram 등)·router·inbound journal·obligation/outbox | `src/channels/adapters/github/index.ts` 외 1 | 289/120226 | [src/channels/adapters/github/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/github/index.ts#L1-L1) |
| cli | `src/cli` | `typeclaw` CLI 명령(citty) — 호스트 측 진입점 | `src/cli/index.ts` | 86/20895 | [src/cli/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/index.ts#L1-L1) |
| commands (소형) | `src/commands` | 채널 명령 정의 소형 모듈 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/commands/index.ts` | 2/261 | [src/commands/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/commands/index.ts#L1-L1) |
| compose | `src/compose` | 여러 agent 디렉터리 일괄 start/stop/status (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/compose/index.ts` | 18/1936 | [src/compose/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/compose/index.ts#L1-L1) |
| config | `src/config` | typeclaw.json 스키마·검증·profile 해석 (이름·경로 기반 추정, 진입점 미독해) | `src/config/index.ts` | 19/10026 | [src/config/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/index.ts#L1-L1) |
| container | `src/container` | docker CLI 호출로 컨테이너 build/start/logs/restart | `src/container/index.ts` | 48/18001 | [src/container/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/index.ts#L1-L1) |
| cron | `src/cron` | cron 정의 로드와 스케줄 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/cron/index.ts` | 16/5745 | [src/cron/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cron/index.ts#L1-L1) |
| dependencies (소형) | `src/dependencies` | agent 의존성 설치 보조 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/dependencies/index.ts` | 5/603 | [src/dependencies/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dependencies/index.ts#L1-L1) |
| docs | `docs` | Next.js(fumadocs) 문서 사이트 | 없음(index 없음) | 30/2798 | [docs/.gitignore](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/docs/.gitignore#L1-L1) |
| doctor | `src/doctor` | 진단 검사 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/doctor/index.ts` | 19/3645 | [src/doctor/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/doctor/index.ts#L1-L1) |
| dreams | `src/dreams` | memory dreaming 관련 CLI/보조 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/dreams/index.ts` | 9/1303 | [src/dreams/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dreams/index.ts#L1-L1) |
| git | `src/git` | agent repo git 보조 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 16/1853 | [src/git/bound-gc-config.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/git/bound-gc-config.ts#L1-L1) |
| hostd | `src/hostd` | 호스트 daemon(unix socket 제어, HTTP, watchdog, tailscale) | `src/hostd/index.ts` | 32/8325 | [src/hostd/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/index.ts#L1-L1) |
| init | `src/init` | `typeclaw init` scaffold·Dockerfile 생성 | `src/init/index.ts` | 59/19931 | [src/init/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/init/index.ts#L1-L1) |
| inspect | `src/inspect` | session JSONL replay·live tail (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/inspect/index.ts` | 33/7591 | [src/inspect/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/inspect/index.ts#L1-L1) |
| markdown (소형) | `src/markdown` | markdown chunking 소형 모듈(`chunkMarkdown` export) (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/markdown/index.ts` | 3/530 | [src/markdown/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/markdown/index.ts#L1-L1) |
| mcp | `src/mcp` | MCP client 관리 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/mcp/index.ts` | 11/3292 | [src/mcp/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/mcp/index.ts#L1-L1) |
| migrations (소형) | `src/migrations` | agent 디렉터리 migration (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/migrations/index.ts` | 4/760 | [src/migrations/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/migrations/index.ts#L1-L1) |
| models (소형) | `src/models` | 모델 목록 보조 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 4/297 | [src/models/embedding-model.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/models/embedding-model.ts#L1-L1) |
| network (소형) | `src/network` | network 정책 보조 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 2/464 | [src/network/internal-destinations.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/network/internal-destinations.ts#L1-L1) |
| operations | `src/operations` | agent operation 보조 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/operations/index.ts` | 7/928 | [src/operations/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/operations/index.ts#L1-L1) |
| path-safety (소형) | `src/path-safety` | 경로 안전 검사 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 2/325 | [src/path-safety/real-intended-path.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/path-safety/real-intended-path.ts#L1-L1) |
| permissions | `src/permissions` | role/permission 서비스 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/permissions/index.ts` | 14/2952 | [src/permissions/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/permissions/index.ts#L1-L1) |
| plugin | `src/plugin` | plugin 공개 API·loader·manager (`typeclaw/plugin` export) (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/plugin/index.ts` | 21/4204 | [src/plugin/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/plugin/index.ts#L1-L1) |
| portbroker | `src/portbroker` | 컨테이너 listen port를 호스트로 포워딩(WebSocket 프로토콜) | `src/portbroker/index.ts` | 14/2729 | [src/portbroker/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/index.ts#L1-L1) |
| reload | `src/reload` | 설정/plugin 무중단 reload (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/reload/index.ts` | 13/1063 | [src/reload/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/reload/index.ts#L1-L1) |
| role-claim | `src/role-claim` | 채널 role claim 흐름 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/role-claim/index.ts` | 12/1386 | [src/role-claim/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/role-claim/index.ts#L1-L1) |
| run | `src/run` | `startAgent` — 컨테이너 안 런타임 조립(composition root) | `src/run/index.ts` | 24/9943 | [src/run/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1-L1) |
| sandbox | `src/sandbox` | bwrap 기반 bash sandbox argv 생성·가용성 probe | `src/sandbox/index.ts` | 28/5377 | [src/sandbox/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/index.ts#L1-L1) |
| scripts | `scripts` | schema 생성·prompt dump 개발 스크립트 | 없음(index 없음) | 7/919 | [scripts/apparmor/typeclaw-bwrap](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/scripts/apparmor/typeclaw-bwrap#L1-L1) |
| secrets | `src/secrets` | secret/credential 저장과 해석 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/secrets/index.ts` | 50/9567 | [src/secrets/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/secrets/index.ts#L1-L1) |
| server | `src/server` | Bun.serve HTTP/WebSocket 서버(TUI·inspect·commands·portbroker 경로) | `src/server/index.ts` | 5/6343 | [src/server/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L1-L1) |
| sessions (소형) | `src/sessions` | 디렉터리 기반 SessionManager factory | `src/sessions/index.ts` | 2/116 | [src/sessions/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L1-L1) |
| shared (소형) | `src/shared` | 공용 타입·유틸(ClientMessage 등) | `src/shared/index.ts` | 14/979 | [src/shared/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/shared/index.ts#L1-L1) |
| skills (소형) | `src/skills` | 내장 skill 자산 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 2/73 | [src/skills/typeclaw-channel-github/SKILL.md](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/skills/typeclaw-channel-github/SKILL.md#L1-L1) |
| stream | `src/stream` | 프로세스 내 이벤트 broker | `src/stream/index.ts` | 4/612 | [src/stream/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/stream/index.ts#L1-L1) |
| test-helpers (소형) | `src/test-helpers` | 테스트 보조 (이름·경로 기반 추정, 진입점 미독해) | 없음(index 없음) | 4/260 | [src/test-helpers/fake-agent-operation-lock.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/test-helpers/fake-agent-operation-lock.ts#L1-L1) |
| tui | `src/tui` | TUI client(WebSocket) | `src/tui/index.ts` | 10/3016 | [src/tui/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tui/index.ts#L1-L1) |
| tunnels | `src/tunnels` | cloudflared 등 터널 provider 프로세스 관리 | `src/tunnels/index.ts` | 19/2190 | [src/tunnels/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/index.ts#L1-L1) |
| update | `src/update` | 버전 업데이트 확인 (이름·경로 기반 추정, 진입점 export 목록만 확인) | `src/update/index.ts` | 4/978 | [src/update/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/update/index.ts#L1-L1) |
| usage | `src/usage` | 사용량 집계 | `src/usage/index.ts` | 6/1760 | [src/usage/index.ts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/usage/index.ts#L1-L1) |

package 수준 진입점은 두 개다. `bin.typeclaw = src/cli/index.ts`와 `exports["./plugin"] = src/plugin/index.ts` ([package.json `bin`/`exports`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/package.json#L13-L28)).

## 프로세스와 배포 토폴로지

desktop main/renderer/preload, mobile, cloud function, 외부 queue는 inspected paths에서 확인되지 않았다. 확인된 런타임은 다음과 같다(모두 도달 가능한 소스 경로 기준).

1. **호스트 CLI 프로세스** (`typeclaw ...`, Bun): `typeclaw start`는 Docker preflight 후 container controller로 컨테이너를 띄운다 ([`startCommand`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/start.ts#L47-L142)). docker는 `Bun.spawn`으로 CLI를 호출한다 ([container `shared.ts` spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/shared.ts#L82-L90)).
2. **hostd daemon** (호스트, 백그라운드 Bun): CLI가 `[process.execPath, cliEntry, '_hostd']`로 분리 실행하고 로그 파일에 stdout/stderr를 붙인다 ([hostd `spawn`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/spawn.ts#L288-L300)). unix socket `hostd.sock`으로 제어 요청을 받고 ([`startDaemon`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L305-L320), [`SOCKET_FILE`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/paths.ts#L8-L8)), 별도로 `Bun.serve` HTTP listener도 연다 ([hostd `tryServe`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L795-L808)). watchdog·tailscale 보조 프로세스를 spawn하는 경로가 있다 ([watchdog spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/watchdog.ts#L218-L218), [tailscale spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/tailscale.ts#L175-L175)).
3. **agent 컨테이너** (Docker, 컨테이너 안 Bun): 생성 Dockerfile의 `ENTRYPOINT typeclaw-entrypoint` + `CMD ["run"]` ([Dockerfile ENTRYPOINT/CMD](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/init/dockerfile.ts#L1392-L1393)). `typeclaw run`은 `startAgent`로 런타임을 조립하고 ([`startAgent`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L175-L192)), 같은 프로세스에서 `createServer`로 WebSocket 서버를 만든다 ([`createServer` 호출](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1086-L1100)). 같은 프로세스에서 조립된다는 점은 위 두 호출로 확인된다. subagent consumer와 cron consumer도 `startAgent` 안에서 생성되고 ([subagent consumer](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L697-L697), [cron consumer](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L726-L726)), 정리 함수는 `bootCleanups` 배열에 쌓인다 ([`bootCleanups`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L176-L182)). `run/index.ts`가 `createSessionWithDispose`를 import한다 ([import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L5-L5))(채널 router 주입은 아래 시퀀스 근거 참고).
4. **bwrap sandbox 자식 프로세스** (컨테이너 안): model bash 명령은 `bwrap --unshare-all` 또는 `unshare --pid ... -- bwrap` argv로 감싸진다 ([sandbox `build`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79)).
5. **cloudflared 자식 프로세스** (컨테이너 안, 선택): tunnel provider가 `cloudflared tunnel run`을 spawn하고 stderr로 상태를 읽는다 ([cloudflare-named spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/providers/cloudflare-named.ts#L83-L97)).
6. **보조 listener**: GitHub channel adapter의 webhook `Bun.serve` ([github adapter serve](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/github/index.ts#L592-L592)), CLI의 MCP OAuth용 임시 `Bun.serve` ([`cli/mcp.ts` serve](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/mcp.ts#L161-L164)).
7. **docs 사이트**: Next.js 앱(`docs/`), 개발 스크립트 `dev:docs`로만 연결된다 ([package.json scripts](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/package.json#L32-L43)). 런타임과의 통신 경로는 inspected paths에서 확인되지 않음.

```mermaid
flowchart LR
  User["사용자 터미널"]
  Chat["채팅 플랫폼 (Slack, Discord, Telegram 등)"]
  LLM["LLM provider API"]
  CF["Cloudflare edge"]
  subgraph Host["호스트"]
    CLI["typeclaw CLI (bun src/cli/index.ts)"]
    Hostd["hostd daemon (_hostd)"]
    Docker["docker CLI / daemon"]
  end
  subgraph Ctr["agent 컨테이너"]
    Run["typeclaw run: startAgent + createServer"]
    Bwrap["bwrap sandbox bash"]
    Cfd["cloudflared"]
  end
  User --> CLI
  CLI -->|"spawn"| Hostd
  CLI -->|"unix socket hostd.sock"| Hostd
  CLI -->|"spawn docker"| Docker
  Docker -->|"run container"| Run
  CLI -->|"WebSocket 127.0.0.1:port"| Run
  Hostd -->|"WebSocket /portbroker"| Run
  Run -->|"spawn"| Bwrap
  Run -->|"spawn"| Cfd
  Cfd --> CF
  Run -->|"agent-messenger SDK"| Chat
  Run -->|"HTTPS"| LLM
```

| from | to | transport | 근거 link |
|---|---|---|---|
| CLI (`tui`) | 컨테이너 server | WebSocket `ws://127.0.0.1:<host port>` (TUI 세션, token 검사) | [`cli/tui.ts` URL](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/tui.ts#L88-L88), [`createClient`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tui/client.ts#L11-L13), [server TUI upgrade](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L491-L497) |
| CLI (명령 proxy) | 컨테이너 server | WebSocket `/commands` (TUI와 같은 `tuiToken` query 검사) | [`container-command-client`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/container-command-client.ts#L212-L212), [server `/commands`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L483-L490) |
| CLI (`inspect`) | 컨테이너 server | WebSocket `/inspect` | [`cli/inspect.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/inspect.ts#L248-L248), [server `/inspect`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L467-L474) |
| CLI | hostd | unix socket(`node:net connect`) JSON 요청 | [`isDaemonReachable`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/client.ts#L1-L23) |
| CLI | hostd | 자식 프로세스 spawn(분리, 로그 fd) | [hostd spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/spawn.ts#L288-L300) |
| CLI / hostd | Docker | `docker` CLI 자식 프로세스 | [docker spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/shared.ts#L82-L90) |
| hostd | 컨테이너 server | WebSocket `/portbroker` (port snapshot/open/close 메시지) | [hostd-client URL](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/hostd-client.ts#L440-L440), [server `/portbroker`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L453-L458), [`createContainerBroker`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/container-server.ts#L64-L90) |
| 컨테이너 run | bwrap | 자식 프로세스 argv | [sandbox argv](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79) |
| 컨테이너 run | cloudflared | 자식 프로세스 + stderr pump | [cloudflared spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/providers/cloudflare-named.ts#L83-L97) |
| 컨테이너 run | 채팅 플랫폼 | `agent-messenger` SDK client/listener (Slack, Discord 등) | [slack client/listener 생성](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L215-L216), [slack login](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L353-L353), [discord-bot adapter import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/discord-bot.ts#L4-L12), [slack adapter import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L9-L9) |
| GitHub | 컨테이너 run | HTTP webhook `Bun.serve` | [github serve](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/github/index.ts#L592-L592) |

stdio JSON-RPC나 ACP로 외부 agent CLI를 띄우는 경로는 inspected paths에서 확인되지 않았다. MCP는 `@modelcontextprotocol/sdk` 의존(외부 import 22회, deps JSON `external_top`)으로 컨테이너 run 프로세스가 client 역할을 한다고 읽히지만 transport 종류는 전수 확인하지 않았다.

## 의존 방향과 계층

아래는 deps JSON edge 중 import 수 상위 40개다(count 8 이상 edge는 42개이고 동률인 8인 edge 4개가 상위 40개 끝에 걸쳐 있어 2개가 그림에서 빠진다). 나머지 213개 edge(합계 541 import)는 생략했다. 숫자는 파일 간 import 수(테스트 포함).

```mermaid
flowchart LR
  agent["agent"]
  channels["channels"]
  bundled_plugins["bundled-plugins"]
  plugin["plugin"]
  cli["cli"]
  init["init"]
  run["run"]
  config["config"]
  server["server"]
  secrets["secrets"]
  container["container"]
  permissions["permissions"]
  hostd["hostd"]
  shared["shared"]
  stream["stream"]
  compose["compose"]
  git["git"]
  cron["cron"]
  sandbox["sandbox"]
  doctor["doctor"]
  agent -->|96| channels
  bundled_plugins -->|84| plugin
  cli -->|51| init
  channels -->|44| agent
  run -->|37| channels
  agent -->|33| config
  server -->|32| agent
  bundled_plugins -->|29| agent
  channels -->|27| secrets
  run -->|27| bundled_plugins
  cli -->|26| container
  init -->|25| secrets
  agent -->|22| permissions
  bundled_plugins -->|22| channels
  agent -->|21| bundled_plugins
  agent -->|21| plugin
  run -->|21| agent
  cli -->|20| config
  hostd -->|19| secrets
  server -->|17| plugin
  channels -->|16| permissions
  cli -->|15| shared
  agent -->|14| stream
  bundled_plugins -->|14| permissions
  cli -->|14| hostd
  compose -->|14| container
  init -->|14| config
  init -->|12| container
  run -->|12| plugin
  bundled_plugins -->|11| git
  container -->|11| init
  cron -->|11| agent
  agent -->|10| sandbox
  bundled_plugins -->|10| shared
  channels -->|10| stream
  hostd -->|10| container
  container -->|9| hostd
  doctor -->|9| init
  bundled_plugins -->|8| sandbox
  hostd -->|8| shared
```

- **의도된 계층(문서 기준)**: `AGENTS.md`는 dev/host/container stage를 구분하고 CLI 명령을 "host stage"로 설명한다 ([`startCommand` meta](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/start.ts#L47-L51)). 코드 구조상 읽히는 계층은 `cli`(호스트) → `container`/`hostd`/`compose`(호스트 운영) / `run`(컨테이너 composition root) → `server`·`channels`·`cron` → `agent` → `plugin`·`config`·`permissions`·`sandbox`·`stream` 순이다.
- **실측과의 차이**: deps JSON은 32개 unit이 하나의 강연결 성분(cycle)을 이룬다고 보고한다. 예를 들어 `agent → channels` 96, `channels → agent` 44, `agent → bundled-plugins` 21, `bundled-plugins → agent` 29, `container ↔ hostd`(10/9), `container → init` 11 / `init → container` 12가 양방향이다. 따라서 위 계층은 의도/해석이고 import 수준에서 강제되지는 않는다. cycle 밖 unit: `commands`, `docs`, `markdown`, `models`, `network`, `path-safety`, `scripts`, `sessions`, `shared`, `skills`, `stream`, `tui`, `usage`.
- **경계 강제 장치**: `.oxlintrc.json`은 `ignorePatterns`만 지정하고 import 제한 규칙이 없다 ([.oxlintrc.json](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/.oxlintrc.json#L1-L4)). `tsconfig.json`은 단일 프로젝트에 `@/* → ./src/*` alias만 둔다(project references 없음) ([tsconfig `paths`/`include`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/tsconfig.json#L25-L30)). knip, dependency-cruiser, workspace 분리는 inspected paths(루트 설정 파일, `package.json`)에서 확인되지 않음. 유일한 공개 계약 경계는 `exports["./plugin"]`이다 ([package.json `exports`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/package.json#L26-L28)).
- **plugin 경계**: `bundled-plugins → plugin` 84회가 가장 무거운 edge 중 하나이지만 `bundled-plugins → agent` 29회, `→ channels` 22회도 있어, `bundled-plugins` unit은 내부 `agent`·`channels` 모듈도 직접 import한다(import graph 관찰이며, 공개 API 경계만 쓰는 plugin과의 비교는 확인하지 않았다).

## 데이터 저장소와 외부 서비스

| 저장소/서비스 | 소유 프로세스 | 근거 |
|---|---|---|
| session transcript 디렉터리 `<agentDir>/sessions` | 컨테이너 run (`SessionManager` factory) | [`sessions/index.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L1-L22) |
| inbound continuity journal `<agentDir>/channels/inbound-continuity.jsonl` | 컨테이너 run (`InboundJournal`) | [journal path](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L481-L481) |
| background obligation / recovery outbox (outbox 디렉터리 `<agentDir>/channels/recovery-outbox`) | 컨테이너 run | [outbox 경로](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/recovery-outbox.ts#L80-L81), [runtime 연결](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L487-L517) (report.md와 같음) |
| durable todo JSON | 컨테이너 run | [todo store](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/todo/store.ts#L10-L75) (verification.md와 같음) |
| memory 파일·vector index(`<agentDir>/memory/.vectors/index.db`) | 컨테이너 run (memory plugin) | [memory hook](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/index.ts#L217-L263) |
| `typeclaw.json` 설정(profile 포함) | 호스트 CLI와 컨테이너 run 양쪽이 읽음 | [profile schema](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/config.ts#L655-L745), [`validateConfig`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/start.ts#L95-L100) |
| hostd 상태(socket, pid/lock/log, registrations) | hostd | [hostd paths import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/spawn.ts#L9-L9), [registrations import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L26-L26) |
| Docker 이미지·컨테이너 | Docker daemon (호스트 CLI가 조작) | [docker spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/container/shared.ts#L82-L90) |
| LLM provider | 컨테이너 run (`@earendil-works/pi-ai`, `pi-coding-agent` 경유) | deps JSON `external_top`(58/56회), [server import](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L1-L4) |
| 채팅 플랫폼 API | 컨테이너 run (`agent-messenger` SDK, 117회 import) | [slack adapter](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L9-L9) |
| Cloudflare tunnel | 컨테이너 run의 cloudflared 자식 | [cloudflared](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tunnels/providers/cloudflare-named.ts#L83-L97) |

DB 서버나 외부 queue는 inspected paths에서 확인되지 않았다. 상태는 파일(JSONL/JSON/markdown)과 프로세스 메모리(`LiveSubagentRegistry` Map, stream broker)로 나뉜다 ([stream broker](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/stream/broker.ts#L16-L75)).

## 골격 시퀀스

채팅 플랫폼 메시지가 컨테이너 프로세스의 agent executor까지 갔다 돌아오는 경로. 플랫폼 → 컨테이너 경계와 컨테이너 → LLM 경계만 프로세스를 넘고, router와 session은 같은 프로세스 안이다. adapter 내부 세부는 전수 추적하지 않았다.

```mermaid
sequenceDiagram
  participant P as "채팅 플랫폼"
  participant A as "channel adapter (agent-messenger)"
  participant J as "InboundJournal"
  participant R as "ChannelRouter"
  participant T as "promptPersistentTurnWithFallback"
  participant S as "AgentSession"
  participant M as "LLM provider"
  P->>A: inbound event (SDK listener)
  A->>R: classified inbound
  R->>J: continuity record (JSONL)
  R->>T: channel turn
  T->>S: prompt with profile model
  S->>M: HTTPS model call
  M-->>S: stream / tool calls
  S-->>T: turn result
  T-->>R: result
  R->>A: router.send
  A->>P: outbound message
```

참여자 근거: adapter [discord-bot](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/discord-bot.ts#L4-L12), journal [`InboundJournal` path](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L481-L481), router의 turn 호출 [router → `promptPersistentTurnWithFallback`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/router.ts#L5474-L5480), session 생성 [`createSessionWithDispose`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L114-L153), router 조립 [`channelRouter` 주입](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1080-L1092). TUI 경로도 같은 `promptPersistentTurnWithFallback`로 수렴한다 ([server TUI turn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L1180-L1190)). journal 기록 시점이 turn 전이라는 순서는 report.md의 서술에 기댄 것이며 이 문서에서 라인 단위로 재확인하지 않았다.

## 구조적 특징과 트레이드오프

1. **agent executor는 컨테이너 안 단일 Bun 프로세스에 있다.** `run`이 channel router·server·cron·subagent factory를 한 곳에서 조립하고 disposer stack으로 정리한다 ([`startAgent`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L175-L192), [`createServer`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1086-L1100), [`bootCleanups` 배열](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L176-L182), [subagent consumer](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L697-L697), [cron consumer](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L726-L726)). 장점은 공유 상태 접근이 함수 호출이라는 점, 비용은 subagent·채널 turn이 같은 프로세스 자원을 공유한다는 점이다(report.md "Profile, isolation"과 같은 결론). 자원 영향은 측정하지 않았다.
2. **호스트와 컨테이너의 분리는 프로세스 경계로 강제되지만 import 경계로는 아니다.** `cli`(호스트)와 `run`(컨테이너)이 같은 package에 있고, deps JSON의 단일 cycle에 둘 다 포함된다. 어떤 코드가 어느 stage에서 실행되는지는 진입 명령(`start` vs `run`)이 정하고, inspected paths에서 import 제한 규칙이 확인되지 않았다(`.oxlintrc.json`은 `ignorePatterns`만, `tsconfig.json`은 `@/*` alias만 확인).
3. **호스트 → 컨테이너 통신은 localhost WebSocket 하나로 다중화된다.** `/`(TUI), `/inspect`, `/commands`, `/tunnel-logs`, `/portbroker`가 같은 `Bun.serve`의 path 분기이고 TUI 계열은 `tuiToken` query로 검사한다 ([server `start`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L448-L498)). `/portbroker` 분기에는 이 줄 범위에서 token 검사가 보이지 않고 `authed: false` 상태로 시작한다. 인증이 이후 메시지 단계에서 일어나는지는 확인하지 않았으므로 보안 결론을 내리지 않는다.
4. **hostd는 선택적 호스트 보조 daemon이다.** port forwarding, tailscale, watchdog을 맡고 unix socket으로 제어된다 ([`startDaemon`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/hostd/daemon.ts#L305-L320)). inspected paths(`src/agent`·`src/channels`·`src/run`·`src/server`·`src/cron`의 비-test 파일)에서 hostd import는 [`src/agent/restart/index.ts#L4`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/restart/index.ts#L4-L4)의 `sendHttp` 하나만 확인되었다. agent turn 경로(run → channels → router → agent)에 hostd import는 확인되지 않았으나, restart 경로는 agent 쪽에서 hostd client를 부른다.
5. **상태는 파일 기반으로 흩어져 있다.** sessions, channels journal, obligations/outbox, todo, memory가 각각 다른 파일을 소유하며 중앙 DB나 외부 queue는 inspected paths에서 확인되지 않았다. verification.md가 지적한 "recovery 층 구분"이 저장소 수준에서도 그대로 보인다.
6. **확장 seam은 `typeclaw/plugin` 공개 export와 channel adapter다.** plugin API는 tools, subagents, cron, skills, hooks, doctor, `onDispose`를 노출한다 ([plugin exports](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/plugin/types.ts#L315-L327)). 반면 `bundled-plugins`는 `agent`를 29회, `channels`를 22회 import한다(deps JSON). 외부 plugin이 같은 표면만으로 내장 plugin 기능을 재현할 수 있는지는 확인하지 않았다.
7. **채널 연동은 외부 SDK(`agent-messenger`)에 위임된다.** 117회 import로 가장 많이 쓰는 비-node 외부 패키지이며 플랫폼별 adapter 파일이 SDK 타입에 직접 의존한다 ([slack adapter](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L9-L9)). 채널 계층 교체 비용이 이 SDK에 묶여 있다는 구조적 관찰이다.
8. **sandbox는 프로세스 단위 래핑이다.** `buildSandboxedCommand`가 bwrap argv를 생성한다 ([sandbox argv](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79)). bash 래퍼는 명령 처리 중 `boundary.buildCommand(command, ...)`를 호출한다 ([plugin-tools.ts#L993](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/plugin-tools.ts#L993-L993)). 호출 지점별 생성 빈도는 확인하지 않았다. 격리 강도나 보안은 평가하지 않았다.

## 미검토 범위

- 각 channel adapter 내부의 송수신·재연결 로직, `src/channels/router.ts`(10,000+ 줄)의 대부분.
- MCP transport 종류, hostd HTTP listener의 용도와 경로, `/portbroker` 인증 흐름, tailscale/watchdog 세부.
- `compose`의 다중 agent 운영이 별도 컨테이너를 여러 개 띄우는지 여부(이름으로 추정만 함).
- `docs/` 사이트 내용, `scripts/` 세부, 생성 Dockerfile 전체와 `typeclaw-entrypoint` 셸 스크립트의 권한 처리.
- 표에서 (소형)으로 표시한 unit과 `dreams`, `usage`, `update`, `role-claim`, `operations`의 책임은 이름·경로 기반 추정이다.
- 테스트는 실행하지 않았고 이 문서의 주장은 테스트 assertion에 기대지 않는다. 부재 진술은 모두 inspected paths 한정이다.

## 독립 검증 반영

The contradictions and qualifications in `architecture-verification.md` were rechecked at the pinned revision. Source lines omitted by the verifier were read where needed and cited as additional evidence. No test assertions were used as evidence and nothing was executed. Absence claims apply only to inspected paths.

| claim | verdict | action taken | evidence link |
|---|---|---|---|
| E1. 소형 unit 12개는 각 5 file 이하·1000 LOC 미만 | 반박 | 수정: LOC 조건은 유지, 파일 수 조건은 `shared`(14 files)를 예외로 적고 `skills`는 git 추적 30개 항목 대 `.ts` 2개임을 명시. 재확인: `git ls-files src/shared` 14개, `src/skills` 30개, `src/skills/*.ts` 2개 | [src/shared/index.ts#L1-L20](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/shared/index.ts#L1-L20) |
| E4. 의존 다이어그램은 상위 40개 edge만 그린다 | 한정 | 한정: count 8 이상 edge 42개, 동률 8 edge 4개 중 2개 생략을 명시. 재확인: deps JSON `edges`에서 count>=8 42개, count>8 38개 | 로컬 `architecture-deps.json`의 `edges` (GitHub 링크 없음) |
| S1. agent executor와 cron·subagent가 컨테이너 안 단일 프로세스, disposer stack으로 정리 | 한정 | 유지+근거: 직접 확인한 `bootCleanups` 배열, subagent·cron consumer 생성 줄을 인용하고 "모두 한 프로세스 안에 있다"를 "조립된다"로 정밀화. 채널 router 소속은 기존 시퀀스 근거 유지 | [run/index.ts#L176-L182](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L176-L182), [run/index.ts#L697](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L697-L697), [run/index.ts#L726](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L726-L726) |
| S2. 호스트/컨테이너 분리는 프로세스 경계, import 제한 규칙 없음 | 한정 | 한정: 단정을 "inspected paths에서 import 제한 규칙이 확인되지 않았다"로 교체. 재확인: `.oxlintrc.json`은 `ignorePatterns`만, `tsconfig.json`은 `@/*` alias와 `include`만 | [.oxlintrc.json#L1-L4](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/.oxlintrc.json#L1-L4), [tsconfig.json#L25-L30](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/tsconfig.json#L25-L30) |
| S4. hostd는 agent turn 경로에 끼지 않는다 | 한정 | 수정: 반증 근거를 본문에 반영. 재확인: agent/channels/run/server/cron 비-test 파일에서 hostd import는 `src/agent/restart/index.ts#L4` 하나뿐 | [src/agent/restart/index.ts#L4](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/restart/index.ts#L4-L4) |
| S5. 상태가 파일 기반이며 중앙 DB 없음 | 한정 | 한정: "중앙 DB나 외부 queue는 inspected paths에서 확인되지 않았다"로 교체 | [sessions/index.ts#L15-L22](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L15-L22), [inbound-journal.ts#L481](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L481-L481) |
| S6. 확장 seam은 `typeclaw/plugin` export, 내장 plugin은 내부 모듈 직접 import | 한정 | 한정: import 횟수를 JSON 수치로만 서술하고 공개 API 비교 문구를 약화. 검증자가 읽지 못한 `PluginExports`(tools, subagents, cronJobs, skills, hooks, doctorChecks, onDispose)는 직접 읽어 본문 서술과 일치함을 확인 | [src/plugin/types.ts#L315-L327](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/plugin/types.ts#L315-L327) |
| S8. sandbox는 bash 도구 호출마다 bwrap argv를 새로 만든다 | 한정 | 한정: "호출마다" 문구를 제거하고 argv 생성 함수와 호출 지점(`plugin-tools.ts#L993`)을 적음. 호출 빈도는 확인하지 않음 | [sandbox/build.ts#L62-L79](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79), [plugin-tools.ts#L993](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/plugin-tools.ts#L993-L993) |
| E8. 저장소 표(outbox, memory 파일 경로 포함) | 한정 | 유지+근거: outbox 디렉터리 `channels/recovery-outbox`와 memory vector index `memory/.vectors/index.db` 경로를 직접 확인하고 표에 추가 | [recovery-outbox.ts#L80-L81](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/recovery-outbox.ts#L80-L81), [memory/index.ts#L222](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/index.ts#L222-L222) |
| edge: CLI(명령 proxy) → 컨테이너 server, WebSocket `/commands` | 한정 | 유지+근거: `/commands` 분기에도 `tuiToken` query 검사가 있음을 직접 확인하고 표에 추가 | [src/server/index.ts#L483-L490](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L483-L490) |
| edge: hostd → 컨테이너 server, WebSocket `/portbroker` | 한정 | 유지+근거: 분기에 `authed: false`로 시작하고 해당 줄 범위에 token 검사가 없음을 재확인. 기존 서술이 이미 후속 단계 인증 여부를 확인하지 않았다고 한정하므로 변경 없음 | [src/server/index.ts#L453-L458](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L453-L458) |
| edge: 컨테이너 run → 채팅 플랫폼, `agent-messenger` SDK | 한정 | 유지+근거: import 외에 Slack client/listener 생성과 `login` 호출 줄을 직접 확인해 근거 추가. Discord 쪽 송수신 호출은 읽지 않음 | [slack.ts#L215-L216](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L215-L216), [slack.ts#L353](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/adapters/slack.ts#L353-L353) |
| 컴포넌트 표: agent-messenger — agent-messenger 설정 디렉터리 경로 해석(호스트/컨테이너) | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/agent-messenger/config-dir.ts#L6-L7](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent-messenger/config-dir.ts#L6-L7) |
| 컴포넌트 표: bundled-plugins — 내장 plugin 묶음(memory, reviewer, guard, backup 등) | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/bundled-plugins/memory/index.ts#L217-L263](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/index.ts#L217-L263) |
| 컴포넌트 표: capabilities (소형) — capability 판정 소형 모듈 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/capabilities/index.ts#L1-L2](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/capabilities/index.ts#L1-L2) |
| 컴포넌트 표: commands (소형) — 채널 명령 정의 소형 모듈 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/commands/index.ts#L1-L4](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/commands/index.ts#L1-L4) |
| 컴포넌트 표: compose — 여러 agent 디렉터리 일괄 start/stop/status | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/compose/index.ts#L1-L13](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/compose/index.ts#L1-L13) |
| 컴포넌트 표: config — typeclaw.json 스키마·검증·profile 해석 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/config/config.ts#L655-L745](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/config.ts#L655-L745) |
| 컴포넌트 표: cron — cron 정의 로드와 스케줄 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/cron/index.ts#L9-L13](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cron/index.ts#L9-L13) |
| 컴포넌트 표: dependencies (소형) — agent 의존성 설치 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/dependencies/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dependencies/index.ts#L1-L1) |
| 컴포넌트 표: doctor — 진단 검사 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/doctor/index.ts#L27-L31](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/doctor/index.ts#L27-L31) |
| 컴포넌트 표: dreams — memory dreaming 관련 CLI/보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/dreams/index.ts#L6-L9](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/dreams/index.ts#L6-L9) |
| 컴포넌트 표: git — agent repo git 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/git/bound-gc-config.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/git/bound-gc-config.ts#L1-L1) |
| 컴포넌트 표: inspect — session JSONL replay·live tail | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/inspect/index.ts#L11-L17](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/inspect/index.ts#L11-L17) |
| 컴포넌트 표: markdown (소형) — markdown 변환 소형 모듈 | 한정 | 한정+수정: 책임 칸을 `chunkMarkdown` export에 맞춰 "markdown chunking"으로 고치고 추정 표기를 붙임 | [src/markdown/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/markdown/index.ts#L1-L1) |
| 컴포넌트 표: mcp — MCP client 관리 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/mcp/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/mcp/index.ts#L1-L1) |
| 컴포넌트 표: migrations (소형) — agent 디렉터리 migration | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/migrations/index.ts#L3-L3](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/migrations/index.ts#L3-L3) |
| 컴포넌트 표: models (소형) — 모델 목록 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/models/embedding-model.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/models/embedding-model.ts#L1-L1) |
| 컴포넌트 표: network (소형) — network 정책 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/network/internal-destinations.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/network/internal-destinations.ts#L1-L1) |
| 컴포넌트 표: operations — agent operation 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/operations/index.ts#L1-L3](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/operations/index.ts#L1-L3) |
| 컴포넌트 표: path-safety (소형) — 경로 안전 검사 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/path-safety/real-intended-path.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/path-safety/real-intended-path.ts#L1-L1) |
| 컴포넌트 표: permissions — role/permission 서비스 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/permissions/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/permissions/index.ts#L1-L1) |
| 컴포넌트 표: plugin — plugin 공개 API·loader·manager (`typeclaw/plugin` export) | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/plugin/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/plugin/index.ts#L1-L1) |
| 컴포넌트 표: reload — 설정/plugin 무중단 reload | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/reload/index.ts#L1-L5](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/reload/index.ts#L1-L5) |
| 컴포넌트 표: role-claim — 채널 role claim 흐름 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/role-claim/index.ts#L1-L3](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/role-claim/index.ts#L1-L3) |
| 컴포넌트 표: secrets — secret/credential 저장과 해석 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/secrets/index.ts#L1-L9](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/secrets/index.ts#L1-L9) |
| 컴포넌트 표: skills (소형) — 내장 skill 자산 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/skills/typeclaw-channel-github/SKILL.md#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/skills/typeclaw-channel-github/SKILL.md#L1-L1) |
| 컴포넌트 표: test-helpers (소형) — 테스트 보조 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점은 읽지 않음) | [src/test-helpers/fake-agent-operation-lock.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/test-helpers/fake-agent-operation-lock.ts#L1-L1) |
| 컴포넌트 표: update — 버전 업데이트 확인 | 한정 | 한정: 책임 칸 끝에 추정 표기를 붙임 (진입점 export 목록은 직접 읽음) | [src/update/index.ts#L4-L8](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/update/index.ts#L4-L8) |
| 컴포넌트 표: portbroker — 컨테이너 listen port를 호스트로 포워딩(WebSocket 프로토콜) | 한정 | 유지+근거: `createContainerBroker`가 `port-listen-snapshot` JSON 메시지를 WebSocket으로 보내고 listen 목록을 `readProcNetTcp`로 읽음을 직접 확인. 프로토콜 전체 메시지 목록은 읽지 않음 | [src/portbroker/container-server.ts#L64-L92](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/portbroker/container-server.ts#L64-L92) |
| 컴포넌트 표: shared (소형) — 공용 타입·유틸(ClientMessage 등) | 한정 | 유지+근거: 14 files/979 LOC 수치는 `git ls-files src/shared` 14개와 일치. 파일 수 조건 충돌은 E1 행에서 수정 | [src/shared/index.ts#L1-L20](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/shared/index.ts#L1-L20) |
| 컴포넌트 표: tui — TUI client(WebSocket) | 한정 | 유지+근거: `createClient`가 `new WebSocket(url)`을 여는 것을 직접 확인. TUI 화면 구성 세부는 읽지 않음 | [src/tui/client.ts#L11-L13](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/tui/client.ts#L11-L13) |

**미해결(열린 항목)** — 검증자가 근거를 읽지 못했다고 적었고 이 문서에서도 닫지 않았다.

| claim | verdict | action taken | evidence link |
|---|---|---|---|
| 컴포넌트 표: docs 수치와 책임 | 미해결 | 열림: 수치 재대조 안 함, 본문 유지 | [docs/.gitignore#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/docs/.gitignore#L1-L1) |
| 컴포넌트 표: scripts 수치와 책임 | 미해결 | 열림: 수치 재대조 안 함, 본문 유지 | [scripts/apparmor/typeclaw-bwrap#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/scripts/apparmor/typeclaw-bwrap#L1-L1) |
| 컴포넌트 표: stream 수치와 책임 | 미해결 | 열림: 본문 유지 | [src/stream/broker.ts#L16-L75](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/stream/broker.ts#L16-L75) |
| 컴포넌트 표: usage 수치와 책임 | 미해결 | 열림: 본문 유지 | [src/usage/index.ts#L1-L1](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/usage/index.ts#L1-L1) |
| edge: CLI(`inspect`) → 컨테이너 server, WebSocket `/inspect` | 미해결 | 열림: 재확인 중 `/inspect` 분기에 `tuiToken` 검사 줄이 보였으나 인증 흐름 전체는 읽지 않아 본문은 변경하지 않음 | [src/server/index.ts#L467-L474](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L467-L474) |
| S3b. `/portbroker` 분기에 token 검사가 확인되지 않음 (후속 메시지 인증 여부) | 미해결 | 열림: 보안 결론 없음, 본문 유지 | [src/server/index.ts#L450-L460](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L450-L460) |
| E6. container↔init 양방향 edge 수치(11/12) | 미해결 | 열림: 본문 유지 | 로컬 `architecture-deps.json`의 `edges` (GitHub 링크 없음) |
| E7. 시퀀스에서 journal 기록이 turn 전에 일어난다 | 미해결 | 열림: 본문이 이미 report.md 서술에 기댄 것이며 줄 단위로 재확인하지 않았다고 적고 있어 변경 없음 | [src/channels/router.ts#L5474-L5480](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/router.ts#L5474-L5480) |
