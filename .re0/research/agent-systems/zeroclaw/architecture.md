# ZeroClaw 아키텍처 구조

## 커밋과 범위

- 저장소: `zeroclaw-labs/zeroclaw`, 고정 SHA `30fabebc7056dd38a946aaa7c47696d10253416d`. 로컬 checkout `/tmp/ragna-github-research/zeroclaw`의 `git rev-parse HEAD`가 이 값과 일치했다.
- 읽은 것: 측정된 import graph `architecture-deps.json`(29 units, 122 edges), 같은 디렉터리의 `report.md`·`verification.md`, 그리고 아래에 인용한 소스·Cargo.toml·clippy.toml·주석. 용어(Agent turn, DelegateTool, control plane task store, ACP checkpoint)는 `report.md`를 따른다.
- 실행한 것 없음: 빌드, 설치, 테스트, 스크립트를 하나도 실행하지 않았다. 테스트 코드는 읽기만 했다. 웹·외부 문서·dependency repo는 보지 않았다.
- 근거는 세 가지로 나눠 쓴다. **문서 의도**(주석/doc), **도달 가능한 소스 경로**(호출부), **테스트 단언**(읽은 테스트). 성능·RAM·보안 보장은 구조에서 끌어내지 않는다.
- edge 수는 JSON의 측정 방식(주석/문자열 제거 후 `<crate>::` 경로 참조 수)을 따른 것이며 컴파일 의존성과 같은 뜻이 아니다. 이 차이가 실제로 문제 되는 곳은 아래 "의존 방향과 계층"에 적었다.

## 컴포넌트 지도

JSON의 29개 unit을 모두 나열한다. 병합 노트: 크기가 작은 지원 crate(`zeroclaw-buildinfo`, `zeroclaw-commands`, `zeroclaw-dist`, `zeroclaw-sop-graph`, `zeroclaw-spawn`, `zeroclaw-macros`, `zeroclaw-tool-call-parser`, `zeroclaw-relay-proto`)는 표에는 행으로 남기되, 다이어그램과 서술에서는 "지원 crate"로 묶어 다룬다. 개발 도구(`xtask`, `fill-translations`)는 런타임 프로세스가 아니다. 책임 한 줄은 각 진입 파일의 crate doc 주석(문서 의도)과 경로명에 근거한다. doc 주석이 없는 unit(`zeroclaw`, `zeroclaw-gateway`, `xtask`, `fill-translations`, `zeroclaw-web`)은 아래 절에서 인용한 소스로 보완했다.

| name | path | 책임 한 줄 | 진입점 | files/LOC | 근거 link |
|---|---|---|---|---|---|
| fill-translations | `tools/fill-translations` | 번역 `.po` 항목(빈 항목·fuzzy)을 설정된 model_provider로 채우는 개발 도구 | `src/main.rs` | 1 / 755 | [`main.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/tools/fill-translations/src/main.rs#L1-L10) |
| xtask | `xtask` | 빌드/생성/문서/web 빌드 보조 개발 태스크 | `src/bin/fluent.rs`, `src/bin/generate.rs`, `src/bin/mdbook.rs`, `src/bin/web.rs` | 47 / 15935 | [`fluent.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/xtask/src/bin/fluent.rs#L1-L10) |
| zeroclaw | `.` | 루트 바이너리: CLI(`Commands`), 데몬 진입, ACP bridge 바이너리, 크레이트 재수출 | `src/bin/zeroclaw-acp-bridge.rs`, `src/main.rs` | 1202 / 1326074 | [`zeroclaw-acp-bridge.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L1-L10) |
| zeroclaw-api | `crates/zeroclaw-api` | trait 정의와 공유 타입(Channel, Tool, Memory, Observer, RuntimeAdapter) | `src/lib.rs` | 31 / 16196 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/lib.rs#L1-L10) |
| zeroclaw-buildinfo | `crates/zeroclaw-buildinfo` | 빌드 provenance | `src/lib.rs` | 1 / 234 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-buildinfo/src/lib.rs#L1-L10) |
| zeroclaw-channels | `crates/zeroclaw-channels` | 메시징 채널 구현과 channel orchestrator(메시지 → tool loop) | `src/lib.rs` | 91 / 224818 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/lib.rs#L1-L10) |
| zeroclaw-commands | `crates/zeroclaw-commands` | 공유 slash command 카탈로그 | `src/lib.rs` | 1 / 351 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-commands/src/lib.rs#L1-L10) |
| zeroclaw-config | `crates/zeroclaw-config` | 설정 schema, secrets, 마이그레이션 | `src/lib.rs` | 45 / 102431 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-config/src/lib.rs#L1-L10) |
| zeroclaw-desktop | `apps/tauri` | Tauri 데스크톱 앱(데몬 확인/기동, gateway 클라이언트) | `src/lib.rs`, `src/main.rs` | 23 / 2432 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L1-L10) |
| zeroclaw-dist | `crates/zeroclaw-dist` | 배포 target identity 레지스트리 | `src/lib.rs` | 2 / 780 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-dist/src/lib.rs#L1-L10) |
| zeroclaw-eval | `crates/zeroclaw-eval` | agent 평가 harness | `src/lib.rs` | 10 / 2719 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-eval/src/lib.rs#L1-L10) |
| zeroclaw-gateway | `crates/zeroclaw-gateway` | axum HTTP/WebSocket gateway(`/api/*`, `/ws/chat`, `/acp`, 정적 web) | `src/lib.rs` | 44 / 57127 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L1-L10) |
| zeroclaw-hardware | `crates/zeroclaw-hardware` | USB 등 하드웨어 탐색 | `src/lib.rs` | 33 / 12020 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-hardware/src/lib.rs#L1-L10) |
| zeroclaw-infra | `crates/zeroclaw-infra` | 채널 인프라(session backend, debounce, stall watchdog) | `src/lib.rs` | 10 / 16559 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-infra/src/lib.rs#L1-L10) |
| zeroclaw-log | `crates/zeroclaw-log` | 통합 로그 emission 표면 | `src/lib.rs` | 17 / 11858 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-log/src/lib.rs#L1-L10) |
| zeroclaw-macros | `crates/zeroclaw-macros` | 설정 property 열거용 proc-macro | `src/lib.rs` | 1 / 3071 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-macros/src/lib.rs#L1-L10) |
| zeroclaw-memory | `crates/zeroclaw-memory` | memory backend, embedding, retrieval(SQLite/Markdown 등) | `src/lib.rs` | 39 / 31141 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-memory/src/lib.rs#L1-L10) |
| zeroclaw-plugins | `crates/zeroclaw-plugins` | wasmtime 기반 WASM component plugin host | `src/lib.rs` | 46 / 28161 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/lib.rs#L1-L10) |
| zeroclaw-providers | `crates/zeroclaw-providers` | 모델 provider(HTTP 추론 backend) | `src/lib.rs` | 46 / 109752 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/lib.rs#L1-L10) |
| zeroclaw-relay-proto | `crates/zeroclaw-relay-proto` | relay wire protocol `zeroclaw.relay.v1` | `src/lib.rs` | 3 / 608 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-relay-proto/src/lib.rs#L1-L10) |
| zeroclaw-runtime | `crates/zeroclaw-runtime` | agent runtime: Agent/turn, tool loop, delegate, control plane, daemon, security, cron, SOP | `src/lib.rs` | 313 / 396626 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/lib.rs#L1-L10) |
| zeroclaw-sop-graph | `crates/zeroclaw-sop-graph` | SOP graph serde 투영 타입 | `src/lib.rs` | 1 / 480 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-sop-graph/src/lib.rs#L1-L10) |
| zeroclaw-spawn | `crates/zeroclaw-spawn` | `tokio::spawn` 대신 쓰는 승인된 `spawn!` 매크로 | `src/lib.rs` | 1 / 168 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-spawn/src/lib.rs#L1-L10) |
| zeroclaw-tls | `crates/zeroclaw-tls` | TLS/mTLS 구성 | `src/lib.rs` | 6 / 2596 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tls/src/lib.rs#L1-L10) |
| zeroclaw-tool-call-parser | `crates/zeroclaw-tool-call-parser` | LLM 응답의 tool call 파싱 | `src/lib.rs` | 2 / 5762 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tool-call-parser/src/lib.rs#L1-L10) |
| zeroclaw-tools | `crates/zeroclaw-tools` | agent-callable tool 구현(coding CLI runner 포함) | `src/lib.rs` | 100 / 100399 | [`lib.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/src/lib.rs#L1-L10) |
| zeroclaw-web | `web` | React/Vite 웹 대시보드(gateway가 서빙) | `index.html` | 168 / 60853 | [`index.html` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/web/index.html#L1-L10) |
| zerocode | `apps/zerocode` | 독립 TUI 클라이언트(데몬에 JSON-RPC) | `src/main.rs` | 53 / 98992 | [`main.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerocode/src/main.rs#L1-L10) |
| zerorelay | `apps/zerorelay` | NAT 뒤 데몬용 공개 relay(기본은 blind forwarder. `--frontdoor`를 켠 브라우저 enrollment 경로는 relay-terminated라 relay가 pairing code와 발급 cert를 본다) | `src/main.rs` | 8 / 8911 | [`main.rs` entry L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L1-L10) |

루트 `zeroclaw` 패키지가 1202 files / 1,326,074 LOC로 측정된 것은 JSON 스캔이 루트 경로 `.` 아래를 함께 센 결과로 보인다(측정 notes상 `crates/*` 제외 여부는 명시돼 있지 않다). 이 수치를 루트 crate 자체 크기로 읽지 않는다. `src/daemon/mod.rs`가 `zeroclaw_runtime::daemon::*`을 그대로 재수출하는 것처럼 루트 `src/`의 상당 부분은 하위 crate의 facade다: [`mod.rs` re-export L1-L2](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/daemon/mod.rs#L1-L2).

## 프로세스와 배포 토폴로지

실제로 도는 프로세스(소스 경로 기준):

- **`zeroclaw` CLI / 데몬**: 단일 바이너리. `Commands` enum에 `Agent`, `Gateway`, `Acp`, `Daemon`, `Channel` 등 하위 명령이 있다: [`main.rs` enum Commands L1081-L1085](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L1081-L1085), [`main.rs` Commands::Agent L1174-L1180](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L1174-L1180), [`main.rs` Commands::Daemon L1268-L1272](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L1268-L1272). `daemon`은 한 프로세스 안에서 gateway, channels 등 여러 컴포넌트를 tokio task supervisor로 띄운다: [`mod.rs` spawn_component_supervisor("gateway") L839-L845](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L839-L845), [`mod.rs` spawn_component_supervisor("channels") L908-L912](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L908-L912). 즉 gateway와 channel orchestrator와 agent executor는 **같은 OS 프로세스 안의 task**다(도달 가능한 소스 경로).
- **Gateway(HTTP/WS 서버)**: `run_gateway`가 TCP listener를 bind하고 axum router를 띄운다: [`lib.rs` run_gateway L950-L955](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L950-L955), [`lib.rs` TcpListener::bind L1106-L1110](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L1106-L1110). 라우트에 `/acp`, `/ws/chat`, `/ws/sops/runs`, `/ws/canvas/{id}`가 있다: [`lib.rs` router routes L2440-L2448](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L2440-L2448). 웹 대시보드 `web/dist`는 `embedded-web` feature가 켜진 빌드에서만 `include_dir!`로 바이너리에 임베드되고(`#[cfg(feature = "embedded-web")]`), 파일시스템 서빙(`gateway.web_dist_dir`) 경로가 함께 있다: [`static_files.rs EMBEDDED_WEB_DIST L19-L36`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/static_files.rs#L19-L36).
- **브라우저 renderer(zeroclaw-web)**: gateway의 `/api/*`를 HTTP로 부른다(예: `/api/quickstart/state`): [`App.tsx` quickstart state L430-L436](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/web/src/App.tsx#L430-L436).
- **`zeroclaw-acp-bridge`**: 에디터가 띄우는 stdio 프로세스. stdin 줄을 WebSocket으로, WS 텍스트 프레임을 stdout으로 옮기며 대상 URL은 `…/acp`다: [`zeroclaw-acp-bridge.rs` main stdin_to_ws / ws_to_stdout L40-L70](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L40-L70), [`zeroclaw-acp-bridge.rs` acp url L370-L378](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L370-L378). URL 형식은 같은 파일 테스트에서 단언된다(읽기만 함): [`zeroclaw-acp-bridge.rs` url tests L495-L522](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L495-L522).
- **Tauri 데스크톱(zeroclaw-desktop)**: 포트 42617의 gateway/daemon이 응답하면 재사용하고, 없으면 `zeroclaw service run-desktop-daemon --port 42617`을 자식 프로세스로 띄운다(`lib.rs` 주석 문구는 "launch a fresh `zeroclaw daemon`"). 이 supervisor가 다시 `<현재 실행 파일> daemon -p <port>`를 띄운다(소스 경로; 테스트 단언은 읽기만 함): [`lib.rs GATEWAY_PORT / ensure_daemon L16-L50`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L16-L50), [`daemon.rs desktop_daemon_command L634-L640`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/daemon.rs#L634-L640), [`daemon.rs command test L684-L691`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/daemon.rs#L684-L691), [`mod.rs run_desktop_capture_with_executable L1374-L1385`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/service/mod.rs#L1374-L1385). 이후 `GatewayClient`로 HTTP health polling: [`health.rs` health polling L1-L17](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/health.rs#L1-L17). renderer/webview ↔ Rust 간에는 Tauri `invoke_handler` 명령이 있다: [`lib.rs` run / invoke_handler L196-L215](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L196-L215). preload 스크립트는 inspected paths에서 확인되지 않음.
- **`zerocode` TUI**: 데몬과 별도 프로세스이며 JSON-RPC를 말한다는 주석(문서 의도)과 TLS WebSocket 연결 호출부가 있다: [`main.rs` standalone TUI note L1-L6](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerocode/src/main.rs#L1-L6), [`client.rs` connect_async_tls_with_config L1840-L1848](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerocode/src/client.rs#L1840-L1848). 접속 대상은 gateway(axum)가 아니라 runtime의 별도 WSS RPC 리스너다: [`wss.rs run_wss_listener L917-L928`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928), [`mod.rs wss supervisor L1170-L1191`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L1170-L1191). relay 경유 경로도 데몬 쪽 relay bridge가 같은 loopback WSS 리스너로 다이얼한다: [`relay.rs relay bridge doc L1-L10`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1-L10), [`mod.rs relay supervisor L1193-L1206`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L1193-L1206).
- **`zerorelay`**: 공개 rendezvous 서버. NAT 뒤 데몬이 outer TLS+WebSocket으로 등록하고 클라이언트↔데몬 inner mTLS를 암호문으로 중계한다고 문서화돼 있다: [`main.rs` module doc L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L1-L10), [`main.rs` TcpListener::bind L435-L440](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L435-L440). wire 타입: [`lib.rs` enum Control L78-L82](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-relay-proto/src/lib.rs#L78-L82).
- **자식 프로세스/샌드박스**: tool이 외부 coding CLI(`codex`, `opencode`)와 tmux 기반 Claude Code runner를 띄운다: [`codex_cli.rs` CodingCliCommand::new("codex") L170-L175](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/src/codex_cli.rs#L170-L175), [`claude_code_runner.rs` Command::new(tmux) L247-L252](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/src/claude_code_runner.rs#L247-L252). docker sandbox launcher 해석 경로가 있다: [`docker.rs` resolve_executable("docker") L58-L62](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/security/docker.rs#L58-L62). WASM plugin은 별도 OS 프로세스가 아니라 wasmtime으로 같은 프로세스 안에서 로드된다(문서 의도): [`lib.rs` module doc / feature gates L1-L16](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/lib.rs#L1-L16).
- 클라우드 함수, 모바일 앱, 메시지 큐 서버는 inspected paths에서 확인되지 않음. 채널 feature 목록에 `channel-mqtt`, `channel-amqp`가 있어 외부 브로커에 붙는 클라이언트 경로는 있다: [`Cargo.toml` channels-full L283-L293](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/Cargo.toml#L283-L293).

```mermaid
flowchart LR
  Editor["Editor / ACP client"]
  Bridge["zeroclaw-acp-bridge (stdio)"]
  Browser["Browser: zeroclaw-web"]
  Desktop["Tauri desktop app"]
  Zerocode["zerocode TUI"]
  Relay["zerorelay (public)"]
  subgraph Daemon["zeroclaw daemon process"]
    Gateway["gateway: axum HTTP/WS"]
    Channels["channel orchestrator"]
    Runtime["runtime: Agent turn + tool loop"]
    Plugins["WASM plugins (wasmtime)"]
    Wss["rpc wss listener (runtime)"]
    RelayBridge["relay bridge (runtime)"]
  end
  Children["child CLIs: codex, opencode, tmux, docker"]
  Providers["Model provider APIs"]
  Chat["Chat platforms: Telegram, Discord, ..."]
  Stores["SQLite / workspace files"]
  Editor -->|"stdio frames"| Bridge
  Bridge -->|"WebSocket /acp"| Gateway
  Browser -->|"HTTP /api, WS /ws/chat"| Gateway
  Desktop -->|"spawn: service run-desktop-daemon, then daemon -p"| Daemon
  Desktop -->|"HTTP health :42617"| Gateway
  Zerocode -->|"JSON-RPC over mTLS WS"| Wss
  Zerocode -.->|"via relay node_id"| Relay
  RelayBridge -->|"outer TLS+WS (daemon dials out)"| Relay
  RelayBridge -->|"loopback WSS"| Wss
  Gateway --> Runtime
  Channels --> Runtime
  Channels -->|"HTTPS bot APIs"| Chat
  Runtime -->|"HTTPS"| Providers
  Runtime --> Plugins
  Runtime -->|"process spawn"| Children
  Runtime --> Stores
```

| from | to | transport | 근거 link |
|---|---|---|---|
| 에디터 | acp-bridge | stdio 줄/프레임 | [`zeroclaw-acp-bridge.rs` stdin_to_ws L47-L70](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L47-L70) |
| acp-bridge | gateway | WebSocket `/acp` | [`zeroclaw-acp-bridge.rs` connect_async L40-L45](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/bin/zeroclaw-acp-bridge.rs#L40-L45), [`lib.rs` route /acp L2442-L2442](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L2442-L2442) |
| browser(web) | gateway | HTTP `/api/*` | [`lib.rs` api routes L855-L876](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L855-L876) |
| browser(web) | gateway | WebSocket `/ws/chat` | [`lib.rs` route /ws/chat L2444-L2444](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L2444-L2444) |
| desktop | daemon(supervisor 경유) | 자식 프로세스 spawn(`service run-desktop-daemon --port` → `daemon -p`) | [`daemon.rs desktop_daemon_command L634-L640`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/daemon.rs#L634-L640) |
| desktop | gateway | HTTP health polling | [`health.rs` health L1-L17](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/health.rs#L1-L17) |
| zerocode | 데몬(runtime의 WSS RPC 리스너) | JSON-RPC over TLS WebSocket | [`client.rs` connect L1840-L1848](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerocode/src/client.rs#L1840-L1848), [`wss.rs run_wss_listener L917-L928`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928) |
| 데몬 | zerorelay | outer TLS+WebSocket 등록(문서 의도) | [`main.rs` doc L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L1-L10) |
| gateway task | runtime Agent | 프로세스 내 함수 호출 | [`ws.rs` turn_streamed_with_steering_state L1815-L1820](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L1815-L1820) |
| channels task | runtime tool loop | 프로세스 내 함수 호출 | [`mod.rs` run_tool_call_loop L9990-L9996](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/orchestrator/mod.rs#L9990-L9996) |
| runtime | provider API | HTTPS(reqwest) | [`openai.rs` BASE_URL L22-L25](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L22-L25), [`openai.rs` post chat/completions L515-L519](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L515-L519) |
| channels | Telegram | HTTPS Bot API | [`telegram.rs` base URL L958-L962](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/telegram.rs#L958-L962) |
| tools | codex/opencode/tmux | 자식 프로세스 | [`opencode_cli.rs` CodingCliCommand::new("opencode") L151-L155](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/src/opencode_cli.rs#L151-L155) |

## 의존 방향과 계층

아래 그래프는 JSON edge 122개 중 count 상위 40개다. 나머지 82개(모두 count 131 이하이며, `zeroclaw-plugins → zeroclaw` 97(전체 45위), `zeroclaw → zeroclaw-channels` 51 등 순환 관련 edge 포함)는 생략했다. 라벨 숫자는 참조 횟수다. `zeroclaw`에서 나가는 edge의 숫자는 루트 패키지 자신의 소스만 센 값이 아니다. 측정 스크립트가 루트 unit(`.`)의 `.rs` 목록을 하위 crate·apps·xtask 디렉터리 제외 없이 만든다([`architecture-deps.mjs` L86](architecture-deps.mjs); 제외 디렉터리는 `target`, `node_modules` 등뿐). 독립 검증의 재측정(이 문서에서 재현하지는 않음)으로 루트 소유 파일 227개만 세면 `zeroclaw → zeroclaw-log` 269, `→ zeroclaw-runtime` 329, `→ zeroclaw-config` 184, `→ zeroclaw-api` 99처럼 훨씬 작다. 따라서 `zeroclaw →` 라벨(12509, 5837, 4698, 1738 등)은 루트 바이너리의 직접 의존 강도로 읽지 않는다.

```mermaid
flowchart TD
  zeroclaw -->|"12509"| zeroclaw_log
  zeroclaw -->|"5837"| zeroclaw_config
  zeroclaw -->|"4698"| zeroclaw_api
  zeroclaw_channels -->|"4462"| zeroclaw_log
  zeroclaw_runtime -->|"3255"| zeroclaw_log
  zeroclaw_runtime -->|"2414"| zeroclaw_config
  zeroclaw_runtime -->|"2036"| zeroclaw_api
  zeroclaw_channels -->|"1963"| zeroclaw_config
  zeroclaw -->|"1738"| zeroclaw_runtime
  zeroclaw_channels -->|"1330"| zeroclaw_api
  zeroclaw_tools -->|"1290"| zeroclaw_log
  zeroclaw_providers -->|"1276"| zeroclaw_log
  zeroclaw -->|"1068"| zeroclaw_providers
  zeroclaw -->|"849"| zeroclaw_spawn
  zeroclaw_channels -->|"791"| zeroclaw_runtime
  zeroclaw_runtime -->|"762"| zeroclaw_providers
  zeroclaw_gateway -->|"601"| zeroclaw_config
  zeroclaw_providers -->|"592"| zeroclaw_api
  zeroclaw_gateway -->|"589"| zeroclaw_log
  zeroclaw_config -->|"553"| zeroclaw_log
  zeroclaw_gateway -->|"548"| zeroclaw_runtime
  zeroclaw -->|"487"| zeroclaw_infra
  zeroclaw -->|"441"| zeroclaw_memory
  zeroclaw_hardware -->|"369"| zeroclaw_log
  zeroclaw_runtime -->|"307"| zeroclaw_memory
  zeroclaw_runtime -->|"296"| zeroclaw_spawn
  zeroclaw_tools -->|"294"| zeroclaw_config
  zeroclaw_memory -->|"273"| zeroclaw_log
  zeroclaw_providers -->|"262"| zeroclaw_config
  zeroclaw_runtime -->|"262"| zeroclaw_infra
  zeroclaw_tools -->|"257"| zeroclaw_api
  zeroclaw -->|"220"| zeroclaw_tools
  zeroclaw_channels -->|"204"| zeroclaw_spawn
  zeroclaw -->|"194"| zeroclaw_plugins
  zeroclaw -->|"180"| zeroclaw_tls
  zeroclaw_channels -->|"163"| zeroclaw_providers
  zeroclaw_providers -->|"162"| zeroclaw_spawn
  zeroclaw_channels -->|"160"| zeroclaw_infra
  zeroclaw_gateway -->|"149"| zeroclaw_api
  zeroclaw_runtime -->|"132"| zeroclaw_tools
```

**계층(각 crate `Cargo.toml`의 `[dependencies]` 선언에서 읽은 것)**: 아래에서 위로 `zeroclaw-api`(내부 crate 의존 없음)와 `zeroclaw-macros`(내부 crate 의존 없음) → `zeroclaw-log`(api에 의존) → `zeroclaw-spawn`(log에 의존)·`zeroclaw-infra`(log, api, spawn에 의존) → `zeroclaw-config`(log, api, macros, infra에 의존) → `zeroclaw-providers`(log, api, spawn, config에 의존) → `zeroclaw-memory`(providers 등에 의존) → `zeroclaw-tools`(memory, providers, infra 등에 의존) → `zeroclaw-runtime` → `zeroclaw-channels`·`zeroclaw-gateway` → 루트 `zeroclaw` 바이너리. 근거: [`zeroclaw-api/Cargo.toml L11-L23`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/Cargo.toml#L11-L23), [`zeroclaw-log/Cargo.toml L12`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-log/Cargo.toml#L12-L12), [`zeroclaw-spawn/Cargo.toml L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-spawn/Cargo.toml#L18-L18), [`zeroclaw-infra/Cargo.toml L12-L14`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-infra/Cargo.toml#L12-L14), [`zeroclaw-config/Cargo.toml L12-L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-config/Cargo.toml#L12-L18), [`zeroclaw-providers/Cargo.toml L12-L15`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/Cargo.toml#L12-L15), [`zeroclaw-memory/Cargo.toml L12-L16`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-memory/Cargo.toml#L12-L16), [`zeroclaw-tools/Cargo.toml L12-L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/Cargo.toml#L12-L18). 따라서 `zeroclaw-log`/`zeroclaw-spawn`이 api 아래라는 이전 서술은 틀렸고, config와 같은 층으로 묶은 providers·memory·tools·infra는 서로 층이 다르다(infra < config < providers < memory < tools). 핵심 확장 trait들이 `zeroclaw-api`에 모여 있다: [`channel.rs` trait Channel L875-L875](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/channel.rs#L875-L875), [`tool.rs` trait Tool L450-L450](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/tool.rs#L450-L450), [`memory_traits.rs` trait Memory L304-L304](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/memory_traits.rs#L304-L304), [`runtime_traits.rs` trait RuntimeAdapter L180-L180](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/runtime_traits.rs#L180-L180), [`observability_traits.rs` trait Observer L342-L342](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/src/observability_traits.rs#L342-L342).

**순환**: JSON은 강연결 성분 하나를 보고한다: `xtask, zeroclaw, zeroclaw-channels, zeroclaw-eval, zeroclaw-gateway, zeroclaw-plugins, zeroclaw-runtime`. 구조적으로 보면 이 순환의 상당 부분은 측정 방식의 산물로 판단한다.
- `zeroclaw-plugins → zeroclaw`(97): plugins 쪽 `zeroclaw::` 참조는 WIT 생성 binding 경로(`bindings::$world::zeroclaw::plugin::...`)다: [`component_logging.rs` impl bindings::...::zeroclaw::plugin L230-L241](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/component_logging.rs#L230-L241). 루트 crate에 대한 Cargo 의존은 아니라고 본다. 이것이 빠지면 순환의 루트 쪽 귀환 경로가 사라진다.
- `zeroclaw → xtask`(14), `xtask → zeroclaw-gateway`(2) 같은 edge도 같은 이름 기반 측정의 영향을 받을 수 있다. Cargo.toml 의존 선언과 하나씩 대조하지는 않았다(미검토).
- Cargo는 crate 간 순환 의존을 허용하지 않으므로, 빌드되는 그래프에 진짜 crate 순환이 있다고 주장하지 않는다. 이 문단은 JSON과 다른 판단이며 근거는 위 binding 경로다.

**경계 강제 메커니즘**:
- Cargo feature: 루트 `[features]`가 `agent-runtime`, `gateway`, 채널별 `channel-*`로 하위 crate를 optional dep으로 켠다. 주석은 "Major subsystems — each forwards to exactly ONE crate"라고 적는다(문서 의도): [`Cargo.toml` [features] L249-L299](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/Cargo.toml#L249-L299). WASM plugin은 `plugins-wasmtime` feature 뒤에 있다: [`lib.rs` cfg(feature) L1-L16](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/lib.rs#L1-L16).
- clippy: `disallowed-macros`/`disallowed-methods`로 직접 `tokio::spawn` 등을 막고 `zeroclaw-spawn::spawn!`을 쓰게 한다. 주석은 기존 위반 약 430건 때문에 일부 항목은 아직 disallowed에 넣지 않았다고 적는다: [`clippy.toml` disallowed-macros / methods L20-L61](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L20-L61), [`lib.rs` spawn! macro L1-L30](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-spawn/src/lib.rs#L1-L30).
- workspace 의존 버전·경로는 `[workspace.dependencies]` 한 곳에서 선언한다: [`Cargo.toml` [workspace] L1-L13](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/Cargo.toml#L1-L13).
- crate 간 import를 막는 규칙(예: runtime이 channels를 import하지 못하게 하는 lint)은 inspected paths에서 확인되지 않음. 계층은 Cargo 의존 선언으로만 강제된다고 본다.

## 데이터 저장소와 외부 서비스

| 저장소/서비스 | 소유 프로세스·crate | 근거 |
|---|---|---|
| Memory SQLite DB | 데몬/CLI 프로세스 안의 `zeroclaw-memory` (startup lock, v3 마이그레이션) | [`sqlite.rs` SqliteMemory open L100-L155](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-memory/src/sqlite.rs#L100-L155) |
| Markdown memory 파일 | `zeroclaw-memory` backend (report.md 참조) | [`markdown.rs` markdown backend L182-L190](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-memory/src/markdown.rs#L182-L190) |
| Control-plane task store(SQLite) | `zeroclaw-runtime::control_plane` | [`task_store_sqlite.rs` SqliteTaskStore open L28-L38](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/control_plane/task_store_sqlite.rs#L28-L38) |
| Delegate output artifact `delegate_results/{task_id}.json` | runtime `DelegateTool`, caller workspace (report.md 참조) | [`delegate.rs` artifact L3189-L3223](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/tools/delegate.rs#L3189-L3223) |
| 웹 정적 파일 | gateway(`embedded-web` feature 빌드의 임베드, 또는 `web_dist_dir`) | [`static_files.rs` static files L20-L36](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/static_files.rs#L20-L36) |
| 모델 provider API | runtime이 `zeroclaw-providers`로 호출 | [`openai.rs` BASE_URL L22-L25](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L22-L25) |
| 채팅 플랫폼 API | channels task | [`telegram.rs` Telegram base URL L958-L962](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/telegram.rs#L958-L962) |
| relay | 별도 `zerorelay` 프로세스 | [`main.rs` doc L1-L10](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L1-L10) |

위 표의 영속 저장소(memory SQLite, markdown memory, control-plane SQLite, delegate artifact)는 데몬(또는 단발 CLI) 프로세스가 연다. Tauri 데스크톱 프로세스는 `tauri_plugin_store`를 따로 등록한다([`lib.rs L199-L200`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L199-L200)). 이 store의 파일 위치와 내용은 열지 않았다. 별도 DB 서버나 queue 서버를 띄우는 경로는 inspected paths에서 확인되지 않음. `report.md`가 정리한 대로 상태는 하나의 durable 레코드가 아니라 Agent in-memory history, memory backend, task store, workspace artifact, process-local cancel 상태, ACP checkpoint로 나뉘어 있다. 이 문서는 그 결론과 충돌하지 않는다.

## 골격 시퀀스

브라우저 사용자가 `/ws/chat`으로 보낸 메시지가 같은 데몬 프로세스 안의 Agent turn을 거쳐 provider와 tool까지 갔다가 돌아오는 경로다.

```mermaid
sequenceDiagram
  participant U as "Browser zeroclaw-web"
  participant G as "gateway ws.rs handle_ws_chat"
  participant A as "runtime Agent turn_streamed"
  participant P as "provider HTTPS API"
  participant T as "tool or child process"
  U->>G: "WS /ws/chat message"
  G->>A: "turn_streamed_with_steering_state"
  A->>P: "POST provider endpoint (예: openai.rs는 base_url/chat/completions)"
  P-->>A: "tool call or text"
  A->>T: "execute tool (may spawn CLI)"
  T-->>A: "tool result"
  A->>P: "next round with result"
  P-->>A: "final text"
  A-->>G: "streamed events"
  G-->>U: "WS frames"
```

참여자 근거: U [`lib.rs` /ws/chat route L2444-L2444](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L2444-L2444); G [`ws.rs` handle_ws_chat L126-L130](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L126-L130); A [`ws.rs` Agent::turn_streamed doc L1686-L1690](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L1686-L1690), [`ws.rs` call L1815-L1820](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L1815-L1820); P [`openai.rs` post L515-L519](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L515-L519); T [`codex_cli.rs` codex CLI L170-L175](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/src/codex_cli.rs#L170-L175). 채널 경로는 G 대신 `process_channel_message` → `run_tool_call_loop`를 탄다: [`mod.rs` process_channel_message L7888-L7892](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/orchestrator/mod.rs#L7888-L7892).

## 구조적 특징과 트레이드오프

1. **agent executor는 데몬 프로세스 안의 라이브러리다.** gateway와 channels가 runtime을 함수로 직접 부르고([`ws.rs` gateway → Agent L1815-L1820](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L1815-L1820), [`mod.rs` channels → tool loop L9990-L9996](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/orchestrator/mod.rs#L9990-L9996)), daemon이 이들을 같은 프로세스 task로 감독한다([`mod.rs` supervisors L839-L912](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L839-L912)). 프로세스 경계가 없어 호출이 단순한 대신, 한 컴포넌트 장애의 격리는 task supervisor 수준에 머문다(구조 관찰, 런타임 검증 아님).
2. **진입 경로가 둘로 갈린다.** 웹/ACP는 `Agent::turn_streamed*`, 채널은 orchestrator의 `run_tool_call_loop`를 직접 탄다. 같은 turn 의미가 두 호출 지점에서 유지돼야 한다. 주석은 두 진입점에 공통 guard를 언급한다: [`mod.rs` run / turn_streamed note L9960-L9966](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-channels/src/orchestrator/mod.rs#L9960-L9966).
3. **`zeroclaw-runtime`이 무게중심이다.** 396,626 LOC / 313 files(tests와 `#[cfg(test)]` 코드 포함)로 가장 큰 crate이고, doc이 "orchestration, security, observability, cron, SOP, skills, hardware, and more"라고 적는다: [`lib.rs` crate doc L6-L6](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/lib.rs#L6-L6). 크레이트 분할은 되어 있지만 런타임 응집도는 낮은 편으로 읽힌다(규모만 근거로 함).
4. **확장 seam은 trait + feature + WASM이다.** `zeroclaw-api`의 trait들(Channel/Tool/Memory/Observer/RuntimeAdapter), 루트 Cargo feature로 고르는 채널 세트([`Cargo.toml` channel bundles L274-L293](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/Cargo.toml#L274-L293)), wasmtime plugin([`lib.rs` plugin doc L1-L4](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/lib.rs#L1-L4)). 컴파일 타임 확장과 런타임 확장이 함께 있다.
5. **상태가 분산돼 있다.** memory SQLite, control-plane SQLite, workspace artifact는 소스에서 각자 다른 저장 위치와 owner 코드를 확인했다. process-local cancel map과 ACP checkpoint는 구현 경로를 추적하지 않았고, `zeroclaw-infra`에 `acp_session_store` 모듈이 있는 것만 확인했다: [`infra lib.rs L4`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-infra/src/lib.rs#L4-L4). 전체를 하나로 묶는 트랜잭션 경계는 inspected paths에서 확인되지 않음.
6. **클라이언트는 두 표면에 나뉘어 붙는다.** web, acp-bridge, desktop은 gateway의 HTTP/WS(`/api/*`, `/ws/chat`, `/acp`, health)에 붙고, zerocode는 직접 접속이든 relay 경유든 runtime의 별도 WSS RPC 리스너(`rpc/wss.rs`, daemon의 `wss` supervisor)에 붙는다([`wss.rs run_wss_listener L917-L928`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928), [`mod.rs wss supervisor L1170-L1191`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L1170-L1191), [`relay.rs doc L1-L10`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1-L10)). 프로토콜은 HTTP, WS chat, ACP over WS, JSON-RPC over mTLS WS로 여러 개다.
7. **비동기 task 생성 경계를 lint로 강제한다.** `tokio::spawn`은 clippy `disallowed-methods`로 workspace 전체에서 금지되고, 예외는 `zeroclaw-spawn` 매크로 자체와 `apps/zerocode`이며 둘 다 로컬 `#![allow(clippy::disallowed_methods)]`를 단다([`clippy.toml L46-L56`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L46-L56)). "~430건" 미전환 위반 주석은 `tokio::spawn`이 아니라 `std::println`/`eprintln`에 관한 것이다([`clippy.toml L57-L61`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L57-L61)). 로컬 allow를 단 파일에는 맨 `tokio::spawn(` 호출이 남아 있다(예: [`relay.rs L1648 allow`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1648-L1648)와 [`relay.rs L1757 tokio::spawn`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1757-L1757)가 같은 파일에 있고, `apps/zerorelay/src/lib.rs`는 L32에 crate 단위 allow가 있다). 이 소스 읽기만으로는 allow 범위를 벗어난 직접 호출이 없다고 말할 수 없다.
8. **데스크톱은 데몬을 감싸는 얇은 shell이다.** 자체 agent 실행 경로 없이 데몬을 재사용하거나 띄우고 gateway에 붙는다([`lib.rs` ensure_daemon L31-L50](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L31-L50)). 2,432 LOC 규모와도 맞는다.

## 미검토 범위

- 빌드·실행·테스트를 하지 않았다. 모든 런타임 동작은 소스 경로 기반 추정이며, 인용한 테스트는 읽기만 했다.
- JSON edge가 Cargo.toml 의존 선언과 일치하는지 crate별로 대조하지 않았다. `zeroclaw-plugins → zeroclaw` 외 순환 edge(`zeroclaw → xtask`, `xtask → zeroclaw-gateway`, `zeroclaw-eval` 관련)의 실제 의미는 미검토다.
- 루트 `zeroclaw` unit의 LOC가 하위 crate를 포함해 셌는지 측정 스크립트(`architecture-deps.mjs`)를 읽어 확인하지 않았다.
- 개별 채널(MQTT, AMQP, WhatsApp, voice 등)의 transport, relay의 enrollment/frontdoor 경로, zerocode의 RPC 메서드 목록, Tauri capability 설정, `/ws/nodes`·A2A·canvas·SOP WS 경로는 열지 않았다.
- docker sandbox가 실제로 어떤 tool 호출에서 쓰이는지, coding CLI runner의 격리 수준은 확인하지 않았다.
- `.github/workflows`의 CI 검사(clippy/deny 실행 여부)는 파일 목록만 보고 내용을 읽지 않았다.

## 독립 검증 반영

독립 검증 문서 [`architecture-verification.md`](architecture-verification.md)의 **반박** 6건, **한정** 11건, **미해결** 1건을 같은 SHA의 checkout에서 직접 다시 확인했다. 17건 모두 검증자의 판정이 소스와 맞아 본문을 고쳤다(수정 또는 한정). 검증자가 틀렸다고 본 항목은 없다(유지+근거 0건). 검증자가 확인으로 판정한 행은 이 절에서 다루지 않았고 본문도 바꾸지 않았다. 검증자가 따로 권고한 링크 교정 R-15(S04, D18, X04)는 판정이 "확인"이라 이번 범위에 넣지 않았다.

| 주장 | 판정 | 조치 | 근거 링크 |
|---|---|---|---|
| C01 fill-translations 책임 "번역(Fluent) 누락 채움" | 한정 | 수정: `.po` 항목(빈/fuzzy)을 model_provider로 채움으로 교체 | [`main.rs about L9-L10`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/tools/fill-translations/src/main.rs#L9-L10) |
| C29 zerorelay "blind forwarder" | 한정 | 수정: 기본 blind, `--frontdoor` 브라우저 enrollment는 relay-terminated라 relay가 pairing code·cert를 본다고 한정 | [`main.rs module doc L1-L12`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/zerorelay/src/main.rs#L1-L12) |
| T05 desktop → daemon 직접 자식이 `zeroclaw daemon` | 한정 | 수정: 직접 자식은 `service run-desktop-daemon --port 42617`, 이 supervisor가 `daemon -p`를 띄운다고 교체(Tauri bullet, transport 표). 인용 daemon.rs L195-L200은 교체 | [`daemon.rs L634-L640`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/daemon.rs#L634-L640), [`service/mod.rs L1374-L1385`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/service/mod.rs#L1374-L1385) |
| X13 mermaid `Desktop --> Daemon` 라벨 "spawn zeroclaw daemon" | 한정 | 수정: 라벨을 "spawn: service run-desktop-daemon, then daemon -p"로 교체 | [`daemon.rs L684-L691 (테스트 단언, 읽기만 함)`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/daemon.rs#L684-L691) |
| X11 mermaid `Zerocode --> Gateway` | 반박 | 수정: runtime의 WSS RPC 리스너 노드(`Wss`)를 Daemon subgraph에 추가하고 화살표 목적지를 바꿈. transport 표·zerocode bullet에 근거 추가 | [`wss.rs L917-L928`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928), [`daemon/mod.rs L1170-L1191`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L1170-L1191) |
| X12 mermaid `Relay --> Gateway` | 반박 | 수정: `RelayBridge`(daemon 쪽, outbound로 relay에 연결)와 `RelayBridge → Wss`(loopback WSS) 두 edge로 교체 | [`relay.rs L1-L10`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1-L10), [`daemon/mod.rs L1193-L1206`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/daemon/mod.rs#L1193-L1206) |
| D02 "나머지 82개는 모두 count 97 이하" | 반박 | 수정: 131 이하로 바꾸고 `zeroclaw-plugins → zeroclaw` 97이 전체 45위임을 명시. JSON 정렬에서 41번째가 131, 40번째가 132임을 직접 확인 | [`architecture-deps.json`](architecture-deps.json) |
| D03 `zeroclaw →` edge 수치를 루트 바이너리 의존 강도로 읽음 | 한정 | 한정: 스크립트가 루트 unit의 `.rs`를 하위 crate 제외 없이 센다는 설명과 읽기 지침을 라벨 문장 뒤에 추가(제외 디렉터리 집합에 `crates` 등이 없음을 `architecture-deps.mjs`에서 직접 확인). 227 files 기준 수치는 검증자의 재측정이며 여기서 재현하지 않았다고 명시 | [`architecture-deps.mjs` L12-L22, L86](architecture-deps.mjs), [`architecture-deps.json`](architecture-deps.json) |
| D05 계층 "log/macros/spawn → api" | 반박 | 수정: api·macros는 내부 의존 없음, log→api, spawn→log로 바로잡고 계층 문단 전체를 Cargo 선언 기준으로 다시 씀 | [`zeroclaw-log/Cargo.toml L12`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-log/Cargo.toml#L12-L12), [`zeroclaw-spawn/Cargo.toml L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-spawn/Cargo.toml#L18-L18), [`zeroclaw-api/Cargo.toml L11-L23`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-api/Cargo.toml#L11-L23) |
| D06 config를 providers·memory·tools·infra와 같은 층으로 묶음 | 한정 | 수정: infra < config < providers < memory < tools 순서를 계층 문단에 반영 | [`zeroclaw-config/Cargo.toml L12-L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-config/Cargo.toml#L12-L18), [`zeroclaw-memory/Cargo.toml L12-L16`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-memory/Cargo.toml#L12-L16), [`zeroclaw-tools/Cargo.toml L12-L18`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-tools/Cargo.toml#L12-L18) |
| S05 웹 정적 파일은 임베드 또는 `web_dist_dir` | 한정 | 한정: 임베드는 `embedded-web` feature 빌드에서만 컴파일됨을 bullet과 저장소 표에 반영. 기본 활성 여부는 열지 않음 | [`static_files.rs L19-L36`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/static_files.rs#L19-L36) |
| S09 "모든 영속 저장소는 데몬(또는 단발 CLI) 프로세스 하나가 연다" | 한정 | 한정: 표의 저장소로 범위를 좁히고 Tauri의 `tauri_plugin_store` 등록(내용 미확인)을 추가 | [`tauri lib.rs L199-L200`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/apps/tauri/src/lib.rs#L199-L200) |
| Q02 시퀀스 `POST chat/completions` | 한정 | 한정: provider별 endpoint가 다르다는 라벨로 교체(openai.rs는 `/chat/completions`와 별도 `RESPONSES_URL`이 모두 있음) | [`openai.rs L22-L25`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L22-L25), [`openai.rs L515-L519`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-providers/src/openai.rs#L515-L519) |
| O3 runtime LOC와 crate doc 인용 | 한정 | 한정: LOC에 tests·`#[cfg(test)]` 코드가 포함된다고 명시하고 crate doc 링크를 L1-L3에서 L6으로 정정(L1-L5는 `#![allow]`) | [`runtime lib.rs L1-L8`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/lib.rs#L1-L8) |
| O5 상태 분산 5종이 각자 다른 owner를 가짐 | 한정 | 한정: memory SQLite·control-plane SQLite·workspace artifact만 소스로 확인된 것으로 쓰고 cancel map·ACP checkpoint는 미추적(모듈 존재만 확인)으로 바꿈. report.md 일치 문구 삭제 | [`infra lib.rs L1-L8`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-infra/src/lib.rs#L1-L8) |
| O6 "클라이언트는 모두 gateway 한 표면에 붙는다" | 반박 | 수정: web·acp-bridge·desktop은 gateway, zerocode(직접/relay 경유)는 runtime WSS RPC 리스너로 나눠 서술. gateway 라우트 L2438-L2450에서 zerocode용 RPC 라우트는 확인되지 않았으나 gateway 라우트 전수는 열지 않았다 | [`wss.rs L917-L928`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928), [`gateway lib.rs L2438-L2450`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/lib.rs#L2438-L2450), [`relay.rs L1-L10`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1-L10) |
| O7 "~430건 미전환 위반"을 `tokio::spawn`의 부분 강제 근거로 인용 | 반박 | 수정: `tokio::spawn`은 workspace 전체 금지(예외 두 곳은 로컬 allow), ~430건은 println/eprintln 주석임을 바로잡음. 헤딩의 "강제하려 한다"도 "강제한다"로 교체 | [`clippy.toml L46-L56`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L46-L56), [`clippy.toml L57-L61`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L57-L61), [`relay.rs L1757`](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/relay.rs#L1757-L1757) |
| S10 "이 문서는 report.md의 상태 분산 결론과 충돌하지 않는다" | 미해결 | 미해결(열림): 본문은 그대로 두었다. 검증자는 report.md를 입력으로 읽지 않았고, 이 반영 작업에서도 report.md는 범위 밖이라 판정하지 않았다 | [`architecture-verification.md`](architecture-verification.md) 미해결 U2 |

미해결로 남기는 것: S10 외에 검증자의 U1-U9(docker launcher 사용처, cancel map·ACP checkpoint 구현, desktop supervisor 수명, zerocode RPC 메서드 범위, OpenAI 외 provider endpoint, `embedded-web` 기본 활성 여부, CI 실행 여부, 122 edge 전수 대조)는 이 문서가 여전히 열어 둔 범위이며 위 조치 문구에서 해당 부분을 "미확인"으로 적었다. D03의 227 files 기준 수치는 검증자의 재측정을 인용했고 이 반영 작업에서 재실행하지 않았다.
