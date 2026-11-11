# A resumed Discord Ticket's result stays out of its Discord thread when the follow-up came from the console

Status: ready-for-agent
Type: task

## What happened

In `~/.pivot-dev/verify/20261110-152448/evidence` a follow-up sent from the console (operator source) resumed Discord Ticket d855a81edaf25dcd. Its `ready` Report card told Main "reply in thread discord:1569598782423830629", but Main answered only in plain text in its own conversation; no post reached the Discord thread (last post there 06:27:17; pending Receipts 0).

## Answer

Both. The console shows Main and every Executor, so a person reading it and a person reading the Discord thread must both see the result; the console already draws the Ticket's Executor transcript, and the post to the Start Thread is what makes the two agree. The operator is not a separate destination: the console is where the operator already is.

What remains is the defect above, not the destination: Main answered in plain text in its own conversation instead of posting to the Start Thread the card named. `issues/05` closes the path that made this reachable from a Ticket view (the composer now defaults to `chat.deliver`), but the Main-routed path stays, and the card's own wording is unchanged.
