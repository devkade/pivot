# Follow up in a Ticket's thread

A person writes again in a Ticket's thread.

## How to get to it (user POV)

- Write in the thread Pivot opened, with or without a mention.
- Reply to Pivot's message in that thread.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. Run `new-ticket.md` up to **Result**, so `MID` and `TICKET` are set and the Ticket is Completed.

- **Resume.** Run `F1=$($S/say.sh --in "$MID" --plain "Also append a second line 'there' to hello.txt.")`. Use `$S/wait-for.sh "$MID" . --after "$F1" --timeout 600` to observe the first response, which can be a progress note. Check that the resumed Ticket has ended and then read the result in the same thread. If the first response was a note, pass its id to `.agents/skills/verify-pivot/scripts/wait-ticket.sh`; if it was already the result, do not wait for another one.
- **No new Ticket.** Run `node "$S/messages.ts" "$MID"`. There is no second thread and `status` lists one Ticket for it. Run `node "$S/messages.ts" "$PIVOT_VERIFY_CHANNEL" 5`. There is no new thread.
- **Chat.** Thank Pivot. Run `F2=$($S/say.sh --in "$MID" --plain "thanks!")` and `$S/wait-for.sh "$MID" . --after "$F2" --timeout 180`. Pivot answers, or posts nothing; either is allowed. A new Ticket (a new thread, or `.agents/skills/verify-pivot/scripts/ticket-id.sh` naming a different id) is not allowed.
- **Proof.** Run `$S/transcript.sh "$MID" follow-up` and `$S/spans.sh`, then `$S/stop.sh`.
  - evidence/work/<TICKET>/hello.txt has two lines, hi and there. The same directory proves the same Ticket.

## Gotchas

- The Main Session decides between deliver, create and reply. A vague follow-up ("ok") may get only a reply. Make the follow-up ask for work on the same artifact.
- A follow-up posted before the first result arrives goes to the open period (`follow-deliver`), not a resume. Wait for the result first when testing `follow-resume`.
- After a host restart, the messenger detects Pivot's threads by the thread owner (the bot) rather than from memory. A follow-up right after `launch.sh --restart` tests that path.
- Chat replies can arrive out of order. Read the transcript rather than assuming the first reply answers the latest message.
