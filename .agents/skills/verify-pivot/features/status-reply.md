# Ask what is going on

A person asks Pivot about the state of the work. The Main Session answers: `find_tickets` with no arguments covers the **live** Tickets (working, attention, blocked, idle, faulted) by title and open questions; a finished Ticket is named by searching with `find_tickets`, and the unfiltered listing alone only gives a count of finished work. No Ticket is created and no Executor runs.

## Sub-features

- `status-list` answers about live Tickets from an unfiltered `find_tickets` and names finished work through a `find_tickets` search (a count is not a name).
- `status-no-ticket` creates no Ticket, ack or thread for a question.

## How to get to it (user POV)

- In #pivot-verify, write `@pivot what are you working on?`.
- In a Ticket's thread, ask "how is this going?".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. At least one Ticket exists in this run: run `new-ticket.md` first, so the answer has something to name.

- **Ask.** Run `Q=$($S/say.sh "What are you working on right now, and what did you finish?")`.
- **Answer.** The reply goes in the channel as a Discord reply to `$Q` (no thread opens: `messages.ts "$Q"` fails, as it should). Wait in the **channel**, not on `$Q`: `$S/wait-for.sh 1567571108138319872 . --after "$Q" --timeout 180`. Pivot's answer names the earlier Ticket by its title (`Write hello.txt`); on a weak model it can take several minutes (run `20261110-112818`: about 5.5 minutes, so a 180 s wait timed out before the answer).
- **No Ticket.** In the channel there is no `On it:` post for `$Q`, and `messages.ts "$Q"` finds no thread.
- **Proof.** Run `$S/transcript.sh 1567571108138319872 status` and `$S/spans.sh`, then `$S/stop.sh`. `spans.txt` has `pivot.receive`/`pivot.route` for the question, no new `ack:` send, and no new `pivot.ticket` span.

## Gotchas

- A top-level question is answered in the channel, as a reply to the question (confirmed in runs `20261107-222030` and `20261110-094717`); only a question inside a Pivot thread is answered in that thread. `wait-for.sh "$Q"` times out because no thread exists: wait in the channel.
- The answer is model-written. Assert that the title appears and that nothing new started, not on exact wording.
