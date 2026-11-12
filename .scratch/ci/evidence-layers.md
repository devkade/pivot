# CI test layers, measured

Scope: read-only mapping of `/Users/devkade/.pi/agent/extensions/pivot` (branch `structure`) for a future changed-files test selector. No repo file was edited.

Method. Every non-e2e test file ran once as `node --test <file>` (sequential, `NODE_COMPILE_CACHE` warm). Each run pays a fixed node startup plus TypeScript-transform cost of roughly 90-150ms (the floor seen on the smallest files, e.g. `extensions/watchdog/test/notice-wording.test.ts` at 87ms). That floor does not appear in a single batched `node --test 'glob'` run, where many files share one process pool, so these per-file numbers are not additive against the baseline's batched totals (`unit:core` 13s for 78 files run together vs 49.6s summed here). They are still the right unit for ranking which files carry real work. e2e numbers are not re-run; they come from `~/.pivot-dev/verify-codebase/2026-11-12T14-17-50-df3974a/e2e.log` and `metrics.md`, a parallel run across ~10 cores, so per-block times below also do not sum to the suite's 35.8s wall time.

## 1. Every test file

Layer rule used below: `e2e` for anything under `packages/e2e/test`; `contract` for a test file that calls `runChannelContract`/`runTriggerContract`/`runExecutorContract` from `@pivot/extension-api/testing` against its own package's adapter (`extensions/messenger/test/contract.test.ts:1`, `packages/core/test/builtin-contract.test.ts:1`); `contract (defines+self-tests)` for `packages/extension-api/test/fakes.test.ts`, which defines those contract runners and proves the SDK's own fakes pass them; `integration (misplaced: host+core)` for `packages/host/test/agent-entries.test.ts`, the one file below that is not what its directory's name promises; `unit` for everything else.

`extensions/messenger/test/transport-contract.test.ts` is named "contract" but calls `discordTransportContract` from the messenger package's own `src/testing.ts` (`extensions/messenger/test/transport-contract.test.ts:1`), not the extension-api cross-package contract. It stays `unit`: it never leaves the messenger package.

| file | pkg | layer | cross-boundary import | ms |
|---|---|---|---|---|
| `extensions/messenger/test/bot-token.test.ts` | ext/messenger | unit | @pivot/extension-api | 197 |
| `extensions/messenger/test/catch-up.test.ts` | ext/messenger | unit | @pivot/extension-api @pivot/extension-api/testing | 142 |
| `extensions/messenger/test/check.test.ts` | ext/messenger | unit | - | 131 |
| `extensions/messenger/test/concurrent-threads.test.ts` | ext/messenger | unit | @pivot/extension-api @pivot/extension-api/testing | 137 |
| `extensions/messenger/test/contract.test.ts` | ext/messenger | contract | @pivot/extension-api/testing | 133 |
| `extensions/messenger/test/definition.test.ts` | ext/messenger | unit | @pivot/extension-api @pivot/extension-api/testing | 135 |
| `extensions/messenger/test/extension.test.ts` | ext/messenger | unit | @pivot/extension-api @pivot/extension-api/testing | 134 |
| `extensions/messenger/test/references.test.ts` | ext/messenger | unit | @pivot/extension-api/testing | 132 |
| `extensions/messenger/test/rest.test.ts` | ext/messenger | unit | - | 96 |
| `extensions/messenger/test/send-retry.test.ts` | ext/messenger | unit | @pivot/extension-api @pivot/extension-api/testing | 134 |
| `extensions/messenger/test/setup.test.ts` | ext/messenger | unit | @pivot/extension-api | 146 |
| `extensions/messenger/test/transport-contract.test.ts` | ext/messenger | unit | - | 130 |
| `extensions/tool-bash/test/tool-bash.test.ts` | ext/tool-bash | unit | @pivot/extension-api/testing | 166 |
| `extensions/watchdog/test/connection-receipt.test.ts` | ext/watchdog | unit | - | 100 |
| `extensions/watchdog/test/definition.test.ts` | ext/watchdog | unit | @pivot/extension-api @pivot/extension-api/testing | 95 |
| `extensions/watchdog/test/lifecycle.test.ts` | ext/watchdog | unit | @pivot/extension-api | 92 |
| `extensions/watchdog/test/notice-wording.test.ts` | ext/watchdog | unit | - | 87 |
| `extensions/watchdog/test/pure.test.ts` | ext/watchdog | unit | @pivot/extension-api | 95 |
| `extensions/watchdog/test/safety.test.ts` | ext/watchdog | unit | - | 93 |
| `extensions/watchdog/test/stalled.test.ts` | ext/watchdog | unit | - | 93 |
| `packages/core/test/agent-settings.test.ts` | pkg/core | unit | - | 228 |
| `packages/core/test/attention-answer.test.ts` | pkg/core | unit | - | 405 |
| `packages/core/test/attention-concurrent.test.ts` | pkg/core | unit | - | 372 |
| `packages/core/test/attention-model.test.ts` | pkg/core | unit | @pivot/extension-api | 160 |
| `packages/core/test/attention-recovery.test.ts` | pkg/core | unit | - | 457 |
| `packages/core/test/attention-report.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 311 |
| `packages/core/test/attention-status.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 238 |
| `packages/core/test/attention-tools.test.ts` | pkg/core | unit | - | 299 |
| `packages/core/test/builtin-concurrent.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 125 |
| `packages/core/test/builtin-contract.test.ts` | pkg/core | contract | @pivot/extension-api/testing | 130 |
| `packages/core/test/builtin-deliver.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 124 |
| `packages/core/test/builtin-executor.test.ts` | pkg/core | unit | - | 207 |
| `packages/core/test/builtin-resources.test.ts` | pkg/core | unit | - | 759 |
| `packages/core/test/builtin-self-check.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 128 |
| `packages/core/test/codemode-main.test.ts` | pkg/core | unit | - | 2003 |
| `packages/core/test/codemode-stop.test.ts` | pkg/core | unit | - | 4272 |
| `packages/core/test/compaction-long-run.test.ts` | pkg/core | unit | - | 513 |
| `packages/core/test/compaction-policy.test.ts` | pkg/core | unit | - | 290 |
| `packages/core/test/compaction-recovery.test.ts` | pkg/core | unit | @pivot/extension-api | 352 |
| `packages/core/test/compaction-summary.test.ts` | pkg/core | unit | @pivot/extension-api | 297 |
| `packages/core/test/concurrent-abort.test.ts` | pkg/core | unit | @pivot/extension-api | 320 |
| `packages/core/test/concurrent-failure.test.ts` | pkg/core | unit | - | 240 |
| `packages/core/test/concurrent-flow.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 326 |
| `packages/core/test/concurrent-recovery.test.ts` | pkg/core | unit | - | 4356 |
| `packages/core/test/create-ticket.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 200 |
| `packages/core/test/entries.test.ts` | pkg/core | unit | - | 235 |
| `packages/core/test/events.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 196 |
| `packages/core/test/executor-per-ticket.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 213 |
| `packages/core/test/executor-sessions.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 214 |
| `packages/core/test/executor-workdir.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 236 |
| `packages/core/test/flow.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 231 |
| `packages/core/test/follow-attach.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 261 |
| `packages/core/test/follow-candidates.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 263 |
| `packages/core/test/follow-deliver.test.ts` | pkg/core | unit | @pivot/extension-api | 293 |
| `packages/core/test/follow-lifecycle.test.ts` | pkg/core | unit | - | 187 |
| `packages/core/test/follow-recovery.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 8575 |
| `packages/core/test/follow-resume.test.ts` | pkg/core | unit | - | 371 |
| `packages/core/test/follow-stopped.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 233 |
| `packages/core/test/live-settings.test.ts` | pkg/core | unit | - | 200 |
| `packages/core/test/main-agent-entry.test.ts` | pkg/core | unit | - | 186 |
| `packages/core/test/main-answer.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 228 |
| `packages/core/test/main-brevity.test.ts` | pkg/core | unit | - | 123 |
| `packages/core/test/messengerless.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 196 |
| `packages/core/test/migrate-identity.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 205 |
| `packages/core/test/nonblocking.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 182 |
| `packages/core/test/progress.test.ts` | pkg/core | unit | @pivot/extension-api | 218 |
| `packages/core/test/prompt-files.test.ts` | pkg/core | unit | - | 128 |
| `packages/core/test/prompt-suffix.test.ts` | pkg/core | unit | - | 193 |
| `packages/core/test/read-health.test.ts` | pkg/core | unit | @pivot/extension-api | 169 |
| `packages/core/test/read-ids.test.ts` | pkg/core | unit | - | 313 |
| `packages/core/test/read-tickets.test.ts` | pkg/core | unit | @pivot/extension-api | 1923 |
| `packages/core/test/read-tools.test.ts` | pkg/core | unit | @pivot/extension-api | 758 |
| `packages/core/test/receive-deliver-to.test.ts` | pkg/core | unit | - | 218 |
| `packages/core/test/receive.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 186 |
| `packages/core/test/recovery-cursors.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 181 |
| `packages/core/test/recovery-latch.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 193 |
| `packages/core/test/recovery-ledger.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 194 |
| `packages/core/test/recovery-outbox.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 167 |
| `packages/core/test/recovery-points.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 8584 |
| `packages/core/test/recovery-report.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 184 |
| `packages/core/test/recovery-terminal.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 227 |
| `packages/core/test/reply.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 173 |
| `packages/core/test/report-before-start.test.ts` | pkg/core | unit | - | 220 |
| `packages/core/test/report.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 197 |
| `packages/core/test/restart-sources.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/chord @pivot/extension-api/testing | 182 |
| `packages/core/test/retry-core.test.ts` | pkg/core | unit | - | 336 |
| `packages/core/test/slug.test.ts` | pkg/core | unit | - | 93 |
| `packages/core/test/smoke.test.ts` | pkg/core | unit | @pivot/extension-api | 120 |
| `packages/core/test/stop-concurrent.test.ts` | pkg/core | unit | - | 329 |
| `packages/core/test/stop-core.test.ts` | pkg/core | unit | - | 360 |
| `packages/core/test/stop-races.test.ts` | pkg/core | unit | - | 255 |
| `packages/core/test/stop-recovery.test.ts` | pkg/core | unit | - | 2434 |
| `packages/core/test/stop-resumed.test.ts` | pkg/core | unit | - | 261 |
| `packages/core/test/stop-tools.test.ts` | pkg/core | unit | - | 281 |
| `packages/core/test/thread-answerer.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 186 |
| `packages/core/test/types.test.ts` | pkg/core | unit | @pivot/extension-api/testing | 170 |
| `packages/core/test/view-text-time-zone.test.ts` | pkg/core | unit | - | 101 |
| `packages/core/test/watchdogs.test.ts` | pkg/core | unit | @pivot/extension-api @pivot/extension-api/testing | 178 |
| `packages/extension-api/test/chord.test.ts` | pkg/extension-api | unit | - | 135 |
| `packages/extension-api/test/definition.test.ts` | pkg/extension-api | unit | - | 97 |
| `packages/extension-api/test/extension.test.ts` | pkg/extension-api | unit | - | 92 |
| `packages/extension-api/test/fakes.test.ts` | pkg/extension-api | contract (defines+self-tests) | @pivot/extension-api/testing | 121 |
| `packages/extension-api/test/judges.test.ts` | pkg/extension-api | unit | - | 93 |
| `packages/extension-api/test/profile-prompt.test.ts` | pkg/extension-api | unit | - | 89 |
| `packages/extension-api/test/time.test.ts` | pkg/extension-api | unit | - | 97 |
| `packages/host/test/agent-entries.test.ts` | pkg/host | integration (misplaced: host+core) | @pivot/core @pivot/extension-api | 178 |
| `packages/host/test/check-config.test.ts` | pkg/host | unit | @pivot/extension-api | 1734 |
| `packages/host/test/compose.test.ts` | pkg/host | unit | @pivot/extension-api @pivot/extension-api/testing | 172 |
| `packages/host/test/config-schema.test.ts` | pkg/host | unit | - | 202 |
| `packages/host/test/config.test.ts` | pkg/host | unit | @pivot/extension-api | 193 |
| `packages/host/test/extension-reload.test.ts` | pkg/host | unit | @pivot/extension-api/chord @pivot/extension-api/testing | 225 |
| `packages/host/test/launchd.test.ts` | pkg/host | unit | - | 99 |
| `packages/host/test/lifecycle-log.test.ts` | pkg/host | unit | @pivot/extension-api | 221 |
| `packages/host/test/migrate.test.ts` | pkg/host | unit | - | 252 |
| `packages/host/test/models.test.ts` | pkg/host | unit | - | 447 |
| `packages/host/test/open-loop.test.ts` | pkg/host | unit | @pivot/core @pivot/extension-api @pivot/extension-api/chord @pivot/extension-api/testing | 213 |
| `packages/host/test/paths.test.ts` | pkg/host | unit | - | 89 |
| `packages/host/test/prompts.test.ts` | pkg/host | unit | - | 177 |
| `packages/host/test/proxy.test.ts` | pkg/host | unit | - | 250 |
| `packages/host/test/registry.test.ts` | pkg/host | unit | @pivot/extension-api/chord @pivot/extension-api/testing | 233 |
| `packages/host/test/reload.test.ts` | pkg/host | unit | @pivot/core | 367 |
| `packages/host/test/server-admit.test.ts` | pkg/host | unit | - | 162 |
| `packages/host/test/server-http.test.ts` | pkg/host | unit | @pivot/core @pivot/extension-api | 203 |
| `packages/host/test/server-request.test.ts` | pkg/host | unit | @pivot/core @pivot/extension-api | 179 |
| `packages/host/test/setup.test.ts` | pkg/host | unit | @pivot/extension-api | 175 |
| `packages/host/test/skills.test.ts` | pkg/host | unit | - | 101 |
| `packages/host/test/status.test.ts` | pkg/host | unit | - | 683 |
| `packages/host/test/supervisor-tailnet.test.ts` | pkg/host | unit | - | 356 |
| `packages/host/test/supervisor.test.ts` | pkg/host | unit | - | 213 |
| `packages/host/test/tailnet.test.ts` | pkg/host | unit | - | 1836 |
| `packages/host/test/telemetry.test.ts` | pkg/host | unit | - | 104 |
| `packages/host/test/watchdog.test.ts` | pkg/host | unit | @pivot/extension-api @pivot/extension-api/chord @pivot/extension-api/testing | 199 |
| `scripts/check-deps.test.ts` | scripts | unit | @pivot/agent-kit @pivot/core @pivot/extension-api @pivot/extension-messenger | 352 |
| `scripts/check-stale-paths.test.ts` | scripts | unit | - | 164 |
| `scripts/e2e-affected.test.ts` | scripts | unit | - | 100 |
| `scripts/issues.test.ts` | scripts | unit | - | 117 |
| `scripts/rename-plugin-to-extension.test.ts` | scripts | unit | - | 97 |

Misplaced or notable:

- `packages/host/test/agent-entries.test.ts` lives in host's own test directory, but its `executorBundle` helper calls `composeFromConfig` (host) together with `builtinExecutorExtension`, `builtinExecutorPrompt`, and `createBuiltinExecutor` from `@pivot/core` (`packages/host/test/agent-entries.test.ts:10-12,94-114`), installing a real Durable registry with both sides. It is the one file in the non-e2e suite that actually exercises "core+host with fakes", the layer the owner named. A package-scoped selector that runs only `packages/host/test/**` on a host change, or only `packages/core/test/**` on a core change, would still catch it either way since it sits under `host/test`, but a selector that tries to run core-only or host-only in isolation needs to know this file crosses the boundary.
- The two package-level contract carriers (`packages/core/test/builtin-contract.test.ts`, `extensions/messenger/test/contract.test.ts`) each live inside the package whose adapter they check, not in a shared contract directory. That is consistent with the owner's goal (the contract lives with the implementation it binds), but it means the contract *definition* (`packages/extension-api/src/testing/{channel,trigger,executor}-contract.ts`) has no single place that lists every conformance test that must rerun when it changes; today's single `npm test` glob covers that by accident, not by rule.
- Outliers by measured time (not overhead: the per-file floor is ~90-200ms, these are real waits, mostly retry/backoff sleeps and multi-step recoveries): `packages/core/test/follow-recovery.test.ts` 8575ms, `packages/core/test/recovery-points.test.ts` 8584ms, `packages/core/test/concurrent-recovery.test.ts` 4356ms, `packages/core/test/codemode-stop.test.ts` 4272ms, `packages/core/test/stop-recovery.test.ts` 2434ms, `packages/core/test/codemode-main.test.ts` 2003ms, `packages/core/test/read-tickets.test.ts` 1923ms, `packages/host/test/tailnet.test.ts` 1836ms, `packages/host/test/check-config.test.ts` 1734ms. These nine files account for roughly 30s of the 49.6s summed core+host time above; a layer selector that still runs "all of core unit" on most core changes (see section 4) inherits this cost regardless of file-level selection.

## 2. Package dependency graph and per-package layers

From each package's `package.json` `dependencies` and the cross-package import-edge counts in `metrics.md`:

```
packages/extension-api        (no @pivot/* deps: the root)
  ^ packages/agent-kit          (@pivot/extension-api)
  ^ extensions/tool-bash        (@pivot/agent-kit, @pivot/extension-api)
  ^ extensions/messenger        (@pivot/extension-api)      3 import edges
  ^ extensions/watchdog         (@pivot/extension-api)      5 import edges
  ^ packages/core               (@pivot/extension-api)     31 import edges
      ^ packages/host           (@pivot/core, @pivot/extension-api, @pivot/extension-messenger, @pivot/tool-bash, @pivot/extension-watchdog)  12 (host->core) + 17 (host->extension-api) edges
packages/e2e                    (@pivot/core, @pivot/host, @pivot/extension-api, @pivot/extension-messenger, @pivot/extension-watchdog, @pivot/tool-bash)
```

`extension-api/src/index.ts` alone has 56 fan-in (`metrics.md`, "Most imported modules"), more than the next four entries combined. It is the one file every other package's test suite, including the contract layer, ultimately imports.

Which layers must run when each package changes (today, correct selection, not what the repo currently does; section 3 covers that gap):

| Package changes | unit (own) | contract | unit (downstream) | integration | e2e |
|---|---|---|---|---|---|
| `packages/extension-api` | extension-api (7 files) | both carriers + `fakes.test.ts` | core, host, messenger, watchdog, tool-bash, agent-kit (everyone imports it) | `agent-entries.test.ts` | almost all suites touch it transitively |
| `packages/agent-kit` | none (no test dir) | - | tool-bash (only consumer, `extensions/tool-bash/package.json`) | - | suites that load tool-bash |
| `packages/core` | core (78 files) | `builtin-contract.test.ts` | host (imports `@pivot/core`, 12 edges) | `agent-entries.test.ts` | most suites (core runs every scenario) |
| `packages/host` | host (27 files) | - | none (nothing imports host) | `agent-entries.test.ts` if the change touches `compose.ts`/`agent-entries.ts` | server/supervisor-named suites (`user`, `swap`, `webhook`) via `e2e-affected.json`; everything else via its ALL fallback |
| `extensions/messenger` | messenger (12 files) | `contract.test.ts` | host, e2e children that load it as the channel (`discord-fake.ts` and friends) | - | nearly every suite boots messenger as the channel |
| `extensions/watchdog` | watchdog (7 files) | - | host (`watchdog.test.ts`) | - | `watchdog` suite only, by an explicit `e2e-affected.json` rule |
| `extensions/tool-bash` | tool-bash (1 file) | - | host (default executor tool) | - | `executors` suite mainly |

## 3. Gaps

Selected by nothing.

- `packages/agent-kit/src/**` has no test directory at all (`find packages/agent-kit -name '*test*'` returns only `package.json`). A change there is proven only by `extensions/tool-bash/test/tool-bash.test.ts`, its one consumer, and by whichever e2e suite exercises the built-in executor tool. No unit layer names agent-kit itself.
- `packages/core/src/builtin-executor.ts:confinedToWorkDir` and `packages/extension-api/src/webhook-api.ts:verifySecret` are exported but called from no src file and no test file (`metrics.md`, "nowhere"). Nothing would catch a change that breaks either one, by any selector.

Over-selects today, with the triggering src paths. `scripts/e2e-affected.ts` classifies a path only via `scripts/e2e-affected.json`'s ordered rules (`scripts/e2e-affected.ts:68-74`); a path no rule names returns `ALL` (`scripts/e2e-affected.ts:73`, `"why": "no rule names it"`). Rules name only:

```
packages/core/src/attention.ts, packages/core/src/compaction.ts, packages/core/src/watchdogs.ts   (3 of 52 core src files)
packages/host/src/server/**, storage.ts, proxy.ts, supervisor.ts, supervisor-protocol.ts, assemble.ts   (6 of 44 host src files, server/** counts as one entry)
extensions/watchdog/** (src+test+prompts)
packages/core/prompts/**, extensions/watchdog/prompts/**
docs/**, verification/**, .scratch/**, .re0/**, .agents/**, .github/**, .githooks/**, scripts/**, packages/e2e/live/**, *.md, packages/e2e/eval/**
```

So the ALL fallback fires for: 49 of 52 `packages/core/src/**` files, 38 of 44 `packages/host/src/**` files, all 33 `packages/extension-api/src/**` files, all 8 `extensions/messenger/src/**` files, all `extensions/tool-bash/src/**` and `packages/agent-kit/src/**` files. For most of the codebase, "the selector that exists today" means run every e2e suite. This is defensible for extension-api and messenger (sections 2 and 4 show the real dependency graph reaches almost everywhere from there too), but not for a leaf like `packages/core/src/slug.ts` or most of host's 38 unnamed files, which plausibly affect only one or two suites.

`test:unit` has no selector at all: it is one `node --test` glob over `packages/{core,host,extension-api}/test/**`, `extensions/*/test/**`, and `scripts/**` (`package.json:14`). Every unit test runs on every change, including a change to a single leaf file in one package. `check:fast` and the pre-commit hook (`.githooks/pre-commit:4`) both call it as-is.

Per-package `test` scripts: none of the seven packages define their own `test` script (`package.json` dump: only `packages/e2e` and `packages/host` have a `scripts` block, and neither has `test`; the rest have `{}`). `packages/e2e/package.json` does define a `test:*` script per suite directory (`test:kill`, `test:concurrent`, `test:follow`, ... `test:swap`, listed in the earlier package.json dump), which is what `e2e-affected.ts` draws its `suites` filenames from (`suiteFiles()`, `scripts/e2e-affected.ts:46-48`, reading the directory directly rather than the npm scripts). A selector keyed on changed files would need an equivalent `test:core`, `test:host`, `test:extension-api`, `test:messenger`, `test:watchdog`, `test:tool-bash` script per package to have something to invoke; none exists yet.

## 4. Three worked examples

Baseline costs used throughout: `npm run typecheck && check:deps && check:stale-paths` ≈ 0.8s (0.4+0.2+0.2s, `metrics.md`); `test:unit` (today, one glob, always everything) ≈ 15s (`metrics.md`: "unit:core 13 s of the ~15 s check:fast"); `test:e2e:affected` with no matching rule ≈ 35.8s (`metrics.md`, `e2e.log duration_ms 35751`).

**extensions/messenger/src/index.ts.** `classify()` finds no rule naming `extensions/messenger/src/**` in `scripts/e2e-affected.json`, so `scripts/e2e-affected.ts:73` returns `ALL`. Today: `check:dev` runs `test:unit` (ALL 137 files, ~15s) then `test:e2e:affected` (ALL suites, ~35.8s), ≈51.6s total. A layered selector: messenger's own 12 unit files (measured standalone sum 1.65s, batched well under 1s given the package's own baseline of 0.5s for its full suite) cover the contract carrier (`contract.test.ts` is one of the 12) and everything messenger changes directly; no other package's unit tests import `@pivot/extension-messenger` for behavior (only three host tests use it as a literal config string, `packages/host/test/migrate.test.ts:265` etc.), so downstream unit stays empty. e2e cannot shrink here: `discord-fake.ts` and the suite "child" helpers (`packages/e2e/test/recovery/child.ts`, `watchdog/child.ts`) load the real messenger package as the channel for nearly every scenario, so a correct selector still runs effectively all e2e. Estimated: ≈0.5s (unit) + 35.8s (e2e, unchanged) + 0.8s ≈ 37.1s, versus ≈51.6s today. The saving is entirely in skipping 125 unrelated unit files; e2e stays the same because messenger really is load-bearing everywhere.

**packages/core/src/slug.ts (leaf).** Same `ALL` fallback applies (no rule names it). Today: ≈51.6s, same as above. `slug.ts` is imported by only 7 files, all inside `packages/core/src` (`read.ts`, `create-ticket.ts`, `report.ts`, `candidates.ts`, `tools.ts`, `index.ts`, `recovery.ts`; verified by grep, no hit in `packages/host/src` or any `extensions/*/src`). A package-level selector: core unit only (78 files, ~13s), skipping host/extension-api/messenger/watchdog/scripts (~2s saved). A finer file-level selector (walking the src import graph the way `e2e-affected.ts`'s `testGraph()` already walks e2e test files, but applied to unit tests, which does not exist today) could in principle narrow further, but `recovery.ts` and `candidates.ts` are both in slug's importer set and both feed the two slowest core tests measured (`follow-recovery.test.ts` 8575ms, `recovery-points.test.ts` 8584ms), so the narrower selection likely still lands near 10-12s, not much under the package-level 13s. Whether e2e can shrink is a judgment call this exploration cannot resolve by import graph alone: `slugOf`/`ticketIdFrom` only change cosmetic display IDs, but several e2e scenarios assert on rendered IDs in replies, so dropping e2e needs the owner to say which suites actually assert on slug output, not a mechanical rule. Estimated, conservatively keeping e2e at ALL: ≈13s (unit) + 35.8s (e2e) + 0.8s ≈ 49.6s, barely under today's 51.6s; most of the possible saving (skipping e2e) is exactly the part a change-based selector cannot decide safely on its own.

**packages/core/src/runtime.ts (hub).** Same `ALL` fallback. Today: ≈51.6s. `runtime.ts` exports `createPivotCore`, core's single entry point; nothing outside `packages/core/src/index.ts` imports it directly, but every host assembly file (`open-loop.ts`, `status.ts`, `lifecycle-log.ts`, `server/stream.ts`, `server/request.ts`, `server/handle.ts`, `server/index.ts`, `assemble.ts`, `reload.ts`, `compose.ts`, ten files by grep) reaches it through the `@pivot/core` package import, and essentially every e2e scenario instantiates a real `PivotCore`. A package-level selector here is forced to the same answer as today: core unit (13s) + host unit, since host's own tests exercise the assembly that wires `runtime.ts` in (3.2s, `metrics.md`) + e2e ALL (35.8s). Estimated ≈13+3.2+35.8+0.8 ≈ 52.8s, matching or slightly exceeding today's number. This is the control case: for a genuine hub, a correct layered selector converges to "run nearly everything", the same place the current ALL-fallback lands by accident. The selector's value there is not speed, it is that the breadth is now explained by the real dependency graph instead of "no rule named this path".

**packages/extension-api/src (e.g. thread.ts).** No rule in `e2e-affected.json` names any `packages/extension-api/src/**` path either, so today is again `ALL`+`ALL` ≈51.6s. `thread.ts` is consumed only inside `extension-api/src` itself (11 files, all internal), but it backs `threadKey`, called from 7 files across core, host, messenger and watchdog through the `@pivot/extension-api` package import (`metrics.md`, "threadKey ... 12 sites in 7 files"). `extension-api/src/index.ts` alone has 56 fan-in, more than every other module in the repo combined with headroom, so a package-level selector must run extension-api unit (7 files) plus every downstream package that depends on it, which by the graph in section 2 is core, host, messenger, watchdog, tool-bash, i.e. the same 137-file set `test:unit` runs today, plus the `agent-entries.test.ts` integration file, plus e2e ALL since the trigger/channel keying touches nearly every scenario. Estimated ≈15s (unit, unchanged) + 35.8s (e2e, unchanged) + 0.8s ≈ 51.6s: no saving at all. `extension-api` is the dependency root (section 2's diagram), so a change there earns the same breadth a leaf change in a downstream package gets only by accident today.
