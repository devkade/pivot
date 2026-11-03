# E1 결과: core command를 Durable extension tool로 노출

## 질문

1. Main Session의 Durable tool 안에서 `createTicket`(Ticket task + task doc + `Conversation.submit(tx, draft)`)을 한 번의 commit으로 처리할 수 있는가?
2. 같은 효과를 tool call 밖의 host 코드(`root.commit`)에서 낼 수 있는가?
3. `ticketId = sha256(source:triggerId:index)` 축약값으로 idempotency를 보장하는가? tool call, host call, 같은 triggerId의 재실행 사이에 Ticket task가 정확히 하나만 남는가?
4. Ticket task가 대기(sleep)하는 동안 Main Session run이 끝나는가?

## 방법

- 실행 파일: `spikes/s0/e1.ts`. 실행 명령: `cd spikes/s0 && node e1.ts`. Node 24.18이 TypeScript를 직접 실행하며 타입 검사는 하지 않는다.
- `Pivot` extension에 `createTicket` tool(`defineTool`)과 `Ticket` task(`defineTask`, `sleepUntil` 1시간)를 등록했다. Ticket task 상태를 담는 `TicketDoc`(`defineDoc`, scope `task`)을 두었다.
- 공용 본문 `createTicketIn(tx, conv, conversationId, triggerId, brief)`가 먼저 `tx.scanTasks`와 `tx.doc`로 ticketId 중복을 확인한다. 중복이 없으면 `conv.submit(tx, draft)`, `tx.createTask`, `tx.doc`을 같은 tx에서 호출한다.
- Q1은 tool `execute`의 `api.commit` 안에서 `createTicketIn`을 호출했다. 실패 주입(`FAIL`)은 같은 commit 안에서 쓰기 뒤에 throw하도록 했다.
- Q2는 tool call 없이 `root.commit((tx) => createTicketIn(...))`을 호출했다.
- Q3은 같은 triggerId `msg77`로 tool, host, host 재호출을 순서대로 실행하고 ticketId별 task 수를 셌다.
- Q4는 `ASK_TICKET msg120`을 submit한 뒤 run 종료까지 기다리고, 그 시점의 Ticket task 상태를 읽었다.
- 실행 로그는 `node e1.ts`의 stdout을 그대로 옮긴 것이다. 종료 코드는 0이었다.

## 관찰

```
Q1 tool createTicket one commit: run=done tasks 0->1 notes 0->1; injected failure after writes: run=done tasks 1->1 notes 1->1
Q2 host root.commit without tool call: created=true tasks 1->2 notes 1->2 origin=discord:msg50
Q3 idempotent ticketId=9414f7cc65865f28: tasks after tool=1 after host=1 after re-submit=1 created=[false,false] total pivot.ticket=3
Q4 main run ended: run=done after 2ms; ticket 5224e876217a3128 status="sleeping" while run already ended
```

- Q1: 정상 tool 호출 한 번으로 Ticket task와 note가 각각 1개 생겼다. 실패 주입 뒤에는 task와 note 수가 그대로여서 같은 commit 안의 `submit`과 `createTask`가 함께 롤백되었다.
- Q2: tool call 없이 host에서 같은 본문을 실행해 task와 note가 각각 하나 늘었다. `origin=discord:msg50`은 `TicketDoc`이 host 경로에서도 기록되었음을 보여준다.
- Q3: ticketId `9414f7cc65865f28`의 task는 tool 호출 뒤에도 1개, host 호출 뒤에도 1개, 재호출 뒤에도 1개였다. 두 host 호출의 `created`는 `[false,false]`였다. 전체 `pivot.ticket` task는 3개(msg41, msg50, msg77)이며 실패 주입한 msg99는 남지 않았다.
- Q4: `run=done`이 2ms 만에 반환되었고, 그 시점에 Ticket task는 `"sleeping"`이었다. run 종료가 Ticket task의 대기를 기다리지 않았다.

## 결론

- Q1 확인: 한 commit에서 Ticket task, task doc, Main Session note가 함께 생기며, 중간 실패 시 셋 다 롤백된다. 근거: `Q1 ... tasks 0->1 notes 0->1; injected failure ... tasks 1->1 notes 1->1`.
- Q2 확인: tool call 밖의 `root.commit`에서도 같은 효과가 난다. 근거: `Q2 host root.commit without tool call: created=true tasks 1->2 notes 1->2`.
- Q3 확인: 같은 triggerId에 대해 ticketId가 같고, tool, host, 재호출 전 구간에서 task가 1개로 유지된다. 근거: `tasks after tool=1 after host=1 after re-submit=1 created=[false,false]`. 다만 중복 검사가 `submit` 전에 끝나 재호출 시 `submit`이 호출되지 않으므로, `requestId` 기반 중복 방지 자체는 이 실험에서 확인되지 않았다.
- Q4 확인: Main Session run은 Ticket task가 `sleeping`인 동안 끝났다. 근거: `run=done after 2ms; ticket ... status="sleeping" while run already ended`.

## Pivot에 주는 영향

- `createTicket`을 Main Session의 Durable tool로 노출하는 방식은 실현 가능하다. tool 경로와 host 경로가 같은 `createTicketIn` 본문을 공유할 수 있다.
- 원자성은 tx 단위로 얻는다. Pivot 쪽 부작용(Ticket, doc, note)은 한 commit에 묶어 두어야 한다.
- ticketId 중복 검사는 `submit(tx, draft)` 호출 앞에서 tx 안의 읽기로 수행해야 한다. 이 순서가 중복 Ticket을 막는 근거였다.
- Ticket은 run과 독립적으로 살아남는다. run 종료 후에도 Ticket 상태를 따로 추적해야 한다.

## 한계

- 실험 규모가 작다: 입력 4~5건, 단일 Main Session, MemoryStorage 한 종류만 사용했다.
- Q3의 재실행은 중복 검사에서 바로 반환하므로 `requestId` 기반 재제출 중복 방지는 검증되지 않았다.
- Q4의 2ms는 정지 중인 mock 모델 기준 값이며 실제 지연 시간을 대표하지 않는다.
- ticketId는 `source="discord"`, `index=0`으로 고정했고 16자 hex로 잘랐다. 충돌 가능성은 평가하지 않았다.
- Ticket task의 `abort` 경로와 재시작 후 복구는 실험하지 않았다.
- 타입 검사는 수행하지 않았다(Node의 타입 제거 실행만 사용). `api.conversation`은 실행 중 호출되었으나 타입 정의는 확인하지 않았다.
- 커밋은 하지 않았다.
