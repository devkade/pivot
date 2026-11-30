# Pivot architecture overview

This is the current design. Terms follow [GLOSSARY.md](../../GLOSSARY.md); the reasons behind hard-to-reverse choices are in the commit history (`git log`; the old decision records are at the `adr-archive` tag); the build order is in [docs/roadmap.md](../roadmap.md). The 1st milestone is implemented except slice S1b (Slack) and the live Discord check; the code lives in `packages/` and `extensions/`. Earlier reasoning and research evidence (iteration memos, research notes, spikes) live under `.re0/`; it is not a decision log.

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

- **Carrying text to a thread** is a messenger's capability. A Trigger whose source has no messenger is answered in plain text in the Main conversation: no Receipt, no thread, and the Ticket's thread key is made by the core (`<source>:t-<ticketId>`). `reply` to such a thread is refused with `no_messenger`. The Trigger card tells Main which way to answer.
- **Running an Assignment** is an Executor's capability. The core has its own built-in Executor (reserved id `builtin`): a durable conversation owned by the Ticket's task, with the coding tools and the filtered shell environment (only an allowlist of variables reaches a shell). Executor extensions add more, and Main picks one per Ticket through `create_ticket`. `executors.default` in `config.json` chooses the default; without it the built-in Executor is the default.
- **A send that never lands ends visibly.** `reply` commits a Receipt `pending` and the outbox retries it with backoff. After `OUTBOX_MAX_ATTEMPTS` (8) the Receipt ends `failed` instead of sitting in `pending` for ever: the Channel's last words are kept on the Receipt, in the `receipt` event and in the lifecycle line (`pivot: receipt failed … error=… final`), and the Health board shows a `core/answer-not-delivered:<messageId>` entry reading `answer not delivered: thread …, <n> chars, last error …`, so the Main Session can read its own lost answer and send it again; `npm run status` lists the same Receipts as undelivered answers. A platform's message-size limit is the Channel's business: the core hands over one text, the Channel declares `textLimit` (`{ max, unit }`, its platform's measured counting), and `splitText` in `packages/extension-api/src/text.ts` cuts it on line and grapheme boundaries; the Discord messenger gives each piece its own nonce (`chunkNonce` in `extensions/messenger/src/index.ts`) and answers `sent` only once every piece landed. Pinned by `packages/extension-api/test/text.test.ts`, `extensions/messenger/test/split-send.test.ts`, the over-long case in `packages/extension-api/src/testing/channel-contract.ts` (run by `packages/extension-api/test/fakes.test.ts`), `packages/core/test/recovery/recovery-outbox.test.ts`, `packages/host/test/lifecycle-log.test.ts` and `packages/host/test/status.test.ts`.
- **Watchdogs** get a scoped read of the core (health, open Tickets, a thread's Tickets, a Receipt) built by the core, not the host.

Every caller outside the core uses one core API, the `Core` interface in `packages/core/src/api.ts`: `receive`, `createTicket`, `deliver`, `reply`, `report`, `progress`, `stop`, `retry` (kept for the `StallKind` slot; no tool or route calls it today), `read`, `entries`, `watchEntries`, which reads and follows the Main conversation or a Ticket's Executor conversation, `setAgent`, which sets one conversation's model and thinking level, `abortMain`, which stops the Main Session's current run and keeps its queue, and `jobs` and `killJob`, which list and kill background shell jobs. Main's tools and the host's HTTP server both go through it. A test (`packages/core/test/api-overview.test.ts`) fails when this list and the interface differ.

The host's **HTTP server** (`packages/host/src/server/`) is the one way a person reaches Pivot outside a messenger, and the one way an outside system pushes in. `POST /api/say` becomes a Trigger from the `user` source, which has no messenger, so Main answers in its own conversation and a reader follows it with `GET /api/follow`. `POST /api/deliver` hands a Trigger straight to one Ticket's Executor with no Main turn, `GET`/`POST /api/agent` read and set a conversation's model and thinking level (clamped against the model registry Pi knows), `GET /api/tickets`, `/api/tickets/<id>` and `/api/tasks` list and read Tickets, `GET /api/health` reads the Health board, `GET /api/history` reads a conversation's entries, and `GET /api/entries` with `POST /api/entries/<id>` is the page's Extensions panel in its right-hand region (the left sidebar lists sessions, the right panel holds settings and visualization): it switches one settings entry's `enabled` and, when its package takes one, its `scope`, writes the file only after the boot's own check passes on a copy (the old file goes to `state/backups/` first), and asks the supervisor for a new process (after the same gate a code change passes), because which bundle an agent entry joins is fixed when Pivot opens; run without a supervisor, the change waits for the next start. Every extension entry that binds the `webhook` attach point gets its routes mounted at `/webhooks/<entryId><path>`, admitted as a push door (the extension authenticates its own sender; a `public` route cannot answer 2xx without a `VerifiedSender`). A request is admitted by one table (`server/admit.ts`): loopback or an allowed tailnet login for a person's route, an Origin on top for a write, and Tailscale Funnel for push routes alone. `server.enabled: false` means no server object is built at all, so nothing listens on the port, and `npm run status` prints `server: off`.

`npm run check:deps` enforces the boundaries (rules B1-B17 in `scripts/check-deps.ts`): the core and the extension API name no extension package (B1); the host's source imports no extension package, known by the name in each `extensions/*/package.json` or by the `@pivot/extension-` prefix, except one file and package named in [Extensions and code layout](#extensions-and-code-layout) (B2), and only the core's public entry (B10); extensions import only the extension API and host packages; no deployment ids or platform words outside their extension; nothing outside the core defines or writes Pivot's documents; one file opens `pivot.sqlite` (B3'); the literal `"operator"` source id lives only in the core's one-time migration (B11); the supervisor's own files import only `node:*` and each other (B12); the period tools stay in the core's reserved bundles (B13); the `/webhooks/` prefix is spelled in one file (B14); a tool package defines the tool its name promises (B15); no runtime import cycle links two modules (B16); and a name a canonical module exports (the extension API, the core API, ids and period tool names, the host's config, schema, home layout and supervisor protocol, listed in `CANONICAL_MODULES`) is declared nowhere else at top level, except the copies `CANONICAL_COPIES` lists with their reason (B17).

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

A Ticket's open period is one Durable task waiting on a latch. Its ID is deterministic. Tickets link to Threads by structure only: their Start Thread and Attached Threads.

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

The host composes the extensions from the settings file: each entry names a package, the host imports it by that name at run time, finds its `pivotExtension` definition, validates the entry's `settings` against the schema the extension supplies, and calls `create(settings, services)`. The core and the extension API name no extension and no platform field. The host's running process imports no extension statically; it names packages only as data, in the default entries it writes (`agent-entries.ts`) and its settings migration. B2's one exception is the offline `npm run prompts` command (`packages/host/src/prompts-cli.ts`), which imports `@pivot/agent-skills` to list the skills an Executor would get, a listing no extension interface exposes; it builds no extension and runs nothing a Ticket depends on.

An entry that fills the agent attach point carries one capability into Main's bundle or an Executor's conversation: a package holds either one tool, whose name its package name promises (`@pivot/tool-<name>` provides `<name>`, checked by `check:deps` rule B15, and `defineTool` from `@pivot/agent-kit` writes it), or several, one entry each — `@pivot/coding-tools` is the live multi-tool package, with five entries (`tool-bash`, `tool-read`, `tool-write`, `tool-edit`, `tool-codemode`) whose ids name their tools (a host test asserts it); the single-tool `extensions/tool-bash` package it replaced is deleted. A tool, task or prompt-section name two entries both contribute is refused at load, naming both. Period tools (`create_ticket`, `report`, the rest) stay in the core's own bundles, since only the core writes Pivot's documents. The host supplies the standard tool entries itself when the settings file names no entry with that id, so a deployment keeps today's tools without a line of configuration; `"tool-bash": {"package": "@pivot/coding-tools", "enabled": false}` is how one tool is switched off.

Runnable examples, numbered and commented step by step, show both sides of these seams with fakes at the edges: `packages/core/test/examples/` (a Pivot wired as the host wires it, and a Ticket from a person's message to Completed through the core API) and `packages/extension-api/test/examples/` (the smallest extension, its settings schema and `create`, and the contract it runs). Each prints what it does and runs with the unit tests.

## Operations

- **Host:** an always-on Mac; launchd keeps the supervisor running, and the supervisor runs Pivot, restarts it when it dies, and applies a change to the checkout while it runs: extension code by an in-process reload, anything else by swapping the process; sleep and automatic updates must not stop it.
- **Deploy:** `pivot install` and `pivot update` activate a versioned runtime artifact, not a checkout. The service follows `current`; instance state stays separate. See [Release and deploy](../environments.md#release-and-deploy) for verification, activation and rollback.
- **Directories:** `~/.pivot/bot/` (or `<PIVOT_HOME>/bot/`) for Main's side — the person's `config.json` and `AGENTS.md`, with machine-written `state/` (`pivot.sqlite`, `telemetry.sqlite`, `pivot.pid`, `logs/`, `backups/`) — and `~/.pivot/agent/` for the Executors' side (`AGENTS.md`, `.agents/skills/`, `tickets/<id>/`, `home/`). An old home stops with exit 78 and `npm run migrate -w @pivot/host`.
- **Settings:** `config.json`, the only deployment configuration; `PIVOT_CONFIG` overrides its path, and `PIVOT_HOME` moves the whole instance. Startup stops with exit code 78 and a path-named message when it is missing or invalid. `npm run setup -w @pivot/host -- <entryId>` writes an entry, never a secret.
- **Secrets:** a messenger token stays in agent-messenger's own store and the messenger extension reads it by bot ID on each open; model-provider logins are Pi's own, in `~/.pi/agent/auth.json`; Executor shells get a filtered environment.
- **Models:** providers are Pi's (pi-ai's built-in ones and Pi's `models.json`); `config.json` chooses the provider and model for the Main Session and for Executors (`models`), with a thinking level that defaults to medium. Startup fails, naming the settings path, when a chosen provider or model is unknown to Pi or its provider has no credential in Pi.
- **Telemetry:** one shared `TelemetryContext` passed to the Harness, so Durable spans, Pivot spans (`pivot.receive`, `pivot.route`, `pivot.deliver`, `pivot.ticket`, `pivot.outbox.send`, `pivot.extension.reload`) and pi-ai's model-request spans (`pi.ai.request` per request, `pi.ai.poll` per deferred poll, with `pi.ai.request.duration`, `pi.ai.tokens` and `pi.ai.cost`) share traces; stored with `chord/telemetry-sqlite` for 7 days. The model-request spans come from the host's wrapper (`packages/host/src/model-telemetry.ts`): pi-coding-agent's `ModelRuntime` passes no observer to pi-ai's stream, so it opens none itself.
- **The page:** the host's HTTP server serves the person's page itself (`server/assets.ts`'s static allowlist, from `server.staticDir`) alongside the API and the webhook routes: one process, one port. `@pivot/console` and the old Unix socket it talked to are gone (structure 11); the person reads and talks to Pivot only as an HTTP client of the server described above. Remote (Tailscale) access is wired, by the supervisor: with `server.tailscale.enabled` true it publishes the server on the machine's tailnet over Tailscale Serve (HTTPS, tailnet only, never Funnel, `packages/host/src/tailnet.ts`), removes the mapping when it stops, and hands the generation the resulting authority, whose tailnet `Door` (`server/admit.ts`) admits only an allowed login on that authority ([environments](../environments.md#remote-access)); `npm run status` prints `tailnet: on` for the login and port the settings name, or `tailnet: off` when they ask for none.
- **The page's layers:** the page is plain ES modules with no build step, in three layers under `server/static/`. `state/` holds the one store, the API client (the only code that calls `fetch` or opens an `EventSource`), the view the URL names (`#/main`, `#/all`, `#/ticket/<id>`) and the actions, with no DOM. `parts/` render into a box they are given (the transcript, the composer, the conversation list, the panel's sections) and never ask where they are placed. `shells/` hold one layout per device, desktop and phone, which place the parts and own navigation and nothing else. `app.js` picks the shell from the viewport's width (720 px and under is the phone) and swaps it live when the width crosses that line, keeping what is open, the drafts and the reading position in the store. `check:deps` rule B18 holds the layering: no part or state module imports a shell, the state imports only the state, and no shell names a network primitive.
- **The desktop frame:** `shells/desktop.js` lays the desktop out as an editor: a title bar (the one `h1`, the search entry, the frame's toggles), an activity bar, the primary sidebar (the Ticket list), the body (tabs over the open Ticket or All, and the Jobs, Models and Extensions panel under them), Main's sidebar opposite the primary sidebar, and a status bar, each a named landmark. Main's conversation and composer are mounted once, in its sidebar, and hiding it only hides that region, so its draft and scroll stay; the body's parts are taken down while Main is the open view, so no tab ever draws Main. The tabs are plain values in `state/tabs.js` (Main is never a tab) and are kept in `localStorage` as routes; the open tab is the URL's view. Under 1100 px (`NARROW_QUERY`) the two sidebars and a readable body do not fit side by side: the primary sidebar takes no column and lies over the body while opened (a shell-local state that never touches the stored wide-window choice), and Main's column narrows to `clamp(240px, 32vw, 380px)`. `packages/host/test/console-tabs.test.ts` holds the tab model and `packages/e2e/test/console/desktop.e2e.test.ts` the frame at 1440 and 1280 wide and the body's room at 800, 768 and 721.
- **Main enlarged:** `state.mainWide` spreads Main's sidebar over the body's grid columns (`style.css`, `[data-main-wide]`); the body stays laid out underneath, hidden and `inert`, so its tabs, drafts and reading positions are untouched, and the browser's scroll anchoring keeps Main's reading line through the width change. Only the person's button sets it, opening a tab or hiding Main clears it, and it is never stored: `state/frame.js` `firstScreen` sets it for a fresh open whose address names no view. The bottom panel lives in the body, so it and an enlarged Main exclude each other in `actions.js`: opening the panel shrinks Main, and enlarging Main closes the panel, so a panel that says it is open can be seen and used. The skip link lands where each shell's `content()` says, which is Main while it lies over the body. `console-state.test.ts` holds the frame state and `desktop.e2e.test.ts` the draft, reading line and tabs across enlarge and shrink, the panel opened from an enlarged Main by its toggle and by Ctrl+Period, and the skip link over an enlarged Main.
- **The phone frame:** `shells/phone.js` lays the phone out after prototype v15: a top bar (back to the list, the page's `h1`, the connection, the panel toggle), a narrow activity bar (the list, Main) and one screen to its right, the open conversation (a Ticket, All or Main) full screen. The list of conversations, with the search entry, lies over it as `state.phoneList`; opening anything clears it (`actions.open`), and the item under it is `inert` while it shows. The list's scroll position is kept by the shell, so Back returns to it. The panel covers everything under the top bar, and the activity bar and the screens are `inert` under it. The frame is fixed and sized to `visualViewport` (its height, shifted by its `offsetTop`), so the on-screen keyboard shortens the conversation and leaves the composer above it. Main fills the screen and has no Enlarge. The first screen of a bare address is `PHONE_FIRST` in `state/frame.js`, Main until decision D10 (#144) chooses between the Inbox and Main. `packages/e2e/test/console/phone.e2e.test.ts` checks it at 390×844 and 320×640 in light and dark.
- **The page's look:** `style.css` holds colour roles with a light and a dark set (the system picks), a five-step type scale, spacing in steps of 4 px, a target size (24 px, 44 px at phone widths) given to every control as a minimum, and one focus ring drawn inside the focused control (`outline-offset: -2px`), so no scrolling parent clips it. `packages/e2e/test/console/look.ts` measures these in the page (contrast against the painted backdrop, every rendered font size, every spacing value, every control's box, sideways overflow, running animations, headings, live regions, names) and `look.e2e.test.ts` runs it at 1440, 1280, 390 and 320 wide in light and dark, failing on the first element that breaks a rule. The page's words are Korean except Pivot's own nouns; ages and clock times come from `state/time.js`. One `role="status"` line, outside the shells, says what the last action did (`actions.announce`); nothing else on the page is a live region.
- **How a run is folded:** a run of steps is shut or open, as in Ultimate's console — shut draws one line carrying the counts, the first error's tool and output line, the newest thought's excerpt and the last `progress`; open draws one row per step, each card and thought starting shut, an errored card open. A run's own role sets its starting state (Main shut to one line, a Ticket's Executor open to one row per step), and a click on the run's own line toggles it, shut to open and back, in one click each way. Cards and thoughts inside an open run then open individually, on their own click, independent of the run. No state may hide an error or draw a thought as a bare label, and a run is labelled working only when its newest step is a tool call with no result. A row a person opened or shut by hand is kept for the session only, in `state.rowOverrides`, not in `config.json` or `localStorage`: it is a reading preference, not a deployment tunable, and it resets on reload. `packages/host/test/console-fold.test.ts` and `console-render.test.ts` assert the counts, the error at the shut level, the dropped whitespace-only thinking part, one card per step when open, and that a run's own line never opens the thought inside it.
- **24/7 basics in the 1st milestone:** external restart, Recovery with message catch-up, Main Session context management (compaction and read tools), Main Session turns that never block, and messenger connection status on the Health board.
- **Backup:** none during development.
