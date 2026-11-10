# The home is split by role, and each role reads its own AGENTS.md

> Supersedes the `soul` and `role` rows of [ADR 0013](0013-instructions-are-ordered-layers-and-the-core-layer-is-never-replaced.md), the listing of `bot/`'s contents in [ADR 0012](0012-one-pivot-home-moves-a-whole-instance-so-prod-dev-and-lab-never-share-state.md), and the names `SOUL.md`, `MAIN.md` and `EXECUTOR.md`.

`<PIVOT_HOME>` holds two folders. `bot/` is Main's side and holds what the operator and the system write. `agent/` is the Executors' side and holds what Executors may write and read.

```
<PIVOT_HOME>/                      nothing else at the root
  bot/            0700             Main's side; the operator's and the system's files
    AGENTS.md                      Main's instructions (replaces SOUL.md and MAIN.md)
    (.agents/skills/<name>/)       reserved for Main's skills; not created now (Main skills deferred)
    config.json
    auth.json     0600             no longer read since ADR 0016 (Pi's logins)
    state/                         machine-written: pivot.sqlite (+wal, shm), telemetry.sqlite, operator.sock, logs/, backups/
  agent/          0700             the Executors' side; trusted as a read source
    AGENTS.md                      Executors' instructions (replaces EXECUTOR.md)
    .agents/skills/<name>/         Executors' skills
    tickets/<ticketId>/            a Ticket's cwd (replaces work/<ticketId>)
    home/                          the shell's HOME (unchanged)
    work/<ticketId>/               legacy: existing Tickets keep their stored cwd, no new ones are made here
    <anything else>                what the agent keeps across Tickets
```

Each role's instructions are the core layer, the generated environment layer, and its folder's `AGENTS.md`. Main reads `bot/AGENTS.md` (the host reads it for Main); an Executor reads `agent/AGENTS.md`. Executors' skills are `agent/.agents/skills/`, plus the skills named in an allow list from `~/.agents/skills` (shared with the user's other agents; an exception to ADR 0012, since it lies outside `PIVOT_HOME`). Executors read `SKILL.md` themselves. Main gets no skills for now. If it does later, they live in `bot/.agents/skills/` and reach Main through a `skill` tool, because Main has no file tools (ADR 0001). The core layer stays first and is never replaced. The project layer of ADR 0013 (`instructions.projects`) is unchanged.

The split is by role because of where a Ticket runs. A Ticket's cwd is `agent/tickets/<ticketId>`. A tool that searches upward for `AGENTS.md` or `.agents/skills` from there reaches `agent/` and never `bot/`, so an external Executor gets the Executors' files by the standard search and never Main's.

There is no period in which both layouts work. The host refuses a home that still has the old files (`SOUL.md`, `MAIN.md`, `EXECUTOR.md`, `bot/pivot.sqlite`, `bot/telemetry.sqlite`) with exit code 78 and the command that fixes it. `npm run migrate -w @pivot/host` moves a home: the database, telemetry and logs into `bot/state/` (backed up first with SQLite's online backup API, then checked for integrity and row counts), `SOUL.md` and `MAIN.md` into `bot/AGENTS.md` (each under a heading naming its old file), `EXECUTOR.md` into `agent/AGENTS.md`, an empty `agent/.agents/skills/`, and `agent/` at mode 0700. It refuses while a host runs on that home, is idempotent, prints every step with its undo, and never touches `agent/work/`.

## Considered Options

- **Change the layout in stages**: two layouts live at once, and every path needs a both-ways branch until the last stage. Rejected: the migration is one command, and a wrong path either works or stops with a message.
- **Keep `SOUL.md` as a shared layer and add `MAIN.md`/`EXECUTOR.md` beside it**: what ADR 0013 had. Two files to edit for one role, and no single file an external Executor finds by the standard search. Rejected: text both roles need is written in both files.
- **One instruction file for both roles**: Main would get the Executors' rules and vice versa. The role split exists because an Executor may edit `agent/AGENTS.md`; a change reaches later Tickets, not the running one.
- **A separate `agent/skills/` and a `workspace/` folder**: a second place for skills, and a shared tree no Ticket owns. Rejected: `.agents/skills/` is what the standard search finds, and a Ticket keeps its own directory.
- **Keep `pivot.sqlite` in `bot/` and split only the agent side**: half the goal, and a listing of `bot/` still mixes the operator's files with machine-written ones.
- **Copy the database instead of using the online backup API**: a file copy while the WAL is live loses what the WAL holds. The backup API and a row-count check are what the migration uses.

## Consequences

- An old home does not start. The operator runs one command, and `check-config` is the offline place that names it first.
- Existing Tickets keep their stored cwd under `agent/work/`, so a Resume finds its files. Only new Tickets run in `agent/tickets/`.
- The LaunchAgent's log paths move, so a migrated prod home needs `npm run launchd -w @pivot/host -- install --yes`.
- `deploy.sh` reads and backs up `bot/state/pivot.sqlite` and keeps its copy under `bot/state/backups/`.
- Verification run directories, which are evidence rather than instance state, moved out of prod's home to `~/.pivot-dev/verify*` in the same change.
