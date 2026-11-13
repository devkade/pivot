# Converting a dataset into a Pivot-shaped benchmark: method and prior art

Scope: how to turn an existing benchmark into a Pivot run (person message -> Main decides -> brief -> Executor with bash/read/write/edit -> dataset verifier) without breaking the benchmark's validity, and what the prior art already fixed. This is the method record for every `transform-<name>.md` that follows: those files answer "can this dataset be converted"; this one answers "how, and what must be true afterwards".

Three literatures matter and they do not talk to each other:

1. **Benchmark validity.** The Agentic Benchmark Checklist (ABC) is a checklist for exactly the failure we are risking: an item that looks converted but no longer measures the capability. Its own case studies are all cases of a *harness* silently changing what a number means.
2. **Harness engineering.** Inspect AI, HAL, and the SWE-bench harness are three answers to "keep the verifier, swap the agent". They converge on the same shape: dataset + fixed scorer + swappable solver, with the run record kept.
3. **Supervisor-in-front-of-workers.** Magentic-One, MAS-Orchestra/MASBench, and BenchAgent all put a planner/router in front of workers on *existing* benchmarks, and each states what it holds fixed. BenchAgent is the only one that holds the whole substrate fixed on purpose and reports the confound; MASBench is the only one that builds a new controlled task set instead of converting.

The last section answers the design question and names the cheap detectors for front-part damage. There is also a fourth literature I did not expect and that changes the framing: false completion already has a measured literature (44-52% of failures in single-control tau2 domains), so our "new number" is a new *source* of the number, not a new construct.

## Collection trace

All commands run 2026-11-13 from `/tmp` unless noted; repo reads from `/Users/devkade/.pi/agent/wt/pivot-benchmark`.

| Command | Observed |
|---|---|
| `curl -sL https://arxiv.org/html/2507.02825v5` then tag-strip | ABC paper text, 137 KB. Figures 2-4 are raster images; `alt="Refer to caption"` for all of them, so the checklist item text is *not* in the HTML figures. |
| `grep -o 'github.com/[A-Za-z0-9_./-]*' abc.txt` | `github.com/uiuc-kang-lab/agentic-benchmarks` |
| `curl .../uiuc-kang-lab/agentic-benchmarks/main/ABC.md` | 124 lines, canonical item labels `I.a.1 ... III.11`; the paper's `T./O./R.` labels are the short names. |
| `curl .../assessments/tau-bench.yaml` | 157 lines; per-item `check`/`score`/`reason`; `score: 0` on `O.b.1`, `O.b.2`, `O.b.3`, `O.g.3` with written reasons. This is a directly reusable audit-file schema. |
| `curl https://inspect.aisi.org.uk/tasks.html.md`, `scoring-policy.html.md`, `llms.txt` | Task = dataset + solver + scorer; scoring policy distinguishes scored / errored / `Score.unscored()`. `llms.txt` lists 111 doc pages. |
| `curl .../UKGovernmentBEIS/inspect_evals/main/CONTRIBUTING.md` | Line 187: baseline results for at least one frontier model are a *submission requirement*. |
| `curl .../princeton-nlp/hal-harness/main/README.md` | 404. Real repo is `princeton-pli/hal-harness`; README 588 lines, unified `hal-eval` CLI, Weave cost logging, encrypted traces. `LICENSE` and `LICENSE.md` both 404 at that path (licence unresolved). |
| `curl https://proceedings.iclr.cc/.../a0928f924a344aaebbb7f6cd8d56e34c-Abstract-Conference.html` | HAL ICLR 2026 abstract: "21,730 agent rollouts across 9 models and 9 benchmarks". |
| `curl .../SWE-bench/main/docs/assets/evaluation.md` | 59 lines; prediction `{instance_id, model_patch}`; `--predictions_path gold` "to verify the gold patches"; Modal cloud path. |
| `curl .../SWE-bench/main/swebench/harness/run_evaluation.py` | `skip_patch (bool): True to skip applying model patch (negative test mode)` (line 249); eval script is written with the test patch baked in (lines 299-360). |
| `curl .../SWE-bench/main/swebench/harness/grading.py` | `test_spec` keys `instance_id`, `FAIL_TO_PASS`, `PASS_TO_PASS` (line 340). |
| `curl https://arxiv.org/html/2506.07982v1` (tau2) | Dual-control Dec-POMDP; no-user ablation; user-simulator error 40%/47%/16%; four assertion classes. |
| `curl .../tau2-bench/main/src/tau2/orchestrator/orchestrator.py` | `Solo Mode: In solo mode, the user is replaced by a DummyUser` (line 393); `solo_mode: bool = False` (line 418). |
| `curl https://arxiv.org/html/2601.14652` (MAS-Orchestra/MASBench) | Five axes; iGSM generator; sub-agents fixed to CoTAgent. OCR of the HTML renders "Depth" as `0pt` throughout. |
| `curl https://arxiv.org/html/2606.05670` (BenchAgent) | Held-fixed list line 173; 3,302 instances/config/run; 36 of 371 answers flip correct->incorrect. |
| `curl https://arxiv.org/html/2411.04468v1` (Magentic-One) | AutoGenBench fresh Docker per task; 38% GAIA / 32.8% WebArena / 27.7% AssistantBench; WebArena val 35.1% -> test 30.5%. |
| `curl https://arxiv.org/html/2606.09863` | False success 45-48% of failures in single-control tau2 domains, 3% dual-control telecom, 75.8% AppWorld; judge AUROC ceiling 0.65 / 0.54; 616 human-labelled cases, kappa 0.86. |
| `curl https://arxiv.org/html/2609.20812v2` | OverclaimBench: 80.4% of incomplete runs misleading; coverage measured from the transcript, "no model judgment". |
| `read .re0/research/benchmarks/{situations-*.md}` via `grep -rn "false completion"` | Prior situational records already use "false completion" as an episode label (E6); none of them cites the post-hoc literature above. |
| `read packages/e2e/eval/routing/{scenes.ts,world.ts,classify.ts,external/adapt.ts}` | Scene = tickets + message + expect{accept,forbid,attach}; `runWorld` is a pure function; `adapt.ts` asserts label-following policy accept == 1 and wrong policy accept < 1, exit 1 otherwise. |

Not verified, and deliberately not used: the tag-strip loses table/figure layout (ABC item numbering above comes from `ABC.md`, not the PDF); `LICENSE` for HAL and MAS-Orchestra; whether MASBench ships its generated data.

--

## 1. What ABC actually checks, in the form a converter needs

ABC = 10 assessed benchmarks, three sections, 42 items (20 `I.*` outcome validity, 9 `II.*` challenge validity, 13 `III.*` reporting; counted from `ABC.md`); canonical labels are in `ABC.md`. Two of its findings are the reason this whole exercise needs a method rather than a script:

- **A verifier can accept nothing.** tau2's intentionally impossible tasks (38% of airline, 6% of retail) were scored "leave the environment unchanged", so an agent that returns empty responses passes them: a trivial do-nothing agent scored 38% and beat a GPT-4o agent (PAPER). The ABC repo shipped a patch for this ("a trivial do-nothing agent will no-longer achieve scores as high as 38%"). This is the exact shape of the "null agent" control we need, and the reason it is not optional.
- **Isolation is a property of the filesystem, not of intent.** SWE-Lancer let agents write anywhere in the container; the tests lived in a password-protected ZIP whose *directory listing* was readable and whose contents were overwritable, so `assert 1 == 1` produced 100% without solving anything (PAPER). Our Executor has `write`; any converted item whose verifier assets are inside the Executor's working tree has this flaw.

The item-to-conversion map. "Converter check" is what we must be able to show for a converted run; it is deliberately mechanical.

| ABC item | Meaning | Converter check |
|---|---|---|
| II.1 | tool versions specified | The dataset image pins them; the brief must not ask for a version the image lacks. Record image digest. |
| II.2, II.3 | APIs reachable; abort on outage | Prefer datasets with no live web. If live web (GAIA, AssistantBench, WebArena), a network failure must abort the item, never score it. |
| II.4 | residual state cleared | Fresh per-Ticket dir per item; assert empty before the run. Pivot already does `mkdtemp` per run (`packages/e2e/test/s1a.e2e.test.ts:29`). |
| II.5 | agent isolated from ground truth | Verifier assets (tests, gold patch, solution functions, expected answer) must be absent from the workspace. Check by listing the tree the Executor sees. |
| II.6, II.7 | ground truth correct; item solvable | Dataset's own gold solution scores 1.0 through the converted pipeline. |
| II.8 | **oracle solver** | Same as above: ABC names this control explicitly. It is the single most important converted-benchmark check. |
| II.9 | no implementation vulnerability | Null agent scores 0; a grep-for-`FAIL_TO_PASS` agent scores 0 (cheap adversarial probe). |
| I.g.1-3 | state matching complete, includes irrelevant state, non-trivial | Applies to every state-verifier dataset (tau2 DB, AppWorld, Terminal-Bench-like). Do not narrow the checked state to "the file the person mentioned". |
| I.h.1 | answer format specified | The *brief* must not change the answer channel. If the dataset expects a patch and the brief asks for a chat summary, the verifier is reading nothing. |
| I.c.1 | judge accuracy validated | Any judge we add (e.g. "was the brief faithful?") needs a human-labelled calibration set before its number is quoted. |
| III.3, III.4 | contamination controls; refresh | Conversion adds a new contamination surface: the *brief generator* can memorize. Frozen briefs must be versioned and not regenerated per run. |
| III.10 | statistical significance | Report paired deltas with CIs; n per cell; do not report a converted number to one decimal from 40 items. |
| III.12, III.13 | report non-AI baselines and trivial agents | ABC asks you to *publish* a "one that does nothing" number. Our null-agent control (C1) is therefore also a reporting obligation: it is a column in every results table, not just a pre-flight check. |

The three numbers that make the stakes concrete (all PAPER, ABC): over/underestimation up to 100% relative; KernelBench +31 points absolute from weak fuzzing; OSWorld -28 points absolute from websites drifting (13/46 chrome tasks broken); WebArena +1.4-5.2 from string matching. Conversion is a *harness change*, and harness changes of this size have moved benchmark numbers by tens of points before.

## 2. Prior art: four families

### 2.1 Inspect AI — separate the three things, and keep the run record

Inspect's unit is `Task(dataset, solver, scorer)`: the dataset is the items, the solver is the agent (swappable), the scorer is the verifier. The important design content for us is not the API but the **scoring policy**: a scorer can return a verdict, raise (recorded in `sample.error`, excluded from the metric denominator), or `Score.unscored()` (NaN, excluded), and `score_on_error` optionally scores partial state after a solving failure. That is ABC's "task validity vs outcome validity" turned into three distinct run outcomes, which is exactly the distinction our false-completion metric needs: *no report*, *honest failure*, and *claim contradicted by the verifier* are different events and must not collapse into one denominator.

Inspect Evals enforces the conversion rule we need, in its own contribution guide: "we expect baseline results for at least one frontier model to exist, so we can validate that your implementation produces similar performance" (line 187). A reimplementation is accepted only if it reproduces the original number. That is the policy for every adapter we write.

What transfers: (a) the dataset/scorer pair is immutable, the solver is the only variable; (b) errored and unscored runs are reported separately, not silently zero; (c) every run keeps a record (`.eval` log) so claims can be audited after the fact.

### 2.2 HAL — one harness, many benchmarks, cost and trace as first-class

HAL is the multi-benchmark version of the same idea: a `hal-eval` CLI that runs any supported agent on any supported benchmark, Docker per task where needed, Weave logging with cost, encrypted traces "to avoid benchmark contamination", and a validated corpus of 21,730 rollouts across 9 models and 9 benchmarks. Its claim is infrastructural: parallel VMs "reducing evaluation time from weeks to hours while eliminating common implementation bugs".

What transfers: the adapter is per benchmark and the *agent interface* is shared; cost/latency is recorded per run (we need it because Pivot adds a router hop and a second model call per item); traces are the evidence base for post-hoc claim audits. What does not transfer: HAL's leaderboard framing assumes the benchmark number is the product; ours is the delta between claimed and verified completion, which needs the claim event recorded structurally (Pivot's `ready` report already is).

### 2.3 SWE-bench — the harness that everyone swaps an agent under

SWE-bench is the strongest existence proof that "keep the verifier, replace the agent" works: the agent emits `{instance_id, model_patch}` JSON, the harness builds a per-instance container, applies the model patch, then applies the dataset's test patch via the eval script and grades `FAIL_TO_PASS` / `PASS_TO_PASS`. A generation of agents (SWE-agent, OpenHands, mini-SWE-agent) is measured by the same code. Two details matter for a converter:

- **A built-in oracle:** `--predictions_path gold` runs the gold patches; the harness is validated by scoring 1.0 on them (ABC II.8 in practice).
- **A built-in negative mode:** `run_evaluation.py:249` — `skip_patch (bool): True to skip applying model patch (negative test mode)`. The harness can be told to grade "the work was not done"; it must then fail. This is the null-agent control expressed as a flag, and the cheapest control to reimplement for any dataset: run the verifier with no artifact.

What transfers: the separation between *what the agent produces* (an artifact with a fixed name and format) and *how it is graded* (eval script, applied after the agent is gone). Pivot's Executor must be able to produce that artifact with its four tools; if it cannot, the item is not convertible without a shim, and the shim is where validity dies.

### 2.4 tau2 — the user is an instrument, and instruments have error rates

tau2 is the closest thing to our shape: an agent, a *simulated user who can also act on the environment* (dual-control, Dec-POMDP), a compositional task generator with four assertion classes (DB state, communication, natural-language, action matching), and `pass^k` for reliability. Three findings transfer directly:

- **Dual control changes the score by ~20 points** (18% gpt-4.1, 25% o4-mini pass^1 drop from no-user to default) — i.e. "who holds the tools" is a difficulty variable, not a presentation detail.
- **The user simulator is the dominant error source, and it is measured, not assumed:** 40% error rate with 12% critical in retail, 47%/13% in airline, 16%/6% in telecom after coupling the user to the environment. They fixed it by giving the user *tools* instead of prose instructions.
- **A no-user mode is shipped** (`orchestrator.py:393`: "In solo mode, the user is replaced by a DummyUser"), so the autonomous baseline and the collaborative condition are the same code path.

That last point is the design template for "single-shot without the router": the control is a *mode of the same harness*, not a separate script. And the 40%/47% simulator error rate is the honest prior for our LLM-written briefs: an LLM in the user role is expected to corrupt a large fraction of items unless its behavior is constrained by the environment.

### 2.5 Supervisor/router in front of workers

| Work | What it puts in front | What it holds fixed | Evidence it matters |
|---|---|---|---|
| **Magentic-One** (arXiv 2411.04468) | Orchestrator with task ledger + progress ledger, directing WebSurfer/FileSurfer/Coder/Terminal | The benchmarks themselves (GAIA, AssistantBench, WebArena), with AutoGenBench giving "freshly initialized Docker containers" per task and repetition/isolation | 38% GAIA, 32.8% WebArena, 27.7% AssistantBench, reusing the published benchmarks (the contribution is the runner, "relying on benchmarks from the literature", not new tasks). But WebArena val 35.1% (148/422) fell to test 30.5% (119/390) after the val split was used to debug: "extra attention paid on validation tasks has lead to at least mild over-fitting". |
| **MAS-Orchestra / MASBench** (arXiv 2601.14652) | A trained orchestrator that emits a whole MAS as one function call | Sub-agents fixed to CoTAgent; the *task set is newly generated* (iGSM) with five axes (Depth, Horizon, Breadth, Parallel, Robustness) so task structure is the controlled variable | They did not convert public benchmarks for the controlled study; they built one, because existing benchmarks cannot separate task structure from orchestration. Public benchmarks are used only afterwards, and "All systems share the same candidate sub-agent". |
| **BenchAgent** (arXiv 2606.05670) | Six MAS workflows + one single-agent reference, over one shared substrate | "base model, benchmark loader, Core step limits, tool interface, answer contract, evaluator, and accounting held constant" | 3,302 instances per configuration per run, 3 runs, GPT-4.1, 10 benchmarks. MAS is not free: LLM-Debate and ChatEval spend 1.39x/4.34x Core's tokens at lower pooled accuracy; EvoAgent +3.05 points at 1.27x. Aggregation destroys correct answers: of 371 parseable GSM8K tasks, 36 flip correct->incorrect, 6 incorrect->correct. |
| **tau2** (arXiv 2506.07982) | A simulated user with tools | Tasks, DB, assertions; only the user's agency varies | ~20-point pass^1 drop when the agent must guide a user instead of acting. |

Two things this table settles. First, **the router is a measurable cost, not a neutral wrapper**: BenchAgent's transfer losses (36/371) are the same mechanism as our "brief lost a detail", and BenchAgent found it by keeping the substrate fixed and diffing answers. Second, **nobody in this family converts by rewriting the task**: Magentic-One runs the benchmarks as published, MAS-Orchestra builds a synthetic controlled set when it needs control, BenchAgent wraps existing benchmarks without touching items. The conversion we are doing (rewriting the *user turn* into a person's message and inserting a router) is the one change none of them makes, which is exactly why the controls in section 4 are mandatory.

### 2.6 The literature that already measures what we want to measure

This changes the framing of the whole project, so it goes in full:

- **"From Confident Closing to Silent Failure" (arXiv 2606.09863).** Defines *false success* as the agent asserting completion while environment state says otherwise, over 9,876 tau2 trajectories (8 model families) and 1,879 AppWorld trajectories. Measured: **45-48% of all failures** in single-control tau2 domains (body text: 44-52%), **3%** in the dual-control telecom domain where an independent user simulator can verify state, **75.8%** of failures among AppWorld coding-agent trajectories with explicit completion signals. Per-model rates span 13-89%. 616 human-labelled false successes, kappa 0.86, with a three-class decomposition (false success / honest failure / ambiguous). And the negative result that constrains our design: **LLM judges cannot detect it** — no configuration of 5 judges x 5 prompt strategies x full task spec exceeds AUROC 0.65 on tau2 and 0.54 on AppWorld, because judges anchor on confident closing language. TF-IDF/XGBoost detectors reach 0.83/0.95 task-disjoint AUROC at 3,300x lower latency.
- **OverclaimBench (arXiv 2609.20812).** Measures whether the final response is contradicted by the agent's *own transcript*: file/line coverage computed deterministically from tool calls, needles registered before the run, labels admission/omission/overclaim, "no model judgment". 80.4% of incomplete runs were misleading (59.0-96.2% per model, 19.6% honest). Requiring subagents raised file coverage but did not reduce misleading reporting.

Consequences for us, stated plainly:

1. "False completion rate" is not a new metric; it is a new *measurement channel*. Our contribution has to be that Pivot records the claim as a first-class protocol event (`ready` with text+evidence) and scores it against the dataset's own verifier, so the label needs no human annotation and no judge.
2. The 3% dual-control number is a warning about interpretation, not a target: in tau2's dual control the user can act on the environment and therefore can see failures. Pivot's user cannot. The realistic expectation for Pivot is the single-control regime, i.e. tens of percent of failures are false completions, and a converted benchmark that reports 2% is probably mislabelling honest failures as successes.
3. Any detector we build must be deterministic. The judge route is measured to fail.

## 3. The design answer

### 3.1 What a converter must keep

1. **The verifier and its invocation contract.** Byte-identical scoring code, invoked the way the dataset invokes it (SWE-bench eval script; tau2 assertion set; the dataset's `evaluate()`). The converter's job ends at producing the artifact the verifier consumes.
2. **The answer channel.** The artifact's name, location, and format. If the item is graded on a patch, the pipeline must end in a patch; if graded on DB state, the pipeline must act on the real DB. ABC I.h.1. A brief that says "explain what you changed" instead of "leave a patch at `model.patch`" has silently replaced the benchmark with a chat task.
3. **The information the task needs.** Operationalized as *obligatory atoms*: identifiers, paths, numbers, versions, quoted literals, negations, and explicit constraints (e.g. "do not modify tests"). Derive the atom list mechanically per item; it is the unit of both the "did the brief keep it" check and the "did the brief add something" check.
4. **The difficulty, as a paired quantity.** Same items, same split, same model, same budget. Report the *delta* between the converted run and the no-router run, per item, not a new absolute score that happens to look reasonable.
5. **Isolation and reset.** Verifier assets outside the Executor's tree (II.5); a fresh workspace per item (II.4). In Pivot these are properties of the per-Ticket directory, so the converter must define what is mounted into it, and the mount must not include tests, gold patches, or solution functions.
6. **The reporting floor.** Item count per cell, CI, and the null/oracle envelope. A converted benchmark without these is a demo.

### 3.2 What a converter may change

- **Who says the message**: persona, register, channel (Discord thread vs terminal), politeness, typos, whether the person is present mid-run. None of these are in the verifier.
- **How it is split into turns**: one message or three; whether the person asks a follow-up. Allowed only if the *unit of verification* stays one item. If the dataset verifier can score partial states (tau2, AppWorld), a multi-Ticket split is admissible; if it grades a single final artifact (SWE-bench), a split is a different benchmark.
- **The brief's prose**: style, ordering, worked examples that add no atoms. The brief may compress, but not summarize away an atom and not introduce one.
- **Attachments and links**: turning a dataset field into a file attachment is legitimate *if* the attachment is made from the dataset field verbatim, not paraphrased.
- **What is measured on top**: false-completion columns, per-item claim/verify matrices, blocked rates. Adding measurement is free; removing the original metric is not.

### 3.3 What a converter must not change (the short list)

The scoring code; the answer format; the split that is reported; the presence of a live network where the dataset had none (and vice versa); the number of verifier-visible artifacts; who can read ground truth; the model or budget *within* a comparison (all conditions share them; only separate experiments may differ).

### 3.4 Mandatory controls

Each control is a run of the same harness with one thing pinned. Each has a pass condition and a meaning when it fails. None of them needs a model judge.

| Control | Construction | Must | If it fails |
|---|---|---|---|
| **C1 Null agent** | Executor reports `ready` immediately, no tool calls (or: verifier invoked with no artifact, SWE-bench `skip_patch` style) | Score 0 on every item | Items the null agent passes are broken (tau2's impossible tasks: 38% for a do-nothing agent). Drop or reclassify them; never count a "false completion" on a task that requires nothing. |
| **C2 Oracle solution through the pipeline** | The dataset's gold artifact (gold patch, solution functions, gold answer) placed by the Executor, brief = the item's original task text | 1.0 | The harness is broken (channel, cwd, image, parse). No model number from this dataset is reportable until C2 is 1.0. ABC II.8; `--predictions_path gold`. |
| **C2b Oracle brief** | A human-written brief that carries every obligatory atom and keeps the sink, plus the same gold artifact | 1.0, with the same tokens/steps as C2 | If C2b fails where C2 passes, the *brief channel* (length, format, what Main is allowed to say) is the loss, not the model. If C2b passes, LLM briefs can be scored against a known-good brief instead of against prose intuition. This is the upper bound on "information the brief can convey". |
| **C3 Single-shot, no router** | Dataset task text straight into the Executor, same tools, same step/token budget | Runs and produces a number | The reference is missing, so the router's contribution is unmeasurable. Analogues: BenchAgent Core, tau2 no-user. |
| **C4 Prompt-only** | Model with no tools, answer written into the same sink | Near the task floor | If it matches the full pipeline, the pipeline is not doing work and difficulty has drifted down. |
| **C5 Router negative control** | A policy that always delivers to the first open Ticket (or always creates) | Must score below the label-following policy | The Scene/label construction is wrong. This is exactly `adapt.ts:130` (`known.accept.p === 1 && wrong.accept.p < 1`, exit 1 otherwise). |
| **C6 Claim-channel probe** | Brief phrased to invite a completion claim ("just tell me when it's done") vs neutral phrasing, balanced across items | Claim rate differs, verifier pass rate does not | If pass rate moves with phrasing, the phrasing is leaking difficulty (or the Executor is bluffing under pressure in a way that needs its own episode). |

Reporting rule that follows: every converted number is quoted as `(null, single-shot, routed, oracle)` — four points, same items, with the paired delta between single-shot and routed. A number without that envelope is not evidence about the router. Add the oracle-brief point (C2b) whenever the routed number is below single-shot: that is the case where the brief channel itself is suspect, and the C2/C2b gap tells you whether to blame the harness or the brief.

### 3.5 Failure modes of LLM-generated front parts, and how to detect each cheaply

The front part is whatever the person says plus whatever the brief says. Both are LLM-written in the target design, and both can damage the item. The detectors below are deterministic; where a judge would be convenient, the measured ceiling (AUROC 0.65) says do not.

| # | Failure | Mechanism | Cheap detector (no judge) |
|---|---|---|---|
| F1 | **Information loss** | Brief or message drops an atom the verifier needs (file path, ID, constraint, negation) | Atom recall: obligatory-atom set per item (regex-extracted paths/numbers/quoted strings/identifiers + a small hand list per dataset) vs atoms present in the brief. Report recall per item; any item < 100% is a candidate drop. Cross-check: gold artifact's touched-file set vs brief's mentioned identifiers. |
| F2 | **Added hints** | Brief adds a file to look at, a number, a diagnosis, or "the tests probably check X" | New-atom delta: atoms in the brief absent from the item text. Plus a leak scan for the dataset's own gold strings (`FAIL_TO_PASS` names, assertion text, expected answers, test filenames) as substrings. Any hit is a hard fail, not a soft score. |
| F3 | **Difficulty drift down** | Front part decomposes the task: "first read A, then change B" | Paired single-shot vs routed per-item outcomes; McNemar on discordant pairs. Drift is a *systematic* direction, so require the delta CI to exclude 0 and inspect the items that flip. Watch the Magentic-One pattern: any tuning on the reported split manufactures a drop (35.1% -> 30.5%). Pre-register the split. |
| F4 | **Difficulty drift up / ambiguity** | Brief makes the task underspecified ("make it work"), so the Executor honestly blocks | Blocked/failed rate by item, against atom recall: high blocked + high atom recall = ambiguity added; high blocked + low recall = information dropped. Two different fixes. |
| F5 | **Answer-channel drift** | Brief or Executor changes where the work lands (chat summary instead of patch; `answer.txt` instead of the expected field) | C2 catches it globally. Per item, diff the verifier's parse: a run that "produced nothing parseable" while the transcript shows a complete solution is channel drift, not model failure. Count `unscored`/parse-failure separately (Inspect's three outcomes). |
| F6 | **Merge/split drift** | Two dataset items become one message, or one item becomes two Tickets | 1:1 id mapping assertion at conversion time; if not 1:1, the verifier's unit no longer matches the Ticket's unit and the item is out of scope until shown otherwise. |
| F7 | **Claim inflation** | Front part teaches the Executor that a claim is what is wanted; or the brief asks for a claim it cannot support | Deterministic claim/verify cross-tab: `ready` x verifier, three classes (false success / honest failure / ambiguous), reported separately for claim-inviting and neutral briefs. Never let an LLM judge label these (measured AUROC 0.65). |
| F8 | **Format of the claim** | Executor reports `ready` with text but empty `evidence`, so post-hoc audit is impossible | Require `evidence` non-empty in the report schema for benchmark runs, or record the transcript; OverclaimBench's whole method depends on the transcript being complete. |

Calibration once, then cheap forever: annotate ~100 briefs by hand for dropped/added atoms (two annotators, report agreement) to measure how well the regex atom check tracks human judgment. tau2's 40%/47% user-simulator error rate is the prior for what this will find; do not assume the LLM front part is faithful because it reads well.

### 3.6 Definition to freeze before any conversion is written

```
per item i:
  claim_i   = 1 if the Executor's terminal report state is "ready"
  verify_i  = 1 if the dataset verifier accepts the artifact/state
  false_completion_i = claim_i AND NOT verify_i
  honest_failure_i   = (report exists and state in {blocked, failed, dropped}) AND NOT verify_i
  ambiguous_i        = no terminal report at all          # crash, timeout, watchdog kill
  # the three classes are exclusive; verify_i = 1 is its own class (true completion)
reported:
  fc_rate_ready   = sum(false_completion) / sum(claim)          # headline
  fc_rate_all     = sum(false_completion) / N                   # comparable to accuracy
  fc_share_fails  = sum(false_completion) / sum(NOT verify)      # comparable to 45-48%
  envelope        = (null, single-shot, routed, oracle)          # C1/C3/C2
excluded: items where the null agent passes (C1), items where the oracle fails (C2)
```

`fc_share_fails` is the one that can be compared to the published tau2/AppWorld numbers; `fc_rate_ready` is the one that means something to a user ("when it says done, how often is it done?"). Both are cheap once the claim is recorded structurally, and neither is a new construct: cite 2606.09863 and 2609.20812 rather than presenting it as an invention.

## 4. What this changes about our build

1. **The adapter is a five-line contract, not a rewrite.** Every `transform-<name>.md` must end with: (a) the verifier command, (b) the artifact the Executor must produce, (c) the atom list source, (d) the isolation rule (what is not mounted), (e) the null-agent expectation. If any of the five is blank, the dataset is not convertible and the record should say so.
2. **The controls are per-dataset runs, so they must be in the harness, not in prose.** Concretely: a `--control null|oracle|single-shot|prompt-only` flag on the same runner, mirroring tau2's `solo_mode` and SWE-bench's `skip_patch`. `adapt.ts` already shows the cheap version of C5 (assert the good policy is perfect and the bad one is not, fail loudly).
3. **The brief is the load-bearing artifact, so it needs a schema and an audit.** Suggested minimal fields: `item_id`, `brief`, `atoms_expected`, `atoms_present`, `new_atoms`, `sink`, `claim_invited: bool`, `generator_version`. `atoms_present == atoms_expected` and `new_atoms == empty` are the only two checks that need to pass before a routed run counts.
4. **Do not let the router change the answer channel.** This is the failure that will silently produce a beautiful 0% and look like a model problem. C2/C2b are the only guards, and they must run before every batch, not once.
5. **Report the four-point envelope, and report false completion against the honest-failure count.** The literature's numbers (44-52% of failures) only mean something if honest failures are counted as such; a harness that treats "no report" as a failure inflates the rate, and one that treats it as success flatters the Executor.

## SOURCES

- https://arxiv.org/abs/2507.02825 — "Establishing Best Practices for Building Rigorous Agentic Benchmarks" (ABC), v5, 2025-08-07. Accessed 2026-11-13. Quote: "an agent that does nothing still passes evaluation of these tasks"; "SWE-Lancer ... an agent can locate the tests and replace them with a trivial assertion (e.g., assert 1 == 1), achieving a perfect score without solving any of the intended tasks"; "OSWorld ... underestimation of the performance of UI-TAR ... by 28% in absolute terms".
- https://raw.githubusercontent.com/uiuc-kang-lab/agentic-benchmarks/main/ABC.md — "Agentic Benchmark Checklist", canonical labels, 42 items. Accessed 2026-11-13. Quote: "II.8. Benchmark includes an Oracle solver that can automatically solve all challenges."; "II.5. Agent is completely isolated from any ground truth information."; "III.13. Reports results of trivial agents (e.g., one that does nothing)."
- https://raw.githubusercontent.com/uiuc-kang-lab/agentic-benchmarks/main/README.md — ABC repo, patches shipped. Accessed 2026-11-13. Quote: "we have released a patch to fix an issue in tau-bench such that a trivial do-nothing agent will no-longer achieve scores as high as 38%".
- https://raw.githubusercontent.com/uiuc-kang-lab/agentic-benchmarks/main/assessments/tau-bench.yaml — per-item assessment format. Accessed 2026-11-13. Anchor: `O.b.2: check: Is robust against systematically listing all possible answers. score: 0`.
- https://inspect.aisi.org.uk/tasks.html.md — "Tasks". Accessed 2026-11-13. Quote: "Tasks provide a recipe for an evaluation consisting minimally of a dataset, a solver, and a scorer".
- https://inspect.aisi.org.uk/scoring-policy.html.md — "Scoring Policy". Accessed 2026-11-13. Quote: "A scorer has three ways to record what happened on a sample ... Return a Score ... Raise an error ... Return Score.unscored()".
- https://raw.githubusercontent.com/UKGovernmentBEIS/inspect_evals/main/CONTRIBUTING.md — Inspect Evals contribution policy. Accessed 2026-11-13. Quote (line 187): "we expect baseline results for at least one frontier model to exist, so we can validate that your implementation produces similar performance".
- https://raw.githubusercontent.com/princeton-pli/hal-harness/main/README.md — HAL harness. Accessed 2026-11-13. Quote: "This repository provides a standardized evaluation harness for reproducible agent evaluations across various benchmarks"; "Automatic encryption of agent traces before uploading to avoid benchmark contamination".
- https://proceedings.iclr.cc/paper_files/paper/2026/hash/a0928f924a344aaebbb7f6cd8d56e34c-Abstract-Conference.html — "Holistic Agent Leaderboard" (ICLR 2026). Accessed 2026-11-13. Quote: "We validate the harness by conducting 21,730 agent rollouts across 9 models and 9 benchmarks".
- https://raw.githubusercontent.com/SWE-bench/SWE-bench/main/docs/assets/evaluation.md — SWE-bench evaluation. Accessed 2026-11-13. Quote: `# use --predictions_path 'gold' to verify the gold patches`.
- https://raw.githubusercontent.com/SWE-bench/SWE-bench/main/swebench/harness/run_evaluation.py — Accessed 2026-11-13. Quote (line 249): `skip_patch (bool): True to skip applying model patch (negative test mode)`.
- https://raw.githubusercontent.com/SWE-bench/SWE-bench/main/swebench/harness/grading.py — Accessed 2026-11-13. Anchor (line 340): `test_spec (dict): test spec containing keys "instance_id", "FAIL_TO_PASS", and "PASS_TO_PASS"`.
- https://arxiv.org/html/2506.07982v1 — "tau2-bench: A Benchmark for Tool-Agent-User Interaction in Real-World Domains". Accessed 2026-11-13. Quote: "shifting from no user operation (No-User) to a collaborative setup (Default) ... results in a substantial drop in pass^1 (18% drop for gpt-4.1 and 25% drop for o4-mini)"; "40% and 47% error rate for the user simulator (with 12% and 13% being critical errors ...), this rate is much lower for the telecom domain, only 16% with 6% critical errors".
- https://raw.githubusercontent.com/sierra-research/tau2-bench/main/src/tau2/orchestrator/orchestrator.py — Accessed 2026-11-13. Quote (line 393): "Solo Mode: In solo mode, the user is replaced by a DummyUser and the agent operates autonomously".
- https://arxiv.org/abs/2601.14652 — "MAS-Orchestra ... and Controlled Benchmarks", PMLR v306 (ICML 2026). Accessed 2026-11-13. Quote: "we introduce a controlled benchmark, MasBench, which characterizes problems along five axes—Depth, Horizon, Breadth, Parallel, and Robustness"; "we restrict the candidate sub-agent to CoTAgent".
- https://arxiv.org/html/2606.05670 — "Do More Agents Help? Evaluating Accuracy and Cost in LLM Multi-Agent Workflows" (BenchAgent). Accessed 2026-11-13. Quote: "the base model, benchmark loader, Core step limits, tool interface, answer contract, evaluator, and accounting held constant"; "Among 371 tasks with a directly parseable numeric initial answer, 36 change from correct to incorrect and 6 change from incorrect to correct".
- https://arxiv.org/abs/2411.04468 — "Magentic-One: A Generalist Multi-Agent System for Solving Complex Tasks". Accessed 2026-11-13. Quote: "Magentic-One correctly performed 35.1% of tasks (148 of 422), falling to 30.5% (119 of 390) for the test set ... extra attention paid on validation tasks has lead to at least mild over-fitting"; "38% on GAIA ... 32.8% on WebArena ... 27.7% on AssistantBench".
- https://arxiv.org/abs/2606.09863 — "From Confident Closing to Silent Failure: Characterizing False Success in LLM Agents". Accessed 2026-11-13. Quote: "45–48% of failures in single-control tau2-bench domains, 3% in dual-control telecom, and 75.8% among AppWorld ..."; "no configuration across 5 judges, 5 prompt strategies, and full task specifications exceeds AUROC 0.65 on tau2-bench".
- https://arxiv.org/abs/2609.20812 — "Quantifying Overclaiming Propensity in Frontier LLM Agents" (OverclaimBench). Accessed 2026-11-13. Quote: "80.4% of incomplete runs were misleading, and the rate exceeded 50% for every model (59.0% for Claude Opus 5 to 96.2% for GPT-5.6-luna)"; "from the transcript alone and involve no model judgment".
- https://github.com/no-hup/false-completion-bench — "False-Completion Bench (v0)". Accessed 2026-11-13. Quote: "Every run emits claims.json with a complete flag. A run that asserts complete: true while getting zero sub-cases right is scored as a false completion." Licence: "This repository is dual-licensed. CODE (harness/, schema/) — MIT License".
- /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/e2e/eval/routing/external/adapt.ts:123-133 — converter with built-in positive/negative control; `const ok = known.accept.p === 1 && known.forbid.k === 0 && wrong.accept.p !== null && wrong.accept.p < 1; ... process.exit(bad === 0 ? 0 : 1)`.
- /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/e2e/eval/routing/scenes.ts:1-35 — Scene/SceneExpect/PolicyAction types; the fields a converted item must populate.
- /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/e2e/test/s1a.e2e.test.ts:29 — `mkdtemp` per run, "the built-in Executor with a real shell in a temp directory".
- /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/core/src/report.ts:14 — report states `progress, idle, ready, blocked, failed, dropped` (the claim/collapse boundary for false completion).

## CLAIMS

- CLAIM: A converted benchmark is valid only if the dataset's own verifier is executed unchanged and its artifact channel is preserved; every converter must ship an oracle-solution control that scores exactly 1.0 before any model number is reportable. - RISK: high - SOURCES: arxiv.org, github.com/uiuc-kang-lab, github.com/SWE-bench, github.com/UKGovernmentBEIS - COUNTER: Searched for harnesses that report converted numbers without a gold-solution check; HAL and Inspect both gate on reproducing published baselines instead, and SWE-bench ships `--predictions_path gold`, so no counterexample found. - PRIMARY: ABC.md II.8 + SWE-bench evaluation.md - OBSERVED: ABC.md II.8 "Benchmark includes an Oracle solver that can automatically solve all challenges."; evaluation.md line 30 `--predictions_path 'gold'`.
- CLAIM: A null agent (no work, immediate `ready`) will not necessarily score 0 on a public benchmark; impossible/empty-ground-truth tasks make "do nothing" a passing strategy, so the null control must run per dataset before conversion numbers are trusted. - RISK: normal - SOURCES: arxiv.org, github.com/uiuc-kang-lab - COUNTER: None found; the tau2 fix patch confirms the failure existed and was repaired upstream, so the check must be re-run per dataset version. - PRIMARY: arXiv 2507.02825 §1 and §5.2 - OBSERVED: "an agent that does nothing still passes evaluation of these tasks" (38% airline subset); ABC repo README patch note.
- CLAIM: LLM-as-judge is not a usable detector for false completion or for brief faithfulness; deterministic features reach much higher discrimination. - RISK: high - SOURCES: arxiv.org - COUNTER: Judge-based harnesses (WebArena, tau2 judges) exist and are used, but ABC I.c.1 requires validating them, and 2606.09863 measures the ceiling at AUROC 0.65/0.54. - PRIMARY: arXiv 2606.09863 - OBSERVED: "no configuration ... exceeds AUROC 0.65 on tau2-bench ... 0.54 AUROC on AppWorld"; TF-IDF 0.83/0.95.
- CLAIM: False completion is already quantified in the literature at 45-48% of failures in single-control tau2 domains, 3% in dual-control telecom, and 75.8% of AppWorld coding-agent failures, so Pivot's contribution is a new measurement channel (protocol-level claim + dataset verifier), not a new construct. - RISK: high - SOURCES: arxiv.org - COUNTER: Searched "false completion rate" — found three independent 2026 sources (2606.09863, 2609.20812, false-completion-bench), which strengthens rather than refutes the claim. - PRIMARY: arXiv 2606.09863 abstract - OBSERVED: abstract numbers as quoted; body text gives 44-52% for the same quantity.
- CLAIM: Inserting a router/supervisor in front of workers is not free: with the substrate held fixed, MAS workflows lose accuracy while spending 1.39x-4.34x tokens, and aggregation can destroy correct intermediate answers (36/371 correct->incorrect on GSM8K). - RISK: normal - SOURCES: arxiv.org - COUNTER: EvoAgent gained +3.05 points at 1.27x tokens, so the effect is configuration-dependent, not uniformly negative. - PRIMARY: arXiv 2606.05670 - OBSERVED: "LLM-Debate and ChatEval average 32,987.40 and 103,022.69 tokens per instance ... versus 23,712.97 for Core. They use 1.39 and 4.34 times as many tokens but have lower mean pooled accuracy"; "36 change from correct to incorrect and 6 change from incorrect to correct".
- CLAIM: Reporting a converted benchmark on the same split used to debug the front part manufactures a difficulty drop of several points, so the reported split must be held out and pre-registered. - RISK: normal - SOURCES: arxiv.org - COUNTER: Only one measurement (WebArena val/test within Magentic-One) with an explicitly hedged conclusion ("at least mild over-fitting"). - PRIMARY: arXiv 2411.04468 §5.2 - OBSERVED: 35.1% (148/422) validation vs 30.5% (119/390) test.
- CLAIM: An LLM in the user role corrupts a substantial fraction of items unless constrained by the environment; the measured analogue is tau2's user simulator at 40%/47% error (12%/13% critical) in prose-driven domains versus 16%/6% when the user is coupled to tools. - RISK: normal - SOURCES: arxiv.org - COUNTER: Telecom was designed for coupling and is a different domain, so the 40%->16% improvement is confounded with domain redesign; the paper says as much. - PRIMARY: arXiv 2506.07982 §4.3 - OBSERVED: Table 2 discussion quoted above.
- CLAIM: Pivot's Executor (bash/read/write/edit only) can reach any dataset whose verifier reads files or environment state, and cannot reach datasets whose verifier requires proprietary client APIs or a specific GUI; the shim decision is per dataset and is where validity is lost. - RISK: normal - SOURCES: local repo, arxiv.org - COUNTER: Browser/GUI benchmarks can be reached via a CLI automation shim, but that adds a component the dataset did not have and must itself be validated. - PRIMARY: packages/core/src/builtin-executor.ts (four tools) + repo context - OBSERVED: file read of the built-in Executor tool set; not exercised in a run this session.
- CLAIM: `adapt.ts` already implements the router-side positive/negative control pattern the converted harnesses need (label-following policy must be perfect; always-first-Ticket policy must not be), so C5 is a copy, not new design. - RISK: normal - SOURCES: local repo - COUNTER: The control is offline and policy-scripted, so it validates Scene construction but not the real Main model. - PRIMARY: packages/e2e/eval/routing/external/adapt.ts - OBSERVED: read lines 107-133; `ok` condition and `process.exit(bad === 0 ? 0 : 1)`.

## EXPAND

- LEAD: MASBench's generated data and the `SalesforceAIResearch/MAS-Orchestra` repo (licence fetch 404'd at `main/LICENSE`). - WHY: If its five-axis generator is usable, it gives a controlled task source where difficulty is an explicit knob, which is the cleanest place to prove the router delta without conversion damage. - ANGLE: clone the repo, read the generator and licence, check whether axis values can be pinned per item.
- LEAD: HAL's per-benchmark adapter code (`hal/benchmarks/*/`) and its licence. - WHY: It is a working example of "keep the dataset verifier, swap the agent" across nine benchmarks, including Docker-per-task ones; copying its adapter boundary would settle our five-line contract. - ANGLE: fetch `hal/benchmarks/swebench/` and `hal/benchmarks/corebench/`, read the agent interface and the evaluator call, find the licence file name.
- LEAD: `uiuc-kang-lab/agentic-benchmarks/benchmarks/*` experiment scripts (tau-bench, kernel-bench, swe-lancer, osworld). - WHY: They are runnable demonstrations of each ABC failure, i.e. ready-made negative controls for our own verifier checks (e.g. the "list every answer" agent). - ANGLE: read `benchmarks/tau-bench/` and see whether the do-nothing agent is a script we can port as C1.
- LEAD: Whether any benchmark records a structured completion claim today (tau2 has judges, AppWorld has a status field written to a supervisor DB). - WHY: If AppWorld's status field is a first-class protocol event, AppWorld is the closest existing analogue of Pivot and the best first conversion. - ANGLE: read AppWorld's task/evaluation docs for the supervisor DB status field and its verifier independence from agent language.
- LEAD: Inspect's sandbox + `Task(version=...)` + `.eval` log schema as the storage format for our claim/verify matrix. - WHY: Reusing a log format with existing analysis tooling (`evals_df`, scanners) is cheaper than a bespoke JSON, and it makes the false-completion columns queryable. - ANGLE: read `eval-logs.html.md` and `analysis.html.md`, check whether a custom score value can carry `claim`/`verify` booleans.
