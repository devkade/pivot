#!/usr/bin/env python3
"""Recomputes each item's outcome from a trial's raw records and compares it with what the runner wrote.

usage: check_outcomes.py <job dir> [<job dir> ...]

The runner decides an item's outcome from the Ticket it reads at the end of a session (bench/runner/session.ts). This
reads the same facts without the runner's code: each Ticket's stage as Pivot's own status reader sees it in the trial's
`pivot.sqlite` (packages/host/src/status.ts, the code behind `pnpm run status`), its last Report, and the runner's
budget-stop notes in `events.jsonl`. `events.jsonl` alone is not enough: a session can end before a Ticket's
`ticket-finished` event is written.
It prints every item whose recomputed outcome differs from `result.json`, and every `ready` with no ready Report behind
it, then a count. Exit 1 when anything differs.
"""
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
STATUS = (
    'const m = await import(process.argv[1]); const s = await m.readStatusOf(process.argv[2]);'
    'console.log(JSON.stringify(Object.fromEntries([...s.open, ...s.recent].map((t) => [t.ticketId, t.stage]))));'
)


def stages(db: Path) -> dict[str, str]:
    """Each Ticket's stage, read by Pivot's status reader."""
    run = subprocess.run(["node", "--input-type=module", "-e", STATUS, str(REPO / "packages/host/src/status.ts"), str(db)],
                         capture_output=True, text=True, check=True)
    return json.loads(run.stdout)


def reports(db: Path) -> dict[str, list[dict]]:
    """Each Ticket's Reports, oldest first, as stored in the session's entries."""
    by_ticket: dict[str, list[dict]] = {}
    if not db.exists():
        return by_ticket
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        rows = con.execute("select record from entries where json_extract(record, '$.kind') = 'pivot.report' order by id").fetchall()
    finally:
        con.close()
    for (record,) in rows:
        data = json.loads(record).get("data", {})
        by_ticket.setdefault(data.get("ticketId"), []).append(data)
    return by_ticket


def recompute(trial: Path) -> dict[str, tuple[str, str]]:
    """item id -> (recomputed outcome, why)."""
    pivot = trial / "agent" / "pivot"
    result = json.loads((pivot / "result.json").read_text())
    events = [json.loads(line) for line in (pivot / "events.jsonl").read_text().splitlines() if line.strip()]
    stopped_by_budget = set()
    finished = stages(pivot / "pivot.sqlite")
    for e in events:
        ev = e.get("event", e)
        if ev.get("kind") == "note" and (ev.get("result") or {}).get("result") == "stopped" and "budgetStopped" in ev:
            stopped_by_budget.add(ev["budgetStopped"])
    reps = reports(pivot / "pivot.sqlite")
    out = {}
    for item in result.get("items", []):
        tickets = item.get("tickets") or ([item["ticketId"]] if item.get("ticketId") else [])
        if not tickets:
            answered = any(m.get("action") == "answered" and m.get("id") == f"m-{item['id']}" for m in result.get("messages", []))
            out[item["id"]] = ("answered" if answered else "deadline", "no Ticket")
            continue
        # The item's last Ticket decides, as in the runner.
        t = tickets[-1]
        last = (reps.get(t) or [{}])[-1].get("state")
        end = finished.get(t)
        if end == "completed" and last == "ready":
            out[item["id"]] = ("ready", "stage completed, last Report ready")
        elif end == "dropped":
            out[item["id"]] = ("dropped", "stage dropped")
        # A failed Report leaves the Ticket open (spec "How an item ends"): the Report, not the stage, says failed.
        elif end in ("failed", "faulted") or last == "failed":
            out[item["id"]] = ("failed", f"stage {end}")
        elif t in stopped_by_budget:
            out[item["id"]] = ("deadline", "the runner's budget stop took")
        elif end == "stopped":
            out[item["id"]] = ("stopped", "stage stopped, not by the runner")
        elif last == "blocked" or end in ("blocked", "attention", "idle"):
            out[item["id"]] = ("blocked", f"stage {end}, last Report {last}")
        else:
            out[item["id"]] = ("deadline", f"open at the end (stage {end}, last Report {last})")
    return out


def main(jobs: list[str]) -> int:
    checked, differ = 0, 0
    for job in jobs:
        for trial in sorted(Path(job).iterdir()):
            if not (trial / "agent" / "pivot" / "result.json").exists():
                continue
            written = {i["id"]: i.get("outcome") for i in json.loads((trial / "agent" / "pivot" / "result.json").read_text()).get("items", [])}
            for item, (outcome, why) in recompute(trial).items():
                checked += 1
                if written.get(item) != outcome:
                    differ += 1
                    print(f"DIFF {trial.name}/{item}: runner {written.get(item)}, records {outcome} ({why})")
    print(f"{checked} items checked, {differ} differ")
    return 1 if differ else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
