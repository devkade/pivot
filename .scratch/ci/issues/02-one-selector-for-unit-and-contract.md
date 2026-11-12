# One selector picks the unit and contract tests a change reaches

Status: resolved
Type: task
Blocked by: 01

## What

Grow `scripts/e2e-affected.ts` into one selector for every layer (`scripts/affected.ts`; keep `e2e-affected` as the e2e
part of it, one code path). From the changed files (working tree, or `--base <ref>`): map each path to its package, add
every package that depends on it through the workspace graph, and select those packages' unit tests and the contract
tests of the extensions in that set (all of them when `extension-api` is in it). Docs, `.scratch`, `.re0` and skills
select nothing, as the e2e rules already say. A path it cannot place selects everything and is named in the output.
`--list` prints the selection and why, per path, as `e2e-affected --list` does today.

## Done when

The worked examples of `evidence-layers.md` section 4 give: a change to `extensions/messenger/src/index.ts` selects
only messenger's 12 files (~0.5 s, from ~15 s); `packages/core/src/slug.ts` selects core and host; `extension-api`
selects everything. A test per package injects a failing assertion into one of its test files and checks a change to
that package's source selects it (the selector's own miss check).

## Done

`scripts/affected.ts` (with `scripts/affected.test.ts`): the workspace graph from each `package.json`'s `@pivot/*`
dependencies; a changed path selects its package and every dependent, transitively; docs, `.scratch`, `.re0`,
`.agents`, `.github`, `.githooks` and `*.md` select nothing; `scripts/` is its own area; a path no package owns, or an
empty change set, selects everything and says why. `--list` prints a line per path.

Measured against the 142 unit files: messenger source 39, core leaf (`slug.ts`) 105, `runtime.ts` 105, extension-api 133,
a doc-only change 0. A package with no test area would be reported by the test that walks every reachable package.
