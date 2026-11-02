# TypeClaw 소스 조사 종합 보고서

## 기준과 범위

- 저장소: 공식 `https://github.com/typeclaw/typeclaw`
- 고정 커밋: `9b93be0ca303f92a13550a74f16d1101364a5c2a` (clone의 `HEAD`와 일치 확인)
- 기준 인용: 아래 모든 GitHub 링크는 위 SHA의 immutable `blob/<sha>/<path>#Lx-Ly` 형식이다.
- 제공된 `slice-1.md`부터 `slice-6.md`까지 6개를 모두 읽고 통합했다. slice 노트와 원본이 충돌할 수 있는 핵심 경로는 특히 orchestration, profile, live state, recovery, resource 관측의 원본 구현에 근거해 서술했다. 테스트는 읽기만 했고 실행하지 않았다. 프로젝트 코드 실행·패키지 설치·서비스 시작·계정/credential 접근은 하지 않았다. clone은 변경하지 않았다.
- 이 보고서는 저장소 관찰이지 Ragna의 설계안·채택 권고가 아니다. 언어/README benchmark/직관에서 RAM·성능·보안 보장을 끌어내지 않는다.

## 한눈에 보는 구조

```text
CLI (`typeclaw run`)
  └─ startAgent / startAgentRuntime
       ├─ plugin + vector + MCP + OAuth 등 런타임 구성/정리
       ├─ channel adapters/router ─ inbound journal ─ session factory
       │                                      └─ AgentSession / transcript
       ├─ main agent tools ─ spawn_subagent
       │                         ├─ SubagentRegistry (정의/설정)
       │                         ├─ LiveSubagentRegistry (실행 중 메모리 상태)
       │                         ├─ 새 subagent session ─ prompt/tools
       │                         └─ completion → broadcast/reminder 또는 inline 결과
       ├─ BackgroundObligationStore + RecoveryOutbox/Dispatcher
       ├─ Stream broker (프로세스 내 비동기 이벤트 전달)
       └─ resource report/sampler + inspect (서로 다른 관찰 계층)
```

`src/run/index.ts`는 주요 자원을 조립하고 disposer를 등록한다. 부팅 실패 시 생성 순서의 역순으로 best-effort 정리하고, 정상 stop도 여러 구성요소를 종료한다 ([`startAgent`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L165-L192), [runtime 초기화](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L228-L357), [stop](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1123-L1162)). 이 도식은 책임 경계의 축약이지 프로세스/보안 경계의 완전한 지도는 아니다.

## 용어와 상태·자원 소유권

| 용어/상태 | 소유자와 수명 | 실제 의미와 주의점 |
|---|---|---|
| Agent session / transcript | `createSessionWithDispose`가 `AgentSession`을 구성; `SessionManager`는 기본 경로에서 메모리 관리자를 쓰며 별도 sessions factory가 디렉터리 기반 manager도 만든다 | 세션 identity·origin·prompt·도구·hooks 구성이다. transcript 경로가 있다고 해서 모든 복구/재개 의미가 확인된 것은 아니다 ([`agent/index.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L114-L153), [`sessions/index.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/sessions/index.ts#L1-L22)). |
| Subagent definition | `SubagentRegistry` 및 plugin/runtime 구성 | 가시성, 허용 능력, 모델/profile 선택 등 정의. 실행 중 작업 인스턴스와 동일하지 않다 ([`SubagentShared`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L34-L115)). |
| Task/live execution | `LiveSubagentRegistry`의 런타임 Map | task/session/parent/status/abort/completion와 제한된 진행 이벤트를 소유한다. 재시작 내구 ledger라는 근거는 이 경로에서 확인되지 않았다 ([등록/상태](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/live-subagents.ts#L117-L225)). |
| Coalescing key | spawn/consumer 경로의 in-flight key 관리 | 동일 논리 작업의 중복 시작을 건너뛰는 장치다. 전역 동시 실행량 상한이나 큐가 아니다 ([key 계약 및 획득](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L216-L230), [`subagent-coalescing.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/subagent-coalescing.ts#L1-L24)). |
| Channel continuity | `InboundJournal`, `BackgroundObligationStore`, `RecoveryOutbox`, `RecoveryDispatcher` | inbound 권위/owed response/복구 알림의 별도 저장 책임. 실행 자체의 재시작 후 재생과 같지 않다 ([런타임 연결](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L487-L517), [저널 스키마](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/inbound-journal.ts#L18-L75), [obligation](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/background-obligations.ts#L18-L45), [outbox](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/recovery-outbox.ts#L20-L55)). |
| Stream | `createStream` closure의 메모리 구독자/제한 history | subscriber 호출을 기다리지 않는다. publish는 downstream 작업 완료 승인이 아니며 history는 durable transcript가 아니다 ([broker](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/stream/broker.ts#L16-L75)). |
| Memory plugin | 파일 기반 memory와 plugin 인스턴스의 Map/timer/watermark | 기억 파일·index와 턴별 dedup/작업 bookkeeping은 다른 소유권이다. channel 문맥에는 검색 결과 원문 대신 제한된 index/excerpt를 구성하는 경로가 있다 ([검색/렌더링](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/load-memory.ts#L76-L153), [hook](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/memory/index.ts#L217-L263)). |
| Resource signals | `resource-report`/`resource-sample` | 컨테이너/프로세스 수준의 ceiling·RSS·shm·OOM 등 관측치이며 task/session/profile별 비용 회계가 아니다 ([보고](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/resource-report.ts#L20-L45), [sampler](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/resource-sample.ts#L138-L189)). |

## Inbound → agent/task → reply: 읽은 호출 흐름

### CLI 및 대화 세션

`typeclaw run`은 초기화 여부를 확인하고 TUI를 선택한 뒤 `startAgent`를 호출한다. 시그널 handler와 TUI 완료 뒤 shutdown 경로가 연결돼 있다 ([CLI 경로](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/run.ts#L23-L51), [종료 선택](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/cli/run.ts#L54-L85)). 런타임은 channel/router 및 session factory를 조립한다. 구체 adapter가 받은 메시지부터 외부 플랫폼 송신까지 전체 adapter별 세부 처리는 이번 종합에서도 전수 추적하지 않았다. channel inbound의 journal/continuity 기록, session 처리, response obligation/outbox는 서로 다른 상태 계층으로 다뤄진다.

### Main agent의 위임과 응답

`buildSubagentOrchestrationTools`는 필요한 registry/factory/runtime 입력이 있을 때 `spawn_subagent`, `subagent_output`, `subagent_cancel`을 구성한다 ([`agent/index.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L921-L962)). `spawn_subagent`는 visibility/permission/depth 및 모드를 확인하고 task payload와 key를 만든다. channel background 작업이면 response obligation을 먼저 기록한 뒤 session factory/`startSubagent`를 호출하고 live handle을 등록한다 ([가드·모드·payload](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L149-L234), [obligation](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L242-L365)). background caller는 task ID를 받고 completion은 live state를 settle한다. background인 경우 조건에 따라 `subagent.completed` metadata를 broadcast하며, 본문 결과는 `subagent_output`/대화 reminder 등 별도 경로로 회수한다 ([settle/broadcast](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L416-L470), [output snapshot](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/subagent-output.ts#L113-L185)). 실패한 작업의 일부 텍스트가 남아도 성공 verdict로 취급되지 않는 partial-recovery 표식이 있다.

### Nested child 및 report

plugin subagent에 `canSpawnSubagents`가 설정되면 재귀 세션 생성과 도구를 연결한다. background spawn은 별도 capability까지 요구하며 ancestry depth는 제한된다 ([wiring](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L581-L669), [origin depth](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/session-origin.ts#L76-L103)). drain loop는 부모 첫 prompt 전부터 감시하고 완료 child를 확인해 reminder를 주입하며, 새 child가 추가될 수 있어 registry를 재검사한다 ([drain](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.ts#L37-L76)). `runSession`은 결과에 `<review>`/`<report>` 블록을 요구하고 재시도/합성 fallback 경로를 갖지만 이는 출력 형식·완결성 guard이지, 사전 acceptance criteria 정의 및 독립 evaluator 승인 계약이라는 근거는 아니다 ([실행/검사](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L293-L499)). drain timeout은 상태 실패 기록 뒤 abort를 fire-and-forget할 수 있어 terminal status와 실제 실행 종료는 구분해야 한다 ([ceiling/abort](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.ts#L78-L127)).

### 세 종류의 병렬성을 혼동하지 않기

1. **Task concurrency:** 여러 task/session이 동시에 진행할 수 있는 실행 현상. 조사된 coalescing은 같은 key 중복을 억제할 뿐 전체 동시 개수 제한으로 보이지 않는다. 세션/프로바이더 내부 동시성 전체는 미확정.
2. **Independent instances:** 별도 TypeClaw runtime/process/agent root가 각각 독립 구성으로 작동하는 것. 이 코드의 개별 session 생성이나 profile override만으로 독립 instance를 뜻하지 않는다.
3. **Subagent fan-out:** 하나의 parent session이 여러 child task를 생성하는 위임. tool 설명상 한 turn에서 다수 foreground child를 낼 수 있고, child별 key/상태가 있다. 이는 독립 gateway/계정/프로세스의 다중 인스턴스와 동일하지 않다 ([spawn 설명/key](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L95-L117), [실행 key](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L216-L230)).

## 독립 검증 반영: reviewer lane 및 미해결 범위

Verifier가 추가 대조한 내장 `reviewer`는 별도 fresh-context read-only subagent로 review/plan review를 위임하고 structured verdict를 반환하는 선택형 경로다 ([reviewer 역할/프롬프트](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/reviewer/reviewer.ts#L85-L140), [결과/도구 구성](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/reviewer/reviewer.ts#L190-L240), [plan 기준](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/bundled-plugins/reviewer/skills/plan-review.ts#L15-L33)). 그러므로 “독립 승인 기능 없음”은 부정확하다. 그러나 이는 모든 task에 강제되는 predispatch criteria/evaluator gate라는 근거가 아니며 `runSession` report-format check와 구별된다. Plugin subagent 계약은 확장 표면을 제공하지만 heterogeneous executor 전체에 공통 cancel/recovery/acceptance lifecycle이 있다는 주장은 여전히 미입증이다.

Verifier는 durable todo store도 별도 상태로 확인했다. 이는 미완료 계획/continuation 기록이지 완료된 task ledger나 임의 외부 effect replay가 아니다 ([todo store](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/todo/store.ts#L10-L75)). Coalescing은 parent가 있는 key에서 parent ID로 분리되고 parentless 경로에서는 공유 key로 중복 억제될 수 있다. 어떤 경우에도 해당 coalescer는 전역 동시 실행 quota가 아니며, 다른 계층의 quota 유무는 미확정이다 ([key](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L932-L961), [tests, 읽기만 함](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/subagent-coalescing.test.ts#L15-L67)).

## Supervisor와 acceptance criteria: 관찰된 현실

- 구현된 것은 capability opt-in recursive delegation, permission/depth/mode 가드, live registry, completion callback, child completion drain/reminder, report 형식 검사다.
- 자동 supervisor가 작업 전에 구체 acceptance criteria를 작성하고, 그 기준으로 독립된 검증자가 결과를 승인/반려하는 end-to-end 경로는 조사한 call path에서 확인되지 않았다. 따라서 TypeClaw의 `<review>`/`<report>`를 acceptance gate라고 부르면 과장이다.
- child completion은 first-writer-wins로 논리적 settlement를 보호하지만 그 자체로 작업 효과의 검증이나 외부 side-effect reconciliation이 아니다 ([완료 상태](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/live-subagents.ts#L193-L225)).
- 테스트 소스에는 depth/mode/coalescing, drain의 lost-wakeup·timeout·race 등 분기 검증이 있으나 읽기만 했고 실행하지 않았다 ([spawn tests](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.test.ts#L507-L628), [drain tests](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.test.ts#L89-L458)). 실제 provider에 대한 독립 판정은 입증하지 않는다.

## Plugin 및 integration 경계

Plugin 공개 타입과 runtime resolved tool 경계가 분리돼 있고, runtime은 plugin subagent를 공통 factory로 만들며 능력에 따라 orchestration tool을 주입한다 ([공유 계약](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L34-L115), [factory wiring](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L581-L669)). MCP, plugins, channels 및 tool들은 런타임 integration 면을 이룬다. 다만 별도 heterogeneous executor protocol 또는 외부 executor가 이 동일 task lifecycle을 끝까지 구현한다는 증거는 여기서 확인하지 않았다. channel completion bridge는 event를 router 쪽 reminder로 변환하지만 adapter별 실제 사용자 전송의 성공을 보증하지 않는다 ([bridge](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/channels/subagent-completion-bridge.ts#L1-L60)).

## Profile, isolation, 경량 자원 설계

`profile`은 session의 model/provider 선택 축으로 작동한다. 일반 session 생성이 첫 ref를 active로 두는 경로와 fallback-aware 소비 경로는 구별해야 한다 ([resolve profile](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/config/config.ts#L928-L943), [activeRef](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L286-L298)). subagent는 새 session identity를 만들 수 있지만 같은 `cwd`, plugin snapshot, permission service/router 등 runtime 자원을 공유하는 경로가 있다 ([subagent factory](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L594-L638)). 따라서 profile을 독립 계정·메모리·plugin root·gateway/process의 경계로 해석할 근거는 없다.

관측 가능한 “경량” 장치는 저해상도 progress ring, 제한된 snapshot, resource logging의 watermark/heartbeat 억제 등이다. progress는 token 단위 trace가 아니고 자원 샘플은 task별 귀속이 아니다 ([live progress](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/live-subagents.ts#L44-L100), [resource sample](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/resource-sample.ts#L100-L189)). 이를 RAM 사용량이 작다거나 저부하라는 보장으로 일반화할 수 없다.

## Recovery와 관찰성: 서로 다른 복구 층

| 개념 | 확인된 구현 | 보장하지 않는 것/미확인 |
|---|---|---|
| Process restart | SIGTERM stop/deadline 및 restart handoff 경로가 존재한다. shutdown은 정리 절차와 8초 강제 종료 deadline을 둔다 ([stop/SIGTERM](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L1123-L1194)). | 모든 정리/flush 완료, OS 수준 작업 종료, 외부 효과의 취소를 보장하지 않는다. |
| Transcript restoration | session JSONL replay/inspect 경로와 세션 manager가 존재한다 ([inspect](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/inspect/index.ts#L211-L272)). | 대화 재생은 중단된 task 재실행이나 task status 복원이 아니다. 전체 세션 내구 의미는 미확인. |
| Durable job recovery | inbound journal/obligations/outbox로 inbound authority와 미응답 알림을 복구/이관하는 경로가 있다. 주석은 interrupted source authority transfer와 work replay를 구분한다 ([handoff boot](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/background-handoff-boot.ts#L12-L30)). | live subagent Map의 durable task ledger 및 in-flight LLM 작업 재실행이 확인된 것은 아니다. |
| Effect reconciliation | channel obligation/outbox는 응답 의무/전송 복구를 다룬다. | 임의 tool/API side effect의 exactly-once, idempotency, 사후 조정은 확인하지 않았다. |
| Runtime observability | live snapshot, completion metadata, inspect replay/live tail, resource report/sample가 있다 ([snapshot](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/live-subagents.ts#L267-L289), [inspect](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/inspect/index.ts#L223-L272)). | snapshot을 사용자에게 내보내는 모든 경로를 확인한 것은 아니다. progress 요약은 상시 trace가 아니다. |

Timeout/cancel은 특히 논리 상태와 물리 종료를 분리한다. `session.prompt`가 signal을 받지 않는 경우 timeout 이후 underlying 호출이 계속될 수 있다는 주석이 있으며, drain timeout은 실패 settlement 뒤 abort를 기다리지 않을 수 있다 ([timeout contract](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L90-L107), [timeout race](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.ts#L78-L127)).

## 테스트: 읽은 것과 실행한 것

**실행한 테스트: 없음.** 테스트 실행은 요청에서 금지된 실행에 포함될 수 있으므로 하지 않았다. 읽은 테스트 소스는 다음 범주를 포함한다.

- delegation: `spawn-subagent.test.ts`, `.process.test.ts`, `.roster.test.ts`, `.obligations.test.ts`, `subagents.test.ts`, `live-subagents.test.ts`, `subagent-drain.test.ts`, `subagent-output.test.ts`, `subagent-cancel.test.ts`, `subagent-completion-bridge.test.ts` 등. 테스트는 분기·fake/session stub 중심이며 provider 실동작/OS teardown을 입증하지 않는다.
- runtime/recovery: `run/index.test.ts`, `background-handoff-boot.test.ts`, `broker.test.ts`, channel journal/obligation/outbox 관련 테스트. 모든 assertion을 이 보고서에서 재검토한 것은 아니다.
- observability/resource: `inspect/live.test.ts`, `inspect/index.test.ts`, `resource-report.test.ts`, `resource-sample.test.ts`. 파싱/상태/가짜 server 경로 확인이지 운영 환경 정확도나 부하 보증이 아니다.
- profile/config: `config.test.ts`, `subagents.test.ts`에 profile parsing/override/fallback 관련 사례가 있다. profile이 독립 runtime 경계라는 증거는 아니다.

## Ragna 비교 프레임 (관찰 대조, feature 점수·승자 없음)

| Ragna 축 | TypeClaw에서 확인한 대조 메커니즘 | 한계/반례 |
|---|---|---|
| **M1: chat/task/observability** | AgentSession/transcript, spawn task ID/live registry, completion/output 조회, inspect와 자원 로그가 서로 다른 층으로 존재한다. | live task 상태와 transcript는 동일하지 않으며, snapshot UI 연결을 전수 확인하지 않았다. publish/broadcast도 결과 본문 전달 성공과 다르다. |
| **M2: criteria-gated independent lanes + optional lane supervisor** | recursive capability/depth 제한, child completion drain, `<review>`/`<report>` 형식 guard는 위임/집계를 구성한다. | 사전 acceptance criteria를 독립 lane에서 정의·검증하고 supervisor가 승인하는 계약은 확인되지 않았다. profile/session이 독립 lane instance도 아니다. |
| **Heterogeneous executors/integrations 후보** | plugin/MCP/channel/tool 경계와 factory 기반 subagent 세션은 확장 표면을 제공한다. | 후보 경계와 검증된 executor lifecycle은 다르다. 모든 executor가 취소·recovery·result semantics를 공유한다는 사실은 미확인. |
| **잠정 M3: 독립 저오버헤드 profile gateways** | profile별 model ref 선택과 제한된 progress/resource 관측은 비교 가능한 조각이다. | 독립 gateway/process/account/memory/resource quota는 확인하지 못했다. “저오버헤드” 성능·RAM 보장은 측정되지 않았다. |

## 증거 ledger: 핵심 주장과 반증 가능성

| 주장 | 유형 | 주요 직접 근거 | 한정/불리한 증거 |
|---|---|---|---|
| 부팅 전 자원을 disposer stack으로 추적하고 역순 cleanup한다. | reachable path + 주석 의도 | [`startAgent`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L165-L192) | cleanup은 best-effort이며 개별 외부 자원 정리는 추가 검증 필요. |
| background subagent는 task ID/live state로 분리되며 broadcast와 result 조회가 다르다. | reachable path | [`spawn-subagent.ts`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L330-L470), [`output`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/subagent-output.ts#L113-L185) | live state는 Map; transcript/obligation은 다른 책임. |
| coalescing은 duplicate suppression이지 전역 concurrency quota가 아니다. | 코드 경로 범위의 결론 | [`coalescing`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/subagent-coalescing.ts#L1-L24), [`spawn key`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/tools/spawn-subagent.ts#L216-L230) | 다른 미검토 계층에 별도 한도가 있을 가능성은 배제하지 않음. |
| report guard는 acceptance gate와 다르다. | reachable path 해석 | [`runSession`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L293-L499) | 저장소 전체 prompt/plugin을 전수 읽지 않아 전역 부재 주장은 아님. |
| timeout/terminal status는 실제 외부 작업 종료를 뜻하지 않을 수 있다. | 코드 주석 + settle/abort 순서 | [`timeout`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagents.ts#L90-L107), [`drain`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/subagent-drain.ts#L78-L127) | 실제 provider의 abort 반응은 실행하지 않아 미확정. |
| profile은 독립 gateway가 아니라 우선 session model-selection 축으로 읽힌다. | 구성 경로 관찰 | [`agent session`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/agent/index.ts#L207-L213), [`subagent sharing`](https://github.com/typeclaw/typeclaw/blob/9b93be0ca303f92a13550a74f16d1101364a5c2a/src/run/index.ts#L605-L638) | 전체 설정·별도 process/profile 경로 전수조사는 아님. |

## 검색 범위와 미확정 질문

slice 및 원본 근거에서 깊게 다룬 경로: `src/cli/{index,run}.ts`; `src/run/{index,background-handoff-boot,subagent-coalescing,resource-report,resource-sample}.ts`; `src/agent/{index,subagents,session-origin,live-subagents,subagent-drain}.ts`; `src/agent/tools/{spawn-subagent,subagent-output,subagent-cancel,subagent-access}.ts`; `src/channels/{inbound-journal,background-obligations,recovery-outbox,subagent-completion-bridge}.ts`; `src/stream/broker.ts`; `src/inspect/{index,live}.ts`; memory plugin의 load/index/append 경로; 관련 테스트와 README 및 `docs/content/docs/internals/message-stream.mdx` 일부.

미검토/부분 검토: 저장소의 모든 docs·schemas·channel adapter와 server/protocol, 모든 plugin prompt, provider 내부, container/sandbox 및 모든 config reload 경로의 완전한 호출 추적, 실제 외부 전송/도구 effect, 모든 테스트 assertion. 따라서 전체 저장소에서 기능이 “없다”고 하지 않는다. 이 범위에서 특정 독립 executor, per-profile gateway, per-task quota, durable live-task recovery 경로를 찾지 못했다는 범위 제한 표현만 사용한다.

열린 검증 질문:
1. 여러 실제 provider 호출에서 timeout/abort 이후 물리 작업이 언제 끝나며 side effect는 어떻게 추적되는가?
2. process crash 직전/직후 live subagent와 channel obligation/outbox가 함께 있는 경우 실제 복구 순서와 중복 응답 가능성은 무엇인가?
3. inspect/live와 `LiveSubagentRegistry.snapshot()`이 사용자-facing UI/CLI에서 어떤 권한·수명으로 연결되는가?
4. 동시 subagent 작업 상한이 조사한 spawn/coalescing 외 다른 계층에서 적용되는가?
5. profile별 credentials/account/memory/plugin root가 별도 process 구성으로 연결되는 경로가 있는가?
6. resource report/sample 수치의 실제 환경별 정확도·관측 오버헤드는 무엇인가? 본 조사는 실행·측정을 금지했으므로 답하지 않는다.

## 독립 검증이 특히 필요한 5개 주장

1. **Acceptance criteria 부재 범위:** 조사 경로에서는 사전 criteria + 독립 승인을 확인하지 못했지만, 미검토 plugin prompt/docs 전체까지 확대해 “없다”고 해석하면 안 된다. `runSession`의 형식 guard와 저장소 전체 검증을 독립 검토할 필요가 있다.
2. **Timeout 뒤 실제 실행 지속:** 주석과 Promise race는 지속 가능성을 명시하지만, provider별 실제 취소·요청 종료 시점은 미실행이다. 운영 동작으로 일반화하기 전에 독립 provider-path 검증이 필요하다.
3. **재시작 및 durable recovery 경계:** journal/obligation/outbox의 책임 구분과 live Map을 혼동하지 않았는지, crash/restart 통합 경로 및 effect 중복 가능성을 독립 확인해야 한다.
4. **Profile 격리 한계:** 읽은 factory에서는 model 선택과 runtime 공유가 보인다. 다른 config/container/CLI entry point의 독립 profile gateway가 존재하는지 별도 전수 추적이 필요하다.
5. **동시성 상한 및 경량 자원 해석:** coalescing key를 global semaphore로 오독하지 않았는지 호출 전 경로를 더 확인해야 한다. resource sampler는 관측 코드일 뿐 RAM/성능 보증이 아니며 실제 비용은 측정되지 않았다.
