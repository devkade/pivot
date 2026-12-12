<!-- Closes #N for the issue this lands, or Part of #N. When the base is not the default branch (`dev`), GitHub does not close the issue on merge: say so, and "Stacked on #N" when it builds on another change. -->
Closes #

## Why

<!-- The problem and who sees it, in a short paragraph. -->

## Behaviour

<!-- Required. What the change makes true, one Given / When / Then scenario per behaviour, in a fenced `gherkin` block, including the failure or restart path when the change has one. A scenario a test pins names that test in the Test plan. A change with no behaviour change (docs, rename, move) says "no behaviour change". -->

## Design

<!-- Required. The smallest Mermaid diagram (`flowchart` for modules and their dependencies, `sequenceDiagram` for a call or data flow across them) of the modules or packages the change touches and how they relate. Mark what is new, changed or removed (a `classDef`, or `new:`, `changed:`, `removed:` in the node text). Then one or two lines on cohesion and coupling: what now depends on what, and what got decoupled or newly coupled. A docs-only change may use a short file tree or the before/after rule text instead of a diagram. -->

## Change

<!-- What changed, by behaviour or by file. Say what you left alone when a reader would expect it changed. -->

## Test plan

<!-- The commands a reviewer runs as written, and the result each one should give. Name the test behind each claim and whether it fails on the base: a test that passes on the base proves nothing. Paste the result of `pnpm run check:changed --base origin/dev`. -->

## Screenshots

<!-- Required when the diff touches `packages/console/**`: the page before and after, at the widths the change reaches. Write "not a page change" otherwise. -->

## Not run

<!-- What you did not run and why, for example e2e, or live `verify-pivot` (release only). Write "nothing" if it is nothing. -->

## Checklist

- [ ] GitHub CI is green on this head: `unit` (the reached unit tests, two shards), `e2e` (the reached suites, four shards) and `changelog`. A head that touches only `docs/**`, `**/*.md` or `.github/ISSUE_TEMPLATE/**` runs `docs` (the doc guards) and no `unit` or `e2e` job; say which local run stands behind the rest of the claim.
- [ ] A change a person can see has a `CHANGELOG.md` line under Unreleased.
- [ ] Wording a model reads (`prompts/*.md`) is edited together with its hash pin, and the PR says what was measured.
- [ ] No machine-specific paths, hosts, accounts or bot and channel IDs in the diff, the commits or this text (`pnpm run check:internal-config`).
- [ ] Docs are in English and use the terms of `GLOSSARY.md`.
