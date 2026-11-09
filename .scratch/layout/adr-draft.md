# Draft ADR: Pivot's home is split by role, and each role reads its own AGENTS.md and .agents/skills

> Draft in `.scratch/`, not in `docs/adr/`. Supersedes in part ADR 0013 (the layer table and its file names) and the path text of ADR 0012 and ADR 0008. Numbered when it moves to `docs/adr/`.

`<PIVOT_HOME>` holds two folders. `bot/` is Main's side and holds what the operator and the system write. `agent/` is the Executors' side and holds what Executors may write and read.

```
<PIVOT_HOME>/                      nothing else at the root
  bot/            0700             Main's side; the operator's and the system's files
    AGENTS.md                      Main's instructions (replaces SOUL.md and MAIN.md)
    (.agents/skills/<name>/)       reserved for Main's skills; not created now (Main skills deferred)
    config.json
    auth.json     0600
    state/                         machine-written: pivot.sqlite (+wal, shm), telemetry.sqlite, operator.sock, logs/
  agent/          0700             the Executors' side; trusted as a read source
    AGENTS.md                      Executors' instructions (replaces EXECUTOR.md)
    .agents/skills/<name>/         Executors' skills
    tickets/<ticketId>/            a Ticket's cwd (replaces work/<ticketId>)
    home/                          the shell's HOME (unchanged)
    <anything else>                what the agent keeps across Tickets
```

Each role's instructions are the core layer, the generated environment layer, and its folder's `AGENTS.md`. Main reads `bot/AGENTS.md` (the host reads it for Main); an Executor reads `agent/AGENTS.md`. Executors' skills are `agent/.agents/skills/`, plus the skills named in an allow list from `~/.agents/skills` (shared with the user's other agents; an exception to ADR 0012, since it lies outside `PIVOT_HOME`). Executors read `SKILL.md` themselves. Main gets no skills for now. If it does later, they live in `bot/.agents/skills/` and reach Main through a `skill` tool, because Main has no file tools (ADR 0001). The core layer stays first and is never replaced. The project layer of ADR 0013 (`instructions.projects`) is unchanged.

The split is by role because of where a Ticket runs. A Ticket's cwd is `agent/tickets/<ticketId>`. A tool that searches upward for `AGENTS.md` or `.agents/skills` from there reaches `agent/` and never `bot/`, so an external Executor gets the Executors' files by the standard search and never Main's.

## Considered Options

- **Split by owner** (`config/`, `secrets/`, `state/`, `agent/`): cleaner for backups and for versioning the operator's files, but Main's skills and instructions would sit on an Executor's upward path or need a non-standard name.
- **Keep SOUL.md, MAIN.md and EXECUTOR.md**: separates shared tone from role rules, but three files per instance and two names for one idea. Text both roles need is now written in both `AGENTS.md` files.
- **Keep EXECUTOR.md operator-only in `bot/`**: Executors could not change their own instructions. Rejected for now; added back by a new ADR if needed.
- **Copy skills into each Ticket folder**: fixes the list per Ticket and stops a skill an Executor writes from spreading, but costs a copy per Ticket. Rejected.
- **A separate `agent/workspace/` and a Workspace term**: one more level and one more word for no gain. `agent/` is the Executors' folder.

## Consequences

- An Executor can change `agent/AGENTS.md` and `agent/.agents/skills/`. A change to `AGENTS.md` reaches later Tickets only, because a Ticket's instructions are applied when its conversation is created. The skill list is re-read on every request, so a new skill reaches running Tickets too, and the prompt cache misses when the list changes.
- "Pivot never writes the operator's files" (ADR 0013) now reads: Pivot's code never writes `bot/AGENTS.md` or `agent/AGENTS.md`; an Executor may write the latter.
- An Executor still runs as the same OS user and can read `bot/` by absolute path (ADR 0008 accepted risk, unchanged).
- External Executors must load skills and instructions with explicit paths or accept that an upward search also reaches the user's own home.
- The old layout (`bot/pivot.sqlite`, `bot/SOUL.md`, `agent/work/`) is migrated by one script; the host refuses to start on the old layout and names the script (exit 78).
