# Move the paths and migrate a home

Status: needs-triage
Type: task
Blocked by: none (01 resolved)

## What

Change `packages/host/src/paths.ts` so `pivotPaths` returns the new directories, with one definition of the Ticket work root used by both `compose.ts` and `instructions.ts`. Add one command, `pivot migrate` (or a subcommand of the single entry in `.scratch/cli`), that moves an existing home to the new layout.

## The migration command

- Refuses while a host runs on that home (the operator socket answers or the single-instance check says so).
- Idempotent: a second run on a migrated home changes nothing and says so.
- Moves, does not copy: `bot/pivot.sqlite` with its `-wal` and `-shm`, `bot/telemetry.sqlite` and `bot/logs/` to `bot/state/`; `operator.sock` is recreated there, not moved. `bot/SOUL.md` and `bot/MAIN.md` become `bot/AGENTS.md` (concatenated in that order, each under a heading naming its old file, for the operator to edit); `bot/EXECUTOR.md` becomes `agent/AGENTS.md`. Creates `agent/.agents/skills/` empty (not `bot/.agents/skills/`: Main skills are deferred). Sets `agent/` to mode 0700.
- Takes a backup of the SQLite files first, with the online backup API, not a file copy while the WAL is live (as Batty's pi 1.5 migration documents). Verifies integrity and the table counts of the moved file.
- Leaves `agent/work/<id>` where it is. Existing Tickets keep their stored cwd; only new Tickets use `agent/tickets/<id>` (a Ticket's cwd is set once, when its conversation is created, `ticket-task.ts`).
- Prints each step and the command that undoes it.
- On the default prod home, tells the operator to reinstall the launch agent (its log paths change).

## Acceptance

1. `npm run check` and `npm run check:deps` pass.
2. A test migrates a fixture old-layout home in a temp `PIVOT_HOME` and shows: counts of Tickets, Receipts and Triggers are equal before and after; the files are where the new paths say; the old locations are empty.
3. `verify-environments` shows a sandbox home is migrated without touching the real `~/.pivot` (it records a file listing of the real one before and after).
4. A host started on a migrated home answers on the operator socket and resumes a Ticket created before the migration (Recovery still works; use the `test:kill` pattern once).
5. Running the old layout against the new code fails with a message that names the migration command (exit 78, as a configuration failure does).
