# Environments verification map

This directory is the maintained source for verifying the prod/dev/lab separation and `scripts/deploy.sh`. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-environments/scripts` from the repo root.

| Feature | File | Last driven |
|---|---|---|
| A sandbox instance keeps all state under its own `PIVOT_HOME` | [pivot-home.md](pivot-home.md) | 2026-11-09: 19/19 passed on `4e197a2` + uncommitted changes (run `20261109-233050`); 2026-11-10: 19/19 passed on `5680873` (run `20261110-110102`), then 20/20 after the old-layout guard assertion was added (run `20261110-110307`, sandbox under `~/.pivot-dev/verify-env`, prod still running); 2026-11-13: 20/20 on `e6258d1` (run `20261113-031406`); 2026-11-16: 20/20 on `b0c3477` (run `20261116-183810`, sandbox under the ticket's directory); `paths.ts`, `launchd-cli.ts` and the scripts are byte for byte what the 2026-11-13 run drove |
| Deploy a release tag | [release-deploy.md](release-deploy.md) | 2026-11-07: 7/7 passed against the fixture; 2026-11-10: `deploy-sandbox.sh all` 25/25 on `5680873` (run `deploy-20261110-110111`), then 30/30 after the new assertions (run `deploy-20261110-110341`: success 8, check-fails 7, host-fails 7, refusals 8); 2026-11-10: `deploy-sandbox.sh all` 37/37 on `9518144` (run `deploy-20261110-160821`) after adding the `console` scenario; 2026-11-13: `deploy-sandbox.sh all` 43/43 on `e6258d1` (run `deploy-20261113-031523`) after removing the `console` scenario (the console service is gone since structure 11) and restoring the settings fixture's old key to `plugins` (a bulk rename had made it `extensions`, so its rollback assertion could not fail; the config restore line was broken once and the assertion failed); 2026-11-16: `deploy-sandbox.sh all` 43/43 on `b0c3477` (run `deploy-20261116-183617`), `scripts/deploy.sh` unchanged since `e6258d1` |
| Roll back a failed deploy | [rollback.md](rollback.md) | 2026-11-07: check-fails 6/6, host-fails 6/6; restore line mutated once and caught; 2026-11-10: both scenarios passed again on `5680873` (check-fails 7, host-fails 7); 2026-11-13: check-fails 8/8, host-fails 8/8, settings rollback 4/4 on `e6258d1` (run `deploy-20261113-031523`); 2026-11-16: the same 43/43 scenario run on `b0c3477` (`deploy-20261116-183617`) |
| Refuse unsafe deploys | [deploy-refusals.md](deploy-refusals.md) | 2026-11-07: 6/6 passed; 2026-11-10: 8/8 passed on `5680873` (usage refusal added); 2026-11-13: 8/8 on `e6258d1` (run `deploy-20261113-031523`); 2026-11-16: 8/8 on `b0c3477` (`deploy-20261116-183617`) |

Not mapped yet: a real `launchctl` restart, the first deploy onto `~/pivot-prod`, `verify-pivot` running under `PIVOT_HOME` (needs Discord; drive it with that skill), and dev/lab running side by side with prod.

## Baseline preconditions

- `$S/doctor.sh` shows no `BAD` line.
- `PIVOT_HOME` is unset in your shell.
- For isolation recipes: `$S/launch.sh` printed `ready`. Deploy recipes need no host.
- Prod is left alone: never run these scripts with `HOME` pointed at the real prod state, and never edit `~/.pivot/bot`.

## Proof and skip reporting

- Keep the assertion list (`isolation.txt`, `deploy-summary.txt`) and the raw outputs next to it.
- A FAIL stays a FAIL. Report the assertion text, the evidence file and what you changed; do not weaken the assertion.
- Report an unreachable path with the command tried and the unmet precondition (for example a missing `node_modules`).
