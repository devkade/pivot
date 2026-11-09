# `pivot chat`: talk to the Main Session from a terminal

Status: needs-triage
Type: task
Blocked by: 01, 02

## What

`pivot chat` opens the operator socket and uses `chat.say`, `chat.history` and `chat.follow`: a one-shot form (`pivot chat -m "..."`) that prints Main's answer, and an interactive form that follows the conversation. `--ticket <id>` reads (does not write) a Ticket's Executor conversation through `chat.history` and `chat.follow`.

## Why

The operator server exists (ADR 0011, `operator/server.ts`) and has a test client, but no person can use it without writing code. Pots' `pots chat -m` is also the thing its CI install test uses to prove a deployment answers. Pivot's `verify-pivot` skill drives Discord for the same proof; a terminal path would be a cheaper smoke test.

## Acceptance

- `chat.say` is the only write, and it becomes a Trigger from the `operator` source. No new core API.
- Idempotency: `clientMessageId` is generated per invocation and reused on a retry of the same one-shot, so a repeated send is one Trigger (the existing `chat.say` contract).
- The answer prints once, in the Main conversation (the operator source has no messenger, so Main answers in its own conversation, per the architecture overview).
- `--ticket` is read-only: it cannot write to an Executor conversation. Test that.
- Works against a host started under another `PIVOT_HOME` and fails cleanly when none runs.

## Open

Should interactive `chat` be built on `chat.follow` with `after` cursors for reconnect? Pots' terminal test drives a real PTY (Python `pty`); decide whether Pivot wants the same.
