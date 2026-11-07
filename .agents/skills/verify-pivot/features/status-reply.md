# Ask what is going on

A person asks Pivot about the state of the work. The Main Session answers from `list_tickets`, naming each Ticket by its title and any open questions. No Ticket is created and no Executor runs.

## Sub-features

- `status-list` answers from the current Ticket list, including finished work.
- `status-no-ticket` creates no Ticket, ack or thread for a question.

## How to get to it (user POV)

- In #pivot-verify, write `@pivot what are you working on?`.
- In a Ticket's thread, ask "how is this going?".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. At least one Ticket exists in this run: run `new-ticket.md` first, so the answer has something to name.

- **Ask.** Run `Q=$($S/say.sh "What are you working on right now, and what did you finish?")`.
- **Answer.** The reply goes in the channel as a Discord reply to `$Q` (no thread opens: `messages.ts "$Q"` fails, as it should). Run `sleep 60`, then `node $S/messages.ts 1567571108138319872 10` and `node $S/messages.ts "$Q" 10`. The second command fails if no thread exists, and that is fine. Pivot's answer names the earlier Ticket by its title (`Write hello.txt`).
- **No Ticket.** In both outputs there is no `On it:` post for `$Q`.
- **Proof.** Run `$S/transcript.sh 1567571108138319872 status` and `$S/spans.sh`, then `$S/stop.sh`. `spans.txt` has `pivot.receive`/`pivot.route` for the question, no new `ack:` send, and no new `pivot.ticket` span.

## Gotchas

- A top-level question is answered in the channel, as a reply to the question (confirmed in run `20261107-222030`); only a question inside a Pivot thread is answered in that thread.
- The answer is model-written. Assert that the title appears and that nothing new started, not on exact wording.
