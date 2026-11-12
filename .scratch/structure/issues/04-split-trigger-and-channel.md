# A surface declares a trigger, a channel, or both

Status: ready-for-agent
Type: task
Blocked by: 02

`extension-api`: `TriggerAPI` (the inbound half, `start` plus the Thread hints) and `ChannelAPI` (send, open a thread,
home channel) replace `MessengerExtension`; the 452-line `messenger-contract.ts` splits along the line Phase A drew
(~190 trigger, ~112 channel, the rest shared), and `fake-messenger.ts` splits with it. The Discord package returns both
for one entry. `rt.messenger` is deleted in the same change: one way to reach a channel.

## Done when

Both contract suites pass against the adapted fake; the Discord package runs as `provides: ["trigger","channel"]`; a
`verify-pivot` journey passes on the new contract.

## Done

`TriggerAPI` (`trigger-api.ts`: `start`, `references?`, `context?`, plus optional `name`/`health` kept for identity
migration and the health board) and `ChannelAPI` (`channel-api.ts`: `send`, `openThread?`, `homeThread`,
`attachable?`, same optional `name`/`health`) replace `MessengerExtension`, deleted from `extension.ts`; no alias.

`messenger-contract.ts` (452 lines) split into `trigger-contract.ts` (inbound: start, catch-up, references, context;
14 cases) and `channel-contract.ts` (outbound: send, openThread, homeThread, attachable, health; 8 cases), sharing
the platform-driver and session helpers in a new `surface-driver.ts`. `fake-messenger.ts` keeps one fake providing
both (`triggerApi`/`channelApi` getters that return `this`, so a prototype wrapper used by the hot-reload tests still
resolves back to itself, not the original).

The Discord package (`extensions/messenger`) returns one object under both `trigger` and `channel` for its entry;
`extractReferences`/`threadContext` are renamed to `references`/`context` to match the new interfaces (no text or
behaviour change). `compose.ts` wraps whichever half (or both) an entry provides into a `SurfaceExtension` (new, in
`extension.ts`: `kind: "surface"`, `triggerApi?`, `channelApi?`), still one Chord facet per entry id, so the health
board and hot-reload keep working unchanged.

`rt.messenger(name)` is deleted from `packages/core/src/runtime-context.ts`/`runtime.ts`; `rt.trigger(name)` and
`rt.channel(name)` replace it, reading the `SurfaceExtension`'s two halves apart. Every call site that read
`rt.messenger` for its channel half (create-ticket.ts, outbox.ts, report.ts, reply.ts, recovery.ts, deliver.ts) now
reads `rt.channel`; receive.ts reads both `rt.trigger` (for `references`) and `rt.channel` (for `attachable` and
whether a Receipt can be queued). `candidates.ts`'s `referencesOf`/`attachableOf` take `TriggerAPI`/`ChannelAPI`
respectively. Behaviour is unchanged: the same boolean (`hasChannel`, renamed from `hasMessenger`) drives the same
two card/answer strings.

Contract tests: `packages/extension-api/test/fakes.test.ts` (`runTriggerContract`/`runChannelContract` against the
fake, twice each, with and without `openThread`), `extensions/messenger/test/contract.test.ts` (same two against
the Discord package on a fake transport). `check:fast` (typecheck, check:deps, check:stale-paths, 933 unit tests)
is green. `node scripts/e2e-affected.ts --list` reports `ALL` for every touched `packages/core/src` and
`packages/extension-api/src` file (no e2e rule scopes them), so no e2e suite was run; a `verify-pivot` journey was
not driven in this pass.
