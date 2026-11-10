# Follow up in a Ticket's thread

A person writes again in a Ticket's thread. With `routing.fanout` off (the default) the message first reaches the Main Session, which decides: `deliver` to the open period while the Ticket works, a Resume when it has ended, or `reply` for chat. With fan-out on, a follow-up while exactly one Ticket in that Thread is open skips Main (see `fanout.md`). A Resume reopens the same Ticket id with the same Executor conversation and no new ack, and Pivot answers in that thread.

## Sub-features

- `follow-deliver` delivers a message in an open Ticket's thread to its Executor.
- `follow-resume` reopens a completed Ticket as the same Ticket id when the person asks for more work.
- `follow-chat` gets a reply, without waking the Executor, for a thanks or a question that needs no work.

## How to get to it (user POV)

- Write in the thread Pivot opened, with or without a mention.
- Reply to Pivot's message in that thread.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. Run `new-ticket.md` up to **Result**, so `MID`, `TICKET` and `ACK_ID` are set and the Ticket is Completed.

- **Resume.** Ask for more work on the same thing. Run `F1=$($S/say.sh --in "$MID" --plain "Also append a second line 'there' to hello.txt.")`. Then run `$S/wait-for.sh "$MID" . --after "$F1" --timeout 600`. Pivot posts the result in the same thread.
- **No new Ticket.** Run `node $S/messages.ts "$MID"`. There is no second `On it:` post. Run `node $S/messages.ts 1567571108138319872 5`. There is no new thread.
- **Chat.** Thank Pivot. Run `F2=$($S/say.sh --in "$MID" --plain "thanks!")` and `$S/wait-for.sh "$MID" . --after "$F2" --timeout 180`. Pivot answers, or posts nothing; either is allowed. A new `On it:` is not allowed.
- **Proof.** Run `$S/transcript.sh "$MID" follow-up` and `$S/spans.sh`, then `$S/stop.sh`.
  - `spans.txt` has a `pivot.deliver` span for `<TICKET>` after F1, and a second `pivot.ticket` span for the same ticket id, `"outcome":"completed"`.
  - `evidence/work/<TICKET>/hello.txt` has two lines, `hi` and `there`. The same directory proves the same Ticket.

## Gotchas

- The Main Session decides between deliver, create and reply. A vague follow-up ("ok") may get only a reply. Make the follow-up ask for work on the same artifact.
- A follow-up posted before the first result arrives goes to the open period (`follow-deliver`), not a resume. Wait for the result first when testing `follow-resume`.
- After a host restart, the messenger detects Pivot's threads by the thread owner (the bot) rather than from memory. A follow-up right after `launch.sh --restart` tests that path.
- Chat replies are Main's and can arrive out of order: in run `20261110-094717` a "thanks!" was answered ("Anytime!") after a later question was posted, and the question's answer came one post later. Read the thread, do not assume the first reply answers the latest message.
