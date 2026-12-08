# Verification branches

Every way Pivot is verified, what real thing each one touches, whether CI runs it, and what it costs, so an optimization of the checks can be weighed and a gap in independent evidence can be seen.

## Sub-features

- `branches-inventory` typecheck, the two text gates, one unit branch per area `pnpm run test:unit` runs (read from `scripts/test-unit.ts`, so a new package with a `test/` directory gets a row: `scripts` and eight packages today), the e2e suite, the TLA+ model of the Ticket periods, the evals, `verify-pivot`, `verify-environments`.
- `branches-touches` for each, what it exercises: types, source text, fakes, real processes and SQLite, a hand-written model, real models, real Discord.
- `branches-declared` test cases declared in source per unit area and for e2e (`test(`/`it(` calls), available without running anything.
- `branches-timed` for each branch the mode runs: exit code, seconds, tests, pass, skipped.
- `branches-delta` seconds against a baseline run.

## How to get to it (user POV)

- Ask which verification branches exist and what each one proves.
- Ask how long the checks take, or what a change did to them.

## Driving it with metrics.ts

Preconditions:

- Doctor exits 0 and shows neither the load warning nor other test runs, or the times are not comparable.

- **Inventory only.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests none`. The `## Verification branches` table lists the runnable branches with `not run: --tests none` (the TLA+, eval and skill rows keep their own reason) and the declared case counts line above it.
- **Time the cheap branches.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts`. Each fast branch row shows `pass <s> s`, and a unit row adds `<pass>/<tests> pass` (the text gates print no test tally); the script prints one line per branch to stderr as it goes.
- **Time everything CI runs.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests full`. The `e2e` row is filled at one repeat with the compile cache.
- **Failure.** A failing branch shows `FAIL (exit n)` and the script exits 1; its log is `<report dir>/<branch>.log` with `:` turned into `-` (`unit-core.log`, `check-deps.log`).
- **Proof.** `metrics.json` `verification.branches[]` has each branch's `result` or `notRun`.

## Gotchas

- The TLA+ branches need a Java runtime and TLC, the evals spend model budget, and `verify-pivot` posts to Discord: the script lists them and never runs them. Run them through their own skills or scripts.
- Branch times are serial. `pnpm run check` runs the unit areas in one parallel `node --test`, so its total is shorter than the sum here.
- A run during another checkout's e2e suite inflates every time several-fold, and the report says so when the load exceeded the core count. It can also fail a branch outright: a test that waits on wall-clock time misses its deadline (at a load near 200, `unit:core`'s read-image test did, until #298 gave it a fake image processor). The npm check scripts take one slot per machine (`extensions/coding-tools/src/machine-slot.ts`); `metrics.ts` does not, so run it as `node extensions/coding-tools/src/machine-slot.ts "node .agents/skills/verify-codebase/scripts/metrics.ts"` to wait for other checks instead of racing them. A failure with the load warning is re-run on an idle machine before it is believed.
- The `touches` column is written in the script by hand (`TOUCHES` for unit areas; a new area shows `the package's own tests` until it gets a line). When a branch changes what it exercises (a fake replaced by the real service, a new branch), update `metrics.ts` in the same change.
- The CI column says what `.github/workflows/check.yml` does: a pull request runs only the unit areas and e2e suites its change reaches (`scripts/affected.ts`, `scripts/e2e-affected.ts`), a push runs all of them, unit tests in two shards and e2e in four. A per-change e2e run leaves the console browser suite (`packages/e2e/test/console`, real Chrome) out unless `--with-console` or `PIVOT_E2E_CONSOLE=1` asks for it; `--tests full` here runs it, as a push does.
