# Pivot

Reach for the doc that answers the question:

- Term or concept (Ticket, Router, Executor): `GLOSSARY.md`.
- Why a decision was made: `docs/adr/` (filenames state the decision).
- Structure and which dependency does what (durable, chord, telemetry): `docs/architecture/overview.md`.
- Scope and slices: `docs/roadmap.md`.
- Earlier reasoning and research evidence: `.re0/` (Korean).
- Runtime files of a deployment (`~/.pivot/bot/config.json`, `auth.json`, `pivot.sqlite`; Executor work dirs under `~/.pivot/agent/`) and what a running Pivot is doing: `npm run status -w @pivot/host` (read-only: open and recent Tickets, pending Receipts, last Trigger per Thread) and `npm run check-config -w @pivot/host` (offline check of config, auth, models and each plugin; exit 78 on failure) and `npm run instructions -w @pivot/host` (prints the instruction layers Main and the Executor would start with: ADR 0013).

Write all docs in English. Run `npm run check` before committing (it includes `npm run lint`, Biome in lint-only mode; the pre-commit hook runs the fast part, CI runs all; enable the hook with `git config core.hooksPath .githooks`).

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `devkade/pivot` (via the `gh` CLI), but none are created until the 1st milestone starts; until then planning lives in `docs/roadmap.md`. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
