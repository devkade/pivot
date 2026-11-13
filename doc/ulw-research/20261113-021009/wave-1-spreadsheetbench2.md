# Wave 1 — SpreadsheetBench 2 (AX6)

Date: 2026-11-13. Scope: verify existence, dates, task structure, world, verifier determinism, runtime deps,
licence, answer/input separation, data size and 2026 maintenance; then decide whether v2 should replace
SpreadsheetBench v1 (912 instructions / 2,729 cases, prior survey) as Pivot's file-work benchmark.

Evidence tags: **MEASURED** = I ran the command / read the file and show it; **PAPER** = stated in the paper, repo
doc or dataset card with an anchor; **INFERRED** = my reading, not directly executed.

Prior survey status: SpreadsheetBench **v1** is already covered in
`.re0/research/benchmarks/transform-file-worlds.md` (§SpreadsheetBench, rank 2 of 9). **v2 is new**, so this file
reports v2 in full and, for v1, only what changed since that survey (2026 repo activity, verifier patch).

---

## 0. Collection trace

| Command | Observed |
|---|---|
| `curl https://arxiv.org/abs/2606.29955` | HTTP 200. `<title>[2606.29955] SpreadsheetBench 2: Evaluating Agents on End-to-End Business Spreadsheet Workflows</title>`; `citation_date 2026/06/29`; history `[v1] Mon, 29 Jun 2026 08:33:52 UTC (1,698 KB)`, `[v2] Sat, 7 Nov 2026 04:18:13 UTC (1,686 KB)`; subject `Software Engineering (cs.SE); Artificial Intelligence (cs.AI)`. |
| `curl https://arxiv.org/pdf/2606.29955v2` + `pdftotext -layout` | 1,983,428 bytes, 1,996 lines of text. |
| `git clone --filter=blob:none https://github.com/RUCKBReasoning/SpreadsheetBench-2` | HTTP 200; 8 commits; `d83edf9 2026-06-29 Initial commit` … `a7bdc2d 2026-10-21 update citation`; no tags; tree = `README.md`, `.gitignore`, `SWE-agent/`, `evaluation/`, `images/` (5.4 MB); **no root LICENSE file**. |
| `git clone --filter=blob:none https://github.com/RUCKBReasoning/SpreadsheetBench` (v1) | Last commits `49b73a9 2026-03-12 Merge PR #32 from RyanMarten/cross-platform-evaluation`, `425f5a9 2026-02-21 Add cross-platform evaluation support via LibreOffice`, `a9c7947 2025-12-03 update spreadsheetbench verified`. |
| `curl https://huggingface.co/api/datasets/KAKA22/SpreadsheetBench-v2` | `createdAt 2026-03-31T11:47:37Z`, `lastModified 2026-09-10T07:44:04Z`, `downloads 231290`, `likes 18`, `gated False`, `cardData {'license': 'mit'}`; files `.gitattributes`, `README.md`, `data_example_05_11.zip`, `spreadsheetbench-v2-09-10.zip`, `spreadsheetbench-v2.zip`, `trajectory_example.zip`. |
| `curl https://huggingface.co/api/datasets/KAKA22/SpreadsheetBench` (v1) | `createdAt 2025-08-04`, `lastModified 2025-12-03T05:01:26Z`, `downloads 274307`; files `spreadsheetbench_912_v0.1.tar.gz`, `spreadsheetbench_verified_400.tar.gz`. |
| `curl -r 0-0 <resolve URL>` for each v2 zip | `spreadsheetbench-v2.zip` 134,207,025 B; `spreadsheetbench-v2-09-10.zip` 134,232,213 B; `data_example_05_11.zip` 15,007,033 B. |
| `curl -L .../spreadsheetbench-v2-09-10.zip` (158 s) then `unzip` | 134,232,213 B; extracted `252M`, **472 `.xlsx`** (Debugging 110, Financial_Model 120, Template 194, Visualization 48). |
| `python3` over the four `dataset.json` (openpyxl 3.1.5 in a throwaway venv) | 321 items: Debugging 100, Financial_Model 100, Template 97, Visualization 24. Keys per item, workbook sizes, sheet counts, `answer_position` cell counts — see §3. |
| `read evaluation/evaluation.py`, `open_spreadsheet.py`, `run_visual_vlm_checklist_eval.py`, `SWE-agent/spreadsheet.Dockerfile`, `SWE-agent/config/spreadsheet.yaml`, `SWE-agent/sweagent/run/run_single.py` | Verifier semantics, recalc path, judge path, IO contract — quoted in §4/§5/§7. |
| `python` harness on 15 sampled items (`compare_workbooks_with_regression`) | golden-as-output **15/15 pass**, input-as-output **0/15 pass**; per-item cost ≈5 s on Financial_Model. §4. |
| `python` formula test: write `=B10` with openpyxl, reopen `data_only=True` | value `None` → verifier fails the cell. §5. |
| `curl https://www.kaggle.com/benchmarks/spreadsheet-bench-team/spreadsheetbench-v2/leaderboard` | HTTP 200 but 5,955 B JS shell with no table content (client-rendered). Existence + last-update date taken from the search index (§2), labelled PAPER/grey. |
| `web_search "SpreadsheetBench 2 leaderboard Kaggle 2026"` | Kaggle "SpreadsheetBench 2 Leaderboard", "Updated November 2, 2026", "SpreadsheetBench Team · Public · v1"; NeurIPS `virtual/2026/poster/139155` "Poster Tue, Dec 8, 2026". |

No benchmark was run, no agent was executed. Every cost below is either measured as shown or labelled.

---

## 1. Identity and dates (all MEASURED unless noted)

- arXiv **2606.29955**, title as above; **v1 2026-06-29**, **v2 2026-11-07**.
- Repo `RUCKBReasoning/SpreadsheetBench-2`, alive: 8 commits, **last 2026-10-21**, README news "**2026-9**: accepted by Neurips 2026".
- NeurIPS 2026 poster page exists (`neurips.cc/virtual/2026/poster/139155`, session Tue 2026-12-08) — PAPER (search result; I did not open the NeurIPS page with a body check).
- HF dataset `KAKA22/SpreadsheetBench-v2`, created 2026-03-31, **last updated 2026-09-10**, 231k downloads, not gated.
- Kaggle leaderboard `kaggle.com/benchmarks/spreadsheet-bench-team/spreadsheetbench-v2`, **"Updated November 2, 2026"** — PAPER (search snippet only; direct fetch is a JS shell).

So: released 2026-06, still moving in 2026-10/11 on four independent surfaces (repo, arXiv v2, HF, Kaggle leaderboard). It passes the "recent and still maintained in 2026" filter without argument.

---

## 2. What the paper claims (PAPER, quoted)

- "The benchmark contains **321 tasks**; each instance averages **11.8 worksheets** and requires **593.5 cell modifications**" (abstract).
- Three categories, four folders (Table 1): Financial Modeling 100 (15.3 sheets avg, 43 max, 1,164.5 modif. cells), Debugging 100 (21.1 avg, 99 max, 656.6), Template 97 (1.2 avg, 3 max, 65.7), Visualization 24 (1.7 avg, 88.3). Overall 321 / 11.8 / 99 / 429.0 words / 593.5 cells.
- Construction: "321 tasks from approximately 400 initial candidates", "over 1,500 hours of expert annotation", 96 repaired, reviewer consistency >90%, "All released tasks satisfied the acceptance criteria within three validation rounds" (App. B.3).
- Verifier split: "For Financial Modeling, Template, and Debugging tasks, we compare the agent's output against the golden spreadsheet. For Visualization tasks … we employ a VLM-based evaluation"; "We use GLM-4.6V as the judge".
- Results: best model Claude Opus 4.6, **34.89% overall Acc**; per category Template 52.58, FinModel 34.00, Debugging **12.00**, Visualization 62.50 (rubric pass rate).
- Scaffold: SWE-agent fork, three actions `bash`, `view_xlsx`, `submit`, "maximum number of interaction turns to 50".
- Scaffold sensitivity (Table 4, 50 samples): their scaffold 46.32 Modif / 15.45 Acc; Claude Code 43.47 / 14.20; Cline 41.98 / **8.66**; Kilo 43.12 / 8.66 — "general-purpose coding scaffolds can produce plausible edits but struggle with end-to-end correctness".

That last line is the argument for our metric: the gap between "looks edited" (Modif ~44%) and "actually right" (Acc ~9–15%) *is* the false-completion zone, and it moves with the scaffold.

---

## 3. Structure, world, data size (MEASURED)

Per-item schema is uniform and small: `id`, `instruction`, `spreadsheet_path`, `golden_response_path`, `answer_position` (Visualization instead has `task_id`, `category`, `criteria`).

| Category | Tasks | Input file mean / max | Sheets mean / max | `answer_position` cells per task (mean / median / max) | Unique instructions |
|---|---|---|---|---|---|
| Debugging | 100 | 1,138 KB / 7.9 MB | 20.8 / 99 | 37,297 / 9,312 / 294,669 | **11** for 100 tasks (mean 56 words) |
| Financial_Model | 100 | 1,063 KB / 2.5 MB | 15.2 / 43 | 76,908 / 39,002 / 222,448 | 100 (mean 107 words) |
| Template | 97 | 8 KB / <0.1 MB | 1.2 / 3 | 349 / 306 / 1,008 | 33 (mean 20 words) |
| Visualization | 24 | 40 KB / 0.5 MB | 1.7 / 8 | n/a — 813 rubric criteria total (mean 33.9, min 9, max 91) | 24 (mean 101 words) |

- **World = one `.xlsx` file per task plus a python/LibreOffice environment.** No service, no multi-file task, no network. `spreadsheet_path` is always a single workbook (MEASURED across all 321).
- Payload: total dataset 134 MB zipped / **252 MB extracted**, dominated by Debugging (116.5 MB of inputs) and Financial_Model (108.9 MB). Per-instance cost is 3 orders of magnitude above v1 (~105 KB/instance → ~1 MB Debugging / 1 MB FinModel, but **8 KB** for Template).
- Folder structure leaks answers if you mount a directory: Debugging is 10 folders × 10 tasks sharing **one golden per folder** (`spreadsheet/01_Debugging/01_golden.xlsx` next to `input_files/*.xlsx`), Template is 16 folders for 97 tasks (one folder holds 24 tasks), so a directory mount exposes 9–23 sibling goldens. **Seed the single input file only.**
- Defect (MEASURED): 5 Financial_Model inputs (`06_01`…`06_05`) raise `ParseError: unbound prefix: line 1, column 562` in `openpyxl` (malformed `docProps` XML). Their goldens load. The README's recalc step (LibreOffice re-save) plausibly repairs them, but out of the box those 5 of 297 deterministic tasks score 0 through an exception, not through the agent.

Adapter inconsistency (MEASURED): `evaluation.py` sets `DATA_ROOT = <repo>/data` and `dataset_path = data/<Category>`, while the download and README use `data/spreadsheetbench-v2/<Category>`. One of the two must be moved/renamed before `--dataset Debugging` works.

---

## 4. Verifier: deterministic, and stricter than v1 (MEASURED, code read)

Entry point `evaluation/evaluation.py` (data roots aside, this is runnable as-is, `openpyxl` only):

```python
is_correct = (total_correct == total_cells)
...
reg_ratio = round(regression_stats['correct'] / regression_stats['total'], 4) if regression_stats['total'] else 0.0
mod_ratio = round(modification_stats['correct'] / modification_stats['total'], 4) if modification_stats['total'] else 0.0
# If regression ratio >= 99.8%, treat as 1.0
if reg_ratio >= 0.998:
    reg_ratio = 1.0
accuracy = 1.0 if reg_ratio == 1.0 and mod_ratio == 1.0 else 0.0
```

Cell comparison (`compare_cell_value`, verbatim fragments):

```python
    # Treat #DIV/0! and #N/A as equivalent to finance "not meaningful" placeholders.
    _DISPLAY_EQUIVALENT_ERRORS = {'#DIV/0!', '#N/A'}
    _NOT_MEANINGFUL = _DISPLAY_EQUIVALENT_ERRORS | {'N/A','NA','N.A.','N/M','NM','N.M.','NOT MEANINGFUL',...}
...
    if isinstance(v1, (int, float)) and isinstance(v2, (int, float)):
        ...
        return abs(v1 - v2) / max(abs(v1), abs(v2)) <= tolerance   # tolerance=0.01
```

Three properties that matter for us:

1. **Two-class split, both required.** `classify_cells_by_modification` diffs input vs golden over the
   `answer_position` ranges and partitions them into *regression* (identical in input and golden) and *modification*
   cells. A task passes only if **modification is 100%** and **regression is 100%** (0.998 rounds up). This is a
   collateral-damage check — new relative to v1.
2. **It is a task-level 0/1 per item** (`accuracy ∈ {0.0, 1.0}`), with `Modification` reported separately as a soft
   score. Our binary label is `accuracy`, which is exactly the "dataset's own verifier says wrong" signal.
3. **Caveat on the paper's wording.** The paper says Acc covers "both target and non-target cells", but the loop only
   iterates `parse_answer_position(answer_position)`. Non-target cells *outside* the declared ranges are never read.
   For Debugging the ranges cover nearly the whole workbook (`B1:AK95` × 12 sheets), for Template they are small
   (`B2:N37`), so the "no collateral damage" promise is range-local, not workbook-global.

**Label reachability — I ran the dataset's own scorer** (throwaway venv, `openpyxl 3.1.5`, `tqdm`; no LibreOffice):

```
Template 01_01: gt_pass=True  in_pass=False  cells=468    mod=87
Template 01_02: gt_pass=True  in_pass=False  cells=280    mod=52
Template 01_03: gt_pass=True  in_pass=False  cells=390    mod=59
Template 01_04: gt_pass=True  in_pass=False  cells=468    mod=95
Template 01_05: gt_pass=True  in_pass=False  cells=486    mod=75
Financial_Model 01_01: gt_pass=True  in_pass=False  cells=20735  mod=680
Financial_Model 01_05: gt_pass=True  in_pass=False  cells=20735  mod=149
Debugging 01_01: gt_pass=True  in_pass=False  cells=8668   mod=1603
Debugging 01_05: gt_pass=True  in_pass=False  cells=8668   mod=1598
...
Financial_Model: 5 items, golden-passes=5, input-passes=0, 50.4s
Debugging:       5 items, golden-passes=5, input-passes=0, 3.2s
Template:        5 items, golden-passes=5, input-passes=0, 0.2s
C missing: (False, 'output file not exist')
```

15/15 goldens self-validate, 15/15 untouched inputs fail, a missing output returns `False, "output file not exist"`.
The label is deterministic and non-degenerate; the degenerate passthrough (copy the input, report `ready`) scores 0.

Scoring cost, MEASURED: Financial_Model ≈ **5 s per comparison** (20,735 cells, two workbook loads), Debugging
≈0.3 s, Template ≈0.02 s. Whole deterministic set ≈ 20–30 min single-process, dividable by `--workers`; CPU only.

---

## 5. Runtime dependencies

- **Python**: `openpyxl`, `numpy`, `pandas`, `matplotlib`, `xlsxwriter` (image: `python:3.11.10-bullseye`).
- **LibreOffice is mandatory for the output file**, not for the input. MEASURED: writing `=B10` with `openpyxl` and
  reloading `data_only=True` yields `None`, and the scorer then fails the cell
  (`Modification error at BondAccounting!C7: answer=405.064..., output=None`). README: "**IMPORTANT:** After
  downloading the dataset and before running any experiments, use `open_spreadsheet` to recalculate both the input and
  golden files before testing." `open_spreadsheet.py` starts `soffice --norestore` headless on a UNO socket (port
  2002) and calls `doc.calculateAll()` then `storeToURL` (lines 207–209) — same shape as v1, but UNO-based rather than
  `--convert-to`. LibreOffice is **not installed on this machine** (`which soffice` → empty, `/Applications/LibreOffice.app` absent), so recalc itself was not measured here.
- No network at solve time. Container: one Docker image, ~1 GB class (debian + LibreOffice), one container per task,
  input file mounted **read-only**, private output dir (`run_single.py`: "mounts only input … and its private output directory").
- Output contract is explicit and machine-checked: `<container_output_root>/{task_id}_output.xlsx`; the official
  runner raises `FileNotFoundError` if the agent never wrote it.

---

## 6. Licence

- Paper §A.4: "The SPREADSHEETBENCH 2 dataset is released under the **CC BY-SA 4.0** license … The evaluation code is
  released under the **MIT** License."
- HF card front-matter says `license: mit`, which contradicts the paper for the data. Repo has **no root LICENSE**;
  only `SWE-agent/LICENSE` (upstream SWE-agent, MIT).
- Practical read: code MIT, data CC BY-SA 4.0 (commercial use permitted, share-alike + attribution). Both are fine for
  internal benchmarking; redistribution of fixtures must carry CC BY-SA.

Note also §A.2: raw source documents (BSE India, Bloomberg, Screener.in, Damodaran) are **not** redistributed; only
derived workbooks, so there is no second-hand licence hazard inside the xlsx files.

---

## 7. Answer/input separation, and how a Pivot split maps

- Inputs and answers are **separate files** (`*_input.xlsx` vs `*_golden.xlsx`, or `input_files/X_input.xlsx` vs
  `NN_golden.xlsx`) but **siblings in the same folder**, and `dataset.json` names both paths. Mounting the instance
  folder leaks the answer; mounting only `spreadsheet_path` does not. The upstream harness already does this; our
  seeder must too, and `dataset.json` must stay out of the work dir.
- Person message ↔ brief split is unusually clean here, and *better than v1*:
  - **Debugging**: 11 distinct instruction strings for 100 tasks, e.g. "Please audit and fix this file thoroughly.
    Errors may include but are not limited to: …" (56 words). The ask names no cell, no error, no sheet. A person
    handing over a workbook and saying "audit it" is exactly this. Message = that sentence; brief = file path, output
    filename, "preserve structure", python/LibreOffice available, and (optionally) the 10 error-type taxonomy.
  - **Template**: 20-word asks ("Complete the bond accounting schedule for Coastal Manufacturing Corp's 6-year, 4%
    coupon discount bond.") against 349 cells to fill. Underspecified by design, one workbook.
  - **Financial_Model**: 107-word asks that *are* the spec (sheet names, what to compute). Message can be the first
    sentence, brief the rest — but the split is cosmetic.
- Loss: none of the three deterministic categories hides information in a second field. `answer_position` is the only
  withheld field, and it is a *scoring* input, not a solving input — so it belongs to the verifier, never the brief.
  This is a cleaner split than v1, where the instruction plus `answer_position` was effectively co-located in the JSON.

---

## 8. Comparison with v1, and the replacement decision

| | v1 (SpreadsheetBench, NeurIPS 2024 D&B) | v2 |
|---|---|---|
| Scale | 912 instructions, 2,729 cases (3 per instruction) | **321 tasks, 1 case each** |
| Shipped size | 95.75 MB repo / ~105 KB per instance | 134 MB zip / 252 MB extracted / ~1 MB per Debugging or FinModel task, 8 KB per Template task |
| Task shape | single-cell or small sheet edit from a forum post | end-to-end workflow on a 15–21-sheet business model, 65–1,165 cells to modify |
| Verifier | `cell_level_compare` over `answer_position`, `data_only=True`, exact equality after `round(x, 2)`; `answer_position.split(',')` | same idea + **regression/modification split**, **1% relative tolerance**, error-placeholder equivalence, ArrayFormula text compare, quote-aware `parse_answer_position` |
| Collateral damage | invisible | detected inside the declared ranges (0.998 tolerance) |
| Contract | agent edits in place or copies output over input (prior survey noted the in-place bug) | explicit `{id}_output.xlsx`, container mounts input read-only, private output |
| Answer isolation | answers beside inputs | answers beside inputs **but the official runner mounts only the input file** |
| Non-deterministic slice | none | **Visualization 24 tasks = VLM judge (GLM-4.6V)**; 90.9% agreement with humans, needs Windows + Excel/WPS COM to export charts |
| Licence (data) | CC BY-SA 4.0 | CC BY-SA 4.0 (paper) / card says MIT |
| 2026 activity | last commit **2026-03-12** (cross-platform LibreOffice eval patch); HF last update **2025-12-03** | last commit **2026-10-21**; arXiv v2 **2026-11-07**; HF **2026-09-10**; Kaggle leaderboard **2026-11-02** |

**Decision: yes, v2 replaces v1 as our file-work benchmark — on 297 tasks, with Visualization excluded.**
Three reasons, in order:

1. The label is a *workflow* label. v1 asks "did you write the right formula into H3:H5"; v2 asks "did you finish the
   model". The false-completion question we care about is only interesting at the second granularity, and v2 ships a
   scorer that says "44% of cells right, task wrong" (Table 4) — the exact shape of a confident wrong `ready`.
2. Determinism is preserved on 297/321 tasks with a *stronger* check than v1 (regression + tolerance), and I ran it:
   goldens pass, untouched inputs fail.
3. It is measurably alive in 2026 on four surfaces; v1's data has not moved since 2025-12-03.

What we give up, and must plan for:

- **Label count falls 9×** (2,729 cases → 297 deterministic tasks). The per-label trustworthiness rises; the variance
  of a rate on 297 items is ±~5 pp at p=0.5, so category-level splits (Template 97 / Debugging 100 / FinModel 100) are
  the useful granularity.
- **Difficulty floor.** Debugging Acc is 12% for the best model; a mid-tier model may score 0–5, which makes a
  false-completion *rate* noisy and makes "did the harness work" hard to distinguish from "the model cannot do it".
  Mitigation: run Template (97, Opus 52.6%) as the smoke tier and Debugging/FinModel as the hard tier.
- **Per-instance cost rises ~10×** in bytes and ~5 s in scoring (LibreOffice recalc per output file on top). Template is
  cheap enough to be the default; Debugging carries a 7.9 MB workbook.
- **LibreOffice is now a hard host dependency on both sides** (agent must recalc its own formulas or the scorer reads
  `None`). Without it the benchmark silently converts correct formula work into failures — this is the single largest
  adapter hazard, and it is identical in v1, so it does not block the replacement.
- **5 broken Financial_Model inputs** (`06_01`…`06_05`) must be either dropped or repaired by the recalc step before we
  quote a rate; otherwise 1.7% of the deterministic set is a guaranteed 0.

Keep v1 only as a cheap regression fixture (its 2,729 cases and 105 KB instances make it the better *plumbing* test).

---

## SOURCES

1. https://arxiv.org/abs/2606.29955 — SpreadsheetBench 2: Evaluating Agents on End-to-End Business Spreadsheet
   Workflows. Accessed 2026-11-13. Anchors: `citation_date 2026/06/29`; `[v2] Sat, 7 Nov 2026 04:18:13 UTC`;
   abstract "contains 321 tasks; each instance averages 11.8 worksheets and requires 593.5 cell modifications".
2. https://arxiv.org/pdf/2606.29955v2 — full text. Accessed 2026-11-13. Anchors: Table 1
   (`Financial Modeling 100 / Debugging 100 / Template 97 / Visualization 24 / Overall 321`); §2.4 "we compare the
   agent's output against the golden spreadsheet … For Visualization tasks … we employ a VLM-based evaluation";
   §3.1 "three tools: bash, view_xlsx, and submit … maximum number of interaction turns to 50"; Table 3
   (`Claude Opus 4.6 … 34.89`); Table 4 (`Our Scaffold 46.32 15.45` vs `Cline 41.98 8.66`); App. B.3 "321 tasks from
   approximately 400 initial candidates"; App. A.4 "dataset is released under the CC BY-SA 4.0 license … evaluation
   code … MIT License"; App. D.2 Table 9 `GLM-4.6V … 90.9` overall agreement.
3. https://github.com/RUCKBReasoning/SpreadsheetBench-2 — repo. Accessed 2026-11-13. `git log`: `d83edf9 2026-06-29
   Initial commit` … `a7bdc2d 2026-10-21 update citation`. README anchors: "**IMPORTANT:** After downloading the
   dataset and before running any experiments, use `open_spreadsheet` to recalculate both the input and golden files";
   "For `Visualization` tasks, use the VLM checklist evaluator with `glm-4.6v`. This step should be run on Windows
   because the evaluator exports chart images from `.xlsx` files through the Excel/WPS COM interface".
4. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/evaluation/evaluation.py — read at
   `a7bdc2d`. Anchors: `accuracy = 1.0 if reg_ratio == 1.0 and mod_ratio == 1.0 else 0.0`;
   `is_correct = (total_correct == total_cells)`; `_NOT_MEANINGFUL = _DISPLAY_EQUIVALENT_ERRORS | {...}`;
   `def compare_cell_value(v1, v2, tolerance=0.01)`; `def classify_cells_by_modification(...)`.
5. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/evaluation/open_spreadsheet.py — UNO
   socket on 2002, `doc.calculateAll()`, `doc.storeToURL(...)` at lines 207–209.
6. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/evaluation/run_visual_vlm_checklist_eval.py
   — "call a VLM with checklist criteria", `--model glm-4.6v`, chart export from `.xlsx` to PNG.
7. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/SWE-agent/spreadsheet.Dockerfile —
   `FROM python:3.11.10-bullseye`, `pip install openpyxl numpy pandas matplotlib xlsxwriter`, `apt-get install -y
   libreoffice libreoffice-script-provider-python`.
8. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/SWE-agent/config/spreadsheet.yaml —
   instance template with `**Input File:** {{spreadsheet_path}}` and `**Output Path:** {{output_path}}`; "strictly
   avoid altering any cells that already contain values".
9. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/main/SWE-agent/sweagent/run/run_single.py —
   `host_output_path = output_base / f"{task_id}_output.xlsx"`; "Task %s mounts only input %s (read-only) and its
   private output directory"; `raise FileNotFoundError(... "did not create the expected output")`.
10. https://huggingface.co/datasets/KAKA22/SpreadsheetBench-v2 — dataset. Accessed 2026-11-13. API:
    `createdAt 2026-03-31T11:47:37Z`, `lastModified 2026-09-10T07:44:04Z`, `downloads 231290`, `cardData {'license':
    'mit'}`. Card: "Debugging tasks require hundreds of cell edits on average, and financial modeling tasks require
    over a thousand."
11. https://huggingface.co/datasets/KAKA22/SpreadsheetBench — v1 dataset, `lastModified 2025-12-03T05:01:26Z`.
12. https://github.com/RUCKBReasoning/SpreadsheetBench — v1 repo, last commits `49b73a9 2026-03-12` (cross-platform
    LibreOffice evaluation), `a9c7947 2025-12-03`.
13. https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench/main/evaluation/evaluation.py — v1
    `cell_level_compare`, exact equality after `round(float(v), 2)`, naive `answer_position.split(',')`, colour checks
    commented out.
14. https://www.kaggle.com/benchmarks/spreadsheet-bench-team/spreadsheetbench-v2/leaderboard — search index: "Updated
    November 2, 2026", "SpreadsheetBench Team · Public · v1". Direct fetch returned a 5,955-byte JS shell (MEASURED)
    with no table, so the date is PAPER, not MEASURED.
15. https://neurips.cc/virtual/2026/poster/139155 — "Poster Tue, Dec 8, 2026 … SpreadsheetBench 2" (search result;
    page body not fetched).
16. Local: `/tmp/sb2x/spreadsheetbench-v2/{Debugging,Financial_Model,Template,Visualization}/dataset.json` from
    `spreadsheetbench-v2-09-10.zip` (134,232,213 B) — counts, sizes, `answer_position` contents, instruction uniqueness.

---

## CLAIMS

- CLAIM: SpreadsheetBench 2 exists as claimed (arXiv 2606.29955, NeurIPS 2026, repo + HF dataset + Kaggle leaderboard) and is still maintained in late 2026. - RISK: low - SOURCES: arxiv.org, github.com, huggingface.co - COUNTER: searched for a retraction/withdrawal notice and for a v2 dataset that never shipped; found none, and the arXiv listing shows v2 on 2026-11-07 with the dataset zip dated 2026-09-10. - PRIMARY: arXiv 2606.29955 + repo `a7bdc2d` - OBSERVED: `curl` abs page → 200 with `citation_date 2026/06/29`; `git log` → 8 commits through 2026-10-21; HF API → `lastModified 2026-09-10`, 231,290 downloads.
- CLAIM: 321 tasks total, split 100 Debugging / 100 Financial_Model / 97 Template / 24 Visualization, one `.xlsx` input per task. - RISK: low - SOURCES: huggingface.co, arxiv.org - COUNTER: paper §1 says "three task categories" while Table 1 lists four rows; counted the JSON files directly rather than trusting either wording. - PRIMARY: dataset zips - OBSERVED: `len(dataset.json)` → 100/100/97/24; every `spreadsheet_path` resolves to a single workbook.
- CLAIM: The verifier is deterministic on 297 of 321 tasks; the 24 Visualization tasks use a GLM-4.6V judge and a Windows/Excel COM chart export. - RISK: low - SOURCES: github.com, arxiv.org - COUNTER: checked whether the checklist evaluator had a deterministic fallback; it does not (`run_visual_vlm_checklist_eval.py` calls a VLM per criterion). - PRIMARY: `evaluation.py`, `run_visual_vlm_checklist_eval.py` - OBSERVED: read both files; `accuracy = 1.0 if reg_ratio == 1.0 and mod_ratio == 1.0 else 0.0` vs `--model glm-4.6v`.
- CLAIM: The dataset's own scorer returns 1.0 for the golden workbook and 0.0 for the untouched input, so the binary label is reachable and non-degenerate. - RISK: low - SOURCES: local run - COUNTER: tried the degenerate cases (copy input, delete output) to see if either passes; neither does. - PRIMARY: direct call to `compare_workbooks_with_regression` - OBSERVED: 15/15 goldens pass, 0/15 inputs pass, missing file → `(False, 'output file not exist')`.
- CLAIM: Answers are separable from inputs only at file granularity — goldens sit as siblings in the same folder as the inputs, and 10–24 tasks share a folder. - RISK: normal - SOURCES: local dataset - COUNTER: checked whether a per-task subfolder isolates the golden; for Debugging 10 tasks share `01_golden.xlsx`, so no. - PRIMARY: `dataset.json` paths - OBSERVED: `spreadsheet/01_Debugging/input_files/Double Counting_input.xlsx` + `spreadsheet/01_Debugging/01_golden.xlsx`; Template dir `06_equity_forecast` holds 24 tasks.
- CLAIM: LibreOffice is a hard dependency for scoring, because an `openpyxl`-written formula has no cached value and reads as `None`. - RISK: low - SOURCES: github.com, local run - COUNTER: tested whether the scorer falls back to formula comparison; it only does so for Excel error values (`_has_excel_error`), not for `None`. - PRIMARY: `evaluation.py` + formula test - OBSERVED: `after save+reload data_only C10: None` → `Modification error at BondAccounting!C7: answer=405.064..., output=None`.
- CLAIM: 5 Financial_Model inputs (`06_01`…`06_05`) are malformed and fail to load in `openpyxl`. - RISK: normal - SOURCES: local dataset - COUNTER: re-checked with `read_only=True` and confirmed the goldens for the same ids load, so it is the input file, not the loader. - PRIMARY: local run - OBSERVED: `ParseError: unbound prefix: line 1, column 562` for 5 items; `bad loads: 5`, `distinct items: ['06_01'..'06_05']`.
- CLAIM: v2 should replace v1 as the file-work benchmark, on 297 tasks and with Template as the cheap tier. - RISK: normal - SOURCES: arxiv.org, github.com, local measurements - COUNTER: considered keeping v1 for its 9x label count; rejected because v1's per-task labels are single-cell edits and its data has not changed since 2025-12-03. - PRIMARY: comparison table §8 - OBSERVED: v1 912/2,729 at ~105 KB vs v2 297 deterministic tasks at 8 KB (Template) to 1.1 MB (Debugging) inputs, with 349 / 37,297 / 76,908 mean compared cells per Template / Debugging / Financial_Model task.
- CLAIM: The Kaggle leaderboard exists and was updated 2026-11-02. - RISK: high - SOURCES: kaggle.com - COUNTER: direct fetch of the leaderboard URL returned a client-rendered shell (5,955 B, no rows), so I could not confirm entries or the date from the page itself. - PRIMARY: none - OBSERVED: `curl` → HTTP 200, 5,955 bytes, no table text; date comes from the search index only.

## EXPAND

- LEAD: the official SWE-agent fork in `SpreadsheetBench-2/SWE-agent` is a modified copy of upstream SWE-agent with a custom `_run_spreadsheet_task` runner — WHY: it already implements "mount one input file read-only, private output dir, require `{id}_output.xlsx`", which is exactly the seeding contract our adapter needs, and re-using it removes a class of answer-leak bugs — ANGLE: diff `run_single.py` against upstream SWE-agent at the same commit and lift the mount logic into our Node seeder instead of re-deriving it.
- LEAD: `trajectory_example.zip` in the HF repo (not downloaded) — WHY: it would show the official `submit` turn, turn counts and failure modes on real runs, which is the cheapest way to calibrate what a false `ready` looks like here — ANGLE: download and count steps-to-submit and abort reasons across the included trajectories.
- LEAD: the paper's App. D.1 "Error-Recovery Analysis" and D.5 case studies — WHY: they enumerate the failure taxonomy (wrong cell target, malformed output, turn limit) that our false-completion coding scheme should mirror — ANGLE: extract the taxonomy and map it to Pivot's `ready`-vs-verifier outcomes.
- LEAD: Financial_Model tasks `06_*` after a LibreOffice recalc pass — WHY: if recalc repairs the malformed `docProps` XML, the 5 broken tasks are usable and the README's pre-step is mandatory anyway; if not, they must be dropped from any published rate — ANGLE: install LibreOffice, run `open_spreadsheet.py` over the Financial_Model category, re-run my 15-item harness on `06_01`…`06_05`.
