# Ask what is going on

A person asks Pivot about the state of the work. The Main Session answers: `find_tickets` with no arguments covers the **live** Tickets (working, attention, blocked, idle, faulted) by title and open questions; a finished Ticket is named by searching with `find_tickets`, and the unfiltered listing alone only gives a count of finished work. No Ticket is created and no Executor runs.

## Sub-features

- `status-list` answers about live Tickets from an unfiltered `find_tickets` and names finished work through a `find_tickets` search (a count is not a name).
- `status-no-ticket` creates no Ticket, no start line and no thread for a question.

## How to get to it (user POV)

- In #pivot-verify, write `@pivot what are you working on?`.
- In a Ticket's thread, ask "how is this going?".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. At least one Ticket exists in this run: run `new-ticket.md` first, so the answer has something to name.

- **Ask.** Run `Q=$($S/say.sh "What are you working on right now, and what did you finish?")`.
- **Answer.** The reply goes in the channel as a Discord reply to `$Q` (no thread opens: `messages.ts "$Q"` fails, as it should). Wait in the **channel**, not on `$Q`: `$S/wait-for.sh 1567571108138319872 . --after "$Q" --timeout 180`. Pivot's answer names the earlier Ticket by the title it was created with (the model's `create_ticket` title, so take it from `transcript-...txt` rather than expecting `Write hello.txt` word for word); on a weak model it can take minutes (run `20261110-112818`: about 3.5 minutes, so a 180 s wait timed out before the answer; run `20261113-032205`: 4 s).
- **No Ticket.** In the channel there is no start line and no `ticket <id> opened:` line for `$Q`, and `messages.ts "$Q"` finds no thread.
- **Proof.** Run `$S/transcript.sh 1567571108138319872 status` and `$S/spans.sh`, then `$S/stop.sh`. `spans.txt` has `pivot.receive`/`pivot.route` for the question, one `pivot.outbox.send` for Main's `reply` to it (`messageId` `r_...`; since `8caa427` a turn's own text would answer nobody, and the card's `reply-channel` section is what asks for the `reply` call), no `pivot.main-answer` span (core posts nothing on Main's behalf), no `open:` Receipt, and no new `pivot.ticket` span. A long answer stays one Receipt and one span, but reaches the channel as several posts (the messenger cuts at 1,900 characters), so `wait-for.sh` gives the first piece and the transcript has them all.

## Gotchas

- A top-level question is answered in the channel, as a reply to the question (confirmed in runs `20261107-222030` and `20261110-094717`); only a question inside a Pivot thread is answered in that thread. `wait-for.sh "$Q"` times out because no thread exists: wait in the channel.
- The answer is model-written. Assert that the title appears and that nothing new started, not on exact wording.
