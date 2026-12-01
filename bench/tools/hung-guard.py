#!/usr/bin/env python3
"""Ends a trial's tool command that has used no CPU for 30 minutes (lead's rule, 2026-11-26, for R-terra, D and U).

usage: hung-guard.py <log> [--minutes 30] [--every 60] [--list]

Every --every seconds, for each running trial container (`*__env-*`), takes the processes `docker top` reports and
groups them into tool commands:
  - an item container: each `bash /bridge/<svc>/<id>.run` (one bridged bash call of an Executor or reviewer) with all
    its descendants;
  - a `main` container: each child of the harness process (`pivot-run.ts`, or Ultimate's server), with all its
    descendants, except socat and `bx` (the main-side waiter of a bridged command, judged by its item-container half).
A command whose summed CPU time has not grown for --minutes, counted from when this guard first saw it, is hung: its
processes get SIGTERM, then SIGKILL after 10 s, through a `--pid=host` helper container (docker top reports the Docker
VM's pids); an item container's `.run` wrapper is kept so the bridge writes the exit code and the tool returns. Each
kill is one line in <log>: time, container, pids, CPU time, idle minutes and the command line. Commands that keep using
CPU are never touched. --list prints the commands it sees, with their CPU seconds, and exits.
"""
import argparse
import re
import subprocess
import time

HARNESS = re.compile(r"node .*pivot-run\.ts|ultimate.*(server|serve|main)\.(ts|js)")
# socat forwards the proxy; `bx` waits on a bridged command that is judged in its item container instead.
SKIP = re.compile(r"^(socat|sleep infinity|sh -c sleep infinity)|/usr/local/bin/bx ")


def cpu_seconds(t: str) -> int:
    days, _, rest = t.rpartition("-")
    parts = [int(x) for x in rest.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0)
    return (int(days) if days else 0) * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2]


def processes(container: str) -> dict[int, dict]:
    out = subprocess.run(["docker", "top", container, "-eo", "pid,ppid,time,args"], capture_output=True, text=True).stdout
    procs = {}
    for line in out.splitlines()[1:]:
        f = line.split(None, 3)
        if len(f) == 4 and f[0].isdigit():
            procs[int(f[0])] = {"ppid": int(f[1]), "cpu": cpu_seconds(f[2]), "args": f[3]}
    return procs


def descendants(procs: dict, root: int) -> list[int]:
    found, stack = [], [root]
    while stack:
        p = stack.pop()
        kids = [q for q, v in procs.items() if v["ppid"] == p]
        found += kids
        stack += kids
    return found


def commands(procs: dict) -> dict[int, tuple[str, list[int]]]:
    """Tool commands in one container: root pid -> (command line, pids to end if hung)."""
    cmds = {}
    for pid, p in procs.items():
        if re.match(r"bash /bridge/[^ ]+\.run", p["args"]):
            kids = descendants(procs, pid)
            if kids:
                cmds[pid] = (" | ".join(procs[k]["args"] for k in kids[:3]), kids)
        elif HARNESS.search(p["args"]):
            for kid, k in procs.items():
                if k["ppid"] == pid and not SKIP.search(k["args"]):
                    cmds[kid] = (k["args"], [kid] + descendants(procs, kid))
    return cmds


def kill(pids: list[int]) -> None:
    ids = " ".join(map(str, pids))
    subprocess.run(["docker", "run", "--rm", "--pid=host", "alpine", "sh", "-c",
                    f"kill -TERM {ids} 2>/dev/null; sleep 10; kill -KILL {ids} 2>/dev/null; true"], capture_output=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("log")
    ap.add_argument("--minutes", type=float, default=30)
    ap.add_argument("--every", type=float, default=60)
    ap.add_argument("--list", action="store_true")
    a = ap.parse_args()
    seen: dict[tuple[str, int], tuple[int, float]] = {}  # (container, root) -> (CPU seconds, time it last grew)
    log = None if a.list else open(a.log, "a", buffering=1)
    if log:
        log.write(f"{time.strftime('%FT%T%z')} hung guard armed: no CPU for {a.minutes:g} min -> end the command\n")
    while True:
        now = time.time()
        names = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
        live = set()
        for c in (n for n in names if "__env-" in n):
            procs = processes(c)
            for root, (line, pids) in commands(procs).items():
                cpu = sum(procs[p]["cpu"] for p in pids)
                if a.list:
                    print(f"{c} {root} cpu={cpu}s {line[:140]}")
                    continue
                key = (c, root)
                live.add(key)
                old = seen.get(key)
                if old is None or cpu > old[0]:
                    seen[key] = (cpu, now)
                elif now - old[1] >= a.minutes * 60:
                    log.write(f"{time.strftime('%FT%T%z')} KILL {c} pids {pids} cpu {cpu}s idle {(now - old[1]) / 60:.0f} min: {line[:300]}\n")
                    kill(pids)
                    print(f"HUNG-KILL {c}", flush=True)
                    del seen[key]
        if a.list:
            return
        for key in set(seen) - live:
            del seen[key]
        time.sleep(a.every)


if __name__ == "__main__":
    main()
