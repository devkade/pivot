#!/usr/bin/env python3
"""Show what went into and came out of every conversation of a bench trial, as one HTML page.

usage: io.py <trial dir | pivot.sqlite> [-o out.html] [--result-chars N]

Per conversation: its role (main, executor, child of N), the model, every system prompt section in full,
the tools it was given, then the timeline: inputs, assistant text, tool calls with full arguments, tool results
(cut to --result-chars, full text one click away), provider errors and token usage."""
import html, json, os, sqlite3, sys

args = sys.argv[1:]
src = args[0]
out = args[args.index('-o') + 1] if '-o' in args else None
cut = int(args[args.index('--result-chars') + 1]) if '--result-chars' in args else 1500
db_path = os.path.join(src, 'agent/pivot/pivot.sqlite') if os.path.isdir(src) else src
trial = src if os.path.isdir(src) else os.path.dirname(os.path.dirname(os.path.dirname(db_path)))
if out is None:
    out = os.path.join(trial, 'io.html') if os.path.isdir(src) else db_path + '.io.html'

db = sqlite3.connect(f'file:{db_path}?mode=ro', uri=True)
convs = db.execute('select id, owner_conversation_id from conversations order by id').fetchall()
role = {}
for cid, owner in convs:
    if owner is None:
        role[cid] = 'main'
    elif role.get(owner) == 'main':
        role[cid] = 'executor'
    else:
        role[cid] = f'child of {owner}'

e = lambda s: html.escape(str(s))

links = {}
review_calls = []
for (rec,) in db.execute("select record from entries where json_extract(record,'$.kind')='pi.tool-result' order by commit_seq"):
    r = json.loads(rec)
    for m in r.get('model') or []:
        d = m.get('details') or {}
        if isinstance(d, dict) and 'conversationId' in d:
            txt = '\n'.join(x.get('text', '') for x in m.get('content') or [] if isinstance(x, dict))
            links[d['conversationId']] = {'tool': m.get('toolName'), 'subagent': d.get('subagent'), 'callId': m.get('toolCallId'), 'parent': r.get('conversationId'), 'result': txt, 'ms': m.get('durationMs')}
n_by_tool = {}
for cid in sorted(links):
    t = links[cid]['tool']; n_by_tool[t] = n_by_tool.get(t, 0) + 1; links[cid]['n'] = n_by_tool[t]
call_to_child = {v['callId']: k for k, v in links.items()}
LEAK = ('pivot-self-check', 'agent-roles', 'agent-delegation', 'dag-planning')
for cid, l in links.items():
    role[cid] = f'{(l["subagent"] or l["tool"]).upper()} #{l["n"]} (child of {l["parent"]}, from `{l["tool"]}`)'
def block(text, limit=None):
    text = str(text)
    if limit is None or len(text) <= limit:
        return f'<pre>{e(text)}</pre>'
    return f'<pre>{e(text[:limit])}</pre><details><summary>full ({len(text)} chars)</summary><pre>{e(text)}</pre></details>'

def part_text(content):
    if isinstance(content, str):
        return content
    return '\n'.join(p.get('text', '') for p in content or [] if isinstance(p, dict) and p.get('type') == 'text')

def verdict_html(a):
    out = ''
    crit = a.get('criteria') or []
    if crit:
        out += '<table><tr><th>criterion</th><th>result</th><th>evidence</th></tr>' + ''.join(f'<tr><td>{e(c.get("id"))}</td><td>{e(c.get("result"))}</td><td>{e(c.get("evidence"))}</td></tr>' for c in crit) + '</table>'
    for i, f in enumerate(a.get('findings') or [], 1):
        kind = 'defect' if f.get('command') and f.get('output') else 'finding'
        out += f'<div><b>{i}. {kind}</b> {e(f.get("criterion") or "")} {e(f.get("file") or "")}{":" + str(f["line"]) if f.get("line") else ""}<br>{e(f.get("claim"))}{block("evidence: " + str(f.get("evidence")))}'
        if f.get('command'):
            out += block('ran: ' + f['command']) + block('printed: ' + str(f.get('output')), 800)
        out += '</div>'
    return out

parts = ['''<!doctype html><meta charset="utf-8"><title>io</title><style>
body{font:13px/1.45 -apple-system,system-ui,sans-serif;margin:20px;max-width:1200px}
pre{white-space:pre-wrap;word-break:break-word;background:#f6f6f6;padding:6px 8px;margin:4px 0;border-radius:4px}
.conv{border:1px solid #ccc;border-radius:6px;padding:10px 14px;margin:16px 0}
.sys{border-left:4px solid #7a5cff}.user{border-left:4px solid #1e88e5}.asst{border-left:4px solid #43a047}
.call{border-left:4px solid #fb8c00}.res{border-left:4px solid #999}.err{border-left:4px solid #e53935}
.ev{border-left:4px solid #00897b}.rev{border:2px solid #c2185b;background:#fff7fb}.verdict{border-left:6px solid #c2185b;background:#fde7f1}.pass{color:#2e7d32;font-weight:700}.fail{color:#c62828;font-weight:700}.leak{color:#fff;background:#c62828;padding:0 4px;border-radius:3px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:3px 6px;vertical-align:top}.item{padding-left:8px;margin:6px 0}
summary{cursor:pointer;color:#333}.tag{font-weight:600}.dim{color:#777}
nav a{margin-right:10px}</style>''']
parts.append(f'<h2>{e(trial)}</h2><nav>' + ''.join(f'<a href="#c{c}">{c} {e(role[c])}</a>' for c, _ in convs) + '</nav>')

if links:
    rowsum = []
    for cid in sorted(links):
        l = links[cid]
        head = l['result'].split('\n', 1)[0]
        v = head.split(' ')[1] if head.startswith('review ') else '-'
        turns = db.execute("select count(*) from entries where conversation_id=? and json_extract(record,'$.kind')='pi.assistant'", (cid,)).fetchone()[0]
        secs = []
        for (rec,) in db.execute("select record from entries where conversation_id=? and json_extract(record,'$.kind')='pi.system'", (cid,)):
            for m in json.loads(rec).get('model') or []:
                secs += list((m.get('sections') or {}).keys())
        leak = [k for k in secs if k in LEAK]
        rowsum.append(f'<tr><td><a href="#c{cid}">{e(role[cid])}</a></td><td>{e(l["tool"])}</td><td class="{e(v)}">{e(v)}</td><td>{turns}</td><td>{(l["ms"] or 0)//1000}s</td><td>{e(", ".join(secs))}{"".join(f" <span class=leak>{e(k)}</span>" for k in leak)}</td><td>{e(head[:90])}</td></tr>')
    parts.append('<h3>Children (reviewers, builders)</h3><table><tr><th>child</th><th>tool</th><th>verdict</th><th>turns</th><th>time</th><th>system sections</th><th>result head</th></tr>' + ''.join(rowsum) + '</table>')

for cid, owner in convs:
    rows = db.execute('select record from entries where conversation_id=? order by commit_seq', (cid,)).fetchall()
    models, usage, body, calls = set(), [0, 0, 0, 0], [], 0
    for (rec,) in rows:
        try:
            r = json.loads(rec)
        except ValueError:
            continue
        kind = r.get('kind', '')
        if not kind.startswith('pi.'):
            body.append(f'<div class="item ev"><span class="tag">{e(kind)}</span>{block(json.dumps({k: v for k, v in r.items() if k not in ("id", "conversationId")}, ensure_ascii=False, indent=1), cut)}</div>')
            continue
        for m in r.get('model') or []:
            ro = m.get('role')
            if ro == 'system':
                secs = m.get('sections') or {}
                inner = ''.join(f'<details><summary>section <b>{e(k)}</b> <span class="dim">({len(v)} chars)</span></summary>{block(v)}</details>' for k, v in secs.items())
                if m.get('content'):
                    inner += f'<details><summary>content ({len(m["content"])} chars)</summary>{block(m["content"])}</details>'
                tools = m.get('toolsAdded') or []
                if tools:
                    inner += '<details><summary>tools: ' + e(', '.join(t.get('name', '?') for t in tools)) + '</summary>' + ''.join(
                        f'<details><summary>{e(t.get("name"))}</summary>{block(t.get("description", ""))}{block(json.dumps(t.get("parameters"), indent=1))}</details>' for t in tools) + '</details>'
                for k in ('toolsRemoved', 'model', 'thinkingLevel', 'maxTurns'):
                    if k in m:
                        inner += f'<div class="dim">{k}: {e(json.dumps(m[k], ensure_ascii=False))}</div>'
                leak = [k for k in secs if k in LEAK] if cid in links else []
                badge = ''.join(f' <span class="leak">coordinator section in child: {e(k)}</span>' for k in leak)
                body.append(f'<div class="item sys"><span class="tag">SYSTEM</span> <span class="dim">sections: {e(", ".join(secs))}</span>{badge}{inner}</div>')
            elif ro == 'user':
                body.append(f'<div class="item user"><span class="tag">INPUT</span>{block(part_text(m.get("content")))}</div>')
            elif ro == 'assistant':
                if m.get('provider') or m.get('model'):
                    models.add(f'{m.get("provider")}/{m.get("model")}')
                u = m.get('usage') or {}
                for i, k in enumerate(('input', 'output', 'cacheRead', 'cacheWrite')):
                    usage[i] += u.get(k) or 0
                for p in m.get('content') or []:
                    t = p.get('type')
                    if t == 'thinking' and p.get('thinking', '').strip():
                        body.append(f'<div class="item asst"><details><summary class="dim">thinking ({len(p["thinking"])} chars)</summary>{block(p["thinking"])}</details></div>')
                    elif t == 'text' and p.get('text', '').strip():
                        body.append(f'<div class="item asst"><span class="tag">OUTPUT</span>{block(p["text"])}</div>')
                    elif t == 'toolCall':
                        calls += 1
                        a = p.get('arguments')
                        txt = a.get('command') if isinstance(a, dict) and set(a) <= {'command', 'timeout'} and 'command' in a else json.dumps(a, ensure_ascii=False, indent=1)
                        link = call_to_child.get(p.get('id'))
                        extra = f' → <a href="#c{link}">{e(role[link])}</a>' if link else ''
                        if p.get('name') == 'verdict' and isinstance(a, dict):
                            body.append(f'<div class="item verdict"><span class="tag">VERDICT <span class="{e(a.get("verdict"))}">{e(a.get("verdict"))}</span></span>{verdict_html(a)}</div>')
                        else:
                            body.append(f'<div class="item call"><span class="tag">CALL {e(p.get("name"))}</span>{extra}{block(txt)}</div>')
                if m.get('stopReason') == 'error':
                    body.append(f'<div class="item err"><span class="tag">PROVIDER ERROR</span>{block(m.get("errorMessage", ""))}</div>')
            elif ro == 'toolResult':
                cls = 'err' if m.get('isError') else 'res'
                d = m.get('details') or {}
                if m.get('toolName') == 'review' and not m.get('isError'):
                    t = part_text(m.get('content')); h = t.split('\n', 1)[0].split(' ')
                    v = h[1] if len(h) > 1 else '?'
                    lk = f' from <a href="#c{d.get("conversationId")}">{e(role.get(d.get("conversationId"), ""))}</a>' if isinstance(d, dict) and d.get('conversationId') else ''
                    body.append(f'<div class="item verdict"><span class="tag">REVIEW RESULT <span class="{e(v)}">{e(v)}</span></span>{lk} <span class="dim">({(m.get("durationMs") or 0)//1000}s)</span>{block(t)}</div>')
                    continue
                body.append(f'<div class="item {cls}"><span class="tag">RESULT {e(m.get("toolName"))}{" (error)" if m.get("isError") else ""}</span>{block(part_text(m.get("content")), cut)}</div>')
    head = f'<h3 id="c{cid}">conversation {cid}: {e(role[cid])}</h3><div class="dim">models: {e(", ".join(sorted(models)) or "-")} · tool calls: {calls} · tokens in/out/cacheRead/cacheWrite: {usage}</div>'
    cls = 'conv rev' if cid in links and links[cid]['tool'] == 'review' else 'conv'
    if cid in links:
        head += f'<div class="dim">returned to conversation {links[cid]["parent"]}:</div>{block(links[cid]["result"], 600)}'
    parts.append(f'<div class="{cls}">{head}{"".join(body)}</div>')

open(out, 'w').write(''.join(parts))
print(out)
