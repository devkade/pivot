---------------------------- MODULE FanOut -----------------------------
(***************************************************************************)
(* Routing model for the fan-out experiment                                 *)
(* (.re0/iteration/v3-superagent-fanout/plan.md).                           *)
(*                                                                          *)
(* One Thread, the human messages on it, and the Tickets that follow it.    *)
(*   FanOut = FALSE   today's Pivot: every message is relayed to the Main   *)
(*                    Session, which decides (ADR 0002).                    *)
(*   FanOut = TRUE    a message on a Thread a LIVE Ticket follows goes to   *)
(*                    that Ticket's Executor; Main is told and may only     *)
(*                    stop the work.                                         *)
(*                                                                          *)
(* Actions, each one core command or one Executor step:                     *)
(*   Receive            receive.ts: dedupe, fan-out, Main only when nobody  *)
(*                      live owns it                                        *)
(*   EvalStarts, MainCreates, MainDelivers, MainIgnores, MainStops          *)
(*                      create-ticket.ts, deliver.ts, stop.ts               *)
(*   EvalExpires        an Eval nobody decides, recorded (the 2nd-milestone  *)
(*                      piece this experiment anticipates)                  *)
(*   ExecutorTakes      deliver's ledger, then the run (executor-context)   *)
(*   SelfCheckReports   a run that ends without a Report is nudged and ends *)
(*                      in `failed` (builtin-executor nudge loop)           *)
(*   ExecutorHandsBack  fan-out only: outside this Ticket, back to Main     *)
(*   TicketEnds         report ready/dropped; unreported inputs are let go  *)
(*   Stall, WatchdogFinds  a run that never reports, and what finds it      *)
(*                                                                          *)
(* Main and the Executors are nondeterministic choosers: they may pick any  *)
(* allowed outcome. The constants below are the guards the code has today   *)
(* or the experiment proposes; each has a removal check in run.sh.         *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Msg, Tk,
    MsgTyp,           \* [Msg -> {"work", "stop"}]
    MaxCrash,
    FanOut,           \* the experiment switch
    OwnerBlocksMain,  \* the core refuses create/deliver/ignore for an owned Trigger
    HandbackOnce,     \* a Ticket that handed a Trigger back cannot take it again
    ReleaseOnEnd,     \* putting a Ticket to rest gives unreported inputs back to Main
    ReleaseOnStop,
    Watchdog,         \* a stalled Ticket is reported to a person
    Deadline,         \* an Eval nobody decides expires and is recorded
    CanStall          \* a run can stop without ending

VARIABLES
    up, crashes, rcv, reach, hb, inq, dec, own, took, rep, st, endby, running, stalled
vars == <<up, crashes, rcv, reach, hb, inq, dec, own, took, rep, st, endby, running, stalled>>

Decided  == {"created", "delivered", "ignored", "unavail", "stopped"}
Live(k)  == st[k] = "open"

TypeOK ==
    /\ up \in BOOLEAN /\ crashes \in 0..MaxCrash
    /\ rcv \in [Msg -> BOOLEAN]
    /\ reach \in [Msg -> SUBSET Tk] /\ hb \in [Msg -> SUBSET Tk]
    /\ inq \in [Msg -> {"no","pend","eval"}]
    /\ dec \in [Msg -> {"none","created","delivered","ignored","unavail","stopped"}]
    /\ own \in [Msg -> SUBSET Tk] /\ took \in [Msg -> SUBSET Tk] /\ rep \in [Msg -> SUBSET Tk]
    /\ st \in [Tk -> {"none","open","ended"}]
    /\ endby \in [Tk -> {"none","human","ready","dropped"}]
    /\ running \in [Tk -> BOOLEAN] /\ stalled \in [Tk -> BOOLEAN]

Init ==
    /\ up = TRUE /\ crashes = 0
    /\ rcv = [m \in Msg |-> FALSE] /\ reach = [m \in Msg |-> {}] /\ hb = [m \in Msg |-> {}]
    /\ inq = [m \in Msg |-> "no"] /\ dec = [m \in Msg |-> "none"]
    /\ own = [m \in Msg |-> {}] /\ took = [m \in Msg |-> {}] /\ rep = [m \in Msg |-> {}]
    /\ st = [k \in Tk |-> "none"] /\ endby = [k \in Tk |-> "none"]
    /\ running = [k \in Tk |-> FALSE] /\ stalled = [k \in Tk |-> FALSE]

\* Tickets a message may still reach: live ones and ended ones a person did not stop.
Followers == {k \in Tk : Live(k) \/ (st[k] = "ended" /\ endby[k] # "human")}
\* Under fan-out, the live followers take it at receive time.
Takers == IF FanOut THEN {k \in Followers : Live(k)} ELSE {}

(******************************** receive ***********************************)
Receive(m) ==
    /\ up /\ ~rcv[m]
    /\ LET R == Followers
           O == Takers
       IN /\ rcv'   = [rcv EXCEPT ![m] = TRUE]
          /\ reach' = [reach EXCEPT ![m] = R]
          /\ own'   = [own EXCEPT ![m] = O]
          \* Main decides when nobody took it; otherwise it is told only.
          /\ inq'   = [inq EXCEPT ![m] = IF O = {} THEN "pend" ELSE "no"]
    /\ UNCHANGED <<up, crashes, hb, dec, took, rep, st, endby, running, stalled>>

(************************** the Main Session ********************************)
Decidable(m) ==
    /\ rcv[m] /\ dec[m] = "none"
    /\ \/ inq[m] = "eval"
       \/ own[m] # {} /\ ~OwnerBlocksMain     \* the guard removed: Main reachable on an owned message

MainCreates(m, k) ==
    /\ up /\ Decidable(m) /\ st[k] = "none"
    /\ st'  = [st EXCEPT ![k] = "open"]
    /\ own' = [own EXCEPT ![m] = @ \cup {k}]
    /\ dec' = [dec EXCEPT ![m] = "created"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, took, rep, endby, running, stalled>>

\* deliver: an open Ticket takes it; an ended one a person did not stop reopens.
MainDelivers(m, k) ==
    /\ up /\ Decidable(m) /\ st[k] # "none"
    /\ ~(st[k] = "ended" /\ endby[k] = "human")
    /\ ~(HandbackOnce /\ k \in hb[m])
    /\ own'   = [own EXCEPT ![m] = @ \cup {k}]
    /\ dec'   = [dec EXCEPT ![m] = "delivered"]
    /\ inq'   = [inq EXCEPT ![m] = "no"]
    /\ st'    = [st EXCEPT ![k] = "open"]
    /\ endby' = [endby EXCEPT ![k] = "none"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, took, rep, running, stalled>>

MainIgnores(m) ==
    /\ up /\ Decidable(m)
    /\ dec' = [dec EXCEPT ![m] = "ignored"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, own, took, rep, st, endby, running, stalled>>

EvalStarts(m) ==
    /\ up /\ inq[m] = "pend"
    /\ inq' = [inq EXCEPT ![m] = "eval"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, dec, own, took, rep, st, endby, running, stalled>>

EvalExpires(m) ==
    /\ Deadline /\ up /\ rcv[m] /\ dec[m] = "none" /\ inq[m] = "eval"
    /\ dec' = [dec EXCEPT ![m] = "unavail"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, own, took, rep, st, endby, running, stalled>>

Loose(k) == {m \in Msg : k \in own[m] /\ k \notin rep[m] /\ k \notin hb[m] /\ dec[m] # "stopped"}
OwnAfterEnd(k) == [m \in Msg |-> IF m \in Loose(k) THEN own[m] \ {k} ELSE own[m]]
\* Released with nobody else holding it and no decision that a Ticket exists (fan-out
\* leaves none, the Main path leaves "delivered"): it is Main's to decide again.
Requeue(m, k) == m \in Loose(k) /\ (own[m] \ {k}) = {} /\ dec[m] \in {"none", "delivered"}
InqAfterEnd(k) == [m \in Msg |-> IF Requeue(m, k) THEN "pend" ELSE inq[m]]
DecAfterEnd(k) == [m \in Msg |-> IF Requeue(m, k) THEN "none" ELSE dec[m]]

\* A stop a person asked for, on a message a Ticket owns or on one Main is deciding.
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
    /\ UNCHANGED <<up, crashes, rcv, hb, reach, took, rep>>

(*************************** the Executor ***********************************)
\* The ledger hands an owned input to the Ticket's run.
ExecutorTakes(m, k) ==
    /\ up /\ Live(k) /\ k \in own[m] /\ k \notin took[m] /\ ~stalled[k]
    /\ took'    = [took EXCEPT ![m] = @ \cup {k}]
    /\ running' = [running EXCEPT ![k] = TRUE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, rep, st, endby, stalled>>

\* A run that ended without a Report: the Executor's self-check nudges it and it
\* reports failed. This is what keeps a quiet run from holding an input forever.
SelfCheckReports(k) ==
    /\ up /\ ~running[k] /\ Live(k)
    /\ \E m \in Msg : k \in took[m] /\ k \notin rep[m]
    /\ rep' = [m \in Msg |-> IF k \in took[m] /\ k \notin rep[m] THEN rep[m] \cup {k} ELSE rep[m]]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, took, st, endby, running, stalled>>

ExecutorReports(m, k) ==
    /\ up /\ Live(k) /\ k \in took[m] /\ k \notin rep[m]
    /\ rep' = [rep EXCEPT ![m] = @ \cup {k}]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, took, st, endby, running, stalled>>

RunEnds(k) ==
    /\ up /\ running[k]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, took, rep, st, endby, stalled>>

\* Fan-out: outside this Ticket. It goes back to Main when nobody else holds it.
ExecutorHandsBack(m, k) ==
    /\ up /\ Live(k) /\ k \in own[m] /\ k \notin took[m]
    /\ ~(HandbackOnce /\ k \in hb[m])
    /\ hb'  = [hb EXCEPT ![m] = @ \cup {k}]
    /\ own' = [own EXCEPT ![m] = @ \ {k}]
    \* With no owner left it is Main's to decide again, from the beginning.
    /\ inq' = [inq EXCEPT ![m] = IF (own[m] \ {k}) = {} THEN "pend" ELSE @]
    /\ dec' = [dec EXCEPT ![m] = IF (own[m] \ {k}) = {} THEN "none" ELSE @]
    /\ UNCHANGED <<up, crashes, rcv, reach, took, rep, st, endby, running, stalled>>

(********************** ending: what a Ticket lets go of *******************)
\* Inputs this Ticket took or holds that no Report covered go back to Main.
TicketEnds(k, by) ==
    /\ up /\ Live(k) /\ by \in {"ready", "dropped"}
    /\ st'      = [st EXCEPT ![k] = "ended"]
    /\ endby'   = [endby EXCEPT ![k] = by]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ stalled' = [stalled EXCEPT ![k] = FALSE]
    /\ IF ReleaseOnEnd
       THEN /\ own' = OwnAfterEnd(k) /\ inq' = InqAfterEnd(k) /\ dec' = DecAfterEnd(k)
       ELSE UNCHANGED <<own, inq, dec>>
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, took, rep>>

(************************* faults and the environment ***********************)
Crash ==
    /\ up /\ crashes < MaxCrash
    /\ up' = FALSE /\ crashes' = crashes + 1
    /\ stalled' = [k \in Tk |-> FALSE]
    /\ UNCHANGED <<rcv, reach, hb, inq, dec, own, took, rep, st, endby, running>>

Recover ==
    /\ ~up /\ up' = TRUE
    /\ UNCHANGED <<crashes, rcv, reach, hb, inq, dec, own, took, rep, st, endby, running, stalled>>

\* A run that never ends: no Report, no turn end, nothing.
Stall(k) ==
    /\ CanStall /\ up /\ running[k] /\ ~stalled[k]
    /\ stalled' = [stalled EXCEPT ![k] = TRUE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, took, rep, st, endby, running>>

\* A person is told (the Report the Watchdog raises), so nothing stays silent.
WatchdogFinds(k) ==
    /\ Watchdog /\ up /\ stalled[k]
    /\ stalled' = [stalled EXCEPT ![k] = FALSE]
    /\ running' = [running EXCEPT ![k] = FALSE]
    /\ rep' = [m \in Msg |-> IF k \in took[m] THEN rep[m] \cup {k} ELSE rep[m]]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, own, took, st, endby>>

Next ==
    \/ Crash \/ Recover
    \/ \E m \in Msg : Receive(m) \/ MainIgnores(m) \/ EvalStarts(m) \/ EvalExpires(m)
    \/ \E m \in Msg, k \in Tk : MainCreates(m, k) \/ MainDelivers(m, k) \/ MainStops(m, k)
                                \/ ExecutorTakes(m, k) \/ ExecutorReports(m, k) \/ ExecutorHandsBack(m, k)
    \/ \E k \in Tk : RunEnds(k) \/ SelfCheckReports(k) \/ Stall(k) \/ WatchdogFinds(k)
    \/ \E k \in Tk, by \in {"ready", "dropped"} : TicketEnds(k, by)

Fairness ==
    /\ WF_vars(Recover)
    /\ \A m \in Msg : WF_vars(EvalStarts(m)) /\ WF_vars(EvalExpires(m))
    /\ \A k \in Tk : WF_vars(RunEnds(k)) /\ WF_vars(SelfCheckReports(k)) /\ WF_vars(WatchdogFinds(k))

Spec     == Init /\ [][Next]_vars /\ Fairness
SafeSpec == Init /\ [][Next]_vars

(*************************** promises ***************************************)
CustodyKept == \A m \in Msg : rcv[m] => (inq[m] # "no" \/ dec[m] # "none" \/ own[m] # {})

\* A message a Ticket holds is not also waiting for a Main decision, and Main does
\* not ignore it: ignoring an owned message drops work a Ticket is doing.
\* (Main creating a second Ticket from one message is legitimate: an index
\* separates several pieces of work that one message asks for.)
NoDoubleRouting ==
    \A m \in Msg : own[m] # {} => /\ inq[m] = "no"
                                  /\ dec[m] # "ignored"

\* A stopped Ticket holds nothing it has not reported. The exception is not a
\* weakening of the promise ("takes nothing, ever"): a settled input cannot be
\* worked on again, and fan-out leaves `dec` at "none" for a reported message,
\* so dropping its ownership would break CustodyKept. What must never happen is
\* an *unreported* input still owned after a stop.
StoppedHoldsNothing ==
    \A k \in Tk, m \in Msg : (st[k] = "ended" /\ endby[k] = "human" /\ k \in own[m]) => k \in rep[m]

StoppedStaysStopped ==
    [][\A k \in Tk : (st[k] = "ended" /\ endby[k] = "human") => (st'[k] = "ended" /\ endby'[k] = "human")]_vars

\* A Trigger a Ticket handed back is never taken by that Ticket again. The
\* invariant must not mention HandbackOnce: that constant is the guard whose
\* removal the mutation check removes, and an invariant guarded by it would
\* become vacuously true exactly in that run.
HandedBackNotTaken == \A m \in Msg, k \in Tk : k \in hb[m] => k \notin took[m]

\* every message finally leaves the system's hands: decided, or reported on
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
