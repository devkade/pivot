#!/usr/bin/env python3
"""Gate queue.json with a few workers, skipping candidates that already have a result.

usage: run_queue.py [--workers 2] [--limit N]

Each worker owns one candidate at a time: build its 1-item bundle, run `harbor run -a oracle`, then `-a nop`, and
write bench/gate/results/<name>.json. Harbor runs at -n 1, so at most `--workers` trials run at once.
"""
import argparse
import json
import os
import queue
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import gate

GATE = gate.GATE
# Sparse clones of the dataset repositories, outside the repo (their data carries a "never in training corpora" canary).
SB = Path.home() / ".pivot-dev" / "bench" / "data" / "skillsbench" / "tasks"
TB = Path.home() / ".pivot-dev" / "bench" / "data" / "terminal-bench" / "tasks"
LOCK = threading.Lock()


def jobs(path: str = "queue.json"):
    return json.loads((GATE / path).read_text(encoding="utf-8"))


def passed_count() -> int:
    """Items with oracle=1 and nop=0, counting the parked pre-patch results once per name."""
    names = set()
    for d in ("results", "results_prepatch"):
        for p in (GATE / d).glob("*.json"):
            res = json.loads(p.read_text(encoding="utf-8"))
            if res.get("oracle") == 1 and res.get("nop") == 0:
                names.add(res["name"])
    return len(names)


def expand(item):
    return {**item, "src": str(item["src"]).replace("$SB", str(SB)).replace("$TB", str(TB))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--workers", type=int, default=2)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--only", default="")
    ap.add_argument("--file", default="queue.json")
    ap.add_argument("--target", type=int, default=0, help="stop once this many items have passed")
    args = ap.parse_args()
    todo = [expand(i) for i in jobs(args.file)]
    if args.only:
        keep = set(args.only.split(","))
        todo = [i for i in todo if i["name"] in keep]
    if args.limit:
        todo = todo[: args.limit]
    pending = queue.Queue()
    skipped = 0
    for item in todo:
        if (GATE / "results" / f"{item['name']}.json").exists():
            skipped += 1
            continue
        pending.put(item)
    print(f"queued {pending.qsize()} candidates, {skipped} already done", flush=True)

    def worker(n):
        while True:
            if args.target and passed_count() >= args.target:
                return
            try:
                item = pending.get_nowait()
            except queue.Empty:
                return
            started = time.time()
            try:
                extra = {k: v for k, v in item.items() if k not in ("name", "kind", "src", "workdir")}
                res = gate.gate(item["name"], item["kind"], item["src"], item["workdir"], skip_nop_on_oracle_fail=True, extra=extra)
                verdict = "PASS" if res["oracle"] == 1 and res["nop"] == 0 else "FAIL"
            except Exception as exc:  # noqa: BLE001 - one candidate must not stop the queue
                verdict = f"ERROR {exc}"
                (GATE / "results" / f"{item['name']}.json").write_text(
                    json.dumps({**item, "oracle": None, "nop": None, "error": str(exc)}, indent=1) + "\n",
                    encoding="utf-8",
                )
            with LOCK:
                print(f"[w{n}] {item['name']}: {verdict} in {time.time() - started:.0f}s", flush=True)
            pending.task_done()

    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        list(pool.map(worker, range(args.workers)))
    print("queue drained", flush=True)


if __name__ == "__main__":
    main()
