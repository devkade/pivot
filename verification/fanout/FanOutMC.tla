----------------------------- MODULE FanOutMC -------------------------------
EXTENDS FanOut, TLC
\* Message types per scenario. "stop" = the person asks to stop the work.
TypA == [m \in 1..2 |-> "work"]                           \* two requests
TypB == [m \in 1..2 |-> IF m = 2 THEN "stop" ELSE "work"] \* a request, then a stop
Perm == Permutations(Tk)
=============================================================================
