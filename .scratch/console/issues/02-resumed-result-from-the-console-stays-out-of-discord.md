# A resumed Discord Ticket's result stays out of its Discord thread when the follow-up came from the console

Status: needs-triage
Type: task

## What happened

In `~/.pivot-dev/verify/20261110-152448/evidence` a follow-up sent from the console (operator source) resumed Discord Ticket d855a81edaf25dcd. Its `ready` Report card told Main "reply in thread discord:1569598782423830629", but Main answered only in plain text in its own conversation; no post reached the Discord thread (last post there 06:27:17; pending Receipts 0).

## Question

Where should the result of a resumed Ticket go when the person who resumed it is the operator: the Ticket's Start Thread, the operator, or both? A product call; the current behaviour depends on Main's reading of the card.
