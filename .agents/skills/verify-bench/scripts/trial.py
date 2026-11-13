#!/usr/bin/env python3
"""Per-trial proof summary of a bench job: what Pivot decided, what the verifier saw, and what the harness did to it.

usage: trial.py <job dir or trial dir> [...] [--json out.jsonl]

For every trial: each item's outcome and reward, the verifier's pytest summary line (or that it left none), each
message's action, Main's and the Executors' tool calls, path-tool writes refused outside the work directory, tool calls
and model requests still open when the session ended (what a `deadline` was waiting on), and whether Main read the
last Report before the session ended.
"""
import datetime as dt
import json
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path

SUMMARY = re.compile(r"=+ .*(?:passed|failed|error).* in [\d.]+s.*=+")


def read_json(path: Path) -> dict:
    return json.loads(path.read_text()) if path.exists() else {}


def records(db: Path):
    con = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    try:
        for cid, rec in con.execute("select conversation_id, record from entries order by id"):
            yield cid, json.loads(rec)
    finally:
        con.close()


def audit(trial: Path) -> dict:
    pivot_dir = trial / "agent" / "pivot"
    result = read_json(pivot_dir / "result.json")
    rewards = read_json(trial / "verifier" / "reward.json")
    out: dict = {"trial": trial.name, "finished": result.get("finished", "no result.json"), "turns": result.get("turns")}
    if result.get("startedAt") and result.get("finishedAt"):
        start = dt.datetime.fromisoformat(result["startedAt"].replace("Z", "+00:00"))
        end = dt.datetime.fromisoformat(result["finishedAt"].replace("Z", "+00:00"))
        out["minutes"] = round((end - start).total_seconds() / 60, 1)
        end_ms = end.timestamp() * 1000
    else:
        end_ms = None
    out["items"] = []
    for item in result.get("items", []) or [{"id": k, "outcome": "none"} for k in rewards]:
        log = trial / "verifier" / f"{item['id']}.log"
        text = log.read_text(errors="replace") if log.exists() else ""
        found = SUMMARY.findall(text)
        verdict = found[-1].strip("= ") if found else f"no test summary ({len(text)} bytes of log)"
        # An AppWorld item's verifier (bench/appworld/aw_replay.py) leaves its scores instead of a pytest summary.
        scores_path = trial / "verifier" / f"{item['id']}-files" / "scores.json"
        if scores_path.exists():
            scores = json.loads(scores_path.read_text())
            b = f", B {scores['b']['score']:.2f}" if "b" in scores else ""
            verdict = f"replayed {scores['blocks']} aw blocks: A {scores['a']['score']:.2f}{b}"
        used = f"{item['workMs'] / 60000:.1f} of {item['budgetMs'] / 60000:.0f} min budget" if item.get("workMs") is not None and item.get("budgetMs") else None
        if item.get("executorTurns") is not None and item.get("budgetTurns"):
            used = f"{used}, {item['executorTurns']} of {item['budgetTurns']} Executor requests" if used else f"{item['executorTurns']} of {item['budgetTurns']} Executor requests"
        out["items"].append(
            {
                "id": item["id"],
                "outcome": item["outcome"] + (f" ({item['deadlineCause']})" if item.get("deadlineCause") else ""),
                "used": used,
                "reward": rewards.get(item["id"]),
                "verifier": verdict,
            }
        )
    out["messages"] = [
        f"{m['id']}:{m['label']}->{m['action']}{'' if m['correct'] else ' (WRONG)'}{' (' + str(m['tickets']) + ' Tickets)' if m.get('tickets', 0) > 1 else ''}"
        for m in result.get("messages", [])
    ]
    db = pivot_dir / "pivot.sqlite"
    if not db.exists():
        return out
    tools: Counter = Counter()
    calls: dict = {}
    answered: set = set()
    refused = []
    committed = 0
    main_tail = []
    for cid, rec in records(db):
        if cid == 1:
            kind = rec.get("kind", "")
            if kind == "pi.assistant":
                kind += "/" + str((rec.get("model") or [{}])[0].get("stopReason"))
            if kind == "pivot.report":
                kind += "/" + str((rec.get("data") or {}).get("state"))
            if kind != "pi.tool-result":
                main_tail.append(kind)
        for message in rec.get("model") or [] if isinstance(rec.get("model"), list) else []:
            if message.get("role") == "assistant":
                committed += 1
                for part in message.get("content", []):
                    if part.get("type") == "toolCall":
                        tools[("main" if cid == 1 else "executor") + ":" + part["name"]] += 1
                        calls[part["id"]] = (cid, part["name"], json.dumps(part["arguments"])[:160], message.get("timestamp"))
            if message.get("role") == "toolResult":
                answered.add(message.get("toolCallId"))
                body = "".join(p.get("text", "") for p in message.get("content", []) if isinstance(p, dict))
                if message.get("isError") and body.startswith("Refused:") and "outside this session's working directory" in body:
                    refused.append(body[:140])
    out["tools"] = dict(tools)
    out["refused_writes"] = refused
    open_calls = []
    for cid, name, args, at in (v for k, v in calls.items() if k not in answered):
        ago = f", started {round((end_ms - at) / 60000, 1)} min before the end" if end_ms and at else ""
        open_calls.append(f"{'main' if cid == 1 else 'executor'} {name} {args}{ago}")
    out["open_tool_calls"] = open_calls
    if isinstance(out["turns"], int):
        out["open_model_requests"] = out["turns"] - committed
    out["main_last"] = " > ".join(k.replace("pi.", "").replace("pivot.", "") for k in main_tail[-4:])
    return out


def trials_of(paths: list[str]):
    for raw in paths:
        path = Path(raw)
        if (path / "agent").exists() or (path / "verifier").exists():
            yield path
        else:
            yield from (t for t in sorted(path.iterdir()) if t.is_dir() and ((t / "agent").exists() or (t / "verifier").exists()))


def main(argv: list[str]) -> None:
    out_json = None
    if "--json" in argv:
        i = argv.index("--json")
        out_json = argv[i + 1]
        argv = argv[:i] + argv[i + 2 :]
    if not argv:
        raise SystemExit(__doc__)
    rows = [audit(t) for t in trials_of(argv)]
    for row in rows:
        print(f"== {row['trial']}  {row['finished']}, {row.get('turns')} turns, {row.get('minutes')} min")
        for item in row["items"]:
            used = f", {item['used']}" if item.get("used") else ""
            print(f"   {item['id']}: outcome {item['outcome']}{used}, reward {item['reward']}, verifier: {item['verifier']}")
        print(f"   messages: {', '.join(row['messages']) or '-'}")
        print(f"   tools: {row.get('tools', {})}")
        print(f"   main's last entries: {row.get('main_last', '-')}")
        for line in row.get("refused_writes", []):
            print(f"   refused write: {line}")
        for line in row.get("open_tool_calls", []):
            print(f"   open at the end: {line}")
        if row.get("open_model_requests"):
            print(f"   model requests open at the end: {row['open_model_requests']}")
    if out_json:
        Path(out_json).write_text("".join(json.dumps(row) + "\n" for row in rows))


if __name__ == "__main__":
    main(sys.argv[1:])
