# Tests are found from the workspaces, and each package runs its own

Status: resolved
Type: task
Blocked by: 08

## What

After 08: bring every existing package to the layout the scaffold writes, so old and new packages look the same.

`test:unit` (`package.json:14`) and `.github/workflows/check.yml:41` name packages by hand
(`packages/{core,host,extension-api}`); a new package's tests run only if someone edits both. Give every workspace
package a `test` script that runs its own `test/**/*.test.ts` (none has one today, `evidence-layers.md` section 3),
and make the root's unit run the union of those, read from the workspaces list, in one `node --test` so it stays
parallel. Contract tests keep living in the extension (`extensions/messenger/test/contract.test.ts`,
`packages/core/test/builtin-contract.test.ts`) and get a name that marks them (`contract.test.ts`).

## Done when

A package added under `packages/` or `extensions/` with a `test/` directory is run by `npm run test:unit` and by CI
with no list edited (a test creates a temporary workspace package and asserts it is found); `npm run test:unit` runs
the same 960 tests as today; `npm run test -w <package>` runs one package.

## Done

`scripts/test-unit.ts` finds the unit layer: every workspace package with a `test/` directory contributes
`test/**/*.test.ts`, plus the repository's own `scripts/*.test.ts`; `packages/e2e` is left to the selector. It runs one
`node --test` over all of them, so the parallel run is unchanged, and passes `--test-shard` through for CI.
`npm run test:unit` is that script; `.github/workflows/check.yml` calls it with the shard instead of the hand list. Every
package that has tests gained its own `test` script (`npm run test -w @pivot/core`). `scripts/test-unit.test.ts` fails if
a workspace with tests is missing from the areas, and shows a package added later is found with no list edited.

Measured: 1000 tests, 994 pass, 6 skips, 17.5 s (the hand list was ~15 s for the same set; the difference is the two new
test files and the extra spawn). CI's list and the local one are now the same code.
