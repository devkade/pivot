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
(*             | "completed" | "dropped" | "stopped" (terminal outcomes).  *)
(* "faulted" periods and retry are NOT modelled (see the skill).           *)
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
    StartAssignChecksStop,   \* assignment.ts isStopping() before the limit check, and the same guard on the retry path
    ReportChecksStopping,    \* report.ts: `state.stopping === true` => ignored
    DeliverChecksStopping,   \* deliver.ts: `state.stopping === true` => ticket_stopped
    DriveChecksStop,         \* deliver.ts driveDeliveries: `state?.stopping === true` => return
    StopSealsLaneAtIntent,   \* stop.ts S1: configure(lane, {model: null}) in the intent commit
    StopConverges,           \* stop.ts converge(): re-seal and re-stop a lane that is still configured
    RecoveryAbortsLatch      \* recovery.ts: result recorded => abortTask(latch)

P == 1..MaxP
Ended == {"completed", "dropped", "stopped", "failed"}
Open == {"start", "settle"}

VARIABLES
    np,            \* number of periods; the newest is np (Code: periodsIn(tx).at(-1))
    pst, stopping, result, latch,
    abortPending,  \* a Report committed and report() has not yet run abortTask(latch) (volatile)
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
    execAfterStop, relayAfterStop, resultRelays, stopReturned

vars == <<np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
          laneExists, laneSealed, execRunning, lk, stopPc, drv, delPending, abortInFlight,
          needRecovery, crashes, stops, execAfterStop, relayAfterStop, resultRelays, stopReturned>>

Init ==
    /\ np = 0
    /\ pst = [p \in P |-> "none"]
    /\ stopping = [p \in P |-> FALSE]
    /\ result = [p \in P |-> "none"]
    /\ latch = [p \in P |-> "none"]
    /\ abortPending = [p \in P |-> FALSE]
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

Free == ~UseLock \/ lk = "none"
Take(h) == IF UseLock THEN lk' = h ELSE lk' = lk

\* ---------------------------------------------------------------- Create
\* Code: create-ticket.ts createTicketIn, one commit: creates the Ticket task and its TicketStateDoc.
Create ==
    /\ ~needRecovery /\ np = 0
    /\ np' = 1
    /\ pst' = [pst EXCEPT ![1] = "start"]
    /\ UNCHANGED <<abortInFlight, stopping, result, latch, abortPending, ledger, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* ------------------------------------------------------------ Start phase
\* Code: ticket-task.ts phases.start, the one rt.commit: refuse when stopping, else unseal/create the lane,
\* create the latch, move the checkpoint to "settle".
PhStart(p) ==
    /\ p = np /\ pst[p] = "start"
    /\ IF StartCommitChecksStop /\ stopping[p]
         THEN /\ pst' = [pst EXCEPT ![p] = "stopped"]
              /\ UNCHANGED <<latch, laneExists, laneSealed, cont>>
         ELSE /\ pst' = [pst EXCEPT ![p] = "settle"]
              /\ latch' = [latch EXCEPT ![p] = "live"]
              /\ laneExists' = TRUE
              /\ laneSealed' = FALSE
              /\ cont' = [cont EXCEPT ![p] = TRUE]
    /\ UNCHANGED <<abortInFlight, np, stopping, result, abortPending, ledger, driven, started, chk, execRunning, lk, stopPc,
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
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, laneExists, laneSealed,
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
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, cont, laneExists,
                   laneSealed, lk, stopPc, drv, delPending, needRecovery, crashes, stops, relayAfterStop,
                   resultRelays, stopReturned>>

\* Code: assignment.ts reportSessionLimit, on the start path after the first stop check: an Executor already running its
\* limit of other Tickets gets a failed Report for this one and no start.  The failed Report ends the period (report.ts
\* ticket-finished outcome failed), so trips below must accept "failed" as an end.
\* The other Tickets are not modelled: OverLimit is an unconstrained flag for the situation.
StartRefuse(p) ==
    /\ chk[p] /\ OverLimit
    /\ result[p] = "none"   \* report.ts records one result per period, so a second Report is ignored
    /\ ~(ReportChecksStopping /\ stopping[p])
    /\ result' = [result EXCEPT ![p] = "failed"]
    /\ resultRelays' = [resultRelays EXCEPT ![p] = @ + 1]
    /\ relayAfterStop' = (relayAfterStop \/ stopping[p])
    /\ abortPending' = [abortPending EXCEPT ![p] = (latch[p] # "none")]
    /\ chk' = [chk EXCEPT ![p] = FALSE]
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, latch, ledger, driven, started, cont, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, stopReturned>>

\* Code: assignment.ts startRetry, whose stop check and executor.start are one step for the same reason as StartCall.
\* A retry starts inside an open period; the period and its result are unchanged.
\* Admission, the retry ledger, and reservation cleanup after the call do not affect this start/stop safety step.
RetryStart(p) ==
    /\ np > 0 /\ p = np /\ pst[p] = "settle" /\ ~needRecovery
    /\ ~(StartAssignChecksStop /\ stopping[p])
    /\ execRunning' = TRUE
    /\ execAfterStop' = (execAfterStop \/ stopping[p])
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, lk, stopPc, drv, delPending, needRecovery, crashes, stops, relayAfterStop,
                   resultRelays, stopReturned>>

\* ---------------------------------------------------------------- Report
\* Code: report.ts, one commit; then harness.abortTask(latch).  Only the ending states matter here.
\* Who may call: a running Executor in phase "settle"; with LateReports also an Executor that is not tied to a
\* started Assignment (core.report takes only a ticketId), which can reach a Resume period still in phase "start".
\* With ReportNeedsStartCommit (the code since the F1 fix) such a Report is ignored; without it, it records a result
\* while no latch exists yet (finding F1).
ReportCommit(p, s) ==
    /\ ~needRecovery /\ p = np /\ pst[p] \in Open
    /\ \/ pst[p] = "settle" /\ execRunning
       \/ pst[p] = "start" /\ LateReports /\ ~ReportNeedsStartCommit /\ p > 1
    /\ result[p] = "none"
    /\ ~(ReportChecksStopping /\ stopping[p])
    /\ result' = [result EXCEPT ![p] = s]
    /\ resultRelays' = [resultRelays EXCEPT ![p] = @ + 1]
    /\ relayAfterStop' = (relayAfterStop \/ stopping[p])
    /\ abortPending' = [abortPending EXCEPT ![p] = (latch[p] # "none")]
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, latch, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, stopReturned>>

\* Code: report.ts `if (committed.latch !== undefined) await rt.harness.abortTask(committed.latch)`.
AbortLatch(p) ==
    /\ abortPending[p]
    /\ latch' = [latch EXCEPT ![p] = "aborted"]
    /\ abortPending' = [abortPending EXCEPT ![p] = FALSE]
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, stopPc, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: ticket-task.ts phases.settle commit: seal the lane, end the task with the recorded result.
Settle(p) ==
    /\ pst[p] = "settle" /\ latch[p] = "aborted" /\ result[p] # "none"
    \* The Ticket task is sequential: its settle phase runs after its start phase returned, so a period cannot end
    \* while the start continuation is still pending (StartCheck before StartCall, or a check that has not run yet).
    /\ ~cont[p] /\ ~chk[p]
    /\ pst' = [pst EXCEPT ![p] = IF result[p] = "dropped" THEN "dropped" ELSE IF result[p] = "failed" THEN "failed" ELSE "completed"]
    /\ laneSealed' = TRUE
    /\ execRunning' = FALSE
    /\ UNCHANGED <<abortInFlight, np, stopping, result, latch, abortPending, ledger, driven, started, cont, chk, laneExists,
                   lk, stopPc, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* --------------------------------------------------------------- Deliver
\* Code: deliver.ts, under rt.lock.  Resume: the newest period ended (not stopped) => a new period.
DeliverResume ==
    /\ ~needRecovery /\ np > 0 /\ Free /\ ~delPending
    /\ pst[np] \in {"completed", "dropped", "failed"} /\ np < MaxP
    /\ np' = np + 1
    /\ pst' = [pst EXCEPT ![np + 1] = "start"]
    /\ UNCHANGED <<abortInFlight, stopping, result, latch, abortPending, ledger, driven, started, cont, chk, laneExists,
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
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, driven, started, cont, chk, laneExists,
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
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, execRunning, stopPc, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

DriveCall ==
    /\ drv # 0
    /\ driven' = [driven EXCEPT ![drv] = TRUE]
    /\ execAfterStop' = (execAfterStop \/ stopping[drv])
    /\ drv' = 0
    /\ delPending' = FALSE
    /\ IF lk \in {"drive", "deliver"} THEN lk' = "none" ELSE lk' = lk
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, started, cont, chk, laneExists,
                   laneSealed, execRunning, stopPc, needRecovery, crashes, stops, relayAfterStop,
                   resultRelays, stopReturned>>

\* deliver() releases the lock when its drive had nothing to do.
DeliverRelease ==
    /\ delPending /\ drv = 0 /\ ~DriveWouldFire
    /\ delPending' = FALSE
    /\ IF lk = "deliver" THEN lk' = "none" ELSE lk' = lk
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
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
    /\ UNCHANGED <<abortInFlight, np, pst, result, latch, abortPending, ledger, driven, started, cont, chk, laneExists,
                   execRunning, drv, delPending, needRecovery, crashes, execAfterStop, relayAfterStop,
                   resultRelays, stopReturned>>

\* Code: carryOutStop: extensionStop(), then abortLane().
StopExtension ==
    /\ stopPc = "extension"
    /\ execRunning' = FALSE
    /\ stopPc' = "task"
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
                   laneExists, laneSealed, lk, drv, delPending, needRecovery, crashes, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: abortAndWait(): harness.abortTask(ticket task) joins a phase that is still running, then waits for the end.
\* The abort lands (the task is terminal, its latch aborted with it) or, after STOP_WAIT_MS, stop() rejects
\* `unavailable` and releases the lock while the Ticket is still ending.
StopTaskLands ==
    /\ stopPc = "task"
    /\ pst' = [pst EXCEPT ![np] = "stopped"]
    /\ latch' = [latch EXCEPT ![np] = IF @ = "live" THEN "aborted" ELSE @]
    /\ abortPending' = [abortPending EXCEPT ![np] = FALSE]
    /\ stopPc' = "converge"
    /\ UNCHANGED <<abortInFlight, np, stopping, result, ledger, driven, started, cont, chk, laneExists, laneSealed,
                   execRunning, lk, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

StopTimesOut ==
    /\ stopPc = "task"
    /\ abortInFlight' = TRUE
    /\ IF UseLock THEN lk' = "none" ELSE lk' = lk
    /\ stopPc' = "idle"
    /\ UNCHANGED <<np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk, laneExists,
                   laneSealed, execRunning, drv, delPending, needRecovery, crashes, stops, execAfterStop,
                   relayAfterStop, resultRelays, stopReturned>>

\* The abort the timed-out stop issued lands later, by itself.
AbortLandsLate ==
    /\ abortInFlight /\ pst[np] \in Open
    /\ abortInFlight' = FALSE
    /\ pst' = [pst EXCEPT ![np] = "stopped"]
    /\ latch' = [latch EXCEPT ![np] = IF @ = "live" THEN "aborted" ELSE @]
    /\ abortPending' = [abortPending EXCEPT ![np] = FALSE]
    /\ UNCHANGED <<np, stopping, result, ledger, driven, started, cont, chk, laneExists, laneSealed,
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
    /\ UNCHANGED <<abortInFlight, np, pst, stopping, result, latch, abortPending, ledger, driven, started, cont, chk,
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
    /\ abortPending' = [p \in P |-> FALSE]
    /\ lk' = "none" /\ stopPc' = "idle" /\ drv' = 0 /\ delPending' = FALSE
    /\ abortInFlight' = FALSE
    /\ needRecovery' = TRUE
    /\ crashes' = crashes + 1
    /\ UNCHANGED <<np, pst, stopping, result, latch, ledger, laneExists, laneSealed, execRunning, stops,
                   execAfterStop, relayAfterStop, resultRelays, stopReturned>>

\* Code: recovery.ts recoverAssignments, for the one open period.  Modelled as one step (see the skill).
Recover ==
    /\ needRecovery /\ Free
    /\ needRecovery' = FALSE
    /\ IF np = 0 \/ pst[np] \notin Open
         THEN UNCHANGED <<pst, latch, laneSealed, execRunning, started>>
       ELSE IF stopping[np]
         THEN /\ pst' = [pst EXCEPT ![np] = "stopped"]
              /\ latch' = [latch EXCEPT ![np] = IF @ = "live" THEN "aborted" ELSE @]
              /\ laneSealed' = IF laneExists THEN TRUE ELSE laneSealed
              /\ execRunning' = FALSE
              /\ UNCHANGED started
       ELSE IF pst[np] = "settle" /\ result[np] # "none"
         THEN /\ latch' = [latch EXCEPT ![np] = IF RecoveryAbortsLatch THEN "aborted" ELSE @]
              /\ UNCHANGED <<pst, laneSealed, execRunning, started>>
       ELSE IF pst[np] = "settle"
         THEN /\ execRunning' = TRUE
              /\ started' = [started EXCEPT ![np] = TRUE]
              /\ UNCHANGED <<pst, latch, laneSealed>>
       ELSE UNCHANGED <<pst, latch, laneSealed, execRunning, started>>
    /\ UNCHANGED <<abortInFlight, np, stopping, result, abortPending, ledger, driven, cont, chk, laneExists, lk, stopPc, drv,
                   delPending, crashes, stops, execAfterStop, relayAfterStop, resultRelays, stopReturned>>

Next ==
    \/ Create \/ Crash \/ Recover
    \/ \E p \in P : PhStart(p) \/ StartCheck(p) \/ StartCall(p) \/ StartRefuse(p) \/ RetryStart(p) \/ AbortLatch(p) \/ Settle(p)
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

\* P8. A period whose result is recorded can end: its latch is aborted, or the abort is still to run,
\*     or Recovery has not run yet.  (Otherwise the Ticket task waits on the latch for ever.)
DecidedPeriodCanEnd ==
    \A p \in P : (pst[p] = "settle" /\ result[p] # "none" /\ ~needRecovery)
                    => (latch[p] = "aborted" \/ abortPending[p])

\* ------------------------------------------------------------ Reachability
\* Each probe is the negation of a situation that must be reachable.  run.sh expects TLC to VIOLATE every probe:
\* a probe that holds means the safety invariants above never saw that situation.
ProbeStoppedResumedPeriod == ~(pst[2] = "stopped")
ProbeCrashAfterStopIntent  == ~(stopping[1] /\ needRecovery)
ProbeRecoveryFinishedStop  == ~(pst[1] = "stopped" /\ ~stopReturned /\ ~needRecovery)
ProbeLiveDeliveryDriven    == ~(driven[1])
ProbeResumedPeriodCompleted == ~(pst[2] = "completed")
ProbeRecoveryAbortsLatch   == ~(needRecovery /\ np > 0 /\ pst[np] = "settle" /\ result[np] # "none" /\ latch[np] = "live")
ProbeStopWhileStartPending == ~(np > 0 /\ stopping[np] /\ pst[np] = "start")
ProbeDeliverLockedOutByStop == ~(np > 0 /\ lk = "stop" /\ ledger[np])
ProbeStopBetweenStartCheckAndCall == ~(\E p \in P : chk[p] /\ stopping[p])
ProbeLimitedStartRefused  == ~(\E p \in P : result[p] = "failed")
ProbeRetryStart           == ~(pst[1] = "settle" /\ execRunning)
ProbeStopTimedOutThenDelivered == ~(np > 0 /\ stopping[np] /\ pst[np] \in Open /\ lk = "none" /\ ~needRecovery /\ abortInFlight /\ ledger[np])

=============================================================================
