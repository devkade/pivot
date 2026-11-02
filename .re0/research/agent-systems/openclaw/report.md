# OpenClaw 아키텍처 조사 종합

## 커밋과 조사 범위

- 공식 저장소: [`openclaw/openclaw`](https://github.com/openclaw/openclaw)
- 고정 커밋: `aee313609a4d3d01185905f60089daa744fec7c2`
- 로컬 clone `/tmp/ragna-github-research/openclaw`의 HEAD가 지정 SHA와 일치함을 확인했다. Clone의 tracked file은 54,960개. Clone은 수정하지 않았다.
- 근거는 이 커밋의 저장소 소스, 테스트, 스키마, 문서뿐이다. 테스트는 읽었고 실행하지 않았다. 프로젝트 코드 실행, 설치, 서비스 시작, 계정/자격증명 접근은 하지 않았다.
- 기존 slice `slice-1.md`부터 `slice-6.md`까지 모두 읽었다. 그 중 런타임/호출부/테스트 내용을 source에서 재확인했고, 특히 slice에 불완전했던 inbound path, swarm/collect, 다중 agent 문서의 제한을 반영했다. 이 문서는 slice 요약을 근거로 삼지 않고 각 주요 주장에 고정 SHA의 GitHub blob 인용을 붙인다.

## 아키텍처 개요

```text
Channel / account adapter
  → durable ingress admission/queue (경로와 채널 구현에 따라 다름)
  → binding/account/peer에서 agent + session 선택
  → inbound context 확정
  → dispatchInboundMessage
       ├─ keyed foreground reply lease (일부 dispatcher 경로)
       ├─ dispatchReplyFromConfig / group-thread dispatch
       ├─ agent turn + tools / provider 경로
       └─ ReplyDispatcher → outbound delivery/hooks
  → session/transcript state 및 별도 durable delivery/ingress state

Gateway process
  ├─ profile로 config/state root 선택
  ├─ 여러 agent/persona의 workspace, agentDir, session store
  ├─ plugin metadata → startup plan → registry contributions/services
  ├─ subagent/ACP spawn → accepted receipt → announce/parent delivery
  └─ startup trace + diagnostics timeline (진단 경로, 작업 ledger 아님)
```

다이어그램은 단일한 보편 경로라는 뜻이 아니다. 실제 ingress는 채널 확장에 따라 다르고, buffered/legacy/projected/routed dispatcher도 나뉜다. `dispatchInboundMessage`는 finalized inbound context를 만들고 `dispatchGroupThread` 또는 기본 `dispatchReplyFromConfig`로 이어져 dispatcher 결과를 반환한다([`src/auto-reply/dispatch.ts`, `dispatchInboundMessage`, L223-L298](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L223-L298)). buffered 경로는 keyed foreground lease를 예약하고 settlement 때까지 기다린 뒤 해제하며, 질문 응답 및 active-run-safe command에는 예외가 있다([같은 파일, lease 및 buffered core, L98-L154](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L98-L154), [L310-L388](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L310-L388)).

## 용어 구분

| 용어 | 이 조사에서의 의미 | 혼동하면 안 되는 것 |
|---|---|---|
| Gateway instance | 하나의 장기 실행 gateway 프로세스/런타임 | profile이나 agent persona와 동일하지 않음 |
| profile | CLI에서 state/config 경로와 일부 환경을 선택하는 프로세스 구성 | Gateway 내부 lane 격리 또는 보안 sandbox 아님 |
| agent / agentId | persona, workspace, agentDir, auth/model 및 session-store를 묶는 구성 경계 | 항상 완전한 자원·계정 격리는 아님 |
| session | 대화 이력/라우팅 키를 가진 대화 실행 컨텍스트 | 독립 프로세스 또는 durable task와 같지 않음 |
| foreground task/turn | 한 inbound 메시지의 agent turn, 상태/결과는 해당 호출 및 세션 경로에 따름 | task concurrency, process 수와 동일하지 않음 |
| subagent | `sessions_spawn`으로 별도 child run/session을 실행하는 기능 | 독립 Gateway instance 아님 |
| swarm collector / `collect` | 대량 병렬 fan-out용 collector child 선택지와 관련 그룹/결과 수집 | 일반 child spawn과 requester completion 통지가 같지 않음 |
| independent instance | profile/별도 프로세스 배치 관점에서 서로 분리된 Gateway | 한 프로세스의 다중 agent/session/subagent와 다름 |
| supervisor | 팀 preset 문서의 coordinator 역할 또는 announce/parent 전달 경로 | acceptance criteria를 기계적으로 판정하는 evaluator가 아님 |

다중 agent 문서는 agent를 workspace, agentDir, SQLite-backed session history를 포함하는 persona 단위로 설명한다([`docs/concepts/multi-agent.md`, L1-L27](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L1-L27)). 다만 workspace는 hard sandbox가 아니며 plugin storage는 자동 분리되지 않고, auth 상속 및 cross-agent session 접근 정책도 존재한다([L28-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L28-L42), [L165-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L165-L177)).

## 상태/자원 소유권

| 자원/상태 | 소유자·저장 위치 관찰 | 수명/보장 한계 |
|---|---|---|
| CLI 환경/profile | `applyCliProfileEnv`와 profile resolver | 기본 경로를 바꾸지만 명시적 경로 override를 보존할 수 있음. 다른 프로세스 간 격리 테스트는 별개 |
| inbound message admission | `ChannelIngressQueue` 인터페이스는 pending/claim/completed/dead-letter와 claim token 연산을 정의 | durable queue 구현/채널별 호출부 전부를 이 보고서에서 연결하지 않아 일반화 불가 |
| agent session/transcript | 문서상 agent별 SQLite store (`<agentDir>/openclaw-agent.sqlite`) | DB 경로/문서 설명은 crash 중 쓰기 및 task 재개 보장이 아님 |
| foreground reply ordering | `dispatch.ts`의 프로세스 내 keyed FIFO lease | dispatcher 적용 경로에 한함. 독립 프로세스 간 동기화 증거 아님 |
| accepted subagent spawn | `accepted-session-spawn.ts`의 operational-run별 WeakMap receipt | caller가 spawn 결과를 잃어도 실행 중 메모리에서는 accepted fact를 보존하는 경로. 프로세스 재시작 durable ledger 아님 |
| child run lifecycle | subagent run/session registry 및 announce API에서 조회/대기 | pending child/descendant는 announce/cleanup을 retryable 상태로 미룰 수 있음 |
| plugin contribution | registry record, registrar/host, plugin instance disposal 및 gateway service stop | rollback은 snapshot 복구 및 resource retire를 시도하나 모든 cleanup 성공/중복 stop 결과를 보장하지 않음 |
| startup observability | 프로세스 메모리 집계, stderr progress, 선택적 JSONL diagnostics timeline | timeline은 best-effort 진단. durable task history/감사 ledger로 입증되지 않음 |
| operator restart recovery authority | durable session entry의 원래 operator source를 현재 정책으로 재검증하고 새 authority 발급 | authorization recovery 경로. 일반 agent task/transcript의 복원과 별개 |

Claim 인터페이스는 pending/claim/complete/release/fail/resubmit 등을 분리하고 claim token을 completion/release/failure에 사용한다([`src/channels/message/ingress-queue.types.ts`, L1-L38](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.types.ts#L1-L38), [L75-L167](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.types.ts#L75-L167)). 이는 API 계약으로, 그 자체가 특정 channel에서 실제 DB queue로 연결되는 호출 경로나 exactly-once 효과를 입증하지 않는다.

## 실제 흐름: inbound → agent/task → reply

### Inbound dispatch와 reply

`dispatchInboundMessage`는 `finalizeInboundContext`로 메시지 컨텍스트를 정규화하고, 선택 설정이면 수신 diagnostic 기록을 남긴다. agent-run start 관찰 callback은 reply runId를 갱신할 수 있다. 이후 `withReplyDispatcher` 안에서 timeline span을 감싸고 group-thread 경로를 먼저 시도한 뒤 기본 `dispatchReplyFromConfig`를 호출한다([`src/auto-reply/dispatch.ts`, L223-L298](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L223-L298)). buffered dispatcher는 foreground lease와 delivery hooks를 구성하고 settlement 후 lease를 release한다([L310-L388](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L310-L388)). 실제 특정 채널에서 이 엔트리를 부르는 adapter, agent runner/provider의 완전한 end-to-end 체인은 이번 종합에서 모두 추적하지 않았으므로 diagram의 앞뒤 연결은 각 경로의 존재와 contract를 종합한 것이지 모든 요청에 보편적이라는 주장이 아니다.

다중 agent 문서의 라우팅 규칙은 binding에서 channel/account/peer 등으로 agent를 정하고 가장 구체적인 일치가 우선하며, 같은 tier는 설정 순서를 따른다고 설명한다. 미매칭 요청이 임의 첫 agent로 가는 것이 아니라 fallback owner가 없으면 미-dispatch될 수 있다([`docs/concepts/multi-agent.md`, L253-L290](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L253-L290)). 이것은 문서화된 routing 의도다. 구체 ingress adapter와 모든 binding resolution 구현/테스트를 여기서 전수 추적해 검증한 것은 아니다.

### Task spawn, acceptance, completion/reply

`createSessionsSpawnTool`은 입력을 검사해 `visible`, native `subagent`, ACP runtime을 나눈다. `collect`에 대한 제한, completion target 제약, runtime availability/tool policy를 검사하고, `expectsCompletionMessage`를 `collect`가 아니고 명시적으로 false가 아닌 경우 true로 설정한다([`src/agents/tools/sessions-spawn-tool.ts`, L359-L488](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L359-L488)). Visible spawn, ACP spawn, native `spawnSubagentDirect`는 별도 호출 경로이며 결과마다 `recordAcceptedSessionSpawn`을 실행한다([L489-L566](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L489-L566), [L580-L688](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L580-L688)). 이처럼 공통 tool이 있어도 실행기 동작은 저절로 단일화되지 않는다.

Acceptance receipt의 merge 규칙은 run 인스턴스에 accepted child를 기록하며, 같은 runId의 이미 받아들인 항목을 후속 projection이 지우지 않게 한다([`src/agents/accepted-session-spawn.ts`, L1-L78](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/accepted-session-spawn.ts#L1-L78)). 읽은 테스트는 spawn이 성공한 뒤 caller가 결과를 잃는 실패 사례에서도 receipt 유지와 새 operational run 인스턴스의 분리를 검사한다([`src/agents/tools/sessions-spawn-tool.completion.test-support.ts`, L84-L114](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.completion.test-support.ts#L84-L114)). 이는 메모리상 acceptance accounting이지 재시작 후 회복되는 persistent queue라고 볼 수 없다.

Announce 경로는 child settle 및 pending descendant 여부를 확인하고, 필요하면 findings를 읽어 requester/parent에 전달하거나 깨우는 흐름이다([`src/agents/subagents/announce/subagent-announce.ts`, L170-L239](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/subagents/announce/subagent-announce.ts#L170-L239), [L270-L370](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/subagents/announce/subagent-announce.ts#L270-L370)). Delivery는 direct reply와 requester steer/fallback 및 delivery 증거 분류를 갖는다([`subagent-announce-dispatch.ts`, L89-L160](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/subagents/announce/subagent-announce-dispatch.ts#L89-L160), [`subagent-announce-direct-response.ts`, L63-L189](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/subagents/announce/subagent-announce-direct-response.ts#L63-L189)). 통지/전달 완료 증거는 산출물이 acceptance criteria를 충족했다는 검증과 다르다.

## Supervisor와 acceptance criteria: 문서 의도 vs reachable path

- **문서화된 의도:** team preset은 `coordinator`, `researcher`, `writer`, `reviewer` 역할과 별도 workspace/role contract를 만들며 coordinator가 bounded work를 나누고 결과 artifact를 확인·통합해 인간에게 보고한다고 설명한다([`docs/concepts/multi-agent.md`, L87-L121](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L87-L121)).
- **기계적 제어의 한계:** `delegationMode: "prefer"`는 prompt guidance이며 scheduler가 아니고, `allowAgents`는 spawn target 범위다. preset은 기존 `agents.defaults.subagents` 및 `tools.*` 정책을 수정하지 않는다고 문서가 명시한다([L122-L147](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L122-L147)).
- **reachable source path:** tool-level spawn 검증 → runtime별 spawn → accepted receipt → child/descendant settle → delivery/announce 흐름을 확인했다(위의 source citations). `collect`는 대량 병렬 fan-out을 위한 collector child로 schema에 명시되고 completion notification은 없도록 표현된다([`sessions-spawn-tool.ts`, L200-L220](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L200-L220)).
- **criteria 검증:** 조사한 announce/aggregation 호출부에서 사용자 또는 lead가 준 criteria를 산출물과 비교해 pass/fail, 재작업 요구, 승인 상태로 기록하는 evaluator path는 확인되지 않았다. `readChildCompletionFindings` 및 전달은 결과 수집/전달이며 합격 판정이라 하지 않는다. 이는 조사 경로에 대한 관찰이지 저장소 전체 부재 주장이 아니다.
- **테스트:** spawn completion tests는 옵션 전파와 caller result-loss 수용을 검증하도록 작성됐고, 실행하지 않았다. 문서상 team preset의 end-to-end acceptance 및 자동 재작업을 입증하는 테스트는 이번 검색에서 확인하지 못했으며 전체 test corpus를 전수 감사한 것은 아니다.

## Plugin/integration 경계

Plugin startup 계획은 activation config 및 metadata snapshot/registry로 plan을 해석하는 별도 단계다([`src/plugins/gateway-startup-plugin-loader.ts`, L33-L70](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/gateway-startup-plugin-loader.ts#L33-L70)). Registry는 API/registrar를 조립하고 plugin instance API를 감싼다([`src/plugins/registry.ts`, L30-L49](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L30-L49)). Registrar의 Decision Provider 예시는 manifest ownership, 입력 형태, 중복 ID를 검사한 뒤 host를 registry에 연결하고 plugin instance dispose 및 gateway service stop에 수명을 연결한다([`src/plugins/registry-registrars.ts`, L20-L59](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry-registrars.ts#L20-L59)). 등록 실패 rollback은 projection/state 복구와 instance resource retire를 다루며 inspection resource owner가 있을 때 cleanup을 그쪽에 위임한다([`src/plugins/registry.ts`, L51-L79](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/plugins/registry.ts#L51-L79)).

이는 경계와 실제 코드 경로의 예이지, 모든 extension이 활성화됨, 모든 API가 격리됨, 특정 credential store가 안전함을 뜻하지 않는다. Workspace 선언만으로 plugin 런타임 활성화를 추론할 수 없다([`pnpm-workspace.yaml`, L1-L4](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/pnpm-workspace.yaml#L1-L4)). ACP도 `sessions_spawn`에서 backend availability, inherited tool allow/deny, visible/native 차이로 갈라지는 구체 예이며 이질적 executor는 공통 tool 외에 각기 다른 경계/제약이 따른다([`sessions-spawn-tool.ts`, L515-L566](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L515-L566), [L580-L641](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L580-L641)).

## Profiles, isolation, lightweight-resource 설계

`--profile`/`--dev` 처리와 profile env 적용은 프로세스 구성 선택이다([`src/cli/profile.ts`, L17-L73](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.ts#L17-L73), [L76-L145](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.ts#L76-L145)). 이름별 state directory 계산은 기본 홈과 분리된 경로를 만들지만 명시 override의 행동도 존재한다. profile test는 환경 변수/경로 선택을 검증하도록 작성됐을 뿐 Gateway 프로세스 2개의 실제 자원 독립성을 증명하지 않는다([`src/cli/profile.test.ts`, L1-L45](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.test.ts#L1-L45), [L46-L190](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.test.ts#L46-L190)).

한 프로세스 내 agent는 별도 workspace/agentDir/session DB를 갖는다고 문서화되나 workspace가 sandbox는 아니며, plugin store global, agent별로 설정해야 하는 Memory Wiki scope, 계정 전역 접근 정책, cross-agent session visibility와 auth inheritance가 예외다([multi-agent.md L28-L42](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L28-L42), [L184-L203](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L184-L203), [L220-L251](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L220-L251)).

Light resource 관점에서 실제 코드에 보이는 선택은 subagent `lightContext`의 선택적 입력이며 visible 및 ACP에는 제약이 있다([`sessions-spawn-tool.ts`, schema L180-L220](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L180-L220), [validation/call L515-L566](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L515-L566)). 이를 RAM 저감 또는 성능 보장으로 해석할 근거는 없다. 독립 profile Gateway를 위한 저오버헤드 gateway 설계/측정치를 확인하지 못했다. README benchmark나 언어/구조에 대한 직관으로 성능·메모리 결론을 내리지 않는다.

## 독립 검증 반영: queue 구현 및 미해결 이견

Verifier가 추가로 추적한 ingress 경로에는 stale claim을 pending으로 복구하고 snapshot conflict 시 재시도하는 실제 drain/DB kernel 경로가 있다 ([drain](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697), [claim retry](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.ts#L237-L319), [kernel recovery](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.kernel.ts#L229-L298)). 따라서 queue를 단지 타입/API 계약이라고 축소하면 안 된다. 다만 이 claim recovery가 외부 effect와 원자적이거나 exactly-once라는 증거는 아니며, 모든 adapter부터 dispatch/effect까지 end-to-end 연결도 미확정이다.

Accepted spawn receipt는 operational run instance를 key로 한 WeakMap 상태이며 영속 task ledger가 아니다 ([구현](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/accepted-session-spawn.ts#L1-L41)). 완료 전달/announce를 criteria 기반 산출물 판정과 동일시하지 않는다. Verifier 또한 저장소 전체에서 criteria evaluator가 없다고 단정하지 않았다. 이 수정은 검증자가 추가로 읽은 source 근거를 반영하며, report의 기존 검색 범위 설명을 전수조사 주장으로 바꾸지 않는다.

## Recovery와 observability: 서로 다른 종류

| 종류 | 확인된 메커니즘 | 확인되지 않은 보장 |
|---|---|---|
| 프로세스 restart | CLI의 respawn/bootstrap 및 Gateway 시작/종료 경계 | 현재 task가 자동 재실행되거나 대화 턴이 이어짐 |
| transcript restoration | agent session history 저장소 문서/경로 존재 | 미완료 task의 실행 stack/provider 상태까지 복구 |
| durable job recovery | ingress queue API에 claim, pending, dead-letter, resubmit 표현 존재; operator restart recovery에서 durable source 검증 경로 존재 | 모든 spawn/job이 그 queue에 기록되거나 exactly-once effect로 재개됨 |
| effect reconciliation | 일부 acceptance receipt, delivery outcome/claim state 및 announce 절차 | 외부 메시지 발송·파일 변경·구매 등의 효과와 task ledger를 전역적으로 조정 |
| startup observability | `startup-trace` progress/span 및 diagnostics timeline JSONL | 사용자 작업별 SSOT, durable trace, 모든 lane/provider 자동 관측 |

Operator recovery는 durable session entry의 source/revision/identity를 검증하고 현재 정책을 다시 확인한 후 새 authority를 발급한다([`src/gateway/operator-run-recovery.ts`, L70-L95](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/operator-run-recovery.ts#L70-L95), [L121-L189](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/operator-run-recovery.ts#L121-L189), [L264-L298](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/gateway/operator-run-recovery.ts#L264-L298)). 이는 operator authorization recovery이며 일반 transcript/job resume의 증거가 아니다. Context overflow 함수는 안내 문구를 구성하는 경로이지 compaction/recovery 실행 자체가 아니다([`agent-runner-context-recovery.ts`, L116-L140](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/reply/agent-runner-context-recovery.ts#L116-L140)).

Startup trace의 `measure`는 단계 시간 및 실패를 기록하며, diagnostics timeline은 선택적 JSONL writer를 제공한다([`src/cli/startup-trace.ts`, L260-L350](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.ts#L260-L350), [`src/infra/diagnostics-timeline.ts`, L110-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/infra/diagnostics-timeline.ts#L110-L177)). Timeline 쓰기 오류는 best-effort 경고 경로이며 재생 가능한 durable ledger로 확인되지 않았다. 시작 trace 테스트는 단계/버퍼링/파일 이벤트의 제한된 사례를 검증하도록 작성됐다([`startup-trace.test.ts`, L92-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L92-L177)).

## 비교 렌즈 (설계 채택 또는 점수화가 아님)

| Ragna 비교 범주 | 관찰된 OpenClaw 메커니즘 | 구분/주의 |
|---|---|---|
| **M1 chat/task/observability** | inbound dispatch, 세션 기반 대화, foreground ordering lease, ingress queue 계약, startup/diagnostics trace | 시작 진단은 task ledger가 아니다. transcript persistence는 자동 task resume가 아니다. 모든 ingress-to-provider-to-delivery path를 동일 수준으로 추적하지 않았다. |
| **M2 criteria-gated independent lanes + optional lane supervisor** | agent/persona 경계와 coordinator 팀 문서, native/ACP/visible child 실행, accepted receipts, descendant settle 및 announce | `prefer`가 scheduler가 아니며, announce/finding 전달은 criteria evaluator가 아니다. 별도 agent는 항상 완전 격리된 lane이 아니다. 자동 rework/criteria pass gate는 확인 경로에서 미확인. |
| **후보: heterogeneous executors/integrations** | native subagent, ACP backend, visible session, plugin registry 및 channel/account extension 경계 | 서로 다른 validation, permission, lifecycle 경로가 존재한다. 공통 spawn 도구/registry만으로 실행 의미가 균질해지지 않는다. 실제 모든 plugin/실행기 호환성은 조사 밖. |
| **잠정 M3: independent low-overhead profile gateways** | named profile이 config/state 경로를 선택할 수 있고 별도 프로세스 instance라는 구분은 가능 | 저오버헤드 여부·RAM·성능·독립성 측정은 미확인. profile env 경로는 자원 격리/보안 sandbox와 같지 않다. 구현안으로 승격하거나 우열 판정하지 않는다. |

## 테스트: 읽은 것과 실행한 것

실행한 테스트는 없다. 소스/테스트 읽기는 다음의 특정 assertion 범위에 한정해 인용했다.

- `src/auto-reply/dispatch.ts`는 읽어 inbound dispatch 및 foreground lease path를 확인했다. 이 보고서에서 dispatch test suite의 모든 사례를 읽거나 실행했다고 주장하지 않는다.
- `src/agents/tools/sessions-spawn-tool.completion.test-support.ts`의 caller-result-loss/receipt 사례를 읽었다([L84-L114](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.completion.test-support.ts#L84-L114)).
- `src/cli/profile.test.ts`의 profile env/path 선택 테스트 범위를 읽었다([L1-L45](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.test.ts#L1-L45), [L46-L190](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/profile.test.ts#L46-L190)).
- `src/cli/startup-trace.test.ts`의 progress, milestones, JSONL events 및 config-enabled buffered events 사례를 읽었다([L26-L90](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L26-L90), [L92-L177](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/startup-trace.test.ts#L92-L177)).
- `src/cli/one-shot-exit.test.ts`의 command settle 후 finalizer/cleanup ordering 사례를 읽었다([L109-L179](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/cli/one-shot-exit.test.ts#L109-L179)). 이는 CLI 종료 helper 동작이지 Gateway task cancellation 전수 테스트가 아니다.
- `src/gateway/operator-run-recovery.test.ts`와 `src/auto-reply/reply/agent-runner-context-recovery.test.ts`의 관련 사례를 slice note와 source line reference에 따라 확인했다. 모든 fixture/assertion 또는 실행 결과가 아니다.

## 검색 범위 및 미검토 범위

**검색/열람한 경로:** `.re0/research/agent-systems/openclaw/slice-1.md`~`slice-6.md`; clone commit/status; `docs/concepts/multi-agent.md`; `src/auto-reply/dispatch.ts`; `src/agents/tools/sessions-spawn-tool.ts`; `src/agents/accepted-session-spawn.ts`; `src/agents/subagents/announce/`의 flow/dispatch/direct-response; `src/channels/message/ingress-queue.types.ts`; `src/cli/profile.ts`, `profile-utils.ts`, `profile.test.ts`; `src/plugins/gateway-startup-plugin-loader.ts`, `registry.ts`, `registry-registrars.ts`; `src/gateway/operator-run-recovery.ts` 및 관련 테스트; `src/cli/startup-trace.ts` 및 테스트, `src/infra/diagnostics-timeline.ts`; 관련 one-shot exit/runtime cleanup 자료.

**검색해도 전수 읽지 않은 범위:** 모든 channel extension ingress adapter와 실제 DB-backed ingress queue 연결; 전체 routing resolver/schema와 채널별 route tests; `dispatchReplyFromConfig` 이후 모든 provider/model/tool call 및 channel delivery effect; `subagent-spawn.ts` 내부 전체; ACP backend 내부; swarm collector aggregation의 전체 구현/테스트; plugin module import/evaluation부터 모든 extension auth/storage까지; session DB의 모든 write/reload/migration 경로; 실제 Gateway process start/stop/lock/respawn end-to-end; 일반 미완료 job의 restart recovery/effect reconciliation; 모든 observability producer/consumer; repository docs/schema/test 전체.

따라서 위에서 “확인되지 않았다”고 한 것은 **명시한 경로/검색 범위에서 확인하지 못했다**는 뜻이다. 저장소 전체에 기능이 없다는 주장으로 확대하지 않는다. 모든 인용은 slice note가 아니라 고정 SHA의 immutable blob citation이다.

## 증거 원장: 가장 중요한 경계 주장

| 주장 | 근거 및 주장 강도 |
|---|---|
| inbound dispatch는 finalized context에서 reply resolution 및 dispatcher로 이어지며 일부 경로는 같은 키의 foreground ordering을 둔다 | reachable code path (`dispatch.ts` 인용). 모든 채널에 적용된다는 주장 아님 |
| subagent acceptance는 caller 응답 전후의 별도 bookkeeping이며 이 경로에서 WeakMap/run-instance 수명이다 | implementation + 읽은 caller-result-loss test. 재시작 내구성은 미입증 |
| completion announce/parent wake는 settle/finding/delivery를 다루지만 criteria verdict 증거는 아님 | 읽은 호출 경로의 제한된 결론. 저장소 전체 부재 주장이 아님 |
| team coordinator는 문서상 역할/절차이며 `prefer`는 prompt guidance, scheduler 아님 | repository docs의 명시 문구. 자동 검증/재작업이라는 해석을 반증 |
| agent/profile은 부분 분리이며 hard isolation이 아님 | multi-agent docs의 명시 예외 및 profile 코드. 보안 보장 추론 금지 |
| process restart, transcript restore, durable job recovery, external effect reconciliation은 다른 문제 | 각각 다른 상태소유/경로를 조사; 일반 task resume/reconcile은 불확정 |
| startup trace/JSONL은 diagnostic 목적이며 durable work ledger가 아니다 | `startup-trace`/timeline 구현과 test 범위. 외부 효과에 대한 audit completeness는 미입증 |

## 독립 검증이 특히 필요한 5개 주장

1. **실제 채널 ingress → queue/claim → `dispatchInboundMessage` 연결과 중복/재시도 semantics.** 현재 queue API 계약과 dispatch 구현을 각각 확인했지만 생산 경로의 모든 adapter/write/read/claim lifecycle은 추적하지 않았다. Durable ingress API만 보고 exactly-once 또는 자동 재시작 resume를 추론하면 안 된다.
2. **`sessions_spawn` acceptance 및 result-loss의 재시작 경계.** 읽은 receipt는 WeakMap 기반이며 테스트는 동일 프로세스 수명 내 사례다. Gateway 재시작 중 child가 계속 실행되는지, 재연결·중복 announce·중복 외부 effect를 어떻게 막는지 독립 추적이 필요하다.
3. **Supervisor/acceptance gate 부재의 범위.** team docs가 prompt guidance를 명시하고, 읽은 announce 경로는 settle/findings/delivery를 다룬다. 그래도 다른 tool/plugin/agent 경로에 criteria evaluator가 존재하는지 전수 조사 전에는 저장소 전체 부재로 표현할 수 없다.
4. **Agent/profile 격리 경계와 실제 자원 소유.** 문서는 global plugin store, auth inheritance, account-global policy, cross-agent visibility 및 workspace-not-sandbox 예외를 말한다. DB, credential, filesystem, channel account effect를 실제 runtime에서 분리하는 보안/장애 격리 수준은 독립 검증이 필요하다.
5. **Recovery와 observability의 내구성 및 외부 효과 정합성.** operator authority recovery와 transcript/task recovery는 다르고 timeline은 best effort다. crash 중 outbound message/tool effect가 이미 발생했는지와 ledger/session 상태를 어떻게 reconcile하는지, diagnostics가 실제 실패를 빠뜨릴 수 있는지 확인이 필요하다.
