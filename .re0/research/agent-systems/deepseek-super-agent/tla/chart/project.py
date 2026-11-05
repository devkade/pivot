import re, sys, collections

def parse_value(s, i=0):
    while s[i] == ' ': i += 1
    c = s[i]
    if c == '"':
        j = s.index('"', i+1); return s[i+1:j], j+1
    if s.startswith('<<', i):
        out = []; i += 2
        while True:
            while s[i] == ' ': i += 1
            if s.startswith('>>', i): return out, i+2
            v, i = parse_value(s, i); out.append(v)
            while s[i] == ' ': i += 1
            if s[i] == ',': i += 1
    if c == '{':
        out = []; i += 1
        while True:
            while s[i] == ' ': i += 1
            if s[i] == '}': return frozenset(map(str, out)) if all(not isinstance(x,(list,dict)) for x in out) else out, i+1
            v, i = parse_value(s, i); out.append(v)
            while s[i] == ' ': i += 1
            if s[i] == ',': i += 1
    if c == '(':
        i += 1; d = {}
        while True:
            while s[i] == ' ': i += 1
            m = re.match(r'(\w+) :> ', s[i:]); k = m.group(1); i += m.end()
            v, i = parse_value(s, i); d[k] = v
            while s[i] == ' ': i += 1
            if s[i] == ')': return d, i+1
            if s.startswith('@@', i): i += 2
    m = re.match(r'-?\d+|TRUE|FALSE|\w+', s[i:])
    t = m.group(0); i += m.end()
    if t in ('TRUE','FALSE'): return t == 'TRUE', i
    return (int(t) if re.fullmatch(r'-?\d+', t) else t), i

def unesc(x): return x.replace('\\\\','\x00').replace('\\n','\n').replace('\\"','"').replace('\x00','\\')

def load(path):
    nodes, edges = {}, []
    for line in open(path):
        line = line.rstrip('\n')
        m = re.match(r'^(\d+) \[label="(.*?)"(?:,style = filled)?\];?$', line)
        if m:
            vs = {}
            for l in unesc(m.group(2)).split('\n'):
                mm = re.match(r'/\\ (\w+) = (.*)$', l)
                if mm: vs[mm.group(1)] = parse_value(mm.group(2))[0]
            nodes[m.group(1)] = vs; continue
        m = re.match(r'^(\d+) -> (\d+) \[label="(\w+)"', line)
        if m: edges.append((m.group(1), m.group(2), m.group(3)))
    return nodes, edges

def ticket_phase(s):
    st, eb, asg, rep = s['st']['t1'], s['endby']['t1'], s['asg']['t1'], s['rep']['t1']
    if st == 'none': return 'none'
    if st == 'open': return 'working' if asg == 'running' else {'waiting':'idle','blocked':'blocked','failed':'failed'}.get(rep, 'idle?'+rep)
    return {'ready':'done','dropped':'dropped','human':'stopped'}[eb]

def msg_phase(s, i=1):  # message 2 (index 1)
    if not s['rcv'][i]: return 'unsent'
    d = s['dec'][i]
    if d in ('ignored','accepted','unavail','stopped'): return {'accepted':'newticket'}.get(d, d)
    q = s['inq'][i]
    if q == 'pend': return 'wait'
    if q == 'eval': return 'deciding'
    m = '2'
    if m in s['und']['t1']: return 'ownwait'
    if m in s['del']['t1']: return 'owndel'
    if m in s['read']['t1']: return 'acked' if 't1' in s['ack'][i] else 'ownread'
    return 'LOST'

def edges_of(path, proj):
    nodes, edges = load(path)
    seen = collections.defaultdict(set)
    for a, b, act in edges:
        pa, pb = proj(nodes[a]), proj(nodes[b])
        if pa != pb: seen[(pa, pb)].add(act)
    return seen, {proj(s) for s in nodes.values()}

ticket_abs = {('none','working'),('working','idle'),('working','done'),('working','dropped'),('working','blocked'),
  ('working','failed'),('idle','working'),('blocked','working'),('failed','working'),('done','working'),('dropped','working'),
  ('working','stopped'),('idle','stopped'),('blocked','stopped'),('failed','stopped')}
msg_abs = {('unsent','ownwait'),('unsent','wait'),('wait','deciding'),('deciding','ignored'),('deciding','newticket'),
  ('deciding','ownwait'),('deciding','wait'),('deciding','unavail'),('ownwait','owndel'),('owndel','ownread'),
  ('ownread','acked'),('ownread','wait'),('ownwait','wait'),('owndel','wait'),('acked','wait'),('owndel','ownwait')}

for name, path, proj, absset in (('TICKET', 'dumpB.dot', ticket_phase, ticket_abs), ('MESSAGE', 'dumpA.dot', msg_phase, msg_abs)):
    seen, phases = edges_of(path, proj)
    real = set(seen)
    print(f'== {name}: phases reached in the verified model: {sorted(phases)}')
    print(f'   projected edges in the verified model: {len(real)}   chart arrows: {len(absset)}')
    for e in sorted(real - absset): print('   IN MODEL, NOT IN CHART:', e, sorted(seen[e]))
    for e in sorted(absset - real): print('   IN CHART, NEVER IN MODEL:', e)
    if real == absset: print('   identical')
