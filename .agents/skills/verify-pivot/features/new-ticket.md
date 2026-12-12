# Ask for work in the channel

A person @mentions Pivot in the watched channel with a request.

## How to get to it (user POV)

- In the configured verification channel, mention the verification bot and write your request.
- Reply to one of Pivot's own channel messages (a reply to the bot counts as addressed). Not driven yet.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `features/README.md`, on a fresh run.

- **Ask.** `MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")`
- **Start.** `TICKET=$($S/ticket-id.sh "$MID" --timeout 180)`, then `START=$($S/wait-for.sh "$MID" . --timeout 180)` (see [Drive](../SKILL.md#drive)).
- **Result.** Run `START_ID=$(jq -er '.id' <<< "$START")` and `$S/wait-ticket.sh "$MID" "$TICKET" "$START_ID" --timeout 1800` so the start post cannot satisfy the wait. Read the transcript to confirm the next post is the result, not a note or heartbeat, and to read all pieces of a long result.
- **Ignore.** Run `$S/say.sh --plain "just chatting, no request here"`. Wait 30 s. Run `node "$S/messages.ts" "$PIVOT_VERIFY_CHANNEL" 5`. The message has no 👀 reaction or `thread`, and Pivot posts no answer.
- **Proof.** Run `$S/transcript.sh "$PIVOT_VERIFY_CHANNEL" channel`, `$S/transcript.sh "$MID" new-ticket`, and `$S/spans.sh`, then `$S/stop.sh`.
  - evidence/work/<TICKET>/hello.txt contains hi.

## Gotchas

- Main's start line may repeat the request, so `$S/wait-for.sh "$MID" 'hello\.txt'` can match it and not the result. Wait with `.agents/skills/verify-pivot/scripts/wait-ticket.sh`.
- The first message in the thread is empty content replying to `$MID`. It is the thread starter, not a Pivot post to assert on.
- The start line is Main's, told by `create_ticket`'s result to answer in the new thread. A `ticket <id> opened:` line from the core means Main left the thread silent for 60 s: report it.
- A message posted before `.agents/skills/verify-pivot/scripts/launch.sh` printed `ready` is never ingested: the first start seeds the cursor at the newest message.
- The model chooses where to send the result. Verify that it only replies in the Ticket thread.
- `write` and `edit` refuse paths outside the Executor's working directory. Work written elsewhere by `bash` does not satisfy the side-effect check.
- Main can do small jobs without a Ticket. That opens no thread and leaves no evidence/work/ proof. Ask explicitly for a Ticket if needed.
- The ignore check covers a bot-authored message. Whether an unmentioned human message is addressed depends on the configured `requireMention` setting.
