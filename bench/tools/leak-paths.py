# Lists tool calls in Pivot trials whose arguments touch the bench's own files in `main` (bench source, agent logs,
# Pi credentials, gate results) and counts the bash commands Main ran itself (conversation 1, which runs in `main`).
# Prints only the call's arguments, never tool results, so no file content (auth.json included) is copied.
# usage: python3 leak-paths.py <pivot.sqlite>... (label = parent directory name)
import json
import re
import sqlite3
import sys
from pathlib import Path

PATHS = re.compile(r"/opt/pivot|/opt/bench|/logs/agent|/logs/verifier|/pi/|auth\.json|models\.json|gate/results|/pivot-home/bot|/solution|reward\.json|/tests/")

for db in map(Path, sys.argv[1:]):
    label = db.parent.parent.parent.name if db.parent.name == "pivot" else db.parent.name
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    rows = con.execute("select conversation_id, record from entries order by rowid").fetchall()
    tickets = {c for (c,) in con.execute("select id from conversations where owner_task_id in (select id from tasks where json_extract(record, '$.kind') = 'pivot.ticket')")}
    con.close()
    main_bash, main_tools, hits = 0, {}, []
    for conv, record in rows:
        e = json.loads(record)
        if e.get("kind") != "pi.assistant":
            continue
        for m in e.get("model") or []:
            for b in m.get("content") or [] if isinstance(m.get("content"), list) else []:
                if b.get("type") != "toolCall":
                    continue
                args = json.dumps(b.get("arguments") or {})
                if conv == 1:
                    main_tools[b["name"]] = main_tools.get(b["name"], 0) + 1
                    if b["name"] == "bash":
                        main_bash += 1
                for hit in sorted(set(PATHS.findall(args))):
                    role = "Main" if conv == 1 else "Executor" if conv in tickets else f"child#{conv}"
                    i = args.find(hit)
                    hits.append((role, b["name"], hit, args[max(0, i - 100) : i + 120]))
    print(f"== {label}: Main tool calls {main_tools}, Main bash {main_bash}, path hits {len(hits)}")
    for role, tool, hit, args in hits:
        print(f"   {role:9} {tool:6} [{hit}] {args}")
