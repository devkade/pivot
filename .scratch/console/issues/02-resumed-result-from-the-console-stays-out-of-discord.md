# A resumed Discord Ticket's result stays out of its Discord thread when the follow-up came from the console

Status: resolved
Type: task

## What happened

In `~/.pivot-dev/verify/20261110-152448/evidence` a follow-up sent from the console (operator source) resumed Discord Ticket d855a81edaf25dcd. Its `ready` Report card told Main "reply in thread discord:1569598782423830629", but Main answered only in plain text in its own conversation; no post reached the Discord thread (last post there 06:27:17; pending Receipts 0).

## Answer

Both. The console shows Main and every Executor, so a person reading it and a person reading the Discord thread must both see the result; the console already draws the Ticket's Executor transcript, and the post to the Start Thread is what makes the two agree. The operator is not a separate destination: the console is where the operator already is.

What remains is the defect above, not the destination: Main answered in plain text in its own conversation instead of posting to the Start Thread the card named. `issues/05` closes the path that made this reachable from a Ticket view (the composer now defaults to `chat.deliver`), but the Main-routed path stays, and the card's own wording is unchanged.

## Answer

Fixed by the same rule: `main-answer.ts` now answers a Report relay whose card names a thread, so the `ready` Report of
a Ticket resumed from the console is posted in that Ticket's Start Thread, whether the follow-up came from the console,
from Discord, or from a Watchdog. Destination is unchanged from this issue's own decision: both surfaces agree because
the Start Thread is where the post goes.

Tests: `packages/core/test/main-answer.test.ts` MA7 (the result reaches `ticket.startThread`), MA9 (no channel, no
post). verify-pivot run `20261112-012254` measured the defect on the real surface before the fix.
