# Apply a change to the checkout while Pivot runs, as Ultimate does

Status: resolved
Type: task

## What

A saved change goes live without a manual restart, in prod too (the operator allows editing prod's checkout directly).
Plugin code reloads inside the running process. Everything else the host runs swaps the process, and the work goes on.
The model is Ultimate (`~/src/lab/ultimate`, AGENTS.md "Layers and how they reload"). Its `extensions/` reinstall on
save. Its `server/` goes through a supervisor that checks types, then lets the old child close its harness before the
new one opens it.

## Why

Until now `docs/architecture/overview.md` said plugins "hot-reload without restarting Pivot", but nothing did it:
- `registry.ts` called `host.load` once.
- No file was watched.
- Node's ESM cache would have served the old plugin code to a second `import()` anyway.

The S0 E6 spike had proved `host.reload` under an open Harness. It had not proved the disk path (E6 limit 14).

## Answer

- **Core.** `RunningPivot.restartSources` stops every messenger and Watchdog handle this open started, then starts the messengers from the plugin table as it is now and the given Watchdogs. `startWatchdogs` now returns `stop()`, and `close` waits for a restart in flight. Executors already resolve through the table at each use. Test: `packages/core/test/restart-sources.test.ts`.
- **Host, in-process reload.**
  - `plugin-modules.ts` installs a `registerHooks` resolve hook. Every URL under a marked plugin package root (outside node_modules) gets `?pivot-plugin-generation=N`. After `bump`, the package and every file it imports from its own root load anew; the SDK and npm packages stay one shared copy. Roots are kept as real paths.
  - `registry.ts` `reload` calls `host.reload`. It then reads `PivotPlugins` again, because Chord composes lazily and the core would otherwise keep the old table.
  - `assemble.ts` `reloadPlugins` throws `ReloadNeedsRestart` when the set of plugin packages, messengers, executor entries or Watchdog count changes. On any other failure it puts the previous facets and sources back.
  - Test: `packages/host/test/plugin-reload.test.ts`.
- **Host, supervisor.** `supervisor.ts` (pure, tested in `packages/host/test/supervisor.test.ts`) and `supervisor-cli.ts` (fork, `fs.watch` recursive, gate).
  - `classifyChange` sends `plugins/<n>/**` to a reload. The rest of `packages/{core,host,plugin-sdk}`, plugin `package.json`, the root manifests and the lockfile go to a swap. Console, e2e, tests and docs are ignored.
  - The gate is `tsc` (0.7 s on this repo) and `check-config`.
  - A swap sends SIGTERM, waits for exit, then forks.
  - Crash restarts after 1/2/4 s. After 3 boots that never opened, or exit 78, it waits for a change.
  - `bot/state/supervisor.paused` holds changes while `deploy.sh` switches the checkout.
  - Durations are code constants, not tunables (the "no duration tunables" rule).
- **Wiring.**
  - The LaunchAgent and `npm start`/`start:dev` run `supervisor-cli.ts`; `start:direct` runs `main.ts` alone.
  - `deploy.sh` touches and removes the pause marker.
  - verify-pivot's `launch.sh` gains `PIVOT_VERIFY_SUPERVISOR=1`.
  - verify-environments' fake launchctl records the marker at the restart.

## Verification

- `npm run check`: every new and changed test passes. Five e2e tests fail on the parent commit (`edc9ccd`) too, and fail the same way with this change. They compare the bare ticket id with the `slug-id` the last commit started showing: `watchdog.e2e` E-STALL, `watchdog.kill` S7, `attention.kill` S5, `follow.kill`, `link.kill`.
- `verify-pivot` with `PIVOT_VERIFY_SUPERVISOR=1`, run `~/.pivot-dev/verify/20261110-210600`, real Discord and model:
  1. A marker added to the messenger's `start` reloaded in process 1 (`plugins reloaded`, marker printed, no swap). A Ticket then ran end to end through the reloaded messenger: one ack, one result, `hello.txt` = `hi`.
  2. A core type error was refused by the gate; process 1 kept serving.
  3. A valid core edit swapped to process 2 in about 2.6 s. A follow-up in the same thread was answered with the earlier Ticket's file and content.
  4. A core edit while a Ticket ran `sleep 25` swapped to process 3. The Ticket finished after the swap with one ack, one progress, one result, and `count.txt` = 1/2/3.
  5. Reverting the plugin reloaded in place; reverting the core swapped to process 4. SIGKILL of the child restarted it as process 5 after 1 s. `stop.sh` left neither process alive.
- `verify-environments` `deploy-sandbox.sh all`: 41 passed. Breaking the `touch` failed the "paused at the restart" assertion; breaking the `rm` failed the three "marker gone" assertions.

## Left out

- **Prod not switched yet.** The prod LaunchAgent still runs `main.ts` from this checkout (the old plist). It needs `npm run launchd -w @pivot/host -- install --yes` to run the supervisor. Not done without the operator.
- **Old module generations stay in memory** until the next swap.
- **Watchdog-only reloads restart every source.** A reload of only the watchdog plugin still restarts every messenger too: all entries are composed together, because a Watchdog may ask for a messenger.
- **No `restart` tool for Main**, unlike Ultimate's. Main cannot ask for a swap.
