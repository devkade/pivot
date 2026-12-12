# A sandbox instance keeps all state under its own PIVOT_HOME

`packages/host/src/paths.ts` owns the instance layout.

## How to get to it (user POV)

- Start dev or lab by hand: set `PIVOT_HOME` to a dedicated absolute directory and run `pnpm start`.
- Check a deployment: `PIVOT_HOME=<dir> pnpm --filter @pivot/host run check-config`, `... pnpm --filter @pivot/host run status`.
- Install prod's LaunchAgent: `pnpm --filter @pivot/host run launchd install --yes`.

## Driving it with the verify-environments scripts

`$S/check-isolation.sh`

## Gotchas

- The sandbox runs no Main turn or Ticket, so its agent directory is absent until Main's first turn.
- Do not edit `packages/host/src/paths.ts` to test a failure while a sandbox is launched: a broken `PIVOT_HOME` would write into production. Test a broken assertion in `.agents/skills/verify-environments/scripts/check-isolation.sh`.
- A false before/after diff means prod created a new file during the run; rerun.
