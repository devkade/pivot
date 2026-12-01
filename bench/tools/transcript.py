#!/usr/bin/env python3
"""Readable transcript of every conversation in a bench trial's pivot.sqlite.
usage: transcript.py <trial dir or pivot.sqlite> [--width N]"""
import json, sqlite3, sys, os
p = sys.argv[1]; w = int(sys.argv[sys.argv.index('--width')+1]) if '--width' in sys.argv else 220
if os.path.isdir(p): p = os.path.join(p, 'agent/pivot/pivot.sqlite')
db = sqlite3.connect(f'file:{p}?mode=ro', uri=True)
convs = db.execute('select id, owner_conversation_id from conversations order by id').fetchall()
role = {}
for cid, owner in convs:
    role[cid] = 'main' if owner is None else ('executor' if role.get(owner) == 'main' else f'child-of-{owner}')
def short(s): s = ' '.join(str(s).split()); return s if len(s) <= w else s[:w] + '…'
for cid, owner in convs:
    print(f'\n===== conversation {cid} ({role[cid]}) =====')
    n = 0
    for (rec,) in db.execute('select record from entries where conversation_id=? order by commit_seq', (cid,)):
        try: r = json.loads(rec)
        except Exception: continue
        for m in r.get('model') or []:
            ro = m.get('role'); c = m.get('content')
            if ro == 'system': continue
            parts = [] if ro == 'toolResult' else (c if isinstance(c, list) else [{'type': 'text', 'text': c}])
            for part in parts:
                t = part.get('type')
                if t == 'text' and part.get('text', '').strip(): print(f'[{ro}] {short(part["text"])}')
                elif t == 'toolCall': n += 1; print(f'  -> {part["name"]} {short(json.dumps(part.get("arguments"), ensure_ascii=False))}')
            if ro == 'toolResult':
                txt = ' '.join(x.get('text', '') for x in (c or []) if isinstance(x, dict))
                print(f'  <- {m.get("toolName")}{" ERROR" if m.get("isError") else ""}: {short(txt)}')
            if ro == 'assistant' and m.get('stopReason') == 'error': print(f'  !! provider error: {short(m.get("errorMessage",""))}')
    print(f'-- {n} tool calls')
