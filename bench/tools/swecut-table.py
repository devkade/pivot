# Before/after table for the SWE history cut: the same SWE items and arms on the leaky images (dev-v1-nb for R and D,
# the U spike for navidrome) and on the cut images (dev-v1-swecut and its follow-up jobs, R, D and U).
# A trial that ended in a Harbor exception (cancelled when a job ended, or stopped as infra-fail) has no reward and is
# replaced by its rerun; trials named in --invalid (job-trial-name prefixes) are shown but left out of the counts.
# Usage: python3 swecut-table.py <claims.json> <before Pivot job> <before U job> <cut job>... [--invalid <trial>[,<trial>]]
# BENCH_REPO overrides this checkout.
import importlib.util
import json
import os
import sys
from pathlib import Path

REPO = Path(os.environ.get("BENCH_REPO", Path(__file__).resolve().parents[2])).resolve()
spec = importlib.util.spec_from_file_location("ureport", REPO / "bench/ultimate/report.py")
ur = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ur)

args = sys.argv[1:]
invalid = set()
if "--invalid" in args:
    i = args.index("--invalid")
    invalid = set(args[i + 1].split(","))
    args = args[:i] + args[i + 2 :]
claims = json.loads(Path(args[0]).read_text())
cut_jobs = [Path(a) for a in args[3:]]
fmt = ur.fmt
short = {"claims-done": "done", "says-blocked-or-unsure": "unsure", "no-claim": "none"}

before_pivot = ur.pivot_rows(Path(args[1]))
before_u = ur.u_rows(Path(args[2]))
after = {"R": {}, "D": {}, "U": {}}
for job in cut_jobs:
    for arm, rows in ur.pivot_rows(job).items():
        for s, r in rows.items():
            if r["reward"] is not None or s not in after.get(arm, {}):
                after.setdefault(arm, {})[s] = r
    for s, r in ur.u_rows(job).items():
        if r["reward"] is not None or s not in after["U"]:
            after["U"][s] = r
items = sorted(set(after["R"]) | set(after["D"]) | set(after["U"]))


def bad(r):
    return r is not None and any(r["trial"].startswith(x) for x in invalid)


def pcell(r):
    if r is None:
        return "-"
    mark = " (invalid)" if bad(r) else ""
    return f"{r['outcome']} {fmt(r['reward'], 'g')}, {fmt(r['work_ms'] and r['work_ms'] / 60000)} min, {r['tokens'] / 1e6:.1f} M{mark}"


def ucell(r, claim):
    if r is None:
        return "-"
    res = r["result"] or {}
    return f"{claim} {fmt(r['reward'], 'g')}, {fmt(res.get('workMs') and res['workMs'] / 60000)} min, {res.get('tokens', 0) / 1e6:.1f} M"


print("| item | R before | R after | D before | D after | U before | U after |")
print("|---|---|---|---|---|---|---|")
for s in items:
    print(
        f"| {s} | {pcell(before_pivot['R'].get(s))} | {pcell(after['R'].get(s))} | {pcell(before_pivot['D'].get(s))} | {pcell(after['D'].get(s))} | "
        f"{ucell(before_u[s], 'done') if s in before_u else '-'} | {ucell(after['U'].get(s), short.get(claims.get(s), '?'))} |"
    )
print()
for arm in ("R", "D", "U"):
    rows = [after[arm].get(s) for s in items]
    ok = [r for r in rows if r is not None and r["reward"] is not None and not bad(r)]
    print(f"- {arm} after: {sum(r['reward'] >= 1 for r in ok)} passed of {len(ok)} valid")
for arm in ("R", "D"):
    rows = [before_pivot[arm].get(s) for s in items]
    print(f"- {arm} before: {sum(1 for r in rows if r and r['reward'] is not None and r['reward'] >= 1)} passed of {sum(1 for r in rows if r and r['reward'] is not None)}")
