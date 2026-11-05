#!/usr/bin/env python3
"""Print a TLC counterexample as one line per step: the action and what changed.
usage: ./run.sh trace NAME | python3 trace.py"""
import re, sys
text = sys.stdin.read()
i = text.find("The following behavior constitutes a counter-example")
if i < 0:
    i = text.find("The behavior up to this point is")
if i < 0:
    print("no counterexample in the output"); sys.exit(1)
blocks = re.split(r"\nState (\d+): ", text[i:])[1:]
prev = {}
SKIP = {"rcv","crashes","gen","refused","tx","evd"}
for n in range(0, len(blocks), 2):
    num, body = blocks[n], blocks[n+1]
    head, _, rest = body.partition("\n")
    act = re.match(r"<(\w+)", head)
    act = act.group(1) if act else head.strip()
    cur = dict(re.findall(r"/\\ (\w+) = (.*)", rest))
    diff = [f"{k}={v}" for k, v in cur.items() if prev.get(k) != v and k not in SKIP] if prev else []
    if head.strip().startswith("Stuttering"):
        print(f"{num:>3} (stutter: the system stops here forever)")
    elif head.strip().startswith("Back to state"):
        back = re.search(r"state (\d+)", head).group(1)
        print(f"{num:>3} (loop back to state {back})")
    else:
        print(f"{num:>3} {act:<16}" + ("  " + "  ".join(diff) if diff else ""))
    prev = cur
