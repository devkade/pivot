# The hook, check:dev and CI run the selection; the full run moves to push, nightly and deploy

Status: ready-for-agent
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
