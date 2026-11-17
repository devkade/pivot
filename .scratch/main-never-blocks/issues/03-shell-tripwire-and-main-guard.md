# A default shell timeout and Main's no-wait guard (E)

Status: needs-triage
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
