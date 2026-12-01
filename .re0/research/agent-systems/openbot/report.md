# OpenBot 아키텍처 조사 종합

## 커밋과 조사 범위

- 저장소: `nightly-labs/openbot`, 고정 커밋 `5a3d08067ccda426ca16b05830ba5030f1555110`.
- `git rev-parse HEAD` confirmed the checkout was at the pinned revision. The checkout was read-only; no installation, build, tests, or repository scripts were run.
- 입력: `slice-1.md`~`slice-6.md`, `architecture.md`. 이들은 주장으로 다뤘고, 아래에 남긴 주요 주장은 이번에 고정 SHA의 소스 줄을 다시 읽어 확인한 것만 인용한다. 재확인하지 못한 slice 주장은 "slice 주장"으로 표시하거나 뺐다.
- 근거 표기: **[문서]** 문서나 주석의 의도, **[경로]** 실제 호출 체인, **[테스트]** 읽은 테스트가 단언하는 내용(실행하지 않음).

## 아키텍처 개요

구조 그림, 프로세스 경계, 의존 방향은 [./architecture.md](./architecture.md)에 있다. 여기서는 흐름 관점의 골격만 둔다.

```text
renderer ─contextBridge/IPC─▶ Electron main (+ src/backend in-process)
                                 ├─ AgentService ─ mailbox/drain ─▶ provider CLI child (Codex app-server, ACP agent, Claude, Pi)
                                 ├─ ChannelService (채널 task 그래프, channel_* 도구)
                                 ├─ openbot.db (DatabaseCore, dispatch 트랜잭션)
                                 └─ utilityProcess: agent-database-host (공유 agent DB), speech host
Slack/Discord/Telegram ─▶ Signal(remote/api) ─ingress socket─▶ host의 SignalIngress
원격 client/mobile ─WSS signal + WebRTC─▶ 같은 앱이 띄운 host
```

agent 실행기는 별도 gateway 데몬이 아니라 Electron main 프로세스 안의 `AgentService`다. 원격 host로 보내는 메시지는 IPC handler의 `remote` 분기로 갈라지고, `taskId`가 있으면 `remoteTaskRequest`(agent-tasks-v1, 텍스트만), 없으면 Team API의 메시지 POST로 간다([`sendMessage local/remote`, agent-handlers.ts L570-L590](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590)).

## 용어 구분

| 용어 | 이 저장소에서의 의미 | 혼동하면 안 되는 것 |
|---|---|---|
| gateway | 독립 gateway 프로세스는 inspected paths에서 확인되지 않음. 가까운 것은 `McpGateway`(MCP 연결 경로 선택)와 Signal ingress | OpenClaw식 장기 실행 Gateway instance |
| agent | 사용자가 만든 팀원. provider 세션, mailbox 수신자(`recipientAgentId`) 단위 | 별도 프로세스. provider 프로세스를 공유할 수 있음 |
| profile | 개발용 `DevelopmentProfile`과 worktree 해시 instance id로 userData 이름을 고르는 것. 이 저장소는 "profile"을 agent profile([`SaveAgentProfileInput`, ipc-agent-profile.ts L24](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agent-profile.ts#L24-L24))과 browser profile([`browserProfileId`, ipc-agents.ts L251](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L251-L251)) 의미로도 쓴다 | agent별 격리 단위([`developmentUserDataName`, development-profile.ts L35-L42](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-profile.ts#L35-L42)) |
| session | provider CLI 쪽 대화 세션. ACP flavor마다 만료 판정이 다름 | DB의 thread/conversation |
| task | (1) agent task: agent의 side thread와 그 delivery, (2) 채널 task: `ownerAgentId`, `expectedResult`, dependencies를 가진 그래프 노드 | 두 종류를 같은 큐로 보면 안 됨 |
| lane | 코드 주석상 "agent의 자기 chat 또는 task 하나". lane마다 turn 하나씩 시작 | 독립 프로세스나 격리 단위 ([`laneOf`, boot-recovery.ts L146-L150](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L146-L150)) |
| subagent | Claude CLI의 `Agent`/`Task` 호출을 표시용으로 추적하는 상태 | OpenBot이 직접 spawn하는 child agent |
| supervisor | `AgentDatabaseSupervisor`(DB host 감시)가 주된 쓰임이고, dev 스택의 supervisor pid(`OPENBOT_DEV_STACK_ID`, [development-runtime-directory.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-runtime-directory.ts#L37-L37))도 같은 단어를 쓴다. 채널 감독 역할은 `leadAgentId` | 결과를 판정하는 evaluator |

## 상태/자원 소유권

| 상태/자원 | 소유자 | 수명과 한계 |
|---|---|---|
| `userData/openbot.db` | `DatabaseCore`, `dispatch`가 이벤트, projection, receipt를 한 트랜잭션으로 씀 ([`DatabaseCore.dispatch`, database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166)) | 롤백 단언은 테스트 [테스트]로만 확인 ([`rolls back ... as one transaction`, openbot-database.test.ts L281-L307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307)) |
| 공유 agent DB | 자식 프로세스 `agent-database-host`만 연다 [문서] ([`file header`, agent-database-host.ts L1-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6)) | 다른 열기 경로는 전수 검색하지 않음 |
| agent 테이블 권한 | SQLite authorizer `authorize`: ATTACH/DETACH 거부, 메타데이터 쓰기는 `provisioning` 중만, 남의 테이블 DROP/ALTER 거부 ([`authorize / tableOwnedByAnother`, agent-database-host.ts L75-L119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L119)) | 행 수정은 모든 agent가 모든 테이블에 가능. 실행 확인 없음 |
| delivery 상태 | `MailboxStore` (`starting`/`running`/terminal) | 재시작 후 `BootRecovery`가 정산 |
| 채널 task 그래프 | `ChannelService` store, 도구 호출마다 `operationId` receipt로 중복 방지 ([`commandResult receipt`, channel-service.ts L2167-L2169](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2167-L2169)) | 메모리 아님. DB store 경유 |
| 종료 단계 | `TeardownRegistry`: order 정렬, 단계별 timeout, 넘으면 취소 없이 방치 ([`#runStep`, teardown-registry.ts L117-L140](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140)) | 방치된 단계는 계속 돈다 |
| 로컬 trace | `TraceFile` NDJSON, 2MB×2 파일, 버퍼 4,096줄 넘으면 버림 ([`TraceSpan / limits`, trace-file.ts L9-L34](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trace-file.ts#L9-L34)) | 진단용. 작업 ledger 아님 |

## 실제 흐름: inbound → agent/task → reply

### 1. 로컬 사용자 메시지

renderer → preload → `handleTrusted`가 sender URL을 decode보다 먼저 검사 ([`handleTrusted`, trusted-ipc.ts L135-L151](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L151)) → `agentIpcHandlers.sendMessage` local 분기가 `service.sendMessage` 호출 ([`sendMessage`, agent-handlers.ts L570-L571](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L571)). 그 뒤 mailbox enqueue, drain, provider client까지의 중간 호출은 slice 주장이며 이번에 줄 단위로 따라가지 않았다. untrusted renderer 거부는 [테스트]로 단언된다 ([`rejects a request from an untrusted renderer`, trusted-ipc.test.ts L48-L58](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.test.ts#L48-L58)).

### 2. 팀원 위임 (`send_message`)과 자동 결과 회신

`openbot.send_message` 인자 검증에서 `replyToMessageId`, `expectsReply`를 받는다 ([`send_message args`, openbot-tool-router.ts L1688-L1700](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/openbot-tool-router.ts#L1688-L1700)). 요청 agent는 기다리지 말고 turn을 끝내라는 지시를 받는다 [문서] ([`developer instructions`, developer-instructions.ts L253-L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254)). 수신 agent가 회신 없이 turn을 끝내면 `turn-lifecycle`이 결과 텍스트를 원 요청자에게 `expectsReply: false`, `idempotencyKey: auto-result:<turn>:<msg>`로 한 번 enqueue한다. 요청자가 답을 원치 않았거나 이미 회신했으면 건너뛴다 [경로] ([`auto-result relay`, turn-lifecycle.ts L1362-L1391](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/turn-lifecycle.ts#L1362-L1391)).

### 3. 채널 위임 (`channel_assign` / `channel_transfer` / `channel_result`)

`channel_assign`/`channel_transfer`는 recipient, task, `expectedResult`, source message를 요구한다. `expectedResult`는 공백이 아닌 문자열이며 100,000자 이하인지만 검사하고, 비교 기준이 아니라 담당자 프롬프트의 `Expected result:` 줄로 전달된다. 수신자가 사용 가능한 멤버인지, source message가 존재하는지, resources와 dependencies가 유효한지도 함께 검사한다 ([`handoff validation`, channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225)). root의 `assignmentCount`가 `CHANNEL_ASSIGNMENT_LIMIT`에 닿으면 하위 task를 모두 `paused`로 바꾸고 중단하며 사용자에게 넘긴다 ([`assignment limit`, channel-service.ts L2234-L2252](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2234-L2252)). assign은 부모에 의존성을 단 새 하위 task를, transfer는 같은 task의 `ownerAgentId`를 바꾼다. 저장 후 `wake`하고, assign은 "End your turn while waiting for required results."를, transfer는 "Ownership has transferred. End this turn."을 돌려준다 ([`assign/transfer`, channel-service.ts L2270-L2322](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2270-L2322)). `channel_result`는 같은 revision 결과가 있으면 다시 쓰지 않고, 공유 chat에 메시지 하나를 남긴 뒤 turn 종료를 지시한다 ([`channel_result`, channel-service.ts L2170-L2191](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2170-L2191)).

### 4. 메신저 inbound

Slack/Discord/Telegram 이벤트는 Signal이 받아 host로 넘긴다 [문서] ([`remote README`, README.md L1-L21](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L1-L21)). host 쪽 `SignalIngress.acquire`는 플랫폼별 보유 수를 세고 첫 보유 때 소켓을 연다 [경로] ([`acquire`, signal-ingress.ts L210-L215](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/signal-ingress.ts#L210-L215)). ingress 이벤트가 agent turn으로 이어지는 나머지 체인은 이번에 추적하지 않았다.

## Supervisor와 acceptance criteria: 문서 의도 vs reachable path

- **[문서]** developer instructions는 "teammate의 회신이 요청에 답하는지 확인하고, 핵심이 빠졌으면 후속 질문 하나를 하라"고 쓴다 ([`developer instructions`, developer-instructions.ts L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L254)). 이것은 prompt 지시다.
- **[경로]** 채널의 `leadAgentId`는 멤버 중 하나여야 한다는 검증만 있다 ([`isChatChannel lead check`, ipc-chat-channels.ts L185-L189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L185-L189)). inspected paths에서 감독자나 reviewer 전용 역할 타입은 확인되지 않음.
- **[경로]** `expectedResult`는 문자열 존재와 길이만 검사된다. `channel_result` 텍스트를 `expectedResult`와 비교하거나 pass/fail을 기록하는 경로는 inspected paths에서 확인되지 않음. 결과 보고는 "게시하고 turn 종료"로 끝난다.
- **[경로]** 기계적 제어로 확인된 것은 (a) `CHANNEL_ASSIGNMENT_LIMIT`에 의한 자동 일시정지, (b) `interrupt_agent` 권한: 중지 대상 turn의 모든 delivery가 호출자에게서 왔을 때만 허용하고 채널 task는 거부 ([`AgentInterruptTool doc`, agent-interrupt-tool.ts L41-L49](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L41-L49), [`ownedBy check`, agent-interrupt-tool.ts L95-L103](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L95-L103)).
- **[테스트]** 위임, 중지 권한, 결과 보고를 직접 단언하는 테스트는 slice-4의 검색 범위에서 찾지 못했다. 이번에 재검색하지 않았다.

## Plugin/integration/executor 경계

- provider 확장 지점은 `AgentClient` interface다 ([`AgentClient`, agent-client.ts L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L15)). Codex는 `AppServerClient`(stdio), OpenCode·Cursor·Antigravity 등은 범용 `AcpConnection`이 맡는다 ([`AcpConnection`, acp-connection.ts L53](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L53)). 세션 만료 판정 같은 실행기별 규칙은 `acp-flavor`에 흩어져 있다(slice-5 주장, 재확인 안 함).
- 실행기마다 격리 수단이 다르다. Grok, OpenCode, Antigravity, Cursor, Cline의 "Workspace only" agent는 자기 provider 프로세스를 OS sandbox 안에서 띄우며, 지금은 macOS만 지원하고 Linux/Windows에서는 프로세스가 시작되지 않는다고 주석에 적혀 있다 [문서] ([`process-confinement doc`, process-confinement.ts L8-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/process-confinement.ts#L8-L18)). 실제 적용 코드는 읽지 않았다.
- MCP: `McpServerStore`, `McpGateway.endpoint`, `LocalMcpBridge`, provider별 등록(Codex config placeholder, Pi extension)으로 나뉜다는 것은 slice-5 주장이며 이번 재확인 대상에서 뺐다.
- 메신저 통합은 별도 bot 프로세스가 아니라 Signal ingress를 거친다 [문서]. 플러그인 카탈로그 배포는 문서상 설계 단계다(slice-5 주장).

## Profiles, isolation, 자원

- 문서는 OpenBot이 호스트에서 사용자를 대신해 sandbox되지 않고, agent가 `danger-full-access`, `approvalPolicy: never`로 돈다고 명시한다 [문서] ([`Current security model`, SECURITY.md L31-L35](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35)). 소스상 기본 access는 `full`이라 기본값은 `danger-full-access`지만, turn 시작 인자의 `approvalPolicy`는 `"on-request"`이고 `"never"`는 profile 생성용 read-only 세션에만 있다 [경로] ([turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183), [`DEFAULT_AGENT_ACCESS`, ipc-agents.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L37-L37)). agent별 `access: "workspace"`를 고르면 Codex는 `workspace-write`(writable roots는 agent workspace와 shared 폴더, 임시 폴더, [`codexSandboxMode`, workspace-sandbox.ts L6-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/workspace-sandbox.ts#L6-L18)), Claude는 자체 sandbox, Grok, OpenCode 등은 macOS 전용 OS sandbox 프로세스([`#ownProcessFor`, provider-runtime.ts L2179-L2189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-runtime.ts#L2179-L2189))로 제한된다. 읽기와 네트워크는 열려 있다. 실제 차단 동작은 실행하지 않아 확인하지 않았다.
- 개발용 `DevelopmentProfile`은 userData 이름 선택이다. agent마다 `workspacePath`가 있고 `access: "workspace"`일 때 쓰기 범위가 workspace와 shared 폴더로 제한된다. credential은 `providerAccountId`가 있는 agent에 한해 전용 provider 프로세스가 뜨며 강제 분리는 아니다.
- IPC 신뢰 판정은 URL origin 기반이고, 모든 창이 origin 하나를 공유한다는 한계를 주석이 인정한다 [문서] ([`trusted-ipc comment`, trusted-ipc.ts L33-L38](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L33-L38)).
- 공유 agent DB는 SIGKILL로 멈출 수 있도록 자식 프로세스로 분리되어 있다 [문서]. 이것은 멈춤 가능성을 위한 분리이며 보안 격리나 RAM 수치를 보장하지 않는다.
- 자원 관측은 `ResourceMonitor`의 60초 샘플링(slice-6 주장)이다. RAM/성능 결론은 내지 않는다.

## Recovery와 observability

| 종류 | 확인된 메커니즘 | 확인되지 않은 것 |
|---|---|---|
| 프로세스 시작 시 정리 | `AgentService.initialize`가 `recoverPersistedTurns`를 provider 시작 전에 호출 ([`recover agent state`, agent-service.ts L3358-L3365](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L3358-L3365)). 활성 turn 해제, 미응답 질문 `expired`, streaming 메시지 `interrupted`, background subagent 중지, `turn.interrupted-by-restart` 기록 ([`recoverPersistedTurns`, boot-recovery.ts L283-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L283-L328)) | turn/delivery 재실행. 루틴 run은 provider 시작 뒤 `resumePendingRuns`가 처음 enqueue("독립 검증 반영" 참조) |
| delivery 정산 | provider ready 후 `endWorkOfGoneTasks` → `reconcileUnresolvedDeliveries` → `channels.recover` → `channelRoutines.reconcileAll` → backfill fork, 끝에 모든 agent drain 예약(앞 단계가 실패해도 drain은 예약) ([`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670)) | 메시지 재전달 |
| 정산 규칙 | `readHistory`로 turn을 찾으면 completed/failed, 못 찾거나 읽기 실패면 `interrupted`. 주석: "never replay side effects" ([`reconcileOrphanedDelivery`, boot-recovery.ts L230-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245)) | 외부 효과 정합성 |
| 실패 재시도 | 정산 실패 delivery는 mark를 남겨 다음 provider ready 때 다시 시도 ([`catchCause keep mark`, boot-recovery.ts L157-L172](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L157-L172)) | 재시도 횟수 상한 |
| projection 정리 | 같은 thread의 `running` 행을 `interrupted`로 ([`interrupted-by-restart`, conversation-writer.ts L574-L580](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/conversation-writer.ts#L574-L580)) | provider 시작 전 실행이라는 가정이 깨지는 순서 |
| provider 손실 | `onProviderLost`가 delivery를 orphan으로 표시하고 `interruptTurnsOf(..., { keepRecoverable: true })` ([`onProviderLost`, agent-service.ts L671-L682](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L671-L682)) | provider가 끝내 돌아오지 않을 때의 정리. agent 전용 프로세스 손실([`onAgentClientLost`, agent-service.ts L692-L719](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L692-L719))은 provider ready를 기다리지 않고 즉시 정산과 drain을 돌린다 |
| 종료 | `TeardownRegistry` 단계별 timeout과 방치, exit watchdog의 SIGKILL(slice-1/6 주장, watchdog은 재확인 안 함) | 방치 단계 완료 |
| observability | trace span NDJSON, redaction 단언은 `trace-file.test.ts`(slice-6 주장) | durable 작업 history |

`BootRecovery`, `reconcileUnresolvedDeliveries`, `interrupted-by-restart`를 직접 단언하는 테스트는 slice-3 검색에서 찾지 못했다고 보고되었다. 이번에 재검색하지 않았다.

## 비교 렌즈

| 관점 | OpenBot에서 관찰한 것 | 주의 |
|---|---|---|
| chat/task/observability | mailbox delivery 상태, 채널 task 그래프, `dispatch` 트랜잭션, 로컬 trace | trace는 진단용이다. 재시작 정산은 `interrupted` 기본이며 재실행이 아니다 |
| criteria-gated lanes + supervisor | `expectedResult` 필드, lead agent, 할당 상한, 위임자만 가능한 interrupt | criteria 판정 경로는 inspected paths에서 확인되지 않음. 확인 지시는 prompt 수준 |
| 이질적 executor | `AgentClient` 아래 Codex app-server, ACP flavor, Claude, Pi | 실행기마다 sandbox, 만료, MCP 등록 방식이 다르다 |
| 독립 저오버헤드 profile gateway | 한 Electron 앱 안에서 다수 agent 실행. 원격/hosted도 같은 바이너리 | profile은 개발용 userData 선택. 자원 측정은 하지 않았다 |

## 테스트: 읽은 것과 실행한 것

실행한 테스트는 없다. 이번에 직접 줄을 확인한 테스트:

- `src/backend/openbot-database.test.ts` L281-L307: `dispatch`의 projection이 실패하면 이벤트와 receipt가 0개임을 단언한다.
- `src/main/trusted-ipc.test.ts` L48-L58: untrusted renderer 요청이 handler 실행 없이 거부됨을 단언한다.

slice가 보고했지만 이번에 다시 읽지 않은 테스트: `renderer-permissions.test.ts`(frame 거부), `trace-file.test.ts`(redacted 필드만 기록), `mcp-redaction.test.ts`, `openbot-database.test.ts` L431-L486(DB 재오픈 후 대화 읽기). recovery, 위임, 종료 수명 주기용 테스트는 slice 검색에서 찾지 못했다고 보고되었다.

## 검색 범위 및 미검토 범위

- **재확인한 경로:** `boot-recovery.ts`, `agent-service.ts`(L633-L682, L3355-L3366), `channel-service.ts` L2165-L2322, `turn-lifecycle.ts` L1362-L1392, `agent-interrupt-tool.ts`, `developer-instructions.ts` L252-L255, `openbot-tool-router.ts` L1688-L1700, `agent-database-host.ts`, `database-core.ts`, `conversation-writer.ts`, `agent-tasks.ts`, `teardown-registry.ts`, `trusted-ipc.ts`, `agent-handlers.ts`, `process-confinement.ts`, `trace-file.ts`, `signal-ingress.ts`, `remote/README.md`, `SECURITY.md`, `development-profile.ts`, 위 두 테스트.
- **미검토:** `AgentService.sendMessage`에서 provider client까지의 중간 체인, `DrainScheduler` 전체, `readHistory` 본문, `routine-scheduler`의 `resumePendingRuns`, `channels.recover` 본문, MCP bridge 요청 검증, confinement 적용 코드, `exit-watchdog.ts`, `ResourceMonitor`, Signal 서버 측, mobile, auth-api, `docs/architecture/*.md` 대부분.
- "확인되지 않음"은 위 경로에서의 결과이며 저장소 전체에 없다는 뜻이 아니다.

## 증거 원장

| claim | evidence link | evidence kind | limit |
|---|---|---|---|
| 재시작 시 활성 turn을 `interrupted`로 닫고, 확정 결과가 없는 delivery는 다시 보내지 않고 정산한다. handle이 없는 대기 루틴 run은 provider 시작 뒤 `resumePendingRuns`가 처음 enqueue한다 | [`recoverPersistedTurns`, boot-recovery.ts L283-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L283-L328) | 경로 | 재실행 부재는 turn과 delivery 정산 경로 한정. 루틴 run 재개는 [`RoutineScheduler.resumePendingRuns`, routine-scheduler.ts L794-L802](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/routine-scheduler.ts#L794-L802), [`ChannelRoutineScheduler.resumePendingRuns`, channel-routine-scheduler.ts L300-L320](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-routine-scheduler.ts#L300-L320). 재시작 뒤 queued delivery drain 본문은 미검토 |
| 미확정 delivery는 이력 확인 실패 시 `interrupted`로 정산, side effect replay 금지 | [`reconcileOrphanedDelivery`, boot-recovery.ts L230-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245) | 경로 + 주석 | `readHistory` 본문 미검토 |
| provider ready 시 `endWorkOfGoneTasks` → delivery 정산 → `channels.recover` → `channelRoutines.reconcileAll` → backfill(fork) 순서이고, 각 단계 실패는 보고만 하며 끝에 모든 agent의 drain을 예약한다 | [`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670) | 경로 | 테스트 없음(slice 보고) |
| 자동 결과 회신은 한 번, `expectsReply: false` | [`auto-result relay`, turn-lifecycle.ts L1362-L1391](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/turn-lifecycle.ts#L1362-L1391) | 경로 | 실행 확인 없음 |
| `expectedResult`는 비어 있지 않은 100,000자 이하 문자열인지만 검사 | [`handoff validation`, channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225) | 경로 | 비교 경로 부재는 inspected paths 한정 |
| 할당 상한 도달 시 하위 task 일시정지 | [`assignment limit`, channel-service.ts L2234-L2252](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2234-L2252) | 경로 | 상한 값은 8 ([`CHANNEL_ASSIGNMENT_LIMIT`, ipc-chat-channels.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L16-L16)) |
| 회신 확인은 prompt 지시 | [`developer instructions`, developer-instructions.ts L253-L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254) | 문서(prompt) | 모델 준수 여부 미확인 |
| interrupt는 위임자만 가능 | [`ownedBy check`, agent-interrupt-tool.ts L95-L103](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L95-L103) | 경로 | 테스트 미확인 |
| 공유 agent DB는 자식 프로세스만 연다 | [`header`, agent-database-host.ts L1-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6) | 문서(주석) | 다른 열기 경로 전수 검색 안 함 |
| authorizer가 ATTACH 거부, 남의 테이블 DROP/ALTER 거부 | [`authorize`, agent-database-host.ts L75-L119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L119) | 경로 | 실행 확인 없음 |
| `dispatch` 실패 시 전부 롤백 | [`rollback test`, openbot-database.test.ts L281-L307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307) | 테스트(읽기만) | 실행 안 함 |
| SECURITY.md는 agent가 `danger-full-access`, `approvalPolicy: never`로 돈다고 적는다 | [`security model`, SECURITY.md L31-L35](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35) | 문서 | 소스의 turn과 thread 시작 인자는 `approvalPolicy: "on-request"`이고 `"never"`는 read-only profile 생성 세션에만 있다([turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183)). 기본 access는 `full`이며 agent별 `access: "workspace"`이면 제한된다 |
| teardown 단계는 timeout 후 취소 없이 방치 | [`#runStep`, teardown-registry.ts L117-L140](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140) | 경로 + 주석 | 실행 확인 없음 |
| IPC sender 검사가 decode 앞 | [`handleTrusted`, trusted-ipc.ts L135-L151](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L151) | 경로 + 테스트 | origin 공유 한계 |

## 독립 검증이 특히 필요한 5개 주장

1. **재시작 후 작업 재실행이 없다는 것.** `BootRecovery`는 정산만 하지만 `routine-scheduler`/`channel-routine-scheduler`의 `resumePendingRuns`와 `channels.recover` 본문을 읽지 않았다. 검증 결과: `resumePendingRuns`는 handle이 없는 대기 루틴 run을 처음 enqueue하고, `channels.recover`는 확정 결과 없는 assignment를 `interrupted`, task를 `paused`로 두어 자동 재실행하지 않는다.
2. **acceptance criteria 판정 경로가 없다는 것.** `expectedResult`는 길이만 검사되고 `channel_result`는 게시 후 종료한다. lead agent나 다른 서비스가 결과를 `expectedResult`와 비교하는 경로가 있는지 `channel-service.ts` 전체와 drain/prompt 조립을 전수 확인해야 한다.
3. **공유 agent DB의 단일 opener와 authorizer 경계.** 주석과 authorizer 코드는 확인했지만, main 쪽 다른 열기 경로, `protectedTables` 채우는 코드, 모듈 전역 `provisioning` 플래그의 동시성 전제는 확인하지 않았다.
4. **격리 수준.** `SECURITY.md`의 full-access 서술과 macOS 전용 confinement 주석이 실제 provider spawn 옵션과 맞는지, 검증 결과: `access: "workspace"`인 agent는 workspace와 shared 폴더 밖 쓰기가 provider별 sandbox로 제한되고, 기본값 `full`은 제한이 없다. credential 분리는 선택적 전용 프로세스뿐이다.
5. **provider 손실 뒤 `keepRecoverable` turn의 종료.** provider가 다시 ready되지 않으면 남은 turn과 delivery가 Stop 경로 말고 닫히는 길이 있는지, 정산 실패 재시도에 상한이 있는지 확인이 필요하다.

## 독립 검증 반영

독립 검증 문서 [./verification.md](./verification.md)의 **반박**·**한정** 행을 고정 SHA 소스에서 다시 읽어 판정했다. 검증자 판정이 모두 소스와 일치해 유지한 항목은 없다. 읽기만 했고 실행하지 않았으며, "확인되지 않음"은 읽은 경로 안의 결과다. architecture.md 대상 항목(T4, T11, T16, S5, S6, S7, S10)은 그 문서의 같은 이름 절에 있다.

| 항목 | claim | 검증자 판정 | 조치 | 증거 링크 |
|---|---|---|---|---|
| V1, E1 | 재시작 뒤 작업 재실행이 없다 | 한정 | 한정: 증거 원장 1행과 Recovery 표 "작업 재실행" 칸을 turn·delivery 정산 한정으로 고치고, handle 없는 루틴 run은 `resumePendingRuns`가 처음 enqueue한다고 추가. "5개 주장" 1번에 검증 결과를 적음 | [`AgentService.initialize`, agent-service.ts L3358-L3389](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L3358-L3389), [`RoutineScheduler.resumePendingRuns`, routine-scheduler.ts L794-L802](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/routine-scheduler.ts#L794-L802), [`pendingRunRows`, routine-store.ts L579-L582](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/routine-store.ts#L579-L582), [`ChannelRoutineScheduler.resumePendingRuns`, channel-routine-scheduler.ts L300-L320](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-routine-scheduler.ts#L300-L320), [`ChannelService.recover`, channel-service.ts L1610-L1650](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L1610-L1650), [`reconcileOrphanedDelivery`, boot-recovery.ts L240-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L240-L245) |
| V4, E12 | agent는 full access, approval never로 동작하고 workspace·credential 분리 코드가 없다 | 반박 | 수정: 증거 원장 12행, Isolation 절 두 항목, "5개 주장" 4번을 고침. SECURITY.md 서술은 [문서]로 한정하고 소스 인자(`on-request`, 기본 `full`, `workspace`이면 제한)를 [경로]로 분리. macOS confinement를 "예외 경로"라 한 문장 삭제 | [turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [thread 시작 인자, thread-lifecycle.ts L579-L581](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/thread-lifecycle.ts#L579-L581), [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183), [`DEFAULT_AGENT_ACCESS`, ipc-agents.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L37-L37), [`codexSandboxMode`, workspace-sandbox.ts L6-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/workspace-sandbox.ts#L6-L18), [`#ownProcessFor`, provider-runtime.ts L2179-L2189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-runtime.ts#L2179-L2189) |
| V5 | provider 손실 뒤 `keepRecoverable` turn의 종료와 정산 재시도 | 한정 | 한정: Recovery 표 "provider 손실" 행의 확인되지 않은 것 칸에 agent 전용 프로세스 손실 경로(`onAgentClientLost`)를 추가. provider가 돌아오지 않는 경우의 종결 경로(U3)는 미해결로 남김 | [`onAgentClientLost`, agent-service.ts L692-L719](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L692-L719) |
| E3 | provider ready 시 정산 → 채널 복구 → backfill → drain 순서 | 한정 | 수정: 증거 원장 3행과 Recovery 표 순서에 `channelRoutines.reconcileAll`을 추가하고 단계 실패가 drain 예약을 막지 않는다고 적음 | [`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670) |
| E5 | `expectedResult`는 길이만 검사 | 한정 | 수정: 본문과 증거 원장 5행을 "공백이 아닌 100,000자 이하 문자열 검사, 프롬프트 줄로 전달"로 바꾸고 함께 검사되는 수신자·source message·resources·dependencies 검사를 추가 | [handoff validation, channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225) |
| E6 | 할당 상한 도달 시 하위 task 일시정지(원장 limit "상한 값 미확인") | 확인(원장 limit 갱신 권고 FR3) | 수정: 원장 6행 limit을 상한 값 8로 갱신 | [`CHANNEL_ASSIGNMENT_LIMIT`, ipc-chat-channels.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L16-L16) |
| B2 | 원격 host 메시지는 IPC handler에서 `remoteTaskRequest`로 갈라진다 | 한정 | 한정: `taskId`가 있을 때만 `remoteTaskRequest`(텍스트만), 없으면 Team API POST로 고치고 링크 범위를 L570-L590으로 넓힘 | [`sendMessage`, agent-handlers.ts L570-L590](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590) |
| B3 | 용어 "profile"은 개발용 userData 이름 선택이다 | 한정 | 한정: 용어표에 agent profile, browser profile 의미를 추가 | [`SaveAgentProfileInput`, ipc-agent-profile.ts L24](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agent-profile.ts#L24-L24), [`browserProfileId`, ipc-agents.ts L251](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L251-L251) |
| B5 | "supervisor"는 `AgentDatabaseSupervisor`만 쓴다 | 한정 | 한정: dev 스택 supervisor pid 쓰임을 추가 | [`AgentDatabaseSupervisor` 생성, application-services.ts L1468](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1468-L1468), [dev stack 주석, development-runtime-directory.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-runtime-directory.ts#L37-L37) |
| B7 | assign/transfer 저장 후 `wake`하고 "End your turn while waiting"을 돌려준다 | 한정 | 수정: assign과 transfer의 실제 지시 문구를 구분해 적음 | [assign/transfer, channel-service.ts L2270-L2322](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2270-L2322) |
| B8 | `dispatch`가 이벤트, projection, receipt를 한 트랜잭션으로 쓴다(링크 L57-L66) | 한정 | 수정: 상태/자원 소유권 표의 링크를 `dispatch` L108-L166으로 교체 | [`dispatch`, database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166) |
| T4 | Codex app-server가 stdio JSON-RPC(report 용어 사용처) | 한정 | 한정: report.md의 `AppServerClient`(stdio JSON-RPC) 표기를 `AppServerClient`(stdio)로 바꿈. wire format은 미해결 | [`#write` / `RpcMessage`, app-server-client.ts L316-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L316-L328) |

**미해결** (열린 채로 둠)

- U1: 재시작 뒤 queued delivery가 drain으로 시작되는 본문은 읽지 않았다. 위 "작업 재실행" 서술은 turn·delivery 정산과 루틴 run 재개에 한정되며, queued delivery의 재시작 후 발송 여부는 판정하지 않는다. [`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670)
- U2: `readHistory`의 provider별 구현과 상태 값 집합. [`reconcileOrphanedDelivery`, boot-recovery.ts L230-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245)
- U3: provider가 돌아오지 않고 agent 전용 프로세스도 아닌 경우 `starting`/`running` delivery가 닫히는 경로. [`unresolvedDeliveries`, mailbox-store.ts L2260-L2264](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/mailbox-store.ts#L2260-L2264)
- 새 agent 생성 경로가 `DEFAULT_AGENT_ACCESS`와 다른 값을 쓰는지, sandbox와 confinement가 실제로 차단하는지는 읽기만 했고 실행 증거가 없다.
