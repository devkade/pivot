# OpenMausBot 아키텍처 조사 종합

## 커밋과 조사 범위

- 공식 저장소: [`milind-soni/OpenMausBot`](https://github.com/milind-soni/OpenMausBot)
- 고정 커밋: `7e28ea4174e1bd8e23175293862f011c469eb453`. 로컬 checkout `/Users/devkade/src/lab/supervisor-bot/openmausbot`의 HEAD가 이 SHA와 일치함을 `git rev-parse HEAD`로 확인했다. Checkout은 수정하지 않았다.
- 입력: `slice-1.md`부터 `slice-6.md`, `architecture.md`. 이 문서들은 주장으로만 다뤘고, 아래에 남긴 주요 주장은 고정 SHA의 로컬 파일에서 줄 범위를 다시 읽고 인용했다. 다시 읽지 못한 주장은 빼거나 한계를 붙였다.
- 테스트는 읽기만 했고 실행하지 않았다. 빌드, 설치, 스크립트, 서버 실행도 하지 않았다. RAM, 성능, 보안 보장은 구조나 문서에서 끌어내지 않는다.

## 아키텍처 개요

```text
Electron main ──utilityProcess.fork──> server (server/index.ts, 127.0.0.1)
renderer (src/) ──HTTP api() + SSE /api/events──> server
phone/LAN ──> companion proxy ──> server :8799
server
  ├─ handleRequest → startOrQueueDirectMessage → admit → startTurn | queueSteeredMessage
  ├─ startTurn → instance.adapter.sendTurn → driver (ACP/Codex/Pi/...) → agent CLI 자식 프로세스
  ├─ coordinate_bots → RuntimeCoordinator.enqueue → runtime.enqueue (runtime.db assignment tree)
  └─ 자식 settle → RuntimeCoordinator.run(resume) → composeResume/composeReport → 부모 턴
상태: DATA_DIR/{bots.json, groups.json, messages.db, runtime.db, decisions/*.ndjson}
```

컴포넌트, 프로세스 토폴로지, import 그래프는 [./architecture.md](./architecture.md)에 있다. 여기서는 반복하지 않는다. 핵심 진입점만 짚으면, 서버는 [`server.listen(PORT, "127.0.0.1")`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018-L16020)에서 listen하고, Electron은 [`utilityProcess.fork`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1195-L1214)로 서버를 띄우며 `OMB_PORT`, `OMB_USER_DATA`를 env로 넘긴다.

## 용어 구분

| 용어 | 이 저장소에서의 의미 | 혼동하면 안 되는 것 |
|---|---|---|
| gateway | 이 저장소는 이 이름을 쓰지 않는다. 가장 가까운 것은 로컬 HTTP 서버("harness", `server/index.ts`)와 원격용 companion 프록시 | OpenClaw식 gateway 프로세스와 1:1 대응이 아님 |
| agent / bot | 사용자에게 보이는 단위는 bot(`BotRecord`, `bots.json`). 실제 모델 루프는 driver가 spawn한 엔진 CLI가 돈다 | bot이 프로세스는 아님. 한 엔진 프로세스를 여러 세션이 공유할 수 있음 |
| profile | 명시적 profile 개념은 inspected paths에서 확인되지 않음. 데이터 루트는 `OMB_DATA_DIR` 또는 `~/.openmausbot` 하나 | 자원·자격 격리 단위가 아님 |
| session | driver 쪽 엔진 세션(ACP `session/prompt`, provider resume cursor) | 대화 스레드 자체와 다름 |
| thread / task | 대화 스레드. bot마다 `tasks`(스레드별 상태, 승인 레벨)를 가짐 | runtime의 assignment와 다름 |
| assignment | `runtime.db`의 작업 기록. root/parent/depth 트리, status lifecycle | 스레드나 턴과 같지 않음 |
| lane | 문서는 "one wake lane"을 말한다([runtime-contract.md §intro](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L3-L5)). 코드의 별도 lane 객체는 inspected paths에서 확인되지 않음 | 동시성 큐 이름이 아님 |
| subagent / teammate | `coordinate_bots`로 다른 bot에게 위임한 child assignment | 별도 서버 인스턴스가 아님 |
| supervisor | Chief of Staff bot이 위임과 검토를 맡는 역할. 코드 게이트가 아니라 프롬프트와 envelope 문구로 표현됨 | 별도 감독 프로세스는 inspected paths에서 확인되지 않음 |

## 상태/자원 소유권

- 데이터 루트: [`DATA_DIR`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/config.ts#L747-L747).
- bot/group 레지스트리: 프로세스 메모리 배열이 원본이고 `saveBots`가 `busy`/`activity`를 뺀 전체 파일을 0o600 원자적 쓰기로 다시 쓴다([`Store.saveBots`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714)). 로드 때는 `busy=false`, `activity="idle"`로 되돌린다([`Store` 생성자](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L351-L354)).
- 대화 메시지: `messages.db`, 0o600, WAL([`open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/message-db.ts#L27-L37)).
- 작업 기록: `runtime.db`의 `assignments`, `assignment_events`, `inbox`([`SCHEMA`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L109-L141)). 문서는 상태 변경마다 행과 이벤트를 한 트랜잭션에 쓴다고 적는다([runtime-contract §1 Storage](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L25-L25), 문서상 의도). `store.update`의 트랜잭션 구현은 읽지 않았다.
- 턴 점유: muse-code driver의 `sendTurn`은 같은 스레드에 미완료 active turn이 있으면 거부한다([`sendTurn`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/muse-code.ts#L661-L669)). 다른 driver는 이 검증에서 읽지 않았다.
- 결정 기록: `appendDecision`이 redact 후 디렉터리별 Promise 큐에 넣고 쓰기 실패를 삼킨다([`appendDecision`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135)).
- `bots.json`과 `messages.db`, `runtime.db`를 한 트랜잭션으로 묶는 경로는 inspected paths에서 확인되지 않음.

## 실제 흐름: inbound → agent/task → reply

**시나리오 1: 사람이 bot에게 직접 메시지.** `handleRequest`([`handleRequest`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L12939-L12939)) → `startOrQueueDirectMessage`가 `admit("direct", …)`로 capacity, thread busy, room turn, coordination 대기를 보고 queue 또는 시작을 정한다([`startOrQueueDirectMessage`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7380-L7402)) → `startTurn`([`startTurn`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7735-L7737)) → `instance.adapter.sendTurn`([`adapter.sendTurn` 호출](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L10579-L10579)) → 엔진 CLI. 결과는 SSE `/api/events`로 클라이언트에 간다([`/api/events`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L15254-L15260)). 렌더러가 POST하는 정확한 route 줄과 `startTurn` 안의 메시지 저장 지점은 읽지 않았다.

**시나리오 2: 위임(delegation).** Chief 프롬프트가 `coordinate_bots`를 쓰라고 안내한다([`delegation` 문구](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chief-of-staff.ts#L54-L55), 도구 정의 [`coordinate_bots`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/agents-catalog.ts#L218-L222)). `RuntimeCoordinator.enqueue`는 부모가 `running`인지, 같은 화자인지, 조상에게 되돌리는지 검사하고, 같은 대상·brief·mode 형제가 있으면 기존 행을 돌려주며, 완료된 형제에게 `rework` 없이 다시 맡기면 `ALREADY_COMPLETED`로 거부한 뒤 `runtime.enqueue`를 부른다([`RuntimeCoordinator.enqueue`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215)). 승인 레벨은 `levelOf`/`handedDown`이 Chief 대화 레벨을 내려받아 정한다([`handedDown`, `levelOf`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/host/delegated-level.ts#L42-L85)). `coordinate_bots` 핸들러 본문에서 enqueue까지의 hop은 읽지 않았다.

**시나리오 3: 결과 복귀.** 자식이 settle되면 부모의 resume 턴에서 `run`이 `composeResume`과 각 자식의 `composeReport`로 본문을 만들고 `host.run`을 호출한다. 결과는 stopped, cap(continue), cards(needs_input), 실패, 질문, 완료 순으로 분류된다([`RuntimeCoordinator.run`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)). 이 함수 안에는 부모가 받은 자식 보고를 검토하는 게이트가 없다. `host.run`([L489-L490](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L489-L490))의 구현과 호출자는 이 검증에서 확인하지 않았다. 루틴은 대기 위임이 있으면 완료 대신 대기로 둔다([routine `turn.completed`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/routines.ts#L1280-L1284)).

## Supervisor와 acceptance criteria: 문서 의도 vs reachable path

- **문서 의도:** runtime 계약은 report envelope가 "check claims against what was observed, redo only what the evidence…"를 말한다고 적는다([§4 One envelope](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L56-L65)).
- **reachable path:** `composeResume`은 결과를 brief 기준으로 검토하라는 문장과 "evidence to check"를 넣고([`composeResume`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)), `composeReport`는 보고를 "own account, not verification"으로 표시한다([`composeReport`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145)). 그러나 `run`은 `host.run`을 호출한 뒤 그 반환값을 분류해 돌려줄 뿐이다([분류 분기](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L489-L497)). 즉 수락은 부모 모델에 주는 지시이고, 코드 수준의 acceptance gate는 inspected paths에서 확인되지 않음(`run` 함수 범위. `host.run` 구현과 그 호출자는 확인하지 않았다).
- `doneWhen`은 enqueue에서 그대로 전달된다([`doneWhen`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L209-L209)). 이 값이 완료 판정에 쓰이는 곳은 읽지 않았으므로 acceptance criteria로 주장하지 않는다.
- 코드가 강제하는 것은 구조적 규칙이다: 중복 위임 반환, 완료된 팀원 재위임 거부, 불변식 I3(같은 brief를 rework 없이 반복하면 문제로 기록)([I3 검사](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L101-L108)).
- **테스트 단언(읽기만):** S02는 중복 호출이 같은 id, `rework`가 새 id를 만든다고 단언한다([S02](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262)). `comms.test.ts`는 완료된 팀원 재위임 거부 문구와 assignment 1개, 루틴 `completed`를 단언한다([routine 재위임 테스트](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/comms.test.ts#L609-L639)). 이 테스트들은 실제 모델이 결과를 검토했는지는 증명하지 않는다.

## Plugin/integration/executor 경계

- **Executor = driver + 엔진 CLI.** 등록 목록은 [`BUILT_IN_DRIVERS`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/builtIn.ts#L26-L41)다. 이 저장소에서 "plugin" 확장점은 driver 파일과 MCP 서버다. 일반 plugin registry는 inspected paths에서 확인되지 않음.
- **ACP 종료 정책:** `closeSession`은 공유 프로세스에 다른 링크가 있으면 프로세스를 죽이지 않고, 없으면 stdin을 닫고 5초 뒤 `killCliTree`를 예약한다. `endUncancelled`는 Stop을 무시한 세션 때문에 같은 프로세스의 다른 세션 턴까지 끝낼 수 있다고 주석과 코드가 적는다([`closeSession`, `endUncancelled`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L454)).
- **MCP 게이트:** `createGateInterceptor`는 비동기 검사 때문에 Promise 큐로 프레임 순서를 지키고, `tools/call`이 아닌 프레임은 그대로 넘긴다([`createGateInterceptor`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-bridge.ts#L131-L150)). 테스트는 거부된 호출이 상류에 도달하지 않음을 단언한다([withheld call 테스트](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.test.ts#L262-L274), 읽기만).
- **Connected apps(Composio):** 서버 MCP 경로가 `connectorCallFromFrame`, `evaluateConnectorTools`로 호출 시점에 판정하고 거부를 `appendDecision`에 `connector-scope`로 남긴다([connector 판정](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L14866-L14900)). 문서는 grant 기준으로 모델에 제공되는 도구 목록이 걸러진다고 적는다([composio.md §Per-bot tool grants](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/composio.md#L202-L202), 문서상 의도). 소스에서는 `connectorCallFromFrame`이 `tools/call` 이외 프레임(`tools/list` 포함)을 passthrough로 돌려주고([`connectorCallFromFrame`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L47-L50)), `evaluateConnectorTools`는 `grants`가 `undefined`이면 legacy로 허용한다([legacy 분기](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L109-L111)). 별도로 MCP 게이트는 `OMB_GATE_TOOL_SCOPE`가 설정된 연결에서만 `tools/list`를 scope로 거르고([`tools/list` 필터](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L360-L368)) scope 밖 `tools/call`을 거부한다([`tools/call` 거부](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L286-L295)). 이 scope(bot의 Access 설정)가 connector grant에서 만들어지는지, 모든 봇에 scope와 grants가 설정되는지는 확인하지 않았다.

## Profiles, isolation, 자원

- 명시적 profile은 확인되지 않았다. 격리 단위로 보이는 task workspace는 주석부터 "Directory organization, not a shell sandbox."다([`ensureTaskWorkspace`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28)). id 정규식 검증과 0o700 mkdir만 한다. 호출자는 inspected paths에서 확인되지 않음.
- 승인 레벨 기본값은 Full access이고 호스팅 회사 워크스페이스만 Ask라고 문서가 적는다([approval-levels.md](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/approval-levels.md#L12-L19), 문서상 의도).
- 자원 상한의 예: 컨테이너 PID 상한은 현재 값이 512일 때만 4096으로 한 번 올린다([`raisePidsLimit`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/container-limits.ts#L1-L19)). 엔진 한도 시 백업 전환은 같은 구독 엔진의 다른 로그인을 막는다([`limitBackupAllowed`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/limit-failover.ts#L18-L25)). 실제 사용량은 측정하지 않았다.

## Recovery와 observability

- **재시작 조정:** `Runtime.open()`은 비종결 노드를 깊은 순서로 돌며, `needs_input`은 다시 park, 자식을 내보낸 `running`은 `waiting`/`cut`, 바깥 행위가 있으면 `failed(interrupted)`, 이미 rerun이면 `failed`(cut twice), 아니면 rerun 1회로 재큐한다([`open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120)). 문서 §5 표와 일치한다([§5 One restart policy](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L67-L82)).
- **바깥 행위 포트는 선택적이다:** 포트가 없으면 `outwardOf`가 `[]`를 돌려주고([`outwardOf`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L699-L704)), 타입 주석도 "Absent or empty: the turn reruns once"라고 적는다([`outward?`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/types.ts#L299-L300)). 서버 구현은 두 갈래다. person root(`parentId`·`groupId` 없음)는 부팅 시 follow-up 행을 먼저 보고, follow-up이 없거나 child 노드이면 `outwardActions(turnRows(node))`로 그 turn의 도구 행에서 전송 도구, `git commit/push`, 결제성 단어를 찾는다([`outward` 구현](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4208-L4215), [`outwardActions`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/turn-outcome.ts#L99-L113), [`turnRows`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L2038-L2044)). 따라서 child의 바깥 행위도 이 포트의 분류 대상이다. 그 분류가 실제 행위를 빠짐없이 잡는지(`isOutboundTool` 정의, 도구 행 기록 시점)는 읽지 않았다. `open()`은 자식을 내보낸 노드에는 포트를 부르지 않고, 포트가 라벨을 돌려주면 `failed(interrupted)`로 정산한다([`open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L94-L106)). 재시작 재실행(rerun 1회)은 runtime.test.ts 단언으로만 확인했고 실행하지 않았다.
- **채널 큐 복구:** `restoreChannelMessages`는 `pending` 행만 메모리 큐로 다시 채운다([`restoreChannelMessages`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/channel-queue.ts#L30-L47)). 운영 코드의 호출 지점은 확인하지 않았다.
- **시작 잠금:** 데이터 디렉터리 lease는 이전 부팅의 소유자를 죽은 것으로 본다([`ownerPredatesThisBoot`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/data-dir-lease.mjs#L71-L77)). 작업 상태 복구와는 별개다.
- **관측:** 재조정마다 `restart_reconciled` 이벤트가 남고, 불변식 I8이 rerun 기록을 검사한다([I8](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L86-L93)). 재시작 종결 문구는 문자열 매칭으로 `restart` 범주가 된다([cloud-health 매핑](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/cloud-health.ts#L46-L46)). 작업 뷰의 failed/stalled는 저장값이 아니라 activity에서 파생된다([job-view 파생](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/job-view.ts#L118-L123)).
- **테스트 단언(읽기만):** 재시작 조정 테스트가 rerun 1, cut, park 재호출을 단언한다([restart reconcile 테스트](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.test.ts#L339-L346)). ACP 종료 e2e는 fake ACP `stall-after-text`에서 종료 코드 0과 부분 응답 보존을 단언한다([acp-shutdown e2e](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/acp-shutdown.e2e.test.ts#L30-L67)).

## 비교 렌즈 (순위 아님)

- **작업 기록의 위치:** OpenMausBot은 위임을 `runtime.db`의 assignment 트리 하나로 모으고 lifecycle과 restart 정책을 문서와 코드에 같이 둔다. 대화 상태(`messages.db`), 레지스트리(`bots.json`)와는 다른 저장소다.
- **감독 방식:** 수락 판단은 모델에 맡기고, 코드는 중복, 조상 역위임, 완료 재위임 같은 구조 규칙만 강제한다.
- **실행 경계:** 모델 루프는 외부 엔진 CLI이고 서버는 프로세스 수명과 MCP 게이트를 관리한다. 엔진 교체 비용은 낮은 대신 프로세스 종료 정책이 서버 쪽 복잡도로 남는다.
- **격리:** 디렉터리 정리와 파일 모드 수준이다. 별도 profile이나 sandbox 단위는 inspected paths에서 확인되지 않음.

## 테스트: 읽은 것과 실행한 것

- 실행한 테스트: 없음.
- 읽은 테스트: `server/runtime/scenarios.test.ts`(S02), `server/comms.test.ts`(L609-L639), `server/runtime/runtime.test.ts`(L339-L346), `server/mcp-gate.test.ts`(L262-L274), `server/acp-shutdown.e2e.test.ts`(L30-L67). 입력 slice가 언급한 그 밖의 테스트(`message-db.test.ts`, `store.test.ts`, `codex.test.ts`, `acp.test.ts`, `data-dir-lease.node-test.mjs`)는 이번에 다시 읽지 않았으므로 근거로 쓰지 않았다.
- 테스트가 증명하지 않는 것: 실제 모델의 결과 검토, 동시 위임 경합, 실제 프로세스 강제 종료, 실제 외부 MCP 서버 동작.

## 검색 범위 및 미검토 범위

- 다시 읽은 범위: 증거 원장에 있는 파일과 줄 범위. 나머지는 slice 주장을 참고만 했다.
- 미검토: `coordinate_bots` 핸들러 본문, `runtime.enqueue`/`store.update`/`settle` 이후 분기, `startTurn` 본문의 메시지 저장 지점, 렌더러 POST route, `killCliTree`, `failTurn`, `interruptTurn` 본문, Slack/Discord/Telegram 어댑터, `electron/cloud-*.mjs`, `deploy/**`, `src/components/**`, `enterprise/**`, `evals/**`.
- 이 범위에 대해서는 이 문서가 주장하지 않는다.

## 증거 원장

| claim | evidence link | evidence kind | limit |
|---|---|---|---|
| 서버는 127.0.0.1에서 listen | [`server.listen`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018-L16020) | source | 컨테이너 배포의 bind는 별도 확인 안 함 |
| Electron이 서버를 fork | [`utilityProcess.fork`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1195-L1214) | source | 서버 단독 실행 경로는 compose로만 봄 |
| 직접 메시지는 admit 후 queue 또는 startTurn | [`startOrQueueDirectMessage`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7380-L7402) | source | `admit` 본문 미검토 |
| muse-code는 스레드당 활성 턴 1개 | [`sendTurn`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/muse-code.ts#L661-L669) | source | 다른 driver 미확인 |
| 위임 enqueue의 구조 검사 | [`enqueue`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215) | source | 핸들러에서 오는 hop 미검토 |
| `run` 안에는 결과 검토 게이트 없음(반환값 분류만) | [`run`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498) | source | `run` 함수 안에서만. `host.run` 구현과 호출자 미확인 |
| 보고는 자기 보고로 표시 | [`composeReport`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145) | source(프롬프트 문구) | 모델 준수 여부 미확인 |
| 중복 위임과 rework | [S02](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262) | test(읽기만) | fake runner |
| 재시작 rerun 1회 정책 | [`open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120) | source | `settle` 이후 미검토 |
| outward 포트 부재 시 rerun | [`outward?`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/types.ts#L299-L300) | comment + source | 실제 바깥 행위 재실행은 미관찰 |
| restart 정책 문서 | [§5](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L67-L82) | doc | 문서상 의도 |
| task workspace는 sandbox 아님 | [`ensureTaskWorkspace`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28) | comment + source | 호출자 미확인 |
| connector 호출 시점 판정 | [connector 판정](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L14866-L14900) | source | connector grant에서 목록 필터로 이어지는 경로 미확인(scope 연결의 게이트 필터는 별도) |
| decision log 쓰기 실패 무시 | [`appendDecision`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135) | source | 디스크 오류 실험 없음 |
| bot 실행 상태는 저장 안 함 | [`saveBots`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714) | source | 재시작 후 UI 미확인 |
| ACP 공유 프로세스 종료 정책 | [`closeSession`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L454) | source + comment | `killCliTree` 미검토 |

## 독립 검증이 특히 필요한 5개 주장

1. **위임 결과의 수락은 코드 게이트가 아니라 부모 모델의 판단이다.** `run`과 envelope만 읽었고, `host.run` 이후나 `doneWhen` 사용처에 검토 단계가 있는지는 확인하지 않았다([`run`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)).
2. **child assignment가 바깥 행위를 한 뒤 재시작되면 한 번 다시 실행될 수 있다(바깥 행위 분류가 놓친 경우).** 서버 `outward` 구현은 person root의 follow-up 라벨 외에 child 포함 모든 노드에 `outwardActions(turnRows(node))`를 적용하므로 child의 바깥 행위도 분류 대상이다([`outward`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4208-L4215)). 그 분류가 실제 행위를 놓치는지는 확인하지 않았다. 실제 재시작 실험으로 확인해야 한다.
3. **턴 동시성 규칙(스레드당 1턴)이 모든 driver와 `admit` 경로에서 지켜진다.** muse-code와 `startOrQueueDirectMessage`만 읽었다.
4. **runtime 상태 변경이 행과 이벤트를 한 트랜잭션에 쓴다.** 문서 주장이고 `store.update` 구현은 읽지 않았다([§1](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L25-L25)).
5. **grant 없는 connector 도구가 모델에 아예 노출되지 않는다.** 문서 주장이며, 확인한 것은 호출 시점 거부와, scope가 설정된 MCP 게이트 연결의 `tools/list` 필터·`tools/call` 거부뿐이다. connector grant가 그 scope로 이어지는지는 확인하지 않았다([connector 판정](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L14866-L14900)).

## 독립 검증 반영

[./verification.md](./verification.md)의 **반박**·**한정** 항목을 `/Users/devkade/src/lab/supervisor-bot/openmausbot`(HEAD `7e28ea4174e1bd8e23175293862f011c469eb453`)에서 다시 읽어 판정했다. 읽기만 했고 아무것도 실행하지 않았다. 번호는 verification.md 판정표의 번호다.

| 번호 | claim | verdict | action taken | evidence link |
|---|---|---|---|---|
| 1 | 결과 복귀에 검토 게이트가 없다 | 한정 | 한정. 한정 취지는 받아들여 본문에 `run` 함수 범위와 `host.run` 미확인을 적었다. 검증자의 대체 문장 "결과를 분류해 host.run으로 넘기며"는 소스 순서와 반대라 쓰지 않았다(본문을 만들어 `host.run`을 호출하고 그 반환값을 분류한다) | [`run`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498) |
| 2 | 재시작 시 `outward`가 있는 자식 turn은 재실행되지 않는다 | 한정 | 수정. 재실행/`failed(interrupted)` 분기와 테스트 단언 범위는 맞다. 그러나 검증자의 "outward 라벨은 person root에만 붙는다"는 follow-up 라벨(L4209-L4213)에만 맞고, L4214의 `outwardActions(turnRows(node))`는 child에도 적용되므로 이 문장은 채택하지 않았다. 본문의 "child의 바깥 행위는 포트가 보지 않는 것으로 읽힌다"는 철회하고 두 갈래로 고쳤다. 테스트는 rerun 단언(L339-L346)만 읽었고 `failed(interrupted)` 단언은 읽은 범위에 없다 | [`open`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L94-L106), [`outward`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4208-L4215), [`outwardActions`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/turn-outcome.ts#L99-L113), [rerun 단언](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.test.ts#L339-L346) |
| 3 | 드라이버는 미완료 turn이 있으면 새 turn을 거부한다 | 한정 | 한정. muse-code 한 드라이버의 `sendTurn`만 읽었고 다른 드라이버는 읽지 않았다고 본문을 고쳤다 | [`sendTurn`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/muse-code.ts#L661-L669) |
| 5 | grant 없는 connector 도구는 모델에 노출되지 않는다 | 한정 | 한정. 기존 "목록 필터 경로는 확인되지 않음"은 철회했다. MCP 게이트는 scope가 설정된 연결에서 `tools/list`를 거르고 `tools/call`을 거부하며, 이는 connector grant와 별개의 Access 설정 경로다. `connectorCallFromFrame`은 `tools/list`를 passthrough로 보고, `grants`가 `undefined`이면 legacy 허용이다. scope가 connector grant에서 만들어지는지는 확인하지 않았다 | [`tools/list` 필터](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L360-L368), [`tools/call` 거부](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L286-L295), [`connectorCallFromFrame`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L47-L50), [legacy 분기](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/connector-verdict.ts#L109-L111), [문서상 의도](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/composio.md#L202-L202) |
| 13 | 그래프 edge 개수 22 | 반박 | 이 파일 변경 없음. architecture.md에서 수정했다(JSON `edges` 21개) | [architecture.md §의존 방향과 계층](./architecture.md) |
| 14 | 프로세스 토폴로지 표의 Electron 줄 범위 | 한정 | 이 파일 변경 없음. architecture.md에서 한정했다 | [architecture.md §프로세스와 배포 토폴로지](./architecture.md) |

### 미해결 (열린 상태)

- 항목 11: 모델이 담당자 보고를 실제로 검증하는가. 소스는 `composeReport`의 프레이밍만 보여 준다.
- 항목 4 범위 밖: 여러 연결이나 프로세스 사이의 `store.update` 동시성. 단일 연결의 `BEGIN IMMEDIATE` 구현은 검증자가 확인으로 판정했다.
- 항목 3 범위 밖: muse-code 이외 드라이버의 turn 가드.
- 항목 5 범위 밖: 모든 봇에 scope와 grants가 설정되는지, scope가 connector grant에서 만들어지는지.
- 항목 14의 나머지와 `architecture.md`의 `22 / 11237` 필드 의미: architecture.md의 표에서 다룬다.
- 항목 2의 분류 정확도: `isOutboundTool` 정의와 도구 행 기록 시점은 읽지 않았다.
