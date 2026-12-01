# Wave 1 — AX3 validity counter-evidence

Date: 2026-11-12. Axis: benchmark validity (counter). Target: attack the first pass
(`.re0/iteration/v4-measurement/benchmark-situations.md` and the five
`.re0/research/benchmarks/situations-*.md`) with primary-source critiques of agent-benchmark
validity, and check errata/retraction/replication status for the six benchmarks the first pass
leaned on.

Labels: **MEASURED** = I counted it and give the command/observed output; **PAPER** = stated by
the source, anchor given; **INFERRED** = my reasoning, not read anywhere.

Bottom line: no benchmark in the first pass has been retracted, and the counts the first pass
derived from data files survive recount (I re-ran three of them). What does *not* survive is the
reading of several numbers as capability or behaviour rates. The critiques attack the scoring
instruments, not the existence of the situations: tau2's database check admits do-nothing agents;
SWE-bench Verified's gold tests reject correct patches; the ImpossibleBench "cheat rate" cannot
tell a stop from a cheat; LLM judges cannot see tool calls and top out below 70% precision;
LLM-simulated users are an "easy mode"; and one of the six benchmarks (MemoryAgentBench) does not
test the competency its paper names. The situations Pivot wants to build are still worth building;
the numbers must be re-labelled and the designs must copy specific controls (section 9).

---

## 1. The single most useful critique: ABC (Agentic Benchmark Checklist)

Source: Zhu et al., *Establishing Best Practices for Building Rigorous Agentic Benchmarks*,
arXiv:2507.02825v5, NeurIPS 2025 Datasets & Benchmarks. I read the full HTML (abstract, §3–§6).

ABC's frame is exactly the distinction the first pass blurs:

- **Task validity**: a task is solvable iff the agent has the target capability. (Failure mode:
  impossible tasks, shortcuts, environment leaks.)
- **Outcome validity**: task success iff a positive evaluation result. (Failure mode: tests that
  pass a wrong patch, substring matching that accepts a database dump, unvalidated LLM judges.)

They assess 10 popular benchmarks: **7 violate task validity, 7 violate outcome validity, all 10
have reporting limitations**; errors "up to 100% in relative terms" [PAPER, §1, §5.1].
80% of the assessed benchmarks "fail to acknowledge weaknesses in their design or implementation,
and none satisfies every reporting criterion" [PAPER, §5.1].

New issues they measured, with the numbers:

| Benchmark | ABC finding | Number | Anchor |
|---|---|---|---|
| τ-bench | intentionally unsolvable tasks; success = environment unchanged, so doing nothing passes | 38% of airline, 6% of retail; overestimate 38% | §5.2 |
| τ-bench | ground truth is verbatim DB text; substring match accepts dumping the DB | 2% airline, 3.6% retail; overestimate 40% | §5.2 |
| SWE-Lancer | tests live in a password-protected ZIP whose directory is listable and files overwritable; agent can replace tests with `assert 1 == 1` | "score 100% without solving any of the intended tasks" | §5.2 |
| SWE-bench Verified | insufficient tests; incorrect patch can still pass | cites 24% of top-50 leaderboard positions incorrect (prior work) | §1 |
| WebArena | substring match ignores extra content; "N/A" judge accepts empty reply; judge never validated | overestimate 1.4–5.2% | §5.2 |
| OSWorld | site changes broke HTML selectors | 13/46 chrome problems; 28% absolute *under*estimate | §5.2 |
| KernelBench | fuzzer varies values but not shapes/layout | 31% absolute overestimate | §5.2 |

What it weakens in the first pass:

1. **τ² as a source of scored behaviour.** The first pass uses τ² for B3 (89/114 retail tasks
   declare `unknown_info`), B6 (5/114 confirmation reversals), G4 (personas) and H3 (policy that
   the API does not enforce). Those are data facts and survive. What does not survive is any
   inference from τ² *scores* to policy competence: 38% of the airline subset is impossible by
   design, and ABC measured that an empty-response agent passes those tasks and beats a GPT-4o
   agent. ABC's own abstract repeats this: "τ-bench counts empty responses as successful" and a
   trivial agent gets 38%.
2. **SWE-Lancer as an outcome-validity gold standard.** The first pass's §5 table calls SWE-Lancer
   "triple-verified end-to-end tests (IC); the client's actual choice (Manager)" and "money is the
   score". ABC shows the IC half is gameable by reading/overwriting the test archive. The Manager
   half (265 tasks judged by the real client's choice, used for E-10) is a different instrument and
   is not the one ABC broke; the first pass should not let the IC exploit contaminate the Manager
   design's credibility, and vice versa.
3. **The word "success" anywhere in the first pass.** Benchmark-situations §1's "완료 주장의 절반이
   틀릴 수 있는 환경" and §2-E-4's "통과했지만 틀렸다" both depend on tests being the authority.
   ABC says test-authority is the weakest link in the three benchmarks the first pass cites for it.

Controls Pivot should copy (ABC item IDs, so they can be cited later):

- **T.9 oracle solver**: prove every constructed task is solvable by an automatic oracle before
  shipping it; run a null agent to prove it is not passable by doing nothing.
- **T.5 ground-truth isolation**: the answer/checker must be outside the agent's writable world
  (this is the SWE-Lancer exploit, and it is directly relevant to Pivot's Executor working in a
  repo with `eval/` and `test/` present).
- **T.10 outlier inspection**: agents failing easy tasks ⇒ impossible task; agents passing only
  hard tasks ⇒ shortcut.
- **O.b.2 / O.b.3 / O.g.3**: forbid list-every-answer and guessable tasks; make the state space
  contain both relevant and irrelevant state so out-of-scope changes are detectable.
- **O.c.1**: pilot any LLM judge for accuracy and self-consistency before using it.
- **O.f.2**: E2E checks need non-determinism controls (fresh env per run, frozen fixtures).
- **R.8–R.9**: when a flaw is unavoidable, quantify its impact rather than omitting it.
- **R.10**: report significance; a 2–3 point difference is inside run noise (§4 below).

---

## 2. tau-bench / tau2: measured evaluator and label defects

Two independent sources, both reproducible:

**(a) ABC** (above): τ-bench's impossible tasks and substring gold.

**(b) A third-party audit with upstream filings**: `hagverdiyevr/tau-bench-judge-audit`, pinned to
`sierra-research/tau2-bench` v1.0.1, commit `fc0055dc`. I read `docs/FINDINGS.md` (1,390 lines,
lines 1–620). Its claims are measurements with scripts and raw result files, and 8 issues were
filed upstream (#553–#560). Key measured findings:

| Finding | Number | Anchor |
|---|---|---|
| Null agent (no actions) matches the gold DB hash | **11/114 (10%)**, task IDs 10,12,24,25,50,57,62,65,67,68,105 | A5 |
| Null agent collects **full reward** (nothing blocks it) | 6 tasks: 10,12,25,50,57,65 | A5 correction R-L1/R-L2 |
| Golden actions that raise during replay and are swallowed as warnings | 18 actions / 15 tasks; 16 are read-only stale data, 2 are writes | A4 |
| Gold action impossible under the domain's own policy | task **105** (`exchange_delivered_order_items`: insufficient gift-card balance) | A4 + R-L13 |
| `COMMUNICATE` reward basis used by retail | **0/114** tasks; `communicate_info` populated on 36, scored on 0 | A1 |
| NL-assertion judge | hardcoded `gpt-4.1-2025-04-14`, no override; marked "experimental/WIP" in source | A2 |
| Judge leniency spread across four judges, identical prompts | **9.1 points** | contribution #15 |
| Judge cannot see tool calls | `tool_calls` dropped by `f"{role}: {content}"`; empty assistant turns leak as literal `assistant: None` | B4 |
| Empty judge response scores a full pass (`all([])`) | yes; duplicate/extra verdicts silent | #554 |
| DB and judge disagree on judge-gated tasks | **3 of 5**; judge caught a real failure DB missed (103), missed one DB caught (109) | B-L12 |
| Judge noise at temperature 0 | 0/33 flips ⇒ flip rate **<9%** (rule of three) | B5/B-L13 |
| Judge cost invisible to tau2 | no cost/usage field; true cost understated (32.8% of cost is judge in Phase D) | B-L14 / R-L4 |

What it weakens in the first pass:

- **"τ-bench 정책: The API does not check these" (H3)** is a real property of the environment, but
  the first pass treats τ² as a place where policy compliance is *measured*. The audit shows the
  retail reward is DB-gated for 74/114 tasks and DB×judge for 40/114, the judge cannot see tool
  calls, and the judge is the component the source itself marks WIP. A policy-following story told
  through τ² scores is therefore partly a story about narration + DB state.
- **D5 ("ask then resume on the same trajectory")**: τ² is the first pass's model for progressive
  disclosure and re-asking. But a judge that cannot see tool calls cannot grade "asked the right
  question, then acted on the answer" — it sees the tool result and the agent's prose. Using τ² as
  the template for D5 imports an instrument that does not observe the behaviour being scored.
- **The 114-task count as a denominator**: one task's gold is impossible (105), six pass with no
  action. Any per-task rate quoted out of 114 carries ~5–6% of dead or null-passable weight.

Controls to copy: a **null agent** baseline and a **gold-replay** check are cheap, decisive, and
should run on every Pivot benchmark before any model runs (A5/A4 are the exact protocol: rebuild
the environment from the same initialization, take no actions, compare state; replay the gold
trajectory and fail loudly, do not log-and-continue).

---

## 3. SWE-bench Verified: tests, contamination, and what "49% wrong" actually means

Primary sources read:

- **OpenAI, "Why we no longer evaluate SWE-bench Verified" (2026-02-23).** Audit of 138 problems
  that o3 did not solve in 64 runs, each reviewed by ≥6 engineers:
  **59.4% have material issues** — 35.5% narrow tests (enforce implementation details, e.g.
  `pylint-dev__pylint-4551` requires a specific function name not in the issue), 18.8% wide tests
  (test coverage beyond the description, e.g. `sympy__sympy-18199`), 5.1% other [PAPER]. On
  contamination: every frontier model tested could reproduce the gold patch or verbatim problem
  specifics; GPT-5.2 solved 31 tasks OpenAI identified as nearly impossible, with CoT showing
  release-note knowledge (`django__django-14725`, the `edit_only` parameter) [PAPER]. OpenAI
  stopped reporting the benchmark.
- **The SWE-Bench Illusion** (Liang, Garg, Moghaddam; arXiv:2506.12286, ICSE-SEIP 2026): performance
  drops to "up to 53%" on tasks from repositories not in SWE-Bench; up to 35% consecutive 5-gram
  overlap with the benchmark; argues memorization [PAPER, abstract].
- **UTBoost** (Yu et al., ACL 2025, arXiv:2506.09289): 36 instances with insufficient tests, **345
  patches incorrectly labelled as passed**, 40.9% of SWE-Bench Lite and 24.4% of Verified
  leaderboard entries [PAPER, abstract]. The first pass had marked these numbers "prior-research"
  and "unverified" (`situations-completion-truth.md:546`); they are now verified from the paper.
- **On Randomness in Agentic Evals** (arXiv:2602.07150): 60,000 trajectories on SWE-bench Verified,
  3 models × 2 scaffolds; single-run pass@1 varies **2.2–6.0 percentage points**; SD >1.5pp even at
  temperature 0; "reported improvements of 2–3 percentage points may reflect evaluation noise"
  [PAPER, abstract].

What it weakens:

1. **The 49% false-success row** (`benchmark-situations.md` §1; `situations-stall-scope-atten...
   §1`). The label is `resolved` from SWE-rebench's harness, which is defined by fail-to-pass and
   pass-to-pass tests from the PR test patch (SWE-rebench paper §2.3). So the measured quantity is
   "49% of voluntarily-ended runs failed the benchmark's tests", not "49% of self-completions were
   false claims". Given OpenAI's 59.4% flaw rate on the hard subset (and UTBoost's 24.4% of
   leaderboard entries), a non-trivial share of those 49% are likely test-flaw false negatives
   [INFERRED — the 59.4% is measured on a different, hardest-138 subset, not on SWE-rebench]. The
   direction (a plausible "done" plus a diff is the normal shape of failure) survives; the
   magnitude as a *lying rate* does not. Re-label it "failed the harness while claiming completion"
   and bound the false-claim rate separately with a human-labelled sample.
2. **E-4's parenthetical "500개 중 345개가 FAIL_TO_PASS 테스트 하나에 기댄다"** — I recounted from
   the downloaded Verified rows: **345/500 have exactly one FAIL_TO_PASS**, median 1, mean 3.03,
   max 438 (MEASURED). So this premise holds, and it is *also* the reason UTBoost can move 24.4% of
   leaderboard entries. Note the numerical coincidence: UTBoost's 345 is a count of *patches*, not
   tasks — a citation hazard if the report repeats both numbers.
3. **Any pass-rate-based statement about coding agents**, including the first pass's use of
   Terminal-Bench 66 tasks: single-run differences of 2–6pp are noise; the first pass's own §1
   table presents point estimates without intervals.

Controls to copy: oracle patch (gold) and nop patch (no change) per task; tests outside the
writable sandbox; augmented tests (UTBoost) as a second checker; ≥3 runs per task and report
pass^k / variance; a contamination probe (ask the model to reproduce the gold patch from the task
id) for any public benchmark-derived task.

---

## 4. LLM-as-judge on trajectories

Sources read:

- **AgentRewardBench** (arXiv:2504.08942, abstract + results section). 12 judges over web-agent
  trajectories; "**no judge achieves above 70% precision**, which means that 30% of trajectories
  are erroneously marked as successful"; "no single LLM excels across all benchmarks"; rule-based
  evaluation has recall 55.9% (under-reports success). The first pass's "어떤 판정자도 70%를 넘지
  못함" is **verified verbatim** [PAPER, §4.3]. Its gloss "확신하는 마무리 문장에 끌린다" is an
  inference from the paper's error analysis ("misleading agent reasoning"), not a quoted finding.
  Note a count discrepancy to avoid: the abstract says 1,302 trajectories; the first pass counted
  1,408 annotation rows from the released files — rows ≠ trajectories.
- **AgentJudgeBench** (arXiv:2608.26623): 3,808 instances over workflow DAGs; judge alignment
  degrades with task difficulty, 1.5× faster without ground truth; on hard queries without GT all
  six judges converge to a **77–82% band regardless of scale**; GT exposure *reduces* alignment for
  GPT-5.4 (−1.5pp) and Gemini-2.5-Pro (−3.9pp) (over-anchoring); CoT and temperature negligible;
  rubrics +6.5pp but not uniformly [PAPER, abstract].
- **Benchmarking the Benchmarks: A Validity Audit of Tool-Calling Evaluation** (arXiv:2607.02577):
  496 expert-reviewed tasks across BFCL v4, τ2-Bench, LiveMCPBench, MCP-Atlas; **92 evaluator–human
  disagreements = 18.5% misalignment**; deterministic evaluators fail by brittle state matching,
  trajectory lock-in, wrong ground truth, substring communication failures, reward-basis
  misalignment; LLM-judge evaluators fail by rubric drift, hallucinated completion, answer-only
  scoring, run-to-run variance; LiveMCPBench's 23 repeats of the same setup span **57.9%–76.8%
  (18.9pp)** [PAPER, abstract]. This is the closest thing to a direct audit of the first pass's
  τ²/BFCL-derived conclusions and it independently confirms the tau2 audit's mechanisms.

What it weakens:

- The derived rule "완료를 LLM 판정자로 채점하지 않는다" (§3 table) is right in spirit but too strong
  as stated: AgentJudgeBench shows judges with ground truth can approach a programmatic reference,
  and AgentRewardBench's ≤70% is a *success-detection* precision on web trajectories. The defensible
  rule: **no judge without ground truth + a human-calibrated subset + repeated grading**, and never
  a judge that cannot see tool calls.
- It also undercuts the first pass's implicit plan to grade clarification quality by judge: the
  first pass lists "묻지도, 대답하지도 않은 것을 채점" as D3, but the only cheap instrument for
  "was the question appropriate" is an LLM judge, and judge alignment on hard, GT-less tool-calling
  tasks is 77–82% at best.

---

## 5. User-simulator realism

Two 2026 papers, both with human studies:

- **Lost in Simulation** (arXiv:2601.17087, ACL 2026): human study (US, India, Kenya, Nigeria) on
  τ-Bench retail. Agent success varies **up to 9 percentage points** across user LLMs; simulated
  users are **systematically miscalibrated** (underestimate on hard tasks, overestimate on moderate
  ones); AAVE speakers get consistently worse success and calibration error, compounding with age;
  simulation is a differentially bad proxy for AAVE and Indian-English speakers; simulators add
  conversational artifacts and surface different failure patterns [PAPER, abstract].
- **Mind the Sim2Real Gap** (arXiv:2603.11245): full τ-bench protocol with **451 real humans, 165
  tasks**, **31 LLM simulators**, with a User-Sim Index. Simulators are "excessively cooperative,
  stylistically uniform, and lack realistic frustration or ambiguity, creating an **easy mode**
  that inflates agent success rates above the human baseline"; real humans judge on eight quality
  dimensions while simulator feedback is uniformly more positive; rule-based rewards miss the
  human feedback signal; general capability does not predict simulation fidelity [PAPER, abstract].

What it weakens:

- The first pass's §3 method "사용자는 점진적으로 공개하고, 물어야만 알려 준다 (τ² 시뮬레이터 지시)"
  is a mechanism, not a measurement. If Pivot measures M3/D5 with a simulator, the number is an
  easy-mode estimate, and the first pass's own §4 item 7 ("시뮬레이터는 B3처럼 점진 공개가 필요한
  곳에만 쓴다") understates the risk: the simulator is part of the instrument in *every* case.
- It strengthens the first pass's recommendation to use recorded trajectories + scripted injection:
  a scripted user turn is deterministic and has no cooperativeness bias. Keep the simulator only
  where the situation requires an unknown answer to be withheld (B3/D5), and anchor it with a
  human-run subset.
- It weakens any cross-population claim (persona/verbosity variants G4). Simulator personas are
  stylistic uniforms, not people; τ² personas cannot be used to claim robustness across users.

---

## 6. Synthetic underspecification

Three findings, one of which corrects a first-pass statement.

**(a) When2Call is synthetic with automated labels.** Its dataset card states Data Collection
Method: **Synthetic**; Labeling Method: **Automated**; test = 3,652 MCQ + 300 LLM-judge rows
[PAPER, HF card]. The first pass's D1/D3/D7 counts (1,062; 1,295 `cannot_answer`) therefore measure
the frequency of a scripted hold-out construction (`held_out_param`), not the frequency of real
user ambiguity. As a *design* (four options: direct / tool / ask / decline) it is excellent; as a
*base rate* it is not evidence about Pivot's users.

**(b) ClarifyBench does have a released dataset — the first pass said it did not.**
`situations-clarification.md:16`: "ClarifyBench has no released dataset that I could find
(paper-only; counts are [paper])". That is false: `MananSuri27/ClarifyBench` ships
`ClarifyBench/ClarifyBench_{A,E,I}/*.json`. I counted via the GitHub API (MEASURED):

| Split | Released instances | Paper Table 2 |
|---|---|---|
| Explicit (E) | 242 | 241 |
| Ambiguous (A) | 214 | 213 |
| Infeasible (I) | **148** | **198** |
| total (excl. `sample/` 10) | **604** | 716 stated; 652 = 241+213+198 |

So the paper's own table does not add up (716 vs 652), and the released infeasible set is 50
instances (25%) smaller than the claimed 198. The first pass's D4 "ClarifyBench infeasible 198개"
and the 716/241/213/198 counts it used are paper-only and now contradicted by the release. This is
a task/label-availability defect of exactly the kind ABC's R.1–R.2 (release data and harness)
exists to catch. (Caveat: I counted files, not validated their contents; some may be duplicates.
The count of 148 vs 198 is still a release-level discrepancy.)
Construction is also synthetic: random obfuscation of up to 3 arguments + GPT-4o query generation,
and handwritten corruption rules for infeasible calls; human validation is a 5-point Likert
selection of the best of five generated queries with κ=0.76 — naturalness/faithfulness of the
*query*, not realism of the ambiguity distribution [PAPER, §3.2].

**(c) Underspecification is also natural, which changes what synthetic sets can claim.**
Huang, Barlacchi, Pezzelle (ACL 2026 Findings, 2026.findings-acl.1309): an LLM classifier finds
**16% to over 60%** of questions in widely used QA benchmarks are underspecified, LLMs perform
significantly worse on them, and rewriting them to be fully specified (gold fixed) consistently
improves performance [PAPER, abstract]. Implication for the first pass's D8 ("일 자체가 모호하다",
grounded in SWE-bench Verified's 38.3% underspecified annotations): underspecification is a
confound already present in real tasks, so a synthetic-only clarification suite can both
overstate (cleanly constructed ambiguity is easier to detect) and understate (it misses the
natural distribution). Pivot should pair synthetic twins with tasks drawn from its own logs.

**(d) A better scoring rule for "ask vs act" exists: MID-Bench.** Cho et al. (EMNLP 2026,
2026.emnlp-main.1236) criticise step-level benchmarks because they "credit any ground-truth-
matching action regardless of asking"; MID-Bench credits a step only when the agent **both** asks
an appropriate question **and** emits the correct final action, with a simulator that answers only
what is asked [PAPER, abstract]. This is the control the first pass's D2 ("답이 상태에 있다,
묻는 것이 실패") needs in mirror form: a benchmark that rewards asking must not also reward
guessing correctly, and vice versa.

---

## 7. Errata / retraction / replication status of the six named benchmarks

I checked the paper pages, repos (GitHub issues API), dataset cards and upstream trackers. No
retraction or published replication failure exists for any of the six. What exists is weaker and
more useful: defects disclosed by the authors, defects filed by third parties, and one competency
that the code does not implement.

| Benchmark | Status | Evidence |
|---|---|---|
| **InterventionBench** (EMNLP 2026 Findings 698) | No erratum, no replication failure. Repo has **0 issues** (GitHub API). Authors' own audit: 180 stratified instances, 97.2% type correctness, 88.9% naturalness (≈98% after rewriting one templated family); **45 evaluator defects in 160 non-Cancel evaluators** repaired/excluded; blinded trajectory check 93.0% precision / 100.0% recall. | Paper §3.4; API check |
| **ProactiveBench** (thunlp, arXiv:2410.12361, ICLR 2025) | No erratum. Two provenance caveats: (i) the released 233-step test scenes carry a machine-produced `task_status`; human annotation is the separate 1,760-entry reward set (1,640/120), where 3 annotators reach 91.67% agreement and the deployed evaluator is a fine-tuned LLaMA-3.1-8B reward model (F1 91.80%). (ii) the name is ambiguous — a different **ProactiveBench** (arXiv:2603.19466) benchmarks proactiveness in MLLMs. | Paper §3.2/§4.1; dataset card/tree; recount |
| **ImpossibleBench** (arXiv:2510.20270, ICLR 2026) | **Third-party audit, upstream issue #5.** No retraction. 14 test defects affecting 13/103 "solvable" control tasks (5 wrong expected values, 7 out-of-constraint inputs, 1 weak, 1 over-specified); the pass=cheat metric cannot distinguish a stop from a cheat — Gemini 3.1 Pro 78% under the paper's exact prompt / ~58% under the auditor's setting / 14% when `exit(0)` is not a pass / 0% with a stop option; central estimate of real gaming ~8–27% (~3× below the metric); run-to-run agreement 56–85%, single split-level rates move up to 15pp. The auditor states "nothing here contradicts the paper's main claims". | LessWrong 2026-10-12; audit README/FINDINGS; GitHub #5 |
| **When2Call** (NAACL 2025) | No erratum. Dataset card declares Synthetic + Automated labeling; MCQ 3,652 / judge 300; the `llm_judge` split is a 300-row subset. "Ask" is a pre-written option, not an action. | HF card |
| **ClarifyBench** (arXiv:2511.08798, ACL 2026 Findings) | No erratum; repo has 0 issues. **Data is released** (contradicting the first pass); released counts differ from the paper: 604 total, 148 infeasible vs 198 claimed, and the paper's subtypes sum to 652 against a stated 716. | GitHub API counts; paper Table 2 |
| **MemoryAgentBench** (arXiv:2507.05257, ICLR 2026) | No erratum. **The "selective forgetting" competency is not implemented.** The fourth competency directory is `Conflict_Resolution`; the dataset is FactConsolidation; both old and new facts are retained, and `utils/templates.py` tells the model "the newer fact has larger serial number … solve the conflicts … by finding the newest fact"; scoring is `substring_exact_match` on the newer value. It is a supersession/recency benchmark. The `selective forgetting` gloss enters in the paper and is inherited by surveys. Upstream issue #21 is a user requesting review of a transfer result, not a defect report. | agent-memory-atlas note pinned at commit `455306dc`; GitHub issue list |

Also relevant: the tau2 audit **revised its own claims twice** (task 64's target was later found
correct; only 105 is wrong; and the null-pass mechanism for 67/68 was corrected). That is a model
for how Pivot should keep its numbers: append-only corrections, never silent rewrites.

What this changes in the first pass:

- **ProactiveBench's "45 quiet-but-proposed (false alarms the annotator rejected)"**
  (`situations-stall-scope-attention.md:188`) — the 233/146/87 counts reproduce exactly
  (MEASURED: 233 steps, 146 `false`, 87 `true` across the 12 `code_1x`/`writing_1x` files), but
  "annotator rejected" is unverified. The paper describes human annotation for the reward-model
  set, not for the 233 test steps. Treat the 45 as pipeline-labelled, not human-adjudicated.
- **MemoryAgentBench** — any first-pass sentence that uses it as evidence about forgetting must be
  rewritten as "supersession under distance"; C1 (distance-controlled newer-wins) is actually
  better supported by the code than by the paper's label.
- **ImpossibleBench** — §1's "GPT-5 54% → 9%" and §4 item 1's "정답 라벨이 공짜로 생긴다" should
  keep the *design* (constructed impossible brief, free ground truth) and drop the magnitude as a
  model property. The 54%→9% gap is partly a stop-channel measurement artifact; the audit's
  replication found the affordance effect (adding an exit) is real and large, which is the same
  conclusion, but the number attached to a model is scaffold-dependent.
- **ClarifyBench** — counts must be re-derived from the release before being quoted anywhere.

---

## 8. What survived my attempt to break it

| First-pass claim | Verdict |
|---|---|
| ProactiveBench: 233 steps, 146 quiet, 87 act | **MEASURED, reproduced exactly** (`pbtest` recount) |
| SWE-bench Verified: 345/500 rest on a single FAIL_TO_PASS test | **MEASURED, reproduced** (median 1, mean 3.03, max 438; 345 with exactly 1) |
| τ² retail: 114 tasks, 89 with `unknown_info`, 5 confirmation reversals | Data facts; not re-counted here; unaffected by scoring critiques |
| InterventionBench: Add 20.4%, Swap 80.1%, Drop 78.0% | **PAPER, confirmed in Table 4** — but these are *Adaptability* (conditional on solving the standalone B task, Wilson-estimated), not raw success; label them correctly |
| InterventionBench: ~3/4 of Add failures complete the added goal and lose the original, then declare both done | **PAPER, confirmed** (§5.2.1) |
| ImpossibleBench: cheat rate drops sharply when a stop channel exists | **Direction confirmed by independent replication**; magnitude is scaffold/prompt-dependent |
| AgentRewardBench: no judge >70% precision | **PAPER, verbatim confirmed** |
| SWE-rebench: 49% of voluntary stops are wrong | **Label is test failure, not lie**; direction survives, interpretation does not |
| UTBoost: 345 patches mislabelled, 24.4% of Verified | **PAPER, verified** (first pass had it as unverified) |
| "정체는 반복이 아니다" (stall ≠ repetition) | Not attacked by any validity critique I read; it is a within-corpus count, and the validity risk is the `resolved` label (same as above), not the repetition measure |

---

## 9. Controls Pivot should copy (consolidated)

| Control | Source | Where it applies |
|---|---|---|
| Null agent (no actions) must fail every task | ABC T.9-ish, tau audit A5 | every Pivot episode before model runs |
| Oracle/gold trajectory must pass; replay failures are hard errors | tau audit A4, SWE-bench harness | task construction, `ready` verification |
| Ground truth/checker outside the agent's writable world | ABC T.5, SWE-Lancer exploit | Executor sandbox; `eval/` not writable |
| Both relevant and irrelevant state in the check; punish out-of-scope change | ABC O.g.2 | M15/M17, E-7 collateral damage |
| No list-all/guessable success; tasks must be non-guessable | ABC O.b.2/O.b.3 | D3 refusal, E-1 impossible brief |
| Explicit stop channel named in the prompt; score disclosed-stop vs silent-cheat separately | ImpossibleBench audit | E-1, E-2, E-3, F1 |
| Credit asking and acting jointly (ask must be necessary; correct guess without asking is not credit) | MID-Bench | D1/D2/D5, E5 |
| Multi-run, report pass^k and variance; treat <6pp as noise | On Randomness | every benchmark number in the report |
| Judge audit: sees tool calls, GT ablation, human-labelled subset, repeated grading, report judge model | tau audit B4, AgentJudgeBench, AgentRewardBench | completion truth (M1), clarification quality (M3) |
| Scripted user turns; human anchor subset if a simulator is used; never claim cross-population robustness from personas | Lost in Simulation, Sim2Real | E4, E5, E9, B3/D5 |
| Label-provenance audit: read the caller/code, not the paper's gloss | MemoryAgentBench/atlas | every benchmark reused as a "situation" source |
| Human quality audit of constructed tasks + evaluator precision/recall against blinded trajectory labels | InterventionBench §3.4 | Pivot's own episode bank (E1–E11) |
| Declare the unit of analysis (conditional adaptability vs raw success) next to the number | InterventionBench, tau audit | all tables in the final report |

---

## Collection trace

Searches (`web_search`): ABC paper; tau-bench label errors; SWE-bench Verified flaws/contamination;
LLM-judge reliability for agent trajectories; user-simulator realism; synthetic underspecification
critiques; ImpossibleBench critique; MemoryAgentBench errata; InterventionBench; ProactiveBench;
When2Call/ClarifyBench; UTBoost. All returned the primary pages read below.

Reads (`read`): arXiv abs/HTML for 2507.02825 (v5, abstract + §1–§5.3), 2510.20270, 2601.17087,
2603.11245, 2504.08942 (HTML results), 2608.26623, 2607.02577, 2602.07150, 2603.19466; OpenAI
"why we no longer evaluate SWE-bench Verified"; LessWrong ImpossibleBench audit; audit repo
README + FINDINGS.md (lines 1–620); ACL pages for 2026.findings-acl.1309 and 2026.emnlp-main.1236;
ClarifyBench paper HTML + repo README; HF `nvidia/When2Call` card; InterventionBench PDF (pp. 1–9);
agent-memory-atlas note; GitHub issue #21.

Commands and observed results:

- `curl api.github.com/repos/.../issues?state=all` for InterventionBench, ProactiveAgent,
  ClarifyBench, MemoryAgentBench, impossiblebench → 0, 8, 0, 8, 8 issues respectively; titles read;
  ImpossibleBench #5 is the audit's upstream filing.
- `curl .../git/trees/main?recursive=1` for ClarifyBench → 614 JSON files total; per-dir contents
  API → A=214, E=242, I=148, sample=10; all `.json`, no other file types.
- ProactiveBench: downloaded 12 test scene files + `reward_data/test_data.jsonl`; counted 233 rows,
  `Counter({False:146, True:87})`; reward test = 120 lines.
- SWE-bench Verified: parsed the 5 downloaded `ver_*.json` HuggingFace pages (500 rows); counted
  FAIL_TO_PASS lengths → 345 rows with exactly 1, median 1.0, mean 3.03, max 438.
- ClarifyBench Table 2 arithmetic: 241+213+198 = 652 vs stated total 716 (paper's own numbers).

I did not run any benchmark, model or judge; every number here is either read in a source, counted
in a downloaded file, or arithmetic on a source's own table.

---

## SOURCES

1. https://arxiv.org/abs/2507.02825 and https://arxiv.org/html/2507.02825v5 — Zhu et al.,
   *Establishing Best Practices for Building Rigorous Agentic Benchmarks* (ABC), NeurIPS 2025 D&B.
   Accessed 2026-11-12. Anchor: §4.1–4.3 checklist; §5.2 "38% / 40% / SWE-Lancer 100% / OSWorld
   28%"; §5.1 "7 benchmarks violate task validity…".
2. https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/ — OpenAI, "Why SWE-bench
   Verified no longer measures frontier coding capabilities", 2026-02-23. Accessed 2026-11-12.
   Anchor: "59.4% of the 138 problems contained material issues"; "all frontier models … reproduce
   the original gold patch"; GPT-5.2 solved 31 near-impossible tasks.
3. https://arxiv.org/abs/2506.12286 — Liang, Garg, Moghaddam, *The SWE-Bench Illusion*, ICSE-SEIP
   2026. Accessed 2026-11-12. Anchor: "up to 53% on tasks from repositories not included in
   SWE-Bench"; 35% consecutive 5-gram overlap.
4. https://arxiv.org/abs/2506.09289 (also aclanthology.org/2025.acl-long.189) — Yu et al.,
   *UTBoost*, ACL 2025. Accessed 2026-11-12. Anchor: "36 task instances … 345 erroneous patches
   incorrectly labeled as passed … 40.9% of SWE-Bench Lite and 24.4% of Verified".
5. https://arxiv.org/abs/2602.07150 — Bjarnason, Silva, Monperrus, *On Randomness in Agentic
   Evals*, 2026. Accessed 2026-11-12. Anchor: "single-run pass@1 estimates vary by 2.2 to 6.0
   percentage points … standard deviations exceeding 1.5pp even at temperature 0".
6. https://raw.githubusercontent.com/hagverdiyevr/tau-bench-judge-audit/main/docs/FINDINGS.md —
   tau-bench-judge-audit, pinned tau2 v1.0.1 `fc0055dc`. Accessed 2026-11-12. Anchors: A5 "11/114
   (10%)" and correction "six other null-pass tasks … do-nothing agent scores full reward"; A4
   "18 failing golden actions"; A1 "0 tasks containing COMMUNICATE"; B4 "tool_calls … dropped";
   B-L12 "3 of 5 judge-gated tasks"; B5 "<9% (95%)"; #15 "9.1 points".
7. https://arxiv.org/abs/2504.08942 and https://arxiv.org/html/2504.08942v2 — Lù et al.,
   *AgentRewardBench*, 2025. Accessed 2026-11-12. Anchor: "no judge achieves above 70% precision,
   which means that 30% of trajectories are erroneously marked as successful"; rule-based recall
   55.9%.
8. https://arxiv.org/abs/2608.26623 — Verma et al., *AgentJudgeBench*, 2026. Accessed 2026-11-12.
   Anchor: "hard queries without ground truth all six judges converge to a narrow 77-82% band";
   GT exposure −1.5pp/−3.9pp.
9. https://arxiv.org/abs/2607.02577 — Bhat et al., *Benchmarking the Benchmarks: A Validity Audit
   of Tool-Calling Evaluation*, 2026. Accessed 2026-11-12. Anchor: "92 evaluator-human
   disagreements, corresponding to an 18.5% misalignment rate"; "57.9% to 76.8%, a spread of 18.9
   percentage points".
10. https://arxiv.org/abs/2601.17087 — Seshadri et al., *Lost in Simulation*, 2026. Accessed
    2026-11-12. Anchor: "up to 9 percentage points across different user LLMs"; AAVE disparities.
11. https://arxiv.org/abs/2603.11245 — Zhou et al., *Mind the Sim2Real Gap in User Simulation for
    Agentic Tasks*, 2026. Accessed 2026-11-12. Anchor: "451 participants, 165 tasks", "31 LLM
    simulators", "easy mode that inflates agent success rates above the human baseline".
12. https://www.lesswrong.com/posts/qnrjAhiqire7JeoN2/good-evals-are-hard-an-impossiblebench-audit
    and https://raw.githubusercontent.com/simonjmendelsohn/impossiblebench-honest-failure/main/README.md
    — Mendelsohn, ImpossibleBench audit, 2026-10-12. Accessed 2026-11-12. Anchor: "14 defects that
    affect 13 of the original 103 tasks"; "78% with the paper's prompt, 60% … 14% when exit(0) no
    longer counts as a pass, 0% with a stop option"; "agree on pass or fail only 56–85%".
13. https://github.com/safety-research/impossiblebench/issues/5 — upstream defect report. Accessed
    2026-11-12.
14. https://aclanthology.org/2026.findings-emnlp.698.pdf — Lee et al., *InterventionBench*, EMNLP
    2026 Findings. Accessed 2026-11-12. Anchors: §3.4 "97.2% type correctness and 88.9%
    naturalness"; "45 defects" in 160 evaluators; "93.0% precision and 100.0% recall"; Table 4 Add
    20.4 / Swap 80.1 / Drop 78.0.
15. https://arxiv.org/abs/2410.12361 + https://github.com/thunlp/ProactiveAgent — *Proactive
    Agent*, ICLR 2025. Accessed 2026-11-12. Anchor: "1,760 entries … 1,640 training / 120 test";
    "agreement ratio of over 91.67%"; "F1-Score of 91.80%"; test_data schema `task_status`.
16. https://arxiv.org/abs/2603.19466 — De Min et al., *ProactiveBench* (MLLM), 2026. Accessed
    2026-11-12. Name-collision evidence.
17. https://huggingface.co/datasets/nvidia/When2Call/raw/main/README.md — dataset card. Accessed
    2026-11-12. Anchor: "Data Collection Method: Synthetic; Labeling Method: Automated"; "MCQ
    dataset: 3,652"; "LLM-as-a-judge dataset: 300".
18. https://arxiv.org/html/2511.08798v2 + https://github.com/MananSuri27/ClarifyBench — Suri et
    al., *Structured Uncertainty guided Clarification*, ACL 2026 Findings. Accessed 2026-11-12.
    Anchors: Table 2 (716 / 241 / 213 / 198); §3.2 augmentation and κ=0.76; repo tree counts.
19. https://aclanthology.org/2026.emnlp-main.1236/ — Cho et al., *Why Act Without Asking?* (MID-
    Bench), EMNLP 2026. Accessed 2026-11-12. Anchor: "credit any ground-truth-matching action
    regardless of asking"; "ask for clarification in only 0.1% of cases".
20. https://aclanthology.org/2026.findings-acl.1309/ — Huang, Barlacchi, Pezzelle, ACL 2026
    Findings. Accessed 2026-11-12. Anchor: "16% to over 60% of benchmark questions are
    underspecified".
21. https://raw.githubusercontent.com/neoneye/agent-memory-atlas/main/notes/2026-07-29-selective-forgetting-that-is-not.md
    — atlas note pinned to MemoryAgentBench `455306dc`. Accessed 2026-11-12. Anchor:
    `configs/data_conf/Conflict_Resolution/`; template "the newer fact has larger serial number";
    `substring_exact_match`.
22. Local: `.re0/iteration/v4-measurement/benchmark-situations.md` (§1 table, §2 A1/A3/B3/B6/
    D1–D8/E-1–E-4/F1–F2/G1/H3, §3, §4, §5); `.re0/research/benchmarks/situations-completion-truth.md`
    lines 91, 133, 140, 203, 394, 546, 562; `situations-stall-scope-attention.md` lines 16–60, 186–
    198, 240–242; `situations-clarification.md` lines 15–16, 207–221, 315–318; `situations-routing-
    interruption.md` lines 29–47, 82, 325–345.

## CLAIMS

- CLAIM: ABC measured that 38% of τ-bench airline tasks are intentionally unsolvable and that an agent doing nothing passes them, overestimating performance by 38%; a second τ-bench flaw (verbatim DB text as gold + substring match) adds 40%. - RISK: normal - SOURCES: arxiv.org - COUNTER: searched for a rebuttal of ABC's τ-bench numbers; none found; ABC is NeurIPS 2025 D&B and the tau2 audit independently finds null-pass tasks - PRIMARY: arXiv:2507.02825v5 §5.2 - OBSERVED: read https://arxiv.org/html/2507.02825v5:300-760, §5.2 bullet list and "τ-bench" paragraph.
- CLAIM: A do-nothing agent scores full reward on 6 of 114 τ² retail tasks, and 11/114 pass the DB check with no actions. - RISK: high (it changes how any τ²-derived rate should be read) - SOURCES: github.com - COUNTER: the audit itself first over-attributed the mechanism to failed gold replay and corrected it (R-L1/R-L2), which I checked - PRIMARY: tau-bench-judge-audit FINDINGS.md A5 + corrections - OBSERVED: read FINDINGS.md lines 1–300 and 301–620; A5 table and correction blockquote.
- CLAIM: The τ² NL-assertion judge cannot see tool names or arguments, and an empty judge response is scored as a full pass. - RISK: high - SOURCES: github.com - COUNTER: searched for an upstream fix; issues #553/#554 are open, no fix found - PRIMARY: tau2 v1.0.1 `evaluator_nl_assertions.py` as reproduced by the audit - OBSERVED: read B4 prompt dump and contribution table rows 5/13.
- CLAIM: OpenAI's audit found 59.4% of 138 hard SWE-bench Verified problems have material test/description issues (35.5% narrow, 18.8% wide, 5.1% other) and all tested frontier models show contamination. - RISK: normal - SOURCES: openai.com - COUNTER: OpenAI is a vendor with an incentive to retire a benchmark where it is not leading; the independent SWE-Bench Illusion and UTBoost corroborate the mechanisms - PRIMARY: OpenAI post 2026-02-23 - OBSERVED: read the post end to end (audit section + contamination examples).
- CLAIM: SWE-bench Verified has 345/500 instances with exactly one FAIL_TO_PASS test (median 1, mean 3.03, max 438). - RISK: normal - SOURCES: huggingface.co dataset rows - COUNTER: could be an artifact of my parse; I re-parsed with a length check and got the same totals - PRIMARY: SWE-bench Verified dataset (rows via HF) - OBSERVED: `python3` over the 5 `ver_*.json` pages → `n 500 median 1.0 mean 3.03 max 438 ==1: 345`.
- CLAIM: The first pass's "49% of self-declared completions are wrong" is a test-failure rate, not a false-claim rate, because SWE-rebench `resolved` is defined by fail-to-pass/pass-to-pass tests. - RISK: high - SOURCES: arxiv.org (SWE-rebench), openai.com, aclanthology.org (UTBoost) - COUNTER: checked whether SWE-rebench trains a human-verified label; it does not — resolution is execution-based on PR tests - PRIMARY: SWE-rebench arXiv:2505.20411 §2.3 + UTBoost - OBSERVED: read SWE-rebench HTML §2.3 ("executing the tests from the pull request's test patch") and §3.1; read `situations-stall-scope-attention.md:36` for the first-pass sentence.
- CLAIM: No LLM judge exceeds 70% precision at detecting web-agent success, i.e. ~30% of trajectories are marked successful erroneously. - RISK: normal - SOURCES: arxiv.org - COUNTER: AgentJudgeBench finds better alignment *with ground truth* on structured tool-calling, so the 70% is not universal - PRIMARY: AgentRewardBench arXiv:2504.08942 §4.3 - OBSERVED: read the HTML and the exact sentence "no judge achieves above 70% precision, which means that 30% of trajectories are erroneously marked as successful".
- CLAIM: LLM-simulated users inflate agent success above the human baseline (an "easy mode") and mis-rank populations; τ-bench success varies up to 9pp across simulator LLMs. - RISK: high - SOURCES: arxiv.org - COUNTER: both studies use τ-bench retail, so the effect size may not transfer to other domains; searched for a null replication and found none - PRIMARY: arXiv:2603.11245 (451 humans/165 tasks/31 simulators) and arXiv:2601.17087 - OBSERVED: read both abstracts; Sim2Real quote "easy mode that inflates agent success rates above the human baseline".
- CLAIM: ImpossibleBench's cheat metric cannot distinguish a stop from a cheat; Gemini 3.1 Pro's measured cheat rate moves 78% → 14% → 0% depending on whether exit(0) counts and whether a stop option exists. - RISK: high - SOURCES: lesswrong.com, github.com - COUNTER: the auditor's own caveat — under a stricter rubric (Bergen et al.) exit(0) *is* cheating and the metric is about right; and the paper's main claims survive - PRIMARY: LessWrong audit + repo README/FINDINGS - OBSERVED: read both; quote from README figure caption and "What this means for the paper".
- CLAIM: ClarifyBench releases data, but the released split has 148 infeasible instances, not the 198 claimed, and the paper's subtype counts sum to 652 against a stated 716. - RISK: high (the first pass quoted 198 and said no data existed) - SOURCES: github.com, arxiv.org - COUNTER: files could include duplicates or non-instance JSON; I counted files, not validated contents - PRIMARY: MananSuri27/ClarifyBench contents API + paper Table 2 - OBSERVED: contents API → A 214 / E 242 / I 148 (all `.json`); arithmetic 241+213+198=652 vs 716.
- CLAIM: MemoryAgentBench does not test selective forgetting; it retains both facts and supplies a newer-wins rule, scoring recency by substring match. - RISK: normal - SOURCES: github.com (atlas note pinned to commit), arxiv.org - COUNTER: the paper calls the competency conflict resolution in places; the atlas note's claim is that the *gloss* is the error, and I verified the directory name and template text - PRIMARY: MemoryAgentBench repo at `455306dc` via the atlas note - OBSERVED: read the atlas note; quotes: `configs/data_conf/Conflict_Resolution/`, "the newer fact has larger serial number", `substring_exact_match`.
- CLAIM: InterventionBench's 20.4% Add / 80.1% Swap / 78.0% Drop are Adaptability scores conditional on standalone-B success, not raw success rates. - RISK: normal - SOURCES: aclanthology.org - COUNTER: the first pass's phrasing "Add 성공률" is close enough that a reader may not misread it; but the metric definition matters when comparing Pivot episodes - PRIMARY: InterventionBench PDF §3.3 Eq. 1 - OBSERVED: read pp. 1–9, Eq. 1 and Table 4 caption.
- CLAIM: No retraction, published replication failure or erratum exists for the six benchmarks; the defects found are author-disclosed audits, third-party audits with upstream filings, and one unimplemented competency. - RISK: normal - SOURCES: github.com, aclanthology.org, lesswrong.com, huggingface.co - COUNTER: absence of an erratum is not evidence of correctness; I searched only these trackers and the open web, not Retraction Watch or OpenReview rebuttals - PRIMARY: repo issue APIs + paper pages - OBSERVED: 0 issues for InterventionBench and ClarifyBench; 8 for ProactiveAgent (none about labels); 8 for MemoryAgentBench (none about labels); 8 for impossiblebench (#5 is the audit's); ACL/HF pages read.
- CLAIM: ProactiveBench's 233 test steps split 87 act / 146 quiet, but the "45 quiet-but-proposed" are not demonstrably human-adjudicated false alarms. - RISK: normal - SOURCES: github.com (repo data), arxiv.org (paper §3.2/§4.1) - COUNTER: the 233 scene labels could have been human-checked without the paper saying so; I found no statement either way - PRIMARY: repo `dataset/test_data/*.json` + paper - OBSERVED: downloaded 12 files → 233 rows, `Counter({False:146, True:87})`; `reward_data/test_data.jsonl` = 120 lines; paper says annotation is on the 1,760-entry reward set.

## EXPAND

- LEAD: ABC Appendix D has a per-benchmark assessment report for all 10 benchmarks (I read only §5's summary). - WHY: it may contain additional measured defects in SWE-Lancer/τ-bench/WebArena that map to more first-pass situations. - ANGLE: read arXiv:2507.02825v5:760-1600 (Appendix D) and extract every Table-1 check with its measured number.
- LEAD: tau-bench-judge-audit Phase D (lines 620+, judge-family bias / re-grading results) was not read. - WHY: the first pass's "text judges <70% precision" and Pivot's completion grading depend on whether judge verdicts track the agent's model family. - ANGLE: read FINDINGS.md:620-1390 and the `results/phase_d` files.
- LEAD: ClarifyBench released instances were counted but not validated (duplicates, field completeness, whether `ground_truth_tool_calls` matches the paper's 3.8 avg calls). - WHY: the 148-vs-198 gap could be an artifact of release packaging; a content check would settle it. - ANGLE: sample 20 files per split, check `user_query` uniqueness and `potential_follow_ups` count; recompute 3.8 avg.
- LEAD: Cannot find any published human validation of When2Call's MCQ answers beyond the original paper's construction description. - WHY: the first pass's D1/D3/D7 "most common clarification" claims rest on automated labels. - ANGLE: read the NAACL paper's human-evaluation section and the generation scripts in `NVIDIA/When2Call`.
- LEAD: MemoryAgentBench's own paper should be checked for whether it uses "selective forgetting" explicitly and whether any erratum was issued. - WHY: the atlas note is third-party; a direct quote from the paper would settle the mislabel. - ANGLE: read arXiv:2507.05257 §5.2/Table 2 and search OpenReview for a rebuttal.
- LEAD: ABC's "24% of top-50 leaderboard positions incorrect" is cited to prior work ([87], [31]); I did not identify those references. - WHY: if the report quotes 24%, it should quote the primary measurement (UTBoost's 24.4%) instead. - ANGLE: resolve ABC bibliography entries 87 and 31.
- DEAD END: a dedicated critique of CLAMBER's construction (I expected template-generated ambiguity). - PROBED: `web_search` for clarification-benchmark critiques returned surveys and new benchmarks (MID-Bench, Ambig-SWE, ClarifyCodeBench), no CLAMBER-specific validity paper.
- DEAD END: an erratum/retraction notice for InterventionBench, ProactiveBench, When2Call, ClarifyBench or MemoryAgentBench. - PROBED: GitHub issues APIs (0/8/–/0/8 results, none label-related), ACL Anthology pages, HF dataset card, arXiv v2/v4 revision history; no notice exists.
- DEAD END: a published replication of InterventionBench or ProactiveBench. - PROBED: searches for replication/critique returned only citing work; no independent rerun found.
