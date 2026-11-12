# Roll back a failed deploy

Any failed step returns the checkout to the previous commit and the settings file to the copy taken before the migration; if the service had already restarted, the database backup is restored too.

## Sub-features

- `rollback-gate` a tag failing `npm run check` never reaches the service.
- `rollback-open` a tag whose host never logs `pivot: open` is rolled back with the database restored.
- `rollback-settings` a tag whose gate fails after the settings migration leaves the person's config.json on the key the rolled-back release reads.

## How to get to it (user POV)

`scripts/deploy.sh <bad-tag>` on the prod checkout; the script prints `deploy failed; rolling back to <12-character commit>` and exits non-zero. The pause marker is removed on the way out, so the supervisor applies changes again.

## Driving it with the verify-environments scripts

- **Gate failure.** `$S/deploy-sandbox.sh check-fails` (8 assertions). Tag `vbad-check` adds a file `BAD`, which the fixture's `check` rejects. Expect in `evidence/deploy-check-fails.txt`: exit non-zero; checkout back at `v1`; the fake launchctl log empty; the backup directory made before the migration and no `pivot.sqlite` in it (this fixture has no settings file, so it holds nothing); database rows unchanged (`before`); `rolling back` in the output; the pause marker gone.
- **Open failure.** `$S/deploy-sandbox.sh host-fails` (8 assertions). Tag `vopen-fails` makes the fake service write `poison` to the database and never log `pivot: open`. Expect: exit non-zero after the 4 s timeout; checkout back at `v1`; the launchctl log shows `kickstart`, then `bootout`, then `bootstrap` **in that order** (asserted, not just membership); the database rows are `before` only (no `poison`); the backup directory still exists; the pause marker is gone.
- **Settings rollback.** `$S/deploy-sandbox.sh settings` (9 assertions, both halves). The second half deploys `vbad-check` over a config.json that still has the old key `plugins`. Expect in `evidence/deploy-settings-rollback.txt`: exit non-zero; checkout back at `v1`; `config.json` back on `plugins`, which the rolled-back release reads; the launchctl log empty.
- **Make sure the check can fail.** Replace `cp -p "$backup/pivot.sqlite" "$db"` in `scripts/deploy.sh` with `true`, run `host-fails`, expect `FAIL  the pre-deploy row is back`, then restore the line. For the settings copy, replace `cp -p "$backup/config.json" "$config"` with `true`, run `settings`, expect `FAIL  the person's settings file is back on the old key, which the rolled-back release reads`, then restore it.

## Gotchas

- Rollback restores the database from before the deploy; real Ticket activity between the deploy and the rollback would be lost. The fixture's `poison` row stands for that.
- The restore removes `pivot.sqlite-wal` and `-shm` first; the fixture has none, so that part is only checked on the real target.
