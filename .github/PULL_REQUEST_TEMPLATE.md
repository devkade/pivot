<!-- Closes #N for the issue this lands, or Part of #N. When the base is not the default branch (`dev`), GitHub does not close the issue on merge: say so, and "Stacked on #N" when it builds on another change. -->
Closes #

## Why

<!-- The problem and who sees it, in a short paragraph. -->

## Change

<!-- What changed, by behaviour or by file. Say what you left alone when a reader would expect it changed. -->

## Tests

<!-- Name the test or run behind each claim and whether it fails on the base. A test that passes on the base proves nothing. Paste the result of `npm run check:changed -- --base origin/dev`. -->

## Not run

<!-- What you did not run and why, for example e2e, or live `verify-pivot` (release only). Write "nothing" if it is nothing. -->

## Checklist

- [ ] `npm run check:changed -- --base origin/dev` passes: the whole branch's tests (the pre-push hook tests only what each push adds).
- [ ] A change a person can see has a `CHANGELOG.md` line under Unreleased.
- [ ] Wording a model reads (`prompts/*.md`) is edited together with its hash pin, and the PR says what was measured.
- [ ] No machine-specific paths, hosts, accounts or bot and channel IDs in the diff, the commits or this text (`npm run check:internal-config`).
- [ ] Docs are in English and use the terms of `GLOSSARY.md`.
