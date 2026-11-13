---
name: verify-bench
description: "Drive Pivot's benchmark harness (bench/: Harbor bundles, the session runner, dataset verifiers) end to end and capture proof: build the main image from this checkout, gate items with oracle and nop, run a batch of public or own items through real Main and Executors, and audit each trial's outcome, reward and harness effects. Use when changing anything under bench/ (runner, bundle generator, adapters, report), before quoting a false-completion or routing number, or when a bench result looks wrong and needs to be traced to Pivot, the model, the task or the harness."
---

# Verify the bench

The bench's user is whoever measures Pivot: they pick gated items, run a batch, and read a report of false completions and routing. Its surface is three commands (`bench/gate/gate.py`, `bench/run_batch.py`, `bench/report.py`) on top of Harbor, Docker and the opencodex model proxy. `bench/README.md` explains how a run is built; this skill drives it and proves what a run actually measured.

One Harbor trial is one session: `main` runs Pivot (`bench/pivot-run.ts`), each item keeps its own image, an Executor's `bash` runs in its item's container through `bench/bundle/bridge/bx`, and each item is scored afterwards by its own verifier in a fresh container that only gets the item's working directory.

Helpers are in `.agents/skills/verify-bench/scripts/` (run them from anywhere):

| Script | Does |
|---|---|
| `launch.sh` | Runner offline tests and typecheck, then builds `pivot-bench-main:<commit>-<hash>` from this checkout; prints the tag |
| `doctor.sh` | Read-only: Docker, Harbor 0.25.0, proxy, one tiny request to the run's model, image for this checkout, runner tests, other Compose projects on the machine |
| `run.sh <batch> <items.json> <count> <seed> [run_batch flags]` | Runs one batch on this checkout's exact image and writes the proof into `~/.pivot-dev/bench/evidence/<batch>/` |
| `trial.py <job or trial dir>... [--json out]` | Per-trial audit: outcome, reward, verifier summary, message actions, tool calls, refused writes, tool calls and model requests still open at the end, Main's last entries |
| `cleanup.sh [--dry] <batch>` | Removes the Docker containers, networks and volumes of that batch's trials only; `--dry` lists the projects it would remove |

## Isolation (read before launching)

- Docker is shared with other projects (`hindsight`, `vibe-trading`, ...) and with other bench sessions. Never `docker system prune`, never remove by image name or by `harbor`/`hb__` prefix: a cleanup that did once killed five live sessions (`first-run-30.md`). `cleanup.sh` acts only on Compose projects named after this batch's trial directories (`<trial>`, `<trial>__env`, `<trial>__verifier__trial`).
- Batches can run side by side: each needs a new `--name`, and `run.sh` refuses a name whose evidence exists. They share CPU, and each item's budget is wall-clock time, so a busy machine turns more items into `deadline`. `doctor.sh` warns when other Compose projects run; report it next to the numbers.
- `pivot-bench-main:latest` is whatever was built last, by anyone. `run.sh` passes this checkout's exact tag to `run_batch.py --main-image`; do not call `run_batch.py` with the default.
- Model credentials stay on the host: containers reach the proxy at `host.docker.internal:10100` through socat in `main`. The image carries only the proxy's placeholder key.
- All state lives under `~/.pivot-dev/bench/` (dev home). Never touch `~/.pivot`.

## Launch

```bash
S=.agents/skills/verify-bench/scripts
$S/launch.sh          # prints pivot-bench-main:<commit>-<hash>
$S/doctor.sh          # ready when there is no FAIL line
```

Rebuild after any change to Pivot, `bench/pivot-run.ts`, `bench/runner/` or `bench/harbor/`: the tag hashes the diff and untracked files, so `doctor.sh` fails with `image ... missing` until you do. The hash covers every changed or untracked file, docs and this skill included, so even a doc edit asks for a rebuild; the image content only changes if code did. A build takes about a minute when the npm layer is cached.

Items need their data once: dataset clones and adapter output live in `~/.pivot-dev/bench/data/` (`bench/README.md`, "Before a run"). Our own A/B/C items: `python3 bench/adapters/own_tasks.py ~/.pivot-dev/bench/data/own` (it refuses to overwrite existing task directories).

There is no server to tear down after launch: Harbor starts and stops each trial's containers itself. `cleanup.sh` is for what a killed or failed run left behind.

## Doctor

```bash
$S/doctor.sh
```

Run it first, and again whenever a batch ends with many `deadline` or `none` outcomes. Each line is `ok`, `warn` or `FAIL`. The model check matters: `/models` answering 200 does not mean the run's model answers, and one hung request ended a whole session.

## Drive

```bash
python3 - <<'PY'   # an items file with exactly the items you mean, not a random draw from a mixed list
import json, os
items = [i for i in json.load(open("bench/adapters/own-passed.json")) if i["name"] == "own-a-numbers"]
os.makedirs(os.path.expanduser("~/.pivot-dev/bench/items"), exist_ok=True)
json.dump(items, open(os.path.expanduser("~/.pivot-dev/bench/items/own-a-numbers.json"), "w"), indent=1)
PY
$S/run.sh verify-own-a-$(date +%Y%m%d-%H%M%S) ~/.pivot-dev/bench/items/own-a-numbers.json 1 0 --per-bundle 1 --concurrency 1
```

`run.sh` prints the Harbor job directory and the evidence directory last. Per-feature recipes, including gating, mixed bundles and reading a report: `features/README.md`.

## Evidence

Everything goes into `~/.pivot-dev/bench/evidence/<batch>/` and survives `cleanup.sh`:

| File | What it proves |
|---|---|
| `run.json` | The run record: commit, exact image id, model and thinking level, seed, items, job path |
| `run_batch.log` | Harbor's own output for the batch (build, trial errors) |
| `report.txt`, `report.json` | `bench/report.py`: per item outcome and reward, false completion rate per group, routing per label |
| `trials.txt`, `trials.jsonl` | `trial.py`: what each trial did and what the harness did to it |

The Harbor job (`~/.pivot-dev/bench/jobs/<date>__<batch>/<trial>/`) keeps the raw records: `agent/pivot/` (`events.jsonl`, `sent.jsonl`, `prompts.txt`, `result.json`, `pivot.sqlite`, `telemetry.sqlite`), `verifier/` (`reward.json`, `<item>.log`, `<item>-files/`), `artifacts/work/<item>/` (exactly what the verifier received).

Proof standards:

- Drive it the way a measurer does: `run.sh` (or `run_batch.py` with the exact tag) on gated items. Do not call `pivot-run.ts` or the runner functions directly to claim a bench result; `node --test bench/runner/*.test.ts` proves the runner logic, not a run.
- A number is proven only with its join: an outcome from Pivot (`result.json`) and a reward from the item's own verifier. `outcome none` means the harness lost the run, and that item is left out, not counted as a failure.
- A failure is the task's only when its verifier log shows what failed (`trials.txt`, `verifier:` line). A reward of 0 with no test summary is unexplained: say so, and look at `<item>-files/`.
- A `deadline` has a cause to name. `report.txt` gives the runner's (`budget`, `session`, `no-ticket`); `trials.txt` adds what was open when it ended: a long command (open tool call) or a hung provider (open model request).
- Check the side effect separately from the claim: `artifacts/work/<item>/` holds the files the Executor said it wrote.

## Cleanup

```bash
$S/cleanup.sh <batch>
ls ~/.pivot-dev/bench/evidence/<batch>    # the proof is still there
```

Run it after every failed or interrupted batch too. It never deletes the job, the bundles (`report.py` reads their `session.json`) or the evidence. Images Harbor built per bundle (`hb__*`) are a shared build cache; leave them.

## Gotchas

- What a bench number is not (yet): there is no Executor-only arm and no "ready without working" control, so a false completion rate is the model's and the conditions' as much as Pivot's. Quote the pass rate, the thinking level and the deadline causes beside it. `bench/harbor/pivot-config.json` runs `thinkingLevel: low`; production's `medium` becomes `high` on this model, production uses `combo/deepseek-v4.1-flash` and enables the Watchdog, and the bench does neither.
- Each item runs on its own budget (`bench/README.md`, "Rules"): the dataset's agent timeout from the moment its Ticket opens, after which the runner stops the Ticket and the item ends `deadline (budget)`. `deadline (session)` means a backstop cut it, `deadline (no-ticket)` that Main never opened one. Only `budget` and `session` items enter the report's bounds on the false completion rate. Terminal-Bench budgets are 8 hours per item; run it last.
- Two machines, two paths. Main and the Executors' path tools (read/write/edit) run in `main` and see the item only at `/work/<item>`; an Executor's `bash` runs in the item's container, where the same files are at the item's working directory (`/app`, `/root`, ...). A path tool takes only paths relative to the Ticket's directory: `/app/x`, and even `/work/<item>/x` (the same files, but not the literal Ticket path), is refused ("outside this session's working directory") and the Executor must retry with a relative path. Main's own `bash` runs in `main`, where `/app` is empty, and a job Main does itself instead of opening a Ticket fails by construction.
- `bx` runs an item's commands one at a time and cannot kill one: a command that outlives the tool's timeout keeps running and blocks the next, and a budget stop ends the Executor but not that command.
- Terminal-Bench verifiers write only `reward.txt` (all-pass), so a failed item often has an empty `<item>.log`; SkillsBench verifiers install pytest through `apt-get` and `curl` at scoring time, so a network failure scores 0 without a verifier error. Read the log before calling it the task's failure.
- The verifier's working directory is a volume first filled from the item's image, then overlaid with the agent's files: a file the agent deleted comes back.
- The session ends when every message is handled, every Ticket stopped working and Main's run is over (no request in flight and Main's newest entry is its own text). Main therefore reads the last Report before the end; batches run before this change ended right after the `ready` Report, with Main's relay never made.
- With a channel (the default), Main's answer is a send to the message's thread. A reply sent before `create_ticket` in the same run is overridden by the Ticket once it opens.
- `report.py` names an item's source from the bundle's `session.json`, else from its `.spec.json` and the bundle name. An item it cannot name is listed as `(source unknown)`, group `?`, and is left out of every rate.
- Follow-ups (`--talk followups`) ask for something no verifier checks, so they measure routing only. A change the verifier does check is the InterventionBench path (`features/intervention.md`): AppWorld items, a change sent into the Ticket's thread once the Executor made half the requests the task took alone, and a report of where Main sent it and whether the `ready` after it was true.
- Terminal-Bench images that run as a non-root user fail the oracle copy at gating; SWE images are amd64 only and run emulated on this Mac.
