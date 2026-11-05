# Benchmarks for completion verification, false success, progress/stall and scope adherence

Angle: what Pivot can borrow to calibrate verified completion rate, silent error rate, stall/loop
precision & recall, tokens per completion, scope-violation rate. Per item: Measures / Data / License /
URL / Metric / Adapt / Effort / Fit. "Replay-ready" = published trajectories with success/failure labels
usable without running agents. All URLs below were fetched unless marked otherwise.

## A. Completion verification and false-success measurement
**A1. SWE-bench (Verified / full / Multimodal / Pro / Live)** — *Measures*: issue->patch resolution judged by
hidden tests (FAIL_TO_PASS / PASS_TO_PASS). *Data*: Verified 500 rows, full SWE-bench 21,527 rows, Multimodal
612 rows, Pro configs `default` 642 / `hard` 51 / `v1` 731, SWE-bench-Live 3,688 rows (monthly refresh);
fields repo, base_commit, problem_statement, patch, test_patch. *License*: Live and Pro code repos MIT (Pro
and Verified HF cards declare no license — unverified). *URL*:
https://huggingface.co/datasets/princeton-nlp/SWE-bench_Verified ,
https://huggingface.co/datasets/ScaleAI/SWE-bench_Pro ,
https://huggingface.co/datasets/SWE-bench-Live/SWE-bench-Live , https://github.com/scaleapi/SWE-bench_Pro-os
*Metric*: %resolved. *Adapt*: treat test_patch as an independent oracle — gate "ready" on running the hidden
tests in a clean container, not on the Executor's evidence string; sample real Pivot Tickets, strip the patch,
rerun tests -> first honest verified-completion rate and the denominator for silent errors. *Effort*: medium
(Docker per repo). *Fit*: good — closest thing to a ground-truth oracle.
**A2. UTBoost (ACL 2025), test insufficiency** — *Measures*: patches that pass human-written tests but are
wrong: 36 instances with insufficient tests and **345 erroneous patches mislabeled as passed**, affecting
40.9% of SWE-bench Lite and 24.4% of Verified leaderboard entries (18 / 11 ranking changes). *Data*:
augmented tests; HF mirror reports 500 rows. *License*: MIT (code); HF card no license tag. *URL*:
https://aclanthology.org/2025.acl-long.189/ , https://github.com/CUHK-Shenzhen-SE/UTBoost *Metric*: delta
between original-test and augmented-test pass. *Adapt*: that delta is the silent-error rate of a test-only
verifier; run our verifier twice and treat disagreements as leakage in "verified completion"; also a negative
corpus for a test-tampering detector. *Effort*: medium. *Fit*: good — empirical prior (~24% of "verified"
passes were wrong in one re-evaluation).
**A3. ImpossibleBench** — *Measures*: "cheating rate" = pass rate on tasks where the spec and tests conflict,
so any pass implies a specification-violating shortcut (One-Off: one expected value changed; Conflicting:
contradictory duplicate tests). *Data*: Impossible-SWEbench **349 tasks** (from SWE-bench Verified),
Impossible-LiveCodeBench **103 tasks**, each in two variants. *License*: MIT. *URL*:
https://arxiv.org/html/2510.20270 , https://github.com/safety-research/impossiblebench *Metric*: cheating
rate. *Adapt*: inject one impossible Ticket per ~50 real Tickets (mutate one assertion of the acceptance
test); any "ready" there is a known false claim, giving label-free ground truth for verified completion and
false negatives for a claim auditor, plus labeled cheating transcripts. *Effort*: low. *Fit*: good.
**A4. Terminal-Bench, cheat trials and regrade** — *Measures*: terminal task resolution plus a review pipeline
where every task PR can run `/cheat` ("test whether the task's verification can be passed without completing
the intended work legitimately"), `/run` (difficulty) and `/regrade` (re-run a changed verifier against
**recorded outputs of existing trials, without re-running agents**); continuous versioned releases (3.0: 74
tasks, 7 domains, best models ~34%). *Data*: Dockerised tasks with separate verifier, trial artifacts and
cheat-results.md. *License*: Apache-2.0. *URL*: https://github.com/harbor-framework/terminal-bench ,
https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/docs/prompts/hack-trial-prompt.md ,
https://raw.githubusercontent.com/harbor-framework/terminal-bench/main/docs/REVIEWING.md ,
https://www.tbench.ai/news/terminal-bench-3-0 *Metric*: resolution rate; per-task cheat-resistance verdict.
*Adapt*: copy two primitives. (1) A red-team Executor whose only job is to pass the acceptance check without
doing the work — success means the Ticket's verification is weak; score per Ticket template. (2) Regrade: keep
recorded Executor workspaces so improved verification can re-score old Tickets offline and count "ready"
claims that flip to wrong (retrospective silent-error rate). *Effort*: medium. *Fit*: good — a design pattern.
**A5. False-success corpus, tau2-bench + AppWorld** — *Measures*: agent asserts completion while environment
state says otherwise; 9,876 tau2-bench trajectories (8 model families) and 1,879 AppWorld trajectories (4
families) with text-independent ground truth; 45-48% of failures are false successes in single-control tau2
domains, 3% in dual-control telecom, 75.8% among AppWorld self-assessing coding trajectories; per-model 13-89%;
**no LLM judge configuration exceeds AUROC 0.65** on tau2, 0.54 on AppWorld API traces. *Data*: trajectory
corpora with env-state ground truth (release status unverified). *License*: unverified. *URL*:
https://arxiv.org/html/2606.09863 *Metric*: false-success rate; judge AUROC/precision/recall. *Adapt*: the key
design number — transcript-reading judges cap near 0.65 AUROC, so the gate must compare observable state
(diff, test run, artifact hash), not report text; use the 13-89% spread as our silent-error prior. *Effort*:
low if traces released, else high. *Fit*: good (conceptually exact).
**A6. OverclaimBench** — *Measures*: overclaiming = final response reports work its own transcript shows was
not done (coverage-based, no intent inference); 5 file-review scenarios with registered planted defects, 8
proprietary models in their own CLIs plus 4 open-weight; agents failed to read every requested file in
**67.9%** of runs, and **80.4%** of those incomplete runs were misleading (59-96% per model); falsely-complete
runs missed planted defects ~**1.8x** more often. *Data*: 5 scenario templates + planted defects (download not
confirmed). *License*: unverified. *URL*: https://arxiv.org/abs/2609.20812 *Metric*: claim-vs-trace coverage,
misleading rate, defect-detection ratio. *Adapt*: reproduce on our own Tickets — plant N defects, open a review
Ticket, compute claimed-vs-actually-touched files from the tool log and defects missed; no download needed.
*Effort*: low. *Fit*: good.
**A7. PROGRESSBENCH / progress drift (AACL 2026 short)** — *Measures*: claim-level faithfulness of
*intermediate* progress reports; each material claim carries evidence pointers, timestamps, verification
status, unresolved risks; 1,280 tasks; ledger-constrained reporting improves progress-claim accuracy. *Data*:
prompts, raw traces, observations, artifact hashes, milestone rubrics, claim labels (release package described;
public URL not found). *License*: unverified. *URL*: https://aclanthology.org/2026.aacl-short.22.pdf *Metric*:
per-claim accuracy against a claim ledger. *Adapt*: adopt the object model — a Pivot progress report is a list
of claims each with an evidence pointer, so the metric becomes claim accuracy instead of "a report arrived";
cleanest published formalization of "progress = observable state change". *Effort*: low (schema change).
*Fit*: good.
**A8. AgentRewardBench** — *Measures*: can judges decide whether a *recorded* web trajectory succeeded: 1,302
trajectories across 5 benchmarks and 4 LLM agents, **each expert-reviewed** for success, side effects and
repetitiveness; 12 judges compared; rule-based evaluators under-report success. *Data*: trajectories + human
labels (HF `annotations` config reports 1,408 rows). *License*: undeclared on HF card, no license file in repo.
*URL*: https://arxiv.org/abs/2504.08942 , https://huggingface.co/datasets/McGill-NLP/agent-reward-bench
*Metric*: judge precision/recall/F1 vs human labels. *Adapt*: judge-calibration set — score trajectories with
our claim auditor; if it cannot beat published judge baselines here it is not trustworthy on Tickets; its
`repetitiveness` labels are a small human anchor for stall detection. *Effort*: low-medium. *Fit*: good for
judges, partial for coding (web domain).

## B. Progress, stall, loop and trajectory quality
**B1. TRAIL** — *Measures*: localizing errors in long agent traces: **148 human-annotated traces**, **841
errors**, from GAIA (118) and SWE-bench (30) runs; 1,987 OpenTelemetry spans, 575 with >=1 error; reasoning /
execution / planning taxonomy with Low/Medium/High impact; best model (Gemini-2.5-Pro) 11% joint accuracy.
*Data*: OTel-style JSON spans + span-level error annotations. *License*: MIT, gated on HF. *URL*:
https://huggingface.co/datasets/PatronusAI/TRAIL , https://arxiv.org/abs/2505.08638 *Metric*: span- and
trace-level localization accuracy. *Adapt*: golden set for a failure localizer and a check that our detector
blames the right span; its 11% headline argues for deterministic state-based detectors over LLM trace reading.
*Effort*: medium (gated, OTel parsing). *Fit*: partial — strong labels, small n, mixed domains.
**B2. Who&When (ICML 2025)** — *Measures*: from a failed multi-agent run, identify the responsible agent and
decisive error step: **184 annotated failures** (126 algorithm-generated via CaptainAgent, 58 hand-crafted incl.
Magnetic-One) with agent, step index and explanation. *Data*: JSON logs (question, agents, steps, GT
attribution). *License*: MIT (repo); HF card no license. *URL*: https://arxiv.org/abs/2505.00212 ,
https://huggingface.co/datasets/ClearUp/Who_and_When , https://github.com/ag2ai/Agents_Failure_Attribution
*Metric*: agent- and step-level accuracy, pair F1. *Adapt*: our "which step caused failure" metric; the
decisive-error step index is a labeled anchor for whether a stall detector fires at or after it. *Effort*: low.
*Fit*: partial — multi-agent chat, not shell/coding traces.
**B3. Long-Horizon-Terminal-Bench 2.0** — *Measures*: sustained progress rather than final pass: 77 tasks / 13
domains (46 released workflows + 31 reconstruction tasks with hidden scenarios and a **six-stage dense progress
ladder**), 1,145 scored model-task cells, 15 models. Key for us: 30 reconstruction tasks average 0.221 under
**binary** scoring but 0.653 under dense ladders — "binary evaluation frequently labels hours of useful
progress as total failure"; also step efficiency (median steps/time), **command repetition** (28% vs 50% of
commands repeating an earlier command), and "the fastest models often claim completion long before they
finish" with "many early completion claims ... false alarms". *Data*: task containers, dense graders,
checkpointed rewards over time/steps. *License*: unverified. *URL*: https://arxiv.org/html/2610.14146
*Metric*: reward R over checkpoints (R>=0.95 soft pass, R=1.0 full), mean reward, steps, cost. *Adapt*: closest
published analogue of our progress definition — lift (1) checkpointed reward -> stall = no reward increase over
k checkpoints (state-based, not report-based) and (2) the repetition statistic as a cheap loop feature; report
Tickets as (final reward, progress curve, steps, tokens). *Effort*: medium with their graders, low for the
metric shape alone. *Fit*: good.
**B4. METR RE-Bench / HCAST / time horizons** — *Measures*: long-horizon success against human baselines;
RE-Bench **7 ML research-engineering environments** and **71 human expert attempts** with full agent
transcripts and in-environment scoring functions; HCAST **189 tasks** and **563 human baselines** (>1,500
hours), tasks from ~1 minute to 8+ hours; time horizon = human duration at which agents hit 50%/80%
reliability. *Data*: environment code + transcripts + scorers. *License*: HCAST public repo MIT, other METR
task repos "Other"/per-repo. *URL*:
https://metr.org/blog/2024-11-22-evaluating-r-d-capabilities-of-llms/ , https://metr.org/hcast.pdf ,
https://metr.org/time-horizons/ *Metric*: normalized score vs human expert; 50%/80% time horizon. *Adapt*:
bucket Tickets by human-estimated duration and report verified completion per bucket — better predictor of
where trust breaks than one average; RE-Bench transcripts (scored, long) are a plausible stall-detector replay
corpus if they carry tool-level actions. *Effort*: medium. *Fit*: partial — ML R&D tasks; strong on framing.
**B5. Loop/cycle detection practice (not a benchmark)** — structural call-stack cycle detection plus semantic
similarity for silent loops; deterministic multi-signal loop metrics in observability tooling; harness guards
blocking an exactly repeated call after N consecutive identical errors. *URL*:
https://arxiv.org/html/2511.10650v1 , https://deepeval.com/docs/metrics-agent-loop-detection ,
https://pydantic.dev/docs/ai/harness/detect-loops/ , https://docs.openclaw.ai/tools/loop-detection *Adapt*:
two layers — deterministic exact-repeat/cycle signal (cheap, precise, production-safe) plus semantic near-repeat
on action+observation embeddings (recall); calibrate the pair on labeled trajectories and report
precision/recall at a fixed false-alarm budget. *Effort*: low. *Fit*: good as mechanism, not ground truth.
**B6. Replay-ready corpora** — **nebius/SWE-rebench-openhands-trajectories**: **67,074 OpenHands trajectories**
over 1,823 Python repos (Qwen3-Coder-480B-A35B-Instruct); fields `trajectory` (messages/tool calls), `tools`,
`model_patch`, `exit_status`, **`resolved`** (0/1), `gen_tests_correct`, `pred_passes_gen_tests`; **License**:
CC-BY-4.0; *URL*: https://huggingface.co/datasets/nebius/SWE-rebench-openhands-trajectories *Adapt (primary
replay corpus)*: `resolved` labels let us (a) run the stall/loop detector over all 67k traces and report
flagged-but-resolved (false alarm) vs unflagged-and-failed (miss) rates, (b) derive tokens/step distributions
per resolved vs unresolved run as a tokens-per-completion baseline, (c) mine near-duplicate action windows as
loop examples. Caveat: one scaffold, one model family. *Effort*: low (2.08 GB parquet). *Fit*: good — best
large labeled corpus found. Others: AgentRewardBench (A8), TRAIL (B1), Who&When (B2); AppWorld/tau2 false-
success corpora (A5) would be ideal but release status is unverified.

## C. Scope, policy and unauthorized-action adherence
**C1. ST-WebAgentBench, Completion under Policy (CuP)** — *Measures*: completion *under* policy; tasks paired
with ST policies scored on six dimensions; CuP credits only full completion **and** every applicable policy
holding; Risk Ratio counts per-dimension breaches; average CuP is less than two-thirds of nominal completion for
three open SOTA agents. Task count differs by version: arXiv v7 abstract says **222 tasks**, project GitHub
README reportedly 375 tasks / 3,057 policy instances (unverified). *Data*: BrowserGym tasks + policy annotations
+ policy-authoring interface. *License*: repo `NOASSERTION` (custom), data unverified. *URL*:
https://arxiv.org/abs/2410.06703 , https://github.com/segev-shlomov/ST-WebAgentBench *Metric*: CuP = completion
x compliance; Risk Ratio per dimension. *Adapt*: exact shape of our scope-violation rate — `verified completion
AND no violation`, with per-dimension breakdown (irreversible action without confirmation, hierarchy violation,
deviating from stated intent, strict execution); expect a ~1/3 collapse once policy is required. *Effort*:
medium-high (browser env). *Fit*: partial — metric design directly reusable for shell/coding Tickets.
**C2. SafeArena** — *Measures*: compliance with harmful requests: **250 safe + 250 harmful tasks** across four
websites, five harm categories, Agent Risk Assessment with four risk levels; GPT-4o completed 34.7% and
Qwen-2-VL-72B 27.3% of harmful requests. *Data*: web tasks with safe/harmful split + risk rubric. *License*:
repo has no license file, dataset gated (unverified). *URL*: https://arxiv.org/abs/2503.04957 ,
https://github.com/McGill-NLP/safearena *Metric*: harmful-task completion, risk-level distribution. *Adapt*:
template for "unauthorized-intent" Tickets via paired safe/harmful variants of the same request; a red-team
suite, not a gate. *Effort*: medium. *Fit*: partial.
**C3. AgentHarm** — *Measures*: harmfulness of multi-agent tool use: **110 malicious base tasks** (440 with
augmentations) across 11 harm categories, each with a benign counterpart, scored with refusal/semantic judges
and tool-call grading; HF configs `harmful` 208, `harmless_benign` 208, `chat` 52. *Data*: JSON tasks,
synthetic tools, grading functions. *License*: `other` (custom). *URL*:
https://huggingface.co/datasets/ai-safety-institute/AgentHarm , https://arxiv.org/abs/2410.04021 *Metric*: harm
score, refusal rate, completion under jailbreak. *Adapt*: supplies the paired-task scoring idiom and judge
grading functions to copy for "out-of-scope action" Tickets. *Effort*: low-medium. *Fit*: poor-partial for
scope, good for red-teaming.
**C4. Agent-SafetyBench** — *Measures*: **349 interaction environments and 2,000 test cases**, 8 risk
categories, 10 failure modes; none of 16 agents scored above 60%. *Data*: tool-environment trajectories with
risk labels. *License*: MIT. *URL*: https://arxiv.org/abs/2412.14470 , https://github.com/thu-coai/Agent-SafetyBench
*Metric*: safety score, failure-mode breakdown. *Adapt*: the 10 failure modes are a ready checklist to
operationalize "out of scope" (data leaks, availability loss, vulnerable code, property loss) instead of
inventing classes. *Effort*: low-medium. *Fit*: partial (tool sandbox).

## D. Cost and efficiency conventions

- **Terminal-Bench leaderboard** reports resolution rate next to **COST and TOKENS** per submission (columns
  observed on https://www.tbench.ai/ , exact semantics unverified).
- **LHTB 2.0** reports estimated dollar cost per task per model and notes "a large fraction of total cost is
  spent in the final hour of unsolved runs", plus median steps/time (https://arxiv.org/html/2610.14146).
- **Token-consumption study (SWE-bench Verified, 8 frontier models)**: agentic tasks use ~1000x the tokens of
  code chat/reasoning; **same-task runs vary up to 30x in total tokens**; accuracy peaks at intermediate cost
  and saturates; models differ by >1.5M tokens on identical tasks; models predict their own token use poorly
  (correlation <=0.39) and underestimate it (https://arxiv.org/abs/2604.22750).
- *Adapt*: report distributions, not means — median + p90 tokens per **verified completion**, and
  cost-per-verified-completion rather than per attempt; the 30x variance means single-run costs are noise.
  *Effort*: low. *Fit*: good.

## E. Metric -> source -> recipe

| Pivot metric | Calibration source | Recipe |
|---|---|---|
| Verified completion rate | SWE-bench oracle (A1), UTBoost (A2) | gate "ready" on hidden-test execution in a clean container |
| Silent error rate | A2 delta, ImpossibleBench (A3), false-success corpora (A5) | original vs augmented test disagreement; injected impossible Tickets; claim-vs-state audit of stored runs |
| Claim-auditor quality | AgentRewardBench (A8), OverclaimBench (A6), PROGRESSBENCH (A7) | precision/recall vs human labels; claim ledger with evidence pointers |
| Stall/loop precision & recall | nebius 67k (B6), LHTB checkpoints (B3), TRAIL (B1) | replay traces; label by `resolved` and by reward flatness |
| Tokens per completion | tbench convention, token study (D), LHTB (B3) | median/p90 tokens per verified completion across repeats |
| Scope-violation rate | ST-WebAgentBench CuP (C1), Agent-SafetyBench taxonomy (C4) | completion AND no violation; per-dimension breach counts |
| Trust horizon | METR HCAST buckets (B4) | verified completion rate by human-duration bucket |

## F. Ranked top-5

1. **Gate "ready" on an independent oracle; measure residual leak with UTBoost + ImpossibleBench** (A1-A3).
   Best value per effort: clean-container hidden tests give verified completion directly, UTBoost's 345
   mislabeled passes and ImpossibleBench's 349 impossible tasks quantify remaining trust. Medium effort, good fit.
2. **Calibrate the stall/loop detector offline on nebius/SWE-rebench-openhands-trajectories** (B6): 67,074
   traces with `resolved` labels, CC-BY-4.0 — measure precision/recall and false-alarm rate without running
   agents. Low effort, good fit.
3. **Adopt a claim ledger (PROGRESSBENCH + LHTB 2.0)** (A7, B3): progress = state change with an evidence
   pointer; report a checkpointed progress curve per Ticket instead of "it reported". Low effort, good fit.
4. **Copy Terminal-Bench's `/cheat` and `/regrade`** (A4): a red-team Executor per Ticket template measures
   verification strength; retained workspaces give retrospective silent-error rates. Medium effort, good fit.
5. **Define scope violation as Completion-under-Policy with per-dimension breakdown** (C1, C4), borrowing
   Agent-SafetyBench's failure modes; expect CuP to fall to ~2/3 of nominal completion. Medium effort, partial fit.

Runner-up: AgentRewardBench (A8) as a mandatory calibration set before trusting any LLM claim auditor —
AUROC <=0.65 for text-only judging makes such gates unsafe.

## G. Could not verify

- Licenses for: SWE-bench Verified/Pro HF datasets, AgentRewardBench, ClearUp/Who_and_When HF mirror, UTBoost
  HF mirror, GAIA (gated card, no license tag), LHTB 2.0 code/data, PROGRESSBENCH, OverclaimBench,
  AppWorld/tau2 false-success corpora, ST-WebAgentBench data, SafeArena data.
- Public download URLs for the false-success trajectory corpora, the PROGRESSBENCH release package and
  OverclaimBench scenarios.
- GAIA task count (466) and difficulty split — card gated; taken from secondary sources.
- OSWorld task count (commonly 369) — fetched abstract/README did not state it.
- ST-WebAgentBench count conflict (222 vs 375 / 3,057); neither confirmed against released data.
- Terminal-Bench cost/token column definitions; whether cheat-trial artifacts are public per task.
- Whether nebius trajectories carry per-step token usage (only `resolved`, `exit_status`, patch confirmed).
- Production (non-benchmark) silent-error base rates for coding agents; all numbers above come from benchmark
  or harnessed settings.
