# The hook, check:dev and CI run the selection; the full run moves to push, nightly and deploy

Status: resolved
Type: task
Blocked by: 02

## What

`.githooks/pre-commit` runs typecheck, check:deps, check:stale-paths (0.8 s, whole tree: they are cheap and global)
and the selected unit and contract tests against the staged changes. `check:dev` runs the same plus the selected e2e
suites. CI (`.github/workflows/check.yml`): on a pull request, the selection against the merge base; on a push to the
deployed branch, everything, as today. `soak.yml` and `deploy.sh`'s `npm run check` stay full. AGENTS.md's paragraph on
`check:dev` changes with it.

## Done when

A commit that touches only `extensions/messenger/src` passes the hook in under 3 s (measured); a commit that touches
`.scratch/` only runs the 0.8 s checks; `deploy.sh` still runs everything (a test or a dry run says so).

## Done

`check:changed` = typecheck + check:deps + check:stale-paths + the unit selection; the pre-commit hook runs it.
`check:dev` = the same plus the e2e selection. `.github/workflows/check.yml`: a pull request runs `scripts/affected.ts`
(with `--list` first) against `origin/<base>`, a push runs `npm run test:unit`, which is every unit test. `deploy.sh`'s
`npm run check` and `soak.yml` are untouched and still run everything. AGENTS.md's paragraph now says which run is for
which moment. Measured: a messenger-only commit's hook selection is 39 files instead of 142.
