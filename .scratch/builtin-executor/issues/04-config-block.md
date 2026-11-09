# One `executors.builtin` config block

Status: needs-triage
Type: task

## What

Move `executors.maxTurns` into `executors.builtin` and add the Built-in Executor's settings there: `model`, `thinking`, `maxTurns`, `skills` (issue 01), `extensions` (issue 03), `images` (issue 02). Ship with the layout change so the config moves once; the migration script rewrites the old key.

## Acceptance

`npm run check-config` validates the block and rejects the old key with the migration command (exit 78). `config.schema.json` is regenerated.
