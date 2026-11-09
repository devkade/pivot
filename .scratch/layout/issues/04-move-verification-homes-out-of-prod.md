# Move verification homes out of the prod home

Status: resolved
Type: task

## What

`verify-pivot` and `verify-environments` create their run directories under `~/.pivot/verify/<timestamp>` and `~/.pivot/verify-env/` (read, not run). Put them outside the prod home, in a separate root, each run with its own `PIVOT_HOME`.

Independent of the rest of the layout: do it first if issue 01 is slow.

## Acceptance

- After a verification run, a listing of the prod home is unchanged (the check `verify-environments` already does with the real `~/.pivot`).
- `rm -rf` of the verification root removes every artifact of verification and nothing of prod.
- Old verification directories under `~/.pivot` are listed for the operator to delete; the skills never delete them.

## Decided (R5-9, amended)

The defaults in `.agents/skills/verify-pivot/scripts/env.sh` (`PIVOT_VERIFY_ROOT`) and `.agents/skills/verify-environments/scripts/env.sh` (`PIVOT_ENVCHK_ROOT`) move to `~/.pivot-dev/verify` and `~/.pivot-dev/verify-env`, and the SKILL.md and `features/*.md` text that names them moves with them.

The first record said `~/.pivot-lab/verify*`. Amended to the **dev** home: ADR 0012 gives dev "code work and `verify-pivot`", lab is research and benchmarks, and `verify-pivot` already copies its settings from `~/.pivot-dev` (`PIVOT_DEV_CONFIG`). `decisions.md` R5-9 and `layout/spec.md` carry the amendment.

A run directory stays a throwaway with its own `PIVOT_HOME` (`<run>/pivot`); it is never the standing dev instance's state.

Also, so the regression cannot come back quietly:

- `launch.sh` in both skills refuses a run root inside `~/.pivot` (`PROD_ROOT`, overridable with `PIVOT_PROD_ROOT`).
- `check-isolation.sh` gained two assertions (17 → 19): prod's `~/.pivot` root lists the same names as before, and the run root is outside prod's home. `prod-root-before.txt` / `prod-root-after.txt` are the evidence.
- `doctor.sh` in both skills lists any run directories an older version left under `~/.pivot`, with the entry count; no script deletes them.

## Answer

Done. Evidence, run `20261109-233050` at `4e197a2`:

- `check-isolation.sh`: **19 passed, 0 failed**, sandbox under `~/.pivot-dev/verify-env/20261109-233050/pivot`.
- A listing of `~/.pivot` and `~/.pivot/bot` taken before the run and after `stop.sh` is byte-identical (`diff` empty). `~/.pivot/verify` and `~/.pivot/verify-env` were not touched and gained nothing.
- Both guards fire: `PIVOT_VERIFY_ROOT=~/.pivot/verify` and `PIVOT_ENVCHK_ROOT=~/.pivot/verify-env` each exit 1 with the refusal naming the dev home.
- `doctor.sh` lists the leftovers: `~/.pivot/verify` (13 entries) and `~/.pivot/verify-env` (9 entries). Deleting them is the operator's call.
- `npm run check:deps` and `npm run typecheck` exit 0. No TypeScript changed; two bash guards and prose only.

A `rm -rf` of `~/.pivot-dev/verify-env` removes the run, its evidence and its state, and nothing in prod: a run holds only `<run>/evidence`, `<run>/config.json`, `<run>/pid` and `(removed by stop.sh) <run>/pivot`. When `verify-pivot` links prod's `auth.json` into a run, the link target is untouched by a recursive delete.
