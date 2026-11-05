# Fan-out program: queue and checkpoint

The program this chat coordinates: F2 to F5 of [the plan](plan.md), one slice at a time, each with one owner, a verifier that is not its author, and a commit only when the evidence named for the slice exists.

## Queue

Each row is one unit. An owner takes one row, the coordinator reads the diff, a verifier on another model family checks it, and the next row starts only then.

| # | Unit | Evidence that proves it is done | State |
|---|---|---|---|
| F2 | **Handback.** An Executor can return a Trigger it was handed with one sentence of reason; the core records it on the Disposition, refuses a second handback for that Ticket, and the Trigger becomes a Main candidate again. | behaviour test: the reason is on the record, one handback only, the Trigger is Main's again, `deliver` refuses the same Ticket afterwards | next |
| F2b | **Main's share.** With fan-out on, Main is told who took the Trigger and may only stop the work; `create_ticket` and `deliver` refuse an owned Trigger. | behaviour test: the refusal codes, the notice names the owner, `stop_ticket` still works | queued |
| F3 | **Release.** End, stop and a refused Resume give back what no Report covered, in one shared rule. | behaviour test: the three paths, no duplicate candidate, a stopped Ticket holds nothing | queued |
| F4 | **Kill-safety.** New failpoints at the hand-over, the handback and the release; Recovery completes or releases what a crash left. | SIGKILL suite: no lost Trigger, no double delivery, after each new point | queued |
| F2c | **Faster loop.** `npm run check` is the gate on every slice and takes about two minutes, so the program pays it per iteration. Measure the wall time of its three phases on a clean tree, find the tail, and cut it without changing what it proves. | a before/after table of the three phases and the total on the same machine, with identical pass and skip counts; the fast path named as the one the program uses from then on | queued |
| F5 | **A/B.** The same scenario run with the switch off and on. | a table of Main turns, tokens, hand-over latency and misroutes, with the limits named | queued |

The CI row moved ahead of F2b because it speeds every later iteration. Levers to measure before choosing, not to assume: `tsc` incremental versus full, `node --test` concurrency and the slowest files, and whether the two-minute total is one tail or a flat distribution.

Two rows the plan named but this queue reorders or folds, with the reason:

- F0 is done (model, 25 checks). F1 is done (switch, hand-over, crash-point replay, 3 commits).
- "Hand back once" needs no guard of its own: `deliver` records what it handed to which Ticket, so a second hand-back cannot reach the same Ticket. F2 proves that instead of adding a guard (see `verification/fanout/README.md`).
- Multi-subscriber fan-out stays out of F2. F0 showed two Tickets can both hold one Trigger; deciding that needs its own row, and today more than one live subscriber falls back to Main.

## Checkpoint

One row per iteration: what changed, and whether the program's predicate moved.

| # | What changed | Predicate |
|---|---|---|
| F0 | `verification/fanout` model, 25 checks, both switch settings | met: safety holds both ways, every guard load-bearing except handback-once, stall is the gap |
| F1 | `ecf71e7` switch and hand-over, `e5be639` settings wiring, `818ea35` crash-point replay; `npm run check` 1296 pass, 1 skip | met: fan-out delivers with no Main turn, disposition `ticket`, duplicate once, stopped falls back, jammed hand-over completes |
| F2 | in flight | pending |

## Decisions waiting on the user

None right now. The multi-subscriber question (F0 found two Tickets can hold one Trigger) is queued as its own row and blocks nothing before F5.
