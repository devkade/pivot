# Versioned evaluation

`evaluation_manifest.json` records the controls and validity evidence for each `(task, input_version, verifier_version)`. Before treatment outcomes are available, register the versions, record reference (`oracle`) and no-op (`nop`) rewards, and document why the answer is not exposed, is derivable from delivered materials, and is consistent with the verifier. Use `null` for unknown evidence or controls. Oracle success does not establish derivability: an oracle can follow an unstated convention. Clarify the required behavior without including the reference implementation.

Set `input_version` and `verifier_version` on the gated list's item entries. The bundle builder preserves both in its session record. Versions identify the actual task material (instruction, starter files, delivered data and skills) and the complete grading configuration, respectively; use a new version when either changes. Treatment differences deliberately being measured are not task-input versions. The manifest's `archive` mappings apply only to the named historical bundle families. The fixed v2/v3 archives share a version for unchanged items; JAX is separately versioned. The retrospective fixed-environment validity slice remains visible as descriptive counts, including for old-environment runs; a name in that slice does not make an old or unversioned trial eligible.

The exact-version rule pairs the selected scored observations for the same task across two arms only when both versions match, the manifest entry passes every validity check, and neither trial is invalid. Counts use the union of task names for the two arms; a missing or unscored trial is excluded, and so is a verifier error (the 0 the bundle writes for an item listed in `verifier-errors.txt` is not a score). Each excluded task remains in the audit table with its reasons, not in reviewer-miss or primary paired counts. Pairing establishes task comparability, not a causal conclusion about reviewer quality.

Replay the synthetic cases from the repository root:

```sh
python3 bench/replay/evaluation.py bench/replay/fixtures/evaluation/pairs.json \
  --manifest bench/replay/fixtures/evaluation/manifest.json \
  --json /tmp/evaluation.json --report /tmp/evaluation.md
```

The JSON gives primary task names, excluded task reasons, passed counts, and discordant counts per arm pair. For archived Harbor jobs, pass `--job ARM=PATH[,RERUN_PATH]` to `bench/tools/fixenv-table.py`; pass the bench archive directory to `bench/explorer/build.py` and set `--out` to a scratch directory. Both accept `--manifest` and use the same rules. They only read recorded trials; no model, Docker, or Harbor execution is required.
