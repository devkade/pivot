# One PIVOT_HOME moves a whole instance, so prod, dev and lab share one checkout layout and never one state

> **Superseded in part by [ADR 0016](0016-model-logins-and-providers-are-shared-with-pi.md):** there is no `auth.json` to symlink; every environment uses Pi's logins.

> Supersedes the "only override is the config path" sentence of [ADR 0009](0009-settings-in-one-file-plugins-own-their-settings-schema.md).

Pivot runs in three environments on one Mac: **prod** (the always-on instance under launchd), **dev** (code work and `verify-pivot`), and **lab** (research and benchmarks that call real models in bulk). `PIVOT_HOME` is an absolute path that moves the whole instance: Pivot's state is `<PIVOT_HOME>/bot`, machine-written files under `bot/state/` (`pivot.sqlite`, `telemetry.sqlite`, `operator.sock`, `logs/`, `backups/`), and Executor work is `<PIVOT_HOME>/agent` (ADR 0014 split the two sides by role). Unset, they are `~/.pivot/bot` and `~/.pivot/agent`, so prod needs no variable. A relative path stops startup. `PIVOT_CONFIG` stays and overrides only the settings file's path; every other path follows `PIVOT_HOME`. `HOME` is never changed, so agent-messenger keeps one credential store.

Each environment has its own Discord bot, or none: prod and dev are different bots registered in agent-messenger, and lab connects to no messenger. A dev or lab `auth.json` is a symlink to prod's, so model keys have one owner. Prod runs from its own checkout pinned to a release tag; `scripts/deploy.sh <tag>` moves it (checkout, `npm ci`, `npm run check`, `check-config`, a `pivot.sqlite` backup, restart, wait for `pivot: open`) and rolls back to the previous commit and the database backup on any failure. Only the default instance runs under launchd: `launchd-cli` and `deploy.sh` refuse when `PIVOT_HOME` is set.

## Considered Options

- **Change `HOME` per environment (what `verify-pivot` did)**: no code change, but it also moves agent-messenger's store and every tool's dotfiles, and Executor shells inherit a fake home.
- **One checkout for dev and prod**: what existed; editing code or switching branches changed the running bot.
- **A launchd label per environment**: dev and lab have no reason to run unattended yet.
- **Separate model keys per environment**: isolates lab spend, but one owner is simpler for a single operator; switch to it if lab calls exhaust the shared key.

## Consequences

- A dev instance can run under a hand-written launchd label with `PIVOT_HOME` in its plist. `launchd-cli` and `deploy.sh` still refuse a set `PIVOT_HOME`, so they never write or move that label.
- Accepted risk, unchanged from ADR 0008: an Executor shell runs as the same OS user and can read every environment's files, including `auth.json`.
- Rolling back restores `pivot.sqlite` from before the deploy, so Ticket activity between the deploy and the rollback is lost. A release that changes the Durable state format is rolled forward, not back, once people have used it.
- `verify-pivot` isolates a run with `PIVOT_HOME=<run>/pivot` instead of `HOME=<run>/home`.
