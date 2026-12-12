---
name: verify-ticket-periods
description: "Check a change to Pivot's Ticket period lifecycle (stop, report, deliver/Resume, the start and settle phases, crash Recovery) against a TLA+ model before you finish it. Use when you edit packages/core/src/ticket-task.ts, report.ts, deliver.ts, stop.ts, recovery.ts, assignment.ts, executor-sessions.ts, ticket-lookup.ts or the lock in runtime.ts, or when asked whether a stopped Ticket can come back, whether a Ticket can get stuck open, or whether stop is race-free."
---

# Verify the Ticket period lifecycle

The model is `verification/ticket-periods/TicketPeriods.tla`. It checks every order of stop, Report, deliver (live and Resume), start phase, settle phase and process crash + Recovery for one Ticket, up to the bounds below. Tests in `packages/core/test` check the orders someone wrote down; this checks all of them in the model.

## Harm if the lifecycle breaks

- A person said stop and a later message revives the Ticket.
- The agent keeps working after "stop".
- A "done" message is posted for work a person stopped.
- Stopped is reported while the run is still alive.
- A late message still reaches a run that was told to stop.
- The same RESULT is posted twice.
- Two live runs for one Ticket.
- A finished Ticket's run can still be fed work.
- The Ticket reads Completed but its task never ends; every follow-up answers "still settling".
- A Resume period is answered with the previous Assignment's text, and the Executor never starts.

## Run it

`verification/ticket-periods/run.sh`

Read every TLC result, including a counterexample, with the pstack /statechart skill. Do not hand-read the raw state dump.

The companion `verification/ticket-lifecycle/run.sh` is not part of `pnpm check`.


## What the model covers

`verification/ticket-periods/sync-check.sh`

## Bounds and assumptions (a pass covers exactly this)

- One Ticket, at most 3 periods, at most 2 crashes, at most 2 stop intents, one delivery entry per period, Reports of state `ready` or `dropped` only.
- `rt.lock(ticketId)` is a mutex held by stop, deliver and the drive; `StartCheck`, `StartCall` and `StartRefuse` do not take it. The first `isStopping` and the call are two steps; the re-check and the call are one.
- The overflow-retry compaction gate (#341) sits in `startAssignment` between those two, and the model has no retry action: a start it lets through is a start the model's `StartCheck`/`StartCall` already describe, and one it stops ends the period with a `failed` Report, which is `StartRefuse`'s terminal state. Its third stop check keeps the call's re-check the last one, so `NoExecutorCallAfterStopIntent` is unaffected; its `compactNow` takes Durable's own compaction lock (`compaction:request`), never `rt.lock(ticketId)`.
- `OverLimit` is an unconstrained flag: the model holds one Ticket, and `overLimit` counts *other* open Tickets of the same Executor, so the situation is external to the model. The refusal's `failed` Report ends the period (`packages/core/src/ticket-task.ts` settle seals it as the failed end), which the model carries as a fourth terminal state.
- A period cannot end while its start continuation is pending (`Settle` needs `~cont[p] /\ ~chk[p]`): the Ticket task is sequential, so its settle phase runs after the start phase returned. Without that, a stale continuation of an earlier period could start the Executor during a later period's stop and read as a false `StopLeavesQuiet` violation.
- The settle wait is Durable's own sleep on a signal key (`packages/core/src/settle-signal.ts`): `signalled[p]` says whether the key holds a value. A key that already woke a wait cannot be listed again, and each period is a task of its own, so one key per period (`settle:<task id>`) is enough; the model needs no wait status beyond that.
- `Recover` is one atomic step, run before any API call. In the code it is several steps under the lock, and it runs after `harness.resume()`, so Durable phases can overlap it.
- The Executor extension is a black box with two observable facts: `execRunning` and "was called after the stop intent". Its internal ordering (`start` still in flight when `stop` arrives) is not modelled. `StartCheck` (assignment.ts) and `Recover` (recovery.ts) can also skip the call outright when `rt.executors.of(input)` resolves to nothing (a Ticket's configured executor id is not available in this process). The model still forces `execRunning' = TRUE` on those branches. None requires `execRunning` to ever become `TRUE`, and the skip does not unlock any new path to a committed result, a relay or a lane change, so this is a liveness gap (a period can wait forever for its executor) accepted uncovered rather than modelled as a safety one.
- Not covered: `packages/core/src/retry.ts` (a retry of a failed or faulted period creates a new period, as `deliver`'s Resume does on a completed one; the model has no retry action), faulted periods (a Ticket task that throws), Source/receive/outbox/compaction, the Main Session, multiple Tickets, a foreign abort (`probe.abortTicket`, which ends a Ticket as Stopped without a stop), more than one process.
- Safety only; nothing here proves that a Ticket eventually finishes.

## When you change covered code

`verification/ticket-periods/sync-check.sh && verification/ticket-periods/run.sh`

Never weaken a property to turn a check green.

## Sync record

Sync commit: `35f0c23e`

