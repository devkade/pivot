# Pivot

Pivot is an always-on agent that talks with people through messengers, hands the work they give it to isolated sessions, and reports progress and results back in the same conversation. The name is pi + bot.

## Structure

**Pivot**:
The whole always-on agent: talking with people, routing work, running it, and watching over itself.
_Avoid_: Ragna, Super-agent, Gateway

**Router**:
The layer of Pivot that receives every message, finds which Ticket it belongs to or turns it into a new Ticket, and sends replies back. It is built to run 24/7 and stays reachable while Executor Sessions come and go and while Pivot restarts. It covers both the deterministic part and the Main Session.
_Avoid_: Gateway, Router layer, lead

**Main Session**:
The single long-lived session inside the Router that handles every interaction with people. It creates Tickets, replies, and stops work, but never does the work itself and never judges whether work is complete.
_Avoid_: Lead, lead agent, orchestrator, Router (when meaning only the Main Session)

**Executor**:
What runs a Ticket's Assignments. Pivot always has its Built-in Executor and may have more from extensions; each Ticket runs on one chosen Executor and keeps it across restarts.
_Avoid_: execution layer, lane runner

**Built-in Executor**:
The Executor Pivot carries itself, used when no other Executor is chosen. With it, Pivot runs Tickets with no extension installed.

**Capability**:
Something Pivot can do only when an extension or Pivot itself provides it, such as carrying text to a Thread or running an Assignment.
_Avoid_: feature flag, permission

**Executor Session**:
An isolated session that runs one Ticket. It receives the inputs the Router hands it, checks for itself whether the work is complete, and sends Reports.
_Avoid_: lane, lane agent, lane supervisor, worker

**Subagent**:
A sub-agent an Executor Session splits work off to. It reports only to its own Executor Session.

**Extension**:
A replaceable unit that fills one or more Attach points and so adds a Capability to Pivot. Extensions are installed and selected by name, swapping one never changes the core, and Pivot runs with none. One extension may fill several attach points: the Discord messenger is inbound and outbound at once.
_Avoid_: extension, 플러그인

**Attach point**:
Where an Extension attaches to Pivot. See `packages/extension-api/src/attach-points.ts`.
_Avoid_: slot, hook, role

**Durable extension**:
pi-durable's own term for a bundle of tools, tasks and prompt sections an extension contributes at the agent attach point.

**Entry**:
One extension's line in the settings file: an id, the package that provides the extension, and its settings. Other entries refer to it by that id (a Watchdog's `notify`).
_Avoid_: extension id, instance (that word names a Source's instance)

**Settings**:
The deployment values in `~/.pivot/bot/config.json`, and within an Entry its `settings` slice, which the extension's own schema validates. A setting never holds a secret: a messenger names its bot by ID, and a model choice names a provider whose key is in `auth.json`.
_Avoid_: config (when it would blur with Pi's config), environment variables

**Prompt**:
The text Pivot writes for a model to read before it acts: the core's own Main and Executor texts, every tool description, and the sentence cards Main and the Executors read. See `packages/core/prompts/` and `packages/core/test/prompt-files.test.ts`.
_Avoid_: system prompt, instruction, instruction file

**Prompt layer**:
One piece of the prompt Main or an Executor Session starts with, written by the person rather than by Pivot. See `packages/core/src/api.ts`.
The two files the host reads for a role, `bot/AGENTS.md` and `agent/AGENTS.md`, are the person's customization of their own instance and never where Pivot's own behaviour is written: a rule only they state is not Pivot's (`packages/core/test/product-rules.test.ts`).
_Avoid_: instruction layer, prompt file, system prompt override

**Provider credential**:
A model provider's login or key, kept by Pi: in `~/.pi/agent/auth.json` under the provider's id, or as an `apiKey` in Pi's `models.json`. Pivot stores none; a messenger's token stays in agent-messenger.
_Avoid_: token (for a messenger bot's secret), extension credential

**Sidecar**:
An Extension that runs as its own process beside Pivot instead of inside it: the supervisor starts it next to Pivot and restarts it, so it outlives a Pivot crash, and it reaches Pivot only through the server, like any other client. An extension that runs inside Pivot's process, at an Attach point, is the default and needs no word (where one is needed: attached). Sidecar names where an extension runs, never what it does: the Watchdog is a sidecar, and its name stays Watchdog.
_Avoid_: package extension, function extension, tool extension (Tool and agent function already mean other things)

**Watchdog**:
A Sidecar agent session, beside Pivot's process and started by its supervisor, that watches whether Pivot is running properly and whether work has silently stalled, judges with a model, files issues, recovers infrastructure and tells the person. It survives Pivot's death; the supervisor restarts mechanically and never judges.

**Schedule**:
A time the person set, kept by the schedule extension, that wakes one existing Ticket (or Main) when the time comes. It fires, it never creates work: a fire is "look at that again", not a new Ticket and not an approval. Its own words are the grammar a person speaks, its own store is where it lives, and the core knows nothing about times.
_Avoid_: cron, timer, routine, job (a Schedule is none of these: no cron syntax, no fixed interval as a concept, and a job is something else in Pivot)

**Health board**:
The observation surface built by each part of Pivot writing its status into its own entry only.
_Avoid_: 관측면, health surface

## Console

For names of on-screen locations and their UI Pattern Atlas counterparts, see [Console UI names](docs/architecture/console-ui-names.md).

## Messages and conversations

**Source**:
The read side of an external event stream such as a messenger. It decides what forms one Thread and keeps track of how far it has read.
_Avoid_: adapter, input

**Trigger**:
One immutable event produced by a Source, usually a single message.
_Avoid_: input, event, message (when naming the unit inside Pivot)

**Thread**:
A time-ordered stream of Triggers that a Source groups together, such as a Discord thread, a Slack thread, or a reply chain.
_Avoid_: conversation (when it could be confused with the Main Session conversation), channel, topic

**Channel**:
The write side of a Thread. See `packages/extension-api/src/channel-api.ts`.
_Avoid_: outbox (when meaning the Channel)

**Receipt**:
The record of one outgoing message through a Channel: the text, the Thread, the attempts, and its status. See `packages/core/src/api.ts`.
_Avoid_: message (when naming the record), delivery record

**Disposition**:
The record of how one Trigger was handled. See `packages/core/src/api.ts`.

## Work

**Ticket**:
One piece of work a person handed over. See `packages/core/src/docs.ts`.
_Avoid_: lane, job, task, 작업 (when naming the unit)

**Ticket display id**:
The readable alias of a Ticket's id, `T-<n>`. See `packages/core/src/ticket-names.ts`.
_Avoid_: ticket name (that is the title), id (unqualified, when the display id is meant)

**Workspace**:
The git repository a Ticket works in, named by the Main Session in `create_ticket` from what the person's request points at. See `packages/core/test/ticket-workspace.test.ts` and `packages/host/test/workspace.test.ts`.
_Avoid_: lane, project (for this)

**Plan Ticket**:
A Ticket whose only deliverable is a plan rather than the work, opened when a request is too large to state the steps of or its pieces' independence is unclear. Its Executor writes no code and reports one table: step, branch, scope (files or areas), depends on, done when. The Main Session then opens the independent rows as Tickets in one turn and holds each dependent row until its prerequisite has merged. A convention, not a core object: nothing in the core starts a Ticket when another ends, so the waiting is Main's to keep. Named in `packages/core/prompts/main.md` and `packages/core/prompts/executor.md`.
_Avoid_: plan mode, DAG, task graph

**Assignment**:
One attempt by the Executor to run a Ticket. See `packages/core/src/assignment.ts`.
_Avoid_: attempt, lane run

**Subscription**:
The link between a Ticket and a Thread. See `packages/core/src/docs.ts`.
_Avoid_: 구독 테이블

**Start Thread**:
The Thread a Ticket started in. See `packages/core/test/ticket-start.test.ts`.
_Avoid_: ack, start notice (the core-posted `On it:` line they named is gone)

**Attached Thread**:
A Thread linked to a Ticket later because a message pointed at that Ticket explicitly. See `packages/core/src/docs.ts`.

**Resume**:
An ended Ticket reopening because a person spoke in one of its linked Threads. See `packages/core/src/deliver.ts`.
_Avoid_: revive, reopen, 재오픈, 되살리기

**Recovery**:
Pivot continuing its work from where it was cut off after it went down and came back. See `packages/core/src/recovery.ts`.
_Avoid_: resume (when it could be confused with a Ticket's Resume), 재개, 재시작 연속성

## Reports and endings

**Report**:
What an Executor Session sends the Main Session about its work. See `packages/extension-api/src/report.ts`.
_Avoid_: 중간 보고 (this product does not use the name), status notice, notification

**Report surface**:
The A2UI v1.0 messages a Report carries: its summary, evidence and optional show-me parts. The report and interview
catalogs, the wire types and the gate a stored surface is read through are `@pivot/a2ui` (report and interview); the
reserved catalog ids and the caps are `packages/extension-api/src/surface.ts`.
_Avoid_: A2UI card (when it means the whole Report), widget

**Progress**:
The Report an Executor Session sends through `progress({ text })` when it has something meaningful to present, never a step or a timer. See `packages/core/src/progress.ts`.
_Avoid_: 중간 보고, status update, heartbeat, memo (when it means a file the Ticket writes)

**Ready**:
The completion report an Executor Session sends after checking the work itself. See `packages/extension-api/src/report.ts`. A Ticket with a done-when check is measured before that report is recorded, and what Pivot measured rides in its evidence.
_Avoid_: verified, 검증 통과, 완료 주장 (when it implies a judgment follows)

**Done-when check**:
One shell command a Ticket may carry (`create_ticket`'s `doneWhen`), run in the Ticket's own directory before a Ready report is recorded: it measures, is attached as evidence, and never keeps a Ticket open. See `packages/core/src/done-check.ts`.
_Avoid_: acceptance criteria, 완료 조건 (when it means a person's or Main's reading rather than one command)

**Idle**:
A Report state with no open question and nothing blocking, where there is simply nothing to do until the next message or a background result arrives.
_Avoid_: waiting

**Attention**:
A question attached to a Ticket that is waiting for a person's answer. Work that does not need the answer continues.
_Avoid_: 답변 대기, waiting

**Blocked**:
A Ticket state where nothing more can happen until a person does something. It is not the same as Attention.
_Avoid_: 막힘 (when it also covers Attention)

**Completed**:
The outcome of a Ticket that ended with a Ready report.

**Dropped**:
The outcome of a Ticket that ended because there was nothing for a person to act on, such as an issue that does not reproduce or is already fixed.
_Avoid_: cancelled, 취소

**Stopped**:
The outcome of a Ticket a person stopped. See `packages/console/src/state/outcome.ts`.
_Avoid_: cancelled (when it could be confused with Dropped), aborted

## Terms not used yet

These terms have fixed meanings. When the matching capability is introduced, use them exactly as defined here.

**Eval**:
The admission review that decides whether a Trigger nobody addressed to Pivot should start new work. It is not a completion check.

**Gate**:
The deterministic first stage of Eval. It decides who may start work and at what strength.

**Mandate**:
The authority to do a piece of work: its basis and scope. Once set it never changes; only a person stopping the work withdraws it.

**Policy**:
A versioned rule describing when work may start.

**Fan-out**:
Delivering a new Trigger in a linked Thread straight to the Ticket's Executor Session without going through the Main Session. Not used in the 1st milestone, where every input goes through the Router.
_Avoid_: pass-through, 후속 직결

**Followed Thread**:
The Thread of something a Ticket produced (for example a pull request). When that Thread closes, the Ticket ends.

**Context Thread**:
A Thread linked only for reference. Its messages are delivered but do not resume the Ticket.

**Correlation**:
The relation between Threads that arises when one Trigger belongs to several Threads. It adds context only and never routes.
