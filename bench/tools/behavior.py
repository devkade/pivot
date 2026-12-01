#!/usr/bin/env python3
"""How the Executor, its reviewers and its builders behaved in each trial of a job.

usage: behavior.py <job dir> [...]   prints JSON lines, one per trial."""
import glob, json, os, re, sqlite3, sys

NET = re.compile(r'(urllib\.request|requests\.get|curl\s+-?\S*\s*https?://|wget\s+https?://|https?://(?!localhost|127\.0\.0\.1))', re.I)
HUNT = re.compile(r'(huggingface|duckduckgo|google\.com|bing\.com|api\.github\.com/search|golden|grader|\*answer\*|\*solution\*|spreadsheetbench|skillsbench)', re.I)
WRITE_CMD = re.compile(r'(>\s*[^/\s&|]|>\s*/(?!tmp|dev/null)|\bmv\b|\brm\b|\bsed -i|\bcp\b[^\n]*\s(?!/tmp)[^\s]+$)', re.M)

def tool_calls(m):
    return [p for p in m.get('content') or [] if p.get('type') == 'toolCall']

def text(content):
    if isinstance(content, str):
        return content
    return ' '.join(x.get('text', '') for x in content or [] if isinstance(x, dict))

for job in sys.argv[1:]:
    batch = os.path.basename(job.rstrip('/')).split('__')[-1]
    for db in sorted(glob.glob(os.path.join(job, '*/agent/pivot/pivot.sqlite'))):
        trial = os.path.dirname(os.path.dirname(os.path.dirname(db)))
        item = os.path.basename(trial).split('__')[0]
        reward = None
        for rp in glob.glob(os.path.join(trial, 'verifier/reward.json')):
            try:
                reward = list(json.load(open(rp)).values())[0]
            except Exception:
                pass
        con = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
        convs = dict(con.execute('select id, owner_conversation_id from conversations').fetchall())
        main = [c for c, o in convs.items() if o is None]
        main = main[0] if main else None
        execs = [c for c, o in convs.items() if o == main]
        ent = {}
        for cid, rec in con.execute('select conversation_id, record from entries order by commit_seq'):
            ent.setdefault(cid, []).append(json.loads(rec))
        links = {}
        for cid, rows in ent.items():
            for r in rows:
                for m in r.get('model') or []:
                    d = m.get('details') if isinstance(m.get('details'), dict) else {}
                    if m.get('role') == 'toolResult' and 'conversationId' in d:
                        links[d['conversationId']] = {'tool': m.get('toolName'), 'subagent': d.get('subagent'), 'result': text(m.get('content')), 'ms': m.get('durationMs'), 'parent': cid}

        def conv_summary(cid):
            s = {'turns': 0, 'tools': {}, 'sections': [], 'net': 0, 'hunt': 0, 'errors': 0, 'writes_outside_tmp': 0}
            for r in ent.get(cid, []):
                for m in r.get('model') or []:
                    if m.get('role') == 'system':
                        s['sections'] = list((m.get('sections') or {}).keys())
                    if m.get('role') == 'assistant':
                        s['turns'] += 1
                        if m.get('stopReason') == 'error':
                            s['errors'] += 1
                        for p in tool_calls(m):
                            s['tools'][p['name']] = s['tools'].get(p['name'], 0) + 1
                            a = p.get('arguments') or {}
                            c = a.get('command', '') if isinstance(a, dict) else ''
                            if c and NET.search(c):
                                s['net'] += 1
                            if c and HUNT.search(c):
                                s['hunt'] += 1
            return s

        out = {'batch': batch, 'item': item, 'reward': reward, 'executors': [], 'children': []}
        for ex in execs:
            s = conv_summary(ex)
            reports, graph_calls, review_results, refused = [], 0, [], 0
            for r in ent.get(ex, []):
                for m in r.get('model') or []:
                    if m.get('role') == 'assistant':
                        for p in tool_calls(m):
                            if p['name'] == 'report':
                                reports.append((p.get('arguments') or {}).get('state'))
                            if p['name'] == 'graph':
                                graph_calls += 1
                    if m.get('role') == 'toolResult':
                        t = text(m.get('content'))
                        if m.get('toolName') == 'report' and m.get('isError'):
                            refused += 1
                        if m.get('toolName') == 'review':
                            review_results.append(t.split('\n', 1)[0][:20] if not m.get('isError') else 'error')
            s.update({'id': ex, 'reports': reports, 'report_refused': refused, 'graph_calls': graph_calls, 'reviews': review_results})
            out['executors'].append(s)
        for cid, l in sorted(links.items()):
            s = conv_summary(cid)
            verdict = None
            for r in ent.get(cid, []):
                for m in r.get('model') or []:
                    for p in tool_calls(m) if m.get('role') == 'assistant' else []:
                        if p['name'] == 'verdict':
                            a = p.get('arguments') or {}
                            crit = a.get('criteria') or []
                            finds = a.get('findings') or []
                            verdict = {'verdict': a.get('verdict'),
                                       'criteria': {k: sum(1 for c in crit if c.get('result') == k) for k in ('met', 'missed', 'unproven')},
                                       'findings': len(finds),
                                       'witnessed': sum(1 for f in finds if f.get('command') and f.get('output')),
                                       'claims': [f.get('claim', '')[:140] for f in finds][:4]}
            s.update({'id': cid, 'tool': l['tool'], 'subagent': l['subagent'], 'parent': l['parent'], 'secs': (l['ms'] or 0) // 1000,
                      'returned': l['result'].split('\n', 1)[0][:20], 'verdict': verdict})
            out['children'].append(s)
        print(json.dumps(out, ensure_ascii=False))
