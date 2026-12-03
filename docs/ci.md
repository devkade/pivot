# CI

Four workflows. `check.yml` is the per-commit gate, `changelog.yml` is the released-CHANGELOG gate
(`check.yml` skips a markdown-only change), `release.yml` verifies a release tag, and `soak.yml` is a
low-frequency full-repeat safety net.

Pull requests merge into `dev`; a release merges `dev` into `main`, makes the release commit there, and merges the tag
back into `dev`. `main` takes nothing else.

## check.yml: what runs when

Triggers: `push` to `dev` (where pull requests merge) and `main` only, plus `pull_request` (any branch). A push to a PR branch used to
fire both events and run the full suite twice; now a PR branch only fires `pull_request`.

`paths-ignore` skips the workflow entirely when a change touches only `docs/**`,
`**/*.md`, or `.github/ISSUE_TEMPLATE/**`. `concurrency` with `cancel-in-progress: true`, keyed by
ref, cancels a stale run when a new commit lands before the old one finishes.

Two jobs, run in parallel (no `needs:` dependency between them):

- `unit`: `typecheck`, `lint` (Biome, failing on errors and warnings), `check:deps`, `check:stale-paths`, `check:tests`, `check:size`, then the unit
  tests. A pull request runs the ones its change reaches (`node scripts/affected.ts --base origin/<base>`, after printing
  the selection with `--list`); a push to `dev` or `main` runs `npm run test:unit` (every `*.test.ts` under
  `packages/{core,host,extension-api}`, `extensions/*`, and `scripts/`, i.e. everything except `packages/e2e`). The job
  has a `shard: [1, 2]` matrix that no step reads, so both entries run the same steps.
- `e2e`: the `packages/e2e` suite, `PIVOT_KILL_REPEATS=1` and `PIVOT_KILL_SET=merge`, sharded 4 ways with Node's
  `--test-shard=N/4`, one job per shard (`fail-fast: false` so one shard's failure doesn't hide
  the others).

Both jobs use `actions/setup-node@v7` with `cache: npm`, and install with `npm ci --ignore-scripts` (CODING_STANDARD, Dependencies).

### Required-status-check caveat

`paths-ignore` skips the whole workflow for a docs-only change, so neither `unit` nor `e2e` ever
reports a status for that commit. If either job name is configured as a required status check in
branch protection, GitHub leaves it "Pending" forever for that PR and blocks the merge button;
GitHub's own docs state this is expected, not a bug. This repo has no required status checks
configured in-repo today, so nothing is broken by this change. If branch protection is added
later with `unit` or `e2e` as required, either keep those names out of the required list, or stop
using trigger-level `paths-ignore` and instead skip the expensive step inside the job with an
`if:` so the job still runs (fast) and still reports.

## changelog.yml: the released sections of CHANGELOG.md

Triggers: `push` to `dev` or `main` and `pull_request`, both narrowed to `paths: ["CHANGELOG.md"]`.

`check.yml`'s `paths-ignore` skips `**/*.md`, and the one accident `scripts/check-changelog.ts` exists for is
markdown-only: a merge that lands an entry under a heading a release already published. That edit never reaches
`check.yml`, so this workflow is the gate's own trigger. It runs `node scripts/check-changelog.ts --base "$BASE"` on
Node 24 with no `npm ci` (the script reads git and one file): the newest release tag's `CHANGELOG.md` against the working
tree, every section that tag published compared character for character, and then every released section the base
already carries — `origin/<base_ref>` on a pull request, `github.event.before` on a push. The base is what holds a
section recorded after its tag (`## 0.2.0`, #96), which no tag carries. A tag that published no section of its own (`v0.2.0` left
its notes under `## Unreleased`) is a `NOTE` on stdout, not a failure; a change to a published section is a failure with
the changed lines and the section they are in.

Locally: `npm run check:changelog` (0.05 s). A checkout with no release tag exits 2 and says to fetch one, so a
tagless clone cannot pass by accident.

## release.yml: the tag

Triggers: `push` of a tag matching `v*.*.*`, nothing else. The workflow verifies the tagged tree and runs the full
release test set. It does not publish or activate artifacts; see [Release and deploy](environments.md#release-and-deploy).

`concurrency: release-<ref>` with `cancel-in-progress: false`: a release tag is never re-run into a cancellation, because
a cancelled run leaves the tag unverified and a pushed tag cannot be retried under the same name.

Two jobs, in order (`check` has `needs: verify`), each on `actions/checkout@v7` with `fetch-depth: 0` — the gates read
the tag's tree and the tag before it, which a shallow clone does not have:

- `verify` (seconds, no `npm ci`): `node scripts/check-release.ts --tag "$GITHUB_REF_NAME"` then
  `node scripts/check-changelog.ts --tag "$GITHUB_REF_NAME"`. The first asserts the tag is `vX.Y.Z`, every
  `package.json` at the tag says that version, every `@pivot/*` pin names it (or `*`), `CHANGELOG.md` at the tag carries
  `## X.Y.Z — <date>` with a body, and the sections the previous release published are unchanged. The second is the same
  comparison `changelog.yml` runs, pinned to the tag instead of the newest one.
- `check`: `npm ci --ignore-scripts` then `npm run check` at `PIVOT_KILL_SET=all`, the release test set.

A red `verify` means the tag on `origin` names a tree that is not a release: cut a new patch tag. Deleting and re-tagging
is what the release policy forbids (a tag on `origin` always names what was attempted).

## soak.yml: the full-repeat run

`schedule` (daily, 02:00 KST) and `workflow_dispatch` only, not `push`. A schedule runs on the default branch, `dev`. One job,
`e2e-soak`, same 4-way shard, `PIVOT_KILL_REPEATS` unset (defaults to 5, the harness's own
default) and `PIVOT_KILL_SET=all`, so every SIGKILL test runs. A failure here and not in the PR tier means the extra repeats caught something the
single run did not: see the report for what class of bug that targets, and the honest caveat that
no instance of this was found in git history.

Run it locally with `npm run check:soak` (the whole `check` at `PIVOT_KILL_REPEATS=5`), or only the e2e suite the way the workflow does:

```
PIVOT_KILL_REPEATS=5 npm run test:e2e
```

## Coverage split

The SIGKILL tests are 245 of the e2e suite's 253 s of test time. Most of their kill points crash at a failpoint that
`packages/core/test` already crashes in-process over the same story, so they run in two sets
(`packages/e2e/test/kill-set.ts`; the audit behind each choice is `.scratch/ci-rules/killpoints.md`):

- `PIVOT_KILL_SET=merge`: 17 kill tests that only a real process shows (the real messenger's in-doubt send, an external
  Executor killed inside its own call, a kill inside a model call or a codemode script, a message posted while the host
  is down) plus one or two per area so the real assembly is still exercised. The other kill tests are skipped and
  reported as `soak only`. `npm run check`, `scripts/e2e-affected.ts` and the PR tier use it.
- `PIVOT_KILL_SET=all` (also the default when unset): every kill test. The nightly soak and the release candidate's `npm run check:soak` use it.

When to run what: `npm run check:changed` before each commit (the hook); `npm run check` once before a merge; every kill test nightly and before tagging a release.

Measured locally on 10 cores, e2e at `PIVOT_KILL_REPEATS=1` with the compile cache, other sessions running: before
the sets and the deletions (2026-11-16), 34.2 s wall, about 303 s of CPU, 137 tests. After core crash kits took over
what most kill points checked (.scratch/ci-rules/core-kit-design.md, delete-check.md, durable-check.md,
phase4-check.md; 2026-11-17): `PIVOT_KILL_SET=all` 13.4 s wall, about 95 s of CPU, 51 tests (24 kill tests left, each
with a named reason in phase4-check.md); `PIVOT_KILL_SET=merge` 8.1 s wall, about 55 s of CPU, 44 tests. Earlier, before the sets: 124.7 s at 5 repeats with
no cache, 92.6 s at 5 with the cache, 25.4 s at 1 with no cache and 19.5 s at 1 with the cache.

## Rollback

Revert `.github/workflows/check.yml`, `.github/workflows/soak.yml`, and the `test:unit` /
`test:e2e` additions to `package.json`; the single `check` job and `npm run check` keep working
exactly as before this change. For the release gates, revert `.github/workflows/release.yml`,
`.github/workflows/changelog.yml`, the `check:changelog` / `check:release` / `release:notes` scripts in
`package.json`, and `scripts/{changelog,release-git,check-changelog,check-release,release-notes}.ts` with their tests;
nothing else reads them.

## Compile cache

Every job sets `NODE_COMPILE_CACHE=/tmp/node-compile-cache`. The e2e kill suites start one real child `node` per step, and each child imports the whole host assembly: about 0.4 s of CPU per process, half of it recompiling the same modules. Node's compile cache stores the compiled code on disk keyed by file content, so the first child fills it and the rest reuse it. Measured locally on the e2e suite at `PIVOT_KILL_REPEATS=1`: user CPU 2m58 and 2m52 without, 1m40 and 1m34 with (a cold cache each time started from an empty directory); the cache is safe across concurrent processes and invalidates itself when a file or the Node version changes. Locally: `NODE_COMPILE_CACHE=/tmp/ncc npm run test:e2e`.
