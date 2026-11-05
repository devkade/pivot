------------------------------ MODULE TicketLife ------------------------------
(* One Ticket as the person sees it. A projection of DshRouting.tla onto the   *)
(* Ticket's phase; the messages that cause each step are the environment.      *)
EXTENDS TLC
VARIABLE t
vars == <<t>>
Phases == {"none", "working", "idle", "blocked", "failed", "done", "dropped", "stopped"}
TypeOK == t \in Phases
Init == t = "none"

Accept          == t = "none" /\ t' = "working"                              \* MainAccept
TurnEnds        == t = "working" /\ t' = "idle"                              \* WorkerTurnEnd
ReportsReady    == t = "working" /\ t' = "done"                              \* WorkerEnd(ready)
ReportsDropped  == t = "working" /\ t' = "dropped"                           \* WorkerEnd(dropped)
ReportsBlocked  == t = "working" /\ t' = "blocked"                           \* WorkerBlock
ReportsFailed   == t = "working" /\ t' = "failed"                            \* WorkerBlock
FollowUpWakes   == t \in {"idle", "blocked", "failed"} /\ t' = "working"     \* Deliver / InboxWake
FollowUpReopens == t \in {"done", "dropped"} /\ t' = "working"               \* Wake
PersonStops     == t \in {"working", "idle", "blocked", "failed"} /\ t' = "stopped"  \* MainStop
Done            == t = "stopped" /\ UNCHANGED vars

Next == Accept \/ TurnEnds \/ ReportsReady \/ ReportsDropped \/ ReportsBlocked \/ ReportsFailed
     \/ FollowUpWakes \/ FollowUpReopens \/ PersonStops \/ Done
Spec == Init /\ [][Next]_vars
\* a Ticket a person stopped never reopens
StoppedIsFinal == [][t = "stopped" => t' = "stopped"]_vars
=============================================================================
