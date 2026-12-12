---
name: verify-environments
description: "Verify that an isolated Pivot instance keeps its state separate and that release artifacts install, update and roll back in a temporary HOME. Use after changing host paths, LaunchAgent wiring, the deployment scripts or the environment runbook."
---

# Verify environments

Pivot can run separate release, development and lab instances ([docs/environments.md](../../../docs/environments.md)). This skill proves two things without changing the default instance:

1. **`PIVOT_HOME` isolates a whole instance.** A real host process starts under a sandbox `PIVOT_HOME` and everything it writes lands there; prod's directories gain and lose no names.
2. **Release artifacts install, update and roll back.** The launcher tests build real archives and use local tags, pnpm, and SQLite, with simulated GitHub downloads and launchd in a temporary HOME.

`pnpm run check` covers the unit tests (`packages/host/test/paths.test.ts`); this runs the real processes and the real script. For Discord end to end use `verify-pivot`; this skill needs no Discord, no model and no network.

## Launch

```bash
S=.agents/skills/verify-environments/scripts
$S/launch.sh
```


## Doctor

`$S/doctor.sh`

## Drive

```bash
$S/check-isolation.sh          # against the sandbox host
$S/deploy-sandbox.sh            # no running host needed
```

What each asserts is in `features/`. Read the evidence, not only the exit code.

## Evidence

`scripts/stop.sh` retains the evidence.

Proof standards:

- Run the real host for isolation and the real launcher and activation script against the release fixture.
- Check where files landed (sandbox) and that prod did not change (name lists), not only that the sandbox has files.
- A rollback is proven by the database rows: the failed release's write must be gone and the pre-deploy row back, not by the exit code.
- A check that cannot fail proves nothing. After editing `scripts/deploy.sh` or an assertion, break `scripts/deploy.sh` on purpose and see the matching assertion FAIL, then restore it. Never break `packages/host/src/paths.ts` while a sandbox is launched: the host would write to the real production home.

## Cleanup

`$S/stop.sh`

Run it after the isolation checks, including failed runs. Never kill by process name.

## Not covered (verify on the real target)

These tests do not exercise a published asset downloaded with live GitHub credentials, a real launchd service, or the production config. Check those at the first authorized activation.

## Gotchas

- The before/after name lists compare names, not sizes: the live prod rewrites its SQLite files constantly. A new name in prod during the run (a log file, a socket) shows up as a false FAIL; rerun and read the diff.
- The sandbox config has no messenger extension and the fake provider's port is closed, so no Ticket can run. That is intended: this skill proves paths and deploy mechanics.
