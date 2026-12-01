#!/usr/bin/env python3
"""Start gate for trials Harbor has not started yet (lead's rule, 2026-11-26 01:12): a gated bundle's agent waits
before it starts until this server answers 200 on http://<host>:18765/go. It opens when the Docker VM's available
memory is at least 2000 MB in the last two samples; once a sample under 500 MB (or an OOM line) has been seen, it also
waits until no other tutanota trial is still running (tutanota at concurrency 1). Every answer that changes is logged.

usage: start-gate.py <sampler tsv> <log> <jobs glob for running-trial checks>
"""
import glob
import http.server
import json
import os
import sys
import time

tsv, log, jobs_glob = sys.argv[1], sys.argv[2], sys.argv[3]
state = {"low_seen": False, "last": None}


def note(text):
    with open(log, "a") as f:
        f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S%z')} {text}\n")


def samples():
    rows = [l.split() for l in open(tsv) if "\tvm\t" in l]
    return [(r[0], int(r[-1]), int(r[-2]), int(r[-3])) for r in rows[-2:]]  # at, avail, oom, swap


def running_tutanota():
    n = 0
    for d in glob.glob(jobs_glob + "/*__*/"):
        if os.path.exists(d + "result.json"):
            continue
        try:
            task = json.load(open(d + "config.json"))["task"]["path"]
        except Exception:
            continue
        if "tutanota" in task:
            n += 1
    return n


def verdict():
    s = samples()
    if any(avail < 500 or oom > 0 for _, avail, oom, _ in s):
        state["low_seen"] = True
    ok = len(s) == 2 and all(avail >= 2000 for _, avail, _, _ in s)
    others = running_tutanota()
    if state["low_seen"]:
        ok = ok and others <= 1  # only the gated trial itself
    return ok, f"samples={s} low_seen={state['low_seen']} running_tutanota={others}"


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        ok, why = verdict()
        if state["last"] != ok:
            note(f"gate {'OPEN' if ok else 'closed'} for {self.client_address[0]}: {why}")
            state["last"] = ok
        self.send_response(200 if ok else 503)
        self.end_headers()
        self.wfile.write(b"go\n" if ok else b"wait\n")

    def log_message(self, *args):
        pass


note("gate server up on :18765")
http.server.ThreadingHTTPServer(("", 18765), Handler).serve_forever()
