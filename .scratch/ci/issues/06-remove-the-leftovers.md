# Remove what the structure work left behind

Status: ready-for-agent
Type: task

## What

From `evidence-orphans.md`, each with its evidence there:

- `.agents/skills/verify-environments/scripts/check-isolation.sh:29` asserts `bot/state/operator.sock`; the host opens
  no socket since issue 11. Check `bot/state/pivot.pid` instead. `launch.sh:22` writes an `"operator"` key the schema
  now refuses; drop it.
- `.agents/skills/verify-pivot`: the ack regex and the id extraction in `SKILL.md:72` miss slugged ids
  (`(ticket make-hello-<16 hex>)`); match `\(ticket (?:[a-z0-9-]+-)?([0-9a-f]{16})\)`. `scripts/env.sh` reads the live
  config's Discord entry by the fixed id `discord` and the old `plugins` key failure seen on 2026-11-12; read the
  entry whose package is the messenger.
- `.agents/skills/verify-codebase/scripts/metrics.ts`: its AREAS table misses `packages/agent-kit` and
  `extensions/tool-bash`; derive the areas from the workspaces (as issue 01 does for tests).
- Dead exports: `packages/host/src/config.ts:loadTimeZone` (its pair `loadConsoleConfig` went with issue 11) and
  `packages/host/src/server/request.ts:limitField` (never wired; the query closure duplicates it). Delete.
- `scripts/check-stale-paths.ts`'s S1 rule matches `bot/operator.sock` but not `bot/state/operator.sock`; widen it so the
  verify-environments line above would have been caught.
- Kept on purpose, not to delete: the tests that assert `retry_ticket`, the `operator` key and the socket are gone (they
  guard the deletions); `verifySecret` (public SDK helper); `progress-demo.ts` (a runnable demo, by its header); the
  in-process Watchdog's tests until structure 14.

## Done when

`verify-environments` runs green against the current code (the owner runs it: it uses launchd, or say why not);
`verify-pivot`'s documented recipe extracts the ticket id from a real slugged ack (a test of the regex on a saved ack);
`metrics.ts` lists agent-kit and tool-bash; the two exports are gone; `check:stale-paths` fails on a fixture with
`bot/state/operator.sock`.

## Done

- `check-isolation.sh` asserts `bot/state/pivot.pid` instead of `operator.sock`; `launch.sh` drops the `operator` key.
  Added `.agents/skills/verify-environments/scripts/config.test.ts`: writes launch.sh's exact config literal and runs
  it through the real `loadPivotConfig`, so a future schema change breaks this test, not a live run. Did not run
  `check-isolation.sh`/`launch.sh` themselves (they use launchd-adjacent long-running processes and are out of this
  agent's remit per the brief); the owner should run `verify-environments` end to end before relying on this.
- `verify-pivot/SKILL.md`'s ack regex and id extraction now accept a slugged id
  (`\(ticket (?:[a-z0-9-]+-)?([0-9a-f]{16})\)`). Added `.agents/skills/verify-pivot/scripts/ack.test.ts`: both
  patterns against a slugged ack and a bare-id ack, and a rejection case. `scripts/env.sh` now finds the live and
  dev config's messenger entry by its package (`@pivot/extension-messenger`) via a new `messenger_entry_id` helper,
  not the fixed id `discord`, and fails loudly (non-zero exit, a message naming the config path) when no entry runs it.
- `verify-codebase/scripts/metrics.ts`'s `AREAS` table is now derived from `readdirSync("packages"/"extensions")`
  plus each package's own `src`/`prompts`/`test` directories, not a hand-kept list; `agent-kit` and `tool-bash` both
  appear. Area table from `node metrics.ts --tests none`:

  | Area | Files | Lines |
  |---|---|---|
  | agent-kit src | 1 | 41 |
  | core src | 52 | 6258 |
  | core prompts (model-facing prose) | 15 | 78 |
  | core test | 91 | 13962 |
  | extension-api src | 33 | 2482 |
  | extension-api test | 7 | 539 |
  | host src | 44 | 4771 |
  | host test | 30 | 4060 |
  | messenger src | 8 | 911 |
  | messenger test | 13 | 1297 |
  | tool-bash src | 2 | 44 |
  | tool-bash test | 1 | 74 |
  | watchdog src | 9 | 557 |
  | watchdog prompts (model-facing prose) | 1 | 1 |
  | watchdog test | 8 | 619 |
  | e2e test | 58 | 6595 |
  | e2e eval | 23 | 2908 |
  | repo scripts | 11 | 1355 |
  | formal models (TLA+) | 1 | 361 |
  | project skills | 42 | 1777 |
  | docs | 9 | 531 |

- Deleted `packages/host/src/config.ts:loadTimeZone` and `packages/host/src/server/request.ts:limitField`; grepped
  the whole tree first, no caller of either outside their own definition.
- `scripts/check-stale-paths.ts`'s S1 rule now also matches `operator.sock` under an arbitrary path depth (e.g.
  `bot/state/operator.sock`), not only the flat `bot/operator.sock`; the other three S1 names are unchanged (they are
  the flat pre-split paths, still valid under `bot/state/` today). Added a fixture test in
  `scripts/check-stale-paths.test.ts`; confirmed it fails against the pre-fix regex and passes against the fix.
- Kept untouched, as the brief says: the tests asserting `retry_ticket`, `operator` and the socket are gone;
  `verifySecret`; `progress-demo.ts`; the in-process Watchdog's tests.
