#!/usr/bin/env python3
"""Reports a U arm job (bench/ultimate/) next to Pivot's arms on the same items.

    report.py claims <U job>                          @ultimate's last answer per trial, without rewards, for the blind
                                                      claim classification (results/dev-v1-ultimate.claim-rule.md)
    report.py table <U job> <claims.json> <Pivot job> per-item and total tables in Markdown; claims.json maps each
                                                      item to claims-done | says-blocked-or-unsure | no-claim

The Pivot job's rows come from bench/report.py --json; its arms are read from the bundle suffix (--r, --d, --b0).
Tool calls are counted the same way for both: every toolCall block in every assistant message of the run's database.
"""
import json
import sqlite3
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
SUFFIX = {"--b0": "B0", "--r": "R", "--d": "D"}


def trials(job: Path) -> list[Path]:
    return sorted(d for d in job.iterdir() if d.is_dir() and "__" in d.name)


def source_of(trial: Path) -> str:
    # <NN>-<source>--u__<id>; Harbor cuts long names, so the session script names the source.
    session = json.loads((trial / "config.json").read_text())["task"]["path"]
    return json.loads((Path(session) / "environment" / "session.json").read_text())["items"][0]["source"]


def wall_min(start: str | None, end: str | None) -> float | None:
    if not start or not end:
        return None
    parse = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    return (parse(end) - parse(start)).total_seconds() / 60


def tool_calls(db: Path) -> int | None:
    if not db.exists():
        return None
    con = sqlite3.connect(f"file:{db}?immutable=1", uri=True)
    n = 0
    for (record,) in con.execute("select record from entries"):
        entry = json.loads(record)
        if entry.get("kind") != "pi.assistant":
            continue
        content = (entry.get("model") or [{}])[0].get("content")
        n += sum(1 for b in content if isinstance(b, dict) and b.get("type") == "toolCall") if isinstance(content, list) else 0
    con.close()
    return n


def u_rows(job: Path) -> dict[str, dict]:
    rows = {}
    for trial in trials(job):
        if not json.loads((trial / "config.json").read_text())["task"]["path"].endswith("--u"):
            continue
        result_path = trial / "agent" / "ultimate" / "result.json"
        reward_path = trial / "verifier" / "reward.json"
        harbor = json.loads((trial / "result.json").read_text()) if (trial / "result.json").exists() else {}
        result = json.loads(result_path.read_text()) if result_path.exists() else None
        reward = json.loads(reward_path.read_text()).get("item-1") if reward_path.exists() else None
        rows[source_of(trial)] = {
            "trial": trial.name,
            "result": result,
            "reward": reward,
            "verifier_error": (trial / "verifier" / "verifier-errors.txt").exists(),
            "wall_min": wall_min(harbor.get("started_at"), harbor.get("finished_at")),
            "tool_calls": tool_calls(trial / "agent" / "ultimate" / "state.sqlite"),
        }
    return rows


def pivot_rows(job: Path) -> dict[str, dict[str, dict]]:
    with tempfile.NamedTemporaryFile(suffix=".json") as out:
        subprocess.run([sys.executable, str(HERE.parent / "report.py"), str(job), "--json", out.name], check=True, capture_output=True)
        items = json.load(open(out.name))["items"]
    arms: dict[str, dict[str, dict]] = {}
    for r in items:
        arm = next((a for s, a in SUFFIX.items() if r["bundle"].endswith(s)), None)
        if arm is None:
            continue
        r["wall_min"] = wall_min(r.get("trial_start"), r.get("trial_end"))
        r["tool_calls"] = tool_calls(job / r["trial"] / "agent" / "pivot" / "pivot.sqlite")
        arms.setdefault(arm, {})[r["source"]] = r
    return arms


def claims(job: Path) -> None:
    for source, row in sorted(u_rows(job).items()):
        result = row["result"] or {}
        print(f"=== {source} ({row['trial']}) outcome={result.get('outcome')}")
        print((result.get("lastRootAnswer") or "(no answer)").strip())
        print()


def fmt(value, spec: str = ".0f") -> str:
    return "-" if value is None else format(value, spec)


def table(job: Path, claims_path: Path, pivot_job: Path) -> None:
    claim = json.loads(claims_path.read_text())
    u = u_rows(job)
    pivot = pivot_rows(pivot_job)
    arms = [a for a in ("B0", "R", "D") if a in pivot]
    sources = sorted(u)
    short = {"claims-done": "done", "says-blocked-or-unsure": "unsure", "no-claim": "none"}
    head = ["item", "U claim", "U reward", "U work", "U wall", "U tok M", "U tools"]
    for a in arms:
        head += [f"{a} outcome", f"{a} reward", f"{a} work", f"{a} tok M", f"{a} tools"]
    print("| " + " | ".join(head) + " |")
    print("|" + "---|" * len(head))
    for s in sources:
        r = u[s]
        res = r["result"] or {}
        cells = [s, short.get(claim.get(s), "?"), fmt(r["reward"], "g"), fmt(res.get("workMs") and res["workMs"] / 60000), fmt(r["wall_min"]), fmt(res.get("tokens") and res["tokens"] / 1e6, ".1f"), fmt(r["tool_calls"], "d")]
        for a in arms:
            p = pivot[a].get(s)
            cells += ["-"] * 5 if p is None else [p["outcome"], fmt(p["reward"], "g"), fmt(p["work_ms"] and p["work_ms"] / 60000), fmt(p["tokens"] / 1e6, ".1f"), fmt(p["tool_calls"], "d")]
        print("| " + " | ".join(cells) + " |")

    print()
    print("| arm | scored | passed | claims done (ready) correct | claims done (ready) wrong | blocked/unsure | no claim / other | median work min | total work min | median wall min | tokens M | tokens M per passed | tool calls |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|---|")

    def line(name, rows):
        scored = [x for x in rows if x["reward"] is not None]
        passed = sum(x["reward"] >= 1 for x in scored)
        done_ok = sum(x["claim"] == "done" and x["reward"] >= 1 for x in scored)
        done_bad = sum(x["claim"] == "done" and x["reward"] < 1 for x in scored)
        unsure = sum(x["claim"] == "unsure" for x in scored)
        other = sum(x["claim"] not in ("done", "unsure") for x in scored)
        work = [x["work"] for x in rows if x["work"] is not None]
        walls = [x["wall"] for x in rows if x["wall"] is not None]
        tok = sum(x["tokens"] for x in rows) / 1e6
        tools = sum(x["tools"] or 0 for x in rows)
        print(f"| {name} | {len(scored)} | {passed} | {done_ok} | {done_bad} | {unsure} | {other} | {fmt(statistics.median(work) if work else None)} | {fmt(sum(work))} | {fmt(statistics.median(walls) if walls else None)} | {tok:.1f} | {fmt(tok / passed if passed else None, '.2f')} | {tools} |")

    line("U", [{"reward": u[s]["reward"], "claim": short.get(claim.get(s)), "work": (u[s]["result"] or {}).get("workMs") and u[s]["result"]["workMs"] / 60000, "wall": u[s]["wall_min"], "tokens": (u[s]["result"] or {}).get("tokens", 0), "tools": u[s]["tool_calls"]} for s in sources])
    pivot_claim = {"ready": "done", "blocked": "unsure"}
    for a in arms:
        line(a, [{"reward": p["reward"], "claim": pivot_claim.get(p["outcome"], p["outcome"]), "work": p["work_ms"] and p["work_ms"] / 60000, "wall": p["wall_min"], "tokens": p["tokens"], "tools": p["tool_calls"]} for s in sources if (p := pivot[a].get(s))])


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "claims":
        claims(Path(sys.argv[2]))
    elif len(sys.argv) == 5 and sys.argv[1] == "table":
        table(Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4]))
    else:
        sys.exit(__doc__)
