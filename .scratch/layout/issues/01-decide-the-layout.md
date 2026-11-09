# Decide the home layout

Status: resolved
Type: grilling

## Question

Take the full re-layout (config, secrets, state, agent), the cheaper alternative (keep `bot/` and `agent/`), or a middle form such as only splitting `secrets/` and `state/` out of `bot/`?

## To settle

1. Is "the operator's folder is fit for git" a real need? If the operator does not version `SOUL.md` and `config.json` today, the split's main benefit is smaller.
2. Does a split of `secrets/` help, given the same-OS-user exposure (ADR 0008)? It helps backups and repositories, not isolation. Say so in the ADR.
3. Is the Ticket skill snapshot (copy into `tickets/<id>/.skills/`) accepted? It is independent of the rest: it works with either layout. If accepted, record it in the skills issue and not here.
4. Verification homes: always outside prod? Where (`~/.pivot-lab`, `~/.pivot/../`, a temp directory)? The `verify-pivot` and `verify-environments` skills define today's locations (not read in full).
5. What happens to the `bot/issues/` directory (it holds one bug note, `2026-11-04-misrouted-followup-to-candidate-ticket.md`, read, not run)? Not state, not config; likely a doc that belongs in the repository.
6. Compatibility: should the host accept both layouts for one release (a read of the old path with a warning) or refuse and tell the operator to run the migration? Fewer moving parts says refuse.

## Acceptance for closing

An ADR that states the layout chosen, the reasons, what it costs and what it does not fix (the same-user exposure). If the full re-layout: the ADR supersedes the path text of ADR 0012 and 0013. Do not implement before this is decided.

## Answer

Split by role: `bot/` for Main, `agent/` for Executors, each with its own `AGENTS.md` and `.agents/skills/`, changed in one go with one migration script. The owner-based split (`config/`, `secrets/`, `state/`) was rejected because Main's files would sit on an Executor's upward search path. Full record: [../decisions.md](../decisions.md); ADR draft: [../adr-draft.md](../adr-draft.md). Questions 4 and 5 (verification homes, `bot/issues/`) stay open in issues 02 and 04.
