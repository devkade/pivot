# Ragna 비교 연구 v2: 일곱 agent system의 경계, 책임, 구조

## 1. 범위와 판정 규칙

이 문서는 [comparison.md](./comparison.md)의 네 시스템 비교(TypeClaw, ZeroClaw, Hermes Agent, OpenClaw)에 OpenBot, OpenMausBot, Rakazo를 더하고 구조 비교 절을 새로 둔다. 기준 문서와 각 저장소 문서는 고치지 않았다. 판정 규칙은 기준 문서를 그대로 따른다.

- 아래 일곱 공식 저장소의 지정 immutable commit만 비교한다. 인용은 `blob/<sha>/<path>#Lx-Ly`이며 각 `report.md`, `verification.md`, `architecture.md`, `architecture-verification.md`에서 재확인한 경로를 가져왔다. 보고서와 검증이 다르면 검증("독립 검증 반영" 절 포함)을 따르고, 그런 곳은 본문에 "검증 반영"으로 적는다.
- 근거는 셋으로 나눈다. **문서 의도**(docs, 주석, prompt 문구), **도달 경로**(소스 호출 체인), **테스트 단언**(읽은 assertion, 실행하지 않음). 프로젝트 코드 실행, 설치, 빌드, 서비스 시작, credential 접근은 하지 않았고 외부 웹은 보지 않았다.
- 전수 감사나 runtime 검증이 아니다. "inspected paths에서 확인되지 않음"은 repo 전체 부재가 아니다. RAM, 성능, security 보장은 언어, 구조, README, 직관에서 끌어내지 않는다. 채택안이나 순위가 아니다.
- Ragna 범위: **M1** = chat + 단일 task와 기본 operational/chat/status/trace observability. **M2** = 독립 lanes, lead의 predispatch criteria와 결과 후 verification/rework, criteria 변경 propagation. **M3 잠정** = profile별 독립 lightweight gateways. Lane supervisor/subagents와 heterogeneous executors는 후보이고, integrations의 M2/M3 시점은 미결이다.

| 시스템 | 공식 저장소 | pinned SHA | 로컬 checkout |
|---|---|---|---|
| OpenBot | nightly-labs/openbot | `5a3d08067ccda426ca16b05830ba5030f1555110` | `/Users/devkade/src/lab/supervisor-bot/openbot` |
| OpenMausBot | milind-soni/OpenMausBot | `7e28ea4174e1bd8e23175293862f011c469eb453` | `/Users/devkade/src/lab/supervisor-bot/openmausbot` |
| Rakazo | elie222/rakazo | `ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08` | `/Users/devkade/src/lab/supervisor-bot/rakazo` |
| OpenClaw | openclaw/openclaw | `aee313609a4d3d01185905f60089daa744fec7c2` | `/tmp/ragna-github-research/openclaw` |
| ZeroClaw | zeroclaw-labs/zeroclaw | `30fabebc7056dd38a946aaa7c47696d10253416d` | `/tmp/ragna-github-research/zeroclaw` |
| Hermes Agent | NousResearch/hermes-agent | `63d0b94120027d487c9a5235b9ec64b696af1b26` | `/tmp/ragna-github-research/hermes-agent` |
| TypeClaw | typeclaw/typeclaw | `9b93be0ca303f92a13550a74f16d1101364a5c2a` | `/tmp/ragna-github-research/typeclaw` |

일곱 checkout의 HEAD가 위 SHA와 같음을 `git rev-parse HEAD`로 확인했다.

## 2. 어휘 지도: 같은 이름이 다른 것

기준 문서의 gateway, agent, profile, session, task, lane, subagent 구분은 그대로 유효하다. 새 세 시스템은 아래 이름을 다르게 쓴다.

| 용어 | 기준 네 시스템 | OpenBot | OpenMausBot | Rakazo |
|---|---|---|---|---|
| gateway | OpenClaw `Gateway` process, Hermes `GatewayRunner` 등 서로 다른 경계 | 독립 gateway 프로세스는 확인되지 않음. `McpGateway`(MCP 경로 선택)와 Signal ingress가 가까움 ([report 용어표](./openbot/report.md)) | 이 이름을 쓰지 않음. 로컬 HTTP 서버("harness")와 companion 프록시가 대응 ([listen](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L16018-L16020)) | 이 이름의 구성요소는 확인되지 않음. `apps/api` HTTP 서버와 team chat bridge가 대응 |
| supervisor | ZeroClaw lifecycle supervisor, TypeClaw reviewer 등 서로 다른 역할 | DB host 감시자 `AgentDatabaseSupervisor`와 dev 스택 pid. 채널 감독은 `leadAgentId` (검증 반영) ([dev stack](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/development-runtime-directory.ts#L37-L37)) | Chief of Staff bot의 위임·검토 역할. 코드 게이트가 아니라 prompt와 envelope 문구 ([delegation 문구](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/chief-of-staff.ts#L54-L55)) | `infra/sandboxes/supervisor`: dockerode로 computer 컨테이너를 관리하는 HTTP 서비스 ([docker](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L108-L109)) |
| owner | 해당 없음 | 채널 task의 `ownerAgentId`(담당 agent) ([report 용어표](./openbot/report.md)) | `RuntimeCoordinator`가 같은 화자인지 검사 ([`enqueue`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215)) | run lease의 `leaseOwner` + `leaseFence` ([claim](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L224-L249)) |
| teammate | 해당 없음 | 사용자가 만든 agent. `send_message`로 위임 ([args](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/openbot-tool-router.ts#L1688-L1700)) | `coordinate_bots`로 위임받은 child assignment ([도구 정의](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/agents-catalog.ts#L218-L222)) | 해당 이름은 쓰지 않음. agent 간 협업은 연결 승인과 메시징 ([`connections.respond`](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L266)) |
| bot | 해당 없음 | agent가 기본 단위. bot 프로세스는 따로 없음 | `BotRecord`(`bots.json`). 프로세스가 아님 ([`saveBots`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714)) | `Bot` 행. run, steering, computer lease가 `botId`로 묶임 |
| channel | 메시징 플랫폼 adapter | 채널 task 그래프(`ChannelService`)와 Slack/Discord/Telegram 메신저가 다른 뜻 ([receipt](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2167-L2169)) | 채널 메시지 큐(`restoreChannelMessages`) ([큐](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/channel-queue.ts#L30-L47)) | team chat bridge의 외부 채널 전달 ([delivery](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/team-chat-bridge.ts#L1524-L1540)) |
| computer | 해당 없음 | 해당 없음 | 해당 없음 | 실행 환경. `ComputerExecutionLease`가 (computer, bot) 단위로 직렬화 ([lease](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L298-L319)) |
| lane | Ragna 위임 실행 경계. Hermes Kanban 문서가 가장 명시적 | "agent의 자기 chat 또는 task 하나" 주석 ([`laneOf`](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L146-L150)) | 문서의 "one wake lane". 코드 객체는 확인되지 않음 ([contract](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/docs/runtime-contract.md#L3-L5)) | `RunWorkerHost`의 interactive/background 스캔 레인 ([scanLane](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L213-L281)) |

세 시스템 모두에서 lane, teammate, bot 자체는 독립 process가 아니다. 다만 Rakazo bot은 `computerId`로 computer(sandbox) 실행 환경에 연결되며, 그 격리 수준은 검토하지 않았다 ([run-wakeup.ts L221](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L221-L221)). Ragna의 lane과 이름만 같다.

## 3. 공통 책임 vs 서로 다른 구현

공통 책임은 기준 문서와 같다: inbound/chat context 처리, agent/tool 실행, 완료 결과 회수, 상태/관측, 오류·종료 경계. 새 세 시스템도 transcript vs live execution, completion vs acceptance, durable row vs worker continuation, trace vs audit, cancel vs rollback, profile vs process isolation을 서로 다르게 나눈다.

- OpenBot은 `DatabaseCore.dispatch`가 이벤트, projection, receipt를 한 트랜잭션으로 쓰고 ([dispatch](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/database/database-core.ts#L108-L166)), 롤백은 테스트 단언으로만 본다 ([test](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/openbot-database.test.ts#L281-L307)). Delivery 상태(`MailboxStore`)와 채널 task 그래프는 따로 있다.
- OpenMausBot은 위임을 `runtime.db`의 assignment 트리 하나로 모은다 ([SCHEMA](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L109-L141)). `store.update`는 `BEGIN IMMEDIATE`로 쓴다 (검증 확인, [transaction](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/store.ts#L230-L255)). `bots.json`, `messages.db`, `runtime.db`를 한 트랜잭션으로 묶는 경로는 확인되지 않았다.
- Rakazo는 run 상태를 Postgres `runs` 행의 status, wakeAt, lease 컬럼에 둔다. 알림은 힌트이고 유실은 주기 스캔이 회수한다 ([enqueue](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L26-L40)). 진행 중 Promise와 admission은 프로세스 메모리다.

## 4. 비교 매트릭스

기준 문서 네 열의 셀 내용과 인용은 [comparison.md](./comparison.md) 비교 매트릭스를 그대로 유지한다. 아래 표 A는 기준 네 시스템을 한 줄로 요약해 다시 인용하고, 표 B는 새 세 시스템이다.

### 표 A: 기준 네 시스템 (요약, 근거는 기준 문서와 동일)

| 축 | TypeClaw | ZeroClaw | Hermes Agent | OpenClaw |
|---|---|---|---|---|
| Runtime/실행 단위 | 컨테이너 안 run이 router, session, plugin 조립 ([runtime](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L581-L669)) | Agent가 provider/tool/history 소유 ([Agent](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L469-L523)) | AIAgent turn + GatewayRunner executor ([executor](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/turn_executor.py#L26-L53)) | Gateway process 안 native/ACP/visible spawn ([spawn](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L489-L688)) |
| State ownership | live Map, obligation/outbox, todo가 별개 ([live](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/live-subagents.ts#L117-L225)) | task row, artifact, ACP store 별개 ([schema](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/control_plane/task_registry.rs#L20-L99)) | SessionDB, async ledger 별개 ([ledger](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L96-L179)) | session, ingress claim, receipt 별개 ([queue](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.types.ts#L75-L167)) |
| Recovery/restart | channel 복구는 child replay 아님 ([boot](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/background-handoff-boot.ts#L12-L30)) | 이전 boot task `Lost` 정산 ([reaper](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/control_plane/reaper.rs#L215-L277)) | completion 재전달, worker 재실행 아님 ([recovery](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L260-L355)) | stale ingress claim 복귀 ([kernel](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.kernel.ts#L264-L298)) |
| Supervision/acceptance | report 형식 검사, 선택형 reviewer ([guard](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L293-L499)) | lifecycle settlement, criteria 아님 ([settle](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/tools/delegate.rs#L3435-L3476)) | list/steer/stop, Kanban reviewer는 문서 ([Kanban](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/features/kanban-worker-lanes.md#L49-L68)) | coordinator는 문서 의도 ([docs](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L122-L147)) |
| Plugins/executors | plugin/MCP/channel factory ([contract](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L34-L115)) | WASM host, egress 승인 ([egress](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-plugins/src/wasi_http.rs#L894-L982)) | Python/Desktop plugin, 공통 executor 계약 없음 ([loader](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/src/contrib/runtime-loader.ts#L21-L32)) | native/ACP/visible 경로 별개 ([spawn](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L515-L688)) |
| Profiles/isolation | model profile ≠ process ([profile](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/config.ts#L950-L979)) | alias/memory 일부 테스트만 ([test](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/tests/system/multi_agent_e2e.rs#L95-L179)) | config/data home, OAuth 공유 예외 ([profiles](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/profiles.md#L63-L75)) | workspace는 hard sandbox 아님 ([caveat](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L28-L45)) |
| Observability/resources | progress ring, sampler ([sampler](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/resource-sample.ts#L138-L189)) | bounded broadcast ([broadcast](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/observability/broadcast.rs#L14-L55)) | cache/eviction ([cache](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_agent_cache.py#L805-L846)) | diagnostics timeline ([timeline](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L110-L177)) |

### 표 B: 새 세 시스템

| 축 | OpenBot | OpenMausBot | Rakazo |
|---|---|---|---|
| **Runtime/실행 단위** | Electron main 안의 `AgentService`가 mailbox/drain으로 provider CLI 자식(Codex app-server, ACP agent)을 부른다 ([AppServerClient spawn](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/app-server-client.ts#L90-L97), [AcpConnection](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/acp-connection.ts#L80-L122)). | 127.0.0.1 서버가 `admit` 후 `startTurn` → `adapter.sendTurn` → driver가 띄운 엔진 CLI ([startOrQueue](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L7380-L7402)). | api가 Run 행 커밋, worker `RunWorkerHost`가 claim, 프로세스 안 `PiAgentRuntime` turn ([scanLane](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L213-L281), [runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L137-L140)). |
| **State ownership** | `openbot.db` dispatch 트랜잭션, 공유 agent DB는 utilityProcess만 연다(주석) ([header](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-data/agent-database-host.ts#L1-L6)). | `bots.json`(메모리 원본), `messages.db`, `runtime.db`가 별개 ([`saveBots`](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/store.ts#L709-L714)). | Postgres `runs` 행 + lease, 비밀은 `secretId` 참조. 진행 Promise는 메모리 ([claim](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L224-L249)). |
| **Recovery/restart** | 활성 turn `interrupted`, delivery는 provider에서 복구한 turn이 completed/failed이면 그 결과로, 복구하지 못했거나 그 밖의 상태이면 `interrupted`로 정산한다. provider 조회가 실패하면 보수적 `interrupted`를 유지하며 side effect를 다시 실행하지 않는다는 주석이 있다 ([reconcile 분기](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L236-L245)). 대기 루틴 run만 `resumePendingRuns`가 처음 enqueue (검증 반영) ([reconcile](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L230-L245), [resume](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/routine-scheduler.ts#L794-L802)). | `Runtime.open()`이 노드별 park/cut/`failed(interrupted)`/rerun 1회를 정한다. 바깥 행위 분류는 child에도 적용 (검증 반영) ([open](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L78-L120), [outward](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/index.ts#L4208-L4215)). | 만료 lease를 다른 worker가 재claim(fence+1, checkpoint 삭제). 실행 중 crash를 failed로 바꾸는 별도 경로는 확인되지 않음 ([claim](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor.ts#L231-L247)). |
| **Supervision / acceptance / rework** | `expectedResult`는 비어 있지 않은 100,000자 이하 문자열 검사 후 prompt 줄로 전달. 비교 경로는 확인되지 않음. 할당 상한 8에서 일시정지 ([validation](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225), [limit](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/packages/contracts/src/ipc-chat-channels.ts#L16-L16), [pause](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2234-L2250)). | envelope가 "own account, not verification"으로 프레이밍 ([composeReport](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L134-L145)). 중복·완료 재위임 거부와 `rework` 플래그는 코드 ([enqueue](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L192-L195)), `run` 안에는 검토 게이트가 없다 ([run](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)). | 런타임 acceptance 판정 경로는 확인되지 않음. "Acceptance:"는 docs의 검증 계획. 수락은 agent 연결 상태 전이뿐 ([respond](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/messaging.ts#L243-L266)). |
| **Plugins/integrations/executors** | `AgentClient` interface 아래 Codex app-server, ACP flavor, Claude, Pi ([AgentClient](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent-client.ts#L15)). 메신저는 Signal ingress (문서) ([README L1-L21](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L1-L21), [ingress 전달](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L44-L44)). | `BUILT_IN_DRIVERS` + MCP 게이트. scope 연결에서 `tools/list` 필터, `tools/call` 거부 (검증 반영) ([drivers](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/builtIn.ts#L26-L41), [list 필터](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/mcp-gate.ts#L360-L368)). | `AdapterRegistry` slot과 `ExecutorDeps` 주입. 외부 agent CLI executor는 확인되지 않음 ([ExecutorDeps](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/executor-deps.ts#L28-L77)). |
| **Profiles/isolation** | "profile"은 dev userData, agent profile, browser profile 세 뜻. 기본 access `full`, `workspace`이면 provider별 sandbox (검증 반영; SECURITY.md의 `never`는 문서) ([turn 인자](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778), [SECURITY](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35)). | 명시적 profile 없음. task workspace는 "not a shell sandbox" ([workspace](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/workspace.ts#L20-L28)). | profile 없음. Space와 sandbox provider. 원격 키가 없으면 `none`으로 떨어짐 ([factory](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L56)). |
| **Observability/resources** | `TraceFile` NDJSON 2MB×2, 버퍼 초과분 버림. 작업 ledger 아님 ([trace](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trace-file.ts#L9-L34)). | decision log(`appendDecision`)는 쓰기 실패를 삼킨다 ([appendDecision](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135)). 재시작 정산은 decision log가 아니라 runtime store의 `restart_reconciled` 이벤트로 남는다 ([open](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L88-L110)). | 동시 run 상한 없이 메모리 여유로 admission. OTEL은 opt-in ([admission](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-execution.ts#L6-L34), [telemetry](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-telemetry.ts#L9-L35)). |

## 5. 구조 비교

### 토폴로지 유형과 실행기 위치

| 시스템 | 토폴로지 유형 | agent executor가 사는 곳 | 주요 프로세스 간 통신 | 근거 |
|---|---|---|---|---|
| OpenBot | 데스크톱 앱(Electron), 같은 바이너리로 hosted server | Electron main 안 `AgentService`. 모델 루프는 provider CLI 자식 | renderer↔main IPC, main↔utilityProcess parentPort, main↔CLI stdio, client↔host WebRTC, Signal WSS | [createApplicationServices](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/index.ts#L1096-L1096), [hosted](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/hosted-server-bootstrap.ts#L38-L41) |
| OpenMausBot | 데스크톱 앱 + 로컬 HTTP 서버(컨테이너 단독 가능) | Electron이 fork한 서버 프로세스. 모델 루프는 엔진 CLI 자식 | utilityProcess.fork, HTTP + SSE, CLI stdio JSON-RPC(ACP), companion 프록시 | [fork](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L1195-L1214), [compose](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/compose.yaml#L1-L38) |
| Rakazo | web + worker SaaS(Postgres 중심) | `PiAgentRuntime` 라이브러리. api와 worker 둘 다 생성 | oRPC/HTTP, WebSocket, `pg_notify`/LISTEN, worker→supervisor HTTP | [api runtime](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/app.ts#L473-L479), [pg_notify](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/realtime.ts#L71-L71) |
| OpenClaw | 장기 실행 Node gateway daemon | gateway 프로세스 안 함수 호출. CLI backend/ACP일 때만 외부 프로세스 | 클라이언트 WebSocket, ACP stdio, worker_threads | [Dockerfile](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/Dockerfile#L466-L467), [dispatch](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/embedded-agent-runner/cli-backend-dispatch.ts#L21-L21) |
| ZeroClaw | Rust 단일 바이너리 daemon | daemon 안 runtime 라이브러리. gateway와 channels가 직접 호출 | axum HTTP/WS, 별도 WSS RPC, relay, child CLI spawn | [ws→Agent](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-gateway/src/ws.rs#L1815-L1820), [wss](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/rpc/wss.rs#L917-L928) |
| Hermes Agent | Python gateway + 진입점 여럿(TUI, desktop, ACP, cron) | 각 진입점이 같은 `AIAgent`를 자기 프로세스 안에 만든다 | FastAPI WS JSON-RPC, TUI stdio, ACP stdio, 플랫폼 API | [gateway turn](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_turn.py#L2460-L2460), [`/api/ws`](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/web_routers/chat_ws.py#L695-L701) |
| TypeClaw | 호스트 CLI + hostd + agent 컨테이너 | 컨테이너 안 단일 Bun 프로세스 | 호스트→컨테이너 localhost WebSocket, unix socket, bwrap 자식 | [startAgent](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L175-L192), [server](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/server/index.ts#L448-L498) |

### 상태 집중 vs 분산, 경계 강제 장치

| 시스템 | 상태 배치 | 경계 강제 장치(inspected paths) | 근거 |
|---|---|---|---|
| OpenBot | host 하나의 userData SQLite에 집중. 별도로 `claude-history`가 스레드별 임시 `.sqlite` 색인을 연다 (검증 반영; [claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178)). 클라우드는 인증·멤버십(문서) | biome lint가 renderer↔main import 금지와 contracts 순수성 강제, preload decode, IPC sender 검사 | [biome](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/biome.json#L157-L187), [handleTrusted](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trusted-ipc.ts#L135-L151) |
| OpenMausBot | DATA_DIR 아래 파일·SQLite 여러 개. 서버 한 파일(16000줄 이상)에 핸들러 집중 | 계층 import 강제 장치는 확인되지 않음. `localOnly` IPC 가드, MCP 게이트 | [oxlint](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/.oxlintrc.json#L1-L22), [ipcMain](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/electron/main.mjs#L2306-L2322) |
| Rakazo | Postgres 하나에 영속 데이터, job queue, realtime 신호 | lint/tsconfig 계층 강제는 확인되지 않음. Docker 접근은 supervisor HTTP 뒤(adapters 경로 한정, updater는 별도 직접 실행) | [pool](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/worker/src/index.ts#L99-L103), [updater](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/updater/src/index.ts#L182-L183) |
| OpenClaw | gateway 프로세스가 SQLite, ingress queue를 연다 | worker-runtime oxlint 규칙만 확인, compose cap_drop | [oxlint](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/.oxlintrc.json#L289-L304), [compose](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docker-compose.yml#L60-L67) |
| ZeroClaw | memory, control-plane SQLite, workspace artifact 분산 | clippy `disallowed-methods`로 `tokio::spawn` 금지 | [clippy](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/clippy.toml#L46-L56) |
| Hermes Agent | state.db SQLite 중심. registry의 프로세스 로컬 여부는 미확인 | Python은 `TID251` 하나, desktop plugin은 ESLint | [TID251](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/pyproject.toml#L740-L748), [eslint](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/apps/desktop/eslint.config.mjs#L20-L35) |
| TypeClaw | sessions, journal, outbox, todo, memory가 파일별로 분산 | 호스트/컨테이너는 프로세스 경계로만 분리, import 규칙은 확인되지 않음. bwrap argv | [sandbox](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sandbox/build.ts#L62-L79) |

### 의존 그래프 수치

각 `architecture-deps.json`의 값이다. **unit 단위가 저장소마다 다르다**: OpenBot은 13 workspace + `src/` 4 root, OpenMausBot은 root package를 source root로 쪼갠 것, Rakazo는 pnpm workspace, OpenClaw는 extensions를 한 unit으로 묶은 workspace, ZeroClaw는 Cargo member + web, Hermes는 npm workspace + Python top-level package, TypeClaw는 단일 package의 디렉터리다. 그래서 수치는 시스템 간 품질 점수가 아니고, 같은 시스템 안 구조를 읽는 보조 자료다. cycles는 순환 SCC 개수다.

| 시스템 | units | edges | cycles(SCC) |
|---|---|---|---|
| OpenBot | 17 | 53 | 0 |
| OpenMausBot | 11 | 21 | 1 (6-unit, `server→scripts`, `server→electron` 포함) |
| Rakazo | 20 | 72 | 1 (api↔testkit) |
| OpenClaw | 29 | 79 | 1 |
| ZeroClaw | 29 | 122 | 1 |
| Hermes Agent | 25 | 141 | 1 (18-unit) |
| TypeClaw | 45 | 253 | 1 (cli와 run 포함) |

```mermaid
flowchart LR
  subgraph OB["OpenBot"]
    ob1["renderer"] -->|"IPC"| ob2["Electron main + AgentService"]
    ob2 -->|"parentPort"| ob3["agent-database-host"]
    ob2 -->|"stdio"| ob4["provider CLI child"]
    ob5["Signal WSS"] --> ob2
    ob2 --> ob6[("openbot.db")]
  end
  subgraph OM["OpenMausBot"]
    om1["Electron main"] -->|"fork"| om2["server 127.0.0.1"]
    om3["renderer"] -->|"HTTP + SSE"| om2
    om2 -->|"stdio ACP"| om4["engine CLI child"]
    om5["companion proxy"] --> om2
    om2 --> om6[("runtime.db + messages.db")]
  end
  subgraph RK["Rakazo"]
    rk1["web / mobile / desktop"] -->|"oRPC"| rk2["api"]
    rk2 --> rk3[("Postgres")]
    rk3 -->|"notify + 5s scan"| rk4["worker + PiAgentRuntime"]
    rk4 -->|"HTTP"| rk5["sandbox supervisor"]
    rk5 --> rk6["computer container"]
  end
  subgraph OC["OpenClaw"]
    oc1["channels / apps"] -->|"WebSocket"| oc2["Node gateway + agent"]
    oc2 -->|"stdio"| oc3["ACP CLI child"]
    oc2 --> oc4["worker_threads"]
    oc2 --> oc5[("SQLite")]
  end
  subgraph ZC["ZeroClaw"]
    zc1["web / bridge"] -->|"HTTP WS"| zc2["gateway axum"]
    zc2 --> zc3["runtime Agent"]
    zc4["channel orchestrator"] --> zc3
    zc3 -->|"spawn"| zc5["codex / tmux / docker"]
    zc3 --> zc6[("SQLite + workspace")]
  end
  subgraph HA["Hermes Agent"]
    ha1["TUI / desktop / ACP"] --> ha2["AIAgent in-process"]
    ha3["GatewayRunner daemon"] --> ha2
    ha4["cron tick"] --> ha2
    ha2 --> ha5[("state.db")]
    ha2 --> ha6["terminal environments"]
  end
  subgraph TC["TypeClaw"]
    tc1["host CLI"] -->|"spawn"| tc2["hostd"]
    tc1 -->|"WebSocket"| tc3["container run process"]
    tc2 -->|"portbroker WS"| tc3
    tc3 -->|"spawn"| tc4["bwrap bash"]
    tc3 --> tc5[("session / journal files")]
  end
```

**구조 관찰.** (1) 모델 루프를 외부 CLI 자식에 맡기는 쪽(OpenBot, OpenMausBot, 선택적으로 OpenClaw ACP와 ZeroClaw coding CLI)과 자기 프로세스 안 라이브러리로 도는 쪽(Rakazo, Hermes, TypeClaw, ZeroClaw 기본 turn)으로 나뉜다. 앞쪽은 프로세스 종료·공유 정책을 서버가 떠안는다. OpenMausBot의 `endUncancelled`는 Stop을 무시한 세션의 `session/close`가 확인되지 않으면 같은 프로세스의 다른 세션 turn까지 닫을 수 있다 ([endUncancelled](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L433-L454)). (2) 상태 중앙 저장소를 가진 쪽은 Rakazo(Postgres)와 OpenBot(host SQLite)이고, TypeClaw와 ZeroClaw는 파일·SQLite로 분산된다. (3) 원격 접근 경로가 시스템마다 다르다: OpenBot은 WebRTC + Signal, OpenMausBot은 companion 프록시, ZeroClaw는 relay, Rakazo는 api 서버 자체. 구조만으로 장애 격리나 보안 성질을 보장하지 않는다.

## 6. 대조 시나리오 4개

### 1. 사용자 메시지 하나가 답변이 되는 경우

기준 문서의 OpenClaw foreground lease와 ZeroClaw `Agent::turn` 추적은 그대로다 ([dispatch](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L223-L298), [turn](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3843-L3998)). OpenBot은 renderer → preload → `handleTrusted`(decode 전 sender 검사) → `sendMessage` local 분기까지만 줄 단위로 확인했고 mailbox부터 provider까지는 미검토다 ([sendMessage](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/ipc/agent-handlers.ts#L570-L590)). OpenMausBot은 `handleRequest` → `startOrQueueDirectMessage`의 `admit` → `startTurn` → `adapter.sendTurn`이고, muse-code driver는 스레드당 활성 turn 1개만 받는다(다른 driver 미확인) ([sendTurn](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/muse-code.ts#L661-L669)). Rakazo는 api가 message와 Run 행을 커밋하고 `RunJobPublisher`가 wakeAt + 알림만 남기며(Graphile enqueue 아님, 검증 반영), worker가 스캔으로 claim한다 ([threads.send](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/routes/threads.ts#L280-L284)). **대조점:** "응답 하나"의 durable 단위가 delivery(OpenBot), thread turn(OpenMausBot), Run 행(Rakazo)으로 다르다.

### 2. 한 parent가 여러 child로 위임하는 경우

기준 문서의 TypeClaw `spawn_subagent`, Hermes batch, ZeroClaw `parallel` 추적은 그대로다 ([spawn](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L149-L234), [aggregate](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/tools/delegate.rs#L3670-L3838)). OpenBot `send_message`는 요청 agent에게 기다리지 말고 turn을 끝내라고 지시하고, 수신 agent가 회신 없이 끝나면 결과를 한 번 자동 회신한다 ([auto-result](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/turn-lifecycle.ts#L1362-L1391)). 채널 `channel_assign`은 `expectedResult`를 담당자 prompt로만 넘긴다. OpenMausBot `RuntimeCoordinator.enqueue`는 부모 `running`, 화자, 조상 역위임을 검사하고 같은 brief 중복은 기존 행을 돌려준다(S02 테스트 단언) ([enqueue](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L177-L215), [S02](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/scenarios.test.ts#L229-L262)). Rakazo subagent는 run 안 기능이며 gate 4, depth 1이다 ([executeSubagent](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/pi-runtime-subagent.ts#L30-L38)). **대조점:** 위임 기록이 durable 트리(OpenMausBot), 채널 task 그래프 + mailbox(OpenBot), run 내부 메모리 gate(Rakazo)로 갈린다. 어느 쪽도 child 결과를 criteria와 비교하지 않는다.

### 3. task가 끝나거나 실패/취소되는 경우

기준 문서의 ZeroClaw settlement와 TypeClaw timeout/drain은 그대로다 ([settlement](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/tools/delegate.rs#L3435-L3495), [drain](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.ts#L78-L127)). OpenBot `interrupt_agent`는 대상 turn의 모든 delivery가 호출자에게서 왔을 때만 허용하고 채널 task는 거부한다 ([ownedBy](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/agent-interrupt-tool.ts#L95-L103)). 종료 단계는 timeout을 넘기면 취소 없이 방치된다 ([#runStep](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/teardown-registry.ts#L117-L140)). OpenMausBot은 결과를 stopped, cap, needs_input, 실패, 질문, 완료 순으로 분류한다 ([run](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L472-L498)). ACP 종료 e2e는 부분 응답 보존을 단언한다(읽기만) ([e2e](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/acp-shutdown.e2e.test.ts#L30-L67)). Rakazo `stopThreadRuns`는 thread 행을 잠그고 run을 `cancelled`로 쓰며, worker 중단은 이벤트마다 lease를 확인하는 협력형이다 ([stop](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/thread-target.ts#L1431-L1448), [event loop](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-turn.ts#L123-L127)). **대조점:** DB의 `cancelled`와 실제 모델·도구 중단 사이에 시간 차가 있고, 그 차이는 어느 저장소에서도 runtime으로 측정하지 않았다.

### 4. process 재시작 후 상태를 회수하는 경우

기준 문서의 네 경로(ZeroClaw `Lost`, Hermes completion 재전달, TypeClaw outbox, OpenClaw stale claim)는 그대로다. 새 세 시스템은 재실행 정책이 서로 반대다. OpenBot은 이력이 없으면 `interrupted`로 닫고 side effect를 replay하지 않는다. 정산 실패 delivery는 mark를 남겨 다음 provider ready 때 다시 시도한다 ([keep mark](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L157-L172)). OpenMausBot은 바깥 행위가 없으면 turn을 한 번 다시 실행하고, 두 번째는 `failed`로 둔다. 재실행 단언은 테스트로만 확인했다 ([restart test](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.test.ts#L339-L346)). Rakazo는 lease 만료 run을 다른 worker가 이어받고, team chat 전달은 handle이 없으면 재전송하지 않고 `delivered + unconfirmed`로 정산한다("Prefer a lost reply over a duplicate post") ([delivery](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/apps/api/src/team-chat-bridge.ts#L1524-L1540)). **대조점:** "재시작 후 다시 실행할지"를 바깥 행위 분류(OpenMausBot), 이력 존재(OpenBot), lease 만료(Rakazo)로 각각 판단한다. 바깥 행위 분류의 정확도는 미확인이다.

## 7. Portability 제약 및 부정 사례 corpus

기준 문서의 일곱 행(profile 격리, `Completed`=통과, cancel=취소, 재시작=재실행, plugin API=증거, bounded buffer=low-RAM, supervisor 동일 역할)은 그대로 유효하다. 새 세 시스템이 더하는 반례는 다음과 같다.

| 관찰된 설계/표면 | 이식 시 깨질 수 있는 계약 | 직접 반례/근거 |
|---|---|---|
| 위임에 "expected result" 필드가 있으면 criteria gate다 | 필드 존재, prompt 전달, 결과 비교, verdict 기록은 별개다 | OpenBot `expectedResult`는 길이 검사 뒤 prompt 줄 ([source](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2209-L2225)); OpenMausBot `doneWhen`은 그대로 전달되고 사용처는 미확인 ([source](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L209-L209)) |
| prompt가 검증을 지시하면 검증된다 | 모델 준수는 코드 경로가 아니다 | OpenBot developer instructions ([source](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/developer-instructions.ts#L253-L254)); OpenMausBot `composeResume`의 "evidence to check" ([source](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/envelope.ts#L163-L172)) |
| "supervisor"라는 이름은 감독 agent다 | 새 세 시스템의 supervisor는 DB 감시, 컨테이너 관리, prompt 역할이다 | Rakazo 컨테이너 supervisor ([source](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/infra/sandboxes/supervisor/src/index.ts#L108-L109)); OpenBot `AgentDatabaseSupervisor` ([source](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/application-services.ts#L1468-L1468)) |
| 보안 문서가 실행 권한을 정확히 기술한다 | 문서와 소스 인자가 다를 수 있다 | OpenBot SECURITY.md는 `approvalPolicy: never`, turn 인자는 `on-request` (검증 반영) ([doc](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/SECURITY.md#L31-L35), [source](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/drain-scheduler.ts#L775-L778)) |
| 재시작 시 한 번 재실행은 안전한 기본값이다 | 바깥 행위 분류가 놓치면 effect가 중복된다 | OpenMausBot outward 포트 부재 시 rerun ([source](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/types.ts#L299-L300)) |
| sandbox 선택이 실패하면 시작이 막힌다 | 원격 키가 없으면 `NoneSandboxProvider`로 바뀌고 사유 문구(`Computers unavailable: <ENV> is required for SANDBOX_PROVIDER=<provider>.`)가 붙는다. 이 사유가 사용자에게 어떻게 전달되는지는 읽지 않았다 ([missingRemoteKey](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54)) | Rakazo 원격 키 누락 시 `none` ([source](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54)) |
| lease fence가 모든 stale 쓰기를 막는다 | claim, 종료 쓰기, history 쓰기 조건이 다르다 | Rakazo claim where는 fence 미비교 ([source](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/takeover-resume.ts#L60-L65)); `assertRunCanWriteHistory`는 존재와 cancelled만 확인 ([source](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/db/src/messages.ts#L112-L129)) |
| 프로세스 공유는 비용만 줄인다 | 한 세션이 Stop을 무시하고 `session/close`가 확인되지 않으면, 같은 프로세스를 공유하는 이웃 세션의 진행 중 turn도 닫힌다 ([endUncancelled](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L433-L454)) | OpenMausBot `endUncancelled` ([source](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L402-L454)) |
| 관측 로그는 빠짐없이 남는다 | 쓰기 실패나 버퍼 초과에서 버려진다 | OpenMausBot `appendDecision` ([source](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/decision-log.ts#L118-L135)); OpenBot trace 버퍼 ([source](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/main/trace-file.ts#L9-L34)) |

## 8. Ragna 관점: 필요 책임, 선택 패턴, premature generalization

기준 문서의 표를 유지하고, 새 세 시스템이 바꾸거나 더하는 근거만 적는다. 채택안이 아니다.

| 분류/후보 | 기준 문서 판단 | 새 세 시스템이 바꾸는 것 |
|---|---|---|
| **필요 책임: M1 chat + task 분리** | 단일 task record와 transcript 연결 | **보강.** 세 시스템 모두 대화 저장소와 작업 기록을 따로 둔다(OpenMausBot `messages.db` vs `runtime.db`, Rakazo Thread vs Run, OpenBot conversation vs mailbox delivery). Rakazo의 Run 전이 표처럼 상태 전이를 한 곳에 고정한 예가 있다 ([allowed](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/core/src/run-state.ts#L50-L59)). |
| **필요 책임: operational/trace 관측** | trace를 완료 증거로 오독하지 않음 | **보강.** OpenBot trace와 OpenMausBot decision log 모두 best-effort이며 버린다. 작업 상태는 별도 DB에 있다. |
| **필요 책임: 효과/취소 경계** | `cancel_requested`/`unknown` 구분 | **새 패턴.** 재시작 시 바깥 행위가 있으면 `failed(interrupted)`, 없으면 재실행 1회(OpenMausBot), 확신이 없으면 `interrupted`(OpenBot), 중복보다 유실(Rakazo 전달). 세 정책 모두 effect 분류 정확도가 미확인이다. |
| **M2 독립 lanes** | 독립 child execution ID부터 | **변화 없음.** 세 시스템의 lane, teammate, bot 모두 독립 process나 credential 경계가 아니다. Rakazo `ComputerExecutionLease`는 (computer, bot) 직렬화로 자원 경합을 다루는 한 예다. |
| **M2 predispatch criteria + verification/rework** | 다른 repo의 format check나 lifecycle은 요구를 입증하지 않음 | **반례 추가.** 새 세 시스템은 criteria 필드나 검토 문구를 갖지만 코드 판정은 없다. OpenMausBot의 `rework` 플래그와 완료 재위임 거부는 rework를 구조적으로 표현한 가장 가까운 예다(판정 주체는 모델) ([I3](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/invariants.ts#L101-L108)). |
| **후보: lane supervisor** | 이름만으로 acceptance 제공 안 됨 | **보강.** OpenBot 할당 상한 8 자동 일시정지와 위임자만 가능한 interrupt는 감독의 기계적 하한선 예다. |
| **후보: heterogeneous executors** | 단일 executor 종류부터 | **새 근거.** OpenBot `AgentClient`와 OpenMausBot driver 디렉터리는 여러 CLI를 한 interface로 묶지만, sandbox, 세션 만료, 종료 정책이 실행기마다 다르다(OpenBot macOS 전용 confinement 주석 ([doc](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/process-confinement.ts#L8-L18))). |
| **미결: integrations 시점** | catalog `Active`는 health 아님 | **보강.** OpenMausBot connector는 호출 시점 판정이고 `tools/list`는 passthrough다. 노출 제어와 호출 제어가 다른 경로다. |
| **잠정 M3: profile별 gateway** | 별도 process는 증거가 있을 때 | **변화 없음.** 세 시스템 모두 profile 단위 process 분리가 없다. OpenBot과 OpenMausBot은 같은 바이너리를 desktop과 컨테이너로 배포한다. 자원 측정은 없다. |

**Premature generalization으로 보류(기준 문서 a–g에 추가):** (h) `expectedResult`/`doneWhen` 필드 = acceptance gate, (i) prompt 지시 = 검증 수행, (j) 재시작 1회 재실행 = 안전한 기본값, (k) lease fence = 모든 stale 쓰기 차단, (l) 외부 CLI 공유 프로세스 = 비용만 절약.

## 9. 미확정과 다음 설계 질문

미확정:

- OpenBot: `AgentService.sendMessage`에서 provider까지의 체인, provider가 돌아오지 않을 때 `starting`/`running` delivery가 닫히는 경로, queued delivery의 재시작 후 발송 여부.
- OpenMausBot: 모델이 담당자 보고를 실제로 검증하는지, muse-code 외 driver의 turn 가드, 바깥 행위 분류(`isOutboundTool`)의 정확도, connector grant가 MCP scope로 이어지는지.
- Rakazo: stale worker의 도구 효과 쓰기가 fence로 막히는지, 연결 수락과 revoke의 실제 Postgres 동작, 이벤트 없는 구간의 stop 감지 지연, Graphile 배포에서 api가 모델을 직접 부르는지.
- 기준 문서의 미확정 목록(원격 effect, exactly-once, 격리 수준, 자원 수치, 테스트 통과 여부)은 일곱 시스템 모두에 그대로 적용된다.

다음 설계 질문(기준 문서의 5개에 더함):

1. M2 rework를 표현할 때 "같은 brief 재위임은 rework 플래그 없이는 거부"(OpenMausBot) 같은 구조 규칙과 모델 판정 중 무엇을 lead의 기록으로 남길 것인가?
2. 재시작 시 재실행 여부를 무엇으로 판단할 것인가: 바깥 행위 분류, 이력 존재, lease 만료 중 Ragna 사용자에게 설명 가능한 것은 무엇인가?
3. 외부 CLI executor를 쓸 경우, 공유 프로세스의 취소 실패가 다른 lane에 번지지 않게 하는 최소 경계는 무엇인가?
4. 전달 실패 시 유실과 중복 중 어느 쪽을 사용자에게 기본으로 보여 줄 것인가?

## 10. 검색 범위와 한계

- 입력: 기준 [comparison.md](./comparison.md), [README.md](./README.md), 일곱 저장소의 `report.md`, `verification.md`, `architecture.md`, `architecture-deps.json`, 기존 네 저장소의 `architecture-verification.md`. 새 세 시스템은 report 전체, architecture의 토폴로지·구조 특징·독립 검증 반영 절, verification의 판정·수정 권고 절을 읽었다. 기존 네 시스템은 기준 문서의 인용을 재사용하고 architecture.md의 토폴로지와 구조 특징 절만 새로 읽었다. 기존 네 시스템의 `architecture-verification.md` 본문은 이 문서에서 대조하지 않았으므로 구조 절의 네 시스템 서술은 각 architecture.md에 반영된 상태를 따른다.
- 모든 인용은 위 파일에 이미 있는 permalink이며 pinned SHA에서 로컬 파일의 줄 범위를 다시 확인했다. 새 소스 주장은 만들지 않았다.
- 테스트, 빌드, 설치, 실행은 하지 않았다. checkout과 다른 연구 파일은 변경하지 않았다.
- 의존 그래프 수치는 각 저장소의 unit 정의를 따르므로 시스템 간 비교 점수가 아니다.

## 독립 검증 반영

[comparison-v2-verification.md §4](./comparison-v2-verification.md)의 한정 판정을 comparison-v2.md 대상 항목에 반영했다. 각 항목은 pinned SHA에서 인용 줄을 다시 열어 확인했고, 모두 verifier가 맞아 교체 문구를 적용했다.

| ID | claim | action | evidence link |
|---|---|---|---|
| J1 | OpenBot 복구 셀: delivery는 이력 없으면 `interrupted` | 수정 | [boot-recovery.ts L236-L245](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/agent/boot-recovery.ts#L236-L245) |
| J3 | OpenMausBot 관측 셀: `restart_reconciled`는 decision log 이벤트 | 수정 | [runtime.ts L88-L110](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime/runtime.ts#L88-L110) |
| J4 | §5와 §7: 취소 실패가 이웃 세션 turn을 끝낸다 | 수정 | [core.ts L433-L454](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/drivers/acp/core.ts#L433-L454) |
| J5 | OpenBot 감독 셀: 할당 상한 8 일시정지 링크 | 수정 | [channel-service.ts L2234-L2250](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/channel-service.ts#L2234-L2250) |
| J6 | §7 Rakazo 행: 폴백이 조용히 실행 거부 | 수정 | [sandbox-factory.ts L47-L54](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/sandbox-factory.ts#L47-L54) |
| J8 | §2: bot은 독립 process나 격리 단위가 아니다 | 수정 | [run-wakeup.ts L221](https://github.com/elie222/rakazo/blob/ee157300cf5ef2bfc1ae5fd7ba08ea7423a94e08/packages/adapters/src/run-wakeup.ts#L221-L221) |
| J9 | §5 OpenBot 셀: host 하나에 집중 | 수정 | [claude-history.ts L169-L178](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/src/backend/claude-history.ts#L169-L178) |
| J10 | OpenBot 통합 셀: Signal ingress 링크 범위 | 수정 | [README.md L44](https://github.com/nightly-labs/openbot/blob/5a3d08067ccda426ca16b05830ba5030f1555110/remote/README.md#L44-L44) |
| J11 | OpenMausBot 감독 셀: 중복·완료 재위임 거부 링크 | 수정 | [runtime-coordinator.ts L192-L195](https://github.com/milind-soni/OpenMausBot/blob/7e28ea4174e1bd8e23175293862f011c469eb453/server/runtime-coordinator.ts#L192-L195) |
