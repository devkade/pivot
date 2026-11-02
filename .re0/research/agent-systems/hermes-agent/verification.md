# Hermes Agent 보고서 독립 검증

## 범위와 방법

대상 보고서: [`report.md`](./report.md). 대상 저장소는 공식 `NousResearch/hermes-agent`의 고정 커밋 `63d0b94120027d487c9a5235b9ec64b696af1b26`이며, 아래 링크는 모두 그 커밋의 immutable GitHub blob이다. checkout의 `HEAD`가 지정 SHA와 일치했고 `git status --short` 출력은 비어 있었다. 허용된 읽기 전용 source inspection만 수행했다. 프로젝트 코드/테스트 실행, 설치, 서비스 시작, 계정/credential 접근은 하지 않았다. 이 verification 파일 외에는 수정하지 않았다.

상태 표기: **확인** = 해당 범위의 코드 경로/문서 계약이 근거에 부합, **반박** = 보고서가 생략하거나 과도하게 단정한 부분이 근거와 어긋남, **조건부** = 요지는 맞지만 적용 범위/표현을 좁혀야 함, **미해결** = 현재 추적만으로 판단 불가. 문서상 의도, 실제 호출 경로, 읽은 테스트의 주장 범위를 구별한다. 테스트 이름이나 assertion은 테스트 통과 증명이 아니다.

## 핵심 주장별 대조

### 1. Detached delegation 재시작 및 완료 전달

**판정: 조건부 확인; 보고서의 recovery 요지는 맞지만, 완료 replay 경로를 더 명시해야 한다.**

`record_unit_child()`는 완료 child를 `result_json`에 best-effort 저장하고, 실패해도 live result는 계속 진행한다. `recover_abandoned_delegations()`는 owner process가 사라진 running/finalizing row를 `unknown`으로 분류하며, 저장된 batch child는 복원하고 미기록 child만 `unknown`으로 둔다. 이는 작업 worker를 다시 띄우는 로직이 아니라 결과 상태 및 pending completion을 만드는 처리다 ([`tools/async_delegation.py`#L216-L226](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L216-L226), [#L260-L308](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L260-L308)).

다만 “completion consumer는 추적하지 않았다”는 보고서 범위 설명은 안전한 보수적 표현이지만, 저장소에는 재시작 후 pending 완료를 queue에 복구하는 경로가 확인된다. `restore_undelivered_completions()`는 먼저 abandoned row를 분류하고, `delivery_state='pending'` 및 event가 있는 종료 상태를 fresh in-memory queue에 넣는다. 오래된 완료는 dropped로 전이할 수 있다 ([`tools/async_delegation.py`#L310-L355](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L310-L355)). Gateway의 secondary profile ledger 복구와 실행 중 orphan sweep도 존재한다 ([`gateway/run_notifications.py`#L1758-L1780](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_notifications.py#L1758-L1780)). 소비 측에서는 claim/ack API가 교차 프로세스 중복 인계를 막는 gate로 설명된다 ([`tools/async_delegation.py`#L365-L386](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L365-L386), [#L430-L458](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L430-L458)). 따라서 정확한 보정은 “재시작 시 완료/unknown 결과를 재전달 대상으로 복구할 수 있으나, 원래 task 실행을 재개하거나 외부 효과를 reconciliation하지 않는다”이다. Queue에 복원됨과 사용자/모델에 성공적으로 전달됨도 동일하지 않다.

테스트 파일은 실제 subprocess를 구성해 owner 종료 뒤 복구하는 E2E 형태와 단일·다중 child 부분 결과를 검사하는 코드를 포함한다. 예를 들어 `test_child_finished_before_crash_is_recovered_with_its_result`는 복원 결과의 finished child와 unknown sibling을 assert한다 ([`tests/tools/test_async_delegation.py`#L1058-L1099](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tests/tools/test_async_delegation.py#L1058-L1099)). 본 감사에서는 이를 **읽기만 했고 실행하지 않았다**.

### 2. Delegation acceptance와 Kanban review lifecycle

**판정: 조건부 확인.** 보고서의 범위 구분은 유효하다. `delegate_task`의 `list`/`steer`/`stop` 및 결과 schema 검증은 child 실행 제어·출력 구조 확인이지 그 자체로 사용자 acceptance criteria를 판정하지 않는다 ([`tools/delegate_tool.py`#L700-L750](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/delegate_tool.py#L700-L750)). Kanban 문서는 별도 lifecycle truth, terminator, reviewer 승인 및 changes-requested 반송을 명시한다 ([`website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/features/kanban-worker-lanes.md`#L14-L21](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/features/kanban-worker-lanes.md#L14-L21), [#L49-L68](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/features/kanban-worker-lanes.md#L49-L68)). 즉 “제품 어디에도 acceptance/review가 없다”는 주장은 반박된다. 그러나 해당 문서는 의도/계약 자료다. 이 감사에서는 Kanban dispatch-to-worker, kernel enforcement, reviewer tool의 전 호출 경로와 테스트를 추적하지 않았으므로 이를 구현 전반의 강제 보장으로 확대할 수 없다. 보정 문구: “문서는 Kanban 전용 reviewer lifecycle을 규정한다. delegation supervisor와 같은 기능으로 보거나 실제 모든 lane에서 강제된다고 단정하지 않는다.”

### 3. Child/profile/credential 격리

**판정: 확인.** `_build_child_agent`는 새 `AIAgent`, child 전용 SessionDB handle 및 parent session ID를 구성하지만 별도 profile process를 생성하지 않는다. child는 부모의 toolset/context 계열 설정을 일부 받고 credential pool도 공유할 수 있다 ([`tools/delegate_tool.py`#L270-L324](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/delegate_tool.py#L270-L324)). Profile 문서는 새 대화인 subagent와 별도 profile을 분명히 구별하며, 일부 OAuth login은 root `auth.json`을 공유한다고 설명한다 ([`website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/profiles.md`#L5-L27](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/profiles.md#L5-L27), [#L63-L75](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/website/i18n/zh-Hans/docusaurus-plugin-content-docs/current/user-guide/profiles.md#L63-L75)). 따라서 profile 이름이나 child session ID만으로 credential/process 격리를 보증할 수 없다. 보고서가 “일부 credential 공유 예외”라 쓴 것은 문서 관찰 범위에서 적절하다. 실제 credential 저장/refresh caller 전수 감사는 하지 않았다.

### 4. 로그·실행 결과·전달 상태의 구분

**판정: 확인.** detached child의 결과 저장은 best-effort이고 복구 fidelity를 위한 ledger mutation이다. completion event는 별도 durable row/queue 전달 상태로 관리된다. 이 구조는 transcript/live log, child result, user-facing delivery를 하나의 authoritative record로 취급할 수 없다는 보고서 주장을 뒷받침한다 ([`tools/async_delegation.py`#L216-L243](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L216-L243), [#L310-L355](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/tools/async_delegation.py#L310-L355)). 단, “실제 완료 메시지 소비자를 끝까지 추적하지 못했다”는 한계를 보고서가 유지해야 한다. 이번 대조는 gateway에서 queue를 채우는 호출과 DB claim/replay까지 확인했지만 플랫폼별 최종 송신/전달 성공 보장은 확인하지 않았다.

### 5. Cache eviction, shutdown과 resource 비용

**판정: 확인; RAM/성능 결론은 미해결.** 보고서가 eviction을 즉시 모든 자원 회수라고 부르지 않은 점은 코드와 맞는다. `_evict_cached_agent()`는 active turn agent를 건너뛰고, soft release는 resume 가능성 때문에 terminal/sandbox/browser/background process를 보존한다고 docstring에서 구별한다 ([`gateway/run_agent_cache.py`#L805-L846](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_agent_cache.py#L805-L846)). Cache cap도 mid-turn agent를 skip하므로 초과 상태가 다음 삽입까지 남을 수 있다. Pressure eviction은 저장 persistence 확인 뒤 일부 cached agent를 비우지만, 실행 중 agent 등은 제외한다 ([`gateway/run_agent_cache.py`#L961-L1023](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_agent_cache.py#L961-L1023), [#L1024-L1070](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_agent_cache.py#L1024-L1070)). 이는 관리 메커니즘의 존재이지 일반적인 RAM 상한이나 성능 보장이 아니다. 코드 주석의 heap/RSS 목표도 실측 결과로 취급하지 않았다.

보고서가 추가로 지적한 worker 잔존 시 shutdown에서 DB close/checkpoint를 skip하는 분기도 검토 우선 항목으로 타당하다. 다만 그 분기의 실제 환경 효과·flush 결과는 코드 읽기만으로 검증할 수 없다 ([`gateway/run_shutdown.py`#L2046-L2111](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/gateway/run_shutdown.py#L2046-L2111)).

### 6. Plugin lifecycle과 agent extensibility

**판정: 조건부; 보고서에서 가장 큰 범위 누락 중 하나.** Python plugin system은 Desktop renderer plugin과 별개의 광범위한 등록/호출 구조다. `hermes_cli.plugins`는 bundled/user/project/entry-point plugin 발견, `register(ctx)`, hook 및 tool 등록을 설명한다 ([`hermes_cli/plugins.py`#L1-L10](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/hermes_cli/plugins.py#L1-L10)). 저장소는 provider, context engine, middleware, auxiliary task 등 등록 seam을 별도로 갖는다(예: [`agent/context_engine.py`#L220-L244](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/context_engine.py#L220-L244); [`agent/plugin_llm.py`#L430-L456](https://github.com/NousResearch/hermes-agent/blob/63d0b94120027d487c9a5235b9ec64b696af1b26/agent/plugin_llm.py#L430-L456)). 보고서의 “Python providers/tools/plugins” 정도는 사실이지만, 이를 plugin lifecycle/agent extensibility 전체 결론으로 읽으면 과소범위다.

반면 이번 감사는 각 plugin manager의 load/reload/unload 순서, 등록자별 disposer/teardown 호출 경로, gateway live reload와 실패 후 rollback을 끝까지 추적하지 않았다. 따라서 “plugin lifecycle 보장”에 대한 확인/반박은 **미해결**이다. Desktop loader의 error isolation과 권한 경계에 관한 주장은 Desktop 경로만의 주장으로 제한해야 하며 Python plugin에 일반화하지 않는다. 테스트는 읽기만 했고 실행하지 않았다.

## 보고서 문구에서 권하는 보정

1. Detached recovery는 “task 재실행 없음”뿐 아니라 “pending completion은 startup restore 및 orphan sweep으로 다시 queue될 수 있음”을 함께 적는다. delivery 완료와 실행 재개는 다른 의미다.
2. Kanban review는 문서화된 별도 lifecycle로 기술하고, 구현 강제/테스트 coverage에 관한 확정 표현은 피한다.
3. Child profile 격리 관련 결론은 유지하되 child credential pool 공유와 root-shared OAuth 문서 예외를 나란히 둔다.
4. Gateway cache pressure 코드와 shutdown cleanup은 메커니즘 설명으로만 둔다. RSS 목표 주석이나 eviction 존재에서 저 RAM·성능 보장을 추론하지 않는다.
5. Desktop plugin loader, Python plugin manager, provider/context-engine extension, Kanban worker lane을 하나의 “plugin” 계약으로 합치지 않는다.

## M1/M2/M3 설계 비교에 영향을 주는 누락

- **M1 상태/재시작 경계:** completion ledger, in-memory queue, task worker, transcript 및 최종 delivery 각각의 상태 전이를 표기할 필요가 있다. 재전달 가능성은 task 재실행이나 exactly-once 외부 효과가 아니다. 오래된 pending completion의 drop과 소유권 filter도 중요하다.
- **M2 acceptance:** Kanban은 delegation의 `delegate_task` 기능이 아니라 별도 subsystem의 문서화된 review loop다. criteria evidence, reviewer decision, retry 횟수/재작업 경계가 실제 source에서 강제되는지는 별도 검증 대상으로 남긴다.
- **M2 lane 격리:** 새 child 객체/DB handle, 새 profile, 새 process, 다른 executor는 별개 경계다. child의 credential pool 공유 등 상속을 feature table에 포함해야 한다.
- **M3 및 extensibility:** profile 단위와 독립 gateway process 단위가 동일하다는 근거가 없다. plugin/API seam의 존재는 자동적인 resource isolation, unload, service lifecycle 또는 외부 worker의 acceptance adapter를 뜻하지 않는다.
- **비용/운영:** gateway cache cap/pressure와 shutdown 코드는 실측 memory/latency, 활성 child 수 상한, 외부 process 비용을 제시하지 않는다. M3의 저오버헤드 여부는 미해결로 유지해야 한다.

## 조사 범위와 제한

집중 확인 경로: 보고서의 async delegation 및 dispatch 핵심 (`tools/async_delegation.py`, `tools/delegate_tool_dispatch.py`, `tools/delegate_tool.py`), Gateway queue restore 호출 (`gateway/run_notifications.py`), 해당 subprocess recovery 테스트 일부 (`tests/tools/test_async_delegation.py`), profile 문서, Kanban worker lane 문서, cache pressure/eviction 경로 (`gateway/run_agent_cache.py`), plugin system 개요 (`hermes_cli/plugins.py`) 및 보고서 인용 구간. 각 주요 판정에는 immutable blob SHA와 line range를 적었다.

전수 조사하지 않은 경로: 모든 adapter별 completion send 및 transport 재시도, completion consumer 전체의 모든 소유권/claim 분기, 각 provider/tool의 side effect 및 취소 semantics, `hermes_cli.plugins`의 모든 loader/reload/unload manager와 disposer 호출자, 모든 Python/Desktop plugin API 및 테스트, Kanban 구현의 kernel enforcement와 전체 테스트, 프로파일별 gateway process 구동 topology 및 실제 자원 측정. 그러므로 이 항목들은 저장소 부재가 아니라 미조사/미해결이다. 테스트는 읽기만 했으며 실행하지 않았다.
