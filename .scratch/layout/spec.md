# Re-lay Pivot's home by role: bot for Main, agent for Executors

Status: needs-triage

Decisions: [decisions.md](decisions.md). ADR draft: [adr-draft.md](adr-draft.md).

## Target layout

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

## What changes from today

| Today | Target |
|---|---|
| `bot/pivot.sqlite`, `telemetry.sqlite`, `operator.sock`, `logs/` | `bot/state/` (proposal R4-1) |
| `bot/SOUL.md`, `bot/MAIN.md` | `bot/AGENTS.md` (the operator merges them) |
| `bot/EXECUTOR.md` | `agent/AGENTS.md` |
| none | `agent/.agents/skills/` (Main skills deferred; `bot/.agents/skills/` not created) |
| `agent/work/<ticketId>` | `agent/tickets/<ticketId>` for new Tickets; existing Tickets keep their stored cwd (set once at conversation creation, `ticket-task.ts`) |
| `agent/` mode 0755 | 0700 |
| `~/.pivot/verify*/` inside the prod home | under the dev home: `~/.pivot-dev/verify*/` (proposal R4-2, R5-9) |

Paths are built in one place, `packages/host/src/paths.ts`; `workRoot` is built twice (`compose.ts`, `instructions.ts`) and must become one definition. About 52 lines outside `.re0/` name `.pivot/bot` or `bot/config.json`; most stay valid because `bot/` keeps its name and `config.json` stays in it.

## Non-goals

- Closing the same-OS-user exposure (ADR 0008).
- Deciding Cron's policy (`cron/issues/01`).

## Issues

- 01 Decide the layout (resolved)
- 02 Move the paths and migrate a home
- 03 Update every reference
- 04 Move verification homes out of prod
