# Ask for work in the channel

A person @mentions Pivot in the watched channel with a request. Pivot marks the message 👀, opens a thread from it, Main says one line in that thread, runs the work in an Executor Session, and posts the result there. The Ticket ends Completed.

## Sub-features

- `ticket-open` opens the thread and posts nothing on the core's behalf: the messenger adds 👀 to any addressed message once `receive` accepted it, and the thread itself, named after the request, is the ticket taken in. `ticket-start` is Main's own one line in it, sent as a `reply` right after `create_ticket`.
- `ticket-work` makes the Executor do the work in `<PIVOT_HOME>/agent/tickets/<ticketId>/` (older Tickets keep their stored `agent/work/<ticketId>/`).
- `ticket-result` relays the Executor's Report into the thread, and the Ticket ends `completed`.
- `ticket-ignore` leaves a channel message without a mention unanswered.

## How to get to it (user POV)

- In #pivot-verify, write `@pivot <request>`.
- Reply to one of Pivot's own channel messages (a reply to the bot counts as addressed). Not driven yet.

## Driving it with verify-pivot scripts

Preconditions:

- Baseline from `features/README.md`, on a fresh run.

- **Ask.** Post the request as the person. Run `MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")`. A message id prints.
- **Ticket.** Run `TICKET=$($S/ticket-for.sh "$MID" --timeout 180)`: the Ticket whose Start Thread is `discord:$MID`, read from `npm run status`. Creating a Ticket posts nothing, so the thread is the anchor and `status` carries the id (see `SKILL.md` Drive).
- **Start line.** Run `$S/wait-for.sh "$MID" . --timeout 180` and read it: it should be Main's one line in the person's words, in the thread, naming the work. A line reading `ticket <id> opened: <title>` is the core's fallback, which means Main's turn answered nothing: record that as a failed drive, not a pass. Took about 3 s.
- **Result.** Run `$S/wait-ticket.sh "$MID" "$TICKET" "$MID" --timeout 1800`: it returns the newest Pivot post once the Ticket's stage has ended. A plain `wait-for.sh "$MID" . --after "$MID"` returns the first post, which is Main's start line, and a later one can be Main's own note or a heartbeat. Took about 17 s for this request (run `20261113-032205`). A result over 1,900 characters is split into several posts (the messenger cuts on line boundaries and sends the pieces in order); the script then gives the last piece, and `$S/transcript.sh "$MID" new-ticket` keeps the whole result, which is one Receipt and one `pivot.outbox.send` span however many messages it took.
- **Ignore.** Post without a mention. Run `$S/say.sh --plain "just chatting, no request here"`. Wait 30 s. Run `node $S/messages.ts 1567571108138319872 5`. The message has no 👀 reaction and no `thread`, and no new Pivot post exists.
- **Proof.** Run `$S/transcript.sh 1567571108138319872 channel`, `$S/transcript.sh "$MID" new-ticket`, and `$S/spans.sh`, then `$S/stop.sh`.
  - The channel transcript shows the request with `👀x1` and `thread <MID> "<title>" owner PIVOT`.
  - The thread transcript shows, in order: an empty Pivot message replying to `$MID`, Main's one start line, and the result.
  - `spans.txt` has `pivot.receive` with `"result":"accepted","disposition":"main-session"`, `pivot.route` with `"addressed":true`, one `pivot.outbox.send` with `"messageId":"r_...","result":"sent"` for the start line, and `pivot.ticket` with `"outcome":"completed"`.
  - `evidence/work/<TICKET>/hello.txt` contains `hi` (stop.sh copies `agent/tickets/`).
  - The coding tools are host-supplied agent entries for both roles (`packages/host/src/agent-entries.ts`). `strings evidence/state/pivot.sqlite | grep -o '"extensions":\[[^]]*\]' | sort -u` prints the Ticket's lane as `["pivot.core.executor","pivot.tool.bash","pivot.tool.read","pivot.tool.write","pivot.tool.edit","codemode","pivot.skills","pivot.core.builtin-executor"]` and Main's as `["pivot.core","pivot.tool.bash","pivot.tool.read","pivot.tool.write","pivot.tool.edit","codemode","pivot.skills"]` (run `20261113-032205`).
  - **Negative:** the channel transcript has no second start line and no result: the result belongs in the thread only. A Main turn's own text reaches nobody (`8caa427`: core posts nothing on Main's behalf), so a request that also asks something gets no explanation in the channel either, the person's own request being the only channel post, and there is no `pivot.main-answer` span. In `spans.txt`, the result is one more `pivot.outbox.send` with a different `r_...` id, however many Discord messages it was cut into, and there is no `pivot.outbox.opening` span with `sent: 1` (the fallback line the core writes only when Main said nothing).
  - **Negative:** the `--plain` channel message has `pivot.route` `"addressed":false,"disposition":"filtered"` and no 👀.

## Gotchas

- Main's start line repeats the request in the person's words, so `wait-for.sh "$MID" 'hello\.txt'` matches the start line and not the result. Wait with `wait-ticket.sh`, or with `--after` an id you know is later.
- The first message in the thread is empty content replying to `$MID`. It is the thread starter, not a Pivot post to assert on.
- The Main Session says the one start line itself, because creating a Ticket posts nothing (issue 04). Two start lines, or a `ticket <id> opened:` line beside Main's own, are bugs: the first is a Main turn that answered twice, the second is the core's fallback firing over an answered thread.
- A message posted before `launch.sh` printed `ready` is never ingested: the first start seeds the cursor at the newest message.
- **Earlier finding, fixed in the prompt text only:** run `20261105-011703` (`72dc6dd`) posted the result twice, once in the channel as a reply to the request and once in the thread. The Main Session's prompt then said "reply in the thread of their latest message", and before any follow-up that message is the top-level request. The owner chose design A (results only in the Ticket's thread). `MAIN_PROMPT` now names the thread: the "latest message from" thread, otherwise the report's first-line thread, never anywhere else. The choice is still the model's, so keep running the channel negative check. Run `20261105-020436` had 3 of 3 requests with no Pivot post in the channel.
- The result text is the Executor's words relayed by the Main Session. It may mention an absolute path under `<run>/pivot/agent/tickets/<ticketId>` (the Executor's cwd). `write` and `edit` refuse a path outside it; only `bash` can still write elsewhere (run `20261110-104850` wrote under `/tmp` before that refusal existed), which fails the work-directory proof even though the work happened.
- Main holds the same coding tools and runs in `<run>/pivot/agent/home`, so it can do small work itself with no Ticket and no start line. That leaves nothing in `evidence/work/` (stop.sh copies `agent/tickets/` only); a request answered that way has no `open:` Receipt and no `pivot.ticket` span. Asked to run `pwd` without a Ticket, Main answered `<run>/pivot/agent/home` (run `20261113-032205`).
- `ticket-ignore` holds here for a bot author: the run copies the dev config with `requireMention: false`, where an unmentioned message from a **human** is addressed; the messenger's `event.author.bot !== true` gate is what keeps the ManDori message out. The live negative check proves that gate, not a general "unmentioned messages are ignored".
