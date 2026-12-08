---
name: verify-codebase
description: "Measure Pivot's checkout and keep the numbers: lines by area, the module import graph (fan-in, fan-out, runtime and type-only cycles, cross-package edges), call sites of exported functions, and every verification branch with what real thing it touches and, when asked, its measured time and test count, compared against a previous run. Use before and after an optimization or cleanup, when asked how big, how tangled or how well verified the codebase is, which verification branches exist, or what a change cost in lines, imports or check time."
---

# Verify the codebase

The surface here is the checkout itself, not the running app (that is `verify-pivot`). One script reads the tracked files, optionally runs the cheap verification branches, and writes a report a later run can be compared with. It changes nothing in the checkout.

| Script | Does |
|---|---|
| `scripts/doctor.sh` | Read-only: is this checkout worth measuring, and will timings mean anything |
| `scripts/metrics.ts [--tests none\|fast\|full] [--out <dir>] [--baseline <dir>]` | Measure and write `metrics.json` and `metrics.md` (and one log per branch it ran) |

Run both from the repository root: `.agents/skills/verify-codebase/scripts/doctor.sh`, then `node .agents/skills/verify-codebase/scripts/metrics.ts`.

## Launch

Nothing runs in the background. The checkout needs its own install: `pnpm install --frozen-lockfile` in it, or, for a worktree made with `pnpm run worktree -- <path> <branch>`, the install it ran there out of the shared store (pnpm links a workspace package beside the package that declares it, so those links resolve inside the worktree; doctor checks it). A worktree with neither resolves `@pivot/*` to the main checkout, and the unit timings measure the wrong tree. Both scripts move to the repository root that git reports, the canonical path, and `metrics.ts` hands that path to its children as `PWD`, so a symlinked `/tmp` (macOS) does not split the tree for `tsc`. `pnpm run typecheck` typed by hand under a symlinked path still reports false errors.

## Doctor

`scripts/doctor.sh` prints one line per check and exits 1 when the checkout cannot be measured (node older than 24, not the Pivot repository, `@pivot/*` linked to another tree). Warnings do not stop it but say what they spoil:

- uncommitted files: the numbers describe the working tree, and the report title says how many;
- 1-minute load above the core count, or other `node --test` processes: timings are inflated; measure static numbers now and time the branches later;
- no Java runtime: the TLA+ branches stay listed as not run.

## Drive

| Mode | Runs | Takes |
|---|---|---|
| `--tests none` | static size, structure, branch inventory | seconds |
| `--tests fast` (default) | plus `typecheck`, `check:deps`, `check:stale-paths`, `check:internal-config`, `check:tests` and each unit area, one after another | about 30 s on an idle machine |
| `--tests full` | plus the e2e suite at `PIVOT_KILL_REPEATS=1` with the compile cache, as CI runs it | about 20 s more on an idle machine |

Branches run one at a time, so per-branch times add up to more than `pnpm run check`, which runs the unit areas in one parallel `node --test`. Compare a branch with the same branch of an earlier report, never with `check`'s total.

To compare with an earlier run pass `--baseline <its dir>`: size, area lines and branch times get a delta in parentheses.

What the numbers are and are not:

- Lines are non-blank lines of tracked files, by area (the `AREAS` table in the script). Untracked files are not counted.
- Imports are read from source text: `import`/`export ... from` and literal `import()`. `@pivot/<pkg>` resolves to that package's `src/index.ts`. A runtime cycle uses value imports; a type-only cycle vanishes at runtime.
- Call sites are textual: `name(` in another src file, not `x.name(`. A function passed as a value or called under another name is missed, and two functions with one name share a count. Use them to rank, not to prove.
- `touches` in the branch table says what real thing a branch exercises (types, fakes, real processes and SQLite, real Discord), so a reader can tell a check of the designers' own model from one that meets the outside world.

## Evidence

Each run writes `$HOME/.local/state/pivot/verify-codebase/<UTC time>-<sha>/` (or `--out`):

- `metrics.json`: every number, for a later `--baseline`;
- `metrics.md`: the report a person reads;
- `<branch>.log`: the full output of each branch it ran.

A proof of a claim ("the cleanup removed 400 lines", "e2e got faster") is two report directories and the `metrics.md` of the later run with `--baseline` set to the earlier, both taken with doctor's load warning absent for any timing claim.

## Cleanup

The script starts nothing that outlives it and writes only under the output directory. Keep the report directories: they are the baseline for the next run. Delete old ones by hand when they are no longer a baseline.

## Features

The map of what this skill measures is in `features/README.md`.
