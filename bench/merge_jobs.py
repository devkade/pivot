#!/usr/bin/env python3
"""Merges the jobs of one batch run on several hosts (run_batch.py --shard) into one job directory, so report.py,
check_outcomes.py and the table tools read it as one job. Copies each job's trial directories (and the <bundle>.harbor.log
files a --heavy-concurrency run writes); Harbor's job-level files stay behind. Records which job and host each trial
came from in merged.json, and appends one line to ~/.pivot-dev/bench/runs.jsonl.

usage: merge_jobs.py <out job dir> <host>=<job dir> [<host>=<job dir> ...]
"""
import json
import shutil
import sys
import time
from pathlib import Path

BENCH_HOME = Path.home() / ".pivot-dev" / "bench"


def main(argv: list[str]) -> None:
    if len(argv) < 2:
        sys.exit(__doc__)
    out = Path(argv[0])
    if out.exists():
        sys.exit(f"{out} exists")
    sources = [(host, Path(job)) for host, job in (spec.split("=", 1) for spec in argv[1:])]
    trials = {}
    for host, job in sources:
        for entry in sorted(job.iterdir()):
            is_trial = entry.is_dir() and (entry / "config.json").exists()
            if not (is_trial or entry.name.endswith(".harbor.log")):
                continue
            if entry.name in trials:
                sys.exit(f"{entry.name} is in both {trials[entry.name]['job']} and {job}")
            if is_trial:
                trials[entry.name] = {"host": host, "job": str(job)}
    out.mkdir(parents=True)
    for host, job in sources:
        for entry in sorted(job.iterdir()):
            if entry.name in trials:
                shutil.copytree(entry, out / entry.name, symlinks=True)
            elif entry.name.endswith(".harbor.log"):
                shutil.copy2(entry, out / entry.name)
    (out / "merged.json").write_text(json.dumps({"sources": {h: str(j) for h, j in sources}, "trials": trials}, indent=1))
    record = {"batch": out.name.split("__", 2)[-1], "merged": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "job": str(out), "merged_from": {h: str(j) for h, j in sources}}
    with open(BENCH_HOME / "runs.jsonl", "a") as f:
        f.write(json.dumps(record) + "\n")
    print(f"{len(trials)} trials -> {out}")


if __name__ == "__main__":
    main(sys.argv[1:])
