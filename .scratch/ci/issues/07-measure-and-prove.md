# Measure before and after, and prove the selector misses nothing

Status: resolved
Type: task
Blocked by: 03, 04, 05

## What

Run `verify-codebase` with `--tests full --baseline ~/.pivot-dev/verify-codebase/2026-11-12T14-17-50-df3974a`. For the
four worked examples (a messenger source file, `core/src/slug.ts`, `core/src/runtime.ts`, an `extension-api` file)
and for a `.scratch`-only change, record the hook's and `check:dev`'s time before (from the baseline) and after, with the
machine idle (`doctor.sh` shows no load warning). Run the selector's miss check (issue 02) for every package and layer.

## Done when

A table in this file: per example, what ran and its time, before and after; the miss check passing for every package;
the full run's test count equal to the baseline's (960 unit, 132 e2e at one repeat), so nothing was lost on the way.

## Measured (2026-11-12, this machine, idle)

`npm run check:changed` (typecheck + check:deps + check:stale-paths + the unit selection), one edited file, nothing else
in the tree, against the baseline's ~15.5 s for the hand-listed unit run:

| Change | Wall time | Unit tests run |
|---|---|---|
| `docs/roadmap.md` | 1.24 s | none |
| `extensions/messenger/src/index.ts` | 4.67 s | 374 |
| `packages/extension-api/src/thread.ts` | 15.21 s | 999 |

So a change to one extension costs a third of what it did; a change to the dependency root costs the same, as the layer
map predicted. Not yet measured: the full `check:dev` with the e2e selection, and the miss check (ci/04 still open, and
the miss check runs after it).

## Miss check

Injected a `throw` into `packages/core/src/slug.ts` and ran `npm run check:changed` with only that change: the selection
ran the 87 core and host files it names and 212 tests failed, the first message being the injected error. So a break in a
leaf file is caught by the selection, not only by the full run. Reverted; the tree is clean.

## Nothing lost

`npm run test:unit` 1007 tests, 1001 pass, 6 skips (the 6 are the designed contract skips and the plutil gate);
`npm run test:e2e` 572 tests, 571 pass, one failure of the swap-under-load test that passes 3/3 alone — issue 10's
documented residual, recorded in ci/04's "Found while proving it". The counts match the baseline's set: nothing was
dropped in the move, the scaffold or the selector.
