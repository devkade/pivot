# Orphan scan: structure issues 02-12

Read-only. Repository: `/Users/devkade/.pi/agent/extensions/pivot`, branch `structure`, HEAD `df3974a`.
Baseline: `~/.pivot-dev/verify-codebase/2026-11-12T14-17-50-df3974a/metrics.md`.

## 1. Test helpers, fixtures and kit functions no test imports

Checked every non-`.test.ts` file under `packages/*/test/`, `extensions/*/test/`, `packages/e2e/test/`, and
`packages/extension-api/src/testing/`: for each exported name, grepped the whole tree for a second use.

**Finding.** Nothing is orphaned here. Every kit/helper file (`follow-kit.ts`, `compaction-kit.ts`,
`attention-kit.ts`, `read-format.ts`, `concurrent-kit.ts`, `recovery-kit.ts`, `read-kit.ts`, `follow-format.ts`,
`stop-kit.ts`, `stop-main-kit.ts`, `kit.ts` in `packages/core/test/`; `hold-db.ts`, `person-kit.ts`, `kit.ts` in
`packages/host/test/`; `fake-transport.ts` in `extensions/messenger/test/`; `helpers.ts` in `extensions/watchdog/test/`;
every file under `packages/extension-api/src/testing/`) has at least one real importer, confirmed by
`grep -rn "from \"./<file>\"" packages/*/test` and, for the SDK's testing barrel, by grepping its re-exported names
(`runExecutorContract`, `runTriggerContract`, `runChannelContract` and their `*ContractCases` each have a caller in
`packages/extension-api/test/fakes.test.ts` plus at least one extension's own contract test).

Exported *types* inside a kit file that no other file imports by name (`ExecScript`, `FollowWorld`, `FollowOptions` in
`follow-kit.ts`; `CompactionOptions`, `MainStatus` in `compaction-kit.ts`; similar in `attention-kit.ts`,
`concurrent-kit.ts`, `read-format.ts`) are not orphans: TypeScript infers them at call sites without a caller
re-stating the type name, and the file itself uses every one as a parameter or return type. Action: none.

**One file with zero importers anywhere.** `packages/core/test/progress-demo.ts` (103 lines). Its own header says
what it is: "A demonstration, not a test: `node packages/core/test/progress-demo.ts`." It predates structure
(`git log --follow`: introduced at `0dc37d0`, "a runnable demo of the heartbeat loop", before the structure branch).
Not an orphan of 02-12; it was never wired into the test runner by design. Action: keep, out of this scope.

## 2. Tests exercising something deleted or renamed

- **Operator socket.** `packages/host/src/operator/` is gone (issue 11). Every remaining `operator.sock` /
  `"operator"` reference in `src/` and `test/` is the kind issue 11 and issue 12 explicitly keep: `migrate.ts` and
  `migrate.test.ts` assert the *stale pre-03 layout's* socket is removed, not recreated
  (`packages/host/test/migrate.test.ts:24,77`); `config.test.ts` and `config-schema.test.ts` assert the `operator` key
  is now rejected (`config-schema.test.ts:84`); `migrate-identity.ts`/`migrate-identity.test.ts` hold B11's one
  allowed literal. All of these test current, correct behaviour (rejection/migration of a dead concept), not the dead
  concept itself. Action: none, these are not orphans.
- **`packages/console`.** The directory does not exist (confirmed `ls packages`; `find -iname '*console*'` only hits
  `.scratch/console/` issue records and a stale worktree name). No test file targets it. Action: none.
- **`retry_ticket`.** The tool, its prompt file and `TOOL_PINS` entry are deleted (issue 11; confirmed no
  `retry_ticket` string in `packages/core/src`). The four remaining references
  (`scripts/check-deps.ts:54`, `scripts/check-deps.test.ts:86,94`, `prompt-files.test.ts:17,90`,
  `packages/e2e/test/recovery/child.ts:634`, `packages/e2e/test/stop/assertions.ts:194`) all assert the tool is
  *gone*, by name, as the documented current contract (B13 explicitly un-reserves the name). Action: none, these are
  the live regression tests for the deletion, not leftovers.
- **`MessengerExtension`, `kind: "watchdog"`.** Still the real, current extension kinds (`extension.ts:64`); issue 14
  (not yet run; "ready-for-agent" was issue 12, issue 14 is later in the queue and separately titled "delete the
  in-process watchdog") is what will retire the watchdog kind. Every test using `kind: "watchdog"` exercises live
  code. Marked separately per the brief: **not orphaned yet**, revisit after issue 14 lands.
- **`hook` before `webhook`.** No `"hook"` (bare) literal found anywhere outside the word `webhook` itself
  (`grep -rln "\"hook\"\|'hook'\| hook:"` returned nothing). The issue 06 rename is complete; no leftover to clean.
- **`server.enabled`/door semantics before 06.** Current and correct: `main.ts:124-131`, `status.ts:41`,
  `server-http.test.ts:271` all test today's `Door` union (`loopback | tailnet | funnel`) and `server.enabled: false`
  as issue 06/10 built it. No pre-06 "operator door" shape survives.
- **`kind:`-based definitions.** Pre-02 identity was the package's declared `name`; post-02 identity is the entry id.
  Grepped `SourceInstance`/`instance:` literals for a stray pre-02 shape; found none outside the documented B11/B12
  allowances above. Action: none.

## 3. Tests whose assertions became vacuous

Checked every `it.skip`/`{ skip: ... }` in `packages/core`, `packages/extension-api`, `packages/host`.

- `packages/host/test/launchd.test.ts:81`: `{ skip: !existsSync(plutil) }` is a live environment gate (macOS-only
  tool), not a stale condition.
- The metrics report's "1 skipped" (core) and "2 skipped" (extension-api) are the SDK's own capability-conditional
  contract skips: the built-in Executor skipping `reconcile` ("this extension has no pane to reconcile") and the fake
  adapter skipping `openThread`/`reconcile` cases it does not implement
  (`packages/extension-api/src/testing/executor-contract.ts:120`, `channel-contract.ts:49,64,95,118`,
  `trigger-contract.ts:90,129,221,238`). These are a designed feature of the shared contract suite (an adapter opts
  out of a case it cannot satisfy, with a reason), run and verified still correct today. Not stale, not vacuous.
- No duplicate test of the same behaviour in two places after a move was found: `attention-kit.ts` grep shows one
  definition per helper, reused by many `.test.ts` files, not copy-pasted logic.

No vacuous test found in scope. Action: none.

## 4. Verification scripts and skills that drift from the code

- **`.agents/skills/verify-environments/scripts/check-isolation.sh:29`**: `test -S "$RUN/pivot/bot/state/operator.sock"`
  asserts a Unix socket exists. The host opens no socket since issue 11 (replaced by the PID file
  `bot/state/pivot.pid`, `packages/host/src/migrate.ts`'s `probePidFile`). This assertion will fail on any run against
  current code. `scripts/check-stale-paths.ts`'s S1 rule (`\bbot\/(?:...|operator\.sock|...)\b`) does **not** catch
  this line, because the rule matches the literal `bot/operator.sock` and this path has `bot/state/operator.sock`
  (the `state/` segment breaks the match): verified by running the regex against the line by hand. Issue 12's own
  "Done" note already names this exact drift and defers it ("fixing the sandbox's actual behavior is a functional
  regression from issue 11... not fixed here"). Carried forward here as confirmed, not newly found. Proposed action:
  rewrite the assertion against `bot/state/pivot.pid` (process liveness, not a socket), matching what `migrate.ts`
  actually checks.
- **`.agents/skills/verify-environments/scripts/launch.sh:22`**: the sandbox config literal
  `"operator":{"enabled":true}` is written into a `config.json` the sandbox host then loads. Since issue 12
  `config-schema.ts` makes `operator` an unknown root key (`config-schema.test.ts` asserts rejection), this sandbox
  config is invalid against the schema the real host validates against; whether `check-isolation.sh`'s dependent
  steps still pass is untested here (shell scripts, no e2e, outside this scan's remit). Same drift family as the line
  above, same deferral in issue 12. Proposed action: drop the `operator` key from the generated config (the sandbox
  needs nothing in its place; `server` already defaults to on).
- **`.agents/skills/verify-pivot/SKILL.md`'s ack regex**, confirmed broken by tracing the actual text it must match:
  `ackText` (`packages/core/src/messages.ts:45-46`) renders `On it: ${title} (ticket ${displayId})`, and `displayId`
  is `<slug>-<ticketId>` whenever the title has an ASCII letter or digit (`slug.ts`'s `slugOf`, which is true for
  essentially any English request). The skill's recipe
  (`.agents/skills/verify-pivot/SKILL.md:72`) matches with
  `'^On it: .+ \(ticket [0-9a-f]{16}\)$'`, which requires the parenthesised id to be exactly 16 hex characters with no
  slug prefix: this fails to match any ticket whose title produced a slug, i.e. almost every real run. The same
  recipe's id extraction, `JSON.parse(...).content.match(/ticket ([0-9a-f]+)/)[1]`, also fails on a slugged id: the
  regex needs a hex character immediately after `"ticket "`, and a slug like `make-nightly-idemp-` starts with a
  non-hex letter, so the match itself returns null before `[1]` is ever read. Both bugs are pre-existing drift from
  whenever the slug (`displayId`) was added, not from issues 02-12 specifically, but they sit squarely in the surface
  the owner asked about (verify-pivot's own ack matching) and are confirmed broken today, not merely "known" in the
  abstract. Proposed action: match `\(ticket (?:[a-z0-9-]+-)?([0-9a-f]{16})\)` (slug optional, id always the trailing
  16 hex chars) in both the wait-for regex and the extraction script.
- **`scripts/e2e-affected.json`**: every path and suite name in every rule was checked to exist
  (`packages/core/src/attention.ts`, `compaction.ts`, `watchdogs.ts`; `extensions/watchdog/**`;
  `packages/host/src/server/**`, `storage.ts`, `proxy.ts`, `supervisor.ts`, `supervisor-protocol.ts`, `assemble.ts`;
  suites `attention`, `compaction`, `recovery`, `watchdog`, `user`, `swap`, `webhook` all match real directories
  under `packages/e2e/test/`). No stale rule found; the file has its own test as the brief notes, and it is green.
  Action: none.
- **`scripts/check-deps.ts`**: every rule (B3, B3', B11-B15) walks the filesystem dynamically (`readdir`/`subdirs`)
  rather than hard-coding a path list, so it cannot drift the way a static allowlist can; the one static allowlist it
  does carry (`SQLITE_ALLOWED`, `OPERATOR_LITERAL_ALLOWED`, `WEBHOOK_PREFIX_ALLOWED`, `SUPERVISOR_FILES`) each names a
  file that exists today and matches its own comment. Action: none.
- **`package.json` / `packages/e2e/package.json` scripts**: `npm run test:user`, `test:webhook`, `test:swap` and the
  rest all point at directories that exist (`packages/e2e/test/user/`, `webhook/`, `swap/`); no leftover
  `test:operator` or `test:console` script was found. Action: none.
- **`.agents/skills/verify-pivot/scripts/env.sh`**: reads `extensions.<id>.settings...` by the fixed entry id
  `"discord"` (`entry_get "$LIVE_CONFIG" discord.settings.botId`). This only works because the shipped config names
  its Discord entry `discord` (`config.example.json`); issue 02 made the entry id configurable per deployment, so a
  deployment that renamed its Discord entry would silently break this script with no error (empty `LIVE_BOT`). This
  is the "known" item the brief names; not re-verified beyond confirming the fixed string is still there and the
  live config in fact uses `discord` as its id. No action proposed beyond what the brief already flags it as known.

## 5. Exports used nowhere, from the metrics report

- `packages/extension-api/src/webhook-api.ts:verifySecret` ("nowhere" per metrics): re-exported from
  `@pivot/extension-api`'s `index.ts` (`index.ts:11`) alongside `verifyHmac`. It is the public verification helper
  for a `secret`-based (non-HMAC) webhook sender, part of the SDK surface for extension authors, not a src/test
  caller. Keep, with the reason the metrics report itself gives ("an index re-export for outside callers").
- `packages/host/src/config.ts:loadTimeZone` ("nowhere"): added before structure, originally paired with the now-
  deleted `loadConsoleConfig` (removed in issue 11's commit `adcb0a4`, confirmed by diff) under a shared comment
  ("enough for `status`, whose whole job is to print times"). Issue 11 deleted its sibling but left this one, and
  `status.ts` in fact takes `timeZone` as a parameter from the caller's own full `loadConfig`, never calling
  `loadTimeZone` itself. Genuinely dead now that its paired use case is gone. Proposed action: delete, or wire
  `status.ts`'s CLI entrypoint to call it instead of threading a full config load just for the zone.
- `packages/host/src/server/request.ts:limitField` ("nowhere"): added in the same 06/11 pass as `parseRequest`,
  which validates every HTTP query's `limit` param with its own local closure (`request.ts:225-229`, duplicating
  `limitField`'s bounds check against `query.get`, not `Args`). No current `Request` kind reads `limit` from a JSON
  body, so the body-shaped `limitField` was built for a call site that was never wired in. Proposed action: delete
  `limitField`, or if a future POST route needs a body `limit`, have the query closure delegate to it instead of
  duplicating the check.
- `packages/core/src/builtin-executor.ts:confinedToWorkDir` ("nowhere" per metrics, though it is in fact called once,
  at `builtin-executor.ts:109`, inside its own file): added in issue 07 (executor contract pass). The metrics
  report's "own file only" bucket already covers this shape for the ten other 06/07/11-era helpers
  (`builtinFileTools`, `liveElsewhere`, `executorsCard`, `admit.ts:proxied`, and six `request.ts` field readers
  `argsOf`/`conversationOfString`/`levelField`/`modelField`/`optionalTextField`/`textField`); each is called from
  elsewhere in its own module and only needs `export` dropped, not deletion. None of the ten is dead code; all are
  reachable, live paths. Not a test/fixture orphan; flagged here only because the brief asked about the metrics
  report's full list. Action: a style pass (drop `export`), not part of this cleanup's scope.

## Not found

No orphaned fixture directory, no duplicate test file left behind by a move, and no `AREAS`-table gap beyond the one
the baseline report already names (`packages/agent-kit`, `extensions/tool-bash` missing from `verify-codebase`'s
`AREAS`, unrelated to structure 02-12; both packages' tests run fine under `npm run test:unit`'s glob, they are just
absent from the metrics script's own area list).
