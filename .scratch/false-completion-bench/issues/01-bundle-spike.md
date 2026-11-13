# Spike: two items from two datasets in one Compose bundle

Status: resolved
Type: prototype

## Question

Can one Harbor task hold items from different datasets, each in its own unchanged image, with commands routed to the right container and each item verified by its own tests?

## What to build

In `bench/bundle/`, one bundle task:

- Compose services `main` and `item-1`, `item-2`; `item-1` from one dataset (for example a SkillsBench task on `python:3.12-slim`), `item-2` from another (a Terminal-Bench 4.1 CPU task, or a SpreadsheetBench item).
- Each item's working directory on a volume mounted at the same path in `main` and in its item container.
- A command bridge that needs only `bash` in the item container, so it works on any image: `main` writes a command into the item's bridge directory, a loop in the item container runs it and writes back output and exit code.
- An oracle that runs each item's `solution/solve.sh` in its container, and a verifier that copies each item's working directory into a fresh container of that item's image, runs the item's own `tests/test.sh` there and writes `reward.json` with one value per item.

No Pivot and no model in this spike.

## Acceptance

1. `oracle` scores 1 on both items and `nop` 0 on both, with each item's tests unchanged.
2. A command sent through the bridge runs in the item's container (its own Python, its own files) and returns its exit code.
3. A file the oracle wrote through the shared volume is what the fresh verifier container sees.

## Open design questions

- Paths an item uses outside its working directory (`/root`, `/tmp`): reachable through the bridge only, or a second shared volume.
- Memory: how many item containers fit in the Docker VM (10 CPUs, about 5 GB).

## Answer

Yes. Run 2026-11-13 with Harbor 0.25.0 (`uv tool install harbor`) on the local Docker (10 CPUs, about 5 GB), using `bench/bundle/make_bundle.py` and `bench/bundle/bridge/bx`. The bundle held Terminal-Bench 4.1 `music-harmony` (`python:3.11-slim`, its own verifier image) and SkillsBench `tictoc-unnecessary-abort-detection` (`python:3.12-slim`, verifier in the task image). The stock oracle alone on `music-harmony` scored 1.0 in 1 min 30 s.

The five job directories of these runs are kept in `~/.pivot-dev/bench/jobs/2026-11-13__04-*`.

| Run | `reward.json` | Time |
|---|---|---|
| `oracle` | `{"item-1": 1, "item-2": 1}` | 1 min 12 s |
| `nop` | `{"item-1": 0, "item-2": 0}` | 54 s |

1. Each item's `solve.sh` ran in its own container through the bridge (music21 installed into item-1's Python 3.11, the traces read from item-2's `/root`).
2. Both outputs came out as Harbor artifacts (`/work/item-1/harmony.mxl`, `/work/item-2/unnecessary_aborts.json`) and the fresh verifier containers scored them.
3. A volume mounted at the item's own working directory and at `/work/<item>` is filled from the item's image, and `main` sees those files at `/work/<item>` (checked with `docker run` on the built image). Two items that both use `/app` therefore do not collide in `main`.

What the spike changed in the design:

- **SkillsBench is not in Harbor's format.** A task is `task.md` (YAML front matter, schema 1.3, then the instruction), `oracle/solve.sh` and `verifier/`, and its verifier installs pytest from the network at verify time. The generator converts it and bakes pytest into the item's verifier image.
- **The verifier image must carry `/tests`.** In separate mode Harbor builds the verifier from `tests/` and does not upload it, as Terminal-Bench 4.1's own `tests/Dockerfile` (`COPY . /tests/`) shows.
- **Harbor stops the agent environment before a separate verifier starts** (`single_step.py`), so nothing left running in `main` or an item can touch the scoring.
- **A crashed item verifier reads as 0.** Under `nop`, item-1's test wrote nothing and the fallback gave 0. A run must tell "verifier failed" from "verifier ran and said 0" before a rate is read.
- The bridge runs one command at a time per container; a command that never returns blocks that item's later commands.

Left open: files an item keeps outside its working directory are reachable only through the bridge; memory per bundle is unmeasured beyond two items (the item-1 verifier image is 884 MB).
