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
| `DecidedPeriodCanEnd` | A period whose result is recorded can end (its latch is aborted or about to be). | The Ticket reads Completed but its task never ends; every follow-up answers "still settling". (Finding F1, fixed; see below.) |

## Run it

```bash
verification/ticket-periods/run.sh        # about 20 seconds; needs a Java runtime (brew install openjdk@21; if
                                          # `java` is not on PATH, PATH=/opt/homebrew/opt/openjdk@21/bin:$PATH)
verification/ticket-periods/sync-check.sh # does the model still describe the code?
```

`run.sh` downloads `tla2tools.jar` 1.7.4 once into `~/.cache/pivot-verification/` and checks its SHA-256. It runs 31 checks, each against an expected result, and exits 0 only when every one matches:

- `safety-current-code`: the invariants on the code as it is. Today this check **fails** on `NoExecutorCallAfterStopIntent`, and `f2-stop-returns-while-running` fails on `StopLeavesQuiet`: finding F2 below, still open. When F2 is fixed, both expectations change to `pass`.
- `safety-one-step-start`: every invariant holds when the start check and the start call are one step again (the shape before `314afe4`, or a fix).
- `f1-guard-removed`: with the F1 guard of `report.ts` removed, `DecidedPeriodCanEnd` **fails**; `f1-needs-late-reports` shows it passes again when no late Report can happen.
- `no-*` checks: one guard of the code removed at a time, on the one-step start so F2 does not hide the result; the property it protects must fail. This is what shows the checks can fail.
- `reach-Probe*`: each situation the invariants must have seen (a stop of a Resume period, a crash right after the stop intent, a timed-out stop followed by a deliver, and so on) must be reachable. If a probe passes, the safety result says nothing about that situation.

`run.sh trace NAME` prints the full TLC output of one check, for example `trace f1-current-code`.

Read every TLC result, including a counterexample, with the pstack `/statechart` skill. It tells the shortest path to a violation in plain words, and when a check passes it draws how the Ticket moves between states. Do not hand-read the raw state dump.

## Finding F2 (open): a stop can land between the start check and the start call

Introduced by `314afe4` (structure 07), which put P7's session limit (`refuseOverLimit`) between `startAssignment`'s `isStopping` check and `executor.extension.start` (`assignment.ts`). Its comment says the two "stay one step apart"; they do not: `refuseOverLimit` awaits `overLimit`, which for an Executor with a finite `maxSessions` runs a whole `harness.commit` scan of every Ticket, and the start path takes no `rt.lock`. Sequence, in the code's words (`./run.sh trace safety-current-code`, 6 states):

1. A Ticket is created, and its start phase commits (lane, latch, checkpoint `settle`).
2. `startAssignment` reads `isStopping`: false.
3. While `refuseOverLimit` awaits its scan, a person's stop takes `rt.lock` and commits its intent (`stopping`, lane sealed).
4. `executor.extension.start` is called for the Ticket the person stopped.

Harm: the Executor is told to start work on a stopped Ticket. The model also reaches the worse order (`trace f2-stop-returns-while-running`, 9 states): the stop calls the extension's `stop`, the task abort lands, and only then does the late `start` run, so `stop` returns `stopped` with the Executor running.

Replay against the real code (a throwaway test, not committed, on `stop-kit.ts`'s `startStopPivot`): hold the ticket at `ticket.after-start-commit` and a concurrent `stop` at `stop.before-commit`, release the ticket, then release the stop after k microtask turns. With `maxSessions: 5`, k = 1 to 28 all gave `stop intent committed -> executor.start -> executor.stop` with the stop answering `stopped`; with no limit (`Infinity`, the built-in Executor's default and production's setting today) k = 0 to 60 never hit it: there the window is two microtask turns. The worse order (start after the extension's stop) was not reproduced.

Fix shape (not made here; product code): re-read `stopping` in the same step as the call, or take `isStopping` after `refuseOverLimit`, so no await separates the last check from `executor.start`. Then set `safety-current-code` and `f2-stop-returns-while-running` to expect `pass` and `StartCheckAndCallOneStep = TRUE` in `base.cfg`, and update the F2 anchor in `sync-check.sh`.

## Finding F1 (fixed): a late Report left a Resume period open for ever

Sequence, in the code's words (`./run.sh trace f1-guard-removed`, 10 states):

1. A Ticket completes. Period 1 ends Completed.
2. A person writes in its Thread. `deliver` creates period 2; its Ticket task has not run its `start` phase yet.
3. A Report ready/dropped for the Ticket arrives (`core.report` takes only a `ticketId`). `report.ts` used to refuse only a task that already ended, so it recorded `state.result` on period 2. `checkpointOf` is undefined in phase `start`, so there was no latch to abort.
4. Period 2's `start` phase commits: it creates the latch and moves to `settle`. Nothing aborted that latch.

The period stayed open, read Completed, and every later `deliver` rejected `unavailable` ("the previous period is still settling") until a restart. The Executor was also started for a Ticket that was already decided.

Fix: `report.ts` ignores a Report (`stage: "open"`) while the period's checkpoint is not `settle`, i.e. before its start phase committed. Regression test: `packages/core/test/report-before-start.test.ts` (RB1). The model needs `LateReports=TRUE` to reach it: it assumes an extension can call `core.report` outside a started Assignment, which today only a non-durable Executor can.

## What the model covers

Each model action is one `harness.commit` or one non-commit step. Code as of the sync commit:

| Model action | Code |
|---|---|
| `Create` | `create-ticket.ts` `createTicketIn` |
| `PhStart` | `ticket-task.ts` `phases.start`, the one `rt.commit` (refuse when `stopping`, else lane + latch + checkpoint) |
| `StartCheck`, `StartCall` | `ticket-task.ts` after that commit: `startAssignment` (`assignment.ts`): the `isStopping` commit, then (after `refuseOverLimit`'s awaits) `executor.start`, then `runtime.started.add`. Takes no `rt.lock`. With `StartCheckAndCallOneStep = TRUE` they are one step |
| `ReportCommit`, `AbortLatch` | `report.ts` `report`: the commit, then `abortTask(latch)` |
| `Settle` | `ticket-task.ts` `phases.settle` |
| `DeliverResume`, `DeliverLive`, `DriveCheck`, `DriveCall`, `DeliverRelease` | `deliver.ts` `deliver`, `driveDeliveries`, under `rt.lock` |
| `StopIntent`, `StopExtension`, `StopTaskLands`, `StopTimesOut`, `AbortLandsLate`, `StopConverge` | `stop.ts` `stop`, `carryOutStop`, `abortAndWait` (incl. the `STOP_WAIT_MS` timeout), `converge` |
| `Crash`, `Recover` | process death; `recovery.ts` `recoverAssignments` |

The model flags (`Constant=TRUE` in `base.cfg`) are guards that exist in the code; `sync-check.sh` pins each to its source line.

## Bounds and assumptions (a pass covers exactly this)

- One Ticket, at most 3 periods, at most 2 crashes, at most 2 stop intents, one delivery entry per period, Reports of state `ready` or `dropped` only.
- `rt.lock(ticketId)` is a mutex held by stop, deliver and the drive; `StartCheck` and `StartCall` do not take it. Since `314afe4` the `isStopping` check and the `executor.start` call are two steps (finding F2). `refuseOverLimit`'s refusal itself (a `failed` Report instead of a start, when the Executor runs its limit of Tickets) is not modelled: the model has no session count, and `failed` Reports are outside these bounds.
- `Recover` is one atomic step, run before any API call. In the code it is several steps under the lock, and it runs after `harness.resume()`, so Durable phases can overlap it.
- The Executor extension is a black box with two observable facts: `execRunning` and "was called after the stop intent". Its internal ordering (`start` still in flight when `stop` arrives) is not modelled. `StartCheck` (assignment.ts) and `Recover` (recovery.ts) can also skip the call outright when `rt.executors.of(input)` resolves to nothing (a Ticket's configured executor id is not available in this process). The model still forces `execRunning' = TRUE` on those branches. Checked against the nine properties below: none requires `execRunning` to ever become `TRUE`, and the skip does not unlock any new path to a committed result, a relay or a lane change, so this is a liveness gap (a period can wait forever for its executor) accepted uncovered rather than modelled as a safety one.
- Not covered: `retry.ts` and Retry Assignments, faulted periods (a Ticket task that throws), Source/receive/outbox/compaction, the Main Session, multiple Tickets, a foreign abort (`probe.abortTicket`, which ends a Ticket as Stopped without a stop), more than one process.
- Safety only; nothing here proves that a Ticket eventually finishes.

## When you change covered code

1. `verification/ticket-periods/sync-check.sh`. A `MISSING` line means a guard was removed or reworded; a `CHANGED` file means the model may be stale.
2. For a removed guard: set its constant to `FALSE` in a temp copy of `base.cfg` (or run `./run.sh` and read the matching `no-*` check) and see which property fails. That is the harm your change causes. If the removal is intended, the promise changed: say so to the user before editing the model.
3. For other edits: find the action in the table above, and change `TicketPeriods.tla` so each step still matches one commit or one non-commit step of the code. Add an `anchor` line to `sync-check.sh` for every new guard, and a `no-*` check in `run.sh` that removes it.
4. Run `run.sh`. A failing `safety-current-code` is either a real bug in your change or a modelling error: replay the counterexample on the real code with a failpoint test (see `packages/core/test/stop-kit.ts` `holdAt`) before you decide. Never weaken a property to turn a check green.
5. Only after `run.sh` and `sync-check.sh` pass with the model describing the new code, set the sync commit below to that commit. Run `/maintain-formal-verification-skill` for drift that built up across commits made without this skill.

## Sync record

Sync commit: `e6258d1` (maintain-formal-verification-skill, 2026-11-13). The code since `e7d78c7` read commit by commit (`a07b070` to `6b87abd`): `314afe4` split `StartAssign` into `StartCheck` and `StartCall` (finding F2); `assignment.ts`'s `startRetry` got the same order and is still outside the model (Retry). Every other hunk changes nothing the model tracks: the source's `extension`/`instance` pair renamed to one `entry` (`deliver.ts`, `recovery.ts`, `report.ts`); `deliver` reading the primary Thread's channel for `attachable` before its first commit (a read, no commit); `report` recording `lastProgressAt` for a `progress` Report (no result, no period end); the Executor's prompt naming its work directory (`ticket-task.ts`, text); `runtime.ts` surface and channel lookups (the `lock` body unchanged). `executor-sessions.ts` joins the covered files, since `overLimit` now runs on the start path.

Earlier sync: `e7d78c7` (main's console work merged into the fan-out-free core; `run.sh` and `sync-check.sh` both pass with every anchor unchanged). Since `1501745` the covered files moved by that merge only, and each hunk sits outside the model's tracked state: comment-only edits dropping ADR citations (`assignment.ts`, `recovery.ts`, `report.ts`, `stop.ts`); `deliverLanded` answering the recorded `delivered`/`resumed` result instead of a boolean, and a `trigger_owned` refusal before `deliver`'s first commit when another Ticket holds the Trigger (`deliver.ts`, a read and a throw, no commit of their own); `report` carrying a `progress` Report's `heartbeat` into `latestReport` (`report.ts`, a Report that records no result and ends no period, an assumption the bounds already name); an unregistered Executor extension skipped with a warning and instructions appended at Assignment setup (`ticket-task.ts`); registry building, `applyMainSettings`, `reconfigure` and `setAgent` (`runtime.ts`, settings, not the lock or a period step). `receive`'s `deliverTo` drives the named Ticket through `deliver` itself, so it adds no step the model's deliver action does not already cover. Earlier: `9f2bf80` deleted every branch that only ran with `routing.fanout` on; fan-out was never in the model, so no action changed.

Covered files: `packages/core/src/ticket-task.ts`, `report.ts`, `deliver.ts`, `stop.ts`, `recovery.ts`, `assignment.ts`, `executor-sessions.ts` (`overLimit`, on the start path), `ticket-lookup.ts`, `runtime.ts` (the `lock` function only).

Tool: TLC 2.19 from `tla2tools.jar` 1.7.4, SHA-256 `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`.
