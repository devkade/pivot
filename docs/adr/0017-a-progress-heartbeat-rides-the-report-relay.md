# A progress heartbeat rides the Report relay

> Answers the question a silent Ticket raises: what is it doing now? An Executor Session can say so cheaply, the core throttles it, and the Main Session passes it on through the path it already has for a Report.

Before this, a Ticket could work for tens of minutes without a word. The only signal was the Watchdog's notice after 30 minutes of silence, and it could not say what the session was doing: the last thing a person saw was the start notice. The `progress` Report state already existed and was already relayed, but sending a Report is a decision a model makes rarely, and nothing limited how often one could arrive.

An **Executor Session now has a `progress` tool** with three plain fields: `step`, `detail` (the last command, or what it found) and `blocker` (what a long step waits on). The core turns one into a Report with state `progress` and relays it, so nothing new carries text to a Thread and no new way of addressing the Main Session exists. Because it is a Report, a heartbeat is durable before it is visible (it becomes the Ticket's `latestReport`), a restarted Main can still answer "what is it doing?" from `read_ticket` or `list_tickets`, and the Watchdog's stall clock moves with it: a Ticket that heartbeats is alive, and one that goes quiet after a heartbeat is exactly the Ticket worth noticing.

Two rules keep the Thread readable:

- **Only when the step changed.** The core stores the step/detail/blocker it last relayed and compares the words, not the clock. Repeating "running the tests" is not news.
- **At most one every three minutes.** A heartbeat inside the window is dropped, and nothing is written: what a person reads is the last relayed step, at most one window old. The window is a constant in the core, not a setting; Pivot's settings carry counts and sizes, never timings.

Reusing the Report state has one consequence that had to be fixed in the same change: the self-check loop asks "did this run report?" to decide whether to nudge a session that ended without a result. A heartbeat must not answer that question, or a session that says "testing" once would never be asked for its result. The core now counts only a Report that answers the run (any state except `progress`).

## Considered Options

- **A new message path and its own stored document**: a second kind of input to the Main Session, a second text template, a second place a restart has to read. It buys a clearer separation, but Main then needs a new rule for a new tag, and the two paths can drift. The Report state that already exists is what "still working, nothing decided" means.
- **An automatic heartbeat from the session loop**: the loop knows when a run starts and ends, and nothing about the step between them. Its heartbeats would repeat "running", which the start notice already says. The words only exist inside the model's own context, so the model has to be the one to speak.
- **The core samples the conversation's last tool call**: fully automatic and genuinely informative, but it needs a timer in the core, a conversation-to-Ticket lookup on every tick and a new sampler to test. This is the next step if the tool proves too easy for a model to forget, and it would store the same document this change already reads.
- **A web view of live progress**: a page reading the stored heartbeat would be thin, since the record is durable and already read by `list_tickets`. It is not built: it adds a served surface, its lifecycle and its own proof, and the Ticket's ask was the loop from session to Thread. The stored `latestReport` is the input such a page would read.

## Consequences

- A model can still forget to call it. The tool's description asks for a call at the start of a run, before a long step and whenever the step changes; if that proves unreliable, the sampler above is the fix, not a longer description.
- Skipping writes means a changed step inside the window is lost rather than queued. The alternative, storing it without relaying, would make the status surface fresher than the Thread, two answers to "what is it doing?"; one answer, at most three minutes old, is easier to trust.
- The pinned wording changed with this decision: one appended bullet in `main.md` (what a `progress` Report means to Main), the new tool description, and the handshake with the self-check's `reported` flag. No model evaluation was run on the new sentence; it is an addendum in the shape of the existing Report bullets, and the pinned hashes are updated in the same commit ([ADR 0013](0013-instructions-are-ordered-layers-and-the-core-layer-is-never-replaced.md)).
- The Watchdog needed no logic change: a `progress` Report already restarts its stall clock and a stalled notice already prints `last_report: progress: <step>`. Its notice text is unchanged by this decision.

Evidence: `packages/core/test/progress.test.ts` (a step relayed, a repeated step and one inside the window dropped, the elapsed time on the second heartbeat, and a heartbeat followed by a run that ends without a report still nudged), `node packages/core/test/progress-demo.ts` (the same loop printed end to end: the thread, the stored latest report, `list_tickets`, and the report that ends it), and `npm run typecheck` / `npm run check:deps`. The ACID side of "durable before visible" is the core's existing Report commit, not new code.
