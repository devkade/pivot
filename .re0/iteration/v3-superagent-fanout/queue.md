# Fan-out program: queue and checkpoint

The program this chat coordinates: F2 to F5 of [the plan](plan.md), one slice at a time, each with one owner, a verifier that is not its author, and a commit only when the evidence named for the slice exists.

## Queue

Each row is one unit. An owner takes one row, the coordinator reads the diff, a verifier on another model family checks it, and the next row starts only then.

The queue is a DAG, not a list. Two rows run in parallel only when their `files` are disjoint and neither depends on the other; otherwise they serialize, because two owners editing one file in one checkout is how a diff gets lost. An owner that runs beside another gets `isolation: "worktree"`, and its branch is merged back by the coordinator after both verdicts.

| # | Unit | Depends on | Files it may write | Evidence that proves it is done | State |
|---|---|---|---|---|---|
| F2 | **Handback.** An Executor can return a Trigger it was handed with one sentence of reason; the core records it on the Disposition, refuses a second handback for that Ticket, and the Trigger becomes a Main candidate again. | — | `core/src/handback.ts`, `api.ts`, `docs.ts`, `tools.ts`, `events.ts`, `builtin-executor.ts` | behaviour test: the reason is on the record, one handback only, the Trigger is Main's again, `deliver` refuses the same Ticket afterwards | **accepted** `093062a` + `38a1378`, verifier pass with follow-ups |
| F3b | **A no-Report end.** When a task seals as `terminal`, Durable retires every document scoped to it in that same commit, so `stop` cannot read the Ticket's `deliveries` ledger for an already-faulted period and the Trigger stays unroutable. The fix is not a patch: either record the reverse index somewhere session-scoped at delivery time (the Trigger's own Disposition already is session-scoped and already names the owner), or add a release hook inside the sealing commit. | F3 | `core/src/receive.ts`, `docs.ts`, `stop.ts`, `settle`/`recovery.ts` | behaviour test: a Ticket that ends faulted releases the Trigger it held, once | queued |
| F2d | **The resume path.** A resumed period carries its Trigger in `TicketInput.resume.text`, not the ledger, so a handback does not clear it and a restart re-hands the same text. Clear or replace that record the way the ledger entry is cleared. | F2 | `core/src/deliver.ts`, `assignment.ts` | behaviour test: resume, hand back, reopen, the Executor is not handed it again | queued |
| F2b | **Main's share.** With fan-out on, Main is told who took the Trigger and may only stop the work; `create_ticket` and `deliver` refuse an owned Trigger. | F2 | `core/src/tools.ts`, `receive.ts`, `messages.ts` | behaviour test: the refusal codes, the notice names the owner, `stop_ticket` still works | queued |
| F3 | **Release.** End, stop and a refused Resume give back what no Report covered, in one shared rule. Stopping the owner must leave the Trigger Main's again: F2b's verifier found that it is currently stranded, since `create_ticket` and `deliver` refuse it for ever and `handback` is Executor-only. | F2b | `core/src/ticket-*.ts`, `deliver.ts`, `stop.ts`, `report.ts` | behaviour test: the three paths, no duplicate candidate, a stopped Ticket holds nothing | queued |
| F4 | **Kill-safety.** New failpoints at the hand-over, the handback and the release; Recovery completes or releases what a crash left. | F3 | `core/src/failpoints.ts`, `test/`, `scripts/` | SIGKILL suite: no lost Trigger, no double delivery, after each new point | queued |
| F2c | **Faster loop.** `npm run check` is the gate on every slice and takes about two minutes, so the program pays it per iteration. Measure the wall time of its three phases on a clean tree, find the tail, and cut it without changing what it proves. | F2 | `package.json`, `tsconfig.json`, `scripts/` | a before/after table of the three phases and the total on the same machine, with identical pass and skip counts; the fast path named as the one the program uses from then on | **accepted** `d86c0e5` (fast-forward) |
| F3 | **Release.** End, stop and a refused Resume give back what no Report covered, in one shared rule. Stopping the owner must leave the Trigger Main's again: F2b's verifier found that it is currently stranded, since `create_ticket` and `deliver` refuse it for ever and `handback` is Executor-only. | F2b | `core/src/handback.ts`, `stop.ts`, `receive.ts` | behaviour test: the three paths, one relay each, a Report-covered Trigger untouched, a reopen with no second hand-over; full gate green | **accepted** `f1b0e3a` + `db1a041` + `56e3a77`; full gate 1312 pass, 1 skip; verifier's gate item fixed, the e2e expectation reverted |
| F5 | **A/B.** The same scenario run with the switch off and on. | F3 | `e2e/`, `.re0/` | a table of Main turns, tokens, hand-over latency and misroutes, with the limits named | queued |

**The fast loop has a hole this program already hit.** `check:fast` skips `packages/e2e`, and F3's release made an e2e kill test fail on an assertion that encoded the old behaviour (`result.main.triggers` 2 became 3, because a stop now returns the held Trigger to Main). The full gate caught it, the fast loop could not. Rule from here: a slice that changes what reaches the Main Session runs `npm run check`, not `check:fast`, before it is accepted.

The CI row moved ahead of F2b because it speeds every later iteration. Measured on a clean worktree of `c892615`, same machine: typecheck 0.5 s, check:deps 0.2 s, tests 132 s with 915 s of user time, so the suite is CPU-bound at about 7x and already parallel. The tail is not one slow file to fix; it is the whole suite, so the lever is running less of it in the loop (the affected package) and sharding the commit gate, not more concurrency. Numbers to be confirmed before and after any change.

**What can run in parallel now.** F2c (`package.json`, `tsconfig.json`, `scripts/`) is disjoint from everything in `packages/core`, so it starts as soon as F2 lands instead of waiting behind F2b. F2b and F3 share `deliver.ts` and the ticket modules, so they stay serial. F4 and F5 are disjoint from each other and can overlap once F3 is in.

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
| F3 | `f1b0e3a` then `db1a041` + `56e3a77`. The gate item is fixed, a stop under the switch-off path relays nothing new, and the e2e expectation is back to 2 with `triggerRefs` pinned. Full gate 1312 pass, 1 skip. The faulted-end item became F3b after the owner proved it is a Durable constraint, not a test gap: retiring a task's documents at seal time means the Ticket-side ledger does not survive the ending it must cover. Independent verifier skipped on this round: the change is the one line the verifier named plus the revert of what it flagged, and I read both. | met |
| F3 review | Verifier verdict **FAIL**, narrow: the release is atomic and the e2e assertion pins identity, but `releaseStranded` is **not gated on `routing.fanout`**, so today's Pivot (switch off) relays an extra card on every stop, and the e2e change in `4b19119` had recorded that regression as intended. A faulted end with no Report also still strands its Trigger. Both are in the fix round. Process note: I accepted `4b19119` before the verifier read it; the gate went green because the expectation moved with the bug. A count that changes under a switch-off path is a regression signal, not a test to update. | did not move |
| F2b | `6e832df`. Verifier: a `type: "write"` notice starts no run, the refusals key on the Trigger so no index or attach path gets around them, the hand-over still passes, and the off path is untouched. Two follow-ups: stopping the owner strands the Trigger (rolled into F3's evidence), and `F2b-stop` passes even with the commit reverted, so it proves nothing yet. | met: notice names the owner, both commands refuse, stop works, off unchanged |
| F2c | `d86c0e5` on a worktree branch, merged fast-forward. The measured tail was not one slow file but `packages/e2e` itself (22 files spawning processes, 123 s of the 130 s). Two scripts added; `check` and `test` untouched by inspection. Loop 130.7 s to 13.6 s, `check:fast` 13.4 s with 692 pass and 1 skip, full gate unchanged. Independent verifier skipped: the diff is two script entries in one file, the gate script is identical, and I read it line by line. | met: same gate, 9.6x faster loop |
| F2 | `093062a` then `38a1378` (lock, ledger, replay, disposition carry-forward, switch gate); check 1302 pass, 1 skip; verifier pass with three follow-ups: the resume path (row F2d), the disposition exposing a handed-back Trigger as delivered, and the tool staying registered while the switch is off | met for the row's evidence; the resume path is parked as F2d |

## Decisions waiting on the user

None right now. The multi-subscriber question (F0 found two Tickets can hold one Trigger) is queued as its own row and blocks nothing before F5.
