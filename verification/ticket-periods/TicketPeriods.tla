---------------------------- MODULE TicketPeriods ----------------------------
(***************************************************************************)
(* One Pivot Ticket across its periods, with stop, report, deliver (live   *)
(* and Resume), and crash + Recovery.  Every action is one `harness.commit`*)
(* or one non-commit step of the real code; the "Code:" comments say which.*)
(* See ../../.agents/skills/verify-ticket-periods/SKILL.md for the claims, *)
(* the bounds and the sync record.                                         *)
(*                                                                         *)
(* Period    = one Ticket task (packages/core/src/ticket-task.ts).         *)
(* pst[p]    = "start" | "settle" (the task's open phases)                 *)
(*             | "completed" | "dropped" | "failed" | "stopped" (terminal   *)
(*             outcomes).  "faulted" periods are NOT modelled (see the     *)
(*             skill).  A retry of a failed period is a new period, as a   *)
(*             Resume of a completed one: there is no retry inside a       *)
(*             period to model.                                            *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS
    MaxP,            \* most periods the Ticket may have
    MaxCrashes,      \* most process crashes in one run
    MaxStops,        \* most stop intents in one run
    UseLock,         \* rt.lock(ticketId) exists (runtime.ts lock)
    LateReports,     \* an Executor may call core.report outside a started Assignment
    StartRechecksStop,       \* assignment.ts: `isStopping()` again with no await before executor.start (finding F2's fix)
    OverLimit,               \* an external Executor already runs maxSessions other Tickets (assignment.ts refuseOverLimit)
    \* Each flag below is TRUE in the real code.  Setting it FALSE removes that guard (a mutation).
    ReportNeedsStartCommit,  \* report.ts: `checkpoint?.phase !== "settle"` => ignored (the F1 fix)
    StartCommitChecksStop,   \* ticket-task.ts start phase: `stopping === true` => refuse, create nothing
    StartAssignChecksStop,   \* assignment.ts isStopping() before the limit check
    ReportChecksStopping,    \* report.ts: `state.stopping === true` => ignored
    DeliverChecksStopping,   \* deliver.ts: `state.stopping === true` => ticket_stopped
    DriveChecksStop,         \* deliver.ts driveDeliveries: `state?.stopping === true` => return
    StopSealsLaneAtIntent,   \* stop.ts S1: configure(lane, {model: null}) in the intent commit
    StopConverges,           \* stop.ts converge(): re-seal and re-stop a lane that is still configured
    RecoverySignalsSettle    \* recovery.ts: result recorded => harness.signal(TicketSettled) again

P == 1..MaxP
Ended == {"completed", "dropped", "stopped", "failed"}
Open == {"start", "settle"}

VARIABLES
    np,            \* number of periods; the newest is np (Code: periodsIn(tx).at(-1))
    pst, stopping, result, signalled,
    settlePending, \* a Report committed a result and its settle signal is not delivered yet (volatile)
    ledger,        \* a delivery entry exists in the period's TicketStateDoc.deliveries
    driven,        \* rt.driven marker (volatile)
    started,       \* rt.started marker (volatile)
    cont,          \* the start phase's continuation after its commit has not run yet (volatile)
    chk,           \* startAssignment passed its isStopping() check and has not called executor.start yet (volatile)
    laneExists, laneSealed,   \* the Executor conversation; sealed = configure(model: null)
    execRunning,   \* the Executor extension has a live Assignment for the Ticket
    lk,            \* the holder of rt.lock(ticketId): "none" | "stop" | "deliver" | "drive"
    stopPc, drv, delPending,
    abortInFlight, \* stop's abortTask(ticket task) was issued and the stop gave up waiting for it (unavailable)
    needRecovery, crashes, stops,
    \* history flags: set when something forbidden happens; invariants say they stay FALSE
    execAfterStop, relayAfterStop, resultRelays, stopReturned,
    \* A Report recorded a period's result while that period was still in phase "start" (finding F1's shape). Finding F1's
    \* harm changed with the latch: the period is no longer left open, it wakes at once on the key it will sleep on and
    \* ends with the previous Assignment's text, so the person's follow-up is answered by work it never asked for.
    lateResult

vars == <<np, pst, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk,
          laneExists, laneSealed, execRunning, lk, stopPc, drv, delPending, abortInFlight,
          needRecovery, crashes, stops, execAfterStop, relayAfterStop, resultRelays, stopReturned, lateResult>>

Init ==
    /\ np = 0
    /\ pst = [p \in P |-> "none"]
    /\ stopping = [p \in P |-> FALSE]
    /\ result = [p \in P |-> "none"]
    /\ signalled = [p \in P |-> FALSE]
    /\ settlePending = [p \in P |-> FALSE]
    /\ ledger = [p \in P |-> FALSE]
    /\ driven = [p \in P |-> FALSE]
    /\ started = [p \in P |-> FALSE]
    /\ cont = [p \in P |-> FALSE]
    /\ chk = [p \in P |-> FALSE]
    /\ laneExists = FALSE
    /\ laneSealed = TRUE
    /\ execRunning = FALSE
    /\ lk = "none"
    /\ stopPc = "idle"
    /\ drv = 0
    /\ delPending = FALSE
    /\ abortInFlight = FALSE
    /\ needRecovery = FALSE
    /\ crashes = 0
    /\ stops = 0
    /\ execAfterStop = FALSE
    /\ relayAfterStop = FALSE
    /\ resultRelays = [p \in P |-> 0]
    /\ stopReturned = FALSE
    /\ lateResult = FALSE

Free == ~UseLock \/ lk = "none"
Take(h) == IF UseLock THEN lk' = h ELSE lk' = lk

\* ---------------------------------------------------------------- Create
\* Code: create-ticket.ts createTicketIn, one commit: creates the Ticket task and its TicketStateDoc.
Create ==
    /\ ~needRecovery /\ np = 0
    /\ np' = 1
    /\ pst' = [pst EXCEPT ![1] = "start"]
    /\ UNCHANGED <<abortInFlight, lateResult, signalled, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* ------------------------------------------------------------ Start phase
\* Code: ticket-task.ts phases.start, the one rt.commit: refuse when stopping; else unseal or create the lane, set
\* `assignments`, move the checkpoint to "settle" and return the sleep on the settle key (a signal, no deadline).
PhStart(p) ==
    /\ p = np /\ pst[p] = "start"
    /\ IF StartCommitChecksStop /\ stopping[p]
         THEN /\ pst' = [pst EXCEPT ![p] = "stopped"]
              /\ UNCHANGED <<laneExists, laneSealed, cont>>
         ELSE /\ pst' = [pst EXCEPT ![p] = "settle"]
              /\ laneExists' = TRUE
              /\ laneSealed' = FALSE
              /\ cont' = [cont EXCEPT ![p] = TRUE]
    /\ UNCHANGED <<abortInFlight, lateResult, np, stopping, result, signalled, settlePending, ledger, driven, started, chk, execRunning, lk, stopPc,
                   drv, delPending, needRecovery, crashes, stops, execAfterStop, relayAfterStop,
                   resultRelays, stopReturned>>

\* Code: ticket-task.ts after the start commit: startAssignment() (assignment.ts), then runtime.started.add(task.id).
\* startAssignment awaits isStopping() (one commit), then reserves capacity (a scan commit for a limited Executor).
\* It emits a failed Report on refusal; otherwise it re-reads isStopping(), then calls executor.start. Other
\* actions run between StartCheck and StartCall; nothing awaits between StartCall's re-check and the call. Neither
\* takes rt.lock.
StartCheck(p) ==
    /\ cont[p] /\ pst[p] \in {"settle", "stopped"}
    /\ cont' = [cont EXCEPT ![p] = FALSE]
    /\ IF StartAssignChecksStop /\ stopping[p]
         THEN /\ started' = [started EXCEPT ![p] = TRUE]
              /\ UNCHANGED chk
         ELSE /\ chk' = [chk EXCEPT ![p] = TRUE]
              /\ UNCHANGED started
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* Code: assignment.ts `await executor.extension.start(...)`, then ticket-task.ts runtime.started.add(task.id).  The
\* re-check of the stop flag is part of this step: nothing awaits between it and the call (F2's fix).
StartCall(p) ==
    /\ chk[p]
    /\ ~(StartRechecksStop /\ stopping[p])
    /\ chk' = [chk EXCEPT ![p] = FALSE]
    /\ started' = [started EXCEPT ![p] = TRUE]
    /\ execRunning' = TRUE
    /\ execAfterStop' = (execAfterStop \/ stopping[p])
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, cont, laneExists,
                   laneSealed, lk, stopPc, drv, delPending, needRecovery, crashes, stops, relayAfterStop,
                   resultRelays, stopReturned>>

\* Code: assignment.ts reportSessionLimit, on the start path after the first stop check: an Executor already running its
\* limit of other Tickets gets a failed Report for this one and no start.  The failed Report ends the period (ticket-task.ts
\* settle seals it as the failed end), so trips below must accept "failed" as an end.
\* The other Tickets are not modelled: OverLimit is an unconstrained flag for the situation.
StartRefuse(p) ==
    /\ chk[p] /\ OverLimit
    /\ result[p] = "none"   \* report.ts records one result per period, so a second Report is ignored
    /\ ~(ReportChecksStopping /\ stopping[p])
    /\ result' = [result EXCEPT ![p] = "failed"]
    /\ resultRelays' = [resultRelays EXCEPT ![p] = @ + 1]
    /\ relayAfterStop' = (relayAfterStop \/ stopping[p])
    /\ settlePending' = [settlePending EXCEPT ![p] = ~signalled[p]]
    /\ chk' = [chk EXCEPT ![p] = FALSE]
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, signalled, ledger, driven, started, cont, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, stopReturned>>

\* ---------------------------------------------------------------- Report
\* Code: report.ts, one commit; then harness.signal(TicketSettled, settleKeyOf(task)).  Only the ending states matter here.
\* Who may call: a running Executor in phase "settle"; with LateReports also an Executor that is not tied to a
\* started Assignment (core.report takes only a ticketId), which can reach a Resume period still in phase "start".
\* With ReportNeedsStartCommit (the code since the F1 fix) such a Report is ignored; without it, it records a result
\* while its start phase has not committed the sleep yet (finding F1). A sleep has no deadline: `signalled[p]` is the
\* only way the period's wait ends, so a period waiting on a person stays open however long the person takes.
ReportCommit(p, s) ==
    /\ ~needRecovery /\ p = np /\ pst[p] \in Open
    /\ \/ pst[p] = "settle" /\ execRunning
       \/ pst[p] = "start" /\ LateReports /\ ~ReportNeedsStartCommit /\ p > 1
    /\ result[p] = "none"
    /\ ~(ReportChecksStopping /\ stopping[p])
    /\ result' = [result EXCEPT ![p] = s]
    /\ resultRelays' = [resultRelays EXCEPT ![p] = @ + 1]
    /\ relayAfterStop' = (relayAfterStop \/ stopping[p])
    /\ settlePending' = [settlePending EXCEPT ![p] = ~signalled[p]]
    /\ lateResult' = (lateResult \/ pst[p] = "start")
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, signalled, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, stopReturned>>

\* Code: report.ts `if (committed.settle !== undefined) await rt.harness.signal(committed.settle, TicketSettled, key, ...)`.
\* The period's sleep wakes on that key, and nothing else ends the wait: no deadline exists, so a period waiting on a
\* person stays open however long the person takes. Nothing has to be aborted to wake it, which is why the model has no
\* wait status: `signalled[p]` is enough for Settle's guard.
SignalSettle(p) ==
    /\ settlePending[p]
    /\ signalled' = [signalled EXCEPT ![p] = TRUE]
    /\ settlePending' = [settlePending EXCEPT ![p] = FALSE]
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: ticket-task.ts phases.settle commit: seal the lane, end the task with the recorded result.
Settle(p) ==
    /\ pst[p] = "settle" /\ signalled[p] /\ result[p] # "none"
    \* The Ticket task is sequential: its settle phase runs after its start phase returned, so a period cannot end
    \* while the start continuation is still pending (StartCheck before StartCall, or a check that has not run yet).
    /\ ~cont[p] /\ ~chk[p]
    /\ pst' = [pst EXCEPT ![p] = IF result[p] = "dropped" THEN "dropped" ELSE IF result[p] = "failed" THEN "failed" ELSE "completed"]
    /\ laneSealed' = TRUE
    /\ execRunning' = FALSE
    /\ UNCHANGED <<abortInFlight, lateResult, np, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk, laneExists,
                   lk, stopPc, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* --------------------------------------------------------------- Deliver
\* Code: deliver.ts, under rt.lock.  Resume: the newest period ended (not stopped) => a new period.
DeliverResume ==
    /\ ~needRecovery /\ np > 0 /\ Free /\ ~delPending
    /\ pst[np] \in {"completed", "dropped", "failed"} /\ np < MaxP
    /\ np' = np + 1
    /\ pst' = [pst EXCEPT ![np + 1] = "start"]
    /\ UNCHANGED <<abortInFlight, lateResult, signalled, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Live delivery: append a ledger entry in the open period's document, keep the lock for driveDeliveries.
\* A period whose result is recorded is not delivered to (deliver waits for it to end).
DeliverLive ==
    /\ ~needRecovery /\ np > 0 /\ Free /\ ~delPending /\ drv = 0
    /\ pst[np] \in Open /\ result[np] = "none" /\ ~ledger[np]
    /\ ~(DeliverChecksStopping /\ stopping[np])
    /\ ledger' = [ledger EXCEPT ![np] = TRUE]
    /\ Take("deliver")
    /\ delPending' = TRUE
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, stopPc, drv, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

DriveWouldFire ==
    /\ np > 0 /\ pst[np] = "settle" /\ started[np] /\ ledger[np] /\ ~driven[np]
    /\ (~DriveChecksStop \/ ~stopping[np])

\* Code: deliver.ts driveDeliveries: read the period and its `stopping` flag, then (later) executor.deliver.
\* Callers: deliver (holds the lock), the start phase and Recovery (take the lock).
DriveCheck ==
    /\ drv = 0 /\ DriveWouldFire
    /\ ~needRecovery \/ lk = "none"
    /\ \/ ~UseLock \/ lk = "none" \/ (lk = "deliver" /\ delPending)
    /\ drv' = np
    /\ IF UseLock /\ lk = "none" THEN lk' = "drive" ELSE lk' = lk
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, execRunning, stopPc, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

DriveCall ==
    /\ drv # 0
    /\ driven' = [driven EXCEPT ![drv] = TRUE]
    /\ execAfterStop' = (execAfterStop \/ stopping[drv])
    /\ drv' = 0
    /\ delPending' = FALSE
    /\ IF lk \in {"drive", "deliver"} THEN lk' = "none" ELSE lk' = lk
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, started, cont, chk, laneExists,
                   laneSealed, execRunning, stopPc, needRecovery, crashes, stops, relayAfterStop,
                   resultRelays, stopReturned>>

\* deliver() releases the lock when its drive had nothing to do.
DeliverRelease ==
    /\ delPending /\ drv = 0 /\ ~DriveWouldFire
    /\ delPending' = FALSE
    /\ IF lk = "deliver" THEN lk' = "none" ELSE lk' = lk
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, execRunning, stopPc, drv, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* ------------------------------------------------------------------ Stop
\* Code: stop.ts, whole body under rt.lock.  S1, the intent commit.
StopIntent ==
    /\ ~needRecovery /\ np > 0 /\ Free /\ stopPc = "idle" /\ stops < MaxStops
    /\ pst[np] \in Open /\ result[np] = "none"
    /\ stopping' = [stopping EXCEPT ![np] = TRUE]
    /\ laneSealed' = IF StopSealsLaneAtIntent /\ laneExists THEN TRUE ELSE laneSealed
    /\ Take("stop")
    /\ stopPc' = "extension"
    /\ stops' = stops + 1
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, result, signalled, settlePending, ledger, driven, started, cont, chk, laneExists,
                   execRunning, drv, delPending, needRecovery, crashes, execAfterStop, relayAfterStop,
                   resultRelays, stopReturned>>

\* Code: carryOutStop: extensionStop(), then abortLane().
StopExtension ==
    /\ stopPc = "extension"
    /\ execRunning' = FALSE
    /\ stopPc' = "task"
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, lk, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: abortAndWait(): harness.abortTask(ticket task) joins a phase that is still running, then waits for the end.
\* The abort lands (the task is terminal) or, after STOP_WAIT_MS, stop() rejects
\* `unavailable` and releases the lock while the Ticket is still ending.
StopTaskLands ==
    /\ stopPc = "task"
    /\ pst' = [pst EXCEPT ![np] = "stopped"]
    /\ settlePending' = [settlePending EXCEPT ![np] = FALSE]
    /\ stopPc' = "converge"
    /\ UNCHANGED <<abortInFlight, lateResult, np, stopping, result, signalled, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

StopTimesOut ==
    /\ stopPc = "task"
    /\ abortInFlight' = TRUE
    /\ IF UseLock THEN lk' = "none" ELSE lk' = lk
    /\ stopPc' = "idle"
    /\ UNCHANGED <<np, pst, lateResult, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* The abort the timed-out stop issued lands later, by itself.
AbortLandsLate ==
    /\ abortInFlight /\ pst[np] \in Open
    /\ abortInFlight' = FALSE
    /\ pst' = [pst EXCEPT ![np] = "stopped"]
    /\ settlePending' = [settlePending EXCEPT ![np] = FALSE]
    /\ UNCHANGED <<np, stopping, result, signalled, lateResult, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* Code: converge(): a lane that is still configured is sealed and the extension is stopped again.
StopConverge ==
    /\ stopPc = "converge"
    /\ IF StopConverges /\ laneExists /\ ~laneSealed
         THEN /\ laneSealed' = TRUE /\ execRunning' = FALSE
         ELSE UNCHANGED <<laneSealed, execRunning>>
    /\ IF UseLock THEN lk' = "none" ELSE lk' = lk
    /\ stopPc' = "idle"
    /\ stopReturned' = TRUE
    /\ UNCHANGED <<abortInFlight, lateResult, np, pst, stopping, result, signalled, settlePending, ledger, driven, started, cont, chk,
                   laneExists, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays>>

\* ---------------------------------------------------------------- Crash
\* The process dies: everything volatile is lost, committed state and the external Executor stay.
Crash ==
    /\ crashes < MaxCrashes /\ ~needRecovery
    /\ started' = [p \in P |-> FALSE]
    /\ driven' = [p \in P |-> FALSE]
    /\ cont' = [p \in P |-> FALSE]
    /\ chk' = [p \in P |-> FALSE]
    /\ settlePending' = [p \in P |-> FALSE]
    /\ lk' = "none" /\ stopPc' = "idle" /\ drv' = 0 /\ delPending' = FALSE
    /\ abortInFlight' = FALSE
    /\ needRecovery' = TRUE
    /\ crashes' = crashes + 1
    /\ UNCHANGED <<np, pst, lateResult, stopping, result, signalled, ledger, laneExists, laneSealed, execRunning, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: recovery.ts recoverAssignments, for the one open period.  Modelled as one step (see the skill).
Recover ==
    /\ needRecovery /\ Free
    /\ needRecovery' = FALSE
    /\ IF np = 0 \/ pst[np] \notin Open
         THEN UNCHANGED <<pst, signalled, laneSealed, execRunning, started>>
       ELSE IF stopping[np]
         THEN /\ pst' = [pst EXCEPT ![np] = "stopped"]
              /\ laneSealed' = IF laneExists THEN TRUE ELSE laneSealed
              /\ execRunning' = FALSE
              /\ UNCHANGED <<started, signalled>>
       ELSE IF pst[np] = "settle" /\ result[np] # "none"
         THEN /\ signalled' = [signalled EXCEPT ![np] = RecoverySignalsSettle \/ signalled[np]]
              /\ UNCHANGED <<pst, laneSealed, execRunning, started>>
       ELSE IF pst[np] = "settle"
         THEN /\ execRunning' = TRUE
              /\ started' = [started EXCEPT ![np] = TRUE]
              /\ UNCHANGED <<pst, signalled, laneSealed>>
       ELSE UNCHANGED <<pst, signalled, laneSealed, execRunning, started>>
    /\ UNCHANGED <<abortInFlight, lateResult, np, stopping, result, settlePending, ledger, driven, cont, chk, laneExists, lk, stopPc, drv,
                   delPending, crashes, stops, execAfterStop, relayAfterStop, resultRelays, stopReturned>>

Next ==
    \/ Create \/ Crash \/ Recover
    \/ \E p \in P : PhStart(p) \/ StartCheck(p) \/ StartCall(p) \/ StartRefuse(p) \/ SignalSettle(p) \/ Settle(p)
    \/ \E p \in P, s \in {"ready", "dropped"} : ReportCommit(p, s)
    \/ DeliverResume \/ DeliverLive \/ DriveCheck \/ DriveCall \/ DeliverRelease
    \/ StopIntent \/ StopExtension \/ StopTaskLands \/ StopTimesOut \/ AbortLandsLate \/ StopConverge

Spec == Init /\ [][Next]_vars

\* ---------------------------------------------------------------- Properties
TypeOK ==
    /\ np \in 0..MaxP
    /\ \A p \in P : pst[p] \in {"none", "start", "settle", "completed", "dropped", "stopped", "failed"}
    /\ lk \in {"none", "stop", "deliver", "drive"}
    /\ stopPc \in {"idle", "extension", "task", "converge"}
    /\ abortInFlight \in BOOLEAN
    /\ \A p \in P : signalled[p] \in BOOLEAN /\ settlePending[p] \in BOOLEAN
    /\ lateResult \in BOOLEAN

\* P1. A stop is final: the period with a stop intent is the newest, and no period follows a stopped one.
\*     (docs: "A Ticket a person stopped never resumes")
StoppedNeverResumes == \A p \in P : (stopping[p] \/ pst[p] = "stopped") => np = p

\* P2. After the stop intent commit nothing new reaches the Executor extension (start or deliver).
\*     (stop-core.test.ts SA7, X-3)
NoExecutorCallAfterStopIntent == ~execAfterStop

\* P3. No RESULT/Report is relayed to the Main Session for a period whose stop was decided.
\*     (stop-races.test.ts RC2)
NoRelayAfterStop == ~relayAfterStop /\ \A p \in P : stopping[p] => result[p] = "none"

\* P4. A returned stop leaves the Ticket stopped, the lane sealed and the Executor stopped.
\*     (stop-resumed.test.ts SR1, SR3)
StopLeavesQuiet == stopReturned => (pst[np] = "stopped" /\ (laneExists => laneSealed) /\ ~execRunning)

\* P9. From the intent commit on, the period's lane is sealed (a nudge or follow-up cannot reach the run).
\*     (stop-races.test.ts RC7, stop-core.test.ts SA1)
StopSealsLane == \A p \in P : (stopping[p] /\ laneExists) => laneSealed

\* P5. A period's result is relayed at most once.  (stop-races.test.ts RC1)
ResultRelayedOnce == \A p \in P : resultRelays[p] <= 1

\* P6. At most one period is open, and it is the newest; every earlier period ended Completed or Dropped.
OnePeriodOpen == \A p \in P : p < np => pst[p] \in {"completed", "dropped", "failed"}

\* P7. A newest period that ended has its lane sealed.
EndedLaneSealed == np > 0 /\ pst[np] \in Ended => (laneExists => laneSealed)

\* P10. A period's ending result is recorded only after its start phase committed the sleep it will wake on.
\*      (Otherwise a Resume period is answered with the previous Assignment's text and the Executor never starts.)
NoLateResult == ~lateResult

\* P8. A period whose result is recorded can end: its settle key holds a value, or the delivery is still to run, or
\*     Recovery has not run yet.  (Otherwise a recorded result never seals the period: the Ticket reads ended, its task
\*     stays asleep for ever.)
DecidedPeriodCanEnd ==
    \A p \in P : (pst[p] = "settle" /\ result[p] # "none" /\ ~needRecovery)
                    => (signalled[p] \/ settlePending[p])

\* ------------------------------------------------------------ Reachability
\* Each probe is the negation of a situation that must be reachable.  run.sh expects TLC to VIOLATE every probe:
\* a probe that holds means the safety invariants above never saw that situation.
ProbeStoppedResumedPeriod == ~(pst[2] = "stopped")
ProbeCrashAfterStopIntent  == ~(stopping[1] /\ needRecovery)
ProbeRecoveryFinishedStop  == ~(pst[1] = "stopped" /\ ~stopReturned /\ ~needRecovery)
ProbeLiveDeliveryDriven    == ~(driven[1])
ProbeResumedPeriodCompleted == ~(pst[2] = "completed")
ProbeRecoverySignalsSettle   == ~(needRecovery /\ np > 0 /\ pst[np] = "settle" /\ result[np] # "none" /\ ~signalled[np])
ProbeStopWhileStartPending == ~(np > 0 /\ stopping[np] /\ pst[np] = "start")
ProbeDeliverLockedOutByStop == ~(np > 0 /\ lk = "stop" /\ ledger[np])
ProbeStopBetweenStartCheckAndCall == ~(\E p \in P : chk[p] /\ stopping[p])
ProbeLimitedStartRefused  == ~(\E p \in P : result[p] = "failed")
ProbeStopTimedOutThenDelivered == ~(np > 0 /\ stopping[np] /\ pst[np] \in Open /\ lk = "none" /\ ~needRecovery /\ abortInFlight /\ ledger[np])

=============================================================================
