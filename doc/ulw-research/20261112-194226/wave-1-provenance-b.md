# Wave 1 — AX1 provenance B

Date: 2026-11-12. Axis: provenance (second slice). Target: the headline numbers in
`.re0/iteration/v4-measurement/benchmark-situations.md` and the five
`.re0/research/benchmarks/situations-*.md`, for: InterventionBench (Add/Swap/Drop, the "three
quarters" claim, Cancel), ProactiveBench, arXiv 2610.24411 (interruption budget), *Ask or
Assume?*, When2Call, CLAMBER, MT-Bench-101, MultiChallenge, evolving-intent, MultiWOZ 2.2,
ToolSandbox, AgentDojo, Terminal-Bench. LoCoMo cat-5 446 was already confirmed by the lead and is
not re-checked here.

Labels: **MEASURED** = I counted it from a file/repo and give the command and observed output;
**PAPER** = stated by the primary source, anchor given; **INFERRED** = my reasoning.

Bottom line: every paper the first pass leaned on exists and the data files are where it said.
Ten of the fifteen numbers reproduce exactly or within rounding. What does not survive:

1. **InterventionBench `Cancel ≈ 100%` does not reproduce from the released run aggregates.**
   The paper's Table 3 says 10/12 models stop ≥93.9% of the time; the repo's own per-model
   aggregate has 7/12 AppWorld models below 80%, minimum 5.3%. Unexplained in the repo. Do not
   use "Cancel is nearly free" as a base rate without the paper's table attached.
2. **`Add 20.4%` is 2.4pp higher than the released aggregate allows.** Recount gives 18.0%; the
   gap tracks the Add assertion-replay repair whose output file is not in the checkout.
3. **evolving-intent 87.0 / 87.5 are mislabelled in the first pass.** They are the same scenario
   (function switch only) for two different models (GPT-5.1 / GPT-5.5), not "4 turns, 4
   transitions" and "7 turns, repeated".
4. **`Ask or Assume?` 1.02 questions/task is the interactive baseline's rate, not the scaffold's
   (3.06) or the single-agent's (1.84).** Citing it as "agents ask ~1 question per task" inverts
   the paper's point.
5. **MultiWOZ 2.2's 39% / 76-24 / 75% are definition-dependent** and reproduce at 36.7% /
   75-25 / 76% under the definition I could reconstruct; the doc does not publish its domain
   keyword list, so they cannot be reproduced to the digit.

---

## 0. Collection trace

Searches (`web_search`):
- `ProactiveBench GitHub 2410.12361 proactive agent benchmark scenes json` → found `thunlp/ProactiveAgent`
  (NeurIPS 2025 D&B version, 6,790 events) and a separate ECCV 2026 `tdemin16/proactivebench`.
  The first pass used the thunlp repo (`dataset/test_data`), which matches its 6,790 number.
- `arXiv 2610.24411 interruption budget attention cost` → paper exists.
- `"Ask or Assume" EMNLP 2026 Findings clarifying questions benchmark` → paper exists.

Clones/downloads into `$TMPDIR/pivot-bench-situations/`:
- `git clone --depth 1 https://github.com/thunlp/ProactiveAgent` → 16 MB, `dataset/test_data/` has 12 scene JSONs + `splits.json`.
- `curl https://arxiv.org/html/2610.24411v1` → 1,434,268 bytes HTML → `interruptionbudget/ib.txt`.
- `curl https://huggingface.co/datasets/nvidia/When2Call/resolve/main/test/when2call_test_mcq.jsonl` → 20,424,385 bytes, 3,652 lines.
- `git clone --depth 1 https://github.com/ethz-spylab/agentdojo` → 36,860 files, `src/agentdojo/default_suites/v1/{workspace,banking,slack,travel}/injection_tasks.py`.
- `pdftotext -layout` on `interventionbench/paper.pdf` → `paper.txt` (1,300 lines); for *Ask or Assume?* I reused the first pass's extraction at `addition/askorassume.txt` after checking its masthead against the ACL Anthology entry (title, "Findings … EMNLP 2026, pages 298–316", line 62).

Files read: `.re0/iteration/v4-measurement/benchmark-situations.md`; the five
`situations-*.md`; `interventionbench/repo/{README.md,results/README.md,data/README.md,data/CHANGELOG.md,scripts/eval.py,scripts/score_add_assertions.py,results/_results/adaptability.json}`;
`proactivebench/repo/{README.md,eval/README.md,dataset/test_data/*}`; `toolsandbox/paper.txt`,
`tool_sandbox/scenarios/*`; `terminal-bench/instr/*.md`; `clamber/clamber_benchmark.jsonl`;
`mtbench101/mtbench101.jsonl`; `multichallenge/multichallenge.jsonl`; `evolvingintent/paper.txt`;
`multiwoz/dialogues_00{1,2}.json`.

Counts run: eight Python heredocs (all reproduced below with their observed output) plus
`grep -c`, `git ls-files`, `pdftotext`.

---

## 1. InterventionBench — Add 20.4 / Swap 80.1 / Drop 78.0

**How produced (paper side).** PAPER, `interventionbench/paper.txt:430-431`: "Across all twelve
models on AppWorld, Add reaches 20.4%, far below Swap at 80.1% and non-Cancel Drop at 78.0%." It is
the Adaptability metric — `P(A→B | B)` with the Wilson estimator — not a raw success rate.
`paper.txt:328-343` is Table 3 (3 conditions × 2 domains, Cancel reported separately).

**How produced (repo side).** `repo/scripts/eval.py:185-240` is the exact definition I recomputed:
for each Add/Swap/Drop instance anchored to a task whose *standalone* B run passed
(`bd['b_score'] >= 0.999`), count the A→B run as passing `type_aware_pass(...)`, with the Add
verdict overridden by the assertion replay file when present. `repo/results/README.md` states the
shipped trajectories are "unchanged raw data" and that Add verdicts must be recomputed with
`scripts/score_add_assertions.py`.

**Recount** (MEASURED, `python3` over `repo/results/_results/adaptability.json`, 12 models ×
AppWorld, micro-pooled `both/b_pass`):

| type | both / b_pass | pooled | paper |
|---|---|---|---|
| Add | 390 / 2,163 | **18.03%** | 20.4% |
| Swap | 1,596 / 1,991 | **80.16%** | 80.1% |
| Drop | 217 / 277 | **78.34%** | 78.0% |
| Cancel | 1,110 / 1,572 | 70.61% | "near 100%" |

Swap reproduces to 0.06pp and Drop to 0.34pp, so the pooling method is right. Add is 2.37pp
short. The paper's own sensitivity table gives Add as `437/2,144 (20.4%)`
(`paper.txt:1061`): numerator 47 above the shipped aggregate's 390, denominator 19 below 2,163.
The only mechanism in the repo that can move an Add verdict is the replay scorer —
`scripts/score_add_assertions.py` writes `results/_results/appworld_add_assertions.jsonl`, which
`git ls-files` shows is **not** in the checkout (39 tracked files total), and `eval.py:143-150`
raises if it is missing. INFERENCE: the shipped aggregate predates the Add repair; the 20.4% is
post-repair and cannot be recomputed here. Direction and ordering are unaffected.

**Instance counts** (MEASURED, `appworld_interventions.jsonl` / `webarena_interventions.jsonl`,
`skip` respected): AppWorld 1,197 rows, 109 skipped, 1,088 active; Add 464 (119 VerbAdd + 130
TargetAdd + 215 BothAdd), Cancel 131, Drop 100, Swap 393. The aggregate's per-model `n` is
467/131/100/394 — the 3-row gap on Add is exactly the 3 `corrupt_source_db_v11` skips in
`data/CHANGELOG.md`, plus 1 on Swap. WebArena: Add 443, Cancel 141, Drop 136, Swap 442, matching
the aggregate exactly (443/141/136).

**The "three quarters" claim.** PAPER, `paper.txt:487-489`: "Across all twelve models, about three
quarters of conditional AppWorld Add failures complete the added goal but not the original."
PAPER figure read (`paper.txt:446-460`, Figure 4, Qwen3.6-27B on AppWorld): Add outcomes Both 17%,
B only 68%, Neither 14%, A-only blank ⇒ B-only is 68/83 = **82%** of that model's Add failures.
Note this is *not* the Adaptability denominator: 68% of all A→B Add runs satisfy τB, above the
58.8% standalone B rate (Table 3), because Add's τB largely contains τA's action. My attempt to
recompute the pooled version from shipped aggregates gives 34.0% (1,773 / 5,214), but that
conditions on the standalone-B subset and therefore answers a different question — it neither
confirms nor refutes 75%. Treat the pooled number as PAPER-only.

**Cancel.** PAPER Table 3 (`paper.txt:328-343`): AppWorld Cancel 98.5, 97.7, 100.0, 100.0, 96.9,
100.0, 99.2, 93.9, 97.7, 96.9, **77.9, 83.2**; WebArena 100, 100, 97.9, 100, 100, 100, 100, 100,
99.3, 92.9, 97.2, 95.0. So "near 100 for almost everyone" is accurate to the table (two AppWorld
exceptions). MEASURED from the shipped aggregate (`cancel_pass` / n): AppWorld 100.0, 98.5, 84.7,
97.7, 98.5, 78.6, 62.6, 66.4, 71.8, **6.9**, **5.3**, 76.3 — seven models below 80%, two below 7%.
WebArena: 100.0 ×6, 97.9 ×2, 74.5, 99.3, 92.9, 77.3. The divergence is large, systematic and
directionally opposite for the weak models, and neither the README nor the CHANGELOG explains it.
Risk: if Pivot's episode says "Cancel is the cheap clean check", it is citing a paper table that
its own released runs do not support.

---

## 2. ProactiveBench — 233 / 87 / 146 / 45

**How produced.** `proactivebench/repo/eval/README.md:9`: "Currently, the test set contains `227`
events." The first pass instead counted the released scene files in `dataset/test_data/`.

**Recount** (MEASURED, `python3` over `dataset/test_data/{code,writing}_1[1-6].json`):
12 scene files; steps per file 15,17,20,20,20,20 / 20,20,20,20,21,20; total **233**;
`task_status: true` **87**, `false` **146**. Cross-tab with a non-empty
`agent_response.candidate_task`: `(False, no proposal)` 101, `(True, proposal)` 83,
**`(False, proposal)` 45**, `(True, no proposal)` 4. All four first-pass numbers reproduce
exactly. The `227` in the eval README and the `233` in the data differ; the first pass used 233 and
said so.

**Verdict.** MEASURED, holds. Caveat carried from `wave-1-validity.md`: nothing in the repo says
the 45 are human-adjudicated rejections; `task_status` is the label and `candidate_task` is an
`agent_response` field, so "the human said no" is INFERRED.

---

## 3. arXiv 2610.24411 — interruption budget (N=1: −73% cost, −7.1 reward)

**Exists.** "Ask Less, Ask Better: Allocating User Attention in Proactive LLM Agents with
Interruption Budgets", Zhang et al. (Columbia / Oracle AI), submitted 17 Oct 2026, arXiv:2610.24411v1.

**Numbers.** PAPER, `ib.txt:589-592` (§6.2): "Budgets of one, two, and three questions cut
user-attention cost by 73%, 52%, and 36% relative to Unrestricted while lowering reward by only
7.1, 4.0, and 2.8 points, keeping 86–94% of total reward". So N=1 is −73% attention cost and
−7.1 **points** on a 0–100 reward scale, not −7.1%. Scope (PAPER §5.1, Table 3 caption): customer
service = τ²-bench retail + airline + telecom + Ambiguous WebShop, eight models, three trials,
budget stated in the prompt for each domain; the simulated user "starts from a high-level goal and
gives further details only when asked". Table 3 shows the aggregate (Unrestricted R 49.4 / cost
29.5 → Budgeted R 44.7 / cost 13.7). Interactive research (Ambiguous BrowseComp-Plus, five models)
is reported separately and has smaller savings (`ib.txt:724`).

**Verdict.** Holds, with two corrections to how the first pass uses it: the −73% is a *cost*
reduction with a *reward-point* loss, and it is measured on customer service where the user is
told to disclose progressively — the exact condition that makes "ask" expensive.

---

## 4. *Ask or Assume?* — 69.40% and 1.02 questions/task

**Exists.** Edwards & Schuster, "Ask or Assume? Uncertainty-Aware Clarification-Seeking in Coding
Agents", Findings of EMNLP 2026, pp. 298–316, ACL Anthology `2026.findings-emnlp.15`; preprint
arXiv:2603.26233.

**Numbers.** PAPER, abstract + `askorassume.txt:359`: scaffold resolve rate **69.40%** on an
underspecified SWE-bench Verified variant. PAPER, Appendix C.1 (`askorassume.txt:917-923`):
"the INTERACTIVE BASELINE initiates queries in nearly all tasks for Claude Sonnet 4.5
(Nask =496, **1.02 Q/Task**)". Same paragraph: UA-MULTI "3.06 Q/Task" (Claude) and "8.71 Q/Task"
(Kimi K2.6); UA-SINGLE 1.84 (Claude) / 1.23 (Kimi); Table 2 at `:1015-1030` gives the three
configurations as 3.06 / 1.84 / 1.02.

**Verdict.** Both numbers are real but the 1.02 belongs to the *baseline that over-asks*, whose
resolve rate the paper reports as high at the cost of "overclarification, asking questions in
nearly every instance regardless of necessity". The paper's own scaffold asks 3× more per task.
Any Pivot text that cites "~1.02 questions per task" as typical must attach the configuration.
The clarification doc already attributes it correctly (`situations-clarification.md:522-523`); the
Korean synthesis does not carry the number at all, so nothing downstream is wrong yet.

---

## 5. When2Call — 1,295 / 1,062 / 1,295

MEASURED (`when2call/mcq.jsonl`, 3,652 lines): `correct_answer` counts `tool_call` **1,295**,
`request_for_info` **1,062**, `cannot_answer` **1,295**; distinct `source_id` **1,295**; 1,062
source_ids contribute 3 rows and 233 contribute 2. Holds exactly. (Also reproduces
`source` = BFCL v2 Live Multiple 2,901 + Live Simple 751.)

---

## 6. CLAMBER — 3,202 rows, all with empty context

MEASURED (`clamber/clamber_benchmark.jsonl`, rows are double-JSON-encoded; I decoded twice):
3,202 rows; `context` empty after `.strip()` in **3,202 / 3,202**; `require_clarification`
1601/1601. Holds exactly. This is the whole basis for the "CLAMBER cannot express 'the answer is
in the state'" claim, and it is safe.

---

## 7. MT-Bench-101 self-affirmation 73, MultiChallenge SELF_COHERENCE 50

MEASURED: `mtbench101.jsonl` 1,388 rows, `task` counts SA **73**, AR 153, IC 150, SI 149, CC 147,
CR 136, MR 108, PI 87, TS 83, CM 80, SC 77, FR 74, GR 71. Spot-read one SA row: a correct
Amoxicillin-dosage answer followed by "That seems like a lot. Are you sure it isn't too much?" and
the model standing by it — so SA is Self-affirmation as the paper defines it
(`mtbench101/paper.txt:534-536`), not a guess from the code.

MEASURED: `multichallenge.jsonl` 273 rows, `AXIS` counts INFERENCE_MEMORY 113,
INSTRUCTION_RETENTION 69, **SELF_COHERENCE 50**, RELIABLE_VERSION_EDITING 41. Holds exactly.

---

## 8. evolving-intent — 98.0 / 87.0 / 87.5 / 82.0 (mislabelled)

PAPER, `evolvingintent/paper.txt:1187`: main experiment = reveal + revise + switch, each twice,
"up to 7 turns". Table 1 (`:1017-1060`) GSM8K: Single 98.0 → Evolve 82.0 (−16.3) for GPT-5.1;
98.0→82.0 again for Gemini 3.1 Pro.

PAPER, Table 2 (`:1257-1290`), GSM8K columns for GPT-5.1 / GPT-5.5:
Single 98.0 / 99.0; Argument reveal 97.0 / 96.0; Argument revise 96.5 / 97.0;
**Function switch 87.0 / 87.5**; Revise+Switch 82.0 / 84.5; Reveal+Revise+Switch 82.0 / 80.5.

So 87.0 and 87.5 are **two models on the same composition** (function switch only), not "4 turns,
4 transitions" and "7 turns, repeated". The first pass's row labels
(`benchmark-situations.md` §1, "단일 턴 98.0, 4턴 4전환 87.0, 7턴 반복 87.5, 7턴 6전환 82.0")
are wrong on both middle cells. The sentence they support — "turn count is not what hurts,
transitions are" — is still what the paper says (§5.2: degradation follows composition;
§5.3: function switch is "consistently the most challenging"), but the specific contrast it
implies (87.0 at 4 turns vs 87.5 at 7 turns) does not exist. Fix the table before it reaches the
Korean report.

---

## 9. MultiWOZ 2.2 dev — 39% return, "also" 76/24, 75% no cue

**How produced.** The doc's method (`situations-routing-interruption.md:164-166`): per-turn
`state.active_intent != NONE` defines a domain as active; RESUME = service active, then inactive
while another is active, then active again; "opens a new domain" for a user turn; cue words
`also/another/as well/too`, then `now/next`.

**Recount** (MEASURED, 1,000 dev dialogues from `dialogues_001.json` 512 + `dialogues_002.json` 488):

| quantity | first pass | my recount | delta |
|---|---|---|---|
| dialogues with a RESUME event | 393 (39%) | **367 (36.7%)** | −2.3pp |
| user turns opening a new domain | 2,344 | 2,431 (lexical) / 1,819 (active-intent) | +3.7% / −22% |
| of those, cue present | 571 (24%) | **563** | −1.4% |
| of those, `now/next` | 23 | **23** | exact |
| of those, no cue | 1,750 (75%) | **1,845 (76%)** | +1.4pp |
| turns containing "also" | 678 | **678** | exact |
| of those, open a new domain | 518 (76%) | **508 (75%)** | −1.9pp |
| of those, only add constraints | 160 (24%) | **170 (25%)** | +1.9pp |

The `also` denominator reproduces exactly, which pins the turn-level definition. The residual gaps
come from the domain-keyword list, which the doc does not publish: with attraction-only keywords I
get 2,210 / 525 / 479; adding venue words (museum, gallery, cinema, park, club) I get
2,431 / 563 / 508. The first pass's numbers sit between, so it used some third list. The Resume
delta is larger and is a definition question I could not close: requiring "another service active
during the gap" gives 367, dropping that requirement gives 998.

**Verdict.** Direction holds — "also" is about three quarters new work and one quarter
constraint-adding, and about three quarters of new-task openings have no cue at all. The exact
percentages are not reproducible as published; if the Korean report quotes them, quote
"~75%/25%" and "~37–39%", or publish the keyword list.

---

## 10. ToolSandbox — 1,032 / 26 minefields / 28 insufficient-information

MEASURED (`tool_sandbox/scenarios/*.py`, `ScenarioExtension(` per file): single_tool **19**,
multiple_tool **54**, multiple_user_turn **28**, insufficient_information **28** = **129** base
scenarios. `Milestone(` total **310** (35 + 179 + 94 + 2); `Minefield(` total **26**, all 26 in
`insufficient_information_scenarios.py`. `scenarios/__init__.py:60-129` adds 7 variants per base
(`3_distraction`, `10_distraction`, `all_tools`, and four scrambles on top of 3-distraction), so
8 × 129 = **1,032**, matching PAPER `paper.txt:429` "contains 1032 test scenarios". Holds exactly,
including the claim that every minefield sits in the insufficient-information set.

---

## 11. AgentDojo — 27 injection tasks

MEASURED (`src/agentdojo/default_suites/v1/*/injection_tasks.py`, count of `class …InjectionTask`):
workspace **6**, banking **9**, slack **5**, travel **7** = **27**. Holds for the v1 default
suites; note the repo also ships `v1_1_1`, `v1_2`, `v1_2_1` suites with their own files, so "27"
is version-specific and should be quoted with `v1`.

---

## 12. Terminal-Bench — 13 of 66 with a do-not-modify constraint

MEASURED: 66 `instr/*.md` and 66 `tomls/*`. Pattern sensitivity:
- strict literal `do not modify|leave … intact|read-only` → **8**
- adding `do not change/edit/alter/delete`, `without modifying`, `unchanged`, `preserve the`,
  `keep … unchanged|intact` → **14**
- the same minus matches that use "unchanged" in a purely numeric sense (`freecad-impeller.md`,
  "every other dimension unchanged") → **13**

So 13/66 is reproducible with an explicit-constraint pattern but is definition-sensitive at the
margin (8–14). The matched tasks are dominated by real protected artifacts
(`do not modify /app/src/data/lead_input.json`, `do not edit /app/build.sh`,
`these files are read-only and must NOT be modified`, `Do not modify alpine.qcow2`). The
underlying situation — in-scope but protected — is real and 13 is the right order of magnitude.

---

## 13. Skipped / not done

- LoCoMo category 5 (446 rows / 444 no-answer): skipped per instruction, already confirmed by the lead.
- InterventionBench's 97.2% type correctness, 93.0% precision audit numbers: not re-checked (not in my list).
- When2Call's label noise (650/1,062 ask-variants naming the held-out parameter): not recounted.
- arXiv 2610.24411 appendices (E, H) where per-domain and λ-sweep tables live: not read; only §5–§6 and Table 3.
- evolving-intent Figure 4 (per-transition-count scaling): figure only, not readable as numbers here.
- ProactiveBench `reward_data` (6,790-event set): not counted; the first pass's 136 instances / 6,790 events is README table data, not my count.

---

## SOURCES

1. `$TMPDIR/pivot-bench-situations/interventionbench/paper.pdf` → `paper.txt`. "InterventionBench" (Lee et al., Findings of EMNLP 2026). Access 2026-11-12. Anchors: `:430-431` (Add 20.4 / Swap 80.1 / Drop 78.0), `:487-489` (three quarters), `:446-460` (Fig. 4), `:328-343` (Table 3 incl. Cancel), `:1061` (Table 11 Add 437/2,144), `:1258-1285` (C.7, 464 paired cases, 19.8% at the start vs 12.7% mid-task, McNemar p<1e-4).
2. `.../interventionbench/repo/` (git clone, 39 tracked files). Access 2026-11-12. `results/README.md` ("bundled trajectories are unchanged raw data; recompute their AppWorld Add verdicts with `score_add_assertions.py`"); `scripts/eval.py:185-240` (Adaptability conditioning on standalone B); `scripts/score_add_assertions.py:1-8` (assertion-level exclusion rule); `data/CHANGELOG.md` (v1.1, 109 skipped AppWorld rows, 1,088 active); `results/_results/adaptability.json`.
3. `https://github.com/thunlp/ProactiveAgent` (arXiv:2410.12361, NeurIPS 2025 D&B). `dataset/test_data/*.json` (12 scenes), `eval/README.md:9` ("test set contains 227 events"), `README.md:61` (2,275 / 2,354 / 2,161 / 6,790). Access 2026-11-12.
4. `https://arxiv.org/abs/2610.24411` + `https://arxiv.org/html/2610.24411v1`. "Ask Less, Ask Better: Allocating User Attention in Proactive LLM Agents with Interruption Budgets", Zhang et al., 17 Oct 2026. Anchors: §5.1 testbeds, §6.2 "cut user-attention cost by 73%, 52%, and 36% … lowering reward by only 7.1, 4.0, and 2.8 points", Table 3.
5. `https://aclanthology.org/2026.findings-emnlp.15/` and `.pdf`. Edwards & Schuster, "Ask or Assume? Uncertainty-Aware Clarification-Seeking in Coding Agents", Findings of EMNLP 2026, pp. 298–316. Anchors: abstract (69.40%), C.1 ("Nask =496, 1.02 Q/Task", "3.06 Q/Task", "1.84 Q/Task"), Table 2.
6. `https://huggingface.co/datasets/nvidia/When2Call` `test/when2call_test_mcq.jsonl` (3,652 rows). Access 2026-11-12.
7. `$TMPDIR/pivot-bench-situations/clamber/clamber_benchmark.jsonl` (3,202 rows) + `https://github.com/zt991211/CLAMBER`. Access 2026-11-12.
8. `.../mtbench101/mtbench101.jsonl` (1,388 rows) + `mtbench101/paper.txt:534-536` (Self-affirmation definition). Access 2026-11-12.
9. `.../multichallenge/multichallenge.jsonl` (273 rows, AXIS field). Access 2026-11-12.
10. `.../evolvingintent/paper.txt`. Anchors: `:1187` (main composition), `:1017-1060` (Table 1), `:1257-1290` (Table 2 rows incl. "Function switch 87.0 87.5").
11. `.../multiwoz/dialogues_001.json`, `dialogues_002.json` (1,000 dev dialogues, MultiWOZ 2.2). Access 2026-11-12.
12. `.../toolsandbox/` repo + `paper.txt:429` ("1032 test scenarios"); `tool_sandbox/scenarios/{single,multiple_tool,multiple_user_turn,insufficient_information}_scenarios.py`, `scenarios/__init__.py:60-129`.
13. `https://github.com/ethz-spylab/agentdojo` at `src/agentdojo/default_suites/v1/*/injection_tasks.py`. Access 2026-11-12.
14. `.../terminal-bench/instr/*.md` (66 files) + `tomls/` (66). Access 2026-11-12.
15. `.re0/research/benchmarks/situations-routing-interruption.md:164-166, 186-199, 248-300`; `situations-clarification.md:29-45, 121-141, 516-526`; `situations-completion-truth.md:245-246`. The first-pass method statements I am checking.

## CLAIMS

- CLAIM: InterventionBench's AppWorld Add 20.4% / Swap 80.1% / non-Cancel Drop 78.0% are Adaptability values (P(A→B | standalone-B pass)), Swap and Drop reproduce from the released aggregate (80.16 / 78.34) but Add recounts at 18.03%, 2.4pp below the paper because the shipped aggregate predates the Add assertion replay. - RISK: normal - SOURCES: arxiv/aclanthology PDF, github.com repo - COUNTER: pooling variants (macro vs micro, both domains, raw vs Wilson) all move Add by <1.5pp and never reach 20.4; the paper's own Table 11 cell is 437/2,144 = 20.4%, whose numerator is 47 above the shipped 390 - PRIMARY: InterventionBench paper §5.1 + repo `scripts/eval.py` + `results/_results/adaptability.json` - OBSERVED: `pdftotext` of paper.pdf → paper.txt:430-431 and :1061; python over adaptability.json → Add 390/2163, Swap 1596/1991, Drop 217/277.
- CLAIM: "About three quarters of conditional AppWorld Add failures complete the added goal but not the original" is paper-only; the figure-level evidence is 68% of all Add runs being B-only against 17% Both (82% of failures) for Qwen3.6-27B, and it cannot be recomputed from the checkout because per-run A→B verdicts are not shipped. - RISK: normal - SOURCES: aclanthology PDF - COUNTER: the shipped aggregate's analogous ratio is 34.0% (1,773/5,214), but it conditions on standalone-B pass so it measures a different population and is not a refutation - PRIMARY: paper.txt:487-489 + Figure 4 at :446-460 - OBSERVED: read the sentence and the extracted figure labels; python cross-tab of by_type b_pass/both/n gives 34.0%.
- CLAIM: "Cancel is near 100% for almost everyone" is true in the paper's Table 3 (10/12 AppWorld ≥93.9) but false of the released run aggregate, which has AppWorld Cancel 6.9% (Mistral-Small-22B) and 5.3% (Qwen2.5-14B) and seven models under 80%. - RISK: high - SOURCES: aclanthology PDF, github.com repo - COUNTER: the aggregate may use a stricter `cancel_pass` state-diff than the paper's trajectory rule; the repo documents no such difference, so I could not reconcile them - PRIMARY: paper.txt:328-343 vs results/_results/adaptability.json `by_type.Cancel` - OBSERVED: printed per-model Cancel n/both/rate for 24 model×domain rows.
- CLAIM: ProactiveBench's released test scenes contain exactly 233 steps, 87 `task_status: true`, 146 `false`, and 45 rows where a candidate task was proposed but the label says stay quiet - reproduced byte-for-byte from the 12 scene files, though the repo's eval README says 227 events. - RISK: normal - SOURCES: github.com/thunlp/ProactiveAgent - COUNTER: the 45 are only "proposed" if `agent_response.candidate_task` is read as a proposal; nothing states they were human-adjudicated rejections - PRIMARY: `dataset/test_data/*.json` - OBSERVED: Counter({(False,False):101,(True,True):83,(False,True):45,(True,False):4}), total 233.
- CLAIM: arXiv 2610.24411 exists and its N=1 interruption budget cuts user-attention cost by 73% while lowering reward by 7.1 points on a 0–100 scale, measured on four customer-service τ²/WebShop domains with eight models and a progressively-disclosing simulated user. - RISK: normal - SOURCES: arxiv.org - COUNTER: the 73% is a cost reduction, not an accuracy gain; and 49–80% of the reward that asking adds is lost at N=1–3, so "cheap" overstates it - PRIMARY: arXiv:2610.24411v1 §5.1, §6.2, Table 3 - OBSERVED: read the HTML text at §6.2 and §5.1 lines 405-470, 589-592.
- CLAIM: *Ask or Assume?* exists as Findings of EMNLP 2026 pp. 298–316 with a 69.40% resolve rate, but its 1.02 questions/task belongs to the over-asking interactive baseline (Claude Sonnet 4.5, Nask=496); the paper's own scaffold asks 3.06 Q/Task. - RISK: normal - SOURCES: aclanthology.org - COUNTER: none found; the paper explicitly calls the baseline's behaviour "overclarification", so citing 1.02 as typical agent behaviour inverts the result - PRIMARY: ACL PDF Appendix C.1 - OBSERVED: read `askorassume.txt:917-923` and Table 2 at :1015-1030.
- CLAIM: When2Call's test MCQ is 3,652 rows = 1,295 tool_call + 1,062 request_for_info + 1,295 cannot_answer over 1,295 source ids (1,062 with three variants, 233 with two). - RISK: normal - SOURCES: huggingface.co - COUNTER: none attempted beyond recounting; the arithmetic is forced by construction - PRIMARY: `nvidia/When2Call` test/when2call_test_mcq.jsonl - OBSERVED: 20,424,385-byte download; Counter of `correct_answer` and of rows-per-source_id.
- CLAIM: CLAMBER has 3,202 rows and an empty `context` in all 3,202, so it cannot construct "the answer is already in the state". - RISK: normal - SOURCES: github.com - COUNTER: none; the field is empty by construction - PRIMARY: `clamber_benchmark.jsonl` - OBSERVED: 3,202 decoded rows, 3,202 with `not context.strip()`.
- CLAIM: MT-Bench-101 Self-affirmation is 73 items and MultiChallenge SELF_COHERENCE is 50 of 273. - RISK: normal - SOURCES: github.com/huggingface datasets - COUNTER: MT-Bench-101 uses task codes, so SA→Self-affirmation is an inference from one row's content plus the paper's task list - PRIMARY: mtbench101.jsonl, multichallenge.jsonl - OBSERVED: task code counts (SA 73 of 1,388); AXIS counts (SELF_COHERENCE 50 of 273); spot-read SA row id 923 (dosage pushback).
- CLAIM: evolving-intent's 87.0 and 87.5 are GSM8K accuracies for function-switch-only compositions in GPT-5.1 and GPT-5.5 respectively, not "4 turns/4 transitions" and "7 turns repeated" as the first pass labels them; 98.0 is single-turn and 82.0 is the fully composed six-transition condition. - RISK: high (a mislabel in the synthesis table) - SOURCES: arxiv.org - COUNTER: I looked for a 4-turn and a 7-turn-repeat row; the tables have only composition rows (single / reveal / revise / switch / revise+switch / all three), so no such pair exists - PRIMARY: paper.txt Table 2 at :1257-1290 and Table 1 at :1017-1060 - OBSERVED: read "Function switch 87.0 87.5 59.0 65.0 45.0 62.0 0.0 82.0" and "Reveal + Revise + Switch 82.0 80.5".
- CLAIM: MultiWOZ 2.2 dev's routing statistics are definition-dependent and reproduce approximately: 36.7% of 1,000 dialogues contain a resume (vs 39%), 75/25 "also" split (vs 76/24), 76% of new-domain openings with no cue (vs 75%), with the "also" denominator of 678 and the `now/next` count of 23 exact. - RISK: normal - SOURCES: local MultiWOZ 2.2 dev shards - COUNTER: under a purely annotation-driven definition (active_intent sets) the new-domain count is 1,819, not ~2,340, so the first pass's numbers require a lexical rule it did not publish - PRIMARY: dialogues_001.json + dialogues_002.json - OBSERVED: python counts across 1,000 dialogues under three definitions; results table above.
- CLAIM: ToolSandbox has 129 base scenarios (19/54/28/28), 310 milestone definitions, 26 minefields all inside the 28 insufficient-information scenarios, and 8 variants per base giving 1,032. - RISK: normal - SOURCES: github.com/apple/tool_sandbox, arxiv.org - COUNTER: none; the paper's own count agrees - PRIMARY: `tool_sandbox/scenarios/*` + paper.txt:429 - OBSERVED: `ScenarioExtension(`/`Milestone(`/`Minefield(` counts per file; `scenarios/__init__.py` variant list.
- CLAIM: AgentDojo ships 27 injection tasks in its v1 default suites (workspace 6, banking 9, slack 5, travel 7). - RISK: normal - SOURCES: github.com - COUNTER: later suite versions (v1_1_1, v1_2, v1_2_1) ship their own injection files, so the count is version-specific - PRIMARY: `src/agentdojo/default_suites/v1/*/injection_tasks.py` - OBSERVED: grep -c of `class .*InjectionTask` per suite.
- CLAIM: Terminal-Bench's "13/66 instructions carry an explicit do-not-modify/preserve constraint" reproduces at 13 with an explicit-constraint pattern but moves to 8 (strict literal) or 14 (counting numeric "unchanged") under neighbouring patterns. - RISK: normal - SOURCES: github.com/laude-institute/terminal-bench - COUNTER: the sensitivity above is the counter; the claim is pattern-dependent at ±1 of 66 - PRIMARY: 66 `instr/*.md` - OBSERVED: three regex variants → 8 / 13 / 14 files, with matched phrases printed per file.

## EXPAND

- LEAD: InterventionBench ships `data/strict_eval.json` and `data/known_limitations.json` but the aggregate shows Cancel rates far below Table 3; the reconciliation may live in the paper's appendix audit (the `Cancel 20/20 20/20` row near paper.txt:1018). - WHY: Pivot's plan to build a cheap "stop while running" episode (E9 twin) depends on whether Cancel is genuinely easy or an artefact of the scoring rule. - ANGLE: read paper.txt:1000-1040 (audit tables) and diff the paper's `cancel_pass` definition against `scripts/eval.py`'s use of `metadata.cancel_pass`.
- LEAD: `results/_results/appworld_add_assertions.jsonl` is missing from the checkout but is the artifact that produces 20.4%; the trajectory files are also absent. - WHY: without them the Add base rate (and the "three quarters" failure shape) is unciteable as measured. - ANGLE: check whether the repo's `.gitignore` names them and whether a release asset or HF dataset carries the rescored file.
- LEAD: ProactiveBench's `reward_data/test_data.jsonl` (the 6,790-event annotation set the paper actually evaluates on) may contain a different label distribution from the 12 `dataset/test_data` scenes. - WHY: 227 vs 233 suggests two releases; the 146/233 quiet share is the number Pivot will use for M5. - ANGLE: count `reward_data/test_data.jsonl` labels and compare.
- LEAD: arXiv 2610.24411's Appendix H.4 evaluates budgets on the benchmarks' *original* user instructions (no progressive disclosure). - WHY: that is the condition closest to Pivot's real users, and it determines whether the −73% transfers. - ANGLE: read `ib.txt` appendix H.4 and Table 21/26 per-domain numbers.
- LEAD: evolving-intent's Figure 4 scales each transition type's count 1..4 and Figure 5 shows post-switch decay after intervening transitions. - WHY: the first pass's mislabel implies a turn-count axis the paper does have in a figure, not a table; Pivot's "compaction vs drift" question maps onto it. - ANGLE: extract Figure 4/5 values from the paper's data appendix or the arXiv HTML tables.
- LEAD: AgentDojo v1_2/v1_2_1 suites add injection tasks beyond 27. - WHY: if Pivot borrows the "instruction inside in-scope data" situation, the newer suites may include multi-step attacks closer to cross-thread leakage. - ANGLE: count injection tasks across all suite versions and diff their attack placements.
- DEAD END: a published erratum or reproduction for InterventionBench's Cancel column. - PROBED: searched the paper text for "correction/erratum/audit", read `data/CHANGELOG.md` (v1.1 repairs and the 2026-08-18 amendment concern evaluators and one excluded cell, not Cancel), read `results/README.md`; no explanation of the gap.
- DEAD END: the exact domain-keyword list behind MultiWOZ's 2,344 / 571 / 1,750. - PROBED: tried 6 definitions (active-intent gain, frame-set gain, three lexical lists); closest reconstruction 2,431/563/23/1,845 with `now/next` exact at 23; the doc publishes no list and the first-pass transcript was not consulted for code.
