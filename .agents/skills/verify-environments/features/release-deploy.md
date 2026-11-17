# Deploy a release tag

`scripts/deploy.sh <tag>` pauses the supervisor, moves the prod checkout to a tag, runs the gates, backs up the database, restarts the service, waits for `pivot: open` and lifts the pause.

## Sub-features

- `deploy-ok` v1 to v2 succeeds, in order: pause marker (`bot/state/supervisor.paused`), checkout, `npm ci`, settings backup, `npm run migrate -w @pivot/host -- --settings-only`, `npm run check`, `check-config`, database backup, restart, status, pause marker removed.
- `deploy-pause` the supervisor's pause marker is present while the checkout switches and the service restarts, and gone afterwards, so the supervisor never swaps onto a half-switched checkout.
- `deploy-backup` the backup is taken before the restart and holds only pre-deploy data.
- `deploy-settings` a config.json on an old settings key (`plugins`, from before the Extension rename) is migrated to `extensions` before check-config reads it, so new code never meets an old key; the pre-migration copy is in the backup directory.

The console is no longer a separate service (structure 11 folded it into the host's server), so a deploy restarts `ai.pivot.bot` alone.

## How to get to it (user POV)

On the prod checkout (`~/pivot-prod`): `scripts/deploy.sh v1.2.0`.

## Driving it with the verify-environments scripts

Preconditions: `sqlite3` present. The scenario needs no real instance: `deploy-sandbox.sh` builds a throwaway fixture (temp `HOME`, a bare git remote with tags, a fake `launchctl` on `PATH`) and deletes it afterwards.

- **Run the scenario.** `$S/deploy-sandbox.sh success`. The fixture's prod checkout starts at `v1` with a database holding row `before`.
- **Expect.** `RESULT  10 passed, 0 failed`. In `evidence/deploy-success.txt`: exit 0; the checkout is `v2`; the fake launchctl log has a `kickstart -k` (the fixture's plist is `ai.pivot.bot`); the pause marker was present at that kickstart and is gone at the end; the backup directory holds `pivot.sqlite` with `before` and without `new-service-write`; the live database has both (the pre-deploy row and the restarted service's own write); `status ok` is in the output.
- **Run the settings scenario.** `$S/deploy-sandbox.sh settings`. The fixture's `npm run migrate -w @pivot/host` is the repository's real migrate CLI pointed at the fixture home, so the rewrite under test is the one the host ships.
- **Expect.** `RESULT  9 passed, 0 failed` (5 for the deploy, 4 for the rollback half in `rollback.md`). In `evidence/deploy-settings-migrated.txt`: exit 0; `renamed "plugins" to "extensions"` before check-config; `config.json` on `extensions`; the backup directory's `config.json` still on `plugins`.

## Gotchas

- The fixture's `npm run check` and `check-config` are trivial; they prove the script runs them in order and obeys their exit codes, not that the real ones pass. `npm run migrate` is the real one.
- The fake `launchctl` writes `new-service-write` to the database on kickstart to stand in for the new service; the backup must not contain it.
