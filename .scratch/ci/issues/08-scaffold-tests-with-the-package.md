# A new package is scaffolded with its tests in the right layers, and an extension cannot skip its contract

Status: ready-for-agent
Type: task

## What

The owner moved this first (2026-11-12): the scaffold's template is the one definition of a package's test layout
(`test` script, `test/`, `test/contract.test.ts`), and issue 01 then brings the existing packages to it.


The owner asked (2026-11-12) that test scaffolding be part of this plan, so a new package starts with its tests in the
layers of the spec instead of whatever the author copies. Structure 08 and 13 already promised "a scaffold command
writes the rest" for tools; none exists (`grep -ri scaffold` finds only those two notes).

1. **Every attach point has a contract suite.** `@pivot/extension-api/testing` has `run{Trigger,Channel,Executor}Contract`;
   there is none for `webhook` or `agent`, so `extensions/tool-bash` has no contract test at all. Add
   `runWebhookContract` (a route mounted under its entry, a public route never answers 2xx without a `VerifiedSender`, the
   body and header bounds) and `runAgentContract` (a tool's name matches its package, `scope` is main or executor, the
   Durable extension loads, a duplicate name is refused), each with a fake that passes and a broken adapter that fails, as
   the existing suites do.
2. **A scaffold command.** `npm run new -- extension <name> --provides trigger,channel` and `npm run new -- tool <name>`
   (and `sidecar <name>` once the Watchdog spec lands) write: `package.json` with its `test` script and workspace
   dependencies, `src/index.ts` with the definition (`create` returning exactly the provided attach points, the settings
   schema, `check`), `test/<name>.test.ts` (unit, one passing example against the package's own code), and
   `test/contract.test.ts` calling `run<Point>Contract` once per provided attach point. A tool uses `defineTool` from
   `@pivot/agent-kit`. The command refuses an existing name and a name outside the entry-id charset, prints the next
   steps (the settings entry, `check-config`), and changes nothing else.
3. **An extension cannot skip its contract.** A test in `extension-api` loads every workspace extension's definition,
   calls `create` with the fake host services, and fails, naming the package and the attach point, when the package's
   `test/contract.test.ts` does not run that point's contract suite. Encoded as a test, not a sentence (AGENTS.md).
4. **An e2e suite has a template too.** `npm run new -- e2e <suite>` writes the suite directory (a child and a test on the
   shared harness), its `test:<suite>` script, and the `scripts/e2e-affected.json` rule it needs; the selector's own
   test already fails on a rule naming a suite that does not exist, and now also on a suite no rule names.

## Done when

`npm run new -- extension demo --provides trigger,channel` in a scratch copy produces a package whose `npm run test -w`
passes and whose contract test fails when the generated `send` is broken (checked once); the same for `tool demo`;
`extensions/tool-bash` gains its agent contract test; the coverage test of item 3 fails on a fixture extension with no
contract test and passes on the tree; the scaffold has tests of its own (generated tree matches a snapshot, refusals).
