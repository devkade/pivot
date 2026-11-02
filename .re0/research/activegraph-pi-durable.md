# ActiveGraph와 Pi Durable: 같은 ‘durable agent’인가?

## 요약

가설은 **일부만 맞다**. 둘 다 에이전트 실행을 영속 상태와 복구 가능한 기록으로 다루고, 도구 호출·실패·재개를 명시적으로 모델링한다. 하지만 ActiveGraph는 **도메인 객체/관계 그래프를 이벤트 로그로 투영하고, 반응형 behavior가 그 세계를 변화시키는 런타임**이다. Pi Durable은 **대화 transcript와 문서, 체크포인트를 가진 durable task scheduler/harness**다. “그래프”가 뜻하는 핵심 대상부터 다르므로 대체재나 직접 동급 아키텍처라기보다, 신뢰성 면의 일부 공통문제를 서로 다른 추상화에서 푼다.

이 검토는 공식 GitHub 저장소만 사용하고 두 저장소의 아래 고정 커밋을 기준으로 한다. 소스/테스트는 읽었지만 **테스트나 코드는 실행하지 않았다**.

## 고정 기준과 대상 확인

- ActiveGraph 공식 저장소 `yoheinakajima/activegraph`, SHA `50d8405923b79e4e823a73a3045bb969436a872c` ([README](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/README.md)).
- Pi 공식 저장소 `earendil-works/pi`, SHA `7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6` ([Pi README](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/README.md)). Durable의 정확한 위치는 **`packages/durable`**, 공식 npm 패키지명은 `@earendil-works/pi-durable` ([README](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md)). 같은 저장소의 `packages/chord`는 atomic state/host substrate이고, `packages/telemetry`는 관측용이다. 이 비교는 pi-coding-agent의 세션 모델이나 LangGraph와 혼동하지 않는다.

## 핵심 모델

```text
ActiveGraph
Event → reactive behavior → proposed graph/event mutations → append-only log
                                   ↓
                     object + typed-relation projection

Pi Durable
submission → conversation entries → generation task → tool tasks
                         ↘ documents / task checkpoints / owned task tree
```

### 1. 그래프의 의미가 근본적으로 다르다

**ActiveGraph의 그래프는 에이전트가 다루는 도메인 세계**다. 오브젝트와 typed relation이 상태를 표현하고, 관계 자체에 behavior를 붙일 수도 있다. 모든 mutation은 이벤트로 남고 그래프는 로그의 projection이다. README는 이를 “graph is the world”로 요약한다. `activegraph/store/base.py`의 `EventStore` 계약도 “log is source of truth; graph projection … is never stored here”라고 명시한다. 출처: [README](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/README.md), [store/base.py](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/activegraph/store/base.py), [CONTRACT.md](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/CONTRACT.md).

**Pi Durable의 task graph는 주로 실행 소유권/의존성 그래프**다. 실질적인 agent state는 conversation transcript와 typed JSON documents이며, task는 phase/state/checkpoint 및 owner를 가진 durable state machine이다. `TaskScheduler`가 live task, ownership chains, waits 및 runnable work를 관리한다. 이는 ActiveGraph식 범용 지식 그래프가 아니다. 출처: [Durable README concepts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md), [task-graph.ts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/src/harness/task-graph.ts), [scheduler.ts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/src/harness/scheduler.ts).

### 2. 상태·대화·작업 모델

Pi Durable은 대화를 불변 entry transcript로 저장하고, 모델 설정·실행 중 상태·inbox·usage 등은 문서로 보관한다. submission은 입력의 durable admission, generation은 모델 응답과 tool round를 수행하는 task, tool 호출마다 별도 task다. `defineTask`는 사용자 정의 phase/checkpoint 작업을 추가한다. 따라서 사용자가 설명한 lead가 독립 lane을 만들고 각 lane의 대화를 유지하는 형태는 **Pi Durable의 conversation + task ownership/fork 모델과 자연스럽게 맞는다**. 반면 ActiveGraph에서는 supervisor/worker를 객체와 관계, event-triggered behavior로 모델링하는 것이 가능하지만, 그것은 제품의 기본 대화/하위 에이전트 계약이 아니다. 출처: [README](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md), [spec task section](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/docs/spec.md), [ActiveGraph runtime README](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/README.md).

### 3. 영속성, 복구, 재생은 같지 않다

Pi Durable은 storage commit을 기준으로 대화·문서·task 변경을 atomic하게 기록한다. 스케줄러는 reopen 때 live task를 읽고 생존한 `running` task를 저장된 checkpoint를 유지한 채 `pending`으로 되돌린다([scheduler.ts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/src/harness/scheduler.ts)). 그 후 task phase가 checkpoint에서 다시 진행한다. 도구는 실행 전에 intent를 저장하며, 저장된 replay 정책과 현재 도구의 정책이 모두 `replay: "safe"`인 경우만 중단된 도구 실행을 재시도하고, 그 외에는 부분 실행 가능성을 포함한 interrupted 결과로 처리한다([tool.ts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/src/harness/tool.ts), [README tools](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md)). 예제 `13-recovery.ts`는 효과와 다음 checkpoint 사이에 종료될 때 효과가 반복될 수 있고 memo로 중복을 억제할 수 있음을 명시한다([example](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/test/examples/13-recovery.ts)). 따라서 “정확히 한 번 외부 효과 보장”으로 읽으면 안 된다.

ActiveGraph의 기본 복원은 이벤트를 읽어 projection을 재구성하되 그 재구성 과정에서 behavior를 다시 실행하지 않는 방식이다. 다만 `load`는 `_requeue_unfired`로 아직 behavior가 시작되지 않은 이벤트를 다시 큐에 넣어 다음 `run_until_idle`/`run_goal`에서 처리하게 하고, 승인 대기 상태도 복원한다. 이미 `behavior.started`가 기록된 이벤트는 중복 작업을 피하려고 다시 넣지 않으며, 시작했지만 끝나지 않은 behavior의 진행 중 작업은 잃는다고 코드 주석이 명시한다. 따라서 단순한 읽기 전용 그래프 복원도 아니고, 모든 실행 중 behavior의 checkpoint 재개도 아니다. `Runtime.load(..., replay_strict=True)`는 별도로 behavior를 재발화하여 기록된 event-type/id stream과 비교한다. 구현 주석은 strict replay도 payload-only drift를 감지하지 못하는 제한을 기록한다. 도구/LLM 결과 캐시 옵션이 있지만, 외부 부작용이 일반적으로 트랜잭션에 포함되거나 exactly-once라는 증거는 아니다. 출처: [runtime.py load](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/activegraph/runtime/runtime.py), [test_replay.py](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/tests/test_replay.py), [Durable spec](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/docs/spec.md).

### 4. Fork / time travel

ActiveGraph의 run fork는 SQLite 저장소에서 event 하나를 경계로 로그를 복사해 독립 run을 만든다. README가 내세우는 fork-and-diff는 공유 prefix를 캐시 replay로 재호출 없이 비교하는 가설 검증 흐름이다. 이는 **상태/실행 이력의 branching**이다([runtime.py fork](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/activegraph/runtime/runtime.py), [README](https://github.com/yoheinakajima/activegraph/blob/50d8405923b79e4e823a73a3045bb969436a872c/README.md)).

Pi Durable도 conversation을 특정 visible entry에서 fork할 수 있고, fork가 시점별 agent 설정 및 문서들의 `asOf/current/initial` 정책에 따라 값을 복사한다([forks.ts](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/src/session/forks.ts), [README](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md)). 그러나 이것은 conversation branch이지 ActiveGraph와 같은 임의 event-sourced 도메인 그래프 fork-and-diff 시스템은 아니다. 대화의 과거 context를 보는 기능과 fork는 존재하지만, 이 사실만으로 실행의 모든 외부 효과를 time-travel/rollback한다고 할 수 없다.

### 5. 신뢰성 범위와 실제 적용 시사점

두 시스템 모두 저장 commit과 재개를 제공하지만, 그 보장은 **내부 상태의 일관성/재구성**에 한정해서 읽어야 한다. Pi spec은 모델·프로세스·도구·네트워크·사람의 효과가 Session mutation transaction 밖이라고 명시한다([spec](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/docs/spec.md)). ActiveGraph도 event log/behavior trace는 외부 효과의 원자적 rollback을 뜻하지 않으며, replay cache와 tool 정책이 재실행 위험을 줄이는 별도 메커니즘이다. 양쪽의 신뢰성은 idempotency, 명시적 재시도 정책, 효과별 멱등 키/원장, 인간 승인 등 애플리케이션 경계가 필요하다.

사용자 제안(최소 gateway + Pi chord/durable/telemetry; lead supervisor가 독립 lane을 위임; 기준 기반 dispatch/verification; 선택적 lane supervisor; 이후 profiles)에는 **Pi Durable이 더 직접적인 기반**이다: durable conversation, ownership task tree, tool lifecycle 및 resume가 제안의 실행 골격과 일치한다. ActiveGraph에서 취할 수 있는 유용한 설계 관점은 “공유 world model + provenance + event-triggered 반응 + 명시적 fork/diff”다. 예컨대 lane 상태, 평가 기준, evidence, verification 결과를 명시적 도메인 객체로 만들고 관계/변경 이력을 감사하는 요구가 커지면 ActiveGraph와 유사한 모델이 매력적일 수 있다. 그러나 그 모델은 Durable의 얇은 gateway에 자동 포함되는 기능이 아니며, 별도 도메인 상태 계층으로 설계해야 한다.

```text
추천 경계
Pi Durable: conversations / submissions / task ownership / execution recovery
Application: dispatch criteria / lane policy / verifier acceptance / idempotency
(필요 시) domain graph: lane, evidence, dependency, decision provenance
Pi Telemetry: 관측; durable source-of-truth 아님
```

“optional lane supervisor”는 Durable의 소유 task/대화 또는 별도 대화로 조합할 수 있으나, supervisor가 lane의 transcript를 대신 소유할지, 결과만 수집할지, 취소/재시도 권한을 가질지 등은 정책 결정이다. Profiles는 agent 설정 선택을 담을 수 있지만, 실행 버전·tool capability·승인 규칙을 재현 가능하게 보존하려면 registry가 프로세스 소유이며 대화에는 확장 이름이 저장된다는 점을 고려해 별도 버전/호환성 계약이 필요하다([README extensions](https://github.com/earendil-works/pi/blob/7d75a0e3eb273dff753d49c066ea29fbe7b3b6f6/packages/durable/README.md)).

## 한계

- 두 프로젝트가 진화 중인 특정 커밋의 구현 비교이며 버전 간 호환성/현재 릴리스 비교는 아니다. Pi Durable README 자체가 API를 experimental로 표시한다.
- 어떤 제품에도 외부 side effect의 일반적 exactly-once나 rollback 보장을 부여하지 않았다.
- 사용자 gateway의 구체적인 계약/코드는 이 artifact의 대상이 아니어서 구현 권고는 추상 경계 수준이다.
- 테스트 파일은 근거로 확인했으나 실행하지 않았다. ActiveGraph의 `test_replay.py`는 projection-only 복원과 strict replay 테스트를 포함한다. Pi Durable의 recovery example은 restart 및 효과/checkpoint 경계 위험을 보여준다.

## 출처 선별

**유지:** 두 공식 GitHub 저장소의 README, ActiveGraph `CONTRACT.md`, `store/base.py`, `runtime/runtime.py`, `test_replay.py`; Pi `packages/durable/README.md`, `docs/spec.md`, `harness/scheduler.ts`, `harness/tool.ts`, `session/forks.ts`, `test/examples/13-recovery.ts`. 각 링크는 위 고정 SHA의 permalink다. 이 자료는 마케팅 요약과 실제 계약/구현/테스트 근거를 함께 제공한다.

**제외:** 공식 저장소 외의 글·문서·프로젝트 페이지 및 외부 논문은 요청 조건상 사용하지 않았다. LangGraph 및 다른 Pi 프로젝트는 범위 밖이라 비교/근거에 포함하지 않았다.
