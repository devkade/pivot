---
name: verify-codebase
description: "Measure Pivot's checkout and keep the numbers: lines by area, the module import graph (fan-in, fan-out, runtime and type-only cycles, cross-package edges), call sites of exported functions, and every verification branch with what real thing it touches and, when asked, its measured time and test count, compared against a previous run. Use before and after an optimization or cleanup, when asked how big, how tangled or how well verified the codebase is, which verification branches exist, or what a change cost in lines, imports or check time."
---

# Verify the codebase

Run both from the repository root: `.agents/skills/verify-codebase/scripts/doctor.sh`, then `node .agents/skills/verify-codebase/scripts/metrics.ts`.

## Launch

Nothing runs in the background. The checkout needs its own install: `pnpm install --frozen-lockfile` in it, a worktree included (pnpm links a workspace package beside the package that declares it, so those links resolve inside the worktree; doctor checks it). A worktree with neither resolves `@pivot/*` to the main checkout, and the unit timings measure the wrong tree. Both scripts move to the repository root that git reports, the canonical path, and `scripts/metrics.ts` hands that path to its children as `PWD`, so a symlinked `/tmp` (macOS) does not split the tree for `tsc`. `pnpm run typecheck` typed by hand under a symlinked path still reports false errors.

## Doctor

`scripts/doctor.sh`

## Drive

Branches run one at a time, so per-branch times add up to more than `pnpm run check`, which runs the unit areas in one parallel `node --test`. Compare a branch with the same branch of an earlier report, never with `check`'s total.


What the numbers are and are not:

- Imports are read from source text: `import`/`export ... from` and literal `import()`. `@pivot/<pkg>` resolves to that package's src/index.ts. A runtime cycle uses value imports; a type-only cycle vanishes at runtime.
- Call sites are textual: `name(` in another src file, not `x.name(`. A function passed as a value or called under another name is missed, and two functions with one name share a count. Use them to rank, not to prove.

## Evidence

A proof of a claim ("the cleanup removed 400 lines", "e2e got faster") is two report directories and the later run with `--baseline` set to the earlier, both taken with doctor's load warning absent for any timing claim.

## Cleanup

Keep the report directories: they are the baseline for the next run. Delete old ones by hand when they are no longer a baseline.

## Features

The map of what this skill measures is in `features/README.md`.
