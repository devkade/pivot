# The core's crash-recovery tests are their own layer

Status: ready-for-agent
Type: task
Blocked by: 02

## What

Two core files take most of the core's time: `follow-recovery.test.ts` (8.6 s) and `recovery-points.test.ts` (8.6 s),
with the other Recovery and stop/retry crash tests next to them (`evidence-layers.md` section 1). Move the crash and
Recovery tests under `packages/core/test/recovery/`; the selector runs them only when a file in the
`verify-ticket-periods` list changes (`ticket-task.ts`, `report.ts`, `deliver.ts`, `stop.ts`, `recovery.ts`,
`assignment.ts`, `ticket-lookup.ts`, `runtime.ts`), or `extension-api`, or the recovery kit itself. Read the list
from one place both use (the skill's list becomes a file the selector imports, or the reverse).

## Done when

A change to `packages/core/src/slug.ts` runs the core's unit tests without the recovery layer (measured time, against
13 s today); a change to `report.ts` runs both; the full unit run still has every test.
