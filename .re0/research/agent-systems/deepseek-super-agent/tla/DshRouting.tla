---------------------------- MODULE DshRouting ----------------------------
(***************************************************************************)
(* End-to-end routing and ownership model of dsh-superagent-prototype      *)
(* (HEAD 8c32a9dc), read from src/core/*, src/executor/dsh.ts and the     *)
(* docs 001-003. One Thread; Msg are human Triggers on it; Tk are the      *)
(* Ticket slots (each can be created once by an accept).                   *)
(*                                                                         *)
(* What is modelled (each action is one Engine transaction or one step of  *)
(* the Executor, named after the code it stands for):                      *)
(*   Receive      Intake.receive (intake.ts): fan-out to subscribed Tickets,*)
(*                queue for Eval only when no Ticket owns the message      *)
(*   EvalStart/EvalDeliver/EvalExpire/EvalFinish   Evals (evals.ts)        *)
(*   MainIgnore/MainAccept/MainAttach/MainStop     Evals.decide + the      *)
(*                leftToWorkers guard (part.ts)                            *)
(*   Wake         Tickets.wake (resume, mandate revalidation, refuse)      *)
(*   Deliver/WorkerTake                 deliverQueued, inputsRead          *)
(*   WorkerAck/WorkerHandback/WorkerTurnEnd/WorkerBlock/WorkerEnd          *)
(*                Executor tools and Tickets.end -> letGo                  *)
(*   Crash/Restart                      host restart (dsh.ts resume)       *)
(*   Hang/Watchdog                      a worker that never ends its turn  *)
(*                and a stall detector (the prototype has NO such detector)*)
(*                                                                         *)
(* Not modelled: replies and the outbox (see DshOutbox.tla), several       *)
(* Threads, bots/CI, PR binding, retry, pause, the LLM's wording. The      *)
(* LLM is a nondeterministic chooser: it may decide any allowed outcome.   *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Msg,              \* human messages, e.g. 1..3
    Tk,               \* ticket slots, e.g. {t1, t2}
    MsgTyp,           \* [Msg -> {"work","stop"}]: what the message says
    MaxCrash,         \* host crashes allowed
    \* Guards the code has (TRUE = as in the code). Removing one is a mutation.
    GuardOwned,       \* leftToWorkers: main may only stop a message a worker owns
    ReleaseOnEnd,     \* Tickets.end -> letGo: unread inputs go back to Eval
    ReleaseOnRefuse,  \* Tickets.wake refuse(): inputs go back to Eval (letGo)
    StopBlocksAttach, \* attachable(): a stopped Ticket cannot be attached to
    AttachChecksMandate, \* attachable(): an ended Ticket whose Mandate no longer holds is refused
    Deadline,         \* Eval deadline + requeue + unavailable
    \* Environment the code does not control
    InboxWakes,       \* HARNESS ASSUMPTION: an idle worker whose Session inbox holds an untaken
                      \* (steered) message starts a turn again. Not decidable from this repository.
    CanHang,          \* a worker can stop making progress without ending its turn
    Watchdog,         \* TRUE = a stall detector exists (the prototype has none)
    CanPolicyChange   \* the Mandate can stop passing revalidation

VARIABLES
    up, crashes,
    rcv,              \* [Msg -> BOOLEAN]    the Source delivered it
    reach,            \* [Msg -> SUBSET Tk]  Tickets whose fan-out received it
    hb,               \* [Msg -> SUBSET Tk]  Tickets that handed it back
    ack,              \* [Msg -> SUBSET Tk]  Tickets whose worker acknowledged it
    inq,              \* [Msg -> {"no","pend","eval"}]  in the Thread's Eval queue
    dec,              \* [Msg -> Decision kind]
    evOn, evd, tx,    \* an Eval runs / its card reached main / expiries so far
    st,               \* [Tk -> {"none","open","ended"}]
    endby,            \* [Tk -> {"none","human","ready","dropped"}]
    asg,              \* [Tk -> {"none","running","idle","ended"}]
    rep,              \* [Tk -> latest Report state]
    und,              \* [Tk -> SUBSET Msg]  Inputs waiting to be delivered
    del,              \* [Tk -> SUBSET Msg]  delivered to the Session, not yet taken
    read,             \* [Tk -> SUBSET Msg]  taken into the worker's history
    hung, mok,        \* worker stalled / Mandate still valid
    gen, refused      \* resumes seen (saturating) / a refused resume happened

vars == <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx,
          st, endby, asg, rep, und, del, read, hung, mok, gen, refused>>

Decisions == {"none", "ignored", "accepted", "attached", "stopped", "unavail"}
Reports   == {"none", "waiting", "ready", "blocked", "failed", "dropped"}

\* followupOwners (model.ts): fan-out recipients that did not hand the message back
Owners(m)  == reach[m] \ hb[m]
Live(k)    == st[k] = "open"
\* A decision that routes a message to a Ticket ("attached") leaves it to that Ticket's
\* worker (model.ts `settled`: reason `routed`), so it is custody only while a Ticket holds it.
Settled == {"ignored", "accepted", "stopped", "unavail"}
Custody(m) == \/ inq[m] # "no"
              \/ dec[m] \in Settled
              \/ \E k \in Tk : m \in und[k] \cup del[k] \cup read[k]
\* A message is accounted for once Eval settled it or a worker took it in
Accounted(m) == \/ dec[m] \in Settled
                \/ ack[m] # {}
                \/ \E k \in Tk : m \in read[k]

(* letGo (tickets.ts): Ticket k lets go of S; a message nobody else owns and *)
(* nobody decided goes back to the Eval queue.                               *)
RelReach(k, S) == [m \in Msg |-> IF m \in S THEN reach[m] \ {k} ELSE reach[m]]
Requeues(k, S, m) ==
    /\ m \in S /\ dec[m] \in {"none", "attached"} /\ inq[m] = "no"
    /\ (reach[m] \ {k}) \ hb[m] = {} /\ ack[m] = {}
RelInq(k, S) == [m \in Msg |-> IF Requeues(k, S, m) THEN "pend" ELSE inq[m]]
\* a message that goes back to Eval is undecided again
RelDec(k, S) == [m \in Msg |-> IF Requeues(k, S, m) THEN "none" ELSE dec[m]]

\* Tickets.end: what the ended Ticket lets go of (ex: messages the caller decided)
EndSet(k, ex) == IF ReleaseOnEnd THEN (und[k] \cup del[k]) \ ex ELSE {}
EndUp(k, by, ex) ==
    /\ st'    = [st EXCEPT ![k] = "ended"]
    /\ endby' = [endby EXCEPT ![k] = by]
    /\ asg'   = [asg EXCEPT ![k] = "ended"]
    /\ hung'  = [hung EXCEPT ![k] = FALSE]
    /\ und'   = [und EXCEPT ![k] = IF ReleaseOnEnd THEN {} ELSE und[k] \cup del[k]]
    /\ del'   = [del EXCEPT ![k] = {}]
    /\ reach' = RelReach(k, EndSet(k, ex))

TypeOK ==
    /\ up \in BOOLEAN /\ crashes \in 0..MaxCrash
    /\ rcv \in [Msg -> BOOLEAN]
    /\ reach \in [Msg -> SUBSET Tk] /\ hb \in [Msg -> SUBSET Tk] /\ ack \in [Msg -> SUBSET Tk]
    /\ inq \in [Msg -> {"no", "pend", "eval"}]
    /\ dec \in [Msg -> Decisions]
    /\ evOn \in BOOLEAN /\ evd \in BOOLEAN /\ tx \in 0..2
    /\ st \in [Tk -> {"none", "open", "ended"}]
    /\ endby \in [Tk -> {"none", "human", "ready", "dropped"}]
    /\ asg \in [Tk -> {"none", "running", "idle", "ended"}]
    /\ rep \in [Tk -> Reports]
    /\ und \in [Tk -> SUBSET Msg] /\ del \in [Tk -> SUBSET Msg] /\ read \in [Tk -> SUBSET Msg]
    /\ hung \in [Tk -> BOOLEAN] /\ mok \in [Tk -> BOOLEAN]
    /\ gen \in [Tk -> 0..2] /\ refused \in BOOLEAN

Init ==
    /\ up = TRUE /\ crashes = 0
    /\ rcv = [m \in Msg |-> FALSE]
    /\ reach = [m \in Msg |-> {}] /\ hb = [m \in Msg |-> {}] /\ ack = [m \in Msg |-> {}]
    /\ inq = [m \in Msg |-> "no"] /\ dec = [m \in Msg |-> "none"]
    /\ evOn = FALSE /\ evd = FALSE /\ tx = 0
    /\ st = [k \in Tk |-> "none"] /\ endby = [k \in Tk |-> "none"]
    /\ asg = [k \in Tk |-> "none"] /\ rep = [k \in Tk |-> "none"]
    /\ und = [k \in Tk |-> {}] /\ del = [k \in Tk |-> {}] /\ read = [k \in Tk |-> {}]
    /\ hung = [k \in Tk |-> FALSE] /\ mok = [k \in Tk |-> TRUE]
    /\ gen = [k \in Tk |-> 0] /\ refused = FALSE

(***************************** Intake ***************************************)
\* intake.ts:19-62. Live Tickets and resumable ended ones (not stopped by a
\* person) receive a human message; with no owner it is queued for Eval.
Receive(m) ==
    /\ up /\ ~rcv[m]
    /\ LET R == {k \in Tk : Live(k) \/ (st[k] = "ended" /\ endby[k] # "human")}
       IN /\ rcv'   = [rcv EXCEPT ![m] = TRUE]
          /\ reach' = [reach EXCEPT ![m] = R]
          /\ und'   = [k \in Tk |-> IF k \in R THEN und[k] \cup {m} ELSE und[k]]
          /\ inq'   = [inq EXCEPT ![m] = IF R = {} THEN "pend" ELSE "no"]
    /\ UNCHANGED <<up, crashes, hb, ack, dec, evOn, evd, tx, st, endby, asg, rep,
                   del, read, hung, mok, gen, refused>>

(****************************** Eval ****************************************)
EvalStart ==
    /\ up /\ ~evOn /\ \E m \in Msg : inq[m] = "pend"
    /\ evOn' = TRUE /\ evd' = FALSE
    /\ inq' = [m \in Msg |-> IF inq[m] = "pend" THEN "eval" ELSE inq[m]]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, dec, tx, st, endby, asg, rep,
                   und, del, read, hung, mok, gen, refused>>

\* assessment effect: the candidate card reaches the main Session
EvalDeliver ==
    /\ up /\ evOn /\ ~evd
    /\ evd' = TRUE
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, tx, st, endby,
                   asg, rep, und, del, read, hung, mok, gen, refused>>

\* evals.ts:60-67. The deadline runs from the delivery. Expiry 1 and 2 requeue,
\* expiry 3 records `unavailable`.
EvalExpire ==
    /\ Deadline /\ up /\ evOn /\ evd
    /\ IF tx < 2
       THEN /\ inq' = [m \in Msg |-> IF inq[m] = "eval" THEN "pend" ELSE inq[m]]
            /\ tx'  = tx + 1
            /\ dec' = dec
       ELSE /\ inq' = [m \in Msg |-> IF inq[m] = "eval" THEN "no" ELSE inq[m]]
            /\ dec' = [m \in Msg |-> IF inq[m] = "eval" THEN "unavail" ELSE dec[m]]
            /\ tx'  = 0
    /\ evOn' = FALSE /\ evd' = FALSE
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, st, endby, asg, rep, und, del,
                   read, hung, mok, gen, refused>>

EvalFinish ==
    /\ up /\ evOn /\ \A m \in Msg : inq[m] # "eval"
    /\ evOn' = FALSE /\ evd' = FALSE /\ tx' = 0
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, st, endby, asg, rep,
                   und, del, read, hung, mok, gen, refused>>

(******************* Main Session decisions (the LLM) ***********************)
\* The LLM may choose any allowed outcome. Routable: the card is in front of
\* it (Eval delivered) or, if the guard is removed, a worker-owned message.
Routable(m) ==
    /\ rcv[m] /\ dec[m] = "none"
    /\ \/ inq[m] = "eval" /\ evd
       \/ Owners(m) # {} /\ ~GuardOwned

MainIgnore(m) ==
    /\ up /\ Routable(m)
    /\ dec' = [dec EXCEPT ![m] = "ignored"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, evOn, evd, tx, st, endby, asg,
                   rep, und, del, read, hung, mok, gen, refused>>

MainAccept(m, k) ==
    /\ up /\ Routable(m) /\ st[k] = "none"
    /\ st'  = [st EXCEPT ![k] = "open"]
    /\ asg' = [asg EXCEPT ![k] = "running"]
    /\ dec' = [dec EXCEPT ![m] = "accepted"]
    /\ inq' = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, evOn, evd, tx, endby, rep, und,
                   del, read, hung, mok, gen, refused>>

\* attach: explicit reference to an existing Ticket; an ended one resumes
\* unless a person stopped it
MainAttach(m, k) ==
    /\ up /\ Routable(m) /\ st[k] # "none"
    /\ ~(StopBlocksAttach /\ st[k] = "ended" /\ endby[k] = "human")
    /\ ~(AttachChecksMandate /\ st[k] = "ended" /\ ~mok[k])
    /\ m \notin und[k] \cup del[k] \cup read[k]
    /\ reach' = [reach EXCEPT ![m] = @ \cup {k}]
    /\ und'   = [und EXCEPT ![k] = @ \cup {m}]
    /\ dec'   = [dec EXCEPT ![m] = "attached"]
    /\ inq'   = [inq EXCEPT ![m] = "no"]
    /\ UNCHANGED <<up, crashes, rcv, hb, ack, evOn, evd, tx, st, endby, asg, rep, del,
                   read, hung, mok, gen, refused>>

\* stop: through a candidate in Eval, or through the follow_up notice of a
\* message the worker owns (the one thing main may do with an owned message)
MainStop(m, k) ==
    /\ up /\ MsgTyp[m] = "stop" /\ rcv[m] /\ dec[m] = "none" /\ Live(k)
    /\ \/ k \in Owners(m)
       \/ inq[m] = "eval" /\ evd
    /\ EndUp(k, "human", {m})
    /\ inq' = [RelInq(k, EndSet(k, {m})) EXCEPT ![m] = "no"]
    /\ dec' = [RelDec(k, EndSet(k, {m})) EXCEPT ![m] = "stopped"]
    /\ UNCHANGED <<up, crashes, rcv, hb, ack, evOn, evd, tx, rep, read, mok, gen, refused>>

(**************************** Ticket resume *********************************)
\* tickets.ts:252-275. A message waiting on an ended Ticket (not stopped by a
\* person) reopens it if its Mandate still holds; otherwise refuse() lets go.
\* The reopened Assignment's first message carries the waiting Inputs (dsh.ts:461-471),
\* so they are delivered at once.
Wake(k) ==
    /\ up /\ st[k] = "ended" /\ endby[k] # "human" /\ und[k] # {}
    /\ IF mok[k]
       THEN /\ st'    = [st EXCEPT ![k] = "open"]
            /\ endby' = [endby EXCEPT ![k] = "none"]
            /\ asg'   = [asg EXCEPT ![k] = "running"]
            /\ rep'   = [rep EXCEPT ![k] = "none"]
            /\ gen'   = [gen EXCEPT ![k] = IF @ < 2 THEN @ + 1 ELSE @]
            /\ und'   = [und EXCEPT ![k] = {}]
            /\ del'   = [del EXCEPT ![k] = und[k]]
            /\ UNCHANGED <<reach, inq, dec, refused>>
       ELSE /\ IF ReleaseOnRefuse
               THEN /\ reach' = RelReach(k, und[k])
                    /\ inq'   = RelInq(k, und[k])
                    /\ dec'   = RelDec(k, und[k])
               ELSE UNCHANGED <<reach, inq, dec>>
            /\ und'     = [und EXCEPT ![k] = {}]
            /\ refused' = TRUE
            /\ UNCHANGED <<st, endby, asg, rep, gen, del>>
    /\ UNCHANGED <<up, crashes, rcv, hb, ack, evOn, evd, tx, read, hung, mok>>

(******************** Delivery to the worker Session ************************)
Deliver(k, m) ==
    /\ up /\ Live(k) /\ asg[k] \in {"running", "idle"} /\ m \in und[k]
    /\ und' = [und EXCEPT ![k] = @ \ {m}]
    /\ del' = [del EXCEPT ![k] = @ \cup {m}]
    /\ asg' = [asg EXCEPT ![k] = "running"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   rep, read, hung, mok, gen, refused>>

\* inputsRead: counted only when the step really took it into history
WorkerTake(k, m) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k] /\ m \in del[k]
    /\ del'  = [del EXCEPT ![k] = @ \ {m}]
    /\ read' = [read EXCEPT ![k] = @ \cup {m}]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   asg, rep, und, hung, mok, gen, refused>>

WorkerAck(k, m) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k] /\ m \in read[k] /\ k \notin ack[m]
    /\ ack' = [ack EXCEPT ![m] = @ \cup {k}]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, inq, dec, evOn, evd, tx, st, endby, asg,
                   rep, und, del, read, hung, mok, gen, refused>>

\* Evals.handback: once per Ticket; goes to Eval when no other Ticket owns it
WorkerHandback(k, m) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k]
    /\ m \in read[k] /\ k \in reach[m] /\ k \notin hb[m]
    /\ hb'  = [hb EXCEPT ![m] = @ \cup {k}]
    /\ LET back == dec[m] \in {"none", "attached"} /\ inq[m] = "no"
                    /\ (reach[m] \ (hb[m] \cup {k})) = {}
       IN /\ inq' = [inq EXCEPT ![m] = IF back THEN "pend" ELSE @]
          /\ dec' = [dec EXCEPT ![m] = IF back THEN "none" ELSE @]
    /\ UNCHANGED <<up, crashes, rcv, reach, ack, evOn, evd, tx, st, endby, asg, rep,
                   und, del, read, hung, mok, gen, refused>>

\* turn ends with no report: the host records `waiting` (dsh.ts:664-671)
WorkerTurnEnd(k) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k] /\ del[k] = {}
    /\ asg' = [asg EXCEPT ![k] = "idle"]
    /\ rep' = [rep EXCEPT ![k] = IF @ = "none" THEN "waiting" ELSE @]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   und, del, read, hung, mok, gen, refused>>

WorkerBlock(k, s) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k] /\ s \in {"blocked", "failed"}
    /\ rep' = [rep EXCEPT ![k] = s]
    /\ asg' = [asg EXCEPT ![k] = "idle"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   und, del, read, hung, mok, gen, refused>>

\* ready / dropped end the Ticket (no PR); unread inputs are let go
WorkerEnd(k, s) ==
    /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k] /\ s \in {"ready", "dropped"}
    /\ EndUp(k, s, {})
    /\ rep' = [rep EXCEPT ![k] = s]
    /\ inq' = RelInq(k, EndSet(k, {}))
    /\ dec' = RelDec(k, EndSet(k, {}))
    /\ UNCHANGED <<up, crashes, rcv, hb, ack, evOn, evd, tx, read, mok, gen, refused>>

(************************ Faults and the environment ************************)
Crash ==
    /\ up /\ crashes < MaxCrash
    /\ up' = FALSE /\ crashes' = crashes + 1
    /\ UNCHANGED <<rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby, asg, rep, und,
                   del, read, hung, mok, gen, refused>>

\* dsh.ts resume: delivered-but-untaken inputs are delivered again; a hung
\* worker process is gone
Restart ==
    /\ ~up
    /\ up' = TRUE
    /\ und' = [k \in Tk |-> und[k] \cup del[k]]
    /\ del' = [k \in Tk |-> {}]
    /\ hung' = [k \in Tk |-> FALSE]
    /\ UNCHANGED <<crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby, asg,
                   rep, read, mok, gen, refused>>

\* The DSH harness resumes an idle agent that has an untaken message (assumed, see InboxWakes)
InboxWake(k) ==
    /\ InboxWakes /\ up /\ Live(k) /\ asg[k] = "idle" /\ del[k] # {}
    /\ asg' = [asg EXCEPT ![k] = "running"]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   rep, und, del, read, hung, mok, gen, refused>>

Hang(k) ==
    /\ CanHang /\ up /\ Live(k) /\ asg[k] = "running" /\ ~hung[k]
    /\ hung' = [hung EXCEPT ![k] = TRUE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   asg, rep, und, del, read, mok, gen, refused>>

\* A stall detector (absent from the prototype): hands the Ticket to a person
\* (`failed`) and puts the undelivered Inputs back.
StallDetect(k) ==
    /\ Watchdog /\ up /\ Live(k) /\ hung[k]
    /\ hung' = [hung EXCEPT ![k] = FALSE]
    /\ rep'  = [rep EXCEPT ![k] = "failed"]
    /\ asg'  = [asg EXCEPT ![k] = "idle"]
    /\ und'  = [und EXCEPT ![k] = @ \cup del[k]]
    /\ del'  = [del EXCEPT ![k] = {}]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   read, mok, gen, refused>>

PolicyChange(k) ==
    /\ CanPolicyChange /\ st[k] # "none" /\ mok[k]
    /\ mok' = [mok EXCEPT ![k] = FALSE]
    /\ UNCHANGED <<up, crashes, rcv, reach, hb, ack, inq, dec, evOn, evd, tx, st, endby,
                   asg, rep, und, del, read, hung, gen, refused>>

Next ==
    \/ Crash \/ Restart \/ EvalStart \/ EvalDeliver \/ EvalExpire \/ EvalFinish
    \/ \E m \in Msg : Receive(m) \/ MainIgnore(m)
    \/ \E m \in Msg, k \in Tk : MainAccept(m, k) \/ MainAttach(m, k) \/ MainStop(m, k)
                                \/ Deliver(k, m) \/ WorkerTake(k, m) \/ WorkerAck(k, m)
                                \/ WorkerHandback(k, m)
    \/ \E k \in Tk : Wake(k) \/ WorkerTurnEnd(k) \/ InboxWake(k) \/ Hang(k) \/ StallDetect(k)
                    \/ PolicyChange(k)
    \/ \E k \in Tk, s \in {"blocked", "failed"} : WorkerBlock(k, s)
    \/ \E k \in Tk, s \in {"ready", "dropped"} : WorkerEnd(k, s)

(* Fairness: the system's own steps happen eventually. The LLM is NOT fair:  *)
(* it may never decide. The environment (crash, hang, policy) is not fair.   *)
Fairness ==
    /\ WF_vars(Restart) /\ WF_vars(EvalStart) /\ WF_vars(EvalDeliver)
    /\ WF_vars(EvalExpire) /\ WF_vars(EvalFinish)
    /\ \A k \in Tk : WF_vars(Wake(k)) /\ WF_vars(WorkerTurnEnd(k)) /\ WF_vars(StallDetect(k))
                    /\ WF_vars(InboxWake(k))
    /\ \A k \in Tk, m \in Msg : WF_vars(Deliver(k, m))
    \* Strong fairness: a worker that is running again and again takes the steered
    \* input at the start of one of its steps (the harness delivers it at the next step).
    /\ \A k \in Tk, m \in Msg : SF_vars(WorkerTake(k, m))

Spec     == Init /\ [][Next]_vars /\ Fairness
SafeSpec == Init /\ [][Next]_vars

(**************************** Safety properties *****************************)
\* No received message is ever out of every custody (queue, decision, a Ticket's inputs).
CustodyKept == \A m \in Msg : rcv[m] => Custody(m)

\* A message a worker owns is not also queued for Eval or decided as new work (the
\* double routing the authors fixed: tests/followups.spec.ts:224).
NoDoubleRouting == \A m \in Msg :
    Owners(m) # {} => /\ inq[m] = "no"
                      /\ dec[m] \notin {"ignored", "accepted", "unavail"}

\* A Ticket a person stopped receives nothing and holds nothing waiting.
StoppedGetsNothing == \A k \in Tk :
    (st[k] = "ended" /\ endby[k] = "human") => und[k] = {} /\ del[k] = {}

\* A stopped Ticket never reopens.
StoppedStaysStopped ==
    [][\A k \in Tk : (st[k] = "ended" /\ endby[k] = "human")
                       => (st'[k] = "ended" /\ endby'[k] = "human")]_vars

QueueOnlyUndecided == \A m \in Msg : inq[m] # "no" => dec[m] = "none"
EndedHoldsNoDelivered == \A k \in Tk : st[k] = "ended" => del[k] = {}
RunningOnlyWhenLive == \A k \in Tk : asg[k] = "running" => st[k] = "open"

(**************************** Liveness properties ***************************)
\* Every message the Source delivered is eventually decided by Eval or taken by a worker.
AllAccounted == \A m \in Msg : rcv[m] ~> Accounted(m)
\* A hung worker is eventually noticed (it stops being hung: detected or restarted).
NoSilentStall == \A k \in Tk : [](hung[k] => <>~hung[k])

(*********** Reachability probes: each must be VIOLATED (reachable) *********)
NotReach_TwoOwnersAck     == \A m \in Msg : Cardinality(ack[m]) < 2
NotReach_Resume           == \A k \in Tk : gen[k] < 1
NotReach_ResumeTwice      == \A k \in Tk : gen[k] < 2
NotReach_Unavailable      == \A m \in Msg : dec[m] # "unavail"
NotReach_HandbackAccepted == \A m \in Msg : ~(hb[m] # {} /\ dec[m] = "accepted")
NotReach_Attached         == \A m \in Msg : dec[m] # "attached"
NotReach_Stopped          == \A m \in Msg : dec[m] # "stopped"
NotReach_StopMsgOnEnded   == \A k \in Tk, m \in Msg :
                                ~(MsgTyp[m] = "stop" /\ st[k] = "ended" /\ m \in und[k])
NotReach_Refused          == ~refused
\* a resume caused only by a stop message (an action probe)
NotReach_WakeByStopOnly   ==
    [][\A k \in Tk : ~(Wake(k) /\ mok[k] /\ \A m \in und[k] : MsgTyp[m] = "stop")]_vars
NotReach_ReleasedToEval   == \A m \in Msg :
                                ~(inq[m] = "pend" /\ \E k \in Tk : m \in read[k])
NotReach_CrashDelivered   == ~(~up /\ \E k \in Tk : del[k] # {})
=============================================================================
