# Ask what is going on

A person asks Pivot about the state of the work.

## How to get to it (user POV)

- In the configured verification channel, mention the verification bot and ask what it is working on.
- In a Ticket's thread, ask "how is this going?".

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `README.md`. At least one Ticket exists in this run: run `new-ticket.md` first, so the answer has something to name.

- **Ask.** Run `Q=$($S/say.sh "What are you working on right now, and what did you finish?")`.
- **Answer.** Run `$S/wait-for.sh "$PIVOT_VERIFY_CHANNEL" . --after "$Q" --timeout 180`. Pivot should reply to `$Q` in the channel and name the earlier Ticket by its title (the thread's name). Use that title rather than expecting the words of the request verbatim.
- **No Ticket.** `node "$S/messages.ts" "$Q"` finds no thread, and `$S/ticket-id.sh "$Q" --timeout 30` finds no Ticket.
- **Proof.** Run `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" status` and `$S/spans.sh`, then `$S/stop.sh`. Use the transcript for a long reply split across posts.

## Gotchas

- Wait on the channel for a top-level question. The question's message ID does not become a thread.
- The answer is model-written. Assert that the title appears and that nothing new started, not on exact wording.
