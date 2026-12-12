# Size

How much code each area holds, so a cleanup or a new feature can be weighed in lines and compared with an earlier run.

## How to get to it (user POV)

- Ask how big the codebase or one package is.
- Ask what a change or cleanup did to the line count.

## Driving it with metrics.ts

`node .agents/skills/verify-codebase/scripts/metrics.ts --tests none`

## Gotchas

- Only tracked files count: a new untracked file is missing until it is added with `git add`.
- An area is the first pattern a path matches in the script's `AREAS` table; a file outside every pattern is not counted at all.
- A baseline row is matched by area name: a package deleted since the baseline loses its row instead of showing a negative, and the loss shows only in the total.
- Lines are non-blank lines, comments included.
