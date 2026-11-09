# Add Durable extensions named in config to the Built-in Executor

Status: needs-triage
Type: task
Blocked by: 04 (config block), unless done together

## What

`executors.builtin.extensions: ["<name>", ...]` adds those Durable extensions to the Built-in Executor's profile, after its own. Plugins contribute them with `definePivotPluginFacet(plugin, { durable })`.

## Decide while building

- A name not in the registry: skip with a warning and a Health entry (proposal B2), or refuse to start.
- Whether an extension's own shell tools get the ADR 0008 environment (they do not, unless the extension uses the host's environment helper; say so in the plugin SDK docs).
- Name clashes between extension tools and the built-in ones: refuse at start.
- Whether the same extension may also be offered to Main (no, for now).

## Acceptance

A test plugin contributes a tool; with its name in config the Executor's first request declares it and a call reaches it; without it, the declarations are unchanged. An unknown name follows the chosen rule.
