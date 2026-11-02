# 계획: supervisor-bot 3개 서비스 아키텍처 조사와 7개 시스템 통합 비교

상태: 초안. 실행 전에 사용자 승인이 필요하다. 실행 방식은 mass-ulw다. phase마다 workflow run을 하나씩 쓴다.

## 대상과 고정 커밋

`~/src/lab/supervisor-lab`이라는 경로는 없다. 같은 위치에 있는 `~/src/lab/supervisor-bot`을 대상으로 잡았다. 세 저장소 모두 working tree가 clean하고 HEAD가 origin에 push되어 있다. 그래서 기존 조사와 똑같이 GitHub blob 링크를 고정 SHA로 인용할 수 있다.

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

## 실행 그래프

### Run 1: `supervisor-bot-harvest` (노드 42개, 한 run. 새 3개 30개와 기존 4개 구조 분석 12개)

저장소 3개마다 체인을 하나씩 둔다. 체인은 서로 독립이라 빠른 저장소가 먼저 검증까지 진행된다.

```
slice-<repo>-1..6  (6개 병렬) ----------------------\
deps-<repo>  ->  arch-<repo> -------------------------+->  report-<repo>  ->  verify-<repo>
```

| 노드 | 수 | category | 이유 |
|---|---|---|---|
| `slice-<repo>-<n>` | 18 | `unspecified-low` | 축 하나와 저장소 하나를 맡는다. 호출 경로를 추적하고 문서, 소스, 테스트를 구분해야 해서 템플릿 작업이 아니다. 대신 범위가 좁다. |
| `deps-<repo>` | 3 | `quick` | workspace 패키지 사이의 import를 스크립트로 세어 `architecture-deps.json`에 남긴다. 기계적인 측정이다. |
| `arch-<repo>` | 3 | `unspecified-high` | deps 결과와 manifest, 진입점, 배포 설정(docker, electron-builder, wrangler, compose)을 읽고 `architecture.md`를 쓴다. 저장소 전체를 한 눈에 두어야 하는 판단이라 쪼갤 수 없다. |
| `report-<repo>` | 3 | `unspecified-high` | slice 6개와 architecture.md를 합치면서 주요 주장을 source에서 다시 확인한다. 여러 하위 시스템에 걸친 통합 판단이다. |
| `verify-<repo>` | 3 | `unspecified-low` | 독립 검증자다. report와 architecture.md를 함께 검증하고, deps 명령을 다시 실행해 같은 숫자가 나오는지 확인한다. 각 주장을 확인, 반박, 한정, 미해결로 판정한다. 보고서를 쓴 노드와 다른 노드가 맡는다. |

- 쓰기 범위는 `.re0/research/agent-systems/<repo>/` 아래 노드별 파일 하나다. 노드끼리 쓰기 범위가 겹치지 않는다. 대상 저장소는 읽기만 한다.
#### 기존 4개 시스템의 구조 분석

7개를 같은 구조 축으로 비교하려면 기존 4개에도 `architecture.md`가 필요하다. 당시 쓴 clone(`/tmp/ragna-github-research`)은 지금 없다. 그래서 run을 시작하기 전에 lead가 기존 고정 SHA로 다시 clone하고 HEAD가 SHA와 같은지 확인한다. 그다음 저장소마다 `deps -> arch -> verify-arch` 체인 3개 노드를 더해 12개가 늘어난다. 기존 파일은 고치지 않는다. 각 저장소 폴더에 `architecture.md`, `architecture-deps.json`, `architecture-verification.md`만 새로 추가한다.

- 각 노드는 시작할 때 `git -C <repo> rev-parse HEAD`가 고정 SHA와 같은지 확인한다. 다르면 FAIL로 끝낸다.
- 핸드오프는 파일로 한다. report 노드는 slice 파일이 하나라도 없으면 FAIL이다.

### Run 2: `supervisor-bot-compare` (노드 4개, Run 1 검증을 통과한 뒤)

```
compare-7  ->  verify-compare  ->  readme-update
           ->  ragna-delta  ----^
```

| 노드 | category | 산출물 |
|---|---|---|
| `compare-7` | `ultrabrain` | `comparison-v2.md`. 기존 comparison.md와 report, verification, architecture 7세트를 읽고 어휘 지도, 매트릭스, 시나리오 4개, 부정 사례 corpus, Ragna 관점 표를 7개 시스템으로 다시 쓴다. 여기에 **구조 비교** 섹션을 더한다. 토폴로지 유형(데스크톱 앱 / gateway daemon / web+worker SaaS / Rust runtime), agent 실행기가 어느 process에 사는지, 계층과 경계를 강제하는 장치, 상태가 한 곳에 모이는지 흩어져 있는지를 비교한다. 그래프에서 가장 어려운 판단이라 ultrabrain을 하나만 둔다. |
| `ragna-delta` | `unspecified-high` | `supervisor-bot/ragna-delta.md`. 새 3개 서비스가 Ragna M1, M2, 잠정 M3의 미결 질문 5개에 주는 새 증거와 반례를 정리한다. 특히 lead-lane, criteria, rework, independent gateway. 채택 계획은 쓰지 않는다. |
| `verify-compare` | `unspecified-low` | 무작위로 고른 인용 20개 이상을 고정 SHA source와 대조하고, verification.md의 반박과 한정이 비교 문서에 반영됐는지 확인한다. |
| `readme-update` | `quick` | `agent-systems/README.md`의 저장소 표와 읽는 순서에 3개 서비스와 comparison-v2를 추가한다. |

### 검증 기준 (run이 끝났다고 하려면)

- 저장소 3개 각각에 `slice-1..6.md`, `architecture.md`, `architecture-deps.json`, `report.md`, `verification.md`가 있다. 기존 4개를 포함하면 그쪽에도 architecture 3종이 있다.
- `architecture-deps.json`에 적힌 명령을 다시 실행하면 같은 행렬이 나온다.
- mermaid 블록이 모두 파싱된다. `mmdc` 또는 같은 역할의 도구로 렌더링해 확인한다.
- 모든 blob 링크의 SHA가 위 표의 고정 SHA와 같다. grep으로 확인한다.
- 링크 표본의 경로와 줄 범위가 로컬 checkout에 실제로 있다. 직접 스크립트로 검사한다.
- verify 노드가 남긴 "반박"이 report와 comparison-v2에서 고쳐졌거나 한정어로 표시됐다.
- 기존 4개 시스템의 파일과 `comparison.md`는 바뀌지 않는다(`git diff --stat`).

## 결정

1. 대상: `~/src/lab/supervisor-bot`의 3개 저장소 (확정).
2. 통합 비교: 새 파일 `comparison-v2.md`. 기존 `comparison.md`는 그대로 둔다 (확정).
3. 아키텍처 구조 분석은 7개 시스템 모두에 한다 (확정). 기존 4개는 고정 SHA로 다시 clone하고 새 파일만 추가한다. Run 1은 노드 42개다.
4. 실행: 보류. 지금은 계획만 세운다. 실행하려면 따로 승인을 받아야 한다.
