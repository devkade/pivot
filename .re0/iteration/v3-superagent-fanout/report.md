# Fan-out experiment: report

Branch `experiment/superagent-fanout`, local, not pushed. Tracking issue: devkade/pivot#2.

## Question
Can Pivot send a follow-up in a subscribed Thread straight to the owning Ticket's Executor, with no Main Session turn, behind `routing.fanout` (default off) and with the off path byte-for-byte unchanged (ADR 0002)?

## What was built
Owner record (`Disposition {kind:"ticket"}`), Executor `handback` with a reason, Main limited to a notice and `stop` for an owned Trigger, release on stop and on a refused Resume, a session-scoped reverse index (`TicketThreadsDoc.pending`) with Recovery completing or releasing what a crash or a fault stranded, and failpoints with kill tests. Model: `verification/fanout/FanOut.tla` (25 checks); `verification/ticket-periods` re-synced and all its checks still match. Full gate at the last commit: 1334 tests, 1333 pass, 1 skip.

## Result (faux model, structure and bookkeeping only; `ab.md`)
| | Main turns | Main input cards | Executor deliveries |
|---|---|---|---|
| sequential, off / on | 11 / 3 | 3 / 1 | 3 / 3 |
| concurrent, off / on | 6 / 0 | 2 / 0 | 2 / 2 |

The switch moves the path, not the destination. Not measured: model quality, wall-clock, misrouting. A faux model cannot misroute, so the cost side of fan-out (a wrong or lost route) is exactly what these numbers cannot show.

## What the experiment found
Each was found by reading a failing case or a second-family verifier, not by a passing test.
1. Stop crashed with `ReadAfterWrite` for two stranded Triggers (F3c).
2. A Trigger handed to a Ticket that faults with no Report was lost for ever, because Durable retires the task-scoped ledger at the terminal seal, fault included (F3b).
3. A crash at the hand-over stranded the Trigger on a plain restart; F4 had said it was covered (F4b).
4. A failure after `deliver`'s own commit was read as a refusal at two sites (F4c, F4d).
5. Seven rounds of one class in total: a Trigger ends in Main AND a Ticket, or nowhere, because the release was decided at several sites from different records (F3b, F4b, F4c, F4d, F4e, F4f, F4g). The fix that held was a rule, not a site: one write-once fact on the Trigger's own record (`TriggerDoc.reported`, written in the Report's own commit) decides every release, proven in `verification/fanout/FanOutRelease.tla` (63 checks, including checks that must fail) before the code. A final sonnet verifier (same model family as the owners, so weaker evidence) found no new class.
6. The model is only as complete as its action list: two actions (retry switch, a faulted seal after a Report) came from verifiers reading code, not from the model.

## Known cost of the rule
A Report ends custody of every Trigger the period was handed, not only those the Executor read (README assumption 1, tests `F4g-unconsumed`/`F4g-consumed`). A message delivered to a period whose Executor had not read it yet is treated as answered. This is documented, not closed.

## Open
- Switching `routing.fanout` off across a restart strands pending hand-overs (documented limit, `docs/roadmap.md`).
- Index growth on success (a key lives until seal).
- Multi-subscriber policy: more than one live Ticket falls back to Main.
- Real-model A/B has never run; only the happy path ran live (`verify-pivot/features/fanout.md`): handback, stop or fault with a Trigger held, a crash at the hand-over and several Tickets in a Thread have not run against a real Discord.
- One full-suite failure was seen once and not identified (a rerun passed).

## Reading
Fan-out cut Main turns a lot on a scripted scenario, and the mechanism's happy path is sound. The cost showed up as a family of bugs, not one: every release path has to prove the ledger entry is gone, and each time one site was fixed a sibling site had the same flaw. Seven rounds each found a new instance; the eighth, a different family from the first six, found none. That is the evidence for or against merging, not the table above. A fix that closes the family, rather than a site, is a design change: make the release depend on one recorded fact (the Trigger's `delivered` record) instead of per-site checks, and prove it with the model before more code. The switch stays off by default, and the evidence for merging is the happy path live, the model, and the cost above, not the A/B table alone.

## Verification debt before main
Second-family verification was deepseek-v4.1-flash (OpenAI OAuth had expired). The last round was the owners' own family (sonnet); a pass by a different strong family is still owed before main.

## Decision (operator): keep `routing.fanout` off by default

Final evidence, after the real-model and live runs:

- Gain: Main turns 11 to 3 and 6 to 0 on the scripted A/B; Main tokens 320k to 155k with a real model (`ab-real.md`). A follow-up for the running Ticket reached its Executor live with no Main post (`verify-pivot/features/fanout.md`).
- Correctness: one rule (`TriggerDoc.reported`, written in the Report's own commit) decides every release, proven in `verification/fanout/FanOutRelease.tla` (63 checks) and implemented; seven rounds of second-family verification each found a new instance of the class before it held. The last round was the owners' own family.
- Routing cost, measured with a real model (`ab-real.md`, `ab-real-wording.md`): the Executor handed back 6/6 unrelated requests; it absorbed 6/6 thanks and status questions and 6/6 cancels. One added sentence in the Executor instructions, shipped gated on the switch (`754bb7d`), fixes thanks and status (6/6 on the product instructions) and not cancel (1/6). Reading four cancel runs: the Executor mostly ends the Ticket itself with `report dropped` and tells the person; a `dropped` Ticket can be reopened, a stopped one cannot.
- Latency cost, live: a stop posted during a 150 s shell turn waited 92 s, because Main never sees a fanned-out message and the Executor reads it only when its turn ends. No wording change fixes this.

Not done: a structural answer for cancel (Main sees a cancel intent before fan-out, or `report dropped` treated as a stop), a real-model Executor with shell and file tools, a different model family, a live fault with a Trigger held, more than one live Ticket per Thread.

The switch ships off. Nothing on the off path changed (ADR 0002 pinned by tests, including the Executor instruction text). Whoever turns it on accepts the cancel latency and the non-permanent cancel above. The branch stays unmerged: a pass by a different strong verifier family and the structural cancel answer come first.
