# The core needs no plugin, and every caller meets it through one core API

The core depends on no plugin. It branches on whether a capability is present, never on a plugin's name or kind. When a capability is missing, the effect is a visible state, never a crash or a wrong state. For example, with no capability to carry text to a thread, the answer stays in the Main conversation and no Receipt is made.

Every caller outside the core meets it through one core API: the commands, reads and subscriptions declared in `packages/core/src/api.ts`. Main's tools, the host and host features such as an operator server all use it. Plugins keep reaching the core only through the plugin SDK's contracts ([ADR 0006](0006-plugins-are-chord-facets-behind-a-plugin-sdk.md)). Nothing outside the core writes to the Harness or its documents directly.

The core stays sound whoever calls it. The invariants are Trigger dedup, exactly-once sending through Receipts, seal, and one run per Ticket. They hold inside the core for every caller. Input is validated once at the boundary, every capability has a contract test suite, and every command is covered by a SIGKILL test.

## Considered Options

- **Make the plugin SDK the core's full contract**, moving the core API types into plugin-sdk: no caller outside the host exists yet, so the move would only fix the shape early.
- **Make the core a public library** (`createPivot(...)`, with the host as one app built on it): this is consistent with the principle, but it means designing a public entry point and rebuilding the host on it with no second user to justify it. It stays possible later: the core API is already in one place.
- **Model each new caller as a plugin kind** (a console messenger plugin): it forces a messenger shape on things that are not messengers and keeps the assumption that a person is always reached through a messenger.

## Consequences

- The core's assumptions that a messenger is present are defects under this decision:
  - the Main instruction "reply only";
  - the outbox leaving a Receipt pending when its thread has no messenger;
  - the unconditional "On it" Receipt;
  - the host refusing to start without a messenger.
- The core has a built-in Execution capability, the default Executor. It runs as a durable conversation owned by the Ticket's task, and carries the coding tools, the instructions, the working directory and the filtered shell environment of ADR 0008. The host passes the paths in; nothing is hardcoded. Pivot therefore runs Tickets with no plugin at all.
- Executors are chosen per Ticket:
  - config.json may list several Executor entries, each with a description, and one of them may replace the built-in Executor as the default.
  - Main picks one through `create_ticket` or `retry`. It follows the person when they name one, and uses the default otherwise.
  - The choice is stored on the Ticket's input, so Recovery, `deliver` and `stop` reach the same Executor after a restart.
- An Executor either gives an agent profile or does not:
  - With a profile, the core runs it as a durable conversation.
  - Without one, the Executor does the work itself, as an external agent such as Claude Code or Codex would. It owns its own progress events, and after a restart it reattaches or reports `failed`.
  - The Execution contract suite tests both kinds.
- The `executor-durable` plugin is removed once the built-in Executor passes its tests (done: its tests moved to the built-in Executor's).
- Step 2 settled these forms:
  - The built-in Executor is always available under the reserved id `builtin`; no config entry may take it. The default is the built-in one unless `executors.default` in config.json names an entry.
  - A Ticket whose stored Executor is not available (the entry was removed, or its plugin does not load) is not failed. It stays open: its start phase re-checks every 30 s, Recovery skips it, a `deliver` to it is refused as `unavailable` (repeating is safe), `stop` still ends it, and the Health board shows a `down` entry `core/executor:<id>` naming it. When the Executor is back, the next check or restart runs it.
  - `retry` with a different `executor` starts a new period on that Executor with a fresh conversation and a brief that carries the original brief and the last failure. A period that reported `failed` and is still open is ended as `dropped` first, and its Executor is told to stop when it is another plugin.
- The Watchdog's reader becomes a scoped read of the core API instead of a copy that the host builds.
- A boundary check enforces that only the core writes to the Harness, and that the host uses the core's public entry rather than its internals.
- An operator server is an adapter from a socket to the core API, not a special path.
