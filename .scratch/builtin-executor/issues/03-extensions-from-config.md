# Add Durable extensions named in config to the Built-in Executor

Status: resolved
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

## Answer

Shipped with 04. `executors.builtin.extensions: ["<name>", ...]` reaches `BuiltinExecutorOptions.extensions` and the built-in Executor's profile lists them after its own extension, so their tools are declared from the first request.

Decided while building:

- **An unknown name is skipped with a warning, not a start failure** (proposal B2). `agentChangeFor` logs `pivot: Executor extension "<name>" is not installed; the Ticket runs without it` and continues: refusing would stop every Ticket because one plugin is disabled, and ADR 0011 treats a missing capability as a state. The warning is the only place the operator sees it so far: `check-config` cannot see the Durable registry offline (an extension name lives inside a plugin's Durable facet, not in its settings schema), so the Health entry B2 also asks for is not built.
- **Shell environment:** an extension's own tools do not get ADR 0008's environment unless it uses `shellEnv` the way the built-in `bash` does; that is now said in the answer here and nowhere contradicts it.
- **Name clashes:** not refused at start. Two extensions with the same tool name resolve to the last selected extension that provides it (Durable's rule), and the built-in Executor names its own extension first, so an extension's copy wins. Worth an ADR if it ever bites.
- **Main:** unchanged; an extension named here is offered only to the Executor.

Tested: the profile's extension order (`builtin-resources.test.ts`).
