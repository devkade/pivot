# CI runs what a change can break: tests split by boundary, and the leftovers of the structure work removed

Status: ready-for-agent

The owner asked on 2026-11-12, after a day of waiting on checks, for two things: split the tests into small units along
the boundaries the structure work drew (each extension, the core, the host, the contract between an extension and the
core), so a change runs only the checks it can break; and remove the tests, scripts and exports the structure work left
orphaned. This file is the plan. Nothing here is built yet.

Scaffolding was added to the plan the same day: a new package should start with its tests in these layers, and an
extension should not be able to leave its attach point untested (issue 08).

Evidence, read-only: the baseline report `~/.pivot-dev/verify-codebase/2026-11-12T14-17-50-df3974a/metrics.md`, the
per-file layer map `evidence-layers.md` and the orphan scan `evidence-orphans.md` (both in this directory, written by
two read-only explorers at `df3974a`).

## What a change costs today

| Branch | Time | Runs on |
|---|---|---|
| typecheck, check:deps, check:stale-paths | 0.8 s | every commit (hook), every PR |
| unit, all of it | ~15 s (core 13 s, host 3.2 s, the rest 1.2 s) | every commit (hook), every PR |
| e2e at one repeat | 35.8 s (179 s at the default repeats) | `check:dev`, every PR (4 shards), `deploy.sh` |

Three facts decide the shape of the plan:

1. **Unit tests have no selector.** `test:unit` is one hand-written glob (`package.json:14`, the same list in
   `.github/workflows/check.yml:41`) that names packages by hand; a new package's tests run only if someone edits both
   lists. A change to one file in `extensions/messenger` runs all 137 unit files.
2. **The e2e selector falls back to ALL for almost all source.** `scripts/e2e-affected.json` names 3 of 52 core source
   files and 6 of 44 host files; every other path, every `extension-api` path and every extension path returns ALL.
3. **The e2e suites are coupled to the real Discord messenger.** Nearly every suite boots
   `@pivot/extension-messenger` as its channel (`packages/e2e/test/recovery/child.ts`, `watchdog/child.ts`,
   `discord-fake.ts`). So even a correct selector must run all of e2e when the messenger changes: the boundary exists
   in the code (the trigger and channel contracts, issue 04) but not in the tests.

What will not shrink, and why: a change to `extension-api` (the root of the dependency graph, 56 fan-in at its index)
or to a hub of the core (`runtime.ts`) reaches nearly everything; there a correct selector runs nearly everything, and
its value is that the breadth is explained by the graph, not that it is faster.

## The layers

Every test belongs to one layer of one package. The layer says what may break it.

| Layer | What it checks | Lives in | Runs when |
|---|---|---|---|
| unit | one package alone | `<package>/test/` | that package changes, or a package it depends on |
| contract | an extension against the attach point it fills (`run*Contract` from `@pivot/extension-api/testing`) | the extension's own `test/contract.test.ts` | the extension changes, or `extension-api` changes |
| recovery | the Ticket period under crashes (core's slowest tests) | `packages/core/test/recovery/` | a file in `verify-ticket-periods`' list changes (`ticket-task.ts`, `report.ts`, `deliver.ts`, `stop.ts`, `recovery.ts`, `assignment.ts`, `ticket-lookup.ts`, `runtime.ts`), or `extension-api` |
| e2e | real processes and SQLite, through the host | `packages/e2e/test/<suite>/` | the selector's graph reaches the suite; all of it before a deploy |

The selector reads the workspace graph (`package.json` `dependencies` between `@pivot/*` packages), never a hand list.

## Decided

- The pre-commit hook and `check:dev` run the selection against the changes; the full run stays in two places: CI on
  a push to the deployed branch and nightly (`soak.yml`), and `deploy.sh`'s `npm run check`. A selection never replaces
  the full run before a deploy.
- A selector that cannot place a path selects everything, and says which path did it. Over-selecting is a cost;
  under-selecting is a missed failure, so the selector has its own tests that inject a failure into each layer of each
  package and check the selection picks it.

## Issues

| # | Title | Blocked by |
|---|---|---|
| 01 | Tests are found from the workspaces, and each package runs its own | 08 |
| 02 | One selector picks the unit and contract tests a change reaches | 01 |
| 03 | e2e suites run on the fake channel; the messenger has its own suite | |
| 04 | The core's crash-recovery tests are their own layer | 02 |
| 05 | The hook, `check:dev` and CI run the selection; the full run moves to push, nightly and deploy | 02 |
| 06 | Remove what the structure work left behind | |
| 07 | Measure before and after, and prove the selector misses nothing | 03, 04, 05 |
| 08 | A new package is scaffolded with its tests in the right layers, and an extension cannot skip its contract | |

## Open

- Whether a leaf of the core (`slug.ts`) may skip e2e. The import graph cannot say whether a suite asserts on what the
  file renders (display ids); this needs a rule per file or the owner's call. Until then a core source path selects all
  e2e.
- Whether CI on a pull request runs the selection or everything. This repository deploys from the `structure` branch by
  hand and has no pull-request flow in use; the default here is the selection on PRs and everything on push.
