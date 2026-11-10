# Pivot

Reach for the doc that answers the question:

- Term or concept (Ticket, Router, Executor): `GLOSSARY.md`.
- Why a decision was made: `docs/adr/` (filenames state the decision).
- Structure and which dependency does what (durable, chord, telemetry): `docs/architecture/overview.md`.
- Scope and slices: `docs/roadmap.md`. Open work and what blocks it: `npm run issues` (and `npm run issues:frontier` for what can start now).
- Earlier reasoning and research evidence: `.re0/` (Korean).
- Model providers and logins are Pi's own (`~/.pi/agent/auth.json`, `models.json`; ADR 0016).
- Runtime files of a deployment (`~/.pivot/bot/config.json`, `AGENTS.md`, state under `~/.pivot/bot/state/`; Executor work dirs under `~/.pivot/agent/tickets/`) and what a running Pivot is doing: `npm run status -w @pivot/host` (read-only: open and recent Tickets, pending Receipts, last Trigger per Thread) and `npm run check-config -w @pivot/host` (offline check of config, auth, models and each plugin; exit 78 on failure) and `npm run instructions -w @pivot/host` (prints the instruction layers Main and the Executor would start with: ADR 0013).

Write all docs in English. Run `npm run check` before committing (the pre-commit hook runs the fast part, CI runs all; enable the hook with `git config core.hooksPath .githooks`).

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/` (no GitHub Issues, no remote tracker); planning stays in `docs/roadmap.md`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary, written in each issue file's `Status:` line: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Rules no check enforces

- Wording a model reads (`instructions/*.md`, the Watchdog's in its plugin) is pinned by hash: edit the file and its pin in one commit and say what you measured. The core text is only appended to, never replaced ([ADR 0013](docs/adr/0013-instructions-are-ordered-layers-and-the-core-layer-is-never-replaced.md)).
- A new option that is off leaves text and behaviour byte for byte unchanged, with a test that says so ([ADR 0002](docs/adr/0002-all-input-goes-through-the-router.md)).
- A setting that configures a Durable conversation needs a test that reopens with a changed value: Durable applies an agent only when it creates the conversation.
- A new tunable is a count or a size, never a duration, with its default in the schema description and a row in `docs/environments.md`.
- Name the test or run behind a behaviour you claim in an ADR or doc, or say it is untested. A host, core, messenger or Executor change is not done until the matching `verify-pivot` journey ran.
- Read and validate at the boundary and give the core plain values. A comment says a non-obvious why. A fixture a second test needs goes to the kit.
