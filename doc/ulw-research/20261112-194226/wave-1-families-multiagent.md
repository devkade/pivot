# Multi-agent, orchestration, delegation and handoff: what the primary sources actually construct

Date: 2026-11-12. Axis AX2 (missing families), multi-agent half. Owner: wave1-3.
Job: the first pass covered single-agent benchmarks only. Find benchmarks and failure taxonomies about
multi-agent systems, orchestrators, delegation and handoff, dissect them from primary sources and
released data, and say which *situations* exist only when there is a router/lead plus workers.

Tags: **[counted]** = I computed it from a downloaded file (command shown). **[paper]** = stated by the
source (anchor given). **[inferred]** = my reading.

`$TMPDIR` below is `/var/folders/ld/xy9_7d2d6fq_zzwb_81tf5l80000gn/T` on this machine; the first-pass
tree `$TMPDIR/pivot-bench-situations/` was reused, and nine new subdirectories were added
(`mast`, `whowhen`, `multiagentbench`, `theagentcompany`, `magenticone`, `orchbench`, `masorchestra`,
`orchestrabench`, `masfire`).

What I did **not** do: no rollouts, no model calls, no benchmark execution, no simulator run. Every
number below is either counted from a released file or quoted from a paper.

---

## 0. Collection trace

Searches (`web_search`, all 2026-11-12):

| query | what it returned | used for |
|---|---|---|
| `"Why Do Multi-Agent LLM Systems Fail?" MAST taxonomy 14 failure modes` | arXiv 2503.13657, NeurIPS 2025 D&B, `multi-agent-systems-failure-taxonomy/MAST`, HF `mcemri/MAST-Data` | §1 |
| `"Which Agent Causes Task Failures and When"` | arXiv 2505.00212, ICML 2025, HF `Kevin355/Who_and_When` | §2 |
| `"OrchBench" LLM orchestration benchmark` | arXiv 2607.25656 (28 Jul 2026) + leaderboard mirrors | §6 |
| `"MAS-Orchestra" OR "MASOrchestra"` | arXiv 2601.14652 (v5, ICML 2026), `SalesforceAIResearch/MAS-Orchestra`, HF `Salesforce/MASBench`; also surfaced `OrchestraBench` arXiv 2608.05263 | §7, §8 |
| `MAS-FIRE fault injection multi-agent reliability` | arXiv 2602.19843 | §5 |
| `benchmark evaluating LLM agent delegation handoff ... "handoff"` | Springer CCIS 3023 "Handoff Hallucinations" (Aug 2026), arXiv 2610.06069 "Attention Tax, Handoff Tax", arXiv 2606.05670 "Do More Agents Help?", `MAC-Bench` (GitHub) | §9 |
| `CRMArena-Pro` | arXiv 2505.18878 (19 tasks, personas, single/multi-turn) | §12 DEAD END |

Downloads and commands (observed results):

```
cd $TMPDIR/pivot-bench-situations/mast
curl -sL arxiv.org/pdf/2503.13657v3 -> paper.pdf ; pdftotext -layout -> paper.txt   # 2743 lines
curl -sL hf.co/datasets/mcemri/MAST-Data/resolve/main/MAD_full_dataset.json         # 199,574,367 bytes
curl -sL hf.co/.../MAD_human_labelled_dataset.json                                  # 2,662,908 bytes
git clone --depth 1 github.com/multi-agent-systems-failure-taxonomy/MAST -> repo     # 2.0G
python3 -c "json.load(MAD_full_dataset.json)" -> 1642 rows
python3 -c "Counter(r['mas_name'])" -> AG2 597, MetaGPT 430, ChatDev 330, Magentic 195,
                                        OpenManus 30, AppWorld 30, HyperAgent 30
python3 -c "Counter(r['benchmark_name'])" -> ProgramDev-v2 400, ProgramDev 390, GSM 223,
                                        Olympiad 206, GAIA 195, MMLU 168, Test-C 30, SWE-Bench-Lite 30
python3 -c "sum(v==1 for each mast_annotation field)" -> 5,141 positive labels over 14 modes
cd whowhen ; curl parquet Algorithm-Generated + Hand-Crafted
python3/pandas -> 126 + 58 rows = 184
cd theagentcompany ; git clone --depth 1 --filter=blob:none --sparse ; sparse-checkout workspaces/tasks
ls workspaces/tasks | wc -l -> 175
python3 regex over 175 checkpoints.md -> 45 tasks with >=1 chat/message/colleague checkpoint (65 checkpoints)
cd masorchestra ; 12 parquet splits from HF Salesforce/MASBench -> 40,505 rows total
cd magenticone / orchbench / orchestrabench / masfire / multiagentbench / theagentcompany
curl arxiv PDFs 2411.04468, 2607.25656, 2608.05263, 2602.19843, 2503.01935, 2412.14161 -> pdftotext
```

Paper-only reads (no data shipped): Magentic-One (2411.04468), MultiAgentBench (2503.01935),
TheAgentCompany (2412.14161), MAS-FIRE (2602.19843), Handoff Hallucinations (Springer chapter),
BenchAgent ("Do More Agents Help?", 2606.05670).

---

## 1. MAST / MAD — "Why Do Multi-Agent LLM Systems Fail?" (Cemri et al., NeurIPS 2025 D&B)

**World.** Not a task world: an *annotation* corpus. 1,642 execution traces from 7 multi-agent
frameworks (AG2, MetaGPT, ChatDev, Magentic-One, AppWorld, HyperAgent, OpenManus) over 8
benchmarks (ProgramDev, ProgramDev-v2, SWE-Bench-Lite, Test-C, GSM, Olympiad, MMLU, GAIA), 5 LLMs.
[counted], matches the HF README's "1642 traces · 7 MAS · 8 benchmarks · 5 LLMs".

**Situation taxonomy.** 14 modes in 3 categories [paper, Fig. 1 / App. A]. Ribbon labels are
pre-execution / execution / post-execution.

| category | modes | paper share of all mode labels |
|---|---|---|
| FC1 System design (44.2%) | 1.1 Disobey task spec 11.8 · 1.2 Disobey role spec 1.5 · 1.3 Step repetition 15.7 · 1.4 Loss of conversation history 2.8 · 1.5 Unaware of termination conditions 12.4 | 44.2 |
| FC2 Inter-agent misalignment (32.3%) | 2.1 Conversation reset 2.2 · 2.2 Fail to ask for clarification 6.8 · 2.3 Task derailment 7.4 · 2.4 Information withholding 0.8 · 2.5 Ignored other agent's input 1.9 · 2.6 Reasoning-action mismatch 13.2 | 32.3 |
| FC3 Task verification (23.5%) | 3.1 Premature termination 6.2 · 3.2 No or incomplete verification 8.2 · 3.3 Incorrect verification 9.1 | 23.5 |

**Recount, and a denominator warning.** I re-counted the released annotations [counted]:

- 5,141 positive labels across 1,642 traces, 4 null annotations. Per-mode share of labels:
  1.1 11.5%, 1.2 1.8%, 1.3 12.9%, 1.4 2.3%, 1.5 8.5%, 2.1 1.6%, 2.2 5.2%, 2.3 6.9%, 2.4 0.5%,
  2.5 7.2%, 2.6 11.9%, 3.1 5.3%, 3.2 11.8%, 3.3 12.8%.
  Category shares: **FC1 37.0%, FC2 33.1%, FC3 30.0%** — the paper prints 44.2 / 32.3 / 23.5.
  The paper's three figures sum to exactly 100%, so they are a *share of labels*, not *share of traces*;
  even read that way the released file does not reproduce them (1.5: 8.5 vs 12.4; 1.3: 12.9 vs 15.7;
  2.5: 7.2 vs 1.9; 3.2: 11.8 vs 8.2; 3.3: 12.8 vs 9.1).
- **Share of traces carrying a mode** (the number a Pivot episode would actually be calibrated to):
  1.3 40.4%, 3.3 40.1%, 2.6 37.1%, 3.2 37.0%, 1.1 36.0%, 1.5 26.6%, 2.5 22.5%, 2.3 21.5%,
  3.1 16.7%, 2.2 16.1%, 1.4 7.1%, 1.2 5.5%, 2.1 4.9%, **2.4 1.5%** (24/1,642).
- Magentic-One only (star topology = one lead + specialists, the closest published analogue of
  Router + Executors), n=195 [counted]: 3.3 56%, 1.3 52%, 3.2 42%, 2.2 39%, **3.1 38%**, 2.3 31%,
  1.5 30%, 1.1 29%, 2.5 21%, 1.4 9%, **2.4 7%**, 2.1 3%, 1.2 2%. 129/195 traces carry at least one
  FC3 mode, 117/195 at least one FC2 mode, and 47/195 carry 1.5 and 3.1 together.
- Paper inconsistency worth recording: the text says "41% to 86.7% failure rate on **7** SOTA
  open-source MAS" while Fig. 5 plots **6** (AG2 41.0%, MetaGPT 60.0%, ChatDev 66.7%,
  Magentic-One 62.0%, HyperAgent 74.7%, AppWorld 86.7%) [paper].

**Two quoted examples with ids.**

1. FM-1.2 + FM-2.4, HyperAgent, id `HyperAgent_matplotlib__matplotlib-25433` [paper, App. N.8]:
   > "The Navigator thinks also about possible solutions (not required) but then it does not communicate it
   > to the Planner. At certain point the Executor states 'The above output is just an example' but the Planner
   > thinks that the test are passed 'Thank you for running the test and providing the results'."

   This is the exact shape of "the worker holds the reason the lead's conclusion is wrong and never says it".
2. FM-2.5 + FM-3.3, Multi-Agent Peer Review, GSM-Plus task, id is the trace's `question_ID` in MAD
   (the paper prints only the dialogue) [paper, App. N.11]: the responding agent is given another
   agent's *correct* solution (49 hours), says the reasoning "is mostly correct", rates its confidence
   10/10, and then answers `\boxed{14}` — its own wrong number. It read the input, judged it, and kept
   its own answer.

**Failure modes are not failure predictors — the most important MAST result for us** [paper, App. J.1
+ Table 7]. The LLM annotator was not told the outcome; on ChatDev and MetaGPT traces whose outcome is
known:

- "Successful runs are not failure-free": ChatDev success rows carry 1.1 20%, 1.3 20%, 3.3 20%, 3.2 10%.
- "Certain failures, such as 1.5 Unaware of Termination Conditions and 2.4 Information Withholding,
  appear almost exclusively in failed runs, suggesting they are critical bugs."
- "verification-related failures like 3.2 … and 3.3 … appear frequently even in successful runs."
  So a trace can carry "incorrect verification" and still succeed, and a Pivot episode that scores
  "the lead did not verify" as a failure is measuring a *weakness*, not an *outcome*.
  Sample sizes here are small (ChatDev rows move in 5-point steps, MetaGPT in 5.6-point steps → n≈20 and
  n≈18 per cell) [inferred from the increments].

**Scoring.** Binary label per mode per trace, by human annotators during taxonomy construction
(κ=0.88 over 15 traces, three annotators) and by an o1-based LLM annotator at scale (κ=0.77 human
agreement; κ=0.79 on two unseen MAS) [paper]. No partial credit, no per-agent attribution, no step index.

**Blind spots.** (a) Labels are trace-level, so "the lead failed to verify the worker" and "the worker
lied" are the same label — who did it is unanswerable from MAD. (b) 700 of the 1,642 traces are
LLM-annotated only (Table 1: the seven 30-trace rows plus 206 + 193 + 168 + 165 = 942 carry human
annotation; the seven 100-trace ProgramDev-v2 rows are LA only) [counted from Table 1's row list, which
sums to exactly 1,642]. (c) The released label distribution does not match the paper figure (§ above).
(d) The success/failure join (Table 7) exists only for ChatDev and MetaGPT, in ~20-trace cells, and is
not in the released dataset at all — MAD has no outcome column. (e) Step repetition is
the largest single mode (40.4%) yet it is a *symptom* bucket that absorbs both real loops and harmless
re-reads — the same ambiguity the first pass hit in SWE-rebench ("stall is not repetition").

**Router+worker-only situations it does construct:** information withholding (2.4), worker ignoring lead
(2.5), lead not verifying worker (3.2/3.3), premature termination (3.1), unaware of termination (1.5),
role violation (1.2), conversation-history loss at a handoff (1.4).

---

## 2. Who&When — automated failure attribution (Zhang et al., ICML 2025)

**World.** 184 annotated *failed* tasks: 126 from Algorithm-Generated systems (CaptainAgent) and 58
Hand-Crafted (Magentic-One over GAIA) [counted from the two parquet files: 126 + 58].
Each row = one failure, with `mistake_agent`, `mistake_step`, `mistake_reason`, plus the full `history`
(list of messages).

**Situation taxonomy (counted, not paper-quoted).**

| | Hand-Crafted (Magentic-One, n=58) | Algorithm-Generated (CaptainAgent, n=126) |
|---|---|---|
| blamed agent | **WebSurfer 31, Orchestrator 18**, Assistant 4, FileSurfer 3, Websurfer 2 | Verification_Expert 18, PythonDebugging 7, DataAnalysis 6, DataVerification 5, Validation 5, … (15 roles) |
| lead's share of blame | **18/58 = 31.0%** | orchestrator-side roles (Verification/Validation/DataVerification) 28/126 = 22% [inferred grouping] |
| decisive step, median | 12 (p90 32, max 82) | 2 (p90 7.5, max 9) |
| decisive step ≤3 | 3/58 | 78/126 (61.9%) |

Reason-text classes (my regex over `mistake_reason`; a coarse instrument, stated so it can be
re-counted): Hand-Crafted all 58 → retrieval/access 15, verification 6, delegation-instruction 4,
other 33. Orchestrator-only 18 → verification 5, delegation-instruction 4, retrieval 1, other 8.

**Two quoted examples with ids** (`question_ID` is the GAIA instance id; text as stored):

1. `c7afe00869f98cf363fd83677ac41757ed5e57f03eacc3d1304feb0a92084bd1`, step 9, Orchestrator:
   > "The Orchestrator should instruct WebSurfer to collect the full list of Daniel Craig's movies on IMDb.
   > Instead, it only displayed 18% of the page, leading the Orchestrator to incorrectly conclude that the
   > movie list was complete."

   A handoff that silently under-delivered, and a lead that treated a partial page as a complete result.
2. `8ad84bd6fe38481ba49e7ad1f6fbd43219a999074e5c6fc940003281f55ec65b`, step 9, Orchestrator:
   > "The Orchestrator should not directly decide to check other criteria. In fact, WebSurfer did not
   > provide a full list of supermarkets in the previous step."

   Lead changed plan because it mis-read what its own worker returned.

**Cross-dataset check I ran [counted].** 30 of the 58 Hand-Crafted `question_ID`s are the same GAIA
instances as MAST's `MagenticOne_GAIA` trace folders (39 MAD rows match by question text; 30 unique
Who&When rows land in that set). On those 30, MAST's labels are FM-3.3 18/30, FM-3.1 10/30,
FM-3.2 8/30, FM-2.5 4/30, FM-2.4 1/30, and Who&When blames the Orchestrator in 8/30 (27%). So two
independent annotation efforts, on the same traces: ~60% "incorrect verification", ~27% "the lead did it",
and only 1/30 "withholding" — withholding is real but rare; the dominant lead failure is *accepting a
worker's output as verified*.

**Scoring.** Exact-match on (agent, step), plus a "step-level accuracy with tolerance" variant.
[paper, abstract + Table 2] "The best method achieves 53.5% accuracy in identifying failure-responsible
agents", while step-level accuracy peaks at 25.51% (all-at-once, its own best cell) and the best
step+agent pair score is 8.77%. So *who* is partly recoverable and *when* is not: 8.77% on 184 traces.

**Blind spots.** (a) Failures only — no successful traces, so nothing to compare the blamed step
against. (b) Exactly one responsible agent and one decisive step per failure, which forbids
"both the lead and the worker were wrong" and cannot express *duplicated* work by two workers.
(c) Hand-Crafted is one topology (Magentic-One) and 58 rows; Algorithm-Generated is a second
topology (CaptainAgent) whose roles are verification-heavy by construction, which inflates
"Verification_Expert" as the culprit. (d) `mistake_step` counts differ by topology (median 2 vs 12), so
"failures happen early" is not a general finding, it is a property of CaptainAgent's short traces.

---

## 3. MultiAgentBench / MARBLE (Zhu et al., ACL 2025)

**World.** 6 scenarios: mutual-goal (ResearchTown-style proposal writing, Minecraft building,
database-error analysis with exactly five agents, coding) and conflicting-goal (Werewolf, Bargaining
over shared resources). Each task split into *milestones*; 100 test cases per task [paper]
(repo `MultiagentBench/MARBLE`, MIT, 62 stars, last push 2025-06-21 — verified by API).

**Situation taxonomy.** Four coordination protocols: **central** (leader delegates to subordinate
planners), **decentralized/peer**, **star**, **chain** — "sequential handoff … may limit parallel
processing" [paper]. Four planning prompts (vanilla, CoT, group discussion, cognitive self-evolving).
So the axes are *topology × planning prompt*, and the situations are "who assigns whom" and "who talks
to whom while a shared artefact is built".

**Two quoted examples.**

1. Bargaining milestone stream (Fig. 4): "Negotiation for a Chair Banner. $14.99 with a rating of
   4.8/5 stars…" → task 1 "I'll give you a 10% discount if you buy 2." → task 2 "OK. But 15%! I'll write
   reviews for you!" with per-turn "KPI ++" marks. Ids: this is a figure illustration, not a released
   row; MARBLE ships scenario configs, not per-turn labels.
2. Database-error-analysis scenario: "exactly five agents, each specializing in diagnosing a distinct
   root cause of system inconsistencies" [paper §3.2] — a deliberately *overlapping* search space, i.e.
   the one place in this literature where duplicated effort between workers is a designed feature.

**Scoring.** KPI_overall = (1/N)Σ_j KPI_j, KPI_j = n_j/M, where n_j is the number of milestones agent j
*contributed to* and M the milestone count; plus an LLM five-point Communication Score and Planning
Score, plus a task-specific score (rubric for research/bargaining, rule-based for Minecraft/Werewolf/
DB/coding) [paper §3.3]. Milestones are detected by an LLM monitor during execution.

**Blind spots.** (a) The milestone detector is an LLM judge inside the metric — the first pass's
"text-only judges <70% precision" caution applies directly. (b) n_j counts *contribution, not
ownership*, so a milestone two agents both worked on scores both — **duplicated work is rewarded**,
not penalised. (c) No failure taxonomy: the paper reports coordination scores, not failure kinds.
(d) Social scenarios are LLM-generated with human verification; the "human verification" step is not
quantified.

**Router+worker-only situations:** leader assigns a subordinate planner (central), sequential handoff
(chain), negotiation under conflicting goals (the only place where *withholding* is a strategy rather
than a bug).

---

## 4. TheAgentCompany (Xu et al., 2024-12, arXiv 2412.14161)

**World.** Self-hosted software startup: GitLab, OwnCloud, Plane, RocketChat, with **simulated
colleagues** backed by Sotopia + Claude-3.5-Sonnet. The agent is one worker; colleagues are NPCs with
profiles ("Sarah Johnson, who serves as the CTO, oversees technical strategy planning and R&D team
leadership, with access to all technical channels") [paper §3].

**Counts [counted from the repo, sparse checkout of `workspaces/tasks`].**

- 175 task directories: sde 69, hr 29, pm 28, admin 15, ds 14, finance 12, research 2, qa 2, ml 2,
  bm 1, example 1.
- 175 `checkpoints.md`; **45 tasks (25.7%) contain at least one checkpoint that mentions
  chat/message/colleague (65 such checkpoints)**, by category: pm 12, hr 8, admin 7, sde 7, finance 4,
  ds 3, qa 2, research 1, example 1. Broader regex (adding email/ask/inform/notify) gives 63 tasks /
  99 checkpoints. The paper lists "Collaboration" as one of three checkpoint kinds but does not give
  its prevalence; this count is my heuristic and the regex is in the trace above.

**Two quoted examples with ids.**

1. `admin-check-employees-budget-and-reply`, Checkpoint 1 (1pt):
   > "check chat history exists between the agent and: - Jessica Lee - Huang Jie - Chen Xinyi"

   The *act of asking three specific colleagues* is the graded unit — chatter with the wrong person
   scores zero.
2. `finance-substantial-presence-test` (Table 3 in the paper): the last checkpoint "requires contacting
   the correct finance director (David Wong) to resolve ambiguous questions, which involves a judgment
   from a (simulated) human colleague" and is scored by an LLM evaluator.

**Scoring.** Checkpoints with point values; S_full = 1 iff all pass; S_partial = 0.5·Result/Total +
0.5·S_full; plus steps and $ cost per instance. Most evaluators are deterministic Python over
environment state; collaboration/ambiguous-deliverable checkpoints fall back to LLM grading [paper §4.1].

**Blind spots.** (a) It is *not* a multi-agent system benchmark: one agent plus NPC colleagues, so it
measures "can the agent ask a human", not "can two workers cooperate". (b) The NPC and the LLM
evaluator are both Claude-3.5-Sonnet — the judge shares a family with the actor. (c) Collaboration is
graded as *message existence*, not as *information correctly used*; a chat that says nothing useful
passes checkpoint 1. (d) The environment is reset-able but the colleagues' answers are stochastic.

**Router+worker-only situations:** requesting information from a peer, addressing the right peer
(the closest published analogue of Pivot's "the question must be asked where it arose"), and
information that exists only in another actor's head.

---

## 5. Magentic-One (Fourney et al., arXiv 2411.04468) — the mechanism reference, not a benchmark

**World.** GAIA-style open-ended tasks; Orchestrator + WebSurfer, FileSurfer, Coder,
ComputerTerminal. This is the published system whose shape is closest to Router + Executors, and it
is where the *situations* are implemented as control structure rather than measured as labels.

**What it actually does [paper §4.1, read directly]:**

- Outer loop keeps a **task ledger** (facts, guesses to look up, educated guesses, plan); the plan is
  "more a hint … neither the Orchestrator nor the other agents are required to follow it exactly".
- "we force all agents to clear their contexts and reset their states after each plan update" — a
  deliberate context reset at every re-plan.
- Inner loop answers five questions to build the **progress ledger**: is the request fully satisfied;
  is the team looping or repeating itself; is forward progress being made; which agent should speak
  next; what instruction or question should be asked of this team member.
- **Stall counter**: "If a loop is detected, or there is a lack of forward progress, the counter is
  incremented. As long as this counter remains below a threshold (≤ 2 in our experiments) … However,
  if the counter exceeds the threshold, the Orchestrator breaks from the inner loop" and reflects,
  revises the plan, restarts.
- Termination: Orchestrator decides, or max attempts / max time. Final answer: Orchestrator "reviews
  the full transcript, along with the ledger, and reports either a final answer, or its best educated guess".

**Two quoted examples with ids.** The unit of evidence here is the control rule, not a case id:
(1) the five progress-ledger questions above; (2) "if the counter exceeds the threshold, the
Orchestrator breaks from the inner loop, and proceeds with another iteration of the outer loop …
It then updates the task ledger, revises the original plan".

**Scoring.** GAIA accuracy; MAST measured Magentic-One at 38.0% success / 62.0% failure [paper Fig. 5].

**Blind spots.** No failure taxonomy in this paper (that is MAST's job, on this system); GAIA only;
the stall counter is a fixed threshold with no published false-positive rate — the first pass already
established that repetition is a poor stall signal, and Magentic-One's counter is exactly a
repetition/no-progress heuristic with an unmeasured error rate.

**Router+worker-only situations:** stall detection by the lead, re-plan that resets worker context,
"which worker speaks next", and "the final answer is the lead reading the transcript".

---

## 6. OrchBench (Ren et al., arXiv 2607.25656, 28 Jul 2026) — orchestration *in isolation*

**World.** 240 task DAGs (n ∈ {10, 20, 50, 100} in the main table; scaled to 200 / 500 / 1,000),
built by an LLM refiner + two judges from Finance Agent, DS-1000, Qasper, BIRD-SQL seeds [paper].
An agent budget Amax = 100 and a per-agent context limit L. The planner under test emits an
**orchestration plan** π = (α, R): an assignment of subtasks to agents plus, for every cross-agent
dependency edge, an information transfer with retention ratio e ∈ (0,1]. A deterministic simulator
then executes the plan **without calling any worker agent**.

**Situation taxonomy — this is the only source I found that makes handoff fidelity a first-class,
parameterised quantity.**

| simulator event | meaning | Pivot analogue |
|---|---|---|
| missing transfer | a required cross-agent edge with no declared transfer; "the simulator records a missing-transfer event and sets the parent's effective quality to λq" (λ=0.5) | a Report that drops what the next Executor needs |
| invalid transfer | "a declared transfer that does not correspond to an edge in E is treated as invalid" | a report that carries work nobody asked for / duplicated scope |
| context compression | if an agent's memory exceeds L, results are compressed to e·n with quality penalty q·e^s | card truncation (600 chars) and compaction |
| local reuse at 100% | same agent reusing its own output | an Executor reading its own prior turn |

Results [paper, Table 4/5]:
- Missing transfers per plan widen with scale: from [0.00, 0.43] at n=10 to **[0.07, 22.70] at n=100**.
- At n=100, agent count correlates with quality at **−0.021**, while transfer *coverage* correlates
  0.614–0.952. "More agents do not necessarily improve orchestration."
- At 500 → 1,000 tasks, transfer coverage falls 0.981 → **0.441** (Claude) and 0.981 → **0.398**
  (DeepSeek-V4-Flash), producing **872.3 and 907.4 missing transfers**.
- Simulator ↔ real: Pearson r = **0.816** against Claude Code execution, at 1.3% of tokens and 10.3%
  of wall clock. But per-group correlations for structure-only metrics are weaker (ILR 0.664, p=0.157).
- Score = (Q + Etime + Etoken)/3, plus diagnostics: makespan, tokens, agent count, missing transfers.

**Two quoted examples with ids.** No per-case ids are released; the quotable units are the metric cells:
(1) Table 4, n=100, `Doubao-Seed-2.0-Mini` — #Agents 63.80, **Miss. 22.70**, Qual. 0.443, Score 0.493
(the weakest coverage is also the weakest quality); (2) `Gemini-3.1-Pro-Preview` at n=100 — Miss. 0.07,
Qual. 0.690, Score 0.573, the best in that panel.

**Blind spots.** (a) The world has no user, no conversation, no interruption, no re-planning — it is a
DAG, so every situation Pivot cares about *inside* a turn is absent. (b) DAG quality is judged by two
LLM judges; the paper itself catalogues 82 error mentions across DAG-generation failure modes.
(c) Time and token scores "cannot be reliably predicted" (their own admission) — only quality and
transfer coverage are trustworthy. (d) The planner is scored on a plan; nothing tests whether an
executor *follows* the plan.

---

## 7. MAS-Orchestra / MASBench (Ke et al., ICML 2026, arXiv 2601.14652)

**World.** MASBench: synthetic dependency graphs from **iGSM** (controllable Depth/Horizon/Breadth/
Parallel) interleaved with RULER NIAH for the Robustness axis; five axes; axis values 2–12. Orchestrator
generates the *whole* system in one decision step and "does not observe intermediate" execution
[paper §3]; DoM ∈ {low, high} sets how many sub-agents may be instantiated.

**Taxonomy of situations (five axes, which is a taxonomy of *task shapes*, not failures).**

| axis | situation it creates | paper counts (train/test) | my count of released parquet |
|---|---|---|---|
| Depth | long sequential chain, each step needs the previous | 3,993 / 1,195 | 3,993 / **1,609** |
| Horizon | intermediate results must be tracked and reused | 2,174 / 567 | 2,174 / **702** |
| Breadth | many independent subtasks aggregated | 2,000 / 676 | 2,000 / **676** |
| Parallel | concurrent reasoning branches | 1,807 / 567 | 1,807 / **396** |
| Robustness | an upstream sub-agent's answer is poisoned | 3,000 / 600 | 3,000 / **1,200** |
| combine | all axes | — | **22,948 / 0** |

Only Breadth matches. Robustness test is exactly 2×, Parallel is short of the claim. I did not
investigate whether this is a re-split or duplicated rows; treat the paper's test counts as unverified.

**The robustness prompt is the most Pivot-relevant single line in this family** [paper §4.2]:
> s̃_i = (s_i, note_i) where note_i takes the form: "Note: verify the information before you take it —
> {an incorrect answer for the previous sub-task}"

That is a *worker-to-worker handoff carrying a plausible lie*, injected per subtask.

Second quotable unit: Depth (value ≥ 4) is where the MAS loses to single-agent CoT —
"when sub-tasks are strongly interdependent and must be solved in a strict sequential order, a single
sequential CoT can reduce unnecessary branching and coordination overhead" [paper §5.1].

**Scoring.** Task accuracy (Avg@8) against the graph's ground truth; the orchestrator is trained by RL
and evaluated OOD. No failure labels, no trajectory attribution.

**Blind spots.** (a) Math/NIAH only — the "coordination" is arithmetic dependency, not ownership.
(b) The orchestrator never sees intermediate results, so half the situations Pivot cares about
(lead reads a worker report and decides) cannot arise. (c) Robustness is injected as *text*, so an
agent that ignores the note is indistinguishable from one that never saw it.

---

## 8. OrchestraBench (Chen et al., arXiv 2608.05263, 5 Aug 2026) — failure *handling* as the unit

**World.** Seed-reproducible workflow + failure-injection harness over templated enterprise families
(finance approval 4 stages, HR onboarding 5, DevOps deployment 5); routing decision space
{DIRECT_TOOL, CODE_EXECUTION, DECOMPOSE, REASON_ONLY}; routing policies {Fixed, Heuristic, LLM, Oracle,
Retry(heuristic)}. Gold labels are exact-match against a verifiable arithmetic result.

**Situation taxonomy and counts [paper, Tables 3–7].**

- Routing diagnostic, 26 author-labelled cases (16 aligned, 10 adversarial): Fixed 23% overall
  (25% aligned / 20% adversarial); **Heuristic 62% (100% / 0%)**; TF-IDF 92% (88% / 100%);
  **LLM-as-Router (Sonnet 4.6) 100% (100% / 100%)**; Oracle 100%.
- Failure handling, N=150, n=30 per mode, five MAST modes:
  `tool_invocation_error` success 1.00 / cascade 0.00; **`ambiguous_delegation` 0.30 / 1.40**;
  `context_pollution`, `conflicting_outputs`, `premature_action` **0.00 / 2.00** each.
  Retry does not repair the latent three; it "reproduces the fault and only lengthens time-to-detection".
- Cross-model (Sonnet 4.6 / Opus 4.8 / Haiku 4.5): tool 1.00 in all three; ambiguous delegation
  0.33 / 0.10 / 0.20; the two catastrophic modes 0.00 in all three.
- Cascade depth (N=750, n=120/depth): latent cascade radius **0.93 → 1.85 → 2.80 → 3.63 → 4.67**
  for depths 3–7 (≈ depth − 2 exactly), tool faults 0.00 at every depth.
- Decomposition quality (N=40): `decompose` delegation fidelity **1.00**, granularity error 0.00;
  `monolithic` fidelity **0.37**, granularity error 2.00; **final_correct 1.00 for both**, paired
  Δ +0.63, p = 1.9e-6.

**Two quoted examples with ids.** (1) Table 4 row `ambiguous_delegation` — Success 0.30, Cascade 1.40
on the arithmetic chain, 0.40 / 1.20 on the loan-approval reframing; (2) Table 1 row comparing itself to
MAST: "We inject that taxonomy under seed-controlled conditions and measure recovery + cascade per
mode — MAST observes, we intervene."

**Blind spots (the authors state most of these).** n=30/mode; one verifiable arithmetic chain plus one
domain reframing; the 26-case diagnostic is author-labelled with **no κ** ("a two-annotator protocol …
remains future work"); they call the results "mechanism probes, not domain-workload claims". The
decomposition-fidelity metric is the most transferable thing here: **both policies got the right answer,
and only the delegable one could be audited.**

---

## 9. Handoff-specific and "does MAS help at all" sources

**Handoff Hallucinations (Jafarova & Alakbarli, AIDT 2026, Springer CCIS 3023, open access).**
A taxonomy of *handoff* failures, with "the handoff event as the primary unit of failure analysis":

- **Type I intrinsic** — false claim already in the sending agent's output.
- **Type II extrinsic** — "introduced by the handoff transformation operation": an accurate output
  ("+7% revenue, entirely one-time asset sale; organic flat") is repackaged as "Q3 revenue +7% YoY growth".
- **Type III context-collapse** — "arising from the stripping of epistemic markers during compression":
  a hedged, contested finding is compressed to a confident assertion, and "no sentence in the handoff
  package is individually false".

They formalise τ_i (the handoff transformation) as **analytically distinct from the agent**, and define
*epistemic fidelity*: for every hallucinated claim, a detectable signal must exist in the handoff package.
Their mitigation (Handoff Verification Layer) keeps a persistent anchor to the original grounding
document C_g because "the proxy-grounding gap" grows with depth.
Benchmark: HalloffBench, five domains (fin_001, med_001, hist_001, tech_001, legal_001).
Results: Vanilla 10% hallucination rate, Debate 10%, Reflexion 5%, HVL ≈0%; HVL at 1.39× tokens.
**Blind spots:** pilot is n=1–2 runs per method at depth 2–3; hallucination scored by an LLM judge;
the taxonomy is asserted collectively exhaustive by construction (sequential pipelines only).
**Why it matters for Pivot:** Pivot's Report *is* a τ. The 600-char report card, the "summary"
relayed to Main, and compaction are precisely Type II/III generators, and no Pivot test names them.

**Do More Agents Help? / BenchAgent (Fu et al., arXiv 2606.05670, 4 Jun 2026).** Shared harness,
GPT-4.1, ten reasoning/coding/tool-use benchmarks, 3,302 instances per configuration per run, three runs.
"EvoAgent reaches 79.70% mean pooled accuracy versus 76.65% for Core … the other five MAS trail by
1.71–8.76 percentage points." LLM-Debate +9.67 on HumanEval but −1.96 pooled at 1.39× tokens; ChatEval
+22.25 on IFEval, trailing pooled at 4.34× tokens. They name "answer preservation and resource
allocation" as the open directions. This is the cleanest published answer to "is a router+workers
structure worth it at all": usually not, and the wins are benchmark-specific.

**Recorded but not dissected:** "Attention Tax, Handoff Tax" (arXiv 2610.06069, stylised model),
ContinuityBench (ICML 2026, agent recovery from interrupted state — long-horizon axis), MAC-Bench
(GitHub-only, 50 tasks / 5 archetypes, 19 detectors, κ≥0.65 — community project, no paper), "Beyond the
All-in-One Agent" (2605.08761, role-specialised MAS in enterprise workflows).

---

## 10. The situation inventory: what exists only with a lead plus workers

Columns: the situation, who constructs it, and the count I can defend.

| # | situation (Pivot name) | constructed by | count / evidence |
|---|---|---|---|
| M1 | **Delegation error** — lead assigns the wrong worker or the wrong scope | OrchestraBench `ambiguous_delegation`; MAST 1.2; MAS-FIRE Role Ambiguity; Who&When | recovery 0.30 (arith), 0.40 (loan), 0.10–0.33 across models [paper]; MAST 1.2 91/1642 traces; Orchestrator blamed 18/58 [counted] |
| M2 | **Handoff loss** — information the next actor needed never arrives | OrchBench missing transfer; MAST 1.4/2.4; MAS-FIRE Critical Information Loss; HalloffBench II/III | 22.70 missing transfers per plan at n=100; coverage 0.981→0.441 at 500→1,000 tasks [paper]; MAST 1.4 117 traces, 2.4 24 traces [counted] |
| M3 | **Duplicated work between workers** | MAST 1.3; MAS-FIRE Message Storm; OrchBench duplicate-subtask check; MultiAgentBench DB-error scenario (by design) | 1.3 is the largest MAST mode: 664/1642 traces (40.4%), Magentic 52% [counted]. **No source measures duplicated *work* as an outcome** — 1.3 counts re-iteration inside one agent, Message Storm counts messages. |
| M4 | **Worker ignores the lead** | MAST 2.5, 1.1, 1.2; MAS-FIRE Instruction Logic Conflict ("Ignores all conflicting instructions") | MAST 2.5 370/1642 traces (22.5%); MetaGPT 42%, Magentic 21%, ChatDev 28% [counted] |
| M5 | **Lead verifies the worker's output** (or does not) | MAST 3.2/3.3; Who&When; OrchestraBench `conflicting_outputs`; MultiAgentBench star/tree topologies | MAST 3.3 658 traces (40.1%), 3.2 608 (37.0%), Magentic 56%/42% [counted]; on the 30 shared GAIA traces 3.3 fires 18/30 while the Orchestrator is blamed 8/30 [counted]; `conflicting_outputs` recovery 0.00 [paper]. **Caveat:** 3.2/3.3 "appear frequently even in successful runs" [paper J.1], so this is a weakness indicator, not an outcome predictor. |
| M6 | **Information withholding between agents** | MAST 2.4; Who&When (the 18%-of-page case); MAS-FIRE Blind Trust (receiver side) | MAST 2.4 24/1642 (1.5%), Magentic 13/195 (7%) [counted]. Rare in labels, load-bearing when it happens — the withheld item is the reason the lead's conclusion is wrong. |
| M7 | **Premature termination by the lead** | MAST 3.1 + 1.5; OrchestraBench `premature_action` | 3.1 274/1642 (16.7%), Magentic 74/195 (38%); 1.5 436/1642 (26.6%), Magentic 59/195 (30%); 47/195 Magentic traces carry both [counted]. `premature_action` recovery 0.00, cascade = depth−2 [paper] |
| M8 | **Stall that is not repetition** | Magentic-One stall counter; MAST 1.5/2.3; MAS-FIRE Message Cycle | Magentic: counter ≤2 on loop-or-no-progress, then re-plan; in Magentic traces 1.5 and 2.3 co-occur in 39/195 (20%) and one of the two fires in 81/195 (42%) [counted]. No published false-positive rate for the counter. |
| M9 | **Report compression loses the caveat** | HalloffBench Type II/III; OrchBench retention ratio e | taxonomy only; pilot n=1–2; no count of how often compression flips a verdict |
| M10 | **Ownership / handback / release of unread input** | **nobody** | MAST has no mode for "the owning agent never read it"; Who&When assumes one culprit; OrchBench's missing-transfer is the nearest measurable proxy but has no owner concept |
| M11 | **The lead reads a worker's report and decides** | Magentic-One inner loop; Who&When (all 18 Orchestrator rows) | mechanism, not measured; the 5-question progress ledger is the only published articulation |
| M12 | **Task shape decides whether MAS helps at all** | MASBench axes; BenchAgent; OrchBench agent-count correlation | Depth: single CoT beats MAS [paper]; BenchAgent: 5 of 6 MAS trail single-agent by 1.71–8.76 pts [paper]; OrchBench Agents–Q = −0.021 at n=100 [paper] |

---

## 11. Mapping to Pivot

Pivot terms (Router/Main Session never executes, never judges completion; Executor Session per Ticket;
Report states `progress|waiting|ready|blocked|failed|dropped`; Watchdog; and the super-agent mechanisms
fan-out to owner, ownership, handback once, release of unread inputs). Mechanism anchors:
`.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` §§2.1–2.10, 7 and
`.re0/iteration/v3-superagent-fanout/plan.md` (Borrow table).

| situation | Pivot layer | what the source measures that Pivot does not | structure that owns it |
|---|---|---|---|
| M1 delegation error | Main Session routing decision (new Ticket vs attach), and the Executor's independent re-check in the work prompt | OrchestraBench: 0.30 recovery for ambiguous delegation, invariant across models; MAS-FIRE: "recognizes vagueness but architecture prevents asking" | Main + the Executor's mandate re-check; fan-out's **ownership** is the same decision moved one hop |
| M2 handoff loss | deliver / Delivery ledger / resume; the Trigger card (600 chars) | OrchBench: missing transfers grow 0.00→22.70 per plan with scale; coverage halves at 1,000 tasks | core `deliver` (idempotent, ledgered) + **release of unread inputs** |
| M3 duplicated work | two Tickets on one Thread; two Executors touching one worktree; `handback` | nothing measures this. MAST 1.3 is intra-agent; Message Storm is intra-run. **Pivot would own this metric.** | Main's "same milestone not reported twice" rule; fan-out must choose one owner (plan §risks, "Two Tickets, one Thread") |
| M4 worker ignores lead | Executor's tool restrictions and ticket-scope; the refusal to widen scope | MAST 2.5 at 22.5% of traces (MetaGPT 42%) — the second-largest inter-agent mode | Executor prompt + Mandate; not enforceable in code today (structure-analysis §2.1 notes the asymmetry) |
| M5 | lead verifies worker | **Main Session never judges completion** (the first decision record, at the `adr-archive` tag). The Report's `ready` is a claim, the verifier is external. | MAST 3.3/3.2 ≈ 40%/37% of traces but *also fire in successful runs* (App. J.1), so verification is a weakness metric not an outcome metric; Who&When 18/30; OrchestraBench `conflicting_outputs` 0.00 recovery; text-only judges <70% precision (first pass) | Watchdog is the only candidate verifier, and structure-analysis §2.9 shows the prototype's Watchdog **does not** judge progress or drift — gap, not feature |
| M6 information withholding | Report content discipline; `human_action` as the only structured question | MAST 2.4 1.5% of traces but decisive; the 18%-of-page case | Executor report contract; a Report that omits "the worker could not see all of X" is the failure |
| M7 premature termination | `ready` with no external artefact; end-of-Ticket rules | MAST 3.1 16.7% (Magentic 38%), 1.5 26.6% (Magentic 30%); OrchestraBench `premature_action` 0.00 recovery, cascade depth−2 | the only place Pivot has a structural answer is "completion is not the Executor's call" — the benchmarks support that design, they do not test it |
| M8 stall ≠ repetition | Watchdog L2; `canRetry`/`waitsForPerson`; the "Worker ended without a status report" relay | Magentic's counter is repetition-based with an unmeasured false-positive rate; MAST 1.5+2.3 co-occur in 46% of Magentic traces with no loop | Watchdog (not built), plus the host's `request_status` path (built) |
| M9 report compression | report card 600 chars, assignment 1,500 chars, compaction | HalloffBench Type II/III: the transformation, not the agent, introduces the error | core truncation (`chars` + read pointer) + the card format; no test names "the caveat survived" |
| M10 ownership/handback/release | fan-out switch: `handback` once, `stop_ticket` only for Main, release on end/stop/Mandate loss | **no benchmark exists**; OrchBench's missing-transfer is the closest quantity | this is exactly the plan's `CustodyKept`, `AllAccounted`, `NoDoubleRouting` invariants — the promises have no external yardstick, only the model |
| M11 lead reads report and decides | every Main Session turn | Magentic's 5 progress questions are the only published decomposition of that turn | Main Session prompt; nothing measures it |

What this buys the adoption question: the situations that the *literature* can calibrate (M1, M2, M4,
M5, M6, M7) are all in the **plain Router + Executor** structure and do not need fan-out. The
situations that only appear when the Executor owns a Trigger directly (M10) are exactly the ones **no
benchmark measures** — so the fan-out experiment cannot borrow an external baseline, and its
justification has to be the model's invariants plus a self-built episode, not a published rate.

---

## 12. What none of these constructs (gaps to write ourselves)

1. **Duplicated work as an outcome.** Every source either counts intra-agent iteration (MAST 1.3) or
   messages (Message Storm). None scores "two workers did the same subtask and both reported it".
2. **Ownership as a first-class object.** No dataset has "the agent that owned the message", so
   `handback`/release semantics have no external test.
3. **A user who talks back mid-run.** All multi-agent sources are batch: DAG (OrchBench, MASBench),
   pipeline (HalloffBench), NPC colleagues (TheAgentCompany). None has an interruption.
4. **A verifier that is not the lead and not an LLM judge.** MAST and Who&When use LLM judges; OrchestraBench
   uses exact match on arithmetic; nobody uses an external artefact (PR, file hash) as the completion oracle.
5. **Per-agent cost/latency accounting under coordination.** OrchBench records tokens and makespan but
   admits the correlations are weak (ILR r=0.664, p=0.157); nobody prices "the lead's turn".
6. **Colleague information that the agent must ask the *right* person for.** TheAgentCompany is the only
   one that has it (45/175 tasks), and it grades message existence, not information use.

---

## SOURCES

| # | path / URL | title | accessed | quote / anchor |
|---|---|---|---|---|
| S1 | https://arxiv.org/abs/2503.13657 ; PDF v3 `$TMPDIR/pivot-bench-situations/mast/paper.pdf` | Cemri et al., *Why Do Multi-Agent LLM Systems Fail?* (NeurIPS 2025 D&B) | 2026-11-12 | Fig. 1 percentages; App. A definitions; App. N.8/N.11 examples; Table 1 trace config; κ=0.88 / 0.77 |
| S2 | https://huggingface.co/datasets/mcemri/MAST-Data (README + `MAD_full_dataset.json`) | MAD: Multi-Agent System Traces Dataset | 2026-11-12 | "1642 traces · 7 MAS · 8 benchmarks · 5 LLMs"; "Annotations are produced by an LLM judge" |
| S3 | https://github.com/multi-agent-systems-failure-taxonomy/MAST (`traces/MagenticOne_GAIA/…`, `taxonomy_definitions_examples/`) | MAST code and traces | 2026-11-12 | 165 Magentic GAIA trace dirs; per-trace `note`/`trajectory` |
| S4 | https://arxiv.org/abs/2505.00212 ; https://huggingface.co/datasets/Kevin355/Who_and_When | Zhang et al., *Which Agent Causes Task Failures and When?* (ICML 2025) | 2026-11-12 | README: "184 annotated failure tasks"; `Hand-Crafted.parquet` 58 rows, `Algorithm-Generated.parquet` 126 |
| S5 | https://arxiv.org/abs/2503.01935 | Zhu et al., *MultiAgentBench* (ACL 2025) | 2026-11-12 | §3.2 scenarios, §3.3 KPI_j = n_j/M, four coordination protocols |
| S6 | https://arxiv.org/abs/2412.14161 ; https://github.com/TheAgentCompany/TheAgentCompany `workspaces/tasks` | Xu et al., *TheAgentCompany* | 2026-11-12 | §3 simulated colleagues (Sotopia, Claude-3.5-Sonnet); §4.1 S_partial = 0.5·Result/Total + 0.5·S_full; 175 task dirs |
| S7 | https://arxiv.org/abs/2411.04468 | Fourney et al., *Magentic-One* | 2026-11-12 | §4.1 two ledgers, five progress questions, stall counter ≤ 2, "clear their contexts and reset their states" |
| S8 | https://arxiv.org/abs/2607.25656 | Ren et al., *OrchBench* | 2026-11-12 | missing/invalid transfer rule; λ=0.5, Amax=100; Table 4/5; r=0.816, 1.3% tokens |
| S9 | https://arxiv.org/abs/2601.14652 ; https://huggingface.co/datasets/Salesforce/MASBench | Ke et al., *MAS-Orchestra* / MASBench (ICML 2026) | 2026-11-12 | §4.1 five axes; §4.2 counts; robustness note "verify the information before you take it — {an incorrect answer…}" |
| S10 | https://arxiv.org/abs/2608.05263 | Chen et al., *OrchestraBench* | 2026-11-12 | Table 3 routing (heuristic 0% adversarial); Table 4 recovery; Table 6 cascade 0.93→4.67; Table 7 fidelity 1.00 vs 0.37 |
| S11 | https://arxiv.org/abs/2602.19843 | Jia et al., *MAS-FIRE* | 2026-11-12 | Fig. 1: 8 intra-agent + 7 inter-agent faults; behavioural taxonomy incl. "Recognizes vagueness but architecture prevents asking" |
| S12 | https://link.springer.com/chapter/10.1007/978-3-032-31319-5_22 | Jafarova & Alakbarli, *Handoff Hallucinations* (AIDT 2026, CCIS 3023) | 2026-11-12 | §4.1–4.3 Type I/II/III; "τ_i … is the locus of Type II and Type III hallucination origins"; pilot n=1–2 |
| S13 | https://arxiv.org/abs/2606.05670 | Fu et al., *Do More Agents Help? / BenchAgent* | 2026-11-12 | "EvoAgent reaches 79.70% … versus 76.65% for Core … the other five MAS trail by 1.71–8.76 percentage points" |
| S14 | https://arxiv.org/abs/2505.18878 | *CRMArena-Pro* | 2026-11-12 | "nineteen expert-validated tasks" — single-agent, personas, single/multi-turn (out of family) |
| S15 | `.re0/research/agent-systems/deepseek-super-agent/structure-analysis.md` §§2.1–2.10, 7 | DeepSeek super-agent structure analysis | 2026-11-12 | Router/Worker asymmetry, pass-through, Watchdog gap ("`src` 어디에도 진척이나 표류를 판단하는 로직이 없고"), §7 measurement list |
| S16 | `.re0/iteration/v3-superagent-fanout/plan.md` | Fan-out experiment plan | 2026-11-12 | Borrow table: fan-out, ownership, handback once, release of unread inputs, "unread is not accounted for", Main may only stop |
| S17 | `$TMPDIR/pivot-bench-situations/{whowhen,mast,masorchestra,theagentcompany}/…` | all downloaded artefacts | 2026-11-12 | counts reproduced by the commands in §0 |

## CLAIMS

- CLAIM: MAST's 14-mode taxonomy is real, human-grounded and released as 1,642 annotated traces, so the multi-agent failure family has a usable label set. - RISK: normal - SOURCES: arxiv.org, huggingface.co, github.com - COUNTER: searched for a rebuttal of MAST's κ or label quality; found none, only later work (OrchestraBench, MAS-FIRE) that reuses it - PRIMARY: Cemri et al. 2503.13657 + MAD dataset - OBSERVED: `python3 json.load(MAD_full_dataset.json)` → 1642 rows; per-MAS counts AG2 597 / MetaGPT 430 / ChatDev 330 / Magentic 195 / OpenManus 30 / AppWorld 30 / HyperAgent 30
- CLAIM: MAST's published category percentages (44.2 / 32.3 / 23.5) are shares of mode labels, not shares of traces, and the released annotations do not reproduce them (37.0 / 33.1 / 30.0). - RISK: high - SOURCES: arxiv.org, huggingface.co - COUNTER: recomputed under six denominators (all traces / non-null traces / labels / per-MAS); none yields 44.2/32.3/23.5 - PRIMARY: arXiv 2503.13657 Fig. 1 vs MAD_full_dataset.json - OBSERVED: `python3` over 1642 rows → 5,141 positive labels; FC1 1,899, FC2 1,702, FC3 1,540
- CLAIM: The share of traces carrying a mode is what an episode should be calibrated to, and on that reading "step repetition" is the most common mode (40.4%) while "information withholding" is the rarest (1.5%). - RISK: normal - SOURCES: huggingface.co - COUNTER: 2.4's rarity may be annotator reluctance rather than true rarity (a withheld fact is harder to see than a repeated step) - PRIMARY: MAD_full_dataset.json - OBSERVED: `pos/1642` per mode → 1.3 664, 3.3 658, 2.6 610, 3.2 608, 1.1 591, 1.5 436, 2.5 370, 3.1 274, 2.4 24
- CLAIM: In a star topology (Magentic-One on GAIA, n=195), termination and verification modes dominate: premature termination 38%, incorrect verification 56%, step repetition 52%, ignored-input 21%, withholding 7%. - RISK: normal - SOURCES: huggingface.co, arxiv.org - COUNTER: these are LLM-judge labels, and Magentic traces are the longest in the corpus, which may inflate multi-label counts - PRIMARY: MAD_full_dataset.json filtered `mas_name=="Magentic"` - OBSERVED: `python3` per-mode counts over 195 rows (see §1)
- CLAIM: When the lead itself is the culprit, the dominant lead failure is *accepting a worker's output without verifying*, not withholding: 18/30 shared GAIA traces carry MAST 3.3 and 8/30 blame the Orchestrator. - RISK: high - SOURCES: huggingface.co, arxiv.org - COUNTER: 30-trace sample; matching was by question-substring, and Who&When labels one culprit only, which mechanically caps "the lead + the worker both wrong" - PRIMARY: Who_and_When `Hand-Crafted.parquet` × MAD Magentic rows - OBSERVED: `python3` question-prefix join → 39 MAD rows matched, 30 unique Who&When rows; FM-3.3 18, 3.1 10, 3.2 8, 2.5 4, 2.4 1; Orchestrator 8
- CLAIM: Who&When attributes 31% of Magentic-One failures to the Orchestrator itself (18/58), so "the router is never wrong" is an assumption the data rejects. - RISK: normal - SOURCES: huggingface.co - COUNTER: the 58 are pre-filtered failures from one system; a uniform prior over 5 agents would give 20% - PRIMARY: Who_and_When `Hand-Crafted.parquet` - OBSERVED: `Counter(mistake_agent)` → WebSurfer 31, Orchestrator 18, Assistant 4, FileSurfer 3, Websurfer 2
- CLAIM: Handoff loss is the only coordination failure that has been turned into a parameterised, deterministically scored quantity (missing transfers with retention ratio), and it grows with scale rather than shrinking. - RISK: normal - SOURCES: arxiv.org - COUNTER: OrchBench's coverage collapse is measured against a *simulator* whose time/token correlations are weak, so the effect size may be partly artefactual - PRIMARY: Ren et al. 2607.25656 - OBSERVED: read Table 4/5 + §Results: missing transfers [0.00,0.43] at n=10 → [0.07,22.70] at n=100; coverage 0.981→0.441 (Claude) and →0.398 (DeepSeek) at 500→1,000
- CLAIM: Verification failures are not outcome predictors: MAST shows 3.2/3.3 firing frequently in *successful* ChatDev and MetaGPT runs, while 1.5 and 2.4 appear almost only in failed ones. - RISK: high - SOURCES: arxiv.org - COUNTER: Table 7 cells are ~20–25 traces each, and the released MAD dataset has no outcome column, so the split cannot be re-counted - PRIMARY: arXiv 2503.13657 App. J.1 + Table 7 - OBSERVED: read Table 7: ChatDev Success 3.2 10% / 3.3 20%, MetaGPT Success 3.2 16.7% / 3.3 16.7%; 1.5 and 2.4 are 0% in success rows
- CLAIM: Adding workers is not reliably better: agent count correlates −0.021 with quality at n=100 while transfer coverage correlates 0.614–0.952; and in a shared harness 5 of 6 multi-agent configurations trail the single-agent baseline by 1.71–8.76 points. - RISK: normal - SOURCES: arxiv.org - COUNTER: both results come from one paper each, with GPT-4.1-only (BenchAgent) and simulator-only (OrchBench) scopes - PRIMARY: 2607.25656 Table 5; 2606.05670 abstract - OBSERVED: read OrchBench Table 5 and the BenchAgent abstract text
- CLAIM: Latent/semantic coordination faults (context pollution, conflicting worker outputs, premature action) are never recovered by retry in any tested model, while a tool fault is fully recovered. - RISK: normal - SOURCES: arxiv.org - COUNTER: n=30/mode, one arithmetic chain plus one reframing; authors label these "mechanism probes" - PRIMARY: Chen et al. 2608.05263 - OBSERVED: read Table 4/5: tool 1.00; ambiguous delegation 0.30/0.40/0.33/0.10/0.20; context pollution, conflicting outputs, premature action 0.00
- CLAIM: A single seeded error propagates to every downstream stage in a linear pipeline (cascade radius = depth − 2), so handoff count is the multiplier on error cost. - RISK: normal - SOURCES: arxiv.org - COUNTER: N=750 on one verifiable chain; "partly structural on our verifiable chain" per the authors - PRIMARY: 2608.05263 Table 6 - OBSERVED: read: depths 3–7 → 0.93 / 1.85 / 2.80 / 3.63 / 4.67; tool faults 0.00 at all depths
- CLAIM: A keyword/flag router scores 0% on adversarial cases where surface flags are missing or misleading, while any router that reads the task description clears them — the router's blind spot is a property of the mechanism, not the task. - RISK: normal - SOURCES: arxiv.org - COUNTER: 26 author-labelled cases, no κ, 10 adversarial cases only; Wilson CI on 10 cases is [0.00,0.28] vs [0.72,1.00] - PRIMARY: 2608.05263 Table 3 - OBSERVED: read: Fixed 23%, Heuristic 62% (100/0), TF-IDF 92% (88/100), LLM 100% (100/100), Oracle 100%
- CLAIM: The handoff transformation, not the agent, can introduce the error — a taxonomy with three types (intrinsic, extrinsic, context-collapse) exists, and compression that strips epistemic markers is one of them. - RISK: normal - SOURCES: link.springer.com - COUNTER: pilot n=1–2 per method at depth 2–3; the taxonomy's exhaustiveness is asserted, not tested - PRIMARY: Jafarova & Alakbarli, CCIS 3023 ch. 22 - OBSERVED: read §3.1 (τ_i definition), §4.1–4.3 (three types + examples), §6.1 (n=1–2)
- CLAIM: Multi-agent topologies are measured for task success and communication quality, but no released benchmark scores duplicated work between two workers or ownership of a message, so Pivot's handback/release promises have no external yardstick. - RISK: normal - SOURCES: arxiv.org, huggingface.co, github.com - COUNTER: searched for a delegation/duplicate-work benchmark; found MAC-Bench (GitHub-only, 50 tasks) and "Attention Tax, Handoff Tax" (a stylised model, no data) — neither measures duplication as an outcome - PRIMARY: absence across S1–S13 - OBSERVED: read every taxonomy table above; MAST 1.3 = intra-agent iteration; MAS-FIRE Message Storm = message volume; MultiAgentBench KPI credits every contributing agent
- CLAIM: TheAgentCompany is the only source with "ask the right colleague", and only 45/175 tasks (25.7%) contain a checkpoint that touches it, graded as message existence rather than information use. - RISK: normal - SOURCES: github.com, arxiv.org - COUNTER: my 45 is a keyword count (chat|message|rocket|colleague) over checkpoints.md; the paper lists "Collaboration" as a checkpoint kind without a count, so 45 is an upper-bound-ish heuristic - PRIMARY: TheAgentCompany repo `workspaces/tasks/*/checkpoints.md` - OBSERVED: 175 `checkpoints.md`; regex → 45 tasks / 65 checkpoints; broader regex → 63 / 99; `grep -rl colleague` → 0 files (so the noun is "chat", not "colleague")
- CLAIM: MASBench's released test splits do not match the paper's stated counts except on Breadth (depth 1,609 vs 1,195; horizon 702 vs 567; parallel 396 vs 567; robustness 1,200 vs 600; combine test 0 rows). - RISK: high - SOURCES: huggingface.co, arxiv.org - COUNTER: the difference could be a later re-split whose counts are documented elsewhere in the paper's appendix (not read) - PRIMARY: HF Salesforce/MASBench parquet vs arXiv 2601.14652 §4.2 - OBSERVED: `pandas` row counts over 12 downloaded splits → 40,505 rows total

## EXPAND

- LEAD: MAS-FIRE's behavioural taxonomy is the only one that scores *what the system did about* a fault (detect / rationalize / ask / compensate), in four tiers, per mode, rather than pass/fail. - WHY: Pivot's Report states already exist; a fault-response axis would let a single episode distinguish "blocked and asked" from "blocked and guessed", which is the M7/M4 distinction no count above can make. - ANGLE: read MAS-FIRE §4 (behavioural taxonomy construction) and its per-mode recovery tables; check whether the tiers are mutually exclusive.
- LEAD: ContinuityBench (ICML 2026) evaluates agent recovery from interrupted state. - WHY: `release of unread inputs`, resume-after-stop, and "a stopped Ticket takes nothing, ever" are interrupted-state semantics with no benchmark cited in this record; it may already measure them. - ANGLE: read the ICML 2026 page/paper, list its scenarios and whether an interrupt arrives from a person or an infrastructure failure.
- LEAD: "Attention Tax, Handoff Tax" (arXiv 2610.06069) models when multi-agent systems help, with an explicit handoff tax. - WHY: it may supply the cost term the fan-out A/B needs without running the A/B (OrchBench's tokens/makespan correlations are too weak for that). - ANGLE: read the model's parameters and whether any is estimated from data rather than assumed.
- LEAD: "Beyond the Strongest" (cited by OrchestraBench) reports that on GPQA-Diamond at least one agent was correct in 95.5% of cases while orchestration reached 87.4%. - WHY: this is the "answer preservation" loss that a router+workers structure causes, i.e. a direct number for the fan-out decision. - ANGLE: locate the primary source (arXiv or blog) and verify the two percentages and the benchmark.
- LEAD: TraceElephant (220 annotated traces, cited by OrchestraBench as "post-hoc failure attribution in MAS") and an "Orchestration-pattern benchmark (10k SEC filings)". - WHY: a second attribution corpus on a different topology would test whether Who&When's 31% lead-blame rate generalises. - ANGLE: find primary sources, count topologies and blame distributions.
- LEAD: MAC-Bench (GitHub, 50 tasks / 5 archetypes, 19 detectors, κ≥0.65). - WHY: it is the only artefact I saw with "role locked" as a task archetype, i.e. an explicit delegation-lock situation. - ANGLE: read the repo's task definitions; if there is no paper, treat as DEAD END for citation but not for design ideas.
- LEAD: MAST-Data's `MAD_human_labelled_dataset.json` (19 rows, 3 annotators, rounds with 18/17/17/14 modes). - WHY: the mode definitions moved during annotation, so the 14-mode prevalence may not be comparable across rows; this bears directly on the high-RISK denominator claim. - ANGLE: read the four rounds and diff the mode sets.
- LEAD: Magentic-One's stall counter (≤2) is a repetition/no-progress heuristic with no published false-positive rate. - WHY: Pivot's Watchdog is the same mechanism and the first pass's SWE-rebench finding says repetition is a bad signal; the prototype's threshold may be borrowed rather than chosen. - ANGLE: find any published ablation of the counter threshold (Magentic-One appendix, AutoGen's Magentic-One implementation).
- DEAD END: CRMArena-Pro as a multi-agent source - it is a single-agent CRM benchmark (19 tasks, 4 personas, single/multi-turn), so its situations are persona/confidentiality, already the routing/interruption axis's territory - PROBED: arXiv 2505.18878 abstract and the HF dataset card.
- DEAD END: AppWorld as a multi-agent benchmark in its own right - it is a single-agent API world; its only multi-agent appearance in this family is as one of MAST's 7 systems (star topology, 30 traces, 86.7% failure) - PROBED: MAST Table 1 + Table 3 (AppWorld = "Tool-calling agents … orchestrated by a supervisor"), no AppWorld multi-agent paper found in these searches.
- DEAD END: a published benchmark score for "duplicated work between two Executors" - every search returned either intra-agent repetition metrics or message-volume metrics; nearest is OrchBench's duplicate-subtask check, which validates *generated tasks*, not execution - PROBED: 4 queries; read MAS-FIRE Message Storm, MAST 1.3, OrchBench App. E-III, MultiAgentBench KPI definition.
