# Size

How much code each area holds, so a cleanup or a new feature can be weighed in lines and compared with an earlier run.

## Sub-features

- `size-areas` non-blank lines and file counts per area (core, host, extension-api, extensions, e2e tests and evals, scripts, TLA+ models, project skills, docs, model-facing instructions).
- `size-ratio` total src lines, total test lines and test-to-src ratio.
- `size-largest` the ten largest source files.
- `size-delta` each of the above against a baseline run.

## How to get to it (user POV)

- Ask how big the codebase or one package is.
- Ask what a change or cleanup did to the line count.

## Driving it with metrics.ts

Preconditions:

- Doctor exits 0. Load does not matter for size.

- **Measure.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests none`. It prints the report directory; `metrics.md` has a `## Size` table with one row per area.
- **Compare.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests none --baseline <earlier dir>`. Each area row shows `lines (+n)` or `lines (-n)` against the earlier run.
- **Proof.** `metrics.json` `size.areas` holds the same rows, and `size.srcLines`/`size.testLines` the totals.

## Gotchas

- Only tracked files count: a new untracked file is missing until it is added with `git add`.
- An area is the first pattern a path matches in the script's `AREAS` table; a file outside every pattern is not counted at all.
- Lines are non-blank lines, comments included.
