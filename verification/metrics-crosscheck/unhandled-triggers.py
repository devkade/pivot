#!/usr/bin/env python3
"""Counts Main-conversation triggers that were followed by no deliver / create_ticket / reply / stop_ticket action before the
next trigger, from a read-only snapshot of pivot.sqlite. The window also contains relayed reports, so a trigger can look
handled because of an action meant for a report: the count is an upper bound on handled triggers.

  sqlite3 "file:$HOME/.pivot/bot/pivot.sqlite?mode=ro" ".backup /tmp/snap.sqlite"
  python3 unhandled-triggers.py /tmp/snap.sqlite
"""
import collections, json, sqlite3, sys

db = sqlite3.connect(sys.argv[1] if len(sys.argv) > 1 else "/tmp/snap.sqlite")
rows = db.execute("select id, json_extract(record,'$.kind'), record from entries where conversation_id=1 order by id").fetchall()
trig = [i for i, (_, k, _) in enumerate(rows) if k == "pivot.trigger"]
none = handled = 0
for n, pos in enumerate(trig):
    end = trig[n + 1] if n + 1 < len(trig) else len(rows)
    acts = collections.Counter()
    for _, _, rec in rows[pos + 1:end]:
        for m in json.loads(rec).get("model", []):
            if m.get("role") == "assistant" and isinstance(m.get("content"), list):
                for p in m["content"]:
                    if p.get("type") == "toolCall":
                        acts[p.get("name")] += 1
    if any(a in acts for a in ("deliver", "create_ticket", "reply", "stop_ticket")):
        handled += 1
    elif not acts:
        none += 1
print(f"triggers {len(trig)} | with an action {handled} | with no tool action at all {none}")
