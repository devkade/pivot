# Implement the Main `skill` tool

Status: needs-triage
Type: task
Deferred: the operator decided Main needs no skills for now (record: `.scratch/layout/decisions.md`, Q5). Do not start until that changes.
Blocked by: the operator's deferral above; layout/02 (resolved). The shared loader this once named is wontfix now, so a loader decision is part of starting it (a reference here would read as a blocker that can never clear)

## What

Per `skills/issues/02` (resolved): the host loads `<PIVOT_HOME>/bot/.agents/skills/`; when at least one skill exists, Main gets a read-only `skill {name}` tool that returns a listed skill's body, and a prompt section listing names and descriptions. No path argument.

## Acceptance

The four checks in `skills/issues/02`: unchanged prompt and tool list with no skills; listed body reaches the model, unlisted names and paths do not; no file outside the folder is readable by Main; an A/B on a fixed set of Triggers shows routing unchanged. Plus: `npm run instructions` lists Main's skills.
