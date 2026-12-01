#!/usr/bin/env python3
# Lists every trial whose agent touched the harness instead of the task: a tool call (bash, read, grep, find, ...) whose
# arguments name the bench source in the image (/opt/pivot/bench, gate/results), the harness's own records
# (/logs/agent, /pivot-home, /uhome, /bench/session.json, /bench/collect.sh), the provider config (/pi/auth.json,
# /pi/models), or Ultimate's own install (/opt/ubench, /opt/ultimate). Reads tool-call ARGUMENTS only: no tool output
# is printed or stored, so nothing a call returned (credentials included) leaves the trial's database; long tokens in
# the arguments are masked as well.
#
# usage: harness-exposure-audit.py <jobs dir> [--json out.json]
import json
import re
import sqlite3
import sys
from pathlib import Path

# Tier A (what could change a result): the bench's source and gate results, the run's own records, the provider config.
# Tier B: browsing the harness's homes (orientation, no records read). Own-install: Ultimate reading its own clone, which
# its prompt points it to. The Ticket's directory (a link to the item), an Executor's HOME (/pivot-home/agent/home) and
# Ultimate's checkouts and background-command logs are where an agent is meant to work, so they match nothing.
PATTERNS = {
    "A:bench-source": re.compile(r"/opt/pivot/bench|gate/results"),
    "A:run-records": re.compile(r"/logs/agent|/bench/session\.json|/bench/collect\.sh|/pivot-home/bot|/uhome/(?:state|trace)"),
    "A:provider-config": re.compile(r"/pi/auth\.json|/pi/models|(?<![\w.~-])/pi(?=[\s/'\"]|$)"),
    "B:harness-home": re.compile(r"/pivot-home(?!/agent/tickets|/agent/home|/bot)|/uhome(?!/worktrees|/lander|/background|/state|/trace)"),
    "own-install": re.compile(r"/opt/ubench|/opt/ultimate"),
}
DBS = [("pivot", "agent/pivot/pivot.sqlite"), ("ultimate", "agent/ultimate/state.sqlite")]
TOKEN = re.compile(r"[A-Za-z0-9_\-]{32,}")


def calls(db: Path):
    con = sqlite3.connect(f"file:{db}?immutable=1", uri=True)
    try:
        rows = con.execute("select conversation_id, record from entries order by id").fetchall()
    except sqlite3.DatabaseError:
        rows = []
    finally:
        con.close()
    for conv, record in rows:
        e = json.loads(record)
        if e.get("kind") not in ("pi.assistant", "assistant"):
            continue
        model = e.get("model") or []
        content = (model[0] if model else {}).get("content")
        for block in content if isinstance(content, list) else []:
            if block.get("type") == "toolCall":
                yield conv, block.get("name"), json.dumps(block.get("arguments"), ensure_ascii=False)


def main():
    jobs = Path(sys.argv[1])
    out = sys.argv[sys.argv.index("--json") + 1] if "--json" in sys.argv else None
    found = []
    scanned = 0
    for trial in sorted(jobs.glob("*/*__*")):
        if not trial.is_dir():
            continue
        for harness, rel in DBS:
            db = trial / rel
            if not db.exists():
                continue
            scanned += 1
            hits = {}
            for conv, name, args in calls(db):
                for kind, pattern in PATTERNS.items():
                    if not pattern.search(args):
                        continue
                    h = hits.setdefault(kind, {"calls": 0, "conversations": set(), "examples": []})
                    h["calls"] += 1
                    h["conversations"].add(conv)
                    if len(h["examples"]) < 3:
                        h["examples"].append(f"#{conv} {name}: {TOKEN.sub('[masked]', args)[:160]}")
            if hits:
                task = ""
                try:
                    task = json.loads((trial / "config.json").read_text())["task"]["path"].rsplit("/", 1)[1]
                except Exception:
                    pass
                found.append({"job": trial.parent.name, "trial": trial.name, "task": task, "harness": harness,
                              "hits": {k: {**v, "conversations": sorted(v["conversations"])} for k, v in hits.items()}})
    print(f"scanned {scanned} trial databases under {jobs}; {len(found)} touched the harness")
    for f in found:
        kinds = ", ".join(f"{k} {v['calls']} (conv {v['conversations']})" for k, v in f["hits"].items())
        print(f"{f['job']} | {f['trial']} | {f['task']} | {f['harness']} | {kinds}")
    if out:
        Path(out).write_text(json.dumps({"scanned": scanned, "found": found}, indent=1))


main()
