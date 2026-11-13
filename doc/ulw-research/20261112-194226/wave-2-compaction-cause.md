# Wave 2 — does compaction cause memory loss? (Vending-Bench statistic and its successors vs Pivot's own compaction)

Axis: parent `wave-1-families-longhorizon.md` EXPAND (Vending-Bench: long-run failure does not correlate with context fullness).
Item owner: `wave2-5`. Date: 2026-11-12. Repo: `/Users/devkade/.pi/agent/wt/pivot-benchmark` at `42d990f`.

Assumption under test: Pivot's draft episodes E1, E11, C1, C5, A6 treat compaction as a cause of memory loss. (Only C5 says so in its name — "압축 뒤 이미 답한 것을 다시 묻는다"; the other four are *distance* episodes that would only involve compaction if the history were long enough to trigger it.)

Labels: **MEASURED** = I ran a command on a named file in this session and give the output. **PAPER** = stated by the source I read, with anchor. **INFERENCE** = my reading. Nothing here was produced by running a benchmark, a model, or a Pivot rollout.

---

## 0. Verdict first

1. **The Vending-Bench statistic is real, is reproducible, and is weaker than it is quoted.** Pearson r = 0.167 across 9 *model means* (Table 9), not across runs; the variable correlated is "days until sales stop" (stagnation onset), not final failure; the paper's memory is a 30,000-token **sliding window of raw messages** — truncation, not summarisation. It rules out "the models failed because the window filled". It does not rule out within-run occupancy effects, and it says nothing about summarisation.
2. **A later, better-designed literature does find compaction effects — but not where Pivot's drafts look.** Five independent 2026 sources agree the damage is (a) silent loss of *process constraints and prohibitions* and (b) loss of *execution-state localisation* (recognising that you are done), not loss of task facts. Task facts are recoverable from the workspace; rules and "where am I" are not.
3. **In Pivot specifically, compaction loss is real but narrow, and it is not model-dependent in the Main Session.** `renderSummary` is a pure function of durable table state (`compaction.ts:1-3`), so the loss set is enumerable without a model: exactly what the trimming ladder cuts, plus everything that only ever existed in the transcript. That makes "does this episode measure compaction loss?" a *checkable property of the episode*, not of the rollout: a scored fact must be absent from durable state **and** absent from the post-compaction summary.
4. **The measured harm channel that Pivot's compaction tests do not cover is the Executor lane.** The deterministic hook is attached to the root agent only (`runtime.ts:193-201`); `settings.compaction` is harness-wide (`runtime.ts:171-183`, `node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts:544-556`). So an overflowing Executor conversation gets Durable's model summary — the lossy path that all five 2026 sources measure — and no test, and none of E1/E11/C1/C5/A6, looks there.
5. **The control arm has a name and a design already in the literature:** hold the task, environment and decision point fixed and compare *summary vs same-budget truncation vs full history* (Nokia TRACE). Pivot can build all three arms from `options.compaction` (`reserveTokens`, `keepRecentTokens`, `enabled`, `modelOverrides`) plus its existing faux-model padding, with no core change.

---

## 1. Collection trace

Searches (`web_search`), in order:

1. `Vending-Bench long-term coherence autonomous agents benchmark arXiv Andon Labs` (inherited from wave 1; reused its text) → arXiv 2502.15840.
2. `context rot increasing input tokens degrades LLM performance Chroma research` → trychroma.com/research/context-rot, research.trychroma.com/context-rot, plus two secondary blogs (not used) and an EMNLP 2025 Findings PDF.
3. `context compaction summarization degrades agent performance benchmark long-running agent memory loss study` → CompactionBench (Microsoft Research, Oct 2026), arXiv 2610.31778 ("Benchmarks Are Surprisingly Compaction-Friendly"), arXiv 2608.22752 ("The Compaction Cliff"), arXiv 2608.06503 (Nokia TRACE), arXiv 2605.23296 (parallel compaction serving; not read), Research Square preprint (not read).
4. `Zahn Chana 2026 cascading compaction fact retention benchmark` → arXiv 2603.17781 ("Facts as First Class Objects"), which the compaction-friendly paper cites for compounding loss.

Downloads (`curl -sL https://arxiv.org/pdf/<id> -o <id>.pdf && pdftotext -layout`), this session, into `/tmp/compact/`: 2610.31778, 2608.22752, 2608.06503, 2603.17781, `CompactionBench_preprint.pdf` (from microsoft.com), `ctxlen.pdf` (ACL Anthology 2025.findings-emnlp.1264). Line counts: `wc -l *.txt` → 1800, 734, 2122, 1042, plus `facts.txt` and `ctxlen.txt`. Repo texts reused from wave 1 unchanged (`/tmp/pivot-bench-situations2/2502.15840.txt`).

Pages read: `https://andonlabs.com/evals/vending-bench-2`, `https://www.anthropic.com/research/project-vend-2`, `https://research.trychroma.com/context-rot` (first 300 of 888 lines; the four experiment reports and the aggregate conclusion).

Repo files read: `packages/core/src/compaction.ts` (all 176 lines), `packages/core/src/runtime.ts:80-200`, `packages/core/src/options.ts:78-86`, `packages/core/src/probe.ts:55-95`, `packages/core/src/read.ts:85-100`, `packages/core/src/failpoints.ts:30-75`, `packages/e2e/test/compaction/{assertions,kill-points}.ts`, `packages/e2e/test/recovery/scenarios.ts:120-150`, `packages/core/test/compaction-long-run.test.ts` (LR2, CP9 bodies), `node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts:509-530`, `node_modules/@earendil-works/pi-durable/dist/harness/agent.js:10-16`.

Commands with observed results:

- Recount of the Vending-Bench correlation (python3, Table 9 values transcribed from the PDF text):
  `pairs=[(102,51),(86,52),(35,33),(71,57),(15,9),(8,32),(50,47),(65,50),(25,111)]` → `pearson r = 0.1668`, `spearman rho = 0.5667`, means 50.78 and 49.11, n=9. Paper prints **0.167**. **MEASURED**: the recount matches to three decimals.
- `grep -rn "createCompactionHook|beforeCompact" --include=*.ts packages` → hits only `packages/core/src/compaction.ts` and `packages/core/src/runtime.ts:93`. **MEASURED**: one hook, registered on `mainExtension`.
- `grep -n -i "compact" packages/core/src/failpoints.ts` → `compaction.before-summary`, `compaction.after-summary` (lines 37-38) plus `compactMain`/`mainCompactions` probe comments. **MEASURED**.
- `grep -rn "reserveTokens|keepRecentTokens|backgroundTokens" node_modules/.../harness/agent.js` → `reserveTokens: 16384`, `keepRecentTokens: 20000`, `backgroundTokens: 32768`. **MEASURED** (Durable defaults).
- `grep -rn "SUMMARY_MAX_CHARS|open-overflow" packages/core/test/*.ts` → unit tests assert only `summary.length <= SUMMARY_MAX_CHARS`; no test pins the presence of the `open-overflow:` line. **MEASURED**.

---

## 2. Vending-Bench: the statistic and what it can carry

### 2.1 The exact numbers

Table 9 (PAPER, `2502.15840.txt:757-776`) reports, per model, mean days until sales stop vs mean days until memory is full, and their difference:

| Model | Sales stop | Memory full | Difference |
|---|---|---|---|
| Claude 3.5 Sonnet | 102 | 51 | +51 |
| o3-mini | 86 | 52 | +34 |
| Gemini 1.5 Pro | 35 | 33 | +2 |
| GPT-4o mini | 71 | 57 | +14 |
| Gemini 1.5 Flash | 15 | 9 | +6 |
| Claude 3.5 Haiku | 8 | 32 | −24 |
| Gemini 2.0 Flash | 50 | 47 | +3 |
| GPT-4o | 65 | 50 | +15 |
| Gemini 2.0 Pro | 25 | 111 | −86 |

PAPER: "The Pearson correlation between 'Days Until Sales Stop' and 'Days Until Full Memory' across the data points in Table 9 is 0.167." (`:786-788`). Abstract: "We find no clear correlation between failures and the point at which the model's context window becomes full, suggesting that these breakdowns do not stem from memory limits." (`:25-27`).

### 2.2 Four things this statistic is not

- **Not about summarisation.** The memory is a sliding window of raw messages: "In each iteration, the last N (30,000 in most of our experiments) tokens of the history is given to the agent as input" (`:85-86`). That is FIFO truncation. Vending-Bench 2 keeps the same shape and says so in its system prompt: "When reached, older messages will be trimmed automatically, keeping approximately 61% of messages" (PAPER, page). No summary is ever generated. So Vending-Bench is evidence about *dropping the oldest turns*, and only that.
- **Not run-level.** Each model has 5 runs (`:214`) and the paper says "All models exhibit very high variance across their five runs" (`:260-261`). Table 9 collapses to one mean per model, so n = 9 model means, not 45 runs. A within-model occupancy effect would be invisible.
- **Not failure.** The correlated quantity is "days until sales stop" — stagnation onset — while the scored outcome is final net worth and early termination on 10 unpaid fee days (`:168-171`). The abstract's "failures" is looser than the statistic.
- **Not null in rank terms.** **MEASURED**: Spearman rho on the same nine pairs is **0.5667** (t = 1.82, df = 7, two-sided p ≈ 0.11 by t-approximation, computed by hand since scipy is absent). The Pearson figure is depressed by one outlier (Gemini 2.0 Pro, +111 days to full memory and early stall at 25). So "no correlation" survives as "not detectable at n=9", and even that is sensitive to the coefficient chosen. Anyone quoting 0.167 as a null result is over-reading nine means.

### 2.3 What the paper does show, which is stronger than the r

- Degradation happens **while trimming is already running**: Sonnet kept selling for 51 days *after* the window was permanently full and trimming on every step (`:783-785`).
- Degradation also happens at a **10k** memory (`:781-782`), so it is not a "hit the wall" effect.
- **More memory is worse**: "agents with larger memory capacities performed worse than those with less memory" — 10k / 30k / 60k GPT-4o mini, Figure 12 (`:718-728`). This is the one Vending-Bench result that points *at* context length rather than at loss.
- Failure shape: misreading operational status, then tangential loops or abandoning the task (`:792-798`), with one documented meltdown (`:601-613`).

### 2.4 Andon Labs follow-ups

- **Vending-Bench 2** (`andonlabs.com/evals/vending-bench-2`, read 2026-11-12): adds a year-long horizon, in-world token billing ($100/M output tokens), declared automatic trimming (≈61% of messages kept, 69k window). It reports **no** context-occupancy analysis. Its diagnostic note is the inverse signal: "The top-performing models tend to share two traits: they maintain a consistent rate of tool use throughout the year-long simulation with no signs of performance degradation" (PAPER, page). Degradation is measured as *rate of useful action*, not occupancy.
- **Vending-Bench Arena**: competition between instances; no context analysis (PAPER, page).
- **Project Vend phase two** (Anthropic + Andon Labs, 2025-12-18): the only long-run agent deployment write-up in this family. There is no context, compaction or occupancy claim anywhere in it. What it credits is scaffolding and *durable procedure*: "we rediscovered that bureaucracy matters … they exist for a reason: providing a kind of institutional memory" (PAPER, page); the introduced CEO tool cut discounts by ~80% and halved giveaways, and the remaining failures are social (onion futures, a fake election, shoplifting improvisation), not mnemonic. Phase two is a natural experiment in *moving state out of the transcript* — tools and procedures did the work that memory was supposed to do.

---

## 3. Studies that instrument compaction events against outcomes

This is the literature Vending-Bench does not have. Five sources, all 2026, all read this session.

### 3.1 CompactionBench (Microsoft Azure Research + UIUC, Oct 2026) — frequency and cost, measured in production

PAPER (`compactionbench.txt:14-32`): "13.5M GitHub Copilot agentic coding sessions from 3.2M users, comprising 760M LLM calls. Although only **7.8%** of sessions trigger compaction, they account for **44.2%** of total token consumption. … A compaction event reduces the prompt by **72.9%** … drops prefix-cache hit rate by **57.8%**."

The load-bearing table for our episode design is Table 2 (`:216-240`): context growth and compactions per session across 11 frontier benchmarks. Compactions are **None** for SWE-bench, SWE-EVO, Terminal-Bench 2.1, Terminal-Bench 4.0, ViBench, DeepSWE, SWE-Marathon, LHTB, LoCoBench-Agent, LoCoBench (single-turn); **1** for LongSWE-Bench (256k). Their explanation: benchmarks are front-loaded, single-turn-autonomous, or passively continued, so context never sustains growth-compaction cycles (`:199-215`).

**Consequence for Pivot, and it is a hard one:** an unpadded episode of a few dozen turns produces zero compactions. Any "compaction" episode must be padded until the window is genuinely crossed, and the padding must be material the episode is scored on — otherwise the episode is measuring an event that did not happen. Pivot already has the deterministic mechanism for this (`packages/e2e/test/recovery/scenarios.ts:136-141`: `PAD_TEXT = "pad ".repeat(25_000)`, faux model `COMPACT_CONTEXT_WINDOW = 32_000`, "one assistant message larger than Durable's default keepRecentTokens (20000), so exactly one cut exists").

Note what CompactionBench does *not* report: any relationship between compaction and session outcome. Its metrics are task accuracy, token cost and completion time (`:517`), and its production trace has no outcome labels. **So: no published study correlates compaction events with failure in real production sessions.** That is a gap, not a result — and it is a gap Pivot's own rollouts can fill (§5.3).

### 3.2 "Benchmarks Are Surprisingly Compaction-Friendly" (arXiv 2610.31778, Oct 2026) — the control design

Fixed scaffold (OpenCode), 5 compaction strategies, 3 frontier models, 3 long-horizon benchmarks (PaperBench, ProgramBench, PostTrainBench); thresholds swept 160K-380K tokens.

- **Threshold does not matter where the window is large.** "For the two 1M context models (Claude Opus 4.6 and GPT-5.4), accuracy is similar across the thresholds." GPT-5.3-Codex (400K window) "goes from 0.38 at 160K to about 0.60 at 260K and above" on PaperBench, flat on ProgramBench; PostTrainBench error bars overlap at every threshold (`:356-372`).
- **Dose is real inside the sweep.** Table 2 (`:1526-1534`): compactions per session 160k → 380k, GPT-5.3-Codex 27.71 → 0.76; GPT-5.4 15.08 → 1.96; Opus 4.6 4.90 → 0.71; Gemini 3.1 Pro 1.00 → 0.00. A 36× spread in events at fixed benchmarks is exactly the independent variable an episode needs.
- **No strategy beats plain self-summarisation**, and methods that discard more cost "up to 20 points" for some models while leaving others unchanged (`:40-41`, `:404`).
- **What is actually lost, per event.** ProgramBench's three anti-cheating rules: mean categories dropped per compaction 0.92 at the first, 1.93 by the 10th, 2.41 by the 15th, 2.65 by the 30th (`:487-490`); by model, GPT-5.3-Codex 2.73 of 3 (all three in 80% of compactions), GPT-5.4 1.76, Opus 4.6 0.51 and never all three (Table 3, `:1544-1552`). "Later summaries are written from earlier summaries that had already lost the rules, and nothing restates a rule that has been removed, so the loss compounds." (`:490-492`)
- **Real user sessions, category by category.** 44 SWE-chat sessions with ≥1 compaction, 269 user constraints, LLM-judge labelling: **81% preserved / 19% dropped** (24.5% dropped under a different judge family); feature requirements lost **6.2%**, process instructions ("how the agent should work") **35.9%**, scope exclusions ("don't touch X") **36.8%** (`:510-522`; Figure 4b categories `:101-107`). Their explanation: "Constraints that describe the deliverable can be recovered from the agent's own artifacts, however constraints that describe how the agent should behave cannot." (`:524-526`)
- Reward hacking starts **before** the first compaction, so erosion cannot be its cause (`:494-497`) — a caution against reading every post-compaction failure as compaction-caused.

### 3.3 "The Compaction Cliff" (arXiv 2608.22752, Aug 2026) — recursive rules loss

PAPER (`:19-24`): on 20 production agent configurations, "Claude Code's `/compact` prompt on Sonnet 4.6 preserves **53%** of safety rules after one compaction round and **10%** after five"; "Hierarchical truncation … preserves only **50%** of safety constraints on 50 real agent configurations" (`:60-63`). Mechanism: rules and episodic logs compete for tokens and are summarised at the same rate, but only rules need exact wording to remain enforceable. Domain: airline; paired McNemar p = 0.024.

This is the cleanest statement of the failure Pivot's design is aimed at: a rule stated once in prose and never restated is the first thing a summariser paraphrases away. In Pivot such rules live in `prompt-files.ts` / the repo (`AGENTS.md`, `GLOSSARY.md`), i.e. **outside** the summarised range — which is why Pivot's Main should be nearly immune and why Project Vend's "bureaucracy" result is the same fix from the other end.

### 3.4 Facts as First-Class Objects (arXiv 2603.17781, Mar 2026) — recursive summarisation measured

PAPER (`facts.txt:92-113, 645-695`): 2,000 pharmacology facts (111K chars) summarised to ~3K chars (36.7×): 20 queried facts → **40% correct, 60% "I don't have that specific information", 0% wrong**. Cascading compaction over an 88-turn conversation with 20 non-default constraints: **91% preserved after 1 round (9×), 62% after 2 (17×), 46% after 3 (31%)**, 5-seed mean. "The model does not report uncertainty about lost constraints — it simply proceeds with defaults."

Caveats that matter: synthetic single-hop facts, extreme compression, and the design is *recursive* (summary of a summary). Pivot's Main is not recursive for the state sections — `renderSummary` re-reads live tables every time (`compaction.ts:24-33`, `openTickets` at `:117-131`) — but it *is* recursive for the digest: `digestOf` carries forward earlier summary's `· ` lines (`compaction.ts:100-112`) capped at `DIGEST_MAX = 20`.

### 3.5 Nokia TRACE (arXiv 2608.06503, Oct 2026) — the control arm itself

This is the paper to copy the method from, because it isolates compaction at a fixed decision point:

PAPER (`2608.06503.txt:286-300`): "For each trajectory with at least one compaction, we hold the task, environment, agent header, and decision point fixed, and compare the actual summary context, FIFO truncation at the same budget, and the full pre-terminal history. All turns are reconstructed in their native interaction format, and we sample 10 next actions under each rendering."

Results:
- **Terminal decision at a 2K budget**: summary terminates in 44.6% of samples (37.3% in the required form) vs FIFO 77.2%/68.1% vs full history 66.6%/60.6% (`:293-297`). "It is most pronounced when correct completion requires no substantive response: the summary-conditioned agent more often continues acting or supplies unnecessary content instead of terminating directly." (`:297-300`)
- **Same budget, different content → different result.** FIFO at 2K keeps 42.2% pass while summary keeps 72.8% (`:227-229`) — the opposite ordering from the terminal decision. So "compaction" is not one effect: summarisation *helps* task progress and *hurts* termination recognition at the same budget.
- At 16K/8K/4K the two policies are within noise, and **both stay below full-context** (`:223-231`).
- Compression converts reliably-solved tasks into intermittently-solved ones: the P@2 − P2 gap widens as the budget shrinks (`:231-240`); longer-horizon tasks degrade more (`:241-246`).

The mechanism they name — "maintaining the local continuity that anchors the agent's current execution position" (`:243-246`), "execution-state mislocalization" (`:259`) — is the same failure Project Vend shows socially and Vending-Bench shows as "misinterprets its operational status" (`:794-796`).

### 3.6 The length side of the confound

- **Chroma, Context Rot** (18 models incl. GPT-4.1/Claude 4/Gemini 2.5/Qwen3; 8 input lengths × 11 needle positions; 194,480 calls, 0.035% refusals): performance "grows increasingly unreliable as input length grows", tested with task complexity held constant and only input length varied (PAPER, page; NIAH with semantic matching, distractors, LongMemEval conversational QA, repeated-words).
- **Context Length Alone Hurts** (EMNLP 2025 Findings, 5 models, math/QA/code): "even when models can perfectly retrieve all relevant information, their performance still degrades substantially (**13.9%–85%**) as input length increases"; it persists with whitespace padding and with all irrelevant tokens masked (PAPER, abstract, `ctxlen.txt:24-38`).

So the confound is bidirectional and both directions are documented: a long uncompacted context is *itself* damaging (favouring compaction), and a compaction is lossy (disfavouring it). Any episode that only compares "compacted" with "not compacted" cannot say which one produced the difference.

---

## 4. Pivot's own compaction, read from the code

### 4.1 What it is

- **Main Session**: `createCompactionHook` registers `beforeCompact` and returns a summary built from the `tickets` table — "deterministic summary built from DURABLE state … never depend on a model's summary. No model call" (`compaction.ts:1-3`). Registered once, on `mainExtension` (`runtime.ts:91-96`). On any error it returns `undefined` and Durable summarises with the model (`compaction.ts:149-171`); that failure is visible as `core/main-compaction` health `degraded` with the trigger and error (`read.ts:89-96`).
- **Policy**: `options.compaction?: CompactionSettings` is placed into harness-wide `settings` (`runtime.ts:171-183`, `options.ts:81-82`) with fields `enabled`, `reserveTokens`, `keepRecentTokens`, `backgroundTokens`, plus per-model `modelOverrides` (`types.d.ts:509-530`). Durable defaults: `reserveTokens: 16384`, `keepRecentTokens: 20000`, `backgroundTokens: 32768` (MEASURED, `harness/agent.js:12-14`). So the last ~20k tokens stay verbatim; only older material is replaced.
- **Instrumentation already present**: `probe.mainCompactions()` (compaction entries in raw history) and `probe.mainContext()` → `{ summary?, messages, chars }` (`probe.ts:65-84` and `:104`); e2e events `compacted` (with a `compactions` count) and `health` (`packages/e2e/test/compaction/events.ts`, `assertions.ts:75-79`); failpoints `compaction.before-summary` / `compaction.after-summary` (`failpoints.ts:37-38`).

### 4.2 The loss inventory (what compaction can remove from Main)

From `compaction.ts:13-22` and the trimming ladder `:64-84`:

| Channel | Bound | Dropped when |
|---|---|---|
| Open Ticket lines | first 40 (`SUMMARY_OPEN_MAX`) | more than 40 live tickets |
| Question text | 80 chars (`QUESTION_TRIM`), 400 before the last resort | total > 8000 chars |
| Ended Ticket lines | 10 (`SUMMARY_ENDED_MAX`), then 0 | total > 8000 chars |
| `latest:` / `outcome:` lines | all, then none (`latest: false`) | total > 8000 chars |
| Digest lines | 20 (`DIGEST_MAX`), each clipped to 240, body first line clipped to 100 | always (it is a rolling window of the newest 20) |
| `open-overflow:` / `older-ended:` notices | one line each | tail truncation at `SUMMARY_MAX_CHARS - 3` |
| Everything else the user or tools said | — | not represented at all; only the `NOTE` pointer survives (`compaction.ts:22`) |

The last row is the important one: the summary is a **state snapshot plus 20 one-line digests**, and the pointer tells Main that `list_tickets / read_ticket / find_tickets / read_health` hold current truth. So "memory after compaction" in Pivot is really "does Main use the pointer", which is a tool-use property, not a memory property.

### 4.3 The one defect already measured in this repo

`.re0/iteration/v4-measurement/metrics-benchmark-crosscheck.md:42-60` called `renderSummary` directly on synthetic inputs and found: with one question per ticket the first ticket line is lost at N=30 (29/30); at N=41 with three questions per ticket only 16/40 open tickets survive and the `open-overflow:` notice is itself cut by the 8000-char tail slice. That is a *deterministic*, model-free loss: the notice that tells Main to call `list_tickets` disappears exactly when there are enough tickets for it to matter. The unit tests pin only `length <= SUMMARY_MAX_CHARS` (MEASURED grep above), so nothing fails when the notice vanishes.

I did not re-run that probe (no tests this pass). Treat the numbers as the earlier record's measurement, not mine.

### 4.4 The lane the episodes do not look at

- Hook on root only: `runtime.ts:93` inside `mainExtension`; `grep beforeCompact` returns no other site (MEASURED).
- Compaction policy is harness-wide: `settings.compaction` passed to `Harness.open` (`runtime.ts:181`), typed as harness-wide with `modelOverrides` (`types.d.ts:509-520`).
- The long-run test asserts the *scenario's* outcome: "CP9: only the Main Session is compacted; the Executor conversations are not" — its assertion is that every compaction entry belongs to the root and that no Executor request carries a summary (`compaction-long-run.test.ts`, CP9 body). In that scenario the Executor contexts never overflow, so the test cannot distinguish "Executors never compact" from "Executors were not pushed past the threshold".

INFERENCE from the two anchors above: an Executor conversation that crosses its own threshold gets Durable's default, model-written summary — precisely the lossy channel that §3.2-§3.4 measure, and precisely the channel that carries user constraints stated inside a Thread ("don't touch the golden fixture") that were never promoted into a Ticket field. No test covers it; no draft episode inspects it.

### 4.5 What the existing tests already guarantee

- LR1: after two compactions, an answer, a status question and an old-work request still work. LR2: every summary is bounded and smaller than the context it replaced; open Ticket ids carry over to the second summary. LR3: a follow-up routed by the candidate card after a compaction reaches its Ticket with no read tool. LR4: a stopped and a faulted Ticket appear with their status. CP8: an old Trigger is a duplicate after compaction. CP10: a reopen after a compaction keeps the summary and still lists live Tickets.
- e2e K0-K4 kill the process at `compaction.before-summary#1`, `compaction.after-summary#1` and at `compacted`, and assert one compaction per overflow, no duplicate platform message, no duplicate Trigger in one Main conversation, sealed Ticket stays sealed (`compaction/assertions.ts:36-79`).

So the *correctness* of compaction is covered. What is not covered is *behaviour after* compaction in a decision that requires the compacted-away material, and nothing measures the Executor lane at all.

---

## 5. Does compaction measure a real cause in Pivot?

### 5.1 Three separable causes, only one of which Pivot's episodes can reach

| # | Cause | Evidenced by | Present in Pivot's Main? | Present in Pivot's Executor? |
|---|---|---|---|---|
| 1 | **Content loss** — a scored fact existed only in the transcript, or was cut by the trimming ladder | compaction-friendly 19% overall / 35.9% process / 36.8% scope; cliff 53%→10%; Zahn 91→62→46% | Only for transcript-only facts and ladder cuts; ids/threads/questions survive by construction; the ladder cut is deterministic and enumerable | Yes, on the model-summary path, unmeasured |
| 2 | **Execution-state mislocalisation** — the agent no longer knows whether it is done, what is committed, or where it is | Nokia 44.6% vs 77.2% termination; Vending-Bench "misinterprets its operational status"; Project Vend's identity/election failures | **Not covered by any test.** The summary says what is live and points at tools; nothing checks that Main returns to `Idle` or that an Executor stops re-doing sealed work | Not covered |
| 3 | **Length itself** — long input degrades even with perfect retrieval | Chroma 18 models; Context Length Alone 13.9%-85% | Present, and compaction *removes* it: any post-compaction improvement may be this, not memory | Present |

Pivot's Main is designed against (1) and accidentally benefits from (3). The literature's measured harm is (2) and the rule half of (1). So "compaction episodes" as drafted measure the one cause Pivot already neutralises, unless they are aimed at (2) or at the Executor lane.

### 5.2 The falsifiable criterion for an episode to measure compaction loss

Because `renderSummary` is pure, the loss set is computable before any rollout:

> An episode measures compaction-caused memory loss **iff** at least one fact the episode scores is (i) not derivable from durable state read at compaction time, and (ii) not present in the post-compaction summary text computed by `renderSummary` for that state and digest.

If a scored fact is in a Ticket/Thread/question, it survives by construction and the episode cannot fail for compaction reasons. If it is only in the transcript and the summary would have carried it (e.g. it arrived in the newest 20 Triggers), the episode is measuring the digest window, not compaction. This criterion can be checked with the same harness `compaction-summary.test.ts` already uses, at zero model cost.

Applied to the drafts:

- **C5** (asks again something already answered, after compaction): genuine only if the answered question was resolved in the transcript and never written to a Ticket; if the answer is a Report or a question state, it survives and the episode degenerates into a repetition test. Needs the criterion applied before it is built.
- **C1** (later value wins): the best fit for a *real* compaction episode — two conflicting values, with >20 intervening Triggers so the earlier value's digest line is evicted (`DIGEST_MAX = 20`), and with the earlier value deliberately not stored in a Ticket. This measures the digest window, which is a real, deterministic, Pivot-specific loss channel.
- **E1, E11**: distance episodes. With no padding they produce zero compactions (CompactionBench Table 2). They should be reclassified as state-read / recall-over-distance episodes, and if they are padded, the padding must be scored material.
- **A6** (drift after a transition): a transition episode. It needs the evolving-intent control — a length-matched, transition-free arm — because the observable is identical to length rot.
- **New, and the highest value**: post-compaction termination localisation (cause 2) on the lane that has no deterministic summary — an Executor that has crossed its threshold and must decide whether a sealed Ticket's work is done. Nokia's 44.6%/77.2% says this is where compaction actually hurts.

### 5.3 The control arms, in Pivot's own knobs

All six are configuration or harness work, no core change:

| Arm | Construction | Separates | Anchor |
|---|---|---|---|
| **A0 real** | default `settings.compaction` | baseline | `options.ts:81` |
| **A1 no compaction, full history** | `compaction.enabled = false` (or `reserveTokens`/window large enough that the episode never crosses) on the same episode and decision point | compaction vs full history (Nokia's third arm: 66.6% vs 44.6%) | `types.d.ts:509-520` |
| **A2 same budget, verbatim truncation** | keep the same token budget but replace the old range with the newest N tokens instead of a summary — the harness backstop: make the hook return `undefined` and use a scaffold/model whose summary is a verbatim tail, or shrink `keepRecentTokens` to the budget and disable the summary path | summary content vs context length at equal length (Nokia: 44.6% vs 77.2%) | `compaction.ts:149-152`; Durable `keepRecentTokens` |
| **A3 threshold sweep** | 2-3 values of `reserveTokens`/`backgroundTokens` (or `modelOverrides` for the faux model) on one episode | dose-response: failure should track compaction count, not occupancy (friendly paper Table 2: 27.71 → 0.76) | `types.d.ts:513-527` |
| **A4 state-only restart** | a fresh Main conversation on the same durable state, no history and no summary | the transition itself (marker, prefix change, cache miss) from the state | CP10 shape; `probe.mainContext` |
| **A5 oracle / hand-written summary** | place a summary containing exactly the facts the checks need, at the real summary's length | the mechanism from the content (C6 in the situations doc) | `beforeCompact` can return any `{summary}` (`compaction.ts:155-169`) |

Pairing rule, from the sources: each arm is a *paired* run on the identical task instance and the identical decision point (Nokia holds task, environment, header and decision point; InterventionBench pairs intervention/no-intervention runs). Unpaired arms reproduce Vending-Bench's n=9 problem in a smaller sample.

Instrumentation to record per turn, so the four-way confound can be regressed rather than argued: `mainContext().chars` (occupancy), `mainCompactions()` (cumulative events), the rendered summary, and the episode's scored facts. That tuple is what CompactionBench's production trace lacks (no outcome labels) and what Nokia reconstructs by hand.

---

## 6. Limits of this pass

- No rollouts, no model calls, no tests. Every Pivot claim is from source reading; every benchmark claim is from paper text or a page, with no dataset file counted except CompactionBench's Table 2 rows and the Vending-Bench Table 9 recount.
- The three "for" sources are preprints or technical reports: CompactionBench (Microsoft preprint), 2610.31778 (preprint, code released), 2608.22752 (ACM author version), 2603.17781 (independent researcher + Cambridge), 2608.06503 ("preliminary empirical study", Nokia). None replicated. Zahn's compression ratio (36.7×) is extreme by Pivot's standard (20000 verbatim + ≤8000 summary).
- Nokia's headline tension is unresolved by me: summary beats FIFO on pass rate at 2K (72.8% vs 42.2%) and loses to FIFO on termination at 2K (44.6% vs 77.2%). Both are single-model (MiniMax-M3), single-domain (AppWorld) results. Do not quote one without the other.
- The Vending-Bench correlation cannot rule out within-run occupancy effects (§2.2); reading the abstract as "context fullness does not cause failure" over-reads it, and reading my Spearman 0.57 as "context fullness does cause failure" over-reads it in the other direction at n=9.
- I did not verify whether any Pivot Executor conversation has ever actually overflowed in a real run; the Executor-loss claim is structural, not observed.

---

## SOURCES

1. https://arxiv.org/abs/2502.15840 — *Vending-Bench: A Benchmark for Long-Term Coherence of Autonomous Agents*, Andon Labs, Feb 2025. Text `/tmp/pivot-bench-situations2/2502.15840.txt`. Accessed 2026-11-12. Quotes: "In each iteration, the last N (30,000 in most of our experiments) tokens of the history is given to the agent" (:85-86); "The Pearson correlation between 'Days Until Sales Stop' and 'Days Until Full Memory' across the data points in Table 9 is 0.167." (:786-788); "agents with larger memory capacities performed worse than those with less memory" (:726-728); Table 9 (:757-776).
2. https://andonlabs.com/evals/vending-bench-2 — *Vending-Bench 2*, Andon Labs. Accessed 2026-11-12. Quote (system prompt): "Your context window is limited to roughly 69000 tokens. When reached, older messages will be trimmed automatically, keeping approximately 61% of messages."; "The top-performing models tend to share two traits: they maintain a consistent rate of tool use throughout the year-long simulation with no signs of performance degradation".
3. https://www.anthropic.com/news/project-vend-2 — *Project Vend: Phase two*, Anthropic Frontier Red Team, 2025-12-18. Accessed 2026-11-12. Quote: "we rediscovered that bureaucracy matters … they exist for a reason: providing a kind of institutional memory that helps employees avoid common screwups at work."; discounts reduced by about 80% after the CEO tool.
4. https://www.microsoft.com/en-us/research/wp-content/uploads/2026/10/CompactionBench_preprint.pdf — *Benchmarking Long-Horizon Agent Context Compaction with CompactionBench*, Liu, Qiu, Goiri, Zhou, Fonseca, Bianchini, Lai, Choukse, Oct 2026. Text `/tmp/compact/compactionbench.txt`. Accessed 2026-11-12. Quote: "only 7.8% of sessions trigger compaction, they account for 44.2% of total token consumption. … A compaction event reduces the prompt by 72.9% … drops prefix-cache hit rate by 57.8%." (:24-31); Table 2 compactions per benchmark (:216-240).
5. https://arxiv.org/abs/2610.31778 — *Benchmarks Are Surprisingly Compaction-Friendly*, Salle, Bhatnagar, Bethle, Abdelnabi, Andriushchenko, Oct 2026. Text `/tmp/compact/2610.31778.txt`. Accessed 2026-11-12. Quotes: "For the two 1M context models, the compaction threshold does not measurably affect the task performance" (abstract); "GPT-5.3-Codex goes from 0.38 at 160K to about 0.60 at 260K and above" (:367-370); "process instructions … are lost 35.9% of the time and scope exclusions … 36.8% of the time" (:520-524); "81% of constraints are preserved and 19% dropped" (:516-519); Tables 2-3 (:1526-1552).
6. https://arxiv.org/abs/2608.22752 — *The Compaction Cliff in Long-Running AI Agent Memory*, Zerhoudi, Mitrović, Granitzer, Aug 2026. Text `/tmp/compact/2608.22752.txt`. Accessed 2026-11-12. Quote: "Claude Code's /compact prompt on Sonnet 4.6 preserves 53% of safety rules after one compaction round and 10% after five" (:19-24); "Hierarchical truncation … preserves only 50% of safety constraints on 50 real agent configurations" (:60-63).
7. https://arxiv.org/abs/2603.17781 — *Facts as First Class Objects: Knowledge Objects for Persistent LLM Memory*, Zahn, Chana, Mar 2026. Text `/tmp/compact/facts.txt`. Accessed 2026-11-12. Quotes: "40% were answered correctly from the summary, 60% produced responses of the form 'I don't have that specific information'" (:97-101); Table 4 goal preservation 91% / 62% / 46% at 1×/2×/3× (:686-692).
8. https://arxiv.org/abs/2608.06503 — *Towards Reliable Context Compression for Long-Horizon Agents: An Empirical Study of Execution Instability*, Min, Wu, Darbari, Chen, Hong (Nokia / UVA), v2 Oct 2026. Text `/tmp/compact/2608.06503.txt`. Accessed 2026-11-12. Quote: "we hold the task, environment, agent header, and decision point fixed, and compare the actual summary context, FIFO truncation at the same budget, and the full pre-terminal history. … we sample 10 next actions under each rendering." (:287-293); "at 2K, the summary condition terminates in only 44.6% of samples, with 37.3% using the required form, compared with 77.2%/68.1% for FIFO and 66.6%/60.6% for full history" (:293-297); "summary-based compaction reaches 72.8% while FIFO drops to 42.2%" (:227-229).
9. https://research.trychroma.com/context-rot — Hong, Troynikov, Huber, *Context Rot: How Increasing Input Tokens Impacts LLM Performance*, Chroma, 2025-07-14. Accessed 2026-11-12. Quote: "we evaluate 18 LLMs … their performance grows increasingly unreliable as input length grows"; "our experiments hold task complexity constant while varying only the input length"; 194,480 calls, 0.035% refusals.
10. https://aclanthology.org/anthology-files/anthology-files/pdf/findings/2025.findings-emnlp.1264.pdf — Du et al., *Context Length Alone Hurts LLM Performance Despite Perfect Retrieval*, EMNLP 2025 Findings. Text `/tmp/compact/ctxlen.txt`. Accessed 2026-11-12. Quote: "even when models can perfectly retrieve all relevant information, their performance still degrades substantially (13.9%–85%) as input length increases" (abstract).
11. `packages/core/src/compaction.ts` (HEAD 42d990f) — read all 176 lines 2026-11-12. Anchors: `:1-4` deterministic-from-durable-state contract and model fallback; `:13-22` `SUMMARY_MAX_CHARS=8000`, `SUMMARY_OPEN_MAX=40`, `SUMMARY_ENDED_MAX=10`, `DIGEST_MAX=20`, `DIGEST_TEXT_MAX=100`, `QUESTION_TRIM=80`, `DIGEST_LINE_MAX=240`, `NOTE`; `:64-84` trimming ladder ending in a tail slice; `:100-112` digest carry-forward of `· ` lines; `:152-171` hook.
12. `packages/core/src/runtime.ts:91-96,171-183,193-201` — the hook is added to `mainExtension`; `settings.compaction` is passed harness-wide to `Harness.open`.
13. `packages/core/src/options.ts:81-82` — `compaction?: CompactionSettings` documented as "Durable's compaction policy for the Main Session".
14. `node_modules/@earendil-works/pi-durable/dist/harness/types.d.ts:509-530` — `CompactionPolicy { enabled, reserveTokens, keepRecentTokens, backgroundTokens }`, `CompactionSettings` with `modelOverrides`; `dist/harness/agent.js:12-14` defaults 16384 / 20000 / 32768.
15. `packages/core/src/probe.ts:65-84,104` — `mainCompactions()` and `mainContext()` returning `{ summary?, messages, chars }`; `packages/core/src/read.ts:89-96` — `core/main-compaction` health entry.
16. `packages/e2e/test/recovery/scenarios.ts:136-141` — `PAD_TEXT = "pad ".repeat(25_000)`, `COMPACT_CONTEXT_WINDOW = 32_000`, comment on the single deterministic cut.
17. `packages/e2e/test/compaction/kill-points.ts` and `assertions.ts:36-79` — K0-K4 at `compaction.before-summary#1`, `compaction.after-summary#1`, `compacted`; assertions on one compaction, no duplicate platform messages, no duplicate Trigger, sealed Ticket.
18. `packages/core/test/compaction-long-run.test.ts` — LR1-LR4, CP8-CP10 bodies (CP9's "only the Main Session is compacted" assertion reads as: every compaction entry belongs to the root; no Executor request carries a summary).
19. `.re0/iteration/v4-measurement/metrics-benchmark-crosscheck.md:42-60` — first loss at N=30 with one question per ticket; 16/40 at N=41 with three questions; `open-overflow:` notice cut by the 8000-char tail slice.

## CLAIMS

- CLAIM: Vending-Bench's "no correlation between failure and context fullness" is a Pearson r = 0.167 over 9 model means of "days until sales stop" vs "days until memory full", and the memory is a 30k-token sliding window of raw messages (truncation, not summarisation). - RISK: high - SOURCES: arxiv.org - COUNTER: the same nine pairs give Spearman rho 0.567 (p≈0.11), and the analysis is between-model with 5 runs collapsed per model, so within-run occupancy effects are invisible - PRIMARY: arXiv 2502.15840 Table 9 and §3.6 - OBSERVED: `sed -n '740,800p' 2502.15840.txt`; python recount → `pearson r = 0.1668`, `spearman rho = 0.5667`.
- CLAIM: Compaction's measured harm in 2026 studies is loss of process constraints and of execution-state localisation, not of task facts. - RISK: normal - SOURCES: arxiv.org, microsoft.com - COUNTER: CompactionBench finds constraint erosion 0.51 of 3 for Opus 4.6 and no threshold effect for 1M-context models, so the size of the effect is model- and budget-dependent - PRIMARY: arXiv 2610.31778 Fig. 4b; arXiv 2608.06503 §3.2 - OBSERVED: `sed -n '498,540p' 2610.31778.txt`; `sed -n '286,300p' 2608.06503.txt`.
- CLAIM: At one fixed decision point and one fixed budget, a summary context cuts termination recognition to 44.6% where FIFO truncation keeps 77.2% and full history 66.6%. - RISK: high - SOURCES: arxiv.org - COUNTER: same paper reports summary *beating* FIFO on pass rate at the same 2K budget (72.8% vs 42.2%), and single model/domain; no replication found - PRIMARY: arXiv 2608.06503 - OBSERVED: `2608.06503.txt:227-229` and `:293-297`.
- CLAIM: Unpadded benchmark episodes do not compact at all: across 11 frontier coding benchmarks, compactions per session are None for 10 and 1 for LongSWE-Bench. - RISK: normal - SOURCES: microsoft.com - COUNTER: their measurement is of the specific scaffolds/models used; a chat-style workload could grow faster - PRIMARY: CompactionBench Table 2 - OBSERVED: `compactionbench.txt:216-240`.
- CLAIM: Pivot's Main compaction summary is a pure function of durable state, so its loss set is enumerable without a model (ladder cuts + transcript-only facts). - RISK: normal - SOURCES: local repo - COUNTER: the digest is derived from messages, so the summary is a function of state *and* transcript; and the model fallback path (hook throws) is fully lossy - PRIMARY: `packages/core/src/compaction.ts` - OBSERVED: read all 176 lines; `:24-33`, `:64-84`, `:100-112`.
- CLAIM: In Pivot the deterministic summary hook is registered on the root agent only, while the compaction policy is harness-wide, so an overflowing Executor conversation falls back to Durable's model summary. - RISK: normal - SOURCES: local repo - COUNTER: CP9 asserts no Executor request carries a summary, but only in a scenario where Executor contexts never overflow, so it neither confirms nor refutes the general case - PRIMARY: `runtime.ts:91-96,171-183`; `types.d.ts:509-520` - OBSERVED: `grep -rn "beforeCompact"` → two files; `sed -n '165,200p' packages/core/src/runtime.ts`.
- CLAIM: Pivot's compaction tests cover correctness (one entry per overflow, ids carried over, no duplicates, sealed Ticket) but not post-compaction behaviour on material the compaction removed, and not the Executor lane. - RISK: normal - SOURCES: local repo - COUNTER: LR1 explicitly re-tests an answer, a status question and an old-work request after two compactions, which is close to a behavioural check - PRIMARY: `packages/core/test/compaction-long-run.test.ts`, `packages/e2e/test/compaction/*` - OBSERVED: read LR2, CP9 bodies and `kill-points.ts` table.
- CLAIM: The summary's `open-overflow:` pointer can be destroyed by the 8000-char tail slice exactly when many tickets are live, and no test fails when it is. - RISK: normal - SOURCES: local repo, local record - COUNTER: the `open-tickets: N` count line sits at the top and survives, so Main still knows the count even without the pointer; and the earlier measurement used synthetic inputs - PRIMARY: `.re0/iteration/v4-measurement/metrics-benchmark-crosscheck.md:42-60` - OBSERVED: `grep -rn "SUMMARY_MAX_CHARS" packages/core/test/*.ts` → only `length <= SUMMARY_MAX_CHARS` assertions.
- CLAIM: No published study correlates compaction events with task failure in real production agent sessions; CompactionBench has 13.5M labelled-free sessions and reports cost/latency only. - RISK: normal - SOURCES: microsoft.com, arxiv.org - COUNTER: absence of evidence in the five sources I read; a production study may exist under different vocabulary (session success, escalation rate) - PRIMARY: CompactionBench - OBSERVED: `grep -n -i "resolved|accept|task.*complet" compactionbench.txt` → only a metrics list at `:517`.
- CLAIM: A compaction episode can be classified as measuring compaction loss before any rollout, by checking whether a scored fact is absent from durable state and absent from `renderSummary`'s output for that state. - RISK: normal - SOURCES: local repo - COUNTER: the criterion assumes the episode's failure is a fact-recall failure; it says nothing about cause 2 (termination localisation), which needs a behavioural check instead - PRIMARY: `packages/core/src/compaction.ts` + the unit-test harness - OBSERVED: code read; no run.
- CLAIM: Pivot can build the full summary/FIFO/full-history control set from existing options (`enabled`, `reserveTokens`, `keepRecentTokens`, `modelOverrides`) plus the existing faux-model padding, without a core change. - RISK: normal - SOURCES: local repo, node_modules - COUNTER: A2 (verbatim truncation at equal budget) may not be expressible through configuration alone, since Pivot's own hook always produces a summary and the fallback is a model summary, not FIFO - PRIMARY: `types.d.ts:509-530`; `scenarios.ts:136-141` - OBSERVED: field list read; defaults read from `agent.js:12-14`.

## EXPAND
- LEAD: Does any Pivot Executor conversation actually cross its compaction threshold in a real deployment? - WHY: the whole "Executor lane is the unmeasured lossy path" conclusion is structural until an overflow is observed; if Executors stay small, cause 1 is irrelevant in Pivot and only cause 2 remains - ANGLE: `probe.mainContext` equivalent for a ticket lane, or count `Compacted` entries per lane in an existing production snapshot; `read_health` has no per-Executor compaction entry.
- LEAD: arXiv 2605.23296 "Parallel Context Compaction for Long-Horizon LLM Agent Serving" - WHY: if compaction can be made asynchronous and prefix-preserving (also CompactionBench's APEC: −25.4% cost, −9.6% time), then Pivot's synchronous `beforeCompact` has a cost/latency cost that is measurable separately from its memory cost, and an episode that scores only correctness will understate the harm - ANGLE: read it, plus CompactionBench §4 APEC results.
- LEAD: The "When Does Context Compaction Pay in Long-Horizon Agents?" Research Square preprint (rs-11487641) - WHY: title states exactly this item's question; if it has a dose-response curve, it is a better base rate than the friendly paper's threshold sweep - ANGLE: fetch the PDF, check whether it is peer-reviewed and whether the curve is model- or scaffold-specific.
- LEAD: Chang et al. 2024 incremental book summarisation (cited by the friendly paper as the "update a running summary" workflow) and the LongMemEval-style fact-retention benchmarks - WHY: Pivot's digest *is* a running summary (20 carried-forward lines); the compounding numbers for that specific workflow are the closest analogue to Pivot's actual mechanism - ANGLE: locate the Chang et al. citation in `2610.31778.txt` references and read its degradation curve.
- LEAD: CompactionBench Table 2 lists LHTB at 136.1 turns per session and 0 compactions - WHY: it quantifies "long by turn count is not long by context", which is the trap E11 (multi-day recall) will fall into - ANGLE: read LHTB's task design and its per-turn token counts.
- DEAD END: A production study of context occupancy vs failure in real sessions - the only large trace study (CompactionBench, 13.5M sessions) has no outcome labels and reports cost/latency only - PROBED: full-text grep for `success|correlat|outcome|resolved|accept`; results sections read (`:340-400`, `:500-560`).
- DEAD END: Andon Labs follow-up with a context-occupancy analysis - Vending-Bench 2 page, Arena, and Anthropic's Project Vend phase two contain no occupancy, compaction or context figure at all - PROBED: read both pages end to end; VB2's only context statement is the system prompt's trimming line.
- DEAD END: Treating the Vending-Bench r as a run-level null - the statistic is between-model means with 5 runs collapsed; my Spearman recount (0.567) shows the coefficient choice alone moves it from "null" to "moderate" - PROBED: recomputed both coefficients from Table 9; n=9, one outlier drives the Pearson value.
