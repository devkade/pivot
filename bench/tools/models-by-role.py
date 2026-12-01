#!/usr/bin/env python3
"""Which model answered in each conversation of a Pivot run, by role (Main, Executor, reviewer, other child), with
assistant turns, errors and tokens: the check that an arm's model settings reached the run.

usage: models-by-role.py <pivot.sqlite>
Roles as in bench/report.py: a conversation owned by a pivot.ticket task is that Ticket's Executor; a child started by a
`review` call is a reviewer, by `delegate` the named subagent; conversation 1 is Main.
"""
import json
import sqlite3
import sys
from collections import defaultdict


def main(path: str) -> None:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    tasks = {i: json.loads(r) for i, r in con.execute("select id, record from tasks")}
    convs = con.execute("select id, owner_conversation_id, owner_task_id from conversations").fetchall()
    calls, stats = {}, defaultdict(lambda: defaultdict(lambda: [0, 0, 0]))
    for conv, raw in con.execute("select conversation_id, record from entries"):
        for m in json.loads(raw).get("model") or []:
            if not isinstance(m, dict) or m.get("role") != "assistant":
                continue
            u = m.get("usage") or {}
            s = stats[conv][f"{m.get('provider')}/{m.get('model')}"]
            s[0] += 1
            s[1] += m.get("stopReason") == "error"
            s[2] += sum(u.get(k, 0) for k in ("input", "output", "cacheRead", "cacheWrite"))
            for part in m.get("content") or []:
                if isinstance(part, dict) and part.get("type") == "toolCall":
                    calls[part["id"]] = (part["name"], part.get("arguments") or {})
    con.close()

    def role(conv, owner_task):
        if conv == 1:
            return "Main"
        task = tasks.get(owner_task) or {}
        if task.get("kind") == "pivot.ticket":
            return "Executor"
        name, args = calls.get((task.get("input") or {}).get("callId"), ("?", {}))
        return "reviewer" if name == "review" else f"child:{args.get('subagent', name)}"

    print("| conv | role | model | assistant turns | errors | tokens |")
    print("|---|---|---|---|---|---|")
    for conv, _, owner_task in sorted(convs):
        for model, (turns, errors, tok) in stats.get(conv, {}).items():
            print(f"| {conv} | {role(conv, owner_task)} | {model} | {turns} | {errors} | {tok} |")


if __name__ == "__main__":
    main(sys.argv[1])
