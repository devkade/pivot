# Tests are found from the workspaces, and each package runs its own

Status: ready-for-agent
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
