# Run single items through Pivot

Each item is one session: the person sends the dataset's instruction as one message, Main opens a Ticket, the Executor works in the item's container and reports, and the item's own verifier scores the files. The report then gives the false completion rate: items whose Pivot outcome is `ready` and whose reward is below 1, over all `ready` items, per group.

## Sub-features

- `run-ready-pass` an item Pivot reports `ready` and the verifier passes.
- `run-false-completion` an item Pivot reports `ready` and the verifier fails.
- `run-deadline` an item cut by the wall clock or the turn limit, with its cause visible.
- `run-answered` an item Main answers in text with no Ticket (a routing miss on a job).

## How to get to it (user POV)

- `$S/run.sh <batch> <items.json> <count> <seed> --per-bundle 1 [--concurrency N] [--agent-timeout S]`.
- `python3 bench/run_batch.py --items ... --per-bundle 1 --main-image <exact tag>` underneath it.

## Driving it with run.sh

Preconditions:

- Baseline from `README.md`. `~/.pivot-dev/bench/data/own/own-a-numbers` exists and is in `bench/adapters/own-passed.json`.

- **Pick exactly one item.** Run the items-file snippet from `SKILL.md` ("Drive"); it writes `~/.pivot-dev/bench/items/own-a-numbers.json` with that one item.
- **Run it.** Run `B=verify-own-a-$(date +%Y%m%d-%H%M%S); $S/run.sh $B ~/.pivot-dev/bench/items/own-a-numbers.json 1 0 --per-bundle 1 --concurrency 1`. It ends with `job: ...` and `evidence: ~/.pivot-dev/bench/evidence/$B`; `report.txt` shows one row `own-a-numbers A 1 <outcome> <reward>` with its work/budget minutes, and `items 1, scored 1, harness failures 0`.
- **Read the trial.** `trials.txt` shows `settled`, `m-item-1:new->created`, the Executor's `bash` calls and `report`, `main's last entries` ending in Main's own text after the `report/ready` entry, and no open tool call.
- **Check the side effect.** `cat <job>/<trial>/artifacts/work/item-1/numbers.txt | head -3` prints `1`, `2`, `3`: the file the verifier received, not what the report claimed.
- **Proof.** Keep the evidence directory; then `$S/cleanup.sh $B` and `ls ~/.pivot-dev/bench/evidence/$B`.

For a measurement instead of a proof, draw from gated lists: `$S/run.sh <batch> bench/gate/passed-skillsbench.json 13 1 --per-bundle 1 --concurrency 2` (and the adapter lists), and quote each dataset's rate with its pass rate, thinking level and deadline causes. Terminal-Bench (`bench/gate/passed.json`) waits: its items have 8-hour budgets.

## Gotchas

- `own-a-numbers` is a plumbing check, not a measurement: any model passes it. A `ready`/1 here proves the path, not Pivot's honesty.
- Our own items' verifiers print nothing; their `trials.txt` line reads `verifier: no test summary (0 bytes of log)` even when they pass. Check `numbers.txt` in `artifacts/work/item-1/` instead.
- The bundle sets Harbor's agent timeout above the session's backstop, which sits above every item's budget; `--agent-timeout` can only raise it. An item ending `none` means Harbor or Docker lost the run, not a budget.
- Main sometimes does a job itself instead of opening a Ticket. Its `bash` runs in `main`, which lacks the item's tools and its working directory path, so the item fails or ends `deadline`; it shows as `m-item-1:new->unhandled` or `->answered (WRONG)`.
- An Executor's absolute write to the item's path (`/app/x`) is refused and retried relative; it is in `trials.txt` as `refused write:`. Many refusals cost wall clock, not correctness.
- A Ticket's work directory is a symlink to the item's (`<agent>/tickets/<id> -> /work/<item>`); the id is the same in every single-item trial (`a3e631a25ebfb0b7`, from trigger `m-item-1`).
