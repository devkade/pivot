# Replay review findings against evidence

This report compares an evidence-based blocker policy with a reviewer's declared verdict. It reads archived records, never executes commands from them, and does not change Pivot's live gate. An output matching the reviewer's quote shows only that a command returned that text. To qualify as a reproduced blocker, the command must also be tied to the submitted artifact and match an independent check of the specific claim against an actual requirement.

## Run offline

```sh
# Repeat for each completed trial used by a holdout.
python3 bench/replay/review_evidence.py extract /path/to/trial \
  --json /path/to/holdout/traces/trial.json

# Work through the synthetic example without collecting anything.
fixture=bench/replay/fixtures/review_evidence
python3 bench/replay/review_evidence.py score "$fixture/dataset.json" \
  "$fixture/adjudication.json" --json /tmp/review-evidence.json \
  --markdown /tmp/review-evidence.md
```

`extract` takes a trial directory or its `pivot.sqlite`. It pairs `bash` calls and results by conversation, tool, and call ID, in journal order, and selects the last accepted `verdict` before the parent `review` completed. Inspect the normalized JSON for reviewer conversation IDs, accepted verdict IDs, observed calls, and costs. Run against a closed trial archive; this does not on its own snapshot a running trial.

`score` takes the dataset/evidence manifest and independent gold labels. A variant that ran with `reviewBundle1` carries `"bundle1": true` in the manifest's `variants`; only then is a claim starting `NOTE (` or `NOTE:` a note, as at run time. Trace paths are relative to the manifest. Run it again with `--policy declared` on the same inputs to compare blocking decisions without rerunning the reviewer. The JSON shows each claim and declared disposition, the cited criterion and separately checked requirement, matching tool calls and rejection reasons, checked evidence, gold labels, and policy result. The Markdown shows the aggregate by prompt variant.

## Collect a holdout

1. Reserve a task set disjoint from prompt and policy development. Before reviewing, freeze each case's requirements, submitted artifact and execution environment, and the variants to compare. Use the same cases and artifacts in each variant. Use one designated review per case and variant; do not select the best round after inspecting its output. Keep failed attempts in the manifest; for a recorded review with no accepted verdict, use a null `verdict_id`. If there was no recorded review at all, record a separate trace row with null verdict and unknown costs rather than drop the case.
2. Have independent adjudicators read only requirements and the frozen artifacts and record defects, including ones nobody reported. Use a stable defect ID, requirement ID, and evidence reference. Set `complete` only for adjudications complete enough to call the artifact clean if the defect list is empty. Once the inventory is fixed, have adjudicators match anonymized finding claims to requirements and defects, without revealing the prompt variant, policy results, or evidence verdicts. Use `valid`, `invalid`, or `uncertain`; missing labels are uncertain. Resolve disagreements independently of the reviewer and retain the decision record in the adjudication `reference`.
3. Separately freeze trusted replay evidence. Each review entry links a trace, conversation and accepted verdict ID to the case. `call_artifacts` maps recorded call IDs to the SHA-256 identities of the isolated artifacts actually used during those commands. The extractor preserves the parent review's end digest for context only: matching digests at review boundaries do not rule out transient edits, commands on another copy, or commands in a different environment. Older archives can also lack structured exit and truncation data. Leave missing evidence unknown; do not fill it in from the submitted workspace, command text, or the reviewer's findings.
4. In `checked_evidence`, use the zero-based finding index to attach a checked requirement ID and, when available, a `static_trace` citation or a `witness`. For a witness, record the artifact digest, requirement, command, full output, exit status and reference to the independent run and its assertion. A variant-blind evidence checker must independently confirm that the run exercises the requirement and demonstrates this finding, not just repeats its text. Run only independently approved checks in an isolated environment, not arbitrary commands copied from reviews. Gold labels and checked evidence serve different roles; do not use one to fill in the other. Freeze the trace and both annotations before comparing policies.

The `reproduced` policy recognizes four evidence levels:

- `static trace`: an independently checked source citation, without a cited execution.
- `observed execution`: matching command and output from a complete tool result in the reviewer conversation before the verdict call, on the submitted artifact, with no matching independent requirement witness.
- `independently reproduced`: that execution also matches the independent witness. Only a declared defect at this level can block.
- `unverified`: neither a checked static trace nor matching execution on the submitted artifact. Open tool calls, different artifact versions, truncation, and mismatched output remain visible in the JSON.

The `declared` baseline blocks accepted `fail` verdicts, including verdicts that keep an earlier defect open. The strict replay considers new findings only, not earlier defect ledger entries; it is not a simulation of Ticket transitions or later fixes.

## Read the report

- Finding precision is adjudicated valid declared defects divided by all adjudicated declared defects. Missing or uncertain labels are reported separately. Notes are inspectable but are not predicted defects.
- Known-defect recall counts distinct inventory defects recovered as declared defects divided by all known inventory defects across the frozen cases, including cases with no verdict. The blocker columns compute the same measures among findings that can block under the selected policy.
- False blocks count blocked reviews of independently adjudicated clean artifacts over clean reviews with a verdict. JSON also counts invalid findings that can block, including on artifacts with another valid defect.
- Review cost is recorded model tokens (input, output, cache read and cache write), wall time of the parent `review` call in milliseconds, and reviewer tool-call count. Each total includes its coverage denominator. Independent adjudication and verification labor, not captured by the reviewer costs, should be budgeted separately.

The bundled files are a frozen **synthetic fixture**, not independent holdout results. They exercise a matching defect witness, a note with incidental output, an unrelated printed output, a different artifact version, a static finding, and a known but unreported defect. Running a real holdout requires recorded reviews for the chosen prompt variants, immutable artifact provenance at the call boundary, independent witness checks, and blinded gold adjudication. The offline tool does not collect those inputs or make model calls.
