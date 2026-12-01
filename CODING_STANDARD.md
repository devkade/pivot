# Coding standard

TypeScript conventions taken from the pi monorepo (github.com/earendil-works/pi, `AGENTS.md` and its `npm run check`), with every pi-specific rule removed. **[check]** marks a rule this repository's `npm run check` fails on today; the rest hold through review.

## Format and lint

- One linter for the whole repository: Biome, pinned, configured in `biome.jsonc`. `npm run lint` fails on errors and warnings (infos are shown and do not fail), and the pre-commit hook and CI run it. **[check]**
- No formatter: the code is hand-formatted, and a whole-tree reformat would rewrite most files and collide with every open branch. Match the surrounding style.
- A rule is turned off only in `biome.jsonc`, with its reason. The baseline lists there (files whose sites predate the gate) only shrink.
- A lint suppression comment states its reason.

## Types

- `strict` mode. **[check]**
- Erasable syntax only (`erasableSyntaxOnly`): no `enum`, `namespace`, `import =`, `export =` or parameter properties. Declare fields and assign them in the constructor. **[check]**
- No `any` unless nothing else can express the type. No `@ts-ignore` or `@ts-expect-error`. **[check]** for an explicit `any` and `@ts-ignore` (Biome's `noExplicitAny`, `noTsIgnore`; the files whose `any` predates the gate are listed in `biome.jsonc`).
- A cast only where TypeScript cannot express a decided invariant, with a short comment saying why.
- Tagged unions for every state and result, with one discriminant field name per package.
- Read an external API's types from `node_modules`; do not guess them.
- Fix a type error from an outdated dependency by upgrading it, never by removing or downgrading code.

## Trust boundaries

- Validate only at a decided trust boundary: wire input, schema-checked arguments and params, file and environment input.
- No runtime check of a value whose type is already guaranteed (`typeof`, `instanceof`, `Array.isArray`, shape guards on typed parameters or typed results). Every runtime check that remains names the boundary it serves.
- No defensive code against your own modules or callers, and no fallback for a state that should be impossible: fix the type model instead.

## Imports and modules

- Relative imports carry the `.ts` extension. **[check]** for a missing extension (TypeScript's `nodenext` resolution).
- Top-level imports only: no `await import()` and no `import("pkg").Type`. Lazy loading of a heavy or optional module goes through one dedicated loader file (`x.lazy.ts`), not inline.
- Every package a module imports is declared in its own package's dependencies.
- Export only what another layer or app needs.
- A name a canonical module exports (the extension API, the core API, the host's config and layout) is imported from it, never declared again elsewhere. **[check]** B17 in `npm run check:deps`; a copy another boundary rule forces is listed in `CANONICAL_COPIES` with its reason.

## Files and functions

- One concept per file, named after it in kebab-case. No one-helper files and no grab-bag files. Split by concept, never by size.
- The first line of a file is a comment saying what it is for. Order: imports, exported types, the public entry point, then its helpers in the order they are used. A constant sits right above its first user.
- Every export has a one-line doc comment saying what it does or guarantees.
- A function has one job. Going past about 40 lines needs a reason; one `switch` over a tagged union is fine. **[check]** `npm run check:size` fails a new function past 40 lines or a new file past 400, and a listed one that grows past its number in `scripts/check-size.baseline.json`. The reason to exceed is a hand edit to that number, stated in the commit; `--update` only lowers numbers. A listed function's key is its name path, and an inline callback's is the call it is passed to (`deliver.startSpan()`), so renaming one moves its number to the new key by hand in the same commit.
- No boolean flag parameter that switches behaviour: write two functions or pass a tagged value.
- Argument order: required arguments, then `context`, then optional arguments.
- Inline a one-line helper with a single call site. Never write the same lines twice.
- Comments explain a non-obvious why (cost, race, decided rule), never what the next line does.
- Names come from the design's vocabulary, with no invented synonyms.
- Errors are typed, with decided codes and reasons.

## Scope of a change

- No unrequested options, dev modes or test modes.
- No backward compatibility unless someone asked for it.
- Ask before removing code or behaviour that looks intentional.
- Never hand-edit a generated file: change its source and regenerate.
- Read a file in full before editing it or making a wide change. Search snippets are not enough.

## Cost and memory

- No hot-path work nobody asked for: walks, copies, compilations, per-call allocations.
- A cache is a `WeakMap` keyed by its owner, with a test that the entry is collected. No module-level strong cache.

## Tests

- Tests live in `test/` beside `src/`, one test file per source file and one `describe` per mechanism.
- Default runs are hermetic: an empty environment, a temporary `HOME`, `TZ=UTC`, `LANG=C`, no credentials. A test that needs a real external service is skipped unless its credential is present (`describe.skipIf(!process.env.X_KEY)`).
- Test behaviour through a scripted fake of the external edge (a fake provider, a local server on port 0) and the real code behind it. Mock only callback and UI seams.
- A test asserts on something the code under test produced, and hands every fake it builds to that code. **[check]** `npm run check:tests` fails an assertion that compares only constants (`constant-assert`) and a fake no code under test receives (`unwired-fake`); the hits that predate it are counted in `scripts/check-tests.baseline.json`, and those counts only fall.
- A regression test carries its issue number in a comment and in its file name (`1234-short-topic.test.ts`).
- When you add or change a test, run it until it passes.
- Prefer conformance suites that must also fail where expected: a check listed as an expected failure that starts passing fails the run, as `verification/ticket-periods/run.sh` does for its `fail:<Invariant>` checks (it prints `WRONG` and exits 1).

## Dependencies

- Exact pinned versions only, internal workspace packages included.
- Install with lifecycle scripts off: `npm ci --ignore-scripts`, as CI, `scripts/deploy.sh` and the worktree setup in `.ultimate/settings.json` do. A new dependency that needs its install script is reviewed, and the exception is written where the install runs. None needs one today: the native packages under `agent-messenger` (`classic-level`, `koffi`) load the prebuilt binaries they ship.
- Dependency and lockfile changes are reviewed as code. Read the changelog before upgrading a dependency that sits on a critical path.

## Git

- Stage explicit paths of files you changed. Never `git add -A`, `git add .`, `git stash`, `git reset --hard`, `git checkout .`, `git clean -fd`, `--no-verify` or a force push.
- Commit messages follow `type(scope): message`. Issues are GitHub issues ([docs/agents/issue-tracker.md](docs/agents/issue-tracker.md)): a PR that lands an issue's work says `Closes #n`.
- Apply the [operating-details rule](AGENTS.md) to commit messages, PR titles and bodies, and attached evidence. Describe categories and verification results, not the values removed.
- No emojis in code, commits, issues or PR comments.
