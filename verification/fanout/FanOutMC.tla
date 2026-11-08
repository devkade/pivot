----------------------------- MODULE FanOutMC -------------------------------
EXTENDS FanOut, TLC, FiniteSets
\* Message types per scenario. "stop" = the person asks to stop the work.
TypA == [m \in 1..2 |-> "work"]                           \* two requests
TypB == [m \in 1..2 |-> IF m = 2 THEN "stop" ELSE "work"] \* a request, then a stop
\* Spec names every message and Ticket, so the constants must be exactly these.
ASSUME Msg = {1, 2} /\ Tk = {1, 2}

DBGEval    == \A m \in Msg : [](inq[m] = "pend" => <>(inq[m] # "pend"))
DBGRun     == \A k \in Tk : [](running[k] => <>(~running[k]))
============================================================================
