# CI

Four workflows. `check.yml` is the per-commit gate, `changelog.yml` is the released-CHANGELOG gate
(`check.yml` skips a markdown-only change), `docs.yml` runs the doc guards on a change `check.yml` skips that way, and
`release.yml` verifies a release tag. There is no scheduled run.

Pull requests merge into `dev`; a release merges `dev` into `main`, makes the release commit there, and merges the tag
back into `dev`. `main` takes nothing else.

## check.yml: what runs when

Triggers: `push` to `dev` (where pull requests merge) and `main` only, plus `pull_request` (any branch). A push to a PR branch used to
fire both events and run the full suite twice; now a PR branch only fires `pull_request`.

`paths-ignore` skips the workflow entirely when a change touches only `docs/**`,
`**/*.md`, or `.github/ISSUE_TEMPLATE/**`; `docs.yml` runs the doc guards on exactly that set. `concurrency` with `cancel-in-progress: true`, keyed by
ref, cancels a stale run when a new commit lands before the old one finishes.

Two jobs, run in parallel (no `needs:` dependency between them):

- `unit`, sharded 2 ways (`shard: [1, 2]`): shard 1 first runs `pnpm run check:static` for the whole tree. Then each shard
  runs its half (`--test-shard=N/2`) of the unit tests. A pull request runs the ones its change reaches
  (`node scripts/affected.ts --base origin/<base>`, after shard 1 prints the selection with `--list`; the selection
  follows the imports from the changed files, so one edited file runs the tests that reach it rather than its package's
  whole area — `--packages` selects by package instead); its checkout
  has the full history (`fetch-depth: 0`) so the merge base exists, and a missing base fails the step instead of
  selecting everything. A push to `dev` or `main` runs `node scripts/test-unit.ts` (every `*.test.ts` under
  `packages/{core,host,extension-api}`, `extensions/*`, and `scripts/`, i.e. everything except `packages/e2e`).
- `e2e`: the `packages/e2e` suite at `PIVOT_KILL_SET=merge`, sharded 4 ways with Node's
  `--test-shard=N/4`, one job per shard (`fail-fast: false` so one shard's failure doesn't hide
  the others). A pull request runs the suites its change reaches
  (`node scripts/e2e-affected.ts --base origin/<base>`, rules in `scripts/e2e-affected.json`), with the same
  full-history checkout as `unit`, minus the console browser suite (`packages/e2e/test/console`): a per-change run
  includes it only when the change edits that suite, or locally with `--with-console` or `PIVOT_E2E_CONSOLE=1` (CI
  exposes no switch for it). A push to `dev` or `main` runs every suite, the
  console one included, as `pnpm run check` does after a batch of merges.

Both jobs run `pnpm/action-setup@v4` and then `actions/setup-node@v7` with `cache: pnpm`, and install with
`pnpm install --frozen-lockfile --ignore-scripts` (CODING_STANDARD, Dependencies). pnpm comes first because the setup step
reads the store it creates, and the version is the one the root `package.json` pins in `packageManager`, so the runner and
the machine install with the same one.

### Required-status-check caveat

On docs-only changes, `paths-ignore` skips the workflow, so requiring `unit` or `e2e` would leave those checks pending and block merges. If these jobs become required, move the skip condition into the jobs so they still report a status.

## docs.yml: the doc guards

Triggers: `push` to `dev` or `main` and `pull_request`, both narrowed to `paths: ["docs/**", "**/*.md",
".github/ISSUE_TEMPLATE/**"]`, the set `check.yml` ignores. It exists for the reason `changelog.yml` does: the checks
that read documents are the ones a markdown-only change never reaches.

One job, no install: three scripts on the Node the setup step installs, each reading git and files alone.
`node scripts/check-doc-guards.ts` (locally `pnpm run check:docs`, and part of `check:static`) refuses a tracked plan,
archive or capture path and a markdown file under `docs/` whose path `DOC_ALLOW` does not name, and holds
`AGENTS.md`, `REVIEW.md` and `CODING_STANDARD.md` to the budget in `scripts/instructions.baseline.json`: growth fails
unless the same pull request raises the number, and so does a file that shrank without its budget following it down.
`node scripts/check-stale-paths.ts` and `node scripts/check-internal-config.ts` are the two whole-tree checks that read
prose, so a document naming a removed path or a machine-local detail fails here instead of passing unseen.

## changelog.yml: the released sections of CHANGELOG.md

Triggers: `push` to `dev` or `main` and `pull_request`, both narrowed to `paths: ["CHANGELOG.md"]`.

`check.yml`'s `paths-ignore` skips `**/*.md`, and the one accident `scripts/check-changelog.ts` exists for is
markdown-only: a merge that lands an entry under a heading a release already published. That edit never reaches
`check.yml`, so this workflow is the gate's own trigger. It runs `node scripts/check-changelog.ts --base "$BASE"` on
Node 24 with no install (the script reads git and one file): the newest release tag's `CHANGELOG.md` against the working
tree, every section that tag published compared character for character, and then every released section the base
already carries — `origin/<base_ref>` on a pull request, `github.event.before` on a push. The base is what holds a
section recorded after its tag (`## 0.2.0`, #96), which no tag carries. A tag that published no section of its own (`v0.2.0` left
its notes under `## Unreleased`) is a `NOTE` on stdout, not a failure; a change to a published section is a failure with
the changed lines and the section they are in.

Locally: `pnpm run check:changelog` (0.05 s). A checkout with no release tag exits 2 and says to fetch one, so a
tagless clone cannot pass by accident.

## release.yml: the tag

Triggers: `push` of a tag matching `v*.*.*`, nothing else. The workflow verifies the tagged tree and runs the full
release test set. It does not publish or activate artifacts; see [Release and deploy](environments.md#release-and-deploy).

`concurrency: release-<ref>` with `cancel-in-progress: false`: a release tag is never re-run into a cancellation, because
a cancelled run leaves the tag unverified and a pushed tag cannot be retried under the same name.

Two jobs, in order (`check` has `needs: verify`), each on `actions/checkout@v7` with `fetch-depth: 0` — the gates read
the tag's tree and the tag before it, which a shallow clone does not have:

- `verify` (seconds, no install): `node scripts/check-release.ts --tag "$GITHUB_REF_NAME"` then
  `node scripts/check-changelog.ts --tag "$GITHUB_REF_NAME"`. The first asserts the tag is `vX.Y.Z`, every
  `package.json` at the tag says that version, every `@pivot/*` pin links this tree (`workspace:*`) or names that
  version, `CHANGELOG.md` at the tag carries `## X.Y.Z — <date>` with a body, and the sections the previous release
  published are unchanged. The second is the same comparison `changelog.yml` runs, pinned to the tag instead of the
  newest one.
- `check`: `pnpm install --frozen-lockfile --ignore-scripts` then `pnpm run check` at `PIVOT_KILL_SET=all`, the release
test set.

A red `verify` means the tag on `origin` names a tree that is not a release: cut a new patch tag. Deleting and re-tagging
is what the release policy forbids (a tag on `origin` always names what was attempted).

## Coverage split

Most SIGKILL test scenarios are also covered by in-process crashes in `packages/core/test`, so the kill tests run in
two sets (defined in [`packages/e2e/test/kill-set.ts`](../packages/e2e/test/kill-set.ts)):

- `PIVOT_KILL_SET=merge`: 17 kill tests covering behavior that needs a real process (an in-doubt send, an external
  Executor killed inside its own call, a kill inside a model call or codemode script, or a message posted while the
  host is down) and representative points that exercise the real assembly. The remaining kill tests report
  `release only (PIVOT_KILL_SET=merge)`. `pnpm run check`, `scripts/e2e-affected.ts` and `check.yml` use the merge set by default.
- `PIVOT_KILL_SET=all` (also the default when unset): every kill test. A release candidate (`PIVOT_KILL_SET=all pnpm run check`) and `release.yml` use it.

When to run what: `pnpm run check:static` on each commit (the pre-commit hook; no tests, so a failing-test-first commit passes); the same static checks on each push (the pre-push hook); the unit tests and the e2e the pull request reaches in GitHub CI, on the head merged with its base as the run started, which is the verification a pull request needs — a base that moves during or after the run means a rebase, a fresh push and a fresh green; `pnpm run check` once on `dev` after a batch of merges; every kill test before tagging a release. Locally a session runs `check:static` and the test files that cover what it changed (`node --test <file>`) while it works, not a branch-wide selection: `pnpm run check:changed --base origin/dev` (the static checks plus the unit tests `scripts/affected.ts` selects, following the imports from the changed files; `--list` shows why, `--packages` selects by package instead) and `pnpm run check:dev --base origin/dev` (that plus the e2e it reaches, with `--with-console` for the console browser suite) both run the selection CI runs, in the machine's one slot, so they are for when CI cannot run or the answer is needed before the push. Two gaps CI does not cover: `check.yml` ignores `docs/**`, `**/*.md` and `.github/ISSUE_TEMPLATE/**`, so a change that touches only those runs no `unit` job and no `e2e` job (`docs.yml` runs the doc guards on it), and its `e2e` job starts the console browser suite only when the change edits the console e2e directory, so a change to the console's sources still asks for `pnpm run check:dev --base origin/dev --with-console` locally. Each of these takes its flags the way it did under npm: after the script name (`pnpm run check:changed --base origin/dev`), or after a `--` (`pnpm run check:changed -- --base origin/dev`). pnpm hands a script what you write, separator included, where npm ate it, and the machine slot drops that `--` before the command it runs.

Each kill test runs once by default. Raise `PIVOT_KILL_REPEATS` when you suspect a race outside the kill point.

`check`, `check:dev`, `check:changed`, `test`, `test:unit` and `test:e2e` run in one slot per machine
(`extensions/coding-tools/src/machine-slot.ts`): the holder listens on a port on 127.0.0.1 (`PIVOT_CHECK_LOCK_PORT`,
default 47317), which the kernel frees the moment the holder exits, so there is no stale lock to recover. The bash tool
puts a Main's or an Executor's test run (`pnpm test`, `pnpm run test*` or `check*`, `node --test`, `tsx --test`, `vitest`,
`jest`, `mocha`) in the same slot, so a Ticket's `node --test` waits for another session's check. Several sessions on
one host running the suite at once pushed the load past 50 and made 3–4 tests per run miss their wall-clock deadlines;
run one after another, the same code failed none. A second run waits and prints, once a minute, which process holds the
slot, for how long, and in which directory. A slotted script that calls another slotted one does not wait on itself
(`PIVOT_CHECK_LOCK=held` is set for the command). `PIVOT_CHECK_LOCK=off` skips the slot; the CI workflows set it,
since each job has its own machine. A run that holds the slot for more than an hour (`PIVOT_CHECK_LOCK_MAX_SECONDS`)
is stopped with everything it started and ends with 124. Inside the slot, the test scripts run `node --test` with
`--test-concurrency=4` (`PIVOT_TEST_CONCURRENCY`) instead of Node's default of one file per core but one,
`--test-timeout=300000` (`PIVOT_TEST_TIMEOUT_MS`; a test's own `timeout` wins), which cancels a test that never ends,
and `--test-force-exit`, which ends a file's process once its tests are done: a cancelled test alone does not help,
because a handle it left open keeps that process alive (measured: never, against 2.5 s). A run that names one of these
flags keeps its own.

The pre-commit hook skips `check:static` when the commit is exactly what the last passing `check:changed` in this
worktree saw: the same `HEAD` and a staged tree equal to the working tree that run checked, untracked files included
(`scripts/checked-tree.ts`; the record lives in the worktree's git dir). A run with `--base`, or one during which the
working tree changed, records nothing. The pre-push hook runs the same `check:static` and nothing else, in no slot: the
tests the branch reaches are CI's, on the pull request, so a push neither runs a selection here nor waits behind another
session's check. A push of a ref that is not the checked-out branch checks nothing, and a working tree that is not
exactly the pushed commit is refused, since the checks read the working tree.

## Compile cache

Every job sets `NODE_COMPILE_CACHE=/tmp/node-compile-cache`. The e2e kill suites start one real child `node` per step, and each child imports the whole host assembly: about 0.4 s of CPU per process, half of it recompiling the same modules. Node's compile cache stores the compiled code on disk keyed by file content, so the first child fills it and the rest reuse it. Measured locally on the e2e suite at `PIVOT_KILL_REPEATS=1`: user CPU 2m58 and 2m52 without, 1m40 and 1m34 with (a cold cache each time started from an empty directory); the cache is safe across concurrent processes and invalidates itself when a file or the Node version changes. Locally: `NODE_COMPILE_CACHE=/tmp/ncc pnpm run test:e2e`.

A markdown-only head reaches the doc guards: this line exists to prove the `docs` job runs and passes on one.
