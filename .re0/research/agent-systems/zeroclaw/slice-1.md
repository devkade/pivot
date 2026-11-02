# ZeroClaw slice 1 — runtime / lifecycle / concurrency

## 조사 경계와 근거 규칙

대상은 공식 저장소 `zeroclaw-labs/zeroclaw`, 고정 commit `30fabebc7056dd38a946aaa7c47696d10253416d`이다. 로컬 clone의 `HEAD`가 이 SHA였고 `git status --short` 및 diff 요약은 비어 있었다. 실행·테스트·설치 없이 소스와 테스트를 읽었다. 아래 인용은 immutable `blob/<SHA>/<path>#Lx-Ly`이며, repo 문서의 의도와 호출 가능한 구현, 읽은 테스트를 나눠 쓴다. 소스 링크가 길어도 SHA 및 경로는 동일하게 고정된다.

## 책임 지도

CLI entry `src/main.rs::main`은 clap command 구성 뒤 `async_main`을 부르고, `async_main`은 `tokio::runtime::Builder::new_multi_thread()`로 명시적 multi-thread runtime을 구성해 `block_on(async_main_inner)` 한다. 소스 주석은 worker stack을 8 MiB로 잡은 이유를 설명한다. 이는 설정 코드와 작성자의 의도이지, 여기서 실제 deployment scheduling이나 성능을 증명하는 자료는 아니다. [src/main.rs#L7492-L7526](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L7492-L7526)

`crates/zeroclaw-runtime/src/agent/loop_.rs::run`은 요청 입력과 실행 override를 받아 execution admission을 선택·재검증하고, agent config/risk profile을 해석해 runtime 구성 및 턴용 provider/security/observer 경로로 진입한다. [loop_.rs#L1437-L1518](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/loop_.rs#L1437-L1518)

`Agent`는 `model_provider`, 봉인된 `ScopedToolRegistry`, memory/security, observer, prompt builder, dispatcher, 설정/route resolver, workspace 경로, history 및 이미지 상태를 소유한다. 따라서 turn은 단순 정적 함수가 아니라 mutable session state를 갖는 객체의 메서드다. [agent.rs#L469-L523](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L469-L523)

## End-to-end 경로 A: CLI 진입에서 agent run

1. `main()`이 command와 config-dir bootstrap을 수행한다.
2. `async_main()`이 Tokio multi-thread runtime을 만들고 async main을 block-on 한다.
3. runtime `run()`은 전달된 execution admission/capability를 확인하고 alias와 일치하는지 검증한다. admission이 있으면 pinned config를 사용한다. 이후 agent/risk profile을 해석하고 observer, turn ID, runtime adapter, security policy 등 구성 단계로 이동한다. [main.rs#L7492-L7526](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L7492-L7526), [loop_.rs#L1437-L1518](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/loop_.rs#L1437-L1518)

관찰 가능한 건 진입 및 setup 경로다. main entry가 daemon의 모든 lifespan, signal handling, OS process restart를 어떤 보장으로 처리하는지는 이 trace만으로 주장하지 않는다.

## End-to-end 경로 B: 직접 단일 turn

`Agent::turn`은 공백 입력을 거절하고, 최초 turn이면 system prompt를 history에 넣는다. config generation을 한 turn 동안 고정한 뒤 모델을 분류·route resolve하고 context limits를 구하며 turn ID와 observer guard를 만든다. auto-save가 켜져 있으면 user message를 memory에 저장한다(저장 오류는 이벤트의 success 필드로 기록되지만 이 구간에서 `?`로 turn을 중단하지 않는다). 입력을 enrich해 history에 추가하고, vision/provider dispatcher와 prompt를 재구성한다. response cache hit이면 assistant 응답을 history에 추가하고 trim 후 반환한다. [agent.rs#L3843-L3998](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3843-L3998)

cache miss면 tool loop 인자를 구성한다. Registry, observer, approval, hooks, security, tool iteration limit, `parallel_tools`, shared execution-tree budget, history, memory injection context가 함께 전달된다. 특히 호출 주석은 task-local context가 spawn을 넘어가면 사라질 수 있으므로 이 루프를 현재 task에서 plain `.await` 하도록 명시한다. 여기서는 `cancellation_token: None`이다. fallback scopes 완료 후 usage를 guard에 반영하고 history trimming 결과를 write-back 한다. [agent.rs#L4000-L4188](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L4000-L4188)

이 코드는 multi-thread runtime 위에서 작동하지만 그 사실만으로 turn 간 동시성, 비동기 입력 수용, cancellation 전파를 추정할 수 없다. mutable `&mut self` turn API와 per-call state는 보이지만 실제 caller가 세션을 어떻게 직렬화하는지는 별도 질문이다.

## End-to-end 경로 C: 스트리밍 취소 표면과 테스트 증거

Agent에는 별도의 `turn_streamed` 및 `turn_streamed_with_steering_state` entry가 있다. loop 호출 인자 구성의 한 실제 경로에서는 `cancellation_token: Some(cancel_token.clone())` 및 delta sender가 전달된다. 이는 cancellation이 모든 turn에 보편 적용된다는 뜻이 아니다. 일반 `Agent::turn`은 명시적으로 `None`이다. [agent.rs#L4263-L4347](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L4263-L4347), [loop_.rs#L2870-L2920](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/loop_.rs#L2870-L2920)

테스트 `turn_streamed_cancel_before_output_returns_interruption_message`는 이미 cancel된 token을 주고 에러가 tool-loop cancellation인지, committed response와 새 assistant message에 interruption text가 있는지 확인한다. `turn_streamed_cancel_during_tool_execution_emits_agent_end_with_tokens`는 cancel 도중에도 이미 성공한 provider 호출의 usage 및 end event 관련 경계를 검사한다. 테스트는 읽었을 뿐 실행하지 않았다. 이들은 특정 synthetic provider/test builder 조건의 계약 증거이며, 실제 네트워크 요청이나 side effect가 즉시 중단되는 증명은 아니다. [agent.rs#L14550-L14610](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L14550-L14610), [agent.rs#L15500-L15570](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L15500-L15570)

## End-to-end 경로 D: tool loop 및 병렬 실행 설정

`run_tool_call_loop`에 `ResolvedRuntimeKnobs.parallel_tools`가 넘겨진다는 연결은 확인된다. 또한 단위 테스트 이름 `turn_streamed_dispatches_multiple_tools_serially_when_parallel_disabled`는 disabled일 때 다중 tool 호출 직렬 dispatch를 겨냥한다. 다만 여기서 parallel=true의 scheduler, task spawn/join, 오류/취소 시 sibling 처리 등 구현 전체를 추적하지 않았으므로 동시 실행 폭이나 보장에 대해 단정하지 않는다. [agent.rs#L4000-L4060](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L4000-L4060), [agent.rs#L10920-L10980](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L10920-L10980)

## 8개 evidence-backed finding

1. **프로세스 runtime은 명시 구성이다.** Multi-thread builder와 stack size가 코드에 있다. 주석 rationale은 intention이며 실측/보장 아님. [main.rs#L7506-L7526](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/src/main.rs#L7506-L7526)
2. **일반 turn은 mutable session object에서 실행된다.** History/provider/tool/memory 등 자원이 Agent 필드이고 turn은 `&mut self`다. 외부 caller가 동시 요청을 어떻게 다루는지는 이 코드만으로 확정 불가. [agent.rs#L469-L523](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L469-L523), [agent.rs#L3843-L3850](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3843-L3850)
3. **빈 메시지는 provider 경로 전에 fail-fast다.** 공백 전용 입력도 reject하며 테스트 이름이 별도로 있다. [agent.rs#L3843-L3859](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3843-L3859), [agent.rs#L5754-L5765](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L5754-L5765)
4. **turn의 model route와 limits는 config generation pin 의도를 가진다.** 주석 및 호출 순서가 보인다. 동시 reload에서의 전체 consistency는 다른 경로까지 읽어야 한다. [agent.rs#L3861-L3875](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3861-L3875)
5. **Memory auto-save는 external state mutation으로 provider dispatch 전에 일어난다.** 기록 실패는 이벤트화되며 해당 코드에서 무시된다. 따라서 이후 provider 실패에도 memory write가 남을 가능성은 흐름상 존재하지만 backend durability/rollback은 여기서 확인되지 않았다. [agent.rs#L3890-L3912](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3890-L3912)
6. **Cache hit도 history mutation을 수행한다.** cached assistant 답을 append하고 trim 후 반환한다. Cache는 provider 호출을 건너뛰지만 turn state를 건너뛰지 않는다. [agent.rs#L3955-L3980](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3955-L3980)
7. **비스트리밍 turn에 cancellation token을 넘기지 않는다.** 직접 Agent turn의 ToolLoop 생성에서 명시 `None`; 별도 streamed 경로는 token을 받을 수 있다. [agent.rs#L4040-L4090](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L4040-L4090), [loop_.rs#L2890-L2915](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/loop_.rs#L2890-L2915)
8. **Task-local 보존을 위해 tool loop를 spawn 없이 await하는 설계 의도가 코드에 명시된다.** 이것은 해당 호출 경로의 선택이지, 모든 runtime 작업의 spawn 금지나 성능 속성이 아니다. [agent.rs#L3998-L4010](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3998-L4010)

## 실패·취소·재시작과 관측

Vision provider resolve, prompt rebuild, tool protocol prompt 생성 오류는 일부 단계에서 trim 시도 후 반환한다. 이는 앞선 memory/history mutation의 전역 rollback은 아니다. Cache read 오류는 cache miss처럼 계속 진행한다. 해당 처리만으로 provider/server retry 의미를 일반화하지 않는다. [agent.rs#L3920-L3954](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3920-L3954)

turn ID 및 AgentTurnGuard는 observer 이벤트의 attribution 경계를 제공하고 loop 이전에 시작된다. error 반환 전에 usage snapshot을 guard에 반영하는 구간도 있다. 이는 telemetry 경로의 코드 증거이지 지속 저장, 사용자 대화 복구, 로그 보존 기간의 보장은 아니다. [agent.rs#L3877-L3889](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L3877-L3889), [agent.rs#L4140-L4170](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L4140-L4170)

OS process restart나 daemon shutdown의 in-flight task drain, durable turn recovery를 조사 범위에서 입증하지 못했다. “없다”가 아니라 미확인이다.

## 읽은 테스트 및 한계

`crates/zeroclaw-runtime/src/agent/agent.rs` 안의 테스트를 소스 상태로 읽었다: `turn_rejects_blank_input`, `turn_rejects_whitespace_only_input`, cancellation 전 output, cancellation during tool execution, cancel during stream, history-limit/trim, `turn_streamed_dispatches_multiple_tools_serially_when_parallel_disabled`, stream error 이후 visible partial output. 테스트는 mock providers, builder, synthetic tokens 중심이다. 실행하지 않았으며 외부 API, process crash, OS signals, real executor scheduling, memory backend durability, daemon restart/recovery를 검증한다고 볼 수 없다. 예시 근거 [agent.rs#L5754-L5868](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L5754-L5868), [agent.rs#L11860-L11920](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L11860-L11920), [agent.rs#L14160-L14220](https://github.com/zeroclaw-labs/zeroclaw/blob/30fabebc7056dd38a946aaa7c47696d10253416d/crates/zeroclaw-runtime/src/agent/agent.rs#L14160-L14220)

## 검색 범위와 공백

요청 starting paths `src/main.rs`, runtime `agent.rs`, `loop_.rs`, `turn/`를 읽고 `run`, `turn`, `cancellation_token`, 관련 테스트 이름을 검색했다. `crates/zeroclaw-runtime/src/lib.rs` 전체 export topology, 각 daemon gateway의 ingress queue/session map 및 lifecycle, 모든 tool parallel branch 내부, process signal handler 전체, config schema 전반, shutdown persistence, 다른 crate의 통합 테스트는 완전 추적하지 않았다. 따라서 “not found in inspected paths”는 repo 전체 부재가 아니다. 문서/README에서 설계 intention 대조도 이 slice에서 제한적이므로 명시된 코드 주석 외에는 문서상 보장을 주장하지 않는다.

## 비교 렌즈: 교훈/반례 후보 (채택 제안 아님)

Ragna의 chat-while-task-running 질문에 대해, ZeroClaw의 일반 `Agent::turn(&mut self)`와 task-local 보존 주석은 turn/session ownership을 먼저 정해야 한다는 비교 관찰을 제공한다. 그러나 외부 gateway가 같은 Agent를 lock/queue하는지 안 읽었으므로 “대화가 막힌다”고 결론낼 수 없다. streamed cancellation 테스트는 partial response/interrupt marker를 transcript 경계로 표현하는 예지만 실제 side effect 취소 보장은 아니다. memory를 provider 전에 저장하는 경로는 실패 후 재시도에서 중복/잔존 상태를 따져볼 반례 후보이며 idempotency는 미조사다. `parallel_tools` 설정 및 disabled 직렬 테스트는 한 Agent turn 안의 tool concurrency와 여러 독립 lane의 lifecycle을 혼동하지 말아야 함을 보여준다. 각 비교는 관찰된 경로에 한정되며 Ragna에 채택 권고하지 않는다.