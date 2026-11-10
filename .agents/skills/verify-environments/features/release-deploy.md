# Deploy a release tag

`scripts/deploy.sh <tag>` moves the prod checkout to a tag, runs the gates, backs up the database, restarts the service and waits for `pivot: open`.

## Sub-features

- `deploy-ok` v1 to v2 succeeds, in order: checkout, `npm ci`, `npm run check`, `check-config`, backup, restart, status.
- `deploy-backup` the backup is taken before the restart and holds only pre-deploy data.

## How to get to it (user POV)

On the prod checkout (`~/pivot-prod`): `scripts/deploy.sh v1.2.0`.

## Driving it with the verify-environments scripts

Preconditions: `sqlite3` present. The scenario needs no real instance: `deploy-sandbox.sh` builds a throwaway fixture (temp `HOME`, a bare git remote with tags, a fake `launchctl` on `PATH`) and deletes it afterwards.

- **Run the scenario.** `$S/deploy-sandbox.sh success`. The fixture's prod checkout starts at `v1` with a database holding row `before`.
- **Expect.** `RESULT  8 passed, 0 failed`. In `evidence/deploy-success.txt`: exit 0; the checkout is `v2`; the fake launchctl log has `kickstart -k gui/<uid>/ai.pivot.bot`; the backup directory holds `pivot.sqlite` with `before` and without `new-service-write`; the live database has both (the pre-deploy row and the restarted service's own write); `status ok` is in the output.

## Gotchas

- The fixture's `npm run check` and `check-config` are trivial; they prove the script runs them in order and obeys their exit codes, not that the real ones pass.
- The fake `launchctl` writes `new-service-write` to the database on kickstart to stand in for the new service; the backup must not contain it.
