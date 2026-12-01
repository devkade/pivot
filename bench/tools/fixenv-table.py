#!/usr/bin/env python3
"""Tables for results/fixed-env-baseline-and-terra.md: R, R-terra, D (Pivot jobs) and U (Ultimate job) on the
fixed-environment 20-item set. Per-arm totals are descriptive; the primary paired table uses the evaluation manifest.

usage: fixenv-table.py --job R=<job>[,<rerun job>] --job RT=<job> --job D=<job> --job U=<job> [--job Rold=<job>,...]
                       [--u-claims claims.json] [--invalid <trial> ...] [--intervened <trial> ...] [--stats stats.tsv]
Set BENCH_REPO to override this checkout; BENCH_HOME sets the default stats directory.

Definitions (audit findings 5, 6, 7, 8, 10, 19, 20):
- tokens = every conversation of the run, Main included (Pivot: summed from pivot.sqlite; U: the run's own total).
  "excl. reviewer" subtracts the reviewers' tokens (Pivot only; U has none).
- work = Ticket open to end for Pivot, including time the Executor waited inside `review`; U = submit to quiet (no
  review). "excl. review" subtracts the `review` time. Review time is the Executor's wait in the call, not the reviewer's wall.
- a U claim (blind, results/dev-v1-ultimate.claim-rule.md) maps claims-done -> ready, says-blocked-or-unsure ->
  blocked, no-claim -> none. A Pivot ready passed a harness gate; a U claim is a classification of its last message.
- load = mean number of trials running in this arm's job while it ran (sum of trial walls / span), and the host's mean
  running trial count (all jobs) from the sampler over that span.
- pairwise: exact McNemar on passed for scored, eligible trials with matching input and verifier versions.
- a later job in ARM=job,rerun replaces the earlier trial of the same item (infra-fail reruns); --invalid trials are shown
  and left out of totals; --intervened trials (a hung tool command ended) stay in, marked.
"""
import argparse
import importlib.util
import json
import math
import os
import sqlite3
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

WT = Path(os.environ.get("BENCH_REPO", Path(__file__).resolve().parents[2])).resolve()
BENCH = Path(os.environ.get("BENCH_HOME", Path.home() / ".pivot-dev" / "bench"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from replay import evaluation
ORDER = ["T", "P", "R", "RT", "D", "U", "Rold"]
LABEL = {"T": "T", "P": "P", "R": "R", "RT": "R-terra", "D": "D", "U": "U", "Rold": "R (old gate, reference)"}

spec = importlib.util.spec_from_file_location("ureport", WT / "bench/ultimate/report.py")
ureport = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ureport)


def parse(ts: str | None) -> datetime | None:
    return None if not ts else datetime.fromisoformat(ts.replace("Z", "+00:00"))


def all_tokens(db: Path) -> int:
    """Tokens of every conversation in the run (Main included): input + output + cacheRead + cacheWrite."""
    if not db.exists():
        return 0
    con = sqlite3.connect(f"file:{db}?immutable=1", uri=True)
    total = 0
    for (raw,) in con.execute("select record from entries"):
        for m in json.loads(raw).get("model") or []:
            if isinstance(m, dict) and m.get("role") == "assistant":
                u = m.get("usage") or {}
                total += sum(u.get(k, 0) for k in ("input", "output", "cacheRead", "cacheWrite"))
    con.close()
    return total


def pivot_rows(job: Path, manifest, suffix: str) -> dict[str, dict]:
    with tempfile.NamedTemporaryFile(suffix=".json") as out:
        subprocess.run([sys.executable, str(WT / "bench/report.py"), str(job), "--json", out.name], check=True, capture_output=True, cwd=WT)
        items = json.load(open(out.name))["items"]
    rows = {}
    for r in items:
        if not r["bundle"].endswith("--" + suffix):
            continue
        if r["outcome"] == "none" and r["source"] in rows:
            continue
        db = job / r["trial"] / "agent" / "pivot" / "pivot.sqlite"
        bundle = evaluation.bundle_path(job / r["trial"])
        rows[r["source"]] = {
            "trial": r["trial"], "outcome": r["outcome"], "reward": r["reward"], "verifier_error": r["verifier_error"],
            "key": manifest.bundle_key(r["source"], bundle, r["item"]),
            "work": r["work_ms"] and r["work_ms"] / 60000, "review": (r["review_ms"] or 0) / 60000,
            "review_calls": r["review_rounds"], "reviewer_tokens": r["reviewer_tokens"],
            "start": parse(r.get("trial_start")), "end": parse(r.get("trial_end")),
            "tools": ureport.tool_calls(db), "tokens": all_tokens(db),
        }
    return rows


def u_rows(job: Path, claims: dict, manifest) -> dict[str, dict]:
    outcome = {"claims-done": "ready", "says-blocked-or-unsure": "blocked", "no-claim": "none"}
    rows = {}
    for source, u in ureport.u_rows(job).items():
        res = u["result"] or {}
        harbor = json.loads((job / u["trial"] / "result.json").read_text()) if (job / u["trial"] / "result.json").exists() else {}
        rows[source] = {
            "trial": u["trial"], "outcome": outcome.get(claims.get(source), "?"), "reward": u["reward"], "verifier_error": u["verifier_error"],
            "key": manifest.bundle_key(source, evaluation.bundle_path(job / u["trial"])),
            "work": res.get("workMs") and res["workMs"] / 60000, "review": 0.0, "review_calls": None, "reviewer_tokens": 0,
            "start": parse(harbor.get("started_at")), "end": parse(harbor.get("finished_at")),
            "tools": u["tool_calls"], "tokens": res.get("tokens", 0), "trace_tokens": res.get("traceTokens"),
        }
    return rows


def fmt(v, spec=".0f"):
    return "-" if v is None else format(v, spec)


def mark(r):
    if r is None:
        return "·"
    if r.get("invalid"):
        return "inv"
    if r["reward"] is None:
        return "n/s"
    ok = r["reward"] >= 1
    if r["outcome"] == "answered":
        return "a✓" if ok else "a✗"
    if r["outcome"] == "ready":
        return "✓" if ok else "✗r"
    if r["outcome"] == "blocked":
        return "b✓" if ok else "b✗"
    return f"{r['outcome']}{'✓' if ok else '✗'}"


def mcnemar(b: int, c: int) -> float:
    n = b + c
    if n == 0:
        return 1.0
    tail = sum(math.comb(n, k) for k in range(min(b, c) + 1)) / 2**n
    return min(1.0, 2 * tail)


def host_load(stats: Path, start: datetime, end: datetime) -> float | None:
    """Mean number of trial `main` containers on the host per sampler tick between start and end (all jobs)."""
    if not stats.exists():
        return None
    counts: dict[str, int] = {}
    for line in stats.read_text().splitlines():
        f = line.split("\t")
        if len(f) < 3 or f[1] != "c":
            continue
        ts = datetime.fromisoformat(f[0]).astimezone()
        if not (start.astimezone() <= ts <= end.astimezone()):
            continue
        counts.setdefault(f[0], 0)
        if f[2].endswith("__env-main-1"):
            counts[f[0]] += 1
    return statistics.mean(counts.values()) if counts else None


def scored(data, x, drop=frozenset()):
    return [r for it, r in data[x].items() if it not in drop and not r["invalid"] and r["reward"] is not None]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--job", action="append", default=[])
    ap.add_argument("--u-claims")
    ap.add_argument("--invalid", action="append", default=[])
    ap.add_argument("--intervened", action="append", default=[])
    # Trials scored as failed whatever the verifier said (owner's call for a trial stopped in a review loop).
    ap.add_argument("--force-fail", action="append", default=[])
    ap.add_argument("--stats", default=str(BENCH / "stats/fixenv.tsv"))
    ap.add_argument("--manifest", type=Path, default=evaluation.DEFAULT_MANIFEST)
    a = ap.parse_args()
    manifest = evaluation.Manifest.load(a.manifest)
    suffixes = {"T": "t", "P": "p", "R": "r", "RT": "rterra", "D": "d", "Rold": "r"}
    data = {}
    for spec_ in a.job:
        arm, paths = spec_.split("=", 1)
        data[arm] = {}
        for path in (Path(p).resolve() for p in paths.split(",")):
            rows = (u_rows(path, json.loads(Path(a.u_claims).read_text()) if a.u_claims else {}, manifest)
                    if arm == "U" else pivot_rows(path, manifest, suffixes[arm]))
            for task, row in rows.items():
                previous = data[arm].get(task)
                if row["outcome"] != "none" or previous is None or previous["outcome"] == "none":
                    data[arm][task] = row
        for r in data[arm].values():
            r["invalid"] = r["trial"] in a.invalid
            r["intervened"] = r["trial"] in a.intervened or r["trial"] in a.force_fail
            if r["trial"] in a.force_fail:
                r["reward"], r["outcome"] = 0, "stopped"
    arms = [x for x in ORDER if x in data]
    items = sorted(set().union(*(data[x].keys() for x in arms)))

    print("### Per item\n")
    print("✓ ready and passed; ✗r ready and failed (wrong ready); b✓/b✗ blocked (U: says blocked or unsure) and passed/failed; a✓/a✗ Main answered without a Ticket; inv invalid (harness exposure); n/s no score; ⁱ intervened (a hung tool command, no CPU for 30 min, was ended). Then work minutes including review. † outside the historical fixed-environment validity slice (descriptive only).\n")
    print("| item | " + " | ".join(LABEL[x] for x in arms) + " |")
    print("|---|" + "---|" * len(arms))
    for it in items:
        cells = []
        for x in arms:
            r = data[x].get(it)
            cells.append(mark(r) if r is None else f"{mark(r)}{'ⁱ' if r['intervened'] else ''} {fmt(r['work'])}")
        print(f"| {it}{'' if it in manifest.historical_valid else ' †'} | " + " | ".join(cells) + " |")

    all_items = set(items)
    for label, keep in ((f"all {len(all_items)}", all_items),
                        (f"valid {len(manifest.historical_valid)} (results/item-validity-20261126.md)", manifest.historical_valid)):
        if not keep:
            continue
        drop = all_items - keep
        print(f"\n### Totals, {label}\n")
        print("Columns: n = scored valid trials; ready ✓ / wrong ready (Pivot `ready`, U claims-done); blocked; answered (Main, no Ticket); review calls; work min with / excluding review (sum, median with review); tokens M every conversation with / excluding reviewers; tokens per passed with / excluding reviewers; tool calls.\n")
        print("| arm | n | passed | ready ✓ | wrong ready | blocked | answered | review calls | work min | work min excl. review | median work | tokens M | tokens M excl. reviewer | M per passed | M per passed excl. reviewer | tool calls |")
        print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
        for x in arms:
            rows = scored(data, x, drop)
            passed = sum(r["reward"] >= 1 for r in rows)
            work = [r["work"] for r in rows if r["work"] is not None]
            own = [r["work"] - r["review"] for r in rows if r["work"] is not None]
            tok = sum(r["tokens"] for r in rows) / 1e6
            tok_x = tok - sum(r["reviewer_tokens"] or 0 for r in rows) / 1e6
            rc = None if x == "U" else sum(r["review_calls"] for r in rows)
            print(f"| {LABEL[x]} | {len(rows)} | {passed} | {sum(r['outcome'] == 'ready' and r['reward'] >= 1 for r in rows)} | {sum(r['outcome'] == 'ready' and r['reward'] < 1 for r in rows)} | "
                  f"{sum(r['outcome'] == 'blocked' for r in rows)} | {sum(r['outcome'] == 'answered' for r in rows)} | {fmt(rc, 'd')} | {sum(work):.0f} | {sum(own):.0f} | "
                  f"{fmt(statistics.median(work) if work else None)} | {tok:.1f} | {tok_x:.1f} | {fmt(tok / passed if passed else None, '.2f')} | {fmt(tok_x / passed if passed else None, '.2f')} | {sum(r['tools'] or 0 for r in rows)} |")

    observations = {LABEL[arm]: {task: evaluation.Observation(r["key"], r["reward"], r["invalid"], r["verifier_error"])
                                 for task, r in data[arm].items()}
                    for arm in evaluation.COMPARISON_ARMS if data.get(arm)}
    pairs = evaluation.compare(manifest, observations)
    print("\n" + evaluation.pairs_markdown(pairs))
    print("\n### Primary pair statistics\n")
    print("Exact two-sided McNemar test: b = only the first passed, c = only the second passed. Historical noise rule: |b − c| ≤ 3.\n")
    print("| pair | items | first passed | second passed | b | c | McNemar p | noise rule |")
    print("|---|---|---|---|---|---|---|---|")
    for pair in pairs:
        label, n, _, first, second = evaluation.summary_row(pair)
        b, c = pair["b"], pair["c"]
        p = f"{mcnemar(b, c):.2f}" if n else "-"
        noise = ("noise" if abs(b - c) <= 3 else "beyond noise") if n else "-"
        print(f"| {label} | {n} | {first} | {second} | {b} | {c} | {p} | {noise} |")

    print("\n### Load per arm\n")
    print("| arm | trials | first start (UTC) | last end (UTC) | span min | mean trials of this job running | mean trials on the host (all jobs) |")
    print("|---|---|---|---|---|---|---|")
    for x in arms:
        rows = [r for r in data[x].values() if r["start"] and r["end"]]
        if not rows:
            continue
        start, end = min(r["start"] for r in rows), max(r["end"] for r in rows)
        span = (end - start).total_seconds() / 60
        busy = sum((r["end"] - r["start"]).total_seconds() / 60 for r in rows)
        print(f"| {LABEL[x]} | {len(rows)} | {start:%Y-%m-%d %H:%M} | {end:%H:%M} | {span:.0f} | {busy / span:.1f} | {fmt(host_load(Path(a.stats), start, end), '.1f')} |")

    print("\n### Split items (descriptive; differences not screened for pairing eligibility)\n")
    print("| item | " + " | ".join(LABEL[x] for x in arms) + " |")
    print("|---|" + "---|" * len(arms))
    for it in items:
        passes = {data[x][it]["reward"] >= 1 for x in arms if x != "Rold" and it in data[x] and data[x][it]["reward"] is not None and not data[x][it]["invalid"]}
        if len(passes) > 1:
            print(f"| {it}{'' if it in manifest.historical_valid else ' †'} | " + " | ".join(mark(data[x].get(it)) for x in arms) + " |")

    print("\n### Per trial\n")
    print("wall = Harbor trial wall clock; work = with review; excl = work minus `review` time (the Executor's wait in the call); rev = review calls; tok = every conversation (Main included); rv = reviewers' tokens.\n")
    print("| item | arm | trial | outcome | reward | wall | work | excl | rev | tok M | rv M | tools |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for it in items:
        for x in arms:
            r = data[x].get(it)
            if r is None:
                continue
            wall = (r["end"] - r["start"]).total_seconds() / 60 if r["start"] and r["end"] else None
            print(f"| {it} | {LABEL[x]} | {r['trial']}{' (invalid)' if r['invalid'] else ''}{' (intervened: hung command killed)' if r['intervened'] else ''} | {r['outcome']} | {fmt(r['reward'], 'g')} | {fmt(wall)} | {fmt(r['work'])} | "
                  f"{fmt(r['work'] - r['review'] if r['work'] is not None else None)} | {fmt(r['review_calls'], 'd')} | {r['tokens'] / 1e6:.2f} | {(r['reviewer_tokens'] or 0) / 1e6:.2f} | {fmt(r['tools'], 'd')} |")


if __name__ == "__main__":
    main()
