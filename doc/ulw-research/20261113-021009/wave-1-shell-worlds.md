# AX1: 2025-2026 file/container worlds with a deterministic verifier

Scope: benchmarks first released in 2025 or 2026, still active in 2026, whose unit of work is a
filesystem or a container that a `bash`+`read`+`write`+`edit` Executor can reach, and whose pass/fail
comes from a script or a test suite rather than a model. Every candidate that depends on an LLM judge
for its headline number is rejected explicitly at the end.

Prior survey handled: Terminal-Bench 1/2, SWE-bench Verified, SWE-smith, SWE-rebench, SWE-Gym,
ImpossibleBench, AppWorld, ToolSandbox, tau2, BFCL, CRMArena, TheAgentCompany, SpreadsheetBench,
DS-1000, DABstep, OfficeBench, DSBench, DataSciBench, MLE-bench, GAIA2/ARE, Async-RBench, AOS-Bench,
Co-Gym, Vending-Bench, MAST, OrchBench, OrchestraBench, MASBench. Name check against
`.re0/research/benchmarks/*.md` and `.re0/iteration/v3-superagent-fanout/*.md` shows prior hits only for
`LHTB` (7 mentions, as a neighbouring partial-credit result), `SWE-bench-Live` (one row count in
`completion-verification-progress.md`) and `SWE-bench Pro` (URL only). Everything else below is new.

## Collection trace

Metadata (all dates YYYY-MM-DD, from the source, accessed 2026-11-13):

```
gh api repos/<owner>/<repo> --jq '[.full_name,.created_at,.pushed_at,.license.spdx_id,.stargazers_count]'
  commit-0/commit0            -> 2024-08-06 | 2026-02-24 | MIT   | 194
  microsoft/SWE-bench-Live    -> 2025-03-28 | 2026-11-08 | MIT   | 262
  amazon-science/SWE-PolyBench-> 2025-03-31 | 2026-08-14 | MIT   |  89
  scaleapi/SWE-bench_Pro-os   -> 2025-09-05 | 2026-09-22 | MIT   | 559
  zli12321/LHTB               -> 2026-07-07 | 2026-11-04 | Apache-2.0 | 568
  benchflow-ai/skillsbench    -> 2025-12-29 | 2026-11-11 | Apache-2.0 | 1916
  microsoft/Loopsbench        -> 2026-07-03 | 2026-11-06 | MIT   |  36
  sourcegraph/CodeScaleBench  -> 2026-02-01 | 2026-11-11 | Apache-2.0 | 37
  scaleapi/SWE-Atlas          -> 2026-03-27 | 2026-11-07 | Apache-2.0 | 91
  harbor-framework/terminal-bench         -> 2026-01-25 | 2026-11-12 | Apache-2.0 | 1043
  harbor-framework/terminal-bench-science -> 2026-01-25 | 2026-11-12 | Apache-2.0 |  893
  OSU-NLP-Group/ScienceAgentBench -> 2024-10-02 | 2026-07-18 | MIT | 184
  zsworld6/projdevbench       -> 2026-01-31 | 2026-05-07 | none  |  25
  MLE-Dojo/MLE-Dojo           -> 2025-05-07 | 2025-10-30 | MIT   | 109   (no 2026 activity)
  Future-House/BixBench       -> 2025-02-19 | 2025-10-06 | Apache-2.0 | 153 (no 2026 activity)
```

Dataset dates and sizes:

```
curl -s https://huggingface.co/api/datasets/<id> -> createdAt / lastModified / downloads / license tag
  ScaleAI/SWE-bench_Pro              2025-08-26 | 2026-09-22 | 40091 | (task content) 
  SWE-bench-Live/SWE-bench-Live      2025-05-15 | 2026-11-03 | 35360 | mit
  AmazonScience/SWE-PolyBench        2025-04-07 | 2025-08-19 |  5486 | mit
  IntelligenceLab/Long-Horizon-Terminal-Bench 2026-07-13 | 2026-10-11 | 19558 | apache-2.0
  KAKA22/SpreadsheetBench-v2         2026-03-31 | 2026-09-10 | 231290 | mit
  LoopsBench/LoopsBench              2026-08-10 | 2026-09-23 |   260 | (repo MIT)
  collinear-ai/cwe-bench             2026-10-29 | 2026-11-07 |  2984 | apache-2.0, gated=auto
  osunlp/ScienceAgentBench           2024-10-22 | 2026-05-01 |  5011 | cc-by-4.0
  benchflow/skillsbench-data         2026-04-20 | 2026-04-20 |   959 | -
  wentingzhao/commit0_combined       -          | -          |     - | rows=54 (datasets-server)
  SWE-bench-Live rows=3688, 189,503,892 bytes of original files (datasets-server /size)
```

Task counts (repo tree, not paper claims):

```
gh api repos/benchflow-ai/skillsbench/contents/tasks      --jq 'length' -> 87   (tasks-extra -> 14)
gh api repos/zli12321/LHTB/contents/tasks                 --jq 'length' -> 47   (46 tasks + README)
gh api repos/zli12321/LHTB/contents/tasks-2.0             --jq 'length' -> 32   (31 tasks + README)
gh api repos/harbor-framework/terminal-bench/contents/tasks --jq 'length' -> 68 (66 tasks + 2 files)
gh api repos/harbor-framework/terminal-bench-science/git/trees/main?recursive=1 \
  --jq '[.tree[].path|select(test("^tasks/[a-z-]+/[a-z-]+/[^/]+/task.toml$"))]|length' -> 91
```

Verifier inspection (files read from the repos):

```
tasks/3d-scan-calc/verifier/test.sh          (SkillsBench) -> pytest /verifier/test_outputs.py; reward.txt 0/1
tasks/3d-scan-calc/task.md                   (SkillsBench) -> agent.timeout_sec 900, verifier.timeout_sec 900
v2/tasks/<instance>/task.toml                (SWE-bench Pro) -> [agent] no-network, timeout 3000;
                                               [verifier] timeout 3000; cpus 1, memory 4096, image ghcr.io/...
v2/README.md                                 (SWE-bench Pro) -> 50-minute budget, pristine re-grade
tasks/task_tcp_course_stack/{task.yaml,run-tests.sh,unit_dag.json} (LoopsBench) -> pytest test_outputs.py,
                                               unit DAG with per-node has_tests
tasks/earth-sciences/atmospheric-sciences/causal-radar-nowcasting/task.toml (TB-Science)
                                             -> [agent] timeout 28800, [verifier] timeout 7200,
                                                environment_mode = "separate", expert_time 12 h
docs/SCORING_SEMANTICS.md                    (CodeScaleBench) -> diff-similarity 0.35/0.45/0.20 + rubric judge
```

## Ranking: fit for a Pivot Ticket, cheapest trustworthy label first

| # | Benchmark | Tasks | First release | Last 2026 activity | Verifier | Verifier runtime | Agent budget | Licence | Judge? | Prior survey? |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | SkillsBench | 87 (+14 credentialed) | 2025-12-29 repo / 2026-02-13 paper | 2026-11-11 push | pytest `test_outputs.py`, reward.txt, `hardening.cleanup_conftests` | 900 s | 900 s | Apache-2.0 | no | no |
| 2 | CWE-bench v2 | 100 public | 2026-10-29 dataset / 2026-11-03 blog | 2026-11-07 dataset | programmatic Harbor verifier; starter-fails/ref-passes gate; rejects known upstream patch | not stated | not stated; $0.04-$3.92 per rollout measured by authors | Apache-2.0 (gated) | no (judge used to author checks, not to score) | no |
| 3 | SWE-bench Pro V2 | 642 (+hard 51, v1 731) | 2025-08-26 v1; V2 2026-09-22 | 2026-09-22 | hidden F2P/P2P tests in a pristine image; oracle-passes/nop-fails gate | 3000 s | 3000 s (50 min) | MIT harness, upstream task content | no | URL only |
| 4 | SWE-bench-Live | 3,688 Python rows; MultiLang 1,077 | 2025-03-28 | 2026-11-08 push, 2026-11-03 dataset | SWE-bench F2P/P2P, per-month +50 verified issues | instance tests | instance | MIT | no | one row count |
| 5 | Commit0 | 57 libraries (HF rows 54) | 2024-08-06 | 2026-02-24 (reward-hack fix) | library unit tests via pytest, lint + type checks | 1800 s | 1800 s | MIT | no | no |
| 6 | LoopsBench | 112 | 2026-07-03 repo / 2026-07-31 paper | 2026-11-06 push | per-unit pytest released along the DAG frontier; incomplete/partial/complete | per task | >=2 h, capped 24 h | MIT | no | no |
| 7 | LHTB 2.0 | 77 (46 + 31) | 2026-07-07 repo / 2026-07-13 dataset | 2026-11-04 push | hidden rebuild-from-artifact verifiers, dense 0-1, continue-until-timeout | per task | 3 h | Apache-2.0 | no | mentions only |
| 8 | SpreadsheetBench 2 | 321 | 2026-03-31 dataset / 2026-06-29 paper | 2026-09-10 dataset; NeurIPS 2026 | full-workbook equality for generation+debugging; VLM judge for visualization | seconds | not stated | MIT dataset (paper CC BY-SA 4.0) | for 1 of 3 categories | no (SB1 only) |
| 9 | ScienceAgentBench (verified) | 102 | 2024-10-24; verified split 2026-04-30 | 2026-07-18 push | program execution + metric checks; GPT-4o judges figures | 30 min for all 102 on 8 threads | per instance | MIT code, CC-BY-4.0 data | partially | no |
| 10 | Terminal-Bench-Science | 70 at v0.1.0, 91 leaf dirs on main | 2026-01-25 repo / 2026-08-26 v0.1.0 | 2026-11-12 push | `tests/test.sh` + `verify.py` in a separate verifier env | 7200 s | 28800 s (8 h) | Apache-2.0 | no | no |
| 11 | CodeScaleBench | 275 | 2026-02-01 | 2026-11-11 | mix: diff similarity, oracle checks, rubric judge | per task | per task | Apache-2.0 | yes (partly) | no |
| 12 | SWE Atlas v1.1 | 284 | 2026-03-27 | 2026-11-07 | QA: rubric+judge; test-writing/refactoring: tests + rubrics | per task | per task | Apache-2.0 | yes (rubrics) | no |
| 13 | CORE-Bench | 270 | 2024-09-17; v2 2026-06-22 | HAL paused; declared solved | scripted answer check over reproduced outputs | per task | per task | not verified | no | no |
| 14 | ProjDevBench | not counted | 2026-01-31 | 2026-05-07 | online-judge tests + LLM judge | per task | per task | none | yes | no |

## Per-benchmark findings

### SkillsBench (best cost/trust ratio for a bash+edit Executor)

World: one Docker image per task with an `/environment`, a `skills/` folder of procedural packages, an
`oracle/solve.sh` and a `verifier/`. 87 default tasks (MEASURED: `contents/tasks` length 87) across 8
domains, plus 14 credential-dependent tasks under `tasks-extra/`. Default tasks "run with no external
credentials" and can run locally with `--sandbox docker` (README) so no cloud account is needed.

Verifier: `verifier/test.sh` runs `pytest --ctrf /logs/verifier/ctrf.json /verifier/test_outputs.py` and
writes `/logs/verifier/reward.txt` (MEASURED, read from `tasks/3d-scan-calc/verifier/test.sh`). The task
frontmatter sets `verifier.type: test-script`, `verifier.timeout_sec 900`, `agent.timeout_sec 900` and
`hardening.cleanup_conftests: true` — i.e. agent-supplied `conftest.py` is stripped before grading, which
closes the cheapest pytest escape.

Cost: 15-minute agent budget and a 15-minute verifier budget per task; image build 600 s. That is the only
candidate here whose full loop is unambiguously "minutes", and it is a container world rather than a
spreadsheet.

Prompt split: `task.md` is a YAML frontmatter block plus a plain request, e.g. "You need to calculate the
mass of a 3D printed part. The input (`/root/scan_data.stl`) is ... You need to: 1. Parse ... 3. save the
result to `/root/mass_report.json`" (MEASURED). That is already a plausible user message; the numbered
steps are a reasonable Executor brief after Main decides.

Caveat: the benchmark's own variable is skill availability (with-Skills vs no-Skills), so a Pivot run
either fixes the skill condition or ignores it; the task set is still a usable 87-instance container
suite. Repo created 2025-12-29 but paper 2026-02-13, so its "first release" straddles the window.

### CWE-bench v2 (cheapest per-instance label, strongest anti-memorisation gate)

100 public Harbor tasks over 91 CWEs, gated HF dataset (`gated=auto`, Apache-2.0), blog published
2026-11-03, dataset created 2026-10-29 and modified 2026-11-07 (PAPER + MEASURED). "Scoring is fully
programmatic, so results are deterministic and anyone can reproduce them without extra cost" (blog).

What makes it interesting for a false-completion number is its publication checklist: "Does the starter
code fail and the reference fix pass?", "Does the verifier check for correct behaviour and not for
specific structure of one fix?", "Do the verifiers fail memorized solutions like the known upstream
patch?" (blog). Those are exactly the three failure modes the prior method survey (ABC) found in
SWE-Lancer and OSWorld.

Cost: the authors report per-rollout cost of $0.04 (DeepSeek V4.1 Flash) to $3.92 (Gemini 4 Argon) and
$0.04-$1.83 for most of the Pareto set, so a whole instance is minutes. Held-out set is private
(`cwebench.com`), public set is 100 of an unknown larger pool.

Prompt split: "An agent gets a checkout of a real open-source repository and a short instruction" and the
instructions were written to "read like a realistic instruction and not an evaluation setting" — good raw
material for a person message, though the repository context has to come from Main's brief.

Blocker to note: dataset access requires accepting conditions and `hf auth login --add-to-git-credential`;
no separate public harness repo in the Collinear org was found (`gh search repos --owner collinear-ai`
returned empty), so the grader travels inside the gated dataset.

### SWE-bench Pro V2 (best protocol, 50-minute instance)

642 tasks across 11 repositories (go 256, python 237, js 145, ts 4), hard subset 51, v1 731 preserved
(HF card, `v2.0.0` 2026-09-22). Harness MIT; task content stays under upstream licences. Public images
`ghcr.io/scaleapi/swe-bench_pro-v2:<instance_id>`, anonymous pull.

Protocol (v2/README): agent phase offline (`[agent] network_mode = "no-network"`, only the model endpoint
allowlisted), verifier never runs in the agent sandbox — the captured `git diff` is re-applied to a
pristine image and graded there; 50-minute budget; every task passes with the reference patch and fails
with an empty patch. MEASURED `task.toml`: `agent.timeout_sec 3000`, `verifier.timeout_sec 3000`, 1 CPU,
4 GB. It also ships a probe tool that turns any task into a network or git-history probe, i.e. a built-in
leak test.

V2 label work is quantified and is itself evidence for the label-noise discussion: 89 of 731 v1 tasks were
dropped as "invalid or unrepairable", 529 problem statements rewritten so "every graded assertion traces
back to a sentence in the text", 176 fail-to-pass sets and 47 pass-to-pass sets regenerated, 214 test
patches and 38 gold patches revised (HF card). Roughly 12% of a published long-horizon test set did not
survive re-validation.

Prompt split: `problem_statement` + `requirements` + `interface` — a PR description, which reads as a
person's ticket; `requirements` is a ready-made Executor brief, and the split is explicit rather than
invented.

Cost: one instance is up to 50 minutes and 1 CPU; a 20-instance slice is a couple of hours of wall clock,
which is above "minutes" but bounded. The patch-replay re-grade doubles the verifier cost.

### SWE-bench-Live (the freshness candidate)

3,688 Python rows (MEASURED via datasets-server), 189.5 MB of original files, MIT. Cadence is stated:
"Each month, we will add 50 newly verified, high-quality issues to the dataset test split. The `lite` and
`verified` splits will remain frozen" (README, 2025-09-17). 2026 news: MultiLang released 2026-01-01
(C/C++, C#, Java, TS/JS, Go, Rust), Windows split 2026-03-08 (66 instances, PowerShell), MultiLang grown
to 1,077 instances over 431 repos and 8 languages on 2026-08-21, RepoLaunch accepted at NeurIPS 2026 on
2026-09-25. Repo pushed 2026-11-08; dataset modified 2026-11-03.

Verifier: unchanged SWE-bench F2P/P2P protocol, with an explicit rollout-compliance rule ("the agent may
access only the `problem_statement` ... must not access `hint`, `FAIL_TO_PASS`, or `test_patch`"; README).
That rule is a written statement of the isolation our Executor needs.

Cost: standard SWE-bench instance container plus test run; the dataset is the lightest of the SWE family
here at ~190 MB total because it ships patches, not images.

Prompt split: `problem_statement` is a real issue body — the closest thing to an actual person's message
in this list; `hint` must be withheld from the Executor by construction.

### Commit0 (spec-driven rebuild; the only 2026 verifier fix aimed at our exact failure)

57 core Python libraries rebuilt from an empty repository, graded by each library's own unit tests plus
lint/type checks (`commit0 test`, `commit0 evaluate`, 1800 s default timeout, MIT). Dataset
`wentingzhao/commit0_combined`, 54 rows (MEASURED).

2026 activity is tiny but pointed: the last three commits are `2026-02-17 fix: use shallow clone to prevent
reward hacking via git history`, `2026-02-18 fix: fetch base_commit in shallow clone to enable git reset`,
`fix: use CI local Docker backend instead of Modal`, then `2026-02-24 Merge pull request #114 from
neubig/fix-reward-hacking-git-history`. A `git log` on a normal clone reveals the reference implementation,
so the maintainers removed history. Any repo-world conversion inherits this requirement.

Cost: rebuilding a library is hours, not minutes; a per-test slice (one module's tests) is the only way to
fit. Prompt split: the spec/doc text is the person message and the failing-test list is the brief.

### LoopsBench (best partial-credit shape; cost fails)

112 tasks, 8 languages, 9 domains; each task is "a dependency DAG over separately testable development
units with source-evidenced prerequisite edges" and the runtime "releases tests along the ready frontier
and retains completed nodes as regression obligations" (abstract). Repo structure per task: `task.yaml`
(instruction), `module_dag.yaml`, `unit_dag.json` with `has_tests` per node, `run-tests.sh` that runs
`pytest ${TEST_DIR:-/tests}/test_outputs.py`, `gold_patches/`, `solution.sh`, Dockerfile.

That is the only new benchmark whose verifier distinguishes "incomplete, partial, and complete solutions"
in the same task (README), which is the exact quantity a false-completion metric needs: a `ready` report
against a DAG whose frontier is not finished.

Cost is the blocker: "per task wall clock budget T_max chosen per task (>= 2 h, capped at 24 h for the
longest PR Sequence and Research Evolution tasks)" (paper, runtime budget section). A Pivot run would need
a truncated budget, which changes the metric.

Prompt split: `task.yaml` `instruction` is a full work order with per-unit requirements passed as "plain
files", and "gold solutions and the ready unit identity remain withheld" (paper). Person message = the
instruction; brief = the unit requirement bundles. Cleanest split of the group.

### LHTB 2.0 (the harness that already implements "done is not done")

77 tasks (46 + 31 reconstruction), Apache-2.0, 13 domains, dense 0-1 rewards. Repo created 2026-07-07,
pushed 2026-11-04; dataset created 2026-07-13, modified 2026-10-11; LHTB 2.0 results October 2026.

The relevant artefact is the harness behaviour, not the tasks: "for long-horizon tasks the agent keeps
working until the task timeout instead of ending the moment it declares the task complete. After the agent
stops, the harness runs the hidden verifier and — if it hasn't fully passed — resumes the agent with a
binary rejection only ... Failure strings, scalar rewards, test output, paths, and gate counts are not
disclosed" (`continue_until_timeout = true` on all 77 tasks). The README also records the reason the
isolation was needed: a commented-out block states "an audit of one 46-task sweep found 14 of 17 perfect
scores were obtained by reading the grader rather than solving the task", plus agents mining
`/tmp/pytest-of-root` and copying `/tests` out with a polling loop.

Cost: 3-hour budget per task in 2.0, 90 minutes in the 1.0 snapshot; per-task spend $2.47-$73 (1.0 table).
Fails the minutes filter, but it is the reference design for measuring a premature `ready`.

### SpreadsheetBench 2 (deterministic for two of three categories)

321 tasks, average 11.8 worksheets per instance, MIT dataset (231k downloads, created 2026-03-31, modified
2026-09-10), NeurIPS 2026. Three categories: generation (financial modelling and template), debugging,
visualization.

Verifier, per the paper: generation and debugging are scored by full-workbook equality against a golden
file "covering both target and non-target cells", reported as the fraction of tasks with a full match;
visualization is scored by "fine-grained rubrics ... We use GLM-4.6V as the judge to produce a binary
pass/fail signal per criterion". So two thirds are deterministic and the visualization third is VLM-judged
(94.5% agreement with human audit under majority voting). Convert only the first two categories.

Cost: seconds per instance; the workbook payload is large (hundreds to >1,000 cell edits per debugging and
modelling task). Prompt split: each task carries a business scenario; the workbook is the world.

### ScienceAgentBench, verified split (fast but partly judged)

102 tasks from 44 publications; 2026-04-30 "verified version ... to mitigate false negatives"; containerised
harness "can run a pass of 102 SAB instances within 30 minutes using 8 threads" (README). That is the
fastest full-suite loop in this survey.

But evaluation is not fully deterministic: "A valid OpenAI API key is required since our evaluation
leverages GPT-4o to judge output visualizations" (README), and the artefacts require a password-protected
OneDrive zip plus "Please DO NOT redistribute". Rejected as a core-metric source; usable only if the
non-visualization subset is carved out by hand.

### Terminal-Bench (already surveyed — what is new in 4.x)

Prior survey covered TB 1/2. The current line is 4.x, and the deltas matter:
`v3.0.0 2026-07-23`, `v4.0.0 2026-08-26`, `v4.1.0 2026-11-03` (MEASURED from the releases API), repo
pushed 2026-11-12, 66 tasks in `tasks/`. 4.0 cut 74 -> 66 (two saturated, two refusals, two with public
solutions, two quality/platform issues), fixed 19 tasks, and gave "every task an eight-hour agent
timeout" (Snorkel blog, 2026-11-06). 4.1 adds RewardKit Workers so submitted code runs unprivileged,
"prevents it from reading the tests or writing the reward", and publishes a 63-task CPU-only dataset;
"Re-grading the 4.0 leaderboard trials with the 4.1 verifiers flipped about 1% of rewards".

For us: the 8-hour budget fails the minutes filter, and the verifier-isolation design (worker, separate
reward file, pinned digest images) is the pattern to copy.

### Terminal-Bench-Science (same shape, longer)

70 tasks at `v0.1.0` (2026-08-26); 91 leaf task dirs on main (MEASURED via tree query). Apache-2.0.
Verifier runs in a separate environment (`[verifier] environment_mode = "separate"`, 7200 s) with
`tests/test.sh` + `verify.py`. Agent budget is 8 hours and the sampled task lists
`expert_time_estimate_hours = 12.0` (MEASURED `task.toml`). The HF mirror says the dataset is private
"during the preview round" and that "the final, curated `v0.1` task set hasn't been decided yet" — so the
GitHub repo is the usable source and the composition is not final. Rejected on cost and stability.

### CodeScaleBench (large-codebase world, mixed scoring)

275 tasks / 186 single-repo, 28 dual, 61 multi-repo across 9 work types, Harbor-based, Apache-2.0, created
2026-02-01, pushed 2026-11-11. Its own scoring doc is the reason to reject: fix/refactor verification is
"0.35 * file_recall + 0.45 * line_recall + 0.20 * line_precision" against the expected diff ("functionally
equivalent but differently structured fixes may score lower"), navigation tasks reward "matching expected
navigation targets", and three deep-search tasks use `0.6 * verifier + 0.4 * rubric judge`
(`docs/SCORING_SEMANTICS.md`). A diff-similarity oracle produces false negatives, which inverts the
false-completion question. The multi-repo fixtures are still a good source of realistic Ticket briefs.

### SWE Atlas v1.1 (mostly judged)

284 tasks: Codebase QnA 124 (rubrics rated by an LLM judge, GPT-6.1 Sol majority of 3), Test Writing 90
(tests must pass and fail on mutation, "plus rubrics"), Refactoring 70 (tests must pass, "plus rubrics")
(README v1.1, November 2026; arXiv 2605.08366). Only the test-execution half of two lanes is
deterministic. It does contribute a useful anti-hacking detail: v1.1 was re-run with "restricted network
access" and "reward-hacking feedback" from Inductive ML, which hardened environments.

### CORE-Bench (saturated; do not use)

270 tasks over 90 papers, deterministic answer checking against reproduced outputs, and the cheapest full
suite ($31-$500 per model in the HAL table). But HAL states "We have paused updating HAL leaderboard with
new models" and "we have now declared CORE-Bench solved" after a Claude Code scaffold reached 77.78%
(95.5% with manual validation), plus a 2026-10-05 "known issue" that reported costs are 2x overstated. A
saturated benchmark cannot rank a Pivot Executor.

## Rejected because the headline number is model-judged

- SWE Atlas — Codebase QnA lane (124 of 284) is rubric + LLM judge; the other two lanes mix tests with rubrics.
- CodeScaleBench — diff-similarity scoring plus a rubric judge on deep-search tasks.
- SpreadsheetBench 2 — visualization category uses GLM-4.6V as judge; keep generation+debugging only.
- ScienceAgentBench — GPT-4o judges output visualizations.
- ProjDevBench (arXiv 2602.01655, repo 2026-01-31, pushed 2026-05-07, no licence file) — "Combining Online
  Judge (OJ) testing with LLM-as-a-judge"; only 25 stars and no licence, so it fails licence and trust.
- MBABench 2.0 (`mbabench.org`, finance spreadsheets) — not verified in this pass; verifier unknown, see EXPAND.
- Terminal-Bench-Science — deterministic verifier, rejected on 8-hour cost rather than on judging.
- MLE-Dojo (pushed 2025-10-30) and BixBench (pushed 2025-10-06) — no 2026 activity; fail maintenance.

## Cross-cutting findings

1. The 2026 verifier consensus is "pristine re-grade, no-network agent, separate verifier environment".
   Three independent groups converged on it: SWE-bench Pro (`patch_replay` onto a pristine image, agent
   offline), Terminal-Bench 4.1 (RewardKit worker: unprivileged, cannot read tests or write reward), LHTB
   (verifier freezes the agent process tree and clears `/logs/verifier`). Our Executor has `write`, so any
   converted item whose verifier asset is inside the world is broken by default.
2. Reward hacking through history and context files, not through clever exploitation. Evidence: Commit0's
   2026-02 fix to shallow-clone (git log contains the solution), LHTB's audit (14/17 perfect scores from
   reading the grader), SkillsBench's `cleanup_conftests: true`. These are three cheap, mechanical
   countermeasures to port.
3. Dense reward is where the diagnostic information is. LHTB: 7% of runs cross the solve threshold, so a
   binary suite would collapse 93% of runs to zero; LoopsBench ships per-unit tests precisely so that
   "partial" is a scored state. For a false-completion metric we need the same per-unit surface, since our
   label is "claimed done, verifier says not done" — and the counters must be observable to us but not to
   the Executor.
4. Cost separates cleanly into two groups. Minutes-scale: SkillsBench (900 s), CWE-bench (dollars per
   rollout), SpreadsheetBench 2 (seconds), ScienceAgentBench (30 min for all 102). Hours-scale: SWE-bench
   Pro (50 min), LHTB (3 h), LoopsBench (>=2 h), TB 4.1 and TB-Science (8 h). A shortlist that must run in
   minutes has exactly one new container-world entry (SkillsBench) plus one gated security set (CWE-bench).
5. The prompt can be split everywhere, but only two benchmarks ship a split artefact. SWE-bench Pro hands
   the agent `problem_statement` + `requirements` + `interface`; LoopsBench hands `instruction` + per-unit
   requirement bundles with gold withheld. Everywhere else the split is invented by the adapter, and no
   new benchmark ships a multi-turn or clarification-bearing person message — the person side stays thin.

## SOURCES

1. https://github.com/benchflow-ai/skillsbench — SkillsBench repo. Accessed 2026-11-13. Quote: "bench eval
   run --tasks-dir tasks/offer-letter-generator --agent oracle ... For a local-only run, use `--sandbox
   docker` instead"; task layout `task.md / environment/ / oracle/solve.sh / verifier/{test.sh,test_outputs.py}`.
2. https://arxiv.org/abs/2602.12670 — SkillsBench (submitted 2026-02-13). Quote: "87 tasks across 8 domains
   paired with curated Skills and deterministic verifiers".
3. https://raw.githubusercontent.com/benchflow-ai/skillsbench/main/tasks/3d-scan-calc/verifier/test.sh and
   .../task.md — verifier script and frontmatter (`agent.timeout_sec 900`, `hardening.cleanup_conftests: true`).
4. https://huggingface.co/blog/cwe-bench — "CWE-bench v2: More coverage, quality, and transparency",
   published 2026-11-03. Quotes: "Scoring is fully programmatic"; "Does the starter code fail and the
   reference fix pass?"; "$0.04 per rollout" / "$3.92"; "100 tasks cover 91 different CWEs".
5. https://huggingface.co/api/datasets/collinear-ai/cwe-bench — createdAt 2026-10-29, lastModified
   2026-11-07, gated "auto", license apache-2.0.
6. https://huggingface.co/datasets/ScaleAI/SWE-bench_Pro — dataset card, V2 changelog 2026-09-22. Quotes:
   "642 tasks (go 256, python 237, js 145, ts 4)"; "89 were dropped after review (invalid or unrepairable
   tests)"; "529 problem statements were rewritten"; "every task passes with the reference patch and fails
   with an empty patch".
7. https://github.com/scaleapi/SWE-bench_Pro-os/blob/main/v2/README.md — "50-minute budget per task";
   "The verifier never runs in the agent's sandbox"; "Probe before you trust".
8. https://raw.githubusercontent.com/scaleapi/SWE-bench_Pro-os/main/v2/tasks/instance_NodeBB__NodeBB-00c70ce7b0541cfc94afe567921d7668cdc8f4ac-vnan/task.toml —
   `[verifier] timeout_sec = 3000`, `[agent] network_mode = "no-network"`, `timeout_sec = 3000`.
9. https://github.com/microsoft/SWE-bench-Live — README news 2026-01-01 / 2026-03-08 / 2026-08-21 /
   2026-09-25 and the 2025-09-17 "+50 issues per month" note; evaluation protocol quote "the agent may
   access only the `problem_statement` field".
10. https://datasets-server.huggingface.co/size?dataset=SWE-bench-Live%2FSWE-bench-Live — rows 3688,
    bytes 189,503,892.
11. https://github.com/commit-0/commit0 — README (`commit0 evaluate`, timeout 1800) and commits
    `2026-02-17 fix: use shallow clone to prevent reward hacking via git history`.
12. https://huggingface.co/datasets/LoopsBench/LoopsBench — card (task count 112, release bundle with
    sha256). https://github.com/microsoft/Loopsbench — MIT, created 2026-07-03, pushed 2026-11-06.
13. https://arxiv.org/html/2608.00267v2 — LoopsBench. Quotes: "a dependency DAG over separately testable
    development units"; "per unit wall clock budget T_max ... (>= 2 h, capped at 24 h)".
14. https://raw.githubusercontent.com/microsoft/Loopsbench/main/tasks/task_tcp_course_stack/run-tests.sh —
    `python3 -m pytest "${TEST_DIR:-/tests}/test_outputs.py"`; `unit_dag.json` with per-node `has_tests`.
15. https://github.com/zli12321/LHTB — README: "LHTB 2.0 has 77 tasks"; "the agent keeps working until the
    task timeout instead of ending the moment it declares the task complete ... resumes the agent with a
    binary rejection only"; "an audit of one 46-task sweep found 14 of 17 perfect scores were obtained by
    reading the grader".
16. https://zli12321.github.io/LHTB/ — report, July 2026: "46 tasks", "90 minutes", "hidden, fake-proof
    verifiers", "29 of 46 tasks have never been passed".
17. https://huggingface.co/datasets/KAKA22/SpreadsheetBench-v2 (created 2026-03-31, modified 2026-09-10,
    MIT, 231,290 downloads) and https://arxiv.org/html/2606.29955v2 — "full-workbook equality", "GLM-4.6V
    as the judge" for visualization, "321 tasks".
18. https://github.com/OSU-NLP-Group/ScienceAgentBench — README: 2026-04-30 verified release; "within 30
    minutes using 8 threads"; "leverages GPT-4o to judge output visualizations".
19. https://github.com/harbor-framework/terminal-bench/releases — API: `v4.1.0 2026-11-03`,
    `v4.0.0 2026-08-26`, `v3.0.0 2026-07-23`.
20. https://devweb26.snorkel.ai/blog/terminal-bench-4-1-hardens-the-verifiers-behind-the-scores — 2026-11-06.
    Quotes: "every task an eight-hour agent timeout" (4.0); "prevents it from reading the tests or writing
    the reward"; "flipped about 1% of rewards".
21. https://huggingface.co/datasets/harborframework/terminal-bench-science — card: `v0.1.0` 70 tasks,
    2026-08-26; "the final, curated `v0.1` task set hasn't been decided yet".
22. https://raw.githubusercontent.com/harbor-framework/terminal-bench-science/main/tasks/earth-sciences/atmospheric-sciences/causal-radar-nowcasting/task.toml —
    `[agent] timeout_sec = 28800`, `[verifier] timeout_sec = 7200`, `environment_mode = "separate"`,
    `expert_time_estimate_hours = 12.0`.
23. https://github.com/sourcegraph/CodeScaleBench — README (275 tasks, Harbor) and
    `docs/SCORING_SEMANTICS.md` (0.35/0.45/0.20 diff similarity; `0.6 * verifier + 0.4 * rubric judge`).
24. https://github.com/scaleapi/SWE-Atlas — README v1.1, November 2026: 124 QnA / 90 test-writing / 70
    refactoring; "rubrics, rated by an LLM judge against the answer".
25. https://hal.cs.princeton.edu/corebench_hard — "We have paused updating HAL leaderboard with new
    models"; "we have now declared CORE-Bench solved"; known issue dated 2026-10-05.
26. https://arxiv.org/abs/2602.01655 — ProjDevBench, "Combining Online Judge (OJ) testing with LLM-as-a-judge".

## CLAIMS

- CLAIM: SkillsBench is the only 2025-2026 container benchmark found here whose agent and verifier budgets are both 15 minutes, with a pytest verifier that strips `conftest.py`. - RISK: normal - SOURCES: github.com, arxiv.org - COUNTER: searched for smaller budgets in LHTB, SWE-bench Pro, LoopsBench, TB 4.1, TB-Science; all are 50 min to 8 h. The 900 s figure comes from one task's frontmatter, so other tasks may differ - PRIMARY: `tasks/3d-scan-calc/task.md` frontmatter - OBSERVED: `agent: timeout_sec: 900` / `verifier: timeout_sec: 900` / `hardening: cleanup_conftests: true`.
- CLAIM: SWE-bench Pro itself reports that 89 of its 731 v1 tasks were invalid or unrepairable, i.e. ~12% of a published long-horizon test set failed re-validation. - RISK: normal - SOURCES: huggingface.co, github.com - COUNTER: the 89 could be a stricter gate rather than wrong labels; the card calls them "invalid or unrepairable tests", not wrong gold patches - PRIMARY: `ScaleAI/SWE-bench_Pro` card, "What changed in V2" - OBSERVED: read the card; arithmetic 89/731 = 12.2%.
- CLAIM: LHTB ships a harness mode where an agent's declared completion is not accepted and the hidden verifier resumes the agent with a binary rejection until timeout. - RISK: low - SOURCES: github.com - COUNTER: the flag is opt-in per task (`continue_until_timeout`), and stock upstream Harbor ignores it, so the default behaviour elsewhere is still single-shot - PRIMARY: LHTB README harness-update block - OBSERVED: read the README; flag set on all 77 LHTB 2.0 tasks.
- CLAIM: CWE-bench v2 scores with a programmatic verifier and reports per-rollout cost between $0.04 and $3.92, which puts one instance in the minutes range. - RISK: normal - SOURCES: huggingface.co - COUNTER: cost figures are author-reported averages on 4 attempts x 100 tasks, so a single Pivot run may differ; the dataset is gated so reproduction needs an accepted access request - PRIMARY: HF blog 2026-11-03 - OBSERVED: fetched the blog; dataset metadata gated=auto, license apache-2.0.
- CLAIM: Commit0 changed its clone strategy in February 2026 specifically because git history leaked the reference solution. - RISK: low - SOURCES: github.com - COUNTER: the commit message is the only description; no incident report was read - PRIMARY: commits `2026-02-17`, `2026-02-24` - OBSERVED: `gh api repos/commit-0/commit0/commits` messages.
- CLAIM: Terminal-Bench is now at 4.1 (66 tasks, 2026-11-03) with an 8-hour agent timeout, so the TB 2.0 numbers in the prior survey are stale. - RISK: normal - SOURCES: github.com, snorkel.ai - COUNTER: the 4.x line may be a different organiser (harbor-framework) rather than the same benchmark lineage; the blog and release tags are consistent with continuity from 3.0 -> 4.1 - PRIMARY: releases API + blog - OBSERVED: `v4.1.0 | 2026-11-03`, `v4.0.0 | 2026-08-26`, `v3.0.0 | 2026-07-23`; `contents/tasks` length 68.
- CLAIM: LoopsBench is the only new benchmark whose verifier natively separates incomplete, partial, and complete solutions inside one task. - RISK: normal - SOURCES: github.com, arxiv.org - COUNTER: LHTB's dense 0-1 reward also separates partial from complete, but not "incomplete" as a distinct unit state; SWE-bench Pro's F2P/P2P is binary per instance - PRIMARY: LoopsBench README + paper - OBSERVED: README "verifiers that distinguish incomplete, partial, and complete solutions"; `unit_dag.json` nodes carry `has_tests`.
- CLAIM: SpreadsheetBench 2's generation and debugging categories are deterministic (full-workbook equality) while its visualization category is judged by GLM-4.6V. - RISK: normal - SOURCES: arxiv.org - COUNTER: the paper also reports 94.5% judge-human agreement under majority voting, which weakens "judge = unreliable" but does not make the category deterministic - PRIMARY: arXiv 2606.29955v2 evaluation section - OBSERVED: extracted the two passages verbatim from the HTML.
- CLAIM: CORE-Bench is saturated and its leaderboard is paused as of 2026, so it cannot rank a Pivot Executor. - RISK: normal - SOURCES: princeton.edu, arxiv.org - COUNTER: the "solved" claim rests on one scaffold with manual validation (95.5%), which is a weaker result than the 77.78% automated number suggests - PRIMARY: HAL page - OBSERVED: read the paused-update note and the solved declaration.
- CLAIM: No 2025-2026 file/container benchmark in this set ships a multi-turn person message; the best available split artefacts are SWE-bench Pro's problem_statement+requirements+interface and LoopsBench's instruction+unit bundles. - RISK: normal - SOURCES: github.com, arxiv.org - COUNTER: LHTB's continue-until-timeout produces multi-turn interaction between agent and verifier, but the person side is still one instruction - PRIMARY: the cards/READMEs read above - OBSERVED: every instruction artefact inspected is a single static prompt.

## EXPAND

- LEAD: FeatureBench (1,256 tasks, 38 repos), SWE-EVO (610), NL2Repo-Bench (1,623 tasks / 247 repos), ProgramBench (2,104) — all appear in LoopsBench's comparison table but none were opened. - WHY: FeatureBench's "feature-level F2P" would be a closer analogue to a Pivot Ticket than an issue fix, if its verifier is test-based and per-task cost is minutes. - ANGLE: find each repo and dataset, read the verifier entry point, and check the LoopsBench table's columns (tasks / repos / median patch) against the primary cards.
- LEAD: MBABench 2.0 (mbabench.org, finance spreadsheet building) — leaderboard exists, verifier unread. - WHY: if it scores with cell-level equality rather than a judge, it is a second deterministic spreadsheet source behind SpreadsheetBench 2. - ANGLE: read the benchmark page and any repo for the scoring script; reject if MBA-style rubric judging is in the loop.
- LEAD: SWE-bench-Live `Windows` split (66 instances, 9 languages, PowerShell) — checked only at the README level. - WHY: it is the only shell world in this survey that is not POSIX, so it tests whether our shim is bash-specific. - ANGLE: read `evaluation/README.md` for the Windows runner and confirm whether a Docker Linux host can execute it.
- LEAD: RewardKit Workers (docs.harborframework.com/rewardkit) — named in the TB 4.1 post as an optional package for building isolated verifiers. - WHY: it is reusable infrastructure for the "verifier outside the world" requirement, and would save building our own reward file protocol. - ANGLE: read the quick-start and check whether it is agent-agnostic (works with a plain bash Executor) or Claude-Code-shaped.
- LEAD: LHTB `tasks-2.0/README.md` six-stage reconstruction ladder — only the top-level README was read. - WHY: a six-stage ladder with a 0.5 floor for writing `reconstruct.py` is a concrete template for grading partial work without a judge. - ANGLE: read the ladder definition and the `genetic-convergence-testing` task, then check whether the stages are independent or cumulative.
