---------------------------- MODULE MessageJourney ----------------------------
(* One ordinary request message of a person, from the moment it is sent. A     *)
(* projection of DshRouting.tla onto where the message is. `n` counts the      *)
(* Eval deadlines that already passed for it.                                  *)
EXTENDS Naturals, TLC
VARIABLES m, n
vars == <<m, n>>
Phases == {"unsent", "wait", "deciding", "ignored", "newticket", "unavail",
           "ownwait", "owndel", "ownread", "acked"}
TypeOK == m \in Phases /\ n \in 0..2
Init == m = "unsent" /\ n = 0

ArrivesOwned    == m = "unsent" /\ m' = "ownwait" /\ n' = n               \* Receive: a Ticket follows
ArrivesToEval   == m = "unsent" /\ m' = "wait" /\ n' = n                  \* Receive: nobody follows
EvalStarts      == m = "wait" /\ m' = "deciding" /\ n' = n                \* EvalStart + EvalDeliver
MainIgnores     == m = "deciding" /\ m' = "ignored" /\ n' = 0             \* MainIgnore
MainAccepts     == m = "deciding" /\ m' = "newticket" /\ n' = 0           \* MainAccept
MainAttaches    == m = "deciding" /\ m' = "ownwait" /\ n' = 0             \* MainAttach
DeadlineRetries == m = "deciding" /\ n < 2 /\ m' = "wait" /\ n' = n + 1   \* EvalExpire (1st, 2nd)
DeadlineGivesUp == m = "deciding" /\ n = 2 /\ m' = "unavail" /\ n' = 0    \* EvalExpire (3rd)
Delivered       == m = "ownwait" /\ m' = "owndel" /\ n' = n               \* Deliver
Taken           == m = "owndel" /\ m' = "ownread" /\ n' = n               \* WorkerTake
Acknowledged    == m = "ownread" /\ m' = "acked" /\ n' = n                \* WorkerAck
HandedBack      == m = "ownread" /\ m' = "wait" /\ n' = n                 \* WorkerHandback
HandedBackAfterAck == m = "acked" /\ m' = "wait" /\ n' = n               \* WorkerHandback after WorkerAck
RestartRedelivers  == m = "owndel" /\ m' = "ownwait" /\ n' = n            \* Restart: untaken input is delivered again
TicketLetsGo    == m \in {"ownwait", "owndel"} /\ m' = "wait" /\ n' = n   \* End / Wake refuse -> letGo
Done            == m \in {"ignored", "newticket", "unavail"} /\ UNCHANGED vars

Next == ArrivesOwned \/ ArrivesToEval \/ EvalStarts \/ MainIgnores \/ MainAccepts \/ MainAttaches
     \/ DeadlineRetries \/ DeadlineGivesUp \/ Delivered \/ Taken \/ Acknowledged \/ HandedBack
     \/ HandedBackAfterAck \/ RestartRedelivers \/ TicketLetsGo \/ Done
Spec == Init /\ [][Next]_vars
=============================================================================
