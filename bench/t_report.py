#!/usr/bin/env python3
"""The T arm's per-trial table: what report.py measures (pass, wrong ready, tokens, time) plus what T adds.

usage: python3 bench/t_report.py <job dir> [--tsv out.tsv]

Per trial (one item each), from the trial's pivot.sqlite Executor transcripts:
- tdd_read / tdd_first: the Executor opened pstack-tdd's SKILL.md (read tool, or a bash command naming it), and did so
  before its first write, edit or `check` call;
- principles_read: how many principle-* SKILL.md files it opened;
- checks / refused: `check` calls accepted (the check failed before the change) and refused (passed already, no file);
- check_first: the first accepted check came before the first write or edit call to a work file, one that is neither a
  registered check file nor a test (its file name contains "test" or "spec"): writing the check and the tests it runs
  comes first in the TDD order the gate asks for;
- gate: the gate let a ready report through ("[check gate] passed" in its evidence); check_changed: a check file changed
  after registration; gate_vs_verifier: the gate's pass agrees with the verifier's reward (both pass or both fail).
A bash command that edits a file is not counted as an edit: only `write` and `edit` calls are, so check_first can say yes
for an Executor that edited through the shell first.
"""
import argparse
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from report import trial_rows  # noqa: E402

EDIT_TOOLS = {"write", "edit"}


def skill_named(text: str) -> str | None:
    """The skill directory a path or command names, when it names a SKILL.md."""
    if "SKILL.md" not in text:
        return None
    before = text.split("SKILL.md")[0].rstrip("/")
    return before.split("/")[-1] or None


def trial_db(trial: Path) -> sqlite3.Connection | None:
    db = trial / "agent" / "pivot" / "pivot.sqlite"
    return sqlite3.connect(f"file:{db}?mode=ro", uri=True) if db.exists() else None


def executor_events(trial: Path) -> list[tuple[str, dict]]:
    """Every tool call and tool result of the trial's non-Main conversations, in entry order."""
    con = trial_db(trial)
    if con is None:
        return []
    try:
        rows = con.execute("select conversation_id, record from entries order by id").fetchall()
    finally:
        con.close()
    root = min((cid for cid, _ in rows), default=None)
    events: list[tuple[str, dict]] = []
    for cid, raw in rows:
        if cid == root:
            continue
        record = json.loads(raw)
        for message in record.get("model") or []:
            if message.get("role") == "assistant":
                for part in message.get("content") or []:
                    if isinstance(part, dict) and part.get("type") == "toolCall":
                        events.append(("call", part))
            elif message.get("role") == "toolResult":
                events.append(("result", message))
    return events


def t_columns(trial: Path) -> dict:
    tdd_read = tdd_first = False
    principles: set[str] = set()
    checks = refused = 0
    first_edit = first_check = None
    check_files: set[str] = set()
    edits: list[tuple[int, str]] = []
    for index, (kind, event) in enumerate(executor_events(trial)):
        if kind == "call":
            name = event.get("name")
            args = event.get("arguments") or {}
            text = str(args.get("path", "")) if name == "read" else str(args.get("command", "")) if name == "bash" else ""
            skill = skill_named(text)
            if skill == "pstack-tdd" and not tdd_read:
                tdd_read = True
                tdd_first = first_edit is None and first_check is None
            elif skill and skill.startswith("principle-"):
                principles.add(skill)
            if name in EDIT_TOOLS:
                edits.append((index, str(args.get("path", ""))))
                if first_edit is None:
                    first_edit = index
            if name == "check" and args.get("file"):
                check_files.add(str(args["file"]))
        else:
            tool = event.get("toolName")
            if tool == "check":
                if event.get("isError"):
                    refused += 1
                else:
                    checks += 1
                    if first_check is None:
                        first_check = index

    def is_check_file(path: str) -> bool:
        name = path.rsplit("/", 1)[-1].lower()
        if "test" in name or "spec" in name:
            return True
        return any(path == f or path.endswith("/" + f.lstrip("./")) or f.endswith("/" + path.lstrip("./")) for f in check_files)

    first_work_edit = next((i for i, path in edits if not is_check_file(path)), None)
    # The gate appends its lines to the ready Report's evidence, which the core keeps in the task record.
    con = trial_db(trial)
    evidence = ""
    if con is not None:
        try:
            evidence = "\n".join(r for (r,) in con.execute("select record from tasks"))
        finally:
            con.close()
    gate = "[check gate] passed" in evidence
    changed = "check file changed after registration" in evidence
    return {
        "tdd_read": tdd_read,
        "tdd_first": tdd_first,
        "principles_read": len(principles),
        "checks": checks,
        "refused": refused,
        "check_first": first_check is not None and (first_work_edit is None or first_check < first_work_edit),
        "gate": gate,
        "check_changed": changed,
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("job")
    ap.add_argument("--tsv")
    a = ap.parse_args()
    rows = []
    for trial in sorted(p for p in Path(a.job).iterdir() if p.is_dir() and (p / "agent").exists()):
        items, _ = trial_rows(trial)
        extra = t_columns(trial)
        for item in items:
            reward = item["reward"] if item["reward"] is not None else 0
            rows.append(
                {
                    "trial": trial.name,
                    "source": item["source"],
                    "outcome": item["outcome"],
                    "reward": reward,
                    "wrong_ready": item["outcome"] == "ready" and reward < 1,
                    "tokens": item["tokens"],
                    "work_min": round((item["work_ms"] or 0) / 60000, 1),
                    **extra,
                    "gate_vs_verifier": extra["gate"] == (reward >= 1),
                }
            )
    cols = list(rows[0]) if rows else []
    lines = ["\t".join(cols)] + ["\t".join(str(r[c]) for c in cols) for r in rows]
    print("\n".join(lines))
    if a.tsv:
        Path(a.tsv).write_text("\n".join(lines) + "\n")
    n = len(rows)
    if n:
        def k(key: str) -> int:
            return sum(1 for r in rows if r[key])
        print(
            f"\npassed {sum(r['reward'] >= 1 for r in rows)}/{n}; wrong ready {k('wrong_ready')}; tokens {sum(r['tokens'] for r in rows)};"
            f" pstack-tdd read {k('tdd_read')}/{n} (first {k('tdd_first')}); check before edits {k('check_first')}/{n};"
            f" gate passed {k('gate')}; gate agrees with verifier {k('gate_vs_verifier')}/{n}; check file changed {k('check_changed')}"
        )


if __name__ == "__main__":
    main()
