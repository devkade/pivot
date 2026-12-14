# Environments: prod, dev, lab

Use separate state directories for release, development and lab instances so they cannot share a database or Executor work.

| | prod | dev | lab |
|---|---|---|---|
| Purpose | the always-on Pivot | code work, `verify-pivot` | research, benchmarks |
| Code | a versioned release under <install dir>/releases | any development checkout | any lab checkout |
| State | ~/.pivot/{bot,agent} | ~/.pivot-dev | ~/.pivot-lab |
| Runs under | launchd (default label `ai.pivot.bot`) | foreground | foreground |
| Discord | its own bot | another bot, a test channel | none |
| Model logins | Pi's (~/.pi/agent) | Pi's, shared | Pi's, shared |

Verification runs keep evidence outside the default instance's home. See `verify-pivot` and `verify-environments` for their run roots (`PIVOT_VERIFY_ROOT` and `PIVOT_ENVCHK_ROOT`).

## Start and restart

Ready is one `pivot: open (attempt 1)` line in that environment's own log.

The console page makes this matter once. A checkout whose supervisor started before the page was built has a gate with no page build, so its first swap across that merge opens a host whose page is empty or stale. For that crossing, install the dependencies first (`pnpm install --frozen-lockfile`; the page build needs Vite), then restart the supervisor once (`launchctl kickstart -k gui/$UID/<label>`, or stop and rerun `pnpm run start:dev`). Keep a worktree on a separate instance with `PIVOT_HOME`; plain `pnpm start` otherwise uses the default instance.

## Install a checkout

Measured by hand, not by a test: with an agent-like `HOME`, a fresh worktree's install named no store, took 41.4 s and filled a second 729 MB store; the same install with the store named took 17.5 s from the person's store and added nothing to the store under `HOME`, and a tree already installed from another store stopped with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY` until the store was named. `pnpm_config_store_dir` rather than `npm_config_store_dir`: pnpm 11.8.0 read the first and ignored the second (`extensions/coding-tools/test/bash.test.ts`).

## Work on the page alone

A write with a missing, `null` or foreign Origin is refused with 403 before it reaches the host (`packages/console/dev-proxy.ts`).

## Prompts per environment

`$PIVOT_HOME/bot/AGENTS.md` (Main) and `$PIVOT_HOME/agent/AGENTS.md` (the Executors) are the person's own customization of their instance, not where Pivot's behaviour is set. The report contract, routing, safety and each tool's rules are the product's, in `packages/core/prompts/**`, the tool descriptions built from it and the bundled skills; an instance file only adds a layer below the core's own text (`packages/core/test/product-rules.test.ts`, `packages/host/test/prompts.test.ts`).

If the fetch or the worktree fails, Pivot does not fall back to the checkout's stale state. The Executor starts in the Ticket's directory, its prompt names the reason, and it reports blocked. Worktrees and branches stay after the Ticket ends.

## A model requested for one Ticket

The choice is fixed at creation; a later model request needs a new Ticket.

## Tuning

`packages/host/src/config.ts`, `packages/host/src/main-settings.ts`, and each extension's settings schema own meanings, defaults and application behaviour.

A model whose `contextWindow` in models.json is larger than what its provider accepts is not compacted in time; set the real window.

Where background compaction starts is `runtime.compaction.backgroundPercent`: a percent of the context window of the model Main reads, so one setting keeps its meaning when Main moves to a model of another window. `backgroundTokens` names the same start as a count of tokens below the blocking threshold (`window - reserveTokens`), which cannot follow such a move, and a settings file names one or the other, never both. A percent at or beyond the blocking threshold disables background compaction. Earlier starts are bounded by the recent context a summary keeps verbatim (`harness-settings.ts`'s `mainCompactionOf`, `packages/core/test/harness-policy.test.ts`).

### Compacting on request

What it costs: Main's summary makes no model call. The one-time cost is that the next response writes the new, short prefix (the snapshot plus about `keepRecentTokens` of recent context) to the prompt cache instead of reading the old one; at Opus 5.5's $5 per million cache-written tokens that is about $0.1, after which each response reads tens of thousands of tokens instead of ~800k (about $0.16 a response at $0.20 per million). An Executor's summarizer reads the part it compacts once, uncached: about $3 for 800k tokens at Opus 5.5's $4 per million input.

Main has no tool to compact itself: when to give up the verbatim context is a person's call, compaction already runs on its own near the window, and a tool Main calls mid-run would drop the context the run is using.

### Starting the session over

A boundary with tools ends that run `unanswered` and what waited behind the reset answers in the fresh context, so an answer Main was still writing is left unfinished — what it already committed stays in the transcript, which is what a person asking to start over is asking for.

## Updating a running instance

Installed copies always follow `main`. The Console uses the external launcher's `pivot check --json` to select the newest
published stable tag carrying both release assets. If the launcher is missing or too old, replace it from a verified
commit before updating. A foreground Host or an incompatible supervisor cannot start the switch from the Console.

Update passes the displayed tag, tag object, commit and SHA-256 hashes of the runtime and manifest to `pivot update`.
The launcher takes `.install-lock`, verifies the active installation and checks the publication again after staging.
A newer publication never redirects a press. Manifest format 1 covers one archive and does not certify independently
loadable UI or extension layers. To keep the release root and `current` together the launcher switches the whole
installation and restarts the LaunchAgent and supervisor. This can interrupt work. No checkout or local build is used.

The external launcher writes `bot/state/release-update.json` atomically. Run `pivot update --result` to see the same
last operation the Console reads after a restart. The Host reads Tickets and health before resuming, and when its
server is enabled verifies the generation's health response and exact Console bundle on loopback. The launcher checks
the running tag and commit, `current` and the recovery transaction before reporting success. A failed switch can restore
the previous installation only before work resumes. See the recovery rules below.

A checkout compares itself
with `origin/dev` (or `origin/main` when `update.channel` says so) and is updated in two steps.

1. **Prepare.** A press fetches, fast-forwards, runs `pnpm install --frozen-lockfile` when the lock changed, and builds
   the page into a staging directory it then discards: the build proves itself, and `packages/console/dist` stays the page
   the running host serves, so a second tab or a refresh before the restart cannot load a new console in front of the old
   API. The running process is untouched. While the prepared update waits, `<PIVOT_HOME>/bot/state/update.hold` keeps
   the supervisor from applying the pull's own files, so nothing is swapped in behind the person's choice; the page does
   not reload onto the new bundle either. The marker outlives a failed retry once the pull has moved the tree: the
   generation being served is behind it until a person restarts or sets the update aside.
2. **Activate.** The popover offers 지금 재시작, 작업 종료 후 재시작 (waiting until no Ticket is `working` and no Main
   compaction runs) and 나중에. A restart is the supervisor's own swap, so it runs the gate: a change that fails it
   leaves the running process as it was. `nil` supervisor (a foreground `main.ts`) cannot restart itself, and the chip
   says so.

A tree that is not on the channel's branch, has local changes, or has commits of its own is not updated in place: the
popover says which, and the count is still read. Every press is a person's write: it needs the same Origin and door as
any other, and the hourly fetch is shared by every Pivot on one clone through `pivot-update.lock`. The three versions a
person reads are the channel's newest, what is installed or checked out here, and what the running process was started
from: a checkout that is current while the process runs older code says 재시작 필요, not 새 커밋.

## Recovering a checkout after the Pi 1.10 upgrade

Finish every open Ticket, including blocked and idle ones. Pause scheduled and external inputs. Keep the previous
checkout with its locked dependencies and built Console. A normal restart refuses a pending database conversion.
Stop the supervisor and every writer. With the intended PIVOT_HOME selected, run the following from the new checkout
only after accepting that restoring the backup will lose later records.

```sh
pnpm --filter @pivot/host run migrate --approve-migration --previous-checkout "$PREVIOUS_CHECKOUT"
```

The command requires the home's own config and both databases. It checks the previous reader, backs up settings and
both databases under `bot/state/backups/pre-upgrade-*`, and migrates and reopens private copies first. Keep the printed
backup directory. Start the new supervisor separately. A failed offline conversion restores the stopped files and checks
the previous reader. Keep the service stopped if recovery fails and inspect `bot/state/update-recovery.json`.

For an installed release, the external launcher announces the service restart. Approve a one-way conversion with
`pivot update vX.Y.Z --approve-migration vX.Y.Z` using the selected tag. After the candidate resumes work, a failure
requires a separate decision about restoring from the printed backup. Never overwrite newer writes automatically.

To undo a completed conversion manually:

1. Stop the supervisor and all host processes. Keep input sources paused. Save the newer state separately, including both
   databases and their `-wal` and `-shm` files. Changes after the snapshot will be lost on restore.
2. Restore the previous code and its locked dependencies while stopped. Move the new databases and their sidecars out of
   the state directory. Copy `pivot.sqlite` and, if present, `telemetry.sqlite` from the verified directory into it.
   Restore `config.json` to the settings path that was in use. Keep the backup private and intact.
3. Start the previous version, check that it opens and that the expected Tickets are present, and reconcile any external
   effects such as scheduled sends before re-enabling inputs. Switching versions alone does not restore the databases.

## The host's own HTTP server

A swap overlaps: the next generation loads its settings, composes its extensions, mounts its webhook routes and binds its own loopback port before the old one is asked to release the database, so a settings, compose or bind failure is caught while the old generation still serves.

When a source-checkout upgrade first adds the lazy `diagram.js` asset, restart the supervisor from the updated checkout
before publishing the new console. The old supervisor retains its three-file publisher across child swaps; its staged
build now stops with restart instructions instead of discarding the renderer and replacing the live page. The new
publisher advertises its four-file contract to the build (`console-assets.test.ts`, `console-page.test.ts`).

## Remote access

Tailscale must be installed, logged in, with HTTPS certificates enabled in the admin console and, if the CLI asks for it, `sudo tailscale set --operator=$USER`. The live state is in the supervisor's log.

## Release and deploy

The [release-tag skill](../.agents/skills/release-tag/SKILL.md#verify-and-publish) owns release verification, publishing, first installation and activation.
