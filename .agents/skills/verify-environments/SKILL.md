---
name: verify-environments
description: "Verify that an isolated Pivot instance keeps its state separate and that release artifacts install, update and roll back in a temporary HOME. Use after changing host paths, LaunchAgent wiring, the deployment scripts or the environment runbook."
---

# Verify environments

Pivot runs as prod (default `~/.pivot`, launchd), dev and lab (`PIVOT_HOME=<dir>`, by hand) on one Mac ([docs/environments.md](../../../docs/environments.md)). This skill proves two things without touching the running prod:

1. **`PIVOT_HOME` isolates a whole instance.** A real host process starts under a sandbox `PIVOT_HOME` and everything it writes lands there; prod's directories gain and lose no names.
2. **Release artifacts install, update and roll back.** The launcher tests build real archives and use local tags, npm, and SQLite, with simulated GitHub downloads and launchd in a temporary HOME.

`npm run check` covers the unit tests (`packages/host/test/paths.test.ts`); this runs the real processes and the real script. For Discord end to end use `verify-pivot`; this skill needs no Discord, no model and no network.

Scripts are in `.agents/skills/verify-environments/scripts/` (run from anywhere; `S=` below):

| Script | Does |
|---|---|
| `doctor.sh` | Read-only: Node.js, node_modules, the branch has `pivotPaths`, where the LaunchAgent points, sandbox host alive |
| `launch.sh` | Start the sandbox host (offline: fake provider, no messenger extension, empty state) under `PIVOT_HOME=<run>/pivot`; prints the run dir last |
| `check-isolation.sh` | Drive the running sandbox: 20 assertions, evidence in `<run>/evidence/`, exit 1 on any FAIL |
| `deploy-sandbox.sh` | Run the artifact activation tests and keep their test report |
| `stop.sh` | Stop the sandbox host, keep evidence, delete the sandbox state |

## Launch

```bash
S=.agents/skills/verify-environments/scripts
$S/doctor.sh        # expect only ok/info lines, warns are explained below
$S/launch.sh        # "ready", then the run dir (~/.pivot-dev/verify-env/<YYYYMMDD-HHMMSS>)
```

Ready means the host logged `pivot: open (attempt 1)`: Durable opened and Recovery ran against the empty sandbox state. It needs `node_modules` (`npm ci` once) and refuses when `PIVOT_HOME` is already set in your shell or another sandbox host of this skill is alive.

## Doctor

`doctor.sh` is read-only. Run it first, and whenever a script refuses. A `warn` that the prod LaunchAgent runs this very checkout means prod is not separated yet; that is information, not a failure of this skill. A `BAD` line stops you: fix it first.

## Drive

```bash
$S/check-isolation.sh          # against the sandbox host
$S/deploy-sandbox.sh            # no running host needed
```

What each asserts is in `features/`. Read the evidence, not only the exit code.

## Evidence

Everything is under `~/.pivot-dev/verify-env/<run>/evidence/` and survives `stop.sh`:

| File | Proves |
|---|---|
| `meta.txt` | head commit, dirty file count, run dir |
| `isolation.txt` | every assertion, PASS or FAIL, and the totals |
| `host-env.txt` | the host process's environment: `PIVOT_HOME=<run>/pivot`, `HOME` unchanged |
| `prod-before.txt`, `prod-after.txt` | names in `~/.pivot/bot` and `~/.pivot/agent` before the launch and after the drive |
| `prod-root-before.txt`, `prod-root-after.txt` | names in `~/.pivot` itself: the run root is under the dev home, so prod gains no `verify/` or `verify-env/` |
| `check-config.txt`, `status.txt`, `config-override.txt` | the CLIs' own output, naming the sandbox paths |
| `relative-home.txt`, `launchd-guard.txt` | the two refusals, with exit codes |
| `host.log` | host stdout and stderr |
| `state/` | `pivot.sqlite` and `telemetry.sqlite` copied at stop |
| `deploy-summary.txt` | Artifact activation and rollback test report |

Proof standards:

- Run the real host for isolation and the real launcher and activation script against the release fixture.
- Check where files landed (sandbox) and that prod did not change (name lists), not only that the sandbox has files.
- A rollback is proven by the database rows: the failed release's write must be gone and the pre-deploy row back, not by the exit code.
- A check that cannot fail proves nothing. After editing `deploy.sh` or an assertion, break `deploy.sh` on purpose (for example turn the `cp -p "$backup/pivot.sqlite" "$db"` restore into `true`) and see the matching assertion FAIL, then restore it. Never break `paths.ts` while a sandbox is launched: the host would write to the real `~/.pivot`.
- The activation tests set their own HOME. `launch.sh` refuses a set `PIVOT_HOME`.

## Cleanup

```bash
$S/stop.sh        # SIGTERM to our pid (checked by command line and PIVOT_HOME), SIGKILL after 30 s; sandbox state deleted
```

The activation tests remove their temporary homes. Run `stop.sh` after the isolation checks so the sandbox host does not stay running. The evidence folder is retained.

## Not covered (verify on the real target)

These tests do not exercise a published asset downloaded with live GitHub credentials, a real launchd service, or the production config. Check those at the first authorized activation.

## Gotchas

- `prod-before/after` compare names, not sizes: the live prod rewrites its SQLite files constantly. A new name in prod during the run (a log file, a socket) shows up as a false FAIL; rerun and read the diff.
- `status` prints the database path it snapshotted; that line is the proof it read the sandbox, not prod.
- The sandbox config has no messenger extension and the fake provider's port is closed, so no Ticket can run. That is intended: this skill proves paths and deploy mechanics.
- Activation waits for a new `pivot: open` log entry. The fixture shortens the readiness timeout.
