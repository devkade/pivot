# Decide whether Executor Sessions get any command in their shell

Status: resolved
Type: grilling

## Question

Pots lets its agent call `pots send`, `pots wake`, `pots routine` from its own shell, so scripts and cron jobs act on the bot's behalf. Should an Executor Session have any `pivot` command in its shell, and if so which?

## Constraints already decided

- ADR 0008: the Executor's shell environment is filtered; secrets are not in it.
- ADR 0002: all input goes through the Router; the Main Session never does the work and never judges completion (ADR 0001).
- ADR 0011: every caller uses the one core API; the invariants (Trigger dedup, exactly-once sending via Receipts, seal, one run per Ticket) hold for every caller.

## Options to compare

1. **None.** Executors report only through `core.report`. Simplest; nothing to secure.
2. **Read-only**, e.g. its own Ticket's state. Needs the Ticket id in the environment (Pots uses `$POTS_BOT` the same way) and a socket the Executor may reach. The socket is owned by the same OS user, so reachability is not a boundary by itself.
3. **A `report`-like command** that wraps the existing core entry, for external agents (Claude Code, Codex) that cannot call a Durable tool. This is the 2nd-milestone Executor shape in the roadmap.

## Acceptance for closing this issue

An ADR (or a recorded decision that no ADR is needed) saying which option, and for any option above 1, what the filtered shell exposes and how a test proves it exposes nothing else. Do not implement before this is decided.

## Answer

Option 1: none. Executors report through `core.report` only. Revisit when a 2nd-milestone external Executor needs a shell `report`. No ADR needed: this keeps the current state. Record: `.scratch/layout/decisions.md` (Q8).
