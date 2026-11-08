---------------------------- MODULE FanOut -----------------------------
(***************************************************************************)
(* Routing model for the fan-out experiment                                 *)
(* (.re0/iteration/v3-superagent-fanout/plan.md).                           *)
(*                                                                          *)
(* One Thread, the human messages on it, and the Tickets that follow it.    *)
(*   FanOut = FALSE   today's Pivot: Main decides every message (ADR 0002). *)
(*   FanOut = TRUE    a message on a Thread a LIVE Ticket follows goes to   *)
(*                    that Ticket's Executor; Main may only stop the work.  *)
(*                                                                          *)
(* Actions, each one core command or one Executor step:                     *)
(*   Receive          receive.ts: dedupe, fan-out, Main only when nobody    *)
(*                    live owns it                                          *)
(*   EvalStarts, MainCreates, MainDelivers, MainIgnores, MainStops,         *)
(*   EvalExpires      create-ticket.ts, deliver.ts, stop.ts                 *)
(*   ExecutorTakes    deliver's ledger, then the run (executor-context)     *)
(*   ExecutorReports  report.ts                                             *)
(*   RunEnds, SelfCheckReports  a run that ends without a Report is nudged  *)
(*                    and ends in `failed` (builtin-executor nudge loop)    *)
(*   ExecutorHandsBack  fan-out only: outside this Ticket, back to Main     *)
(*   TicketEnds       ready/dropped; unreported inputs are let go           *)
(*   Stall, WatchdogFinds, Crash, Recover                                   *)
(*                                                                          *)
(* Main and the Executors choose nondeterministically among what the guards *)
(* allow. The constants are the guards the code has today, or the ones the  *)
(* experiment proposes; run.sh removes each one in turn.                    *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Msg, Tk,
    MsgTyp,           \* [Msg -> {"work", "stop"}]
    MaxCrash,
    FanOut,           \* the experiment switch
    OwnerBlocksMain,  \* the core refuses create/deliver/ignore for an owned Trigger
    HandbackOnce,     \* a Ticket that handed a Trigger back cannot take it again
    ReleaseOnEnd,     \* a Ticket put to rest gives unreported inputs back to Main
    ReleaseOnStop,
    Watchdog,         \* a stalled Ticket is reported to a person
    WatchdogReleases, \* and what it held and never took goes back to Main too
    Deadline,         \* an Eval nobody decides expires and is recorded
    CanStall          \* a run can stop without ending

VARIABLES
    up, crashes,
    rcv,   \* [Msg -> BOOLEAN]           the Source delivered it
    reach, \* [Msg -> SUBSET Tk]         Tickets whose fan-out received it
    hb,    \* [Msg -> SUBSET Tk]         Tickets that handed it back
    inq,   \* [Msg -> {"no","pend","eval"}]  waits for a Main decision
    dec,   \* [Msg -> {"none","created","delivered","ignored","unavail","stopped"}]
    own,   \* [Msg -> SUBSET Tk]         Tickets holding it as an input now
    gave,  \* [Msg -> SUBSET Tk]         Tickets it was ever handed to (deliver's record)
    took,  \* [Msg -> SUBSET Tk]         Executors that took it into a run
    rep,   \* [Msg -> SUBSET Tk]         Tickets that reported after taking it
    st, endby,
    running, stalled

vars == <<up, crashes, rcv, reach, hb, inq, dec, own, gave, took, rep, st, endby, running, stalled>>

Decided == {"created", "delivered", "ignored", "unavail", "stopped"}
Live(k) == st[k] = "open"

TypeOK ==
    /\ up \in BOOLEAN /\ crashes \in 0..MaxCrash
    /\ rcv \in [Msg -> BOOLEAN]
    /\ reach \in [Msg -> SUBSET Tk] /\ hb \in [Msg -> SUBSET Tk]
    /\ inq \in [Msg -> {"no","pend","eval"}]
    /\ dec \in [Msg -> {"none","created","delivered","ignored","unavail","stopped"}]
    /\ own \in [Msg -> SUBSET Tk] /\ gave \in [Msg -> SUBSET Tk]
    /\ took \in [Msg -> SUBSET Tk] /\ rep \in [Msg -> SUBSET Tk]
    /\ st \in [Tk -> {"none","open","ended"}]
    /\ endby \in [Tk -> {"none","human","ready","dropped"}]
    /\ running \in [Tk -> BOOLEAN] /\ stalled \in [Tk -> BOOLEAN]

Init ==
    /\ up = TRUE /\ crashes = 0
    /\ rcv = [m \in Msg |-> FALSE] /\ reach = [m \in Msg |-> {}] /\ hb = [m \in Msg |-> {}]
    /\ inq = [m \in Msg |-> "no"] /\ dec = [m \in Msg |-> "none"]
    /\ own = [m \in Msg |-> {}] /\ gave = [m \in Msg |-> {}]
    /\ took = [m \in Msg |-> {}] /\ rep = [m \in Msg |-> {}]
    /\ st = [k \in Tk |-> "none"] /\ endby = [k \in Tk |-> "none"]
    /\ running = [k \in Tk |-> FALSE] /\ stalled = [k \in Tk |-> FALSE]

Followers == {k \in Tk : Live(k) \/ (st[k] = "ended" /\ endby[k] # "human")}

(******************************** receive ***********************************)
Receive(m) ==
    /\ up /\ ~rcv[m]
    /\ LET R == Followers
           O == IF FanOut THEN {k \in R : Live(k)} ELSE {}
       IN /\ rcv'   = [rcv EXCEPT ![m] = TRUE]
          /\ reach' = [reach EXCEPT ![m] = R]
          /\ own'   = [own EXCEPT ![m] = O]
          /\ gave'  = [gave EXCEPT ![m] = O]
          \* Main decides when nobody took it; otherwise it is told only.
          /\ inq'   = [inq EXCEPT ![m] = IF O = {} THEN "pend" ELSE "no"]
    /\ UNCHANGED <<up, crashes, hb, dec, took, rep, st, endby, running, stalled>>

(************************** the Main Session ********************************)
Decidable(m) ==
    /\ rcv[m] /\ dec[m] = "none"
    /\ \/ inq[m] = "eval"
       \/ own[m] # {} /\ ~OwnerBlocksMain     \* the guard removed: Main may act on an owned message

MainCreates(m, k) ==
    /\ up /\ Decidable(m) /\ st[k] = "none"
    /\ st'   = [st EXCEPT ![k] = "open"]
    /\ own'  = [own EXCEPT ![m] = @ \cup {k}]
    /\ gave' = [gave EXCEPT ![m] = @ \cup {k}]
    /\ dec'  = [dec EXCEPT ![m] = "created"]
    /\ inq'  = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, took, rep, endby, running, stalled>>

\* deliver: once per Trigger and Ticket; an ended Ticket a person did not stop reopens.
MainDelivers(m, k) ==
    /\ up /\ Decidable(m) /\ st[k] # "none"
    /\ ~(st[k] = "ended" /\ endby[k] = "human")
    /\ ~(HandbackOnce /\ k \in hb[m])
    /\ k \notin gave[m]
    /\ own'   = [own EXCEPT ![m] = @ \cup {k}]
    /\ gave'  = [gave EXCEPT ![m] = @ \cup {k}]
    /\ dec'   = [dec EXCEPT ![m] = "delivered"]
    /\ inq'   = [inq EXCEPT ![m] = "no"]
    /\ st'    = [st EXCEPT ![k] = "open"]
    /\ endby' = [endby EXCEPT ![k] = "none"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, took, rep, running, stalled>>

MainIgnores(m) ==
    /\ up /\ Decidable(m)
    /\ dec' = [dec EXCEPT ![m] = "ignored"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, own, gave, took, rep, st, endby, running, stalled>>

EvalStarts(m) ==
    /\ up /\ inq[m] = "pend"
    /\ inq' = [inq EXCEPT ![m] = "eval"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, dec, own, gave, took, rep, st, endby, running, stalled>>

EvalExpires(m) ==
    /\ Deadline /\ up /\ rcv[m] /\ dec[m] = "none" /\ inq[m] = "eval"
    /\ dec' = [dec EXCEPT ![m] = "unavail"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, own, gave, took, rep, st, endby, running, stalled>>

(************************** Tickets ending **********************************)
\* A Ticket that ends or is stopped holds nothing.
OwnAfterEnd(k) == [m \in Msg |-> own[m] \ {k}]
\* What no Report of it covers, and nobody else holds, goes back to Main undecided.
Requeue(m, k) == k \notin rep[m] /\ (own[m] \ {k}) = {} /\ dec[m] \in {"none", "delivered"}
InqAfterEnd(k) == [m \in Msg |-> IF Requeue(m, k) THEN "pend" ELSE inq[m]]
DecAfterEnd(k) == [m \in Msg |-> IF Requeue(m, k) THEN "none" ELSE dec[m]]

MainStops(m, k) ==
    /\ up /\ MsgTyp[m] = "stop" /\ rcv[m] /\ dec[m] = "none" /\ Live(k)
    /\ k \in own[m] \/ inq[m] = "eval"
    /\ st'      = [st EXCEPT ![k] = "ended"]
    /\ endby'   = [endby EXCEPT ![k] = "human"]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ stalled' = [stalled EXCEPT ![k] = FALSE]
    /\ IF ReleaseOnStop
       THEN /\ own' = OwnAfterEnd(k)
            /\ inq' = [InqAfterEnd(k) EXCEPT ![m] = "no"]
            /\ dec' = [DecAfterEnd(k) EXCEPT ![m] = "stopped"]
       ELSE /\ own' = [own EXCEPT ![m] = @ \ {k}]
            /\ inq' = [inq EXCEPT ![m] = "no"]
            /\ dec' = [dec EXCEPT ![m] = "stopped"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, gave, took, rep>>

TicketEnds(k, by) ==
    /\ up /\ Live(k) /\ by \in {"ready", "dropped"}
    /\ st'      = [st EXCEPT ![k] = "ended"]
    /\ endby'   = [endby EXCEPT ![k] = by]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ stalled' = [stalled EXCEPT ![k] = FALSE]
    \* ready/dropped is the Report its run sends, so it settles what the run took
    /\ rep' = [m \in Msg |-> IF k \in took[m] THEN rep[m] \cup {k} ELSE rep[m]]
    /\ IF ReleaseOnEnd
       THEN /\ own' = OwnAfterEnd(k) /\ inq' = InqAfterEnd(k) /\ dec' = DecAfterEnd(k)
       ELSE UNCHANGED <<own, inq, dec>>
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, gave, took>>

(*************************** the Executor ***********************************)
ExecutorTakes(m, k) ==
    /\ up /\ Live(k) /\ k \in own[m] /\ k \notin took[m] /\ ~stalled[k]
    /\ took'    = [took EXCEPT ![m] = @ \cup {k}]
    /\ running' = [running EXCEPT ![k] = TRUE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, gave, rep, st, endby, stalled>>

ExecutorReports(m, k) ==
    /\ up /\ Live(k) /\ k \in took[m] /\ k \notin rep[m]
    /\ rep' = [rep EXCEPT ![m] = @ \cup {k}]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, gave, took, st, endby, running, stalled>>

RunEnds(k) ==
    /\ up /\ running[k]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, gave, took, rep, st, endby, stalled>>

\* The self-check nudges a run that ended without a Report, and it ends in `failed`.
SelfCheckReports(k) ==
    /\ up /\ ~running[k] /\ Live(k)
    /\ \E m \in Msg : k \in took[m] /\ k \notin rep[m]
    /\ rep' = [m \in Msg |-> IF k \in took[m] /\ k \notin rep[m] THEN rep[m] \cup {k} ELSE rep[m]]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, gave, took, st, endby, running, stalled>>

\* Fan-out: outside this Ticket. With nobody left, Main decides it from the start.
ExecutorHandsBack(m, k) ==
    /\ up /\ Live(k) /\ k \in own[m] /\ k \notin took[m]
    /\ ~(HandbackOnce /\ k \in hb[m])
    /\ hb'  = [hb EXCEPT ![m] = @ \cup {k}]
    /\ own' = [own EXCEPT ![m] = @ \ {k}]
    /\ inq' = [inq EXCEPT ![m] = IF (own[m] \ {k}) = {} THEN "pend" ELSE @]
    /\ dec' = [dec EXCEPT ![m] = IF (own[m] \ {k}) = {} THEN "none" ELSE @]
    /\ UNCHANGED <<up, crashes, rcv, reach, gave, took, rep, st, endby, running, stalled>>

(*********************** faults and the environment *************************)
Crash ==
    /\ up /\ crashes < MaxCrash
    /\ up' = FALSE /\ crashes' = crashes + 1
    /\ stalled' = [k \in Tk |-> FALSE]
    /\ UNCHANGED <<rcv, reach, hb, inq, dec, own, gave, took, rep, st, endby, running>>

Recover ==
    /\ ~up /\ up' = TRUE
    /\ UNCHANGED <<crashes, rcv, reach, hb, inq, dec, own, gave, took, rep, st, endby, running, stalled>>

Stall(k) ==
    /\ CanStall /\ up /\ running[k] /\ ~stalled[k]
    /\ stalled' = [stalled EXCEPT ![k] = TRUE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, gave, took, rep, st, endby, running>>

\* A person is told (the Report a Watchdog raises). Whether what the Ticket held and
\* never took comes back to Main is the design question the switch names.
WatchdogFinds(k) ==
    /\ Watchdog /\ up /\ stalled[k]
    /\ stalled' = [stalled EXCEPT ![k] = FALSE]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ rep' = [m \in Msg |-> IF k \in took[m] THEN rep[m] \cup {k} ELSE rep[m]]
    /\ IF WatchdogReleases
       THEN /\ own' = OwnAfterEnd(k) /\ inq' = InqAfterEnd(k) /\ dec' = DecAfterEnd(k)
       ELSE UNCHANGED <<own, inq, dec>>
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, gave, took, st, endby>>

Next ==
    \/ Crash \/ Recover
    \/ \E m \in Msg : Receive(m) \/ MainIgnores(m) \/ EvalStarts(m) \/ EvalExpires(m)
    \/ \E m \in Msg, k \in Tk : MainCreates(m, k) \/ MainDelivers(m, k) \/ MainStops(m, k)
                                \/ ExecutorTakes(m, k) \/ ExecutorReports(m, k) \/ ExecutorHandsBack(m, k)
    \/ \E k \in Tk : RunEnds(k) \/ SelfCheckReports(k) \/ Stall(k) \/ WatchdogFinds(k)
    \/ \E k \in Tk, by \in {"ready", "dropped"} : TicketEnds(k, by)

(***************************************************************************)
(* TLC reads fairness only from literal WF/SF conjuncts of the SPECIFICATION,*)
(* not from behind a name and not from under \A, so every message and Ticket *)
(* of the configs is named here. FanOutMC asserts those are the constants,   *)
(* so another config fails loudly instead of passing a weaker check.         *)
(* Main, a crash and a stall are NOT fair: what a person did not decide,     *)
(* did not happen.                                                           *)
(***************************************************************************)
Spec ==
    /\ Init /\ [][Next]_vars
    /\ WF_vars(Recover)
    /\ WF_vars(EvalStarts(1)) /\ WF_vars(EvalExpires(1))
    /\ WF_vars(EvalStarts(2)) /\ WF_vars(EvalExpires(2))
    /\ WF_vars(RunEnds(1)) /\ WF_vars(SelfCheckReports(1)) /\ WF_vars(WatchdogFinds(1))
    /\ WF_vars(RunEnds(2)) /\ WF_vars(SelfCheckReports(2)) /\ WF_vars(WatchdogFinds(2))
    /\ SF_vars(ExecutorTakes(1, 1)) /\ SF_vars(ExecutorTakes(1, 2))
    /\ SF_vars(ExecutorTakes(2, 1)) /\ SF_vars(ExecutorTakes(2, 2))

SafeSpec == Init /\ [][Next]_vars

(*************************** promises ***************************************)
\* Every message that arrived is in someone's hands: waiting for Main, decided,
\* held by a Ticket, or reported on.
CustodyKept == \A m \in Msg : rcv[m] => (inq[m] # "no" \/ dec[m] # "none" \/ own[m] # {} \/ rep[m] # {})

\* A message a Ticket holds is not also waiting for Main, and Main does not ignore
\* it. (Main creating a second Ticket from one message is legitimate: an index
\* separates several pieces of work one message asks for.)
NoDoubleRouting == \A m \in Msg : own[m] # {} => /\ inq[m] = "no" /\ dec[m] # "ignored"

StoppedHoldsNothing == \A k \in Tk, m \in Msg : (st[k] = "ended" /\ endby[k] = "human") => k \notin own[m]

StoppedStaysStopped ==
    [][\A k \in Tk : (st[k] = "ended" /\ endby[k] = "human") => (st'[k] = "ended" /\ endby'[k] = "human")]_vars

\* A Ticket that handed a Trigger back never took it up.
HandedBackNotTaken == \A m \in Msg, k \in Tk : k \in hb[m] => k \notin took[m]

Settled(m) == dec[m] \in Decided \/ \E k \in Tk : k \in rep[m]
AllSettled == \A m \in Msg : rcv[m] ~> Settled(m)

NoSilentStall == \A k \in Tk : [](stalled[k] => <>(~stalled[k] \/ st[k] = "ended"))

(*********** reachability probes: each must be VIOLATED (reachable) ********)
NotReach_FanOutOwned   == \A m \in Msg : own[m] = {}
NotReach_TwoOwners     == \A m \in Msg : Cardinality(own[m]) < 2
NotReach_Handback      == \A m \in Msg : hb[m] = {}
NotReach_HandbackTwice == \A m \in Msg : Cardinality(hb[m]) < 2
NotReach_Release       == \A m \in Msg : ~(\E k \in Tk : k \in rep[m] /\ k \notin own[m])
NotReach_Stalled       == \A k \in Tk : ~stalled[k]
NotReach_Stopped       == \A m \in Msg : dec[m] # "stopped"
NotReach_Unavail       == \A m \in Msg : dec[m] # "unavail"
NotReach_Ignored       == \A m \in Msg : dec[m] # "ignored"
=============================================================================
