# Plugins are Chord facets in separate packages behind a plugin SDK

Pivot plugins (messenger, Executor, Watchdog) follow Pi's model: declarative units installed in a registry, selected by name, with only names stored in state. They are loaded as Chord facets so plugin code can be hot-reloaded without restarting Pivot, while the core changes only through git pull and restart. Plugins live in separate packages in the same repository and import only `packages/plugin-sdk`, so they can later move to their own repositories without changing the core.

## Considered Options

- **Plugins in a separate repository from the start**: enforces the seam, but every interface change during the 1st milestone (the period of most churn) would span two repositories.
- **Plugins as plain modules inside the core**: no seam enforcement and no hot reload.

## Consequences

- This is Pivot's direct use of Chord v2 (`@earendil-works/chord/next`: host, facet, registry tokens). `durableRegistry` does not exist in pi-durable 1.5.0, so Durable extensions are collected by a Pivot-written `compose` and read through `registryReader`; root-API registry views must not be passed to it (S0 E6). Other Chord use is indirect through Durable.
- Host packages (pi-durable, chord, pi-ai, pi-telemetry) are peer dependencies of plugins; a dependency check forbids plugins from importing the core.
- Plugin registration is built on Chord from slice S1a, and hot reload is verified in S1b.
- Only Pivot plugins are in scope; pi-coding-agent extensions are not loaded.
- [ADR 0011](0011-the-core-needs-no-plugin-and-meets-callers-through-one-core-api.md) adds that the core needs no plugin at all: plugins add capabilities, and the core has its own built-in Executor.
