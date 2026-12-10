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
The single long-lived session inside the Router that handles every interaction with people. It creates Tickets, replies, and stops work, but never does the work itself and never judges whether work is complete (the core judges a Ready report against the plan card's criteria; Main only reads the result).
_Avoid_: Lead, lead agent, orchestrator, Router (when meaning only the Main Session)

**Executor**:
What runs a Ticket's Assignments. Pivot always has its Built-in Executor and may have more from extensions; each Ticket runs on one chosen Executor and keeps it across restarts.
_Avoid_: execution layer, lane runner

**Built-in Executor**:
The Executor Pivot carries itself, used when no other Executor is chosen. With it, Pivot runs Tickets with no extension installed.

**Capability**:
Something Pivot can do only when an extension or Pivot itself provides it, such as carrying text to a Thread or running an Assignment. When a capability is missing, Pivot shows it as a state instead of failing; with no way to carry text to a Thread, the Main Session answers in its own conversation.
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
Where an Extension attaches to Pivot. There are five, named in code by `ATTACH_POINTS`/`AttachPoint`, one per entry in `extensions.<id>.provides`. **Trigger**: turning outside input into Triggers for the Router (a messenger's receiving side). **Channel**: carrying Pivot's text out (a messenger's sending side). **Webhook**: a route on Pivot's server an outside system POSTs to. **Executor**: running a Ticket's work. **Agent**: tools, prompt sections and subagents for Main or an Executor. Beside them sit two judgement places with one judge each: the start judge (does an unaddressed message start work) and the completion judge (has a bound outside object finished). The interface an extension implements at an attach point is named `<Point>API` (`TriggerAPI`, `WebhookAPI`); a judge is `<Decision>Judge` (`StartJudge`, `CompletionJudge`); what an entry's `create` returns, one or more of the five plus the judges, is `ExtensionAPIs`. The split into five lands with structure issues 04, 06, 07 and 08; today's code still has the fused messenger (`TriggerAPI`/`ChannelAPI` alias the same object).
_Avoid_: slot, hook, role

**Durable extension**:
pi-durable's own term for a bundle of tools, tasks and prompt sections an extension contributes at the agent attach point. It names the library API only (`defineExtension`, the `DurableExtensions` Chord token); everywhere else the word Extension means Pivot's own unit.

**Entry**:
One extension's line in the settings file: an id, the package that provides the extension, and its settings. Other entries refer to it by that id (a Watchdog's `notify`).
_Avoid_: extension id, instance (that word names a Source's instance)

**Settings**:
The deployment values in `~/.pivot/bot/config.json`, and within an Entry its `settings` slice, which the extension's own schema validates. A setting never holds a secret: a messenger names its bot by ID, and a model choice names a provider whose key is in `auth.json`.
_Avoid_: config (when it would blur with Pi's config), environment variables

**Prompt**:
The text Pivot writes for a model to read before it acts: the core's own Main and Executor texts, every tool description, and the sentence cards Main and the Executors read. Each one is a prose file under `packages/core/prompts/` (the Watchdog's notice sentence under `extensions/watchdog/prompts/`), pinned by hash in the test that also says which text reaches which role, so wording never sits as a string literal inside code.
_Avoid_: system prompt, instruction, instruction file

**Prompt layer**:
One piece of the prompt Main or an Executor Session starts with, written by the person rather than by Pivot. The core's own prompt text is the first layer and is never replaced; the host appends an environment layer it generates, and the role's own `AGENTS.md` (`bot/AGENTS.md` for Main, `agent/AGENTS.md` for an Executor). The core takes the appended layers as one string per role (`mainPromptSuffix`, `executorPromptSuffix`). A Ticket with a Workspace adds its repository's `AGENTS.md` files to its own Executor's prompt.
_Avoid_: instruction layer, prompt file, system prompt override

**Provider credential**:
A model provider's login or key, kept by Pi: in `~/.pi/agent/auth.json` under the provider's id, or as an `apiKey` in Pi's `models.json`. Pivot stores none; a messenger's token stays in agent-messenger.
_Avoid_: token (for a messenger bot's secret), extension credential

**Sidecar**:
An Extension that runs as its own process beside Pivot instead of inside it: the supervisor starts it next to Pivot and restarts it, so it outlives a Pivot crash, and it reaches Pivot only through the server, like any other client. An extension that runs inside Pivot's process, at an Attach point, is the default and needs no word (where one is needed: attached). Sidecar names where an extension runs, never what it does: the Watchdog is a sidecar, and its name stays Watchdog.
_Avoid_: package extension, function extension, tool extension (Tool and agent function already mean other things)

**Watchdog**:
A Sidecar agent session, beside Pivot's process and started by its supervisor, that watches whether Pivot is running properly and whether work has silently stalled, judges with a model, files issues, recovers infrastructure and tells the person. It survives Pivot's death; the supervisor restarts mechanically and never judges.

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
The write side of a Thread. Acknowledgements, replies, results, and notices go out through it. A Channel declares its `textLimit` — `{ max, unit }`, how much text one message carries and in which unit the platform counts it (code units, code points, bytes) — and cuts a longer text with the shared `splitText`; the core always hands over the whole text, and the Channel keeps its own send loop, nonces and in-doubt lookup.
_Avoid_: outbox (when meaning the Channel)

**Receipt**:
The record of one outgoing message through a Channel: the text, the Thread, the attempts, and its status. `pending` means the Channel has not confirmed it and the outbox will retry; `sent` and `gone` are final; `failed` means every attempt was used and the answer reached no one, which the Health board reports as `core/answer-not-delivered:<messageId>`.
_Avoid_: message (when naming the record), delivery record

**Disposition**:
The record of how one Trigger was handled: whether it was filtered, sent to the Main Session, or delivered to a Ticket.

## Work

**Ticket**:
One piece of work a person handed over. After it ends, it can be resumed when a person speaks again in its Thread.
_Avoid_: lane, job, task, 작업 (when naming the unit)

**Ticket display id**:
The readable form of a Ticket's id: two English words of the title, kebab-cased, then the id, such as `fix-bug-f672de30a9f95887`. The slug is worked out once, when the Ticket is created, and stored on its record, so editing a title later never renames a Ticket someone already mentioned. Words that name nothing (`the`, `please`) are skipped, so `Fix the bug in the login form` gives `fix-bug`; when the title is in another language the Main Session passes the same name in English (a `slug`), because only a model can translate. A title with no English words and no `slug` (a Korean title alone, Chinese, emoji) leaves the bare id rather than a romanization. The title itself is the person's own language and names the messenger's Thread. Everything a person or the Main Session reads shows this form, and the tools take either it or the bare id; records, tasks, Receipts, Thread keys and work directories keep the bare id. Pinned by `packages/core/test/slug.test.ts`, `packages/core/test/create-ticket.test.ts` and `packages/core/test/read-ids.test.ts`.
_Avoid_: ticket name (that is the title), id (unqualified, when the display id is meant)

**Workspace**:
The git repository a Ticket works in, named by the Main Session in `create_ticket` from what the person's request points at. The Ticket gets its own worktree of it, `<work directory>/<repository name>` on a new branch (`pivot/<display id>` unless the person names one) from the remote's default branch, fetched first, and its Executor starts there with the repository's `AGENTS.md` files in its prompt. The repository's own checkout is never switched. Pinned by `packages/core/test/ticket-workspace.test.ts` and `packages/host/test/workspace.test.ts`.
_Avoid_: lane, project (for this)

**Plan Ticket**:
A Ticket whose only deliverable is a plan rather than the work, opened when a request is too large to state the steps of or its pieces' independence is unclear. Its Executor writes no code and reports one table: step, branch, scope (files or areas), depends on, done when. The Main Session then opens the independent rows as Tickets in one turn and holds each dependent row until its prerequisite has merged. A convention, not a core object: nothing in the core starts a Ticket when another ends, so the waiting is Main's to keep. Named in `packages/core/prompts/main.md` and `prompts/executor.md`.
_Avoid_: plan mode, DAG, task graph

**Assignment**:
One attempt by the Executor to run a Ticket. A new one starts when the Ticket is first handed over, retried, or resumed.
_Avoid_: attempt, lane run

**Subscription**:
The link between a Ticket and a Thread. One Ticket can link to many Threads and one Thread to many Tickets.
_Avoid_: 구독 테이블

**Start Thread**:
The Thread a Ticket started in. It is linked together with the Ticket and cannot be unlinked. Creating a Ticket posts nothing in it: `create_ticket`'s result tells the Main Session the Ticket's id, title and Thread, and Main's own reply there is the first message a person reads. Only when nothing at all reaches the Thread within a minute does the core post one fact-only line, `ticket <id> opened: <title>` (the opening line), so a person is never left with an empty Thread; that line going out means Main's run failed to answer, and the host logs `pivot: ticket unanswered`. Pinned by `packages/core/test/ticket-start.test.ts`.
_Avoid_: ack, start notice (the core-posted `On it:` line they named is gone)

**Attached Thread**:
A Thread linked to a Ticket later because a message pointed at that Ticket explicitly. Similar topics alone never create one.

**Resume**:
An ended Ticket reopening because a person spoke in one of its linked Threads. It stays the same Ticket and continues the same Executor Session's context. A Ticket a person stopped never resumes.
_Avoid_: revive, reopen, 재오픈, 되살리기

**Recovery**:
Pivot continuing its work from where it was cut off after it went down and came back. People do not have to explain again, and stopped Tickets do not restart.
_Avoid_: resume (when it could be confused with a Ticket's Resume), 재개, 재시작 연속성

## Reports and endings

**Report**:
A status notice an Executor Session sends to the Main Session. Its state is one of progress, idle, ready, blocked, failed, or dropped.
_Avoid_: 중간 보고 (when used without this format)

**Report surface**:
The A2UI messages a Report carries: its summary, evidence and optional show-me parts, lowered by the core at commit
time into a fixed component order, and drawn by the console. A surface outside the console's catalog falls back to the
whole summary and evidence. An older `picture` is lowered on read.
_Avoid_: A2UI card (when it means the whole Report), widget

**Progress**:
What an Executor Session sends the Main Session while it works, through one `progress` tool. As a heartbeat it says the step it is on, the command behind it, how long its Assignment has run, and what a long step waits on: at most one reaches the Thread every fifteen minutes, as an interim report, and only when the step changed. With its optional `note` it is a news report — the brief's premise turned out wrong, a partial result is already usable, the work will take far longer than expected, a risky step is next — and that reaches the Thread at once, as something to pass on in one or two sentences, bounded to twelve per period and 600 characters, with the same words twice refused. Either form rides the Report relay as a Report with state `progress`, so the Main Session passes it on in the Ticket's Thread; it answers nothing, ends nothing, and never counts as the result.
_Avoid_: 중간 보고 (when it means a Report that decides something), status update, memo (when it means a file the Ticket writes)

**Ready**:
The completion report an Executor Session sends after checking the work itself. If the Assignment started with a plan card, the core always judges the card's criteria and records them (card statuses, ledger, completion). A required `unmet` criterion decides the completion by default (`runtime.planGate: "required"`): it keeps the period open and returns its id, statement and observed reason to the Executor (up to `planRetryLimit` returns, default 2, then the Inbox). Only an instance that sets `"off"` completes anyway and carries the failed criteria as `unverified` on the outcome and in the reads. A required `owner` criterion left `pending` holds the completion until a person judges it: the Ticket waits in attention with one Inbox question per criterion (`C<id> 확인 필요`, carrying the card's evidence and the Executor's report evidence), and the person's 확인 or 거절 on the console's card decides it — confirm records the completion, reject returns the Report with the person's reason under the same retry rules. An uncheckable `pending` criterion (no working directory, a check the core cannot run) and a non-required owner criterion never block; both mark the completion `unchecked`. `waived` criteria never block. A Ticket whose Assignment had no card ends as before, without a judgement.
_Avoid_: verified, 검증 통과, 완료 주장 (when it implies a judgment follows)

**Idle**:
A Report state with no open question and nothing blocking, where there is simply nothing to do until the next message or a background result arrives. If a question is waiting for an answer, the state is not Idle.
_Avoid_: waiting

**Attention**:
A question attached to a Ticket that is waiting for a person's answer. Work that does not need the answer continues.
_Avoid_: 답변 대기, waiting

**Blocked**:
A Ticket state where nothing more can happen until a person does something. It is not the same as Attention.
_Avoid_: 막힘 (when it also covers Attention)

**Completed**:
The outcome of a Ticket that ended with a Ready report the core accepted. With a plan card, the judgement always ran and its result is recorded: criteria it could not check are listed on the outcome as `unchecked`. With the default `runtime.planGate: "required"` a failed required criterion never completes; only an explicit `"off"` completes and lists them as `unverified`.

**Dropped**:
The outcome of a Ticket that ended because there was nothing for a person to act on, such as an issue that does not reproduce or is already fixed. A person's next message can resume it.
_Avoid_: cancelled, 취소

**Stopped**:
The outcome of a Ticket a person stopped. It never resumes.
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
