# Codebase measurement map

This directory is the maintained source for what `verify-codebase` measures. Read the index, then use the matching file as the recipe.

## Baseline preconditions

Run `.agents/skills/verify-codebase/scripts/doctor.sh`; keep the previous report directory for comparison.

## Driving conventions

- Every measurement comes from one `.agents/skills/verify-codebase/scripts/metrics.ts` run; never mix numbers from two runs in one claim without `--baseline`.
- Static numbers (size, structure) are valid on a busy machine; timings are not.
- Treat every command as literal.

## Proof and skip reporting

- A number is proved by the report directory it came from.
- A branch the run did not execute is reported as `not run` with its reason, never as passing.
- A delta claim names both report directories.

## Features

- [Size](./size.md): lines and files by area, test-to-source ratio, largest source files.
- [Structure](./structure.md): import graph, cycles, cross-package edges, call sites of exported functions.
- [Verification branches](./verification-branches.md): every branch, what it touches, whether CI runs it, and its measured time and test count.
