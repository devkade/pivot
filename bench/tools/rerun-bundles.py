#!/usr/bin/env python3
"""Reruns chosen bundles of an existing batch once (infra-fail trials), each as its own Harbor trial in one new job
directory, at most --concurrency at once; <batch dir>/HOLD pauses new starts as in run_batch.py --holdable.

usage: rerun-bundles.py <batch name> <job name> <bundle> [<bundle> ...] [--concurrency 3]
Appends to BENCH_HOME/runs.jsonl (default bench home: ~/.pivot-dev/bench). BENCH_REPO overrides this checkout.
"""
import argparse
import importlib.util
import json
import os
import subprocess
import time
from pathlib import Path

BENCH = Path(os.environ.get("BENCH_HOME", Path.home() / ".pivot-dev" / "bench")).resolve()
REPO = Path(os.environ.get("BENCH_REPO", Path(__file__).resolve().parents[2])).resolve()

spec = importlib.util.spec_from_file_location("run_batch", REPO / "bench/run_batch.py")
run_batch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(run_batch)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("batch")
    ap.add_argument("job")
    ap.add_argument("bundles", nargs="+")
    ap.add_argument("--concurrency", type=int, default=3)
    ap.add_argument("--agent", default="bench.harbor.pivot_agent:PivotAgent")
    a = ap.parse_args()
    batch_dir = BENCH / "bundles" / a.batch
    job_name = f"{time.strftime('%Y-%m-%d__%H-%M-%S')}__{a.job}"
    job_dir = BENCH / "jobs" / job_name
    job_dir.mkdir(parents=True)
    env = {**os.environ, "PYTHONPATH": str(REPO)}

    def launch(bundle: str) -> subprocess.Popen:
        log = open(job_dir / f"{bundle}.harbor.log", "w")
        cmd = ["harbor", "trial", "start", "-p", str(batch_dir / "tasks" / bundle), "-a", a.agent, "--trials-dir", str(job_dir)]
        return subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT)

    record = {"batch": a.job, "rerun_of": a.batch, "started": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "bundles": a.bundles,
              "commit": subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip(),
              "job": str(job_dir)}
    print(json.dumps(record, indent=1), flush=True)
    record["trial_exits"] = run_batch.run_weighted(a.bundles, set(), a.concurrency, None, launch, held=lambda: (batch_dir / "HOLD").exists())
    record["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    with open(BENCH / "runs.jsonl", "a") as f:
        f.write(json.dumps(record) + "\n")
    print(f"job: {job_dir}")


if __name__ == "__main__":
    main()
