# OpenClaw 보고서 독립 검증

## 범위와 방법

Verification used only the official `openclaw/openclaw` checkout at `aee313609a4d3d01185905f60089daa744fec7c2`. HEAD matched and the worktree was clean. The full report was read before checking the related implementation and test assertions. No code, tests, installation, or services were run, and no accounts were accessed.

상태 표기: **확인** = 인용한 구현/문서가 주장의 범위에서 직접 뒷받침, **반박** = source가 주장과 다른 사실을 보임, **한정** = 핵심은 맞으나 일반화 또는 중요한 조건이 있음, **미해결** = 검사한 경로만으로 판정 불가. “확인되지 않음”은 저장소 전체 부재를 뜻하지 않는다.

## 주요 주장 판정

### 1. Ingress queue, 중복·재시도, dispatch 연결 — **한정**

보고서는 ingress queue 인터페이스만 보았다고 기술하지만, 이 검증에서 실제 queue 구현과 drain 경로도 확인했다. `ingress-drain.ts`의 `drainOnce`는 stale claim 복구 후 unsettled 상태를 읽고 lane별 blocked set을 계산해 `queue.claimNext`를 호출한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-drain.ts#L580-L697)). `ingress-queue.ts`의 `claimNext`는 snapshot 및 selection을 준비해 `channelIngress.claimNext`를 실행하고 snapshot conflict 시 다시 시도한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.ts#L237-L319)). DB kernel은 현재 snapshot과 입력 snapshot을 비교하고 불일치 시 conflict를 반환하며, stale claim recovery는 상태를 pending으로 되돌리고 attempt 수를 증가시킨다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.kernel.ts#L229-L274)). 따라서 “queue API만 확인”은 현재 독립 검증에서 구현까지 추가로 확인된 사실에 비추어 업데이트해야 한다.

그러나 이 코드만으로 메시지 처리 또는 외부 효과의 exactly-once를 주장할 수는 없다. retry/recovery는 재시도 가능성을 보이며, queue claim 소유권과 효과 실행의 원자성은 별도 문제다. `dispatchInboundMessage`는 finalized context에서 group-thread 또는 `dispatchReplyFromConfig` 경로로 진행한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/auto-reply/dispatch.ts#L223-L298)); 이번 범위에서는 특정 모든 channel adapter가 durable admission/drain부터 해당 함수까지 실제로 연결되는 전체 호출 체인을 검증하지 않았다. 보고서의 “모든 채널에 보편적인 단일 경로라고 볼 수 없다”는 경고는 유지해야 한다.

### 2. Accepted spawn receipt의 수명 — **확인**

`accepted-session-spawn.ts`는 `WeakMap<OperationalRunInstanceRef, Map<...>>`에 receipt를 보관하고 같은 run에서 producer의 accepted 정보를 유지한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/accepted-session-spawn.ts#L1-L41)). `sessions-spawn-tool.ts`는 runtime별 `spawnAcpDirect` 또는 `spawnSubagentDirect` 이후 `recordAcceptedSessionSpawn`을 호출한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L580-L688)). 이 구조는 해당 메모리 수명 경계에서 acceptance bookkeeping을 보여주며, durable restart ledger라는 주장은 뒷받침하지 않는다. 보고서의 제한은 적절하다. 테스트 support의 caller-result-loss 사례는 읽혔지만 실행되지 않았으므로 실행 성공에 관한 증거로 취급하면 안 된다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.completion.test-support.ts#L84-L114)). 재시작 시 child 재연결, 중복 announce 및 외부 효과 억제는 unresolved다.

### 3. Completion 전달과 acceptance criteria — **한정**

Tool schema의 `completionTarget` 설명은 결과를 parent private turn으로 반환하는 조건을 명시하고, `expectsCompletionMessage`는 fire-and-forget 선택지를 제공한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L180-L220)). 구현은 `collect`/runtime/visible 등 조합을 검증하고 completion 기대값을 계산한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L359-L488)). 이로써 결과 전달 및 completion obligation의 존재는 확인되나 산출물을 별도 사용자 기준과 대조하는 자동 acceptance evaluator가 있다는 증거는 아니다.

보고서는 announce 경로에서 criteria evaluator를 확인하지 못했다고 했고 저장소 전체 부재라고 단정하지 않았다. 그 표현은 적절하다. 이 검증도 지정 경로 밖 전체 tool/plugin을 전수 검색하지 않아 evaluator 부재를 확정할 수 없다. 문서상 coordinator 역할을 실제 강제 scheduler나 pass/fail gate와 혼동하면 안 된다. `delegationMode: "prefer"`가 scheduler가 아니라고 명시한 문서 근거는 [multi-agent.md L145-L163](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L145-L163)이다.

### 4. Profile/agent 격리 — **한정**

문서는 다중 agent에 각각 workspace, `agentDir`, SQLite-backed session history를 설명하지만 workspace가 hard sandbox가 아니며 sandbox 설정 없이는 절대 경로로 호스트의 다른 위치에 접근할 수 있다고 명시한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L1-L45)). 또한 plugin storage 및 공유/접근 정책의 예외를 기술한다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L28-L42), [L165-L203](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/docs/concepts/multi-agent.md#L165-L203)). 따라서 “부분 분리이지 완전 격리 보장이 아니다”는 문서로 확인된다. profile path/env 테스트는 프로세스 간 DB·credential·filesystem·channel effect의 독립성을 증명하지 않는다. 이 자원들의 실효 분리 수준은 미해결이다.

### 5. Plugin lifecycle 및 rollback — **한정**

보고서의 startup plan, registry, registrar, disposal 및 rollback 인용은 구조와 코드 경계에 관한 근거로 적절하다. 다만 “rollback은 cleanup을 시도한다”는 의미이지 모든 리소스가 항상 회수된다는 뜻은 아니다. 독립적으로 전체 plugin import/evaluation 및 모든 extension의 실제 effect 수명은 추적하지 않았다. workspace 선언만으로 runtime 격리/활성화를 추론하지 않는 주의도 유지해야 한다. 이번 검증은 plugin 시스템에 대한 강한 성공/완전성 보장을 추가하지 않는다.

### 6. Light context 및 자원 비용 — **확인(보장 부재 표현)**

`lightContext`는 선택적 schema input이고 설명은 “Light bootstrap”으로 한정된다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L215-L225)); 값은 subagent spawn 인자로 전달되며 ACP에서는 거부된다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L535-L566), [L640-L688](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/agents/tools/sessions-spawn-tool.ts#L640-L688)). 이는 resource 최적화 의도/옵션을 보여줄 뿐 RAM, latency, throughput 또는 비용 절감을 수치로 보장하지 않는다. 보고서가 성능 결론을 유보한 것은 정확하다. 이 검증은 benchmark를 실행하지 않았으며 README 수치도 근거로 삼지 않았다.

### 7. Persistence/restart/effect recovery — **한정**

Ingress queue에는 실제 claim/recover 상태 전이가 있으므로 “durable recovery는 queue API 계약에만 있다”는 설명은 약간 축소된 표현이다. 이 범위에서 stale claim을 다시 pending으로 만드는 실제 DB 경로는 확인된다 ([blob](https://github.com/openclaw/openclaw/blob/aee313609a4d3d01185905f60089daa744fec7c2/src/channels/message/ingress-queue.kernel.ts#L264-L298)). 하지만 이는 일반 subagent/job의 실행 상태 resume 또는 outbound effect와 queue 상태를 원자적으로 조정한다는 증거가 아니다. queue 재처리는 이미 외부 효과가 발생했는지와 중복 방지 규칙을 별도로 요구한다. 보고서의 “operator recovery, transcript restore, 일반 task recovery, effect reconciliation은 별개”라는 구분은 유지된다. 이번 검증은 일반 Gateway crash 중 외부 effect와 state의 정합성 여부를 결론내리지 않는다.

### 8. Diagnostics와 durable work ledger — **한정**

보고서는 startup trace 및 diagnostics timeline을 task ledger로 동일시하지 않으며 timeline의 best-effort 성격을 든다. 이를 반증하는 사용자 작업별 durable ledger 경로는 이번 조사에서 찾지 못했지만, observability 전체를 전수 추적하지 않았으므로 “저장소 전체에 없다”가 아니라 “인용된 진단 경로는 그 보장을 입증하지 않는다”가 정확한 문구다. 테스트 파일을 읽었다는 사실은 test 실행이나 런타임 보장의 증거가 아니다.

## 보고서 보완이 필요한 누락 및 설계 관련 시사점

- **M1 ingress 계층:** 보고서 자체의 미검토 범위로 남긴 queue 연결은 핵심 claim/retry 코드까지 확인될 수 있다. 위 drain 및 DB kernel 경로를 추가하면 M1의 상태 소유권 설명이 더 정확해진다. 그래도 channel adapter부터 provider/effect까지 end-to-end 보편 체인 및 exactly-once는 미확인이다.
- **M2 child 완료:** accepted receipt와 완료 통지는 criteria 판정과 다른 신호다. 자동 gate 부재를 확정하지 말고, “확인한 spawn/announce 경로가 자동 pass/fail을 입증하지 않는다”로 표현할 것. 재시작 이후 중복 통지/효과도 열린 질문이다.
- **M3 profile/resource:** profile별 path 차이 및 `lightContext` 선택지는 낮은 RAM·성능 비용의 측정치가 아니다. 독립 Gateway instance의 비용은 이 source audit으로 판정 불가다.
- **효과 복구:** ingress stale-claim recovery가 실제라는 사실과 외부 효과 reconciliation이 있다는 주장은 분리해야 한다. claim 복구가 자동 중복 방지를 뜻하지 않는다.

## 검사한 범위와 한계

**이번 검증에서 직접 읽은 추가 source:** `src/channels/message/ingress-drain.ts`의 drain/claim 부분, `src/channels/message/ingress-queue.ts`의 `claimNext`, `src/channels/message/ingress-queue.kernel.ts`의 claim snapshot 및 stale-claim recovery, `src/agents/accepted-session-spawn.ts`, `src/agents/tools/sessions-spawn-tool.ts`, `src/auto-reply/dispatch.ts`, `docs/concepts/multi-agent.md`. 관련 테스트 지원 파일은 읽었으며 실행하지 않았다.

**여전히 미검토:** 모든 채널 ingress adapter의 저장/호출 연결, drain 이후 agent/provider/tool과 채널 발송의 완전 체인, claim 만료/재시도와 외부 효과 중복을 통합하는 end-to-end 테스트, 모든 child/ACP/swarm restart 경로, criteria evaluator가 있을 수 있는 전체 plugin/tool corpus, profile별 모든 credential/database/filesystem/channel 자원, 모든 plugin의 import/dispose 및 cleanup 결과, 일반 task와 외부 effect의 crash reconciliation, 테스트 전체 및 실제 런타임. 저장소 전체 부재/보장에 관한 단정은 하지 않는다.
