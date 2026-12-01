# Builds the tables of results/dev-v1-nobudget.md from report.py --json and roles-extract.ts of a mixed-pool job.
# Usage: python3 nobudget-table.py <mixed job> [<b0 job>] --b0a JOB --b0b JOB --b0s JOB --r-old JOB
# Bundles are named NN-<item>--r|d|b0. BENCH_REPO overrides this checkout.
import argparse, json, os, statistics, subprocess, sys, tempfile
from datetime import datetime
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
REPO = Path(os.environ.get("BENCH_REPO", TOOLS.parents[1])).resolve()
parser = argparse.ArgumentParser()
parser.add_argument("jobs", nargs="+", metavar="JOB")
for label in ("b0a", "b0b", "b0s", "r-old"):
    parser.add_argument(f"--{label}", required=True, type=Path, metavar="JOB")
args = parser.parse_args()
JOBS = args.jobs
OLD = [("B0a", args.b0a), ("B0b", args.b0b), ("B0s", args.b0s), ("R-old", args.r_old)]
SUFFIX = {"--b0": "B0", "--r": "R", "--d": "D"}
AB = {"ready": "ready", "deadline": "deadl", "answered": "answ", "blocked": "block", "failed": "fail", "none": "none", "dropped": "drop", "stopped": "stop"}


def report_rows(job):
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "report.json"
        subprocess.run([sys.executable, "bench/report.py", Path(job).resolve(), "--json", out], cwd=REPO, check=True, capture_output=True)
        return json.loads(out.read_text())["items"]


data: dict[str, dict] = {}
roles = {}
for job in JOBS:
    for r in report_rows(job):
        arm = next((a for s, a in SUFFIX.items() if r["bundle"].endswith(s)), None)
        if arm is not None:
            data.setdefault(arm, {})[r["source"]] = r
    extract = subprocess.run(["node", TOOLS / "roles-extract.ts", REPO, job], check=True, capture_output=True, text=True).stdout
    roles.update({x["trial"]: x for x in json.loads(extract)})
for arm, job in OLD:
    data[arm] = {r["source"]: r for r in report_rows(job)}
NEW = [a for a in ("B0", "R", "D") if a in data]
items = sorted(set().union(*(data[a].keys() for a in NEW)))


def mins(ms):
    return "-" if ms is None else f"{ms / 60000:.0f}"


def wall_min(r):
    if not r.get("trial_start") or not r.get("trial_end"):
        return None
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (f(r["trial_end"]) - f(r["trial_start"])).total_seconds() / 60


def short(r):
    if r is None:
        return "-"
    reward = "?" if r["reward"] is None else f"{r['reward']:g}"
    return f"{AB.get(r['outcome'], r['outcome'])} {reward}"


def mark(r):
    if r is None or r["reward"] is None:
        return "?"
    ok = r["reward"] >= 1
    if r["outcome"] == "answered":
        return "a✓" if ok else "a✗"
    return "✓" if ok and r["outcome"] == "ready" else "✓·" if ok else "✗r" if r["outcome"] == "ready" else "✗"


def role(r):
    return roles.get(r["trial"], {})


def totals(label, rows):
    # Exclusive columns that sum to the scored trials: an `answered` trial (Main answered, no Ticket) is apart, as the
    # earlier false-completion rate left it out; `correct` = reward 1 among the claims (ready/blocked/failed/dropped/deadline).
    scored = [r for r in rows if r["reward"] is not None]
    answered = [r for r in scored if r["outcome"] == "answered"]
    claims = [r for r in scored if r["outcome"] != "answered"]
    ok_ready = sum(r["outcome"] == "ready" and r["reward"] >= 1 for r in claims)
    wr = sum(r["outcome"] == "ready" and r["reward"] < 1 for r in claims)
    wb = sum(r["outcome"] != "ready" and r["reward"] >= 1 for r in claims)
    nr = sum(r["outcome"] != "ready" and r["reward"] < 1 for r in claims)
    passed = sum(r["reward"] >= 1 for r in scored)
    work = [r["work_ms"] / 60000 for r in rows if r["work_ms"] is not None]
    walls = [w for w in (wall_min(r) for r in rows) if w is not None]
    tok = sum(r["tokens"] for r in rows) / 1e6
    med = lambda xs: f"{statistics.median(xs):.0f}" if xs else "-"
    return (f"| {label} | {len(scored)} | {ok_ready} | {wr} | {wb} | {nr} | {len(answered)} ({sum(r['reward'] >= 1 for r in answered)} passed) | {passed} | {med(work)} | {sum(work):.0f} | {med(walls)} | {sum((r['review_ms'] or 0) for r in rows) / 60000:.0f} | "
            f"{sum(r['review_rounds'] for r in rows)} | {sum(r['builder_children'] for r in rows)} | {tok:.1f} | {sum(r['reviewer_tokens'] for r in rows) / 1e6:.1f} | {tok / max(passed, 1):.2f} |")


TOTALS_HEAD = ("Columns 3-7 are exclusive and sum to `scored`: correct ready, wrong ready, wrong block (not ready, verifier passed), wrong and not ready, answered (Main answered without a Ticket; apart, as the earlier false-completion rate left it out). `passed` counts reward 1 whatever the outcome; tokens per passed uses it. Times and tokens cover every trial, scored or not.\n\n"
               "| arm | scored | correct ready | wrong ready | wrong block | wrong not ready | answered | passed | median work (min) | total work (min) | median wall (min) | total review (min) | review calls | builder children | tokens (M) | reviewer tokens (M) | tokens per passed (M) |\n"
               "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")

print("### Correctness and time side by side\n")
print("✓ correct and ready, ✓· correct but not ready (wrong block), ✗r wrong ready, ✗ wrong and not ready, a✓/a✗ answered by Main without a Ticket (verifier passed/failed); then the item's work time in minutes (Ticket open to end). D cells add how the trial used the DAG: G = conditionOf graph (a covering plan and a builder child), g = planned a graph but conditionOf says reviewed (no builder child, or the plan did not cover), r = no graph plan.\n")
print("| item | " + " | ".join(NEW) + " |")
print("|---|" + "---|" * len(NEW))
for it in items:
    cells = []
    for arm in NEW:
        r = data[arm].get(it)
        extra = "" if r is None or arm != "D" else " " + ("G" if role(r).get("condition") == "graph" else "g" if role(r).get("graphPlans", 0) > 0 else "r")
        cells.append("-" if r is None else f"{mark(r)} {mins(r['work_ms'])}m{extra}")
    print(f"| {it} | " + " | ".join(cells) + " |")

print("\n### Totals per arm\n")
print(TOTALS_HEAD)
for arm in NEW:
    print(totals(arm, list(data[arm].values())))

if "D" in data:
    d = list(data["D"].values())
    # The split is on what the Executor did: wrote a graph plan (graph action plan accepted), then delegated to a builder.
    groups = [
        ("(a) no graph", [r for r in d if role(r).get("graphPlans", 0) == 0]),
        ("(b) graph, no builder", [r for r in d if role(r).get("graphPlans", 0) > 0 and role(r).get("builderChildren", 0) == 0]),
        ("(c) graph + builder", [r for r in d if role(r).get("graphPlans", 0) > 0 and role(r).get("builderChildren", 0) > 0]),
    ]
    print("\n### D split by what the Executor did with the DAG tools\n")
    print("(a) no graph plan; (b) a graph plan but no builder child; (c) a graph plan and at least one `delegate` to a builder. `other` = outcomes that are neither correct nor wrong ready (wrong block, wrong not ready, answered, unscored), so each row sums to its trials. conditionOf is agent-dag's own classifier (graph needs a covering plan and a builder child); its values in the group are listed. The R row under each is the same items under R.\n")
    print("| group | trials | correct ready | wrong ready | other | median work (min) | conditionOf |")
    print("|---|---|---|---|---|---|---|")

    def split_row(label, rows, cond=True):
        if not rows:
            return f"| {label} | 0 (empty) | | | | | |"
        ok = sum(r["outcome"] == "ready" and (r["reward"] or 0) >= 1 for r in rows)
        wr = sum(r["outcome"] == "ready" and r["reward"] is not None and r["reward"] < 1 for r in rows)
        work = [r["work_ms"] / 60000 for r in rows if r["work_ms"] is not None]
        conds = {}
        for r in rows:
            conds[role(r).get("condition", "?")] = conds.get(role(r).get("condition", "?"), 0) + 1
        med = f"{statistics.median(work):.0f}" if work else "-"
        return f"| {label} | {len(rows)} | {ok} | {wr} | {len(rows) - ok - wr} | {med} | {', '.join(f'{k} {v}' for k, v in sorted(conds.items())) if cond else '-'} |"

    for label, rows in groups:
        print(split_row(f"D {label}", rows))
        print(split_row("R, same items", [data["R"][r["source"]] for r in rows if r["source"] in data.get("R", {})], cond=False))

print("\n### Per trial\n")
print("wall = Harbor trial wall clock (environment build, Pivot session, verifier); work = Ticket open to end; review = time inside `review` calls (part of work); 1st = Ticket open to the first `ready`/`blocked` report; rev = `review` calls; bld = builder children; tok = tokens of the item's Executor and every conversation under it (Main's routing excluded), rv = the reviewers' share (M); cond = conditionOf; nodes = nodes of the last graph plan; deleg = successful `delegate` calls.\n")
print("| item | arm | outcome | reward | wall | work | review | 1st | rev | bld | tok M | rv M | cond | nodes | deleg | trial start (UTC) |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
for it in items:
    for arm in NEW:
        r = data[arm].get(it)
        if r is None:
            continue
        x = role(r)
        w = wall_min(r)
        first = mins(r["first_end_ms"]) + (f" {r['first_end_state']}" if r["first_end_state"] else "")
        cause = f" ({r['deadline_cause']})" if r["deadline_cause"] else ""
        print(f"| {it} | {arm} | {AB.get(r['outcome'], r['outcome'])}{cause} | {r['reward']} | {'-' if w is None else f'{w:.0f}'} | {mins(r['work_ms'])} | {mins(r['review_ms'])} | {first} | "
              f"{r['review_rounds']} | {r['builder_children']} | {r['tokens'] / 1e6:.2f} | {r['reviewer_tokens'] / 1e6:.2f} | {x.get('condition', '-')} | {x.get('graphNodes', '-')} | {sum((x.get('delegated') or {}).values())} | {(r['trial_start'] or '-')[:19]} |")

print("\n### Against the earlier runs (budgeted, before the SWE history fix)\n")
cols = ["B0a", "B0b", "B0s", "R-old"] + NEW
print("| item | " + " | ".join(cols) + " |")
print("|---|" + "---|" * len(cols))
for it in items:
    print(f"| {it} | " + " | ".join(short(data[a].get(it)) for a in cols) + " |")
