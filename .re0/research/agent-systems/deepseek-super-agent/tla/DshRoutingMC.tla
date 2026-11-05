---------------------------- MODULE DshRoutingMC ----------------------------
EXTENDS DshRouting, TLC
\* Message types per scenario. "stop" = the person asks to stop.
TypA == [m \in 1..2 |-> "work"]                              \* two work messages
TypB == [m \in 1..2 |-> IF m = 2 THEN "stop" ELSE "work"]    \* a request, then a stop
TypC == [m \in 1..3 |-> IF m = 3 THEN "stop" ELSE "work"]    \* two work messages, then a stop
Perm == Permutations(Tk)
=============================================================================
