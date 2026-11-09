# Replace the soul and role layers with one AGENTS.md per role

Status: resolved
Type: task
Blocked by: none; ships in the same change as layout/02

## What

Per `.scratch/layout/decisions.md` (Q6, R4-5) and the ADR draft: the host reads `bot/AGENTS.md` as Main's operator layer and `agent/AGENTS.md` as the Executors'. Remove the `soul` and `role` layers and the `SOUL.md`, `MAIN.md`, `EXECUTOR.md` file names from `packages/host/src/instructions.ts`, `instructions-cli.ts` and their tests. Keep the size cap with exit 78. The core layer and the project layer are unchanged.

Must ship with layout/02: the migration script writes the new files, and the host must read them in the same release (no period where both layouts work, Q1).

## Acceptance

- `npm run instructions` prints, per role: core, environment, the role's `AGENTS.md` (and for Executors the project layers).
- An old file (`SOUL.md`) present at start is reported with the migration command, exit 78.
- The core layer's wording hashes are unchanged.

## Answer

Shipped with layout/02. `instructions.ts` has the layers `environment`, `role`, `project`; the `soul` layer is gone and the role layer is `bot/AGENTS.md` for Main and `agent/AGENTS.md` for an Executor. The `SOUL.md`, `MAIN.md` and `EXECUTOR.md` names appear in code only in `home-layout.ts`, as the markers of an old home that must be migrated. The size cap (16,000 characters) and exit 78 are unchanged, and a test asserts the cap still fails naming the file.

`npm run instructions` prints, per role, the environment layer and that role's `AGENTS.md`; a project layer is still quoted under the Executors' one. ADR 0014 records the decision and supersedes the two rows of ADR 0013.
