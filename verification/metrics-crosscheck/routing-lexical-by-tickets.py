#!/usr/bin/env python3
"""TF-IDF nearest-ticket-title accuracy as the number of open Tickets k grows, on CLINC150 same-intent follow-ups.
Shows whether a routing score changes with the interleaving load, which is what a per-condition metric needs.

  ../../packages/e2e/eval/routing/external/fetch.sh     (downloads clinc.json into $TMPDIR/pivot-external-routing)
  python3 routing-lexical-by-tickets.py [path/to/clinc.json]
"""
import collections, json, math, os, random, re, sys

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.environ.get("TMPDIR", "/tmp"), "pivot-external-routing", "clinc.json")
random.seed(5)
d = json.load(open(path))
byi, tby = collections.defaultdict(list), collections.defaultdict(list)
for t, i in d["train"]:
    byi[i].append(t)
for t, i in d["test"]:
    tby[i].append(t)
intents = [i for i in byi if i in tby]
tok = lambda s: [w for w in re.findall(r"[a-z0-9']+", s.lower()) if len(w) > 1]
docs = [tok(t) for i in intents for t in byi[i][:5]]
df = collections.Counter(w for x in docs for w in set(x))
N = len(docs)
idf = lambda w: math.log((N + 1) / (df.get(w, 0) + 1)) + 1
vec = lambda ws: {w: c * idf(w) for w, c in collections.Counter(ws).items()}


def cos(a, b):
    n = sum(a[w] * b.get(w, 0) for w in a)
    den = math.sqrt(sum(x * x for x in a.values())) * math.sqrt(sum(x * x for x in b.values()))
    return n / den if den else 0


def wilson(k, n):
    p, Z = k / n, 1.96
    dn = 1 + Z * Z / n
    c = (p + Z * Z / (2 * n)) / dn
    h = Z * math.sqrt(p * (1 - p) / n + Z * Z / (4 * n * n)) / dn
    return f"{p:.2f} [{c - h:.2f},{c + h:.2f}]"


M = 300
for k in (2, 3, 5, 8, 12, 20, 40):
    ok = 0
    for _ in range(M):
        its = random.sample(intents, k)
        titles = [random.choice(byi[i]) for i in its]
        m = vec(tok(random.choice(tby[its[0]])))
        ok += max(range(k), key=lambda j: cos(vec(tok(titles[j])), m)) == 0
    print(f"k={k:2d}: {wilson(ok, M)}   chance {1 / k:.2f}")
