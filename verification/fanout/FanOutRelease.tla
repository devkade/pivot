-------------------------- MODULE FanOutRelease ---------------------------
(***************************************************************************)
(* Where a fan-out Trigger ends up, read off the records the code actually  *)
(* keeps. `FanOut.tla` asks whether the routing protocol is sound; this one  *)
(* asks the question five rounds of verification kept re-opening at a new    *)
(* site (F3b, F4b, F4c, F4d, F4e):                                           *)
(*                                                                           *)
(*   a Trigger must end in exactly one place, the Ticket's Executor or the    *)
(*   Main Session, and the decision to release it to Main is taken at four    *)
(*   sites from three different records.                                      *)
(*                                                                           *)
(* The records, each one a document in `core/src/docs.ts`:                    *)
(*   disp, delv, hb, fact   TriggerDoc.disposition / .delivered[] / its       *)
(*                          `handback` / the PROPOSED write-once `answered`.  *)
(*                          Session scope: survives a period's terminal seal. *)
(*   pend                   TicketThreadsDoc.pending, the session-scoped      *)
(*                          reverse index receive.ts writes in the same       *)
(*                          commit as the Disposition (F4b).                  *)
(*   led                    TicketStateDoc.deliveries, the period's ledger.   *)
(*                          TASK scope: Durable retires it at the seal, which *)
(*                          is why a faulted period cannot release from it    *)
(*                          (F3b) and why this model clears it at every end.  *)
(*   res                    TicketInput.resume's Trigger: deliver.ts's        *)
(*                          resumed branch (~203-238) bakes the text into a   *)
(*                          new period and writes NO ledger entry (F4e).      *)
(*                                                                           *)
(* The model's own ground truth, which no document holds:                     *)
(*   took    what this period's Executor was actually handed.                 *)
(*   ansd    a period that had it ended on its own Report: answered.          *)
(*   relayed a card about it reached the Main Session.                        *)
(* `ExactlyOnePlace` is stated over those three, never over the documents, so *)
(* a rule that keeps its own books tidy while losing the Trigger still fails. *)
(*                                                                           *)
(* One Thread, one Ticket, its periods one after another (only the newest     *)
(* exists, as in Durable), and the Triggers of `Trg`. The constants are the   *)
(* guards the code has today and the ones the proposal adds; run.sh removes   *)
(* each in turn.                                                              *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Trg,              \* the Triggers modelled one by one (other work is abstracted; see OtherResume)
    MaxPeriod,        \* how many periods the Ticket may have
    MaxCrash,
    CanResume,        \* the Ticket may be Resumed with other work after a period ended (ordinary Pivot)
    CanResumeHandover,\* a fan-out hand-over may land on deliver's resumed branch (F4e's seed)
    CanStop,          \* a person may stop the Ticket
    CanRetrySwitch,   \* a person may move the Ticket to another Executor while a period is open (F4f)
    CanFaultAfterReport, \* the seal of a period whose Report is already recorded can itself fault (F4g)
    CanHandback,      \* an Executor may hand a Trigger back
    CanFaultRelease,  \* Recovery's releaseFaultedTriggers runs at boot
    \* guards the code has today, each one a landed fix
    IndexAtReceive,   \* F4b: receive.ts writes the `pending` key in the Disposition's own commit
    LandedCheck,      \* F4c/F4d: deliverLanded, so a post-commit failure is not read as a refusal
    SettlePrune,      \* F3b: the `completed` settle prunes the keys its own ledger names
    ResumeSuppress,   \* F2d: a release marks the period's baked-in resume text inert
    \* the PROPOSED rule
    TerminalFact,     \* the settle that completes a period writes `answered` on every Trigger it answered
    MarkResume,       \* ... including the one its own TicketInput.resume carries (the amendment)
    TriggerDecides,   \* releaseRecord itself allows a release only on ticket-owned, not answered, not handed back
    IndexDiscovery,   \* stop looks for candidates in the index too, not only in its period's ledger
    \* the F4f fix, both halves
    FactOnOwnReport,  \* only an ending that is the period's own Report writes the fact; a switch's `dropped` is not one
    SwitchReleases,   \* the switch releases what its period still held, in the same commit that ends it
    \* the F4g fix
    FactAtReport      \* the fact is written by the commit that records the Report, not by the seal that follows it

NoTrg == 0
TrgOpt == Trg \cup {NoTrg}

VARIABLES
    up, crashes, phase,
    rcvd, disp, delv, hb, fact, relayed, ansd, inflight,
    pend,
    pst, endedBy, nper, led, res, sup, took, started, result, switched,
    dup

sysV == <<up, crashes, phase>>
trgV == <<rcvd, disp, delv, hb, fact, relayed, ansd, inflight>>
perV == <<pst, endedBy, nper, led, res, sup, took, started, result, switched>>
vars == <<sysV, trgV, pend, perV, dup>>

TypeOK ==
    /\ up \in BOOLEAN /\ crashes \in 0..MaxCrash
    /\ phase \in {"run", "down", "assign", "handover", "fault"}
    /\ rcvd \in [Trg -> BOOLEAN] /\ disp \in [Trg -> {"none", "main", "ticket"}]
    /\ delv \in [Trg -> BOOLEAN] /\ hb \in [Trg -> BOOLEAN] /\ fact \in [Trg -> BOOLEAN]
    /\ relayed \in [Trg -> BOOLEAN] /\ ansd \in [Trg -> BOOLEAN] /\ inflight \in [Trg -> BOOLEAN]
    /\ pend \in SUBSET Trg
    /\ pst \in {"none", "open", "ended"} /\ endedBy \in {"none", "completed", "faulted", "stopped"}
    /\ nper \in 0..MaxPeriod /\ led \in SUBSET Trg /\ res \in TrgOpt
    /\ sup \in BOOLEAN /\ took \in SUBSET Trg /\ started \in BOOLEAN /\ result \in BOOLEAN
    /\ switched \in BOOLEAN
    /\ dup \in BOOLEAN

Init ==
    /\ up = TRUE /\ crashes = 0 /\ phase = "run"
    /\ rcvd = [t \in Trg |-> FALSE] /\ disp = [t \in Trg |-> "none"]
    /\ delv = [t \in Trg |-> FALSE] /\ hb = [t \in Trg |-> FALSE] /\ fact = [t \in Trg |-> FALSE]
    /\ relayed = [t \in Trg |-> FALSE] /\ ansd = [t \in Trg |-> FALSE] /\ inflight = [t \in Trg |-> FALSE]
    /\ pend = {}
    /\ pst = "none" /\ endedBy = "none" /\ nper = 0 /\ led = {} /\ res = NoTrg
    /\ sup = FALSE /\ took = {} /\ started = FALSE /\ result = FALSE /\ switched = FALSE
    /\ dup = FALSE

Live     == up /\ phase = "run"
Open     == pst = "open"
Suppressed == ResumeSuppress /\ sup
\* What the start phase (ticket-task.ts) and Recovery hand this period's Executor: its ledger, plus the Trigger its
\* own `TicketInput.resume` carries unless a release marked that text inert (`resumeSuppressed`, F2d).
Inbox    == led \cup (IF res # NoTrg /\ ~Suppressed THEN {res} ELSE {})

(************************* the release decision *****************************)
\* The PROPOSED rule, read off the Trigger's own session-scoped record and nothing else.
RuleOK(t) == disp[t] = "ticket" /\ ~fact[t] /\ ~hb[t]

\* stop.ts's releaseStranded walks the open period's ledger; the proposal adds the index as a second place to look,
\* because a Trigger deliver baked into `TicketInput.resume` never reaches that ledger at all.
StopOK(t) == IF TriggerDecides THEN RuleOK(t) ELSE delv[t] /\ ~hb[t]
StopSet   == {t \in Trg : (t \in led \/ (IndexDiscovery /\ t \in pend)) /\ StopOK(t)}

\* Every release through handback.ts's releaseRecord stamps the delivery entry it cancels with `handback`, whoever
\* called it (an Executor, stop's sweep, Recovery), and that stamp is what keeps a second release away. A hand-over a
\* crash stopped before `deliver` committed has no entry to stamp (F4b), which is why this is conditional.
Stamped(S) == [u \in Trg |-> hb[u] \/ (u \in S /\ delv[u])]

\* recovery.ts's releasePendingKey walks `pending`: a key the rule refuses is pruned with no relay (stale), the rest
\* go back to Main. Under the current rule "stale" means the Trigger no longer names this Ticket or was handed back.
PendOK(t) == IF TriggerDecides THEN RuleOK(t) ELSE disp[t] = "ticket" /\ ~hb[t]
PendSet   == {t \in Trg : t \in pend /\ PendOK(t)}

(******************************* receive.ts *********************************)
\* A live Ticket follows the Thread, so fan-out hands the Trigger to it: the Disposition and (F4b) the index key land
\* in one commit, and the `deliver` call that completes the hand-over runs after it, with a crash window in between.
Receive(t) ==
    /\ Live /\ ~rcvd[t]
    /\ rcvd' = [rcvd EXCEPT ![t] = TRUE]
    /\ IF Open
       THEN /\ disp' = [disp EXCEPT ![t] = "ticket"]
            /\ pend' = IF IndexAtReceive THEN pend \cup {t} ELSE pend
            /\ inflight' = [inflight EXCEPT ![t] = TRUE]
            /\ UNCHANGED relayed
       ELSE /\ disp' = [disp EXCEPT ![t] = "main"]
            /\ relayed' = [relayed EXCEPT ![t] = TRUE]
            /\ UNCHANGED <<pend, inflight>>
    /\ UNCHANGED <<sysV, delv, hb, fact, ansd, perV, dup>>

(******************************** deliver.ts ********************************)
\* The hand-over `deliver` call: receive's own (inflight), or the one Recovery's completeFanoutHandovers makes at boot.
HandoverDue(t) == disp[t] = "ticket" /\ ~delv[t] /\ ~hb[t] /\ (phase = "handover" \/ (phase = "run" /\ inflight[t]))

\* The live branch: a ledger entry, the index mirrored, the Executor handed the text right after the commit. A period
\* whose result is already recorded takes neither live branch: `deliver` waits for it to settle and resumes instead
\* (deliver.ts's `kind: "wait"`), which is why nothing can be handed to a period a Report or a switch has ended.
DeliverLive(t) ==
    /\ up /\ HandoverDue(t) /\ Open /\ ~result
    /\ led' = led \cup {t}
    /\ delv' = [delv EXCEPT ![t] = TRUE]
    /\ pend' = pend \cup {t}
    /\ took' = IF started THEN took \cup {t} ELSE took
    /\ inflight' = [inflight EXCEPT ![t] = FALSE]
    /\ UNCHANGED <<sysV, rcvd, disp, hb, fact, relayed, ansd, pst, endedBy, nper, res, sup, started, result, switched, dup>>

\* F4c/F4d: the ledger entry is committed before the Executor is ever called, so this failure lands after the commit.
\* With `deliverLanded` the caller leaves it to the period's own replay; without it, the caller reads a refusal and
\* relays to Main while the ledger entry it did not clear still holds the Trigger.
DeliverLiveFails(t) ==
    /\ up /\ HandoverDue(t) /\ Open /\ ~result
    /\ led' = led \cup {t}
    /\ delv' = [delv EXCEPT ![t] = TRUE]
    /\ pend' = pend \cup {t}
    /\ inflight' = [inflight EXCEPT ![t] = FALSE]
    /\ IF LandedCheck
       THEN (UNCHANGED <<disp, relayed, dup>>)
       ELSE (/\ disp' = [disp EXCEPT ![t] = "main"]
             /\ relayed' = [relayed EXCEPT ![t] = TRUE]
             /\ dup' = dup \/ relayed[t])
    /\ UNCHANGED <<sysV, rcvd, hb, fact, ansd, pst, endedBy, nper, res, sup, took, started, result, switched>>

\* The resumed branch (deliver.ts ~203-238), reached when the Ticket's newest period ended while the hand-over was in
\* flight: a new period carries the text in its own input, and nothing is written to the ledger or the index.
\* Only receive's own in-flight call takes it; completeFanoutHandovers deliberately releases instead (recovery.ts).
DeliverResumed(t) ==
    /\ CanResumeHandover /\ Live /\ inflight[t]
    /\ disp[t] = "ticket" /\ ~delv[t] /\ ~hb[t]
    /\ pst = "ended" /\ endedBy # "stopped" /\ nper < MaxPeriod
    /\ delv' = [delv EXCEPT ![t] = TRUE]
    /\ inflight' = [inflight EXCEPT ![t] = FALSE]
    /\ pst' = "open" /\ endedBy' = "none" /\ nper' = nper + 1
    /\ led' = {} /\ res' = t /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, rcvd, disp, hb, fact, relayed, ansd, pend, dup>>

\* A stopped Ticket never resumes, so `deliver` refuses before any commit and the caller sends the Trigger to Main.
\* Only Recovery's site (releaseStuckHandover) takes the key out of the index; receive.ts's fallbackToMain leaves it,
\* and the next boot drops it as stale because the Disposition no longer names the Ticket.
DeliverRefused(t) ==
    /\ up /\ HandoverDue(t) /\ pst = "ended" /\ endedBy = "stopped"
    /\ ~TriggerDecides \/ RuleOK(t)
    /\ disp' = [disp EXCEPT ![t] = "main"]
    /\ relayed' = [relayed EXCEPT ![t] = TRUE]
    /\ dup' = dup \/ relayed[t]
    /\ pend' = IF phase = "handover" THEN pend \ {t} ELSE pend
    /\ inflight' = [inflight EXCEPT ![t] = FALSE]
    /\ UNCHANGED <<sysV, rcvd, delv, hb, fact, ansd, perV>>

\* The same site when the Ticket ended without being stopped: Recovery releases rather than start a Resume.
BootStuckRelease(t) ==
    /\ up /\ phase = "handover" /\ t \in pend /\ disp[t] = "ticket" /\ ~delv[t] /\ ~Open
    \* No delivery entry exists yet, so there is nothing to stamp with `handback` and `hb` stays as it was.
    /\ IF PendOK(t)
       THEN (/\ disp' = [disp EXCEPT ![t] = "main"]
             /\ relayed' = [relayed EXCEPT ![t] = TRUE]
             /\ dup' = dup \/ relayed[t])
       ELSE (UNCHANGED <<disp, relayed, dup>>)
    /\ pend' = pend \ {t}
    /\ UNCHANGED <<sysV, rcvd, delv, hb, fact, ansd, inflight, perV>>

(****************************** the Executor ********************************)
\* Everything this period's run was handed and a Report of its own therefore answers: the period's delivery ledger,
\* plus the Trigger its own `TicketInput.resume` carries unless a release marked that text inert. The ledger is
\* retired with the task, so the commit that records the Report is the last one that can read it (F4g).
AnsweredSet == led \cup (IF MarkResume /\ res # NoTrg /\ ~sup THEN {res} ELSE {})

StartPhase ==
    /\ Live /\ Open /\ ~started
    /\ started' = TRUE /\ took' = took \cup Inbox
    /\ UNCHANGED <<sysV, trgV, pend, pst, endedBy, nper, led, res, sup, result, switched, dup>>

\* driveDeliveries again: after a failed hand-off, and on every reopen.
Redrive ==
    /\ Live /\ Open /\ started /\ Inbox \ took # {}
    /\ took' = took \cup Inbox
    /\ UNCHANGED <<sysV, trgV, pend, pst, endedBy, nper, led, res, sup, started, result, switched, dup>>

\* report.ts: a `ready` or `dropped` Report records this period's result. Nothing can be handed to the period after
\* this commit (`DeliverLive` needs `~result`), so the set this period's run was handed is final here, one commit
\* earlier than the seal, and `FactAtReport` is the rule that writes the fact here instead (F4g).
ExecReports ==
    /\ Live /\ Open /\ started /\ ~result
    /\ result' = TRUE
    /\ fact' = IF TerminalFact /\ FactAtReport THEN [t \in Trg |-> fact[t] \/ t \in AnsweredSet] ELSE fact
    /\ UNCHANGED <<sysV, rcvd, disp, delv, hb, relayed, ansd, inflight, pend, pst, endedBy, nper, led, res, sup, took, started, switched, dup>>

\* retry.ts's switch (~90): a person moves the Ticket to another Executor after a `failed` Report. The open period
\* cannot change Executor, so retry writes a `dropped` result of its own and starts a new period on the new Executor
\* with `resume: null`, carrying none of the old period's inputs. No Executor of this period ever reported, which is
\* why `switched` is tracked at all: the seal below is the same seal, and the fact it writes would be a claim about a
\* Report that never happened. The candidate set is `StopSet` because the fix reuses stop's own `releaseStranded`.
RetrySwitch ==
    /\ CanRetrySwitch /\ Live /\ Open /\ started /\ ~result
    /\ result' = TRUE /\ switched' = TRUE
    /\ IF SwitchReleases
       THEN (/\ disp' = [t \in Trg |-> IF t \in StopSet THEN "main" ELSE disp[t]]
             /\ relayed' = [t \in Trg |-> IF t \in StopSet THEN TRUE ELSE relayed[t]]
             /\ dup' = dup \/ (\E t \in StopSet : relayed[t])
             /\ hb' = Stamped(StopSet)
             /\ pend' = pend \ StopSet
             /\ led' = led \ StopSet
             /\ sup' = (IF res \in StopSet THEN TRUE ELSE sup))
       ELSE (UNCHANGED <<disp, relayed, dup, hb, pend, led, sup>>)
    /\ UNCHANGED <<sysV, rcvd, delv, fact, ansd, inflight, pst, endedBy, nper, res, took, started>>

(**************************** periods ending ********************************)
\* ticket-task.ts's settle with a result: the terminal `completed` seal. Everything the run was handed is answered by
\* the Report that ends it (the proxy the whole design rests on; see README, assumptions).
SettleCompleted ==
    /\ Live /\ Open /\ result
    /\ Inbox \subseteq took
    \* A period the switch ended answered nothing: its Executor was told to stop, not to report (F4f).
    /\ ansd' = IF switched THEN ansd ELSE [t \in Trg |-> ansd[t] \/ t \in took]
    /\ dup' = dup \/ (~switched /\ \E t \in took : ansd[t])
    /\ fact' = IF TerminalFact /\ ~FactAtReport /\ ~(switched /\ FactOnOwnReport) THEN [t \in Trg |-> fact[t] \/ t \in AnsweredSet] ELSE fact
    /\ pend' = IF SettlePrune THEN pend \ led ELSE pend
    /\ pst' = "ended" /\ endedBy' = "completed"
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, rcvd, disp, delv, hb, relayed, inflight, nper>>

\* The latch settles with no result: the period is `faulted` and its ledger goes with it, unread by any release.
SettleFaulted ==
    /\ Live /\ Open /\ ~result
    /\ pst' = "ended" /\ endedBy' = "faulted"
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE
    /\ UNCHANGED <<sysV, trgV, pend, nper, result, switched, dup>>

\* F4g: the period's Report is recorded and the seal that would make it terminal never commits. The process is cut off
\* at `settle.before-seal` until the restart limit, which ends the task `faulted` (scheduler.js's restart_limit), and
\* that terminating commit retires the task-scoped TicketStateDoc, so the recorded result is unreadable afterwards: no
\* later boot can tell this apart from a period that never reported. The run did report, so `ansd` is set exactly as
\* the seal would have set it, and no fact and no prune are written, because no seal commit ever ran.
\* `Inbox \subseteq took` is `SettleCompleted`'s own precondition, kept here for the same reason (assumption 2): a
\* hand-off that never reaches the Executor before its period ends loses the Trigger on every ending alike.
FaultAfterReport ==
    /\ CanFaultAfterReport /\ Live /\ Open /\ result
    /\ Inbox \subseteq took
    /\ ansd' = IF switched THEN ansd ELSE [t \in Trg |-> ansd[t] \/ t \in took]
    /\ dup' = dup \/ (~switched /\ \E t \in took : ansd[t])
    /\ pst' = "ended" /\ endedBy' = "faulted"
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, rcvd, disp, delv, hb, fact, relayed, inflight, pend, nper>>

\* stop.ts: the intent commit ends the period and releases what it finds stranded, in the same commit. A period whose
\* result is already recorded is refused before that commit writes anything (`state.result !== null` returns `ended`),
\* the same window `deliver` and `retry` refuse, so a stop never ends a period a Report has ended.
Stop ==
    /\ CanStop /\ Live /\ Open /\ ~result
    /\ disp' = [t \in Trg |-> IF t \in StopSet THEN "main" ELSE disp[t]]
    /\ relayed' = [t \in Trg |-> IF t \in StopSet THEN TRUE ELSE relayed[t]]
    /\ dup' = dup \/ (\E t \in StopSet : relayed[t])
    /\ hb' = Stamped(StopSet)
    /\ pend' = pend \ StopSet
    /\ pst' = "ended" /\ endedBy' = "stopped"
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, rcvd, delv, fact, ansd, inflight, nper>>

\* handback.ts: the Executor returns a Trigger it was handed, with one sentence of reason. The record half is
\* releaseRecord, the same one every other release uses.
\* `t \notin took` is the handback contract, not a guard of the code: the reason it carries says the Trigger is outside
\* this Ticket, so an Executor that acted on it does not hand it back. FanOut.tla states the same of ExecutorHandsBack.
Handback(t) ==
    /\ CanHandback /\ Live /\ delv[t] /\ ~hb[t] /\ t \notin took
    /\ ~TriggerDecides \/ RuleOK(t)
    /\ hb' = [hb EXCEPT ![t] = TRUE]
    /\ disp' = [disp EXCEPT ![t] = "main"]
    /\ relayed' = [relayed EXCEPT ![t] = TRUE]
    /\ dup' = dup \/ relayed[t]
    /\ pend' = pend \ {t}
    /\ led' = led \ {t}
    /\ sup' = (IF res = t THEN TRUE ELSE sup)
    /\ UNCHANGED <<sysV, rcvd, delv, fact, ansd, inflight, pst, endedBy, nper, res, took, started, result, switched>>

(*************************** the rest of the Ticket *************************)
\* Main created the Ticket from an earlier message, before anything this model names.
TicketStarts ==
    /\ Live /\ pst = "none" /\ nper < MaxPeriod
    /\ pst' = "open" /\ endedBy' = "none" /\ nper' = nper + 1
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, trgV, pend, dup>>

\* Main delivers some other follow-up to the ended Ticket: a Resume period that carries no Trigger of `Trg`. This is
\* the "later, unrelated Resume" of F4e, abstracted so the model does not pay for a second concrete Trigger.
\* The new period a switch starts is one of these too: it carries no Trigger of `Trg`, since retry's own input sets
\* `resume: null` and writes no ledger entry.
OtherResume ==
    /\ CanResume /\ Live /\ pst = "ended" /\ endedBy # "stopped" /\ nper < MaxPeriod
    /\ pst' = "open" /\ endedBy' = "none" /\ nper' = nper + 1
    /\ led' = {} /\ res' = NoTrg /\ sup' = FALSE /\ took' = {} /\ started' = FALSE /\ result' = FALSE /\ switched' = FALSE
    /\ UNCHANGED <<sysV, trgV, pend, dup>>

(************************* crash and the boot passes ************************)
Crash ==
    /\ up /\ crashes < MaxCrash
    /\ up' = FALSE /\ crashes' = crashes + 1 /\ phase' = "down"
    /\ started' = FALSE
    /\ inflight' = [t \in Trg |-> FALSE]
    /\ UNCHANGED <<rcvd, disp, delv, hb, fact, relayed, ansd, pend, pst, endedBy, nper, led, res, sup, took, result, switched, dup>>

Recover ==
    /\ ~up
    /\ up' = TRUE /\ phase' = "assign"
    /\ UNCHANGED <<crashes, trgV, pend, perV, dup>>

\* runtime.ts's open: recoverAssignments restarts the open period and re-hands its ledger and its resume text.
BootAssign ==
    /\ up /\ phase = "assign"
    /\ phase' = "handover"
    /\ IF Open THEN (started' = TRUE /\ took' = took \cup Inbox) ELSE (UNCHANGED <<started, took>>)
    /\ UNCHANGED <<up, crashes, trgV, pend, pst, endedBy, nper, led, res, sup, result, switched, dup>>

HandoverWork == {t \in Trg : t \in pend /\ disp[t] = "ticket" /\ ~delv[t]}

BootHandoverDone ==
    /\ up /\ phase = "handover" /\ HandoverWork = {}
    /\ phase' = "fault"
    /\ UNCHANGED <<up, crashes, trgV, pend, perV, dup>>

\* noticeFaulted -> releaseFaultedTriggers: the newest period faulted, so everything its index still names goes back
\* to Main in one commit. The only place a faulted period's Triggers are ever released, and it runs at boot only.
BootFaultRelease ==
    /\ up /\ phase = "fault"
    /\ phase' = "run"
    /\ IF CanFaultRelease /\ pst = "ended" /\ endedBy = "faulted"
       THEN (/\ disp' = [t \in Trg |-> IF t \in PendSet THEN "main" ELSE disp[t]]
             /\ relayed' = [t \in Trg |-> IF t \in PendSet THEN TRUE ELSE relayed[t]]
             /\ dup' = dup \/ (\E t \in PendSet : relayed[t])
             /\ hb' = Stamped(PendSet)
             /\ pend' = {})
       ELSE (UNCHANGED <<disp, relayed, dup, pend, hb>>)
    /\ UNCHANGED <<up, crashes, rcvd, delv, fact, ansd, inflight, perV>>

Next ==
    \/ Crash \/ Recover \/ BootAssign \/ BootHandoverDone \/ BootFaultRelease
    \/ TicketStarts \/ OtherResume \/ StartPhase \/ Redrive \/ ExecReports \/ RetrySwitch
    \/ SettleCompleted \/ SettleFaulted \/ FaultAfterReport \/ Stop
    \/ \E t \in Trg : Receive(t) \/ DeliverLive(t) \/ DeliverLiveFails(t) \/ DeliverResumed(t)
                      \/ DeliverRefused(t) \/ BootStuckRelease(t) \/ Handback(t)

SafeSpec == Init /\ [][Next]_vars

(******************************* the promise ********************************)
\* Nothing is running and the last boot is over: whatever has not been decided by now stays undecided.
Settled == up /\ phase = "run" /\ ~Open /\ \A t \in Trg : ~inflight[t]

\* A record that still makes the Trigger findable AND releasable: a later fault, stop or boot can still act on it.
\* A stopped Ticket never resumes and never faults again, so its index is the end of the line.
Discoverable(t) ==
    /\ t \in pend /\ disp[t] = "ticket" /\ ~hb[t] /\ endedBy # "stopped"
    /\ ~TriggerDecides \/ ~fact[t]
    \* and a site that still reads the index for it: the boot's hand-over pass takes undelivered keys, the faulted
    \* period's release takes the rest.
    /\ CanFaultRelease \/ ~delv[t]

Lost(t) == rcvd[t] /\ ~relayed[t] /\ ~ansd[t] /\ ~Discoverable(t)

NoBothPlaces == \A t \in Trg : ~(relayed[t] /\ ansd[t])
NoDoubleHandling == ~dup
NoLostTrigger == Settled => \A t \in Trg : ~Lost(t)

ExactlyOnePlace == NoBothPlaces /\ NoDoubleHandling /\ NoLostTrigger

(*********** reachability probes: each must be VIOLATED (reachable) ********)
\* The F4e seed: a period whose input carries the Trigger, with the index key and no ledger entry.
NotReach_ResumeHandover == ~(res # NoTrg /\ res \in pend /\ res \notin led)
\* The F3b shape: a Trigger a period already answered, still named by the index, and the newest period faulted.
NotReach_FaultAfterAnswer == ~(\E t \in Trg : ansd[t] /\ t \in pend /\ pst = "ended" /\ endedBy = "faulted")
\* The F4c window: deliver's commit landed and the Executor never got the text.
NotReach_CommitNoHandoff == ~(\E t \in Trg : delv[t] /\ t \in led /\ t \notin took)
\* The F4b window: the Disposition is written, the hand-over never ran, and the caller is gone.
NotReach_CrashedHandover == ~(\E t \in Trg : disp[t] = "ticket" /\ ~delv[t] /\ ~inflight[t] /\ rcvd[t])
\* The F4f shape: a period the switch ended while it still held a Trigger nobody reported on.
NotReach_SwitchHolds == ~(switched /\ \E t \in Trg : t \in took)
\* The F4g shape: a Trigger a period's own Report answered, with that period faulted and the key still in the index.
NotReach_ReportedThenFault == ~(\E t \in Trg : ansd[t] /\ t \in pend /\ pst = "ended" /\ endedBy = "faulted" /\ ~relayed[t])
NotReach_Answered == \A t \in Trg : ~ansd[t]
NotReach_ReleasedToMain == \A t \in Trg : ~(relayed[t] /\ delv[t])
=============================================================================
