---
name: verify-ticket-periods
description: "Check a change to Pivot's Ticket period lifecycle (stop, report, deliver/Resume, the start and settle phases, crash Recovery) against a TLA+ model before you finish it. Use when you edit packages/core/src/ticket-task.ts, report.ts, deliver.ts, stop.ts, recovery.ts, assignment.ts, executor-sessions.ts, ticket-lookup.ts or the lock in runtime.ts, or when asked whether a stopped Ticket can come back, whether a Ticket can get stuck open, or whether stop is race-free."
---

# Verify the Ticket period lifecycle

The model is `verification/ticket-periods/TicketPeriods.tla`. It checks every order of stop, Report, deliver (live and Resume), start phase, settle phase and process crash + Recovery for one Ticket, up to the bounds below. Tests in `packages/core/test` check the orders someone wrote down; this checks all of them in the model.

## What is promised, and the harm if it breaks

| Name | Plain promise | Harm if broken |
|---|---|---|
| `StoppedNeverResumes` | The period that was stopped is the newest one, and no period follows a stopped one. | A person said stop and a later message revives the Ticket. |
| `NoExecutorCallAfterStopIntent` | After the stop's intent commit, nothing calls `executor.start` or `executor.deliver` for that period. | The agent keeps working after "stop". |
| `NoRelayAfterStop` | No Report reaches the Main Session, and no result is recorded, for a period whose stop was decided. | A "done" message is posted for work a person stopped. |
| `StopLeavesQuiet` | When `stop` returns, the period is Stopped, its lane is sealed and the Executor is stopped. | `stopped` is reported while the run is still alive. |
| `StopSealsLane` | From the intent commit on, the lane is sealed (a nudge cannot reach the run). | A late message still reaches a run that was told to stop. |
| `ResultRelayedOnce` | A period's result is relayed at most once. | The same RESULT is posted twice. |
| `OnePeriodOpen` | Every period before the newest ended as Completed or Dropped. | Two live runs for one Ticket. |
| `EndedLaneSealed` | A newest period that ended has its lane sealed. | A finished Ticket's run can still be fed work. |
| `DecidedPeriodCanEnd` | A period whose result is recorded can end (its settle key holds a value, or the delivery is still to run). | The Ticket reads Completed but its task never ends; every follow-up answers "still settling". (Finding F1, fixed; see below.) |
| `NoLateResult` | A period's ending result is recorded only after its start phase committed the sleep it will wake on. | A Resume period is answered with the previous Assignment's text, and the Executor never starts. (Finding F1's shape; see below.) |

## Run it

```bash
verification/ticket-periods/run.sh        # 25 TLC runs: minutes, not seconds (6 m 48 s at load 21 on 2026-11-16);
                                          # needs a Java runtime (brew install openjdk@21; if `java` is not on PATH,
                                          # PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH)
verification/ticket-periods/sync-check.sh # does the model still describe the code?
```

`run.sh` downloads `tla2tools.jar` 1.7.4 once into `~/.cache/pivot-verification/` and checks its SHA-256. It runs 25 checks (14 named ones and 11 probes), each against an expected result, and exits 0 only when every one matches:

- `safety-current-code`: every invariant above holds on the code as it is.
- `no-start-recheck`: with the re-check that sits with no await before `executor.start` removed, `NoExecutorCallAfterStopIntent` fails. That is finding F2, and this is its regression proof.
- `f1-guard-removed`: with the F1 guard of `report.ts` removed, `NoLateResult` **fails**; `f1-needs-late-reports` shows it passes again when no late Report can happen.
- `no-*` checks: one guard of the code removed at a time; the property it protects must fail, and `no-start-assign-check` removes both start checks at once. This is what shows the checks can fail.
- `reach-Probe*`: each situation the invariants must have seen (a stop of a Resume period, a crash right after the stop intent, a timed-out stop followed by a deliver, and so on) must be reachable. If a probe passes, the safety result says nothing about that situation.

`run.sh trace NAME` prints the full TLC output of one check, for example `trace f1-current-code`.

Read every TLC result, including a counterexample, with the pstack `/statechart` skill. It tells the shortest path to a violation in plain words, and when a check passes it draws how the Ticket moves between states. Do not hand-read the raw state dump.

## Companion lifecycle models

Run [`verification/ticket-lifecycle/run.sh`](../../../verification/ticket-lifecycle/run.sh) manually. It uses the same pinned TLC and Java setup as the period runner. It is not part of `pnpm check`.

- `PivotTickets.tla` models up to two Tickets sharing one available Executor with `maxSessions = 1`. Recovery overlaps resumed Durable phases, Main, and the Executor. Liveness assumes weak fairness for internal steps and none for the `RESUME_WAIT_MS` and `STOP_WAIT_MS` timers. The model omits non-ending Reports, retries, task faults (including a failed thread opening), foreign aborts, Recovery stop timeouts, compaction, jobs, and Watchdogs. It allows one live delivery entry per period and treats the Recovery scan and extension stop with lane abort as atomic. The suite does not check liveness for two Tickets and crashes together.
- `RouterOutbox.tla` models one Thread with Main's reply, a held opening line, Discord nonce and history dedupe, one `/api/deliver` hand-over, and the console resending it with the same ID. It allows three send attempts and two crashes, and omits backoff timing and planned threads whose opening is still pending or failed.

The runner compares each check with its expected result. V1–V7, L2 and L3 pass against the fixed code, and probes show each fixed path is reachable. L1 and L3b (the final history read throws, so a landed reply still ends failed) are open findings and are expected to fail until the code closes them. V7 is checked through `DecidedEnds`, and V6 is a temporal property that holds only when the person resends. When the code changes, update the model and flip the affected expectation. Run [`verification/ticket-lifecycle/sync-check.sh`](../../../verification/ticket-lifecycle/sync-check.sh) to flag changes to modeled source files for review.

## Finding F2 (fixed, `1bc5aee`): a stop landed between the start check and the start call

Introduced by `314afe4` (structure 07), which put P7's session limit (`refuseOverLimit`) between `startAssignment`'s `isStopping` check and `executor.extension.start` (`assignment.ts`). Its comment said the two "stay one step apart"; they did not: `refuseOverLimit` awaits `overLimit`, which for an Executor with a finite `maxSessions` runs a whole `harness.commit` scan of every Ticket, and the start path takes no `rt.lock`. Sequence, in the code's words (the model's `safety-current-code` counterexample of that day, 6 states; today `./run.sh trace no-start-recheck`):

1. A Ticket is created and its start phase commits (lane, checkpoint `settle`, the sleep on the settle signal).
2. `startAssignment` reads `isStopping`: false.
3. While `refuseOverLimit` awaits its scan, a person's stop takes `rt.lock` and commits its intent (`stopping`, lane sealed).
4. `executor.extension.start` is called for the Ticket the person stopped.

Harm: the Executor is told to start work on a stopped Ticket; in the worse order the model reached (9 states, `SafetyFilter` free) the late start came after the extension's `stop` and the task abort, so `stop` answered `stopped` with the Executor running.

Replay on the real code, now a committed test: `packages/core/test/start-stop-gap.test.ts` holds the Ticket at `ticket.after-start-commit` and a concurrent `stop` at `stop.before-commit`, releases the Ticket, then the stop after k microtask turns (k = 0..40), with `maxSessions: 5` and without a limit. Before the fix, k = 1..28 gave `stop intent committed -> executor.start -> executor.stop` with the stop answering `stopped`; with no limit it never did (the window is two microtask turns, and the built-in Executor's default is `Infinity`, which is why production never showed it).

Fix: `startAssignment` re-reads `isStopping` after `refuseOverLimit`'s awaits, where nothing awaits between that read and `executor.start` (the retry path's own start, `startRetry`, was removed when a failed Report began to end the period; a retry now starts a period, which runs `startAssignment`). The model's `StartCall` carries that re-check as part of its own step (`StartRechecksStop`), which is what keeps the property true; `sync-check.sh` pins the re-check.

## Finding F1 (fixed): a late Report left a Resume period open for ever

Sequence, in the code's words (`./run.sh trace f1-guard-removed`, 10 states):

1. A Ticket completes. Period 1 ends Completed.
2. A person writes in its Thread. `deliver` creates period 2; its Ticket task has not run its `start` phase yet.
3. A Report ready/dropped for the Ticket arrives (`core.report` takes only a `ticketId`). `report.ts` used to refuse only a task that already ended, so it recorded `state.result` on period 2. `checkpointOf` is undefined in phase `start`, so there was no wait to wake.
4. Period 2's `start` phase commits and decides whether to start the Executor from that same recorded result (`assignment.ts` `startBlocked`), so the Executor is never started for work the Ticket already decided.

Before the latch became a signal, the period stayed open for ever (`DecidedPeriodCanEnd` caught it). With the signal the shape is still refused, and the harm it protects against is now the other half: a period that reached its sleep with a stale result would wake at once and seal the person's follow-up as the previous Assignment's text, so `NoLateResult` is the property that watch the guard.

Fix: `report.ts` ignores a Report (`stage: "open"`) while the period's checkpoint is not `settle`, i.e. before its start phase committed. Regression test: `packages/core/test/report-before-start.test.ts` (RB1). The model needs `LateReports=TRUE` to reach it: it assumes an extension can call `core.report` outside a started Assignment, which today only a non-durable Executor can.

## What the model covers

Each model action is one `harness.commit` or one non-commit step. Code as of the sync commit:

| Model action | Code |
|---|---|
| `Create` | `create-ticket.ts` `createTicketIn` |
| `PhStart` | `ticket-task.ts` `phases.start`, the one `rt.commit` (refuse when `stopping`; else lane creation or unseal, `assignments`, checkpoint `settle`, and the sleep on the settle signal) |
| `StartCheck`, `StartCall` | `ticket-task.ts` after that commit: `startAssignment` (`assignment.ts`): the `isStopping` commit, then (after `refuseOverLimit`'s awaits) the second `isStopping` commit and `executor.start` as one step, then `runtime.started.add`. Takes no `rt.lock`. An overflowing retry (#341) makes a third such commit between the two, after its compaction gate: the model does not carry it, because the model has no retry action, and it cannot admit a start after a stop intent — the call's own re-check, with no await before `executor.start`, is still the last one |
| `StartRefuse` | `assignment.ts` `refuseOverLimit`: a `failed` Report instead of a start when the Executor already runs `maxSessions` other Tickets (`executor-sessions.ts` `overLimit`) |
| `ReportCommit`, `SignalSettle` | `report.ts` `report`: the commit, then `harness.signal(TicketSettled, settleKeyOf(task))` |
| `Settle` | `ticket-task.ts` `phases.settle` |
| `DeliverResume`, `DeliverLive`, `DriveCheck`, `DriveCall`, `DeliverRelease` | `deliver.ts` `deliver`, `driveDeliveries`, under `rt.lock` |
| `StopIntent`, `StopExtension`, `StopTaskLands`, `StopTimesOut`, `AbortLandsLate`, `StopConverge` | `stop.ts` `stop`, `carryOutStop`, `abortAndWait` (incl. the `STOP_WAIT_MS` timeout), `converge` |
| `Crash`, `Recover` | process death; `recovery.ts` `recoverAssignments` (stopping first, then `harness.signal(TicketSettled)` for a recorded result) |

The model flags (`Constant=TRUE` in `base.cfg`) are guards that exist in the code; `sync-check.sh` pins each to its source line.

## Bounds and assumptions (a pass covers exactly this)

- One Ticket, at most 3 periods, at most 2 crashes, at most 2 stop intents, one delivery entry per period, Reports of state `ready` or `dropped` only.
- `rt.lock(ticketId)` is a mutex held by stop, deliver and the drive; `StartCheck`, `StartCall` and `StartRefuse` do not take it. The first `isStopping` and the call are two steps (F2's shape); the re-check and the call are one.
- The overflow-retry compaction gate (#341) sits in `startAssignment` between those two, and the model has no retry action: a start it lets through is a start the model's `StartCheck`/`StartCall` already describe, and one it stops ends the period with a `failed` Report, which is `StartRefuse`'s terminal state. Its third stop check keeps the call's re-check the last one, so `NoExecutorCallAfterStopIntent` is unaffected; its `compactNow` takes Durable's own compaction lock (`compaction:request`), never `rt.lock(ticketId)`.
- `OverLimit` is an unconstrained flag: the model holds one Ticket, and `overLimit` counts *other* open Tickets of the same Executor, so the situation is external to the model. The refusal's `failed` Report ends the period (`ticket-task.ts` settle seals it as the failed end), which the model carries as a fourth terminal state.
- A period cannot end while its start continuation is pending (`Settle` needs `~cont[p] /\ ~chk[p]`): the Ticket task is sequential, so its settle phase runs after the start phase returned. Without that, a stale continuation of an earlier period could start the Executor during a later period's stop and read as a false `StopLeavesQuiet` violation (found while modelling F2).
- The settle wait is Durable's own sleep on a signal key (`settle-signal.ts`): `signalled[p]` says whether the key holds a value. A key that already woke a wait cannot be listed again, and each period is a task of its own, so one key per period (`settle:<task id>`) is enough; the model needs no wait status beyond that.
- `Recover` is one atomic step, run before any API call. In the code it is several steps under the lock, and it runs after `harness.resume()`, so Durable phases can overlap it.
- The Executor extension is a black box with two observable facts: `execRunning` and "was called after the stop intent". Its internal ordering (`start` still in flight when `stop` arrives) is not modelled. `StartCheck` (assignment.ts) and `Recover` (recovery.ts) can also skip the call outright when `rt.executors.of(input)` resolves to nothing (a Ticket's configured executor id is not available in this process). The model still forces `execRunning' = TRUE` on those branches. Checked against the nine properties below: none requires `execRunning` to ever become `TRUE`, and the skip does not unlock any new path to a committed result, a relay or a lane change, so this is a liveness gap (a period can wait forever for its executor) accepted uncovered rather than modelled as a safety one.
- Not covered: `retry.ts` (a retry of a failed or faulted period creates a new period, as `deliver`'s Resume does on a completed one; the model has no retry action), faulted periods (a Ticket task that throws), Source/receive/outbox/compaction, the Main Session, multiple Tickets, a foreign abort (`probe.abortTicket`, which ends a Ticket as Stopped without a stop), more than one process.
- Safety only; nothing here proves that a Ticket eventually finishes.

## When you change covered code

1. `verification/ticket-periods/sync-check.sh`. A `MISSING` line means a guard was removed or reworded; a `CHANGED` file means the model may be stale.
2. For a removed guard: set its constant to `FALSE` in a temp copy of `base.cfg` (or run `./run.sh` and read the matching `no-*` check) and see which property fails. That is the harm your change causes. If the removal is intended, the promise changed: say so to the user before editing the model.
3. For other edits: find the action in the table above, and change `TicketPeriods.tla` so each step still matches one commit or one non-commit step of the code. Add an `anchor` line to `sync-check.sh` for every new guard, and a `no-*` check in `run.sh` that removes it.
4. Run `run.sh`. A failing `safety-current-code` is either a real bug in your change or a modelling error: replay the counterexample on the real code with a failpoint test (see `packages/core/test/stop-kit.ts` `holdAt`) before you decide. Never weaken a property to turn a check green.
5. Only after `run.sh` and `sync-check.sh` pass with the model describing the new code, set the sync commit below to that commit. A rebase merge rewrites every SHA on the branch, so the recorded commit can stop being on `dev`; `sync-check.sh` then finds the commit carrying the same patch and says `REWRITTEN`, and the line needs no edit — only set it by hand when the check says `UNRESOLVED`. Run `/maintain-formal-verification-skill` for drift that built up across commits made without this skill.

## Sync record

Sync commit: `35f0c23e` (2026-12-07; the overflow-retry compaction gate of #341, on `162e9ddc`). A retry whose last run
ended on a context overflow now compacts the Executor conversation it reuses before the start phase hands the Assignment
over: one more step in the covered `assignment.ts`, and no modelled step moves. `startAssignment` makes that step
retry-only (`input.retry?.compact`); when the compaction produced a summary the Assignment starts, and any other end
reports `failed`, which ends the period as `StartRefuse`'s terminal state does. The model has no retry action — the retry
that reaches the gate is a new period created by `retry.ts`, which the bounds exclude — so the gate cannot affect any
property. Between the gate and `executor.start` sits one more `startBlocked` commit, so the call's own re-check is still
the last read before the call and `NoExecutorCallAfterStopIntent`, `StopLeavesQuiet` and `StopSealsLane` keep their
shapes; the compaction takes Durable's own `compaction:request` lock and never `rt.lock(ticketId)`, so the lock
assumption is unmoved. `run.sh` passes all 25 checks unchanged, and `sync-check.sh`'s `StartAssignChecksStop` anchor now
counts three reads (pre-check, gate, re-check). Earlier sync: `162e9ddc` (every Ticket read walks `TicketIndexDoc`
instead of scanning tasks). A document family cannot be scanned, so the aggregate reads used to walk every `pivot.ticket`
task; they now read one list of Ticket ids, written in the same commit as each record. That touched covered files and
moved no modelled step either: the generation is still one `pivot.ticket` task, its start, settle and stop steps are the
same. `candidatesIn` resolves only the Tickets a Trigger named, `periodsIn` walks back through each generation's `prev`,
and `recoverAssignments` keeps its start branch because a period already committed to `sleeping` has nothing for
Durable's resume to re-run. Earlier syncs: `5962b791` put the Assignment count in the record alone, `8560e32f` resolved a
Ticket through it, and `e17bab3b` moved the period onto a Durable signal.

The model's actions and promises, before and after, so a reviewer can check the correspondence without reading both
files. Compare the two revisions with
`git diff a1d071e1 e17bab3b -- verification/ticket-periods/TicketPeriods.tla`.

**The state mapping.** This is not a rename-only diff, and the mapping is not "every old state to one new value". Two
variables changed meaning, and they are independent:

| Old | New | Meaning |
|---|---|---|
| `latch[p] = "none"` | `signalled[p] = FALSE` | No wait was created: the start phase has not committed it. |
| `latch[p] = "live"` | `signalled[p] = FALSE` | The period waits on its settle key. Nothing released it. |
| `latch[p] = "aborted"` | `signalled[p] = TRUE` | The wait was released: an ending Report delivered the key, or Recovery re-delivered it. A stop also used to write `"aborted"`; the new model leaves `signalled` alone there, because a stopped period is read from `pst`, never from the wait. |
| `abortPending[p]` | `settlePending[p]` | Same meaning, renamed: a result is committed and its delivery has not run yet. |

`"none"` and `"live"` are both `FALSE` because the only question the model asks of the wait is "can this period end yet",
and in both states it cannot. `PhStart` is the only action that ever *assigned* `"live"` — a stop, `AbortLandsLate` and
Recovery's stopping branch only rewrite `"live"` to `"aborted"` — and the new `PhStart` writes nothing: the sleep it
returns is the same wait, now part of the checkpoint it already commits.

`signalled` and `settlePending` are **not** one fact, and `DecidedPeriodCanEnd` reads their disjunction. An ending Report
sets the result and `settlePending` in one commit, leaving `signalled` alone (`ReportCommit`:
`settlePending' = ~signalled[p]`, `UNCHANGED ... signalled ...`). The delivery that follows sets `signalled` and clears
`settlePending` (`SignalSettle`: both, in one step). A period whose result is recorded can end because either its key was
delivered or the delivery is still to run.

**Actions whose guards or transitions changed**, beyond the mapping above:

| Definition | What changed | Why the promise holds |
|---|---|---|
| `AbortLatch` → `SignalSettle` | The step that releases the wait: `abortTask` of the latch child became a delivery of the settle key, adding `signalled[p] = TRUE` and `settlePending[p] = FALSE` under the guard `settlePending[p]`. `Next` names it in place of `AbortLatch`. | An ending `ReportCommit` still sets the result and `settlePending` before it, so the wake always finds a result to seal. |
| `PhStart` | Dropped `latch[p] = "live"`; the sleep on the settle key is part of the checkpoint it commits. | Nothing reads the wait's state to decide an outcome, so removing the second record removes a step, not a promise. |
| `ReportCommit` | `settlePending[p] = ~signalled[p]` replaces the `latch[p] # "none"` comparison, and it records `lateResult` when an ending Report lands while `pst = "start"`. | `settlePending` keeps its meaning (a delivery is outstanding), so `DecidedPeriodCanEnd` reads the same fact; `lateResult` only feeds `NoLateResult`, the property added for F1. |
| `StartRefuse` | Same `settlePending` expression change as `ReportCommit` (a refused start ends the period with a `failed` Report). | Same fact, new encoding. |
| `Settle` | Its guard reads `signalled[p]` instead of `latch[p] = "aborted"`. It never wrote the latch: the old definition listed it in `UNCHANGED`, and the new one lists `signalled` there. | `TRUE` is exactly the old `"aborted"`, so the same periods can end. |
| `StopTaskLands`, `AbortLandsLate`, `Recover` (stopping branch) | Drop the `"live" → "aborted"` write; the latch is gone, so a stop marks nothing on the wait. | A stopped period is `pst = "stopped"`, which `StoppedNeverResumes` reads; the wait's state is not consulted. |
| `Recover` (settle branch) | Delivers the settle key under the `RecoverySignalsSettle` guard instead of marking the latch aborted. | Same guard, same effect on the wait, so `DecidedPeriodCanEnd` is preserved. |
| `Init`, `vars`, `Next`, `TypeOK` | Enumerate the renamed variable and the new `lateResult`; `Next` names `SignalSettle`. | Structural. `Open` is **not** among them: `Open == {"start", "settle"}` is identical in both revisions. |
| `NoLateResult` (new) | F1's harm, restated. | With a latch a stale result left the period open for ever; with the signal it wakes at once and seals the person's follow-up with the previous Assignment's text. The guard (`ReportNeedsStartCommit`) and `f1-guard-removed` are unchanged; only the property they protect changed. |
| `ProbeRecoveryAbortsLatch` → `ProbeRecoverySignalsSettle` | The reachability probe reads the new guard. | Same situation, new expression. |

Definitions that changed **only** by the new `lateResult` in their `UNCHANGED` tuple, with no change to a guard or a
transition: `Create`, `DeliverLive`, `DeliverRelease`, `DeliverResume`, `DriveCall`, `DriveCheck`, `StartCall`, `StartCheck`,
`StopConverge`, `StopExtension`, `StopIntent`, `StopTimesOut`.

**Properties.** Eight are unchanged once the mapping above is applied: `StoppedNeverResumes`,
`NoExecutorCallAfterStopIntent`, `NoRelayAfterStop`, `StopLeavesQuiet`, `StopSealsLane`, `ResultRelayedOnce`, `OnePeriodOpen`,
`EndedLaneSealed`. Two changed:

| Property | Change | Why it still means what it did |
|---|---|---|
| `DecidedPeriodCanEnd` | `latch[p] = "aborted" \/ abortPending[p]` became `signalled[p] \/ settlePending[p]`. | A literal read of the mapping: `"aborted"` was exactly "the wait was released", which is `TRUE`. The property still says a decided period's wait can always be released, by delivery or by the delivery still to run. |
| `TypeOK` | Adds `signalled[p] \in BOOLEAN`, `settlePending[p] \in BOOLEAN` and `lateResult \in BOOLEAN`. | The type of the renamed and added variables. |

`migrate-latch.ts` (new) is not a modelled action: it runs once per open, directly against Storage before `Harness.open`,
and only rewrites a store the model can no longer start from — a live `pivot.latch` record becomes terminal `aborted`, a
period parked on one with no result becomes the sleep `PhStart` commits, and one whose result is already recorded is left
`waiting` so Durable's own join runs `Settle`. Both branches are covered by `recovery/recovery-latch.test.ts`; no
invariant reads the upgrade itself.

Earlier sync: `35a39d7d` (2026-12-06; the commit that ends a Ticket's period on a `failed` Report and starts a retry as a new period, with `run.sh` and `sync-check.sh` both green on it). The model moved with that change: `RetryStart` and `ProbeRetryStart` are gone, because `startRetry` and the in-period retry are deleted, and the `no-retry-stop-check` check went with them (`StartAssignChecksStop` alone is now redundant with the re-check; `no-start-assign-check` removes both); the `assignment.ts` anchor counts two `startBlocked` re-reads, and the re-check comment moved onto `startAssignment`'s. `failed` was already a terminal state of the model (`StartRefuse`, `Settle`, `DeliverResume`). The model asks no more of the retry path than of `deliver`'s Resume: a new period runs `startAssignment` like any other. `deliverJobEnd` (`deliver.ts`) records a job's end in the open period's ledger and drives it with `driveDeliveries` under `rt.lock`, as `deliver` does for a person's message, so `DeliverLive`, `DriveCheck` and `DriveCall` already describe it; it no longer calls the extension's `deliver` on its own. What this pass did NOT do: read the 51 commits that touched a covered file between `b0c3477` and the base of this change (`sync-check.sh` listed nine files as `CHANGED` before this change touched any of them), one by one. Their anchors all pass and every property holds, which is what the model can say; the read is still owed (`/maintain-formal-verification-skill`).

Earlier sync: `b0c3477` (2026-11-16; the newest commit before that pass, with `run.sh` and `sync-check.sh` both green on it). No covered file and no period step moved from `1bc5aee` to `df18df5`: `git diff 1bc5aee..df18df5 -- <the covered files>` is empty, and the ten commits in between sit elsewhere — the console page and its Extensions panel (`4127612`, `cfbec3d`, `d0b3d0d`, `5f66b6a`, `11ae6ca`: `packages/host` and the page's static files), `docs/architecture/overview.md` and `.scratch` (`d8c88e1`, `4159480`), the old reasoning notes (`df18df5`), a devDependency on the deleted `@pivot/tool-bash` (`ba838b8`, `package.json`). `b0c3477` merges the two branches that do reach the person's path: `47a5a4e` (a run's final text is the answer in every addressed thread, and `create_ticket` no longer counts as one) changes `main-answer.ts` and `prompts/main.md`, neither a model action; `264f83d` (the messenger splits an answer too long for Discord, and a Receipt out of attempts ends `failed` instead of pending for ever) is the one covered-file hunk since `1bc5aee`, and it is `recovery.ts` `sweepOutbox` only (`stuck` becomes `failed`, `endFailedReceipt` in place of a bare count). `recoverAssignments`, the model's `Recover`, is byte for byte unchanged, and the outbox and compaction are outside the bounds by name: that is the reading `sync-check.sh`'s `CHANGED packages/core/src/recovery.ts` asked for. Every other period file — `deliver.ts`, `report.ts`, `stop.ts`, `ticket-task.ts`, `assignment.ts`, `ticket-lookup.ts`, `runtime.ts`, `executor-sessions.ts` — is as at `1bc5aee`.

Branches not on main, read but not modelled (re-read each when it merges; `sync-check.sh` will name its files): `feat/executor-note`, merged as `935227a` and so no longer off main: the note is an optional field of `progress` (`progress.ts`; the separate `note.ts` of `720b267` is gone), and `report.ts` carries `note` on a `progress` Report — no result, no period end, no new lock, so the bounds' "Reports of `ready` or `dropped` only" already exclude it and no probe is needed; `feat/person-language`, merged as `74b0e72` (its `language` setting was dropped before), gives `create-ticket.ts` an optional `slug` argument worked out once at creation and `messages.ts` a grapheme-safe title cut, while `Create` stays one commit and `runtime.ts` is not touched; `docs/routing-cases` (`bb108ca`) is docs only; the progress heartbeat's branch (`feat/progress-heartbeat`) and `health/717afe-cleanup` were already on main before `1bc5aee`.

Earlier sync: `1bc5aee` (finding F2's fix, 2026-11-13). F2 was found in the same pass: `95ca613` made the model see the two-step start and fail, `1bc5aee` re-checked the flag with no await before `executor.start`, and this change rewrites `StartAssign` into `StartCheck` / `StartCall` / `StartRefuse` / `RetryStart`, adds `failed` as a terminal state and three probes (`ProbeLimitedStartRefused`, `ProbeRetryStart`, `ProbeStopBetweenStartCheckAndCall`), and sets the re-check's expectations to `pass`. Earlier in this pass: `e6258d1` (maintain-formal-verification-skill, 2026-11-13). The code since `e7d78c7` read commit by commit (`a07b070` to `6b87abd`): `314afe4` split `StartAssign` into `StartCheck` and `StartCall` (finding F2); `assignment.ts`'s `startRetry` got the same order and is still outside the model (Retry). Every other hunk changes nothing the model tracks: the source's `extension`/`instance` pair renamed to one `entry` (`deliver.ts`, `recovery.ts`, `report.ts`); `deliver` reading the primary Thread's channel for `attachable` before its first commit (a read, no commit); `report` recording `lastProgressAt` for a `progress` Report (no result, no period end); the Executor's prompt naming its work directory (`ticket-task.ts`, text); `runtime.ts` surface and channel lookups (the `lock` body unchanged). `executor-sessions.ts` joins the covered files, since `overLimit` now runs on the start path.

Earlier sync: `e7d78c7` (main's console work merged into the fan-out-free core; `run.sh` and `sync-check.sh` both pass with every anchor unchanged). Since `1501745` the covered files moved by that merge only, and each hunk sits outside the model's tracked state: comment-only edits dropping ADR citations (`assignment.ts`, `recovery.ts`, `report.ts`, `stop.ts`); `deliverLanded` answering the recorded `delivered`/`resumed` result instead of a boolean, and a `trigger_owned` refusal before `deliver`'s first commit when another Ticket holds the Trigger (`deliver.ts`, a read and a throw, no commit of their own); `report` carrying a `progress` Report's `heartbeat` into `latestReport` (`report.ts`, a Report that records no result and ends no period, an assumption the bounds already name); an unregistered Executor extension skipped with a warning and instructions appended at Assignment setup (`ticket-task.ts`); registry building, `applyMainSettings`, `reconfigure` and `setAgent` (`runtime.ts`, settings, not the lock or a period step). `receive`'s `deliverTo` drives the named Ticket through `deliver` itself, so it adds no step the model's deliver action does not already cover. Earlier: `9f2bf80` deleted every branch that only ran with `routing.fanout` on; fan-out was never in the model, so no action changed.

Covered files: `packages/core/src/ticket-task.ts`, `settle-signal.ts`, `migrate-latch.ts`, `report.ts`, `deliver.ts`, `stop.ts`, `recovery.ts`, `assignment.ts`, `executor-sessions.ts` (`overLimit`, on the start path), `ticket-lookup.ts`, `runtime.ts` (the `lock` function only).

Tool: TLC 2.19 from `tla2tools.jar` 1.7.4, SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.
