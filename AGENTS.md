# Pivot

Reach for the doc that answers the question:

- Term or concept (Ticket, Router, Executor): `GLOSSARY.md`.
- Why a decision was made: `docs/adr/` (filenames state the decision).
- Structure and which dependency does what (durable, chord, telemetry): `docs/architecture/overview.md`.
- Scope and slices: `docs/roadmap.md`.
- Earlier reasoning and research evidence: `.re0/` (Korean).
- Runtime files of a deployment (`~/.pivot/bot/config.json`, `auth.json`, `AGENTS.md`, state under `~/.pivot/bot/state/`; Executor work dirs under `~/.pivot/agent/tickets/`) and what a running Pivot is doing: `npm run status -w @pivot/host` (read-only: open and recent Tickets, pending Receipts, last Trigger per Thread) and `npm run check-config -w @pivot/host` (offline check of config, auth, models and each plugin; exit 78 on failure) and `npm run instructions -w @pivot/host` (prints the instruction layers Main and the Executor would start with: ADR 0013).

Write all docs in English. Run `npm run check` before committing (the pre-commit hook runs the fast part, CI runs all; enable the hook with `git config core.hooksPath .githooks`).

## Agent skills

### Issue tracker

Issues live as local markdown files under `.scratch/` (no GitHub Issues, no remote tracker); planning stays in `docs/roadmap.md`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary, written in each issue file's `Status:` line: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
