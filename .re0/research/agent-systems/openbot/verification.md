# OpenBot 보고서 독립 검증

## 범위와 방법

대상은 `nightly-labs/openbot` 고정 커밋 `5a3d08067ccda426ca16b05830ba5030f1555110`의 `report.md`, `architecture.md`와 부속 `architecture-deps.json`, `architecture-deps.mjs`뿐이다. 첫 명령으로 `git -C /Users/devkade/src/lab/supervisor-bot/openbot rev-parse HEAD`를 실행해 위 SHA와 정확히 같음을 확인했고, `git status --short`는 deps 재현 뒤에도 0줄이었다. 체크아웃에서는 읽기(`git grep`, `git ls-files`, 파일 읽기)만 했고 설치, 빌드, 테스트, 저장소 스크립트 실행은 하지 않았다. 셸에 `rg`가 없어 검색은 읽기 전용인 `git grep`으로 했다. 증거는 이 체크아웃의 소스, 문서, 설정, 테스트에서만 가져왔고 웹이나 외부 문서는 쓰지 않았다. 입력 4개 문서는 수정하지 않았다.

증거는 세 종류로 나눠 적는다. 표의 비고에서 **[문서]**는 문서나 주석이 밝힌 의도, **[경로]**는 실제 호출 체인을 읽은 결과, **[테스트]**는 읽은 테스트가 단언하는 내용이다. 테스트는 읽기만 했고 실행하지 않았다.

상태 표기: **확인** = 인용한 구현, 문서가 주장의 범위에서 직접 뒷받침한다. **반박** = 소스가 주장과 다른 사실을 보인다. **한정** = 핵심은 맞지만 일반화나 중요한 조건, 링크 불일치가 있다. **미해결** = 읽은 경로만으로 판정할 수 없다. "확인되지 않음"은 읽은 경로 안의 결과이며 저장소 전체에 없다는 뜻이 아니다.

판정 수: 행 69개 중 **확인** 46, **반박** 5, **한정** 13, **미해결** 5. 반박 행은 V4, E12, T11, S5, S7이다.

비고 열의 `FR#`, `FA#`는 아래 "수정 권고"의 항목 번호다. `FR`은 report.md, `FA`는 architecture.md에 적용한다.

## 주요 주장 판정

### 1. 보고서 "독립 검증이 특히 필요한 5개 주장"

| # | 주장 | 판정 | 증거 | 비고 |
|---|---|---|---|---|
| V1 | 재시작 뒤 작업 재실행이 없다 | **한정** | [`recoverPersistedTurns`, boot-recovery.ts L283-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L283-L328); [`reconcileOrphanedDelivery`, boot-recovery.ts L230-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245); [`initialize`, agent-service.ts L3358-L3389](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L3358-L3389); [`RoutineScheduler.resumePendingRuns`, routine-scheduler.ts L794-L802](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/routine-scheduler.ts#L794-L802); [`pendingRunRows`, routine-store.ts L579-L582](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/routine-store.ts#L579-L582); [`ChannelRoutineScheduler.resumePendingRuns`, channel-routine-scheduler.ts L300-L320](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-routine-scheduler.ts#L300-L320); [`ChannelService.recover`, channel-service.ts L1610-L1650](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L1610-L1650) | [경로] 시작 중이던 turn은 `interrupted`로 닫히고, 확정 결과가 없는 delivery는 `interrupted`로 정산되며 다시 보내지 않는다(주석 "never replay side effects"). `ChannelService.recover`도 확정 결과 없는 assignment를 `interrupted`, task를 `paused`로 두고 "Check its work before you resume" 오류를 붙인다. 그러나 `AgentService.initialize`는 provider 시작 뒤 `resumePendingRuns()`를 agent 루틴과 채널 루틴에 호출한다. `pendingRunRows`는 "created but never got a handle" 상태의 queued run이라, 이런 run은 재시작 뒤 처음 enqueue된다. 채널 루틴은 request id가 있는 run이면 같은 command를 다시 발행하고 receipt가 이를 no-op으로 만든다고 주석이 적는다. 따라서 "재실행 없음"은 시작된 turn과 delivery에 한정된다. FR1 |
| V2 | acceptance criteria를 판정하는 경로가 없다 | **확인** | [`channel_result`, channel-service.ts L2170-L2191](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2170-L2191); [handoff validation, channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225); [`Expected result:` 줄, channel-history.ts L231](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-history.ts#L231-L231) | [경로] `git grep expectedResult`(src, packages, apps, remote의 비테스트 파일) 결과는 타입, 스키마 선언, 기본 문구(channel-service.ts L603), 입력 검증, task 저장, 담당자 프롬프트 줄뿐이다. `channel_result` 텍스트와 비교하는 코드는 이 범위에서 확인되지 않음. `expectedResult`는 비교 기준이 아니라 담당자에게 `Expected result:` 줄로 전달되는 지시문이다. [테스트] `*.test.ts(x)`에서 channel_assign, channel_transfer, channel_result, channel-service 문자열은 확인되지 않음. 저장소 전체 부재 주장은 아니다. |
| V3 | 공유 agent DB는 host 하나만 열고 authorizer 경계가 성립한다 | **확인** | [file header, agent-database-host.ts L1-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6); [`authorize`, agent-database-host.ts L75-L119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L119); [`execute`, agent-database-host.ts L320-L346](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L320-L346); [`parentPort`/stdio 분기, agent-database-host.ts L388-L405](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L388-L405); [`#tablesNotOwnedBy`, agent-tables.ts L219-L231](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-tables.ts#L219-L231); [`new DatabaseSync(indexPath)`, claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178); [`new DatabaseSync(this.path)`, database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66); [DB host 규칙, AGENTS.md L71-L74](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/AGENTS.md#L71-L74) | [경로] `src`, `packages` 비테스트 코드에서 `new DatabaseSync(`는 host L135(요청의 `databasePath`), database-core.ts L66(`openbot.db`), claude-history.ts L178(임시 색인) 세 곳뿐이다. agent 공유 DB 경로를 여는 곳은 host 하나다. authorizer는 ATTACH/DETACH 거부, PRAGMA 허용 목록, `openbot_metadata` 쓰기는 `provisioning` 중만 허용, 남의 테이블 DROP/ALTER 거부이며, 행 수정은 모든 agent가 할 수 있다고 주석(L99-L100)이 적는다. `protectedTables`는 요청마다 `#tablesNotOwnedBy(agentId)`로 만들어 host가 요청 시작에 설정하고 종료에 해제한다. 요청은 `accept`, `handle`, `runtime.runSync`로 한 건씩 동기 처리되고 L325 주석이 비동기 작업을 금한다. 모듈 전역 `provisioning`이 요청 사이에 섞일 경로는 읽은 범위에서 확인되지 않음. [문서] `src/backend/AGENTS.md`도 같은 설계 의도를 적는다. 실행으로 거부 동작을 확인하지는 않았다. |
| V4 | agent 격리: 문서는 `danger-full-access`, `approvalPolicy: never`로 돈다고 하고, workspace나 credential을 강제로 나누는 코드는 없으며, macOS confinement는 일부 실행기의 예외 경로다 | **반박** | [`Current security model`, SECURITY.md L31-L35](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35); [turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778); [thread 시작 인자, thread-lifecycle.ts L579-L581](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/thread-lifecycle.ts#L579-L581); [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183); [`DEFAULT_AGENT_ACCESS`, ipc-agents.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L37-L37); [`workspaceAccessEnforced`, ipc-agents.ts L82-L90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L82-L90); [`codexSandboxMode`, workspace-sandbox.ts L6-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/workspace-sandbox.ts#L6-L18); [`#ownProcessFor`, provider-runtime.ts L2179-L2189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-runtime.ts#L2179-L2189); [`confineSpawnTarget` 호출, grok-client.ts L30-L33](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/grok-client.ts#L30-L33); [process-confinement 주석, process-confinement.ts L8-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/process-confinement.ts#L8-L18) | [문서] SECURITY.md 인용은 정확하다. [경로] 그러나 실제 turn과 thread 시작 인자는 `approvalPolicy: "on-request"`이고, `"never"`는 `profileGeneration` read-only 세션에만 있다. 기본 access는 `"full"`이라 기본값은 `danger-full-access`가 맞다. agent별 `access: "workspace"`를 고르면 Codex는 `workspace-write`와 writable roots(agent의 `workspacePath`, shared 폴더, 임시 폴더), Claude는 자체 sandbox, Grok, OpenCode 등은 macOS 전용 OS sandbox 프로세스로 제한된다. 주석에 따르면 읽기와 네트워크는 열려 있고 workspace 밖 쓰기는 승인을 묻는다. 즉 macOS confinement는 "일부 실행기의 예외"가 아니라 실행기별 구현 중 하나다. credential은 `providerAccountId`가 있는 agent에 한해 전용 provider 프로세스가 뜨며 강제 분리는 아니다. 실제 OS 수준 차단 동작은 실행하지 않아 확인하지 않았다. FR4 |
| V5 | provider 손실 뒤 `keepRecoverable` turn의 종료와 정산 재시도 | **한정** | [`onProviderLost`, agent-service.ts L671-L682](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L671-L682); [`onAgentClientLost`, agent-service.ts L692-L719](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L692-L719); [`interruptTurnsOf`, turn-lifecycle.ts L371-L419](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/turn-lifecycle.ts#L371-L419); [`catchCause` mark 유지, boot-recovery.ts L157-L172](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L157-L172); [`unresolvedDeliveries`, mailbox-store.ts L2260-L2264](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/mailbox-store.ts#L2260-L2264); [`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670) | [경로] 보고서가 적은 경로는 맞다. 추가로 `onAgentClientLost`(agent 전용 프로세스 손실)는 provider ready를 기다리지 않고 즉시 `reconcileUnresolvedDeliveries`와 drain을 돌린다. `keepRecoverable` turn은 `#runningTurns`에서 지워지되 끝나지 않고, 주석상 delivery 복구가 provider history를 읽어 닫는다. 정산 실패 mark는 다음 정산 호출 때 재시도되며, 횟수 상한은 L140-L173에서 확인되지 않음. `unresolvedDeliveries`는 `starting`/`running`만 돌려준다. 남은 미해결: provider가 돌아오지 않고 agent 전용 프로세스도 아닌 경우 이 delivery가 닫히는 경로(U3). FR9 |

### 2. 보고서 증거 원장 14행

| # | 주장 (원장 claim) | 판정 | 증거 | 비고 |
|---|---|---|---|---|
| E1 | 재시작 시 활성 turn을 `interrupted`로 닫고 재실행하지 않는다 | **확인** | [`recoverPersistedTurns`, boot-recovery.ts L283-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L283-L328); [`interrupted-by-restart` 정리, conversation-writer.ts L574-L581](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/conversation-writer.ts#L574-L581) | [경로] 활성 turn 해제, 미응답 질문 `expired`, streaming 메시지 `interrupted`, 백그라운드 subagent 중지, `turn.interrupted-by-restart` 기록, 같은 thread의 `running` 행 `interrupted`가 모두 확인된다. "재실행 없음"은 turn과 delivery 정산에 한정되며 루틴 run은 V1 참조. FR1 |
| E2 | 미확정 delivery는 이력 확인 실패 시 `interrupted`로 정산, side effect replay 금지 | **확인** | [`reconcileOrphanedDelivery`, boot-recovery.ts L175-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L175-L245) | [경로] client나 session이 없거나 `readHistory`가 없거나 이력이 읽히지 않으면 `interrupted`, turn을 찾아 상태가 completed/failed면 그 상태로 정산한다. L244 주석 "never replay side effects". 실패 사유 문구가 "recovered Codex turn failed"라 읽은 상태 값은 Codex 형태 기준이다. `readHistory`의 provider별 구현은 읽지 않았다(U2). |
| E3 | provider ready 시 정산 → 채널 복구 → backfill → drain 순서 | **한정** | [`onProvidersReady`, agent-service.ts L633-L670](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L633-L670) | [경로] 순서는 `endWorkOfGoneTasks`, `reconcileUnresolvedDeliveries`, `channels.recover`, `#channelRoutines.reconcileAll()`(L659, 보고서에 없음), `backfillProviderHistory` fork다. 각 단계 실패는 보고만 하고 뒤 단계를 막지 않으며(L648 주석), 끝에서 `Effect.ensuring`으로 모든 agent의 drain을 예약한다. FR2 |
| E4 | 자동 결과 회신은 한 번, `expectsReply: false` | **확인** | [auto-result relay, turn-lifecycle.ts L1362-L1391](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/turn-lifecycle.ts#L1362-L1391) | [경로] `idempotencyKey: auto-result:<turn>:<msg>`와 `expectsReply: false`가 확인된다. 건너뛰는 조건은 원 요청자 없음, 요청자가 자기 자신, 회신 불요(`!expectsReply`), 이미 회신함, 같은 turn에서 이미 수신자에게 보냄의 다섯 가지다. 보고서는 이 중 둘만 적었다. |
| E5 | `expectedResult`는 길이만 검사 | **한정** | [handoff validation, channel-service.ts L2209-L2225](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225); [`Expected result:` 줄, channel-history.ts L231](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-history.ts#L231-L231) | [경로] `expectedResult`는 공백이 아닌 문자열이며 100,000자 이하인지만 검사한다는 점은 맞다. 같은 함수가 수신자가 사용 가능한 멤버인지, 자기 자신이 아닌지, source message가 존재하는지, root task가 있는지, resources(64개 이하, 4096자 이하)와 dependencies가 유효한지도 검사한다. 보고서 본문 문장 "요구하고 길이만 검사한다"는 과장이다. FR3 |
| E6 | 할당 상한 도달 시 하위 task 일시정지 | **확인** | [assignment limit, channel-service.ts L2234-L2252](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2234-L2252); [`CHANNEL_ASSIGNMENT_LIMIT`, ipc-chat-channels.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L16-L16) | [경로] 하위 task를 `paused`로 바꾸고 `interruptTasks`를 호출한 뒤 `accepted: false`를 돌려준다. 원장의 "상한 값 미확인"은 해소된다: `CHANNEL_ASSIGNMENT_LIMIT = 8`. FR3 |
| E7 | 회신 확인은 prompt 지시 | **확인** | [developer instructions, developer-instructions.ts L253-L254](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254) | [문서] L254가 "Check that a teammate's reply answers your request; when a key part is missing, ask one focused follow-up"을 적는다. prompt 문구이며 모델 준수 여부는 확인할 수 없다. |
| E8 | interrupt는 위임자만 가능 | **확인** | [`AgentInterruptTool` 주석, agent-interrupt-tool.ts L41-L49](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L41-L49); [채널 task 거부, `ownedBy`, agent-interrupt-tool.ts L95-L103](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L95-L103) | [경로] 채널 assignment에 묶인 delivery나 실행 thread의 active turn이면 거부하고, `ownedBy(deliveries, callerAgentId)`가 아니면 거부한다. 주석은 사용자, 루틴, 채널, 다른 agent가 시작한 turn과 자기 자신 지정을 거부한다고 적는다. 테스트는 `*.test.ts(x)`에서 확인되지 않음. |
| E9 | 공유 agent DB는 자식 프로세스만 연다 | **확인** | [file header, agent-database-host.ts L1-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6); [`new DatabaseSync`, agent-database-host.ts L135](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L135-L135); [`new DatabaseSync(indexPath)`, claude-history.ts L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L178-L178); [`new DatabaseSync(this.path)`, database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66) | [문서] 헤더가 "the only thing in OpenBot allowed to open the shared agent database"라고 적는다. [경로] `src`, `packages` 비테스트 코드의 세 `new DatabaseSync(` 중 agent DB 경로를 여는 것은 host 하나다(V3). 원장의 "다른 열기 경로는 전수 검색하지 않음"은 이 범위에서 해소된다. |
| E10 | authorizer가 ATTACH 거부, 남의 테이블 DROP/ALTER 거부 | **확인** | [`authorize`, `tableOwnedByAnother`, agent-database-host.ts L75-L119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L75-L119) | [경로] 확인된다. 읽기만 했고 SQLite 동작을 실행해 보지 않았다. |
| E11 | `dispatch` 실패 시 전부 롤백 | **확인** | [`dispatch`, database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166); [`rolls back events, projections, and receipts as one transaction`, openbot-database.test.ts L281-L307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307) | [경로] `BEGIN IMMEDIATE`, 이벤트 append, `project`, receipt insert, `COMMIT`/`ROLLBACK`이 한 함수에 있고 이미 열린 트랜잭션이면 바깥이 소유한다. [테스트] projection이 throw하면 이벤트 수와 receipt 수가 0임을 단언한다(읽기만 함). 이벤트가 남지 않는 command는 receipt를 남기지 않는다(L143-L146). |
| E12 | agent는 full access, approval never로 동작 | **반박** | [turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778); [thread 시작 인자, thread-lifecycle.ts L579-L581](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/thread-lifecycle.ts#L579-L581); [`codexSandboxMode`, workspace-sandbox.ts L6-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/workspace-sandbox.ts#L6-L18); [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183); [`DEFAULT_AGENT_ACCESS`, ipc-agents.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L37-L37) | [문서] SECURITY.md L33-L34는 그렇게 적는다. [경로] 소스의 turn, thread 시작 인자는 `approvalPolicy: "on-request"`이고 `"never"`는 read-only profile 생성 세션뿐이다. `access` 기본값은 `"full"`이지만 agent별로 `"workspace"`를 고르면 `workspace-write`로 제한된다. 원장은 근거 종류를 "문서"로 표시했으나 claim 문장 자체는 런타임 동작을 단정한다. FR4 |
| E13 | teardown 단계는 timeout 후 취소 없이 방치 | **확인** | [`#runStep`, teardown-registry.ts L117-L140](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140) | [경로] L123 주석 "The step is abandoned, not cancelled: it keeps running, but the steps after it no longer wait". 실행 확인은 없다. |
| E14 | IPC sender 검사가 decode 앞 | **확인** | [`handleTrusted`, trusted-ipc.ts L135-L151](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L151); [`rejects a request from an untrusted renderer ...`, trusted-ipc.test.ts L48-L58](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.test.ts#L48-L58) | [경로] `isTrustedRendererUrl(event.senderFrame?.url)` 검사가 `decode(payload)`보다 앞에 있다. [테스트] untrusted 요청이 throw하고 handler가 0번 실행됨을 단언한다. 이 테스트는 decode가 실행되지 않았음까지는 단언하지 않는다(읽기만 함). |

### 3. 보고서 본문의 그 외 주장

| # | 주장 | 판정 | 증거 | 비고 |
|---|---|---|---|---|
| B1 | agent 실행기는 별도 gateway 데몬이 아니라 Electron main 안의 `AgentService`다 | **확인** | [`new AgentService`, application-services.ts L1618](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1618-L1618); [`createApplicationServices`, index.ts L1096](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096) | [경로] `AgentService` 생성이 `src/main/application-services.ts`에 있다. 독립 gateway 프로세스 부재는 읽은 경로 한정이다. |
| B2 | 원격 host로 보내는 메시지는 IPC handler에서 `remoteTaskRequest`로 갈라진다 | **한정** | [`sendMessage`, agent-handlers.ts L570-L590](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590) | [경로] `remote` 분기는 `input.taskId`가 있을 때만 `remoteTaskRequest`(agent-tasks-v1, 텍스트만)이고, 없으면 `TEAM_API_ROUTES.agent.messages`로 POST한다. FR7 |
| B3 | 용어 "profile"은 개발용 `DevelopmentProfile`과 worktree 해시 userData 이름 선택이다 | **한정** | [`developmentUserDataName`, development-profile.ts L35-L42](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-profile.ts#L35-L42); [`ProfileSave`, profile-save.ts L32-L33](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-save.ts#L32-L33); [`browserProfileId`, ipc-agents.ts L243-L247](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L243-L247) | [경로] 개발 profile 서술은 맞다. 그러나 저장소는 "profile"을 agent profile(`SaveAgentProfileInput`, `ProfileSave`)과 browser profile 의미로도 쓴다. 용어표가 하나의 의미만 적는다. FR5 |
| B4 | lane은 agent의 자기 chat 또는 task 하나 | **확인** | [`laneOf`, boot-recovery.ts L146-L150](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L146-L150) | [경로] 주석과 키(`recipientAgentId` + `taskIdForDelivery`)가 일치한다. |
| B5 | "supervisor"는 `AgentDatabaseSupervisor`만 쓴다 | **한정** | [`AgentDatabaseSupervisor` 생성, application-services.ts L1468](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1468-L1468); [dev 빌드 주석, application-services.ts L2927](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L2927-L2927); [dev stack 주석, development-runtime-directory.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-runtime-directory.ts#L37-L37) | [경로] `AgentDatabaseSupervisor`는 맞다. 다만 dev 스택에는 supervisor pid(`OPENBOT_DEV_STACK_ID`)라는 별개의 쓰임이 있다. 어느 쪽도 결과를 판정하는 evaluator는 아니다. FR6 |
| B6 | 채널 도구 호출은 `operationId` receipt로 중복을 막는다 | **확인** | [`commandResult` receipt, channel-service.ts L2167-L2169](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2167-L2169) | [경로] `tool:<turnId>:<callId>` 키의 receipt가 있으면 `accepted: true`를 바로 돌려준다. |
| B7 | assign/transfer 저장 후 `wake`하고 "End your turn while waiting"을 돌려준다 | **한정** | [assign/transfer, channel-service.ts L2270-L2322](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2270-L2322) | [경로] 지시 문구는 assign만 "End your turn while waiting for required results."이고 transfer는 "Ownership has transferred. End this turn."이다. 나머지 서술(assign은 새 하위 task와 부모 dependencies, transfer는 `ownerAgentId` 변경)은 맞다. FR3 |
| B8 | `DatabaseCore`와 `dispatch`가 이벤트, projection, receipt를 한 트랜잭션으로 쓴다(링크 L57-L66) | **한정** | [`DatabaseCore.initialize`, database-core.ts L57-L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L57-L66); [`dispatch`, database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166) | 내용은 맞으나 인용 범위가 `dispatch`가 아니라 생성자와 `initialize`다. `dispatch`는 L108-L166. FR8 |
| B9 | `TraceFile`은 NDJSON, 2MB 두 파일, 버퍼 4,096줄 초과 시 버림 | **확인** | [`TraceSpan` / limits, trace-file.ts L9-L34](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trace-file.ts#L9-L34) | [경로] `trace.ndjson`, `MAX_FILE_BYTES` 2MB, 주석 "Two files at most", `MAX_BUFFERED_LINES = 4096`이며 초과 시 새 span을 버린다고 주석이 적는다. |
| B10 | 채널 `leadAgentId`는 멤버 중 하나여야 한다는 검증뿐이다 | **확인** | [채널 shape 검증, ipc-chat-channels.ts L183-L189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L183-L189) | [경로] `leadAgentId === null`도 허용된다는 점이 보고서에 빠져 있다. 감독자 전용 역할 타입은 읽은 경로에서 확인되지 않음. |
| B11 | `SignalIngress.acquire`는 플랫폼별 보유 수를 세고 첫 보유 때 소켓을 연다 | **확인** | [`acquire`, signal-ingress.ts L209-L216](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/signal-ingress.ts#L209-L216) | [경로] `#held() === 1 && #webhookHolders === 0`이면 소켓을 열고, 그렇지 않고 이 플랫폼이 처음 보유되면 `reconnect()`로 경로를 다시 요청한다(L213-L214 주석: webhook이 이미 소켓을 쥘 수 있다). |
| B12 | "Workspace only" agent는 macOS에서만 OS sandbox 안의 provider 프로세스로 뜬다 | **확인** | [process-confinement 주석, process-confinement.ts L8-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/process-confinement.ts#L8-L18); [`#ownProcessFor`, provider-runtime.ts L2179-L2189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-runtime.ts#L2179-L2189); [`confineSpawnTarget` 호출, grok-client.ts L30-L33](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/grok-client.ts#L30-L33) | [문서] macOS만 지원, Linux, Windows에서는 프로세스가 시작되지 않는다는 주석. [경로] `confined`는 `workspaceAccessEnforced(agent)`이고 provider descriptor의 `workspaceEnforcement`가 `"confined-process"`일 때만 켜진다. 보고서가 "실제 적용 코드는 읽지 않았다"고 한 부분이 이 경로로 이어진다. |
| B13 | IPC 신뢰 판정은 URL origin 기반이고 모든 창이 origin 하나를 공유한다는 한계를 주석이 인정한다 | **확인** | [trusted-ipc 주석, trusted-ipc.ts L33-L38](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L33-L38) | [문서] "every window of the app shares one origin". |
| B14 | 공유 agent DB는 SIGKILL로 멈출 수 있도록 자식 프로세스로 분리되어 있다 | **확인** | [file header, agent-database-host.ts L1-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6) | [문서] 헤더가 같은 이유를 적는다. 보안 격리나 RAM 수치 보장은 아니라는 보고서의 한정도 맞다. |
| B15 | 직접 확인한 테스트 두 개의 단언 | **확인** | [롤백 테스트, openbot-database.test.ts L281-L307](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307); [untrusted 거부 테스트, trusted-ipc.test.ts L48-L58](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.test.ts#L48-L58) | [테스트] 두 단언 모두 보고서 서술과 일치한다(읽기만 함). |
| B16 | 복구, 위임, 종료 수명 주기용 테스트를 찾지 못했다 | **확인** | (테스트 파일 내용 검색, 링크 없음) | `git grep`을 `*.test.ts(x)`로 한정해 `reconcileUnresolvedDeliveries`, `recoverPersistedTurns`, `interrupted-by-restart`, `BootRecovery`, `boot-recovery`, `channel_assign`, `channel_transfer`, `channel_result`, `channel-service`, `interrupt_agent`, `agent-interrupt-tool`, `resumePendingRuns`, `routine-scheduler`, `TeardownRegistry`, `teardown-registry`, `CHANNEL_ASSIGNMENT_LIMIT`를 각각 검색했고 모두 0건이었다. 같은 검색식이 알려진 테스트 문구(`rolls back events, projections`)는 찾았다. 읽은 범위 안의 결과이며 `scripts/`의 e2e 파일은 검색하지 않았다. |
| U1 | 재시작 뒤 queued delivery가 drain으로 시작된다 | **미해결** | [`scheduleDrain` 예약, agent-service.ts L664-L667](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L664-L667) | [경로] `onProvidersReady`가 모든 agent의 `scheduleDrain`을 예약한다. drain이 queued delivery를 시작하는 본문은 읽지 않았다. 보고서의 "메시지 재전달 확인되지 않음"과 충돌할 수 있다. |
| U2 | `readHistory`의 provider별 구현과 상태 값 | **미해결** | [`reconcileOrphanedDelivery` 호출부, boot-recovery.ts L185-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L185-L245) | 호출부만 읽었다. 본문은 provider별로 흩어져 있어 읽지 않았다. |
| U3 | provider가 끝내 돌아오지 않고 agent 전용 프로세스도 아닌 경우의 `starting`/`running` delivery 종결 | **미해결** | [`unresolvedDeliveries`, mailbox-store.ts L2260-L2264](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/mailbox-store.ts#L2260-L2264) | 닫는 경로를 찾지 못했으나 전수 탐색하지 않았다. 사용자 중지 경로 등은 읽지 않았다. |

## architecture.md 판정

### 4. 프로세스 topology 표 (9행)와 프로세스 목록

| # | 주장 | 판정 | 증거 | 비고 |
|---|---|---|---|---|
| T1 | renderer → preload: contextBridge `window.openbot` | **확인** | [`exposeInMainWorld`, index.ts L1286](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L1286-L1286) | [경로] `contextBridge.exposeInMainWorld("openbot", openbotApi)` 호출 줄이다. |
| T2 | preload → main: Electron IPC invoke/on | **확인** | [`invoke`/`listen`, index.ts L317-L324](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/preload/index.ts#L317-L324); [`handleTrusted`, trusted-ipc.ts L135-L136](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L136) | [경로] `ipcRenderer.invoke(...).then(decode)`, `ipcRenderer.on`, `ipcMain.handle`이 확인된다. |
| T3 | main → agent-database-host: utilityProcess + parentPort | **확인** | [`utilityProcess.fork`, agent-database-host-process.ts L12-L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L12-L16); [전송 주석, agent-database-host.ts L365-L373](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L365-L373); [`parentPort` 분기, agent-database-host.ts L388-L405](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L388-L405) | [경로] fork는 확인된다. host는 `process.parentPort`가 있으면 그 포트로, 없으면(테스트 구동) stdio 줄 단위 JSON으로 통신한다. 표의 "parentPort"는 packaged 앱 경로에 맞다. |
| T4 | backend(main) → codex app-server: spawn, stdio (다이어그램 라벨 "stdio JSON-RPC") | **한정** | [`spawn`, app-server-client.ts L90-L97](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97); [`RpcError`/`RpcMessage` 처리, app-server-client.ts L316-L328](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L316-L328) | [경로] `spawn(..., { stdio: ["pipe","pipe","pipe"] })`는 확인된다. 그러나 `app-server-client.ts`에 "JSON-RPC"라는 문자열이 없고 `RpcMessage`, `RpcError` 타입만 보인다. wire format은 읽지 않았다. FA7 |
| T5 | backend(main) → ACP agent CLI: spawn, stdio ACP | **확인** | [`spawn`, acp-connection.ts L80-L89](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L89); [`ndJsonStream`, acp-connection.ts L110-L119](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L110-L119) | [경로] `spawn`과 `child.stdout.pipe(limitLineLength(...))`, `ndJsonStream`이 확인된다. |
| T6 | renderer/mobile → Signal: WSS `/v1/signal` | **확인** | [`.ws("/v1/signal")`, app.ts L358](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/app.ts#L358-L358); [Flow, README.md L8-L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L8-L16); [`new WebSocket(state.signalUrl)`, remote-peer.ts L849](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/team-client/src/remote-peer.ts#L849-L849); [`signalUrl: ticket.signalUrl`, remote-directory.ts L539](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/team-client/src/remote-directory.ts#L539-L539) | [경로] 서버 route가 확인된다. 클라이언트는 `team-client`의 `new WebSocket(state.signalUrl)`이고 URL은 ticket이 준다. 클라이언트에는 `/v1/signal` 리터럴이 없다. 표는 서버 쪽 링크만 건다. |
| T7 | client → host: WebRTC data channel `rpc`/`events`/`files`/`desktop` | **확인** | [`createDataChannel` 4개, team-webrtc.ts L458-L461](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/renderer/src/features/team/team-webrtc.ts#L458-L461); [README 채널 목록, README.md L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L15-L15) | [경로] 코드는 4개를 만든다. [문서] README는 3개(`rpc`, `events`, `files`)만 적는다. 표는 코드 기준이라 맞다. |
| T8 | main → 원격 host API: HTTP fetch | **확인** | [`#client.fetch`, remote-server-manager.ts L1596](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/remote-server-manager.ts#L1596-L1596) | [경로] 확인된다. |
| T9 | auth-api → D1/R2: Worker binding | **확인** | [`d1_databases`/`r2_buckets`, wrangler.jsonc L67-L90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/wrangler.jsonc#L67-L90) | [경로] D1 `DB`, R2 `AVATARS`, `SKILLS`, `SITES`가 확인된다. |
| T10 | Electron main이 서비스를 조립하고 backend가 in-process로 돈다 | **확인** | [`createApplicationServices`, index.ts L1096](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096); [`new AgentService`, application-services.ts L1618](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1618-L1618) | [경로] 조립 지점이 확인된다. deps JSON의 `src/main -> src/backend` 273 edges와도 맞는다. |
| T11 | "utilityProcess 2종"(agent database host, voice speech host) | **반박** | [`utilityProcess.fork` (transcription host), voice-transcription-host-process.ts L12](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L12); [`utilityProcess.fork` (speech host), voice-speech-host-process.ts L9](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-speech-host-process.ts#L9-L9); [`utilityProcess.fork` (database host), agent-database-host-process.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/agent-database-host-process.ts#L16-L16) | [경로] `src/main`에 `utilityProcess.fork`를 쓰는 host 프로세스가 3개다. 세 번째는 `voice-transcription-host`이며 문서와 다이어그램에 없다. FA1 |
| T12 | Signal 서비스: Bun, `WSS /v1/signal`과 health `Bun.serve` | **확인** | [`.ws("/v1/signal")`, app.ts L358](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/app.ts#L358-L358); [`Bun.serve`, index.ts L366](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/api/src/index.ts#L366-L366) | [경로] 확인된다. |
| T13 | Cloudflare Workers: auth-api(D1, R2)와 site-router(R2) | **확인** | [auth-api bindings, wrangler.jsonc L67-L90](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/wrangler.jsonc#L67-L90); [site-router `r2_buckets`, wrangler.jsonc L19-L23](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/site-router/wrangler.jsonc#L19-L23) | [경로] 확인된다. |
| T14 | self-hosted/hosted: 같은 앱을 Docker로, `OPENBOT_HOSTED_SERVER=1`이면 hosted 모드 | **확인** | [`services.openbot`, compose.yaml L7-L21](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L7-L21); [`takeHostedServerEnvironment`, hosted-server-bootstrap.ts L33-L41](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/hosted-server-bootstrap.ts#L33-L41) | [경로] packaged, linux, `OPENBOT_HOSTED_SERVER === "1"` 조건이 확인된다. |
| T15 | mobile은 `team-client`를 94번 import하고 `apps/mobile/src`에서 `RTCPeerConnection`은 확인되지 않음 | **확인** | [`createPeerConnection`, remote-peer.ts L1092-L1093](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/team-client/src/remote-peer.ts#L1092-L1093); [mobile README, README.md L135-L137](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/mobile/README.md#L135-L137) | [경로] `team-client`에 `new RTCPeerConnection`이 있다. `git grep RTCPeerConnection -- apps/mobile`은 README 한 줄뿐이다. [문서] README는 숨은 Expo DOM component가 브라우저 `RTCPeerConnection`을 소유한다고 적는다. import 94는 deps JSON과 일치한다. |
| T16 | 다이어그램 간선 `M → AUTH`(라벨 HTTPS), `AUTH → SIG`(라벨 revocation outbox) | **한정** | [README Flow 1-2, README.md L10-L11](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L10-L11); [disconnect outbox 주석, remote-control-plane.ts L1700-L1701](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/src/server/remote-control-plane.ts#L1700-L1701) | [문서] 앱이 Cloudflare API로 로그인한다는 서술(README)과 auth-api의 disconnect outbox 주석은 확인된다. main에서 auth-api를 부르는 호출 지점과 outbox를 Signal에 전달하는 호출 지점은 이 간선에 링크가 없고 이번에도 찾지 못했다. FA6 |
| T17 | Signal은 DB 없음, 잠든 hosted server용 메신저 이벤트만 최대 10분 메모리 큐 | **확인** | [Signal 저장소 서술, README.md L18-L21](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L18-L21) | [문서] README 문장 그대로다. 코드 수준 확인은 하지 않았다. |
| T18 | self-hosted 컨테이너 volume `openbot-data:/data` | **확인** | [volumes, compose.yaml L20-L27](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L20-L27) | [경로] 확인된다. |

### 5. architecture.md의 그 외 주장

| # | 주장 | 판정 | 증거 | 비고 |
|---|---|---|---|---|
| S1 | 컴포넌트 지도: 17 units의 files/LOC와 진입점 | **확인** | (로컬 `architecture-deps.json` 대조, 링크 없음) | 17개 unit 전부의 files, LOC가 표와 JSON에서 일치한다(예: main 418/94407, renderer 648/127753, backend 332/120438, i18n 1394/159839). 진입점 첫 항목도 일치한다. 다만 병합 행의 진입점 "`./src/index.ts` 등"은 brand(`./src/app-logo-shape.ts`)와 telemetry(`./src/browser.ts`)의 첫 항목과는 다르며 "등"으로 포괄한 것이다. |
| S2 | 의존 edge: 53개 중 4 이상 39개를 그림에, 1-3인 14개를 제외 | **확인** | (로컬 JSON 대조, 링크 없음) | JSON edges는 53개이고 4 이상 39개, 미만 14개다. mermaid 39개 값이 모두 JSON과 일치하고, 제외 목록 14개도 JSON과 일치한다. `contracts`의 out-edge는 0, renderer에서 main, backend, preload로의 edge와 backend에서 main으로의 edge는 JSON에 없고, `cycles`는 빈 배열이다. |
| S3 | `biome.json` `noRestrictedImports`로 경계를 강제한다 | **확인** | [renderer/ui 규칙, biome.json L147-L167](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L147-L167); [trust boundary 규칙, biome.json L172-L187](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L172-L187); [contracts 규칙, biome.json L194-L227](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L194-L227); [auth-api 규칙, biome.json L228-L240](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L228-L240) | [경로] includes와 패턴 그룹이 서술과 일치한다. lint 설정이며 실행해 본 것은 아니다. |
| S4 | `tsconfig.json` project reference, `knip.config.ts`, `docs/ARCHITECTURE.md` 목차 | **확인** | [`references`, tsconfig.json L3](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/tsconfig.json#L3-L3); [`ignoreDependencies`, knip.config.ts L67](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/knip.config.ts#L67-L67); [목차, ARCHITECTURE.md L7-L11](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docs/ARCHITECTURE.md#L7-L11) | knip 줄은 `ignoreDependencies: [` 시작 줄이라 "사용되지 않는 의존 탐지 설정"의 근거로는 약하다. 나머지는 맞다. |
| S5 | backend 안에서 SQLite를 여는 지점이 `database-core`와 database host 두 곳이다 | **반박** | [`new DatabaseSync(indexPath)`, claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178); [`new DatabaseSync(this.path)`, database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66); [`new DatabaseSync`, agent-database-host.ts L135](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L135-L135) | [경로] `src/backend`의 비테스트 `new DatabaseSync(`는 세 곳이다. 세 번째 `claude-history.ts`는 `indexDirectory ?? tmpdir()` 아래 스레드별 `.sqlite` 색인을 연다. 저장소라기보다 임시 색인이지만 "두 곳"은 틀리다. FA3 |
| S6 | `apps/slack-app`, `discord-app`, `telegram-app`에는 manifest와 README만 있다 | **한정** | [`manifest.json`, manifest.json L1-L3](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/slack-app/development/manifest.json#L1-L3) | `git ls-files` 결과: slack-app은 `development/manifest.json`, `production/manifest.json`, `.slack/*.json`, `.slack/.gitignore`, `README.md`, `LAUNCH.md`. discord-app, telegram-app은 `README.md`만 있고 manifest가 없다. FA4 |
| S7 | 구조적 특징 1: 분리된 것은 DB host와 speech host뿐이다 | **반박** | [`utilityProcess.fork` (transcription host), voice-transcription-host-process.ts L12](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L12); [provider CLI `spawn`, app-server-client.ts L90-L97](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97); [ACP `spawn`, acp-connection.ts L80-L89](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L89) | [경로] T11과 같은 근거다. utilityProcess가 3개이고 provider CLI도 자식 프로세스로 따로 뜬다. 구조적 관찰("main 장애가 agent 실행에 바로 이어진다")은 "실측은 아니다"라는 단서를 이미 달았고 그대로 유효하다. FA2 |
| S8 | 구조적 특징 3: desktop, 원격 클라이언트, hosted server가 같은 바이너리다 | **확인** | [`services.openbot`, compose.yaml L7-L10](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/docker/compose.yaml#L7-L10); [hosted bootstrap, hosted-server-bootstrap.ts L33-L41](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/hosted-server-bootstrap.ts#L33-L41) | [경로] 이미지와 hosted bootstrap이 같은 앱을 가리킨다. |
| S9 | 구조적 특징 7: 메신저 통합은 별도 bot 프로세스가 아니라 Signal ingress다 | **확인** | [README 서두, README.md L3-L6](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L3-L6) | [문서] README가 예외로 Slack, Discord, Telegram을 든다. `git ls-files remote/api/src`에 `discord-gateway.ts`, `telegram.ts`, `ingress-queue.ts`가 있다. 코드 체인은 읽지 않았다. |
| S10 | 골격 시퀀스: 원격 host라면 `agent-handlers`가 `remoteTaskRequest`로 넘긴다 | **한정** | [`sendMessage`, agent-handlers.ts L570-L590](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590) | B2와 같다. `taskId`가 없으면 Team API POST다. FA5 |
| S11 | `AgentService.sendMessage` 위치와 `AgentClient`, `AcpConnection` 확장 지점 | **확인** | [`AgentService.sendMessage`, agent-service.ts L4368](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L4368-L4368); [`AgentClient`, agent-client.ts L15](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L15-L15); [`AcpConnection`, acp-connection.ts L53](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L53-L53); [`MissingClaudeSessionError` 등, agent-client.ts L115-L129](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L115-L129) | [경로] 선언 줄이 맞다. 새 CLI를 ACP flavor로 붙인다는 서술은 `acp-flavor-*.ts` 파일 목록 근거였고 읽지 않았다. |
| S12 | 시퀀스 중간 호출(AgentService에서 CLI client까지)과 이벤트 반환 채널 | **미해결** | [`AgentService.sendMessage`, agent-service.ts L4368](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L4368-L4368) | 문서도 추적하지 않았다고 밝히며, 이번 검증도 읽지 않았다. |
| S13 | `ipc-channel-coverage.test.ts`가 있다 | **미해결** | [주석, trusted-ipc.ts L137-L139](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L137-L139); [테스트 주석, trusted-ipc.test.ts L44-L46](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.test.ts#L44-L46) | 두 주석이 이 테스트가 sender 검사 이름을 단언한다고 적는다. 테스트 파일 자체는 읽지 않았다. |

## deps 재현

실행한 명령:

```text
node /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/openbot/architecture-deps.mjs /Users/devkade/src/lab/supervisor-bot/openbot > /tmp/sb-verify-openbot.json
cmp /tmp/sb-verify-openbot.json /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/agent-systems/openbot/architecture-deps.json
```

결과: 종료 코드 0, `cmp`는 출력 없이 끝났다. 두 파일은 **동일**하다(45,118 bytes, SHA-256 `11bcbf8422d7d6fad41e0313b84ec30c9645841bd8ffa9ee18f28498b984db7b`). 실행 뒤 `git status --short`는 0줄이었다.

스크립트는 실행 전에 소스로 읽었다. `readFileSync`, `readdirSync`, `statSync`, `existsSync`만 쓰고 결과는 stdout으로만 내보내며, 저장소 코드를 import하거나 실행하지 않는다. 한계는 다음과 같다.

- 재현은 같은 스크립트를 같은 체크아웃에 다시 돌린 것이라 결정성은 보이지만 측정의 정확성을 증명하지는 않는다.
- import는 정규식으로 추출하며 테스트 파일을 포함한다(JSON `notes`). `result.sha`와 `result.command`는 스크립트에 박힌 문자열이고 HEAD를 읽지 않는다.
- 정확성은 5개 edge를 `git grep`으로 따로 세어 대조했다. `src/preload -> contracts` 62, `src/backend -> i18n` 105, `auth-api -> team-client` 1, `src/backend -> telemetry` 3은 같았다. `remote-api -> contracts`는 grep 30 대 JSON 35였는데, 차이 5건은 `remote/api/src/index.ts` L44-L65의 `import("@openbot/contracts/...")` 형태의 타입 위치 동적 import로 설명된다. 나머지 48개 edge는 대조하지 않았다.

## 링크 점검

- `report.md`의 `blob/<sha>` 링크는 52개, `architecture.md`는 70개로 합계 122개다. 이 중 줄 범위 `#L<a>-L<b>` 형식 119개를 파일 존재와 줄 수에 대해 코드로 검사했다. 범위 형식이 아닌 3개(`#L254`, `#L15`, `#L53`)는 report.md의 `developer-instructions.ts`, `agent-client.ts`, `acp-connection.ts` 단일 줄 링크로, 세 줄 모두 파일 안에 있다.
- SHA는 122개 모두 `5a3d08067ccda426ca16b05830ba5030f1555110`이다. 파일이 없는 링크는 0개, 파일 끝을 넘는 범위(off-range)는 0개, 시작이 끝보다 큰 범위도 0개다.
- 범위는 유효하지만 주장을 직접 받치지 못하는 링크:
  - report.md의 `DatabaseCore.initialize`, database-core.ts L57-L66은 `dispatch` 트랜잭션 서술의 근거로 걸려 있다. `dispatch`는 L108-L166이다(B8, FR8).
  - architecture.md의 `voice-speech-host-process`, L1-L1은 주석 한 줄이며 `utilityProcess.fork` 줄은 L9다.
  - architecture.md의 `ignoreDependencies`, knip.config.ts L67-L67은 목록 시작 줄이다(S4).
  - architecture.md의 `agent-database-host.ts` L14-L14는 `import` 줄이다.
  - report.md의 `sendMessage local/remote`, agent-handlers.ts L570-L577은 `taskId` 분기까지만 보여 준다(B2).
- architecture.md에는 `#L1096-L1096` 같은 한 줄 범위가 다수 있다. 모두 호출이나 선언 줄을 정확히 가리키며 범위 오류는 아니다.
- 이 문서(verification.md)의 링크는 164개(수정 권고 FR8의 원문 인용 1개 포함)이고 서로 다른 링크가 114개다. 모두 같은 SHA이고 작성 시 코드로 줄 범위를 검사했다.

## 수정 권고

각 항목은 대상 위치, 원문, 교체문 순서다. 원문은 문서에서 그대로 옮긴 부분 문자열이고, 교체문은 그대로 붙여 넣을 수 있는 텍스트다. 교체문 안의 링크는 `https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/` 접두를 쓴다.

### report.md

**FR1** (V1, E1) 증거 원장 1행과 "독립 검증이 특히 필요한 5개 주장" 1번.

원문 (claim 칸):

```text
재시작 시 활성 turn을 `interrupted`로 닫고 재실행하지 않는다
```

교체문:

```text
재시작 시 활성 turn을 `interrupted`로 닫고, 확정 결과가 없는 delivery는 다시 보내지 않고 정산한다. handle이 없는 대기 루틴 run은 provider 시작 뒤 `resumePendingRuns`가 처음 enqueue한다
```

원문 (limit 칸):

```text
재실행 부재는 inspected paths 한정
```

교체문:

```text
재실행 부재는 turn과 delivery 정산 경로 한정. 루틴 run 재개는 [`RoutineScheduler.resumePendingRuns`, routine-scheduler.ts L794-L802](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/routine-scheduler.ts#L794-L802), [`ChannelRoutineScheduler.resumePendingRuns`, channel-routine-scheduler.ts L300-L320](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-routine-scheduler.ts#L300-L320). 재시작 뒤 queued delivery drain 본문은 미검토
```

원문 ("5개 주장" 1번):

```text
이 경로가 루틴이나 채널 task를 다시 실행하는지 확인이 필요하다.
```

교체문:

```text
검증 결과: `resumePendingRuns`는 handle이 없는 대기 루틴 run을 처음 enqueue하고, `channels.recover`는 확정 결과 없는 assignment를 `interrupted`, task를 `paused`로 두어 자동 재실행하지 않는다.
```

**FR2** (E3) 증거 원장 3행과 Recovery 표 "delivery 정산" 행.

원문 (원장 claim 칸):

```text
provider ready 시 정산 → 채널 복구 → backfill → drain 순서
```

교체문:

```text
provider ready 시 `endWorkOfGoneTasks` → delivery 정산 → `channels.recover` → `channelRoutines.reconcileAll` → backfill(fork) 순서이고, 각 단계 실패는 보고만 하며 끝에 모든 agent의 drain을 예약한다
```

원문 (Recovery 표):

```text
provider ready 후 `endWorkOfGoneTasks` → `reconcileUnresolvedDeliveries` → `channels.recover` → backfill fork, 끝에 모든 agent drain 예약
```

교체문:

```text
provider ready 후 `endWorkOfGoneTasks` → `reconcileUnresolvedDeliveries` → `channels.recover` → `channelRoutines.reconcileAll` → backfill fork, 끝에 모든 agent drain 예약(앞 단계가 실패해도 drain은 예약)
```

**FR3** (E5, E6, B7) 채널 위임 절과 증거 원장 5, 6행.

원문:

```text
`channel_assign`/`channel_transfer`는 recipient, task, `expectedResult`, source message를 요구하고 길이만 검사한다
```

교체문:

```text
`channel_assign`/`channel_transfer`는 recipient, task, `expectedResult`, source message를 요구한다. `expectedResult`는 공백이 아닌 문자열이며 100,000자 이하인지만 검사하고, 비교 기준이 아니라 담당자 프롬프트의 `Expected result:` 줄로 전달된다. 수신자가 사용 가능한 멤버인지, source message가 존재하는지, resources와 dependencies가 유효한지도 함께 검사한다
```

원문:

```text
저장 후 `wake`하고 "End your turn while waiting"을 돌려준다
```

교체문:

```text
저장 후 `wake`하고, assign은 "End your turn while waiting for required results."를, transfer는 "Ownership has transferred. End this turn."을 돌려준다
```

원문 (원장 5행 claim):

```text
`expectedResult`는 길이만 검사
```

교체문:

```text
`expectedResult`는 비어 있지 않은 100,000자 이하 문자열인지만 검사
```

원문 (원장 6행 limit):

```text
상한 값 미확인
```

교체문:

```text
상한 값은 8 ([`CHANNEL_ASSIGNMENT_LIMIT`, ipc-chat-channels.ts L16](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L16-L16))
```

**FR4** (V4, E12) 격리 서술. 반박 항목이다.

원문 (원장 12행 claim):

```text
agent는 full access, approval never로 동작
```

교체문:

```text
SECURITY.md는 agent가 `danger-full-access`, `approvalPolicy: never`로 돈다고 적는다
```

원문 (원장 12행 limit):

```text
런타임 설정 미확인
```

교체문:

```text
소스의 turn과 thread 시작 인자는 `approvalPolicy: "on-request"`이고 `"never"`는 read-only profile 생성 세션에만 있다([turn 시작 인자, drain-scheduler.ts L775-L778](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [profile 생성 세션, profile-generation.ts L182-L183](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/profile-generation.ts#L182-L183)). 기본 access는 `full`([`DEFAULT_AGENT_ACCESS`, ipc-agents.ts L37](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-agents.ts#L37-L37))이며 agent별 `access: "workspace"`이면 제한된다
```

원문 ("Profiles, isolation, 자원" 첫 항목):

```text
위의 macOS confinement는 "Workspace only"를 고른 일부 실행기의 예외 경로다.
```

교체문:

```text
소스상 기본 access는 `full`이라 기본값은 `danger-full-access`지만, turn 시작 인자의 `approvalPolicy`는 `"on-request"`이고 `"never"`는 profile 생성용 read-only 세션에만 있다. agent별 `access: "workspace"`를 고르면 Codex는 `workspace-write`(writable roots는 agent workspace와 shared 폴더, 임시 폴더, [`codexSandboxMode`, workspace-sandbox.ts L6-L18](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/workspace-sandbox.ts#L6-L18)), Claude는 자체 sandbox, Grok, OpenCode 등은 macOS 전용 OS sandbox 프로세스([`#ownProcessFor`, provider-runtime.ts L2179-L2189](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/provider-runtime.ts#L2179-L2189))로 제한된다. 읽기와 네트워크는 열려 있다.
```

원문 (같은 절 둘째 항목):

```text
profile은 개발용 userData 이름 선택이다. agent별 workspace나 credential을 강제로 나누는 코드는 inspected paths에서 확인되지 않음.
```

교체문:

```text
개발용 `DevelopmentProfile`은 userData 이름 선택이다. agent마다 `workspacePath`가 있고 `access: "workspace"`일 때 쓰기 범위가 workspace와 shared 폴더로 제한된다. credential은 `providerAccountId`가 있는 agent에 한해 전용 provider 프로세스가 뜨며 강제 분리는 아니다.
```

원문 ("5개 주장" 4번):

```text
agent 간 workspace/credential 분리가 어디서도 강제되지 않는지 확인이 필요하다.
```

교체문:

```text
검증 결과: `access: "workspace"`인 agent는 workspace와 shared 폴더 밖 쓰기가 provider별 sandbox로 제한되고, 기본값 `full`은 제한이 없다. credential 분리는 선택적 전용 프로세스뿐이다.
```

**FR5** (B3) 용어표 profile 행.

원문:

```text
개발용 `DevelopmentProfile`과 worktree 해시 instance id로 userData 이름을 고르는 것
```

교체문:

```text
개발용 `DevelopmentProfile`과 worktree 해시 instance id로 userData 이름을 고르는 것. 이 저장소는 "profile"을 agent profile(`SaveAgentProfileInput`)과 browser profile(`browserProfileId`) 의미로도 쓴다
```

**FR6** (B5) 용어표 supervisor 행.

원문:

```text
`AgentDatabaseSupervisor`(DB host 감시)만 이 이름을 씀
```

교체문:

```text
`AgentDatabaseSupervisor`(DB host 감시)가 주된 쓰임이고, dev 스택의 supervisor pid(`OPENBOT_DEV_STACK_ID`)도 같은 단어를 쓴다
```

**FR7** (B2) 아키텍처 개요 문단.

원문:

```text
원격 host로 보내는 메시지는 IPC handler에서 `remoteTaskRequest`로 갈라진다
```

교체문:

```text
원격 host로 보내는 메시지는 IPC handler의 `remote` 분기로 갈라지고, `taskId`가 있으면 `remoteTaskRequest`(agent-tasks-v1, 텍스트만), 없으면 Team API의 메시지 POST로 간다
```

같은 문장의 링크 범위 `agent-handlers.ts#L570-L577`은 `#L570-L590`으로 바꾼다.

**FR8** (B8) 상태/자원 소유권 표 첫 행의 링크.

원문:

```text
[`DatabaseCore.initialize`, database-core.ts L57-L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L57-L66)
```

교체문:

```text
[`DatabaseCore.dispatch`, database-core.ts L108-L166](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166)
```

**FR9** (V5) Recovery 표 "provider 손실" 행의 "확인되지 않은 것" 칸.

원문:

```text
provider가 끝내 돌아오지 않을 때의 정리
```

교체문:

```text
provider가 끝내 돌아오지 않을 때의 정리. agent 전용 프로세스 손실([`onAgentClientLost`, agent-service.ts L692-L719](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-service.ts#L692-L719))은 provider ready를 기다리지 않고 즉시 정산과 drain을 돌린다
```

### architecture.md

**FA1** (T11) 프로세스 목록의 utilityProcess 항목. 반박 항목이다.

원문:

```text
**utilityProcess 2종**: agent database host
```

교체문:

```text
**utilityProcess 3종**: agent database host, voice speech host, voice transcription host
```

같은 항목에 [utilityProcess.fork, voice-transcription-host-process.ts L12](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/voice-transcription-host-process.ts#L12-L12) 링크를 더한다. 첫 mermaid에는 노드 `VT["voice-transcription-host (utilityProcess)"]`와 간선 `M -->|"utilityProcess"| VT`를 더한다. parentPort 사용 여부는 이번에 읽지 않았으므로 간선 라벨에 쓰지 않는다.

**FA2** (S7) 구조적 특징 1. 반박 항목이다.

원문:

```text
분리된 것은 DB host와 speech host뿐입니다
```

교체문:

```text
프로세스로 분리된 것은 utilityProcess 3종(DB host, voice speech host, voice transcription host)과 provider CLI 자식 프로세스입니다
```

**FA3** (S5) 데이터 저장소 표 아래 문장. 반박 항목이다.

원문:

```text
backend 안에서 SQLite를 여는 지점이 `database-core`와 database host 두 곳이며, 이 둘의 정확한 분담은 slice 문서 몫으로 두고 여기서는 확정하지 않습니다.
```

교체문:

```text
`src/backend`의 비테스트 코드에서 `new DatabaseSync(`는 세 곳입니다: `database-core`([`openbot.db`, database-core.ts L66](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L66-L66)), database host([agent 공유 DB, agent-database-host.ts L135](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L135-L135)), `claude-history.ts`([`indexDirectory ?? tmpdir()` 아래 스레드별 `.sqlite` 색인, claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178)). 앞의 둘이 저장소이고 셋째는 임시 색인입니다. 앞 두 곳의 정확한 분담은 slice 문서 몫으로 두고 여기서는 확정하지 않습니다.
```

**FA4** (S6) 컴포넌트 지도 아래 병합 노트와 구조적 특징 7.

원문:

```text
git ls-files 기준 manifest와 README만 있습니다.
```

교체문:

```text
git ls-files 기준 slack-app에는 `development/manifest.json`, `production/manifest.json`, `.slack/*.json`, `README.md`, `LAUNCH.md`가 있고, discord-app과 telegram-app에는 `README.md`만 있습니다.
```

구조적 특징 7의 `` `apps/*-app`에는 manifest와 README만 있습니다. ``도 같은 취지로 바꾼다.

**FA5** (S10) 골격 시퀀스 도입 문장.

원문:

```text
원격 host라면 `agent-handlers`가 `remoteTaskRequest`로 넘깁니다
```

교체문:

```text
원격 host라면 `agent-handlers`의 `remote` 분기가 `taskId`가 있을 때 `remoteTaskRequest`로, 없을 때 Team API 메시지 POST로 넘깁니다
```

링크 범위 `#L570-L576`은 `#L570-L590`으로 바꾼다.

**FA6** (T16) 프로세스 topology 절의 mermaid 아래에 추가할 문장.

교체문 (새 문장):

```text
다이어그램의 `M -->|HTTPS| AUTH`는 remote/README.md L10-L11의 문서 의도이고 호출 지점은 추적하지 않았습니다. `AUTH -->|revocation outbox| SIG`의 outbox 존재는 auth-api 주석([disconnect outbox 주석, remote-control-plane.ts L1700-L1701](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/apps/auth-api/src/server/remote-control-plane.ts#L1700-L1701))이 근거이며 Signal로의 전달 지점은 추적하지 않았습니다.
```

**FA7** (T4) codex 전송 표기.

원문 (mermaid):

```text
M -->|"stdio JSON-RPC"| CX
```

교체문:

```text
M -->|"stdio"| CX
```

원문 (시퀀스):

```text
AS->>CLI: "stdio JSON-RPC or ACP"
```

교체문:

```text
AS->>CLI: "stdio (Codex는 RpcMessage 타입, wire format 미확인) or ACP"
```

report.md "Plugin/integration/executor 경계" 절의 `AppServerClient`(stdio JSON-RPC) 표기도 `AppServerClient`(stdio)로 바꾼다.

## 미해결

- U1: 재시작 뒤 queued delivery가 drain으로 시작되는 본문(`scheduleDrain`까지만 확인). 보고서의 "메시지 재전달" 미확인 서술과 충돌할 수 있다.
- U2: `readHistory`의 provider별 구현, 상태 값 집합, `unreadableHistory` 판정.
- U3: provider가 돌아오지 않고 agent 전용 프로세스도 아닌 경우 `starting`/`running` delivery가 닫히는 경로.
- S12: AgentService에서 provider client까지의 중간 호출과 이벤트 반환 채널.
- S13: `ipc-channel-coverage.test.ts` 단언 내용(주석으로만 확인).
- T16: main에서 auth-api를 부르는 호출 지점과 outbox를 Signal에 전달하는 호출 지점.
- T4: Codex app-server의 wire format.
- 새 agent 생성 경로(UI 등)가 `DEFAULT_AGENT_ACCESS`와 다른 값을 쓰는지는 `agent-store.ts` L1628, L2078 선언 이상 읽지 않았다.
- authorizer, sandbox, confinement가 실제로 차단하는지는 읽기만 했으므로 실행 증거가 없다.
- 보고서가 "재확인 안 함"으로 남긴 `ResourceMonitor` 60초 샘플링, `exit-watchdog.ts`, MCP bridge 요청 검증, `acp-flavor` 세션 만료, `renderer-permissions.test.ts`, `trace-file.test.ts`, `mcp-redaction.test.ts`는 이번에도 읽지 않았다.
- deps JSON의 edge 48개는 `git grep`으로 대조하지 않았다.
- `scripts/`의 e2e 파일은 테스트 존재 검색에서 제외했다.
