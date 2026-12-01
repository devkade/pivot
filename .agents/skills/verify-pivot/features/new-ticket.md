# Ask for work in the channel

A person @mentions Pivot in the watched channel with a request. Pivot marks the message 👀, opens a thread from it, and Main says in that thread, in its own words, that the work started. Pivot runs the work in an Executor Session, and posts the result in the same thread. The Ticket ends Completed.

## Sub-features

- `ticket-start` opens the thread, and Main's own `reply` is its first message (the messenger adds 👀 to any addressed message once `receive` accepted it). The core posts nothing at creation; it posts one fact-only line, `ticket <id> opened: <title>`, only if the thread stays empty for 60 s.
- `ticket-work` makes the Executor do the work in `<PIVOT_HOME>/agent/tickets/<ticketId>/` (older Tickets keep their stored `agent/work/<ticketId>/`).
- `ticket-result` relays the Executor's Report into the thread, and the Ticket ends `completed`.
- `ticket-ignore` leaves a channel message without a mention unanswered.

## How to get to it (user POV)

- In the configured verification channel, mention the verification bot and write your request.
- Reply to one of Pivot's own channel messages (a reply to the bot counts as addressed). Not driven yet.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `features/README.md`, on a fresh run.

- **Ask.** Post the request as the person. Run `MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")`. A message id prints.
- **Start.** Run `TICKET=$($S/ticket-id.sh "$MID" --timeout 180)` (the id, from `status`), then `START=$($S/wait-for.sh "$MID" . --timeout 180)`: Main's start line, any wording (see [Drive](../SKILL.md#drive)).
- **Result.** Run `START_ID=$(jq -er '.id' <<< "$START")` and `$S/wait-ticket.sh "$MID" "$TICKET" "$START_ID" --timeout 1800` so the start post cannot satisfy the wait. Read the transcript to confirm the next post is the result, not a note or heartbeat, and to read all pieces of a long result.
- **Ignore.** Run `$S/say.sh --plain "just chatting, no request here"`. Wait 30 s. Run `node "$S/messages.ts" "$PIVOT_VERIFY_CHANNEL" 5`. The message has no 👀 reaction or `thread`, and Pivot posts no answer.
- **Proof.** Run `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" channel`, `$S/transcript.sh "$MID" new-ticket`, and `$S/spans.sh`, then `$S/stop.sh`.
  - The channel transcript shows the request with `👀x1` and `thread <MID> "<title>" owner PIVOT`.
  - The thread transcript shows, in order: an empty Pivot message replying to `$MID`, Main's start line, and the result. No `ticket <id> opened:` line.
  - `spans.txt` has `pivot.receive` with `"result":"accepted","disposition":"main-session"`, `pivot.route` with `"addressed":true`, `pivot.outbox.send` spans whose `messageId` all start `r_` (Main's replies; none `open:<TICKET>`), and `pivot.ticket` with `"outcome":"completed"`.
  - `evidence/work/<TICKET>/hello.txt` contains `hi` (stop.sh copies `agent/tickets/`).
  - **Negative:** the channel transcript has no result, and `host.log` has no `pivot: ticket unanswered`. In the spans, the result is one `pivot.outbox.send` after Main's start line (`messageId` `r_...`), even if the messenger split it into several posts.
  - **Negative:** the `--plain` channel message has `pivot.route` `"addressed":false,"disposition":"filtered"` and no 👀.

## Gotchas

- Main's start line may repeat the request, so `wait-for.sh "$MID" 'hello\.txt'` can match it and not the result. Wait with `wait-ticket.sh`.
- The first message in the thread is empty content replying to `$MID`. It is the thread starter, not a Pivot post to assert on.
- The start line is Main's, told by `create_ticket`'s result to answer in the new thread. A `ticket <id> opened:` line from the core means Main left the thread silent for 60 s: report it.
- A message posted before `launch.sh` printed `ready` is never ingested: the first start seeds the cursor at the newest message.
- The model chooses where to send the result. Verify that it only replies in the Ticket thread.
- `write` and `edit` refuse paths outside the Executor's working directory. Work written elsewhere by `bash` does not satisfy the side-effect check.
- Main can do small jobs without a Ticket. That opens no thread and leaves no `evidence/work/` proof. Ask explicitly for a Ticket if needed.
- The ignore check covers a bot-authored message. Whether an unmentioned human message is addressed depends on the configured `requireMention` setting.
