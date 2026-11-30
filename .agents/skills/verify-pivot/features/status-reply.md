# Ask what is going on

A person asks Pivot about the state of the work. The Main Session answers: `read_tickets` with no arguments covers the **live** Tickets (working, attention, blocked, idle, faulted) by title and open questions; a finished Ticket is named by searching with `read_tickets`, and the unfiltered listing alone only gives a count of finished work. No Ticket is created and no Executor runs.

## Sub-features

- `status-list` answers about live Tickets from an unfiltered `read_tickets` and names finished work through a `read_tickets` search (a count is not a name).
- `status-no-ticket` creates no Ticket, ack or thread for a question.

## How to get to it (user POV)

- In the configured verification channel, mention the verification bot and ask what it is working on.
- In a Ticket's thread, ask "how is this going?".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. At least one Ticket exists in this run: run `new-ticket.md` first, so the answer has something to name.

- **Ask.** Run `Q=$($S/say.sh "What are you working on right now, and what did you finish?")`.
- **Answer.** Run `$S/wait-for.sh "$PIVOT_VERIFY_CHANNEL" . --after "$Q" --timeout 180`. Pivot should reply to `$Q` in the channel and name the earlier Ticket by the title from its ack. Use that title rather than expecting the words of the request verbatim.
- **No Ticket.** In the channel there is no `On it:` post for `$Q`, and `messages.ts "$Q"` finds no thread.
- **Proof.** Run `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" status` and `$S/spans.sh`, then `$S/stop.sh`. Look for `pivot.receive`/`pivot.route` for the question and one `pivot.outbox.send` for Main's `reply` (`messageId` `r_...`). There should be no `pivot.main-answer`, new `ack:` send, or new `pivot.ticket` span. Use the transcript for a long reply split across posts.

## Gotchas

- Wait on the channel for a top-level question. The question's message ID does not become a thread.
- The answer is model-written. Assert that the title appears and that nothing new started, not on exact wording.
