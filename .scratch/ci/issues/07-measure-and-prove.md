# Measure before and after, and prove the selector misses nothing

Status: ready-for-agent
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
