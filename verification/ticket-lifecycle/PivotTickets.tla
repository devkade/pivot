---------------------------- MODULE PivotTickets ----------------------------
(***************************************************************************)
(* Pivot's Ticket lifecycle across several Tickets, one Executor with a    *)
(* finite maxSessions, process crash and Recovery.                         *)
(*                                                                         *)
(* Actors that share state:                                                *)
(*   Main       create, deliver (live / Resume), stop                      *)
(*   Ticket task  Durable phases start / settle (resumed after a restart)  *)
(*   Executor   an external Executor whose run survives the crash; it      *)
(*              reports (ready / ready-with-other-text / dropped) and can  *)
(*              go idle                                                    *)
(*   Recovery   recoverAssignments, one Ticket at a time, overlapping the  *)
(*              resumed Durable phases, Main and the Executor (runtime.ts  *)
(*              calls harness.resume() before recoverAssignments)          *)
(*   Supervisor crash (bounded) and restart; reconcileExecutors after      *)
(*              Recovery                                                   *)
(*   Store      the durable variables below; one action = one commit or    *)
(*              one non-commit step of the code                            *)
(*                                                                         *)
(* Volatile state (lost on Crash): pc, res, started, driven, lock, stopPc, *)
(* stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending.          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Tickets,      \* e.g. {t1, t2}
          MaxPeriods,   \* periods per Ticket (1 + Resumes)
          MaxCrashes,
          MaxSessions,  \* the Executor's maxSessions (finite)
          MaxReports,   \* ending Reports an Executor sends per Ticket, all periods
          MaxMainCalls, \* deliver + stop calls Main makes per Ticket (bounds the environment)
          FixDeliverCountsSession,  \* FALSE = code as is: driveDeliveries ignores holdsSession
          FixRecoveryRechecksEnded, \* FALSE = code as is
          FixReservedKeepsSession   \* FALSE = code as is

P == 1..MaxPeriods
W == {"ph", "rc"}   \* who runs startAssignment: the start phase, or Recovery
Endings == {"ready", "ready2", "dropped"}  \* ready2 = a ready with other text
Ended(s) == s \in {"completed", "dropped", "stopped"}
Open(s) == s \in {"start", "settle"}

VARIABLES
  \* ---- durable (Durable storage) ----
  np,        \* [Tickets -> 0..MaxPeriods]  newest period (0 = no Ticket)
  pst,       \* [Tickets -> [P -> {"none","start","settle","completed","dropped","stopped"}]]
  stopping,  \* TicketStateDoc.stopping
  result,    \* TicketStateDoc.result: "none" or an ending
  latch,     \* "none" | "live" | "aborted"
  abortReq,  \* Durable abort mark on the Ticket task (harness.abortTask)
  hold,      \* TicketStateDoc.holdsSession: "undef" | "reserved" | "yes" | "no"
  ledger,    \* one live delivery entry (TicketStateDoc.deliveries)
  laneLive,  \* [Tickets -> BOOLEAN] Executor conversation configured (model set)
  relays,    \* result relays admitted to Main per period (root.admit report:<id>:<seq>)
  \* ---- the Executor's own state (survives the crash) ----
  run,       \* [Tickets -> BOOLEAN] the Executor is working on the Ticket
  reports,   \* ending Reports sent per Ticket
  calls,     \* Main's deliver/stop calls per Ticket (environment bound, survives crash)
  \* ---- ghosts ----
  startCalls,     \* [Tickets -> [P -> BOOLEAN]] executor.start was called for the period
  execAfterStop,  \* executor.start/deliver called for a period after its stop intent
  startEnded,     \* executor.start called for a period that already ended
  startDecided,   \* executor.start called for an open period whose result is recorded
  stopNotQuiet,   \* stop answered "stopped" while the Executor ran or the lane was live
  \* ---- volatile (process memory) ----
  up, crashes,
  pc,        \* [Tickets -> [W -> pcs]] startAssignment continuation
  res,       \* [Tickets -> [W -> BOOLEAN]] this continuation made a reservation
  started,   \* [Tickets -> SUBSET P] runtime.started
  driven,    \* [Tickets -> SUBSET P] runtime.driven
  lock,      \* [Tickets -> {"free","stop","deliver","rec"}] rt.lock(ticketId)
  stopPc, stopBy,
  delPc,
  repPc,     \* [Tickets -> 0..MaxPeriods] latch to abort after an accepted ending Report
  recTodo, recCur, recStage, reconPending

durable  == <<np, pst, stopping, result, latch, abortReq, hold, ledger, laneLive, relays>>
external == <<run, reports, calls>>
ghosts   == <<startCalls, execAfterStop, startEnded, startDecided, stopNotQuiet>>
volatile == <<up, crashes, pc, res, started, driven, lock, stopPc, stopBy, delPc, repPc,
              recTodo, recCur, recStage, reconPending>>
vars == <<durable, external, ghosts, volatile>>

PCs == {"none", "check1", "reserve", "refuse", "call", "finishT", "finishF", "after", "drive"}

Init ==
  /\ np = [t \in Tickets |-> 0]
  /\ pst = [t \in Tickets |-> [p \in P |-> "none"]]
  /\ stopping = [t \in Tickets |-> [p \in P |-> FALSE]]
  /\ result = [t \in Tickets |-> [p \in P |-> "none"]]
  /\ latch = [t \in Tickets |-> [p \in P |-> "none"]]
  /\ abortReq = [t \in Tickets |-> [p \in P |-> FALSE]]
  /\ hold = [t \in Tickets |-> [p \in P |-> "undef"]]
  /\ ledger = [t \in Tickets |-> [p \in P |-> FALSE]]
  /\ laneLive = [t \in Tickets |-> FALSE]
  /\ relays = [t \in Tickets |-> [p \in P |-> 0]]
  /\ run = [t \in Tickets |-> FALSE]
  /\ reports = [t \in Tickets |-> 0]
  /\ calls = [t \in Tickets |-> 0]
  /\ startCalls = [t \in Tickets |-> [p \in P |-> FALSE]]
  /\ execAfterStop = FALSE /\ startEnded = FALSE /\ startDecided = FALSE /\ stopNotQuiet = FALSE
  /\ up = TRUE /\ crashes = 0
  /\ pc = [t \in Tickets |-> [w \in W |-> "none"]]
  /\ res = [t \in Tickets |-> [w \in W |-> FALSE]]
  /\ started = [t \in Tickets |-> {}]
  /\ driven = [t \in Tickets |-> {}]
  /\ lock = [t \in Tickets |-> "free"]
  /\ stopPc = [t \in Tickets |-> "none"]
  /\ stopBy = [t \in Tickets |-> "main"]
  /\ delPc = [t \in Tickets |-> "none"]
  /\ repPc = [t \in Tickets |-> 0]
  /\ recTodo = {} /\ recCur = "none"
  /\ recStage = [t \in Tickets |-> "none"]
  /\ reconPending = FALSE

Cur(t) == pst[t][np[t]]               \* only used with np[t] > 0
IsOpen(t) == np[t] > 0 /\ Open(Cur(t))

\* executor-sessions.ts reserveSessionIn: other Tickets' open periods whose holdsSession !== false.
Live(t) == Cardinality({u \in Tickets \ {t} : IsOpen(u) /\ hold[u][np[u]] # "no"})

\* deliver.ts driveDeliveries for the newest period, under the caller's lock.
DriveCalls(t, st) ==
  LET p == np[t] IN
  p > 0 /\ Open(pst[t][p]) /\ p \in st /\ ~stopping[t][p] /\ ledger[t][p] /\ p \notin driven[t]
  /\ (FixDeliverCountsSession => hold[t][p] # "no")   \* fix probe: hand work only to a period holding a session
Drive(t, st) ==
  IF DriveCalls(t, st)
  THEN /\ run' = [run EXCEPT ![t] = TRUE]
       /\ driven' = [driven EXCEPT ![t] = @ \cup {np[t]}]
  ELSE UNCHANGED <<run, driven>>

---------------------------------------------------------------------------
\* ===== Main =====

\* create-ticket.ts createTicketIn: one commit creates the first period's task.
Create(t) ==
  /\ up /\ np[t] = 0
  /\ np' = [np EXCEPT ![t] = 1]
  /\ pst' = [pst EXCEPT ![t][1] = "start"]
  /\ UNCHANGED <<stopping, result, latch, abortReq, hold, ledger, laneLive, relays, external, ghosts, volatile>>

\* deliver.ts deliver: rt.lock(ticketId), then its commit.
DeliverBegin(t) ==
  /\ up /\ np[t] > 0 /\ lock[t] = "free" /\ delPc[t] = "none" /\ calls[t] < MaxMainCalls
  /\ lock' = [lock EXCEPT ![t] = "deliver"]
  /\ delPc' = [delPc EXCEPT ![t] = "commit"]
  /\ calls' = [calls EXCEPT ![t] = @ + 1]
  /\ UNCHANGED <<durable, run, reports, ghosts, up, crashes, pc, res, started, driven, stopPc, stopBy, repPc,
                 recTodo, recCur, recStage, reconPending>>

DeliverRelease(t) ==
  /\ lock' = [lock EXCEPT ![t] = "free"]
  /\ delPc' = [delPc EXCEPT ![t] = "none"]

DeliverCommit(t) ==
  LET p == np[t] IN
  /\ up /\ delPc[t] = "commit"
  /\ \/ \* stopped, or a stop decided: ticket_stopped
        /\ (pst[t][p] = "stopped" \/ stopping[t][p])
        /\ DeliverRelease(t)
        /\ UNCHANGED <<durable, run, driven>>
     \/ \* open with a result recorded: wait for the period to settle (loop in deliver.ts)
        /\ Open(pst[t][p]) /\ ~stopping[t][p] /\ result[t][p] # "none"
        /\ delPc' = [delPc EXCEPT ![t] = "wait"]
        /\ UNCHANGED <<durable, lock, run, driven>>
     \/ \* live: the ledger entry, then driveDeliveries under the same lock
        /\ Open(pst[t][p]) /\ ~stopping[t][p] /\ result[t][p] = "none"
        /\ IF ledger[t][p]
           THEN DeliverRelease(t) /\ UNCHANGED <<durable, run, driven>>   \* bound: one entry per period
           ELSE /\ ledger' = [ledger EXCEPT ![t][p] = TRUE]
                /\ delPc' = [delPc EXCEPT ![t] = "drive"]
                /\ UNCHANGED <<np, pst, stopping, result, latch, abortReq, hold, laneLive, relays, lock, run, driven>>
     \/ \* Resume: a new period whose start phase reuses the lane
        /\ pst[t][p] \in {"completed", "dropped"}
        /\ IF p < MaxPeriods
           THEN /\ np' = [np EXCEPT ![t] = p + 1]
                /\ pst' = [pst EXCEPT ![t][p + 1] = "start"]
           ELSE UNCHANGED <<np, pst>>
        /\ DeliverRelease(t)
        /\ UNCHANGED <<stopping, result, latch, abortReq, hold, ledger, laneLive, relays, run, driven>>
  /\ UNCHANGED <<reports, calls, ghosts, up, crashes, pc, res, started, stopPc, stopBy, repPc, recTodo, recCur, recStage, reconPending>>

DeliverWaitDone(t) ==
  /\ up /\ delPc[t] = "wait" /\ ~Open(Cur(t))
  /\ delPc' = [delPc EXCEPT ![t] = "commit"]
  /\ UNCHANGED <<durable, external, ghosts, up, crashes, pc, res, started, driven, lock, stopPc, stopBy, repPc,
                 recTodo, recCur, recStage, reconPending>>

\* RESUME_WAIT_MS: "the previous period is still settling; repeat the call".
DeliverWaitTimeout(t) ==
  /\ up /\ delPc[t] = "wait"
  /\ DeliverRelease(t)
  /\ UNCHANGED <<durable, external, ghosts, up, crashes, pc, res, started, driven, stopPc, stopBy, repPc,
                 recTodo, recCur, recStage, reconPending>>

DeliverDrive(t) ==
  /\ up /\ delPc[t] = "drive"
  /\ Drive(t, started[t])
  /\ execAfterStop' = (execAfterStop \/ (DriveCalls(t, started[t]) /\ stopping[t][np[t]]))
  /\ DeliverRelease(t)
  /\ UNCHANGED <<durable, reports, calls, startCalls, startEnded, startDecided, stopNotQuiet,
                 up, crashes, pc, res, started, stopPc, stopBy, repPc, recTodo, recCur, recStage, reconPending>>

\* stop.ts stop: rt.lock, the intent commit, then carryOutStop.
StopBegin(t) ==
  /\ up /\ np[t] > 0 /\ lock[t] = "free" /\ stopPc[t] = "none" /\ calls[t] < MaxMainCalls
  /\ calls' = [calls EXCEPT ![t] = @ + 1]
  /\ lock' = [lock EXCEPT ![t] = "stop"]
  /\ stopPc' = [stopPc EXCEPT ![t] = "intent"]
  /\ stopBy' = [stopBy EXCEPT ![t] = "main"]
  /\ UNCHANGED <<durable, run, reports, ghosts, up, crashes, pc, res, started, driven, delPc, repPc,
                 recTodo, recCur, recStage, reconPending>>

StopEnd(t) ==
  /\ stopPc' = [stopPc EXCEPT ![t] = "none"]
  /\ lock' = [lock EXCEPT ![t] = "free"]
  /\ IF stopBy[t] = "rec"
     THEN recCur' = "none" /\ recStage' = [recStage EXCEPT ![t] = "none"]
     ELSE UNCHANGED <<recCur, recStage>>

StopIntent(t) ==
  LET p == np[t] IN
  /\ up /\ stopPc[t] = "intent"
  /\ IF pst[t][p] = "stopped"
     THEN stopPc' = [stopPc EXCEPT ![t] = "reconverge"] /\ UNCHANGED <<stopping, laneLive, lock>>   \* already_stopped
     ELSE IF Ended(pst[t][p]) \/ result[t][p] # "none"
     THEN /\ stopPc' = [stopPc EXCEPT ![t] = "none"]       \* already_ended
          /\ lock' = [lock EXCEPT ![t] = "free"]
          /\ UNCHANGED <<stopping, laneLive>>
     ELSE /\ stopping' = [stopping EXCEPT ![t][p] = TRUE]
          /\ laneLive' = [laneLive EXCEPT ![t] = FALSE]
          /\ stopPc' = [stopPc EXCEPT ![t] = "ext"]
          /\ UNCHANGED lock
  /\ UNCHANGED <<np, pst, result, latch, abortReq, hold, ledger, relays, external, ghosts,
                 up, crashes, pc, res, started, driven, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

\* carryOutStop: extensionStop (and the lane abort).
StopExt(t) ==
  /\ up /\ stopPc[t] = "ext"
  /\ run' = [run EXCEPT ![t] = FALSE]
  /\ stopPc' = [stopPc EXCEPT ![t] = "abort"]
  /\ UNCHANGED <<durable, reports, calls, ghosts, up, crashes, pc, res, started, driven, lock, stopBy, delPc, repPc,
                 recTodo, recCur, recStage, reconPending>>

\* abortAndWait: harness.abortTask marks the task (durable), then waits.
StopAbort(t) ==
  /\ up /\ stopPc[t] = "abort"
  /\ abortReq' = [abortReq EXCEPT ![t][np[t]] = ~Ended(pst[t][np[t]])]
  /\ stopPc' = [stopPc EXCEPT ![t] = "wait"]
  /\ UNCHANGED <<np, pst, stopping, result, latch, hold, ledger, laneLive, relays, external, ghosts,
                 up, crashes, pc, res, started, driven, lock, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

StopWaitDone(t) ==
  /\ up /\ stopPc[t] = "wait" /\ Ended(Cur(t))
  /\ stopPc' = [stopPc EXCEPT ![t] = "converge"]
  /\ UNCHANGED <<durable, external, ghosts, up, crashes, pc, res, started, driven, lock, stopBy, delPc, repPc,
                 recTodo, recCur, recStage, reconPending>>

\* STOP_WAIT_MS: "the Ticket is still ending; repeat the call" (Main's stop only; see the report).
StopWaitTimeout(t) ==
  /\ up /\ stopPc[t] = "wait" /\ stopBy[t] = "main"
  /\ StopEnd(t)
  /\ UNCHANGED <<durable, external, ghosts, up, crashes, pc, res, started, driven, stopBy, delPc, repPc,
                 recTodo, reconPending>>

\* converge: a still-configured lane is sealed, the extension told again.
StopConverge(t) ==
  /\ up /\ stopPc[t] \in {"converge", "reconverge"}
  /\ laneLive' = [laneLive EXCEPT ![t] = FALSE]
  /\ run' = IF laneLive[t] THEN [run EXCEPT ![t] = FALSE] ELSE run
  \* only the answer "stopped" promises quiet (the "already_stopped" path is checked by StoppedGoesQuiet)
  /\ stopNotQuiet' = (stopNotQuiet \/ (stopBy[t] = "main" /\ stopPc[t] = "converge" /\ (run'[t] \/ ~Ended(Cur(t)))))
  /\ StopEnd(t)
  /\ UNCHANGED <<np, pst, stopping, result, latch, abortReq, hold, ledger, relays, reports, calls,
                 startCalls, execAfterStop, startEnded, startDecided,
                 up, crashes, pc, res, started, driven, stopBy, delPc, repPc, recTodo, reconPending>>

---------------------------------------------------------------------------
\* ===== Ticket task (Durable phases) =====

\* ticket-task.ts phases.start, its one commit. Runs again from the top after a restart while the checkpoint is "start".
PhStartCommit(t) ==
  LET p == np[t] IN
  /\ up /\ np[t] > 0 /\ pst[t][p] = "start" /\ pc[t]["ph"] = "none" /\ ~abortReq[t][p]
  /\ IF stopping[t][p]
     THEN /\ pst' = [pst EXCEPT ![t][p] = "stopped"]
          /\ UNCHANGED <<latch, laneLive, pc>>
     ELSE /\ pst' = [pst EXCEPT ![t][p] = "settle"]
          /\ latch' = [latch EXCEPT ![t][p] = "live"]
          /\ laneLive' = [laneLive EXCEPT ![t] = TRUE]
          /\ pc' = [pc EXCEPT ![t]["ph"] = "check1"]
  /\ UNCHANGED <<np, stopping, result, abortReq, hold, ledger, relays, external, ghosts,
                 up, crashes, res, started, driven, lock, stopPc, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

\* ----- assignment.ts startAssignment, shared by the start phase (w = "ph") and Recovery (w = "rc") -----
SAUnchanged == UNCHANGED <<np, pst, stopping, result, latch, abortReq, ledger, laneLive, relays, reports, calls,
                           up, crashes, started, driven, lock, stopPc, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

\* first isStopping commit
SACheck1(t, w) ==
  /\ up /\ pc[t][w] = "check1"
  /\ pc' = [pc EXCEPT ![t][w] = IF stopping[t][np[t]] THEN "after" ELSE "reserve"]
  /\ UNCHANGED <<hold, res, run, ghosts>> /\ SAUnchanged

\* reserveSession: count and reserve in one commit. `own` is the Ticket's newest period if it is not ended.
SAReserve(t, w) ==
  LET p == np[t]
      own == Open(pst[t][p])
      full == Live(t) >= MaxSessions
  IN
  /\ up /\ pc[t][w] = "reserve"
  /\ IF ~own \/ hold[t][p] = "yes" \/ (FixReservedKeepsSession /\ hold[t][p] = "reserved")
     THEN /\ pc' = [pc EXCEPT ![t][w] = IF full THEN "refuse" ELSE "call"]
          /\ UNCHANGED <<hold, res>>
     ELSE IF full
     THEN /\ hold' = [hold EXCEPT ![t][p] = "no"]
          /\ pc' = [pc EXCEPT ![t][w] = "refuse"]
          /\ UNCHANGED res
     ELSE /\ hold' = [hold EXCEPT ![t][p] = "reserved"]
          /\ res' = [res EXCEPT ![t][w] = TRUE]
          /\ pc' = [pc EXCEPT ![t][w] = "call"]
  /\ UNCHANGED <<run, ghosts>> /\ SAUnchanged

\* reportSessionLimit: a `failed` Report (ends nothing); startAssignment returns normally.
SARefuse(t, w) ==
  /\ up /\ pc[t][w] = "refuse"
  /\ pc' = [pc EXCEPT ![t][w] = "after"]
  /\ UNCHANGED <<hold, res, run, ghosts>> /\ SAUnchanged

\* the second isStopping commit and executor.start, with no await between them (finding F2's fix)
SACall(t, w) ==
  LET p == np[t] IN
  /\ up /\ pc[t][w] = "call"
  /\ IF stopping[t][p] \/ (FixRecoveryRechecksEnded /\ (~Open(pst[t][p]) \/ result[t][p] # "none"))
     THEN /\ pc' = [pc EXCEPT ![t][w] = IF res[t][w] THEN "finishF" ELSE "after"]
          /\ UNCHANGED <<run, ghosts>>
     ELSE /\ run' = [run EXCEPT ![t] = TRUE]
          /\ startCalls' = [startCalls EXCEPT ![t][p] = TRUE]
          /\ startEnded' = (startEnded \/ Ended(pst[t][p]))
          /\ startDecided' = (startDecided \/ (Open(pst[t][p]) /\ result[t][p] # "none"))
          /\ pc' = [pc EXCEPT ![t][w] = IF res[t][w] THEN "finishT" ELSE "after"]
          /\ UNCHANGED <<execAfterStop, stopNotQuiet>>
  /\ UNCHANGED <<hold, res>> /\ SAUnchanged

\* finishReservation: "reserved" becomes true/false unless the period ended.
SAFinish(t, w) ==
  LET p == np[t] IN
  /\ up /\ pc[t][w] \in {"finishT", "finishF"}
  /\ hold' = IF Open(pst[t][p]) /\ hold[t][p] = "reserved"
             THEN [hold EXCEPT ![t][p] = IF pc[t][w] = "finishT" THEN "yes" ELSE "no"]
             ELSE hold
  /\ res' = [res EXCEPT ![t][w] = FALSE]
  /\ pc' = [pc EXCEPT ![t][w] = "after"]
  /\ UNCHANGED <<run, ghosts>> /\ SAUnchanged

\* start phase after startAssignment: runtime.started.add, then the drive under rt.lock.
PhAfter(t) ==
  /\ up /\ pc[t]["ph"] = "after"
  /\ started' = [started EXCEPT ![t] = @ \cup {np[t]}]
  /\ pc' = [pc EXCEPT ![t]["ph"] = "drive"]
  /\ UNCHANGED <<durable, external, ghosts, up, crashes, res, driven, lock, stopPc, stopBy, delPc, repPc,
                 recTodo, recCur, recStage, reconPending>>

PhDrive(t) ==
  /\ up /\ pc[t]["ph"] = "drive"
  /\ \/ /\ lock[t] = "free"
        /\ Drive(t, started[t])
        /\ execAfterStop' = (execAfterStop \/ (DriveCalls(t, started[t]) /\ stopping[t][np[t]]))
     \/ \* the abort joins the phase: Promise.race([driving, aborted]) returns without the drive
        /\ abortReq[t][np[t]]
        /\ UNCHANGED <<run, driven, execAfterStop>>
  /\ pc' = [pc EXCEPT ![t]["ph"] = "none"]
  /\ UNCHANGED <<durable, reports, calls, startCalls, startEnded, startDecided, stopNotQuiet,
                 up, crashes, res, started, lock, stopPc, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

\* The Durable abort lands once no phase invocation of the task runs (scheduler.js abort joins the run).
AbortLands(t) ==
  LET p == np[t] IN
  /\ up /\ np[t] > 0 /\ Open(pst[t][p]) /\ abortReq[t][p] /\ pc[t]["ph"] \in {"none", "drive"}
  /\ pst' = [pst EXCEPT ![t][p] = "stopped"]
  /\ pc' = [pc EXCEPT ![t]["ph"] = "none"]
  /\ UNCHANGED <<np, stopping, result, latch, abortReq, hold, ledger, laneLive, relays, external, ghosts,
                 up, crashes, res, started, driven, lock, stopPc, stopBy, delPc, repPc, recTodo, recCur, recStage, reconPending>>

\* ticket-task.ts phases.settle: runs once the latch settled and the start phase returned (the task is sequential).
Settle(t) ==
  LET p == np[t] IN
  /\ up /\ np[t] > 0 /\ pst[t][p] = "settle" /\ latch[t][p] = "aborted" /\ pc[t]["ph"] = "none" /\ ~abortReq[t][p]
  /\ pst' = [pst EXCEPT ![t][p] = CASE result[t][p] = "none" -> "stopped"
                                     [] result[t][p] = "dropped" -> "dropped"
                                     [] OTHER -> "completed"]
  /\ laneLive' = [laneLive EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<np, stopping, result, latch, abortReq, hold, ledger, relays, external, ghosts, volatile>>

---------------------------------------------------------------------------
\* ===== Executor =====

\* report.ts report: findTicketIn (newest period), the guards, then one commit that records and relays.
Report(t, s) ==
  LET p == np[t] IN
  /\ up /\ run[t] /\ reports[t] < MaxReports /\ np[t] > 0
  /\ reports' = [reports EXCEPT ![t] = @ + 1]
  /\ IF /\ pst[t][p] = "settle" /\ ~stopping[t][p]
        /\ result[t][p] # s          \* `repeats` is ignored; another ending is accepted (report.ts:63-67)
     THEN /\ result' = [result EXCEPT ![t][p] = s]
          /\ relays' = [relays EXCEPT ![t][p] = @ + 1]
          /\ repPc' = IF result[t][p] = "none" THEN [repPc EXCEPT ![t] = p] ELSE repPc
     ELSE UNCHANGED <<result, relays, repPc>>
  /\ UNCHANGED <<np, pst, stopping, latch, abortReq, hold, ledger, laneLive, run, calls, ghosts,
                 up, crashes, pc, res, started, driven, lock, stopPc, stopBy, delPc, recTodo, recCur, recStage, reconPending>>

\* report.ts: abortTask(latch) after the commit returned.
ReportAbortLatch(t) ==
  /\ up /\ repPc[t] # 0
  /\ latch' = [latch EXCEPT ![t][repPc[t]] = IF @ = "live" THEN "aborted" ELSE @]
  /\ repPc' = [repPc EXCEPT ![t] = 0]
  /\ UNCHANGED <<np, pst, stopping, result, abortReq, hold, ledger, laneLive, relays, external, ghosts,
                 up, crashes, pc, res, started, driven, lock, stopPc, stopBy, delPc, recTodo, recCur, recStage, reconPending>>

ExecIdle(t) ==
  /\ run[t]
  /\ run' = [run EXCEPT ![t] = FALSE]
  /\ UNCHANGED <<durable, reports, calls, ghosts, volatile>>

---------------------------------------------------------------------------
\* ===== Supervisor, crash, Recovery =====

Crash ==
  /\ up /\ crashes < MaxCrashes
  /\ up' = FALSE /\ crashes' = crashes + 1
  /\ pc' = [t \in Tickets |-> [w \in W |-> "none"]]
  /\ res' = [t \in Tickets |-> [w \in W |-> FALSE]]
  /\ started' = [t \in Tickets |-> {}]
  /\ driven' = [t \in Tickets |-> {}]
  /\ lock' = [t \in Tickets |-> "free"]
  /\ stopPc' = [t \in Tickets |-> "none"]
  /\ stopBy' = [t \in Tickets |-> "main"]
  /\ delPc' = [t \in Tickets |-> "none"]
  /\ repPc' = [t \in Tickets |-> 0]
  /\ recTodo' = {} /\ recCur' = "none"
  /\ recStage' = [t \in Tickets |-> "none"]
  /\ reconPending' = FALSE
  /\ UNCHANGED <<durable, external, ghosts>>

\* launchd / the supervisor restarts; open(): harness.resume(), recoverAssignments, reconcileExecutors.
Restart ==
  /\ ~up
  /\ up' = TRUE
  /\ recTodo' = {t \in Tickets : np[t] > 0}
  /\ reconPending' = TRUE
  /\ UNCHANGED <<durable, external, ghosts, crashes, pc, res, started, driven, lock, stopPc, stopBy, delPc, repPc,
                 recCur, recStage>>

RecUnchanged == UNCHANGED <<external, ghosts, up, crashes, res, started, driven, delPc, repPc, reconPending>>

\* recovery.ts: the scan commit and the state snapshot, then one branch.
RecScan(t) ==
  LET p == np[t] IN
  /\ up /\ recCur = "none" /\ t \in recTodo
  /\ recTodo' = recTodo \ {t}
  /\ IF Ended(pst[t][p])
     THEN UNCHANGED <<recCur, recStage, latch>>
     ELSE IF stopping[t][p]
     THEN recCur' = t /\ recStage' = [recStage EXCEPT ![t] = "stop"] /\ UNCHANGED latch
     ELSE IF pst[t][p] # "settle"
     THEN UNCHANGED <<recCur, recStage, latch>>
     ELSE IF result[t][p] # "none"
     THEN latch' = [latch EXCEPT ![t][p] = IF @ = "live" THEN "aborted" ELSE @] /\ UNCHANGED <<recCur, recStage>>
     ELSE recCur' = t /\ recStage' = [recStage EXCEPT ![t] = "start"] /\ UNCHANGED latch
  /\ UNCHANGED <<np, pst, stopping, result, abortReq, hold, ledger, laneLive, relays, pc, lock, stopPc, stopBy>>
  /\ RecUnchanged

\* rt.lock(ticketId), then carryOutStop or startAssignment (the decision taken at the scan is not re-read).
RecLock(t) ==
  /\ up /\ recCur = t /\ recStage[t] \in {"stop", "start"} /\ lock[t] = "free"
  /\ lock' = [lock EXCEPT ![t] = "rec"]
  /\ IF recStage[t] = "stop"
     THEN /\ stopPc' = [stopPc EXCEPT ![t] = "ext"] /\ stopBy' = [stopBy EXCEPT ![t] = "rec"]
          /\ recStage' = [recStage EXCEPT ![t] = "stopping"]
          /\ UNCHANGED pc
     ELSE /\ pc' = [pc EXCEPT ![t]["rc"] = "check1"]
          /\ recStage' = [recStage EXCEPT ![t] = "starting"]
          /\ UNCHANGED <<stopPc, stopBy>>
  /\ UNCHANGED <<durable, recTodo, recCur>>
  /\ RecUnchanged

\* after startAssignment: runtime.started.add, driveDeliveries, release.
RcAfter(t) ==
  /\ up /\ pc[t]["rc"] = "after"
  /\ started' = [started EXCEPT ![t] = @ \cup {np[t]}]
  /\ Drive(t, started'[t])
  /\ execAfterStop' = (execAfterStop \/ (DriveCalls(t, started'[t]) /\ stopping[t][np[t]]))
  /\ pc' = [pc EXCEPT ![t]["rc"] = "none"]
  /\ lock' = [lock EXCEPT ![t] = "free"]
  /\ recCur' = "none" /\ recStage' = [recStage EXCEPT ![t] = "none"]
  /\ UNCHANGED <<durable, reports, calls, startCalls, startEnded, startDecided, stopNotQuiet,
                 up, crashes, res, stopPc, stopBy, delPc, repPc, recTodo, reconPending>>

\* executor-sessions.ts reconcileExecutors: kill what runs for a Ticket that is not open.
Reconcile ==
  /\ up /\ reconPending /\ recTodo = {} /\ recCur = "none"
  /\ run' = [t \in Tickets |-> run[t] /\ IsOpen(t)]
  /\ reconPending' = FALSE
  /\ UNCHANGED <<durable, reports, calls, ghosts, up, crashes, pc, res, started, driven, lock, stopPc, stopBy, delPc, repPc,
                 recTodo, recCur, recStage>>

---------------------------------------------------------------------------
---------------------------------------------------------------------------
Internal(t) ==
  \/ PhStartCommit(t) \/ PhAfter(t) \/ PhDrive(t) \/ AbortLands(t) \/ Settle(t)
  \/ \E w \in W : SACheck1(t, w) \/ SAReserve(t, w) \/ SARefuse(t, w) \/ SACall(t, w) \/ SAFinish(t, w)
  \/ ReportAbortLatch(t)
  \/ DeliverCommit(t) \/ DeliverWaitDone(t) \/ DeliverDrive(t)
  \/ StopIntent(t) \/ StopExt(t) \/ StopAbort(t) \/ StopWaitDone(t) \/ StopConverge(t)
  \/ RecScan(t) \/ RecLock(t) \/ RcAfter(t)

Environment(t) ==
  \/ Create(t) \/ DeliverBegin(t) \/ StopBegin(t) \/ DeliverWaitTimeout(t) \/ StopWaitTimeout(t)
  \/ \E s \in Endings : Report(t, s)
  \/ ExecIdle(t)

Next ==
  \/ \E t \in Tickets : Internal(t) \/ Environment(t)
  \/ Crash \/ Restart \/ Reconcile

Fairness(TimersFair) ==
  /\ WF_vars(Restart) /\ WF_vars(Reconcile)
  /\ \A t \in Tickets :
       /\ WF_vars(PhStartCommit(t)) /\ WF_vars(PhAfter(t)) /\ WF_vars(PhDrive(t))
       /\ WF_vars(AbortLands(t)) /\ WF_vars(Settle(t)) /\ WF_vars(ReportAbortLatch(t))
       /\ \A w \in W : WF_vars(SACheck1(t, w)) /\ WF_vars(SAReserve(t, w)) /\ WF_vars(SARefuse(t, w))
                       /\ WF_vars(SACall(t, w)) /\ WF_vars(SAFinish(t, w))
       /\ WF_vars(DeliverCommit(t)) /\ WF_vars(DeliverWaitDone(t)) /\ WF_vars(DeliverDrive(t))
       \* V7 removes this fairness assumption without removing the timeout actions.
       /\ (~TimersFair \/ (WF_vars(DeliverWaitTimeout(t)) /\ WF_vars(StopWaitTimeout(t))))
       /\ WF_vars(StopIntent(t)) /\ WF_vars(StopExt(t)) /\ WF_vars(StopAbort(t)) /\ WF_vars(StopWaitDone(t)) /\ WF_vars(StopConverge(t))
       /\ WF_vars(RecScan(t)) /\ WF_vars(RecLock(t)) /\ WF_vars(RcAfter(t))

Spec == Init /\ [][Next]_vars
Sym == Permutations(Tickets)
FairSpec == Spec /\ Fairness(TRUE)
UnfairTimerSpec == Spec /\ Fairness(FALSE)

---------------------------------------------------------------------------
\* ===== Properties =====
TypeOK ==
  /\ \A t \in Tickets : np[t] \in 0..MaxPeriods /\ lock[t] \in {"free", "stop", "deliver", "rec"}
  /\ \A t \in Tickets, w \in W : pc[t][w] \in PCs
  /\ recCur \in Tickets \cup {"none"}

\* I1. Every period before the newest ended Completed or Dropped (at most one open period per Ticket).
OnePeriodOpen == \A t \in Tickets, p \in P : p < np[t] => pst[t][p] \in {"completed", "dropped"}
\* I2. A stopped Ticket never resumes.
StoppedNeverResumes == \A t \in Tickets, p \in P : (stopping[t][p] \/ pst[t][p] = "stopped") => p = np[t]
\* I3. No executor.start / deliver after the stop intent.
NoExecAfterStop == ~execAfterStop
\* I4. A period's result is relayed to Main at most once.
ResultRelayedOnce == \A t \in Tickets, p \in P : relays[t][p] <= 1
\* I5. At most maxSessions open Tickets have their Executor working.
SessionLimit == Cardinality({t \in Tickets : run[t] /\ IsOpen(t)}) <= MaxSessions
\* I5'. The same, not counting a Ticket whose stop intent committed (its extensionStop is under way).
SessionLimitExStopping == Cardinality({t \in Tickets : run[t] /\ IsOpen(t) /\ ~stopping[t][np[t]]}) <= MaxSessions
\* I6. executor.start is never called for a period that already ended.
NoStartAfterEnd == ~startEnded
\* I7. executor.start is never called for a period whose result is already recorded.
NoStartAfterDecided == ~startDecided
\* I8. stop answers "stopped" only when the period ended, its lane is sealed and the Executor stopped.
StopLeavesQuiet == ~stopNotQuiet
\* I9. A Ticket reads Completed/Dropped only with a result; an ended newest period has its lane sealed.
EndedLaneSealed == \A t \in Tickets : np[t] > 0 /\ Ended(Cur(t)) => ~laneLive[t]

\* Liveness (FairSpec)
StopConverges == \A t \in Tickets, p \in P : stopping[t][p] ~> pst[t][p] = "stopped"
DecidedEnds == \A t \in Tickets, p \in P : result[t][p] # "none" ~> Ended(pst[t][p])
OpenGetsStart == \A t \in Tickets, p \in P :
  pst[t][p] = "settle" ~> (startCalls[t][p] \/ hold[t][p] = "no" \/ stopping[t][p] \/ Ended(pst[t][p]))
StoppedGoesQuiet == \A t \in Tickets : (np[t] > 0 /\ Cur(t) = "stopped") ~> ~run[t]
LockFreed == \A t \in Tickets : lock[t] # "free" ~> lock[t] = "free"

\* Reachability probes: each must be VIOLATED (the situation is reachable).
ProbeResume == \A t \in Tickets : np[t] < 2
ProbeRefused == \A t \in Tickets, p \in P : hold[t][p] # "no"
ProbeRecoveredStop == \A t \in Tickets : ~(stopBy[t] = "rec" /\ stopPc[t] = "converge")
ProbeTwoRunning == Cardinality({t \in Tickets : run[t]}) < 2
ProbeCrashThenStart == ~(crashes > 0 /\ \E t \in Tickets : pc[t]["rc"] = "call")
ProbeDeliverDriven == \A t \in Tickets : driven[t] = {}
ProbeStopped == \A t \in Tickets, p \in P : pst[t][p] # "stopped"
ProbeStopTimeout == ~(\E t \in Tickets, p \in P : abortReq[t][p] /\ stopPc[t] = "none" /\ Open(pst[t][p]))
ProbeDeliverWait == \A t \in Tickets : delPc[t] # "wait"
ProbeSettleAfterCrash == ~(crashes > 0 /\ \E t \in Tickets, p \in P : pst[t][p] = "completed" /\ startCalls[t][p])

\* All safety invariants expected to hold (one TLC pass).
SafeSet == TypeOK /\ OnePeriodOpen /\ StoppedNeverResumes /\ NoExecAfterStop /\ StopLeavesQuiet /\ EndedLaneSealed
=============================================================================
