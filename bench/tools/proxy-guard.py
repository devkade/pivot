#!/usr/bin/env python3
"""Pauses new trial starts while the model proxy is failing (lead, 2026-11-26, after the 05:20-05:59 KST 504s).

usage: proxy-guard.py <batch dir> <log> --until-pid <run_batch pid> [--models m1,m2] [--usage file] [--every s]
BENCH_PROXY_USAGE overrides the default usage file.

Every 20 s reads the new rows of ~/.opencodex/usage.jsonl for the watched models (default the bench's deepseek combo
and gpt-6.1-terra). HOLD: the last 3 requests all ended 5xx, or 4 or more 5xx in the last 5 minutes; it creates
<batch dir>/HOLD (run_batch.py --holdable then starts no trial; running ones go on). RESUME: once held, the last 10
requests are all 2xx and the last 5xx is 5 minutes old, or no 5xx for 10 minutes (no traffic to judge by); it deletes
HOLD. Only a HOLD this guard wrote is lifted by it. Every HOLD/RESUME goes to <log> with what triggered it. Exits when
the run_batch process is gone.
"""
import argparse
import json
import os
import time
from collections import deque
from pathlib import Path

USAGE = Path(os.environ.get("BENCH_PROXY_USAGE", Path.home() / ".opencodex" / "usage.jsonl"))


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("batch_dir")
    ap.add_argument("log")
    ap.add_argument("--until-pid", type=int, required=True)
    ap.add_argument("--models", default="combo/deepseek-v4.1-flash,openai-apikey/gpt-6.1-terra")
    ap.add_argument("--usage", default=str(USAGE))
    ap.add_argument("--every", type=float, default=20)
    a = ap.parse_args()
    models = set(a.models.split(","))
    hold = Path(a.batch_dir) / "HOLD"
    log = open(a.log, "a", buffering=1)
    stamp = lambda: time.strftime("%Y-%m-%dT%H:%M:%S%z")
    log.write(f"{stamp()} proxy guard armed for {a.batch_dir}, models {sorted(models)}\n")
    recent: deque[tuple[int, int]] = deque(maxlen=10)  # (timestamp ms, status) of the last requests
    fives: deque[int] = deque()  # timestamps of 5xx rows in the last 5 minutes
    last_five = 0
    mine = False
    f = open(a.usage, encoding="utf-8")
    f.seek(0, os.SEEK_END)
    while alive(a.until_pid):
        while True:
            pos = f.tell()
            line = f.readline()
            if not line.endswith("\n"):
                f.seek(pos)  # nothing new, or a row still being written: read it whole next time
                break
            if not any(m in line for m in models):
                continue
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if row.get("model") not in models and row.get("requestedModel") not in models:
                continue
            status = row.get("status") or 0
            ts = row.get("timestamp") or int(time.time() * 1000)
            recent.append((ts, status))
            if 500 <= status < 600:
                fives.append(ts)
                last_five = ts
        now = int(time.time() * 1000)
        while fives and fives[0] < now - 5 * 60_000:
            fives.popleft()
        statuses = [s for _, s in recent]
        last3 = statuses[-3:]
        failing = (len(last3) == 3 and all(500 <= s < 600 for s in last3)) or len(fives) >= 4
        healthy = not fives and ((len(recent) == 10 and all(200 <= s < 300 for s in statuses)) or now - last_five > 10 * 60_000)
        if failing and not hold.exists():
            hold.write_text(f"proxy 5xx: last statuses {statuses}, {len(fives)} 5xx in 5 min\n")
            mine = True
            log.write(f"{stamp()} HOLD proxy 5xx: last statuses {statuses}, {len(fives)} 5xx in 5 min\n")
        elif mine and hold.exists() and healthy:
            hold.unlink()
            mine = False
            log.write(f"{stamp()} RESUME: last statuses {statuses}, last 5xx {(now - last_five) // 60000} min ago\n")
        time.sleep(a.every)
    log.write(f"{stamp()} run_batch {a.until_pid} gone, guard exits{' (HOLD left in place)' if hold.exists() else ''}\n")


if __name__ == "__main__":
    main()
