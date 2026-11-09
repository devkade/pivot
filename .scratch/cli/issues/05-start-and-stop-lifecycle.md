# Service lifecycle under one noun: `pivot service install|uninstall|restart|logs`

Status: needs-triage
Type: task
Blocked by: 01

## What

Move `launchd` under `pivot service` with `install`, `uninstall`, `restart`, `logs`, keeping launchd as the only implementation. `pivot start` runs the host in the foreground, as `npm run start` does.

## Why

Pots groups the same verbs under `service` and covers launchd, systemd and Task Scheduler behind one interface. Pivot runs on an always-on Mac (architecture overview), so launchd only; the grouping is what is worth taking. Batty's deploy keeps the previous release and restores it when activation fails; whether `restart` here should verify health and the build identity belongs to this issue.

## Acceptance

- `pivot service install` is idempotent: a second run changes nothing and says so.
- `uninstall` leaves `~/.pivot` (or `PIVOT_HOME`) untouched, and says so.
- `restart` waits for the host to be reachable on the operator socket and fails with the log tail if it is not.
- `scripts/deploy.sh` and `verify-environments` still pass; if `deploy.sh` calls `launchd-cli`, it calls the new path.
- Misuse exits 2, as `launchd-cli` does today.

## Open

Is a health-and-version check after restart in scope here, or a separate issue tied to `deploy.sh`?
