# A default shell timeout and Main's no-wait guard (E)

Status: resolved
Type: task

## What

The safety net for when detaching fails or is off:

- A default timeout for `bash` when the model gives none (Ultimate: 600 s, `ULTIMATE_BASH_TIMEOUT`,
  `extensions/coding-tools/server.ts:37`), with an error that says the default stopped it and how to ask for longer.
- In Main only: refuse `sleep` and an explicit timeout above a limit (DeepSeek: 30 s), with a result telling Main that
  Reports and messages arrive by themselves and that real work belongs in a Ticket.

Both are counts in the entry's settings, defaults in the schema description and rows in `docs/environments.md`.

## Why now, before 02

Independent of 01 and cheap. On 2026-11-16 Main ran a hanging `find ~` twice in a row after the first was killed
(`spec.md`); a tripwire would have ended both.

## Done when

A faux test: a command over the default limit ends with the tripwire error; Main's `sleep 60` and `timeout: 300` are
refused, an Executor's are not. Off leaves today's behaviour unchanged (a test that says so).

## Answer

Done for Main only; an Executor keeps no default timeout.

- `@pivot/coding-tools` `bash` setting `mainCommandSeconds` (default 30, the owner, 2026-11-16; 0 turns it off, the
  tool then is the plain Durable `bash`): in Main a command with no timeout gets the limit, one asking for more is
  refused before it runs, and one stopped at the limit ends with the output so far plus "Main's commands stop after
  30 s ... call create_ticket". Row in `docs/environments.md`.
- Main and an Executor share one `bash` object (`scope: "both"`), so the tool tells the roles apart at run time by
  which core extension the calling conversation selects: `CORE_EXTENSION_NAMES` and `agentRole` in
  `@pivot/extension-api`, now also the names the core gives its own bundles (`tools.ts`, `ticket-task.ts`).
- No default timeout for Executors: `AGENTS.md` forbids a duration as a timeout inside a Ticket period, and a stuck
  Executor is the Watchdog's (stall notice). The prod Executor held by `find` on 2026-11-16 is that case.
- No separate `sleep` refusal: the limit already ends a `sleep 60`, with the same message.
- Evidence: `extensions/coding-tools/test/main-limit.test.ts` (7 tests: stopped at the limit with its output and the
  reason, longer timeout refused without running, within the limit unchanged, Executor and non-Pivot conversations
  unlimited, 0 leaves the tool as before). `npm run check:dev` green.
- Live: verify-pivot run `~/.pivot-dev/verify/20261117-132111` (dev bot, #pivot-verify, deepseek-v4.1-flash),
  `evidence/transcript-main-command-limit.txt`. (1) Main called `bash` with `sleep 120` and `timeout: 180`: refused at
  once, Main answered in 11 s and the second message 4 s later. (2) Main called `bash` with `sleep 90` and no timeout:
  stopped at 30 s; the second message, sent 8 s after the first, was answered 32 s after it was sent (04:22:58 →
  04:23:30) instead of after 90 s; no `sleep` left running.
- 02 replaces "stopped at the limit" with "handed to a Ticket at the limit"; the setting keeps its meaning (how long a
  command may hold Main).
