# One `pivot` command

Status: needs-triage

## Why

Pivot's host has six separate npm scripts, each its own entry file with its own argument handling: `start`, `setup`, `launchd`, `status`, `check-config`, `instructions` (`packages/host/package.json`, `packages/host/src/*-cli.ts`). There is no installed command, no shared help, no shared way to pick a Pivot, and no way for a person to use the operator server from a terminal beyond a test client (`packages/host/src/operator/client.ts`).

Pots (`pi-durable-bot`) is the reference: one binary, subcommands loaded lazily, a Unix-socket control endpoint that the CLI only calls, and failure messages that name the next step. See `.re0/research/pots-pi-durable-bot.md` (CLI notes) and the comparison in the session that created this issue.

## Goal

One `pivot` command for the person running Pivot. It starts and inspects Pivot, and talks to the Main Session through the operator server. It adds no new write path into the core: a person's words are still a Trigger from the `operator` source (ADR 0002, ADR 0011).

## Non-goals

- A command for Executor Sessions or the Main Session to call from their shell. Pots gives its agents `send`, `wake` and `call` in their shell. Pivot's Executor shell is filtered on purpose (ADR 0008), and Main's only write is a Trigger. Whether any in-shell command is wanted is a separate question; see issue 06.
- Replacing the operator server's protocol. The CLI is a client of it.
- Moving logic out of the core. The CLI parses arguments, calls, prints.

## Current state (read, not run)

| Today | File |
|---|---|
| `npm run start` runs the host | `packages/host/src/main.ts` |
| `npm run setup` writes `config.json` | `setup-cli.ts`, `setup.ts` |
| `npm run launchd` installs and controls the launchd job | `launchd-cli.ts` |
| `npm run status` reads open Tickets, pending Receipts, last Trigger per Thread (read-only, no running host needed) | `status-cli.ts` |
| `npm run check-config` checks config, auth, models, extensions; exit 78 on failure | `check-config-cli.ts` |
| `npm run instructions` prints the instruction layers | `instructions-cli.ts` |
| operator socket: `chat.say`, `chat.history`, `chat.follow`, `tickets.list`, `tickets.get`, `tasks.inspect`, `health.read` | `packages/host/src/operator/*` |

Exit-code convention already exists: 78 for configuration failure, 1 for others, 2 for launchd misuse.

## Questions to settle (grilling)

- Does `pivot` live in `packages/host` as a `bin`, or in a new `packages/cli`? ADR 0011 keeps the host the only caller that composes extensions; a CLI that only calls the socket needs no extension imports, which `check:deps` rule B1-B10 would enforce.
- Which commands work without a running host (read the SQLite file) and which need the socket? `status` today works offline.
- Argument parsing: a library (Pots uses Effect CLI) or `node:util` `parseArgs`. Pivot has no CLI dependency today.
- Is a build step acceptable? Pivot runs `.ts` directly on Node 24 (`node src/main.ts`); an installed `bin` needs a `#!/usr/bin/env node` entry that works from source.

## Issues

See `issues/`.
