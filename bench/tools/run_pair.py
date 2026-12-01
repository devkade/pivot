#!/usr/bin/env python3
"""Runs two batches side by side on one host, their trials started in item-number order across both (R 08, then
R-terra 08, R 09, ...), under one host-wide cap on running trials (lead 2026-11-26: R and R-terra share the slots, in
the same hours and proxy state).

usage: run_pair.py --host-cap 4 [--repo CHECKOUT] BATCH=JOB_DIR [BATCH=JOB_DIR ...]

Each BATCH is under BENCH_HOME/bundles/<batch>/tasks (default bench home: ~/.pivot-dev/bench). Build bundles with
run_batch.py --dry if the batch has not started. JOB_DIR is its Harbor job directory, existing (bundles with a trial there
are skipped) or new. Each bundle runs as `harbor trial start` into its batch's job directory. A trial starts only while
the host runs fewer than --host-cap trial `main` containers (all jobs), and the runner waits for each new container to
appear before the next start, so the count it reads is current. <bundles>/<batch>/HOLD pauses that batch's starts only.
At the end, one record per batch goes to runs.jsonl.
"""
import argparse
import fcntl
import json
import os
import subprocess
import time
from pathlib import Path

BENCH = Path(os.environ.get("BENCH_HOME", Path.home() / ".pivot-dev" / "bench")).resolve()
REPO = Path(__file__).resolve().parents[2]
AGENT = "bench.harbor.pivot_agent:PivotAgent"
START_LOCK = BENCH / ".start.lock"


def mains() -> list[str]:
    out = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
    return [n for n in out if n.endswith("__env-main-1")]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host-cap", type=int, required=True)
    ap.add_argument("pairs", nargs="+")
    # Item numbers to run (e.g. 10,14,16,18); others are left out, as on a host that runs only part of a batch.
    ap.add_argument("--only", default=None)
    # The checkout whose bench/harbor agent module runs the trials and whose commit the record names.
    ap.add_argument("--repo", default=str(REPO))
    a = ap.parse_args()
    batches = []
    for spec in a.pairs:
        batch, job = spec.split("=", 1)
        job_dir = Path(job).resolve()
        job_dir.mkdir(parents=True, exist_ok=True)
        tasks = BENCH / "bundles" / batch / "tasks"
        # Harbor names a trial <bundle cut to 32 characters, trailing '-' dropped>__<id>: a bundle has started when one of
        # those prefixes begins it.
        prefixes = [p.name.rsplit("__", 1)[0] for p in job_dir.iterdir() if p.is_dir() and "__" in p.name]
        bundles = sorted(p.name for p in tasks.iterdir() if p.is_dir() and (a.only is None or p.name[:2] in a.only.split(",")))
        begun = [b for b in bundles if any(b.startswith(prefix) for prefix in prefixes)]
        batches.append({"batch": batch, "job": job_dir, "tasks": tasks, "todo": [b for b in bundles if b not in begun], "skipped": begun})
    # Item-number order across batches; a batch listed earlier goes first at the same number.
    queue = sorted(((b["todo"][i][:2], k, b["todo"][i]) for k, b in enumerate(batches) for i in range(len(b["todo"]))))
    env = {**os.environ, "PYTHONPATH": a.repo}
    commit = subprocess.run(["git", "-C", a.repo, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    started_at = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    print(json.dumps({"pair": [b["batch"] for b in batches], "host_cap": a.host_cap, "order": [f"{batches[k]['batch']}:{n}" for _, k, n in queue],
                      "skipped": {b["batch"]: b["skipped"] for b in batches}}, indent=1), flush=True)
    running: dict[tuple[int, str], subprocess.Popen] = {}
    exits: dict[str, dict[str, int]] = {b["batch"]: {} for b in batches}
    while queue or running:
        for key, proc in list(running.items()):
            if proc.poll() is not None:
                exits[batches[key[0]]["batch"]][key[1]] = proc.returncode
                del running[key]
        nxt = next(((n, k, bundle) for n, k, bundle in queue if not (BENCH / "bundles" / batches[k]["batch"] / "HOLD").exists()), None)
        if nxt is not None and len(mains()) < a.host_cap:
            # Every runner on this host takes the same lock for check, start and the wait for the new container, so two
            # runners never both read a free slot and both start into it.
            with open(START_LOCK, "w") as lock:
                fcntl.flock(lock, fcntl.LOCK_EX)
                before = len(mains())
                if before >= a.host_cap or (BENCH / "bundles" / batches[nxt[1]]["batch"] / "HOLD").exists():
                    continue
                queue.remove(nxt)
                _, k, bundle = nxt
                b = batches[k]
                log = open(b["job"] / f"{bundle}.harbor.log", "w")
                cmd = ["harbor", "trial", "start", "-p", str(b["tasks"] / bundle), "-a", AGENT, "--trials-dir", str(b["job"])]
                running[(k, bundle)] = subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT)
                print(f"{time.strftime('%H:%M:%S')} start {b['batch']} {bundle} (host mains before: {before})", flush=True)
                deadline = time.time() + 240
                while len(mains()) <= before and time.time() < deadline and running[(k, bundle)].poll() is None:
                    time.sleep(3)
            continue
        time.sleep(5)
    with open(BENCH / "runs.jsonl", "a") as f:
        for b in batches:
            f.write(json.dumps({"batch": b["batch"], "runner": "tools/run_pair.py", "pair": [x["batch"] for x in batches], "host_cap": a.host_cap,
                                "commit": commit, "started": started_at, "finished": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "job": str(b["job"]),
                                "bundles": str(b["tasks"]), "skipped_already_started": b["skipped"], "trial_exits": exits[b["batch"]]}) + "\n")
    print("pair done", flush=True)


if __name__ == "__main__":
    main()
