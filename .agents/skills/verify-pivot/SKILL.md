---
name: verify-pivot
description: "Verify a Pivot release candidate end to end through real Discord and the configured model provider in an isolated host. Run only during release verification as specified in docs/environments.md; ordinary PRs use local tests and CI and record this journey as not run."
---

# Verify Pivot

Pivot's user surface is a Discord channel: a person @mentions the bot, Pivot opens a thread from that message, Main says in its own words that the work started, runs the work in an Executor Session and posts the result in the thread. This skill runs a second, isolated Pivot host and drives that surface for real: real Discord, real model provider, real Durable SQLite state.

`pnpm run check` and `packages/e2e` (fake Discord, faux models) prove the code paths; this proves the deployed shape works. For the Ticket period state machine use `verify-ticket-periods` instead.

All helpers are in `.agents/skills/verify-pivot/scripts/`.

- `PIVOT_VERIFY_SUPERVISOR=1` runs under the supervisor as launchd runs it: saved changes reload extensions or swap the process.
- `PIVOT_VERIFY_PROMPTS=<dir>` seeds prompt files; see `features/prompts.md`.

## Isolation (read before launching)

Export the operator settings from `scripts/env.sh` in the shell that runs the helpers. Supply the actual production config and home if the deployment uses non-default paths. Do not commit operator settings or credentials.

Use a verification bot that is not already connected to a gateway. Send only in the configured verification channel or its threads. Never change or restart the production deployment. Run one verification host at a time, including across different run roots.


## Launch

```bash
S=.agents/skills/verify-pivot/scripts
$S/launch.sh
```

Save the printed run directory as `RUN` for recipes that reference it.

The first start seeds the channel cursor at the newest message, so messages posted before launch are never ingested. Post only after `ready`.

## Doctor

```bash
$S/doctor.sh
```


## Drive

The person's path is: post in the channel with a mention → Pivot reacts 👀, opens a thread **whose id is the id of the person's message**, Main replies there that it started (model-written, no fixed wording), later the result. Follow-ups go into that thread; inside a Pivot thread a message counts as addressed without a mention (`say.sh --in <thread> --plain`).

Read the thread, not just one post:

- Main's start line is model-written. Check that no result lands in the channel.
- Read the transcript for the whole result; `scripts/wait-ticket.sh` prints the last piece.

```bash
MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")
TICKET=$($S/ticket-id.sh "$MID" --timeout 180)       # the Ticket that started in the thread, from status
START=$($S/wait-for.sh "$MID" . --timeout 180)        # the thread's first post: Main's own start line, any wording
START_ID=$(jq -er '.id' <<< "$START")
$S/wait-ticket.sh "$MID" "$TICKET" "$START_ID" --timeout 1800
```

Wait on message order (`--after`) and on Pivot's state (`scripts/ticket-id.sh`, `scripts/wait-ticket.sh`), not on words: every post in the thread is model-written, and Main's start line may repeat the request. Assert on structure (thread, order, Receipts) and on side effects, and read the result text yourself.

Per-feature recipes: `features/README.md`.

## Evidence

`scripts/stop.sh` retains the evidence.
Proof standards:

- Drive the person's path, through Discord. Do not call `core.*` or core tools directly. The `packages/e2e` harnesses do that already.
- Capture the action, what Pivot posted, what Pivot recorded, and what the work changed. A screenshot-style "the last message looks right" is not a proof.
- Check side effects separately from what Pivot says. A result post that claims a file was written is a claim; the file is the proof.
- Check for an `open:<ticket>` send or a `pivot: ticket unanswered` line (Main left the new thread silent), a second thread, a `pivot.receive` with `result: duplicate` that still produced a post, and an answer nobody received. `pivot.outbox.send` carries `result` `sent`, `gone` or `failed` per attempt. Report a Receipt that ends `failed`, not an individual failed attempt that was retried. Check `pnpm --filter @pivot/host run status` (`failedReceipts`) or Main's `read_health` (`core/answer-not-delivered:<messageId>`).
- The workflow uses real Discord and the model provider selected in the template. Keep evidence private: it can include local settings, identities, and message text.

## Cleanup

`$S/stop.sh`

Run it after every failed attempt too, so no verify host stays connected to Discord. Messages remain in the operator's verification channel.

## Gotchas

- The thread's first message is an empty Pivot message that replies to the person's message (Discord's thread starter). Skip it; it is not Main's start line.
- `agent-discordbot message list` prints authors as display names and drops reactions. Use `scripts/messages.ts` and the scripts built on it, which match by author id.
- The 👀 reaction appears on the person's message in the channel, not in the thread.
- Telemetry spans are written when they end: a `pivot.ticket` span appears only after the Ticket ended.
