# Move the paths and migrate a home

Status: resolved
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

## Answer

Done in one change, with personality/02 (Q1: no period in which both layouts work).

- `packages/host/src/paths.ts` returns `{homeDir, botDir, agentDir}` and owns every path: `stateDirOf(bot)`, `ticketWorkRoot(agent)` (= `agent/tickets`), `agentHomeOf`, `executorSkillsDirOf` (`agent/.agents/skills`), `mainInstructionsPathOf` (`bot/AGENTS.md`), `executorInstructionsPathOf` (`agent/AGENTS.md`). `compose.ts` and `instructions.ts` both call `ticketWorkRoot`, so the Executor's work root and the environment fact cannot disagree.
- `packages/host/src/home-layout.ts` refuses a home of the old layout (`bot/pivot.sqlite`, `telemetry.sqlite`, `SOUL.md`, `MAIN.md`, `EXECUTOR.md`) with `ConfigError` code `layout`, exit 78, naming `npm run migrate -w @pivot/host`. `main.ts` checks before opening storage; `loadInstructions` checks for `check-config` and `instructions`; `agent/work/` is not a trigger, because an existing Ticket keeps its stored cwd.
- `packages/host/src/migrate.ts` + `migrate-cli.ts` + the `migrate` script: refuses while the operator socket answers, idempotent, backs up each database with `node:sqlite`'s `backup` (the online backup API) and verifies `pragma integrity_check` plus every table's row count against the source, moves `pivot.sqlite`/`telemetry.sqlite`(+wal, shm)/`logs/` into `bot/state/`, removes the stale socket, merges `SOUL.md`+`MAIN.md` into `bot/AGENTS.md` and `EXECUTOR.md` into `agent/AGENTS.md` (each under `# From <old file>`), creates `agent/.agents/skills/` and sets `agent/` to 0700, keeps `agent/work/`, prints each step with its undo, and on the default home says to reinstall the LaunchAgent. It refuses rather than overwrites when a target `AGENTS.md` already exists beside the old files, and when a state file exists on both sides.
- `deploy.sh` reads `bot/state/pivot.sqlite`, `bot/state/logs/`, and keeps its copy in `bot/state/backups/`; the plist template's log paths follow. `verify-environments`' fixtures and `verify-pivot`'s scripts follow the same paths.
- Tests: `packages/host/test/migrate.test.ts` (6 cases: counts preserved, files moved, both AGENTS.md texts, 0700, skills dir, `agent/work` untouched, idempotent, refuses while a host runs, refuses an existing target, prod-home note), `paths.test.ts`, `instructions.test.ts` (old layout stops naming the migration), `check-config.test.ts` (old layout is one FAIL line naming the command).

Two things the proof found, both now covered by a test:

- **A database still in WAL mode has no tables in its main file.** A first draft counted and moved `bot/pivot.sqlite` alone; a real sandbox database reported "no tables" and the rows lived in `pivot.sqlite-wal`. The migration now checkpoints (`pragma wal_checkpoint(truncate)`, safe because no host runs) before the backup and the counts, and it re-reads the directory at move time, because a read can create or remove a `-wal` or `-shm`.
- **Merging two instruction files needed something to undo to.** The old files are copied into `bot/state/backups/<stamp>/instructions/` before they are removed, so each undo line is a real command (`cp … && rm …`) rather than a promise.

Proof: `npm test` 1396 passed, 1 skipped, 0 failed. `verify-environments`: isolation 19/19 at `20261110-000416`, deploy sandbox 25/25 at `20261110-000433` (it now builds its fixture under `bot/state/`). End to end outside the suite, on a real sandbox database copied into an old-layout home: the host refused the old home (exit 78, naming the command), `npm run migrate -w @pivot/host` moved it (documents 5, record_ids 6, document_revisions 5 in the backup, the moved file and the destination check alike), and a host started on the migrated home logged `pivot: open (attempt 1)`. `agent/work/t-legacy/notes.txt` survived, `bot/AGENTS.md` and `agent/AGENTS.md` carry the old text under `# From <file>` headings, and `bot/` afterwards holds only `AGENTS.md`, `config.json`, `auth.json` and `state/`.
