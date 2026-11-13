# Read a report and audit what a number rests on

The report joins each item's Pivot outcome with its verifier's reward and prints, per group, the false completion rate (A, C), the missed block rate (B), the pair (`ready` and passed over all items), and routing per message label. The audit shows, per trial, what Pivot did and what the harness did to it, so a number can be traced to Pivot, the model, the task or the harness.

## Sub-features

- `report-rates` per-group rates with Wilson 95% intervals, from one or several job directories.
- `report-exclusions` harness losses (`none`), verifier errors and unknown sources counted and left out of the rates.
- `audit-failure-cause` each `ready`-but-failed item has a verifier summary, or is marked as having none.
- `audit-deadline-cause` each `deadline` names what was open at the end: a tool call, a model request, or nothing.

## How to get to it (user POV)

- `python3 bench/report.py <job dir> [<job dir>...] [--json out.json]`.
- `$S/trial.py <job dir or trial dir>... [--json out.jsonl]`.
- Both are written into the evidence directory by `$S/run.sh`.

## Driving it with report.py and trial.py

Preconditions:

- One or more Harbor job directories under `~/.pivot-dev/bench/jobs/`, with their bundles still under `~/.pivot-dev/bench/bundles/` (the report reads each bundle's `session.json` and `.spec.json`).

- **Rates.** From the repo root run `J=~/.pivot-dev/bench/jobs; python3 bench/report.py $J/2026-11-13__05-46-34 $J/2026-11-13__05-58-46 $J/2026-11-13__06-17-37 $J/2026-11-13__06-27-53 $J/2026-11-13__06-38-59`. The summary reads `items 35, scored 30, harness failures 5, verifier errors 0, unknown source (no group, not rated) 0` and `false completion rate: 13/17 = 76% [Wilson 95% 53%-90%]`.
- **Failure causes.** Run `$S/trial.py $J/2026-11-13__05-46-34 ...` (the same job dirs). For each `outcome ready, reward 0` line the `verifier:` field is a pytest summary (`1 failed, 9 passed ...`) or `no test summary (0 bytes of log)`; the second kind is an unexplained 0 and is reported as such.
- **Deadline causes.** In the same output, a `deadline` trial with `open at the end: executor bash ... started 12.9 min before the end` was waiting on a command; `model requests open at the end: 1` with no open tool call was waiting on the provider (`tb-photonic-waveguide-routing` in `night1-d`).
- **Proof.** Save both outputs with `--json` into the evidence directory and quote the lines you rely on.

## Gotchas

- A rate is per group and per dataset. Do not pool A with B or C, and do not compare datasets; put each dataset's pass rate beside its rate.
- `ready` means the Executor's own `ready` Report: it seals the Ticket at once (`packages/core/src/report.ts`), with no check by Main. That is the claim being scored.
- Rewards below 1 count as failed. Partial rewards exist (`sb-tictoc-unnecessary-abort-detection` scored 0.1).
- `deadline` items are not in the false completion rate, so the rate is over the items that finished inside the limit; with many deadlines it describes the fast subset only.
- The 5 `none` rows of night1 are the runs a cleanup killed and `night1-e-rerun` repeated; they are excluded because the loss did not depend on the outcome. A `none` with another cause needs its own explanation.
- Old trials (before the session waited for Main's run) end right after the `ready` Report: `main's last entries` ends in `report/ready` with no Main turn after it.
