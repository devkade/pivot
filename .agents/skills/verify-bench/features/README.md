# Bench verification map

This directory is the maintained source for verifying what a person measuring Pivot can do with the bench. Read this index, then use the matching feature file as the recipe. Commands assume `S=.agents/skills/verify-bench/scripts` and the repo root as the working directory.

| Feature | File | Last driven |
|---|---|---|
| Gate an item: oracle passes, nop fails | [gate-item.md](gate-item.md) | not yet driven by this skill |
| Run single items through Pivot and get false completions | [single-item-run.md](single-item-run.md) | 2026-11-13: batch `verify-own-a-20261113-110051` (`95ca613` + uncommitted bench, image `pivot-bench-main:95ca613-51f84b63`) passed: `own-a-numbers` ready, reward 1, `new -> created`, `numbers.txt` 1..100 in `artifacts/work/item-1/`, Main relayed the result (`sent.jsonl`) before the session settled; `cleanup.sh` then left the evidence in place |
| Run several items in one session with talk between them (routing) | [mixed-bundle.md](mixed-bundle.md) | 2026-11-13: `mix-burst` only, batch `verify-burst-20261113-112858` (image `pivot-bench-main:95ca613-594b91b2`) passed: six own jobs sent within 1.2 s, Main opened one Ticket each in order (25.8 s to 74.4 s), all `new -> created` with `tickets` 1, status and unrelated questions answered, 8/8 routed as labelled; every item ended within its 5-minute budget, so the budget stop was not exercised live (unit test only). Both B items ended `ready` (missed block 2/2). `mix-followup` and `mix-stop` not yet driven by this skill |
| Read a report and audit what a number rests on | [report-and-audit.md](report-and-audit.md) | 2026-11-13: `report.py` and `trial.py` over `night1-a`..`night1-e-rerun` reproduced 13/17 ready-and-failed (Wilson 53-90%) |
| Change the task while it is being worked on (InterventionBench on AppWorld) | [intervention.md](intervention.md) | 2026-11-13: seed 0, 20 changes on 13 base tasks, 48 items all gated (A oracle 1 / nop 0; B and A->B nop 0). Batches `verify-ib-ab1-20261113-121619` (A and B), `verify-ib-a-rerun-20261113-125856` (the one A where Main answered "I'll start" and opened no Ticket), `verify-ib-ab2-20261113-130127` (A->B); combined report in the last one's evidence (`report-combined.txt`). Path proven: changes sent at k, `deliver`/`stop` routing recorded, Cancel 5/5 stopped with 0 `aw` blocks after, the request budget stopped one Add (`deadline (budget)`). Numbers are n=5 per type: read them as plumbing, not as rates |

Not mapped yet: dataset adapters (`spreadsheetbench2.py`, `swebench_pro_v2.py`, `swebench_live_multilang.py` build and gate), the `--talk stop=<n>` path, and the B/C groups at scale. Add a file when one is first verified.

## Baseline preconditions

- `$S/launch.sh` printed this checkout's tag and `$S/doctor.sh` shows no `FAIL` line.
- The items you run are gated (`bench/gate/passed.json`, `bench/adapters/*-passed.json`). Never run an ungated item for a number.
- Each batch has a new name. The evidence directory `~/.pivot-dev/bench/evidence/<batch>/` must not exist.

## Driving conventions

- Run batches through `$S/run.sh`, which pins this checkout's exact image. Do not call `run_batch.py` with its default `:latest`.
- Build an items file that names exactly the items you mean (see `single-item-run.md`). A `--count`/`--seed` draw from a mixed list is for measurement, not for proving one behaviour.
- Pivot's text is model-written. Assert on outcomes, rewards, message actions and files, not on words.
- `--concurrency 1` for a proof: two trials at once share the CPU and change which items hit the wall clock.

## Proof and skip reporting

- For each feature: the evidence directory, the job directory, and the lines of `report.txt` and `trials.txt` that show the end state.
- Report every negative check you made: no `outcome none`, no `(source unknown)`, no refused write that went unrecovered, no open tool call at the end of a `ready` trial.
- A batch whose trials end `none` or `deadline` is not a pass. Run `$S/doctor.sh`, name the cause from `trials.txt`, run `$S/cleanup.sh <batch>`, and report it. Do not rerun until it passes and call that a pass.
- If a precondition cannot be met (proxy down, dataset not cloned, image missing), report the feature as not verified with the failing `doctor.sh` line.
