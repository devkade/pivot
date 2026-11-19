---
name: verify-pivot
description: "Drive the real Pivot host end to end through Discord and capture proof: launch an isolated instance on #pivot-verify, post as a person (the ManDori bot), wait for Pivot's thread, its start line and the result, and save transcripts, telemetry spans and the Executor's files. Use before calling a change to the host, core, messenger or executor extension done, when asked to check that Pivot actually works, or to reproduce a bug a person saw in Discord."
---

# Verify Pivot

Pivot's user surface is a Discord channel: a person @mentions the bot, Pivot opens a thread from that message, Main says one line in it, runs the work in an Executor Session and posts the result in the thread. This skill runs a second, isolated Pivot host and drives that surface for real: real Discord, real model provider, real Durable SQLite state.

`npm run check` and `packages/e2e` (fake Discord, faux models) prove the code paths; this proves the deployed shape works. For the Ticket period state machine use `verify-ticket-periods` instead.

All helpers are in `.agents/skills/verify-pivot/scripts/` (run them from anywhere):

| Script | Does |
|---|---|
| `launch.sh [--restart]` | Start a verify host; `--restart` restarts it on the same state |
| `PIVOT_VERIFY_SUPERVISOR=1 launch.sh` | Same, under the supervisor as launchd runs it: saved changes reload extensions or swap the process (`docs/environments.md`) |
| `PIVOT_VERIFY_PROMPTS=<dir> launch.sh` | Same, seeded with prompt files (`fixtures/prompts`, `features/prompts.md`) |
| `doctor.sh` | Read-only health check of the current run |
| `say.sh [--in <thread>] [--plain] [--reply <msg>] <text>` | Post as the person (ManDori); @mentions Pivot unless `--plain`; prints the message id |
| `wait-for.sh <thread-or-channel> <regex> [--after <msg>] [--timeout <s>]` | Wait for a Pivot post matching the regex; prints it as JSON. A target that never becomes a channel or thread fails after `--grace` (default 60 s) instead of the timeout |
| `ticket-for.sh <message-id> [--timeout <s>]` | Print the bare id of the Ticket whose Start Thread is that message: the thread id is the person's message id, and `status` names the Ticket. Polls until it exists; creating a Ticket posts nothing, so this is where the id comes from |
| `wait-ticket.sh <thread> <ticket> <after-id> [--timeout <s>]` | Wait for a Ticket's result: once the run's status shows the Ticket ended, print the newest Pivot post after `<after-id>` (`$MID` is enough) as JSON; prints the stage every minute meanwhile. Call it before the next message in that thread, or a later answer is returned |
| `messages.ts <thread-or-channel> [limit]` | Raw messages, oldest first, with author ids, reactions, reply targets, thread starts (`node messages.ts ...`) |
| `transcript.sh <thread-or-channel> <name>` | Save a transcript into evidence |
| `spans.sh [name-like]` | Save Pivot's telemetry spans into evidence |
| `crash.sh` | SIGKILL the verify host, keep its state (Recovery tests) |
| `stop.sh` | Stop the host, keep evidence, delete scratch state |

## Isolation (read before launching)

A live Pivot already runs on this Mac (`npm start` in this repo, `~/.pivot/bot/`, channel #pivot-test `1567251965082210424`, bot `pivot` `1483863754218405928`). The verify host runs as the dev bot `pivot-dev` `1503647432913846372` on #pivot-verify and never touches it. The standing dev instance (`PIVOT_HOME=~/.pivot-dev`, channel #pivot-dev `1502217737911668778`) can run at the same time: verify runs are throwaway and copy their settings from it, but use another channel:

- **Channel:** it watches #pivot-verify `1567571108138319872`. The messenger only ingests its own channel and threads whose parent is that channel, so the two hosts do not see each other's work. `launch.sh` refuses if the verify channel equals the live or the standing dev instance's channel, or if the verify bot equals the live bot.
- **Bot:** the run's config gets `botId` of `pivot-dev`, so the live bot and the verify host never hold the same gateway session. The standing dev instance uses the same bot on its own channel. Its token is read from agent-messenger by that id. Override with `PIVOT_VERIFY_PIVOT_BOT`.
- **State:** `PIVOT_HOME=<run>/pivot`, so `<run>/pivot/bot` (SQLite, telemetry) and `<run>/pivot/agent` (Executor work) are per run; `HOME` stays real. `PIVOT_CONFIG=<run>/config.json` is the standing dev instance's config (`~/.pivot-dev/bot/config.json`, override `PIVOT_DEV_CONFIG`) with `instance: pivot-verify` and the verify channel.
- **Secrets:** model logins are Pi's own (`~/.pi/agent`), read in place and never copied; `AGENT_MESSENGER_CONFIG_DIR` points at the real agent-messenger store so the bot token is read in place.
- **One at a time:** `launch.sh` refuses while another verify run is alive. Two verify hosts on one channel would both answer.
- Never stop, restart or edit the live instance, its `~/.pivot/bot/`, or #pivot-test. Never kill by process name: every script acts only on the pid in `<run>/pid`, after checking its command line and `PIVOT_HOME`.

The person is the second registered bot, ManDori `1522155576123985950`. Pivot drops only its own bot's messages, so ManDori's messages are handled like a person's. Settings can be overridden with `PIVOT_VERIFY_CHANNEL`, `PIVOT_VERIFY_DRIVER`, `PIVOT_VERIFY_ROOT`, `PIVOT_PROD_ROOT`, `PIVOT_LIVE_CONFIG` (see `scripts/env.sh`).

- **Never in prod home:** runs live under the dev home (`~/.pivot-dev/verify`) and `launch.sh` refuses a `VERIFY_ROOT` inside `~/.pivot`. A run directory is evidence, not instance state; prod home gains nothing from a verification.

## Launch

```bash
S=.agents/skills/verify-pivot/scripts
$S/launch.sh          # new run in ~/.pivot-dev/verify/<YYYYMMDD-HHMMSS>/, empty state
```

Ready means the host logged `pivot: open (attempt 1)` (Durable opened, Recovery ran, the Discord gateway connected and the channel cursor was seeded). The script waits up to 90 s and prints the run directory last. `~/.pivot-dev/verify/current` links to the newest run, and every other script acts on it (or on `PIVOT_VERIFY_RUN=<dir>`).

If the host exits early, `launch.sh` prints the log tail. Exit 78 is a settings or auth problem and the message names the file. The usual causes are the live `config.json` changing shape, the chosen provider missing from Pi's registry or logged out of Pi, or a bot that is not registered in agent-messenger.

The first start seeds the channel cursor at the newest message, so messages posted before launch are never ingested. Post only after `ready`.

## Doctor

```bash
$S/doctor.sh
```

Read-only. It checks that our pid is alive with our `PIVOT_HOME`, that the host opened with no `session failed` or `giving up` since its last start, that the running commit matches the checkout (a `warn` means relaunch to test new code), that the run watches #pivot-verify and not the live channel, that both bot tokens are valid, that the driver can read the channel, and that every model provider answers `/models` with 200. Run it first whenever a wait times out.

## Drive

The person's path is: post in the channel with a mention → Pivot reacts 👀, opens a thread **whose id is the id of the person's message**, Main says one line in it, later the result. Follow-ups go into that thread; inside a Pivot thread a message counts as addressed without a mention (`say.sh --in <thread> --plain`).

Two behaviours in main change what the person sees, so read the thread, not one post:

- Core never posts on Main's behalf (`8caa427`): a Main turn's own text reaches nobody, so a request that also asks a question gets no explanation beside the answer. Every answer, result and question a person is meant to read is a `reply` call in the thread the card names (the card's `reply-channel` section says so). A result in the channel is still the negative check.
- Creating a Ticket posts nothing (issue 04): the first post in a new thread is Main's own one line, in the person's language, sent as a `reply` right after `create_ticket`; the Ticket id is nowhere in it. The core keeps one held fallback line, `ticket <displayId> opened: <title>`, and sends it only when the thread is still silent 60 s after the Ticket opened, which means that Main turn said nothing: a run that sees it found a Main turn that answered nobody, and the Ticket id reaches the run from `status` (`ticket-for.sh`), never from the thread.
- A result longer than Discord's 2,000-character limit arrives as several posts (`264f83d`: the messenger cuts a text at 1,900 characters on line boundaries and sends the pieces in order, one Receipt, one `pivot.outbox.send` span). `wait-ticket.sh` prints the newest post, so on a long answer it prints the last piece: read `transcript-<name>.txt` for the whole result.

```bash
MID=$($S/say.sh "Write hello.txt containing hi and tell me when done.")   # the thread's id, and the anchor for everything
TICKET=$($S/ticket-for.sh "$MID" --timeout 180)                           # the Ticket the thread belongs to, from status
$S/wait-ticket.sh "$MID" "$TICKET" "$MID" --timeout 1800                  # the result, with the stage printed while it takes minutes
# wait-for.sh "$MID" . --after "$MID" returns the first post in the thread, which is Main's one start line.
# A result over 1,900 characters is several posts: wait-ticket.sh gives the last piece, the transcript has the whole text.
```

Wait on message order (`--after`), not on words from the request: Main's start line repeats the request in the person's language, so a regex such as `hello\.txt` matches it. Model-written text varies, so assert on structure (one thread, one start line, the result after it, `status`, spans) and on side effects, and read the result text yourself. A thread that shows `ticket <id> opened: ...` instead of a line naming the work did not get Main's answer: record it as a failed drive of Main, not of the messenger.

Per-feature recipes: `features/README.md`.

## Evidence

Everything goes into `<run>/evidence/` and survives `stop.sh`:

| File | What it proves |
|---|---|
| `meta.txt` | Commit (`head=`), dirty file count, channel and bots, each restart |
| `config.json` | The exact settings the host ran with (no secrets) |
| `host.log` | Host stdout/stderr, crash and restart markers |
| `actions.jsonl` | Every message the person posted (`say.sh`), with id and time |
| `transcript-<name>.{json,txt}` | The thread or channel as Discord shows it: authors, 👀 reactions, reply targets, thread owner (`transcript.sh`) |
| `spans.txt` | `pivot.receive`, `pivot.route`, `pivot.outbox.send` (`r_...` for a reply; `open:<ticket>` only for the fallback line, inside `pivot.outbox.opening`), `pivot.ticket` (with `outcome`), `pivot.deliver`, `pivot.stop`, `pivot.recovery` (`spans.sh`) |
| `state/` | `pivot.sqlite` and `telemetry.sqlite` copied at stop |
| `work/<ticketId>/` | The Executor's working directory, copied at stop: the side effects |

Proof standards:

- Drive the person's path, through Discord. Do not call `core.*` or core tools directly. The `packages/e2e` harnesses do that already.
- Capture the action and the resulting state: the person's message (`actions.jsonl`), what Pivot posted (`transcript`), what Pivot recorded (`spans.txt`), and what the work changed (`work/`). A screenshot-style "the last message looks right" is not a proof.
- Check side effects separately from what Pivot says. A result post that claims `hello.txt` was written is a claim; `evidence/work/<ticket>/hello.txt` is the proof.
- Check for things that must *not* happen: a second start line, a second thread, a `pivot.outbox.opening` span with `sent: 1` (the fallback: Main answered nothing), a `pivot.receive` with `result: duplicate` that still produced a post, and an answer nobody received. `pivot.outbox.send` carries `result` `sent`, `gone` or `failed` per attempt, and a failed attempt is retried, so a `failed` line alone is not a finding; a Receipt that ends `failed` is. Since `264f83d` a Receipt that runs out of its 8 attempts ends `failed` instead of pending for ever, keeps Discord's own error, and is listed by `npm run status` (`failedReceipts`) and by Main's `read_health` as `core/answer-not-delivered:<messageId>`. Report that as the finding rather than waiting for a `sent` span that will not come.
- Real model provider (from the live config), real Discord. Nothing is mocked.

## Cleanup

```bash
$S/transcript.sh "$MID" new-ticket; $S/spans.sh   # capture first, while state exists
$S/stop.sh
ls ~/.pivot-dev/verify/<run>/evidence                 # the proof is still there
```

`stop.sh` sends SIGTERM to the run's pid (SIGKILL after 30 s), copies `pivot.sqlite`, `telemetry.sqlite`, `agent/tickets/` (as `evidence/work/`) and, if the run made one, `agent/work/` (as `evidence/work-legacy/`), then deletes `<run>/pivot` and `<run>/config.json`. A Ticket's cwd is `agent/tickets/<id>` since the role split; `agent/work/` only holds Tickets created before the migration. Run it after every failed attempt too, so no verify host stays connected to Discord.

The messages stay in #pivot-verify. That is intended: the channel is a visible log of verify runs. A new run never reads them, because the cursor is seeded at the newest message. Old runs under `~/.pivot-dev/verify/` are only evidence, and deleting them is safe. Runs an older version left under `~/.pivot/verify/` are only evidence too; this skill lists them, it never deletes them.

## Gotchas

- The thread's first message is an empty Pivot message that replies to the person's message (Discord's thread starter). Skip it; it is not Main's start line.
- `agent-discordbot message list` prints authors as display names and drops reactions. Use `messages.ts` and the scripts built on it, which match by author id.
- The 👀 reaction appears on the person's message in the channel, not in the thread.
- Telemetry spans are written when they end: a `pivot.ticket` span appears only after the Ticket ended.
- ManDori is also the user's Dori bot. Keep verify messages in #pivot-verify so its own agent has nothing to react to.
