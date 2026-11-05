# Fan-out 모델: 첫 실행 기록과 남은 두 구멍

상태: **실행 기록.** 2026-11-06. 대상은 [plan.md](plan.md)의 F0(모델에 스위치를 넣고 두 설정이 모든 약속을 지키는지 본다)다. 모델은 [FanOut.tla](../../../verification/fanout/FanOut.tla), 검사는 [run.sh](../../../verification/fanout/run.sh)다. 이 문서는 모델을 **처음 돌린** 결과와, 그 과정에서 고친 것과, 고치지 않은 것을 적는다.

## 1. 첫 실행: 24개 중 7개 실패

모델은 만든 직후 한 번도 돌지 않은 상태였다. 첫 실행에서 24개 검사 중 7개가 선언한 결과와 달랐다. 그중 넷은 모델의 오류였고, 둘은 **모델이 옳고 선언이 틀린** 경우다.

| 검사 | 첫 결과 | 원인 | 처리 |
|---|---|---|---|
| `safety-off-B`, `safety-on-B` | `StoppedHoldsNothing` 위반 | 정지한 Ticket이 **이미 보고한** 입력의 소유를 계속 들고 있었다 | 불변식 수정(2.4) |
| `no-handback-once` | 위반이 안 나옴 | 불변식이 `HandbackOnce`로 감싸여 있어, 그 상수를 끄면 **공허하게 참**이 됐다 | 불변식 수정(2.3) |
| `live-off`, `live-on` | `AllSettled` 위반 | `Recover`의 `UNCHANGED`에 `up`이 들어 있어 **복구가 불가능**했다 | 모델 수정(2.1) |
| `stall-watchdog` | TLC 오류 | `WatchdogFinds`가 `took`을 지정하지 않았다 | 모델 수정(2.2) |

## 2. 고친 것

### 2.1 `Recover`가 만족 불가능이었다

```
Recover == /\ ~up /\ up' = TRUE
           /\ UNCHANGED <<up, crashes, ...>>   \* up' = up 과 모순
```

`recover`는 `up`을 바꾸면서 같은 `up`을 `UNCHANGED`에 넣었다. 그래서 크래시 뒤 복구가 **한 번도** 일어날 수 없었고, 모든 활성 검사가 "크래시 후 영원히 멈춘 행동"을 반례로 잡았다. `UNCHANGED`에서 `up`을 뺐다.

### 2.2 `WatchdogFinds`가 `took`을 남겼다

`UNCHANGED` 목록에 `took`이 없어 TLC가 "successor state is not completely specified"로 멈췄다. `took`을 추가했다.

### 2.3 손대지 않은 것: `HandedBackNotTaken`의 정의

원래 정의는 `(HandbackOnce /\ k ∈ hb[m]) => k ∉ took[m]`였다. 이 형태는 **가드가 꺼지면 공허하게 참**이 되어, `no-handback-once` 변이 검사가 구조적으로 통과할 수 없다. 상수를 걷어내고 `k ∈ hb[m] => k ∉ took[m]`로 바꿨다. 이제 가드를 끄면 Main이 되돌려받은 Trigger를 같은 Ticket에 다시 배달할 수 있고, 그때 위반이 나온다.

### 2.4 `StoppedHoldsNothing`의 범위

원래 정의는 "정지한 Ticket은 어떤 입력도 소유하지 않는다"였다. 그런데 fan-out에서 이미 **보고된** 입력은 `dec = "none"`으로 남는다(주 결정이 없었으므로). 소유를 지우면 `CustodyKept`가 깨진다. 둘 중 하나는 틀렸고, 약속의 뜻은 "정지한 Ticket이 **새 일을 받지 않는다**"이므로 불변식을 좁혔다:

```
(st[k] = "ended" /\ endby[k] = "human" /\ k ∈ own[m]) => k ∈ rep[m]
```

보고되지 않은 입력을 정지 뒤에도 쥐고 있으면 여전히 위반이다(그래서 `no-release-stop` 변이는 그대로 실패한다).

## 3. 고치지 않은 것: 두 개의 실제 구멍

### 3.1 fan-out에는 소유된 미열람 메시지를 정산할 공정 경로가 없다 (`live-on`)

반례는 짧다. Thread에 Ticket t1이 열려 있고, 그 Thread에 새 메시지 m1이 온다. fan-out이므로 m1은 t1의 소유가 되고 `inq = "no"`, `dec = "none"`이다. t1이 다른 입력을 처리하고 보고한 뒤 아무 일도 하지 않으면:

- `Settled(m1)`은 `dec ∈ Decided ∨ ∃k k ∈ rep[m1]`인데 둘 다 아니다.
- 정산 경로는 `TicketEnds(t1)`(기간 종료 → 미열람 반환)뿐인데, **`TicketEnds`는 공정하지 않다.** 모델이 "Main과 Executor는 비결정적이다"라고 선언한 것과 같은 이유로, "Ticket은 결국 끝난다"를 가정하지 않는다.
- fan-out이 아니면 `inq = "pend"`로 시작하고 `EvalExpires`(공정)가 `unavail`로 정산한다. **fan-out은 이 마감을 없앤다.**

이것이 plan.md의 세 번째 falsifier("fan-out이 켜지면, 보고하지 않는 Ticket이 소유한 채로 사람의 메시지가 앉아 있을 수 있고, Watchdog도 Main 턴도 그것을 보지 못한다")의 모델 판본이다. 모델은 더 정확하게 말한다: **Watchdog은 볼 수 있다. 다만 정산하지 못한다.**

### 3.2 감지는 정산이 아니다 (`stall-watch-settled`)

`CanStall=TRUE, Watchdog=TRUE`에서 `NoSilentStall`은 성립하지만 `AllSettled`는 깨진다. Watchdog은 `took`한 메시지만 `rep`로 표시하고, **소유만 하고 아직 읽지 않은** 메시지는 그대로 둔다. 그리고 Ticket을 끝내지도 않는다. 즉 감지 뒤에 사람이 멈추거나 재시도해야만 정산된다.

이건 모델의 실수가 아니라 G7(인지부하 문서의 "결정 표면이 없다")의 형식적 확인이다. **알림은 상태를 바꾸지 않는다.** 정산을 보장하려면 감지 뒤에 *결정*이 필요하고, 그 결정을 누가 하는지가 설계 선택이다.

### 3.3 곁들여: `rep`이 두 뜻을 겸한다

`WatchdogFinds`는 `rep`에 넣는다. 그런데 `rep`은 "Executor가 보고했다"는 뜻이고, `Settled`와 `TicketEnds`가 그 뜻으로 읽는다. 그래서 Watchdog이 알린 것과 Executor가 끝낸 것이 모델 안에서 같은 사건이 된다. 지금은 `AllSettled`를 통과시키려고 넣은 것이지만, 의미상으로는 **감지가 완료를 대신한다**는 뜻이 되어 ADR 0001과 충돌한다. 별도 변수(`noticed`)로 분리하는 것이 맞다. 이번에는 손대지 않았다(두 구멍을 먼저 결정해야 한다).

## 4. 스위트의 현재 상태

두 구멍은 **고칠 때까지 실패해야 하는 검사**로 옮겼다(`gaps` 절). 기대값이 `fail:temporal`이므로, 누군가 해제 규칙을 넣어 구멍이 닫히면 그 검사가 빨갛게 바뀐다. 그때 검사를 `liveness`로 되돌린다.

```
gaps: known; a pass here means the hole closed, so move the check to liveness
  ok    gap-live-on          fail:temporal
  ok    gap-stall-settled    fail:temporal
```

## 5. 다음 결정 (F0를 닫으려면)

1. **미열람 입력의 해제 시점.** 기간 종료만으로는 부족하다(3.1). 후보: (a) 마지막 읽기 이후 N틱, (b) Executor가 "읽지 않았다"고 답할 수 있는 계약(plan.md가 이미 지목한 네 번째 호출), (c) 정지·종료만 허용하고 그 대신 "끝나지 않는 Ticket"을 정체로 간주해 사람이 결정.
2. **감지 뒤의 결정 주체.** 사람인가, Main인가, 정책인가. Main이면 "watchdog 때문에 stop/retry하지 않는다"는 현재 지침을 바꿔야 한다.
3. **`noticed` 분리.** 완료와 감지를 같은 필드로 두지 않는다.
4. 위 셋이 정해지면 `live-on`과 `stall-watch-settled`가 통과하는지 다시 본다. 통과하지 않으면 fan-out의 약속은 "코드가 아니라 사람의 응답"에 걸려 있는 것이다.
