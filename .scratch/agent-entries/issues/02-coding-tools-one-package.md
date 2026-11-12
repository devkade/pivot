# `@pivot/coding-tools`: one package, four entries, out of the core

Status: resolved
Type: task

## What

The four coding tools are always wanted together (the owner, 2026-11-12, after reading Ultimate's `coding-tools`), so the
package is one and the entries are four: `tool-bash`, `tool-read`, `tool-write`, `tool-edit`, each with
`settings.tool` naming the one tool it contributes (`enabled: false` still switches one off).

Moves: `packages/core/src/tools.ts`'s constructors (read/write/edit), the `bash` constructor and `shell-env.ts` from
`extensions/tool-bash`, `confinedToWorkDir` (07) and the image processor (`BuiltinExecutorOptions.images`, created lazily
on the first image), the codemode extension as a fifth entry `tool-codemode` with its default decided here.

Contract: `check:deps` B15 becomes "an entry whose package is `@pivot/coding-tools` contributes the tool its `tool`
setting names"; the scaffold's `tool` template emits this shape. Core loses `builtinFileTools`, the shell environment and
the three tool imports; `BuiltinExecutorOptions` keeps only what the entry cannot own (workRoot, agentHome).

## Done when

A deployment with no coding-tools entry has today's tools, order, prompt and pins byte for byte; `enabled: false` on
`tool-read` leaves `bash`, `write` and `edit`; the four tools' own tests (large image, confinement, shell env) live in the
package; the agent contract passes per entry; `npm run check:deps` has the new B15 with a violating fixture.

## Done

- `extensions/coding-tools` (`@pivot/coding-tools`): read, write, edit, bash, codemode; settings `{ tool?, scope?,
  extraEnv?, inlineBudget? }`, where an entry named `tool-<tool>` needs no `tool` setting. Confinement of write/edit, the
  filtered shell environment and the image processor (built on the first image) moved here. `extensions/tool-bash` is gone.
- Default entries: `tool-bash`, `tool-read`, `tool-write`, `tool-edit`, `tool-codemode`, each `scope: "both"` (Ultimate's
  Main holds all five), plus `skills`.
- Core: the built-in Executor's bundle is its self-check section only; Main gets a working directory
  (`PivotCoreOptions.mainWorkDir`, the agent home, re-applied on open) so its writes are confined too. The core no longer
  builds codemode for either role.
- Contract: the agent contract runs per tool in the package; `contract-coverage` builds the package through one entry.
  B15 keeps its rule for `@pivot/tool-<name>` packages; the shared package's promise ("an entry's id names its tool") is a
  host test.
- Tests moved to the entries: the codemode suites install the codemode entry, the work-directory tests install
  write/edit/read, the off-state pin lists what Main and the Executor get now.

Verified: typecheck, check:deps, check:stale-paths; `npm run test:unit` 1012 pass, 0 fail; `npm run test:e2e` 571 of 572,
the one red being `swap.e2e.test.ts` under a full run's load, 3 of 3 alone (structure 10's recorded keep-alive residual).
