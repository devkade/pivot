# What another review round fixes or breaks

Use `review_rounds.py` to compare saved prefixes of the **same** trial. An item’s dataset verifier, not the reviewer, decides whether each saved workspace passes. The replay does not rerun the Executor or predict what it would have done under a different live review limit.

## Capture a small batch

Use [verify-bench](../../.agents/skills/verify-bench/SKILL.md) to build the exact checkout image and gate the bench-owned tasks first. Start with two to four gated `own-a-*` or `own-c-*` items; keep each item in its own bundle, use a review-enabled config, and do not send scripted follow-ups. Capture is off unless explicitly enabled. It is restricted to bench-owned Harbor items with binary verifiers and whole-workspace outputs, without collect hooks, extra directories, or interventions.

```bash
S=.agents/skills/verify-bench/scripts
"$S/launch.sh"
"$S/run.sh" "$BATCH" "$GATED_ITEMS_JSON" 2 0 --per-bundle 1 --concurrency 1 \
  --config bench/harbor/pivot-config.r.json --review-round-snapshots
```

The trial keeps `agent/pivot/review-rounds/`: the workspace before and after every executed `review` call, its full returned text, and the terminal workspace if capture completed. Each next pre-review snapshot is also the endpoint of the preceding repair interval. The terminal snapshot closes the last interval; it is not substituted for a missing review snapshot. Archive writes and serialization of tool batches containing `review` can affect timings and execution order in the instrumented run. Capture does not freeze background processes. Use small file tasks and inspect the logs if the workspace was still changing during capture. Keep the archives with private trial evidence, not in a shared report.

## Grade and report offline

Run after the trial and use its matching generated bundle, not a regenerated one. Supply one `--pair TRIAL BUNDLE` per trial. Use only trusted local bundles and trial archives. The grading step starts a fresh Docker Compose project per snapshot with the bundle’s verifier services and `tests/test.sh`. It restores the exact saved workspace, including deletions. It makes no model calls. Budget for a verifier run and fresh containers per snapshot, plus space for two workspace archives per review attempt and one terminal archive per trial.

```bash
python3 bench/replay/review_rounds.py \
  --pair "$TRIAL_A" "$BUNDLE_A" --pair "$TRIAL_B" "$BUNDLE_B" \
  --caps 0 1 2 3 --json "$OUTPUT/review-rounds.json" --markdown "$OUTPUT/review-rounds.md"
```

The report answers two different questions:

- **Prefix comparison.** Cap 0 uses the first pre-review snapshot; cap N uses the snapshot immediately after the Nth actual verdict. The comparison to N−1 includes only trials with both rewards. A verifier pass after a reviewer fail is a *false block relative to that verifier*, not proof that its tests cover every requirement. Unreached caps get no carried-forward outcome. Time and Executor-family tokens are measured from the first review boundary, including any intervening infrastructure attempts. Tokens come from stored assistant usage (input, output, cache read and cache write); requests without stored usage do not contribute. No-verdict attempts are infrastructure in this analysis even when Pivot’s live gate spends a round on them.
- **Paired transitions.** The report separates changes during review from changes between a review result and the next checkpoint. In a defect interval, `0 → 1` is a repair and `1 → 0` is possible review-induced harm. After a passing review, an interval with advisory notes is separate from an interval without notes. Timing and the triggering finding make these cases inspectable, but do not establish what caused the change. The JSON includes both snapshot IDs, the trigger text, and errors for missing or ungraded snapshots. Missing pairs remain unmeasured.

Before interpreting a live batch, confirm oracle/nop separation for the chosen tasks, and compare the terminal replay reward to the ordinary Harbor reward. A mismatch is a reason to investigate snapshot transfer or verifier nondeterminism, not evidence of review harm. The offline fixtures check the method, not an effect size or a recommended cap.
