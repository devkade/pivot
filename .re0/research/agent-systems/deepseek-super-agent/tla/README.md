# dsh-superagent e2e 상태기계 검증 (TLA+)

상태: **검증 기록. 결정이 아니다.** 2026-11-06. 대상은 `dsh-superagent-prototype`(HEAD `8c32a9dc`)이다. [code-reading.md](../code-reading.md)에서 소스를 읽어 얻은 e2e 동작을 TLA+로 옮겨, 가능한 모든 순서를 정해진 한도 안에서 검사했다. 테스트는 사람이 적어 둔 순서만 확인하지만, 이 모델은 그 한도 안의 모든 순서를 본다. Pivot 쪽 `verification/ticket-periods`(Pivot의 Ticket 기간 하나를 보는 모델)와는 별개이고, Pivot 코드는 건드리지 않았다.

## 실행

```bash
./run.sh              # 약 2분 30초. 모든 검사가 선언한 결과와 같아야 exit 0
FULL=1 ./run.sh       # 3개 메시지 기준선(약 4,300만 상태, 약 4분)을 더한다
./run.sh trace NAME | python3 trace.py   # 한 검사의 반례를 단계별 변경분으로 본다
```

Java(`brew install openjdk@21`)와 `tla2tools.jar` 1.7.4(`~/.cache/pivot-verification/`, SHA-256 확인)를 쓴다. TLC 2.19.

## 무엇을 모델링했나

`DshRouting.tla`는 Thread 하나, 사람 메시지 `Msg`, Ticket 슬롯 `Tk`로 e2e를 돈다. 각 행동은 Engine의 트랜잭션 하나 또는 Executor의 한 step이다.

| 모델 행동 | 코드 |
|---|---|
| `Receive` | `intake.ts:19-62`: 구독한 Ticket과 재개 가능한 끝난 Ticket에 팬아웃, 소유자가 없을 때만 Eval 큐 |
| `EvalStart` `EvalDeliver` `EvalExpire` `EvalFinish` | `evals.ts:34-114`: 배치, 전달 시점부터 마감, 만료 1·2회는 재큐, 3회는 `unavailable` |
| `MainIgnore` `MainAccept` `MainAttach` `MainStop` | `Evals.decide`와 `leftToWorkers`(`part.ts:31-34`), `attachable`(`tickets.ts:106-117`) |
| `Wake` | `tickets.ts:252-275`: Mandate 재검증, 실패하면 `refuse()`가 `letGo` |
| `Deliver` `WorkerTake` `InboxWake` | `dsh.ts:293-325`(전달), `inputsRead`(`dsh.ts:546-553`) |
| `WorkerAck` `WorkerHandback` `WorkerTurnEnd` `WorkerBlock` `WorkerEnd` | Executor 도구, `Tickets.end → letGo`(`tickets.ts:325-368`), 보고 없는 턴 종료 시 호스트가 `waiting` 기록(`dsh.ts:664-671`) |
| `Crash` `Restart` | `dsh.ts:519-536`: 전달됐지만 읽지 않은 입력은 다시 전달 |
| `Hang` `StallDetect` | 턴을 끝내지 않고 멈춘 Worker, 그리고 **프로토타입에 없는** 정체 감지기 |

`DshOutbox.tla`는 응답 경로다(같은 Ticket과 대화의 두 응답): `Queue`(영수증과 enqueue가 한 트랜잭션, `outbox.ts:26-29`), `Send`(앞선 메시지가 3회 미만 실패한 채 대기 중이면 보류, `store.ts:264-267`), `Settle`(전송 **뒤**의 별도 단계), `Fail`, `Drop`, `Crash`(전송과 정산 사이의 죽음).

LLM(메인 Session)은 비결정적 선택자다. 허용된 결과 중 무엇이든 고른다. 코드가 막는 것만 가드로 들어 있다.

## 모델이 지키는 약속과 깨졌을 때의 해

| 이름 | 약속 | 깨지면 |
|---|---|---|
| `CustodyKept` | 받은 메시지는 항상 어딘가(Eval 큐, 결정, 어떤 Ticket의 입력)에 있다 | 사람의 메시지가 조용히 사라진다 |
| `NoDoubleRouting` | Worker가 소유한 메시지는 Eval 큐에도, 새 작업/무시 결정에도 들어가지 않는다 | 같은 메시지가 Worker에게도 가고 새 Ticket도 된다(저자들이 겪은 버그, `followups.spec.ts:224`) |
| `StoppedGetsNothing` | 사람이 멈춘 Ticket은 입력을 받지도 쥐고 있지도 않는다 | stop 뒤에 일이 새로 들어간다 |
| `StoppedStaysStopped` | 멈춘 Ticket은 다시 열리지 않는다 | stop한 일이 되살아난다 |
| `AtMostOnceVisible` | 같은 응답이 채널에 두 번 보이지 않는다 | 같은 답이 두 번 게시된다 |
| `OrderKept` | 같은 Ticket의 뒤 응답은 앞 응답 뒤에 보인다(앞이 3회 실패했거나 드롭된 경우 제외) | 결과가 확인보다 먼저 보인다 |
| `AllAccounted` | 받은 모든 메시지는 결국 Eval이 결정하거나 어떤 Worker가 읽는다 | 메시지가 처리되지 않은 채 남는다 |
| `NoSilentStall` | 멈춘 Worker는 결국 드러난다 | Ticket이 영원히 `working`에 머문다 |

## 결과

### 현재 코드 그대로 (모든 가드가 있을 때)
- 안전성: 위 7개 안전 약속이 모두 성립한다. 시나리오 A(메시지 2, 둘 다 요청), B(요청과 stop), C(요청 둘과 stop, **약 4,300만 상태**)에서 Ticket 2개, 크래시 1회, Mandate 실패 1회까지 위반이 없다.
- 활성: `InboxWakes`(아래)를 가정하면 `AllAccounted`가 성립한다.
- 응답 경로: `AtMostOnceVisible`, `OrderKept`, `DroppedInvisible`, `EventuallyDone`이 성립한다.

### 변이 검사: 가드를 하나씩 빼면 해당 약속이 깨지는가
검사가 실제로 실패할 수 있음을 보인다. 모두 기대대로 깨졌다.

| 뺀 가드 | 깨진 약속 | 반례(요약) |
|---|---|---|
| `leftToWorkers` (`GuardOwned=FALSE`) | `NoDoubleRouting` | 요청을 접수해 Ticket 1이 열린 뒤 후속 메시지가 Ticket 1에 소유된다. 메인이 그 메시지를 `ignore`로 결정한다 |
| `Tickets.end → letGo` (`ReleaseOnEnd=FALSE`) | `StoppedGetsNothing` | stop한 Ticket이 읽지 않은 입력을 쥔 채로 남는다 |
| `refuse() → letGo` (`ReleaseOnRefuse=FALSE`) | `CustodyKept` | Ticket 1이 `ready`로 끝나고 Mandate가 무효가 된 뒤 후속 메시지가 오면, 재개가 거부되면서 메시지가 사라진다 |
| stop한 Ticket의 attach 금지 (`StopBlocksAttach=FALSE`) | `StoppedGetsNothing` | stop한 Ticket에 새 메시지가 붙는다 |
| 채널 멱등 (`ChanIdem=FALSE`) | `AtMostOnceVisible` | 전송 직후 정산 전에 죽으면 재시작 후 같은 응답이 다시 게시된다 |
| 순서 가드 (`OrderGuard=FALSE`) | `OrderKept` | 두 번째 응답이 첫 번째보다 먼저 나간다 |
| Eval 마감 (`Deadline=FALSE`) | `AllAccounted` | 메인이 결정하지 않으면 메시지가 Eval에 영원히 남는다 |
| attach 전 Mandate 검사 (`AttachChecksMandate=FALSE`) | `AllAccounted` | Mandate가 무효인 끝난 Ticket에 attach하면 재개가 거부되고 다시 attach하는 일이 반복된다 |

### 도달성 검사: 모델이 그 상황을 실제로 지나가는가
15개 상황(라우팅 12, 응답 경로 3)이 모두 도달 가능하다(`reach-*`, `outbox-reach-*`). 안전 결과가 빈 말이 아님을 보이는 용도다. 여기서 코드에 대한 관찰이 나온다.

## 발견

### F1. 정체한 Worker는 아무도 모른다 (코드 읽기 결과의 모델 확인)
- 모델에서 Worker가 턴을 끝내지 않고 멈출 수 있다고 하면(`CanHang`), `NoSilentStall`과 `AllAccounted`가 **둘 다 깨진다**. 멈춘 Worker가 읽지 않은 메시지를 쥔 채 Ticket이 영원히 `working`에 머문다.
- 정체 감지기(`Watchdog`: 사람에게 넘기고 입력을 돌려놓음)를 넣으면 **둘 다 성립한다**.
- 이는 [code-reading.md](../code-reading.md) 4절("정체 감지가 코드 어디에도 없다")을 모델로 확인한 것이다. 한계: "Worker가 멈출 수 있다"는 모델의 가정이고, 실제로 얼마나 자주 일어나는지는 모른다.

### F2. 읽지 않은 steer 메시지를 쥔 idle Worker: 하네스 동작에 달려 있다 (미해결)
- 반례: Worker가 `blocked`를 보고하는 시점에 이미 전달된(`del`) 메시지가 읽히지 않은 채로 있으면, 그 Worker가 idle이 된 뒤 아무도 깨우지 않아 메시지가 영원히 읽히지 않는다(`live-inbox-stranded`).
- 코드 쪽 근거(읽기 에이전트 보고, 직접 줄 단위 확인 안 함): `workerIdle`은 보고 시각보다 **뒤에** 배달된 입력이 있을 때만(`deliveredAt >= report.at`) 인계를 막는다(`dsh.ts:386`, `assignments.ts:81`). 보고보다 **앞서** 배달돼 읽히지 않은 입력은 막지 않는다. Ticket 단계도 "보고 이후 사람의 메시지가 없으면 blocked"로 계산된다(`docs/003`).
- 결과는 DSH 하네스가 idle 에이전트의 inbox에 남은 steer 메시지로 다시 턴을 시작하는지에 달렸고, 이 저장소만으로는 판정하지 못한다. 모델은 이를 `InboxWakes` 상수로 분리했다: 참이면 `AllAccounted`가 성립하고 거짓이면 깨진다.
- 확인 방법: 하네스에서 Worker가 blocked를 보고하는 step 직전에 메시지를 steer한 실험.

### F3. 끝난 Ticket에 온 "stop" 메시지가 그 Ticket을 되살린다 (도달 가능, 영향은 미확인)
- `reach-WakeByStopOnly`: 완료(`ready`)된 Ticket의 Thread에 사람이 "멈춰"라고 쓰면, 팬아웃이 이를 보통 후속 메시지로 취급해 Ticket을 다시 열고 Executor를 시작한다. 그 뒤에야 메인이 `follow_up` 알림을 받아 stop할 수 있다.
- 이미 끝난 일에 대한 stop이므로 대부분 무해하지만 실행 비용과 알림이 한 번 낭비된다. 팬아웃은 메시지의 의미를 모르므로 구조상 피할 수 없다.

### F4. 한 메시지를 두 Worker가 모두 처리할 수 있다 (도달 가능)
- `reach-TwoOwnersAck`: 두 Ticket이 같은 Thread를 구독하면 한 후속 메시지가 둘 다에 소유되고, 둘 다 읽고 ack할 수 있다. ack는 trigger 기준으로 중복 제거되지만(`prompts/replies.md`) **작업 자체의 중복**은 막지 않는다.
- 프롬프트는 "Executor가 자기 Ticket 범위인지 판단한다"고만 하고, 두 Executor가 모두 범위라고 판단하는 경우의 조정은 코드에 없다.

### F5. 응답 경로: 정확히 한 번은 채널 멱등에 기댄다
- 지속 큐는 at-least-once이고(전송과 정산 사이 크래시 시 재전송, `reach-resent`), 화면에 한 번만 보이는 것은 **채널 계층의 멱등**(GitHub HTML 마커, Feishu idempotency key) 덕이다. 그 가드를 빼면 중복이 도달 가능하다.
- 순서 보장은 완전하지 않다. 앞 응답이 3회 실패하면 뒤 응답이 먼저 나간다(`reach-second-after-failures`). 코드의 의도된 head-of-line 해제다.

## 모델 수정 (차트 대조에서 발견)

상태 차트를 그리려고 검증 모델의 전체 상태 그래프를 투영해 비교하다가 **모델 쪽 오류 세 건**이 드러났다. 코드는 맞았고 모델이 틀렸다. 고친 뒤 위의 결과를 다시 돌렸다.

1. **attach된 메시지는 돌려보낼 때 다시 결정 전 상태가 된다.** 모델은 "결정이 있으면 돌려보내지 않는다"고 했는데, 코드의 `settled()`(`model.ts:90-93`)는 Ticket에 라우팅된(`routed`) 결정을 해결된 것으로 치지 않는다. 그래서 `letGo`(`tickets.ts:294-308`)가 attach된 메시지도 Eval로 되돌린다. 같은 줄에서 "한 Ticket이라도 ack했으면 돌려보내지 않는다"(`acked.length`)는 조건도 빠져 있었다. 이 오류는 `CustodyKept`와 `AllAccounted`가 "결정이 있으면 처리된 것"으로 세어 가려져 있었다. 두 정의를 엄격하게 고쳤다(attach 결정은 어떤 Ticket이 쥐고 있을 때만 보관 중).
2. **`attachable()`은 끝난 Ticket의 Mandate를 미리 검사한다**(`tickets.ts` `mandateRevoked`). 모델에 이 가드가 없어서 "Mandate 무효 → 재개 거부 → Eval → 같은 Ticket에 다시 attach"의 무한 반복이 반례로 나왔다. 가드를 `AttachChecksMandate`로 넣었고, 빼면 이 반복이 다시 나오는지(`no-attach-mandate-check`) 검사한다.
3. **재개한 Assignment의 첫 메시지에 대기 입력이 실려 전달된다**(`dsh.ts:461-471`). 모델은 전달을 별도 단계로 두어 Worker가 읽기 전에 끝낼 수 있는 가짜 반복이 나왔다. 재개 시점에 입력을 전달된 것으로 옮겼다.

교훈: 안전 속성이 통과하는 것만으로는 모델이 맞다는 증거가 못 된다. 세 오류 모두 안전 검사를 통과하고 있었다. 차트 투영과 상태 그래프 대조, 그리고 활성 검사의 반례가 잡았다.

## 한도와 가정

- **규모:** Thread 1개, 메시지 최대 3개, Ticket 2개, 크래시 1회, Mandate 실패 1회. 이 한도 안의 결과이고, 더 큰 구성에서 깨질 수 있다.
- **모델링하지 않은 것:** 여러 Thread와 Correlation, 봇과 CI, PR 바인딩과 종료 규칙, retry와 pause, 평가 창과 카드 같은 모델 인터페이스, Executor의 3회 백오프 재시도, 두 모듈의 합성(응답의 목적 게이트, 예를 들어 `result`는 ready일 때만 보낸다는 규칙은 모델에 없고 코드 읽기로만 확인했다).
- **가정:** (a) 메인 LLM은 허용된 결정 중 무엇이든 고른다. (b) 크래시와 Hang과 Mandate 실패는 공정하지 않다(언제든 일어날 수 있고 반드시 일어나지는 않는다). (c) 시스템의 자체 단계(Eval 시작·전달·만료, 재개, 전달)는 약한 공정성, Worker가 전달된 입력을 가져가는 것은 강한 공정성이다(하네스가 다음 step에서 입력을 준다는 가정). (d) `InboxWakes`(F2). (e) Eval 연속 만료 카운터는 Eval이 끝나면 초기화된다(코드 주석으로 확인하지 못한 가정). (f) `Recover`와 `Restart`는 원자적이다.
- **코드 대응의 신뢰도:** 모델 행동과 코드의 대응은 읽기 에이전트의 보고와 제가 직접 확인한 일부 줄에 근거한다. 모든 줄 인용을 직접 확인하지는 않았다. 코드가 바뀌면 이 모델이 낡는다(기준 커밋 `8c32a9dc`).
- 반례를 코드에서 재현한 것은 없다. 모델의 결과는 "코드 읽기에서 모델로 옮긴 동작이 서로 모순되지 않는가"에 대한 증거이지 코드 자체의 증명이 아니다.

## 파일

| 파일 | 내용 |
|---|---|
| `DshRouting.tla`, `DshRoutingMC.tla` | e2e 라우팅과 소유권 모델, 시나리오(메시지 종류) 정의 |
| `DshOutbox.tla`, `DshOutboxMC.tla` | 응답 경로 모델 |
| `base.cfg`, `outbox-base.cfg` | 상수의 기본값(모든 가드 TRUE) |
| `run.sh` | 검사 전부와 기대 결과. 하나라도 어긋나면 exit 1 |
| `trace.py` | TLC 반례를 단계별 변경분으로 출력 |
| `chart/` | 상태 차트용 투영 모델 둘과, 투영이 검증 모델과 같은지 비교하는 도구. [chart/README.md](chart/README.md) |
