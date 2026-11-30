# Environments verification map

This directory is the maintained source for verifying the prod/dev/lab separation and `scripts/deploy.sh`. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-environments/scripts` from the repo root.

| Feature | File |
|---|---|
| A sandbox instance keeps all state under its own `PIVOT_HOME` | [pivot-home.md](pivot-home.md) |
| Deploy a release tag | [release-deploy.md](release-deploy.md) |
| Roll back a failed deploy | [rollback.md](rollback.md) |
| Refuse unsafe deploys | [deploy-refusals.md](deploy-refusals.md) |

## Baseline preconditions

- `$S/doctor.sh` shows no `BAD` line.
- `PIVOT_HOME` is unset in your shell.
- For isolation recipes: `$S/launch.sh` printed `ready`. Deploy recipes need no host.
- Prod is left alone: never run these scripts with `HOME` pointed at the real prod state, and never edit `~/.pivot/bot`.

## Proof and skip reporting

- Keep the assertion list (`isolation.txt`, `deploy-summary.txt`) and the raw outputs next to it.
- A FAIL stays a FAIL. Report the assertion text, the evidence file and what you changed; do not weaken the assertion.
- Report an unreachable path with the command tried and the unmet precondition (for example a missing `node_modules`).
