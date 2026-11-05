# The core is defined by the SDK, and it needs no plugin to run

The plugin SDK is the core's contract in both directions. It declares the **core API**, meaning what anyone may ask of the core: commands, reads and subscriptions. It also declares the **capabilities** the core may call out to: carrying text to a thread, opening a thread, running an Assignment. The core implements the core API and uses capabilities only through those SDK types. Nothing reaches the core another way. Plugins, the Main Session's tools and host features such as an operator server all call the same core API, each through a handle scoped to what it may do.

The core depends on no plugin. It branches on whether a capability is present, never on a plugin's name or kind. When a capability is missing, the effect is a visible state, never a crash or a wrong state. For example, with no capability to carry text to a thread, the answer stays in the Main conversation and no Receipt is made.

The core stays sound whoever calls it. The invariants are Trigger dedup, exactly-once sending through Receipts, seal, and one run per Ticket. They hold inside the core for every caller. Input is validated once at the boundary, the core API carries a version, every capability has a contract test suite, and every command is covered by a SIGKILL test.

This extends [ADR 0006](0006-plugins-are-chord-facets-behind-a-plugin-sdk.md): plugins remain Chord facets behind the SDK, but the SDK now also defines the core's side of the boundary.

## Considered Options

- **Keep the SDK as plugin-side contracts only** (the 1st milestone as shipped): plugins get `receive`, cursors and `report`. The Watchdog gets a reader that the host builds, and the Main tools reach core internals directly. Each new caller needs its own path, and the core's promise to the outside is spread over three places.
- **Let host features use core internals directly** (an operator server calling `receive` and reading documents itself): this is the fastest way to build a server, but a second caller would then sit outside the contract, and its writes would be checked only by convention.
- **Model each caller as a plugin kind** (a console messenger plugin): it fits the old contract, but it forces a messenger shape on things that are not messengers, and it keeps the core's assumption that a person is always reached through a messenger.

## Consequences

- The fixed plugin kinds (`messenger`, `executor`, `watchdog`) become bundles of capabilities. A new role needs no core change if it only uses existing capabilities and the core API.
- The core's current assumptions that a messenger is present are defects under this decision: the Main prompt's "reply only", the outbox's `NoMessenger` failure, the unconditional "On it" Receipt and thread opening, and the host refusing to start without a messenger.
- The core has a built-in Execution capability, the default Executor: a durable conversation owned by the Ticket's task, carrying the coding tools, instructions, working directory and the filtered shell environment of ADR 0008. The host passes the paths in, and nothing is hardcoded. Pivot therefore runs Tickets with no plugin at all.
- Executors are chosen per Ticket. config.json may list several Executor entries, each with a description, and one may replace the built-in as the default. Main picks one through `create_ticket` (or `retry`), following the person when they name one, and otherwise using the default. The choice is stored durably on the Assignment, so Recovery, `deliver` and `stop` reach the same Executor after a restart.
- An Executor either gives an agent profile, in which case the core runs it as a durable conversation, or gives none and runs the work itself, as an external agent such as Claude Code or Codex would. An external Executor owns its own progress events and its reattach-or-fail after a restart; the Execution contract suite tests both kinds.
- The `executor-durable` plugin is removed once the built-in Executor passes its tests.
- The Watchdog's reader becomes a core API read view, and the host stops building it.
- A boundary check enforces that the core imports only the SDK and host packages, and that the host imports only the core's public entry.
- An operator server is an adapter from a socket to the core API, not a special path.
