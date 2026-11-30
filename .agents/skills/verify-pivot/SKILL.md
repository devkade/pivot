---
name: verify-pivot
description: "Verify a Pivot release candidate end to end through real Discord and the configured model provider in an isolated host. Run only during release verification as specified in docs/environments.md; ordinary PRs use local tests and CI and record this journey as not run."
---

# Verify Pivot

Pivot's user surface is a Discord channel: a person @mentions the bot, Pivot opens a thread from that message, Main says in its own words that the work started, runs the work in an Executor Session and posts the result in the thread. This skill runs a second, isolated Pivot host and drives that surface for real: real Discord, real model provider, real Durable SQLite state.

`npm run check` and `packages/e2e` (fake Discord, faux models) prove the code paths; this proves the deployed shape works. For the Ticket period state machine use `verify-ticket-periods` instead.

All helpers are in `.agents/skills/verify-pivot/scripts/` (run them from anywhere):

| Script | Does |
|---|---|
| `launch.sh [--restart]` | Start a verify host; `--restart` restarts it on the same state |
| `PIVOT_VERIFY_SUPERVISOR=1 launch.sh` | Same, under the supervisor as launchd runs it: saved changes reload extensions or swap the process (`docs/environments.md`) |
| `PIVOT_VERIFY_PROMPTS=<dir> launch.sh` | Same, seeded with prompt files (`fixtures/prompts`, `features/prompts.md`) |
| `doctor.sh` | Read-only health check of the current run |
| `say.sh [--in <thread>] [--plain] [--reply <msg>] <text>` | Post as the driver bot; @mentions Pivot unless `--plain`; prints the message id |
| `wait-for.sh <thread-or-channel> <regex> [--after <msg>] [--timeout <s>]` | Wait for a Pivot post matching the regex; prints it as JSON. A target that never becomes a channel or thread fails after `--grace` (default 60 s) instead of the timeout |
| `ticket-id.sh <thread> [--timeout <s>]` | Wait until a Ticket has started in the thread and print its id, read from the run's `status` (Pivot posts no fixed line to match) |
| `wait-ticket.sh <thread> <ticket> <after-id> [--timeout <s>]` | Wait for a Ticket's result: once the run's status shows the Ticket ended, print the newest Pivot post after `<after-id>` (the thread's own id takes every post in it) as JSON; prints the stage every minute meanwhile. Call it before the next message in that thread, or a later answer is returned |
| `messages.ts <thread-or-channel> [limit]` | Raw messages, oldest first, with author ids, reactions, reply targets, thread starts (`node messages.ts ...`) |
| `transcript.sh <thread-or-channel> <name>` | Save a transcript into evidence |
| `spans.sh [name-like]` | Save Pivot's telemetry spans into evidence |
| `crash.sh` | SIGKILL the verify host, keep its state (Recovery tests) |
| `stop.sh` | Stop the host, keep evidence, delete scratch state |

## Isolation (read before launching)

Export these settings in the shell that runs the release verification helpers. No Discord destination or bot is selected automatically.

| Setting | Value |
|---|---|
| `PIVOT_VERIFY_CHANNEL` | ID of a dedicated verification channel, distinct from the production and template channels |
| `PIVOT_VERIFY_PIVOT_BOT` | ID of the bot that runs the verification host; never the production bot |
| `PIVOT_VERIFY_DRIVER` | ID of a separate bot with permission to read and post in the verification channel and its threads; REST only |
| `PIVOT_DEV_CONFIG` | Absolute path to a non-production `config.json` template with the models and extensions to test |
| `PIVOT_LIVE_CONFIG` | Read-only production config used to detect bot or channel collisions; defaults to `$PIVOT_PROD_ROOT/bot/config.json` |
| `PIVOT_PROD_ROOT` | Production home to protect; defaults to `$PIVOT_VERIFY_REAL_HOME/.pivot` |
| `PIVOT_VERIFY_ROOT` | Parent directory for verification runs; defaults to `$PIVOT_VERIFY_REAL_HOME/.local/state/pivot/verify`, outside the production home |
| `AGENT_MESSENGER_CONFIG_DIR` | Credential store where both configured bots are registered; defaults to `$PIVOT_VERIFY_REAL_HOME/.config/agent-messenger` |

`PIVOT_VERIFY_REAL_HOME` defaults to `HOME`. Pi model logins are read in place, not copied. Supply the actual production config and home if the deployment uses non-default paths. Do not commit operator settings or credentials.

Use a verification bot that is not already connected to a gateway. Send only in the configured verification channel or its threads. Never change or restart the production deployment. Run one verification host at a time, including across different run roots.

The host uses `PIVOT_HOME=<run>/pivot` for state and working directories and `PIVOT_CONFIG=<run>/config.json` for the template copy. The copy sets `instance: pivot-verify`, watches only the configured channel, and drops the template's server and prompt settings. The process helpers check the run's saved PID, command line and `PIVOT_HOME` before signaling it.

## Launch

```bash
S=.agents/skills/verify-pivot/scripts
$S/launch.sh          # new run with empty state; save its last output line as RUN
```

Ready means the host logged `pivot: open (attempt 1)` (Durable opened, Recovery ran, the Discord gateway connected and the channel cursor was seeded). The script waits up to 90 s and prints the run directory last. Save it as `RUN` when following a recipe that references it. Helpers that need a run use `PIVOT_VERIFY_RUN` if set, otherwise the `current` link under the verification root.

If the host exits early, `launch.sh` prints the log tail. A host exit of 78 signals a settings or auth problem. Check the template, the model provider's Pi registration and login, and the configured bot's agent-messenger registration.

The first start seeds the channel cursor at the newest message, so messages posted before launch are never ingested. Post only after `ready`.

## Doctor

```bash
$S/doctor.sh
```

Read-only, but contacts Discord and configured model endpoints. It checks the process and its last startup log, warns if the checkout differs from the running commit, checks bot and channel isolation, authenticates both bots, tests the driver's channel access, and probes `/models` for providers with a custom base URL in Pi's `models.json`. Run it when a live wait times out.

## Drive

The person's path is: post in the channel with a mention → Pivot reacts 👀, opens a thread **whose id is the id of the person's message**, Main replies there that it started (model-written, no fixed wording), later the result. Follow-ups go into that thread; inside a Pivot thread a message counts as addressed without a mention (`say.sh --in <thread> --plain`).

Read the thread, not just one post:

- Core never posts on Main's behalf. Creating a Ticket posts nothing; Main's `reply` in the new thread is the first message. Only if that thread stays empty for 60 s does the core post one line, `ticket <id> opened: <title>`, and log `pivot: ticket unanswered`: in a healthy run that line never appears. Check that no result lands in the channel.
- The messenger splits text at 1,900 characters on line boundaries and sends the pieces in order under one Receipt and one `pivot.outbox.send` span. `wait-ticket.sh` prints the last piece; read `transcript-<name>.txt` for the whole result.

```bash
MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")
TICKET=$($S/ticket-id.sh "$MID" --timeout 180)       # the Ticket that started in the thread, from status
START=$($S/wait-for.sh "$MID" . --timeout 180)        # the thread's first post: Main's own start line, any wording
$S/wait-ticket.sh "$MID" "$TICKET" "$MID" --timeout 1800 # the result, with the stage printed while it takes minutes
# wait-for.sh "$MID" . returns the first post in the thread, which is Main's start line, not the result.
# A result over 1,900 characters is several posts: wait-ticket.sh gives the last piece, the transcript has the whole text.
```

Wait on message order (`--after`) and on Pivot's state (`ticket-id.sh`, `wait-ticket.sh`), not on words: every post in the thread is model-written, and Main's start line may repeat the request. Assert on structure (thread, order, Receipts) and on side effects, and read the result text yourself.

Per-feature recipes: `features/README.md`.

## Evidence

Everything goes into `<run>/evidence/` and survives `stop.sh`:

| File | What it proves |
|---|---|
| `meta.txt` | Commit (`head=`), dirty file count, channel and bots, each restart |
| `config.json` | The settings the host ran with; keep this copy private |
| `host.log` | Host stdout/stderr, crash and restart markers |
| `actions.jsonl` | Every message the person posted (`say.sh`), with id and time |
| `transcript-<name>.{json,txt}` | The thread or channel as Discord shows it: authors, 👀 reactions, reply targets, thread owner (`transcript.sh`) |
| `spans.txt` | `pivot.receive`, `pivot.route`, `pivot.outbox.send` (Main's `r_...` replies; an `open:<ticket>` send means the thread stayed silent), `pivot.ticket` (with `outcome`), `pivot.deliver`, `pivot.stop`, `pivot.recovery` (`spans.sh`) |
| `state/` | `pivot.sqlite` and `telemetry.sqlite` copied at stop |
| `work/<ticketId>/` | The Executor's working directory, copied at stop: the side effects |

Proof standards:

- Drive the person's path, through Discord. Do not call `core.*` or core tools directly. The `packages/e2e` harnesses do that already.
- Capture the action and the resulting state: the person's message (`actions.jsonl`), what Pivot posted (`transcript`), what Pivot recorded (`spans.txt`), and what the work changed (`work/`). A screenshot-style "the last message looks right" is not a proof.
- Check side effects separately from what Pivot says. A result post that claims `hello.txt` was written is a claim; `evidence/work/<ticket>/hello.txt` is the proof.
- Check for an `open:<ticket>` send or a `pivot: ticket unanswered` line (Main left the new thread silent), a second thread, a `pivot.receive` with `result: duplicate` that still produced a post, and an answer nobody received. `pivot.outbox.send` carries `result` `sent`, `gone` or `failed` per attempt. Report a Receipt that ends `failed`, not an individual failed attempt that was retried. Check `npm run status` (`failedReceipts`) or Main's `read_health` (`core/answer-not-delivered:<messageId>`).
- The workflow uses real Discord and the model provider selected in the template. Keep evidence private: it can include local settings, identities, and message text.

## Cleanup

```bash
$S/transcript.sh "$MID" new-ticket; $S/spans.sh   # capture first, while state exists
$S/stop.sh
ls "$RUN/evidence"                                # RUN is the path printed by launch.sh
```

`stop.sh` sends SIGTERM to the run's pid (SIGKILL after 30 s), copies `pivot.sqlite`, `telemetry.sqlite`, `agent/tickets/` (as `evidence/work/`) and, if the run made one, `agent/work/` (as `evidence/work-legacy/`), then deletes `<run>/pivot` and `<run>/config.json`. A Ticket's cwd is `agent/tickets/<id>` since the role split; `agent/work/` only holds Tickets created before the migration. Run it after every failed attempt too, so no verify host stays connected to Discord.

Messages remain in the operator's verification channel. A fresh run seeds its cursor at the newest message. The run's evidence remains under the configured verification root.

## Gotchas

- The thread's first message is an empty Pivot message that replies to the person's message (Discord's thread starter). Skip it; it is not Main's start line.
- `agent-discordbot message list` prints authors as display names and drops reactions. Use `messages.ts` and the scripts built on it, which match by author id.
- The 👀 reaction appears on the person's message in the channel, not in the thread.
- Telemetry spans are written when they end: a `pivot.ticket` span appears only after the Ticket ended.
