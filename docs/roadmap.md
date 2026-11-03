# Roadmap

Planning is tracked here until the 1st milestone starts; GitHub issues are created only then. Design: [architecture overview](architecture/overview.md). Terms: [GLOSSARY.md](../GLOSSARY.md).

## Milestones

- **1st: talk, hand over work, and run several at once.** Conversation-driven requests in Discord and Slack server channels; concurrent Tickets; progress, questions, and Blocked; direction changes and stopping; Recovery; basic observability; Watchdog.
- **2nd:** external-harness and pi-coding-agent Executors; Fan-out (direct delivery) as an option; Eval, Gate, and observe mode for work nobody addressed to Pivot; GitHub and other integration Sources with Followed Threads; delegation criteria, context hand-off, repeated-failure limits, priorities; a dedicated iOS app.
- **3rd:** independent Pivots per profile, several bots, bot-to-bot contracts, Watchdog L2 and an operations bot, long-term memory.

## 1st milestone slices

Each slice ends with a story a person can try. Nothing goes into the core unless a slice needs it.

| Slice | What you can see when it is done | Core | Plugins | Check |
|---|---|---|---|---|
| S0 | (experiments) remaining assumptions confirmed | core interface shape | | see open items |
| S1a | Hand over one piece of work in a Discord channel and get the result | receive (dedup, Thread, Disposition), createTicket (deterministic ticketId, Ticket task, latch, Start Thread, ack), report(ready) → seal → Completed, reply with receipts, core tools as a Durable extension, non-blocking Main Session turns, telemetry | messenger (Discord: receive, reply, open Ticket thread, earlier messages, Health entry), Executor (Durable conversation, self-check, filtered shell env), fakes; plugin registry on Chord | core tests pass with fakes; a repeated createTicket yields one Ticket |
| S1b | Hand over the same work in Slack | none (goal) | messenger (Slack) | attaches with no core change, via hot reload |
| S2 | Kill Pivot on the server and the work and messages continue | resume interrupted Assignments, reconcile receipts | history catch-up, launchd setup | repeated kills send no duplicates; seals hold |
| S3 | Two pieces of work at once | almost none | | one Ticket's abort never spreads |
| S4 | Follow-ups apply, ended work resumes, links from elsewhere reach the Ticket | candidate lookup + `deliver`, Resume, Attached Thread | messenger reference extraction | |
| S5 | Leave a question and keep working | Attention, Blocked, Idle, stage table | | the three states are distinct |
| S6 | Stop or retry work | stop (task abort + conversation abort + seal), retry (new Assignment) | | stopping a resumed Ticket really stops it |
| S7 | Pivot reports stalled work and broken connections first | none (goal) | timer Source, Watchdog | attaches with no core change |
| S8 | Answers "what's the status?" and finds "that task from earlier" | stage reads, Main Session read tools, IDs in relay cards | Health board reader | context holds over long runs through compaction |

Order: S0 → S1a → S1b → S2 → S3 → S4 → S5 → S6 → S7 → S8.

## Test layers

1. **Behaviour tests** with the pi-ai faux provider: scripted Main Session and Executor responses, assertions on what is visible outside the core interface (messages sent, Ticket stages, Disposition). Deterministic; run on every change. Every adapter passes the same contract tests.
2. **Model evaluation** with the real model through opencodex: a fixed set of scenes, scored as rates because results vary.
3. **Live channel checks** in Discord and Slack test channels, only after the user approves.

| Slice | Behaviour | Model evaluation | Live channel |
|---|---|---|---|
| S0 | spike code | | |
| S1a | core with fakes; Discord adapter contract | | Discord at the end |
| S1b | Slack adapter contract; core unchanged | | Slack (once credentials exist) |
| S2 | SQLite with repeated kills | | |
| S3 | concurrent Tickets | | |
| S4 | candidates, deliver, Resume, Attached Thread | Main Session routing accuracy | |
| S5 | Attention, Blocked, Idle stages | Executor question and Blocked habits | |
| S6 | stop, retry, stopping a resumed Ticket | | |
| S7 | Watchdog with no core change | | |
| S8 | stage reads, read tools | status answers, finding old work | |

## Open items

- **S0 experiments:** submit batching during a turn; reopening after a storage error; exposing core commands as Durable extension tools; filling agent-messenger gaps inside the plugin (Discord: thread from a message, history cursors; Slack: `oldest`); a storage-level approach for retention.
- **Credentials:** a Slack bot token and app token are not configured yet; the Discord bot "Pivot" is.

## Deferred

- **S9 retention policy:** a plugin with a fixed core slot (what may be deleted, invariants, the delete command). Durable has no API to delete conversations, entries, or tasks.
- **Artifact reference keys** linking messages that mention a Ticket's outputs.
- **Executor isolation** beyond the filtered shell (separate OS user or container).
- **Backups.**
