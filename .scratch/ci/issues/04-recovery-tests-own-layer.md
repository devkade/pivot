# The core's crash-recovery tests are their own layer

Status: resolved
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

## Done

18 files moved to `packages/core/test/recovery/` (attention/compaction/concurrent/follow-recovery, `recovery-*`,
`stop-*`, `retry-core`), their relative imports following; 136 tests, all pass there.

The selector knows the layer: `unitFilesFor` drops `packages/core/test/recovery/**` unless a changed path is one of the
eight files `verify-ticket-periods` names, the extension API, one of the shared crash kits, or the layer itself, and
`--list` says when it skipped them. `PERIOD_FILES` is a constant, and a test asserts every file in it exists, so a
renamed period file fails loudly instead of silently skipping the crash layer.

Measured against the 142 unit files: a core leaf (`slug.ts`) now selects 87 files instead of 142 (10.1 s, was ~15.5 s);
a period file (`report.ts`) still selects 105, including the crash layer.

## Found while proving it

A full `npm run check:dev` run (under the machine's load) failed once in
`packages/e2e/test/swap/swap.e2e.test.ts` with `socket hang up` (ECONNRESET), then passed 3 of 3 when run alone. That is
issue 10's documented residual (a connection that reaches a departing generation during the handover), visible only under
load. Left as is: the test asserts what the design promises, and weakening it would hide the residual.
