# Read commands: `tickets`, `ticket`, `health`, `inspect` over the socket

Status: needs-triage
Type: task
Blocked by: 01, 02

## What

Subcommands over `tickets.list`, `tickets.get`, `health.read` and `tasks.inspect`, with a text view for people and `--json` for scripts. Fold the existing `status` into this family: it keeps working with no host running (it reads the SQLite file today) and says so.

## Why

`status` is read-only and offline today; the operator server can answer the same questions from a live host and more (`health.read`, `tasks.inspect`). Pots' commands return `text` for people and structured data for scripts from one handler (`printResult`).

## Acceptance

- Each command's `--json` output is the operator method's result, unchanged; the text view is derived from it.
- `pivot status` with no host: reads the file, prints `host: not running`, exit 0. With a host: same data, plus the Health board.
- No command here writes. A test lists the methods each command may call and fails on any other.
- Open Tickets, pending Receipts and last Trigger per Thread (today's `status` content) are all still present.
