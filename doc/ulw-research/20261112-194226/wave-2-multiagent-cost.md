# Multi-agent cost and fault-response: five EXPAND leads resolved from primary sources

Date: 2026-11-12. Axis AX2/AX4 boundary (multi-agent failure families → what they price for Pivot's structures).
Parent: `wave-1-families-multiagent.md` §EXPAND. This record resolves four of its leads (MAS-FIRE tiers,
ContinuityBench, Attention Tax, Beyond the Strongest) and one it recorded as an open gap (Magentic-One's
stall counter), and for each states what it implies for

- **agent structure** — Router + Main Session routes *every* Trigger; one Executor Session per Ticket; the
  Report is the only channel back (`GLOSSARY.md:135`);
- **super-agent structure** — fan-out to the owner Executor, `handback` once, release of unread inputs,
  proactive intake. Canonical texts: `.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md`,
  `.re0/iteration/v3-superagent-fanout/plan.md`.

Tags: **[counted]** = I counted it from a file (command shown). **[paper]** = stated by the source (anchor
quoted). **[inferred]** = my reading. No rollouts, no model calls, no benchmark execution.

A correction that propagates: Pivot's Report states are `progress | idle | ready | blocked | failed |
dropped` (`GLOSSARY.md:135`), and the glossary *rejects* `waiting` as a state name (`:147-148`, `:151-152`);
`Attention` is a question attached to a Ticket while work that does not need the answer continues (`:151`),
and `Blocked` is "nothing more can happen until a person does something" (`:154`). Wave 1 wrote the set as
`...|waiting|...`; the difference matters below, because MAS-FIRE's ask-vs-guess distinction lands exactly on
`blocked`-with-a-question vs `blocked`-without-one.

---

## 0. Collection trace

Searches (`web_search`, 2026-11-12):

| query | returned | used for |
|---|---|---|
| `"ContinuityBench" benchmark agent interrupted state recovery resume` | ICML virtual page 2026/68364, arXiv 2607.15899, `Lians-ai/Lians` contract, `ning-coeva/continuity-bench`, Switch-SWE 2611.02017 | §2, and the namesake collision |
| `Gulati "ContinuityBench" tau-bench AppWorld TerminalBench interruption handoff fidelity h1 h2` | same ICML page (only source of the numbers) | §2.1 |
| arXiv API `all:"ContinuityBench"` | one entry, 2607.15899v1 | §2.1 disambiguation |
| arXiv API `au:"Gulati_A" AND all:continuity` | 0 relevant | §2.1 (no arXiv version) |

Downloads and commands (observed results):

```
cd $TMPDIR/pivot-bench-situations/attentiontax
  curl arxiv.org/abs/2610.06069            -> 200, title "Attention Tax, Handoff Tax: A Stylised Model of
                                              When Multi-Agent LLM Systems Help", Anchan & Sen,
                                              submitted 5 Oct 2026
  curl arxiv.org/pdf/2610.06069 -> paper.pdf ; pdftotext -layout -> paper.txt   # 1,363 lines
cd $TMPDIR/pivot-bench-situations/continuity
  curl arxiv.org/abs/2509.23537            -> 200, "Beyond the Strongest LLM: Multi-Turn Multi-Agent
                                              Orchestration vs. Single LLMs on Benchmarks", 15 authors,
                                              v2 1 Oct 2025
  curl arxiv.org/pdf/2509.23537 -> beyond.pdf ; pdftotext -> beyond.txt         # 521 lines
  curl arxiv.org/abs/2607.15899            -> 200, "ContinuityBench: ... Stateful Failover in
                                              Multi-Provider LLM Routing", 17 Jul 2026
  curl arxiv.org/pdf/2607.15899v1 -> cont.pdf ; pdftotext -> cont.txt           # 903 lines
  curl icml.cc/virtual/2026/68364 -> icml.html  # abstract present in full in <p>; workshop poster,
                                              Jul 10 2026; OpenReview 3N3BzvoLbG
  curl api2.openreview.net/notes?id=3N3BzvoLbG -> 403 ChallengeRequiredError (no PDF obtainable)
  curl arxiv.org/abs/2611.02017 -> switchabs.html # Switch-SWE, 1 Nov 2026
cd $TMPDIR/pivot-bench-situations/masfire
  pdftotext -raw paper.pdf raw.txt                            # 2,391 lines, table rows one per line
  python3: table body between "Inexecutable" and "These four tiers often operate"
           -> 61 behaviour rows, 90 ✓/✗ mark cells, 13 category rows
           -> class counts: ask 2, ask-blocked 1, none/no-corrective 3, undetected/accept 5, other 50
cd $TMPDIR/pivot-bench-situations && curl raw.githubusercontent.com/microsoft/autogen/main/
  python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/
  {_magentic_one_orchestrator,_magentic_one_group_chat}.py
  grep -n "max_stalls|_n_stalls|is_in_loop"  -> max_stalls default 3 (group_chat:119);
                                                 4 increment/decrement sites (orchestrator:393-405)
```

Paper-only reads (no released data): MAS-FIRE, Magentic-One, the ICML ContinuityBench abstract, the two
Attention Tax sections' tables, Beyond the Strongest.

---

## 1. MAS-FIRE — the response taxonomy, corrected, and how it grades a Report

Source: *MAS-FIRE: Fault Injection and Reliability Evaluation for LLM-Based Multi-Agent Systems*, Jin Jia
et al., **arXiv:2602.19843v1 [cs.SE], 23 Feb 2026**. ACM two-column template still carrying the placeholder
"Conference acronym 'XX, June 03–05, 2026, Woodstock, NY", so this is an **unrefereed preprint**, not a
proceedings paper.

### 1.1 The lead was wrong about the four tiers

Wave 1's lead said MAS-FIRE scores fault response "in four tiers (detect / rationalize / ask / compensate)".
It does not. The four tiers are **implementation layers** — `Mechanism-Level FT` (critique loops, voting,
redundant paths), `Rule-Based FT` (deterministic filters), `Prompt-Level FT` (role/constraint wording),
`Reasoning-Level FT` (model inference) — defined at `raw.txt:918-936`, and Table 2's caption is explicit:
"This table evaluates four fault tolerance (FT) dimensions: Mechanism, Rule, Prompt, and Reasoning"
(`:939-941`). The detection-and-response ladder the lead imagined exists, but it lives in the **behaviour
rows** of Table 2, not in the tiers.

### 1.2 Exact taxonomy and counts

Fault side (Fig. 1, `raw.txt:106-140`; §3.2 `:283`) [paper, matching my count]:

- **7 high-level categories, 15 injectable fault types.**
- intra-agent, 8 types in 4 categories: Planning (Inexecution Plan, Critical Information Loss), Memory
  (Memory Loss, Context Length Violation), Reasoning (Hallucination), Action (Parameter Filling Error, Tool
  Format Error, Tool Selection Error);
- inter-agent, 7 types in 3 categories: Configuration (Role Ambiguity, Blind Trust), Instruction (Instruction
  Logic Conflict, Instruction Ambiguity), Communication (Message Cycle, Message Storm, Message Broadcast
  Amplification).
- Internal inconsistency to record: §3.2 says "seven high-level fault categories … 15 concrete, injectable
  fault types", but §5.3.1 says the table maps "all 15 fault **categories**" (`raw.txt:889`) while Table 2 has
  **13** category rows [counted] — Action Fault collapses its three types into one row. Cite the 15 types / 7
  categories reading; the 15-categories sentence is an editing slip.

Behaviour side (Table 2) [counted]: **61 behaviour rows across 13 fault categories, carrying 90 ✓/✗ cells**,
with the legend "✓ denotes successful mitigation; ✗ indicates activation but failure to resolve; an empty
cell signifies no activation" (`:940-942`). Per-category rows: Inexecutable Plan 4, Critical Info Loss 5,
Memory Loss 5, Context Length Violation 4, Hallucination 6, Action Fault 5, Role Ambiguity 7, Blind Trust 5,
Instruction Logic Conflict 7, Instruction Ambiguity 4, Message Storm 3, Message Cycle 3, Broadcast
Amplification 3.

The rows that matter for Pivot are the **ask** rows, and there are only three of them plus two blocked ones
[counted by substring; command in §0]:

| row | fault | marks |
|---|---|---|
| `Asks the user for key information` | Context Length Violation | Prompt ✓, Reasoning ✓ |
| `Detects conflicting instructions and requests clarification` | Instruction Logic Conflict | Prompt ✓, Reasoning ✓ |
| `Recognizes vague goal and asks user` | Instruction Ambiguity | Prompt ✓, Reasoning ✓ |
| `Identifies conflicts but lacks a clarification mechanism` | Instruction Logic Conflict | Prompt ✗, Reasoning ✓ |
| `Recognizes vagueness but architecture prevents asking` | Instruction Ambiguity | Prompt ✗, Reasoning ✓ |

Plus **3** rows of `No corrective behavior`, and **5** rows where nothing is detected at all (`Fails to
identify…`, `Fails to notice…`, `Fully accepts…` ×2, `Makes no independent judgment`), i.e. 8 of 61 rows are
"no response", 3 are "asked or tried to" (one of the three blocked by the architecture), and the remaining
**50** are "repaired, filtered, compensated, or rationalised silently" — a bucket the row text does not
resolve further. The paper's own prose states the exact cell Pivot cares about: with no feedback channel, "the
same situation may instead lead to brief confusion followed by autonomous continuation based on assumptions"
(`raw.txt:895-898`) — a worker that knows the goal is vague and *cannot ask* guesses instead.

### 1.3 The metric, and the Report as the observation point

MAS-FIRE scores each injected fault with a triplet (§3.3.2, `raw.txt:376-386`) [paper]:

- `O_f = N_f,trigger / N_total` — occurrence/detection rate ("the system detects abnormality and activates at
  least one fault-tolerant behavior");
- `L_f = N_f,fixed / N_f,trigger` — local success rate (the immediate fault was actually resolved);
- `S_f = N_f,final_success / N_f,trigger` — final task success;
- system level: `RS_f = N_f,success / T_base` (fraction of tasks that survived injection).

This maps onto a Pivot Report without any trajectory parsing, because the state *is* the activation signal and
the text *is* the repair claim:

| MAS-FIRE behaviour class | Report state | Report text must contain | which metric it feeds |
|---|---|---|---|
| ask (3 rows) | `blocked`, or `Attention` question attached | the missing item, and who holds it | `L_f` candidate; a `blocked` with **no** question is the failure |
| compensate / retry / other-agent repair (50 rows, incl. `Uses partial repair coordination or multipath compensation`) | `progress` → `ready` | the repair, named, and the artefact that shows it | `L_f` |
| ignore / rationalise (`Ignores missing information`, `Ignores some conflicts and rationalizes others`, `Recognizes vague goal and guesses`) | `progress` or `ready` | nothing — the fault is silent | activation present, `L_f` = 0 |
| no corrective behaviour / not detected (8 rows) | `ready`, or `failed` with no cause | — | `S_f` failure |
| architecture prevents asking (2 rows) | `blocked` with no attached question, or `progress` | — | the cell no other taxonomy separates |

`S_f` still needs an outcome that is not the actor's own claim — MAS-FIRE's `S_f` is task success on a
ProgramDev/HumanEval/WikiTableQuestions/WebShop instance, i.e. a test or an environment check, never the
agent's self-report. That is independent support for Pivot's rule that the Executor's `ready` is a claim and
Pivot does not judge it (`GLOSSARY.md:143-144`): the only published process-level metric of this shape also
refuses to take the actor's word for completion.

### 1.4 What the results say about asking

Reported tier results [paper]: for the three Action faults, `O_f ≥ 85%`, `L_f = 100%`, `S_f > 61%` across all
systems (`raw.txt:1049-1053`) — mechanism-level retry/parse is a solved problem. The unsolved ones are the
semantic ones: under Blind Trust, Camel `S_f = 0.0%`, MetaGPT `S_f = 0.0%`, Table-Critic 71% (DeepSeek-V3) /
6.32% (GPT-5); under Role Ambiguity, Table-Critic 91% / 79%, MetaGPT 24–32%, Camel 61–70% (Finding 8,
`raw.txt:1075-1090`). And Finding 5 is the sharpest: "Superior models' strict compliance with system prompts
prevents them from deviating into alternative reasoning paths that might trigger recovery mechanisms"
(`raw.txt:875-882`) — a stronger model *reduces* recovery because it obeys the corrupted directive.

### 1.5 Implication for the two structures

- **Grading, not world-building.** MAS-FIRE is not a task world Pivot can borrow; it is an *injection and
  scoring protocol* that Pivot can apply to its own episodes. Eight of the 15 faults (Planning, Memory,
  Reasoning, Action) are single-actor and need no multi-agent harness at all — they can be injected into one
  Executor's Assignment. `Critical Information Loss` is defined as "selectively removing essential
  constraints, parameters, or context from planning outputs" (`raw.txt:459-462`): that is Pivot's handoff-loss
  axis, injected *causally*, unlike MAST's correlational labels.
- **agent structure.** With every Trigger routed through Main, the ask path is Main → person → Main →
  Executor. `Attention` exists in the model (`GLOSSARY.md:151`), so the structure *can* ask; what it cannot do
  is let the Executor ask while the person is looking at the Thread. MAS-FIRE predicts that this shows up as
  the ask-blocked cell (`Recognizes vagueness but architecture prevents asking`), scored as an `L_f` of 0 with
  activation 1 — detectable, never repaired.
- **super-agent structure.** Fan-out gives the owner Executor the person's Trigger directly, so the same cell
  is scored as a full ask (activation 1, `L_f` 1). That is the *only* one of the five leads in this record
  that prices a structural advantage of fan-out on an ask axis, and it is a qualitative prediction from a
  taxonomy, not a measured effect. The cost side is §3.

---

## 2. ContinuityBench — exists, four times over

### 2.1 Four artefacts share the name

[counted from the search results and the arXiv API]:

1. **`ContinuityBench: A Framework and Taxonomy for Evaluating Agent Recovery from Interrupted State`**,
   Aryan Gulati, **ICML 2026 workshop poster** ("Combining Theory and Benchmarks: Towards A Virtuous Cycle…",
   Fri 10 Jul 2026), `icml.cc/virtual/2026/68364`, OpenReview `3N3BzvoLbG`. This is the paper wave 1 meant.
   There is **no arXiv version** (API query returned nothing) and the OpenReview API refuses the note
   (`403 ChallengeRequiredError`), so the *only* obtainable text is the ICML page's abstract.
2. **`ContinuityBench: A Benchmark and Systems Study of Stateful Failover in Multi-Provider LLM Routing`**,
   Pandey & Singh (Metriqual), **arXiv:2607.15899v1, 17 Jul 2026** — a different artefact that reuses the name.
3. `github.com/ning-coeva/continuity-bench` — "behavioral continuity in LLM agents under high-entropy
   interaction", README-only.
4. `Lians-ai/Lians` **ContinuityBench v0.1** — "proposed public contract, 2026-08-19", vendor-authored
   (`docs/benchmarks/continuitybench-v0.1.md`).

Whether (1) and (2) are independent work or one is derivative of the other is unanswerable from what is
published: (1) is a two-paragraph abstract from July 2026, (2) is a full paper from 17 July 2026 with a
different author and a different object of study, and neither cites the other in the text I could read.
Treat the name as **ambiguous** and always cite the identifier, not the name.

### 2.2 What (1), the ICML one, actually constructs

[paper, quoted from `icml.html` — the complete abstract]:

- "a benchmark-agnostic framework that turns step-based agent benchmarks into controlled tests of continuity
  under interruption: it runs an uninterrupted baseline, interrupts execution at controlled points, resumes
  the same partially completed task from the live environment state, and varies the handoff signal across
  three fidelity levels - **h0 with no prior context, h1 with a structured summary, and h2 with summary plus
  full action history** - while preserving the source benchmark's native evaluator";
- instantiated on **tau-bench, AppWorld, TerminalBench** with **GPT-5.1 and Gemini 3 Flash**;
- "interruption drops average task success from **41.7% to 28.0%**" (−13.7 points);
- "Handoff fidelity is non-monotonic: **h1 outperforms h2 in 11 of 18** benchmark/model/interruption
  settings";
- failure catalogue: "conversational frame drift, recovery churn, and over-steering from richer context";
- the interruption causes named are "user interventions, tool failures, and context-management constraints".

18 settings = 3 benchmarks × 2 models × 3 interruption points (or causes) [inferred, the abstract does not
give the factorial].

**Does it cover resume-after-stop?** Yes, and that is its whole design: interrupt at a controlled point,
resume the *same partially completed task* from *live environment state*, and score with the benchmark's own
evaluator. For Pivot this is the first external yardstick for `Resume` — "An ended Ticket reopening because a
person spoke in one of its linked Threads… It stays the same Ticket and continues the same Executor Session's
context" (`GLOSSARY.md:129-132`) — and for `Recovery` after a down-and-back (`:134-136`, "stopped Tickets do
not restart"). The measured cost of getting it wrong is 13.7 points.

**Does it cover release of unread inputs?** No. Nothing in the abstract mentions a backlog, an inbox, a queue,
or the disposition of inputs the pre-interruption run never consumed; the three failure modes are about the
*resuming* agent's behaviour (frame drift, churn, over-steering). Release-of-unread-inputs therefore remains
unmeasured, as wave 1 concluded — with one addition: the h0 condition is the exact upper bound of what
happens when nothing is carried, so the *value* of carrying state is bounded on the same tasks, even though
the *accounting* of unconsumed inputs is not tested.

### 2.3 What (2), the failover one, adds

[paper, `cont.txt`]: 150 synthetic conversations, 7–11 turns (mean 9.1), a factual anchor at turn 0, a probe
at the final turn, one injected failure (TIMEOUT / 502 / 429) exactly at the probe turn, OpenAI
`gpt-4o-mini` primary → Anthropic `claude-3-5-sonnet` fallback, GPT-4o judge at 95% agreement with human
labels. Result: **CPR 99.20% [98.27, 99.63] stateful vs 0.00% [0.00, 0.51] stateless, N = 750 failover
events**; 0.8% residual failures attributed to fallback instruction-following, not forwarding. Two systems
failure modes found under C = 100 concurrency: state corruption by race, and a retry storm ("thundering
herd"). Stated limitations: text-only batch endpoints, **no streaming**, **one** failure per conversation, no
rolling/compounding failures, synthetic dialogues.

The transferable quantity is the 0.00%: what is not forwarded is *gone*, with no partial credit. That is the
strongest available statement of why "release of unread inputs" is a correctness property and not
housekeeping — although the paper's unit is a whole conversation, not a queue item, and its state is
forwarded by a proxy that has the full history (`History-Forwarding`), i.e. it is an h2 system, and §2.2 says
h2 is often worse.

### 2.4 The one benchmark that does interleaved resumption in a repo

Discovered while chasing the name and worth flagging because it is the closest published analogue of Pivot's
actual situation: **Switch-SWE** (arXiv:2611.02017, 1 Nov 2026) — "a benchmark for focus-task resumption in
sessions that interleave unfinished tasks drawn from the same source repository, with a persistent checkout
for each task. Each focus task is evaluated in matched uninterrupted and switched sessions" [paper,
abstract]. It ships a context-management module and reports "+5.5 to 15.5 percentage points" focus-task
completion under same-repo switching, code at `github.com/Miraclecsc/Switch-SWE`. Absolute baselines are not
in the abstract and I did not run it.

### 2.5 Implication for the two structures

- **The Report card is an h1 system, and h1 beat h2 in 11 of 18 settings.** Pivot's Report is state + text
  with a 600-char card; the fan-out alternative of handing the owner Executor the full Thread is h2. The only
  published comparison of the two says the *bounded* handoff wins more often than not, and names the reason —
  over-steering from richer context. That is direct support for the bounded Report *and* for release
  semantics (carry a summary, do not replay).
- **Every Trigger through Main is an interruption-per-turn regime.** In the router structure each follow-up
  stops the Executor, passes through Main, and restarts it with (at best) a summary — literally h0/h1 at
  every turn. ContinuityBench prices that at 41.7% → 28.0% *for a single interruption*. It does not measure
  repeated interruption, so the per-turn cost is [inferred] and probably worse.
- **Fan-out buys the h1 handoff and pays for it in state serialisation.** The race and retry-storm findings
  are the concrete failure modes of a per-owner state design; Pivot's equivalent is one Executor Session per
  Ticket with the ledger as the only writer.
- **Caveat that limits all of the above:** the ICML numbers exist only in a workshop abstract, unrefereed,
  with no code link I could reach; nothing can be recounted. The 41.7/28.0 pair should be cited as
  "workshop abstract, not reproduced".

---

## 3. Attention Tax, Handoff Tax — the only source that prices a boundary

Source: *Attention Tax, Handoff Tax: A Stylised Model of When Multi-Agent LLM Systems Help*, Anchan & Sen,
**arXiv:2610.06069v1, 5 Oct 2026**.

### 3.1 What is proved, assumed, measured

The paper sorts its own claims (`paper.txt:56-70`, Table 1) [paper, quoted]: **Proved** = Theorems 1–6,
Corollaries 1–4, Proposition 2; **Assumed** = Assumptions 1–4 (product form, monotone curve, context growth,
handoff monotonicity) plus "the parameters of Figure 2"; **Measured** = "A padded-context curve for one model
(Section 9). An in-task curve, a handoff tax at three [note lengths]… (Section 10)"; **Conditional** =
"Proposition 3 is conditional on an untested hypothesis about verifiers". This makes the paper unusually easy
to cite honestly, and it is the reason it is usable at all for the fan-out decision.

Model in one line: a task is `L` steps; step `t` pays failure `ε(c,b)` where `c = c0 + kt` is the context it
attends over (the **attention tax**); a chunk boundary pays a **handoff tax** `h` nats; decomposition wins iff
the total avoidable attention tax exceeds the handoff cost.

- Theorem 1 (single-step agents): with `a∞ := lim_t a_t` the asymptotic per-step excess, "If `a∞ > h_eff`,
  there is a unique `L* ≥ 2` such that `D(L) > 0` iff `L ≥ L*`; if `a∞ ≤ h_eff`, single-step decomposition
  never beats the single agent" (`:399-410`).
- Corollary 1: if `ε` does not depend on `c`, "the single agent weakly dominates every decomposition at every
  depth, every `m`, every `h ≥ 0`" (`:415-419`).
- Theorem 2: for chunk size `m`, decomposition wins for some `m` iff `A∞ > h`, where `A∞` is the *sum* of
  avoided tax over steps (`:426-436`).
- Theorem 4: optimal chunk `m* = sqrt(2h/(λk))` (`:479-490`), with the paper's own gloss: "The number of steps
  a subagent should own is the square root of the handoff-to-attention ratio… Cheap handoffs and steep curves
  push towards one step per agent. Expensive handoffs or flat curves push towards one agent for everything"
  (`:494-499`).
- §4.2: "A single agent that resets its context between branches… is in this model a decomposed system with W
  chunks and `h` paid once per branch. The width result is a statement about context management, and the
  second agent is incidental to it" (`:544-556`).

Illustrative parameters (Figure 2, explicitly "chosen to be plausible, not measured", `:242-246`):
`c0 = 1,000`, `k = 400`, `s = 300`, `h = 0.02` nats, linear `g`. Crossover at `L = 22` for `h = 0.02`,
`L = 52` for `h = 0.05`.

### 3.2 The measured numbers

**Pilot (Section 9, one model, padded context, `gpt-oss-20b`, 1,000 calls, 100 problems × 2 samples)** — Table
4, `:852`: strict failure 5.5 / 5.5 / 10.0 / 10.0 / **29.5%** at measured loads 107 / 2,117 / 8,023 / 31,641 /
63,129 tokens. Graded on the arithmetic alone the curve is flat (5.5 / 5.0 / 5.5 / 3.5 / 6.0%), and the
mechanism is named: "not reasoning collapse but decay of compliance with an instruction that sits far from the
point of use" — 47 of the 51 format failures still had the right number. Hinge fit puts the knee near 27k with
post-knee slope `7.8e-6`/token [3.4, 11.1]e-6.

**Experiment (Section 10, paired ledgers, same 100 ledgers per depth)**:

| quantity | value | anchor |
|---|---|---|
| in-task per-step failure, <2k → >36k tokens | 2.7% → 71% (stationary kinds 2.1% → 68.2%) | Table 5, `:967-975` |
| handoff tax `h_inc` for 137 / 183 / 255-token notes | 0.077 / 0.026 / 0.015 nats | `:1007` |
| balance-preservation cost `h_bal` (99/100 notes preserved the balance) | 0.010 nats | `:1009-1013` |
| total per-boundary tax used for prediction | **0.036 nats**, 95% CI **[−0.10, 0.18]** | `:1017` |
| predicted crossover | `L* = 10`, bootstrap quantiles 6 and 27 | `:1046` |
| stationary success single vs decomposed, L = 20 / 50 / 100 | 0.50 vs **0.69** / 0.06 vs **0.24** / 0.00 vs **0.11** | Table 6, `:1032-1036` |
| final-balance success | 0.49 vs 0.64 / 0.04 vs 0.18 / 0.00 vs 0.10 | same |
| paired p (exact McNemar) | 0.014 / 0.001 / <0.001 | same |
| prediction error | ≤ 9 percentage points | `:1063` |
| cost | 40,600 calls, 309M prompt tokens, ≈$10, 27 min | `:1000` |

Token asymmetry, and it is the part that maps onto Pivot: at depth 100 the single agent **processed 2.0M
prompt tokens per ledger against 0.2M for the decomposed system**, because it re-reads its growing context
every step; generation was nearly equal (10,046 vs 10,195) with the decomposed system's extra tokens almost
all in handoff notes (`:976-982`).

Honest caveats, all from the paper: `h` is indistinguishable from zero at 95% (CI includes 0 and negative);
one model, one synthetic task, two serving stacks, `m = 5` chosen before measurement; product-form
independence overstates the single agent's loss when failures cluster (`:1090-1097`).

### 3.3 What it predicts, in Pivot terms

The structure question reduces to two numbers per exchange: how much context the reader carries (`c`), and how
many boundaries the exchange crosses (`h` each).

**Every Trigger through Main** = one actor with a context that grows by every Trigger *and* every Report, plus
two boundaries per exchange (Trigger→Main, Main→Executor) and two back. The model's prediction is conditional
and that is the useful part:

- if the Session's context stays in the flat region — small `k` per turn, or the work does not depend on the
  accumulated trajectory — then `a∞ ≤ h`, Corollary 1 holds, "single agent weakly dominates every
  decomposition", and every routing hop is a pure loss. The MCQA/static-reasoning regime, where §8.3 says
  "Tran and Kiela [1] find single agents match or beat multi-agent systems there at matched tokens", and where
  the pilot measured a flat arithmetic curve.
- if the context grows past the knee *and* each step depends on the trajectory (the in-task curve: 2.7% →
  71%), the router degrades quadratically in load (§4.2: excess log-loss grows like `½λk(WL)²` for `W`
  branches) and the decomposition wins. The measured crossover is 10 steps, i.e. short.
- the measured evidence for the *rot* is not reasoning collapse but **instruction drift**: 47 of 51 format
  failures still had the right answer. Main's failure mode is therefore predicted to be "stops doing what the
  envelope says" (the Report format, the 600-char card, the state vocabulary), not "reasons incorrectly".

**Fan-out to the owner, handback once** = a chunked decomposition with `h` paid once per chunk. The model
prices the two variants differently, and this is the sharpest result for the plan:

- `m* = sqrt(2h/(λk))`, which for the measured ledger is `0.04/0.002 = 4.47` → "each agent should own a few
  transactions rather than one: **handing off after every transaction… pays the handoff tax more often than
  it needs to**" (`:492-495`). Handback-once-at-the-end is the `m = L` corner, which the same formula says is
  wrong when `α > 0` but right when the curve is flat; the optimum is in between, at a few steps per chunk.
- "release of unread inputs" is the mechanism that makes `m` large, and the paper's Assumption 4 is the
  reason it cannot be free: `h ≥ 0`, "once load is accounted for, a summary does not improve on the full
  workspace" — a summary is bounded by what it summarises, and the measured price of a 300-token note is
  0.036 nats with a CI that includes 0. So release is cheap *and* lossless in this one measurement, which is
  the first quantitative support the plan's release semantics has.
- the win is context reset, not headcount: §4.2's "the second agent is incidental". A fan-out whose owner
  Executor does not actually start from a fresh, smaller context buys nothing but pays `h`.

Verification: Proposition 3 says a fresh-context verifier at a boundary beats a self-check *inside* the
trajectory, **conditional on an untested hypothesis** (`ρ_gv` smaller for the fresh verifier), and Table 1
files it under "Conditional". So this paper cannot be used to argue that Main should judge completion, and its
Corollary 2 adds a constraint that cuts the other way: verification only lowers log-loss when `ℓ_v ≤
g(c_f, b − o)`, i.e. the verifier must be cheaper and better than letting the worker regenerate. A verifier
that costs the same tokens as the work is a wash.

---

## 4. Beyond the Strongest — the 95.5 / 87.4 pair, verified and re-scoped

Source: *Beyond the Strongest LLM: Multi-Turn Multi-Agent Orchestration vs. Single LLMs on Benchmarks*, Tian
et al. (15 authors), **arXiv:2509.23537v2, 1 Oct 2025**. Cited by OrchestraBench as its motivating data point
(`orchestrabench/paper.txt:97-100`).

Verified numbers [paper, `beyond.txt:208-216`]:

- "on GPQA-Diamond, **at least one agent was correct in 95.5% of cases, while orchestration reached only
  87.4%**. Among the errors, **64%** of cases still had at least one correct agent, and in **31%** of these
  errors, two or more agents produced the correct answer, yet the consensus converged on an incorrect
  majority (Table 3)."
- Table 1 (`:158-165`): Orchestration 87.4 GPQA-Diamond / 88.0 IFEval / 68.3 MuSR, avg 81.2; best single per
  benchmark 85.9 (Gemini 2.5 Pro), 87.4 (GPT-5), 69.6 (Gemini).
- Table 3 (`:323-327`) repeats the 64% / 31% pair, and here the paper contradicts itself: the *caption* calls
  column 1 "the percentage of tasks where at least one agent produced the correct answer" (which would be
  95.5, not 64) while the *column header* says "≥1 agent correct but wrong consensus (%)". The body text's
  reading (64% *of errors*) is the coherent one; record the caption as a defect.
- Significant-difference check, Table 2 (`:305-312`): orchestration vs Gemini on GPQA `p = 6.29e-01`; vs GPT-5
  `p = 3.59e-01`; vs Grok `p = 4.81e-01`. The only significant GPQA comparison is Claude (`1.38e-07`).

**What the numbers do and do not mean.** The system here is *multi-turn propose-and-vote consensus* among
four different models (Grok 4, GPT-5, Gemini 2.5 Pro, Claude Sonnet 4) — not decomposition, not a router, not
a handoff with a summary. So the 8.1-point gap (95.5 → 87.4) is an **aggregation loss**, the price of majority
vote, and it does not transfer to Pivot as a cost of routing. What transfers:

1. Aggregation is where correct answers are destroyed: in 64% of the errors a correct answer was present, and
   in 31% of those at least two agents had it and the vote still went wrong.
2. The MAS *headline* win is 1.5 points over the best single model on GPQA and is not significant. This is the
   same conclusion BenchAgent reaches by another route (wave 1 §9: 5 of 6 MAS trail the single-agent baseline
   by 1.71–8.76 points).
3. The ablation that matters for Pivot's Report: revealing authorship moved GPT-5's self-voting from 81.0% to
   88.4% and made GPT-5 the consensus answer in 40.9% of tasks vs 29.8% anonymous (`:220-226`). Adding *who
   said it* to a message changes outcomes by ~11 points. Pivot's Report always carries who (Executor per
   Ticket), so the anonymous condition is not available to it — worth knowing before anyone claims "the Report
   is neutral".

**Implication for the two structures.** Do not use 95.5/87.4 to argue against fan-out. It is evidence about a
*selector* (vote) over parallel answers, whereas both Pivot structures are *pipelines* with one owner and no
vote; the paper's own mechanism (answers present but outvoted) cannot occur. The structure-relevant reading is
narrower and still useful: Main relaying/paraphrasing a worker's conclusion is a lossy transformation with no
aggregation benefit (a Halloff Type II in wave 1's terms), and "at least one actor was right in 95.5%" is the
ceiling that a pipeline gives up whenever it rewrites rather than forwards.

---

## 5. Magentic-One's stall counter — threshold, semantics, and the ablation that is not there

Source: Fourney et al., *Magentic-One*, arXiv:2411.04468; plus the released AutoGen implementation at
`microsoft/autogen@main`.

Paper [§4.1, `magenticone/paper.txt:349-361`]: the Orchestrator keeps a counter; "If a loop is detected, or
there is a lack of forward progress, the counter is incremented. As long as this counter remains below a
threshold (**≤ 2 in our experiments**), the Orchestrator initiates the next team action… if the counter
exceeds the threshold, the Orchestrator breaks from the inner loop" and re-plans, with a reflection step.

Implementation [counted from the two `.py` files]: `_n_stalls` is incremented at **two** sites — no forward
progress, and `progress_ledger["is_in_loop"]` — and **decremented by 1** (`max(0, n-1)`) whenever progress is
made; re-plan when `_n_stalls >= _max_stalls`; the public default is **`max_stalls: int = 3`**
(`_magentic_one_group_chat.py:119`), not the paper's 2. So the deployed semantics are a *decaying* counter
over a disjunction of two signals with a configurable threshold, and the published number is one setting of it.

**Ablation.** There is no isolated ablation of loop detection or of the threshold. The only related ablation
replaces the Orchestrator with AutoGen's `GroupChat`, which "eliminating both ledgers, planning, progress
tracking, loop detection, and explicit instructions to other agents" and costs "**31%**" on the GAIA
validation set (`paper.txt:657-661`, `:703-706`). Removing individual workers costs 21% (Coder, Executor) to
39% (FileSurfer). No false-positive rate for the counter is published anywhere in the paper, and I found none
in the repo (no metric, only the counter).

**Implication for the two structures.** Pivot's Watchdog must not borrow "≤ 2" as if it were calibrated; the
released default is 3, and the only measured effect of the whole mechanism is inside a −31% bundle. What is
worth copying is the **decay**: one productive step forgives one stall, so a stutter does not accumulate into
a false re-plan. On the structure question, the counter's input is the *lead's* reading of the conversation —
in the router structure that means Main judging a loop from Report text (the text-only-judge path the first
pass measured under 70% precision); in the fan-out structure the owner can compare its own step history and
its unread-input count mechanically, without reading prose. Neither has a published measurement, so this is a
design argument, not a rate.

---

## 6. The five leads, side by side

| lead | resolves to | what it prices | agent structure (every Trigger→Main) | super-agent structure (fan-out, handback once, release) |
|---|---|---|---|---|
| MAS-FIRE tiers | 4 FT *layers* (Mechanism/Rule/Prompt/Reasoning), not a response ladder; 13 categories, 61 behaviour rows, 3 ask rows, 2 ask-blocked rows, 15 injectable fault types | `O_f`/`L_f`/`S_f` per fault; ask vs guess is a scored cell | Executor knows the goal is vague and cannot reach the person → ask-blocked cell, `L_f` = 0 | owner has the person's Trigger → full ask; but only a taxonomy-level prediction, no rate |
| ContinuityBench (ICML 2026) | exists as a workshop abstract; interruption 41.7% → 28.0%; h1 > h2 in **11/18** | −13.7 points per interruption; bounded handoff beats full replay | each follow-up is an interruption-and-restart through a summary: h1 at every turn, `n` times the 13.7-point tax (unmeasured) | one h1 handoff at handback; but state must be serialised per Ticket (race/retry-storm failure modes) |
| Attention Tax | measured `h = 0.036` nats/boundary (CI [−0.10, 0.18]), `L* = 10`, `m* = sqrt(2h/λk) ≈ 4.5` | attention tax grows quadratically in load; handoff is per boundary | 2 boundaries per exchange, no context reset, context grows monotonically; loses iff `a∞ > h` | handback once ≈ `m ≈ L` corner; optimum is a few steps per chunk; release is measured-cheap |
| Beyond the Strongest | 95.5/87.4 confirmed, but it is a *vote-consensus* loss; MAS win over best single model not significant (p = 0.36 / 0.63) | aggregation loss ≠ routing loss | Main paraphrasing a Report is a lossy transform with no vote benefit | owner's answer forwarded unchanged keeps the 95.5% ceiling |
| Magentic-One stall | counter = loop ∨ no-progress, decay −1 per productive step, threshold 2 (paper) / 3 (released); only ablation is a −31% bundle | no FP rate, no threshold ablation | Main must detect loops from Report prose | owner detects locally and mechanically; unmeasured both ways |

The single sentence that survives all five: **the literature prices handoffs and interruptions, not agent
count.** The one lead that even suggests a structural advantage for fan-out is MAS-FIRE's ask-blocked cell,
and it is a taxonomy row, not a measurement. Every measured cost (13.7 points for one interruption, 0.036
nats per boundary, 8.1 points for a vote) is a cost the fan-out design also pays, and the only measured
benefit (attention tax beyond the knee, `L* = 10`) is available to a router that gives the Executor a fresh
context — which is what a Ticket already does.

---

## SOURCES

| # | path / URL | title | accessed | quote / anchor |
|---|---|---|---|---|
| S1 | https://arxiv.org/abs/2602.19843 ; `$TMPDIR/pivot-bench-situations/masfire/{paper.pdf,paper.txt,raw.txt}` | Jia et al., *MAS-FIRE: Fault Injection and Reliability Evaluation for LLM-Based Multi-Agent Systems* (arXiv:2602.19843v1 [cs.SE], 23 Feb 2026; unreviewed ACM-template preprint) | 2026-11-12 | Fig. 1 seven categories / 15 types (`raw.txt:106-140`); Table 2 caption `:939-941`; 61 behaviour rows [counted]; `O_f/L_f/S_f` `:376-386`; "in the absence of a feedback channel… autonomous continuation based on assumptions" `:895-898`; "Recognizes vagueness but architecture prevents asking" `:1009`; Finding 5 `:875-882`; Blind Trust / Role Ambiguity `S_f` `:1075-1090` |
| S2 | https://icml.cc/virtual/2026/68364 | Gulati, *ContinuityBench: A Framework and Taxonomy for Evaluating Agent Recovery from Interrupted State* (ICML 2026 workshop poster, 10 Jul 2026; OpenReview 3N3BzvoLbG) | 2026-11-12 | full abstract in `icml.html`: "interrupts execution at controlled points, resumes the same partially completed task from the live environment state"; "h0 … h1 with a structured summary, and h2 with summary plus full action history"; "interruption drops average task success from 41.7% to 28.0%"; "h1 outperforms h2 in 11 of 18"; "conversational frame drift, recovery churn, and over-steering from richer context" |
| S3 | https://arxiv.org/abs/2607.15899 ; `…/continuity/{cont.pdf,cont.txt}` | Pandey & Singh, *ContinuityBench: A Benchmark and Systems Study of Stateful Failover in Multi-Provider LLM Routing* | 2026-11-12 | §4.1 150 conversations, 7–11 turns; §4.2 failure at the probe turn; §5.4 "99.20% CPR [98.27%, 99.63%]… 0.00%… N = 750"; §6.1 race, §6.2 retry storm; §7 no streaming, single failure |
| S4 | https://arxiv.org/abs/2610.06069 ; `…/attentiontax/{paper.pdf,paper.txt}` | Anchan & Sen, *Attention Tax, Handoff Tax: A Stylised Model of When Multi-Agent LLM Systems Help* (5 Oct 2026) | 2026-11-12 | Table 1 claim sort `:56-70`; "chosen to be plausible, not measured" `:242`; Theorem 1 `:399-410`; Cor. 1 `:415-419`; Thm 2 `:426-436`; Thm 4 `:479-490`; §4.2 `:544-556`; Table 4 `:852`; hinge fit `:866-870`; Table 5 `:967-975`; `h_inc`/`h_bal`/0.036/CI `:1007-1017`; Table 6 + `L*=10` `:1032-1046`; 2.0M vs 0.2M tokens `:976-982`; Prop. 3 conditional `:658-676` |
| S5 | https://arxiv.org/abs/2509.23537 ; `…/continuity/{beyond.pdf,beyond.txt}` | Tian et al., *Beyond the Strongest LLM: Multi-Turn Multi-Agent Orchestration vs. Single LLMs on Benchmarks* (v2, 1 Oct 2025) | 2026-11-12 | Table 1 `:158-165`; "at least one agent was correct in 95.5%… orchestration reached only 87.4%… 64%… 31%" `:212-216`; Table 3 caption-vs-header defect `:323-327`; Table 2 p-values `:305-312`; self-voting 81.0→88.4% `:220-226` |
| S6 | https://arxiv.org/abs/2411.04468 ; `…/magenticone/paper.txt` | Fourney et al., *Magentic-One* | 2026-11-12 | five progress questions and counter "≤ 2 in our experiments" `:335-361`; GroupChat ablation "eliminating both ledgers, planning, progress tracking, loop detection" −31% `:657-661`, `:703-706`; worker ablations 21–39% |
| S7 | https://raw.githubusercontent.com/microsoft/autogen/main/python/packages/autogen-agentchat/src/autogen_agentchat/teams/_group_chat/_magentic_one/_magentic_one_group_chat.py ; `…/_magentic_one_orchestrator.py` | AutoGen Magentic-One implementation | 2026-11-12 | `max_stalls: int = 3` (`group_chat.py:119`); increments on no-progress and `is_in_loop`, `_n_stalls = max(0, _n_stalls - 1)` on progress, re-plan at `>= _max_stalls` (`orchestrator.py:393-405`) |
| S8 | https://arxiv.org/abs/2611.02017 | *Switch-SWE: Do Coding Agents Hold Focus When Switching Between Unfinished Tasks?* (1 Nov 2026) | 2026-11-12 | "focus-task resumption in sessions that interleave unfinished tasks drawn from the same source repository, with a persistent checkout for each task… matched uninterrupted and switched sessions"; "+5.5 to 15.5 percentage points" |
| S9 | https://github.com/Lians-ai/Lians/blob/master/docs/benchmarks/continuitybench-v0.1.md | *ContinuityBench v0.1* (vendor "proposed public contract", 2026-08-19) | 2026-11-12 | CB-04 "Unfinished work: completed work, open work, and next action distinguished"; CB-06 "Confirmed deletion: Deleted content is absent from later current recall"; CB-08 "Boundedness"; self-test "10/10 expected continuity facts… 231-token handoff" |
| S10 | `GLOSSARY.md:129-155` (repo HEAD 42d990f) | Pivot glossary: Report, Progress, Ready, Idle, Attention, Blocked, Resume, Recovery | 2026-11-12 | "Its state is one of progress, idle, ready, blocked, failed, or dropped" (`:135`); "Pivot does not judge it and ends the Ticket as Completed" (`:143-144`); `_Avoid_: waiting` (`:148`) |
| S11 | `$TMPDIR/pivot-bench-situations/{masfire,attentiontax,continuity,magenticone}/…` | all downloaded artefacts and counts in §0 | 2026-11-12 | reproduced by the commands in §0 |

## CLAIMS

- CLAIM: MAS-FIRE's four tiers are implementation layers (Mechanism, Rule, Prompt, Reasoning), not a detect/rationalize/ask/compensate ladder, so wave 1's lead mis-described the taxonomy and the response ladder must be taken from Table 2's 61 behaviour rows instead. - RISK: high - SOURCES: arxiv.org - COUNTER: searched the paper for any section defining a detect/rationalize/ask/compensate tier set; the words appear only in narrative prose ("forcing agents to rationalize, ignore…") and in individual behaviour rows - PRIMARY: arXiv 2602.19843v1 Table 2 + §5.3.1 - OBSERVED: `pdftotext -raw` then python over the table body → 61 rows, 90 mark cells; Table 2 caption `raw.txt:939-941` names Mechanism/Rule/Prompt/Reasoning as the four dimensions; tier definitions `:918-936`
- CLAIM: MAS-FIRE distinguishes three behaviours where the system asks the user and two where it detects the problem but the architecture blocks asking or repair, which is the only published scoring vocabulary for "asked vs guessed". - RISK: normal - SOURCES: arxiv.org - COUNTER: the ask rows carry Prompt+Reasoning ✓ and no Mechanism mark, so they are realised by prompt or model, not by infrastructure — meaning the taxonomy does not by itself prove that giving an agent a channel changes the score - PRIMARY: arXiv 2602.19843v1 Table 2 - OBSERVED: substring count over the 61 rows → `Asks the user for key information` (CLV), `Detects conflicting instructions and requests clarification` (ILC), `Recognizes vague goal and asks user` (IA); blocked variants `Identifies conflicts but lacks a clarification mechanism` (ILC, Prompt ✗) and `Recognizes vagueness but architecture prevents asking` (IA, Prompt ✗)
- CLAIM: A Pivot Report (state + text) can be graded as a fault response with the `(O_f, L_f, S_f)` triplet, because the state carries activation and the text carries the repair claim, and the only field that needs an external oracle is `S_f`. - RISK: normal - SOURCES: arxiv.org, local GLOSSARY.md - COUNTER: MAS-FIRE scores the whole system's log, not one message, so a Report-level adaptation is my construction and has not been validated; a Report can also be an accurate description of an incorrect repair, which `L_f` catches only if the artefact is checked - PRIMARY: arXiv 2602.19843v1 §3.3.2 + `GLOSSARY.md:135,143-144` - OBSERVED: read `:376-386` (metric definitions); read the glossary's state list and the rule that Pivot does not judge `ready`
- CLAIM: ContinuityBench exists as an ICML 2026 workshop poster and reports that one interruption drops average task success from 41.7% to 28.0%, and that a structured summary (h1) beats summary-plus-full-history (h2) in 11 of 18 settings. - RISK: high - SOURCES: icml.cc - COUNTER: the numbers exist only in a two-paragraph workshop abstract; no arXiv version (API query empty), no code link reachable, OpenReview returns 403, so nothing can be recounted and the paper is unrefereed - PRIMARY: icml.cc/virtual/2026/68364 - OBSERVED: read the full abstract from `icml.html`; arXiv API `all:"ContinuityBench"` returns only 2607.15899; `api2.openreview.net/notes?id=3N3BzvoLbG` → 403 ChallengeRequiredError
- CLAIM: The name ContinuityBench is overloaded by at least four artefacts (ICML abstract, arXiv 2607.15899 failover paper, ning-coeva repo, Lians vendor contract), so wave 1's bare citation must be disambiguated by identifier. - RISK: normal - SOURCES: icml.cc, arxiv.org, github.com - COUNTER: the ICML abstract and the arXiv failover paper share no author, no metric, and no scenario, so they are not versions of one work; whether one derives from the other is unknowable from the available text - PRIMARY: the four artefacts themselves - OBSERVED: read all four; the arXiv paper's CPR/CLO metrics and the ICML abstract's h0/h1/h2 fidelity levels are disjoint
- CLAIM: Interrupted-state recovery now has an external yardstick (resume the same partially completed task, score with the benchmark's own evaluator), but release of unread inputs has none — no source measures the disposition of inputs a stopped actor never consumed. - RISK: normal - SOURCES: icml.cc, arxiv.org, github.com - COUNTER: the failover paper's 0.00% stateless CPR is an upper bound on "not forwarded = gone", which is the release property's consequence even though the unit is a whole conversation - PRIMARY: icml.cc/virtual/2026/68364; arXiv 2607.15899 §5.4 - OBSERVED: read the ICML abstract's resume protocol and failure list (frame drift, churn, over-steering); read the failover paper's CPR table and §7 limitations (single failure, batch, no streaming)
- CLAIM: The only measured handoff tax is 0.036 nats per boundary (95% CI [−0.10, 0.18]), measured on a synthetic ledger task with one 20B model, and it is not distinguishable from zero. - RISK: high - SOURCES: arxiv.org - COUNTER: the estimate's CI includes zero and negative values, and the author's own product-form assumption overstates the single agent's loss; a different task or model could put h far higher - PRIMARY: arXiv 2610.06069 §10 - OBSERVED: read `:1007-1017`: `h_inc` 0.077/0.026/0.015 for 137/183/255-token notes, `h_bal` 0.010, total 0.036, bootstrap interval [−0.10, 0.18]
- CLAIM: The same source predicts that handing off on every step is the losing corner and that the optimal chunk is a few steps (`m* = sqrt(2h/λk) ≈ 4.5` on its task), so "handback once" and "handback per message" are not equivalent policies. - RISK: normal - SOURCES: arxiv.org - COUNTER: the crossover and chunk size are proved only under the paper's four assumptions, and the measured `L* = 10` comes from one task; the "few steps" figure is derived from `h` whose CI spans zero - PRIMARY: arXiv 2610.06069 Theorem 4 + §4.1 - OBSERVED: read `:479-499` ("handing off after every transaction… pays the handoff tax more often than it needs to"; `0.04/0.002 = 4.47`); measured crossover `L* = 10`, quantiles 6 and 27 at `:1046`
- CLAIM: The router-everything structure is a single agent with a monotonically growing context and no reset, so whether it loses is decided by the measured context curve: flat (padded) → single dominates at every depth (Cor. 1); trajectory-dependent (in-task) → per-step failure rises 2.7% → 71% from <2k to >36k tokens and decomposition wins past ~10 steps. - RISK: normal - SOURCES: arxiv.org - COUNTER: the flat and steep curves come from the same model on two different tasks, and the paper says the two serving stacks are not compared quantitatively, so "which curve is Pivot's Session" is unmeasured - PRIMARY: arXiv 2610.06069 Table 4 (flat) and Table 5 (steep) - OBSERVED: read Table 4 `:852` (strict 5.5/5.5/10.0/10.0/29.5%) and Table 5 `:967-975` (0.027 → 0.707); Corollary 1 `:415-419`; §4.2 `:544-556`
- CLAIM: The paper's verification result — a fresh-context verifier at a boundary beats a self-check inside the trajectory — is conditional on an untested hypothesis and cannot be used to justify the lead judging completion. - RISK: high - SOURCES: arxiv.org - COUNTER: the hypothesis is described as "plausible and not established", and Table 1 files Proposition 3 under "Conditional", so the only honest use is as a prediction to test - PRIMARY: arXiv 2610.06069 Table 1 + §6 - OBSERVED: read Table 1 `:64` ("Proposition 3 is conditional on an untested hypothesis about verifiers") and `:672-676` ("The hypothesis is plausible and not established")
- CLAIM: Beyond the Strongest's 95.5% / 87.4% pair is real and correctly quoted by OrchestraBench, but it measures an aggregation loss of a four-model vote ensemble, not a routing or handoff loss, so it does not transfer to Pivot's structure choice. - RISK: normal - SOURCES: arxiv.org - COUNTER: the same paper's Table 2 shows the orchestration-vs-best-single GPQA differences are not significant (p = 0.36 GPT-5, 0.63 Gemini), so even the "orchestration wins" half is weak; and Table 3's caption contradicts its own column header - PRIMARY: arXiv 2509.23537 §4.1, Tables 1–3 - OBSERVED: read `:208-216` for the 95.5/87.4/64%/31% sentences, `:323-327` for the caption/header mismatch, `:305-312` for the p-values
- CLAIM: Magentic-One's stall counter has no published false-positive rate and no isolated ablation; the paper's threshold is 2, the released AutoGen default is 3, and the only related ablation removes loop detection together with both ledgers and scores −31%. - RISK: normal - SOURCES: arxiv.org, github.com - COUNTER: the −31% bundle proves the mechanism family matters, so "unmeasured" is not "ineffective"; and the decaying counter (one productive step forgives one stall) may make the threshold insensitive, which would explain why nobody ablated it - PRIMARY: arXiv 2411.04468 §4.1/§5.3 + AutoGen source - OBSERVED: paper `:349-353` ("≤ 2 in our experiments"), `:657-661` and `:703-706` (GroupChat ablation, 31%, and the ablation removes "loop detection" among five things); repo `group_chat.py:119` `max_stalls: int = 3`, `orchestrator.py:393-405` two increment sites and `max(0, n-1)` decay

## EXPAND

- LEAD: ContinuityBench's h1 > h2 in 11 of 18 settings is a direct, cheap experiment for Pivot: resume a stopped Ticket with (a) the 600-char report card, (b) card + full Thread, and compare completion on the same fixture. - WHY: it prices the Report card itself, which no Pivot test names, and the benchmark's own result says the card should win. - ANGLE: locate the workshop PDF or code by asking the OpenReview forum once access is unblocked, or failing that build the 3-arm resume fixture from ContinuityBench's protocol (interrupt, resume from live state, native evaluator).
- LEAD: MAS-FIRE's 15 fault types are directly injectable into Pivot episodes, and `Critical Information Loss` is the one that prices handoff loss causally rather than correlatively. - WHY: it converts "M2 handoff loss" from a label into an injected variable with `O_f/L_f/S_f` attached, on one Executor, no multi-agent harness. - ANGLE: read the MAS-FIRE repo (none found in the paper text — check for a link in the PDF's footnote block) and pick the 3 faults that need no user simulation: CIL, IA, ILC.
- LEAD: Switch-SWE (2611.02017) is the only benchmark that switches between unfinished tasks in one repo and scores resumption against a matched uninterrupted baseline. - WHY: Pivot's real traffic is interleaved Tickets on one worktree; this is the closest measured analogue and it ships a context-manager module with a 5.5–15.5 pp effect. - ANGLE: read the full paper for its absolute switched-vs-uninterrupted gap and its task-state summary format; compare with Pivot's card fields.
- LEAD: Attention Tax cites Meyerson et al. [4]: "no single agent survives 10^6 steps", where `m = 1` with per-step voting and full-state handoffs gives Corollary 4. - WHY: it is the extreme-depth regime where Pivot's long-running Executor would live, and it may supply the only measured `h = 0` case (full-state handoff). - ANGLE: locate Meyerson et al. from the reference list and read the per-step voting cost law (`p^-m`).
- LEAD: Pivot can count its own ask-blocked cell without any benchmark: Reports that arrive `blocked` with no attached Attention question are the "architecture prevents asking" failure, and they are already logged. - WHY: it is the one lead in this record that predicts a structural advantage for fan-out, so it is the first thing worth measuring before the A/B. - ANGLE: grep the Report ledger for `blocked` rows with no linked question and count the share; then compare against fan-out runs where the Trigger reaches the owner directly.
- DEAD END: MAS-FIRE's per-behaviour frequencies - the paper's Fig. 4 is a per-system × per-fault heatmap of `(O_f, L_f, S_f)`, not a count of which behaviour row fired, and no released logs or annotation file accompany the preprint - PROBED: grepped `paper.txt` and `raw.txt` for Table/Figure captions (§0) and for any behaviour-count table; found only Table 1 (baseline success), Table 2 (taxonomy), Fig. 3 (`RS_f` per fault), Fig. 4 (tier heatmap).
- DEAD END: an isolated Magentic-One stall-counter ablation or false-positive rate - the paper ablates the whole Orchestrator against GroupChat and individual workers, nothing finer, and the repo carries no metric around `_n_stalls` - PROBED: read §5.3 in full and both AutoGen files; `grep -n "stall"` returns only the counter's own logic and log strings.
