# dsh-superagent 프로토타입의 구조적 한계

Analysis notes, 2026-11-06. Scope: the dsh-superagent prototype at `8c32a9d`. For Pivot and its harness, see [limits-pivot.md](limits-pivot.md).

스택도 다르다. dsh는 Cordis(`@deepseek-ai/cordis`)와 `@deepseek-ai/dsh-*` 패키지, 자체 SQLite 저장소(`src/app/store.ts`, node:sqlite)를 쓴다. pi-durable이 아니다.

## D1. 완료의 진실은 PR 종료에 맡긴다

`ready` 보고는 티켓을 끝내지 않는다. `person/review` 단계로 보낸다(`src/core/stage.ts:15`). 티켓을 끝내는 것은 스레드의 종료다. PR이 merge되거나 closed되면 `threadClosed`가 티켓을 끝낸다(`src/core/tickets.ts:77-88`).

그래서 "다 됐다"는 주장을 시스템이 검사하지는 않는다. 검사를 PR이라는 외부 객체에 넘긴다. 문제는 merge가 작업 내용의 진실이 아니라 사회적 승인이라는 점이다. 리뷰가 형식적이면 진실도 형식적이 된다.

## D2. 보고에 증거 요건이 없다

`orchestrator_report` 스키마는 state, summary, human_action, question_for_trigger_id, pr_number, reply_to_trigger_id를 받는다(`src/app/tools/executor.ts:76-83`). "무엇을 확인했는가"를 담는 필드가 없고, PR 번호만 선택적으로 붙는다. 보고의 진실성을 검사하는 경로도 없다.

## D3. 회상은 명시적 읽기 한 번이다

리소스 읽기는 `next_offset` 페이지네이션을 제공한다(`src/app/resources.ts:91`, `:173`). 모델이 이전 대화에서 무엇을 왜 결정했는지 스스로 여러 홉 이어 붙이는 기계는 없다. 읽기는 호출자가 요청해야 일어난다.

`personal` 맵은 프로세스 메모리에 있다(`src/executor/dsh.ts:224`). 재시작하면 "사람이 시작한 턴"의 판정이 어긋날 수 있다.

## D4. 진척을 정의한 코드가 없다

src 전체에 stall, heartbeat, watchdog을 찾는 경로가 없다. 시간을 재는 것은 Eval 마감뿐이다(`src/core/evals.ts:53`, `src/limits.ts:5`, 30초에서 600초). 실행 중인 Worker가 멈췄는지 판단하는 코드는 없다. 사람이 failed나 blocked를 보고 retry하는 경로만 있다(`src/core/engine.ts:162`).

## D5. 결정 권한과 판단 정보가 반대로 놓인다

fan-out은 후속 메시지가 자기 일인지 판단하는 권한을 Worker에게 넘긴다. 그런데 Worker가 받는 것은 자기 Thread의 Trigger 요약과 읽기 경로뿐이다(`src/executor/dsh.ts:121-128`). 다른 티켓이 무엇을 하는지 보지 못한다. 소유권 프로토콜과 handback이 이 배치를 보상하는 비용이다.

## D6. 티켓 사이에 의존 엣지가 없다

`priority`, `dependsOn`, `blockedBy`가 코어에 없다(grep 결과 없음). Worker는 최대 16개까지 동시에 돌 수 있지만(`src/limits.ts:6`), 무엇을 먼저 할지는 정하지 않는다. 생성, 빌드, 테스트, 머지처럼 순서가 있는 작업은 사람이나 Main이 직렬화한다.

## D7. 작업 공간 격리는 디렉터리 수준이다

티켓마다 workspace 디렉터리 하나와 worktree 이름을 만든다(`src/executor/dsh.ts:1`, `:56`, `:96`). 같은 머신, 같은 사용자 권한에서 도는 병렬 작업이고, 프로세스나 자격증명 격리는 이 계층에 없다.

## D8. 우선순위와 예산이 없다

티켓 모델에 priority, deadline, cost budget 필드가 없다. 도착 순서가 스케줄이다.

## 판정

| 한계 | 성격 | 가장 싼 반증 |
|---|---|---|
| D1 | 해결 불가에 가까움 | PR을 merge한 뒤 작업 내용이 틀렸음을 확인한다. 시스템이 잡는 경로가 있는지 본다 |
| D2 | 측정 불가 | 증거 없는 ready 보고가 리뷰에서 걸리는 비율을 센다 |
| D3 | 해결 불가 | 이전 세션에서만 답할 수 있는 질문을 새 세션에 던진다 |
| D4 | 측정 불가 | 같은 도구를 같은 인자로 반복하며 progress를 보고한다. 아무도 못 잡을 것으로 예상 |
| D5 | 해결 불가 | 같은 Thread에 티켓 둘, 애매한 후속. 누가 처리하는지 센다 |
| D6 | 해결 불가 | B가 A의 산출물을 필요로 하는 작업 셋을 던지고 대기 시간을 잰다 |
| D7 | 해결 불가 | 병렬 Worker가 다른 티켓의 디렉터리를 읽을 수 있는지 확인한다 |
| D8 | 측정 불가 | 도착 순서와 중요도 순서가 다른 워크로드에서 완료 순서를 비교한다 |

## 한도

- D1의 "해결 불가"는 현재 구조 기준이다. 독립 검증자를 붙이면 달라진다.
- D4는 코드 경로 부재의 정적 확인이다. 실행 재현은 하지 않았다.
- D7은 workspace 디렉터리 생성 코드만 읽었다. 실제 권한 경계는 실행해 보지 않았다.
