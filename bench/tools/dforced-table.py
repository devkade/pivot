# Tables for results/dev-v1-dag-forced.md: D-forced per item next to R, D (dev-v1-nb non-SWE; history-cut SWE jobs) and
# U (dev-v1-ultimate non-SWE; history-cut SWE jobs), with the DAG columns from the dag-forced branch's report.py.
# usage: python3 dforced-table.py --df <job> [--df <job>] --pivot <job>... --u <job>... --claims <claims.json>...
# Set BENCH_REPO and BENCH_ULTIMATE_REPO to use other checkouts (both default to this checkout).
#   later --pivot/--u jobs override earlier ones per item (SWE cut jobs after dev-v1-nb); a row whose outcome is
#   "none" (cancelled trial) never overrides.
import argparse
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

CHECKOUT = Path(__file__).resolve().parents[2]
DF_REPO = Path(os.environ.get("BENCH_REPO", CHECKOUT)).resolve()
U_REPO = Path(os.environ.get("BENCH_ULTIMATE_REPO", CHECKOUT)).resolve()
spec = importlib.util.spec_from_file_location("ureport", U_REPO / "bench/ultimate/report.py")
ur = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ur)

ap = argparse.ArgumentParser()
ap.add_argument("--df", action="append", default=[])
ap.add_argument("--pivot", action="append", default=[])
ap.add_argument("--u", action="append", default=[])
ap.add_argument("--claims", action="append", default=[])
ap.add_argument("--json", default=None)
# Trial directory names marked infra-fail (provider errors, session stopped): left out of every table.
ap.add_argument("--infra", action="append", default=[])
a = ap.parse_args()


def rows_of(job: str) -> list[dict]:
    with tempfile.NamedTemporaryFile(suffix=".json") as out:
        subprocess.run([sys.executable, str(DF_REPO / "bench/report.py"), job, "--json", out.name], check=True, capture_output=True)
        return json.load(open(out.name))["items"]


arms: dict[str, dict[str, dict]] = {"R": {}, "D": {}, "DF": {}}
for job in a.pivot + a.df:
    for r in rows_of(job):
        arm = {"--r": "R", "--d": "D", "--df": "DF"}.get("--" + r["bundle"].rsplit("--", 1)[-1])
        if arm is None or r["trial"] in a.infra or (r["outcome"] == "none" and r["source"] in arms[arm]):
            continue
        arms[arm][r["source"]] = r
u: dict[str, dict] = {}
for job in a.u:
    for s, r in ur.u_rows(Path(job)).items():
        if r["result"] is not None or s not in u:
            u[s] = r
claims: dict[str, str] = {}
for path in a.claims:
    claims.update(json.loads(Path(path).read_text()))

items = list(arms["DF"])


def passed(r):
    return r is not None and r.get("reward") is not None and r["reward"] >= 1 and not r.get("verifier_error")


def kind(r):
    """✓ passed and ready, ✓· passed not ready, ✗r ready but wrong, ✗ wrong and not ready, a✓/a✗ answered by Main."""
    if r is None:
        return "-"
    if r["outcome"] == "answered":
        return "a✓" if passed(r) else "a✗"
    if r["outcome"] == "ready":
        return "✓" if passed(r) else "✗r"
    return "✓·" if passed(r) else "✗"


def ukind(s):
    r = u.get(s)
    if r is None:
        return "-"
    done = claims.get(s) == "claims-done"
    return ("✓" if done else "✓·") if passed(r) else ("✗r" if done else "✗")


def mins(ms):
    return "-" if ms is None else f"{ms / 60000:.0f}"


def umins(s):
    res = (u.get(s) or {}).get("result") or {}
    return mins(res.get("workMs"))


def utok(s):
    res = (u.get(s) or {}).get("result") or {}
    return res.get("tokens", 0)


print("| # | item | DF | DF work | DF review | DF Mtok | nodes | deleg. | builders | builder Mtok | gate refusals | R | R work | R Mtok | D | D work | D Mtok | U | U work | U Mtok |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for s in items:
    f, r, d = arms["DF"][s], arms["R"].get(s), arms["D"].get(s)
    num = f["bundle"][:2]
    print(
        f"| {num} | {s} | {kind(f)} | {mins(f['work_ms'])} | {mins(f['review_ms'])} | {f['tokens'] / 1e6:.1f} | {f['graph_nodes']} | {f['delegations']} | {f['builder_children']} | {f['builder_tokens'] / 1e6:.1f} | {f['dag_gate_refusals']} | "
        f"{kind(r)} | {mins(r and r['work_ms'])} | {r['tokens'] / 1e6 if r else 0:.1f} | {kind(d)} | {mins(d and d['work_ms'])} | {d['tokens'] / 1e6 if d else 0:.1f} | "
        f"{ukind(s)} | {umins(s)} | {utok(s) / 1e6:.1f} |"
    )
print()


def summary(subset: list[str], title: str) -> None:
    print(f"{title}\n")
    print("| arm | passed | wrong ready | not ready (blocked/none) | answered by Main (no Ticket) | total work min | total review min | tokens M | nodes | delegations | builder children | builder tokens M | DAG-gate refusals | trials with ≥2 nodes and a builder |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
    for arm in ("DF", "D", "R"):
        rows = [arms[arm][s] for s in subset if s in arms[arm]]
        work = sum(r["work_ms"] or 0 for r in rows) / 60000
        review = sum(r["review_ms"] or 0 for r in rows) / 60000
        wr = sum(kind(r) == "✗r" for r in rows)
        nr = sum(r["outcome"] not in ("ready", "answered") for r in rows)
        ans = sum(r["outcome"] == "answered" for r in rows)
        dag = sum(r["graph_nodes"] >= 2 and r["builder_children"] > 0 for r in rows)
        print(
            f"| {arm} ({len(rows)}) | {sum(passed(r) for r in rows)} | {wr} | {nr} | {ans} | {work:.0f} | {review:.0f} | {sum(r['tokens'] for r in rows) / 1e6:.1f} | "
            f"{sum(r['graph_nodes'] for r in rows)} | {sum(r['delegations'] for r in rows)} | {sum(r['builder_children'] for r in rows)} | {sum(r['builder_tokens'] for r in rows) / 1e6:.1f} | {sum(r['dag_gate_refusals'] for r in rows)} | {dag} |"
        )
    us = [s for s in subset if s in u]
    print(
        f"| U ({len(us)}) | {sum(passed(u[s]) for s in us)} | {sum(ukind(s) == '✗r' for s in us)} | {sum(claims.get(s) not in (None, 'claims-done') for s in us)} | n/a | "
        f"{sum(((u[s]['result'] or {}).get('workMs') or 0) for s in us) / 60000:.0f} | - | {sum(utok(s) for s in us) / 1e6:.1f} | - | - | - | - | - | - |"
    )
    print()


bypassed = [s for s in items if any(s in arms[x] and arms[x][s]["outcome"] == "answered" for x in ("DF", "D", "R"))]
summary(items, f"(a) all {len(items)} items")
summary([s for s in items if s not in bypassed], f"(b) without items any Pivot arm answered from Main without a Ticket ({', '.join(bypassed) or 'none'})")
if a.json:
    Path(a.json).write_text(json.dumps({"df": arms["DF"], "r": arms["R"], "d": arms["D"]}, indent=1, default=str))
