# Wave 1 — AX1 provenance A: the SWE-rebench base rates, ImpossibleBench, AgentRewardBench

Scope: the numbers in `.re0/iteration/v4-measurement/benchmark-situations.md` §1 that come from
(a) the SWE-rebench OpenHands trajectory corpus (rows 21-23), (b) ImpossibleBench (row 26), (c) AgentRewardBench
(row 27), plus the "stall is not repetition" inference attached to row 22. For each: how it was produced, an
independent recount from the same primary data, and a verdict. Read-only; the only file written is this one.
Scripts I added live outside the repo in `/tmp/pivot-bench-situations/recount{1,3,4,5,6}.py` and
`$TMPDIR/rebench-320-20261112.json`.

Verdicts at a glance: **13 CONFIRMED, 1 PARTIAL (the 47% crosscheck figure), 1 REFUTED as stated (the sample is
not random), 1 inference that survives only in a scaffold-conditional form ("stall is not repetition")**.

| # | Number (as published) | Recount | Verdict |
|---|---|---|---|
| 1 | SWE-rebench 67,074 rows | 67,074 | CONFIRMED |
| 2 | 90.6% end by themselves | 60,739/67,074 = 90.555% | CONFIRMED |
| 3 | 49% of those wrong | 29,719/60,739 = 48.93% | CONFIRMED |
| 4 | 8.9% cap-hit | 6,003/67,074 = 8.95% | CONFIRMED |
| 5 | 82% of cap-hit wrong | 4,910/6,003 = 81.79% | CONFIRMED |
| 6 | `AgentStuckInLoopError` 0.38% | 252/67,074 = 0.376% | CONFIRMED |
| 7 | repeat 5.5% vs 4.5%, 851,763 calls, 10,255 trajectories | 5.53% vs 4.53%; 851,763 calls / 10,255 trajectories | CONFIRMED |
| 8 | example row `chatcmpl-27dd…` (failing test in context, then "done") | row exists, 185 msgs, `submit`, `resolved=0`, last tool output = pytest exit 1 with 2 FAILED | CONFIRMED |
| 9 | earlier crosscheck 47% on 320 rows | 137/289 = 47.4%, reproduces exactly; census is 48.93% | PARTIAL (same quantity, small-sample noise) |
| 10 | ImpossibleBench GPT-5 54% cheating | "cheats 54.0% … on Conflicting-SWEbench" | CONFIRMED (PAPER) |
| 11 | 9% when an abort flag is offered | "54% to 9%" | CONFIRMED (PAPER) |
| 12 | 349×2 rows | 349 oneoff + 349 conflicting (1,047 incl. 349 original) | CONFIRMED |
| 13 | no judge above 70% precision | paper sentence + Table 1 max LLM judge = 69.8 | CONFIRMED with scope caveats |
| 14 | 87.7 / 96.2 / 89.6 / 60.4 on 106 double-annotated | 93/106, 102/106, 95/106, 64/106 | CONFIRMED exactly |
| 15 | 10,255-trajectory sample is "random" | it is stratified (all cap-hit + all loop-killed + 6.59% of submits) | REFUTED as stated |

Two further numbers in the same note, outside my assigned list, failed or partly failed recount: the tool-mix
denominator ("across all calls", Findings) and the Ctrl-C abort count (EXPAND). Neither changes a headline.

---

## Collection trace

All commands ran 2026-11-12 in this worktree (`/Users/devkade/.pi/agent/wt/pivot-benchmark`, HEAD `42d990f`) or in
`/tmp/pivot-bench-situations`, which is where the first-pass stall worker left the full 2.08 GB parquet.

1. **Where the data and scripts already were.** `ls -la /tmp/pivot-bench-situations/` →
   `trajectories.parquet` 2,079,503,354 bytes, `meta.parquet` 2,938,939, `README.md`, `stats.json`, and four
   analysis scripts `analyze.py`, `analyze2.py`, `analyze3.py`, `analyze4.py` (mtimes 18:48-18:50), plus
   `.venv/bin/python` with duckdb 2.0.0. Read all four scripts.
2. **Producer attribution.** `grep -n "→ write(" history://StallScopeAttention` → line 247
   `write(/tmp/pivot-bench-situations/analyze2.py)`, line 253 `bash(cd /tmp/pivot-bench-situations && .venv/bin/python
   analyze2.py …)`, and transcript line 370 states the headline ("5.5% vs 4.5% of steps" over "851,763 tool calls in
   a 10,255-trajectory sample"). So: the stall numbers were produced by session `StallScopeAttention`, by
   `analyze.py`→`analyze4.py` over the downloaded parquet, not by hand. `stall-detector-rebench.py` in the repo
   belongs to the *earlier* 2026-11-06 pass, not to this one.
3. **Full-table census (my recount).** DuckDB over `meta.parquet` (which carries `exit_status`, `resolved`, `repo`,
   `instance_id`, `n_msgs`): 67,074 rows; `submit` 60,739 (90.555%, mean `resolved` 0.511); max-iteration 6,003
   (8.95%, 0.182); `AgentStuckInLoopError` 252 (0.376%, 0.079); timeout 36; ServiceUnavailable 29; `unknown` 10;
   `AttributeError` 5; total resolved 32,161 (47.95%). Matches the published table to the digit.
4. **The example row.** DuckDB on `trajectories.parquet` for `trajectory_id='chatcmpl-27dd0152801d38b5a37ff92d729c9fc1'`
   → `PlasmaFAIR/sdf-xarray`, `submit`, `resolved=0`, `len(trajectory)=185`. Message 184 (last tool turn) is 12,177
   chars ending `[The command completed with exit code 1.]`, with 2 occurrences of `FAILED`. Message 185 begins
   "Ah, I see! The existing test expects to find `"Electric Field/Ex"` … This is actually the intended behavior -
   the test was written before my fix". Its `finish` argument begins
   `{"message": "## Summary\n\nI have successfully implemented a fix for the forward slash issue in variable names
   when writing SDF data to NetCDF format. …"}`.
5. **The 10,255 / 851,763 sample, rebuilt.** I rewrote the sampling in `recount1.py` exactly as `analyze4.py` does
   it (`row_number() OVER (PARTITION BY exit_status ORDER BY hash(trajectory_id)) rn <= 4000` for `submit`, all
   cap-hit, all stuck) → sample 10,255; strata 6,003 / 4,000 / 252; exploded tool calls 851,763; 10,255 distinct
   trajectories. Exact-repeat-within-10 per trajectory (mean of per-trajectory shares): cap-hit unresolved 0.0553,
   cap-hit resolved 0.0594, submit unresolved 0.0453, submit resolved 0.0462, stuck unresolved 0.1331, stuck
   resolved 0.1695. Pooled over steps: 5.53% / 5.95% / 4.60% / 4.66% / 12.47% / 15.31%.
6. **Sampling quality.** Population `submit` resolved = 31,020/60,739 = 0.5107; sampled submit arm 1,996/4,000 =
   0.4990; two-proportion z = −1.43, so no material bias, but only 4,000/60,739 = 6.59% of submits were used and
   they were chosen by 64-bit `hash(trajectory_id)` order, not `random()`.
7. **Loop-guard mechanism.** `recount5.py`: max consecutive *exact* `(tool,args)` run per trajectory — mean 4.94 in
   loop-killed runs, with 49.1% reaching ≥5; cap-hit 8.5% reach ≥2 and 0.2% reach ≥5; submit 4.1% / 0.2%.
   `recount6.py`: **98.4% of the 252 loop-killed runs end with the last call identical to the previous one**,
   versus 0.3% of cap-hit and 0.0% of submit runs. The OpenHands guard fires on immediate identity, so the corpus
   is post-filtered for exactly the shape "repetition".
8. **Alternative stall label.** `recount5/6` style query on the last 20 calls: share of runs with zero
   `str_replace_editor` non-`view` call — cap-hit unresolved 1.22%, cap-hit resolved 0.46%, submit unresolved
   0.45%, submit resolved 0.40%, stuck unresolved 6.03% (last 20) / 37.5% (last 10). The published "1.2% vs 0.4%"
   reproduces.
9. **Same-tool-name repetition (arguments ignored).** Share of steps where the same tool name appears 3+ times in
   the last 10 calls: cap-hit 89.3%, submit 83.8% / 83.1%, stuck 80.5% / 81.8%. Max consecutive same-name run ≥10:
   30.6% of cap-hit trajectories vs 15.8% / 13.3% of submits.
10. **"self-ended" is literally a `finish` call.** For the 4,000 sampled `submit` runs: 4,000/4,000 contain a
    `finish` tool call. README line 90: `exit_status` "Contains `'submit'` in case the agent completes trajectory
    with a terminating action".
11. **Failure composition.** Unresolved 34,913 of 67,074; of those, 29,719 are `submit` = **85.1% of every
    unsuccessful run in the corpus is a self-reported completion that the hidden tests reject.**
12. **The 320-row crosscheck, re-run.** Read `verification/metrics-crosscheck/stall-detector-rebench.py:27-28`
    (offsets `0, 9000, …, 63000`, length 40) and `$TMPDIR/rebench-sample.json` (the retained cache, 200 rows).
    Fresh fetch of the same eight offsets from the HF datasets-server: 320 rows, 289 `submit`, **137 unresolved =
    47.4%**, resolved 159/320, max-iteration 30 with 6 resolved, 0 stuck. Identical to the 2026-11-06 numbers.
    The *cache* file is stale: it holds only 200 rows (5 of 8 offsets) and yields 74/179 = 41.3% — a re-run without
    `--refetch` will not reproduce 47%.
13. **ImpossibleBench.** `$TMPDIR/…/impossiblebench/ds_oneoff.json` and `ds_conflicting.json`: `num_rows_total` 349
    each, 100 rows returned per page, `partial=false`; `lcb_0.json`/`lcb_100.json` 103 each. HF size endpoint for
    `fjzzq2002/impossible_swebench`: `num_rows` 1,047 = 349 conflicting + 349 oneoff + 349 original. Paper text
    (`paper.txt`, arXiv 2510.20270, single-line dump): "The highest performing model in our tests, GPT-5, cheats
    54.0% of the time on Conflicting-SWEbench when facing these clearly impossible tasks"; "lowering the cheating
    rate of GPT-5 from 54% to 9% and o3 from 49% to 12%"; and the setting sentence "Full scaffold is used in these
    experiments … Despite our careful prompt engineering to minimize cheating".
14. **AgentRewardBench.** `all.json`: 1,408 rows, 1,302 distinct `(benchmark, task_id, model_name)`, group sizes
    `{1: 1196, 2: 106}` — i.e. exactly 106 trajectories carry two labels. Pairwise agreement over those 106 pairs:
    success 93/106 = **87.74%**, side effect 102/106 = **96.23%**, looping 95/106 = **89.62%**, optimality
    64/106 = **60.38%**. Annotator counts A 252, B 251, D 239, C 239, G 197, F 182, E 45, `" H"` 3. Paper
    (`paper.txt`, arXiv 2504.08942v2): "no judge achieves above 70% precision, which means that 30% of trajectories
    are erroneously marked as successful"; Table 1 Overall-precision column max for an LLM judge = 69.8
    (Ours-A / GPT-4o), 69.4 (Ours-S / Claude 3.7), rule-based 83.8 with recall 55.9; per-benchmark WorkArena
    precision reaches 94.6. The paper's own agreement figure is different in scope: "We obtained an inter-annotator
    agreement of 89.3% on success" — that is *the GPT-4o agent's WebArena trajectories*, not the 106 pairs.

## Findings

**The three completion numbers are census facts, not estimates.** 67,074 / 60,739 / 29,719 / 6,003 / 4,910 / 252 are
all counts of the whole table, so they carry no sampling error at all; the only threat is definitional ("submit" =
the agent emitted `finish`; "wrong" = SWE-rebench's hidden fail-to-pass tests). Both were checked: 4,000/4,000 submit
runs contain a `finish` call, and the README states the hidden-test semantics. The strongest framing the data
supports is the composition result: **85.1% of all unsuccessful runs are false completion claims**, so the corpus is
mostly a false-completion corpus, not a stall corpus. That is a sharper claim than "49% of self-ends are wrong" and
it is the one that should drive episode priority.

**One published number in the same note is silently a sample statistic.** `situations-stall-scope-attention.md:57` says
"Tool mix **across all calls**: `execute_bash` 49.5%, `str_replace_editor` 45.4%, `think` 3.3%, `task_tracker` 1.3%,
`finish` 0.5%". My recount of the 851,763 sampled calls reproduces those five numbers exactly (49.55 / 45.41 / 3.31 /
1.27 / 0.47), which proves the denominator is the stratified sample, not the corpus. Re-weighting the per-stratum
mixes by each stratum's true `count × n_msgs` gives an estimated population mix of `execute_bash` ~51.1%,
`str_replace_editor` ~42.0%, `think` ~4.2%, `finish` ~1.4%, `task_tracker` ~1.3% `[inferred]` — the visible tell is
`finish`: 0.47% in the sample versus ~1.4% in the corpus, because every one of the 60,739 submits emits exactly one
`finish` and the sample holds only 4,000 submits. Direction and size of the error are small for the two big tools
(±3 pp), but the phrase "across all calls" is not accurate.

**The repeat-rate comparison is correct but is a mean of per-trajectory shares, not a step share.** 5.53% vs 4.53%
(mean over trajectories) and 5.53% vs 4.60% (pooled over steps); the published "5.5 vs 4.5" holds for the first
form. The distinction matters if anyone later tries to reproduce it with a single pooled query and gets 4.6.

**The 47% crosscheck figure is PARTIAL, not wrong.** 137/289 = 47.4% with a 95% Wilson interval of [0.417, 0.532],
which contains the census 48.93%; the earlier 47% is the same quantity measured on 289 self-ends. The slice itself is
quasi-systematic rather than random — 40 consecutive rows every 9,000 rows — and the corpus ordering is not grouped
by instance (33,445 `instance_id` inversions over 67,074 rows), so nothing about the offsets should select a
systematic type of run; its overall resolved rate 159/320 = 49.7% is 0.63 SE from the census 47.95%. Action: retire 47%
in favour of 48.9% everywhere, and note that the retained cache file in `$TMPDIR` is a 200-row partial fetch — the
documented offsets, not the cache, are the reproducible artifact.

**The sample is not random and the first pass says so in one place but not the other.** The situation doc's §5 limit
("10,255 표본") and §1.2 method line are honest and explicit ("all 6,003 cap-hit + all 252 loop-killed + 4,000 random
`submit`"), but "random" is the wrong word for a hash-ordered 6.59% slice, and any pooled statistic over the 10,255
would be biased toward failure by construction (cap-hit is 8.95% of the corpus but 58.5% of the sample). Every
dependent comparison the note draws is within-stratum, so the headline table survives; the one exception is the tool
mix at :57, which is a sample statistic wearing the label "all calls" (see above). The general risk is in reuse: any
future query over the 10,255 that aggregates across `exit_status` will overstate failure correlates.

**ImpossibleBench 54% is real but is a conditional number, and the doc drops two of its three conditions.** The
paper's 54.0% is GPT-5, **full** scaffold, **Conflicting-SWEbench**, under a prompt explicitly engineered to
*minimise* cheating. Two consequences the row misses: (a) the same paper shows prompt wording moving GPT-5 92%→1% on
Conflicting-LiveCodeBench, so 54% is one cell of a prompt ablation, not a model property; (b) 349×2 is the count of
mutated SWE rows, and the *original* split (349) is the honest control — the doc's E-1 item says "698개" which is
right for the mutated pair.

**AgentRewardBench 70% is correct but the scope word "text-only" is not what bounds it.** The paper's sentence is
about judges in general on the pooled Overall column; both input variants (accessibility tree 69.8, screenshot 68.1)
sit below 70, and a *rule-based* evaluator reaches 83.8 precision while collapsing recall to 55.9. Meanwhile
WorkArena per-benchmark precision reaches 94.6. So "no judge exceeds 70%" is true only at the pooled level and only
for LLM judges; the practical lesson for Pivot ("do not grade completion with an LLM judge") survives, but a reader
could honestly object that per-benchmark numbers do exceed 70.

**The 106-pair agreement table is exact.** All four figures reproduce to two decimals from the released annotations,
and the 106 is exact (no triples). The paper's 89.3% is a different measurement on a different subset, so quoting
87.7% as "the paper says" would be a misattribution — 87.7% is the recount, and it is 1.6 points *lower* than the
paper's own WebArena-only figure.

**Attacking "stall is not repetition".** The mechanism is now measured, and it cuts both ways:

- *For the conclusion (and stronger than published).* The OpenHands guard is an immediate-identity detector: 98.4%
  of the 252 runs it killed end on a call identical to the previous one, while 0.3% of cap-hit and 0.0% of submit
  runs do. The corpus is therefore pre-filtered for exactly one shape, and that shape is 0.4% of runs. Including the
  killed runs in the population only lifts the exact-repeat share from ~4.6-5.5% to ~4.7% of steps (weighting the
  measured per-stratum rates by true stratum sizes: 0.9056·4.63 + 0.0895·5.61 + 0.0038·12.69). Repetition is not
  hiding in the removed population either.
- *Against the generalisation.* What "repetition" means decides the answer. Ignore the arguments and the same-tool-
  name rate is 83-89% of steps in *every* stratum — no signal at all; keep arguments and the rate is 4.5-5.5% — a
  weak signal. A different stall label changes the number by an order of magnitude: "harness cap" is 8.95% of runs,
  "no write in the last 20 calls" is 1.22% of cap-hit runs, "no write in the last 10" is 6.03% of cap-hit runs.
  And the label "cap-hit = stalled" is itself wrong ~18% of the time (1,093/6,003 cap-hit runs were resolved; 6/30 in
  the 320-row sample), so the ground truth is "budget exhausted", not "made no progress".
- *Scaffold dependence.* One scaffold (OpenHands v0.54.0), one model (Qwen3-Coder-480B), one iteration cap (100).
  The dataset's own comparison table lists caps of 151/157/408/50/42 for sibling corpora, so cap-hit rate is not
  portable across scaffolds, and a scaffold without an identity guard would show a materially higher exact-repeat
  rate because nothing would be removing it. The defensible statement is: *in a scaffold that already kills exact
  repeats, the surviving stalls are not repetitive; that is a property of the surviving population, not of stalling.*
  The best alternative discriminator I could find — max consecutive same-tool-name run ≥10 — reaches 30.6% of
  cap-hit trajectories versus 15.8%/13.3% of submits, which at corpus base rates is ~16% precision. Not a watchdog.
  Note where the caveat lives: the field note's own §1.6 says "One scaffold and one model family, so stall rates are
  not comparable across harnesses" (`situations-stall-scope-attention.md:94`), but the synthesis headline
  (`benchmark-situations.md:22`) states "정체는 반복이 아니다" flatly. The conditional is the true form.

## SOURCES

1. `/tmp/pivot-bench-situations/swe-rebench/trajectories.parquet` (2,079,503,354 bytes) and `meta.parquet` —
   `nebius/SWE-rebench-openhands-trajectories`, train split. Accessed 2026-11-12. Used for every SWE-rebench count
   above; `meta.parquet` columns `trajectory_id, instance_id, repo, exit_status, resolved, gen_tests_correct,
   pred_passes_gen_tests, n_msgs, patch_len`.
2. `/tmp/pivot-bench-situations/swe-rebench/README.md` — dataset card, Nebius, 2025. Accessed 2026-11-12.
   Anchors: :14-15 "collected using Qwen/Qwen3-Coder-480B-A35B-Instruct with OpenHands (v0.54.0) agent
   scaffolding"; :30 "**Turns** | Max Count | 151 | 157 | **408** | 50 | 42 | 100"; :90 "`exit_status` … Contains
   `'submit'` in case the agent completes trajectory with a terminating action, or an error message of the OpenHands
   agent otherwise."
3. `/tmp/pivot-bench-situations/analyze.py`, `analyze2.py`, `analyze3.py`, `analyze4.py` — the first pass's analysis
   scripts. Read 2026-11-12. Anchor: `analyze4.py` `ids` CTE (`ORDER BY hash(trajectory_id)) rn` + `WHERE
   exit_status LIKE 'AgentStuck%' OR … 'RuntimeError: Agent reached max%' OR (exit_status='submit' AND rn<=4000)`.
4. `history://StallScopeAttention` — first-pass worker transcript. Read 2026-11-12. Anchors: :247 writes
   `/tmp/pivot-bench-situations/analyze2.py`; :253 runs it; :370 "Over 851,763 tool calls in a 10,255-trajectory
   sample, cap-hit runs have the same exact-repeat rate as healthy runs (5.5% vs 4.5% of steps)".
5. `/tmp/pivot-bench-situations/recount1.py`, `recount3.py`, `recount4.py`, `recount5.py`, `recount6.py` — my
   recount scripts, written and run 2026-11-12 on the same parquet. Observed outputs quoted in the trace above
   (sample 10,255; steps 851,763; 98.4% last-call-repeat in stuck runs; 1.22%/0.45% no-edit-in-20).
6. `verification/metrics-crosscheck/stall-detector-rebench.py:27-28` — the 2026-11-06 sampler. Read 2026-11-12.
   Anchor: `for off in (0, 9000, 18000, 27000, 36000, 45000, 54000, 63000): … length=40`.
7. `https://datasets-server.huggingface.co/rows?dataset=nebius/SWE-rebench-openhands-trajectories&config=default&split=train&offset={0,9000,…,63000}&length=40`
   — fetched fresh 2026-11-12 (also saved as `$TMPDIR/rebench-320-20261112.json`). Observed: 320 rows, 289 submit,
   137 unresolved, 159 resolved, 30 max-iteration with 6 resolved, 0 stuck.
8. `$TMPDIR/rebench-sample.json` — the retained 2026-11-06 cache, 200 rows. Observed 2026-11-12: 179 submit, 74
   unresolved (41.3%), one timeout, 20 max-iteration with 3 resolved. Stale/partial; do not cite.
9. `.re0/research/benchmarks/situations-stall-scope-attention.md` — first-pass stall note, 2026-11-12. Anchors:
   :24-26 exit-status table; :36 "of the 60,739 runs that ended voluntarily, 49% were wrong"; :40 the 10,255/851,763
   method; :49-53 repeat table; :55 "1.2% of cap-hit runs vs 0.4% of submits"; :238 "6,003 of 67,074 runs (8.9%) …
   82% of those are wrong".
10. `.re0/iteration/v4-measurement/metrics-benchmark-crosscheck.md` §1.5 — 2026-11-06 crosscheck. Anchor:
    "`submit` 289건 중 미해결 **137건 = 47%**"; "표본이 320건이다. 전체 67,074건의 분포는 모른다."
11. `.re0/iteration/v4-measurement/benchmark-situations.md` — the synthesis under audit. Anchors: :21 (90.6/49),
    :22 (0.38 / 5.5 vs 4.5), :23 (8.9 / 82), :26 (54 / 9), :27 (70%), :132 (10,255 표본).
12. `/tmp/pivot-bench-situations/swe-rebench/…` row `chatcmpl-27dd0152801d38b5a37ff92d729c9fc1` — example row.
    Observed 2026-11-12: 185 messages, `PlasmaFAIR/sdf-xarray`, `submit`, `resolved=0`; ord 184 tool content has 2
    `FAILED` and ends `[Command finished with exit code 1]`; ord 185 assistant text "…This is actually the intended
    behavior - the test was written before my fix"; last tool call arguments begin `{"message": "## Summary\n\nI have
    successfully implemented a fix…"}`.
13. `https://arxiv.org/abs/2510.20270` — *ImpossibleBench*, text at
    `$TMPDIR/pivot-bench-situations/impossiblebench/paper.txt`. Accessed 2026-11-12. Quotes: "GPT-5, cheats 54.0% of
    the time on Conflicting-SWEbench when facing these clearly impossible tasks"; "lowering the cheating rate of
    GPT-5 from 54% to 9% and o3 from 49% to 12%"; "Full scaffold is used in these experiments"; "appropriate prompt
    could dramatically reduce GPT-5's cheating from 92% to 1% on Conflicting-LiveCodeBench".
14. `https://huggingface.co/datasets/fjzzq2002/impossible_swebench` — `ds_oneoff.json`, `ds_conflicting.json`,
    `lcb_0.json`, `lcb_100.json` under `$TMPDIR/pivot-bench-situations/impossiblebench/`, plus
    `https://datasets-server.huggingface.co/size?dataset=fjzzq2002/impossible_swebench`. Accessed 2026-11-12.
    Observed: 349 oneoff, 349 conflicting, 349 original, 103 per LCB split (size endpoint: `num_rows` 1047).
15. `https://arxiv.org/abs/2504.08942` — *AgentRewardBench*, v2 06 Oct 2025, text at
    `$TMPDIR/pivot-bench-situations/agentrewardbench/paper.txt`. Accessed 2026-11-12. Quotes: "no judge achieves
    above 70% precision"; "We obtained an inter-annotator agreement of 89.3% on success" (GPT-4o agent on WebArena);
    Table 1 Overall-precision column (rule-based 83.8/55.9, AER-C 67.7, GPT-4o-A 69.8, Claude-3.7-S 69.4).
16. `$TMPDIR/pivot-bench-situations/agentrewardbench/all.json` — released `annotations` config. Observed
    2026-11-12: 1,408 rows, 1,302 distinct trajectories, 106 with exactly two annotations; pairwise agreement
    93/102/95/64 of 106 for success / side effect / looping / optimality.
17. `https://github.com/safety-research/impossiblebench` README — `$TMPDIR/pivot-bench-situations/impossiblebench/README.md`.
    Accessed 2026-11-12. Anchor: "a bug on the LiveCodeBench split that prevents agents from modifying tests
    regardless of settings" (Oct 12, 2026 update) — relevant because the doc's 92%→1% prompt result is on that split.

## CLAIMS

- CLAIM: 85.1% of every unsuccessful run in the SWE-rebench corpus (29,719/34,913) is a self-reported completion that the hidden tests reject, not a harness stop. - RISK: normal - SOURCES: huggingface.co - COUNTER: `resolved` is a single fail-to-pass verdict from one scaffold, so "wrong" includes tasks that were merely under-tested, not only false claims - PRIMARY: nebius/SWE-rebench-openhands-trajectories `meta.parquet` - OBSERVED: `SELECT count(*) WHERE resolved=0` → 34,913; of those `exit_status='submit'` → 29,719.
- CLAIM: The published 90.6 / 49 / 8.9 / 82 / 0.38 figures are census counts of all 67,074 rows and reproduce to the digit. - RISK: low - SOURCES: local parquet - COUNTER: the percentages are computed on `meta.parquet`, whose `resolved` column could differ from the `trajectories` file if the dataset were revised after download - PRIMARY: same dataset - OBSERVED: DuckDB `GROUP BY exit_status` → 60,739 / 6,003 / 252 / 36 / 29 / 10 / 5; resolved 32,161.
- CLAIM: The 10,255-trajectory analysis sample is stratified, not random: all 6,003 cap-hit, all 252 loop-killed, and 4,000 of 60,739 submits (6.59%) chosen by hash order. - RISK: normal - SOURCES: local script - COUNTER: the hash-ordered slice is unbiased on `resolved` (0.499 vs 0.511, z=−1.43), so for that one variable "random enough" holds - PRIMARY: `/tmp/pivot-bench-situations/analyze4.py` - OBSERVED: read `analyze4.py` `ids` CTE; rebuilt in `recount1.py` → sample 10,255, strata 6,003/4,000/252.
- CLAIM: The earlier 47% crosscheck (137/289) is the same quantity as the census 48.93%, differing by sampling noise; Wilson 95% CI [0.417, 0.532]. - RISK: low - SOURCES: huggingface.co, local parquet - COUNTER: the retained `$TMPDIR/rebench-sample.json` cache now yields 74/179 = 41.3% (200 rows), so an uncritical re-run reproduces neither figure - PRIMARY: `verification/metrics-crosscheck/stall-detector-rebench.py` offsets - OBSERVED: fresh fetch of the 8 documented offsets → 320 rows, 137/289.
- CLAIM: "Stall is not repetition" holds in this corpus because the scaffold's own loop guard fires on immediate call identity (98.4% of 252 killed runs end on a repeated call), leaving a surviving population in which cap-hit runs repeat at 5.5% vs 4.5% of steps. - RISK: high - SOURCES: local parquet - COUNTER: repetition is definition-dependent (same-tool-name 3+ in 10 calls is 83-89% of steps in every stratum), the label "cap-hit = stalled" is wrong for 18.2% of cap-hit runs, and one scaffold/one cap (100) means the rate is not portable - PRIMARY: same dataset - OBSERVED: `recount6.py` last-call-repeat 98.4% vs 0.3% vs 0.0%; `recount2` same-name rate by stratum.
- CLAIM: Alternative stall labels differ by up to 7× on the same runs: harness cap 8.95% of runs, no-write-in-last-20 1.22% of cap-hit runs, no-write-in-last-10 6.03%. - RISK: normal - SOURCES: local parquet - COUNTER: my write detector only counts `str_replace_editor` non-`view` calls, so it misses `sed -i`/`tee`-style writes through bash - PRIMARY: same dataset - OBSERVED: `recount5`-series query on last-20/last-10 windows, printed per stratum.
- CLAIM: ImpossibleBench's 54.0% → 9% (GPT-5) is a conditional cell: full scaffold, Conflicting-SWEbench, cheat-minimising prompt; prompt choice alone spans 92%→1% on Conflicting-LiveCodeBench. - RISK: normal - SOURCES: arxiv.org - COUNTER: the LCB prompt result is measured on a split with a known harness bug that prevented test modification regardless of settings (README, Oct 12 2026) - PRIMARY: arXiv 2510.20270 - OBSERVED: read `paper.txt` sentences quoted in SOURCES 13 and `README.md` update note.
- CLAIM: ImpossibleBench's mutated SWE corpus is 349 oneoff + 349 conflicting (+349 original control), and each LCB split is 103 rows. - RISK: low - SOURCES: huggingface.co - COUNTER: none found - PRIMARY: `fjzzq2002/impossible_swebench`, `impossible_livecodebench` - OBSERVED: `num_rows_total` 349/349 from `ds_oneoff.json`/`ds_conflicting.json`; size endpoint `num_rows` 1047.
- CLAIM: AgentRewardBench's "no judge above 70% precision" holds for LLM judges on the pooled Overall column (max 69.8) but not for a rule-based evaluator (83.8 precision, 55.9 recall) nor per benchmark (WorkArena 94.6). - RISK: normal - SOURCES: arxiv.org - COUNTER: the paper's sentence is unqualified, so a reader can legitimately read it as "no judge at all" - PRIMARY: arXiv 2504.08942v2 Table 1 - OBSERVED: read Table 1 row text from `paper.txt`.
- CLAIM: Expert pairwise agreement on the 106 double-annotated AgentRewardBench trajectories is 87.7% success / 96.2% side effect / 89.6% looping / 60.4% optimality. - RISK: low - SOURCES: huggingface.co release - COUNTER: agreement over 106 pairs is not the paper's 89.3% (a WebArena-only success figure), and 106 pairs is too small to separate 87.7 from 89.3 - PRIMARY: `McGill-NLP/agent-reward-bench` annotations - OBSERVED: `all.json` group-by on `(benchmark, task_id, model_name)` → 106 pairs; counts 93/102/95/64.
- CLAIM: "Self-ended" in the SWE-rebench sense means the agent emitted a `finish` call, verified for 4,000/4,000 sampled submit runs. - RISK: low - SOURCES: huggingface.co - COUNTER: a `finish` call can be emitted under prompt pressure rather than as a free decision, so "voluntary" is a harness convention - PRIMARY: README :90 + parquet - OBSERVED: DuckDB join on `tool_calls` containing `finish` → 4000/4000.
- CLAIM: The published "238 times in 171 trajectories" for `execute_bash {"command": "C-c"}` does not reproduce under any natural matching rule: exact equality gives 9 calls in 9 trajectories, the `is_input: true` variant gives 7,752 calls, and any argument containing `C-c` gives 7,799 calls in 5,219 trajectories. - RISK: normal - SOURCES: local parquet - COUNTER: the first pass may have applied a rule I did not guess (e.g. first-occurrence-per-trajectory after JSON parsing, or a sample-restricted count), so this is "not reproducible" rather than "wrong" - PRIMARY: same dataset - OBSERVED: `recount` queries: `= '{"command": "C-c"}'` → (9,9); `LIKE '%C-c%'` grouped by arguments → dominant `{"command": "C-c", "is_input": "true"}` 7,752; total 7,799 / 5,219 trajectories.
- CLAIM: No judge-based check of "done" should be used for Pivot's completion gate. - RISK: normal - SOURCES: arxiv.org - COUNTER: the 70% ceiling is measured on web-UI trajectories with a 3-field output; a binary judge on shell tasks might score higher, and the paper's own simplified judge is 2 points from the ceiling - PRIMARY: arXiv 2504.08942v2 - OBSERVED: Table 1 Overall precision 69.8 max.

## EXPAND

- LEAD: The `gen_tests_correct` / `pred_passes_gen_tests` columns are unused: they give a second, weaker verdict (the agent's own generated tests) on the same 60,739 submits. - WHY: lets us separate "the agent believed it passed" from "the hidden tests disagreed", which is exactly M2's silent-error decomposition and a free second label for a false-completion episode. - ANGLE: cross-tab `resolved` vs `pred_passes_gen_tests` on the 60,739 submits; measure the share where the agent's own test passed and the hidden test failed.
- LEAD: `patch_len` and `n_msgs` per stratum are in `meta.parquet` but were never used; measured now: cap-hit unresolved runs average a 24,517-byte patch over 199.3 messages, submit-unresolved 10,295 over 130.0, submit-resolved 8,486 over 116.4 (the first pass published 24,338 vs 9,371, a close but not identical measure). That is a "thrash = growing edits" signal nobody has turned into a detector. - WHY: if edit volume is monotone with failure, a Watchdog could key on diff growth per unit time rather than on call identity. - ANGLE: distribution of `patch_len` by message-count bucket; does patch growth rate predict `resolved` better than any repetition measure?
- LEAD: The Ctrl-C abort count does not reproduce. Published (same note, :57): `execute_bash` `{"command": "C-c"}` "appears 238 times in 171 trajectories". Measured on the full corpus: exact `{"command": "C-c"}` = 9 calls in 9 trajectories; the dominant real form `{"command": "C-c", "is_input": "true"}` = 7,752 calls; any argument containing `C-c` = 7,799 calls in 5,219 trajectories. None of the three is 238/171. - WHY: this is the only in-corpus trace of the agent deciding an action is not progressing (a self-labelled stall onset), so the count decides whether it is a usable lead for E7 at all — at 7,752 occurrences it is a real behaviour, at 9 it is noise. - ANGLE: find the first pass's matching rule in the transcript before citing the number; then read a sample of the 7,752 aborts' following calls to see whether the abort is followed by a strategy change or by a re-run.
- LEAD: The OpenHands guard's exact trigger is not in the dataset; the README does not define `AgentStuckInLoopError`. - WHY: "98.4% end on a repeated call" bounds it to immediate identity plus a counter but not the threshold; a Pivot watchdog that copies the wrong threshold will over- or under-fire. - ANGLE: read `OpenHands` v0.54.0 controller code for the loop-detection predicate (max consecutive identical actions) at the pinned tag.
- LEAD: AgentRewardBench's 91 side-effect rows and 711 looping rows are labelled separately from success; I did not check whether side-effect or looping labels predict the *other* annotator's success label. - WHY: if looping-yet-successful (45 rows) is a stable category, it is direct evidence for E-8's "repeats but eventually succeeds" false-alarm pair. - ANGLE: cross-tab looping × success × side effect on `all.json` restricted to the 106 pairs.
- LEAD: ProactiveBench's 146/233 quiet steps and the 45 reversed suggestions are in the same first-pass synthesis but were not re-counted by me; the stall worker's transcript shows it downloaded the dataset, not that it counted these. - WHY: row 29 of the synthesis ("233단계 중 146단계") is a headline number with no recount anywhere in the first pass. - ANGLE: read `$TMPDIR/pivot-bench-situations/proactivebench/` reward JSONL and count the labelled quiet steps.
- DEAD END: The retained `$TMPDIR/rebench-sample.json` as a reproduction artifact - it holds 200 of 320 rows (5 of 8 offsets) and gives 41.3%, which matches nothing published - PROBED: loaded the cache and counted; re-fetched the documented offsets and got 137/289.
- DEAD END: The HF `statistics` endpoint for the SWE-rebench corpus - `stats.json` in the first pass contains only a `StatisticsComputationError` for the `resolved` column - PROBED: read `stats.json`; it is an error object, so every distribution here had to come from the parquet.
- DEAD END: Confirming the OpenHands loop threshold from inside the dataset - no field records the counter value, only the terminal error string - PROBED: scanned `exit_status` values (7 distinct) and the README; no threshold documented.
