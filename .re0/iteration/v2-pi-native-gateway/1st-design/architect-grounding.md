# Grounding for the "1st milestone" Gateway design sketch

Greenfield TypeScript project. There is NO existing code to integrate with (all prior tracked files were removed). The surrounding system is the Pi package set, pinned at 1.4.0 (experimental APIs, breaking changes between minors).

## Read these first (all local, read-only)
- Requirements (정본): /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/re0-memo.md  (sections "현재 목표와 확정 요구", "1st: 대화와 작업 하나의 병행", "1st: 기본 관측성", "학습과 안티패턴")
- Candidate catalog + one proposed mapping: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/durable-structure.md (a PROPOSAL, not approved; part 1 = structure candidates A–E, part 2 = lead/lane mapping for the 2nd milestone)
- pi-durable 1.4.0 analysis: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/research/pi-durable-1.4.0.md
- Real package sources (types + README + CHANGELOG), unpacked npm tarballs:
  - /tmp/arch-1st/ground/earendil-works-pi-durable-1.4.0/package   (README.md 876 lines; dist/**/*.d.ts)
  - /tmp/arch-1st/ground/earendil-works-chord-1.4.0/package
  - /tmp/arch-1st/ground/earendil-works-pi-telemetry-1.4.0/package
- Reference-only (do not copy): a comparable single-agent system, github.com/jessfraz/agent, cloned at /var/folders/ld/xy9_7d2d6fq_zzwb_81tf5l80000gn/T/jfagent (README.md, docs/architecture.md). Its transferable ideas: single writer per store; stored records are intent+evidence, native handles re-verified before effects; unanswered effects are `uncertain` and never auto-replayed; events durably admitted then linked or dismissed with a reason; polling and judging in separate lanes; "worker finished" != "user's outcome resolved".
- Pi philosophy (the user always follows it): small core, features as plugins/extensions, add a responsibility only when actually needed, reuse Pi packages instead of reimplementing.

## Hard requirements (1st milestone, from the memo)
Gateway = a coworker-like conversational partner. Scenario: user chats, then says "아까 이야기한 Gateway 요구를 정리해서 초안 만들어줘" (hands off ONE task). While it works, chat continues. Required behaviors:
1. Context carries across chat; clear updates to ongoing-work conditions are applied; unknown facts are asked, never invented; never expands into external actions.
2. Conversation continuity: user can chat about other things during the task; on completion the Gateway tells the user FIRST, briefly, then delivers the result in conversation.
3. Progress reports: proactive on meaningful progress/blockage; also proactively checks real state after long silence. Distinguishes running / waiting-for-answer / blocked-or-failed / cannot-verify. No invented percentages, no empty "still working" spam. Interval is UNDECIDED.
4. Async questions: a question is left without requiring an immediate answer; work that can proceed without the answer continues; if it cannot, task is `blocked` with reason announced. "waiting for an answer" and "blocked" are different states. Daily chat continues. Answer resumes the blocked task. (How an answer is matched to a question is deliberately DEFERRED to implementation — do not design it deeply, but leave a seam.)
5. Direction change / cancellation from chat is applied to that task. A cancelled task's existing outputs may remain but the task never keeps running.
6. Restart continuity: user need not re-explain; unfinished task resumes; pending question wait persists; cancelled task is NOT restarted; reconnection/recovery is announced to the user.
7. Basic observability for the OPERATOR (not the user): (a) operations log (start/stop/reconnect/recover, error causes); (b) conversation log (user input, replies, proactive questions/reports/results); (c) task state + state-change history; (d) flow correlation input -> processing -> task -> response via IDs, with basic latency/errors via Pi telemetry. Logs/traces are NOT the source of truth for business state; trace existence never proves completion or durability. Format/location/retention/exporter are UNDECIDED.
8. Mandatory Pi packages: chord, durable, telemetry (uses beyond these are expected). Plugin structure is a MANDATORY property from day one (new features = plugins by default; core stays small). Exact core/plugin boundary is undecided — proposing one IS part of this design.

## Explicitly out of scope for 1st
External data tools (mail, docs, search), external calendar, multiple concurrent tasks, profiles / multiple bots / multi-agent operation, dashboards/external observability platforms/alerting, a lead–lane supervisor/verification protocol (that is the 2nd milestone; but do not paint the design into a corner where it cannot grow into it). The first input/output surface (Telegram/Discord/CLI/...) is UNDECIDED: keep it behind a narrow seam.

## Known Durable facts you can rely on (verify in the sources before depending on details)
- Harness owns conversations, tasks, docs (defineDoc, checkpointWhen required), scheduler, one commit queue, SQLite (WAL). Single process per storage. Input dedupe by requestId. Tasks have owner trees; background anchor pattern isolates a child from parent abort/idle. durable sleep (sleepUntil). onReport(error), restartLimit/parked/retryTask. HarnessOptions.telemetry. Display-only writes append without waking the model. Durable has NO concept of "waiting for user answer" and no roles. Extensions = tools/sections/hooks/wraps/tasks; only extension NAMES are stored, code must be re-installed on restart. External effects are not exactly-once.
- The proposal in durable-structure.md uses Main conversation + anchor-owned Work conversation + Reporter/Watchdog/Outbox background tasks + a `work.state` doc. This is ONE candidate; you are free to reject it.

---
# ROUND 2 — decisions made since the first round (these OVERRIDE conflicting text above)

User decisions (from conversation):
D1. Lead / Lane / Subagent in the 1st milestone: "lead does conversation, supervision and orchestration; the real work is done by a lane or subagent." The Lead (Main conversation) never does the work itself. There is NO single-model-call task, NO special "draft" work kind; "draft" was only an example request. The work is generic: whatever the lane (a Durable conversation with tools) does.
D2. Still ONE active job at a time in 1st (multiple concurrent jobs are out of scope), but keep keys/shape so it can lift.
D3. The 2nd-milestone verification protocol (lead sets verification criteria before dispatch; lane's "done" is only a verification request; lead verifies and asks for fixes) is NOT yet confirmed as 1st scope. Do not build it, but do not make it impossible: show where it would attach.
D4. Multi-bot future (3rd milestone, NOT built now): a default "chief-of-staff" bot plus specialist bots (e.g. infra monitoring). Bot = same core + different manifest (plugins, sources, authority, channel). Users may talk to specialist bots directly; a group-chat is imagined (undecided). Bots talk by a narrow message contract (handoff / report / escalate / ask), no shared stores, each bot is the single writer of its own storage. See /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/multi-bot-structure.md. REQUIREMENT for this round: the Lead<->Lane contract you design should be the SAME kind of contract a bot would use to hand off/report to another bot later, WITHOUT building any multi-bot machinery now (no registry, no bot manager, no group chat). State in one short section exactly what would change to get there.
D5. The Lane may in future be an EXTERNAL agent harness (Pi, Claude Code, Codex...). Do not build adapters; but keep the Lead<->Lane boundary narrow enough that a Durable-conversation lane and an external-harness lane are interchangeable behind it. Distinguish "Durable coordination state recovers" from "external harness execution recovers".
D6. Plugin structure is still mandatory from day one; core stays small; Pi philosophy governs.
D7. Out of scope still: external data integrations, dashboards, profiles/bot management, exact surface choice (keep behind Surface seam).
D8. Alert wording (template vs model-voiced), lane tool set, context passing (digest vs fork), silence interval: OPEN. Pick a default, mark it OPEN, make it swappable via plugin or policy.

PRIOR ART (round 1, you may reuse or reject; justify deviations):
- Synthesized round-1 sketch: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/sketch.ts and rationale.md (reducer-centric: one doc, applyWork, one Relay task kind, notices as model-less entries, cursor pump).
- Round-1 cross-judge findings on Durable API errors (already folded into that sketch): run settle values are "done"|"unanswered"; Tx.entry is a READ (writes = tx.appendEntry); outside commit read with Conversation.entries + page cursor (minEntryId inclusive); doc roots must be JsonObject => use `type`; never await runtime reads inside a commit callback; chord traceIn/withTelemetry import from @earendil-works/chord/context; Extension/ToolRegistration are objects; createSqliteTelemetry takes a DB handle.
- Also useful: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/durable-structure.md part 2 and the OMO session gateway idea (see re0-memo.md "구조 레퍼런스: OMO session gateway"): delivery receipts distinguish queued -> admitted -> applied / refused / uncertain, idempotency receipts, report/question/done outbox with ack cursor, reply tokens for questions. Reference for WHAT to distinguish, not to copy.


---
# ROUND 3 — "Durable-max" constraint (user decision: "pi-durable을 최대 활용하는 방향성으로 고려할 것")

Round 2 produced a synthesized BASELINE ("A"): message-contract-centric Lead<->Lane with its OWN ledger doc (gw.ledger: Msg log + Receipt list), a Lane port, and one Relay task kind. It is at /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/sketch.ts and rationale.md. Read both.

Observation that motivates this round: Durable ALREADY provides much of what A re-implements. Verify each in /tmp/arch-1st/ground/earendil-works-pi-durable-1.4.0/package (README + dist/**/*.d.ts), do not trust this list:
- Conversation inbox: submit() queues in docs["pi.inbox"], then "placed"; Submission status queued|placed|done, settle done|unanswered; whenBusy steer|followUp|reject; submission.abort() withdraws a queued item; requestId dedupe => these are NATIVE delivery receipts + idempotency.
- Writes: entries of only {kind,data} append at once, never queued, invisible to the model (a native way to push facts/notices into a conversation without waking it).
- Ownership tree + background boundary (anchor pattern, example 23), bottom-up abort, abort({background:true}), subagent tool pattern (child conversation owned by the tool task), idle semantics.
- Tasks: defineTask, phases/checkpoints, waiting state, sleepUntil (durable timers), crash-loop guard (restartLimit, parked, retryTask), onReport classification, task graph / inspect().
- Documents: defineDoc/defineDocFamily (session/conversation/task scope), commits as the single atomic unit, watch()/subscribeCommits.
- Telemetry: stored trace carriers on submissions/tasks, links, spans pi.durable.*; HarnessOptions.telemetry.
- Extensions: tools/sections/hooks/wraps/tasks, registry install/replace/uninstall, configure(tx, id, change) per conversation.

CONSTRAINT FOR THIS ROUND (D9): Maximize use of pi-durable. For EVERY responsibility, first ask "does Durable already do this?" and use it as-is. Introduce your own state/object ONLY where Durable cannot express it (state precisely which Durable feature you checked and why it is insufficient). Two ways to do one task is a red flag: if Durable has a mechanism, do not add a parallel one. Everything else from rounds 1-2 still holds (D1-D8: Lead/Lane/Subagent, no draft kind, one job, plugin-first, Surface seam, narrow Lead<->Lane boundary usable by an external-harness lane (D5) and later bots (D4), verification (D3) left out but with a visible attach point).

Your sketch MUST include a section "Versus baseline A": a table of every object/concept in A (Msg log, Receipt, foldJob, ledger.ts, Relay task, LanePort, notice entries, egress cursor, reconcile ...) -> what it becomes in your design (kept / replaced by a named Durable feature / dropped) and what is LOST or became harder (be honest: e.g. external-lane receipts, 'uncertain', bot-to-bot reuse, operator history). Also state how an EXTERNAL-harness lane plugs in when the Durable-native path is the default (D5), and whether Durable-max forces the Lead to know about Durable.


---
# ROUND 4 — consolidated, FINAL constraints (override everything above when in conflict)

The direction is settled; this round restructures it into a clean, implementable architecture (module boundaries, types, signatures, file layout, test seams). Do NOT reopen these decisions:

DECISIONS (user):
- Structure B, pi-durable maximum use. No gateway-owned state document. Job = Durable background task; Lane = conversation owned by the job task; Subagent = conversation owned by a lane tool task (foreground). Job state is a pure view over Durable records.
- ONE Lead conversation (chief-of-staff, whole context). Topic threads are routing keys only.
- Representative requests: research/analysis/transformation jobs (evidence: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/dori-usage-evidence.md). Concurrent jobs allowed; maxConcurrentJobs implemented, default unlimited. Fan-out with optional group label.
- Delegation carries done signals (file signals core; other kinds via plugin SignalChecker). Lane "done" is a CLAIM; a deterministic checker verifies; pass => done (tell first, then result); fail => results given to the Lead, the Lead model decides (revise or ask user). No automatic retry.
- Reporting: push AND pull. Push: job task is the only writer into the Lead; wake (input) for ask/blocked/verify_failed/failed; inform (model-visible write) for progress (coalesced: 1 per 15 min per job), done, cancelled; operator-only writes otherwise. Users also receive progress notices. Pull: job_status tool computes views from Durable.
- User input to the Lead uses whenBusy "steer" by default.
- /cancel command = cancel the LEAD's current run only (root.abort), handled in core without the model; report withdrawn queued inputs. Job cancellation = Lead tool cancel_job (model decides).
- Lead tools: hand_off, revise_job, answer_question, cancel_job, job_status. Lane tools: ask{blocking}, progress, claim_done (+ plugin tools e.g. subagent).
- Plugin-first, small core, Pi philosophy. First surface candidate: Discord threads. Observability: ops log, conversation log, job status + history, ID/trace correlation via Durable carriers; logs are not truth.

EXPERIMENT RULES (faux provider; code in /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/spikes, results in ../compare-A-vs-durable-max.md):
R1 terminate ends a run only if every call in the round terminates => blocked derives from an OPEN BLOCKING ASK ENTRY.
R2 a submit into the lane of a terminal job runs => tombstone lane (configure model:null) at done/failed/aborted; verified to hold across reopen; Durable has no harness-wide default model; lanes must be created with an explicit model (raw ownerless createConversation did not inherit it).
R3 long in-memory waits inside a phase get parked after 5 SIGKILLs (restart_limit) => watch by short durable sleeps.
R4 root.abort leaves background jobs alive but withdraws queued Lead inputs.
R5 steer during a Lead tool round joins that run; during a tool-less answer it is answered after.
R6 parallel lane tools appending kind/data-only entries mid-run do not break tool result order or model context; transcript order = commit order => key by call id.
R7 cost: 50 jobs @200ms polling = <8% CPU, no Lead latency impact, polling adds no rows; must read lane entries after a cursor, not the whole context.

BASELINE to restructure: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/sketch.ts and rationale.md (current synthesized B). Treat it as a draft, not a contract: improve module boundaries, naming, depth.

STILL OPEN (you must propose and defend one answer each, marked as proposal):
O1 Plugin loading: chord's PluginRef is Facet|string|URL; a plain GatewayPlugin object is not one. Use chord host/facets for plugins, or plain objects with chord only for Context/telemetry? Verify chord's API in /tmp/arch-1st/ground/earendil-works-chord-1.4.0/package.
O2 Lead context growth policy (compaction/reset) — minimal 1st answer.
O3 Lane context passing at hand_off (digest of last N Lead turns vs fork of the Lead).
O4 Where the deterministic checker runs commands safely (if at all in 1st).

REQUIRED OUTPUT SHAPE: module map with file layout (core vs plugins), dependency direction, public API (what a host imports, what a plugin author imports), type sketch, the job task phase machine, the Lead write policy table, test plan (pure tests vs Durable faux tests vs SIGKILL tests, mapping to R1-R7), and an implementation order (first vertical slice). Also screen against /Users/devkade/.agents/skills/architect/references/design-red-flags.md.


---
# ROUND 5 — fix verified design defects (override earlier text when in conflict)

BASELINE: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/sketch.ts + rationale.md (round-4 synthesis). INTERROGATE REPORT with verified, reproduced defects: /Users/devkade/.pi/agent/extensions/ragna-mode-experimental/.re0/iteration/v2-pi-native-gateway/1st-design/interrogate/report.md (repro scripts copied into your dir under ./repros/a1, a2, a3; run with: cd ./repros/aN && node <file>.ts).

NEW USER DECISIONS:
- /cancel command is OUT OF SCOPE for now (deferred). Remove it from the design. Defects F2 and F3 (both caused by root.abort in /cancel) are deferred with it. Do not design around them, but do not make a design that relies on root.abort of the Lead.
- Surface for 1st = Discord via agent-messenger BOT mode (DiscordBotClient/DiscordBotListener; reuse patterns from ~/.dori/discord-inbound.ts: owner/channel filter, ack reaction, backfill on reconnect). iOS app is 2nd (keep the Surface seam; note what the 2nd app would need, do not build).
- Keep the "gw." prefix.
- Role separation direction agreed: Lead and Lane are role definitions (model, instructions, tools) mapped onto Durable's per-conversation agent (pi.agent). Core fixes the invariants (Lead: only its 5 tools, no work tools; Lane: the 3 report tools always present). Skills/SOUL.md/memory: deferred; leave a seam (instructions/section) only.

DEFECTS TO FIX (all verified by reruns):
F1 finish = [Lead write done, Lead write result, commit(tombstone+terminal)] is not atomic with abortTask: user can hear "done" then the job ends "cancelled" (a1/t2.ts, a3/c1-c3.ts).
F4 steer merges two gw.user inputs (different Discord threads) into one run => both submissions share ONE answer EntryId; egress "answer to that input's thread, Outbound.id = EntryId" breaks (a2/f3.ts).
F5 tombstone (configure model:null) does not stop an in-flight lane run: a tool executed after the terminal commit (a1/t4.ts). finish neither aborts nor waits for the lane; verify does not require the lane idle.
F6 a revise placed after a claim is ignored: the stale claim is verified, the job completes, the revise run is cut, nobody tells the Lead (a3/d1.ts).
F7 after a failed verify + revise, a lane that stops without a new claim shows "running" (rule uses "no claim anywhere" instead of "no claim since last Down") (a3/h1.ts).

DESIGN QUESTION TO SETTLE (propose and defend; user has not decided): RESULT DELIVERY. Today done/result are inform writes delivered to the user directly by egress (template + raw result). Alternative: wake the Lead with the verified result and let the Lead (CoS) tell the user "done" first and deliver the result in conversation (raw result preserved as file/attachment link). Interacts with F1 (who/what ends the job and in which order). Consider also cancelled/recovered.

PROOF REQUIREMENT: for each defect, your fix must be demonstrated by a run: adapt the corresponding repro in ./repros into a prototype of YOUR fixed design step (pi-durable 1.4.0 + faux provider, Node 24: node file.ts) and show the output now matches the intent. Put prototypes in ./proofs/. If a fix cannot be proven with Durable as-is, say so and mark it UNPROVEN.

