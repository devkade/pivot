# Coding standard

The rules a check holds are not here: `pnpm run check:static` runs them (typecheck, `biome.jsonc`, `scripts/check-deps.ts`, `scripts/check-tests.ts`, `scripts/check-conventions.ts`), and each failure says what to do. What follows is what review holds. The code is hand-formatted: match the surrounding style.

## Types and boundaries

- A cast only where TypeScript cannot express a decided invariant, with a short comment saying why.
- Tagged unions for every state and result, with one discriminant field name per package.
- Read an external API's types from `node_modules`; do not guess them. Fix a type error from an outdated dependency by upgrading it.
- Validate only at a decided trust boundary (wire input, schema-checked arguments, file and environment input). No runtime check of a value whose type is already guaranteed, no defensive code against your own modules, no fallback for an impossible state: fix the type model instead.
- A lint rule is turned off only in `biome.jsonc`, with its reason; its baseline lists only shrink.

## Files and functions

- One concept per file, named after it in kebab-case. No one-helper files and no grab-bag files. Split by concept, never by size.
- Order: imports, exported types, the public entry point, then its helpers in the order they are used. A constant sits right above its first user.
- Export only what another layer or app needs.
- A function has one job; one `switch` over a tagged union is fine. No boolean flag parameter that switches behaviour.
- Argument order: required arguments, then `context`, then optional arguments.
- Inline a one-line helper with a single call site. Never write the same lines twice.
- Comments explain a non-obvious why (cost, race, decided rule), never what the next line does.
- Names come from `GLOSSARY.md`, with no invented synonyms. Errors are typed, with decided codes and reasons.

## Scope of a change

- No unrequested options, dev modes or test modes, and no backward compatibility unless someone asked for it.
- Ask before removing code or behaviour that looks intentional.
- Never hand-edit a generated file: change its source and regenerate.
- Read a file in full before editing it.

## Cost and memory

- No hot-path work nobody asked for: walks, copies, compilations, per-call allocations.
- A cache is a `WeakMap` keyed by its owner, with a test that the entry is collected. No module-level strong cache.

## Tests

- One test file per source file and one `describe` per mechanism.
- Default runs are hermetic: an empty environment, a temporary `HOME`, `TZ=UTC`, `LANG=C`, no credentials. A test that needs a real external service is skipped unless its credential is present.
- Test behaviour through a scripted fake of the external edge (a fake provider, a local server on port 0) and the real code behind it. Mock only callback and UI seams.
- Prefer suites that must also fail where expected, as `verification/ticket-periods/run.sh` does for its `fail:<Invariant>` checks.

## Dependencies

- Registry packages are pinned exactly; an internal `@pivot/*` dependency is `"workspace:*"`. A new install script is an explicit `allowBuilds` line in `pnpm-workspace.yaml`, reviewed with the dependency.
- Read the changelog before upgrading a dependency on a critical path.

## Git

- Stage explicit paths. Never `git add -A`, `git add .`, `git stash`, `git reset --hard`, `git checkout .`, `git clean -fd`, `--no-verify` or a force push.
- A pull request that lands an issue's work says `Closes #n`.
