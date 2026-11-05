# Pivot의 구조적 한계

상태: 분석 기록. 2026-11-06. 대상은 이 저장소 `32e1fa5`와 그 위의 `pi-durable` 1.5.0이다. dsh 프로토타입은 이 문서에 나오지 않는다. 그것은 [limits-dsh.md](limits-dsh.md)에 있다.

## P1. 완료가 Executor의 주장이다

`ready` 보고가 티켓을 끝낸다(`packages/core/src/report.ts:24`). 판정은 Executor 몫이고(ADR 0001), Main은 결과를 다시 확인하지 말라는 지시를 받는다(`packages/core/src/messages.ts:17`).

코딩에서 외부 진실은 테스트인데, 그 테스트를 같은 에이전트가 쓰는 경우가 많다. PR이나 CI를 붙일 자리도 없다. Source가 외부 객체를 따라가는 연결점은 아직 없다.

## P2. 증거는 문자열이다

`report` 도구는 evidence를 선택 문자열로 받는다(`packages/core/src/tools.ts:247-269`). 형식 검사도 최소 요건도 없다. 읽지 않으면 없는 것과 같다.

## P3. 기억은 저장소에 있고 시야에 없다

Pi는 압축해도 오래된 엔트리를 저장소에 남기고(`pi-durable/README.md:608`), 대화 정체성은 압축과 재시작을 견디며(`:127`), fork는 부모의 특정 지점까지를 본다(`:710`). 모델이 보는 것은 요약과 최근 토큰이다(`:625-637`). 회상은 저장이 아니라 검색 문제다.

Pivot은 이 문제를 절반 푼다. 압축 요약을 모델에 맡기지 않고 Durable 상태에서 결정적으로 만든다(`packages/core/src/compaction.ts:1-3`). 그리고 `list_tickets`, `read_ticket`, `find_tickets`가 세션 밖의 사실을 조회한다(`tools.ts:156-203`). 남는 구멍은 두 가지다. 결정의 이유가 요약에 남지 않고, 장기 기억은 3번째 마일스톤이다(`docs/roadmap.md:9`).

## P4. 저장소를 한 프로세스만 소유한다

"한 번에 한 프로세스가 저장소를 소유한다. 프로세스 간 잠금은 없다"(`pi-durable/README.md:881`). 수평 확장은 모델이 아니라 프로세스 경계에서 막힌다.

## P5. 정체의 기준이 Report 시각이다

Watchdog은 마지막 Report 이후 30분을 정체로 본다(`plugins/watchdog/src/detect.ts:47-64`). `blocked`와 `failed` 보고는 판정에서 제외되고(`detect.ts:51`, `config.ts:20`), `progress` 보고는 기준 시각을 갱신한다. 2분마다 progress를 보고하며 제자리걸음하는 Executor는 걸리지 않는다.

하네스는 step 이벤트를 갖고 있지만, 그것을 진척으로 정의한 코드는 Pivot에 없다.

## P6. 감지가 결정을 만들지 않는다

Watchdog 알림은 Main에게 "create_ticket이나 deliver를 하지 말라"고 지시한다(`plugins/watchdog/src/notice.ts:18`). Main은 watchdog이나 타이머 때문에 stop이나 retry를 하지 못한다(`packages/core/src/messages.ts:24`). 그래서 정체를 알아채도 시스템이 할 수 있는 일은 사람에게 알리는 것뿐이다.

모델에서도 같은 구멍이 나왔다. `Watchdog=TRUE`에서 `NoSilentStall`은 성립하지만 `AllSettled`는 깨진다. 감지가 소유된 미열람 입력을 정산하지 못한다(`verification/fanout/report.md` 3.2).

## P7. fan-out은 모델에만 있고 정산 경로가 없다

제품 코드에 fan-out은 없다. `routing.fanout` 스위치가 기본 off인 실험이고(`docs/roadmap.md:11-13`), 이 브랜치에는 모델만 있다. 모델의 첫 실행에서 두 구멍이 확인됐다.

- fan-out이 켜지면 소유된 미열람 메시지를 정산할 공정 경로가 없다. Ticket이 끝나야만 풀리는데, Ticket 종료는 공정하지 않다.
- 감지는 정산이 아니다.

근거는 `verification/fanout/report.md` 3.1과 3.2다.

## P8. 티켓 사이에 의존과 우선순위가 없다

코어에 `priority`, `dependsOn`, `blockedBy`가 없다. 스케줄러는 도착 순서다. 의존 작업은 사람이나 Main이 직렬화한다.

## P9. 격리는 셸 환경 필터다

Executor는 운영자 OS 사용자로 돌고, 셸 환경만 필터링한다(ADR 0008). 프로세스나 자격증명 격리는 없다. 병렬 실행이 서로의 홈과 키를 볼 수 있다.

## P10. 조정점이 하나의 대화다

Main Session은 장수 대화 하나다. 모든 티켓과 스레드가 그 컨텍스트에 모인다. 압축은 결정적이지만, 조정 비용이 티켓 수에 따라 어떻게 늘어나는지는 재지 않았다. [추론] 확장 한계는 작업 수가 아니라 컨텍스트 창이다.

## 판정

| 한계 | 성격 | 가장 싼 반증 |
|---|---|---|
| P1 | 해결 불가에 가까움 | assertion이 거짓인 ready를 주입한다. 잡는 경로가 있는지 본다 |
| P2 | 측정 불가 | evidence가 빈 ready의 비율과 재개율을 센다 |
| P3 | 해결 불가 | 압축 전에만 답할 수 있는 질문을 압축 후 던진다 |
| P4 | 해결 불가 | 두 프로세스로 같은 저장소를 열어 본다 |
| P5 | 측정 불가 | 같은 도구를 반복하며 progress를 보고한다. 30분 뒤에도 안 걸릴 것으로 예상 |
| P6 | 측정 불가 | 정체 알림 뒤 사람이 아무 행동도 하지 않았을 때 티켓이 어떻게 남는지 본다 |
| P7 | 해결 불가 | `verification/fanout/run.sh`의 gap 검사를 liveness로 되돌려 본다 |
| P8 | 해결 불가 | 의존 작업 셋을 던지고 직렬화 지점을 센다 |
| P9 | 해결 불가 | 병렬 Executor가 다른 티켓의 홈을 읽는지 확인한다 |
| P10 | 측정 불가 | 티켓 수를 늘리며 Main 턴의 토큰과 지연을 잰다 |

## 한도

- P1, P5, P6, P8은 코드 경로 확인이다. 실행 재현은 하지 않았다.
- P7의 두 구멍은 모델 검사 결과이고, 코드에서 반례를 재현하지는 않았다.
- P9는 ADR 0008과 문서 서술에 근거한다. 실제 권한 경계를 실행해 보지 않았다.
