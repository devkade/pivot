# Replace the soul and role layers with one AGENTS.md per role

Status: needs-triage
Type: task
Blocked by: none; ships in the same change as layout/02

## What

Per `.scratch/layout/decisions.md` (Q6, R4-5) and the ADR draft: the host reads `bot/AGENTS.md` as Main's operator layer and `agent/AGENTS.md` as the Executors'. Remove the `soul` and `role` layers and the `SOUL.md`, `MAIN.md`, `EXECUTOR.md` file names from `packages/host/src/instructions.ts`, `instructions-cli.ts` and their tests. Keep the size cap with exit 78. The core layer and the project layer are unchanged.

Must ship with layout/02: the migration script writes the new files, and the host must read them in the same release (no period where both layouts work, Q1).

## Acceptance

- `npm run instructions` prints, per role: core, environment, the role's `AGENTS.md` (and for Executors the project layers).
- An old file (`SOUL.md`) present at start is reported with the migration command, exit 78.
- The core layer's wording hashes are unchanged.
