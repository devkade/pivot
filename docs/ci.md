# CI

Pull requests merge into `dev`; a release merges `dev` into `main`, makes the release commit there, and merges the tag
back into `dev`. `main` takes nothing else.

## Required-status-check caveat

On docs-only changes, `.github/workflows/check.yml` skips the workflow, so requiring `unit` or `e2e` would leave those checks pending and block merges. If these jobs become required, move the skip condition into the jobs so they still report a status.

## release.yml: the tag

A red `verify` means the tag on `origin` names a tree that is not a release: cut a new patch tag. Deleting and re-tagging
is what the release policy forbids (a tag on `origin` always names what was attempted).

## Coverage split

Several sessions on one host running the suite at once pushed the load past 50 and made 3–4 tests per run miss their wall-clock deadlines; run one after another, the same code failed none.

## Compile cache

Measured locally on the e2e suite at `PIVOT_KILL_REPEATS=1`: user CPU 2m58 and 2m52 without the compile cache, 1m40 and 1m34 with (a cold cache each time started from an empty directory).
