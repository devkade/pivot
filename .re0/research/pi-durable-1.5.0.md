# pi-durable 1.5.0: 1.4.0 대비 Pivot 영향

조사 기준: npm `@earendil-works/pi-durable@1.5.0` (2026-11-02), 함께 `chord`·`pi-ai`·`pi-codemode`·`pi-telemetry`·`pi-schema` 1.5.0. `CHANGELOG.md`의 1.5.0 절과 `dist/**/*.d.ts`를 읽고, [1st 설계 스파이크](../iteration/v2-pi-native-gateway/1st-design/spikes/)를 1.4.0과 1.5.0에서 같은 러너로 돌려 출력을 비교했다(Node 24.18, faux provider, MemoryStorage와 SQLite). 1.4.0 분석은 [pi-durable 1.4.0](pi-durable-1.4.0.md)에 있다.

## 스파이크 이전

스파이크는 이제 1.5.0을 쓴다(`package.json`). 코드 변경은 셋이다.

| 파일 | 1.4.0 | 1.5.0 |
| --- | --- | --- |
| `common.ts` | `Type`을 `@earendil-works/pi-ai`에서 import | pi-ai가 `Type`을 내보내지 않는다. `typebox`에서 직접 import(TypeBox 스키마는 JSON Schema로 그대로 받는다) |
| `exp10.ts` | `h.taskGraph()`, `h.retryTask()` | `h.watchTaskGraph()` + `stop()`. `retryTask`는 제거되어 호출하지 않고 그 사실을 출력 |
| `exp11.ts` | `conv.viewState()` | `conv.watch()` + `stop()` |

`tsc --noEmit`(strict) 결과 1.5.0에서 새로 생긴 오류는 없다. 1.4.0에서도 있던 타입 오류 4개(`common.ts` JsonObject, `exp10.ts` ownership의 `conversationId` 2곳, `exp3.ts` cursor 타입)는 그대로 두었다. 런타임 동작에 영향을 줄 수 있어서다.

## 재실행 결과

실행 32개(정상 종료 16개, 의도된 SIGKILL 16개)의 종료 코드는 두 버전이 같다.

| 실험 | 1.5.0 결과 |
| --- | --- |
| exp1, exp2(묘비 유무), exp2kill, exp4–7, exp9 | 1.4.0과 같음(ID·시각만 다름) |
| exp10, exp10b, exp11 (ADR 0003 근거) | 같음. latch abort로 Ticket task가 깨어나 completed, 끝난 task 소유 대화에 submit, fork 비용 0 bytes 모두 그대로 |
| exp3 inphase (phase 안 메모리 대기 + SIGKILL 반복) | **바뀜.** 1.4.0은 5회 뒤 `blocked(restart_limit)`로 parked, 1.5.0은 `terminal`, outcome `faulted`, `"cut off 5 times without progress"`, detail `{reason:"restart_limit"}` |
| exp3 sleep (짧은 durable sleep 폴링) | 같음(restarts 0). inspect 상태 이름만 `ready` → `pending` |
| exp8 동시 감시 비용, 50개·0.2초·15초 | 두 버전 모두 CPU 약 10%, Lead 응답 p50 3–4ms. 체크포인트 뒤 DB 0.32MB와 행 수가 같음. WAL 크기로 잰 KB/분은 실행마다 크게 흔들려서(191 vs 12766, 239 vs 64) 쓰지 않는다 |

## 설계에 주는 영향

- **R3가 더 엄해졌다.** 1.4.0에서는 restart limit에 걸린 task가 parked되어 `retryTask`로 다시 돌릴 수 있었다. 1.5.0에서는 task가 `faulted`로 끝나고 `retryTask`가 없다. 감시는 짧은 durable sleep으로 해야 한다는 규칙은 그대로이고, 어기면 Ticket이 복구 불가능하게 끝난다. Ticket task의 latch 대기(ADR 0003)는 `waiting` 상태로 commit되므로 해당하지 않는다. 다만 phase 안에서 오래 메모리 대기를 하면 안 된다.
- **S6 retry**는 원래 새 Assignment를 만드는 방식이라 `retryTask` 제거의 영향을 받지 않는다.
- **host 루프:** `harness.closed`는 `{ kind: "closed" | "failed", error }`, `onReport`는 `kind`로 구분한 `Report` 하나를 받는다(`session_failed` → `storage_failed`). 새 보고 `task_interrupted`와 `HostCallback` `"telemetry"`가 생겼다. S0 E3(storage 오류 후 reopen)는 이 모양으로 짠다.
- **관측:** `watchEvents()`가 없어졌다. 상태 보기는 `Conversation.watch()`의 창(`ConversationWindow`, 기본 50개)과 `ConversationTranscript`, 모델이 보는 맥락은 `Conversation.context()`로 읽는다. `subscribeCommits()`는 `observeCommits(observer)`로, watch 리스너는 변경 객체 하나를 받는 모양으로 바뀌었다.
- **Recovery 기대값:** 스트리밍 중인 답과 도구 출력은 저장이 늦춰진다(`settings.progress.persistWithinMs`, 기본 1초). 크래시 때 잃는 양이 약 100ms에서 약 1초로 늘었다. S2 테스트 기대값에 반영한다.
- **도구 스키마:** `defineTool`은 JSON Schema를 받고 인자 타입은 pi-schema의 `Static`으로 나온다. `pi-durable`은 더 이상 `typebox`에 의존하지 않는다. core 도구는 `pi-schema` 빌더로 쓸지 TypeBox로 쓸지 S1a에서 정한다.

## Pivot에 쓸 만한 추가 기능 (미실험)

| 기능 | 쓸 곳 |
| --- | --- |
| `Conversation.submit(tx, draft)`: 호출자의 commit 안에서 submit | S0 E1. core 명령과 Executor 대화 submit을 한 commit에 묶는다 |
| `GenerationHooks.afterRun` + `runEndTask` | Executor run이 끝난 뒤의 후처리 |
| `AgentState.maxTurns` | Executor 폭주 방지 |
| `whenIdle: "reject"` | 쉬는 대화를 깨우지 않는 입력 |
| `HarnessOptions.readOnly` | 다른 프로세스가 쓰는 세션을 읽기 전용으로 연다. 운영자용 상태 보기, S8 Health board 읽기 |
| `pi.live.runFailure` (`interrupted`, `restart_limit`, `turn_limit` 등) | Executor가 답 없이 끝난 이유를 Report `failed`로 옮긴다 |
| `submit({ type: "continue" })` | 답 없이 끝난 run을 사용자 메시지 없이 다시 시작한다 |

## 한계

faux provider와 이 맥 한 대에서만 확인했다. 실제 모델, 메신저 연동, 장시간 운용, 전원 장애는 확인하지 않았다. 위 표의 추가 기능은 changelog와 타입만 읽었다. 1.5.0의 SQLite 스키마 마이그레이션과 롤백 가능 여부는 확인하지 않았다(1.4.0 때는 롤백 불가).
