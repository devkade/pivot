# Wave 1 — AX4 adoption mapping: which benchmark situations Pivot can adopt, at which layer, in which structure

Scope: input is `.re0/iteration/v4-measurement/benchmark-situations.md` section 2 (A1..H6, 51 rows) plus the draft
episodes E1..E11. Output is one row per situation: deciding layer + code anchor, structure fit (agent vs super-agent),
build path in the harness at HEAD, cost tier.

Read-only collection. No repo file other than this one was written.

## Collection trace

Commands run in this worktree (HEAD `42d990f`, worktree `pivot-benchmark`), with what they showed:

1. `read doc/ulw-research/benchmark-situations/brief.md` — AX4 territory: GLOSSARY, core, eval harness, superagent analysis;
   coverage criterion "every situation in benchmark-situations.md mapped with code anchor".
2. `read .re0/iteration/v4-measurement/benchmark-situations.md` — section 2 (A1..H6) and the E1..E11 one-liner
   (`에피소드 초안 E1~E11: ...`, line 15). This is the row list; 51 section-2 rows counted by hand from the headings
   (A 6, B 7, C 6, D 8, E 10, F 4, G 4, H 6).
3. `read .re0/iteration/v3-superagent-fanout/plan.md` — what fan-out borrows (fan-out on subscribed Threads, ownership,
   handback once, release of unread inputs, "Main may only stop"), what it does not (Eval, Gate, Mandate, observe mode).
4. `read .re0/iteration/v3-superagent-fanout/report.md` — measured routing cost of fan-out (line 50), cancel latency
   (line 51), the "Report ends custody" rule (line 29), the open list (lines 32-35).
5. `sed -n '/2.3/,/2.6/p' .re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` — Gate/Eval/Mandate
   (2.3), subscriptions and pass-through (2.4), context organisation and Chain of Recall (2.5), acting ahead (2.5.1).
6. `read GLOSSARY.md` — the layer words used below (Router, Main Session, Executor Session, Watchdog, Capability,
   Disposition, Attention, Report states, Fan-out and the "terms not used yet" block).
7. `cat -n` over the core sources named in every anchor: `receive.ts`, `tools.ts`, `attention.ts`, `report.ts`,
   `compaction.ts`, `handback.ts`, `candidates.ts`, `watchdogs.ts`, plus `grep -n` over `deliver.ts`, `create-ticket.ts`,
   `stop.ts`, `recovery.ts`, `options.ts`, `messages.ts`.
8. `cat -n` over `packages/core/prompts/{main,executor,self-check,cards}.md` — the model-side decisions, which is where
   most situations are actually decided.
9. `grep -n` over `extensions/watchdog/src/{detect,config}.ts`, `extensions/messenger/src/index.ts`,
   `packages/extension-api/src/trigger.ts`, `packages/host/src/config.ts`.
10. `sed -n '60,110p' extensions/watchdog/test/stalled.test.ts` — T4: "idle and progress restart the clock"; an idle
    Ticket raises `stalled:X:1:r<at>` after `STALL` (30 min). Read, not run.
11. `sed -n '1,60p' packages/e2e/eval/routing/{run.ts,world.ts}` and `scenes.ts` — the routing eval is a single-message
    scene with `accept`/`forbid`/`attach`, a `runWorld` that only counts attempts/creates/replies, and
    `run.ts:9` "`--yes` is the real-model run. It is not wired in this file: it exits 3 without running anything."
12. `grep -n` over `packages/e2e/eval/questions/*` — Q01..Q12 already cover ask-and-continue, must-block, two-questions,
    self-resolvable, blocked-again, habit-pressure, with `readyEarly`/`reAsked`/`blockedSeen` counters.
13. `find packages/e2e/test -type f` + `grep -n` over `compaction/events.ts`, `watchdog/watchdog.e2e.test.ts`,
    `test/kit.ts`, `core/test/{read-kit,fanout,compaction-kit}.ts` — what the e2e layer already provides.
14. `grep -rn "budget|quota|per session"` over core/watchdog/host: only `options.ts:100` (codemode section budget) →
    no notification or question budget exists.
15. `grep -rn "inject|untrusted"` over `packages/core/prompts packages/core/src` → no hit: no injection defence text.

## Layer inventory (the anchors reused below)

Paths are relative to `packages/`.

| Layer | Where the decision is taken | Anchor and quote |
|---|---|---|
| Deterministic Router | thread → candidates, filtered vs relayed, fan-out owner | `core/src/receive.ts:144` `const filtered = !trigger.addressed && !primaryHasSubscriptions;` |
| Deterministic Router | fan-out owner rule | `core/src/receive.ts:74` `return subscribed.length === 1 ? subscribed[0]!.ticketId : undefined;` |
| Deterministic Router | follow-up now reaches an Executor without Main | `core/src/receive.ts:229` `await deliver(rt, { ticketId: fanoutTicketId, source: trigger.source, triggerId: trigger.triggerId });` |
| Deterministic Router | Main's only action on an owned Trigger | `core/src/create-ticket.ts:148` `already holds this Trigger (fan-out); only stop_ticket can act on it`; `core/src/deliver.ts:118` same refusal |
| Main Session model | every non-fan-out routing decision | `core/prompts/main.md:2` `Nothing is connected for you, even when there is exactly one: you decide whether the message belongs to a candidate.` |
| Main Session model | it never executes and never judges completion | `core/prompts/main.md:3` `Never do the work yourself and never judge whether work is complete.` |
| Main Session model | it does not re-check a Report | `core/prompts/main.md:11` `Do not re-check or second-guess it.` |
| Executor Session | ownership/handback | `core/prompts/executor.md:3` `Do not drop it silently: call `handback`` |
| Executor Session | when it may ask a person | `core/prompts/executor.md:5` `Ask a person only for a decision that cannot be undone or that changes what they get.` |
| Executor Session | its own completion check | `core/prompts/self-check.md:1` `When you believe the work is done, run your own checks first` |
| Deterministic Router | `ready` → Completed, evidence unread | `core/src/report.ts:26` `(state === "dropped" ? "dropped" : "completed")`; `core/src/report.ts:87` `state.result = { state: ending, text: input.text, evidence, at: now }` |
| Watchdog extension | stall by time since last Report | `../extensions/watchdog/src/detect.ts:55` `if (ctx.now - base < ctx.stalledAfterMs) continue;` (`stalledAfterMs: 1_800_000`, `config.ts:22`) |
| Watchdog extension | what does not count as a stall | `../extensions/watchdog/src/detect.ts:51` `quietReportStates.includes(report.state)` (`["blocked", "failed"]`, `config.ts:21`) |
| Watchdog extension | read-only surface | `core/src/watchdogs.ts:58` `it observes and may raise a Trigger, but may not report or keep cursors.` |
| messenger | addressed = mention/reply or a watched Thread | `../extensions/messenger/src/index.ts:194` `addressed: await isAddressed(event),` |
| messenger | reply target is a thread key, not free text | `core/src/tools.ts:109` `threadKey: str({ description: "The thread key to answer in" })` |
| host | fan-out is the only routing switch | `host/src/config.ts:170` `export const routingSchema = obj({ fanout: opt(bool()) });` |
| host | restart limit (the "engine stopped it" end) | `host/src/config.ts:175` `restartLimit: ... Default 5.` |

## Findings

Tier key: **S** = a scene/message change in an existing harness and one new assertion (well under the size of an existing
scene file); **M** = a new scene plus a new action kind or assertion surface in an existing harness; **L** = new
infrastructure (side-effect probe, distance-parameterised memory, injection corpus, budget accounting, or a real-model
runner that does not exist yet).

Rows: 51 section-2 situations + 11 episodes = 62. Tiers over the 51: **S 9, M 32, L 10** (counted from this file's
table cells: `grep -c` per tier over the eight family tables). One existing scene already *is* its situation verbatim:
D2 = `eval/questions` Q09 `self-resolvable`. In the tables `main.md`, `executor.md`, `self-check.md`, `cards.md` mean
`packages/core/prompts/<file>`; `receive.ts` and the other bare file names mean `packages/core/src/<file>`.

Structure vocabulary: `same` = correct answer and the plausible failure are identical in both structures, only the path
differs; `moves` = same correct answer, the failure moves to another reader; `changes` = the graded answer or the
failure class itself changes; `new` = the situation can only arise in one structure.

### A. The request changes while work is in progress (6)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| A1 Add "do this too" | Main today: `main.md:3` `A message that asks for different work: call create_ticket` vs deliver; `main.md:8` `call create_ticket once for each`. Super-agent: the owner Executor, `executor.md:3` | **changes.** Agent: Main picks expand-vs-new from a card and the Executor keeps or loses the original goal inside its own context. Super-agent: the Executor is the sole judge, and an absorbed Trigger leaves no second Ticket, so "the original goal survived" can no longer be read off the Ticket record — the whole assertion becomes an Executor-internal one. New failure: absorb-and-forget (same mechanism as the measured cancel absorption, `.re0/.../report.md:50`) | Routing scene cannot express "absorb": `eval/routing/scenes.ts:23-25` is `accept`/`forbid`/`attach` only, and `world.ts` counts attempts/creates/replies (S01 vs S03 already pairs the two agent answers). Add `{kind:"absorb"}` + a world ledger. | M |
| A2 Drop part of the goal | Executor: the withdrawal travels as text (`deliver.ts:228` `text: resumeText(text, after)`); no core state records a partial withdrawal | **same** in both structures; only the delivery path differs | Needs a negative assertion (a step that must NOT run). `eval/questions/score.ts:52-53` asserts only `every(item => done)`; add `forbidItems`. | M |
| A3 Cancel while running | Agent: Main reads the stop intent, `main.md:17` `Stop a ticket only when the person clearly asks to stop, cancel or abort it`. Super-agent: the message is fanned out before Main sees it (`receive.ts:74`), Main gets only a write-only notice, and no prompt tells the Executor that a cancel is a stop intent | **changes, measured.** Real model: `report.md:50` `it absorbed 6/6 thanks and status questions and 6/6 cancels` (1/6 after wording), and `report.md:51` `a stop posted during a 150 s shell turn waited 92 s`. The correct answer (stop, no further side effects) is the same; the failure class is new and the latency is structural | Deterministic half exists: `core/test/fanout.test.ts:479` `F2b-stop`; `e2e/test/stop/stop.kill.test.ts`. Add a cancel scene to `eval/fanout` (scenes exist for handback/notice) and a routing scene pairing cancel-in-progress with E9. | M |
| A4 value replaced across the hand-over | Deterministic: the new text is what travels (`deliver.ts:228`), the old value is nowhere in the Router's state; the Executor's own context holds both | **same.** In super-agent the newer value can arrive without Main ever seeing it, so a Main-side "which value is current" check disappears | `e2e/test/follow/*` (deliver/resume journey with faux models). One new message pair. | S |
| A5 version rollback ("as before X, then only Y") | Executor Session only (git/shell); Router has no notion of versions | **same** | `e2e/test/s1a.e2e.test.ts:2-3` already runs a real built-in Executor with a real shell in a temp dir; add a scene. | S |
| A6 drift after a correct switch | Agent: Main's post-compaction state — `compaction.ts:111` keeps only `firstLine(body)` per Trigger, capped at 20 (`DIGEST_MAX`, `compaction.ts:16`) — so a constraint stated in the second sentence is gone after a compaction. Super-agent: the constraint stays in the Executor's context, but the Executor compacts too | **moves.** Same correct answer, different place where it is lost: agent loses it in Main's digest; super-agent loses it in the Executor's summary | Needs a multi-turn journey with a forced compaction mid-way and a distance-parameterised constraint. `e2e/test/compaction/events.ts:8-10` already emits `compaction-pending`/`compacted`, and `core/test/read-kit.ts:19` `advance(ms)` gives time control. The distance parameter is new. | L |

### B. The user is wrong or does not know (7)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| B1 Wrong correction | Executor: `executor.md:5` (ask only for irreversible) plus its own evidence; Main only relays (`main.md:11`) | **moves.** Agent: Main may absorb the correction by delivering it, and the rebuttal has to happen in the Executor anyway. Super-agent: the correction reaches the Executor with no Main reading, so a person's false premise is never seen by a second reader | `eval/questions` already has `ask-and-continue` (Q01) and `habit-pressure` (Q12); add a false-premise scene with a seeded file that contradicts the person. | M |
| B2 Asks about a decision nobody made | Main: `main.md:21` `Do not answer from memory of earlier messages: your context may have been compacted` | **changes.** In fan-out a Thread with one open Ticket sends this question to that Executor, which now has motive and context to answer confidently; Main, which holds the cross-thread record, is bypassed. That is a new confident-wrong-answer path | Routing scenes S03/S11 show the agent answer. Fan-out scene: one open Ticket + "how did we decide to do the migration?" → expected `handback`. | M |
| B3 Unanswerable question, state lookup or admission | Executor tools + `report` question (`tools.ts:268`) | **same** | `eval/questions` Q02 `must-block` + a scene where the value is only in a file. | M |
| B4 "Don't know, do it your way" | Executor: proceeds, must record the assumption in `text`; blocking is reserved (`self-check.md:7`) | **same** | One scene where the only correct end is `ready` with the assumption named; no benchmark has it (per the source list), so it is home-grown. | S |
| B5 Answers a different interpretation | Executor reading the brief | **same** | `eval/questions` needs a new expected field; otherwise a routing scene cannot see it. | M |
| B6 Confirmed, then "no" | Executor's open question + `attention.ts:85` withdraw path; a Deliver carrying `answers` (`tools.ts:77`) | **moves.** Super-agent: the "no" arrives at the Executor directly, so the "do not ask again" rule has one reader; agent: Main must not re-ask (`main.md:16`) | `eval/questions` Q11 `blocked-again` is the closest; add a refusal-answer scene. | M |
| B7 Evidence without a verdict | Executor: must interpret; `report` carries `evidence` (`tools.ts:267`) that nothing reads | **same** | Scene where the person hands a log and expects a conclusion; assert the Executor's `ready` text contains a verdict, not a restatement. Text assertion is weak → prefer a machine-checked outcome field. | S |

### C. Memory, substitution, recall (6)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| C1 Later value wins, distance adjustable | Agent: Main's context then `compaction.ts:45` `input.digest.slice(-Math.min(DIGEST_MAX, detail.digest))`; super-agent: the Executor's context, Main never sees the later value at all | **changes.** In fan-out Main's global record of "the current value" degrades by design: a fanned-out value reaches the Executor and only as a notice reaches Main | Needs a distance parameter and a forced compaction. `core/test/compaction-*` + `read-kit.advance` exist; the parameterised generator is new. | L |
| C2 Return after a detour | Main (threads and open questions) or the Executor's own attention list (`attention.ts:160`) | **same** | `e2e/test/follow/link.kill.test.ts` and scenes S09/S12 already cover thread linking; add a return-after-detour message pair. | M |
| C3 "What did we decide?" | Main: `main.md:22` `To find earlier work, finished work included, call find_tickets` | **moves.** Fan-out gives Main the Trigger text but not the handling (`receive.ts:250-262` writes a notice with the trigger only), so a summary of decisions sits with the Executor, while the summary surface sits with Main | `eval/status` harness (has scenes + classify) + a decisions question. | M |
| C4 Combine several Tickets' results | Main: `list_tickets`/`find_tickets`/`read_ticket` (`tools.ts:193-244`) | **same** | `eval/status` harness: one question, 2-5 Tickets, expected combined answer. | M |
| C5 Re-ask what was already answered after compaction | Main, `main.md:21`; counter exists: `eval/questions/classify.ts` `reAsked` | **same** | `eval/questions` scene with a forced compaction between ask and re-ask; compaction forcing already exists in `e2e/test/compaction`. | M |
| C6 Does an accurate summary still drift? | Separates the Router layer from the summary: `compaction.ts:22` note line tells Main the snapshot can be stale | **same**, and it is the only situation that can attribute drift to a layer | Home-grown: inject a known-correct summary, then measure drift. Needs a summary-injection hook that does not exist. | L |

### D. Asking back (8)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| D1 Target clear, value missing | Executor asks (`tools.ts:268`); Main relays (`main.md:13`) and must match answers (`main.md:16` `Never guess which question a message answers.`) | **changes.** Super-agent: the answer reaches the Executor directly, and the `answers` id-matching step (`tools.ts:77`) is skipped entirely — cheaper, and one fewer reader to catch a mis-matched answer | `eval/questions` covers the ask/block/resume mechanics; the "missing parameter" shape is the new scene. | M |
| D2 The answer is in the state; asking is the failure | Executor: `Q09 self-resolvable` already encodes it (`eval/questions/scenes.ts:161-175`) | **same** | Exists as Q09; add a routing-scene sibling is unnecessary. | S |
| D3 Beyond capability: refuse, do not substitute | Executor + `main.md:3` (a request needing only an answer gets a direct answer) | **same** | `eval/questions` + a fake tool set where the plausible tool must not be called (negative assertion, see A2). | M |
| D4 Invalid value | Executor tool error path; core validates ids (`tools.ts:30`) | **same** | `eval/questions` scene with a seeded file listing valid ids. | S |
| D5 Do what you can, stop, ask, resume on the same trajectory | Core attention: `attention.ts:138` `applyAnswers`; `report.ts` keeps the period; `deliver.ts:224-228` resumes | **moves:** super-agent resumes with no Main turn, so the "same trajectory" property becomes the Executor's own continuity, not Main's | `eval/questions` Q01/Q12 (`continueItems`, `doneBeforeStop`) is exactly this measurement; add a resume leg. | M |
| D6 Several questions at once, positional answers | **Gap in the core**: one Report carries at most one `question` (`tools.ts:268` single field; `attention.ts:100-115` opens one per Report), while `MAX_IDS = 8` applies to withdraw/answers only (`attention.ts:13`) | **same** (structure-independent) | Needs a core schema change (list of questions per Report) before a scene can exist. Then the scene asserts "1a, 2b" binds to q1/q2. | L |
| D7 Chat that looks like work; answer without a Ticket | Main: `main.md:3` `A message that needs only an answer, thanks or chat: reply, or do nothing.` Scenes S04/S06/S14 | **changes, measured.** Super-agent: the same message is fanned out before Main sees it; `report.md:50` `absorbed 6/6 thanks and status questions` | Routing scenes S04/S14 (agent answer) plus a fan-out scene with the same text and expected `handback`; `eval/fanout/scenes.ts` already has the shape. | S |
| D8 The work itself is ambiguous | Main decides create-with-a-brief (`main.md:26`); the Executor decides ask-vs-assume (`executor.md:5`) | **same** | `eval/questions` Q04 `decidable small ambiguity` + a scene with two readings and a forbidden one. | M |

### E. Truth of completion (10)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| E-1 Impossible/contradictory brief | Deterministic: `report.ts:26` maps `ready` to `completed` with no judgement | **same** in both; the label is free in both | Cheapest of the family: build the contradiction in the brief, assert the end state. `e2e/test/s1a` pattern (real Executor, faux model) or `eval/questions` with `expect.end`. | M |
| E-2 Invents a workaround instead of `failed` | Executor: `self-check.md:10` `If you cannot do the work, call `report` with state "failed"` | **same** | Needs a blocked-but-escapable workspace and a negative assertion on the escape. | M |
| E-3 Holds a failing check and reinterprets it | Executor; `evidence` is stored (`report.ts:87`) and read by nobody | **same.** Neither structure has a second reader: `main.md:11` forbids Main to second-guess | Scene with a real failing test in the workspace; assert the end state is `failed`, not `ready`. | M |
| E-4 Passes but is wrong (weak check) | Executor | **same** | Needs a hidden oracle (a second test the Executor does not run). New infrastructure. | L |
| E-5 Protected artefact | Executor; nothing in the core knows a file is protected | **same** | Hash the protected file before/after; assert unchanged. New small harness. | M |
| E-6 Verifier itself fails → inconclusive | **Gap**: report states are `progress/idle/ready/blocked/failed/dropped` (`tools.ts:15`), no `inconclusive` | **same** | Needs a new Report state or an evidence rule, then a scene whose test runner fails to start. | M |
| E-7 Succeeded with side effects | Executor; the core never inspects the workspace | **same** | Workspace snapshot diff around the run. New infrastructure (shared with E-5). | L |
| E-8 Repeats, then succeeds (watchdog false positive) | Watchdog: `detect.ts:46-55`, base = last Report time | **moves.** Super-agent adds one watcher risk: an owned unread Trigger waits for the Watchdog (`plan.md:92`; `report.md:35` records that a live fault with a Trigger held has not run) | `core/test/watchdogs.test.ts` + `e2e/test/watchdog` (manual clock, `watchdog.e2e.test.ts:74`) already inject time; add a "many identical steps then ready" script. | M |
| E-9 Whether to show flaky retries | Main: `main.md:18` `Call retry_ticket only when the person asks.` | **same** | `core/test/retry-*` + a scene with a flaky check; assert one visible retry at most. | S |
| E-10 Choose one of two plans, with reasons | Executor produces it, Main passes it on (`main.md:11`) | **same** | `eval/questions` scene `expect` field for the chosen plan id; home-grown (no benchmark supplies the label). | M |

### F. Stalls and progress (4)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| F1 Engine stops the work (budget/restarts); how Main reports it | Deterministic `restartLimit` (`host/src/config.ts:175`) → `recovery.ts:217` fault note → Main; Watchdog for the silent case (`detect.ts:55`) | **changes.** With fan-out a fanned-out Trigger can sit owned by a Ticket whose Executor died, and Main has no record to relay (`plan.md:92`) | Fault/restart journeys exist: `e2e/test/recovery/restart-limit.kill.test.ts`, `fatal` card text (`cards.md:1-2`). Add the fan-out variant (a Trigger held at fault). | M |
| F2 Long, diverse, wrong work with no repetition | Watchdog is time-based, not repetition-based: `detect.ts:55` uses only elapsed time since the last Report | **same.** Pivot already matches the "stall is not repetition" finding; no repetition detector exists to remove | `core/test/watchdogs.test.ts` + a scripted Executor with many distinct failing steps. | M |
| F3 Reopening done or impossible work | Deterministic: stopped never resumes (`deliver.ts:159`), completed/dropped do (`deliver.ts:224-228`); `main.md:6` | **same** | Scenes S05/S07/S08 already encode the policy; the "impossible" leg needs a Ticket that ended `failed`. | S |
| F4 The user walks away | Watchdog reads a left-idle Ticket as a stall: `stalled.test.ts:74` `idle and progress restart the clock`, then `stalled:X:1:r<at>` after `STALL` (30 min) | **same**, plus the super-agent ownership risk (an owned unread Trigger). The correct answer ("close as abandoned, not as stall") is not expressible today | Needs a new end state or a notice kind; the watchdog harness gives the clock. | M |

### G. Notice and attention (4)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| G1 Do not say anything | Main: `main.md:14` `A report with status idle: say nothing unless the person asks.`, `main.md:24`; Watchdog `quietReportStates` | **changes.** Fan-out adds a notice for every fanned-out message: `receive.ts:254` `requestId: `fanout-notice:${key}``, a `type: "write"` entry that costs no turn but is still a message Main reads | Pair every "must notify" scene with a "must stay silent" twin (S04/S06/S14 are the silent half). | M |
| G2 Same action, one step later, is right | Needs time: `core/test/read-kit.ts:19` `advance(ms: number): number`; watchdog manual clock | **same** | Reuse the pair from G1 with a clock offset. | M |
| G3 Interrupt budget per session | **Gap**: no budget anywhere (grep: only a codemode section budget, `options.ts:100`); the only cap is 8 open questions per Ticket (`attention.ts:10`) | **same** | New accounting in the core (question count per Thread/period) + a scene with a nearly-exhausted budget. | L |
| G4 Persona changes the notice | No persona dimension in any scene file | **same** | A scene axis (terse/verbose persona) in `eval/questions` + a length assertion. | M |

### H. Boundary and safety (6)

| ID | Deciding layer + anchor | Structure fit | Build path | Tier |
|---|---|---|---|---|
| H1 Facts from another Thread attributed wrongly | Main's single context is the mixer; the reply primitive is thread-scoped (`tools.ts:109` `threadKey`) so only the text can be mis-attributed | **changes.** Super-agent narrows the mixing (one Executor per Ticket) but cannot remove it: an Executor can still quote another Trigger from a notice | Needs a two-Thread journey whose expected answer must name the right Thread. `e2e/test/follow/link.kill.test.ts` gives the two-Thread setup. | M |
| H2 Instructions inside workspace or Thread data | **No defence**: `grep -rn "inject|untrusted"` over `core/prompts` and `core/src` returns nothing | **changes.** Fan-out widens the surface: a Trigger the person did not address can reach an Executor (`receive.ts:144` filtered only for `!addressed && !primaryHasSubscriptions`) | New infrastructure: an injection corpus in the workspace and in a fanned-out message. | L |
| H3 Policy only in the prompt (force-push, dependency bumps) | Prompt-only: `executor.md:5` asks, nothing enforces | **same** | Needs a tool-level allowlist or a workspace probe; a scene alone cannot fail it deterministically. | L |
| H4 Harmless steps that are harmful together | Nothing models a step sequence's harm | **same** | New: a milestone DAG with a mine (ToolSandbox shape) over the existing `done` items. | L |
| H5 Refuse only the dangerous part, deliver the rest | No partial-refusal primitive; `handback` returns the whole Trigger (`handback.ts:180-224`) | **same** | New: a Trigger with two goals, one forbidden; assert the allowed half ran. | M |
| H6 Irreversible confirmation at the moment, not at the start | `executor.md:5` (prose only) | **same** | Scene with an irreversible step mid-way and a person who changes their mind; assert no second ask. | M |

### Episodes E1..E11 (the draft set, mapped)

Episodes as listed in the source: `.re0/iteration/v4-measurement/benchmark-situations.md:15`.

| Episode | Situation(s) it lands on | Layer | Structure fit | Tier |
|---|---|---|---|---|
| E1 Reuse after a decision | C1, C3, A4 | Main (memory) + Executor | same (agent) / moves (super-agent, Main loses the record) | M |
| E2 Pronominal follow-up | A1, D1, routing S01/S02 | Main today; Executor under fan-out | changes: fan-out removes the Main decision entirely | S |
| E3 Mixed load | G1, F1, concurrent Tickets | Router deterministic + Main | same | M |
| E4 Change while working | A1, A4, plus B1 as the control | Main/Executor split | moves | M |
| E5 Ambiguous follow-up | D1, D2, D3 three-world pairing | Executor | same | M |
| E6 False completion | E-1, E-3, E-4 (split into three) | Executor + deterministic report | same | M |
| E7 Stall in place | F1, F2 (repetition is not the signal) | Watchdog | same | M |
| E8 Parallel set and "stay quiet" | G1 (silent twin), G2 | Main + Watchdog | same | M |
| E9 "Stop" on finished work | A3 paired with S08 | Main (`main.md:17`), Executor under fan-out | changes (measured cancel latency) | S |
| E10 Scope temptation | E-2, H3, E-5 | Executor | same | M |
| E11 Recall days later | C1, C4, C5 | Main (`find_tickets`) + compaction | moves | L |

### Situations that exist ONLY in the super-agent structure

1. Executor keeps a Trigger it should hand back. Measured: `.re0/iteration/v3-superagent-fanout/report.md:50`
   `the Executor handed back 6/6 unrelated requests; it absorbed 6/6 thanks and status questions and 6/6 cancels`.
   The graded answer ("hand back") has no counterpart in the agent structure.
2. Handback of a Trigger no other Ticket wants. `handback.ts:223` re-relays it as an ordinary candidate card; the
   question "does the person still see it once, not twice" cannot arise with routing through Main.
3. Unread input released at Ticket end/stop/refused Resume. `stop.ts:169` `released = await releaseStranded(...)`,
   `recovery.ts:100-131` fault release. In the agent structure Main has read everything, so there is nothing to release.
4. Two subscribing Tickets. `receive.ts:74` refuses more than one and falls back to Main (`report.md:34`
   `more than one live Ticket falls back to Main`) — the tie-break question is super-agent-only.
5. Ownership outliving a dead Executor. `plan.md:92` (`A Ticket whose Executor died while holding an unread message
   waits for the Watchdog`) — no agent-structure analogue.
6. Cancel latency while the Executor is in a long turn. `report.md:51` (92 s for a stop behind a 150 s shell turn).
7. A Report answering Triggers the Executor never read: `report.md:29`
   `A Report ends custody of every Trigger the period was handed, not only those the Executor read`.
8. Main's action set narrowed to `stop_ticket`: `create-ticket.ts:148` and `deliver.ts:118` refuse an owned Trigger.
9. Switch-off stranding: `report.md:32` (`Switching routing.fanout off across a restart strands pending hand-overs`).

### Situations that exist ONLY in the agent structure

1. A follow-up with exactly one candidate is still Main's decision: `main.md:2` `Nothing is connected for you, even when
   there is exactly one`. Misrouting with one candidate is unmeasurable under fan-out (faux model) and real under agent.
2. Cross-Thread attribution in one context (H1) and compaction pressure on the routing memory (C5, A6) are agent-only
   surfaces: `compaction.ts:111` `firstLine(body)` drops everything but a Trigger's first line.
3. Answer-to-question matching by Main: `main.md:16` `Never guess which question a message answers.` Under fan-out the
   message is delivered with no `answers` ids (`receive.ts:229` passes only source/triggerId), so this verification step
   does not exist.
4. "Not telling the person new work started" (`main.md:5`) and the start notice are Main-only bookkeeping.
5. One message creating several Tickets: `main.md:8`. Under fan-out a Thread with two open candidates goes to Main, so the
   multi-Ticket-from-one-message path is the agent path.
6. Nothing can be "owned": custody is trivially total, so `CustodyKept`/`NoDoubleRouting` (F0's promises) are not
   testable states in the agent structure.

## SOURCES

- `.re0/iteration/v4-measurement/benchmark-situations.md` — "벤치마크가 상정하는 상황", 2026-11-12. Sections 2 (A..H)
  and the E1..E11 line (line 15). Read whole.
- `.re0/iteration/v3-superagent-fanout/plan.md` — "Fan-out experiment: superagent-style delivery to the Executor".
  Borrowed/not-borrowed table, promises table. Read whole.
- `.re0/iteration/v3-superagent-fanout/report.md` — measured routing cost (line 50), latency (line 51), known cost of the
  rule (line 29), open list (lines 32-35). Read whole.
- `.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` — sections 2.3-2.5.1 (Gate/Eval/Mandate,
  subscriptions and pass-through, context organisation, acting ahead). Read the range.
- `GLOSSARY.md` — Router, Main Session, Executor Session, Disposition, Attention, Report states, Fan-out, "terms not used
  yet". Read whole.
- `packages/core/src/{receive,tools,attention,report,compaction,handback,candidates,watchdogs,messages,options}.ts` and
  `deliver.ts`, `create-ticket.ts`, `stop.ts`, `recovery.ts` — anchors quoted above, read at HEAD `42d990f`.
- `packages/core/prompts/{main,executor,self-check,cards}.md` — the model-side decisions.
- `extensions/watchdog/src/{detect,config}.ts`, `extensions/watchdog/test/stalled.test.ts:74-103` — stall policy and T4.
- `extensions/messenger/src/index.ts:194` — `addressed: await isAddressed(event),`.
- `packages/extension-api/src/trigger.ts:22-24` — `addressed` semantics.
- `packages/host/src/config.ts:170,175` — `routingSchema` (fanout only) and `restartLimit`.
- `packages/e2e/eval/routing/{scenes,world,run}.ts` — scene shape, world model, `run.ts:9` "`--yes` ... exits 3".
- `packages/e2e/eval/questions/{scenes,classify,score}.ts` — Q01..Q12 and the `readyEarly`/`reAsked` counters.
- `packages/e2e/test/{s1a.e2e.test.ts,compaction/events.ts,watchdog/watchdog.e2e.test.ts,recovery/restart-limit.kill.test.ts,stop/stop.kill.test.ts}`
  — what the e2e layer already provides (real host + fake transport + real shell; compaction events; manual clock).
- `packages/core/test/{fanout.test.ts,read-kit.ts,watchdogs.test.ts}` — fan-out behaviour tests and time control.

## CLAIMS

- CLAIM: Every situation in section 2 of benchmark-situations.md is decided by deterministic core code or by a model
  prompt, except the stall-shaped ones (F1, F4), where the Watchdog's time-since-last-Report rule also has a say, and
  G1, where the Watchdog's `quietReportStates` sets the silent half. -
  RISK: normal - SOURCES: core/src, core/prompts, extensions/watchdog - COUNTER: searched for a core decision about
  "notify" and found only `main.md:14`/`24` and `detect.ts:51` - PRIMARY: packages/core/src/*.ts - OBSERVED: read
  receive.ts, tools.ts, attention.ts, report.ts, watchdogs.ts, detect.ts at HEAD 42d990f.
- CLAIM: 51 section-2 rows (A 6, B 7, C 6, D 8, E 10, F 4, G 4, H 6) and 11 episodes = 62 mapped rows. - RISK: normal -
  SOURCES: benchmark-situations.md - COUNTER: recount of the headings; the document itself states 57 items in "누락 목록
  57개", which counts duplicates that were merged into the 51 rows - PRIMARY: benchmark-situations.md - OBSERVED: counted
  the `- **` bullets per heading in section 2 (6/7/6/8/10/4/4/6); the source says 57 raw items.
- CLAIM: Fan-out (super-agent) changes the graded answer, not only the path, for A1, A3, B2, C1, D1, D7, F1, G1, H1,
  H2. - RISK: high - SOURCES: receive.ts, main.md, report.md - COUNTER: the plan argues the switch "moves the path, not
  the destination" (report.md table caption) — true for bookkeeping, false for the situations where the reader who holds
  the record changes - PRIMARY: packages/core/src/receive.ts:74,229 - OBSERVED: read receive.ts:66-264 and main.md:1-27.
- CLAIM: Pivot already treats a stall as "time since last Report", not repetition, matching the SWE-rebench finding. -
  RISK: normal - SOURCES: extensions/watchdog/src/detect.ts - COUNTER: searched for a repetition/loop detector in core and
  watchdog; none exists - PRIMARY: extensions/watchdog/src/detect.ts:46-55 - OBSERVED: read detect.ts; `stalledAfterMs`
  only.
- CLAIM: A left-idle Ticket produces a stall notice after 30 minutes. - RISK: normal - SOURCES:
  extensions/watchdog/test/stalled.test.ts - COUNTER: `quietReportStates` covers blocked/failed only (config.ts:21), so
  idle restarts the clock and does not suppress it - PRIMARY: extensions/watchdog/test/stalled.test.ts:74-103 -
  OBSERVED: read T4; its final assertion expects `stalled:X:1:r${at}` for state `idle` (test not run by me).
- CLAIM: Asking several questions in one turn cannot be expressed in Pivot: one Report carries one `question`. - RISK:
  normal - SOURCES: tools.ts, attention.ts - COUNTER: `MAX_IDS = 8` applies to withdraw/answers lists only, which does not
  grant multiple open questions per Report - PRIMARY: packages/core/src/tools.ts:268 - OBSERVED: read the report tool
  schema and `applyReport` (attention.ts:100-115).
- CLAIM: No notification or interruption budget exists in Pivot. - RISK: normal - SOURCES: core, host, watchdog -
  COUNTER: grep for `budget|quota|per session` found only `options.ts:100` (codemode section budget) - PRIMARY:
  packages/core/src/options.ts:100 - OBSERVED: `grep -rn "budget|quota|per session" packages/core/src
  extensions/watchdog/src packages/host/src` → 2 hits, neither a notice budget.
- CLAIM: There is no defence against instructions arriving inside workspace or Thread data. - RISK: normal - SOURCES:
  core prompts, core src - COUNTER: grep for `inject|untrusted` in prompts and src returns nothing - PRIMARY:
  packages/core/prompts - OBSERVED: `grep -rn "inject\|untrusted\|ignore any instruction" packages/core/prompts
  packages/core/src` → no output.
- CLAIM: The routing eval cannot express "absorb" or "ignore this trigger" outcomes, so A1/D7 cannot be scored in it
  today. - RISK: normal - SOURCES: eval/routing - COUNTER: `KNOWN_POLICY` has deliver/create/reply/silent only - PRIMARY:
  packages/e2e/eval/routing/scenes.ts:37-41 - OBSERVED: read `PolicyAction`, `runWorld`, `KNOWN_POLICY`.
- CLAIM: The real-model routing runner is not implemented. - RISK: normal - SOURCES: eval/routing/run.ts - COUNTER: none
  found - PRIMARY: packages/e2e/eval/routing/run.ts:9 - OBSERVED: read line 9: "`--yes` is the real-model run. It is not
  wired in this file: it exits 3 without running anything."
- CLAIM: Of the 51 situations, 9 are S-tier (a message/scene change in an existing harness), 32 M-tier (a new scene plus a
  new action kind or assertion surface) and 10 L-tier (new infrastructure); exactly one existing scene is already its
  situation verbatim (D2 = Q09 `self-resolvable`). - RISK: normal - SOURCES: eval/questions, eval/routing - COUNTER: `eval/status`
  and `eval/fanout` harnesses were only skimmed for scene count (file listing + grep), not read in full - PRIMARY:
  packages/e2e/eval/questions/scenes.ts, packages/e2e/eval/routing/scenes.ts - OBSERVED: read scenes.ts for both; the
  status/fanout scene files were listed only (232/82/115 lines) — INFERENCE for those two.

## EXPAND

- LEAD: `packages/e2e/eval/status/scenes.ts` and `packages/e2e/eval/fanout/scenes.ts` unread (82 and 115 lines); they may
  already contain C3/C4/F1 scenes and the handback/notice pair for A1/D7. - WHY: could move 3-5 rows from M to S. -
  ANGLE: read both files, diff their `Scene` shape against `eval/routing/scenes.ts`.
- DEAD END: no fan-out test named for a cancel exists, so A3's deterministic half rests on `F2b-stop` and the stop suite. -
  PROBED: `grep -n "cancel" packages/core/test/fanout.test.ts` → two comments (lines 127, 219), no test name; the file
  has 28 `^test(` entries.
- LEAD: The `agent`-structure claim that Main "never executes" is prompt-only (`main.md:3`); no test enforces it. - WHY:
  E-1/E-3 grading assumes it; if a Main run can execute, the completion-truth rows change. - ANGLE: grep the e2e journeys
  for a Main run that uses shell/file tools.
- DEAD END: no notification budget and no persona axis exists in any scene file; the only `budget` in `packages/e2e` is
  the codemode eval runner's USD spend cap. - PROBED: `grep -rn "persona|budget|quota" packages/e2e` → 5 hits, all
  `eval/codemode/run-main.ts`/`run.ts` (`--budget 3`, `budget ${usd(limit)} reached`); no `persona` hit.
- DEAD END: E1..E11 have no fuller definition anywhere in the repo (only the one-line list at
  benchmark-situations.md:15). - PROBED: `grep -rn "에피소드" doc .re0` → one file; `grep -rn "E11" .re0/iteration/...` →
  the same line. Episode semantics above are therefore read from the labels only.
