# Per Pivot trial: review calls and verdicts in each Ticket's Executor, and what the Executor did after a passing
# review: file-changing calls (write, edit, and bash whose command writes: >, tee, sed -i, cp, mv, rm, python writes are
# not detectable and counted as bash) before the next review or ready, the ready refusals, and the first assistant
# sentence (text, else thinking) that preceded the first change after each pass.
# usage: python3 review-loop.py [--json out] <pivot.sqlite>...
import json
import re
import sqlite3
import sys
from pathlib import Path

WRITES = re.compile(r"(?:^|[^<>=])>(?!&)|\btee\b|sed -i|\bcp\b|\bmv\b|\brm\b|open\([^)]*['\"][wa]['\"]|\.to_excel|\.save\(|write_text|wb\.save")
args = sys.argv[1:]
out_json = None
if args[:1] == ["--json"]:
    out_json, args = args[1], args[2:]


def first_sentence(text: str) -> str:
    text = " ".join(text.split())
    m = re.match(r"(.{20,240}?[.!?])(\s|$)", text)
    return (m.group(1) if m else text[:240]).strip()


report = {}
for db in map(Path, args):
    label = db.parent.parent.parent.name if db.parent.name == "pivot" else db.parent.name
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    rows = con.execute("select conversation_id, record from entries order by rowid").fetchall()
    execs = {c for (c,) in con.execute("select id from conversations where owner_task_id in (select id from tasks where json_extract(record, '$.kind') = 'pivot.ticket')")}
    con.close()
    trial = {"reviews": [], "passes_voided": 0, "changes_after_pass": 0, "reasons": [], "ready_refusals": []}
    calls = {}
    state = None  # None, "passed" (a pass and no change yet), "changed" (changed since the pass)
    last_say = ""
    for conv, record in rows:
        if conv not in execs:
            continue
        e = json.loads(record)
        for m in e.get("model") or []:
            content = m.get("content") if isinstance(m.get("content"), list) else []
            if m.get("role") == "assistant":
                text = " ".join(b.get("text", "") for b in content if b.get("type") == "text").strip()
                thought = " ".join(b.get("thinking", "") for b in content if b.get("type") == "thinking").strip()
                if text or thought:
                    last_say = text or thought
                for b in content:
                    if b.get("type") != "toolCall":
                        continue
                    calls[b["id"]] = (b["name"], b.get("arguments") or {})
                    name, a = b["name"], b.get("arguments") or {}
                    changes = name in ("write", "edit") or (name == "bash" and WRITES.search(str(a.get("command", ""))) is not None)
                    if changes and state in ("passed", "changed"):
                        trial["changes_after_pass"] += 1
                        if state == "passed":
                            trial["reasons"].append(first_sentence(last_say))
                            state = "changed"
            elif m.get("role") == "toolResult":
                name, a = calls.get(m.get("toolCallId"), (m.get("toolName"), {}))
                text = " ".join(b.get("text", "") for b in content if b.get("type") == "text")
                if name == "review" and not m.get("isError"):
                    verdict = "pass" if text.startswith("review pass") else "fail" if text.startswith("review fail") else "?"
                    if state == "changed":
                        trial["passes_voided"] += 1
                    trial["reviews"].append(verdict)
                    state = "passed" if verdict == "pass" else None
                elif name == "report" and a.get("state") == "ready" and m.get("isError"):
                    trial["ready_refusals"].append(text[:120])
    report[label] = trial
    print(f"{label}: reviews {len(trial['reviews'])} {trial['reviews']}, passes voided by later change {trial['passes_voided']}, change calls after a pass {trial['changes_after_pass']}, ready refusals {len(trial['ready_refusals'])}")
    for r in trial["reasons"]:
        print(f"   after pass: \"{r}\"")
    for r in trial["ready_refusals"]:
        print(f"   refused: {r}")
if out_json:
    Path(out_json).write_text(json.dumps(report, indent=1))
