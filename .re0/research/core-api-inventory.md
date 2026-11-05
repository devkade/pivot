# Core boundary inventory (step 1 of `.omo/plans/pivot-core-sdk.md`)

Date: 2026-11-05, at HEAD d8b86c2. Read-only survey by an explore lane. The lead re-checked four claims: the `api.ts` types, the single `executor` option (`options.ts:16`), that the core never calls `threadContext`, and that resumes and retries spread the previous `TicketInput` (`deliver.ts:190`, `retry.ts:48`). Paths are relative to the repo root.

## What this means for the plan

1. **The core API already exists, inside core.** `packages/core/src/api.ts` declares the eight entry points (`receive`, `createTicket`, `deliver`, `reply`, `report`, `stop`, `retry`, `read`) and their idempotency contracts. Main's tools call them through `runtimeOf().api.*` (`runtime.ts:196-205`). So step 2 is mostly a move: put those types into plugin-sdk, then add subscriptions and scoped handles.
2. **Only two outbound members are hard requirements.**
   - Messenger `send`: without it, a Receipt stays pending forever (`outbox.ts:33-36`; the sweeper skips it, `recovery.ts:111`).
   - Executor `start`/`deliver`/`stop`: they go through `rt.executor()`, which throws `unavailable` when there is none (`runtime.ts:173-177`).
   - Everything else is already optional: `openThread?`, `extractReferences?`, `attachable?`, and `health?`. `threadContext` is never called by the core. `homeThread` is used only by the Watchdog, through the host.
3. **Multi-Executor touches one storage spot and five lookups.**
   - Storage: put the Executor choice on `TicketInput` (`ticket-types.ts`). Resume and retry copy it verbatim, so the choice survives them. `TicketStateDoc` is only for a per-Assignment override; a retry on another Executor takes a new `TicketInput` value.
   - Lookups to change from `rt.executor()` to a per-Ticket resolution: `assignment.ts:44,65` (start and retry start), `deliver.ts:64`, `stop.ts:31`, `ticket-task.ts:48` (agentProfile), and the Recovery re-drive at `recovery.ts:50-66`.
   - Single-Executor assertions to remove: `options.ts:16`, `runtime.ts:78-80`, `compose.ts:40-43,77-85`, `check-config.ts:79`, and the single `executorModel` (`models.ts:73`, `config.ts:89`). The model becomes per Executor entry, with a default.
4. **The messenger is assumed on the way out, not on the way in.** The hard spots:
   - the ack Receipt on every `createTicket` (`create-ticket.ts:182-190`);
   - Receipt routing by `ThreadDoc.plugin` (`receive.ts:104-108` -> `outbox.ts:33`);
   - the Main instructions and the ack/fault texts (`messages.ts:16,53-59`);
   - `compose.ts:44-46`.
   `receive`'s reference and attach calls already degrade silently when there is no messenger.
5. **The Watchdog reader is a narrowed copy of `read`.** `host/src/watchdog.ts:16-63` wraps `read` kinds `health`, `open-tickets`, `thread` and `receipt`, and clips the results to snapshots. It is rebuilt on every open and gets a read-only SourceContext whose `report` throws. Step 5 replaces it with a core-API read handle; the narrowing becomes the handle's scope.
6. **Leaks to fix while moving.** `reply`'s idempotency key is the Durable task id (`tools.ts:87`), which `api.ts` documents. The SDK contract should name it as a caller-supplied key.

## Inbound (who calls the core)

| entry | kind | callers | reaches | invariant | writes |
|---|---|---|---|---|---|
| `create_ticket` | command | Main tool (`tools.ts:124`) | `create-ticket.ts:110` | deterministic ticketId; repeat -> `created:false` | y |
| `deliver` | command | Main tool (`tools.ts:59`) | `deliver.ts:77` | dedup per (ticket, source, trigger) | y |
| `reply` | command | Main tool (`tools.ts:79`) | `reply.ts` | Receipt committed before send; key `tool:<taskId>` | y |
| `stop_ticket` | command | Main tool (`tools.ts:97`) | `stop.ts:92` | one intent commit; Recovery finishes it | y |
| `retry_ticket` | command | Main tool (`tools.ts:117`) | `retry.ts:20` | repeat returns the same Assignment | y |
| `list_tickets`, `read_ticket`, `find_tickets`, `read_health` | read | Main tools | `read.ts:80-121`, `search.ts` | read-only | n |
| `report` | command | Executor tool (`tools.ts:243`); `SourceContext.core.report`; `ExecutorContext.core.report` | `report.ts:24` | reportSeq dedup; stop makes it `ignored` | y |
| `Receive` | command | messenger `start` (`runtime.ts:289`); Watchdog via host (`host/src/watchdog.ts:64`) | `receive.ts:63` | (source, triggerId) dedup; cursor in the same commit | y |
| `cursors.list` / `seed` | read / command | Source plugins (`runtime.ts:221-237`) | `source-cursors.ts` | plugin identity check; never moves backwards | n / y |
| `conversation.submit` | command | durable Executor (`executor-context.ts:75`) | Executor conversation | submission key dedup | y |
| facet, `open`, `close` | lifecycle | host (`assemble.ts:63,74,116`) | `runtime.ts:41-323` | Recovery idempotent | y |

## Outbound (what the core calls)

| member | call site | absent today | capability |
|---|---|---|---|
| messenger `start` | `runtime.ts:288` | skipped | connect |
| `send` | `outbox.ts:43` | Receipt pending forever | Outbound.send |
| `openThread?` | `create-ticket.ts:140` | start thread = Trigger thread | Outbound.openThread |
| `extractReferences?`, `attachable?` | `candidates.ts:44,53` | no references; every thread attachable | References |
| `health?` | `read.ts:51` | no entries | health |
| `threadContext`, `homeThread` | not called by core | n/a | Outbound (host/plugin use) |
| executor `agentProfile?` | `ticket-task.ts:46` | no conversation made | Execution.profile |
| executor `start`, `deliver`, `stop` | `assignment.ts:44,65`; `deliver.ts:64`; `stop.ts:31` | `unavailable` thrown (stop swallows it) | Execution |
| Watchdogs | never; the host runs them | n/a | timer Source |

## Other crossings

- Failpoints: 30 points (`failpoints.ts:8-39`), passed in through `PivotTestHooks`.
- Probe: `testHooks.onOpen` (`probe.ts`).
- Telemetry: a shared `TelemetryContext`.
- `onEvent` lifecycle lines and the `onReport` extension-error hook (`runtime.ts:133-149`).
- Model and `ExecutionEnv` policy belong to the host (`assemble.ts:14-17`, `ticket-task.ts:17`). For the built-in Executor, this means the host still supplies the env and paths.
