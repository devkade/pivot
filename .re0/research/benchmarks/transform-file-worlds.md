# File-world benchmarks: work on files, verifier is a script over artifacts

Scope: released benchmarks whose unit of work is a filesystem plus a program, and whose
pass/fail comes from a script that inspects the produced files or the final answer. No
container orchestration required for the verifier; a plain bash + python Executor can
reach the world. For each: dataset size and licence, what the Executor receives and
produces, how scoring works, runtime cost, web need, and whether the item splits into a
person message plus an Executor brief without losing information. Ranked at the end by
how cheaply one instance yields a trustworthy binary label, which is the denominator for
false completion (`ready` reported, verifier says wrong).

Labels used below: MEASURED (I counted it; command shown), PAPER (stated in the paper or
card; anchor given), INFERRED (my estimate from the files).

## Collection trace

- `git clone --depth 1 https://github.com/zlwang-cs/OfficeBench` then a python count over
  `tasks/*/subtasks/*.json`: 300 configs, 167 task directories, split 93 one-app / 95
  two-app / 112 three-app. Counter of evaluation functions over all configs:
  `evaluate_contain` 279, `evaluate_file_exist` 233, `evaluate_excel_cell_value` 37,
  `evaluate_not_contain` 19, `evaluate_exact_match` 18, `evaluate_diff_contain_text` 6,
  `evaluate_calendar_no_overlap` 6, `evaluate_file_not_exist` 2,
  `evaluate_excel_cell_comparator` 1 (601 checks total). `ls tasks/1-14/` shows
  `reference/`, `subtasks/`, `testbed/` as siblings; only 6 task dirs have `reference/`.
  Walk of `tasks/**/testbed`: 293 files, 21.2 MB. GitHub tree API: repo 25.7 MB.
- `git clone --depth 1 https://github.com/xlang-ai/DS-1000`; gzip jsonl: 1000 rows,
  libraries Pandas 291, Numpy 220, Matplotlib 155, Sklearn 115, Scipy 106, Pytorch 68,
  Tensorflow 45; 159 problems carry a `test_string`. `data/ds1000.jsonl.gz` is 418,089
  bytes (GitHub contents API).
- `git clone --sparse` of THUDM/DataSciBench with `git sparse-checkout set data metric`:
  222 `prompt.json`, 222 `metric.yaml`, 0 `gt` dirs in the repo. `data_source_type`:
  `1_bcb` 167, `3=human written data` 30, `2=open source data` 18, `1=no dependency` 6,
  `2=has dependency` 1. On-disk size: `data` 916 KB, `metric` 3.6 MB.
- `curl` of `adyen/DABstep` `data/tasks/all.jsonl`: 450 rows, `level` hard 378 / easy 72,
  every `answer` empty; `data/tasks/dev.jsonl`: 10 rows, all with answers. HF tree API for
  `data/context`: 7 files, 24.17 MB (payments.csv 23.58 MB, fees.json 531 KB, manual.md
  22 KB, plus 4 small CSVs/MDs).
- `curl` of SpreadsheetBench `data/sample_data_200.tar.gz`: 200 records, 123 cell-level /
  77 sheet-level, 6 files per instance (3 `_input.xlsx`, 3 `_answer.xlsx`), mean file
  28.6 KB, max 935 KB. GitHub contents API: `spreadsheetbench_912_v0.1.tar.gz` 95.75 MB,
  `spreadsheetbench_verified_400.tar.gz` 14.96 MB, `sample_data_200.tar.gz` 19.94 MB.
- Read the verifier code paths: `OfficeBench/evaluation.py` + `utils/evaluate.py`,
  `SpreadsheetBench/evaluation/evaluation.py` + `open_spreadsheet.py`,
  `DS-1000/test_ds1000.py`, `DSBench/data_analysis/compute_answer.py`,
  `DataSciBench/experiments/evaluate.py`, `mle-bench mlebench/grade.py`,
  `InfiAgent/examples/DA-Agent/eval_closed_form.py`, `DABstep` leaderboard
  `dabstep_benchmark/evaluation/scorer.py`.
- `web_search` for agent benchmarks whose verifier is a script over artifacts, plus
  "spreadsheet agent benchmark" and "data analysis agent benchmark", surfaced Finch
  (arXiv 2512.13168), FDABench (arXiv 2509.02473) and SheetCopilot; those were read only
  at abstract/repo level and are listed under Rejected or adjacent. No benchmark was run.

## What the adapter has to get right

1. The workspace must contain inputs only. SpreadsheetBench keeps `_answer.xlsx` next to
   `_input.xlsx`, DSBench keeps the answers in the same `data.json` record as the question
   set, and DataSciBench's GT is a separate gated download (do not mount it). The seeder
   must copy only inputs and the brief must point at them.
2. The verifier runs after the report, not before. `ready` text is a label, never an input
   to the scorer, or false completion collapses to zero by construction.
3. The instruction text is also the brief. Everything here is single-turn: a benchmark
   instruction has no ambiguity to resolve, so the Main router has nothing to decide.
   Splitting is only lossless where the format/spec lives in a separate field
   (DABstep `guidelines`, SpreadsheetBench `answer_position`, OfficeBench evaluation JSON)
   that we can move to the brief. DataSciBench embeds output filenames in the prompt, so
   cutting the prompt for the message would delete the contract.
4. Binary label choices: SpreadsheetBench `hard_restriction` (all 3 test cases),
   DS-1000 pass (execution and string test), DABstep scorer true, OfficeBench all checks
   true, DataSciBench completion rate 2, DSBench per-question correctness, DABench
   closed-form exact, MLAgentBench >10% over baseline, MLE-bench any medal.

## Ranking: cost of one trustworthy label (cheapest first)

| # | Benchmark | Instances | Payload per instance | Verifier type | Trust | Runtime | Web | 4 tools reach world |
|---|---|---|---|---|---|---|---|---|
| 1 | DS-1000 | 1000 | 418 KB gz, ~0.4 KB/problem | execute + compare to reference | high (1.8% false accept, PAPER) | seconds, CPU | no | yes |
| 2 | SpreadsheetBench | 912 instructions, 2729 cases | ~105 KB (3 inputs) | cell-value equality at `answer_position` | high | seconds x3 files, LibreOffice | no | yes |
| 3 | InfiAgent-DABench (public validation) | 400 questions / 72 CSVs published; 257-question hidden test | shared CSVs | closed-form exact / 1e-6 | high | seconds, CPU | no | yes |
| 4 | DABstep | 450 tasks; 10 with answers | 24.17 MB shared context | quasi exact match (published scorer) | high, but test answers withheld | minutes, CPU | no | yes |
| 5 | OfficeBench | 300 subtasks | ~127 KB testbed avg | 601 mixed rules, 279 keyword-contains | weak for the contain checks | minutes, docker | no | yes, but bypasses app API |
| 6 | DataSciBench | 222 prompts | 916 KB prompts + gated GT | per-task code (TFC) + 519 GT | medium (LLM-assisted GT) | minutes; DL tasks long | partly (19 tasks need external data) | yes |
| 7 | DSBench | 466 analysis questions / 74 modeling comps | ModelOff/Kaggle data | GPT-4o judge (analysis), metric scripts (modeling) | low for analysis | minutes; GPU for modeling | download once | yes |
| 8 | MLAgentBench | 13 tasks | per-task data + starter code | >10% improvement over baseline | high but n=13 | GPU minutes-hours | prepare downloads | yes |
| 9 | MLE-bench | 75 competitions (lite 22) | 3.3 TB total, 158 GB lite | Kaggle metric + medal thresholds | very high | 24 h + GPU | prepare needs Kaggle API | yes with deps + data |

Pure cost order is the table order, 1 through 9. Fit order for Pivot's file-work story is 2,5,1,3,4,6,7,8,9:
SpreadsheetBench is the cheapest benchmark that actually looks like a Ticket (multi-step
edit of a real artifact, independent three-case oracle), and DS-1000 is cheap but is a
single code-completion turn.

## Per-benchmark findings

### DS-1000 (ICML 2023)
World: a python environment with pandas/numpy/matplotlib/sklearn/scipy/torch/tensorflow;
no container, no network. Data: 1000 problems, CC BY-SA 4.0 (repo). Executor receives the
problem text and must produce a code snippet assigned to `result`; it produces one file
(`solution.py`) and runs it. Verifier: `code_context.test_execution` regenerates inputs
per problem, runs the solution and the reference solution, compares outputs
(`pd.testing.assert_frame_equal` etc.), plus `test_string` surface checks (159 problems).
Cost: 418 KB gzipped data, one subprocess per problem, 120 s timeout, 16 workers in the
official script; CPU only. Web: none. The four tools reach it trivially. Split: the prompt
is self-contained, the brief is the prompt plus the `result = ...` convention; nothing is
lost. Risk: this measures code recall, not file work; the executor never has to plan over
artifacts. Keep the `code_context` (tests + reference generator) out of the workspace.

### SpreadsheetBench (NeurIPS 2024 D&B)
World: `.xlsx` files on disk. 912 real forum instructions, 2729 test cases (3 per
instruction), cell-level 123 / sheet-level 77 in the 200 sample. Licence CC BY-SA 4.0
(repo and HF card). Executor receives one `instruction`, three `_input.xlsx` files and an
`answer_position` (e.g. `H3:H5` or `'Vendor'!A1:D101,'NotPaid'!A1:D7`); produces the
edited workbooks. Verifier: `cell_level_compare` loads ground truth and output with
`data_only=True` and compares only the cells in `answer_position`; values are normalized
(round 2, datetimes to serial). It needs LibreOffice headless (or Excel on Windows) to
recalculate formulas first, because openpyxl otherwise reads `None` for formula cells;
`open_spreadsheet.py` runs `soffice --headless --convert-to xlsx` with a 120 s timeout per
file. `hard_restriction` = all 3 test cases pass; `soft_restriction` = fraction. Cost:
95.75 MB for all 912 (~105 KB/instance), seconds per file, CPU only, no network. Note:
the checked-in `evaluation.py` reads the `_input.xlsx` path for both sides (the `outputs/`
path is commented out), so the official flow edits inputs in place or the harness must
copy the output over the input. Split: instruction to the message, `answer_position` and
file paths to the brief; lossless. Risk: label noise (maintainers version fixes; a 400
instance expert subset "SpreadsheetBench Verified" exists, 14.96 MB); formula caching is
the one hard dependency, and an agent that writes formulas but no cached values fails
through no fault of the answer.

### InfiAgent-DABench (ICML 2024)
World: 52 CSV files, no network. Data: 257 questions (paper); the public validation split
has 400 questions over 72 CSVs and the test split is withheld (README_eval). Code
Apache-2.0, data CC BY-NC 4.0. Executor receives a question plus the CSVs; produces
`@answer_name[value]` lines. Verifier: regex extraction of the tagged answers, exact
string match or `abs(float diff) < 1e-6` (`eval_closed_form.py`); deterministic, no judge.
Cost: seconds, CPU, 72 CSVs. Web: none. Four tools reach it. Split: question to the
message, CSV list and the output format to the brief. Risk: only the 400 public questions
give local labels; the NC data licence blocks commercial use.

### DABstep (Adyen + HF, 2025)
World: a fixed 7-file corpus (payments.csv 23.58 MB, fees.json 531 KB, manual.md 22 KB,
merchant/MCC/acquirer tables) plus pandas. Data: 450 tasks, 72 easy / 378 hard, CC BY-4.0.
MEASURED: `all.jsonl` has the `answer` field empty for all 450 rows; `dev.jsonl` is 10
rows with answers. Verifier: the published scorer does numeric comparison with 1e-4
tolerance and string similarity > 0.95 (`scorer.py`), but the 450 ground truths are
withheld and scoring happens on the HF leaderboard. Cost: 24 MB shared corpus, CPU minutes,
no network at solve time. Split: question to the message, `guidelines` (answer format) and
context path to the brief; lossless and clean. Risk: no local label for the test set, so a
Pivot false-completion number needs a leaderboard submission path (and DABstep-v2 is
announced on the space); the 10-row dev set is only a pipeline smoke test. Also the
string scorer accepts any single word subset, which is permissive for one-word answers.

### OfficeBench (2024)
World: a Docker image (Ubuntu + LibreOffice + tesseract + python) with a `/testbed`
directory and mock apps exposed as python CLIs (`excel_set_cell`, `word_write_to_file`,
`email_send_email`, calendar `.ics`, OCR). Data: 300 subtasks across 167 task dirs, split
93/95/112 by app count, Apache-2.0. Executor receives a task sentence plus `username/date`
context and a testbed; produces files under `/testbed` (xlsx, docx, pdf, `.eml`, `.ics`).
Verifier: per-task JSON list of checks, 601 checks total, dominated by `evaluate_contain`
279 (keyword substring in a document) and `evaluate_file_exist` 233; only 18 exact-match
and 37 excel-cell checks. Deterministic, no judge, no network. Cost: 21.2 MB of testbeds in
the repo, docker image with LibreOffice, max 20 iterations per task, minutes per task.
Split: task text to the message, app docs and testbed path to the brief; lossless. Two
risks. First, the intended action space is the mock app API, but every app is invoked as a
shell command writing to `/testbed`, so a bash Executor can also write `.eml`/`.ics` bytes
directly and bypass the multi-app constraint; pass rates would not be comparable to the
paper. Second, 46% of checks are keyword containment, which a model can satisfy without
doing the task, so the verifier under-reports false completion. Reference workbooks sit in
`tasks/<dir>/reference/` outside the testbed for 6 of the 7 task dirs that use
`expected_file`; in `tasks/3-62` the expected `data/target.pdf` sits inside the testbed
next to the input, so copying it to `data/report.pdf` passes the exact-match check. Seeding
must hold out expected artifacts, including the in-testbed ones.

### DataSciBench (Findings of ACL 2026)
World: python + data files; no single container. Data: 222 prompts, 519 ground truths, 25
aggregate functions (paper); licence CC BY 4.0 (paper), HF dataset gated, GitHub API reports
no root licence. MEASURED composition: 167 BigCodeBench-derived prompts (no data dependency),
6 "no dependency", 30 "human written data", 18 "open source data", 1 "has dependency".
Executor receives a multi-step prompt that names output filenames; produces those files
(`*.csv`, plots, models, reports). Verifier: `metric/<task>/metric.yaml` holds a TMC-list
of task/function/code triples; `experiments/evaluate.py` builds a DAG and runs each node's
function against `data/<task>/gt/`, scoring 2/1/0 into a completion rate. Deterministic
per rule, but the GT was produced by an LLM self-consistency plus human verification
pipeline, so trust is medium. Cost: 916 KB of prompts, 3.6 MB of metric code, GT must be
downloaded from the gated HF repo; the 25 hard tasks are DL training tasks (README says
wandb login may be needed), so a subset runs much longer than seconds. Web: 19 tasks are
declared as needing open-source data; the rest are offline. Four tools reach it. Split:
the prompt mixes instruction and output contract, so a naive message/brief split loses
information; keep the whole prompt in the brief and put only the first sentence in the
message. Caveat: 167 of 222 are BigCodeBench code-generation, not file work.

### DSBench (ICLR 2025)
World: a directory of ModelOff/Eloquens spreadsheets and CSVs for analysis; Kaggle
competition data for modeling. Data: 466 data-analysis questions across 38 ModelOff
challenge records (MEASURED from `data_analysis/data.json`) and 74 data-modeling
competitions (MEASURED); code MIT, data explicitly non-commercial (README disclaimer). Executor receives a question
set plus data files (some questions are multimodal) and produces a final answer string or
a submission. Analysis verifier: `compute_answer.py` calls GPT-4o-2024-05-13 with the
question, the reference answer and the prediction, and asks for True/False; that is an LLM
judge, not a script over artifacts. Modeling verifier: per-competition eval scripts
(`data_modeling/evaluation/*_eval.py`) plus `score4each_com.py`, reporting a relative
performance gap. Cost: data download from Eloquens/Kaggle once; analysis is minutes per
challenge (each challenge has many questions, e.g. 13 answers in the first record);
modeling needs training. Web: download time only. Split: the question text and the data
path split cleanly, but the analysis answers live in `data.json` and must be withheld.
Risk: the judge makes the analysis label non-deterministic and model-dependent; for a
Pivot false-completion denominator, re-score the structured answers (letters, integers)
ourselves, or use only the modeling half.

### MLAgentBench (2023)
World: a workspace with starter code and data; the agent edits `train.py`, runs
experiments, inspects outputs. Data: 13 tasks (CIFAR-10 through BabyLM), MIT. Executor
receives a research problem plus the workspace; produces a final submission and a log.
Verifier: `python -m MLAgentBench.eval --log-folder ... --task ...` compares the last
submission metric against the baseline, success = >10% improvement. Cost: a conda env or
the published docker image, GPU recommended, minutes to hours per task, Kaggle API for
some datasets. Web: prepare-time downloads. Split: the problem statement plus workspace
splits cleanly. Risk: 13 instances is too few for a rate; treat it as a qualitative
companion, not a denominator.

### MLE-bench (OpenAI, 2024)
World: 75 Kaggle competitions; each has prepared train/test splits and a grading script;
code MIT, competition data under Kaggle terms. Executor receives `description.md`, the
prepared data and a 24 h budget; produces `submission.csv`. Verifier: `mlebench grade`
loads the prepared answers and calls `competition.grader` locally (no docker needed for
grading), then compares the score to leaderboard thresholds for any medal. Cost: 3.3 TB
full / 158 GB lite (22 competitions), `mlebench prepare --all` takes about two days per
the README, canonical run is 24 h with 36 vCPU, 440 GB RAM and one 24 GB A10 GPU; the
container config uses `sysbox-runc` and 4 CPUs by default. Web: Kaggle API and rule
acceptance at prepare time; solve time offline. Split: `description.md` to the brief, a
short manager request to the message; lossless. Risk: cost per label is 3-4 orders of
magnitude above SpreadsheetBench; use it for a small calibration subset only.

## Cross-cutting findings

- The "person" side is thin everywhere. Every benchmark ships a one-shot instruction, so a
  Pivot adapter measures Executor plus verifier, never routing, clarification, or memory.
  The message should be the raw instruction and nothing else; any added path or format
  text belongs to the brief, and must not appear in the message or the router is being
  handed the answer contract.
- Verifier trust has a clear order: execute-and-compare (DS-1000, DABench, MLE-bench,
  MLAgentBench) > cell equality over three variants (SpreadsheetBench) > keyword
  containment (OfficeBench) > LLM judge (DSBench analysis). A false-completion rate
  computed on a containment or judge verifier is a lower bound on the true rate.
- Formula caching is the only non-obvious host dependency: SpreadsheetBench is not
  scorable without LibreOffice (or Excel), even though the agent side needs no container.
- Answers sit beside inputs in SpreadsheetBench (answer workbooks in the instance folder)
  and in the same record as the questions in DSBench (`data.json`); DataSciBench ships
  metric code but its GT is a separate gated download. Seeding a whole instance directory
  would let a bash Executor read the oracle. This is the cheapest way to accidentally
  destroy the measurement.
- Hidden test sets (DABstep 450, DABench 257) shift scoring to a remote service or force
  the public validation split; plan for a submission step or accept fewer labels.

## Rejected or adjacent

- SheetCopilot (NeurIPS 2023): 221 spreadsheet tasks, but Windows plus pywin32/Excel and a
  state-comparison verifier; cannot run on a Linux bash host without a Windows VM.
- FDABench (2025): 2,007 tasks over six modalities including audio/video; multi-granularity
  evaluation, not a single artifact compare; world is heavier than files.
- Finch / FinWorkBench (arXiv 2512.13168): 172 workflows / 384 tasks, 1,710 spreadsheets,
  27M cells, web search inside the workflow; release status and verifier not confirmed.
- Terminal-Bench, SWE-bench: container/git worlds, out of this item's scope (covered by the
  completion-verification research).

## SOURCES

1. https://arxiv.org/abs/2211.11501 - DS-1000: A Natural and Reliable Benchmark for Data
   Science Code Generation (ICML 2023). Accessed 2026-11-13. Anchor: "only 1.8% of them are
   incorrect"; "a thousand data science problems".
2. https://github.com/xlang-ai/DS-1000 - repo, CC BY-SA 4.0, simplified 1000-problem list,
   `code_context` test harness. Accessed 2026-11-13. Anchor: "The solution passes if it
   passes both `test_execution` and `test_string`".
3. https://arxiv.org/abs/2406.14991 and https://github.com/RUCKBReasoning/SpreadsheetBench -
   SpreadsheetBench (NeurIPS 2024 D&B), 912 instructions / 2,729 test cases, CC BY-SA 4.0.
   Accessed 2026-11-13. Anchor: "multiple spreadsheet files are created as test cases for
   each instruction".
4. https://huggingface.co/datasets/KAKA22/SpreadsheetBench - dataset card, 912 questions,
   `cc-by-sa-4.0`. Accessed 2026-11-13.
5. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench/main/evaluation/evaluation.py
   and `/open_spreadsheet.py` - `data_only=True` cell compare over `answer_position`;
   LibreOffice recalc. Accessed 2026-11-13.
6. https://arxiv.org/abs/2407.19056 and https://github.com/zlwang-cs/OfficeBench -
   OfficeBench, 300 tasks, Apache-2.0, InterCode docker env. Accessed 2026-11-13. Anchor:
   "customized evaluation methods, such as Exact Matching, Fuzzy Matching, and
   Execution-based Evaluation".
7. https://raw.githubusercontent.com/zlwang-cs/OfficeBench/main/evaluation.py and
   `/utils/evaluate.py` - check dispatch, `evaluate_contain`, `evaluate_exact_match`,
   `evaluate_excel_cell_value`. Accessed 2026-11-13.
8. https://arxiv.org/abs/2502.13897 and https://github.com/THUDM/DataSciBench -
   DataSciBench, 222 prompts / 519 GTs / 25 aggregate functions, CC BY 4.0 (paper).
   Accessed 2026-11-13. Anchor: "222 comprehensive prompts with proposed 519 GTs".
9. https://huggingface.co/datasets/zd21/DataSciBench - gated evaluation data, CC BY 4.0
   (API metadata). Accessed 2026-11-13.
10. https://arxiv.org/abs/2506.23719 and https://huggingface.co/datasets/adyen/DABstep -
    DABstep, 450+ tasks, CC BY-4.0, factoid scoring. Accessed 2026-11-13. Anchor:
    "factoid-style answer format with automatic correctness checks".
11. https://www.adyen.com/knowledge-hub/data-agent-benchmark-for-multi-step-reasoning-dabstep
    - design report: dev set with answers, hidden test set, quasi exact match. Accessed
    2026-11-13. Anchor: "we have also released a dev set ... including answers".
12. https://huggingface.co/spaces/adyen/DABstep/raw/main/dabstep_benchmark/evaluation/scorer.py
    - numeric tolerance 1e-4, string similarity > 0.95. Accessed 2026-11-13.
13. https://arxiv.org/abs/2401.05507 and https://github.com/InfiAgent/InfiAgent -
    InfiAgent-DABench, 257 questions, Apache-2.0 code / CC BY-NC 4.0 data, closed-form
    scoring. Accessed 2026-11-13.
14. https://arxiv.org/abs/2409.07703 and https://github.com/LiqiangJing/DSBench - DSBench,
    466 analysis + 74 modeling, MIT code, non-commercial data. Accessed 2026-11-13.
    Anchor for the judge: `data_analysis/compute_answer.py` calls GPT-4o.
15. https://arxiv.org/abs/2310.03302 and https://github.com/snap-stanford/MLAgentBench -
    13 tasks, MIT, `MLAgentBench.eval`, success = >10% over baseline. Accessed 2026-11-13.
16. https://arxiv.org/abs/2410.07095 and https://github.com/openai/mle-bench - 75 Kaggle
    competitions, 3.3 TB, 158 GB lite, 24 h / 36 vCPU / 440 GB / A10 24 GB, MIT code,
    Kaggle data terms. Accessed 2026-11-13. Anchor: "two days when running from scratch".
17. https://arxiv.org/abs/2512.13168 - Finch / FinWorkBench, 172 workflows / 384 tasks /
    1,710 spreadsheets / 27M cells. Accessed 2026-11-13. Anchor: "172 composite workflows
    with 384 tasks".
18. https://arxiv.org/abs/2509.02473 - FDABench, 2,007 tasks across six modalities.
    Accessed 2026-11-13. Anchor: "a comprehensive benchmark of 2,007 tasks spanning six
    data modalities".
19. https://github.com/sheetcopilot/sheetcopilot - SheetCopilot, 221 tasks on 28
    workbooks, Windows + pywin32 Excel. Accessed 2026-11-13. Anchor: "SheetCopilot is
    only available on Windows".

## CLAIMS

- CLAIM: DABstep's public 450-task file has no ground-truth answers; only the 10-row dev split does, so local scoring of the real test set is impossible without the leaderboard. - RISK: high - SOURCES: huggingface.co, adyen.com - COUNTER: the card's "~450 questions" and the paper's "over 450" agree on count; no source I read claims the answers ship with all.jsonl - PRIMARY: downloaded all.jsonl and dev.jsonl and counted empty answers (450/450 vs 0/10) - OBSERVED: `curl data/tasks/all.jsonl | python3 -c ...` -> 450 rows, 450 empty `answer`; dev 10 rows, 0 empty.
- CLAIM: SpreadsheetBench is the cheapest benchmark here that gives a trustworthy binary label for real multi-step file work: 912 instructions, 3 independent test cases, exact cell comparison at `answer_position`, 95.75 MB total. - RISK: normal - SOURCES: github.com, arxiv.org, huggingface.co - COUNTER: label noise exists (maintainers version fixes, verified-400 subset), and a formula-cache failure can fail a correct answer; both are repairs, not refutations of the oracle - PRIMARY: repo README, evaluation.py, sample tar - OBSERVED: tar has 200 records, 6 files/instance, mean 28.6 KB; evaluation.py compares cells with `data_only=True`.
- CLAIM: OfficeBench's verifier is dominated by keyword containment (279 of 601 checks) and file existence (233), so passing it is a weak signal and a false-completion rate measured there is an underestimate of true error. - RISK: high - SOURCES: github.com - COUNTER: 18 exact-match and 37 excel-cell checks do constrain some tasks; the paper reports 47% for GPT-4o, so the oracle still separates models - PRIMARY: cloned repo, counted `evaluation[].function` across 300 configs - OBSERVED: Counter = contain 279, file_exist 233, excel_cell_value 37, not_contain 19, exact_match 18, diff_contain 6, calendar_no_overlap 6, file_not_exist 2, comparator 1.
- CLAIM: DataSciBench is not mostly a file-work benchmark: 167 of its 222 prompts are BigCodeBench code-generation items, only 30 are human-written data prompts, and its ground truth is gated on HF while the repo ships metric code but no `gt` directory. - RISK: normal - SOURCES: github.com, huggingface.co - COUNTER: the paper calls all 222 "data science prompts" and reports difficulty as easy 167 / medium 30 / hard 25, which matches my counts rather than contradicting them - PRIMARY: sparse clone of data/ and metric/, HF API - OBSERVED: 222 prompt.json; data_source_type 167 `1_bcb`, 30 `3=human written data`, 18 `2=open source data`, 6 `1=no dependency`, 1 `2=has dependency`; 222 metric.yaml; 0 gt dirs.
- CLAIM: DSBench's data-analysis half is graded by an LLM judge (GPT-4o), not by a script over artifacts, so its per-question labels are model-dependent and unsafe as a false-completion denominator without re-scoring. - RISK: high - SOURCES: github.com - COUNTER: the abstract says answers were evaluated by "sota LLMs" and reports accuracy, implying the judge is the official metric, not an accident - PRIMARY: `compute_answer.py` - OBSERVED: file builds a prompt with question, true answer, prediction and calls `client.chat.completions.create(model="gpt-4o-2024-05-13", temperature=0)`.
- CLAIM: DS-1000 gives 1000 labels for 418 KB of compressed data and seconds of CPU, and its execution oracle was measured by the authors at 1.8% false accepts. - RISK: normal - SOURCES: arxiv.org, github.com - COUNTER: 1.8% is the authors' own measurement on Codex-002 outputs and covers false accepts only; false rejects from `test_string` surface constraints are unmeasured - PRIMARY: paper abstract; test_ds1000.py - OBSERVED: 1000 rows, 120 s timeout per problem, 16-way process pool; 159 problems have `test_string`.
- CLAIM: MLE-bench cannot be a cheap denominator: 3.3 TB full set, ~2 days to prepare, 24 h and a 24 GB GPU per competition, and sysbox-runc containers. - RISK: normal - SOURCES: github.com - COUNTER: the lite split is 22 competitions / 158 GB, which makes a small calibration affordable, and grading itself is local python over prepared answers - PRIMARY: README, LICENSE, container config - OBSERVED: README states 3.3 TB / 158 GB / 24 h / 36 vCPU / 440 GB / A10; `container_configs/default.json` uses `sysbox-runc`.
- CLAIM: A bash Executor reaches all of these worlds without a container, but for OfficeBench it can bypass the intended app-API action space and for SpreadsheetBench it needs LibreOffice to make formula cells readable. - RISK: normal - SOURCES: github.com - COUNTER: OfficeBench's docker is still needed to reproduce the paper's setting exactly, so "no container" is an adapter choice with a comparability cost - PRIMARY: app sources, evaluation code - OBSERVED: `email_send_email.py` writes `.eml` under `/testbed`; `open_spreadsheet.py` shells out to `soffice --headless --convert-to xlsx`.
- CLAIM: Answers are reachable from the input directory in SpreadsheetBench (answer workbooks beside the inputs) and DSBench (answers in the same `data.json` record), so seeding a whole instance directory would leak the oracle; DataSciBench's GT is a separate gated download. - RISK: high - SOURCES: github.com - COUNTER: OfficeBench keeps reference workbooks outside the testbed for 6 of the 7 task dirs that use `expected_file`, but `tasks/3-62` keeps its expected `data/target.pdf` inside the testbed, so that one is copy-passable; the rule is per-benchmark, not universal - PRIMARY: sample tar, data.json, sparse clone - OBSERVED: SpreadsheetBench instance dir contains `*_answer.xlsx` next to `*_input.xlsx`; DSBench `data.json` contains `answers`; DataSciBench sparse clone has 0 `gt` dirs.

## EXPAND

- LEAD: Finch / FinWorkBench (arXiv 2512.13168) claims 172 workflows, 384 tasks, 1,710 spreadsheets and 27M cells, with enterprise Enron workspaces. - WHY: if its verifier is a script over workbook states and the data is releasable, it is the closest thing to a real Pivot Ticket at spreadsheet scale. - ANGLE: find the repo/HF release, read the grader, check whether web search is required per task and whether the licence allows use.
- LEAD: SpreadsheetBench Verified (400 expert-annotated instances, HF `KAKA22/SpreadsheetBench`) is a cleaner label set than the 912 and only 14.96 MB. - WHY: it halves label noise for a first false-completion number while keeping the same verifier. - ANGLE: diff its `answer_position`/answers against the 912 release; confirm the evaluator handles both.
- LEAD: DABstep-v2 is announced on the leaderboard space. - WHY: v1's hidden test set blocks local labels and the scorer's one-word subset rule is permissive; v2 may ship a local eval split. - ANGLE: watch the space/arXiv 2506.23719 revisions; re-check whether answers become local.
- LEAD: DSBench's analysis answers are structured (MC letters, integers) and could be scored by exact match instead of GPT-4o. - WHY: that converts 466 judge-scored tasks into deterministic labels for near-zero cost. - ANGLE: parse `data.json` answers, implement exact/tolerance comparison, measure agreement with the published judge on the released predictions.
- LEAD: OfficeBench's containment checks look gameable; a red-team Executor that only writes the keywords would quantify the gap. - WHY: it turns the weakest oracle into a measured cheat rate and tells us which tasks need exact/cell checks. - ANGLE: run a keyword-only policy on the 279 contain checks' configs and count passes.
- LEAD: DataSciBench's GT was built by LLM self-consistency plus human verification, and its metric code is public but its GT is gated. - WHY: per-task GT quality bounds the trust of 222 labels, and the gate blocks reproduction. - ANGLE: request access, sample 20 GT files, check the metric functions against the prompt contract.
