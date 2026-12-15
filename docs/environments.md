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

### Main's compaction start

Main's compaction costs no model call: `beforeCompact` writes the durable Ticket snapshot (`packages/core/src/compaction.ts`), so an earlier start only writes the shortened prefix to the prompt cache again. What an earlier start buys is a smaller prompt on every turn and a smaller cold write when the cache has gone cold.

Measured on a 3,820-call Main series on a 1,000,000-token window (Anthropic Opus 5.5, 19 days, conversation 1 of `pivot.sqlite`): prompts p50 251k, p90 535k, p99 836k; 65 calls (1.7%) wrote 100k tokens or more to the cache, $184 of Main's $485 model cost, at prompt p50 549k, p50 5.1 s each and 24.7 s at most. 47 of the 65 came after an idle gap past the cache's lifetime (an hour with the one-hour cache, five minutes before it), 8 after a new model or a changed system prompt, and 10 after a prefix change within seconds that the stored entries do not explain. Replaying the same series with the context reset at each start (compaction free, the same miss cadence):

| start at | `backgroundPercent` | compactions | prompt p50 | p90 | Main cost |
|---|---:|---:|---:|---:|---:|
| 836k, the default | none | 2 | 260k | 683k | $469 |
| 500k | 50 | 6 | 225k | 411k | $319 |
| 300k | 30 | 16 | 161k | 266k | $263 |
| 200k | 20 | 29 | 131k | 189k | $234 |

`runtime.compaction.backgroundPercent: 30` is the value measured for Main: about half the model cost over that period and cold writes down from $181 to $73, for 14 more compactions (under one a day, each summary written with no model call, the next request one second after the one that crossed the start). The default stays by the window: the same profile governs every conversation on that window, an Executor's compaction is a real summarizer call, and how much of Main's history stays verbatim is the person's call. A lower start changes when the context is replaced, never what the replacement carries — the same bounded snapshot, which drops whole Ticket blocks and names `read_tickets` when it cannot fit (`packages/core/test/compaction-long-run.test.ts` LR6, `packages/core/test/compaction-summary.test.ts` CP4b).

### Compacting on request

What it costs: Main's summary makes no model call. The one-time cost is that the next response writes the new prefix (the snapshot, the system prompt and tools, and about `keepRecentTokens` of recent context: about 74,000 tokens where a 1M window keeps 60,000) to the prompt cache instead of reading the old one, about $0.6 at the $8 per million one-hour write price Main's requests ask for (`packages/core/src/main-cache.ts`). After that each response reads tens of thousands of tokens instead of ~800k (about $0.16 a response at $0.20 per million). An Executor's summarizer reads the part it compacts once, uncached: about $3 for 800k tokens at Opus 5.5's $4 per million input.

Main has no tool to compact itself: when to give up the verbatim context is a person's call, compaction already runs on its own near the window, and a tool Main calls mid-run would drop the context the run is using.

### Starting the session over

A boundary with tools ends that run `unanswered` and what waited behind the reset answers in the fresh context, so an answer Main was still writing is left unfinished — what it already committed stays in the transcript, which is what a person asking to start over is asking for.

### Prompt cache warming

`models.cacheKeeper` (default `false`) keeps a live run's prompt cache alive while its tool call runs: 90% of the cache
lifetime after a response that ended in tool calls (270 s on a 5-minute cache), the host replays that request with a
one-token output cap (`packages/host/src/cache-keeper.ts`, the mechanics are pi-ai's `cache-warming.ts`). It applies by
automatic swap; off, the model path is the one it was. What it will not do:

- warm between runs. Only a tool-call response is followed by a request of the same run, so a final answer, a finished
  Ticket (`ticket-finished`), a compaction summary and the 30-minute cap all end warming for that conversation.
- warm a one-hour cache request (Main's requests ask for it in the payload), `cacheRetention: "none"`, or a request
  whose thinking budget a one-token replay would change (pi-ai's `isCacheWarmingReplayable`).
- send when the payload cannot be repeated byte for byte. The real request's final provider payload (after Durable's
  `beforeProviderRequest` hooks) is fingerprinted apart from its output-cap field, and the replay must fingerprint the
  same; an unobserved or changed payload sends nothing and spends nothing.
- ping a limited provider. The keeper asks the provider limit gate (#543) without waiting (`tryBegin`) and sends only
  into an open window; a warm that cannot go now does not go, and a real request still waits on the gate as before.
- hide its spend. A warm is real spend: it is counted in `pi.ai.cost` and in the usage report's totals, recorded as a
  `pi.ai.cache_warm` span (not a `pi.ai.request`, and not in the request-duration series), and listed apart under
  `pnpm --filter @pivot/host run usage` beside the cold rewrites after a gap over 5 min it exists to remove.

Measured on this instance's 2026-12-15 snapshot (`pivot.sqlite`, 56,047 calls): every 100k-token-or-larger cache write
was on Anthropic Opus 5.5. An Executor on that model (5-minute cache, 2026-11-30..12-10) made 78 such writes after a gap
over 5 minutes ($87.55); 59 followed a tool call that ran until the next request (`bash`, 9.0 min on average). Replaying
those gaps, a keeper would have sent 104 warms for $4.26 and turned $59.64 of writes into reads: $55.38 net. The other
19 ($25.94) followed an ended run and must not be warmed — a keeper that could not see the run end would have spent
$4.66 warming them. Main's 46 idle-gap cold writes ($128.48) all came after an idle conversation between runs, and
warming them would have cost $19.84 for nothing. On the current setup the setting stays off: the Executor runs
`gpt-6.3-astra` (OpenAI), whose cache stayed warm across 5-90-minute gaps (0.4-4% uncached input), whose three-day cost
was $535 with about $8.80 of full misses that all followed ended runs, and no Executor tool call since 2026-12-12 ran
longer than 2.3 min. Turn it on when an Executor runs on a 5-minute-cache model with blocking tool calls longer than
that; that is the case the $55 net was measured on.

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
