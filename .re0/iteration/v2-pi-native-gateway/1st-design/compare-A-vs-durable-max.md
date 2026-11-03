# A(자체 원장) vs B(Durable 최대 활용) 비교

상태: **비교 메모. 결정: B 채택(사용자), 현재 설계는 `sketch.ts`/`rationale.md`(architect 4라운드 합성).** 컴파일·실행 없음. 후보 원본은 `alt/round3-durable-max/`, A 합성안은 `alt/round2-message-ledger/`(B 채택 후 이동), 그림은 `compare-A-vs-durable-max.svg`.

## 점수 (교차 판정, GPT 계열 한 곳의 판단)
A 26 · r3c1 23 · **r3c2 27** · r3c3 25. 사실상 A와 r3c2의 접전이다. 판정 권고는 **r3c2를 뼈대로 한 혼합안(B)**.

## B의 구성
- r3c2: job = background task(`gw.job`), Lane = job이 소유한 conversation, Lane transcript의 `gw.*` entry가 메시지 로그, `viewJob`(순수)이 Durable 기록에서 상태 도출, 별도 문서 저장소 없음.
- r3c1에서: 모델 답변 전달은 submission의 `answer` EntryId로(추측 규칙 제거), subagent 재귀 차단 패턴.
- r3c3에서: `LaneDriver.caps`(재전송 안전 여부, 실행 복구 여부), 외부 Lane만 deliver task + "sending" 표식으로 uncertain 처리.
- A에서: `Evidence{lane, coordination, surface}`, Down/Up JSON의 `from/to/id`.
- 버린 것: A의 원장·Relay·Port, r3c1의 AskSlot 문서, r3c3의 tick 폴링.

## 판정이 찾은 사실 오류 (A에도 해당)
1. `ToolControl.terminate`는 라운드의 **모든** 호출이 terminate일 때만 run을 끝낸다. blocking ask와 다른 호출이 섞이면 run이 계속되어 "blocked"가 안 된다. (A, r3c1~3 공통)
2. `definePlugin`이 `PluginRef`를 돌려준다는 가정은 틀림: chord의 `PluginRef`는 `Facet | string | URL`이다. `defineFacet` 래핑이 필요하거나 chord 로더 주장을 접어야 한다. (A 포함)
3. `abortTask`는 abort mark를 같은 commit에서 기록한다. "예약만 한다"는 A 머리말 표현은 오해의 소지.
4. 새 submission이 abort된 소유자의 conversation에도 admit되는지는 코드상 admission에 소유자 검사가 없다(소유 task 생성은 막힘). 이후 run이 시작되는지는 미확인.
5. r3c1의 "Lane submit이 trace를 상속" 은 틀림(새 root trace로 링크).

## 가장 하중이 큰 미검증 가정 3개와 값싼 실험
1. terminate 혼합 라운드와 `pi.live.run` 수명: 모델이 `[ask(blocking)]` 단독/`[ask, progress]` 혼합을 내도록 faux provider로 만들어 run 종료 여부 확인.
2. 취소 후 늦은 submit: `abortTask(job)` → Lane에 `submit(revise)` → SIGKILL → 재시작 후 Lane run이 시작되는지 확인.
3. job task의 장시간 `Conversation.watch`: fake clock으로 SIGKILL/reopen 10회, `restarts` 리셋·`parked` 미발생·note 중복 없음 확인.

## 결정이 남은 것
A를 유지(DurableLane receipt만 Durable에서 도출)할지, B로 갈지. 위 실험 결과가 B의 전제를 깨면 A로 돌아간다.

## 실험 결과 (B 전제 확인)

환경: Node 24.18, `@earendil-works/pi-durable`·`pi-ai`·`chord` 1.4.0(npm), faux provider, MemoryStorage와 SQLite(`openNodeSqliteStorage`). 실험 코드는 [`spikes/`](spikes/) (버릴 코드, `npm install` 후 `node exp1.ts` 등으로 실행; 원본 위치 `/tmp/spike-b/exp`). 모델은 faux라서 **실제 모델이 섞인 라운드를 낼 때의 행동은 확인하지 않았다.** 이후 스파이크는 1.5.0으로 올렸다. 재실행 결과(실험 3의 restart limit이 parked가 아니라 faulted로 끝나는 변화 포함)는 [pi-durable 1.5.0](../../../research/pi-durable-1.5.0.md)에 있다.

### 실험 1: blocking ask와 `terminate`
| 라운드 | 결과 |
| --- | --- |
| `[ask(blocking)]` 단독 | run 즉시 종료(모델 호출 1회), `pi.live.run` 없음 |
| `[ask(blocking), progress]` 혼합 | **run 계속**: 도구 결과 후 모델 재호출(2회) |
| `[ask(blocking), ask(blocking)]` | run 종료(1회) |
| `[ask(비차단)]` | run 계속(2회) |

결론: 판정의 지적이 맞다. **"blocked = Lane run이 끝남"은 혼합 라운드에서 깨진다.** 대응: `blocked`를 run 종료가 아니라 **열린 blocking ask entry**에서 도출한다(정본을 entry로). run이 계속되면 Lane은 답 없이 가능한 일을 계속하는 것으로 본다. 필요하면 Lane 지침과 도구 설명으로 "blocking ask는 단독으로 부른다"를 요구한다(강제 수단은 확인 못 함).

### 실험 2: 취소 후 늦은 submit
| 상황 | 결과 |
| --- | --- |
| `abortTask(job)` 직후(연쇄 정리 중) Lane에 submit | admit되지만 `unanswered(aborted)`로 정리, Lane run 없음 |
| job이 terminal이 된 **후** Lane에 submit | **admit되고 Lane이 실행됨**(모델 호출 발생) |
| 위와 같되 abort handler가 같은 commit에서 `configure(lane, {model:null})` | `unanswered(no_model)`, Lane run 없음 |
| SQLite, abort + submit 직후 SIGKILL → 재시작 | job `terminal(aborted)`, Lane run 없음(묘비 유무 무관) |

결론: abort mark와 소유 트리 정리는 재시작을 넘어 지켜진다. 그러나 **job이 끝난 뒤 남은 Lane conversation은 다시 실행될 수 있다.** 대응: abort handler(와 완료 commit)에서 Lane을 묘비 처리(`model:null`)한다. 주의: 실험에서는 Harness 기본 모델이 없었다. 기본 모델을 두는 배치에서는 `model:null`이 기본 모델로 떨어질 수 있으므로 다른 묘비(빈 확장 집합 등)나 submit 전 job 상태 확인이 필요하다. 미확인.

### 실험 3: job task의 장시간 감시와 반복 SIGKILL (6회)
| 감시 방식 | 결과 |
| --- | --- |
| phase 안에서 메모리 대기(커밋 없음) | **5회 만에 `blocked(restart_limit)`로 parked** |
| 폴링마다 `sleeping` 상태를 commit | restarts 0, 정상(ready) |
| 공통 | Lead의 `gw.note`는 1개(note와 커서가 같은 commit이라 중복 없음) |

결론: **장시간 phase 내부 대기는 쓰면 안 된다.** 프로세스가 몇 번 죽으면 job이 멈춘다. 감시는 짧은 `sleeping` 폴링(durable sleep)으로 한다. 폴링 간격이 진척 반영 지연이 된다(정책값). note와 커서를 같은 commit에 쓰면 재시작해도 중복이 없다는 것은 확인했다.

### B 판단에 주는 영향
세 실험 모두 B를 무너뜨리지 않았다. 대신 설계 규칙 셋이 생긴다: ① blocked는 entry에서 도출, ② 종료·취소 시 Lane 묘비, ③ 감시는 sleeping 폴링. 실험하지 않은 것: 실제 모델의 혼합 라운드 빈도, 기본 모델이 있는 배치의 묘비, 다수 동시 job의 폴링 비용, 외부 하네스 Lane.

### 실험 6: Lane 묘비가 실제 배치에서도 통하는가
코드 확인: Durable에는 Harness 전역 기본 모델이 없다(`Settings`에 model 없음). conversation의 모델은 자기 `pi.agent` 문서에서만 온다(`generation.js` prepare: 모델이 없으면 `failNoModel`). 그래서 "기본 모델로 떨어질 수 있다"는 걱정은 해당 없다.

| 상황 (SQLite) | 결과 |
| --- | --- |
| 묘비 전 Lane에 입력 | 실행됨(모델 호출 1) |
| `configure(lane, {model:null})` 후 입력 | `unanswered(no_model)` |
| 닫고 다시 연 뒤(root를 모델과 함께 다시 획득) steer 입력 | `unanswered(no_model)` |
| 모델이 보는 write | `done`(기록만 됨, 실행 없음) |
| 그 뒤 입력 | `unanswered(no_model)`, 묘비 후 모델 호출 0 |

부수 발견: Lead commit 안에서 `tx.createConversation`으로 만든 소유자 없는 conversation은 Lead의 모델을 물려받지 않았다(모델 없이 시작). 실험 2의 task 소유 Lane은 실행됐다. Lane 생성 시 모델을 **명시적으로 `configure`**해야 한다. 묘비는 누군가 다시 `configure`로 모델을 넣으면 풀린다(그런 코드 경로를 두지 않는다).

### 실험 7: Lane 도구가 자기 run 중에 entry를 써도 순서가 안 깨지는가
Lane 도구 두 개(`ask`, `progress`)가 같은 라운드에서 병렬로 실행되며 각자 `api.commit(tx.appendEntry(자기 conversation, kind/data만))`을 하고, 일부러 끝나는 순서를 뒤집었다. 다음 라운드에 도구 하나 더, 그 뒤 최종 답.
- 모델 요청 메시지: `A[ask, progress] → R(ask) R(progress)`처럼 도구 호출 다음에 결과가 **호출 순서대로** 온다. 끝난 순서(progress 먼저)와 무관.
- `gw.*` entry는 모델 요청에 나타나지 않는다(모델에게 안 보임).
- transcript에는 commit 순서대로 들어간다: `gw.progress(1/3)` → `gw.ask` → 도구 결과들 → … 그래서 `viewJob`은 entry 순서가 아니라 `call` 키와 내용으로 판단해야 한다(설계와 일치).
- run은 `done`으로 끝났다.

결론: Lane 도구의 kind/data-only `appendEntry`는 안전하다. (모델이 보는 entry를 도구가 직접 appendEntry하는 경우는 시험하지 않았고 설계에서도 쓰지 않는다.)

### 실험 8: 동시 작업 감시 비용 (sleep 폴링, R3)
작업 N개가 각자 Lane을 갖고, 감시 단계에서 매번 Lane 맥락을 읽은 뒤 `sleeping`을 commit한다. Lane은 handoff에 한 번 답하고 쉰다. 측정 창 15초(크기 측정은 10초·40초). 그동안 Lead에 1초마다 짧은 대화를 넣어 응답 시간을 쟀다. SQLite, faux 모델, 이 맥 한 대.

| 작업 수 | 폴링 간격 | 폴링/초 | CPU | 이벤트 루프 지연 p99 | Lead 응답 p50 / 최대 |
| --- | --- | --- | --- | --- | --- |
| 0 | - | 0 | 0.8% | 12.1ms | 3 / 11ms |
| 11 | 1초 | 11.6 | 1.1% | 12.1ms | 2 / 9ms |
| 11 | 0.2초 | 54.7 | 2.8% | 13.6ms | 3 / 5ms |
| 50 | 1초 | 50.5 | 2.1% | 12.1ms | 2 / 4ms |
| 50 | 0.2초 | 246.6 | 7.8% | 16.6ms | 2 / 4ms |

저장 크기: 작업 50개·0.2초 폴링을 10초 돌린 DB와 40초 돌린 DB 차이는 0.03MB였고, 늘어난 행은 대화(entries +60, tasks +30)뿐이었다. **폴링은 task 기록을 덮어써서 행을 늘리지 않는다.** (실행 중 WAL 크기로 잰 KB/분 값은 체크포인트 때문에 들쭉날쭉해 버렸다.)

결론: Dori 최대치(동시 11개)는 물론 50개·0.2초에서도 CPU 8% 이하, Lead 응답에 영향 없음. 폴링 비용은 문제가 아니다. **한계:** Lane transcript가 짧았다. 매 폴링마다 Lane 맥락 전체를 읽으므로 긴 작업(수백 entry)에서는 읽기 비용이 커진다. 커서 이후 entry만 읽도록(`Conversation.entries` + 페이지 커서) 구현해야 한다. 실제 모델 호출 비용과 동시 Lane 실행 부하는 재지 않았다.
