# Audit rubric coverage and reviewer decisions

Use this offline audit for determinate tasks with a small, independently labeled set of artifacts. A reviewer can correctly mark B2 `met` while the rubric omits B4, incorrectly mark a covered B3 `met`, or judge an unrequested property of B5. The report records these as a missing requirement, a decision error, and a scope addition, respectively. It audits the criterion statements recorded in an accepted verdict, not a task-wide pass/fail or the original builder graph in isolation.

## Prepare the inputs

1. Before opening reviewer outcomes, reserve distinct artifacts for tuning and validation. Use only the tuning artifacts to adjust the rubric, matching rules, or labeling procedure. Freeze those choices before opening validation artifacts or results; use a new holdout if you change them afterward.
2. Have a non-builder map each requirement in the delivered request to an artifact location and record all valid alternatives. Give them the request, not the builder's criterion graph, review transcript, or task-level reward. Independently label each required location from the exact artifact the reviewer judged, with evidence from the artifact or a determinate independent check. Do not substitute a final verifier snapshot if the work changed after the selected review. Keep a record of the request revision, artifact capture, labeling method and freeze in `provenance` (or reference it there). SHA-256 proves file identity, not blindness, independence, capture timing, or separation of semantically equivalent artifacts.
3. After freezing the labels, copy each selected **accepted `verdict` tool result** (the full `verdict {…}` text, not the Executor's summary, tool arguments, or a refused attempt) from its archived reviewer conversation to a UTF-8 text file. Map each recorded criterion ID to the requirement IDs whose predicates it actually judges. A criterion mapped to several requirements must judge their conjunction; do not infer matches from the same cell reference, criterion ID, or reviewer's `added` marker. A criterion enforcing a sign the request did not require, for example, does not cover the correct formula merely because it names the right cell. Map exclusively out-of-scope criteria to `[]`. Exclude ambiguous samples or those with inseparable in-scope and out-of-scope clauses: this binary audit does not split a compound statement into finer decisions.

The [synthetic fixture](fixtures/rubric_coverage/) shows both input formats:

- `labels.json`: `provenance`, `tasks` (task → requirement ID → `location` and nonempty `accept` array), and `artifacts` (artifact ID → `task`, `split`, `file`, `sha256`, `labels`). `labels` maps every requirement ID to boolean `met` and textual `evidence`. The artifact path is relative to this manifest unless absolute. For multi-file deliverables, use one immutable snapshot file of everything the labels depend on.
- `reviews.json`: a list of `artifact` IDs, `verdict` file paths (relative to this manifest unless absolute), exact `criteria` mappings, and optionally an `id` identifying the archived review. Include samples from both splits. Select one verdict per review and keep its archive locator locally so the source can be checked.

## Run

```sh
sample=bench/replay/fixtures/rubric_coverage
scratch=$(mktemp -d)
python3 bench/replay/rubric_coverage.py "$sample/labels.json" "$sample/reviews.json" \
  --json "$scratch/rubric_coverage.json" --markdown "$scratch/rubric_coverage.md"
```

To see the section on `reviewer.html`, build the explorer against your bench archive using `--rubric-coverage "$scratch/rubric_coverage.json"`. The explorer also reads `results/rubric_coverage.json` under the chosen archive if present. If no report was supplied, the explorer does not imply that zero errors were found. Review the report text and provenance before sharing it; exports contain criterion statements and evidence.

The JSON and Markdown give counts by split. Coverage counts the union of mapped requirements once per rubric; omitted requirements and scope additions are separate counts. The decision denominator includes only mapped `met`/`missed` judgments. An `unproven` judgment gets its own count, and an out-of-scope criterion is not given a verdict score. Both outputs retain the actual verdict, expected result where applicable, and the evidence on both sides. The synthetic example exercises the distinctions in `test_separate_coverage_from_decisions_in_cli_and_explorer`; it is not an empirical result on Pivot trials.

This tool does not run single-criterion versus batched review. That is a separate controlled experiment: keep criterion wording and author, the exact artifact, and tool availability fixed; change only batching and record total requests, tokens, elapsed time, and cost across all calls. The offline audit makes no model calls and measures neither a batching effect nor its cost.
