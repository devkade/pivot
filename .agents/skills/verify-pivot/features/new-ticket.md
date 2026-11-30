# Ask for work in the channel

A person @mentions Pivot in the watched channel with a request. Pivot marks the message 👀, opens a thread from it, posts `On it: <title> (ticket <id>)`, runs the work in an Executor Session, and posts the result in the same thread. The Ticket ends Completed.

## Sub-features

- `ticket-ack` opens the thread and posts the ack exactly once (the messenger adds 👀 to any addressed message once `receive` accepted it; the ack is the core's Receipt).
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
- **Ack.** Run `ACK=$($S/wait-for.sh "$MID" '^On it: .+ \(ticket (?:[a-z0-9-]+-)?[0-9a-f]{16}\)$' --timeout 180)`, then take `TICKET` and `ACK_ID` from it (see [Drive](../SKILL.md#drive)).
- **Result.** Run `$S/wait-ticket.sh "$MID" "$TICKET" "$ACK_ID" --timeout 1800`. The first post after an ack can be a note or heartbeat, and a long result can span several posts. Use the transcript for the full result.
- **Ignore.** Run `$S/say.sh --plain "just chatting, no request here"`. Wait 30 s. Run `node "$S/messages.ts" "$PIVOT_VERIFY_CHANNEL" 5`. The message has no 👀 reaction or `thread`, and Pivot posts no answer.
- **Proof.** Run `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" channel`, `$S/transcript.sh "$MID" new-ticket`, and `$S/spans.sh`, then `$S/stop.sh`.
  - The channel transcript shows the request with `👀x1` and `thread <MID> "<title>" owner PIVOT`.
  - The thread transcript shows, in order: an empty Pivot message replying to `$MID`, exactly one `On it: ...`, and the result.
  - `spans.txt` has `pivot.receive` with `"result":"accepted","disposition":"main-session"`, `pivot.route` with `"addressed":true`, one `pivot.outbox.send` with `"messageId":"ack:<TICKET>","result":"sent"`, and `pivot.ticket` with `"outcome":"completed"`.
  - `evidence/work/<TICKET>/hello.txt` contains `hi` (stop.sh copies `agent/tickets/`).
  - **Negative:** the channel transcript has no second `On it` and no result. In the spans, the result is one `pivot.outbox.send` after the ack (`messageId` `r_...`), even if the messenger split it into several posts.
  - **Negative:** the `--plain` channel message has `pivot.route` `"addressed":false,"disposition":"filtered"` and no 👀.

## Gotchas

- The title in the ack repeats the request, so `wait-for.sh "$MID" 'hello\.txt'` matches the ack and not the result. Wait with `--after "$ACK_ID"`.
- The first message in the thread is empty content replying to `$MID`. It is the thread starter, not a Pivot post to assert on.
- The ack comes from the core once `create_ticket` succeeds. A second start notice is a bug.
- A message posted before `launch.sh` printed `ready` is never ingested: the first start seeds the cursor at the newest message.
- The model chooses where to send the result. Verify that it only replies in the Ticket thread.
- `write` and `edit` refuse paths outside the Executor's working directory. Work written elsewhere by `bash` does not satisfy the side-effect check.
- Main can do small jobs without a Ticket. That produces no ack or `evidence/work/` proof. Ask explicitly for a Ticket if needed.
- The ignore check covers a bot-authored message. Whether an unmentioned human message is addressed depends on the configured `requireMention` setting.
