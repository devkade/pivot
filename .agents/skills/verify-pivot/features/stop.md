# Stop a Ticket

A person asks Pivot to stop a Ticket's work.

## How to get to it (user POV)

- In the Ticket's thread, write "stop", "cancel this" or "abort".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. The work must still be running when the stop arrives. Ask for slow work.

- **Ask for slow work.** Run `MID=$($S/say.sh "Run 'sleep 240' in the shell, then write done.txt containing done.")`, then take `TICKET` and wait for Main's start line as in `new-ticket.md`.
- **Stop.** Run `S1=$($S/say.sh --in "$MID" --plain "Stop this, I don't need it anymore.")` and `$S/wait-for.sh "$MID" . --after "$S1" --timeout 180`. Pivot replies that the Ticket is stopped and will not resume. The first post can also be a heartbeat relayed in the thread; the spans below decide, not the post.
- **Stays stopped.** Run `S2=$($S/say.sh --in "$MID" --plain "Actually, continue the work please.")` and `$S/wait-for.sh "$MID" . --after "$S2" --timeout 180`. It must not reopen the stopped Ticket. Main may start a new Ticket from the follow-up; if it does, check the id and stop that Ticket before cleanup.
- **Proof.** Wait 4 minutes from the stop, so the `sleep` would have ended. Run `$S/transcript.sh "$MID" stop` and `$S/spans.sh`, then `$S/stop.sh`.
  - No Pivot post after the stop reply relays a result.
  - evidence/work/<TICKET>/done.txt does not exist.

## Gotchas

- If the Executor finishes before the stop arrives, the stop result is `already_ended` and nothing was stopped: the drive proves nothing. Keep the `sleep` long.
- The Main Session may ask which Ticket to stop when two open Tickets fit. Run one Ticket at a time.
- Do not judge "stopped" by the reply alone. The `pivot.stop` span and the missing done.txt are the proof.
- The stop itself can time out: `packages/core/src/stop.ts` raises `unavailable` ("repeat the call") when the abort does not converge in 30 s. A single wait can capture that error instead of a confirmation; if it does, repeat the stop once and read the spans.
- Discord cannot open a thread from a thread message. If Main starts a new Ticket there, its start line and result land in the stopped Ticket's thread. Distinguish the two by Ticket id.
- Main holds `bash` too: if it ran the request itself instead of starting a Ticket, there is no thread, no Ticket and nothing to stop, and a done.txt it wrote lands in <run>/pivot/agent/home, outside evidence/work/. Assert `.agents/skills/verify-pivot/scripts/ticket-id.sh` finds the Ticket first.
