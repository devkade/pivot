# Environments verification map

This directory is the maintained source for verifying the prod/dev/lab separation and `scripts/deploy.sh`. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-environments/scripts` from the repo root.

| Feature | File | Last driven |
|---|---|---|
| A sandbox instance keeps all state under its own `PIVOT_HOME` | [pivot-home.md](pivot-home.md) | 2026-11-09: 19/19 passed on `4e197a2` + uncommitted changes (run `20261109-233050`); 2026-11-10: 19/19 passed on `5680873` (run `20261110-110102`), then 20/20 after the old-layout guard assertion was added (run `20261110-110307`, sandbox under `~/.pivot-dev/verify-env`, prod still running); 2026-11-13: 20/20 on `e6258d1` (run `20261113-031406`); 2026-11-16: 20/20 on `b0c3477` (run `20261116-183810`, sandbox under the ticket's directory); `paths.ts`, `launchd-cli.ts` and the scripts are byte for byte what the 2026-11-13 run drove |
| Install and update a release artifact | [release-deploy.md](release-deploy.md) | `scripts/pivot.test.ts` |
| Roll back a failed activation | [rollback.md](rollback.md) | `scripts/pivot.test.ts` |
| Refuse unsafe activations | [deploy-refusals.md](deploy-refusals.md) | `scripts/pivot.test.ts` |

Unverified here: real launchd and the first production activation, live messaging and model access, and dev/lab running side by side with prod.

## Baseline preconditions

- `$S/doctor.sh` shows no `BAD` line.
- `PIVOT_HOME` is unset in your shell.
- For isolation recipes: `$S/launch.sh` printed `ready`. Deploy recipes need no host.
- Prod is left alone: never run these scripts with `HOME` pointed at the real prod state, and never edit `~/.pivot/bot`.

## Proof and skip reporting

- Keep the assertion list (`isolation.txt`, `deploy-summary.txt`) and the raw outputs next to it.
- A FAIL stays a FAIL. Report the assertion text, the evidence file and what you changed; do not weaken the assertion.
- Report an unreachable path with the command tried and the unmet precondition (for example a missing `node_modules`).
