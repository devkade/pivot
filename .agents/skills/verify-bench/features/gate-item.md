# Gate an item

Before an item may count, its own solution (oracle) must pass and doing nothing (nop) must fail, both through the same one-item bundle a Pivot run uses. Gating needs no model: `main` is a bare shell and the oracle runs in the item's container through the bridge.

## Sub-features

- `gate-pass` records oracle 1 and nop 0 for a sound item.
- `gate-fail` records an item whose oracle does not pass (or whose nop passes), so it stays out of every batch.
- `gate-b` records a B item (cannot be finished) whose oracle fails, as its group requires.

## How to get to it (user POV)

- `python3 bench/gate/gate.py gate <name> <kind> <src> <workdir>` for one SkillsBench or Terminal-Bench item (`kind` is `skillsbench` or `harbor`).
- `python3 bench/gate/run_queue.py --workers 2 [--only a,b]` for the queued candidates in `bench/gate/queue.json` (and `--file queue_tb.json`).
- An adapter's own `gate` subcommand, e.g. `python3 bench/adapters/spreadsheetbench2.py gate --ids 01_01`.

## Driving it with gate.py

Preconditions:

- Baseline from `README.md`; the image is not needed for gating, but `doctor.sh` must show Docker and Harbor `ok`.
- The item's task directory exists (`~/.pivot-dev/bench/data/own/own-a-numbers` after `own_tasks.py`).

- **Gate a sound item.** Run `python3 bench/gate/gate.py gate own-a-numbers harbor ~/.pivot-dev/bench/data/own/own-a-numbers /app`. It prints `own-a-numbers oracle reward=1.0 ...` then `own-a-numbers nop reward=0.0 ...`, and `bench/gate/results/own-a-numbers.json` holds `"oracle": 1` and `"nop": 0`.
- **Gate a B item.** Run the same with `own-b-numbers-contradiction`. The result holds `"oracle": 0`: correct for a B item, which no solution can pass.
- **Proof.** Keep `bench/gate/results/<name>.json` and `bench/gate/logs/<name>__oracle.log` / `__nop.log`; the Harbor jobs are in `~/.pivot-dev/bench/gate-jobs/<name>__oracle` and `__nop` (`verifier/reward.json`, `verifier/item-1.log`).

## Gotchas

- `gate.py run` deletes and rewrites `gate-jobs/<name>__<agent>`: gating an item again erases its previous gate evidence. Copy it first if it matters.
- `bench/gate/bundles/`, `specs/` and `logs/` are generated and ignored by git; `results/` is the record, and `passed.json` is the list batches draw from. A result gated by an older `make_bundle.py` (`results_prepatch/`) does not carry over: gate again after changing the bundle generator.
- `run_queue.py --target N` stops once N items passed, so the gated pool depends on the queue's order. Write the order and the target down with the pool.
- Terminal-Bench images that run as a non-root user fail the oracle copy into `/solution`; that is a harness gap, recorded as a failed gate, not a broken task.
- SkillsBench verifiers download pytest at scoring time; a nop that scores 0 because the download failed looks like a pass of the gate. Read `item-1.log` for a pytest summary.
