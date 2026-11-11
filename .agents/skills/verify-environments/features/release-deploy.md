# Deploy a release tag

`scripts/deploy.sh <tag>` moves the prod checkout to a tag, runs the gates, backs up the database, restarts the service and waits for `pivot: open`.

## Sub-features

- `deploy-ok` v1 to v2 succeeds, in order: checkout, `npm ci`, settings backup, `npm run migrate -- --settings-only`, `npm run check`, `check-config`, database backup, restart, status.
- `deploy-backup` the backup is taken before the restart and holds only pre-deploy data.
- `deploy-settings` a config.json on an old settings key is migrated before check-config reads it, so new code never meets an old key; the pre-migration copy is in the backup directory.
- `deploy-console` after a successful deploy, `~/Library/LaunchAgents/ai.pivot.console.plist` is kickstarted when present; absent, nothing console-related runs; a failed console kickstart is reported but never rolls back the Pivot deploy that already succeeded (the console is not Pivot).

## How to get to it (user POV)

On the prod checkout (`~/pivot-prod`): `scripts/deploy.sh v1.2.0`.

## Driving it with the verify-environments scripts

Preconditions: `sqlite3` present. The scenario needs no real instance: `deploy-sandbox.sh` builds a throwaway fixture (temp `HOME`, a bare git remote with tags, a fake `launchctl` on `PATH`) and deletes it afterwards.

- **Run the scenario.** `$S/deploy-sandbox.sh success`. The fixture's prod checkout starts at `v1` with a database holding row `before`.
- **Expect.** `RESULT  8 passed, 0 failed`. In `evidence/deploy-success.txt`: exit 0; the checkout is `v2`; the fake launchctl log has `kickstart -k gui/<uid>/ai.pivot.bot`; the backup directory holds `pivot.sqlite` with `before` and without `new-service-write`; the live database has both (the pre-deploy row and the restarted service's own write); `status ok` is in the output.
- **Run the settings scenario.** `$S/deploy-sandbox.sh settings`. The fixture's `npm run migrate -w @pivot/host` is the repository's real migrate CLI pointed at the fixture home, so the rewrite under test is the one the host ships.
- **Expect.** `RESULT  9 passed, 0 failed`. In `evidence/deploy-settings-migrated.txt`: exit 0; `renamed "extensions" to "extensions"` before check-config; `config.json` on `extensions`; the backup directory's `config.json` still on `extensions`.
- **Run the console scenario.** `$S/deploy-sandbox.sh console`. Three deploys over the same fixture: no `ai.pivot.console.plist`, then one present, then one present with `FAKE_CONSOLE_KICKSTART_FAIL=1`.
- **Expect.** `RESULT  7 passed, 0 failed` in `evidence/deploy-console.txt`: the first deploy's launchctl log has no `ai.pivot.console` call; the second's has `kickstart -k gui/<uid>/ai.pivot.console` and the output says `restarted ai.pivot.console`; the third still exits 0 (Pivot's own deploy is not rolled back) and the output carries the `failed to restart ai.pivot.console` warning.

## Gotchas

- The fixture's `npm run check` and `check-config` are trivial; they prove the script runs them in order and obeys their exit codes, not that the real ones pass. `npm run migrate` is the real one.
- The fake `launchctl` writes `new-service-write` to the database on kickstart to stand in for the new service; the backup must not contain it.
