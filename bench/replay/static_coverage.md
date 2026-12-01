# Static-check coverage on archived patches

Compare a fixed checker profile with independent fail-to-pass (F2P) and pass-to-pass (P2P) results on the same archived patches. A static diagnostic is not a failed test, and fixing the task does not imply the patch preserved existing behavior. The replay reads evidence and writes JSON and Markdown; it does not execute patches or change the live gate.

## Run offline

From the repository root, choose a fresh directory for the reports:

```sh
out=$(mktemp -d)
python3 bench/replay/static_coverage.py \
  bench/replay/fixtures/static_coverage/replay.json \
  --json "$out/result.json" --markdown "$out/report.md"
```

The synthetic example reports two failed P2P tests out of four and two patches with a regression out of two. One patch passes every checker and F2P test but still regresses. The other selects one of two P2P tests and passes it, missing the unselected failure.

## Import SWE-Bench Pro V2 Harbor trials

Use the [sample Harbor index](fixtures/static_coverage/harbor/index.json) as a template. In each patch row, set `trial` to the archived Harbor trial directory, `item` to its bundle slot (such as `item-1`), and `config` to that slot's trusted verifier configuration, usually `tests/items/<item>/config.json` in the corresponding archived bundle. Paths may be absolute or relative to the index file. Assign a distinct `patch_id` to each patch and use `task_id` to identify the dataset task. Match the configuration to the exact trial and slot: do not substitute the patch author's tests or a different release. Supply any archived `static` or `selected` evidence as described below.

```sh
out=$(mktemp -d)
python3 bench/replay/static_coverage.py \
  bench/replay/fixtures/static_coverage/harbor/index.json --swe-archive \
  --manifest "$out/manifest.json" --json "$out/result.json" --markdown "$out/report.md"
```

The importer joins the trusted config's F2P/P2P lists to `verifier/<item>-files/output.json`. It ignores tests outside those lists. `SKIPPED`, `ERROR`, conflicting duplicate results, and absent tests are unknown. A missing result file leaves all required tests unknown even if a reward exists. Neither the aggregate reward nor the release's `selected_test_files_to_run` is evidence of a separate affected-selector run. “Full” means the complete independent P2P inventory for that task, not necessarily the repository's entire suite. Harbor's verifier interval is used only for a single-item trial; for a multi-item bundle provide independently recorded per-item elapsed time in the normalized manifest if available.

## Supply evidence

Use the [normalized example](fixtures/static_coverage/replay.json) to replay evidence from any software-task archive. Before inspecting verifier outcomes, freeze `profile`: a map from check names to definitions or IDs that resolve to exact commands, tool versions, and policy/configuration. Use the same definitions throughout this comparison. Collect checker outputs independently of the patch author's claims, using the same snapshot the independent verifier receives. Keep the raw outputs, toolchain metadata, and snapshot identity alongside the manifest. The replay validates data shape, not provenance.

- `static` has one observation per profile check: `pass`, `diagnostics` (a completed check found problems), `error` (no trustworthy result, e.g. a checker crash), or `not_run` (no run or unavailable toolchain). Use `detail` for diagnostics, errors, or why a check did not run. The Harbor importer fills absent check records with `not_run`.
- `fail_to_pass` and `pass_to_pass` come from the independently established task baseline. `full` contains `source` (an artifact or run reference) and `results` keyed by exact test ID: `pass`, `fail`, or `unknown`. Do not label a test as a regression candidate without evidence that it passed before the patch.
- If a repository has an affected-test selector, record its P2P test IDs as `selected.tests` and collect a **separate** selected execution on the same patch with the same test definitions. Use a distinct `source` and record only results for selected IDs. Apply the selector before consulting full-run results. Omit `selected` when there is no archived selection/run evidence. An explicit empty selection is recorded as zero coverage, not as passing the full suite.
- Record `seconds` as elapsed wall-clock seconds per check or run, including selection overhead in the selected arm if comparing end-to-end cost. Use null or omit the field if timing is unavailable. Cost is incurred when collecting evidence in the task's isolated checker and verifier environments, not by rerunning this report.

## Read the report

Per-test regression is failed P2P observations divided by P2P observations known to pass or fail. Per-patch regression is patches with any confirmed P2P failure divided by patches with a known regression verdict. A single confirmed failure establishes a regression even if other tests are unknown; no regression requires a nonempty P2P inventory and a pass for every listed test. Unknown counts appear separately. The checker table reports errors and recorded elapsed time by checker; the static-profile table shows regressions even in the clean row.

Selection coverage uses selected P2P IDs divided by the full P2P inventory, only on patches with selector evidence. Observed coverage additionally requires an actual pass or fail in the selected run. A failed full-run test outside the selected IDs is a selector miss; a selected test with no result, or whose result disagrees with the full run, is reported separately. Failure coverage counts full-run failures reproduced by the selected run. Timing compares only pairs with both timings recorded. These are descriptive comparisons of a paired cohort, not estimates of the causal effect of running a gate.
