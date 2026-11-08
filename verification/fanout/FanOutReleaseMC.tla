-------------------------- MODULE FanOutReleaseMC ---------------------------
EXTENDS FanOutRelease, TLC, FiniteSets
\* One concrete Trigger: the one at risk. Other work that drives the Ticket's periods is abstracted (OtherResume),
\* which is why a second Trigger would only repeat the same shape at twice the cost; `release-two-triggers` in run.sh
\* runs the same checks with {1, 2} to show it does.
ASSUME Trg \in {{1}, {1, 2}}
=============================================================================
