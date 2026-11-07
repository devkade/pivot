# Fan-out experiment: report

Branch `experiment/superagent-fanout`, local, not pushed. Tracking issue: devkade/pivot#2.

## Question
Can Pivot send a follow-up in a subscribed Thread straight to the owning Ticket's Executor, with no Main Session turn, behind `routing.fanout` (default off) and with the off path byte-for-byte unchanged (ADR 0002)?

## What was built
Owner record (`Disposition {kind:"ticket"}`), Executor `handback` with a reason, Main limited to a notice and `stop` for an owned Trigger, release on stop and on a refused Resume, a session-scoped reverse index (`TicketThreadsDoc.pending`) with Recovery completing or releasing what a crash or a fault stranded, and failpoints with kill tests. Model: `verification/fanout/FanOut.tla` (25 checks); `verification/ticket-periods` re-synced and all its checks still match. Full gate at the last commit: 1329 tests, 1328 pass, 1 skip.

## Result (faux model, structure and bookkeeping only; `ab.md`)
| | Main turns | Main input cards | Executor deliveries |
|---|---|---|---|
| sequential, off / on | 11 / 3 | 3 / 1 | 3 / 3 |
| concurrent, off / on | 6 / 0 | 2 / 0 | 2 / 2 |

The switch moves the path, not the destination. Not measured: model quality, wall-clock, misrouting. A faux model cannot misroute, so the cost side of fan-out (a wrong or lost route) is exactly what these numbers cannot show.

## What the experiment found
Each was found by reading a failing case, not by passing tests.
1. Stop crashed with `ReadAfterWrite` for two stranded Triggers (F3c).
2. A Trigger handed to a Ticket that faults with no Report was lost for ever, because Durable retires the task-scoped ledger at the terminal seal (F3b; confirmed by a characterization test, then fixed with a session-scoped index).
3. A crash at the hand-over stranded the Trigger on a plain restart; F4 had said it was covered, and a second-family verifier showed it was not (F4b).
4. Three successive sites read an error thrown after `deliver`'s own commit as a refusal, releasing to Main while the ledger entry stayed: both places (F4c, F4d, and a third instance via a stale index key, F4e, open).

## Open
- **F4e** (queue.md): an answered Trigger can go back to Main after a later fault of a Resumed period. Needs two events.
- Switching `routing.fanout` off across a restart strands pending hand-overs (documented limit, `docs/roadmap.md`).
- Index growth on success (a key lives until seal).
- Multi-subscriber policy: more than one live Ticket falls back to Main.
- Real-model A/B has never run.
- Whether superagent's idle-Worker problem exists in Pivot.

## Reading
Fan-out cut Main turns a lot on a scripted scenario, and the mechanism's happy path is sound. The cost showed up as a family of bugs, not one: every release path has to prove the ledger entry is gone, and each time one site was fixed a sibling site had the same flaw. Five rounds of second-family verification each found a new instance, and the last one is still open. That is the evidence for or against merging, not the table above. A fix that closes the family, rather than a site, is a design change: make the release depend on one recorded fact (the Trigger's `delivered` record) instead of per-site checks, and prove it with the model before more code. Until then the switch should stay off by default, which it is.

## Verification debt before main
Second-family verification was deepseek-v4.1-flash (OpenAI OAuth had expired). A pass by a different strong family is still owed after F4e.
