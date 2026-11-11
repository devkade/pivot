# Core tools: the elon review

Goal: Pivot's core carries too much, starting with too many Ticket tools. Each item below was measured against real use
(prod and dev history, usage.mjs) and questioned in Musk's order: make the requirement less dumb, delete, simplify,
accelerate, automate.

Approved by the operator on 2026-11-11, by name:

1. **fanout routing** leaves main and stays on `experiment/fanout-routing`. Off in prod and dev (no `routing` key),
   the real-model A/B never ran, and the cost was a seven-round bug family (`.re0/iteration/v3-superagent-fanout/report.md`).
2. **handback** goes with it. It was built as fanout's F2 (093062a) and was called 0 times in prod and dev.
3. **list_tickets** folds into `find_tickets`: with no filter, `find_tickets` returns what `list_tickets` returned
   (open Tickets with status and open questions, plus counts of every status). Measured: list 0 (prod) / 5 (dev), find 0 / 1.
4. **reply** is simplified and the **reply guard** deleted: a Main run's final text is delivered as the answer to the
   addressed messenger message(s) the run handled, so the guard's nudge-then-send has no reason left.

Not approved, kept as they are: **retry_ticket** (a failed Ticket needs a rerun with no new instructions, and an Executor
switch, which `deliver` does not give) and **read_health** (Main still answers questions about Pivot's own parts).

## The table

| Item | Serves | Source | Holds | Bought | Orphans | Re-add | Verdict | Reason |
|---|---|---|---|---|---|---|---|---|
| create_ticket | 목표: 요청을 Ticket으로 연다 | 운영자, e5b4059 (S1a, 2026-11-04) | unknown | 새 일을 Ticket으로 여는 유일한 길. prod 10회, dev 13회 | Ticket 생성 흐름, 접수 알림, 스레드 열기 | 높음. 목표의 첫 단계 | keep | 목표의 첫 단계라 이후 단계에서 바뀌는 것이 없음 |
| deliver | 목표: 후속 요청과 답을 같은 Ticket으로 | 운영자, 1ca381b (2026-11-04) | unknown | 후속, 질문에 대한 답, 끝난 Ticket 재개. prod 19회, dev 14회 | Resume, Attached Thread, 답 연결 | 높음 | keep | 핵심 경로라 바뀌는 것이 없음 |
| reply | 목표: 결과를 같은 스레드로 | 운영자, cbc1b28 (2026-11-04) | unknown | Main이 사람에게 답하는 유일한 길. prod 78회, dev 71회 | reply guard, outbox, Receipt | 낮음. 도구는 남고 기본 동작만 바뀜 | simplify + accelerate | 요구는 사람이 답을 받는 것인데 수단인 Main이 reply를 직접 불러야 함이 일부 모델에서 실패해 reply guard가 생김(6ad1af2). Ultimate messages처럼 Main 실행의 최종 텍스트를 그 메시지의 스레드로 자동 전달하고 reply는 다른 스레드에 쓸 때만 남김. 전후를 packages/e2e/eval/reply-channel로 측정 |
| stop_ticket | 목표: 사람이 일을 멈출 수 있다 | 운영자, db51c5e (S6, 2026-11-04) | unknown | 멈춰를 받는 유일한 길. dev 1회 | stop 상태 기계, TLA+ 모델 | 높음. 안전 장치 | keep | 드물게 쓰이지만 없으면 사람이 일을 멈출 수 없음 |
| retry_ticket | 목표: 실패한 일을 다시 한다 | 운영자, db51c5e (S6, 2026-11-04) | unknown | 실패 후 새 지시 없이 재실행, 다른 Executor로 옮기기. dev 1회, 실패 report는 prod와 dev 모두 0건 | retry.ts 156줄, RT/TR/QX 테스트, TLA+ 모델 | 중간. 상태 기계와 모델 재검증 | ask | deliver가 이미 끝난 Ticket을 재개함. 사람의 다시 해 달라는 말을 deliver로 넘기는 것으로 충분한가, 아니면 새 지시 없는 재실행과 Executor 바꾸기를 따로 둘 이유가 있나 |
| list_tickets | 목표: 지금 상태 질문에 답 | 운영자, 5371714 (S8, 2026-11-04) | unknown | 열린 Ticket과 상태별 개수. prod 0회, dev 5회 | TL 테스트, 도구 설명 | 낮음. 도구 하나 다시 등록 | ask | find_tickets를 필터 없이 부르면 같은 결과를 주게 하고 list_tickets를 지울까 |
| find_tickets | 목표: 예전 Ticket 찾기 | 운영자, 5371714 (S8, 2026-11-04) | unknown | 끝난 Ticket까지 글, 스레드, 상태로 검색. prod 0회, dev 1회 | Main의 Ticket 찾기 | 낮음 | simplify | list_tickets를 흡수해 필터가 없으면 열린 Ticket과 개수를 돌려줌. 필터 없으면 invalid_input이던 TL4가 바뀜 |
| read_ticket | 목표: 한 Ticket의 사정 확인 | 운영자, 5371714 (S8, 2026-11-04) | unknown | 한 Ticket 상세. prod 1회, dev 11회 | find_tickets의 read_ticket으로 확인하라는 규칙 | 낮음 | keep | 가장 많이 쓰는 읽기 도구라 바뀌는 것이 없음 |
| read_health | 목표에 간접. 고장 질문에 답 | 운영자, 5371714 (S8, 2026-11-04) | unknown | Health board를 한 줄씩. prod 0회, dev 3회 | TL6, 도구 설명. core의 health 읽기는 콘솔과 Watchdog이 계속 씀 | 낮음. 도구 하나 다시 등록 | ask | 연결 끊김은 Watchdog이 Main에 알림. Main이 Health를 직접 읽을 필요가 남아 있나, 없다면 지울까 |
| report | 목표: 완료 판단은 Executor가 한다 | 운영자, cbc1b28 (2026-11-04) | unknown | 사람에게 가는 유일한 통로. prod 25회, dev 16회 | 완료, 질문, Recovery, self-check | 높음 | keep | 핵심 통로라 바뀌는 것이 없음 |
| progress와 heartbeat | 목표: 일하는 동안 침묵하지 않기 | 운영자, 8a38366 (2026-11-10) | unknown | Ticket이 수십 분 침묵하던 문제 해결. prod 0회, dev 7회 | heartbeat 거르기, self-check의 reported 판단 | 중간 | keep | 실제 문제 때문에 최근 들어왔고 바뀌는 것이 없음 |
| handback 도구와 기능 | fanout 실험 F2 | 운영자, 093062a (2026-11-06) | unknown | 받은 메시지가 범위 밖이면 Main에 돌려보냄. prod 0회, dev 0회 | handback.ts 245줄, 도구, executor.md 한 줄, fanout-handback.md | 중간. git에서 되살리되 이후 core 변경과 충돌 | ask | fanout을 접는다면 함께 지울까. fanout이 꺼진 지금은 Main이 직접 전달해 한 번도 쓰이지 않음 |
| fanout 라우팅 | 실험: Main 턴 줄이기 | 운영자, ecf71e7 (2026-11-06) | unknown | 가짜 모델로 Main 턴 11에서 3. 실모델 A/B는 한 번도 안 돌림 | handback, TicketThreadsDoc.pending, Recovery 경로, 일곱 라운드에 걸친 release 규칙 | 높음. 되살리면 release 경로 전체를 다시 검증 | ask | prod와 dev 모두 꺼져 있고 실모델 측정이 없음. 실험을 접고 코드를 지울까, 날짜를 정해 실측할까 |
| 질문과 attention | 목표: 사람 판단이 필요하면 묻기 | 운영자, e5b4059 (S5, 2026-11-04) | unknown | prod에서 질문이 담긴 blocked report 6건 | deliver의 answers, 상태 표 | 높음 | keep | 실제로 쓰여서 바뀌는 것이 없음 |
| reply guard | reply 수단의 실패를 메움 | 운영자, 6ad1af2 (2026-11-10) | unknown | flash Main이 reply를 부르지 않아도 답이 감 | 카드 문구, 재촉, 대신 보내기 | 중간 | ask | reply 행의 simplify가 승인되면 이유가 사라짐. 그때 지울까 |
| slug 표시 id | 사람이 Ticket을 알아보기 | 운영자, 81dbeaf (2026-11-10) | unknown | 모든 글에서 Ticket 이름이 보임 | 표시와 입력 되읽기 | 중간 | keep | 최근 요청이고 바뀌는 것이 없음 |
| Main compaction | 24/7 운영 | 운영자, 5371714 (2026-11-04) | unknown | Main 맥락이 모델 창을 넘지 않게 함 | 열린 일 보존 정책 | 높음 | keep | 24/7에 필요해 바뀌는 것이 없음 |
