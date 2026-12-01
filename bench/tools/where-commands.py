# Where each SWE trial's bash commands ran: the item's container (its own toolchain) or `main` (Node 24 for Pivot,
# Node 26 for Ultimate, no Go/Python). Pivot: Main's conversation (1) runs in `main` (bench/runner/bash-entry.ts bridges
# only a cwd under /work/<item>, and Main's cwd is its home); a Ticket's conversations (Executor, reviewer, builders)
# start in the Ticket directory, a link to /work/<item>, so they run in the item. Ultimate: the bash wrapper bridges
# any `bash -c` whose cwd is under /work/<item> or Ultimate's checkouts; every conversation's cwd is /work/item-1.
# Also lists the test runners each side invoked and "command not found" results.
# usage: python3 where-commands.py <job dir> [...]
import json
import re
import sqlite3
import sys
from pathlib import Path

RUNNERS = re.compile(r"\b(go test|go build|go vet|npm (?:run )?test|npx|node |pytest|python3? -m pytest|ansible-test|tsc|jest|mocha|ospec)")


def scan(db: Path, main_conversations: set[int] | None):
    con = sqlite3.connect(f"file:{db}?immutable=1", uri=True)
    rows = con.execute("select conversation_id, record from entries order by id").fetchall()
    con.close()
    out = {"main": 0, "item": 0, "main_runners": set(), "item_runners": set(), "not_found": set()}
    for conv, record in rows:
        e = json.loads(record)
        m = (e.get("model") or [{}])[0]
        content = m.get("content") if isinstance(m.get("content"), list) else []
        if e.get("kind") == "pi.assistant":
            for b in content:
                if b.get("type") == "toolCall" and b.get("name") == "bash":
                    cmd = str((b.get("arguments") or {}).get("command", ""))
                    where = "main" if main_conversations is not None and conv in main_conversations else "item"
                    out[where] += 1
                    out[f"{where}_runners"].update(x.strip() for x in RUNNERS.findall(cmd))
        elif e.get("kind") == "pi.tool-result":
            for b in content:
                for hit in re.findall(r"([\w.-]+): command not found", str(b.get("text", ""))):
                    out["not_found"].add(f"#{conv}:{hit}")
    return out


for job in map(Path, sys.argv[1:]):
    for trial in sorted(p for p in job.iterdir() if p.is_dir() and "__" in p.name):
        task = json.loads((trial / "config.json").read_text())["task"]["path"].rsplit("/", 1)[1]
        harbor = json.loads((trial / "result.json").read_text()) if (trial / "result.json").exists() else {}
        exc = (harbor.get("exception_info") or {}).get("exception_type")
        reward = None
        if (trial / "verifier" / "reward.json").exists():
            reward = json.loads((trial / "verifier" / "reward.json").read_text()).get("item-1")
        if task.endswith("--u"):
            db, main = trial / "agent" / "ultimate" / "state.sqlite", None
        else:
            db, main = trial / "agent" / "pivot" / "pivot.sqlite", {1}
        if not db.exists():
            print(json.dumps({"job": job.name[:30], "trial": trial.name, "task": task, "exception": exc, "reward": reward, "db": "missing"}))
            continue
        s = scan(db, main)
        tickets = None
        if main is not None:
            res = trial / "agent" / "pivot" / "result.json"
            if res.exists():
                tickets = [i.get("ticketId") for i in json.loads(res.read_text()).get("items", [])]
        print(json.dumps({"job": job.name[:30], "trial": trial.name, "task": task, "exception": exc, "reward": reward, "tickets": tickets,
                          "bash_main": s["main"], "bash_item": s["item"], "main_runners": sorted(s["main_runners"]), "item_runners": sorted(s["item_runners"]),
                          "not_found": sorted(s["not_found"])}))
