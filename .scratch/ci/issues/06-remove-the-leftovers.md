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
