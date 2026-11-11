# Roadmap

Planning is tracked here until the 1st milestone starts; GitHub issues are created only then. Design: [architecture overview](architecture/overview.md). Terms: [GLOSSARY.md](../GLOSSARY.md).

## Milestones

- **1st: talk, hand over work, and run several at once.** Conversation-driven requests in Discord and Slack server channels; concurrent Tickets; progress, questions, and Blocked; direction changes and stopping; Recovery; basic observability; Watchdog.
- **2nd:** external-harness and pi-coding-agent Executors; Fan-out (direct delivery) as an option; Eval, Gate, and observe mode for work nobody addressed to Pivot; GitHub and other integration Sources with Followed Threads; delegation criteria, context hand-off, repeated-failure limits, priorities; a dedicated iOS app.
- **3rd:** independent Pivots per profile, several bots, bot-to-bot contracts, Watchdog L2 and an operations bot, long-term memory.

## Experiment: fan-out (branch `experiment/superagent-fanout`)

The 2nd milestone lists Fan-out as an option. Before it is planned as milestone work, the experiment in [.re0/iteration/v3-superagent-fanout/plan.md](../.re0/iteration/v3-superagent-fanout/plan.md) tests whether Pivot keeps the promises ADR [0002](adr/0002-all-input-goes-through-the-router.md) buys, when a follow-up in a Ticket's Thread goes straight to its Executor behind a `routing.fanout` switch that is off by default. It starts with a model, then code, then an A/B. Its finding is written there, not here, and either result leaves this roadmap as it is.

**Decision: `routing.fanout` stays off by default.** The experiment's report ([report.md](../.re0/iteration/v3-superagent-fanout/report.md)) lists the gain (fewer Main turns and tokens), the one rule that closed the release class, and two costs that remain: a stop waits for the Executor's current turn, and a cancel the Executor takes itself ends the Ticket as `dropped`, which can be reopened. The branch was merged into `main` with the flag off.

**Known limit, found on row F4d of the queue:** a restart with `routing.fanout` turned off between the crash and the reopen returns early out of `completeFanoutHandovers` (`recovery.ts`) and leaves a pending fan-out hand-over stranded in `TicketThreadsDoc.pending` for as long as the switch stays off. Turning the switch off mid-flight is not yet a supported transition; see the F4d row in [queue.md](../.re0/iteration/v3-superagent-fanout/queue.md) for the exact line and reproduction conditions.

## Experiment: codemode in the Executor Session

`executors.builtin.codemode.enabled` adds codemode to the Built-in Executor as its own extension. Its behaviour is proved: across a `kill -9` inside a script the outward guarantees hold and no nested call repeats, a stop ends the script, and one script's bookkeeping is about 344 bytes. The A/B ([report](../.re0/iteration/codemode-ab/report.md)) shows completion unchanged on both sets, one turn saved in thirteen on short Tickets and none on long ones (a shell loop already batches), and about 1 116 tokens of extra prompt on every request — the tool declaration plus a section that re-declares each tool as TypeScript for scripts.

**Decision (the operator's call, 2026-11-10): on in the Built-in Executor with a section budget of 0, off in Main** (`packages/host/test/compose.test.ts` pins the Executor default; `packages/core/test/codemode-main.test.ts` covers Main with it off and on). The evidence argued for off in both: re-measured with the zero budget, codemode still costs +18% to +42% of the prompt and saves no turn. The reason is mechanical: the model already batches independent tool calls in one turn, `bash` batches anything a shell can express, and the read tools return pages — so a script has no loop left to collapse, and its section adds about 1 100 tokens (Executor) or doubles the prompt (Main). Revisit only with a dependency-chain fixture or an extension tool `bash` cannot batch (MCP, 2nd milestone).

## 1st milestone slices

Each slice ends with a story a person can try. Nothing goes into the core unless a slice needs it.

| Slice | What you can see when it is done | Core | Extensions | Check |
|---|---|---|---|---|
| S0 | (experiments) remaining assumptions confirmed | core interface shape | | see open items |
| S1a | Hand over one piece of work in a Discord channel and get the result | receive (dedup, Thread, Disposition), createTicket (deterministic ticketId, Ticket task, latch, Start Thread, ack), report(ready) → seal → Completed, reply with receipts, core tools as a Durable extension (tool and host paths share one commit body), non-blocking Main Session turns (triggers submitted with `whenBusy: "followUp"`, replies through a `reply` tool), telemetry | messenger (Discord: receive, reply, open Ticket thread and read earlier messages through thin REST helpers inside the extension, Health entry from connection events), Executor (Durable conversation, self-check, filtered shell env), fakes; extension registry on Chord v2 (`chord/next`, `registryReader`) | core tests pass with fakes; a repeated createTicket yields one Ticket |
| S1b | Hand over the same work in Slack | none (goal) | messenger (Slack) | attaches with no core change, via hot reload |
| S2 | Kill Pivot on the server and the work and messages continue | resume interrupted Assignments, reconcile receipts | history catch-up (the extension keeps per-Thread cursors; agent-messenger does not replay missed messages), launchd setup | repeated kills send no duplicates; seals hold |
| S3 | Two pieces of work at once | almost none | | one Ticket's abort never spreads |
| S4 | Follow-ups apply, ended work resumes, links from elsewhere reach the Ticket | candidate lookup + `deliver`, Resume, Attached Thread | messenger reference extraction | |
| S5 | Leave a question and keep working | Attention, Blocked, Idle, stage table | | the three states are distinct |
| S6 | Stop or retry work | stop (task abort + conversation abort + seal), retry (new Assignment) | | stopping a resumed Ticket really stops it |
| S7 | Pivot reports stalled work and broken connections first | none (goal) | timer Source, Watchdog | attaches with no core change |
| S8 | Answers "what's the status?" and finds "that task from earlier" | stage reads, Main Session read tools, IDs in relay cards | Health board reader | context holds over long runs through compaction |

Order: S0 → S1a → S1b → S2 → S3 → S4 → S5 → S6 → S7 → S8.

## State, 2026-11-04

Done and committed, each with the deterministic behaviour tests its Check column asks for: S0, S1a, S2, S3, S4, S5, S6, S7, S8. `npm run typecheck`, `npm test` (1118 pass, 1 skip: a contract case for an adapter without the optional hook) and `npm run check:deps` all exit 0, and the SIGKILL layers pass: `test:kill` 175, `test:concurrent` 25, `test:follow` 100, `test:attention` 65, `test:stop` 80, `test:watchdog` 40, `test:compaction` 25.

Settings are done as well: `~/.pivot/bot/config.json` is the one deployment file, extensions export a `pivotExtension` definition with their own settings schema, the host composes from it, `npm run setup` replaces the old provision script, and `check:deps` enforces the boundary rules B1 to B7. No real network call was made for any of it; the setup command has not been run against the real Discord API.

Not done:

- **S1b (Slack):** skipped at the owner's decision; no Slack token is configured. The `SourceContext` seam S2 added already serves it.
- **The S1a live Discord check:** `packages/e2e/live/discord-live.ts` is written and the bot can reach the test channel, but the check needs a person to post an addressed message, which has not happened yet. Nothing about the live path is proven.
- **Model evaluation runs:** the three harnesses (`packages/e2e/eval/{routing,questions,status}`) pass their dry self-checks; no run against a real model has been made.
- **Live deployment:** `packages/host/launchd` is written but never installed, and `npm start` has not been run against Discord.

## State, 2026-11-05: the core needs no extension

Delivered:

- A source with no messenger is answered in the Main conversation, with no Receipt and no thread.
- The core has a built-in Executor, so Pivot runs Tickets with no extension. Executors are chosen per Ticket, and the `executor-durable` extension is gone.
- The core builds the Watchdogs' reader. Boundary rules B9-B10 keep Pivot's documents and the core's internals inside the core.
- The operator server: a local socket (`operator.sock`) over the core API for talking to Main and following conversations.
- SIGKILL suites `test:builtin`, `test:executors` and `test:operator` join the earlier seven. `test:builtin` was later folded into `test:operator`: same five kill points on the same no-extension path, and the operator suite also proves the socket's dedupe.

Not done:

- The live Discord path has not been re-run after these changes, and the running daemon's `config.json` still names the removed Executor extension.
- The operator server has no client UI yet.
- `docs/architecture/figures/13-code-layout.svg` is stale until it is re-rendered from its `.mmd`.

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

- **S0 experiments:** done; six spikes passed review (see `.re0/iteration/v2-pi-native-gateway/1st-design/spikes/s0/README.md`). Settled: core tools and host code share one commit body, and the duplicate check runs before `Conversation.submit`; triggers are submitted with `whenBusy: "followUp"` and replies go through a `reply` tool, because under `steer` two Threads shared one answer entry; on a storage failure the host reopens the same file, calls `resume()`, and resubmits with the same `requestId`; extensions register through Chord v2 (`@earendil-works/chord/next`) and `registryReader`; the messenger extension fills agent-messenger gaps with thin REST helpers (Discord: thread from a message, history cursors; Slack: `oldest`). Still unconfirmed: whether a repeated `requestId` alone prevents a duplicate `createTicket`; when two busy-time triggers share one request; whether a failed commit was applied after reopen; the esbuild plugin build path and real file-edit reload; agent-messenger versions after 2.34.0; whether the Discord listener exposes a connection-state getter.
- **Credentials:** a Slack bot token and app token are not configured yet; the Discord bot "Pivot" is.

## Deferred

- **S9 retention policy:** an extension with a fixed core slot (what may be deleted, invariants, the delete command). Confirmed against pi-durable 1.5.0 (S0 E5): `Storage` has no delete method and only documents can be retired (`retireDoc`); deleting rows directly would break fork ancestry reads, compaction head markers, creation-order scans, and ownership references. Start from hiding records in the Pivot index and archiving whole session files; check the CHANGELOG again when S9 starts.
- **Artifact reference keys** linking messages that mention a Ticket's outputs.
- **Executor isolation** beyond the filtered shell (separate OS user or container).
- **Backups.**
