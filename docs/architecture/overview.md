# Pivot architecture overview

This is the current design. Terms follow [GLOSSARY.md](../../GLOSSARY.md); the reasons behind hard-to-reverse choices are in the commit history (`git log`; the old decision records are at the `adr-archive` tag); the build order is in [docs/roadmap.md](../roadmap.md). The 1st milestone is implemented except slice S1b (Slack); the code lives in `packages/` and `extensions/`. Earlier reasoning and research evidence (iteration memos, research notes, spikes) is no longer in the tree: it is kept under [`.re0/` at the `re0-archive` tag](https://github.com/devkade/pivot/tree/re0-archive/.re0); it is not a decision log.

Figures are SVGs rendered with [Pele](https://pele.run) from the Mermaid sources next to them in [figures/](figures/); re-render with `figures/render.mjs`.

## What Pivot is

Pivot talks with people in Discord and Slack server channels, turns requests into Tickets, runs each Ticket in its own Executor Session, and reports back in the same thread. It runs 24/7 on an always-on Mac.

![Components](figures/01-components.svg)

## Layers

- **Router** (runs 24/7): a deterministic part (Source extensions, intake, Threads and Subscriptions, Ticket tasks, outbox, Health board) plus the **Main Session**. The Main Session handles every interaction with people. It has no work tools and never judges completion.
- **Executor Sessions**: one isolated session per Ticket, with work tools. Each checks its own work and reports.
- **Watchdog**: an extension that sleeps, reads Health, and raises timer Triggers.

Everything runs on one pi-durable Harness: one storage, one writer.

![Layers](figures/02-layers.svg)

## Modules and seams

| Module | Interface | Seam and adapters |
|---|---|---|
| Pivot core | The `Core` interface in `packages/core/src/api.ts` (its members are listed under [Core API and capabilities](#core-api-and-capabilities)). Only glossary terms cross it; idempotency and error behaviour are part of it (a repeated `createTicket` for the same Trigger returns the same Ticket; `deliver` to an ended Ticket resumes it; a stopped Ticket refuses) | Uses pi-durable directly; storage varies only inside Durable (`MemoryStorage` in tests, SQLite in production) |
| Messenger extension | `start(receive)`, `send(threadKey, text, messageId) → sent \| gone`, `openThread`, `threadContext`, Health entries. Thread keys are opaque | Discord, Slack (via a pinned `agent-messenger`), fake |
| Executor | `description`, `start(assignment)`, `deliver(ticketId, input)`, `stop(ticketId)`; results come back through `core.report`. With an `agentProfile` the core runs it as a durable conversation; without one it is an external agent that reports itself. Several may be configured (each with a `description`, optionally its own `model`), plus the core's built-in Executor, always available under the reserved id `builtin`. A Ticket stores its Executor id; Recovery, `deliver` and `stop` reach the same one. A Ticket whose stored Executor is not available stays open and waits (its start phase re-checks every 30 s and after a restart), and the Health board shows a `core/executor:<id>` entry as `down` until the Executor is back | built-in, fake; later Claude Code, Codex, pi-coding-agent |
| Watchdog extension | Reuses the Source seam | none new |
| Models | pi-ai `Models` | Pi's registry (pi-coding-agent `ModelRuntime`: pi-ai's built-in providers and Pi's `models.json`), faux (tests) |
| Telemetry | pi-telemetry `TelemetryContext` | `chord/telemetry-sqlite`, in-memory, no-op |
| Credentials | pi-ai `CredentialStore` (model-provider logins only) | Pi's `~/.pi/agent/auth.json`, in-memory (tests) |

The core tools the Main Session and Executors call are a thin Durable extension over the core.

## Core API and capabilities

The core needs no extension. It branches on whether a capability is present, never on an extension's name, and a missing capability is a visible state rather than a failure:

- **Carrying text to a thread** is a messenger's capability. A Trigger whose source has no messenger is answered in plain text in the Main conversation: no Receipt, no thread, and the Ticket's thread key is made by the core (`<source>:t-<ticketId>`). `reply` to such a thread is refused with `no_messenger`. The Trigger tells Main which way to answer.
- **Running an Assignment** is an Executor's capability. The core has its own built-in Executor (reserved id `builtin`): a durable conversation owned by the Ticket's task, with the coding tools and the filtered shell environment (only an allowlist of variables reaches a shell). Executor extensions add more, and Main picks one per Ticket through `create_ticket`. `executors.default` in `config.json` chooses the default; without it the built-in Executor is the default.
- **A send that never lands ends visibly.** `reply` commits a Receipt `pending` and the outbox retries it with backoff. After `OUTBOX_MAX_ATTEMPTS` (8) the Receipt ends `failed` instead of sitting in `pending` for ever: the Channel's last words are kept on the Receipt, in the `receipt` event and in the lifecycle line (`pivot: receipt failed … error=… final`), and the Health board shows a `core/answer-not-delivered:<messageId>` entry reading `answer not delivered: thread …, <n> chars, last error …`, so the Main Session can read its own lost answer and send it again; `pnpm --filter @pivot/host run status` lists the same Receipts as undelivered answers. A platform's message-size limit is the Channel's business: the core hands over one text, the Channel declares `textLimit` (`{ max, unit }`, its platform's measured counting), and `splitText` in `packages/extension-api/src/text.ts` cuts it on line and grapheme boundaries; the Discord messenger gives each piece its own nonce (`chunkNonce` in `extensions/messenger/src/index.ts`) and answers `sent` only once every piece landed. Pinned by `packages/extension-api/test/text.test.ts`, `extensions/messenger/test/split-send.test.ts`, the over-long case in `packages/extension-api/src/testing/channel-contract.ts` (run by `packages/extension-api/test/fakes.test.ts`), `packages/core/test/recovery/recovery-outbox.test.ts`, `packages/host/test/lifecycle-log.test.ts` and `packages/host/test/status.test.ts`.
- **Watchdogs** get a scoped read of the core (health, open Tickets, a thread's Tickets, a Receipt) built by the core, not the host.

Every caller outside the core uses one core API, the `Core` interface in `packages/core/src/api.ts`: `receive`, `createTicket`, `deliver`, `reply`, `report`, `progress`, `stop`, `retry` (kept for the `StallKind` slot; no tool or route calls it today), `read`, `entries`, `watchEntries`, which reads and follows the Main conversation or a Ticket's Executor conversation, `setAgent`, which sets one conversation's model and thinking level, `abortMain`, which stops the Main Session's current run and keeps its queue, `jobs` and `killJob`, which list and kill background shell jobs, `dismissReceipt`, which closes an undelivered answer a person has seen so it leaves the health board (the Receipt and its text stay), `inbox`, which records what a person opened, handled or set aside in the Inbox and tells Main (and an open Executor) when a Report is handled with 처리 or a reply, a reading being quiet, `planDecision`, which records a person's approve or reject of a Ticket's waiting plan, `plan`, which writes a new plan for a Ticket that has not started, and `compact` and `abortCompaction`, which compact one conversation on a person's request and stop a running compaction. Main's tools and the host's HTTP server both go through it. A test (`packages/core/test/api-overview.test.ts`) fails when this list and the interface differ.

A Ticket may carry a plan stored with its record. `PivotCoreOptions.planApproval` defaults to `on`: the first
Assignment waits for a person's decision on that revision. `off` approves the plan immediately; a Ticket without a plan
starts as before. Plans are fixed once approved. A rejected plan is replaced through Main's `plan` tool without creating
another Ticket. These are core API capabilities; the host's approval routes and console window are not implemented here.

The core always includes the body of [`pivot-plan`](../../packages/core/skills/pivot-plan/SKILL.md) in Main's instructions,
including with a custom base prompt. The skill lives beside the core's prompt assets so releases carry it and source
watching reloads it through the existing core-change path. The three plan entry references point to this one policy;
editing the skill changes the instructions on the next process load. `prompt-files.test.ts` pins the composed prompt;
`prompt-suffix.test.ts` checks mandatory injection. Model compliance with the instructions is unmeasured.

Each criterion can retain a `source`: `request` preserves its exact original `quote`, while `context` names a `ref` and
`reason` for an additional requirement. Missing attribution remains readable for earlier plans and callers
(`packages/core/test/plan-source.test.ts`). Every Executor Assignment, including retries, Resume and recovery, receives
the immutable approved plan's goal, deliverables, complete criteria and checks, stop condition, non-goals and assumptions
in its brief (`packages/core/test/plan-brief.test.ts`).

The planning rules are independently phrased adaptations of selected design rules from
[`ulw-plan`](https://github.com/code-yeongyu/oh-my-openagent/blob/dev/packages/shared-skills/skills/ulw-plan/SKILL.md):
exploration before questions, sufficient context, precise scope, owner decisions, normal and failure checks, and coverage
review. The source's [Sustainable Use License](https://github.com/code-yeongyu/oh-my-openagent/blob/dev/LICENSE.md) was
checked; no source text or code was copied. Its persona, draft files, extra approval, review rounds and delegation are
not part of Pivot's skill.

The pending start retains its thread-opening task. Approval forwards that dependency to the first period, which waits
for the ordinary opening-success gate before starting the Executor (`packages/core/test/plan-opening.test.ts`).
Direct delivery and `receive(deliverTo)` refuse a Ticket with no period before writing delivery or handover records;
after approval the caller can retry the same request (`packages/core/test/plan-prestart-delivery.test.ts`).

Stopping before approval marks the stored plan `cancelled` with `cancelledAt`, under the same Ticket lock as approval,
without starting an Assignment. The original pending-start facts remain for read-only identity; the Ticket reads as stopped
after restart, leaves pending plans, and refuses later approval, rejection or rewriting. If approval starts work first,
Stop follows the existing Assignment stop path (`packages/core/test/plan-stop.test.ts`).

For an approved plan, `report(ready)` checks every criterion in the Assignment's working directory. Required failures
return twice, then open a blocking Inbox question. An owner criterion or a check that cannot run keeps completion pending.
Only met required checks allow the result and its relay to be committed (`plan.test.ts`, including 014/153/213).
Failure and pending responses carry the unchanged check alongside the criterion and observed details. Failed commands
include their exit code and output preview; timeouts and launch failures stay pending and retain any partial output.
The Executor and Inbox use the same feedback text (`plan.test.ts`, `plan-judgement.test.ts`).
`plan-approval-recovery.test.ts` covers restart before and after plan writes and approval decisions.
Completion uses the same relay as an ordinary Report, including the latest follow-up's reply destination and structured
entry metadata (`packages/core/test/plan-completion-routing.test.ts`).

The host's **HTTP server** (`packages/host/src/server/`) is the one way a person reaches Pivot outside a messenger, and the one way an outside system pushes in. `POST /api/say` becomes a Trigger from the `user` source, which has no messenger, so Main answers in its own conversation and a reader follows it with `GET /api/follow`. `POST /api/deliver` hands a Trigger straight to one Ticket's Executor with no Main turn, `GET`/`POST /api/agent` read and set a conversation's model and thinking level (clamped against the model registry Pi knows), `GET /api/tickets`, `/api/tickets/<id>` and `/api/tasks` list and read Tickets, `GET /api/health` reads the Health board, `GET /api/update` reads this checkout's stand against its origin (behind and ahead, the newest commits, the `## Unreleased` lines the range added, the layers an update would touch, and the install or console build the checkout already owes; `update-check.ts`, one `git fetch origin` an hour per checkout, nothing written), `GET /api/history` reads a conversation's entries, and `GET /api/entries` with `POST /api/entries/<id>` is the page's Extensions panel in its right-hand region (the left sidebar lists sessions, the right panel holds settings and visualization): it switches one settings entry's `enabled` and, when its package takes one, its `scope`, writes the file only after the boot's own check passes on a copy (the old file goes to `state/backups/` first), and asks the supervisor for a new process (after the same gate a code change passes), because which bundle an agent entry joins is fixed when Pivot opens; run without a supervisor, the change waits for the next start. Every extension entry that binds the `webhook` attach point gets its routes mounted at `/webhooks/<entryId><path>`, admitted as a push door (the extension authenticates its own sender; a `public` route cannot answer 2xx without a `VerifiedSender`). A request is admitted by one table (`server/admit.ts`): loopback or an allowed tailnet login for a person's route, an Origin on top for a write, and Tailscale Funnel for push routes alone. `server.enabled: false` means no server object is built at all, so nothing listens on the port, and `pnpm --filter @pivot/host run status` prints `server: off`.

`pnpm run check:deps` enforces the boundaries (rules B1-B18 in `scripts/check-deps.ts`): the core and the extension API name no extension package (B1); the host's source imports no extension package, known by the name in each `extensions/*/package.json` or by the `@pivot/extension-` prefix, except one file and package named in [Extensions and code layout](#extensions-and-code-layout) (B2), and only the core's public entry (B10; the e2e package, `verification/`, `scripts/` and `.agents/` likewise reach a package only by its public entries, `@pivot/core/testing` for the core's test kits, and never by a path into another package's `src/` or `test/`); extensions import only the extension API and host packages; no deployment ids or platform words outside their extension; nothing outside the core defines or writes Pivot's documents; one file opens `pivot.sqlite` (B3'); the literal `"operator"` source id lives only in the core's one-time migration (B11); the supervisor's own files import only `node:*` and each other (B12); the period tools stay in the core's reserved bundles (B13); the `/webhooks/` prefix is spelled in one file (B14); no import cycle links two modules, a type-only one included, past the count `scripts/check-deps.baseline.json` keeps and may only lower (B16); and a name a canonical module exports (the extension API, the core API, ids and period tool names, the host's config, schema, home layout and supervisor protocol, listed in `CANONICAL_MODULES`) is declared nowhere else at top level, except the copies `CANONICAL_COPIES` lists with their reason (B17).

## Flows

All input goes through the Router in the 1st milestone. The deterministic part finds candidate Tickets from the Thread's Subscriptions; the Main Session decides to deliver, create a Ticket, or reply.

**New work.** The messenger extension opens a thread for the new Ticket.

![New Ticket](figures/03-new-ticket.svg)

**Follow-up in a Ticket's thread.**

![Follow-up](figures/04-follow-up.svg)

**Completion.** The Executor checks its own work and reports Ready; the Ticket ends as Completed with no further judgment.

![Completion](figures/05-completion.svg)

**Questions and Blocked.** Attention is a question waiting for an answer; Blocked means nothing more can happen until a person acts; Idle means nothing to do and nothing pending.

![Question and Blocked](figures/06-question-blocked.svg)

**Resume.** A person's message in an ended Ticket's thread reopens the same Ticket in a new Ticket task, reusing the Executor conversation.

![Resume](figures/07-resume.svg)

**Recovery.** launchd restarts Pivot; Durable checkpoints, fixed request IDs, and Source history catch-up continue the work.

![Recovery](figures/08-recovery.svg)

## Ticket lifecycle

![Ticket lifecycle](figures/09-ticket-lifecycle.svg)

A Ticket's open period is one Durable task, and the Ticket also keeps one record of its own (`pivot.ticket-record`, a session-scoped document keyed by its id) naming the newest task and carrying the facts that outlive a generation: the Assignment count, its Executor conversation and its Report relay counter. A follow-up, a retry, a stop and every read resolve the Ticket through that record, and a task's terminal state remains the answer to whether the Ticket is open. An aggregate read — the Health board, `open-tickets`, `searchTickets` — needs to know which Tickets exist, and a document family cannot be scanned, so it walks `TicketIndexDoc`, a session list of Ticket ids written in the same commit as each record. Each Ticket then costs one document read and one task read, whatever its history. Once its Assignment has started, it sleeps on that period's settle-signal key and waits for the Executor's ending Report, however long the work or a person's answer takes; the Report delivers the signal. Its ID is deterministic. Tickets link to Threads by structure only: their Start Thread and Attached Threads.

## Ownership and cancellation

![Ownership](figures/10-ownership.svg)

- Aborting the Main Session's current turn stops only the Main Session; Ticket tasks are background boundaries.
- `stop(ticket)` aborts the Ticket task, aborts the Executor conversation directly, and seals it. This matters for resumed Tickets, whose conversation is still owned by the first, terminal task.
- An emergency abort with `background: true` stops everything.

## Where state lives

![State locations](figures/11-state-locations.svg)

Disposition is the business record of where each Trigger went; the Health board is the current status; telemetry is the diagnostic history. Only Durable state is the source of truth.

## Extensions and code layout

![Executor extension swap](figures/12-extension-swap.svg)

![Code layout](figures/13-code-layout.svg)

An extension is a replaceable unit that fills one or more attach points: inbound (outside input becomes Triggers), outbound (Pivot's text goes out) and agent (Main's or an Executor's behaviour); one extension may fill several, as the Discord messenger fills inbound and outbound ([GLOSSARY.md](../../GLOSSARY.md)). Extensions are Chord facets in separate packages in this repository, importing only `packages/extension-api`; a change to their code reloads them inside the running process (the supervisor, [environments](../environments.md#changes-apply-while-it-runs)), and they will move to their own repositories once the interface settles.

The host composes the extensions from the settings file: each entry names a package, the host imports it by that name at run time, finds its `pivotExtension` definition, validates the entry's `settings` against the schema the extension supplies, and calls `create(settings, services)`. The core and the extension API name no extension and no platform field. The host's running process imports no extension statically; it names packages only as data, in the default entries it writes (`agent-entries.ts`) and its settings migration. B2's one exception is the offline `pnpm --filter @pivot/host run prompts` command (`packages/host/src/prompts-cli.ts`), which imports `@pivot/agent-skills` to list the skills each role would get, a listing no extension interface exposes; it builds no extension and runs nothing a Ticket depends on.

An entry that fills the agent attach point carries one capability into Main's bundle or an Executor's conversation. Each coding tool has its own entry from `@pivot/coding-tools`; see the [host defaults](../../packages/host/src/agent-entries.ts). A tool's behaviour is the same in either role: the entry is one object serving both, so Main and an Executor run `bash` through the same runner, with the same background threshold, the same default timeout and the same way a job's result arrives. What differs is where, and the code says so where it happens: a shell command's working directory, and who owns a background job and gets its result (Main, or the Ticket's Executor). A role difference anywhere else must be written down with the reason the role needs it. `wait_for` was the last tool that existed for one role only, and the shared runner removed the reason for it. A tool, task or prompt-section name two entries both contribute is refused at load, naming both. Period tools (`create_ticket`, `report`, the rest) stay in the core's own bundles, since only the core writes Pivot's documents. The host supplies the standard tool entries when the settings file names no entry with that id. Set `"tool-bash": {"package": "@pivot/coding-tools", "enabled": false}` to switch off just that tool.

Runnable examples, numbered and commented step by step, show both sides of these seams with fakes at the edges: `packages/core/test/examples/` (a Pivot wired as the host wires it, and a Ticket from a person's message to Completed through the core API) and `packages/extension-api/test/examples/` (the smallest extension, its settings schema and `create`, and the contract it runs). Each prints what it does and runs with the unit tests.

## Operations

- **Host:** an always-on Mac; launchd keeps the supervisor running, and the supervisor runs Pivot, restarts it when it dies, and applies a change to the checkout while it runs: extension code by an in-process reload, anything else by swapping the process; sleep and automatic updates must not stop it.
- **Deploy:** `pivot install` and `pivot update` activate a versioned runtime artifact, not a checkout. The service follows `current`; instance state stays separate. See [Release and deploy](../environments.md#release-and-deploy) for verification, activation and rollback.
- **Directories:** `~/.pivot/bot/` (or `<PIVOT_HOME>/bot/`) for Main's side — the person's `config.json` and `AGENTS.md`, with machine-written `state/` (`pivot.sqlite`, `telemetry.sqlite`, `pivot.pid`, `logs/`, `backups/`) — and `~/.pivot/agent/` for the Executors' side (`AGENTS.md`, `.agents/skills/`, `tickets/<id>/`, `home/`). An old home stops with exit 78 and `pnpm --filter @pivot/host run migrate`.
- **Settings:** `config.json`, the only deployment configuration; `PIVOT_CONFIG` overrides its path, and `PIVOT_HOME` moves the whole instance. Startup stops with exit code 78 and a path-named message when it is missing or invalid. `pnpm --filter @pivot/host run setup <entryId>` writes an entry, never a secret.
- **Secrets:** a messenger token stays in agent-messenger's own store and the messenger extension reads it by bot ID on each open; model-provider logins are Pi's own, in `~/.pi/agent/auth.json`; Executor shells get a filtered environment.
- **Models:** providers are Pi's (pi-ai's built-in ones and Pi's `models.json`); `config.json` chooses the provider and model for the Main Session and for Executors (`models`), with a thinking level that defaults to medium. Startup fails, naming the settings path, when a chosen provider or model is unknown to Pi or its provider has no credential in Pi.
- **Telemetry:** one shared `TelemetryContext` passed to the Harness, so Durable spans, Pivot spans (`pivot.receive`, `pivot.route`, `pivot.deliver`, `pivot.ticket`, `pivot.outbox.send`, `pivot.extension.reload`) and pi-ai's model-request spans (`pi.ai.request` per request, `pi.ai.poll` per deferred poll, with `pi.ai.request.duration`, `pi.ai.tokens` and `pi.ai.cost`) share traces; stored with `chord/telemetry-sqlite` for 90 days (`telemetry.retentionDays`). Each ended UTC day is also summarised into `telemetry_daily` in the same file (per span name and metric series: count, sum, min, max, errors, p50 and p90; ids are never a dimension), which no retention prunes (`packages/host/src/telemetry-daily.ts`). Each lifecycle event (`PivotEvent`) the host prints as a `pivot:` line also adds one to the counter `pivot.events`, labelled by `kind` and `outcome` (and `source` or `conversation` where the event has one), never by an id (`packages/host/src/event-metrics.ts`). The model-request spans come from the host's wrapper (`packages/host/src/model-telemetry.ts`): pi-coding-agent's `ModelRuntime` passes no observer to pi-ai's stream, so it opens none itself.
- **The page:** the host's HTTP server serves the person's page itself (`server/assets.ts`'s static allowlist, from `server.staticDir`) alongside the API and the webhook routes: one process, one port. The page is the `packages/console/` build described below; the old Unix socket an earlier console talked to is gone (structure 11), and the page reads and talks to Pivot only as an HTTP client of the server described above. Remote (Tailscale) access is wired, by the supervisor: with `server.tailscale.enabled` true it publishes the server on the machine's tailnet over Tailscale Serve (HTTPS, tailnet only, never Funnel, `packages/host/src/tailnet.ts`), removes the mapping when it stops, and hands the generation the resulting authority, whose tailnet `Door` (`server/admit.ts`) admits only an allowed login on that authority ([environments](../environments.md#remote-access)); `pnpm --filter @pivot/host run status` prints `tailnet: on` for the login and port the settings name, or `tailnet: off` when they ask for none.
- **The page's layers:** the page is a React 19 and TypeScript app in `packages/console/`, built by Vite and styled with Tailwind into three files (`index.html`, `app.js`, `app.css` in `packages/console/dist/`, which git ignores) that the host serves from its allowlist. Its source has three layers under `src/`, over a small `lib/` that the parts and shells share. `state/` holds the one store, the API client (the only code that calls `fetch` or opens an `EventSource`), the view the URL names (`#/main`, `#/all`, `#/ticket/<id>`) and the actions, with no DOM and no React; components read it through `lib/hooks.ts` (`useStore` subscribes to the store's topics); `lib/` also holds the React context that hands the actions and the store to a component (`console.tsx`) and the class-name helper (`cx.ts`), and imports only `state/`. `parts/` are components that render into a box they are given (the transcript, the composer, the conversation list, the panel's sections) and never ask where they are placed. `shells/` hold one layout per device, desktop and phone, which place the parts and own navigation and nothing else. `app.tsx` picks the shell from the viewport's width (720 px and under is the phone) and swaps it live when the width crosses that line, keeping what is open, the drafts and the reading position in the store; `boot.ts` does the startup reads before the first render. `check:deps` rule B18 holds the layering: no part, lib or state module imports a shell, the state imports only the state, `lib/` imports only `state/` and `lib/`, and no shell names a network primitive. A checkout builds the page (`pnpm run build:console`; the supervisor does it before its first start and in the gate of every change), and a release carries the page built from its tag, so an installed Pivot needs no toolchain.
- **The desktop frame:** `shells/desktop.tsx` follows prototype v24p: the Workspace sidebar runs from the top down to the status bar and carries the one `h1` (`Pivot`), the Ticket search, the Workspace list, the Ticket list and a footer (job list, settings, theme, instance identity); the body has one bar above it (the sidebar toggle, the open place, the body tabs, the Main toggle) over the open Ticket or All; Main's sidebar sits opposite the primary sidebar, and their sides are fixed; and a 28 px status bar (`.statusbar`) runs the window's bottom under all three columns with the connection, the Health board and the tailnet address, kept from before #404, while no title bar spans the top. Everything each region occupies is named in the frame's `grid-template-areas`, so a region's row and column are the shell's, not the browser's auto-placement. Main's conversation and composer are mounted once, in its sidebar, and hiding it only hides that region, so its draft and scroll stay; the body's parts are taken down while Main is the open view, so no tab ever draws Main. The tabs are plain values in `state/tabs.ts` (Main is never a tab) and are kept in `localStorage` as routes; the open tab is the URL's view. Under 1100 px (`NARROW_QUERY`) the two sidebars and a readable body do not fit side by side: the primary sidebar takes no column and lies over the body while opened (a shell-local state that never touches the stored wide-window choice), and Main's column narrows to `clamp(240px, 32vw, 380px)`. `packages/console/test/tabs.test.ts` holds the tab model and `packages/e2e/test/console/desktop.e2e.test.ts` the frame at 1440 and 1280 wide and the body's room at 800, 768 and 721.
- **Main enlarged:** `state.mainWide` spreads Main's sidebar over the body's columns in the body's own row, from under the body's bar down to the status bar (`data-main-wide` on the frame, set by `shells/desktop.tsx`; its cell is `grid-area: 1/2/2/4`). The bar above the body runs from the sidebar's edge to Main's edge, so while Main is enlarged it also covers the empty column under it and the window's top-right is chrome (`desktop.e2e.test.ts`). The body stays laid out underneath, inert, so its tabs, drafts and reading positions are untouched. A wider Main re-wraps every row and the browser's scroll anchoring cannot follow it, because a scroller whose height changes with the column loses it (#334), so the shell remembers the row at Main's top edge and its offset before the frame changes and puts them back after (`shells/desktop.tsx`, pinned by `desktop.e2e.test.ts`). Only the person's button sets it, opening a tab or hiding Main clears it, and it is never stored: `state/frame.ts` `firstScreen` sets it for a fresh open whose address names no view. The settings page is a full-page overlay outside the frame, so it and an enlarged Main do not exclude each other.
- **The phone frame:** `shells/phone.tsx` lays the phone out after prototype v15: a top bar (back to the list, the page's `h1`, the connection, the panel toggle), a narrow activity bar (the list, Main) and one screen to its right, the open conversation (a Ticket, All or Main) full screen. The list of conversations, with the search entry, lies over it as `state.phoneList`; opening anything clears it (`actions.open`), and the item under it is `inert` while it shows. The list's scroll position is kept by the shell, so Back returns to it. The panel covers everything under the top bar, and the activity bar and the screens are `inert` under it. The frame is fixed and sized to `visualViewport` (its height, shifted by its `offsetTop`), so the on-screen keyboard shortens the conversation and leaves the composer above it. Main fills the screen and has no Enlarge. The first screen of a bare address is `PHONE_FIRST` in `state/frame.ts`, Main until decision D10 (#144) chooses between the Inbox and Main. `packages/e2e/test/console/phone.e2e.test.ts` checks it at 390×844 and 320×640 in light and dark.
- **The page's look:** `src/index.css` holds the colour roles with a light and a dark set (the system picks), a five-step type scale, spacing in steps of 4 px and a target size (24 px, 44 px at phone widths) as Tailwind theme tokens, and one focus ring drawn inside the focused control (`outline-offset: -2px`), so no scrolling parent clips it; components are styled with Tailwind utilities on top of them, and Tailwind's Preflight is left out because the page was written against the browser's own defaults. `packages/e2e/test/console/look.ts` measures the look in the page (contrast against the painted backdrop, every rendered font size, every spacing value, every control's box, sideways overflow, running animations, headings, live regions, names) and `look.e2e.test.ts` runs it at 1440, 1280, 390 and 320 wide in light and dark, failing on the first element that breaks a rule. The page's words are Korean except Pivot's own nouns; ages and clock times come from `state/time.ts`. One `role="status"` line, outside the shells, says what the last action did (`actions.announce`); nothing else on the page is a live region.
- **How a run is folded:** a run of steps is shut or open, as in Ultimate's console — shut draws one line carrying the counts, the first error's tool and output line, the newest thought's excerpt and the last `progress`; open draws one row per step, each card and thought starting shut, an errored card open. A run's own role sets its starting state (Main shut to one line, a Ticket's Executor open to one row per step), and a click on the run's own line toggles it, shut to open and back, in one click each way. Cards and thoughts inside an open run then open individually, on their own click, independent of the run. No state may hide an error or draw a thought as a bare label, and a run is labelled working only when its newest step is a tool call with no result. A row a person opened or shut by hand is kept for the session only, in `state.rowOverrides`, not in `config.json` or `localStorage`: it is a reading preference, not a deployment tunable, and it resets on reload. `packages/console/test/fold.test.ts` and `render.test.ts` assert the counts, the error at the shut level, the dropped whitespace-only thinking part, one card per step when open, and that a run's own line never opens the thought inside it.
- **24/7 basics in the 1st milestone:** external restart, Recovery with message catch-up, Main Session context management (compaction and read tools), Main Session turns that never block, and messenger connection status on the Health board.
- **Backup:** none during development.
