# P0 frame: what exists and who owns what

Status: ready-for-agent
Type: contract

Built by P0, read by issues 04 (trigger/channel), 06 (server+webhook), 07 (executor contract), 08 (agent entries),
run in parallel in separate worktrees. Behaviour is unchanged; this is only the shape.

## The shape

`ATTACH_POINTS`/`AttachPoint` (`attach-points.ts`): `["trigger","channel","webhook","executor","agent"]`.
`ExtensionAPIs` (same file): what `create(settings, services)` returns, every key optional: `trigger?: TriggerAPI`,
`channel?: ChannelAPI`, `webhook?: WebhookAPI`, `executor?: ExecutorAPI`, `agent?: AgentAPI`, plus `start?:
StartJudge`, `completion?: CompletionJudge` (never gated by `provides`), plus a transitional `watchdog?:
WatchdogFactory` (deleted by issue 14). `PivotExtensionDefinition<S>` has no `kind`; `TriggerAPI`/`ChannelAPI` both
alias today's `MessengerExtension` (fused; issue 04 splits them); `ExecutorAPI` aliases today's `ExecutorExtension`
as-is; `WebhookAPI`/`AgentAPI` are `{ kind: "..." }` placeholders. `extensions.<id>.provides?: AttachPoint[]`
restricts an entry to some of what `create` returns; absent, compose.ts takes everything; naming one `create` did
not return is a `ConfigError` (exit 78). `compose.ts` builds `triggers`/`channels`/`webhooks`/`executorApis`/`agents`
maps and a `judges` slot (both keyed by entry id), and derives today's `messengers`/`executors`/`watchdogs` from them
so `packages/core` is untouched. Entries build once each, in settings order; an entry's `create` may call
`services.messenger(x)` only for an entry declared earlier in the file.

## Per issue

**04 (trigger/channel split)**. Owns `trigger-api.ts`, `channel-api.ts`, and the contract files under
`testing/` (`messenger-contract.ts`, `fake-messenger.ts`) once split. No line elsewhere to land the split itself; a
`rt.messenger` deletion is a `packages/core/src/runtime.ts` line, outside this frame. Must not touch:
`attach-points.ts`, `compose.ts`'s provides/judge logic, `executor.ts`, `agent-api.ts`, `webhook-api.ts`.

**06 (server, webhook, auth)**. Owns `webhook-api.ts` (routes, request shape, verification) and the new
`packages/host/src/server/**` tree. One line in `compose.ts`: `const webhook = provided.has("webhook") ? apis.webhook
: undefined;`, only if `WebhookAPI`'s shape changes (the map it feeds, `webhooks: ReadonlyMap<string, WebhookAPI>`,
already exists). Must not touch: `trigger-api.ts`, `channel-api.ts`, `executor.ts`, `agent-api.ts`, the judge logic.

**07 (executor contract)**. Owns `executor.ts` (already holds `ExecutorAPI`; extend it there: `maxSessions`,
`ticketPath`/`ClaimStore`, `reconcile`) and `testing/executor-contract.ts`, `fake-executor.ts`. One line in
`compose.ts`: the `executorEntries[entry.entryId] = { ... }` object literal, for a new field read off `ExecutorAPI`.
Must not touch: `trigger-api.ts`, `channel-api.ts`, `webhook-api.ts`, `agent-api.ts`, `attach-points.ts`'s list.

**08 (agent entries)**. Owns `agent-api.ts` (the Durable bundle, `scope`, `subagents`) and wherever the host reads
the `agents` map to register a Durable extension. One line in `compose.ts`: the facet/registration call beside `if
(agent !== undefined) agents.set(entry.entryId, agent);`. Must not touch: `trigger-api.ts`, `channel-api.ts`,
`webhook-api.ts`, `executor.ts`, the judge logic.

## Shared files

Every issue may add only the one line named above to `packages/extension-api/src/index.ts` (its own new exports)
and `packages/host/src/compose.ts` (the one line named for it). `packages/host/src/config.ts` changes only for a
new settings field beyond `provides` (already built). Anything else in these three files belongs to P0 or a later
cross-cutting issue (02, 09), not to 04/06/07/08.
