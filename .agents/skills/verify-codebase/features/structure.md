# Structure

How the source modules depend on each other and which exported functions carry the calls, so an optimization can find the hubs, the cycles and the exports nothing uses.

## Sub-features

- `structure-graph` module count, import edges, cross-package edge counts.
- `structure-cycles` runtime import cycles (value imports) and type-only cycles, each listed by module.
- `structure-hubs` the ten most imported modules (fan-in) and the ten that import the most (fan-out).
- `structure-calls` the ten most called exported functions, by call sites in other src files.
- `structure-lonely` exports no other src file calls, split into test helpers, test seams, own-file-only (could drop `export`) and used nowhere.

## How to get to it (user POV)

- Ask which modules are the hubs, whether there are import cycles, or what calls a function.
- Ask which exports are unused before a cleanup.

## Driving it with metrics.ts

Preconditions:

- Doctor exits 0. Load does not matter for structure.

- **Measure.** Run `node .agents/skills/verify-codebase/scripts/metrics.ts --tests none`. `metrics.md` has a `## Structure` section: the counts line, then each cycle, the cross-package edges, the hubs, the most called functions and the lonely exports.
- **Check a cycle.** For each `runtime cycle: a <-> b`, open both files and find the value import each makes of the other. A type-only cycle needs no action: at least one of its edges is `import type`, `export type` or an import whose every specifier is `type X`, so it is gone at runtime.
- **Check a lonely export.** For each `own file only` or `nowhere` entry, run `grep -rn "<name>" packages extensions` to confirm before removing anything; the counts are textual.
- **Proof.** `metrics.json` `structure` holds every list.

## Gotchas

- Imports and calls are read from text, not resolved by the type checker. A function passed as a value, called through an object, or renamed on import is missed; two functions with the same name share a count.
- `@pivot/<pkg>` counts as an edge to that package's `src/index.ts`, so an index file collects fan-in for everything it re-exports.
- An export used only through an index re-export by code outside this repository shows as `nowhere`: check the package's public surface before deleting it. A function defined in a package's `src/index.ts` itself is never listed.
- Only `export function f` and `export const f = (` count as exported functions; `export const f = defineX({ ... })` is not one.
