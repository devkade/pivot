# 계획: supervisor-bot 3개 서비스 아키텍처 조사와 7개 시스템 통합 비교

Historical research plan. See [the comparison](comparison-v2.md) for the results.

## 대상과 고정 커밋

The table identifies the three source checkouts by repository and pinned commit. Cite source using immutable GitHub blob links.

| 서비스 | 원격 | 고정 SHA | tracked files | 한 줄 성격 |
|---|---|---|---|---|
| OpenBot | nightly-labs/openbot | `5a3d08067ccda426ca16b05830ba5030f1555110` | 6,408 | Electron 데스크톱 앱. Codex, Claude, Grok와 ACP agent(OpenCode, Gemini, Cursor, Cline)마다 workspace와 FIFO queue를 따로 둔다. channel chat에서 task owner를 정하고 위임한다. Slack, Discord, Telegram app과 Cloudflare auth API가 붙어 있다. |
| OpenMausBot | milind-soni/OpenMausBot | `7e28ea4174e1bd8e23175293862f011c469eb453` | 5,522 | chat app 형태의 bot 팀이다. Claude/Codex를 로컬에서 실행하고, `server/`, `companion/`, `electron/`, cloud computer, enterprise, evals로 나뉜다. |
| Rakazo | elie222/rakazo | `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08` | 3,554 | web, desktop, mobile과 api, worker로 구성된다. 모델 자격증명은 Pi를 통해 받는다. peer bot과 subagent에 위임하고 sandbox adapter를 쓰며 `supervisor`가 있다. |

기존 4개(TypeClaw, ZeroClaw, Hermes Agent, OpenClaw)의 고정 SHA와 결과물은 바꾸지 않는다.

## 방법: 기존 조사와 같은 틀

`agent-systems/README.md`의 규칙을 그대로 따른다.

- 고정 SHA의 source, docs, tests, schema만 읽는다. 테스트는 읽기만 하고 실행하지 않는다. 설치, 실행, 서비스 기동, 자격증명 접근은 하지 않는다. 외부 웹 자료도 보지 않는다.
- 주요 주장마다 `blob/<sha>/<path>#Lx-Ly` 인용을 붙인다. 문서에 적힌 의도, 소스에서 실제로 닿는 경로, 테스트 assertion이 증명하는 범위를 구분해서 쓴다.
- 부정 진술은 "inspected paths에서 확인되지 않음"까지만 쓴다. RAM, 성능, 보안을 보장한다는 주장은 하지 않는다.
- 산출물은 저장소마다 `slice-1..6.md`, `architecture.md`, `architecture-deps.json`, `report.md`, `verification.md`이고, 끝으로 통합 비교 문서를 만든다.

### Slice 축

comparison.md의 매트릭스 축에 맞춘다. 그래야 7개 시스템을 같은 칸에 놓고 비교할 수 있다.

1. runtime, lifecycle, concurrency: 진입점, 장기 실행 process, 실행 단위, 동시성, 종료
2. state ownership, persistence: transcript, queue, task row, workspace, DB가 누구 소유인지
3. recovery, restart: crash 이후 무엇이 복구되는지. 재실행, 재전달, 정산을 구분한다
4. supervision, delegation, acceptance: lead/owner, 위임, subagent, 완료와 수용의 차이, rework. 세 서비스 이름에 supervisor가 있으므로 이 slice가 핵심이다
5. plugins, integrations, executors: 이질적 agent CLI/ACP, MCP, 채널 adapter, sandbox provider
6. profiles, isolation, observability, resources: agent별 workspace와 자격증명, 격리 주장, 관측과 자원

### 아키텍처 구조 분석 (`architecture.md`)

위 6개 축은 동작을 본다. 구조는 따로 분석한다. 기존 4개 report에는 흐름 중심의 짧은 텍스트 구조도만 있고, 패키지 구성이나 프로세스 배치는 없다. 구조 분석은 다섯 가지를 다룬다.

1. **컴포넌트 지도**: workspace의 app, package, crate마다 책임 한 줄, 진입점, 대략적인 규모(파일 수와 LOC)를 적은 표.
2. **프로세스와 배포 토폴로지**: 실제로 뜨는 process와 그 위치. Electron main/renderer/preload, backend, server, worker, Cloudflare Worker, mobile, sandbox/container, agent CLI child process가 대상이다. 이들 사이의 통신(IPC, HTTP, WebSocket, stdio/ACP, queue)도 적는다.
3. **의존 방향과 계층**: workspace 패키지 사이의 import 그래프. contracts/core로 향하는 방향을 지키는지, 순환이 있는지, 경계를 강제하는 장치가 있는지(lint rule, knip, tsconfig references)를 본다.
4. **데이터 저장소와 외부 서비스 배치**: 어느 process가 어떤 DB, 파일, 외부 API를 소유하는지.
5. **골격 시퀀스 하나**: 사용자 메시지가 process 경계를 넘어 agent 실행기에 갔다가 돌아오는 경로.

그림은 mermaid로 그린다. 컴포넌트도, 배포도, sequence 하나다. 노드와 엣지마다 근거 인용을 표에 붙인다. import 그래프는 사람이 읽고 추정하지 않는다. 스크립트로 측정해 `architecture-deps.json`(패키지 간 import 건수 행렬과 측정 명령)에 남기고, `architecture.md`가 이 파일을 인용한다.

## Research sequence

Verify each checkout’s HEAD against its pinned commit. For each repository, run six independent evidence slices and measure the dependency graph. Use the graph to write the architecture analysis, combine it with the slices in the report, then have an independent reviewer check both. For the four repositories that already have reports, measure and review the architecture at the same revision without changing the original reports.

Compare the seven reports after independent review. Check at least twenty citations against pinned source and carry forward contradictions or qualifications. Record implications for the target design separately from adoption decisions.

### 검증 기준 (run이 끝났다고 하려면)

- 저장소 3개 각각에 `slice-1..6.md`, `architecture.md`, `architecture-deps.json`, `report.md`, `verification.md`가 있다. 기존 4개를 포함하면 그쪽에도 architecture 3종이 있다.
- Run the command template in `architecture-deps.json` from the report directory with the pinned checkout as input; the dependency graph should match.
- mermaid 블록이 모두 파싱된다. `mmdc` 또는 같은 역할의 도구로 렌더링해 확인한다.
- 모든 blob 링크의 SHA가 위 표의 고정 SHA와 같다. grep으로 확인한다.
- 링크 표본의 경로와 줄 범위가 로컬 checkout에 실제로 있다. 직접 스크립트로 검사한다.
- verify 노드가 남긴 "반박"이 report와 comparison-v2에서 고쳐졌거나 한정어로 표시됐다.
- 기존 4개 시스템의 파일과 `comparison.md`는 바뀌지 않는다(`git diff --stat`).
