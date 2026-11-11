# Single `pivot` entry that dispatches to the existing commands

Status: needs-triage
Type: task

## What

Add one executable entry (`pivot`) with subcommands `start`, `setup`, `launchd`, `status`, `check-config`, `instructions`, each calling the code the matching `*-cli.ts` file runs today. The old npm scripts keep working and call the same functions.

## Why

Six entry files each set their own `process.exitCode` and parse `process.argv` by hand. A person has to remember which npm script does what, from which directory.

## Acceptance

- `pivot --help` lists every subcommand with a one-line description; `pivot <cmd> --help` works.
- An unknown command prints the list and exits non-zero.
- Exit codes are unchanged: 78 for configuration failure (check-config, instructions), 1 for other failures, 2 for launchd misuse. A test asserts them through the new entry.
- Subcommands are loaded with dynamic `import()`, so `pivot status` does not load the extensions or the core's Durable setup (Pots does this because its agent shell calls `pots` often; Pivot's reason is startup time of the read-only commands).
- `npm run check` passes, including `check:deps`: the entry imports the host's public pieces only.

## Open

Where the `bin` lives and how it is installed (`npm link`, a `bin` field, a launchd-safe absolute path). Blocked by nothing; decides issue 02.
