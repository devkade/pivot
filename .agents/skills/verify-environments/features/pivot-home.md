# A sandbox instance keeps all state under its own PIVOT_HOME

`PIVOT_HOME=<dir>` moves a whole Pivot instance to `<dir>/bot` and `<dir>/agent`, so dev and lab can run beside prod without sharing a database or a credential file.

## Sub-features

- `home-state` the host writes `pivot.sqlite`, `telemetry.sqlite` and `pivot.pid` under `<PIVOT_HOME>/bot/state` (`logs/` comes from the LaunchAgent install and `backups/` from a migration or a deploy, neither of which the sandbox runs); the person's `config.json` and `AGENTS.md` stay in `bot/`; Executors work under `agent/tickets/`, and Main's working directory is `agent/home`.
- `home-prod-untouched` prod's `~/.pivot/bot` and `~/.pivot/agent` gain and lose no names.
- `home-outside-prod` the run root lives under the dev home (`~/.pivot-dev/verify-env`), so prod's `~/.pivot` gains no `verify/` or `verify-env/`; `launch.sh` refuses a root inside `~/.pivot`.
- `home-clis` `check-config` and `status` read the sandbox's files.
- `home-config-override` `PIVOT_CONFIG` replaces only the settings file path.
- `home-relative` a relative `PIVOT_HOME` stops startup.
- `home-launchd-guard` `launchd-cli` refuses when `PIVOT_HOME` is set.
- `home-old-layout` a home still holding the pre-role-split files (`bot/pivot.sqlite`, `SOUL.md`, …) exits 78 naming `npm run migrate` instead of opening fresh state.

## How to get to it (user POV)

- Start dev or lab by hand: `PIVOT_HOME=~/.pivot-dev npm start`.
- Check a deployment: `PIVOT_HOME=<dir> npm run check-config -w @pivot/host`, `... npm run status -w @pivot/host`.
- Install prod's LaunchAgent: `npm run launchd -w @pivot/host -- install --yes`.

## Driving it with the verify-environments scripts

Preconditions: `doctor.sh` has no `BAD`; `PIVOT_HOME` unset in the shell.

- **Start the sandbox.** Run `$S/launch.sh`. It prints `ready` and the run dir; `host.log` contains `pivot: open (attempt 1)`.
- **Drive.** Run `$S/check-isolation.sh`. It prints 20 `PASS`/`FAIL` lines and `RESULT`.
  - `home-state`: `host-env.txt` shows `PIVOT_HOME=<run>/pivot` and the real `HOME`; the three files exist under `<run>/pivot/bot/state`.
  - `home-prod-untouched`: `prod-before.txt` and `prod-after.txt` are identical.
  - `home-outside-prod`: `prod-root-before.txt` and `prod-root-after.txt` are identical, and the assertion naming `$ENVCHK_ROOT` shows it is not under `~/.pivot`.
  - `home-clis`: `check-config.txt` names `<run>/pivot/bot/config.json` and loads the sandbox Pi's registry (`<run>/pi`); `status.txt` says `snapshot of <run>/pivot/bot/state/pivot.sqlite`.
  - `home-config-override`: `config-override.txt` names `<run>/other-config.json` for the settings, and its models still resolve against the sandbox Pi.
  - `home-relative`: `relative-home.txt` says `PIVOT_HOME must be an absolute path`, exit not 0.
  - `home-launchd-guard`: `launchd-guard.txt` says `PIVOT_HOME is set`, `exit=2`, no `<plist`.
  - `home-old-layout`: `old-layout.txt` says `npm run migrate` and `exit=78`.
- **Clean up.** Run `$S/stop.sh`; `evidence/` stays, `<run>/pivot` is gone.

## Gotchas

- The sandbox runs no Main turn and no Ticket, so `<run>/pivot/agent` is absent; that is not a failure here. `agent/home`, Main's working directory, appears with Main's first turn (verify-pivot run `20261113-032205`), not at start.
- Do not edit `paths.ts` to test a failure while a sandbox is launched: a broken `PIVOT_HOME` would write into the real `~/.pivot`. Test a broken assertion by editing the assertion in `check-isolation.sh`.
- A false `prod-after` diff means prod created a new file during the run; rerun.
- Run directories are evidence, not instance state: they belong under the dev home, never inside prod's `~/.pivot`. An older version left runs in `~/.pivot/verify-env/`; they stay until the person deletes them, and the scripts never do.
