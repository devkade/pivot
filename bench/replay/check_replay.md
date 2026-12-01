# Replay archived fail-first checks

A check can reject the unchanged workspace and pass the correct result without rejecting a plausible wrong result. This offline audit tests individual check versions; it does not rescore the live completion gate or estimate the causal effect of check authorship.

## Run the example

```sh
out=$(mktemp -d)
python3 bench/replay/check_replay.py bench/replay/fixtures/check_replay/audit.json \
  --trusted --json "$out/report.json" --markdown "$out/report.md"
cat "$out/report.md"
```

The fixture contains an unchanged output, a correct output with value 42, and an off-by-one near miss. The prefix check fails on the base and passes on the correct output, but falsely accepts the near miss. The check expecting 43 falsely rejects the correct output. The third check has a recorded hash but no saved file, so none of its pairs are scored. `test_fail_to_pass_can_hide_false_accept_and_other_check_false_rejects` and `test_unavailable_version_never_executes_changed_check` cover these cases.

## Audit a saved task

Use the same command with a manifest for one task; see the [example manifest](fixtures/check_replay/audit.json). Paths in `path` and `archived_file` are relative to the manifest directory unless absolute.

- `artifacts`: one `base` (the unchanged workspace), at least one `correct`, and at least one `near-miss`. Point `path` at each saved workspace directory, not a patch or a verifier log. Start with existing artifacts, such as `artifacts/work/<item>` in an archived Harbor trial. Give each an `id` and `label_evidence`: the independent task requirement, verifier result, or review that establishes the label without using the audited check.
- `checks`: unique `id` per check version, `command` as originally recorded, `file` as a workspace-relative destination, `sha256` from the registration, and `archived_file` for the saved bytes. For builder-authored checks, copy the command and hash from the successful `check` tool result's `details.pivotCheck` in the archived `agent/pivot/pivot.sqlite` transcript. If the recorded file was absolute under the original workspace, specify its workspace-relative location here; do not rewrite the command. Do not substitute a hash of the final workspace's check if the registration version is gone. Set `authorship` to `builder-authored` or `independently-specified` from provenance, not from the replay result.
- `assertion_exit`: the exit code that means the check ran and its assertion failed. Use the check runner's exit convention, not the registration's nonzero exit alone. For example, `grep` returns 1 for no match and 2 for a read error. Do not use a check in this audit if it uses the same exit code for assertion failure and runner failure and you cannot distinguish them. Nonzero codes other than `assertion_exit`, signals, timeouts, and copy or launch failures are runner errors.

Every check version is read and hash-verified before use. Each check–artifact pair gets a fresh scratch copy with that same version staged at `file`. If the version is missing or changed, the audit does not run any artifact for that check. Otherwise an absent workspace is marked missing rather than rejected. A command runs under `/bin/bash` with the scratch workspace as its working directory, a minimal `PATH`, and scratch `HOME` and `TMPDIR`. Reproduce the dependencies of the original check in the replay environment; the tool does not recreate the original item image, external data, or absolute workspace paths. If the check calls helpers, preserve their original versions in every workspace as well; only `file` is hash-verified and overlaid by the tool.

**Use only trusted inputs.** A scratch directory keeps ordinary relative-path writes out of the saved workspaces; it is not a security sandbox. The commands and workspace code run with the current user's permissions. Before confirming `--trusted`, review both, or use a disposable environment without host mounts, credentials, or network access. The audit needs no model or live trial. Its cost is one workspace copy and at most one shell check per pair, with a 60-second command timeout by default (`--timeout`).

## Read the report

A check shows fail-to-pass when the base produces an assertion failure and at least one correct artifact passes. It shows `no` if the base passes or all correct artifacts are rejected, and `unscored` when missing or invalid runs prevent a verdict. A passing near miss is a false accept; an assertion failure on a correct artifact is a false reject, even when another correct artifact passes. Neither finding requires fail-to-pass.

The Markdown report gives both error counts over their respective scored pairs, coverage over all planned pairs, the unscored breakdown, and per-pair outcomes. JSON also preserves labels, replay configuration, exits, diagnostics, and bounded command output. Unscored pairs enter coverage but not the error denominators. These counts describe the selected artifacts and checks only. Compare authorship only after collecting paired evidence that holds everything else fixed.
