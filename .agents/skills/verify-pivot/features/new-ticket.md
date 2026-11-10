# Ask for work in the channel

A person @mentions Pivot in the watched channel with a request. Pivot marks the message 👀, opens a thread from it, posts `On it: <title> (ticket <id>)`, runs the work in an Executor Session, and posts the result in the same thread. The Ticket ends Completed.

## Sub-features

- `ticket-ack` adds the 👀 reaction, opens the thread and posts the ack exactly once.
- `ticket-work` makes the Executor do the work in `<PIVOT_HOME>/agent/tickets/<ticketId>/` (ADR 0014; older Tickets keep their stored `agent/work/<ticketId>/`).
- `ticket-result` relays the Executor's Report into the thread, and the Ticket ends `completed`.
- `ticket-ignore` leaves a channel message without a mention unanswered.

## How to get to it (user POV)

- In #pivot-verify, write `@pivot <request>`.
- Reply to one of Pivot's own channel messages (a reply to the bot counts as addressed). Not driven yet.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `features/README.md`, on a fresh run.

- **Ask.** Post the request as the person. Run `MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")`. A message id prints.
- **Ack.** Wait for the ack in the thread named after that message. Run `ACK=$($S/wait-for.sh "$MID" '^On it: .+ \(ticket [0-9a-f]{16}\)$' --timeout 180)`, then take `TICKET` and `ACK_ID` from it (see `SKILL.md` Drive). Took about 3 s.
- **Result.** Wait for the first Pivot post after the ack. Run `$S/wait-for.sh "$MID" . --after "$ACK_ID" --timeout 600`. The post states the result. Took about 15 s for this request.
- **Ignore.** Post without a mention. Run `$S/say.sh --plain "just chatting, no request here"`. Wait 30 s. Run `node $S/messages.ts 1567571108138319872 5`. The message has no 👀 reaction and no `thread`, and no new Pivot post exists.
- **Proof.** Run `$S/transcript.sh 1567571108138319872 channel`, `$S/transcript.sh "$MID" new-ticket`, and `$S/spans.sh`, then `$S/stop.sh`.
  - The channel transcript shows the request with `👀x1` and `thread <MID> "<title>" owner PIVOT`.
  - The thread transcript shows, in order: an empty Pivot message replying to `$MID`, exactly one `On it: ...`, and the result.
  - `spans.txt` has `pivot.receive` with `"result":"accepted","disposition":"main-session"`, `pivot.route` with `"addressed":true`, one `pivot.outbox.send` with `"messageId":"ack:<TICKET>","result":"sent"`, and `pivot.ticket` with `"outcome":"completed"`.
  - `evidence/work/<TICKET>/hello.txt` contains `hi` (stop.sh copies `agent/tickets/`).
  - With codemode on by default in the Executor (ADR 0015), the state the run kept shows the conversation's extensions: `strings evidence/state/pivot.sqlite | grep -o '"extensions":\[[^]]*\]'` prints `["pivot.core.executor","pivot.core.builtin-executor","codemode"]` for the Ticket's lane, and `"name":"codemode"` appears among the declared tools.
  - **Negative:** the channel transcript has no Pivot post. The result belongs in the thread only, and `spans.txt` has exactly one `pivot.outbox.send` for the result after the ack.
  - **Negative:** the `--plain` channel message has `pivot.route` `"addressed":false,"disposition":"filtered"` and no 👀.

## Gotchas

- The title in the ack repeats the request, so `wait-for.sh "$MID" 'hello\.txt'` matches the ack and not the result. Wait with `--after "$ACK_ID"`.
- The first message in the thread is empty content replying to `$MID`. It is the thread starter, not a Pivot post to assert on.
- The Main Session does not post its own "starting" message. The ack comes from the core once `create_ticket` succeeds. A second start notice is a bug (see commit `41b2e69`).
- A message posted before `launch.sh` printed `ready` is never ingested: the first start seeds the cursor at the newest message.
- **Earlier finding, fixed in the instructions only:** run `20261105-011703` (`72dc6dd`) posted the result twice, once in the channel as a reply to the request and once in the thread. The Main Session instruction then said "reply in the thread of their latest message", and before any follow-up that message is the top-level request. The owner chose design A (results only in the Ticket's thread). `MAIN_INSTRUCTIONS` now names the thread: the "latest message from" thread, otherwise the report's first-line thread, never anywhere else. The choice is still the model's, so keep running the channel negative check. Run `20261105-020436` had 3 of 3 requests with no Pivot post in the channel.
- The result text is the Executor's words relayed by the Main Session. It may mention an absolute path under `<run>/pivot/agent/tickets/<ticketId>` (the Executor's cwd) or, if the model chose one, anywhere else it wrote: a model that ignores its cwd can write under `/tmp` (run `20261110-104850` did), which fails the work-directory proof even though the work happened.
- `ticket-ignore` holds here for a bot author: the run copies the dev config with `requireMention: false`, where an unmentioned message from a **human** is addressed; the messenger's `event.author.bot !== true` gate is what keeps the ManDori message out. The live negative check proves that gate, not a general "unmentioned messages are ignored".
