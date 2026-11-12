# Pivot architecture overview

This is the current design. Terms follow [GLOSSARY.md](../../GLOSSARY.md); the reasons behind hard-to-reverse choices are in the commit history (`git log`; the old decision records are at the `adr-archive` tag); the build order is in [docs/roadmap.md](../roadmap.md). The 1st milestone is implemented except slice S1b (Slack) and the live Discord check; the code lives in `packages/` and `extensions/`. The decision log and evidence (research notes, spikes) live under `.re0/`.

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
| Pivot core | 8 entry points: `receive`, `createTicket`, `deliver`, `reply`, `report`, `stop`, `retry`, `read`. Only glossary terms cross it; idempotency and error behaviour are part of it (a repeated `createTicket` for the same Trigger returns the same Ticket; `deliver` to an ended Ticket resumes it; a stopped Ticket refuses) | Uses pi-durable directly; storage varies only inside Durable (`MemoryStorage` in tests, SQLite in production) |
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
- **Running an Assignment** is an Executor's capability. The core has its own built-in Executor (reserved id `builtin`): a durable conversation owned by the Ticket's task, with the coding tools and the filtered shell environment (only an allowlist of variables reaches a shell). Executor extensions add more, and Main picks one per Ticket through `create_ticket` or `retry_ticket`. `executors.default` in `config.json` chooses the default; without it the built-in Executor is the default.
- **Watchdogs** get a scoped read of the core (health, open Tickets, a thread's Tickets, a Receipt) built by the core, not the host.

Every caller outside the core uses one core API (`packages/core/src/api.ts`): `receive`, `createTicket`, `deliver`, `reply`, `report`, `progress`, `stop`, `retry`, `handback`, `read`, `entries`, `watchEntries`, which reads and follows the Main conversation or a Ticket's Executor conversation, and `setAgent`, which sets one conversation's model and thinking level. Main's tools, the host and the operator server all go through it.

<<<<<<< HEAD
The **operator server** is a host feature, not a plugin: a Unix socket at `~/.pivot/bot/state/operator.sock` (mode 0600; for another machine, forward it with `ssh -L`). It speaks length-prefixed JSON frames with a `hello` version check and offers `chat.say`, `chat.deliver`, `chat.history`, `chat.follow`, `agent.settings`, `agent.configure`, `agent.catalogue`, `tickets.list`, `tickets.get`, `tasks.inspect` and `health.read`. `chat.say` becomes a Trigger from the `operator` source, which has no messenger, so Main answers in its own conversation and the client reads it through `chat.follow`. `chat.deliver` hands a Trigger straight to one Ticket's Executor with no Main turn, and the three `agent` calls read and set a conversation's model and thinking level, clamped against the model registry Pi knows. It is on unless `config.json` says `"operator": {"enabled": false}`.
||||||| 288dd5d
The **operator server** is a host feature, not a plugin: a Unix socket at `~/.pivot/bot/state/operator.sock` (mode 0600; for another machine, forward it with `ssh -L`). It speaks length-prefixed JSON frames with a `hello` version check and offers `chat.say`, `chat.history`, `chat.follow`, `tickets.list`, `tickets.get`, `tasks.inspect` and `health.read`. `chat.say` is its only write: it becomes a Trigger from the `operator` source, which has no messenger, so Main answers in its own conversation and the client reads it through `chat.follow`. It is on unless `config.json` says `"operator": {"enabled": false}`.
=======
The **operator server** is a host feature, not an extension: a Unix socket at `~/.pivot/bot/state/operator.sock` (mode 0600; for another machine, forward it with `ssh -L`). It speaks length-prefixed JSON frames with a `hello` version check and offers `chat.say`, `chat.history`, `chat.follow`, `tickets.list`, `tickets.get`, `tasks.inspect` and `health.read`. `chat.say` is its only write: it becomes a Trigger from the `operator` source, which has no messenger, so Main answers in its own conversation and the client reads it through `chat.follow`. It is on unless `config.json` says `"operator": {"enabled": false}`.
>>>>>>> main

`npm run check:deps` enforces the boundaries (rules B1-B10 and B15 in `scripts/check-deps.ts`): the core and the extension API name no extension; the host imports no extension statically and only the core's public entry; extensions import only the extension API and host packages; no deployment ids or platform words outside their extension; and nothing outside the core defines or writes Pivot's documents; a tool package defines the tool its name promises.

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

The host composes the extensions from the settings file: each entry names a package, the host imports it, finds its `pivotExtension` definition, validates the entry's `settings` against the schema the extension supplies, and calls `create(settings, services)`. The core, the extension API, and the host name no extension and no platform field.

An entry that fills the agent attach point carries one capability into Main's bundle or an Executor's conversation: one tool per package (`@pivot/tool-<name>` provides the tool `<name>`, checked by `check:deps` rule B15), written with `defineTool` from `@pivot/agent-kit`. A tool, task or prompt-section name two entries both contribute is refused at load, naming both. Period tools (`create_ticket`, `report`, the rest) stay in the core's own bundles, since only the core writes Pivot's documents. The host supplies the standard tool entries itself when the settings file names no entry with that id, so a deployment keeps today's tools without a line of configuration; `"tool-bash": {"package": "@pivot/tool-bash", "enabled": false}` is how one tool is switched off.

## Operations

- **Host:** an always-on Mac; launchd keeps the supervisor running, and the supervisor runs Pivot, restarts it when it dies, and applies a change to the checkout while it runs: extension code by an in-process reload, anything else by swapping the process; sleep and automatic updates must not stop it.
- **Deploy:** prod runs from its own checkout pinned to a release tag; `scripts/deploy.sh <tag>` checks out the tag, runs `npm ci`, migrates the settings keys that moved, runs `npm run check` and `check-config`, backs up `config.json` and `pivot.sqlite`, restarts the LaunchAgent and waits for `pivot: open`, and rolls back on any failure. Recovery continues the work after a restart or a swap; an extension change reloads in place. While it switches the checkout, deploy.sh holds the supervisor's pause marker. Environments: prod (default `~/.pivot`), dev and lab (`PIVOT_HOME=<dir>`, run by hand, own bot or none).
- **Directories:** `~/.pivot/bot/` (or `<PIVOT_HOME>/bot/`) for Main's side — the operator's `config.json` and `AGENTS.md`, with machine-written `state/` (`pivot.sqlite`, `telemetry.sqlite`, `operator.sock`, `logs/`, `backups/`) — and `~/.pivot/agent/` for the Executors' side (`AGENTS.md`, `.agents/skills/`, `tickets/<id>/`, `home/`). An old home stops with exit 78 and `npm run migrate -w @pivot/host`.
- **Settings:** `config.json`, the only deployment configuration; `PIVOT_CONFIG` overrides its path, and `PIVOT_HOME` moves the whole instance. Startup stops with exit code 78 and a path-named message when it is missing or invalid. `npm run setup -w @pivot/host -- <entryId>` writes an entry, never a secret.
- **Secrets:** a messenger token stays in agent-messenger's own store and the messenger extension reads it by bot ID on each open; model-provider logins are Pi's own, in `~/.pi/agent/auth.json`; Executor shells get a filtered environment.
- **Models:** providers are Pi's (pi-ai's built-in ones and Pi's `models.json`); `config.json` chooses the provider and model for the Main Session and for Executors (`models`), with a thinking level that defaults to medium. Startup fails, naming the settings path, when a chosen provider or model is unknown to Pi or its provider has no credential in Pi.
- **Telemetry:** one shared `TelemetryContext` passed to the Harness, so Durable spans and Pivot spans (`pivot.receive`, `pivot.route`, `pivot.deliver`, `pivot.ticket`, `pivot.outbox.send`, `pivot.extension.reload`) share traces; stored with `chord/telemetry-sqlite` for 7 days.
- **Console:** `@pivot/console` (`node packages/console/src/main.ts`, or `npm run console`) is a separate, read-only-plus-say process for watching Main and every Executor conversation live and talking to Main from a browser. It never opens `pivot.sqlite`; it reaches Pivot only through the operator Unix socket, the same protocol described above. It binds to 127.0.0.1 only and has no token: a local request must carry a loopback `Host` (`127.0.0.1:<port>` or `localhost:<port>`, which stops DNS rebinding), and its one write route (`POST /api/say`) also needs its own loopback `Origin`. A process running as the operator could already reach the operator socket, so a token would guard nothing more. A message from a Ticket view is sent to Main prefixed `[re: ticket <id>]`, never addressed to the Ticket directly, so Main always decides whether to deliver it onward. Its port and whether it publishes on the tailnet come from `config.json`'s `console` block (`loadConsoleConfig` in `@pivot/host`, read by the host boundary and never by the host itself, which never starts the console); CLI flags (`--port`, `--tailscale`, `--no-tailscale`, `--allow`, `--socket`) override the settings. `console.tailscale.enabled` (off by default) additionally publishes it on the operator's Tailscale tailnet over HTTPS: it reads `tailscale status`/`serve status`, adopts or creates a Serve mapping on its own bound port, and tears it down on close; a remote request (one carrying Tailscale Serve's forwarding headers) is admitted only when Host and a present Origin match the registered tailnet authority and Serve's own `tailscale-user-login` header names an allowed login (`console.tailscale.allow`, default the machine owner). `packages/console/src/tailnet.ts` carries the status model and the pure admission check. Every home (PIVOT_HOME) picks its own `console.port`, since the default (4780) is the same for all of them; the page itself always names its Pivot (`GET /api/access`'s `identity`: `instance` from `config.json`, `home`, `defaultHome`), with a distinct accent when it is not the default home, so two consoles are never mistaken for each other. The console runs always under its own LaunchAgent (`npm run console:launchd -- install --yes`, or with `PIVOT_HOME` set for another home; `packages/console/src/launchd-cli.ts`, `launchd-identity.ts` and `packages/console/launchd/ai.pivot.console.plist.in`, modeled on the bot's own): the default home keeps the fixed label `ai.pivot.console`, which `scripts/deploy.sh` restarts alongside a Pivot deploy, while any other home is labeled `ai.pivot.console.<instance>` from its own `config.json` and writes its own `bot/state/logs/console.{out,err}.log`.
- **24/7 basics in the 1st milestone:** external restart, Recovery with message catch-up, Main Session context management (compaction and read tools), Main Session turns that never block, and messenger connection status on the Health board.
- **Backup:** none during development.
