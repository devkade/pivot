# Verification branches

Every way Pivot is verified, what real thing each one touches, whether CI runs it, and what it costs, so an optimization of the checks can be weighed and a gap in independent evidence can be seen.

## How to get to it (user POV)

- Ask which verification branches exist and what each one proves.
- Ask how long the checks take, or what a change did to them.

## Driving it with metrics.ts

`.agents/skills/verify-codebase/scripts/metrics.ts`

## Gotchas

- The TLA+ branches need a Java runtime and TLC, the evals spend model budget, and `verify-pivot` posts to Discord: the script lists them and never runs them. Run them through their own skills or scripts.
- Branch times are serial. `pnpm run check` runs the unit areas in one parallel `node --test`, so its total is shorter than the sum here.
- A run during another checkout's e2e suite inflates every time several-fold, and the report says so when the load exceeded the core count. It can also fail a branch outright: a test that waits on wall-clock time misses its deadline. The check scripts take one slot per machine (`extensions/coding-tools/src/machine-slot.ts`); `.agents/skills/verify-codebase/scripts/metrics.ts` does not, so run it as `node extensions/coding-tools/src/machine-slot.ts "node .agents/skills/verify-codebase/scripts/metrics.ts"` to wait for other checks instead of racing them. A failure with the load warning is re-run on an idle machine before it is believed.
- The `touches` column is written in the script by hand (`TOUCHES` for unit areas; a new area shows `the package's own tests` until it gets a line). When a branch changes what it exercises (a fake replaced by the real service, a new branch), update `.agents/skills/verify-codebase/scripts/metrics.ts` in the same change.
- The CI column says what `.github/workflows/check.yml` does: a pull request runs only the unit areas and e2e suites its change reaches (`scripts/affected.ts`, `scripts/e2e-affected.ts`), a push runs all of them, unit tests in two shards and e2e in four. A per-change e2e run leaves the console browser suite (`packages/e2e/test/console`, real Chrome) out unless `--with-console` or `PIVOT_E2E_CONSOLE=1` asks for it; `--tests full` here runs it, as a push does.
